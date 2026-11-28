import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseResourceResults } from "../src/lib/resource-contract.ts";
import type { ListResourcesRequest } from "../src/types.ts";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/contracts/resource-list.json", import.meta.url), "utf8"),
);
const request: ListResourcesRequest = {
  kind: "deployments",
  contexts: ["connection-a", "connection-b"],
  namespace: "team-a",
};

test("Rust wire fixture preserves full reference, partial success and isolated denial", () => {
  assert.deepEqual(fixture.request, request);
  const results = parseResourceResults(fixture.response, request);
  assert.equal(results[0].rows[0].reference?.group, "apps");
  assert.equal(results[0].partial, true);
  assert.equal(results[1].denied, true);
});

test("incompatible references cannot enter resource selection or caches", () => {
  for (const [field, value] of Object.entries({
    connectionId: "connection-b",
    group: "",
    version: "v2",
    resource: "pods",
    namespace: "other",
    name: "other",
    uid: "recreated",
  })) {
    const response = structuredClone(fixture.response);
    response[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(response, request), /incompatível/);
  }
  const absent = structuredClone(fixture.response);
  absent[0].rows[0].reference = null;
  assert.throws(() => parseResourceResults(absent, request), /incompatível/);
});

test("malformed, duplicated and foreign outcomes fail with a fixed diagnostic", () => {
  for (const invalid of [
    null,
    {},
    [],
    [fixture.response[0], fixture.response[0]],
    [{ ...fixture.response[0], context: "foreign" }, fixture.response[1]],
    [{ ...fixture.response[0], ok: false }, fixture.response[1]],
  ]) {
    assert.throws(() => parseResourceResults(invalid, request), {
      message: "Resposta de recursos incompatível com a consulta.",
    });
  }
});

test("missing UID stays displayable without a selectable reference", () => {
  const response = structuredClone(fixture.response);
  response[0].rows[0].uid = null;
  response[0].rows[0].reference = null;
  assert.equal(parseResourceResults(response, request)[0].rows[0].reference, null);
});

test("namespace resources have cluster scope and a namespace query cannot leak other rows", () => {
  const response = structuredClone(fixture.response);
  const row = response[0].rows[0];
  row.namespace = row.reference.namespace = "other";
  assert.throws(() => parseResourceResults(response, request), /incompatível/);
  row.reference.group = "";
  row.reference.resource = "namespaces";
  const clusterRequest: ListResourcesRequest = { ...request, kind: "namespaces", namespace: null };
  assert.throws(() => parseResourceResults(response, clusterRequest), /incompatível/);
  row.namespace = row.reference.namespace = null;
  assert.equal(
    parseResourceResults(response, clusterRequest)[0].rows[0].reference?.namespace,
    null,
  );
});

test("continuations require partial success and exact-name queries reject mismatched rows", () => {
  for (const continuation of [undefined, 1, ""]) {
    const response = structuredClone(fixture.response);
    response[0].continuation = continuation;
    assert.throws(() => parseResourceResults(response, request), /incompatível/);
  }
  const valid = structuredClone(fixture.response);
  valid[0].continuation = "page-1";
  assert.equal(parseResourceResults(valid, request)[0].continuation, "page-1");
  valid[0].partial = false;
  assert.throws(() => parseResourceResults(valid, request), /incompatível/);
  const denied = structuredClone(fixture.response);
  denied[1].continuation = "page-2";
  assert.throws(() => parseResourceResults(denied, request), /incompatível/);
  assert.throws(
    () =>
      parseResourceResults(fixture.response, {
        ...request,
        query: { exactName: "other", labelSelector: "" },
      }),
    /incompatível/,
  );
});

test("StatefulSet wire fixture pins apps/v1 and rejects foreign API or namespace", () => {
  const sts = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/statefulset-list.json", import.meta.url), "utf8"),
  );
  assert.equal(parseResourceResults(sts.response, sts.request)[0].rows[0].ready, "2/3");
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "deployments",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(sts.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, sts.request), /incompatível/);
  }
});

