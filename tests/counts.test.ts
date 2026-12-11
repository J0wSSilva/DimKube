// Run with: node --test "tests/*.test.ts"
import assert from "node:assert/strict";
import { test } from "node:test";
import { appendPage, countLabel, type ResultsByContext } from "../src/lib/resources.ts";
import type { ContextResult, ResourceRow } from "../src/types.ts";

const row = (name: string): ResourceRow => ({
  reference: null,
  uid: null,
  name,
  namespace: null,
  status: null,
  detail: null,
  ready: null,
  restarts: null,
  ageSeconds: null,
});

const rows = (count: number) => Array.from({ length: count }, (_, i) => row(`r${i}`));

const listed = (context: string, count: number, partial = false): ContextResult => ({
  context,
  ok: true,
  rows: rows(count),
  error: null,
  partial,
  denied: false,
  continuation: null,
});

const failed = (context: string, denied = false): ContextResult => ({
  context,
  ok: false,
  rows: [],
  error: "falha",
  partial: false,
  denied,
  continuation: null,
});

test("a partial list counts only received rows, never an assumed page limit", () => {
  // The server may return fewer items than requested.
  const results: ResultsByContext = { prod: listed("prod", 7340, true) };
  assert.equal(countLabel(results, ["prod"]), "7340+");
});

test("a complete list shows its exact count", () => {
  assert.equal(countLabel({ prod: listed("prod", 3) }, ["prod"]), "3");
  assert.equal(countLabel({ prod: listed("prod", 0) }, ["prod"]), "0");
});

test("one partial context makes the total a lower bound", () => {
  const results: ResultsByContext = {
    a: listed("a", 10000, true),
    b: listed("b", 50),
  };
  assert.equal(countLabel(results, ["a", "b"]), "10050+");
});

test("a partial context that is not selected does not count", () => {
  const results: ResultsByContext = {
    a: listed("a", 10000, true),
    b: listed("b", 50),
  };
  assert.equal(countLabel(results, ["b"]), "50");
});

test("failed and denied contexts make the received count incomplete", () => {
  const results: ResultsByContext = {
    a: listed("a", 4),
    b: failed("b"),
    c: failed("c", true),
  };
  assert.equal(countLabel(results, ["a", "b", "c"]), "4+");
});

test("a kind not listed for any selected context has no count", () => {
  assert.equal(countLabel({}, ["a", "b"]), null);
  assert.equal(countLabel({ a: listed("a", 1) }, ["b"]), null);
});

test("without a limit a partial list still ends in a plus", () => {
  const label = countLabel({ a: listed("a", 700, true) }, ["a"]);
  assert.ok(label?.endsWith("+"));
});

test("page errors retain received rows and retry cursor; success completes that connection", () => {
  const previous = { ...listed("a", 2, true), continuation: "page-1" };
  assert.equal(appendPage(previous, failed("a")), previous);
  const next = listed("a", 1);
  const merged = appendPage(previous, next);
  assert.equal(merged.rows.length, 3);
  assert.equal(merged.partial, false);
  assert.equal(merged.continuation, null);
  assert.equal(previous.rows.length, 2);
});

test("overlapping page identities are deduplicated without merging different targets", () => {
  const ref = {
    connectionId: "a",
    group: "",
    version: "v1",
    resource: "pods",
    namespace: "team",
    name: "web",
    uid: "first",
  };
  const first = { ...listed("a", 1, true), rows: [{ ...row("web"), reference: ref }] };
  const page = {
    ...listed("a", 0),
    rows: [first.rows[0], { ...first.rows[0], reference: { ...ref, uid: "recreated" } }],
  };
  const merged = appendPage(first, page);
  assert.equal(merged.rows.length, 2);
  assert.deepEqual(
    merged.rows.map((r) => r.reference?.uid),
    ["first", "recreated"],
  );
});
