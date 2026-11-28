import type {
  ContainerInfo,
  DiscoveredSources,
  LogLine,
  LogPoll,
  LogSource,
  LogState,
  ResourceRef,
} from "../types";

const STATES: readonly string[] = [
  "connecting",
  "streaming",
  "ended",
  "failed",
  "denied",
  "not-found",
  "stopped",
];
/** The states after which the stream sends nothing more. */
export const ENDED_LOG_STATES: readonly LogState[] = [
  "ended",
  "failed",
  "denied",
  "not-found",
  "stopped",
];
/** Most lines the backend keeps, and so the most one answer can carry. */
export const MAX_LOG_LINES = 5000;
/** Most sources of one session. */
export const MAX_LOG_SOURCES = 8;
/** The backend cuts lines at 16 KiB and appends a short marker. */
const MAX_LINE_CHARS = 16 * 1024 + 64;
const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const count = (field: unknown) =>
  typeof field === "number" && Number.isSafeInteger(field) && field >= 0;

function source(value: unknown, index: number): value is LogSource {
  return (
    object(value) &&
    value.index === index &&
    typeof value.namespace === "string" &&
    typeof value.pod === "string" &&
    value.pod.length > 0 &&
    typeof value.container === "string" &&
    DNS_LABEL.test(value.container)
  );
}

export function parseLogStarted(value: unknown): { id: string; sources: LogSource[] } {
  if (
    !object(value) ||
    typeof value.id !== "string" ||
    !/^logs-[0-9]{1,15}$/.test(value.id) ||
    !Array.isArray(value.sources) ||
    value.sources.length < 1 ||
    value.sources.length > MAX_LOG_SOURCES ||
    !value.sources.every((item, index) => source(item, index))
  )
    throw new Error("Resposta de logs incompatível.");
  return value as { id: string; sources: LogSource[] };
}

function line(value: unknown): value is LogLine {
  return (
    object(value) &&
    typeof value.src === "number" &&
    Number.isSafeInteger(value.src) &&
    value.src >= 0 &&
    value.src < MAX_LOG_SOURCES &&
    typeof value.text === "string" &&
    value.text.length <= MAX_LINE_CHARS &&
    typeof value.notice === "boolean"
  );
}

/**
 * Shape of one answer of a log session: lines with their origin, the state of each source and
 * the bounds the backend keeps. Which origins exist is checked against the session's sources by
 * the reader.
 */
export function parseLogPoll(value: unknown, after: number): LogPoll {
  if (
    !object(value) ||
    !count(value.seq) ||
    (value.seq as number) < after ||
    typeof value.state !== "string" ||
    !STATES.includes(value.state) ||
    !(value.message === null || typeof value.message === "string") ||
    !Array.isArray(value.sources) ||
    value.sources.length < 1 ||
    value.sources.length > MAX_LOG_SOURCES ||
    !value.sources.every(
      (item) =>
        object(item) &&
        typeof item.state === "string" &&
        STATES.includes(item.state) &&
        (item.message === null || typeof item.message === "string") &&
        count(item.reconnects),
    ) ||
    !Array.isArray(value.lines) ||
    value.lines.length > MAX_LOG_LINES ||
    !value.lines.every((item) => line(item) && item.src < (value.sources as unknown[]).length) ||
    !count(value.lost) ||
    !count(value.truncated) ||
    typeof value.closed !== "boolean" ||
    // Only an ended session is closed, and an unchanged answer carries no lines.
    value.closed !== ENDED_LOG_STATES.includes(value.state as LogState) ||
    (value.seq === after && value.lines.length > 0)
  )
    throw new Error("Resposta de logs incompatível.");
  return value as LogPoll;
}

function container(value: unknown): value is ContainerInfo {
  return (
    object(value) &&
    typeof value.name === "string" &&
    DNS_LABEL.test(value.name) &&
    ["container", "init", "ephemeral"].includes(value.kind as string)
  );
}

/** The Pods a target offers: Pods of its own connection and namespace, never anything else. */
export function parseDiscovered(value: unknown, target: ResourceRef): DiscoveredSources {
  const pods = object(value) ? value.pods : undefined;
  if (
    !object(value) ||
    !Array.isArray(pods) ||
    pods.length > 50 ||
    !pods.every(
      (pod) =>
        object(pod) &&
        object(pod.reference) &&
        pod.reference.connectionId === target.connectionId &&
        pod.reference.group === "" &&
        pod.reference.version === "v1" &&
        pod.reference.resource === "pods" &&
        pod.reference.namespace === target.namespace &&
        typeof pod.reference.name === "string" &&
        pod.reference.name.length > 0 &&
        typeof pod.reference.uid === "string" &&
        pod.reference.uid.length > 0 &&
        Array.isArray(pod.containers) &&
        pod.containers.length <= 64 &&
        pod.containers.every(container),
    ) ||
    new Set(pods.map((pod) => (pod as { reference: ResourceRef }).reference.uid)).size !==
      pods.length ||
    typeof value.truncated !== "boolean" ||
    !(value.note === null || typeof value.note === "string")
  )
    throw new Error("Resposta de origens de logs incompatível.");
  return value as DiscoveredSources;
}

export const LOG_LABELS: Record<LogState | "idle", string> = {
  idle: "Parado",
  connecting: "Conectando…",
  streaming: "Transmitindo",
  ended: "Encerrado pelo cluster",
  failed: "Falha na leitura",
  denied: "Sem permissão",
  "not-found": "Não encontrado",
  stopped: "Leitura encerrada",
};

/** A line as shown and exported: its origin first, a reader's notice marked as one. */
export function formatLogLine(item: LogLine, sources: LogSource[]): string {
  const origin = sources[item.src];
  const name = origin ? `${origin.namespace}/${origin.pod}/${origin.container}` : "origem?";
  return item.notice ? `[${name}] ⚠ ${item.text}` : `[${name}] ${item.text}`;
}