test("ReplicaSet wire fixture pins apps/v1 and rejects foreign API or namespace", () => {
  const sts = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/replicaset-list.json", import.meta.url), "utf8"),
  );
  assert.equal(parseResourceResults(sts.response, sts.request)[0].rows[0].ready, "2/3");
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "deployments",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(sts.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, sts.request), /incompatível/);
  }
});

test("DaemonSet wire fixture pins apps/v1 and rejects foreign API or namespace", () => {
  const sts = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/daemonset-list.json", import.meta.url), "utf8"),
  );
  assert.equal(parseResourceResults(sts.response, sts.request)[0].rows[0].ready, "2/3");
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "deployments",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(sts.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, sts.request), /incompatível/);
  }
});

test("Job wire fixture pins batch/v1 and rejects foreign API or namespace", () => {
  const sts = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/job-list.json", import.meta.url), "utf8"),
  );
  assert.equal(parseResourceResults(sts.response, sts.request)[0].rows[0].status, "Complete");
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "deployments",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(sts.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, sts.request), /incompatível/);
  }
});

test("CronJob wire fixture pins batch/v1 and rejects foreign API or namespace", () => {
  const sts = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/cronjob-list.json", import.meta.url), "utf8"),
  );
  assert.equal(parseResourceResults(sts.response, sts.request)[0].rows[0].status, "Suspensos");
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "deployments",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(sts.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, sts.request), /incompatível/);
  }
});

test("Node contract ignores namespace selection and rejects namespaced identity", () => {
  const fixture = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/node-list.json", import.meta.url), "utf8"),
  );
  const results = parseResourceResults(fixture.response, fixture.request);
  assert.equal(results[0].rows[0].reference?.namespace, null);
  assert.equal(results[0].rows[0].reference?.group, "");
  assert.equal(results[1].denied, true);
  for (const field of ["namespace", "group", "resource", "uid"]) {
    const foreign = structuredClone(fixture.response);
    foreign[0].rows[0].reference[field] = "other";
    assert.throws(() => parseResourceResults(foreign, fixture.request), /incompatível/);
  }
  const foreign = structuredClone(fixture.response);
  foreign[0].rows[0].namespace = "team-a";
  assert.throws(() => parseResourceResults(foreign, fixture.request), /incompatível/);
});

test("EndpointSlice wire fixture pins discovery.k8s.io/v1 and rejects foreign API or namespace", () => {
  const sts = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/endpointslice-list.json", import.meta.url), "utf8"),
  );
  assert.equal(parseResourceResults(sts.response, sts.request)[0].rows[0].status, "IPv6");
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "deployments",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(sts.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, sts.request), /incompatível/);
  }
});

test("Ingress wire fixture pins networking.k8s.io/v1 and rejects foreign API or namespace", () => {
  const sts = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/ingress-list.json", import.meta.url), "utf8"),
  );
  assert.equal(parseResourceResults(sts.response, sts.request)[0].rows[0].status, "nginx");
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "deployments",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(sts.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, sts.request), /incompatível/);
  }
});

test("NetworkPolicy wire fixture pins networking.k8s.io/v1 and rejects foreign API or namespace", () => {
  const sts = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/networkpolicy-list.json", import.meta.url), "utf8"),
  );
  assert.equal(
    parseResourceResults(sts.response, sts.request)[0].rows[0].status,
    "Ingress, Egress",
  );
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "deployments",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(sts.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, sts.request), /incompatível/);
  }
});

test("ConfigMap wire fixture pins core/v1 and rejects foreign API or namespace", () => {
  const sts = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/configmap-list.json", import.meta.url), "utf8"),
  );
  assert.equal(parseResourceResults(sts.response, sts.request)[0].rows[0].status, "Sim");
  for (const [field, value] of Object.entries({
    group: "apps",
    version: "v1beta1",
    resource: "deployments",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(sts.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, sts.request), /incompatível/);
  }
});

test("Secret metadata-only rows pin core/v1 identity and isolated denial without values", () => {
  const secret = structuredClone(fixture);
  secret.request.kind = "secrets";
  const row = secret.response[0].rows[0];
  Object.assign(row.reference, { group: "", resource: "secrets" });
  Object.assign(row, { status: null, detail: null, ready: null, restarts: null });
  const results = parseResourceResults(secret.response, secret.request);
  assert.equal(results[1].denied, true);
  assert.equal(results[0].rows[0].status, null);
  assert.equal(results[0].rows[0].detail, null);
  for (const [field, value] of Object.entries({
    group: "apps",
    version: "v2",
    resource: "configmaps",
    namespace: null,
    uid: "recreated",
  })) {
    const changed = structuredClone(secret.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, secret.request), /incompatível/);
  }
});

