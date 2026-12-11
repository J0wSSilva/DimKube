import type {
  ApplyOutcome,
  ApplyState,
  CreateReview,
  CreateTarget,
  EditChange,
  EditIssue,
  EditReview,
} from "../types";

/** The backend refuses more than this; the editor says so before asking. */
export const MAX_EDIT_BYTES = 1024 * 1024;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const UNREADABLE = new Set([
  "syntax",
  "empty",
  "too-large",
  "control-character",
  "spoofing-character",
  "not-object",
  "multiple-documents",
]);

const nullableText = (value: unknown) => value === null || typeof value === "string";
const nullableNumber = (value: unknown) =>
  value === null || (typeof value === "number" && Number.isInteger(value) && value >= 1);

function parseIssue(value: unknown): EditIssue {
  if (
    !object(value) ||
    (value.severity !== "error" && value.severity !== "warning") ||
    typeof value.code !== "string" ||
    typeof value.message !== "string" ||
    !nullableNumber(value.line) ||
    !nullableNumber(value.column) ||
    !nullableText(value.path)
  ) {
    throw new Error("Resposta de revisão inválida.");
  }
  return value as EditIssue;
}

function parseChange(value: unknown): EditChange {
  if (
    !object(value) ||
    typeof value.path !== "string" ||
    !value.path ||
    (value.op !== "added" && value.op !== "removed" && value.op !== "changed") ||
    !nullableText(value.before) ||
    !nullableText(value.after) ||
    typeof value.masked !== "boolean" ||
    typeof value.ignored !== "boolean"
  ) {
    throw new Error("Resposta de revisão inválida.");
  }
  // A masked change carries no values at all; an unmasked one carries what its operation implies.
  if (value.masked) {
    if (value.before !== null || value.after !== null)
      throw new Error("Resposta de revisão inválida.");
  } else if (
    (value.op === "added" && (value.before !== null || value.after === null)) ||
    (value.op === "removed" && (value.before === null || value.after !== null)) ||
    (value.op === "changed" && (value.before === null || value.after === null))
  ) {
    throw new Error("Resposta de revisão inválida.");
  }
  return value as EditChange;
}

/** Refuses a review that contradicts itself, so the screen never shows "valid" next to an error. */
export function parseReview(value: unknown): EditReview {
  if (
    !object(value) ||
    typeof value.valid !== "boolean" ||
    typeof value.changed !== "boolean" ||
    typeof value.changesTruncated !== "boolean" ||
    typeof value.sensitive !== "boolean" ||
    !Array.isArray(value.issues) ||
    !Array.isArray(value.changes)
  ) {
    throw new Error("Resposta de revisão inválida.");
  }
  const issues = value.issues.map(parseIssue);
  const changes = value.changes.map(parseChange);
  const hasError = issues.some((issue) => issue.severity === "error");
  if (value.valid === hasError) throw new Error("Resposta de revisão inválida.");
  // A Secret's review never carries a value.
  if (
    value.sensitive &&
    changes.some((change) => change.masked === false && isSecretValue(change))
  ) {
    throw new Error("Resposta de revisão inválida.");
  }
  if (value.changed && !changes.some((change) => !change.ignored) && !value.changesTruncated) {
    throw new Error("Resposta de revisão inválida.");
  }
  // A text that could not be read has no changes to show.
  if (issues.some((issue) => UNREADABLE.has(issue.code)) && (value.changed || changes.length > 0)) {
    throw new Error("Resposta de revisão inválida.");
  }
  return { ...value, issues, changes } as EditReview;
}

