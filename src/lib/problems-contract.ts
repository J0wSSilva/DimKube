import type { ProblemObservation, ProblemsSnapshot, ResourceRef } from "../types";
import { resourceRefKey } from "./resources.ts";

const SEVERITIES = ["error", "warning", "info"];
/** The backend keeps at most this many observations. */
export const MAX_OBSERVATIONS = 100;
const MAX_EVIDENCE = 20;
const MAX_HYPOTHESES = 5;
/** Evidence text is cut at 300 characters plus an ellipsis. */
const MAX_VALUE_CHARS = 301;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const text = (value: unknown, max = 1000) =>
  typeof value === "string" && value.length > 0 && value.length <= max;

function evidence(value: unknown): boolean {
  return (
    object(value) &&
    text(value.source, 200) &&
    // A reported value is a short string; the backend never sends an empty one.
    text(value.value, MAX_VALUE_CHARS * 2)
  );
}

function hypothesis(value: unknown): boolean {
  return object(value) && text(value.text) && text(value.check);
}

function observation(value: unknown): value is ProblemObservation {
  return (
    object(value) &&
    text(value.id, 300) &&
    typeof value.severity === "string" &&
    SEVERITIES.includes(value.severity) &&
    text(value.summary) &&
    Array.isArray(value.evidence) &&
    // An observation without a reported field would be an unsupported claim.
    value.evidence.length >= 1 &&
    value.evidence.length <= MAX_EVIDENCE &&
    value.evidence.every(evidence) &&
    Array.isArray(value.hypotheses) &&
    value.hypotheses.length <= MAX_HYPOTHESES &&
    value.hypotheses.every(hypothesis)
  );
}

/**
 * The answer is about the very object asked for. Each observation carries the fields it was read
 * from, hypotheses never appear without that evidence, and a cut list says so.
 */
export function parseProblems(value: unknown, target: ResourceRef): ProblemsSnapshot {
  if (
    !object(value) ||
    !object(value.reference) ||
    resourceRefKey(value.reference as ResourceRef) !== resourceRefKey(target) ||
    !text(value.kind, 100) ||
    !Array.isArray(value.observations) ||
    value.observations.length > MAX_OBSERVATIONS ||
    !value.observations.every(observation) ||
    new Set((value.observations as ProblemObservation[]).map((item) => item.id)).size !==
      value.observations.length ||
    typeof value.truncated !== "boolean" ||
    (value.truncated && value.observations.length !== MAX_OBSERVATIONS) ||
    !Array.isArray(value.analyzed) ||
    value.analyzed.length < 1 ||
    value.analyzed.length > 10 ||
    !value.analyzed.every((item) => text(item, 300)) ||
    !(value.eventsError === null || text(value.eventsError)) ||
    typeof value.eventsPartial !== "boolean" ||
    (value.eventsError !== null && value.eventsPartial)
  ) {
    throw new Error("Resposta do painel de problemas incompatível com o destino.");
  }
  return value as ProblemsSnapshot;
}

/** Group counts shown in the summary line. */
export function countBySeverity(items: ProblemObservation[]) {
  return {
    error: items.filter((item) => item.severity === "error").length,
    warning: items.filter((item) => item.severity === "warning").length,
    info: items.filter((item) => item.severity === "info").length,
  };
}