test("ServiceAccount wire fixture pins core/v1 and rejects foreign API or namespace", () => {
  const sts = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/serviceaccount-list.json", import.meta.url), "utf8"),
  );
  assert.equal(parseResourceResults(sts.response, sts.request)[0].rows[0].status, "Sim");
  for (const [field, value] of Object.entries({
    group: "apps",
    version: "v1beta1",
    resource: "deployments",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(sts.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, sts.request), /incompatível/);
  }
});

test("PVC wire fixture pins core/v1 and rejects foreign API or namespace", () => {
  const pvc = JSON.parse(
    readFileSync(
      new URL("./fixtures/contracts/persistentvolumeclaim-list.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(parseResourceResults(pvc.response, pvc.request)[0].rows[0].status, "Bound");
  for (const [field, value] of Object.entries({
    group: "apps",
    version: "v1beta1",
    resource: "persistentvolumes",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(pvc.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, pvc.request), /incompatível/);
  }
});

test("PV contract is cluster-scoped, ignores namespace selection and rejects namespaced identity", () => {
  const fixture = JSON.parse(
    readFileSync(
      new URL("./fixtures/contracts/persistentvolume-list.json", import.meta.url),
      "utf8",
    ),
  );
  const results = parseResourceResults(fixture.response, fixture.request);
  assert.equal(results[0].rows[0].status, "Bound");
  assert.equal(results[0].rows[0].reference?.namespace, null);
  assert.equal(results[0].rows[0].reference?.resource, "persistentvolumes");
  assert.equal(results[1].denied, true);
  for (const field of ["namespace", "group", "resource", "uid"]) {
    const foreign = structuredClone(fixture.response);
    foreign[0].rows[0].reference[field] = "other";
    assert.throws(() => parseResourceResults(foreign, fixture.request), /incompatível/);
  }
  const foreign = structuredClone(fixture.response);
  foreign[0].rows[0].namespace = "team-a";
  assert.throws(() => parseResourceResults(foreign, fixture.request), /incompatível/);
});

test("StorageClass contract pins storage.k8s.io/v1, ignores namespace and rejects namespaced identity", () => {
  const fixture = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/storageclass-list.json", import.meta.url), "utf8"),
  );
  const results = parseResourceResults(fixture.response, fixture.request);
  assert.equal(results[0].rows[0].status, "Sim");
  assert.equal(results[0].rows[0].reference?.namespace, null);
  assert.equal(results[0].rows[0].reference?.group, "storage.k8s.io");
  assert.equal(results[1].denied, true);
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "persistentvolumes",
    namespace: "team-a",
    uid: "other",
  })) {
    const foreign = structuredClone(fixture.response);
    foreign[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(foreign, fixture.request), /incompatível/);
  }
  const foreign = structuredClone(fixture.response);
  foreign[0].rows[0].namespace = "team-a";
  assert.throws(() => parseResourceResults(foreign, fixture.request), /incompatível/);
});

test("HPA wire fixture pins autoscaling/v2 and rejects foreign API or namespace", () => {
  const sts = JSON.parse(
    readFileSync(
      new URL("./fixtures/contracts/horizontalpodautoscaler-list.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(parseResourceResults(sts.response, sts.request)[0].rows[0].status, "Ativa");
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1",
    resource: "deployments",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(sts.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, sts.request), /incompatível/);
  }
});

test("PDB wire fixture pins policy/v1 and rejects foreign API or namespace", () => {
  const pdb = JSON.parse(
    readFileSync(
      new URL("./fixtures/contracts/poddisruptionbudget-list.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(parseResourceResults(pdb.response, pdb.request)[0].rows[0].status, "1");
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "horizontalpodautoscalers",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(pdb.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, pdb.request), /incompatível/);
  }
});

test("Role wire fixture pins rbac.authorization.k8s.io/v1 and rejects foreign API or namespace", () => {
  const role = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/role-list.json", import.meta.url), "utf8"),
  );
  assert.equal(parseResourceResults(role.response, role.request)[0].rows[0].status, "2");
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "clusterroles",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(role.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, role.request), /incompatível/);
  }
});

