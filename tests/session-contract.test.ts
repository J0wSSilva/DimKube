import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  EMPTY_SESSION,
  MAX_SELECTED,
  MAX_TABS,
  parseSessionView,
  planRestore,
  restoredRow,
  sessionOk,
  snapshotSession,
  type SessionInput,
} from "../src/lib/session-contract.ts";
import type { ConnectionInfo, SavedSession, SessionView } from "../src/types.ts";

// The memory of the screen between runs. The rules are the backend's (`session_state.rs`);
// the cases below are read by its tests too, so both sides answer the same for every one of them.

type Case = { name: string; set?: Record<string, unknown>; tab?: Record<string, unknown> };
const cases = JSON.parse(readFileSync("tests/fixtures/contracts/session-cases.json", "utf8")) as {
  base: SavedSession;
  valid: Case[];
  invalid: Case[];
};

function build(entry: Case): SavedSession {
  const session = structuredClone(cases.base) as unknown as Record<string, unknown>;
  Object.assign(session, structuredClone(entry.set ?? {}));
  if (entry.tab) Object.assign((session.tabs as Record<string, unknown>[])[0], entry.tab);
  return session as unknown as SavedSession;
}

const view = (session: SavedSession, over: Partial<SessionView> = {}): SessionView => ({
  remember: true,
  session,
  dropped: 0,
  problem: null,
  ...over,
});

test("the shared cases: every valid one passes and every invalid one is refused", () => {
  assert.ok(cases.valid.length >= 6 && cases.invalid.length >= 25);
  for (const entry of cases.valid) assert.equal(sessionOk(build(entry)), true, entry.name);
  for (const entry of cases.invalid) assert.equal(sessionOk(build(entry)), false, entry.name);
});

test("the limits are the backend ones", () => {
  const tab = (n: number) => ({ ...cases.base.tabs[0], name: `p${n}`, uid: String(n) });
  const full = { ...cases.base, active: { kind: "list" } } as SavedSession;
  full.tabs = Array.from({ length: MAX_TABS }, (_, n) => tab(n));
  assert.equal(sessionOk(full), true);
  full.tabs = Array.from({ length: MAX_TABS + 1 }, (_, n) => tab(n));
  assert.equal(sessionOk(full), false);
  const many = { ...cases.base, tabs: [], active: { kind: "list" } } as SavedSession;
  many.selected = Array.from({ length: MAX_SELECTED }, (_, n) => JSON.stringify(["s", String(n)]));
  assert.equal(sessionOk(many), true);
  many.selected.push(JSON.stringify(["s", "x"]));
  assert.equal(sessionOk(many), false);
  const twice = { ...cases.base, tabs: [cases.base.tabs[0], cases.base.tabs[0]] } as SavedSession;
  assert.equal(sessionOk(twice), false);
});

test("the answer of the backend is read strictly", () => {
  const good = view(cases.base);
  assert.deepEqual(parseSessionView(structuredClone(good)), good);
  assert.deepEqual(parseSessionView(view(EMPTY_SESSION)), view(EMPTY_SESSION));
  const problem = { kind: "newer", message: "Arquivo mais novo." } as const;
  assert.deepEqual(parseSessionView(view(EMPTY_SESSION, { problem, dropped: 2 })).problem, problem);

  const withSession = (over: Record<string, unknown>) => ({
    ...good,
    session: { ...cases.base, ...over },
  });
  const broken: [string, unknown][] = [
    ["not an object", null],
    ["array", []],
    ["missing field", { remember: true, session: cases.base, dropped: 0 }],
    ["extra field", { ...good, extra: 1 }],
    ["remember not a boolean", { ...good, remember: "yes" }],
    ["dropped negative", { ...good, dropped: -1 }],
    ["dropped fractional", { ...good, dropped: 1.5 }],
    ["problem kind unknown", { ...good, problem: { kind: "odd", message: "x" } }],
    ["problem message empty", { ...good, problem: { kind: "newer", message: "" } }],
    ["problem message huge", { ...good, problem: { kind: "newer", message: "x".repeat(1001) } }],
    ["session not an object", { ...good, session: [] }],
    ["session extra field", withSession({ secret: "x" })],
    ["session missing field", withSession({ tabs: undefined })],
    ["tab extra field", withSession({ tabs: [{ ...cases.base.tabs[0], spec: {} }] })],
    ["tab content as a field", withSession({ tabs: [{ ...cases.base.tabs[0], yaml: "x" }] })],
    ["custom shape", withSession({ custom: { group: "a.io" } })],
    ["active unknown", withSession({ active: { kind: "terminal" } })],
    ["active index negative", withSession({ active: { kind: "detail", index: -1 } })],
    ["active index fractional", withSession({ active: { kind: "detail", index: 0.5 } })],
    ["active extra field", withSession({ active: { kind: "list", index: 0 } })],
    ["rule broken inside", withSession({ namespace: "A/B" })],
  ];
  for (const [name, value] of broken)
    assert.throws(() => parseSessionView(value), /Resposta de sessão inválida/, name);
});

