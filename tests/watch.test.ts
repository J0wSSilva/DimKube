import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyWatchData,
  parsePoll,
  parseStarted,
  WATCH_LABELS,
} from "../src/lib/watch-contract.ts";
import { catalogRule, customRule } from "../src/lib/resource-contract.ts";
import type { ResourceRow, WatchPoll } from "../src/types.ts";

const rule = catalogRule("pods", "team-a", "api");
const row: ResourceRow = {
  uid: "u1",
  name: "api",
  namespace: "team-a",
  status: "Running",
  detail: null,
  ready: "1/1",
  restarts: 0,
  ageSeconds: 1,
  reference: {
    connectionId: "c",
    group: "",
    version: "v1",
    resource: "pods",
    namespace: "team-a",
    name: "api",
    uid: "u1",
  },
};
const snapshot: WatchPoll = {
  seq: 1,
  phase: "live",
  attempt: 0,
  message: null,
  phaseSince: 1,
  lastSync: 1,
  data: { kind: "snapshot", rows: [row] },
  closed: false,
};

test("watch start and poll pin handles, phases, sequence and complete scope identity", () => {
  assert.deepEqual(parseStarted({ id: "watch-1" }), { id: "watch-1" });
  for (const bad of [null, {}, { id: "private/path" }, { id: 1 }, { id: "watch-1234567890123456" }])
    assert.throws(() => parseStarted(bad));
  assert.equal(parsePoll(snapshot, "c", rule, 0), snapshot);
  for (const [field, value] of Object.entries({
    connectionId: "other",
    group: "apps",
    version: "v2",
    resource: "secrets",
    namespace: "elsewhere",
    name: "other",
    uid: "old",
  })) {
    const changed = structuredClone(snapshot);
    if (changed.data?.kind === "snapshot")
      Object.assign(changed.data.rows[0].reference!, { [field]: value });
    assert.throws(() => parsePoll(changed, "c", rule, 0));
  }
  for (const patch of [
    { seq: 0 },
    { seq: -1 },
    { seq: 1.5 },
    { phase: "unknown" },
    { attempt: -1 },
    { attempt: 0.1 },
    { message: 1 },
    { phaseSince: NaN },
    { lastSync: "now" },
    { closed: true },
    { data: undefined },
    { data: { kind: "other" } },
    { data: { kind: "snapshot", rows: [row, row] } },
    { data: { kind: "snapshot", rows: [{ ...row, name: "other" }] } },
    { data: { kind: "snapshot", rows: [{ ...row, uid: null, reference: null }] } },
  ])
    assert.throws(() => parsePoll({ ...snapshot, ...patch }, "c", rule, 0));
  assert.throws(() => parsePoll(null, "c", rule, 0));
  const unchanged = { ...snapshot, data: null };
  assert.equal(parsePoll(unchanged, "c", rule, 1), unchanged);
  for (const [phase, label] of Object.entries(WATCH_LABELS)) {
    assert.ok(label);
    const value = {
      ...snapshot,
      phase,
      data: null,
      closed: ["partial", "denied", "unavailable", "stopped"].includes(phase),
    };
    assert.equal(parsePoll(value, "c", rule, 0), value);
  }
});

test("watch delta rejects malformed changes and accepts a discovered custom scope", () => {
  const delta = { ...snapshot, data: { kind: "delta", upserts: [row], removed: ["old"] } };
  assert.equal(parsePoll(delta, "c", rule, 0), delta);
  for (const data of [
    { kind: "delta", upserts: null, removed: [] },
    { kind: "delta", upserts: [], removed: [""] },
    { kind: "delta", upserts: [], removed: [5] },
    { kind: "delta", upserts: [], removed: ["x".repeat(129)] },
    { kind: "snapshot", rows: "bad" },
  ])
    assert.throws(() => parsePoll({ ...snapshot, data }, "c", rule, 0));
  const api = {
    group: "example.com",
    version: "v1",
    plural: "widgets",
    kind: "Widget",
    scope: "Cluster" as const,
    servedVersions: ["v1"],
  };
  const custom = structuredClone(snapshot);
  if (custom.data?.kind === "snapshot") {
    custom.data.rows[0].namespace = null;
    Object.assign(custom.data.rows[0].reference!, {
      group: api.group,
      resource: api.plural,
      namespace: null,
    });
  }
  assert.equal(parsePoll(custom, "c", customRule(api, "ignored"), 0), custom);
});

test("watch snapshots replace; deltas apply by UID and a late delete preserves a recreation", () => {
  assert.deepEqual(applyWatchData([row], { kind: "snapshot", rows: [] }), []);
  const recreated = { ...row, uid: "u2", reference: { ...row.reference!, uid: "u2" } };
  let rows = applyWatchData([row], { kind: "delta", upserts: [recreated], removed: [] });
  assert.deepEqual(rows, [recreated]);
  rows = applyWatchData(rows, { kind: "delta", upserts: [], removed: ["u1"] });
  assert.deepEqual(rows, [recreated]);
  assert.deepEqual(applyWatchData(rows, { kind: "delta", upserts: [], removed: ["u2"] }), []);
  const other = { ...row, uid: "u3", name: "a", namespace: "other" };
  assert.equal(
    applyWatchData([other], {
      kind: "delta",
      upserts: [row, { ...row, uid: null }],
      removed: [],
    })[0],
    other,
  );
  const nameless = { ...row, uid: "u4", name: null, namespace: null };
  assert.equal(
    applyWatchData([row], { kind: "delta", upserts: [nameless], removed: [] })[0],
    nameless,
  );
});
