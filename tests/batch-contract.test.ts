import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_BATCH,
  batchPhrase,
  batchable,
  parseBatchPoll,
  parseBatchStarted,
} from "../src/lib/batch-contract.ts";

const reference = (resource: string) => ({
  connectionId: "a",
  group: "",
  version: "v1",
  resource,
  namespace: "team",
  name: "web",
  uid: "uid-1",
});
const outcome = (state: string, changes: Record<string, unknown> = {}) => ({
  state,
  message: "mensagem",
  details: [],
  resourceVersion: null,
  ...changes,
});
const item = (index: number, state = "deleted", changes: Record<string, unknown> = {}) => ({
  index,
  resource: "pods",
  namespace: "team",
  name: "p" + index,
  outcome: outcome(state),
  ...changes,
});
const poll = (changes: Record<string, unknown> = {}) => ({
  results: [item(0), item(1)],
  total: 2,
  done: true,
  cancelled: false,
  ...changes,
});

test("a batch is limited and only some kinds can be part of it", () => {
  assert.equal(MAX_BATCH, 50);
  assert.equal(batchable(reference("pods")), true);
  assert.equal(batchable(reference("secrets")), true);
  assert.equal(batchable(reference("namespaces")), false);
  assert.equal(batchable(reference("customresourcedefinitions")), false);
  assert.equal(batchable(null), false);
  assert.equal(batchPhrase(3), "excluir 3");
});

test("a started batch has an id and the size that was asked for", () => {
  assert.deepEqual(parseBatchStarted({ id: "batch-1", total: 3 }, 3), { id: "batch-1", total: 3 });
  for (const bad of [
    null,
    [],
    {},
    { id: "", total: 3 },
    { id: 1, total: 3 },
    { id: "x", total: 2 },
    { id: "x" },
  ]) {
    assert.throws(() => parseBatchStarted(bad, 3), /inválida/, JSON.stringify(bad));
  }
});

test("a poll lists consecutive items from where it was asked and is done only when all are in", () => {
  assert.equal(parseBatchPoll(poll(), 0, 2).results.length, 2);
  // From the middle.
  assert.equal(parseBatchPoll(poll({ results: [item(1)] }), 1, 2).done, true);
  // Not done yet.
  assert.equal(parseBatchPoll(poll({ results: [item(0)], done: false }), 0, 2).done, false);
  // Nothing new.
  assert.doesNotThrow(() => parseBatchPoll(poll({ results: [], done: false }), 0, 2));
  assert.doesNotThrow(() => parseBatchPoll(poll({ results: [], done: true }), 2, 2));
});

test("a poll that skips, repeats or contradicts itself is refused", () => {
  for (const bad of [
    null,
    [],
    poll({ total: 3 }),
    poll({ results: {} }),
    poll({ done: "yes" }),
    poll({ cancelled: undefined }),
    // Indices must follow `after`.
    poll({ results: [item(1), item(2)] }),
    poll({ results: [item(0), item(0)] }),
    poll({ results: [item(0), item(2)] }),
    // Done without every item, or every item without done.
    poll({ results: [item(0)], done: true }),
    poll({ done: false }),
    // Fields of an item.
    poll({ results: [null, item(1)] }),
    poll({ results: [item(0, "deleted", { name: "" }), item(1)] }),
    poll({ results: [item(0, "deleted", { resource: 3 }), item(1)] }),
    poll({ results: [item(0, "deleted", { namespace: 3 }), item(1)] }),
    poll({ results: [item(0, "deleted", { outcome: null }), item(1)] }),
    poll({ results: [item(0, "success"), item(1)] }),
    // A dry-run state never comes from a delete, and a refusal carries no version.
    poll({
      results: [
        item(0, "failed", { outcome: outcome("failed", { resourceVersion: "7" }) }),
        item(1),
      ],
    }),
    // Skipped only in a batch that was stopped.
    poll({ results: [item(0), item(1, "skipped")] }),
  ]) {
    assert.throws(() => parseBatchPoll(bad, 0, 2), /inválida/, JSON.stringify(bad)?.slice(0, 90));
  }
  assert.doesNotThrow(() =>
    parseBatchPoll(poll({ results: [item(0), item(1, "skipped")], cancelled: true }), 0, 2),
  );
});
