/**
 * The split view: two tabs side by side in the main area. The selected tab is
 * the one the tab bar shows as selected; the other, the "side" tab, stays visible next to it. Pure
 * rules only: which tab is the side one, in which order the panes sit and how the divider moves.
 */

/** The share of the left pane, in percent. Each pane keeps at least `SPLIT_MIN` of the width. */
export const SPLIT_MIN = 30;
export const SPLIT_MAX = 70;
export const SPLIT_STEP = 5;
export const SPLIT_DEFAULT = 50;

/** The list tab: the first one, always present and never closable. */
export const LIST_TAB = "namespace-tab";

/** A ratio kept inside the limits; a value that is not a number falls back to the default. */
export function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return SPLIT_DEFAULT;
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, Math.round(value)));
}

/**
 * The new ratio for a key on the divider, or `null` when the key is not for it. The arrows move by
 * one step, Home and End go to the limits. The caller applies it to the left pane.
 */
export function stepRatio(ratio: number, key: string): number | null {
  if (key === "ArrowLeft" || key === "ArrowUp") return clampRatio(ratio - SPLIT_STEP);
  if (key === "ArrowRight" || key === "ArrowDown") return clampRatio(ratio + SPLIT_STEP);
  if (key === "Home") return SPLIT_MIN;
  if (key === "End") return SPLIT_MAX;
  return null;
}

/** The ratio for a pointer at `x` over a container that starts at `left` and is `width` wide. */
export function ratioFromPointer(x: number, left: number, width: number): number {
  if (!(width > 0)) return SPLIT_DEFAULT;
  return clampRatio(((x - left) / width) * 100);
}

/**
 * The side tab that counts: it must still exist and must not be the selected one. Anything else
 * means there is no split (a closed tab never comes back as the side one by itself).
 */
export function validSide(side: string | null, active: string, ids: string[]): string | null {
  return side !== null && side !== active && ids.includes(side) ? side : null;
}

/**
 * The side tab a click on "Split" picks: when the list is selected, the newest detail; otherwise
 * the list. `null` when there is no other tab (nothing to put next to this one).
 */
export function defaultSide(active: string, ids: string[]): string | null {
  const others = ids.filter((id) => id !== active);
  if (others.length === 0) return null;
  if (active === LIST_TAB) return others[others.length - 1];
  return others.includes(LIST_TAB) ? LIST_TAB : others[0];
}

/**
 * After the selected tab changed from `before` to `active`: a side tab that was just selected
 * swaps places with the one that was (so the pair stays on screen); a side tab that no longer
 * exists ends the split.
 */
export function nextSide(
  side: string | null,
  before: string,
  active: string,
  ids: string[],
): string | null {
  if (side === null) return null;
  if (side === active) return before !== active && ids.includes(before) ? before : null;
  return ids.includes(side) ? side : null;
}

/** The two panes in the order they sit on screen: the order of the tab bar, never the click order. */
export function paneOrder(
  active: string,
  side: string | null,
  ids: string[],
): [string, string] | null {
  if (side === null || side === active) return null;
  const first = ids.indexOf(active) <= ids.indexOf(side) ? active : side;
  return [first, first === active ? side : active];
}

/** The tabs that are on screen: both panes of a split, else only the selected one. */
export function visibleTabs(active: string, side: string | null): string[] {
  return side !== null && side !== active ? [active, side] : [active];
}