/** Paths whose values must have been masked in a Secret's review. */
function isSecretValue(change: EditChange): boolean {
  return /^(data|stringData|binaryData|metadata\.annotations)(\.|\[|$)/.test(change.path);
}

/** UTF-8 size of the text, to refuse an oversize edit before it leaves the screen. */
export function editBytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

const STATES = new Set<ApplyState>([
  "valid",
  "applied",
  "deleted",
  "terminating",
  "skipped",
  "conflict",
  "exists",
  "hpa",
  "stale",
  "replaced",
  "invalid",
  "denied",
  "gone",
  "failed",
  "unknown",
]);

/**
 * The answer to a dry-run or an apply. A dry-run can never be `applied` and an apply can never be
 * `valid`: what was only checked is never shown as written, and what was written never as checked.
 */
export function parseOutcome(value: unknown, dryRun: boolean): ApplyOutcome {
  if (
    !object(value) ||
    typeof value.state !== "string" ||
    !STATES.has(value.state as ApplyState) ||
    typeof value.message !== "string" ||
    !value.message ||
    !Array.isArray(value.details) ||
    !nullableText(value.resourceVersion)
  ) {
    throw new Error("Resposta de aplicação inválida.");
  }
  const details = value.details.map((detail) => {
    if (!object(detail) || !nullableText(detail.field) || typeof detail.message !== "string") {
      throw new Error("Resposta de aplicação inválida.");
    }
    return detail as ApplyOutcome["details"][number];
  });
  // Only an applied operation creates something, and what it created has a name and a UID.
  if (value.created !== undefined && value.created !== null) {
    if (
      value.state !== "applied" ||
      !object(value.created) ||
      typeof value.created.name !== "string" ||
      !value.created.name ||
      typeof value.created.uid !== "string" ||
      !value.created.uid
    ) {
      throw new Error("Resposta de aplicação inválida.");
    }
  }
  // Only a creation names a target, and only after the server accepted or made it.
  if (value.target !== undefined && value.target !== null) {
    if ((value.state !== "valid" && value.state !== "applied") || !parseTarget(value.target)) {
      throw new Error("Resposta de aplicação inválida.");
    }
  }
  if (
    (dryRun && value.state === "applied") ||
    (!dryRun && value.state === "valid") ||
    (value.state !== "applied" && value.resourceVersion !== null)
  ) {
    throw new Error("Resposta de aplicação inválida.");
  }
  return { ...value, details } as ApplyOutcome;
}

const SCOPES = new Set(["namespaced", "cluster", "unknown"]);

function parseTarget(value: unknown): CreateTarget | null {
  if (
    !object(value) ||
    typeof value.apiVersion !== "string" ||
    !value.apiVersion ||
    typeof value.kind !== "string" ||
    !value.kind ||
    typeof value.name !== "string" ||
    !value.name ||
    !nullableText(value.namespace) ||
    typeof value.scope !== "string" ||
    !SCOPES.has(value.scope)
  ) {
    return null;
  }
  // A cluster-scoped object has no namespace and a namespaced one has exactly one.
  if (
    (value.scope === "cluster" && value.namespace !== null) ||
    (value.scope === "namespaced" && value.namespace === null)
  ) {
    return null;
  }
  return value as CreateTarget;
}

/** The review of a YAML to create: a valid one always names the target it would create. */
export function parseCreateReview(value: unknown): CreateReview {
  const review = parseReview(value);
  const raw = (value as Record<string, unknown>).target;
  const target = raw === null || raw === undefined ? null : parseTarget(raw);
  if (raw !== null && raw !== undefined && target === null) {
    throw new Error("Resposta de revisão inválida.");
  }
  if (review.valid && target === null) throw new Error("Resposta de revisão inválida.");
  // Everything in a new object is an addition.
  if (review.changes.some((change) => change.op !== "added")) {
    throw new Error("Resposta de revisão inválida.");
  }
  return { ...review, target };
}

/**
 * The answer to the creation of an object: a checked one and a created one both name the target,
 * and what was created is the object that was named.
 */
export function parseCreateOutcome(value: unknown, dryRun: boolean): ApplyOutcome {
  const outcome = parseOutcome(value, dryRun);
  if (outcome.state === "valid" && !outcome.target) {
    throw new Error("Resposta de aplicação inválida.");
  }
  if (outcome.state === "applied") {
    if (
      !outcome.target ||
      !outcome.created ||
      outcome.created.name !== outcome.target.name ||
      outcome.resourceVersion === null
    ) {
      throw new Error("Resposta de aplicação inválida.");
    }
  }
  return outcome;
}
