import assert from "node:assert/strict";
import { test } from "node:test";
import { resourceRefKey, resourceRowKey, type TableRow } from "../src/lib/resources.ts";
import type { ResourceRef } from "../src/types.ts";

const ref: ResourceRef = {
  connectionId: "connection-a",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team",
  name: "api",
  uid: "uid-before",
};

test("every target dimension separates selection and cache keys", () => {
  for (const change of [
    { connectionId: "connection-b" },
    { group: "custom.io" },
    { version: "v2" },
    { resource: "services" },
    { namespace: "other" },
    { namespace: null },
    { name: "other" },
    { uid: "uid-after" },
  ])
    assert.notEqual(resourceRefKey(ref), resourceRefKey({ ...ref, ...change }));
});

test("separator characters and field insertion order cannot change target identity", () => {
  assert.notEqual(
    resourceRefKey({ ...ref, connectionId: "a/b", namespace: "c" }),
    resourceRefKey({ ...ref, connectionId: "a", namespace: "b/c" }),
  );
  assert.equal(
    resourceRefKey(ref),
    resourceRefKey({
      uid: ref.uid,
      name: ref.name,
      namespace: ref.namespace,
      resource: ref.resource,
      version: ref.version,
      group: ref.group,
      connectionId: ref.connectionId,
    }),
  );
});

test("row selection uses the backend reference and incomplete metadata has no target", () => {
  const row: TableRow = {
    reference: ref,
    context: ref.connectionId,
    uid: ref.uid,
    name: ref.name,
    namespace: ref.namespace,
    status: null,
    detail: null,
    ready: null,
    restarts: null,
    ageSeconds: null,
  };
  assert.equal(resourceRowKey(row), resourceRefKey(ref));
  assert.equal(resourceRowKey({ ...row, reference: null }), null);
});