// --- from the screen to a session and back ---------------------------------------------------------

const connection = (id: string, name: string, source = "/home/a b/.kube/config"): ConnectionInfo =>
  ({ id, name, source, trusted: true, current: false, error: null }) as unknown as ConnectionInfo;

const prod = connection("connection-7", "prod");
const stage = connection("connection-9", "stage", "/work/other");
const keyOf = (row: ConnectionInfo) => JSON.stringify([row.source, row.name]);

const ref = (connectionId: string, name: string, uid: string) => ({
  connectionId,
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "shop" as string | null,
  name,
  uid,
});

const input = (over: Partial<SessionInput> = {}): SessionInput => ({
  connections: [prod, stage],
  selectedContexts: ["connection-7", "connection-9"],
  namespace: "shop",
  kind: "deployments",
  custom: null,
  tools: [],
  tabs: [
    { id: "detail-tab-1", reference: ref("connection-7", "api-0", "aaa-1") },
    { id: "detail-tab-2", reference: ref("connection-9", "api-1", "bbb-2") },
  ],
  activeTab: "detail-tab-2",
  ...over,
});

test("a snapshot names connections by source and name, never by the id of this run", () => {
  const saved = snapshotSession(input());
  assert.deepEqual(saved.selected, [keyOf(prod), keyOf(stage)]);
  assert.deepEqual(
    saved.tabs.map((tab) => tab.connection),
    [keyOf(prod), keyOf(stage)],
  );
  assert.deepEqual(saved.active, { kind: "detail", index: 1 });
  assert.equal(JSON.stringify(saved).includes("connection-7"), false);
  assert.equal(JSON.stringify(saved).includes("detail-tab"), false);
  assert.equal(sessionOk(saved), true);
});

test("a snapshot leaves out what it cannot name or what breaks a rule, and never sends content", () => {
  const saved = snapshotSession(
    input({
      selectedContexts: ["connection-7", "gone", "connection-7"],
      namespace: "Not A Namespace",
      tabs: [
        { id: "a", reference: ref("gone", "x", "1") },
        { id: "b", reference: ref("connection-7", "../x", "2") },
        { id: "c", reference: ref("connection-7", "ok", "3") },
        { id: "d", reference: ref("connection-7", "ok", "3") },
      ],
      activeTab: "c",
    }),
  );
  assert.deepEqual(saved.selected, [keyOf(prod)]);
  assert.equal(saved.namespace, null);
  assert.deepEqual(
    saved.tabs.map((tab) => tab.name),
    ["ok"],
  );
  assert.deepEqual(saved.active, { kind: "detail", index: 0 });
  // Only the identity fields exist on a tab.
  assert.deepEqual(Object.keys(saved.tabs[0]).sort(), [
    "connection",
    "group",
    "name",
    "namespace",
    "resource",
    "uid",
    "version",
  ]);
  assert.equal(sessionOk(saved), true);
});

test("a snapshot never exceeds the limits", () => {
  const rows = Array.from({ length: MAX_SELECTED + 10 }, (_, n) => connection(`c${n}`, `n${n}`));
  const tabs = Array.from({ length: MAX_TABS + 10 }, (_, n) => ({
    id: `t${n}`,
    reference: ref("c0", `p${n}`, String(n)),
  }));
  const saved = snapshotSession(
    input({ connections: rows, selectedContexts: rows.map((r) => r.id), tabs, activeTab: "t3" }),
  );
  assert.equal(saved.selected.length, MAX_SELECTED);
  assert.equal(saved.tabs.length, MAX_TABS);
  assert.equal(sessionOk(saved), true);
  // A focus on a tab that did not fit goes to the table.
  const late = snapshotSession(
    input({ connections: rows, selectedContexts: ["c0"], tabs, activeTab: `t${MAX_TABS + 2}` }),
  );
  assert.deepEqual(late.active, { kind: "list" });
});

