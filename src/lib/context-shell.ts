/**
 * The rules of the new shell: what the context rail shows for each context, how
 * the keyboard moves along it, and what the status bar says of each selected context. Pure and
 * without any state of its own: the screen passes in what it knows and draws what comes back, so
 * every rule here is checked without a screen.
 */
import type { ConnectionColor, ConnectionInfo, ContextResult } from "../types";

/** How many characters of a context's name the rail shows under its tile; the rest is the tooltip. */
export const RAIL_LABEL_MAX = 10;

/**
 * The letters of a tile: the first letter of each of the first two words, or the first two letters
 * of a single word, in capitals. Words split on anything that is not a letter or a digit, so
 * `prod-eu_1` reads `PE`. A name with no letter or digit at all reads `?`.
 */
export function monogram(label: string): string {
  const words = label.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");
  if (words.length === 0) return "?";
  const letters =
    words.length === 1
      ? Array.from(words[0]).slice(0, 2)
      : [Array.from(words[0])[0], Array.from(words[1])[0]];
  return letters.join("").toLocaleUpperCase();
}

/** The label under a tile, cut at `RAIL_LABEL_MAX` characters with an ellipsis. */
export function railLabel(label: string): string {
  const letters = Array.from(label.trim());
  return letters.length <= RAIL_LABEL_MAX
    ? letters.join("")
    : `${letters.slice(0, RAIL_LABEL_MAX - 1).join("")}…`;
}

/** The keys the rail answers to besides Space and Enter (which toggle the context). */
export const RAIL_KEYS = ["ArrowDown", "ArrowUp", "Home", "End"] as const;

/**
 * Where the focus goes from `index` when `key` is pressed in a rail of `count` contexts; `null`
 * when the key is not one of the rail's. Down and up wrap around, like the tabs of the tab bar.
 */
export function railTarget(key: string, index: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === "ArrowDown") return (index + 1) % count;
  if (key === "ArrowUp") return (index + count - 1) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/**
 * The context that holds the rail's single tab stop: the one the person last focused if it is
 * still there, else the first selected one, else the first of all. `null` when there are none.
 */
export function railStop(
  ids: readonly string[],
  focused: string | null,
  selected: readonly string[],
) {
  if (focused !== null && ids.includes(focused)) return focused;
  return ids.find((id) => selected.includes(id)) ?? ids[0] ?? null;
}

/**
 * Where the focus goes in the resource list from stop `index` of `count` when `key` is pressed:
 * down and up step (and stop at the ends: a list, not a ring), Home and End jump. `null` for any
 * other key, or when the focus is not on a stop.
 */
export function menuTarget(key: string, index: number, count: number): number | null {
  if (count <= 0 || index < 0) return null;
  if (key === "ArrowDown") return Math.min(index + 1, count - 1);
  if (key === "ArrowUp") return Math.max(index - 1, 0);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** What a selected context is doing, from the status bar's point of view. */
export type ContextState =
  "unavailable" | "untrusted" | "idle" | "waiting" | "ok" | "partial" | "denied" | "error";

/**
 * The state of one context for the query on screen. A context that cannot be read (its kubeconfig
 * entry failed) or is not trusted is never queried; one that is waiting for its answer says so; one
 * with an answer is fine, partial (more rows exist than were fetched), refused by the cluster
 * (403, reachable) or failed. `idle` is a context with no query yet.
 */
export function contextState(
  row: Pick<ConnectionInfo, "error" | "trusted">,
  result: Pick<ContextResult, "ok" | "partial" | "denied"> | undefined,
  waiting: boolean,
): ContextState {
  if (row.error) return "unavailable";
  if (!row.trusted) return "untrusted";
  if (waiting) return "waiting";
  if (result === undefined) return "idle";
  if (result.ok) return result.partial ? "partial" : "ok";
  return result.denied ? "denied" : "error";
}

/** The states that need the person's eye: shown with a warning mark as well as in words. */
export function needsAttention(state: ContextState): boolean {
  return (
    state === "unavailable" || state === "untrusted" || state === "denied" || state === "error"
  );
}

/**
 * What the screen knows of a cluster's version: its text and whether it is outside the range the
 * app declares (the screen decides that, once, from the backend's flag), not readable, or not
 * asked yet.
 */
export type VersionKnown =
  { status: "ok"; text: string; outside: boolean } | { status: "error" } | undefined;

/** One selected context as the status bar draws it. */
export type ContextStatus = {
  id: string;
  label: string;
  color: ConnectionColor | null;
  state: ContextState;
  /** The cluster's version text, or `null` when it is not known (yet, or it could not be read). */
  version: string | null;
  /** A version outside the declared range (only a notice: nothing is blocked by it). */
  versionOutside: boolean;
  /** The version could not be read. */
  versionFailed: boolean;
};

/**
 * The status of every selected context, in the order the contexts have in the kubeconfig. A
 * selected id that no connection has anymore is left out.
 */
export function contextStatuses(input: {
  connections: readonly ConnectionInfo[];
  selected: readonly string[];
  labels: Readonly<Record<string, string>>;
  colors: Readonly<Record<string, ConnectionColor | null | undefined>>;
  results: Readonly<Record<string, ContextResult | undefined>>;
  waiting: readonly string[];
  versions: Readonly<Record<string, VersionKnown>>;
}): ContextStatus[] {
  const chosen = new Set(input.selected);
  return input.connections
    .filter((row) => chosen.has(row.id))
    .map((row) => {
      const known = input.versions[row.id];
      return {
        id: row.id,
        label: input.labels[row.id] ?? row.name,
        color: input.colors[row.id] ?? null,
        state: contextState(row, input.results[row.id], input.waiting.includes(row.id)),
        version: known?.status === "ok" ? known.text : null,
        versionOutside: known?.status === "ok" && known.outside,
        versionFailed: known?.status === "error",
      };
    });
}

/**
 * The colour a tab carries. A tab of one object has the colour of its context; the list tab has
 * one only when a single context is selected (with several, no one colour is the list's).
 */
export function listTabColor(
  selected: readonly string[],
  colors: Readonly<Record<string, ConnectionColor | null | undefined>>,
): ConnectionColor | null {
  return selected.length === 1 ? (colors[selected[0]] ?? null) : null;
}
