import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseResourceDetail } from "../src/lib/resource-detail-contract.ts";
import {
  catalogKind,
  parseCustomResults,
  parseResourceResults,
} from "../src/lib/resource-contract.ts";
import {
  crdTarget,
  customTargetFromKey,
  customViewKey,
  filterRows,
  type TableRow,
  validCustomTarget,
} from "../src/lib/resources.ts";
import type { ListCustomRequest, ResourceRef } from "../src/types.ts";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/contracts/custom-resource-list.json", import.meta.url), "utf8"),
);
const request: ListCustomRequest = fixture.request;
const parse = (response: unknown, changed: ListCustomRequest = request) =>
  parseCustomResults(response, changed);
const invalid = /incompatível/;

test("Rust wire fixture keeps the resolved API next to the rows and isolates a failed connection", () => {
  const results = parse(fixture.response);
  assert.equal(results[0].api?.version, "v1");
  assert.equal(results[0].rows[0].reference?.group, "example.com");
  assert.equal(results[0].rows[0].reference?.resource, "widgets");
  assert.equal(results[0].partial, true);
  assert.equal(results[1].api, null);
  assert.equal(results[1].denied, true);
});

test("custom references must name the resolved group, version and plural of their own connection", () => {
  for (const [field, value] of Object.entries({
    connectionId: "connection-b",
    group: "other.com",
    version: "v2",
    resource: "gadgets",
    namespace: "other",
    name: "other",
    uid: "recreated",
  })) {
    const response = structuredClone(fixture.response);
    response[0].rows[0].reference[field] = value;
    assert.throws(() => parse(response), invalid, field);
  }
  const absent = structuredClone(fixture.response);
  absent[0].rows[0].reference = null;
  assert.throws(() => parse(absent), invalid);
});

test("the resolved API must match the requested target and be self-consistent", () => {
  for (const change of [
    { group: "other.com" },
    { plural: "gadgets" },
    { version: "" },
    { version: "V1" },
    { version: "v1/x" },
    { kind: "" },
    { kind: "Wid get" },
    { kind: 3 },
    { scope: "namespaced" },
    { scope: "Both" },
    { scope: null },
    { servedVersions: [] },
    { servedVersions: ["v2"] },
    { servedVersions: ["v1", "v1"] },
    { servedVersions: ["v1", 2] },
    { servedVersions: Array.from({ length: 9 }, (_, n) => (n === 0 ? "v1" : `v${n + 1}`)) },
    { servedVersions: "v1" },
  ]) {
    const response = structuredClone(fixture.response);
    Object.assign(response[0].api, change);
    assert.throws(() => parse(response), invalid, JSON.stringify(change));
  }
  const noApi = structuredClone(fixture.response);
  delete noApi[0].api;
  assert.throws(() => parse(noApi), invalid);
  // An answered list without a resolved API, or rows without one, cannot happen.
  const nullApi = structuredClone(fixture.response);
  nullApi[0].api = null;
  assert.throws(() => parse(nullApi), invalid);
  const rowsWithoutApi = structuredClone(fixture.response);
  rowsWithoutApi[1].rows = structuredClone(fixture.response[0].rows);
  assert.throws(() => parse(rowsWithoutApi), invalid);
});

test("the scope of the resolved API decides namespace handling for rows and references", () => {
  const cluster = structuredClone(fixture.response);
  cluster[0].api.scope = "Cluster";
  // A cluster-scoped API cannot return namespaced rows.
  assert.throws(() => parse(cluster), invalid);
  cluster[0].rows[0].namespace = null;
  cluster[0].rows[0].reference.namespace = null;
  const rows = parse(cluster)[0].rows;
  assert.equal(rows[0].reference?.namespace, null);
  // A namespaced API must honor the requested namespace and name it in the reference.
  const other = structuredClone(fixture.response);
  other[0].rows[0].namespace = "team-b";
  other[0].rows[0].reference.namespace = "team-b";
  assert.throws(() => parse(other), invalid);
  assert.equal(parse(other, { ...request, namespace: null })[0].rows[0].namespace, "team-b");
  const missing = structuredClone(fixture.response);
  missing[0].rows[0].namespace = null;
  assert.throws(() => parse(missing, { ...request, namespace: null }), invalid);
  missing[0].rows[0].reference = null;
  assert.equal(parse(missing, { ...request, namespace: null })[0].rows[0].reference, null);
});

