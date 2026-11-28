import { htmlLang, type Language } from "./i18n.ts";
import type { ContainerMetrics, Quantities, ResourceMetrics, ResourceRef } from "../types";
import { resourceRefKey } from "./resources.ts";

const STATES = ["available", "api-missing", "denied", "not-collected", "unavailable"];
const KINDS = ["container", "init", "ephemeral"];
const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** The backend lists at most this many containers. */
export const MAX_METRIC_CONTAINERS = 64;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const figure = (value: unknown) =>
  value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);

function quantities(value: unknown): value is Quantities {
  return object(value) && figure(value.cpuNano) && figure(value.memoryBytes);
}

const nothing = (value: Quantities) => value.cpuNano === null && value.memoryBytes === null;

function container(value: unknown): value is ContainerMetrics {
  return (
    object(value) &&
    typeof value.name === "string" &&
    DNS_LABEL.test(value.name) &&
    typeof value.kind === "string" &&
    KINDS.includes(value.kind) &&
    typeof value.reported === "boolean" &&
    quantities(value.usage) &&
    quantities(value.requests) &&
    quantities(value.limits) &&
    // Usage exists only for a container the API reported.
    (value.reported || nothing(value.usage))
  );
}

/**
 * The answer is about the very object asked for. Only an available answer carries figures: every
 * other state ("no metrics API", "denied", "not collected", "unavailable") has none and says why,
 * so a missing API can never reach the screen as a zero.
 */
export function parseMetrics(value: unknown, target: ResourceRef): ResourceMetrics {
  const incompatible = new Error("Resposta de métricas incompatível com o destino.");
  if (
    !object(value) ||
    !object(value.reference) ||
    resourceRefKey(value.reference as ResourceRef) !== resourceRefKey(target) ||
    typeof value.state !== "string" ||
    !STATES.includes(value.state) ||
    !(value.message === null || typeof value.message === "string") ||
    !(value.collectedAt === null || typeof value.collectedAt === "string") ||
    !(
      value.windowSeconds === null ||
      (typeof value.windowSeconds === "number" &&
        Number.isSafeInteger(value.windowSeconds) &&
        value.windowSeconds > 0)
    ) ||
    !Array.isArray(value.containers) ||
    value.containers.length > MAX_METRIC_CONTAINERS ||
    !value.containers.every(container) ||
    new Set((value.containers as ContainerMetrics[]).map((item) => item.name)).size !==
      value.containers.length ||
    !quantities(value.usage) ||
    typeof value.usagePartial !== "boolean" ||
    !quantities(value.requests) ||
    !quantities(value.limits) ||
    !quantities(value.allocatable) ||
    !quantities(value.capacity)
  ) {
    throw incompatible;
  }
  if (value.state === "available") {
    // A Pod has no node capacity and a Node has no containers.
    const isNode = target.resource === "nodes";
    if (
      value.message !== null ||
      (isNode && (value.containers.length > 0 || value.usagePartial)) ||
      (!isNode && (!nothing(value.allocatable) || !nothing(value.capacity)))
    ) {
      throw incompatible;
    }
  } else if (
    typeof value.message !== "string" ||
    value.message.length === 0 ||
    value.collectedAt !== null ||
    value.windowSeconds !== null ||
    value.containers.length > 0 ||
    value.usagePartial ||
    !nothing(value.usage) ||
    !nothing(value.requests) ||
    !nothing(value.limits) ||
    !nothing(value.allocatable) ||
    !nothing(value.capacity)
  ) {
    throw incompatible;
  }
  return value as ResourceMetrics;
}

const DASH = "—";

/** CPU as millicores below one core ("250 m") and cores from there ("1,5 core"). */
export function formatCpu(nano: number | null, language: Language = "pt-BR"): string {
  if (nano === null) return DASH;
  if (nano === 0) return "0 m";
  if (nano < 1_000_000) return "< 1 m";
  const locale = htmlLang(language);
  const milli = Math.round(nano / 1_000_000);
  if (milli < 1000) return `${milli.toLocaleString(locale)} m`;
  const cores = nano / 1_000_000_000;
  return `${cores.toLocaleString(locale, { maximumFractionDigits: 2 })} ${cores >= 2 ? "cores" : "core"}`;
}

/** Memory in binary units (the unit Kubernetes writes), from bytes to Ti. */
export function formatBytes(bytes: number | null, language: Language = "pt-BR"): string {
  if (bytes === null) return DASH;
  const units = ["B", "Ki", "Mi", "Gi", "Ti"];
  let amount = bytes;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || amount >= 100 ? 0 : amount >= 10 ? 1 : 2;
  return `${amount.toLocaleString(htmlLang(language), { maximumFractionDigits: digits })} ${units[unit]}`;
}

/** `used` as a share of `base`; nothing when either is unknown or the base is not positive. */
export function formatShare(
  used: number | null,
  base: number | null,
  language: Language = "pt-BR",
): string {
  if (used === null || base === null || base <= 0) return DASH;
  const share = (used / base) * 100;
  const shown = share.toLocaleString(htmlLang(language), {
    maximumFractionDigits: share >= 10 ? 0 : 1,
  });
  return language === "en" ? `${shown}%` : `${shown} %`;
}
