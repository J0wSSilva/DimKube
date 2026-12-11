import type { ProtectionView } from "./use-protection";

/**
 * What the screen knows about a context that cannot be written to right now: its mode and the name
 * shown for it. The screen only mirrors the backend (`Connections::ensure_writable`): this
 * decides which buttons are drawn as blocked, never whether a request may go.
 */
export type WriteBlock = {
  /**
   * `protected` and `readonly` are about a context. `removed` and `replaced` are
   * about the one object a detail tab holds, and `name` is then that object's name.
   */
  mode: "protected" | "readonly" | "removed" | "replaced";
  name: string;
};

/**
 * The block of one context, or `null` when it can be written to: not marked, or protected with an
 * unlock that still has time left. Read-only never unlocks. A protected context whose unlock ran out
 * is blocked at once (the countdown reaches `null` and the hook confirms it with the backend).
 */
export function writeBlockOf(view: ProtectionView | undefined, name: string): WriteBlock | null {
  if (view === undefined) return null;
  if (view.mode === "readonly") return { mode: "readonly", name };
  if (view.mode === "protected" && view.remainingSeconds === null) {
    return { mode: "protected", name };
  }
  return null;
}

/** The names of the blocked contexts among `ids`, in order and without repeats. */
export function blockedNames(
  ids: readonly string[],
  blockOf: (id: string) => WriteBlock | null,
): string[] {
  const names: string[] = [];
  for (const id of ids) {
    const block = blockOf(id);
    if (block !== null && !names.includes(block.name)) names.push(block.name);
  }
  return names;
}
