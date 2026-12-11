import { isKnownBackendText } from "./backend-messages";
import { useEffect, useRef, useState } from "react";
import type { WatchPoll } from "../types";
import type { RowRule } from "./resource-contract";
import type { WatchRequest } from "./watch-contract";
import { invokeCommand, pollWatch } from "./ipc";

export type WatchScope = { request: WatchRequest; rule: RowRule };
export type WatchStatus = Omit<WatchPoll, "data">;

/** A consumer only while its listing is visible; scope changes invalidate late IPC answers. */
export function useWatch(
  enabled: boolean,
  scopes: WatchScope[],
  onUpdate: (context: string, update: WatchPoll) => void,
  /** Who reads: a list or a detail tab. A stream ends with its last consumer. */
  consumer = "list",
  /** Changing it restarts the streams (for example after the connections were replaced). */
  restart = 0,
) {
  const [statuses, setStatuses] = useState<Record<string, WatchStatus>>({});
  const callback = useRef(onUpdate);
  callback.current = onUpdate;
  const scopeKey = JSON.stringify(scopes);
  const current = useRef("");
  current.current = enabled ? scopeKey : "";
  useEffect(() => {
    setStatuses({});
    if (!enabled) return;
    let active = true;
    const ids = new Set<string>();
    const stop = (id: string) => {
      void invokeCommand("watch_stop", { id, consumer }).catch(() => {});
    };
    const captured = JSON.parse(scopeKey) as WatchScope[];
    for (const { request, rule } of captured) {
      const context = request.connectionId;
      setStatuses((previous) => ({
        ...previous,
        [context]: {
          seq: 0,
          phase: "listing",
          attempt: 0,
          message: null,
          phaseSince: Date.now(),
          lastSync: null,
          closed: false,
        },
      }));
      void (async () => {
        let id: string | undefined;
        try {
          const started = await invokeCommand("watch_start", { request, consumer });
          id = started.id;
          if (!active) {
            stop(id);
            return;
          }
          ids.add(id);
          let after = 0;
          while (active) {
            const update = await pollWatch(id, consumer, after, context, rule);
            if (!active || current.current !== scopeKey) break;
            // A long poll that comes back unchanged is normal; one that comes back at once, over
            // and over, is not, and must never spin.
            const idle = update.seq === after && !update.data;
            after = update.seq;
            if (idle && !update.closed) await new Promise((resolve) => setTimeout(resolve, 250));
            const { data: _data, ...status } = update;
            setStatuses((previous) => (active ? { ...previous, [context]: status } : previous));
            callback.current(context, update);
            if (update.closed) break;
          }
        } catch (failure) {
          if (active)
            setStatuses((previous) => ({
              ...previous,
              [context]: {
                seq: 0,
                phase: "unavailable",
                attempt: 0,
                message:
                  // Only a refusal of the backend (a limit) is shown as it came: fixed texts.
                  typeof failure === "string" && isKnownBackendText(failure)
                    ? failure
                    : "Falha na atualização contínua. Desative e ative para tentar novamente; os últimos dados foram preservados.",
                phaseSince: Date.now(),
                lastSync: null,
                closed: true,
              },
            }));
        } finally {
          if (id && ids.delete(id)) stop(id);
        }
      })();
    }
    return () => {
      active = false;
      for (const id of ids) stop(id);
      ids.clear();
    };
  }, [enabled, scopeKey, consumer, restart]);
  return statuses;
}
