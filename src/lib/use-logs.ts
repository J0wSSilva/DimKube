import { useCallback, useEffect, useRef, useState } from "react";
import type {
  LogViewLine,
  LogOptions,
  LogRequest,
  LogSource,
  LogSourceState,
  LogState,
} from "../types";
import { invokeCommand } from "./ipc";
import { ENDED_LOG_STATES, MAX_LOG_LINES } from "./logs-contract";
import { isKnownBackendText } from "./backend-messages";
import type { Said } from "./i18n-context";

export type LogView = {
  state: LogState | "idle";
  message: Said | null;
  sources: LogSource[];
  sourceStates: LogSourceState[];
  /**
   * The most recent lines, at most `MAX_LOG_LINES`, oldest first. Where the stream of an origin
   * stopped there is a marker line (`end`), put right after the last line that came before it.
   */
  lines: LogViewLine[];
  /** The origins that already have their end-of-stream marker (each gets exactly one). */
  marked: number[];
  /** Every line received since the read began, including the ones no longer kept. */
  total: number;
  /** Lines never seen because the reader was too slow, and lines cut at the maximum length. */
  lost: number;
  truncated: number;
};

/** The markers for the origins that have none yet and whose stream is over, per `stateOf`. */
function markers(
  view: LogView,
  stateOf: (index: number) => LogSourceState | { state: LogState; message: null } | null,
): { lines: LogViewLine[]; marked: number[] } {
  const lines: LogViewLine[] = [];
  const marked = [...view.marked];
  for (const source of view.sources) {
    if (marked.includes(source.index)) continue;
    const found = stateOf(source.index);
    if (!found || !ENDED_LOG_STATES.includes(found.state)) continue;
    marked.push(source.index);
    lines.push({
      src: source.index,
      text: "",
      notice: false,
      end: { state: found.state, message: found.message },
    });
  }
  return { lines, marked };
}

const IDLE: LogView = {
  state: "idle",
  message: null,
  sources: [],
  sourceStates: [],
  lines: [],
  marked: [],
  total: 0,
  lost: 0,
  truncated: 0,
};

/**
 * Reading the logs of up to eight containers. The lines live only in memory and only the most
 * recent ones are kept, whatever the screen does (pausing the screen never grows the buffer);
 * each `start` replaces the previous session, and leaving the component stops the stream.
 */
export function useLogs() {
  const [view, setView] = useState<LogView>(IDLE);
  const session = useRef(0);
  const current = useRef<string | null>(null);

  const release = useCallback(() => {
    const id = current.current;
    current.current = null;
    if (id) void invokeCommand("logs_stop", { id }).catch(() => {});
  }, []);

  const stop = useCallback(() => {
    session.current++;
    release();
    setView((previous) => {
      if (previous.state === "idle") return previous;
      // Leaving a read puts the end of the origins still running on the screen.
      const added = markers(previous, () => ({ state: "stopped", message: null }));
      return {
        ...previous,
        state: "idle",
        lines: [...previous.lines, ...added.lines].slice(-MAX_LOG_LINES),
        marked: added.marked,
      };
    });
  }, [release]);

  useEffect(
    () => () => {
      session.current++;
      release();
    },
    [release],
  );

  const start = useCallback(
    async (options: LogOptions) => {
      const mine = ++session.current;
      release();
      setView({ ...IDLE, state: "connecting" });
      const request: LogRequest = {
        sources: options.sources,
        tailLines: options.tailLines,
        previous: options.previous,
        timestamps: options.timestamps,
        ...(options.sinceSeconds === null ? {} : { sinceSeconds: options.sinceSeconds }),
      };
      let id: string | undefined;
      try {
        const started = await invokeCommand("logs_start", { request });
        id = started.id;
        if (session.current !== mine) {
          void invokeCommand("logs_stop", { id }).catch(() => {});
          return;
        }
        current.current = id;
        setView((previous) => ({
          ...previous,
          sources: started.sources,
          sourceStates: started.sources.map(() => ({
            state: "connecting",
            message: null,
            reconnects: 0,
          })),
        }));
        let after = 0;
        while (session.current === mine) {
          const poll = await invokeCommand("logs_poll", { id, afterSeq: after, waitMs: 25_000 });
          if (session.current !== mine) return;
          // The answer must describe exactly the sources of this session.
          if (
            poll.sources.length !== started.sources.length ||
            poll.lines.some((item) => item.src >= started.sources.length)
          )
            throw new Error("incompatible");
          const idle = poll.seq === after && poll.lines.length === 0;
          after = poll.seq;
          setView((previous) => {
            // An origin whose stream is over gets its marker after the lines it sent.
            const added = markers(previous, (index) => poll.sources[index] ?? null);
            const grown = poll.lines.length > 0 || added.lines.length > 0;
            return {
              ...previous,
              state: poll.state,
              message: poll.message,
              sourceStates: poll.sources,
              lines: grown
                ? [...previous.lines, ...poll.lines, ...added.lines].slice(-MAX_LOG_LINES)
                : previous.lines,
              marked: added.marked,
              total: previous.total + poll.lines.length,
              lost: previous.lost + poll.lost,
              truncated: poll.truncated,
            };
          });
          if (poll.closed) break;
          // A long poll that returns unchanged is normal; many at once must never spin.
          if (idle) await new Promise((resolve) => setTimeout(resolve, 250));
        }
      } catch (failure) {
        if (session.current !== mine) return;
        setView((previous) => {
          const added = markers(previous, () => ({ state: "failed", message: null }));
          return {
            ...previous,
            state: "failed",
            lines: [...previous.lines, ...added.lines].slice(-MAX_LOG_LINES),
            marked: added.marked,
            message:
              // Refusals of the backend (validation, limits) are fixed sentences, known to the catalog.
              typeof failure === "string" && isKnownBackendText(failure)
                ? failure
                : { key: "lp.readFailed" },
          };
        });
      } finally {
        if (session.current === mine && id && current.current === id) {
          current.current = null;
          void invokeCommand("logs_stop", { id }).catch(() => {});
        }
      }
    },
    [release],
  );

  return { view, start, stop };
}
