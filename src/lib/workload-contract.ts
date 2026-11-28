import type { RolloutHistory, RolloutState, RolloutStatus, WorkloadPlan } from "../types";

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const count = (value: unknown) =>
  value === null || (typeof value === "number" && Number.isInteger(value) && value >= 0);
const text = (value: unknown) => typeof value === "string";
const nullableText = (value: unknown) => value === null || typeof value === "string";

/** The most replicas the backend accepts for a scale. */
export const MAX_REPLICAS = 10_000;

/**
 * The workloads that can be scaled (not DaemonSets) or restarted (not ReplicaSets), and the
 * CronJobs, which can create a Job on demand.
 */
export function workloadAbilities(
  group: string,
  resource: string,
): { scale: boolean; restart: boolean; job: boolean } | null {
  if (group === "batch" && resource === "cronjobs")
    return { scale: false, restart: false, job: true };
  if (group !== "apps") return null;
  if (resource === "deployments" || resource === "statefulsets")
    return { scale: true, restart: true, job: false };
  if (resource === "replicasets") return { scale: true, restart: false, job: false };
  if (resource === "daemonsets") return { scale: false, restart: true, job: false };
  return null;
}

/** An integer from the text typed, or null when it is not a valid number of replicas. */
export function parseReplicas(input: string): number | null {
  if (!/^\d{1,5}$/.test(input.trim())) return null;
  const value = Number(input.trim());
  return value <= MAX_REPLICAS ? value : null;
}

export function parsePlan(value: unknown): WorkloadPlan {
  if (
    !object(value) ||
    !text(value.kind) ||
    !count(value.replicas) ||
    typeof value.paused !== "boolean" ||
    typeof value.scalable !== "boolean" ||
    typeof value.restartable !== "boolean" ||
    !Array.isArray(value.hpas) ||
    !nullableText(value.hpasError) ||
    typeof value.hpasPartial !== "boolean"
  ) {
    throw new Error("Resposta do plano inválida.");
  }
  for (const hpa of value.hpas) {
    if (
      !object(hpa) ||
      !text(hpa.name) ||
      !count(hpa.min) ||
      !count(hpa.max) ||
      !count(hpa.current) ||
      !count(hpa.desired)
    ) {
      throw new Error("Resposta do plano inválida.");
    }
  }
  // Replicas exist exactly for the workloads that can be scaled.
  if (value.scalable !== (value.replicas !== null && value.kind !== "DaemonSet")) {
    throw new Error("Resposta do plano inválida.");
  }
  return value as WorkloadPlan;
}

const ROLLOUT_STATES = new Set<RolloutState>([
  "complete",
  "progressing",
  "failed",
  "paused",
  "unknown",
]);

export function parseRollout(value: unknown): RolloutStatus {
  if (
    !object(value) ||
    (value.subject !== "rollout" && value.subject !== "job") ||
    typeof value.state !== "string" ||
    !ROLLOUT_STATES.has(value.state as RolloutState) ||
    typeof value.summary !== "string" ||
    !value.summary ||
    !count(value.desired) ||
    !count(value.updated) ||
    !count(value.ready) ||
    !count(value.available) ||
    !Array.isArray(value.conditions)
  ) {
    throw new Error("Resposta do rollout inválida.");
  }
  for (const condition of value.conditions) {
    if (
      !object(condition) ||
      !text(condition.type) ||
      !text(condition.status) ||
      !nullableText(condition.reason) ||
      !nullableText(condition.message)
    ) {
      throw new Error("Resposta do rollout inválida.");
    }
  }
  return value as RolloutStatus;
}

/** The recorded revisions of a Deployment: unique, newest first, with at most one current. */
export function parseHistory(value: unknown): RolloutHistory {
  const fail = () => new Error("Resposta do histórico inválida.");
  if (
    !object(value) ||
    typeof value.paused !== "boolean" ||
    !(
      value.currentRevision === null ||
      (Number.isInteger(value.currentRevision) && (value.currentRevision as number) >= 0)
    ) ||
    !Array.isArray(value.revisions) ||
    typeof value.partial !== "boolean" ||
    !count(value.historyLimit)
  ) {
    throw fail();
  }
  let previous = Infinity;
  let current = 0;
  for (const item of value.revisions) {
    if (
      !object(item) ||
      typeof item.revision !== "number" ||
      !Number.isInteger(item.revision) ||
      item.revision < 0 ||
      !text(item.replicaSet) ||
      !item.replicaSet ||
      !Array.isArray(item.images) ||
      !item.images.every(text) ||
      !nullableText(item.changeCause) ||
      !nullableText(item.created) ||
      typeof item.current !== "boolean" ||
      item.revision >= previous ||
      item.current !== (item.revision === value.currentRevision)
    ) {
      throw fail();
    }
    previous = item.revision;
    if (item.current) current += 1;
  }
  if (current > 1) throw fail();
  return value as RolloutHistory;
}
