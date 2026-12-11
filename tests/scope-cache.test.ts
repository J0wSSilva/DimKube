import assert from "node:assert/strict";
import { test } from "node:test";
import { ScopeClock, nextLifecycle, scopeKey } from "../src/lib/scope-cache.ts";
import type { ResourceRow, WatchData } from "../src/types.ts";

const none = { exactName: "", labelSelector: "" };

test("every dimension of a scope separates its cache key", () => {
  const base = scopeKey("c1", "pods", "team-a", none);
  const keys = new Set([
    base,
    scopeKey("c2", "pods", "team-a", none),
    scopeKey("c1", "services", "team-a", none),
    scopeKey("c1", "cr:example.com/widgets", "team-a", none),
    scopeKey("c1", "pods", "team-b", none),
    scopeKey("c1", "pods", null, none),
    scopeKey("c1", "pods", "team-a", { exactName: "web", labelSelector: "" }),
    scopeKey("c1", "pods", "team-a", { exactName: "", labelSelector: "app=web" }),
  ]);
  assert.equal(keys.size, 8);
  // Separator characters cannot make two scopes collide.
  assert.notEqual(
    scopeKey("c1", "pods", "a", { exactName: "b", labelSelector: "" }),
    scopeKey("c1", "pods", "a", { exactName: "", labelSelector: "b" }),
  );
  assert.equal(scopeKey("c1", "pods", "team-a", none), base);
});

test("a list answer older than a newer list is refused, in any arrival order", () => {
  const clock = new ScopeClock();
  const key = scopeKey("c1", "pods", null, none);
  const first = clock.begin();
  const second = clock.begin();
  assert.equal(clock.acceptList("c1", key, second, false), true);
  assert.equal(clock.acceptList("c1", key, first, false), false);
  // In order, both are applied.
  const third = clock.begin();
  const fourth = clock.begin();
  assert.equal(clock.acceptList("c1", key, third, false), true);
  assert.equal(clock.acceptList("c1", key, fourth, false), true);
  // The same list can apply its own later pages.
  assert.equal(clock.acceptList("c1", key, fourth, false), true);
});

test("a slow list never overwrites what a healthy stream delivered meanwhile", () => {
  const clock = new ScopeClock();
  const key = scopeKey("c1", "pods", null, none);
  const requested = clock.begin();
  clock.applyLive(key);
  assert.equal(clock.acceptList("c1", key, requested, true), false);
  // A list requested after the live data is newer than it.
  const later = clock.begin();
  assert.equal(clock.acceptList("c1", key, later, true), true);
  // Live data after that supersedes it again.
  const pending = clock.begin();
  clock.applyLive(key);
  assert.equal(clock.acceptList("c1", key, pending, true), false);
});

test("while the stream is not live an older list is still the freshest data available", () => {
  const clock = new ScopeClock();
  const key = scopeKey("c1", "pods", null, none);
  const requested = clock.begin();
  clock.applyLive(key);
  // Reconnecting, stale or ended: the stream is no fresher than a list answered now.
  assert.equal(clock.acceptList("c1", key, requested, false), true);
  // But never an older list over a newer one.
  const older = clock.begin();
  const newer = clock.begin();
  assert.equal(clock.acceptList("c1", key, newer, false), true);
  assert.equal(clock.acceptList("c1", key, older, false), false);
});

test("scopes and connections order independently", () => {
  const clock = new ScopeClock();
  const pods = scopeKey("c1", "pods", null, none);
  const services = scopeKey("c1", "services", null, none);
  const other = scopeKey("c2", "pods", null, none);
  const [a, b] = [clock.begin(), clock.begin()];
  clock.applyLive(pods);
  const c = clock.begin();
  assert.equal(clock.acceptList("c1", services, a, true), true);
  assert.equal(clock.acceptList("c2", other, b, true), true);
  assert.equal(clock.acceptList("c1", pods, c, true), true);
});

test("invalidating a connection refuses what was in flight and forgets what was applied", () => {
  const clock = new ScopeClock();
  const mine = scopeKey("c1", "pods", null, none);
  const theirs = scopeKey("c2", "pods", null, none);
  const inFlight = clock.begin();
  const other = clock.begin();
  clock.applyLive(mine);
  clock.invalidate("c1");
  assert.equal(clock.acceptList("c1", mine, inFlight, false), false);
  // The other connection is untouched.
  assert.equal(clock.acceptList("c2", theirs, other, false), true);
  // A request made after the operation is accepted, even older than the forgotten live data.
  const after = clock.begin();
  assert.equal(clock.acceptList("c1", mine, after, true), true);
});

function row(uid: string, name = "web", namespace: string | null = "team-a"): ResourceRow {
  return {
    reference: null,
    uid,
    name,
    namespace,
    status: null,
    detail: null,
    ready: null,
    restarts: null,
    ageSeconds: null,
  };
}
const ref = { uid: "old", name: "web", namespace: "team-a" };
const snapshot = (...rows: ResourceRow[]): WatchData => ({ kind: "snapshot", rows });
const delta = (upserts: ResourceRow[], removed: string[] = []): WatchData => ({
  kind: "delta",
  upserts,
  removed,
});

test("a snapshot says whether the object is still there, replaced or gone", () => {
  assert.equal(nextLifecycle("present", snapshot(row("old")), ref), "present");
  assert.equal(nextLifecycle("present", snapshot(row("new")), ref), "replaced");
  assert.equal(nextLifecycle("present", snapshot(), ref), "removed");
  assert.equal(nextLifecycle("present", snapshot(row("other", "other")), ref), "removed");
  // Same name in another namespace is another object.
  assert.equal(nextLifecycle("present", snapshot(row("x", "web", "team-b")), ref), "removed");
  // A cluster-scoped target compares without namespace.
  const clusterRef = { uid: "old", name: "web", namespace: null };
  assert.equal(nextLifecycle("present", snapshot(row("new", "web", null)), clusterRef), "replaced");
});

test("deltas move an object to removed or replaced and never back to the old UID by name", () => {
  assert.equal(nextLifecycle("present", delta([row("old")]), ref), "present");
  assert.equal(nextLifecycle("present", delta([], ["old"]), ref), "removed");
  assert.equal(nextLifecycle("present", delta([row("new")], ["old"]), ref), "replaced");
  assert.equal(nextLifecycle("present", delta([row("new")]), ref), "replaced");
  // Unrelated changes keep the state, whatever it was.
  assert.equal(nextLifecycle("present", delta([row("x", "other")]), ref), "present");
  assert.equal(nextLifecycle("removed", delta([row("x", "other")]), ref), "removed");
  assert.equal(nextLifecycle("replaced", delta([], ["x"]), ref), "replaced");
  // The old UID reappearing (an upsert of it) is present again.
  assert.equal(nextLifecycle("removed", delta([row("old")]), ref), "present");
  // An object removed and then named again by a new UID is another object (a replacement),
  // so the tab says that and never takes the new values; unrelated rows change nothing.
  assert.equal(nextLifecycle("removed", delta([row("new")]), ref), "replaced");
  assert.equal(nextLifecycle("removed", delta([row("x", "other")]), ref), "removed");
  // Once replaced it stays replaced, whatever the new object does, and only its own UID undoes it.
  assert.equal(nextLifecycle("replaced", delta([row("newer")]), ref), "replaced");
  assert.equal(nextLifecycle("replaced", delta([], ["new"]), ref), "replaced");
  assert.equal(nextLifecycle("replaced", snapshot(), ref), "removed");
  assert.equal(nextLifecycle("replaced", delta([row("old")]), ref), "present");
});