test("ClusterRole contract pins rbac.authorization.k8s.io/v1, ignores namespace and rejects namespaced identity", () => {
  const clusterRole = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/clusterrole-list.json", import.meta.url), "utf8"),
  );
  const rows = parseResourceResults(clusterRole.response, clusterRole.request)[0].rows;
  assert.equal(rows[0].status, "3");
  assert.equal(rows[0].reference?.namespace, null);
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "roles",
    namespace: "team-a",
    uid: "other",
  })) {
    const changed = structuredClone(clusterRole.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, clusterRole.request), /incompatível/);
  }
  const namespacedRow = structuredClone(clusterRole.response);
  namespacedRow[0].rows[0].namespace = "team-a";
  assert.throws(() => parseResourceResults(namespacedRow, clusterRole.request), /incompatível/);
});

test("RoleBinding contract pins rbac.authorization.k8s.io/v1, namespaced identity and rejects foreign API or scope", () => {
  const binding = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/rolebinding-list.json", import.meta.url), "utf8"),
  );
  const rows = parseResourceResults(binding.response, binding.request)[0].rows;
  assert.equal(rows[0].status, "3");
  assert.equal(rows[0].reference?.namespace, "team-a");
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "roles",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(binding.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, binding.request), /incompatível/);
  }
});

test("ClusterRoleBinding contract pins rbac.authorization.k8s.io/v1, ignores namespace and rejects namespaced identity", () => {
  const binding = JSON.parse(
    readFileSync(
      new URL("./fixtures/contracts/clusterrolebinding-list.json", import.meta.url),
      "utf8",
    ),
  );
  const rows = parseResourceResults(binding.response, binding.request)[0].rows;
  assert.equal(rows[0].status, "3");
  assert.equal(rows[0].reference?.namespace, null);
  for (const [field, value] of Object.entries({
    group: "",
    version: "v1beta1",
    resource: "rolebindings",
    namespace: "team-a",
    uid: "other",
  })) {
    const changed = structuredClone(binding.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, binding.request), /incompatível/);
  }
  const namespacedRow = structuredClone(binding.response);
  namespacedRow[0].rows[0].namespace = "team-a";
  assert.throws(() => parseResourceResults(namespacedRow, binding.request), /incompatível/);
});

test("Event contract pins core v1, namespaced identity and rejects cluster identity or foreign groups", () => {
  const events = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/event-list.json", import.meta.url), "utf8"),
  );
  const rows = parseResourceResults(events.response, events.request)[0].rows;
  assert.equal(rows[0].status, "Warning");
  assert.equal(rows[0].reference?.namespace, "team-a");
  assert.doesNotMatch(JSON.stringify(rows), /message/i);
  for (const [field, value] of Object.entries({
    group: "events.k8s.io",
    version: "v1beta1",
    resource: "nodes",
    namespace: null,
    uid: "other",
  })) {
    const changed = structuredClone(events.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, events.request), /incompatível/);
  }
  const namespaceless = structuredClone(events.response);
  namespaceless[0].rows[0].namespace = null;
  assert.throws(() => parseResourceResults(namespaceless, events.request), /incompatível/);
});

test("CRD contract pins apiextensions.k8s.io/v1, ignores namespace and rejects namespaced identity or foreign groups", () => {
  const crds = JSON.parse(
    readFileSync(new URL("./fixtures/contracts/crd-list.json", import.meta.url), "utf8"),
  );
  const rows = parseResourceResults(crds.response, crds.request)[0].rows;
  assert.equal(rows[0].status, "Estabelecido");
  assert.equal(rows[0].reference?.namespace, null);
  assert.equal(rows[0].namespace, null);
  assert.doesNotMatch(JSON.stringify(rows), /webhook|schema|caBundle/i);
  for (const [field, value] of Object.entries({
    group: "example.com",
    version: "v1beta1",
    resource: "widgets",
    namespace: "team-a",
    uid: "other",
  })) {
    const changed = structuredClone(crds.response);
    changed[0].rows[0].reference[field] = value;
    assert.throws(() => parseResourceResults(changed, crds.request), /incompatível/);
  }
  const namespacedRow = structuredClone(crds.response);
  namespacedRow[0].rows[0].namespace = "team-a";
  assert.throws(() => parseResourceResults(namespacedRow, crds.request), /incompatível/);
});

