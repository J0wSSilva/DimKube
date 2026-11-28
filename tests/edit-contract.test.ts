import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_EDIT_BYTES, editBytes, parseReview } from "../src/lib/edit-contract.ts";

const issue = (changes: Record<string, unknown> = {}) => ({
  severity: "error",
  code: "identity",
  message: "metadata.name identifica o recurso aberto e não pode ser alterado.",
  line: null,
  column: null,
  path: "metadata.name",
  ...changes,
});
const change = (changes: Record<string, unknown> = {}) => ({
  path: "spec.replicas",
  op: "changed",
  before: "2",
  after: "5",
  masked: false,
  ignored: false,
  ...changes,
});
const review = (changes: Record<string, unknown> = {}) => ({
  valid: true,
  changed: true,
  issues: [],
  changes: [change()],
  changesTruncated: false,
  sensitive: false,
  ...changes,
});

test("a consistent review is accepted as it is", () => {
  const value = review();
  assert.deepEqual(parseReview(value), value);
  const withIssues = review({
    valid: false,
    issues: [issue(), issue({ severity: "warning", code: "immutable", path: null })],
  });
  assert.equal(parseReview(withIssues).issues.length, 2);
  // A syntax error has a position and no changes.
  const syntax = review({
    valid: false,
    changed: false,
    changes: [],
    issues: [issue({ code: "syntax", line: 3, column: 7, path: null })],
  });
  assert.equal(parseReview(syntax).issues[0].line, 3);
});

test("anything that is not the review's shape is refused", () => {
  for (const bad of [
    null,
    undefined,
    "review",
    [],
    {},
    review({ valid: "yes" }),
    review({ changed: 1 }),
    review({ issues: {} }),
    review({ changes: "x" }),
    review({ changesTruncated: undefined }),
    review({ sensitive: null }),
    review({ issues: [null] }),
    review({ issues: [issue({ severity: "info" })] }),
    review({ issues: [issue({ code: 7 })] }),
    review({ issues: [issue({ message: null })] }),
    review({ issues: [issue({ line: 0 })] }),
    review({ issues: [issue({ line: 1.5 })] }),
    review({ issues: [issue({ column: "2" })] }),
    review({ issues: [issue({ path: 4 })] }),
    review({ changes: [null] }),
    review({ changes: [change({ path: "" })] }),
    review({ changes: [change({ op: "moved" })] }),
    review({ changes: [change({ before: 2 })] }),
    review({ changes: [change({ masked: "no" })] }),
    review({ changes: [change({ ignored: undefined })] }),
  ]) {
    assert.throws(() => parseReview(bad), /inválida/, JSON.stringify(bad)?.slice(0, 80));
  }
});

test("a review cannot say valid next to an error, or invalid with none", () => {
  assert.throws(() => parseReview(review({ valid: true, issues: [issue()] })), /inválida/);
  assert.throws(() => parseReview(review({ valid: false, issues: [] })), /inválida/);
  assert.throws(
    () =>
      parseReview(
        review({ valid: false, issues: [issue({ severity: "warning", code: "immutable" })] }),
      ),
    /inválida/,
  );
  assert.doesNotThrow(() =>
    parseReview(review({ valid: true, issues: [issue({ severity: "warning" })] })),
  );
});

test("each operation carries the values it implies, and a masked change carries none", () => {
  const ok = (value: Record<string, unknown>) =>
    assert.doesNotThrow(() => parseReview(review({ changes: [change(value)] })));
  const no = (value: Record<string, unknown>) =>
    assert.throws(() => parseReview(review({ changes: [change(value)] })), /inválida/);
  ok({ op: "added", before: null, after: '"x"' });
  ok({ op: "removed", before: '"x"', after: null });
  no({ op: "added", before: "1", after: "2" });
  no({ op: "added", before: null, after: null });
  no({ op: "removed", before: null, after: null });
  no({ op: "removed", before: "1", after: "2" });
  no({ op: "changed", before: null, after: "2" });
  no({ op: "changed", before: "1", after: null });
  ok({ masked: true, before: null, after: null });
  no({ masked: true, before: "1", after: null });
  no({ masked: true, before: null, after: "1" });
});

test("a Secret's review must not carry a value for data or annotations", () => {
  const secret = (path: string, masked: boolean) =>
    review({
      sensitive: true,
      changes: [
        masked
          ? change({ path, masked: true, before: null, after: null })
          : change({ path, op: "added", before: null, after: '"c2VjcmV0"' }),
      ],
    });
  for (const path of [
    "data.password",
    'data["a.b"]',
    "stringData.token",
    "binaryData.blob",
    'metadata.annotations["kubectl.kubernetes.io/last-applied-configuration"]',
    "metadata.annotations.note",
  ]) {
    assert.doesNotThrow(() => parseReview(secret(path, true)), path);
    assert.throws(() => parseReview(secret(path, false)), /inválida/, path);
  }
  // Fields that are not secret stay visible.
  assert.doesNotThrow(() => parseReview(secret("metadata.labels.env", false)));
  assert.doesNotThrow(() => parseReview(secret("type", false)));
  // A path that only starts like a secret field is an ordinary one.
  assert.doesNotThrow(() => parseReview(secret("database.url", false)));
  assert.doesNotThrow(() => parseReview(secret("dataset", false)));
});