test("tools come back only when open, and the focus on a closed tool goes to the table", () => {
  const open = snapshotSession(input({ tools: ["preferences"], activeTab: "preferences" }));
  assert.deepEqual(open.tools, ["preferences"]);
  assert.deepEqual(open.active, { kind: "tool", name: "preferences" });
  const closed = snapshotSession(input({ tools: [], activeTab: "preferences" }));
  assert.deepEqual(closed.active, { kind: "list" });
  const both = snapshotSession(input({ tools: ["preferences", "port-forwards"] }));
  assert.deepEqual(both.tools, ["port-forwards", "preferences"]);
  assert.equal(snapshotSession(input({ activeTab: "namespace-tab" })).active.kind, "list");
});

test("a custom type is kept only with a group", () => {
  assert.deepEqual(
    snapshotSession(input({ custom: { group: "a.io", plural: "widgets" } })).custom,
    {
      group: "a.io",
      plural: "widgets",
    },
  );
  assert.equal(snapshotSession(input({ custom: { group: "", plural: "widgets" } })).custom, null);
  assert.equal(snapshotSession(input({ custom: { group: "A", plural: "w" } })).custom, null);
});

test("restoring matches connections by source and name even when their ids changed", () => {
  const saved = snapshotSession(input());
  const next = [
    connection("connection-1", "stage", "/work/other"),
    connection("connection-2", "prod"),
  ];
  const plan = planRestore(view(saved), next)!;
  assert.deepEqual(plan.selected, ["connection-2", "connection-1"]);
  assert.deepEqual(
    plan.tabs.map((tab) => [tab.row.reference!.connectionId, tab.row.context, tab.row.name]),
    [
      ["connection-2", "connection-2", "api-0"],
      ["connection-1", "connection-1", "api-1"],
    ],
  );
  assert.deepEqual(plan.active, { kind: "detail", index: 1 });
  assert.equal(plan.skipped, 0);
  assert.equal(plan.kind, "deployments");
  assert.equal(plan.namespace, "shop");
});

test("a restored tab is its identity and nothing else", () => {
  const row = restoredRow(ref("connection-2", "api-0", "aaa-1"));
  assert.deepEqual(row, {
    reference: ref("connection-2", "api-0", "aaa-1"),
    uid: "aaa-1",
    name: "api-0",
    namespace: "shop",
    status: null,
    detail: null,
    ready: null,
    restarts: null,
    ageSeconds: null,
    context: "connection-2",
  });
});

test("a connection that is gone takes its tabs with it, the count says so, and the focus follows", () => {
  const saved = snapshotSession(input());
  const onlyStage = [connection("connection-5", "stage", "/work/other")];
  const plan = planRestore(view(saved, { dropped: 2 }), onlyStage)!;
  assert.deepEqual(plan.selected, ["connection-5"]);
  assert.deepEqual(
    plan.tabs.map((tab) => tab.row.name),
    ["api-1"],
  );
  // 2 the backend dropped + the selection of prod + the tab of prod.
  assert.equal(plan.skipped, 4);
  assert.deepEqual(plan.active, { kind: "detail", index: 0 });

  const noOne = planRestore(view(saved), [connection("connection-1", "other", "/x")])!;
  assert.deepEqual(noOne.selected, []);
  assert.deepEqual(noOne.tabs, []);
  assert.deepEqual(noOne.active, { kind: "list" });
});

test("a focus on a tab of a gone connection falls back to the table", () => {
  const saved = snapshotSession(input({ activeTab: "detail-tab-1" }));
  const plan = planRestore(view(saved), [connection("connection-5", "stage", "/work/other")])!;
  assert.deepEqual(plan.active, { kind: "list" });
});

test("an unknown table falls back to Pods and is counted", () => {
  const plan = planRestore(
    view({ ...cases.base, kind: "no-such-kind", tabs: [], active: { kind: "list" } }),
    [prod],
  )!;
  assert.equal(plan.kind, "pods");
  assert.equal(plan.skipped, 1);
});

test("nothing is restored when there is nothing saved, the memory is off, or the read failed", () => {
  assert.equal(planRestore(null, [prod]), null);
  assert.equal(planRestore(view(cases.base, { remember: false }), [prod]), null);
  const empty = planRestore(view(EMPTY_SESSION), [prod])!;
  assert.deepEqual(empty.selected, []);
  assert.deepEqual(empty.tabs, []);
  assert.equal(empty.skipped, 0);
});

test("a saved tool comes back as it was", () => {
  const plan = planRestore(
    view({ ...cases.base, active: { kind: "tool", name: "preferences" }, tools: ["preferences"] }),
    [prod],
  )!;
  assert.deepEqual(plan.tools, ["preferences"]);
  assert.deepEqual(plan.active, { kind: "tool", name: "preferences" });
});
