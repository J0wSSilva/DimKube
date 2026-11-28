import type { Language } from "./i18n.ts";
import type { BatchPoll, BatchStarted, ResourceRef } from "../types";
import { parseOutcome } from "./edit-contract.ts";

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The most items the backend accepts in one batch. */
export const MAX_BATCH = 50;

/** Kinds whose deletion takes everything that depends on them with it: one at a time only. */
const SINGLE_ONLY = new Set(["namespaces", "customresourcedefinitions"]);

/** The record of a Helm release is never deleted by hand: not even one at a time. */
const NEVER = new Set(["helmreleases"]);

/** Whether this reference can be part of a batch (it is selectable in the list). */
export function batchable(reference: ResourceRef | null): reference is ResourceRef {
  return (
    reference !== null && !SINGLE_ONLY.has(reference.resource) && !NEVER.has(reference.resource)
  );
}

/** The phrase to type to confirm a batch of this size: the verb is in the language of the screen. */
export function batchPhrase(count: number, language: Language = "pt-BR"): string {
  return `${language === "en" ? "delete" : "excluir"} ${count}`;
}

export function parseBatchStarted(value: unknown, total: number): BatchStarted {
  if (!object(value) || typeof value.id !== "string" || !value.id || value.total !== total) {
    throw new Error("Resposta do lote inválida.");
  }
  return value as BatchStarted;
}

const SKIPPED_ONLY_WITHOUT_RESULT = "skipped";

/**
 * What a poll returned, from item `after` on: consecutive indices, each with an outcome of the
 * delete, `done` only when every item has its result, and a `skipped` item only in a batch that
 * was stopped.
 */
export function parseBatchPoll(value: unknown, after: number, total: number): BatchPoll {
  const fail = () => new Error("Resposta do lote inválida.");
  if (
    !object(value) ||
    value.total !== total ||
    !Array.isArray(value.results) ||
    typeof value.done !== "boolean" ||
    typeof value.cancelled !== "boolean"
  ) {
    throw fail();
  }
  const results = value.results.map((item, offset) => {
    if (
      !object(item) ||
      item.index !== after + offset ||
      typeof item.resource !== "string" ||
      typeof item.name !== "string" ||
      !item.name ||
      !(item.namespace === null || typeof item.namespace === "string")
    ) {
      throw fail();
    }
    const outcome = parseOutcome(item.outcome, false);
    if (outcome.state === SKIPPED_ONLY_WITHOUT_RESULT && !value.cancelled) throw fail();
    return { ...item, outcome };
  });
  if (value.done !== (after + results.length === total)) throw fail();
  return { ...value, results } as BatchPoll;
}
