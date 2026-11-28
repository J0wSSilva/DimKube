import type {
  CustomTarget,
  ResourceKind,
  ResourceRow,
  WatchData,
  WatchPhase,
  WatchPoll,
  WatchStarted,
} from "../types";
import { rowMatches, type RowRule } from "./resource-contract.ts";

const PHASES: readonly string[] = [
  "listing",
  "live",
  "reconnecting",
  "relisting",
  "stale",
  "partial",
  "denied",
  "unavailable",
  "stopped",
];
/** Phases after which the stream sends nothing more. */
export const ENDED_PHASES: readonly WatchPhase[] = ["partial", "denied", "unavailable", "stopped"];
/** The backend never sends more than this many rows in one answer's list of changes. */
const MAX_ROWS = 100_000;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseStarted(value: unknown): WatchStarted {
  if (!object(value) || typeof value.id !== "string" || !/^watch-[0-9]{1,15}$/.test(value.id))
    throw new Error("Resposta de atualização incompatível.");
  return value as WatchStarted;
}

/**
 * Shape of one answer of the stream. Rows are checked against the scope's rule, so a stream
 * can never put an object of another connection, namespace or API into the table.
 */
export function parsePoll(
  value: unknown,
  context: string,
  rule: RowRule,
  after: number,
): WatchPoll {
  const rows = (list: unknown): list is ResourceRow[] =>
    Array.isArray(list) &&
    list.length <= MAX_ROWS &&
    list.every(
      (row) => rowMatches(row, context, rule) && typeof row.uid === "string" && row.uid.length > 0,
    ) &&
    new Set(list.map((row) => row.uid)).size === list.length;
  if (
    !object(value) ||
    typeof value.seq !== "number" ||
    !Number.isSafeInteger(value.seq) ||
    value.seq < after ||
    typeof value.phase !== "string" ||
    !PHASES.includes(value.phase) ||
    typeof value.attempt !== "number" ||
    !Number.isSafeInteger(value.attempt) ||
    value.attempt < 0 ||
    !(value.message === null || typeof value.message === "string") ||
    typeof value.phaseSince !== "number" ||
    !Number.isFinite(value.phaseSince) ||
    !(
      value.lastSync === null ||
      (typeof value.lastSync === "number" && Number.isFinite(value.lastSync))
    ) ||
    typeof value.closed !== "boolean" ||
    // A stream that ended says so, and only an ended stream is closed.
    value.closed !== ENDED_PHASES.includes(value.phase as WatchPhase) ||
    // No answer repeats an old sequence with data, or invents data without a new sequence.
    (value.data !== null && value.seq === after)
  )
    throw new Error("Resposta de atualização incompatível.");
  const data = value.data;
  if (data !== null) {
    const valid =
      object(data) &&
      ((data.kind === "snapshot" && rows(data.rows)) ||
        (data.kind === "delta" &&
          rows(data.upserts) &&
          Array.isArray(data.removed) &&
          data.removed.length <= MAX_ROWS &&
          data.removed.every(
            (uid) => typeof uid === "string" && uid.length > 0 && uid.length <= 128,
          )));
    if (!valid) throw new Error("Resposta de atualização incompatível.");
  }
  return value as WatchPoll;
}

export type WatchRequest = {
  connectionId: string;
  kind?: ResourceKind;
  custom?: CustomTarget;
  namespace: string | null;
  query?: { exactName: string; labelSelector: string };
};

export type { WatchData };

/** UID deletion never removes a replacement with the same name. */
export function applyWatchData(previous: ResourceRow[], data: WatchData): ResourceRow[] {
  if (data.kind === "snapshot") return data.rows;
  const removed = new Set(data.removed);
  const byUid = new Map(
    previous.filter((row) => row.uid && !removed.has(row.uid)).map((row) => [row.uid!, row]),
  );
  for (const row of data.upserts) {
    if (!row.uid) continue;
    for (const [uid, old] of byUid)
      if (old.namespace === row.namespace && old.name === row.name && uid !== row.uid)
        byUid.delete(uid);
    byUid.set(row.uid, row);
  }
  return [...byUid.values()].sort(
    (a, b) =>
      (a.namespace ?? "").localeCompare(b.namespace ?? "") ||
      (a.name ?? "").localeCompare(b.name ?? ""),
  );
}

export const WATCH_LABELS: Record<WatchPhase, string> = {
  listing: "Carregando lista",
  live: "Ao vivo",
  reconnecting: "Reconectando",
  relisting: "Recarregando lista",
  stale: "Dados desatualizados",
  partial: "Lista parcial",
  denied: "Sem permissão para atualizar",
  unavailable: "Atualização indisponível",
  stopped: "Atualização encerrada",
};
