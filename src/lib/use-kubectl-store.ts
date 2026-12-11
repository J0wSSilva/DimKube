import { useCallback, useEffect, useRef, useState } from "react";
import type { KubectlStoreView } from "../types";
import { invokeCommand } from "./ipc";
import type { Said } from "./i18n-context";

const FAILED: Said = { key: "kc.storeFailed" };

/**
 * What the console remembers on this computer (history of commands and favourites). Loaded once
 * and after each change; a failure shows its fixed text and keeps what was on screen.
 */
export function useKubectlStore() {
  const [view, setView] = useState<KubectlStoreView | null>(null);
  const [error, setError] = useState<Said | null>(null);
  const alive = useRef(true);

  const apply = useCallback(async (call: () => Promise<KubectlStoreView>) => {
    try {
      const next = await call();
      if (alive.current) {
        setView(next);
        setError(null);
      }
      return true;
    } catch (failure) {
      if (alive.current) setError(typeof failure === "string" ? failure : FAILED);
      return false;
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void apply(() => invokeCommand("kubectl_store"));
    return () => {
      alive.current = false;
    };
  }, [apply]);

  return {
    view,
    error,
    reload: useCallback(() => apply(() => invokeCommand("kubectl_store")), [apply]),
    setHistory: useCallback(
      (enabled: boolean) => apply(() => invokeCommand("kubectl_history_enable", { enabled })),
      [apply],
    ),
    deleteEntry: useCallback(
      (id: string) => apply(() => invokeCommand("kubectl_history_delete", { id })),
      [apply],
    ),
    clearHistory: useCallback(() => apply(() => invokeCommand("kubectl_history_clear")), [apply]),
    saveFavorite: useCallback(
      (name: string, args: string[]) =>
        apply(() => invokeCommand("kubectl_favorite_save", { name, args })),
      [apply],
    ),
    deleteFavorite: useCallback(
      (id: string) => apply(() => invokeCommand("kubectl_favorite_delete", { id })),
      [apply],
    ),
  };
}