const CLUSTER_CLASS_FIXTURES = JSON.parse(
  readFileSync(new URL("./fixtures/contracts/cluster-class-lists.json", import.meta.url), "utf8"),
) as Record<string, { request: unknown; response: any[]; items: unknown[] }>;
const CLUSTER_CLASS_APIS: Record<string, [string, string]> = {
  ingressclasses: ["networking.k8s.io", "v1"],
  priorityclasses: ["scheduling.k8s.io", "v1"],
  runtimeclasses: ["node.k8s.io", "v1"],
  csidrivers: ["storage.k8s.io", "v1"],
  csinodes: ["storage.k8s.io", "v1"],
  volumeattachments: ["storage.k8s.io", "v1"],
  volumeattributesclasses: ["storage.k8s.io", "v1"],
  certificatesigningrequests: ["certificates.k8s.io", "v1"],
  validatingwebhookconfigurations: ["admissionregistration.k8s.io", "v1"],
  mutatingwebhookconfigurations: ["admissionregistration.k8s.io", "v1"],
  validatingadmissionpolicies: ["admissionregistration.k8s.io", "v1"],
  validatingadmissionpolicybindings: ["admissionregistration.k8s.io", "v1"],
};

test("the cluster-scoped class contracts pin their API, ignore namespaces and tell denied from empty", () => {
  assert.deepEqual(Object.keys(CLUSTER_CLASS_FIXTURES), Object.keys(CLUSTER_CLASS_APIS));
  for (const [kind, [group, version]] of Object.entries(CLUSTER_CLASS_APIS)) {
    const fixture = CLUSTER_CLASS_FIXTURES[kind];
    const results = parseResourceResults(fixture.response, fixture.request as never);
    const reference = results[0].rows[0].reference;
    assert.deepEqual(
      [reference?.group, reference?.version, reference?.resource, reference?.namespace],
      [group, version, kind, null],
      kind,
    );
    assert.equal(results[0].rows[0].namespace, null, kind);
    assert.ok(results[0].ok && !results[0].denied, kind);
    assert.ok(!results[1].ok && results[1].denied && results[1].rows.length === 0, kind);
    assert.equal(results[1].error, `Sem permissão para listar ${kind}.`);
    // Whatever else the foreign identity changes, the listing is refused.
    for (const [field, value] of Object.entries({
      group: group === "storage.k8s.io" ? "networking.k8s.io" : "storage.k8s.io",
      version: "v1beta1",
      resource: "persistentvolumes",
      namespace: "team-a",
      uid: "other",
      name: "other",
    })) {
      const foreign = structuredClone(fixture.response);
      foreign[0].rows[0].reference[field] = value;
      assert.throws(
        () => parseResourceResults(foreign, fixture.request as never),
        /incompatível/,
        `${kind} ${field}`,
      );
    }
    const namespaced = structuredClone(fixture.response);
    namespaced[0].rows[0].namespace = "team-a";
    assert.throws(
      () => parseResourceResults(namespaced, fixture.request as never),
      /incompatível/,
      kind,
    );
    // An empty list is an answer; a list that came back with another kind's request is not.
    const empty = structuredClone(fixture.response);
    empty[0].rows = [];
    assert.equal(parseResourceResults(empty, fixture.request as never)[0].rows.length, 0, kind);
    const other = Object.keys(CLUSTER_CLASS_APIS).find((name) => name !== kind)!;
    assert.throws(
      () => parseResourceResults(fixture.response, CLUSTER_CLASS_FIXTURES[other].request as never),
      /incompatível/,
      kind,
    );
  }
});

