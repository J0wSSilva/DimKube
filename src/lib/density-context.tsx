import { createContext, useContext, useLayoutEffect } from "react";
import { DEFAULT_DENSITY, ROW_HEIGHTS, applyDensity, type Density } from "./density.ts";

/** The density in use; without a provider, the default (rows of 30 px). */
export const DensityContext = createContext<Density>(DEFAULT_DENSITY);

export function useDensity(): Density {
  return useContext(DensityContext);
}

/** The height of one table row now, the number the windowed table counts with. */
export function useRowHeight(): number {
  return ROW_HEIGHTS[useDensity()];
}

/** Applies the choice to the page (`data-density` on the root), before the next paint. */
export function useApplyDensity(density: Density): void {
  useLayoutEffect(() => applyDensity(density), [density]);
}