test("changed must be backed by a change that would be sent", () => {
  assert.throws(() => parseReview(review({ changed: true, changes: [] })), /inválida/);
  assert.throws(
    () => parseReview(review({ changed: true, changes: [change({ ignored: true })] })),
    /inválida/,
  );
  // Unless the list was cut and the proof is beyond the cut.
  assert.doesNotThrow(() =>
    parseReview(
      review({ changed: true, changes: [change({ ignored: true })], changesTruncated: true }),
    ),
  );
  assert.doesNotThrow(() => parseReview(review({ changed: false, changes: [] })));
  assert.doesNotThrow(() =>
    parseReview(review({ changed: false, changes: [change({ ignored: true })] })),
  );
});

test("a text that could not be read has no changes to show", () => {
  for (const code of [
    "syntax",
    "empty",
    "too-large",
    "control-character",
    "spoofing-character",
    "not-object",
    "multiple-documents",
  ]) {
    const unreadable = (extra: Record<string, unknown>) =>
      review({ valid: false, issues: [issue({ code, path: null })], ...extra });
    assert.doesNotThrow(() => parseReview(unreadable({ changed: false, changes: [] })), code);
    assert.throws(() => parseReview(unreadable({})), /inválida/, code);
    assert.throws(() => parseReview(unreadable({ changed: false })), /inválida/, code);
  }
});

test("the size of an edit is counted in UTF-8 bytes", () => {
  assert.equal(MAX_EDIT_BYTES, 1024 * 1024);
  assert.equal(editBytes(""), 0);
  assert.equal(editBytes("abc"), 3);
  assert.equal(editBytes("é"), 2);
  assert.equal(editBytes("€"), 3);
  assert.equal(editBytes("😀"), 4);
});

import { parseOutcome } from "../src/lib/edit-contract.ts";

const outcome = (changes: Record<string, unknown> = {}) => ({
  state: "applied",
  message: "Aplicado: o servidor gravou as alterações.",
  details: [],
  resourceVersion: "101",
  ...changes,
});

test("an outcome is one of the fixed states with a message", () => {
  for (const state of [
    "valid",
    "applied",
    "conflict",
    "stale",
    "replaced",
    "invalid",
    "denied",
    "gone",
    "failed",
    "unknown",
  ]) {
    const dry = state === "valid";
    const value = outcome({ state, resourceVersion: state === "applied" ? "7" : null });
    assert.equal(parseOutcome(value, dry).state, state);
  }
  const detailed = outcome({
    state: "conflict",
    resourceVersion: null,
    details: [
      { field: ".spec.replicas", message: "conflict with x" },
      { field: null, message: "" },
    ],
  });
  assert.equal(parseOutcome(detailed, false).details.length, 2);
});

test("a dry-run is never shown as applied and an apply never as only validated", () => {
  assert.throws(() => parseOutcome(outcome(), true), /inválida/);
  assert.throws(
    () => parseOutcome(outcome({ state: "valid", resourceVersion: null }), false),
    /inválida/,
  );
  assert.doesNotThrow(() => parseOutcome(outcome({ state: "valid", resourceVersion: null }), true));
  // Only an applied outcome has a version, and a refusal cannot carry one.
  assert.throws(
    () => parseOutcome(outcome({ state: "failed", resourceVersion: "7" }), false),
    /inválida/,
  );
  assert.throws(
    () => parseOutcome(outcome({ state: "unknown", resourceVersion: "7" }), false),
    /inválida/,
  );
});

test("anything that is not an outcome is refused", () => {
  for (const bad of [
    null,
    "applied",
    [],
    {},
    outcome({ state: "success" }),
    outcome({ state: 1 }),
    outcome({ message: "" }),
    outcome({ message: null }),
    outcome({ details: null }),
    outcome({ details: [null] }),
    outcome({ details: [{ field: 3, message: "" }] }),
    outcome({ details: [{ field: null }] }),
    outcome({ resourceVersion: 5 }),
  ]) {
    assert.throws(() => parseOutcome(bad, false), /inválida/, JSON.stringify(bad));
  }
});

test("an HPA refusal is a state of its own with no version", () => {
  assert.equal(
    parseOutcome(
      outcome({
        state: "hpa",
        resourceVersion: null,
        details: [{ field: "web-hpa", message: "mín. 2 · máx. 8" }],
      }),
      false,
    ).state,
    "hpa",
  );
  assert.throws(
    () => parseOutcome(outcome({ state: "hpa", resourceVersion: "7" }), false),
    /inválida/,
  );
});

test("what an operation created has a name and a UID, and only an applied one creates", () => {
  const created = { name: "report-manual-abcde", uid: "job-uid" };
  assert.deepEqual(parseOutcome(outcome({ created }), false).created, created);
  assert.doesNotThrow(() => parseOutcome(outcome({ created: null }), false));
  assert.doesNotThrow(() => parseOutcome(outcome({}), false));
  for (const bad of [
    { state: "failed", resourceVersion: null, created },
    { state: "unknown", resourceVersion: null, created },
    { created: "job" },
    { created: {} },
    { created: { name: "", uid: "x" } },
    { created: { name: "x", uid: "" } },
    { created: { name: 1, uid: "x" } },
    { created: { name: "x", uid: null } },
  ]) {
    assert.throws(() => parseOutcome(outcome(bad), false), /inválida/, JSON.stringify(bad));
  }
});

test("a delete answers with deleted or terminating, never with a version", () => {
  for (const state of ["deleted", "terminating"]) {
    assert.equal(parseOutcome(outcome({ state, resourceVersion: null }), false).state, state);
    assert.throws(() => parseOutcome(outcome({ state, resourceVersion: "7" }), false), /inválida/);
  }
});
