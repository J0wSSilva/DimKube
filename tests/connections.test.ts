import assert from "node:assert/strict";
import { test } from "node:test";
import {
  aliasKey,
  connectionLabels,
  initialSelection,
  trustedSelection,
} from "../src/lib/connections.ts";
import type { ConnectionInfo } from "../src/types.ts";

const a: ConnectionInfo = {
  id: "connection-1",
  name: "prod",
  source: "team-a/config",
  trusted: false,
  current: false,
};
const b: ConnectionInfo = { ...a, id: "connection-2", source: "team-b/config", current: true };

test("same context names display their sources while unique names stay readable", () => {
  assert.deepEqual(connectionLabels([a]), { "connection-1": "prod" });
  const labels = connectionLabels([a, b]);
  assert.equal(labels[a.id], "prod · team-a/config");
  assert.equal(labels[b.id], "prod · team-b/config");
});

test("no current-context still allows an explicit first selection", () => {
  assert.deepEqual(initialSelection([]), []);
  assert.deepEqual(initialSelection([a]), [a.id]);
  assert.deepEqual(initialSelection([a, b]), [b.id]);
});

test("untrusted and deleted connections cannot enter a network query", () => {
  const connections = [a, { ...b, trusted: true }];
  assert.deepEqual(trustedSelection(connections, [a.id, b.id, "deleted"]), [b.id]);
  assert.deepEqual(trustedSelection([a, b], [a.id, b.id]), []);
});

test("connection names cannot overwrite object prototype lookups", () => {
  const labels = connectionLabels([{ ...a, id: "__proto__", name: "<script>" }]);
  assert.equal(Object.prototype.hasOwnProperty.call(labels, "__proto__"), true);
  assert.equal(labels["__proto__"], "<script>");
});

test("aliases survive session IDs, stay isolated by origin and never change connection identity", () => {
  const aliases = { [aliasKey(a)]: "Produção SP" };
  assert.equal(aliasKey({ ...a, id: "next-session" }), aliasKey(a));
  assert.equal(
    connectionLabels([{ ...a, id: "next-session" }, b], aliases)["next-session"],
    "Produção SP",
  );
  assert.equal(connectionLabels([a, b], aliases)[b.id], "prod");
  assert.equal(a.name, "prod");
  assert.deepEqual(trustedSelection([{ ...a, trusted: true }], [a.id]), [a.id]);
  assert.equal(connectionLabels([a], { [aliasKey(a)]: "  " })[a.id], "prod");
});

test("colliding aliases preserve original names and source labels", () => {
  const sameSource = { ...b, source: a.source, name: "staging" };
  const aliases = { [aliasKey(a)]: "Equipe", [aliasKey(sameSource)]: "Equipe" };
  const labels = connectionLabels([a, sameSource], aliases);
  assert.equal(labels[a.id], "Equipe · team-a/config · prod");
  assert.equal(labels[b.id], "Equipe · team-a/config · staging");
});

test("unavailable sources never enter queries even if a stale flag says trusted", () => {
  assert.deepEqual(
    trustedSelection([{ ...a, trusted: true, error: "Fonte indisponível" }], [a.id]),
    [],
  );
});
