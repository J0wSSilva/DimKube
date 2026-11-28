import { aliasKey } from "./connections.ts";
import type { ConnectionColor, ConnectionInfo, ConnectionMark } from "../types";

/**
 * The closed palette of connection colours. The ids are what the backend stores (the same list as
 * `CONNECTION_COLORS` in `preferences.rs`, compared in a test); the colour itself is a token per
 * theme in `tokens.css`, so nothing a file or a message says can put CSS on the screen.
 */
export const CONNECTION_COLORS: readonly ConnectionColor[] = [
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
];

export function isConnectionColor(value: unknown): value is ConnectionColor {
  return typeof value === "string" && (CONNECTION_COLORS as readonly string[]).includes(value);
}

/**
 * A shape per colour, so the mark never depends on telling hues apart: the swatch is also a circle,
 * a square, a diamond… and its name is always in the text a screen reader gets. (The favourite is a
 * star, which no colour uses.)
 */
export type MarkShape =
  "circle" | "square" | "diamond" | "triangle" | "triangle-down" | "hexagon" | "plus" | "pentagon";

export const MARK_SHAPES: Record<ConnectionColor, MarkShape> = {
  red: "square",
  orange: "triangle",
  yellow: "diamond",
  green: "circle",
  teal: "hexagon",
  blue: "triangle-down",
  purple: "pentagon",
  pink: "plus",
};

/** Paths in a 12 × 12 box. */
export const SHAPE_PATHS: Record<MarkShape, string> = {
  circle: "M6 1.2a4.8 4.8 0 1 0 0 9.6a4.8 4.8 0 1 0 0-9.6z",
  square: "M1.6 1.6h8.8v8.8H1.6z",
  diamond: "M6 .8l5.2 5.2L6 11.2.8 6z",
  triangle: "M6 1l5.2 9.4H.8z",
  "triangle-down": "M6 11L.8 1.6h10.4z",
  hexagon: "M3.2 1.6h5.6L11.4 6 8.8 10.4H3.2L.6 6z",
  plus: "M4.2 1h3.6v3.2H11v3.6H7.8V11H4.2V7.8H1V4.2h3.2z",
  pentagon: "M6 .9l4.9 3.6L9 10.4H3L1.1 4.5z",
};

export const STAR_PATH = "M6 .8l1.5 3.3 3.6.4-2.7 2.4.8 3.6L6 8.7 2.8 10.5l.8-3.6L.9 4.5l3.6-.4z";

export const EMPTY_MARK: ConnectionMark = { color: null, favorite: false };

/** The mark of a connection, by its stable identity (not the id, which changes every run). */
export function markOf(
  marks: Record<string, ConnectionMark>,
  connection: ConnectionInfo,
): ConnectionMark {
  return marks[aliasKey(connection)] ?? EMPTY_MARK;
}

/** The marks by connection id, for the screens that know a connection by its id. */
export function marksById(
  connections: ConnectionInfo[],
  marks: Record<string, ConnectionMark>,
): Record<string, ConnectionMark> {
  const found: Record<string, ConnectionMark> = {};
  for (const connection of connections) {
    const mark = marks[aliasKey(connection)];
    if (mark) found[connection.id] = mark;
  }
  return found;
}

/**
 * Favourites first, the rest in the order they came. The sort is stable, so the kubeconfig order
 * (which results and banners follow) is kept inside each group.
 */
export function favoritesFirst<T>(rows: T[], isFavorite: (row: T) => boolean): T[] {
  const rank = (row: T) => (isFavorite(row) ? 0 : 1);
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index)
    .map(({ row }) => row);
}
