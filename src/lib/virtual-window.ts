// Which rows of a long, fixed-height list are drawn. The log screen holds up to
// 5 000 lines; drawing all of them on every answer is what froze a slow machine, so only the rows
// in view and a few around them exist in the page.

/** Height of one row of the log, in pixels (the stylesheet uses the same value). */
export const LOG_ROW_HEIGHT = 20;
/** Rows drawn beyond each edge of the viewport, so a quick scroll never shows a gap. */
export const LOG_OVERSCAN = 12;
/** The viewport height assumed when the element cannot be measured (not laid out yet). */
export const LOG_DEFAULT_VIEWPORT = 320;

export type RowRange = { start: number; end: number };

/** The rows `[start, end)` to draw, always inside `[0, total]`; any bad number is treated as 0. */
export function visibleRange(
  total: number,
  scrollTop: number,
  viewport: number,
  rowHeight = LOG_ROW_HEIGHT,
  overscan = LOG_OVERSCAN,
): RowRange {
  const count = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  const top = Number.isFinite(scrollTop) && scrollTop > 0 ? scrollTop : 0;
  const height = Number.isFinite(viewport) && viewport > 0 ? viewport : LOG_DEFAULT_VIEWPORT;
  const first = Math.floor(top / rowHeight) - overscan;
  const last = Math.ceil((top + height) / rowHeight) + overscan;
  const start = Math.min(count, Math.max(0, first));
  return { start, end: Math.min(count, Math.max(start, last)) };
}

/** Height of one name in a windowed menu, in pixels (DropdownMenu.css uses the same value). */
export const MENU_ROW_HEIGHT = 28;
/** A menu draws every name up to this many; above it only a window of them. */
export const MENU_WINDOW_ABOVE = 200;
