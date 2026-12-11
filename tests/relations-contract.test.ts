import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseRelations } from "../src/lib/relations-contract.ts";
import type { ResourceRef } from "../src/types.ts";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/contracts/relations.json", import.meta.url), "utf8"),
);
const target: ResourceRef = fixture.reference;
const invalid = /incompatível/;
const fresh = () => structuredClone(fixture.response);

test("Rust wire fixture keeps owners and dependents with the identity of each found object", () => {
  const relations = parseRelations(fixture.response, target);
  assert.equal(relations.sections[0].items[0].state, "uid-mismatch");
  assert.equal(relations.sections[0].items[0].reference, null);
  assert.equal(relations.sections[1].items[0].reference?.resource, "replicasets");
  assert.equal(relations.sections[1].truncated, true);
});

test("relations of another object, connection or API are rejected before display", () => {
  for (const [field, value] of Object.entries({
    connectionId: "connection-b",
    group: "batch",
    version: "v2",
    resource: "statefulsets",
    namespace: "team-b",
    name: "other",
    uid: "recreated",
  })) {
    const response = fresh();
    response.reference[field] = value;
    assert.throws(() => parseRelations(response, target), invalid, field);
  }
});

test("a relation cannot point outside the target's namespace or claim a different identity", () => {
  const mutations: ((response: ReturnType<typeof fresh>) => void)[] = [
    (r) => (r.sections[1].items[0].namespace = "team-b"),
    (r) => (r.sections[1].items[0].reference.namespace = "team-b"),
    (r) => (r.sections[1].items[0].reference.name = "other"),
    (r) => (r.sections[1].items[0].reference.uid = "other"),
    (r) => (r.sections[1].items[0].reference.connectionId = "connection-b"),
    (r) => (r.sections[1].items[0].reference.version = ""),
    (r) => (r.sections[1].items[0].reference.resource = ""),
    (r) => (r.sections[1].items[0].reference = null),
    (r) => (r.sections[0].items[0].reference = r.sections[1].items[0].reference),
    (r) => (r.sections[0].items[0].state = "found"),
    (r) => (r.sections[1].items[0].state = "missing"),
    (r) => (r.sections[1].items[0].state = "invented"),
    (r) => (r.sections[1].items[0].via = "name-similarity"),
    (r) => (r.sections[1].items[0].controller = "yes"),
    (r) => (r.sections[1].items[0].kind = 3),
    (r) => (r.sections[1].items[0].uid = 3),
    (r) => (r.sections[1].items = Array.from({ length: 201 }, () => r.sections[1].items[0])),
  ];
  for (const [index, mutate] of mutations.entries()) {
    const response = fresh();
    mutate(response);
    assert.throws(() => parseRelations(response, target), invalid, String(index));
  }
});

test("a cluster-scoped related object has no namespace and can still be found", () => {
  const response = fresh();
  response.sections[0].items[0] = {
    kind: "Node",
    name: "node-1",
    namespace: null,
    uid: "node-uid",
    state: "found",
    via: "ownerReferences",
    controller: false,
    reference: {
      connectionId: "connection-a",
      group: "",
      version: "v1",
      resource: "nodes",
      namespace: null,
      name: "node-1",
      uid: "node-uid",
    },
  };
  assert.equal(parseRelations(response, target).sections[0].items[0].reference?.resource, "nodes");
});

test("sections are known, unique, consistent and a failed one lists nothing", () => {
  const mutations: ((response: ReturnType<typeof fresh>) => void)[] = [
    (r) => (r.sections = []),
    (r) => (r.sections = "none"),
    (r) => (r.sections[1].id = "owners"),
    (r) => (r.sections[1].id = "children"),
    (r) => (r.sections = [...r.sections, ...r.sections, ...r.sections]),
    (r) => (r.sections[0].truncated = "no"),
    (r) => (r.sections[0].note = 3),
    (r) => (r.sections[0].error = 3),
    (r) => (r.sections[0].denied = true),
    (r) => {
      r.sections[1].error = "Sem permissão";
      r.sections[1].denied = true;
    },
    (r) => {
      r.sections[0].error = "Falha";
      r.sections[0].items = [];
      r.sections[0].truncated = true;
    },
  ];
  for (const [index, mutate] of mutations.entries()) {
    const response = fresh();
    mutate(response);
    assert.throws(() => parseRelations(response, target), invalid, String(index));
  }
  const failed = fresh();
  failed.sections[1].items = [];
  failed.sections[1].truncated = false;
  failed.sections[1].error = "Sem permissão para listar replicasets neste escopo.";
  failed.sections[1].denied = true;
  assert.equal(parseRelations(failed, target).sections[1].denied, true);
  // Dependents and selections are only ever found objects with an openable reference.
  const missingDependent = fresh();
  missingDependent.sections[1].items[0].state = "unavailable";
  missingDependent.sections[1].items[0].reference = null;
  assert.throws(() => parseRelations(missingDependent, target), invalid);
});

