import { createContext, useContext } from "react";
import { resolveShortcuts, type ResolvedShortcuts } from "./shortcuts";

/** The combinations the app answers to now; without a provider, the defaults. */
export const ShortcutsContext = createContext<ResolvedShortcuts>(resolveShortcuts({}));

export function useShortcuts(): ResolvedShortcuts {
  return useContext(ShortcutsContext);
}
