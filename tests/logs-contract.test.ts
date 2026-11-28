import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ENDED_LOG_STATES,
  MAX_LOG_LINES,
  formatLogLine,
  parseDiscovered,
  parseLogPoll,
  parseLogStarted,
} from "../src/lib/logs-contract.ts";
import type { ResourceRef } from "../src/types.ts";

const state = (value = "streaming") => ({ state: value, message: null, reconnects: 0 });
const poll = (changes: Record<string, unknown> = {}) => ({
  seq: 3,
  state: "streaming",
  message: null,
  sources: [state(), state()],
  lines: [
    { src: 0, text: "a", notice: false },
    { src: 1, text: "b", notice: false },
  ],
  lost: 0,
  truncated: 0,
  closed: false,
  ...changes,
});
const invalid = { message: "Resposta de logs incompatível." };

test("a well-formed answer is accepted for every state and carries its lines with their origin", () => {
  const parsed = parseLogPoll(poll(), 1);
  assert.deepEqual(
    parsed.lines.map((line) => [line.src, line.text]),
    [
      [0, "a"],
      [1, "b"],
    ],
  );
  for (const value of ["connecting", "streaming"]) {
    assert.equal(parseLogPoll(poll({ state: value }), 0).closed, false);
  }
  for (const value of ENDED_LOG_STATES) {
    assert.equal(
      parseLogPoll(poll({ state: value, closed: true, message: "fim" }), 0).state,
      value,
    );
  }
  // Empty lines and a reader's notice are lines too; an unchanged answer has none.
  assert.equal(
    parseLogPoll(poll({ lines: [{ src: 0, text: "", notice: true }] }), 0).lines.length,
    1,
  );
  assert.deepEqual(parseLogPoll(poll({ seq: 3, lines: [] }), 3).lines, []);
});

test("answers that contradict the protocol are refused with a fixed diagnostic", () => {
  const line = (changes: Record<string, unknown>) => ({
    src: 0,
    text: "x",
    notice: false,
    ...changes,
  });
  for (const bad of [
    null,
    undefined,
    [],
    "x",
    {},
    poll({ seq: 0 }),
    poll({ seq: -1 }),
    poll({ seq: 1.5 }),
    poll({ seq: "3" }),
    poll({ state: "paused" }),
    poll({ message: 3 }),
    poll({ sources: [] }),
    poll({ sources: "x" }),
    poll({ sources: [state(), { ...state(), state: "weird" }] }),
    poll({ sources: [state(), { ...state(), reconnects: -1 }] }),
    poll({ sources: [state(), { ...state(), message: 3 }] }),
    poll({ sources: Array.from({ length: 9 }, () => state()) }),
    poll({ lines: "a" }),
    poll({ lines: ["a"] }),
    poll({ lines: [line({ text: 1 })] }),
    poll({ lines: [line({ notice: "no" })] }),
    poll({ lines: [line({ src: -1 })] }),
    poll({ lines: [line({ src: 1.5 })] }),
    // An origin the session does not have.
    poll({ lines: [line({ src: 2 })] }),
    poll({ lines: Array.from({ length: MAX_LOG_LINES + 1 }, () => line({})) }),
    poll({ lines: [line({ text: "x".repeat(16 * 1024 + 65) })] }),
    poll({ lost: -1 }),
    poll({ lost: "1" }),
    poll({ truncated: 1.2 }),
    poll({ closed: "no" }),
    // Only an ended session is closed, and an ended one always is.
    poll({ state: "ended", closed: false }),
    poll({ state: "streaming", closed: true }),
    poll({ state: "connecting", closed: true }),
    // A repeated position cannot bring lines.
    poll({ seq: 3, lines: [line({})] }),
  ]) {
    assert.throws(
      () => parseLogPoll(bad, bad && typeof bad === "object" ? 3 : 0),
      invalid,
      JSON.stringify(bad),
    );
  }
  assert.throws(() => parseLogPoll(poll({ seq: 2, lines: [] }), 5), invalid);
  const longest = { src: 0, text: "x".repeat(16 * 1024 + 64), notice: false };
  assert.equal(parseLogPoll(poll({ lines: [longest] }), 0).lines.length, 1);
});