test("malformed responses fail with a fixed diagnostic", () => {
  for (const bad of [null, undefined, [], "x", {}, { reference: target }, { sections: [] }]) {
    assert.throws(() => parseRelations(bad, target), {
      message: "Resposta de relações incompatível com o destino.",
    });
  }
});

// What a Pod spec names. A Secret is only a name; the others are read.
const REFERENCES = 2;

test("references keep a found ConfigMap with its identity and a Secret as a bare name", () => {
  const references = parseRelations(fixture.response, target).sections[REFERENCES];
  assert.equal(references.id, "references");
  assert.equal(references.items[0].reference?.resource, "configmaps");
  assert.equal(references.items[0].via, "spec.volumes");
  assert.equal(references.items[1].kind, "Secret");
  assert.equal(references.items[1].state, "skipped");
  assert.equal(references.items[1].reference, null);
  assert.equal(references.items[1].uid, null);
});

test("a reference cannot open a Secret, claim an owner, or come from another source", () => {
  const mutations: ((response: ReturnType<typeof fresh>) => void)[] = [
    // A Secret never carries an identity, a state other than skipped, or something to open.
    (r) => (r.sections[REFERENCES].items[1].state = "found"),
    (r) => (r.sections[REFERENCES].items[1].state = "missing"),
    (r) => (r.sections[REFERENCES].items[1].uid = "secret-uid"),
    (r) =>
      (r.sections[REFERENCES].items[1].reference = {
        ...r.sections[REFERENCES].items[0].reference,
        resource: "secrets",
        name: "web-tls",
      }),
    // Only the three readable kinds are found, and they are never "skipped".
    (r) => (r.sections[REFERENCES].items[0].state = "skipped"),
    (r) => (r.sections[REFERENCES].items[0].state = "uid-mismatch"),
    (r) => (r.sections[REFERENCES].items[0].kind = "Node"),
    (r) => (r.sections[REFERENCES].items[0].kind = "Deployment"),
    // A reference is no controller and no ownerReference.
    (r) => (r.sections[REFERENCES].items[0].controller = true),
    (r) => (r.sections[REFERENCES].items[0].via = "ownerReferences"),
    (r) => (r.sections[REFERENCES].items[0].via = "spec.containers"),
    // A found one still needs the exact identity.
    (r) => (r.sections[REFERENCES].items[0].reference = null),
    (r) => (r.sections[REFERENCES].items[0].namespace = "team-b"),
    (r) => (r.sections[REFERENCES].items[0].reference.namespace = "team-b"),
    (r) => (r.sections[REFERENCES].items[0].reference.uid = "other"),
    // The names of the spec belong to the references section only.
    (r) => (r.sections[1].items[0].via = "spec.volumes"),
    (r) => (r.sections[0].items[0].via = "spec.serviceAccountName"),
    (r) =>
      (r.sections[REFERENCES].items = Array.from(
        { length: 201 },
        () => r.sections[REFERENCES].items[0],
      )),
  ];
  for (const [index, mutate] of mutations.entries()) {
    const response = fresh();
    mutate(response);
    assert.throws(() => parseRelations(response, target), invalid, String(index));
  }
});

test("a reference that is missing, denied or unavailable has nothing to open and still parses", () => {
  for (const [kind, state, namespace] of [
    ["ServiceAccount", "missing", "team-a"],
    ["PersistentVolumeClaim", "denied", "team-a"],
    ["ConfigMap", "unavailable", null],
  ] as const) {
    const response = fresh();
    response.sections[REFERENCES].items = [
      {
        kind,
        name: "x",
        namespace,
        uid: null,
        state,
        via: "spec.containers.envFrom",
        controller: false,
        reference: null,
      },
    ];
    const items = parseRelations(response, target).sections[REFERENCES].items;
    assert.equal(items[0].state, state);
  }
});

test("a references section may fail alone or be cut, like the others", () => {
  const failed = fresh();
  failed.sections[REFERENCES].items = [];
  failed.sections[REFERENCES].error = "Sem permissão para descobrir a API.";
  failed.sections[REFERENCES].denied = true;
  assert.equal(parseRelations(failed, target).sections[REFERENCES].denied, true);
  const cut = fresh();
  cut.sections[REFERENCES].truncated = true;
  cut.sections[REFERENCES].note = "Referências com nome inválido foram ignoradas.";
  assert.equal(parseRelations(cut, target).sections[REFERENCES].truncated, true);
});
