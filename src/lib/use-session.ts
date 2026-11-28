import { useCallback, useEffect, useRef, useState } from "react";
import type { SavedSession, SessionView } from "../types";
import { invokeCommand } from "./ipc";

/** A change is written this long after the last one, so a burst of clicks is one write. */
export const SESSION_SAVE_DELAY_MS = 400;

/**
 * The memory of the screen (selection, table and tabs) between runs. It reads the saved session once,
 * writes the newest one a moment after the screen stops changing and again when the page is hidden,
 * and never gets in the way: a read that fails means an empty start, and a write that fails is shown
 * in Preferences and tried again with the next change.
 */
export function useSession() {
  const [remember, setRememberState] = useState(true);
  const [saveFailed, setSaveFailed] = useState(false);
  // Why the saved file was not used (told by the backend, in its words).
  const [problem, setProblem] = useState<SessionView["problem"]>(null);
  const loading = useRef<Promise<SessionView | null> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<SavedSession | null>(null);
  const lastSent = useRef("");
  const rememberRef = useRef(true);
  const alive = useRef(true);
  // A change of the switch on its way to the backend; a write waits for it, or it would be a no-op.
  const switching = useRef<Promise<void> | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** The saved session, read once (StrictMode runs effects twice). `null` when it cannot be read. */
  const load = useCallback((): Promise<SessionView | null> => {
    loading.current ??= invokeCommand("session_state_get").then(
      (view) => {
        rememberRef.current = view.remember;
        // What is already in the file is not written back unchanged.
        if (view.dropped === 0 && view.problem === null) {
          lastSent.current = JSON.stringify(view.session);
        }
        if (alive.current) {
          setRememberState(view.remember);
          setProblem(view.problem);
        }
        return view;
      },
      () => null,
    );
    return loading.current;
  }, []);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    const session = pending.current;
    pending.current = null;
    if (switching.current) await switching.current;
    if (session === null || !rememberRef.current) return;
    const text = JSON.stringify(session);
    if (text === lastSent.current) return;
    lastSent.current = text;
    try {
      await invokeCommand("session_state_save", { session });
      // The problem told at the start (a file that could not be used) stays on screen for the whole
      // run: the first write comes moments after opening and would otherwise hide it unread.
      if (alive.current) setSaveFailed(false);
    } catch {
      // Tried again with the next change.
      lastSent.current = "";
      if (alive.current) setSaveFailed(true);
    }
  }, []);

  /** Remembers `session` shortly; only the newest one is written. */
  const save = useCallback(
    (session: SavedSession) => {
      pending.current = session;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), SESSION_SAVE_DELAY_MS);
    },
    [flush],
  );

  useEffect(() => {
    const hide = () => void flush();
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pagehide", hide);
      clearTimeout(timer.current);
    };
  }, [flush]);

  /** Turns the memory on or off. Off forgets what was saved at once; on starts from what is shown. */
  const setRemember = useCallback(async (on: boolean) => {
    clearTimeout(timer.current);
    pending.current = null;
    // Shown at once; the backend's answer below is what stays.
    rememberRef.current = on;
    lastSent.current = "";
    setRememberState(on);
    const change = (async () => {
      try {
        const view = await invokeCommand("session_state_remember", { remember: on });
        rememberRef.current = view.remember;
        if (alive.current) {
          setRememberState(view.remember);
          setProblem(view.problem);
          setSaveFailed(false);
        }
      } catch {
        // The choice may not have been kept: show what the backend really has.
        try {
          const real = await invokeCommand("session_state_get");
          rememberRef.current = real.remember;
          if (alive.current) setRememberState(real.remember);
        } catch {
          // Keep the choice on screen; the notice says it may not have been saved.
        }
        if (alive.current) setSaveFailed(true);
      }
    })();
    switching.current = change;
    await change;
    if (switching.current === change) switching.current = null;
  }, []);

  return { remember, saveFailed, problem, load, save, flush, setRemember };
}

export type SessionApi = ReturnType<typeof useSession>;
