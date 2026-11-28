import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ConnectionColor,
  ConnectionMark,
  NewSavedForward,
  Preferences,
  PreferencesChange,
  PreferencesReset,
  PreferencesView,
  ProtectionMode,
} from "../types";
import { invokeCommand } from "./ipc";
import { createTranslate } from "./i18n";
import { DEFAULT_PREFERENCES, LEGACY_ALIASES_STORAGE_KEY } from "./preferences-contract";

/** What the backend said (already a sentence), or that it said nothing usable. */
type Failure = { said: string } | { said: null };

const failure = (reason: unknown): Failure => ({
  said: typeof reason === "string" ? reason : null,
});

/**
 * The preferences kept by the backend. The app opens with the defaults and never waits for them: a
 * change shows at once, is sent in order, and only the answer to the newest change replaces what is
 * on screen. A read that fails leaves the defaults and a fixed text; it never blocks the app.
 */
export function usePreferences() {
  const [view, setView] = useState<PreferencesView | null>(null);
  // Why the saved file could not be read, and why the last change could not be saved.
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState<Failure | null>(null);
  // Counts what has been sent: an older answer must not undo a newer, optimistic change.
  const sent = useRef(0);
  // What the backend said about the change that failed last, for a caller that shows it itself.
  const lastFailure = useRef<Failure | null>(null);
  const alive = useRef(true);
  // StrictMode runs effects twice in development; the file is read (and the old copy imported) once.
  const started = useRef(false);

  const adopt = useCallback((next: PreferencesView) => {
    if (alive.current) {
      setView(next);
      setLoadFailed(false);
      setSaveFailed(null);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    if (started.current) {
      return () => {
        alive.current = false;
      };
    }
    started.current = true;
    void (async () => {
      try {
        let legacy: string | null = null;
        try {
          legacy = localStorage.getItem(LEGACY_ALIASES_STORAGE_KEY);
        } catch {
          // Storage can be unavailable; there is then nothing to bring in.
        }
        let loaded: PreferencesView;
        if (legacy === null) {
          loaded = await invokeCommand("preferences_get");
        } else {
          loaded = await invokeCommand("preferences_import_legacy", { json: legacy });
          try {
            localStorage.removeItem(LEGACY_ALIASES_STORAGE_KEY);
          } catch {
            // The backend remembers that it imported them; a stale copy is harmless.
          }
        }
        // A change made while this was loading is newer than the file.
        if (sent.current === 0) adopt(loaded);
      } catch {
        if (alive.current) setLoadFailed(true);
      }
    })();
    return () => {
      alive.current = false;
    };
  }, [adopt]);

  const send = useCallback(
    async (change: PreferencesChange, optimistic: (current: Preferences) => Preferences) => {
      const mine = ++sent.current;
      lastFailure.current = null;
      setView((current) => ({
        ...(current ?? EMPTY_VIEW),
        preferences: optimistic((current ?? EMPTY_VIEW).preferences),
      }));
      try {
        const answer = await invokeCommand("preferences_update", { change });
        if (mine === sent.current) adopt(answer);
        else if (alive.current) setSaveFailed(null);
        return true;
      } catch (reason) {
        lastFailure.current = failure(reason);
        if (!alive.current) return false;
        setSaveFailed(failure(reason));
        // What is on screen was a guess: show what the backend really has.
        try {
          const real = await invokeCommand("preferences_get");
          if (mine === sent.current && alive.current) setView(real);
        } catch {
          // Keep the guess; the error text says it may not have been kept.
        }
        return false;
      }
    },
    [adopt],
  );

  const current = view ?? EMPTY_VIEW;
  // The fixed sentences follow the language in use; what the backend said is shown as it came.
  const t = createTranslate(current.preferences.language);
  return {
    view: current,
    preferences: current.preferences,
    /** True once the backend has answered (or failed to). */
    loaded: view !== null || loadFailed,
    loadError: loadFailed ? t("prefs.loadFailed") : null,
    saveError: saveFailed ? (saveFailed.said ?? t("prefs.saveFailed")) : null,
    /** `null`/empty removes the alias, restoring the context's own name. */
    setAlias: useCallback(
      (key: string, alias: string | null) => {
        const next = alias && alias.trim() !== "" ? alias : null;
        return send({ kind: "alias", key, alias: next }, (previous) => {
          const aliases = { ...previous.aliases };
          if (next === null) delete aliases[key];
          else aliases[key] = next;
          return { ...previous, aliases };
        });
      },
      [send],
    ),
    setLanguage: useCallback(
      (value: Preferences["language"]) =>
        send({ kind: "language", value }, (previous) => ({ ...previous, language: value })),
      [send],
    ),
    setTheme: useCallback(
      (value: Preferences["theme"]) =>
        send({ kind: "theme", value }, (previous) => ({ ...previous, theme: value })),
      [send],
    ),
    setDensity: useCallback(
      (value: Preferences["density"]) =>
        send({ kind: "density", value }, (previous) => ({ ...previous, density: value })),
      [send],
    ),
    setStartScreen: useCallback(
      (value: Preferences["startScreen"]) =>
        send({ kind: "startScreen", value }, (previous) => ({ ...previous, startScreen: value })),
      [send],
    ),
    /** `null` removes the custom shortcut, restoring the action's default. */
    setShortcut: useCallback(
      (action: string, combo: string | null) =>
        send({ kind: "shortcut", action, combo }, (previous) => {
          const shortcuts = { ...previous.shortcuts };
          if (combo === null) delete shortcuts[action];
          else shortcuts[action] = combo;
          return { ...previous, shortcuts };
        }),
      [send],
    ),
    setHiddenColumns: useCallback(
      (table: string, hidden: string[]) =>
        send({ kind: "columns", view: table, hidden }, (previous) => {
          const columns = { ...previous.columns };
          if (hidden.length === 0) delete columns[table];
          else columns[table] = hidden;
          return { ...previous, columns };
        }),
      [send],
    ),
    /** `null` takes the colour off; a connection left with neither colour nor star is forgotten. */
    setConnectionColor: useCallback(
      (key: string, color: ConnectionColor | null) =>
        send({ kind: "connectionColor", key, color }, (previous) => ({
          ...previous,
          connections: withMark(previous.connections, key, (mark) => ({ ...mark, color })),
        })),
      [send],
    ),
    setConnectionFavorite: useCallback(
      (key: string, favorite: boolean) =>
        send({ kind: "connectionFavorite", key, favorite }, (previous) => ({
          ...previous,
          connections: withMark(previous.connections, key, (mark) => ({ ...mark, favorite })),
        })),
      [send],
    ),
    /** `null` takes the protection off (a normal context). The backend decides what it blocks. */
    setConnectionProtection: useCallback(
      (key: string, mode: ProtectionMode | null) =>
        send({ kind: "connectionProtection", key, mode }, (previous) => {
          const protection = { ...previous.protection };
          if (mode === null) delete protection[key];
          else protection[key] = mode;
          return { ...previous, protection };
        }),
      [send],
    ),
    /**
     * Saves a port-forward. `null` when the backend kept it, otherwise the sentence it gave
     * (`""` when it gave none). The backend makes the id, so what is shown is its answer.
     */
    addSavedForward: useCallback(
      async (forward: NewSavedForward): Promise<string | null> => {
        const ok = await send({ kind: "savedForwardAdd", forward }, (previous) => previous);
        return ok ? null : (lastFailure.current?.said ?? "");
      },
      [send],
    ),
    removeSavedForward: useCallback(
      async (id: string): Promise<string | null> => {
        const ok = await send({ kind: "savedForwardRemove", id }, (previous) => ({
          ...previous,
          forwards: previous.forwards.filter((saved) => saved.id !== id),
        }));
        return ok ? null : (lastFailure.current?.said ?? "");
      },
      [send],
    ),
    /**
     * Applies the workspace preview the backend is holding (it merges the file into the
     * preferences) and shows the result. A failure is thrown for the caller to show; nothing
     * changed then.
     */
    applyWorkspace: useCallback(
      async (id: number) => {
        const answer = await invokeCommand("workspace_import_apply", { id });
        // Newer than any change still on its way.
        sent.current += 1;
        adopt(answer);
      },
      [adopt],
    ),
    reset: useCallback(
      (scope: PreferencesReset) =>
        send({ kind: "reset", scope }, (previous) => ({
          ...previous,
          ...(scope === "all" || scope === "aliases" ? { aliases: {} } : {}),
          ...(scope === "all" || scope === "columns" ? { columns: {} } : {}),
          ...(scope === "all" || scope === "shortcuts" ? { shortcuts: {} } : {}),
          ...(scope === "all" || scope === "connections" ? { connections: {} } : {}),
          ...(scope === "all" || scope === "appearance"
            ? {
                language: DEFAULT_PREFERENCES.language,
                theme: DEFAULT_PREFERENCES.theme,
                startScreen: DEFAULT_PREFERENCES.startScreen,
              }
            : {}),
        })),
      [send],
    ),
  };
}

/** The marks after `change` is applied to the one of `key` (none yet counts as empty). */
function withMark(
  marks: Record<string, ConnectionMark>,
  key: string,
  change: (mark: ConnectionMark) => ConnectionMark,
): Record<string, ConnectionMark> {
  const next = { ...marks };
  const mark = change(marks[key] ?? { color: null, favorite: false });
  if (mark.color === null && !mark.favorite) delete next[key];
  else next[key] = mark;
  return next;
}

const EMPTY_VIEW: PreferencesView = {
  preferences: DEFAULT_PREFERENCES,
  schemaVersion: 4,
  migratedFrom: null,
  dropped: 0,
  problem: null,
  backup: null,
};

export type PreferencesApi = ReturnType<typeof usePreferences>;
