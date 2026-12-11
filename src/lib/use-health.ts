import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ContextResult } from "../types";
import { invokeCommand } from "./ipc";
import { QueryLane } from "./query-control";
import {
  HEALTH_KINDS,
  buildContextHealth,
  type ContextHealth,
  type HealthAnswers,
  type HealthKind,
} from "./health.ts";

type Reading = {
  answers: HealthAnswers;
  /** Kinds asked whose answer has not come yet. */
  pending: ReadonlySet<HealthKind>;
  /** When the last answer arrived, for "read at". */
  at: number | null;
};

const NONE: ReadonlySet<HealthKind> = new Set();

const failure = (context: string, reason: unknown): ContextResult => ({
  context,
  ok: false,
  rows: [],
  error: String(reason),
  partial: false,
  denied: false,
  continuation: null,
});

/**
 * The health of the given contexts: for each one, the six lists of {@link HEALTH_KINDS} across every
 * namespace, asked on the `health` lane and applied one answer at a time. A context that answers
 * slowly, fails or is refused never holds back another: each (context, kind) answer is applied alone
 * when it arrives, and a failure becomes that context's own state. Nothing is written to a cluster.
 *
 * Nothing is asked until `enabled` (the tab is the one shown, or the start screen asked for it); after
 * that, a context that joins the selection is read, and `refresh` reads every selected one again,
 * keeping what was on screen until each new answer replaces it.
 */
export function useHealth(contexts: string[], enabled: boolean) {
  const [lane] = useState(() => new QueryLane("health"));
  const [readings, setReadings] = useState<Record<string, Reading>>({});
  const requested = useRef(new Set<string>());
  const inFlight = useRef(new Map<string, Set<HealthKind>>());
  const [reads, setReads] = useState(0);

  const run = useCallback(
    (targets: string[]) => {
      if (targets.length === 0) return;
      // One ticket per reading: a newer one ends the older requests on the backend, so those that
      // were still open are asked again together with the new targets.
      const all = [...new Set([...targets, ...inFlight.current.keys()])];
      const ticket = lane.start();
      setReads((value) => value + 1);
      setReadings((previous) => {
        const next = { ...previous };
        for (const context of all) {
          next[context] = {
            answers: previous[context]?.answers ?? {},
            pending: new Set(HEALTH_KINDS),
            at: previous[context]?.at ?? null,
          };
        }
        return next;
      });
      for (const context of all) {
        requested.current.add(context);
        inFlight.current.set(context, new Set(HEALTH_KINDS));
      }
      for (const context of all) {
        for (const kind of HEALTH_KINDS) {
          void invokeCommand("list_resources", {
            ticket,
            request: { kind, contexts: [context], namespace: null },
          })
            .then(
              (results) => results.find((result) => result.context === context),
              (reason: unknown) => failure(context, reason),
            )
            .then((result) => {
              if (!lane.current(ticket)) return;
              const answer = result ?? failure(context, "Sem resposta do contexto.");
              const open = inFlight.current.get(context);
              open?.delete(kind);
              if (open?.size === 0) inFlight.current.delete(context);
              setReadings((previous) => {
                const reading = previous[context];
                if (!reading) return previous;
                const pending = new Set(reading.pending);
                pending.delete(kind);
                return {
                  ...previous,
                  [context]: {
                    answers: { ...reading.answers, [kind]: answer },
                    pending: pending.size === 0 ? NONE : pending,
                    at: Date.now(),
                  },
                };
              });
            });
        }
      }
    },
    [lane],
  );

  const key = JSON.stringify(contexts);
  useEffect(() => {
    if (!enabled) return;
    const missing = contexts.filter((context) => !requested.current.has(context));
    // A context that left the selection is forgotten, so joining again reads it again.
    for (const context of [...requested.current]) {
      if (!contexts.includes(context)) {
        requested.current.delete(context);
        inFlight.current.delete(context);
        setReadings((previous) => {
          const { [context]: _gone, ...rest } = previous;
          return rest;
        });
      }
    }
    run(missing);
    // `contexts` is read through its key: a new array with the same ids reads nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, run]);

  // Leaving the screen ends what is still being read, and forgets what was asked: a mount that follows
  // (React runs every effect twice in development) reads again instead of waiting for answers that the
  // cancellation above already ended.
  useEffect(
    () => () => {
      lane.cancel();
      requested.current.clear();
      inFlight.current.clear();
    },
    [lane],
  );

  const refresh = useCallback(() => {
    run(contexts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, run]);

  const health = useMemo(() => {
    const byContext: Record<string, ContextHealth> = {};
    for (const context of contexts) {
      const reading = readings[context];
      byContext[context] = buildContextHealth(
        context,
        reading?.answers ?? {},
        reading ? reading.pending : new Set(HEALTH_KINDS),
      );
    }
    return byContext;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, readings]);

  const readAt = useMemo(
    () => Object.fromEntries(contexts.map((context) => [context, readings[context]?.at ?? null])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, readings],
  );

  return { health, readAt, refresh, reads };
}