test("an exact-name query rejects other rows and unknown names never enter the cache", () => {
  const named = { ...request, query: { exactName: "w1", labelSelector: "" } };
  assert.equal(parse(fixture.response, named)[0].rows.length, 1);
  assert.throws(
    () => parse(fixture.response, { ...named, query: { exactName: "w2", labelSelector: "" } }),
    invalid,
  );
});

test("malformed, duplicated and foreign custom outcomes fail with a fixed diagnostic", () => {
  for (const bad of [
    null,
    {},
    [],
    [fixture.response[0], fixture.response[0]],
    [{ ...fixture.response[0], context: "foreign" }, fixture.response[1]],
    [{ ...fixture.response[0], ok: false }, fixture.response[1]],
  ]) {
    assert.throws(() => parse(bad), {
      message: "Resposta de recursos incompatível com a consulta.",
    });
  }
});

test("catalog listings reject a resolved API and custom listings are parsed only by their own contract", () => {
  const catalog = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/crd-list.json", import.meta.url), "utf8"),
  );
  const withApi = structuredClone(catalog.response);
  withApi[0].api = fixture.response[0].api;
  assert.throws(() => parseResourceResults(withApi, catalog.request), invalid);
  assert.throws(() => parseCustomResults(catalog.response, request), invalid);
});

test("custom targets are DNS names and view keys round-trip only valid ones", () => {
  const target = { group: "example.com", plural: "widgets" };
  assert.equal(customViewKey(target), "cr:example.com/widgets");
  assert.deepEqual(customTargetFromKey(customViewKey(target)), target);
  assert.equal(customTargetFromKey("pods"), null);
  for (const key of [
    "cr:",
    "cr:example.com",
    "cr:example.com/",
    "cr:/widgets",
    "cr:example.com/widgets/extra",
    "cr:Example.com/widgets",
    "cr:example.com/wid gets",
    "cr:example..com/widgets",
  ] as const) {
    assert.equal(customTargetFromKey(key), null, key);
  }
  assert.equal(validCustomTarget({ group: "a".repeat(63) + ".com", plural: "w" }), true);
  assert.equal(validCustomTarget({ group: "a".repeat(64) + ".com", plural: "w" }), false);
  assert.equal(validCustomTarget({ group: "example.com", plural: "-w" }), false);
  assert.equal(validCustomTarget({ group: "", plural: "w" }), false);
  assert.equal(
    validCustomTarget({
      group: `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(55)}`,
      plural: "widget",
    }),
    false,
  );
});

function crdRow(name: string, overrides: Partial<TableRow> = {}): TableRow {
  return {
    context: "connection-a",
    reference: {
      connectionId: "connection-a",
      group: "apiextensions.k8s.io",
      version: "v1",
      resource: "customresourcedefinitions",
      namespace: null,
      name,
      uid: "crd-uid",
    },
    uid: "crd-uid",
    name,
    namespace: null,
    status: "Estabelecido",
    detail: null,
    ready: null,
    restarts: null,
    ageSeconds: null,
    ...overrides,
  };
}

test("a CRD row stands for the plural.group it is named after, nothing else", () => {
  assert.deepEqual(crdTarget(crdRow("widgets.example.com")), {
    plural: "widgets",
    group: "example.com",
  });
  assert.deepEqual(crdTarget(crdRow("things.a.b.example.io")), {
    plural: "things",
    group: "a.b.example.io",
  });
  for (const name of ["widgets", ".example.com", "widgets.", "Widgets.example.com", "w..x"]) {
    assert.equal(crdTarget(crdRow(name)), null, name);
  }
  assert.equal(crdTarget(crdRow("widgets.example.com", { reference: null })), null);
  const foreign = crdRow("widgets.example.com");
  foreign.reference!.group = "example.com";
  assert.equal(crdTarget(foreign), null);
  const pod = crdRow("widgets.example.com");
  pod.reference!.resource = "pods";
  assert.equal(crdTarget(pod), null);
});

test("the namespace filter keeps cluster-wide custom rows and filters namespaced ones", () => {
  const rows = [
    crdRow("a", { namespace: null }),
    crdRow("b", { namespace: "team-a" }),
    crdRow("c", { namespace: "team-b" }),
  ];
  const names = (list: TableRow[]) => list.map((row) => row.name);
  assert.deepEqual(names(filterRows(rows, "cr:example.com/widgets", "team-a", "")), ["a", "b"]);
  assert.deepEqual(names(filterRows(rows, "cr:example.com/widgets", null, "")), ["a", "b", "c"]);
  // A catalog kind keeps its own rule: no namespace never matches a selected namespace.
  assert.deepEqual(names(filterRows(rows, "pods", "team-a", "")), ["b"]);
});