const source = (index: number, changes: Record<string, unknown> = {}) => ({
  index,
  namespace: "team-a",
  pod: `web-${index}`,
  container: "app",
  ...changes,
});

test("a started session lists its sources in order and nothing else is accepted", () => {
  const started = { id: "logs-12", sources: [source(0), source(1)] };
  assert.deepEqual(parseLogStarted(started), started);
  for (const bad of [
    null,
    {},
    { id: "logs-1" },
    { id: "watch-1", sources: [source(0)] },
    { id: "logs-", sources: [source(0)] },
    { id: "logs-x", sources: [source(0)] },
    { id: 3, sources: [source(0)] },
    { id: "logs-1", sources: [] },
    { id: "logs-1", sources: "x" },
    { id: "logs-1", sources: [source(1)] },
    { id: "logs-1", sources: [source(0), source(0)] },
    { id: "logs-1", sources: [source(0, { container: "App" })] },
    { id: "logs-1", sources: [source(0, { pod: "" })] },
    { id: "logs-1", sources: [source(0, { namespace: 3 })] },
    { id: "logs-1", sources: Array.from({ length: 9 }, (_, n) => source(n)) },
  ]) {
    assert.throws(() => parseLogStarted(bad), invalid, JSON.stringify(bad));
  }
});

const target: ResourceRef = {
  connectionId: "connection-a",
  group: "apps",
  version: "v1",
  resource: "deployments",
  namespace: "team-a",
  name: "web",
  uid: "dep-uid",
};
const pod = (name: string, uid: string, changes: Record<string, unknown> = {}) => ({
  reference: {
    connectionId: "connection-a",
    group: "",
    version: "v1",
    resource: "pods",
    namespace: "team-a",
    name,
    uid,
    ...changes,
  },
  containers: [
    { name: "app", kind: "container" },
    { name: "init-db", kind: "init" },
  ],
});
const found = (pods: unknown, changes: Record<string, unknown> = {}) => ({
  pods,
  truncated: false,
  note: null,
  ...changes,
});

test("discovered sources are Pods of the target's own connection and namespace with valid containers", () => {
  const ok = found([pod("web-1", "u1"), pod("web-2", "u2")]);
  assert.equal(parseDiscovered(ok, target).pods.length, 2);
  assert.equal(parseDiscovered(found([]), target).pods.length, 0);
  assert.equal(
    parseDiscovered(found([], { note: "sem seletor", truncated: true }), target).truncated,
    true,
  );
  const bad = /origens de logs incompatível/;
  for (const value of [
    null,
    {},
    found("x"),
    found([pod("web-1", "u1", { connectionId: "connection-b" })]),
    found([pod("web-1", "u1", { namespace: "team-b" })]),
    found([pod("web-1", "u1", { group: "apps" })]),
    found([pod("web-1", "u1", { version: "v2" })]),
    found([pod("web-1", "u1", { resource: "services" })]),
    found([pod("", "u1")]),
    found([pod("web-1", "")]),
    found([pod("web-1", "u1"), pod("web-2", "u1")]),
    found([{ ...pod("web-1", "u1"), containers: [{ name: "App", kind: "container" }] }]),
    found([{ ...pod("web-1", "u1"), containers: [{ name: "app", kind: "other" }] }]),
    found([{ ...pod("web-1", "u1"), containers: "app" }]),
    found(Array.from({ length: 51 }, (_, n) => pod(`web-${n}`, `u${n}`))),
    found([], { truncated: "yes" }),
    found([], { note: 3 }),
  ]) {
    assert.throws(() => parseDiscovered(value, target), bad, JSON.stringify(value));
  }
});

test("a line is shown and exported with its full origin, and a notice is marked as the reader's", () => {
  const sources = [source(0), source(1, { container: "sidecar" })];
  assert.equal(
    formatLogLine({ src: 1, text: "ready", notice: false }, sources),
    "[team-a/web-1/sidecar] ready",
  );
  assert.equal(
    formatLogLine({ src: 0, text: "reconectando", notice: true }, sources),
    "[team-a/web-0/app] ⚠ reconectando",
  );
  assert.equal(formatLogLine({ src: 5, text: "x", notice: false }, sources), "[origem?] x");
});
