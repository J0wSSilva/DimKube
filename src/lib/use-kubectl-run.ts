import { useCallback, useEffect, useRef, useState } from "react";
import type { KubectlLine, KubectlPreview, KubectlRunState } from "../types";
import { invokeCommand } from "./ipc";
import { MAX_SCREEN_LINES } from "./kubectl-contract";
import type { Said } from "./i18n-context";

export type RunView = {
  state: KubectlRunState | "idle" | "starting";
  /** Fixed text of the console or the backend's refusal; never the command's own output. */
  message: Said | null;
  preview: KubectlPreview | null;
  /** The command went into the history. */
  recorded: boolean;
  /** The most recent lines, at most `MAX_SCREEN_LINES`, oldest first. */
  lines: KubectlLine[];
  /** Every line received since the start, including the ones no longer kept. */
  total: number;
  lost: number;
  truncated: number;
  exitCode: number | null;
  signaled: boolean;
  durationMs: number;
};

export const IDLE: RunView = {
  state: "idle",
  message: null,
  preview: null,
  recorded: false,
  lines: [],
  total: 0,
  lost: 0,
  truncated: 0,
  exitCode: null,
  signaled: false,
  durationMs: 0,
};

export type RunRequest = {
  connectionId: string;
  namespace: string;
  args: string[];
  binaryPath: string | null;
  record: boolean;
};

export const busy = (view: RunView) => view.state === "starting" || view.state === "running";

/**
 * The runs of the console, one per destination (connection and namespace): each destination keeps
 * its own output and its own run, so changing the destination on screen never stops another one.
 * The output lives only in memory and only the most recent lines are kept; a new `start` replaces
 * the previous run of that destination, `cancel` asks the backend to end the process and
 * everything it started, and leaving the component releases every run.
 */
export function useKubectlRuns() {
  const [views, setViews] = useState<Record<string, RunView>>({});
  const sessions = useRef(new Map<string, number>());
  const current = useRef(new Map<string, string>());

  const release = useCallback((key: string) => {
    const id = current.current.get(key);
    current.current.delete(key);
    if (id) void invokeCommand("kubectl_release", { id }).catch(() => {});
  }, []);

  useEffect(() => {
    const ids = current.current;
    const mine = sessions.current;
    return () => {
      // Every run, also one whose start has not been answered yet, is no longer anyone's.
      for (const key of [...mine.keys()]) mine.set(key, (mine.get(key) ?? 0) + 1);
      for (const id of ids.values()) void invokeCommand("kubectl_release", { id }).catch(() => {});
      ids.clear();
    };
  }, []);

  const cancel = useCallback((key: string) => {
    const id = current.current.get(key);
    if (id) void invokeCommand("kubectl_cancel", { id }).catch(() => {});
  }, []);

  const start = useCallback(
    async (key: string, request: RunRequest, onStarted?: (recorded: boolean) => void) => {
      const mine = (sessions.current.get(key) ?? 0) + 1;
      sessions.current.set(key, mine);
      const update = (change: (previous: RunView) => RunView) =>
        setViews((all) => ({ ...all, [key]: change(all[key] ?? IDLE) }));
      release(key);
      setViews((all) => ({ ...all, [key]: { ...IDLE, state: "starting" } }));
      const live = () => sessions.current.get(key) === mine;
      let id: string | undefined;
      try {
        const started = await invokeCommand("kubectl_run", request);
        id = started.id;
        if (!live()) {
          void invokeCommand("kubectl_release", { id }).catch(() => {});
          return;
        }
        current.current.set(key, id);
        onStarted?.(started.recorded);
        update(() => ({
          ...IDLE,
          state: "running",
          preview: started.preview,
          recorded: started.recorded,
        }));
        let after = 0;
        while (live()) {
          const poll = await invokeCommand("kubectl_poll", { id, afterSeq: after, waitMs: 25_000 });
          if (!live()) return;
          const idle = poll.seq === after && poll.lines.length === 0;
          after = poll.seq;
          update((previous) => ({
            ...previous,
            state: poll.state,
            message: poll.message,
            lines:
              poll.lines.length === 0
                ? previous.lines
                : [...previous.lines, ...poll.lines].slice(-MAX_SCREEN_LINES),
            total: previous.total + poll.lines.length,
            lost: previous.lost + poll.lost,
            truncated: poll.truncated,
            exitCode: poll.exitCode,
            signaled: poll.signaled,
            durationMs: poll.durationMs,
          }));
          if (poll.closed) break;
          // A long poll that returns unchanged is normal; many at once must never spin.
          if (idle) await new Promise((resolve) => setTimeout(resolve, 250));
        }
      } catch (failure) {
        if (!live()) return;
        update((previous) => ({
          ...previous,
          state: "failed",
          // Refusals of the backend (validation, limits) are fixed sentences.
          message: typeof failure === "string" ? failure : { key: "kc.followFailed" },
        }));
      } finally {
        if (live() && id && current.current.get(key) === id) {
          current.current.delete(key);
          void invokeCommand("kubectl_release", { id }).catch(() => {});
        }
      }
    },
    [release],
  );

  return { views, start, cancel };
}
