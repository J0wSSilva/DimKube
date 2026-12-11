import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCreateOutcome, parseCreateReview, parseOutcome } from "../src/lib/edit-contract.ts";

const target = (changes: Record<string, unknown> = {}) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  name: "web",
  namespace: "team-a",
  scope: "namespaced",
  ...changes,
});
const added = (path: string, after: string, changes: Record<string, unknown> = {}) => ({
  path,
  op: "added",
  before: null,
  after,
  masked: false,
  ignored: false,
  ...changes,
});
const review = (changes: Record<string, unknown> = {}) => ({
  valid: true,
  changed: true,
  issues: [],
  changes: [added("metadata.name", '"web"')],
  changesTruncated: false,
  sensitive: false,
  target: target(),
  ...changes,
});
const outcome = (changes: Record<string, unknown> = {}) => ({
  state: "valid",
  message: "O servidor aceitou o YAML (dry-run). Nada foi gravado.",
  details: [],
  resourceVersion: null,
  created: null,
  target: target(),
  ...changes,
});
const made = (changes: Record<string, unknown> = {}) =>
  outcome({
    state: "applied",
    resourceVersion: "501",
    created: { name: "web", uid: "uid-new" },
    ...changes,
  });

test("a valid review of a creation names the target it would create", () => {
  const parsed = parseCreateReview(review());
  assert.equal(parsed.target?.name, "web");
  assert.equal(parsed.target?.namespace, "team-a");
  // A cluster-scoped type has no namespace; a custom resource's scope is only known to the server.
  assert.doesNotThrow(() =>
    parseCreateReview(review({ target: target({ scope: "cluster", namespace: null }) })),
  );
  assert.doesNotThrow(() =>
    parseCreateReview(review({ target: target({ scope: "unknown", namespace: "team-a" }) })),
  );
  assert.doesNotThrow(() =>
    parseCreateReview(review({ target: target({ scope: "unknown", namespace: null }) })),
  );
});

test("an invalid review may have no target, and a valid one cannot lack it", () => {
  const issue = {
    severity: "error",
    code: "name",
    message: "metadata.name é obrigatório.",
    line: null,
    column: null,
    path: "metadata.name",
  };
  assert.equal(
    parseCreateReview(review({ valid: false, changed: false, issues: [issue], target: null }))
      .target,
    null,
  );
  assert.equal(
    parseCreateReview(review({ valid: false, changed: false, issues: [issue], target: undefined }))
      .target,
    null,
  );
  assert.throws(() => parseCreateReview(review({ target: null })), /inválida/);
  assert.throws(() => parseCreateReview(review({ target: undefined })), /inválida/);
});

test("a target that contradicts itself or is malformed is refused", () => {
  for (const bad of [
    "web",
    [],
    target({ apiVersion: "" }),
    target({ kind: "" }),
    target({ name: "" }),
    target({ name: 3 }),
    target({ namespace: 3 }),
    target({ scope: "everywhere" }),
    target({ scope: "cluster", namespace: "team-a" }),
    target({ scope: "namespaced", namespace: null }),
  ]) {
    assert.throws(
      () => parseCreateReview(review({ target: bad })),
      /inválida/,
      JSON.stringify(bad),
    );
  }
});

test("everything in a new object is an addition", () => {
  for (const op of ["changed", "removed"]) {
    assert.throws(
      () =>
        parseCreateReview(
          review({
            changes: [
              {
                path: "a",
                op,
                before: "1",
                after: op === "changed" ? "2" : null,
                masked: false,
                ignored: false,
              },
            ],
          }),
        ),
      /inválida/,
      op,
    );
  }
});

test("the review of a creation keeps the editor's rules (Secret values stay masked)", () => {
  assert.throws(() => parseCreateReview(review({ valid: "yes" })), /inválida/);
  assert.throws(
    () =>
      parseCreateReview(review({ sensitive: true, changes: [added("data.password", '"VE9Q"')] })),
    /inválida/,
  );
  assert.doesNotThrow(() =>
    parseCreateReview(
      review({
        sensitive: true,
        changes: [added("data.password", "", { masked: true, after: null })],
      }),
    ),
  );
});

test("a checked or created object names the target, and what was created is that object", () => {
  assert.equal(parseCreateOutcome(outcome(), true).target?.name, "web");
  assert.equal(parseCreateOutcome(made(), false).created?.uid, "uid-new");
  // A dry-run answer that names nothing, or an apply answer for another object, is refused.
  assert.throws(() => parseCreateOutcome(outcome({ target: null }), true), /inválida/);
  assert.throws(() => parseCreateOutcome(outcome({ target: undefined }), true), /inválida/);
  assert.throws(() => parseCreateOutcome(made({ target: null }), false), /inválida/);
  assert.throws(() => parseCreateOutcome(made({ created: null }), false), /inválida/);
  assert.throws(
    () => parseCreateOutcome(made({ created: { name: "other", uid: "u" } }), false),
    /inválida/,
  );
  // A dry-run is never shown as created and a creation never as only checked.
  assert.throws(() => parseCreateOutcome(made(), true), /inválida/);
  assert.throws(() => parseCreateOutcome(outcome(), false), /inválida/);
});

test("an object that exists is a state of its own, and a refusal never names a target", () => {
  const exists = { state: "exists", message: "Já existe.", details: [], resourceVersion: null };
  assert.equal(parseCreateOutcome(exists, false).state, "exists");
  assert.equal(parseCreateOutcome(exists, true).state, "exists");
  assert.throws(() => parseOutcome({ ...exists, resourceVersion: "7" }, false), /inválida/);
  assert.throws(() => parseOutcome({ ...exists, target: target() }, false), /inválida/);
  assert.throws(
    () => parseOutcome({ ...exists, state: "failed", target: target() }, false),
    /inválida/,
  );
  assert.throws(
    () => parseOutcome({ ...exists, created: { name: "w", uid: "u" } }, false),
    /inválida/,
  );
});

test("a target in an outcome must be well formed", () => {
  assert.throws(
    () => parseOutcome(outcome({ target: target({ scope: "cluster" }) }), true),
    /inválida/,
  );
  assert.throws(() => parseOutcome(outcome({ target: "web" }), true), /inválida/);
  assert.throws(() => parseOutcome(outcome({ target: {} }), true), /inválida/);
  // Other operations never carry one.
  assert.doesNotThrow(() => parseOutcome(outcome({ target: undefined }), true));
  assert.doesNotThrow(() => parseOutcome(outcome({ target: null }), true));
});
