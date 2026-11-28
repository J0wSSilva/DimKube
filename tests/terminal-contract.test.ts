import assert from "node:assert/strict";
import { test } from "node:test";
import {
  controllerReference,
  parseOpenedWorkload,
  parseShells,
  parseTerminalPoll,
} from "../src/lib/terminal-contract.ts";

const shell = (id: string, changes: Record<string, unknown> = {}) => ({
  id,
  label: id.toUpperCase(),
  path: "C:\\Program Files\\tools\\" + id + ".exe",
  default: false,
  ...changes,
});
const poll = (changes: Record<string, unknown> = {}) => ({
  seq: 3,
  state: "running",
  exitCode: null,
  signal: null,
  message: null,
  data: "aGk=",
  lost: 0,
  closed: false,
  ...changes,
});

test("the shells of the machine are known, unique, and one is the default", () => {
  const found = [shell("pwsh", { default: true }), shell("cmd"), shell("bash")];
  assert.deepEqual(parseShells(found), found);
  assert.deepEqual(parseShells([]), []);
  for (const bad of [
    null,
    {},
    "pwsh",
    [null],
    [shell("pwsh")],
    [shell("pwsh", { default: true }), shell("cmd", { default: true })],
    [shell("pwsh", { default: true }), shell("pwsh")],
    [shell("evil", { default: true })],
    [shell("pwsh", { default: true, label: "" })],
    [shell("pwsh", { default: true, label: 3 })],
    [shell("pwsh", { default: true, path: "" })],
    [shell("pwsh", { default: true, path: null })],
    [shell("pwsh", { default: 1 })],
  ]) {
    assert.throws(() => parseShells(bad), /inválida/, JSON.stringify(bad));
  }
});

test("a running terminal poll moves forward and carries valid base64", () => {
  assert.equal(parseTerminalPoll(poll(), 2).seq, 3);
  assert.doesNotThrow(() => parseTerminalPoll(poll({ data: "", seq: 2 }), 2));
  // Bytes that are not text are fine: they are base64.
  assert.doesNotThrow(() => parseTerminalPoll(poll({ data: "G1szMW3//g==" }), 2));
});

test("a terminal that is over says how", () => {
  const exited = poll({ state: "exited", exitCode: 7, closed: true, data: "" });
  assert.equal(parseTerminalPoll(exited, 3).exitCode, 7);
  assert.doesNotThrow(() =>
    parseTerminalPoll(
      poll({ state: "stopped", closed: true, message: "O terminal foi encerrado.", data: "" }),
      3,
    ),
  );
  assert.doesNotThrow(() =>
    parseTerminalPoll(poll({ state: "exited", signal: "SIGKILL", closed: true, data: "" }), 3),
  );
});

test("a poll that goes back, is not base64 or contradicts itself is refused", () => {
  for (const bad of [
    null,
    [],
    poll({ seq: 1 }),
    poll({ seq: 2.5 }),
    poll({ seq: "3" }),
    poll({ state: "paused" }),
    poll({ state: 1 }),
    poll({ exitCode: "0" }),
    poll({ exitCode: 1.5 }),
    poll({ signal: 9 }),
    poll({ message: 3 }),
    poll({ data: 3 }),
    poll({ data: "not base64!" }),
    poll({ data: "Zg=" }),
    poll({ lost: -1 }),
    poll({ lost: 1.5 }),
    poll({ closed: "yes" }),
    // A running terminal is neither closed nor has an exit code.
    poll({ closed: true }),
    poll({ exitCode: 0 }),
    // Output without the position moving.
    poll({ seq: 2, data: "aGk=" }),
  ]) {
    assert.throws(() => parseTerminalPoll(bad, 2), /inválida/, JSON.stringify(bad));
  }
});

const resource = (changes: Record<string, unknown> = {}) => ({
  connectionId: "a",
  group: "apps",
  version: "v1",
  resource: "deployments",
  namespace: "team-a",
  name: "web",
  uid: "uid-1",
  ...changes,
});

test("only the five controllers with a namespace get the Pod-picking shortcut", () => {
  for (const [group, plural] of [
    ["apps", "deployments"],
    ["apps", "statefulsets"],
    ["apps", "daemonsets"],
    ["apps", "replicasets"],
    ["batch", "jobs"],
  ]) {
    assert.equal(controllerReference(resource({ group, resource: plural })), true, plural);
  }
  for (const changes of [
    { group: "", resource: "pods" },
    { group: "batch", resource: "cronjobs" },
    { group: "", resource: "secrets" },
    { group: "", resource: "services" },
    { group: "example.com", resource: "deployments" },
    { version: "v1beta1" },
    { namespace: null },
  ]) {
    assert.equal(controllerReference(resource(changes)), false, JSON.stringify(changes));
  }
});

test("what a controller shortcut opened is a session and plain names", () => {
  const opened = { id: "pty-3", pod: "web-5d8c9f-abcde", container: "app" };
  assert.deepEqual(parseOpenedWorkload(opened), opened);
  for (const bad of [
    null,
    "pty-3",
    [],
    {},
    { ...opened, id: "term-1" },
    { ...opened, id: 3 },
    { ...opened, pod: "" },
    { ...opened, pod: "two words" },
    { ...opened, pod: "line\nbreak" },
    { ...opened, pod: "x".repeat(254) },
    { ...opened, container: null },
    { ...opened, container: "a\u0000b" },
  ]) {
    assert.throws(() => parseOpenedWorkload(bad), /inválida/, JSON.stringify(bad));
  }
});