const widget: ResourceRef = {
  connectionId: "connection-a",
  group: "example.com",
  version: "v1",
  resource: "widgets",
  namespace: "team-a",
  name: "w1",
  uid: "w1-uid",
};
const involved = {
  apiVersion: "example.com/v1",
  kind: "Widget",
  name: "w1",
  namespace: "team-a",
  uid: "w1-uid",
};
function widgetDetail(changes: Record<string, unknown> = {}) {
  return {
    reference: widget,
    kind: "Widget",
    yaml: "kind: Widget\n",
    metadata: { name: "w1", namespace: "team-a", uid: "w1-uid" },
    conditions: [{ type: "Ready", status: "True" }],
    events: [{ reason: "Drift", involvedObject: involved }],
    eventsError: null,
    eventsPartial: false,
    ...changes,
  };
}

test("a custom detail is accepted for its own reference, kind and events only", () => {
  assert.equal(parseResourceDetail(widgetDetail(), widget).kind, "Widget");
  // The kind is only known from the response for a custom API, so it is required.
  for (const bad of [
    widgetDetail({ kind: undefined }),
    widgetDetail({ kind: "" }),
    widgetDetail({ kind: "Wid get" }),
    widgetDetail({ kind: 3 }),
    widgetDetail({ events: [{ involvedObject: { ...involved, kind: "Gadget" } }] }),
    widgetDetail({ events: [{ involvedObject: { ...involved, apiVersion: "example.com/v2" } }] }),
    widgetDetail({ events: [{ involvedObject: { ...involved, uid: "other" } }] }),
    widgetDetail({ events: [{ involvedObject: { ...involved, namespace: "team-b" } }] }),
    widgetDetail({ events: [{ involvedObject: { ...involved, name: "w2" } }] }),
    widgetDetail({ metadata: { name: "w1", namespace: "team-a", uid: "recreated" } }),
    widgetDetail({ reference: { ...widget, version: "v2" } }),
    widgetDetail({ reference: { ...widget, connectionId: "connection-b" } }),
  ]) {
    assert.throws(() => parseResourceDetail(bad, widget), /incompatível/, JSON.stringify(bad));
  }
});

test("a custom plural never borrows the kind of a catalog resource of the same name", () => {
  const pods = { ...widget, resource: "pods", group: "example.com" };
  const custom = widgetDetail({
    reference: pods,
    kind: "Pod",
    events: [{ involvedObject: { ...involved, kind: "Pod" } }],
  });
  assert.equal(parseResourceDetail(custom, pods).kind, "Pod");
  // The catalog Pods keep their pinned kind, whatever the response claims.
  const core = { ...widget, resource: "pods", group: "", version: "v1" };
  const catalog = widgetDetail({
    reference: core,
    kind: "Widget",
    events: [{ involvedObject: { ...involved, apiVersion: "v1", kind: "Widget" } }],
  });
  assert.throws(() => parseResourceDetail(catalog, core), /incompatível/);
  const legit = widgetDetail({
    reference: core,
    kind: "Pod",
    events: [{ involvedObject: { ...involved, apiVersion: "v1", kind: "Pod" } }],
  });
  assert.equal(parseResourceDetail(legit, core).kind, "Pod");
  // A catalog resource of an unpinned version is custom, so it cannot reuse the Pod kind.
  const otherVersion = { ...core, version: "v2" };
  assert.throws(
    () =>
      parseResourceDetail(
        widgetDetail({
          reference: otherVersion,
          kind: "Pod",
          events: [{ involvedObject: { ...involved, apiVersion: "v2", kind: "Pod" } }],
        }),
        otherVersion,
      ),
    /incompatível/,
  );
});

test("catalogKind recognizes only the exact pinned API of each kind", () => {
  assert.equal(
    catalogKind({ group: "apps", version: "v1", resource: "deployments" }),
    "deployments",
  );
  assert.equal(catalogKind({ group: "", version: "v1", resource: "pods" }), "pods");
  for (const ref of [
    { group: "apps", version: "v1beta1", resource: "deployments" },
    { group: "extensions", version: "v1", resource: "deployments" },
    { group: "example.com", version: "v1", resource: "widgets" },
    { group: "", version: "v1", resource: "leases" },
  ]) {
    assert.equal(catalogKind(ref), null, JSON.stringify(ref));
  }
});
