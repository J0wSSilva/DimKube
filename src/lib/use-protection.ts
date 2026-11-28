import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConnectionProtection, ProtectionMode } from "../types";
import { invokeCommand } from "./ipc";

/** What the screen shows of one connection: its mode and the seconds left of an unlock. */
export type ProtectionView = {
  mode: "normal" | ProtectionMode;
  /** Seconds left of an unlock, counted down on the screen; `null` when locked or not protected. */
  remainingSeconds: number | null;
};

export const NORMAL: ProtectionView = { mode: "normal", remainingSeconds: null };

type Snapshot = { at: number; list: ConnectionProtection[] };

/** What a fixed text can say about a failure; the backend's own sentence wins when it sent one. */
function said(reason: unknown): string | null {
  return typeof reason === "string" ? reason : null;
}

/**
 * The protection of every connection as the backend reports it (it is the one that blocks; this
 * only shows it). The time left of an unlock is counted down here once a second, and when it runs
 * out the backend is asked again, so a context never reads "unlocked" after it has locked.
 * `refreshKey` changes whenever the marks or the connections do.
 */
export function useProtection(refreshKey: string) {
  const [snapshot, setSnapshot] = useState<Snapshot>({ at: Date.now(), list: [] });
  const [now, setNow] = useState(() => Date.now());
  // A failed read says the screen may not show the block; a failed change says nothing changed.
  const [error, setError] = useState<{ kind: "read" | "change"; said: string | null } | null>(null);
  const alive = useRef(true);
  const asked = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const list = await invokeCommand("protection_status");
      if (alive.current && mine === asked.current) {
        setSnapshot({ at: Date.now(), list });
        setNow(Date.now());
        setError(null);
      }
    } catch (reason) {
      if (alive.current && mine === asked.current) setError({ kind: "read", said: said(reason) });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  const counting = snapshot.list.some((entry) => entry.unlockedSeconds !== null);
  useEffect(() => {
    if (!counting) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);

  // The unlock that ends first is read again the moment it ends, not up to a second later.
  const nextEnd = snapshot.list.reduce<number | null>((soonest, entry) => {
    if (entry.unlockedSeconds === null) return soonest;
    const end = snapshot.at + entry.unlockedSeconds * 1000;
    return soonest === null || end < soonest ? end : soonest;
  }, null);
  useEffect(() => {
    if (nextEnd === null) return undefined;
    const wait = nextEnd - Date.now();
    if (wait <= 0) return undefined;
    // A few milliseconds past the end, so a timer that fires early never reads "still unlocked".
    const timer = setTimeout(() => setNow(Date.now()), wait + 5);
    return () => clearTimeout(timer);
  }, [nextEnd, now]);

  const byId = useMemo(() => {
    const views: Record<string, ProtectionView> = {};
    const elapsed = Math.max(0, now - snapshot.at);
    for (const entry of snapshot.list) {
      if (entry.mode === "normal") continue;
      const left =
        entry.unlockedSeconds === null
          ? null
          : Math.ceil((entry.unlockedSeconds * 1000 - elapsed) / 1000);
      views[entry.connectionId] = {
        mode: entry.mode,
        remainingSeconds: left !== null && left > 0 ? left : null,
      };
    }
    return views;
  }, [snapshot, now]);

  // An unlock that ran out on the screen is confirmed with the backend, once.
  const expired = snapshot.list.some(
    (entry) =>
      entry.unlockedSeconds !== null &&
      entry.mode === "protected" &&
      byId[entry.connectionId]?.remainingSeconds === null,
  );
  useEffect(() => {
    if (expired) void refresh();
  }, [expired, refresh]);

  const adopt = useCallback((entry: ConnectionProtection) => {
    asked.current += 1;
    setSnapshot((previous) => ({
      at: Date.now(),
      list: [
        ...previous.list.filter((known) => known.connectionId !== entry.connectionId),
        ...(entry.mode === "normal" ? [] : [entry]),
      ],
    }));
    setNow(Date.now());
  }, []);

  const unlock = useCallback(
    async (connectionId: string, minutes: number): Promise<boolean> => {
      try {
        adopt(await invokeCommand("protection_unlock", { connectionId, minutes }));
        setError(null);
        return true;
      } catch (reason) {
        setError({ kind: "change", said: said(reason) });
        return false;
      }
    },
    [adopt],
  );

  const lock = useCallback(
    async (connectionId: string): Promise<boolean> => {
      try {
        adopt(await invokeCommand("protection_lock", { connectionId }));
        setError(null);
        return true;
      } catch (reason) {
        setError({ kind: "change", said: said(reason) });
        return false;
      }
    },
    [adopt],
  );

  return { byId, refresh, unlock, lock, error };
}
