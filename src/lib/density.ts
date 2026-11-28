/**
 * The closed set of densities. No React and no DOM here, so the preferences contract
 * (and the Node tests) can read it. The ids are what the backend stores and what `data-density` shows;
 * the names in each language are in the message catalogues.
 *
 * - `compact` is the table the app has always had: one line of 30 px per row, the default;
 * - `comfortable` is the same table with more air: rows of 38 px and a taller header.
 *
 * The heights live twice, on purpose: in `tokens.css` (`--row-h`, what is painted) and here
 * ({@link ROW_HEIGHTS}, what the windowed table does its arithmetic with). A Node test reads both and
 * fails if they ever differ.
 */
export const DENSITIES = ["comfortable", "compact"] as const;
export type Density = (typeof DENSITIES)[number];

export const DEFAULT_DENSITY: Density = "compact";

/** Height in pixels of one row of a table, per density. */
export const ROW_HEIGHTS: Readonly<Record<Density, number>> = {
  comfortable: 38,
  compact: 30,
};

export const isDensity = (value: unknown): value is Density =>
  typeof value === "string" && (DENSITIES as readonly string[]).includes(value);

/** Puts the density on the page; the row height and the header padding in the CSS follow it. */
export function applyDensity(density: Density): void {
  document.documentElement.dataset.density = density;
}