const NAMESPACED_FIXTURES = JSON.parse(
  readFileSync(new URL("./fixtures/contracts/namespaced-lists.json", import.meta.url), "utf8"),
) as Record<string, { request: any; response: any[]; items: unknown[] }>;
const NAMESPACED_APIS: Record<string, [string, string]> = {
  leases: ["coordination.k8s.io", "v1"],
  limitranges: ["", "v1"],
  resourcequotas: ["", "v1"],
  podtemplates: ["", "v1"],
};

test("the namespaced contracts pin their API, keep the namespace and tell denied from empty", () => {
  assert.deepEqual(Object.keys(NAMESPACED_FIXTURES), Object.keys(NAMESPACED_APIS));
  for (const [kind, [group, version]] of Object.entries(NAMESPACED_APIS)) {
    const fixture = NAMESPACED_FIXTURES[kind];
    const results = parseResourceResults(fixture.response, fixture.request as never);
    const reference = results[0].rows[0].reference;
    assert.deepEqual(
      [reference?.group, reference?.version, reference?.resource, reference?.namespace],
      [group, version, kind, "team-a"],
      kind,
    );
    assert.equal(results[0].rows[0].namespace, "team-a", kind);
    assert.ok(results[0].ok && !results[0].denied, kind);
    assert.ok(!results[1].ok && results[1].denied && results[1].rows.length === 0, kind);
    assert.equal(results[1].error, `Sem permissão para listar ${kind}.`);
    // Whatever else the foreign identity changes, the listing is refused.
    for (const [field, value] of Object.entries({
      group: group === "" ? "coordination.k8s.io" : "",
      version: "v1beta1",
      resource: "configmaps",
      namespace: "team-b",
      uid: "other",
      name: "other",
    })) {
      const foreign = structuredClone(fixture.response);
      foreign[0].rows[0].reference[field] = value;
      assert.throws(
        () => parseResourceResults(foreign, fixture.request as never),
        /incompatível/,
        `${kind} ${field}`,
      );
    }
    // A namespaced row lives in the namespace asked for, and has one: neither a cluster-wide row
    // nor a row of another namespace is accepted.
    for (const namespace of [null, "team-b"]) {
      const moved = structuredClone(fixture.response);
      moved[0].rows[0].namespace = namespace;
      moved[0].rows[0].reference.namespace = namespace;
      assert.throws(
        () => parseResourceResults(moved, fixture.request as never),
        /incompatível/,
        `${kind} ${namespace}`,
      );
    }
    // Across all namespaces the row keeps its own namespace.
    const everywhere = { ...fixture.request, namespace: null };
    assert.equal(parseResourceResults(fixture.response, everywhere as never)[0].rows.length, 1);
    // An empty list is an answer; a list that came back with another kind's request is not.
    const empty = structuredClone(fixture.response);
    empty[0].rows = [];
    assert.equal(parseResourceResults(empty, fixture.request as never)[0].rows.length, 0, kind);
    const other = Object.keys(NAMESPACED_APIS).find((name) => name !== kind)!;
    assert.throws(
      () => parseResourceResults(fixture.response, NAMESPACED_FIXTURES[other].request as never),
      /incompatível/,
      kind,
    );
  }
});

test("the labels of a row are optional, text only and at most 64", () => {
  const withLabels = (labels: unknown) => {
    const response = structuredClone(fixture.response);
    response[0].rows[0].labels = labels;
    return response;
  };
  const parsed = parseResourceResults(withLabels({ app: "web", "a/b": "" }), request);
  assert.deepEqual(parsed[0].rows[0].labels, { app: "web", "a/b": "" });
  const none = structuredClone(fixture.response);
  delete none[0].rows[0].labels;
  assert.equal(parseResourceResults(none, request)[0].rows[0].labels, undefined);
  const many = Object.fromEntries(Array.from({ length: 64 }, (_, n) => [`k${n}`, "v"]));
  assert.doesNotThrow(() => parseResourceResults(withLabels(many), request));
  for (const bad of [
    null,
    "app=web",
    ["app"],
    7,
    { app: 1 },
    { app: null },
    { app: { nested: "x" } },
    { ...many, extra: "v" },
  ])
    assert.throws(() => parseResourceResults(withLabels(bad), request), /incompatível/);
});
