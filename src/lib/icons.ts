/**
 * The icon set of the interface: stroke icons drawn on a 24 × 24 grid.
 *
 * Every icon is a list of shapes with no colour of its own: the outline is drawn with
 * `currentColor` by `Icon`, so each icon takes the colour of the text next to it and follows the
 * theme (the colours come only from tokens.css). The drawing stays inside the live area (2 to 22),
 * so a 2-unit stroke with round caps never touches the edge of the box. Paths use only the absolute
 * commands M, L, H, V, C and Z; that keeps the geometry checkable by tests/icons.test.ts (every
 * point inside the box) and the set small.
 *
 * An icon is never the only thing a control says: it stands beside the words of the control, or the
 * control has an accessible name of its own (see `Icon`).
 */

export type IconShape =
  | { kind: "path"; d: string }
  | { kind: "circle"; cx: number; cy: number; r: number; dot?: boolean }
  | { kind: "rect"; x: number; y: number; width: number; height: number; rx: number };

/** The grid, the live area and the stroke every icon is drawn with. */
export const ICON_GRID = 24;
export const ICON_LIVE = { min: 2, max: 22 } as const;
export const ICON_STROKE = 2;

/** The sizes (px) an icon is drawn at. Below 12 px a 2-unit stroke is thinner than one pixel. */
export const ICON_SIZES = [12, 14, 16, 20, 24] as const;
export type IconSize = (typeof ICON_SIZES)[number];

const path = (d: string): IconShape => ({ kind: "path", d });
const circle = (cx: number, cy: number, r: number): IconShape => ({ kind: "circle", cx, cy, r });
const dot = (cx: number, cy: number): IconShape => ({ kind: "circle", cx, cy, r: 1, dot: true });
const rect = (x: number, y: number, width: number, height: number, rx = 2): IconShape => ({
  kind: "rect",
  x,
  y,
  width,
  height,
  rx,
});

/** The shackle of a padlock, closed. */
const SHACKLE = "M8 11 V8 C8 5.8 9.8 4 12 4 C14.2 4 16 5.8 16 8 V11";

export const ICONS = {
  "chevron-down": [path("M6 9 L12 15 L18 9")],
  "chevron-right": [path("M9 6 L15 12 L9 18")],
  "arrow-up": [path("M12 19 V5 M6 11 L12 5 L18 11")],
  "arrow-down": [path("M12 5 V19 M6 13 L12 19 L18 13")],
  close: [path("M6 6 L18 18 M18 6 L6 18")],
  check: [path("M5 12.5 L10 17.5 L19 7")],
  plus: [path("M12 5 V19 M5 12 H19")],
  warning: [path("M12 4 L21 19 H3 Z M12 10 V14"), dot(12, 16.8)],
  info: [circle(12, 12, 9), path("M12 11 V17"), dot(12, 7.6)],
  refresh: [
    path(
      "M20 12 C20 16.42 16.42 20 12 20 C7.58 20 4 16.42 4 12 C4 7.58 7.58 4 12 4 C14.1 4 16.1 4.9 17.7 6.3 M18.5 2.5 V6.5 H14.5",
    ),
  ],
  search: [circle(10.5, 10.5, 6.5), path("M15.5 15.5 L20 20")],
  filter: [path("M4 5 H20 L14 12.5 V19 L10 17 V12.5 Z")],
  columns: [rect(3, 4, 18, 16), path("M9 4 V20 M15 4 V20")],
  copy: [
    rect(8, 8, 12, 12),
    path("M16 8 V6 C16 4.9 15.1 4 14 4 H6 C4.9 4 4 4.9 4 6 V14 C4 15.1 4.9 16 6 16 H8"),
  ],
  lock: [rect(5, 11, 14, 9), path(SHACKLE), dot(12, 15.5)],
  unlock: [
    rect(5, 11, 14, 9),
    path("M8 11 V8 C8 5.8 9.8 4 12 4 C13.9 4 15.5 5.3 15.9 7"),
    dot(12, 15.5),
  ],
  eye: [
    path(
      "M2.5 12 C5 7.5 8.4 5.5 12 5.5 C15.6 5.5 19 7.5 21.5 12 C19 16.5 15.6 18.5 12 18.5 C8.4 18.5 5 16.5 2.5 12 Z",
    ),
    circle(12, 12, 3),
  ],
  prompt: [path("M5 7 L11 12 L5 17 M13 18 H19")],
  terminal: [rect(3, 4, 18, 16), path("M7 9.5 L10.5 12.5 L7 15.5 M13 16 H17")],
  split: [rect(3, 4, 18, 16), path("M12 4 V20")],
  sliders: [path("M4 7 H7 M11 7 H20 M4 17 H13 M17 17 H20"), circle(9, 7, 2), circle(15, 17, 2)],
  plug: [
    path("M9 3 V8 M15 3 V8 M7 8 H17 V12 C17 14.8 14.8 17 12 17 C9.2 17 7 14.8 7 12 Z M12 17 V21"),
  ],
  trash: [path("M4 7 H20 M9 7 V4 H15 V7 M6 7 L7 20 H17 L18 7 M10 11 V16 M14 11 V16")],
  pulse: [path("M3 12 H7 L9.5 6 L13 18 L15.5 12 H21")],
} as const satisfies Record<string, readonly IconShape[]>;

export type IconName = keyof typeof ICONS;

export const ICON_NAMES = Object.keys(ICONS) as IconName[];

/** The icon a sort direction draws. */
export function sortIcon(direction: "asc" | "desc"): IconName {
  return direction === "asc" ? "arrow-up" : "arrow-down";
}
