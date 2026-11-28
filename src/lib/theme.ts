import { useEffect, useLayoutEffect, useState } from "react";

import { type ResolvedTheme, type ThemeChoice } from "./theme-choices.ts";

export type { ResolvedTheme, ThemeChoice };

const QUERY = "(prefers-color-scheme: light)";

function systemQuery(): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(QUERY)
    : null;
}

/** What the choice means right now: "system" follows the operating system, dark when unknown; the others are themselves. */
export function resolveTheme(choice: ThemeChoice, systemIsLight: boolean): ResolvedTheme {
  if (choice === "system") return systemIsLight ? "light" : "dark";
  return choice;
}

function setAttributes(resolved: ResolvedTheme, choice: ThemeChoice) {
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themeChoice = choice;
}

/** Puts the theme on the page; every colour in the CSS comes from tokens under `[data-theme]`. */
export function applyTheme(choice: ThemeChoice): ResolvedTheme {
  const resolved = resolveTheme(choice, systemQuery()?.matches ?? false);
  setAttributes(resolved, choice);
  return resolved;
}

/** Whether the operating system is set to a light scheme; follows it while mounted. */
export function useSystemIsLight(): boolean {
  const [light, setLight] = useState(() => systemQuery()?.matches ?? false);
  useEffect(() => {
    const query = systemQuery();
    if (!query) return;
    const follow = () => setLight(query.matches);
    follow();
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, []);
  return light;
}

/** The theme in use for a choice, without touching the page. */
export function useResolvedTheme(choice: ThemeChoice): ResolvedTheme {
  return resolveTheme(choice, useSystemIsLight());
}

/** Applies the choice to the page, and follows the operating system while it is "system". */
export function useTheme(choice: ThemeChoice): ResolvedTheme {
  const resolved = useResolvedTheme(choice);
  useLayoutEffect(() => setAttributes(resolved, choice), [resolved, choice]);
  return resolved;
}
