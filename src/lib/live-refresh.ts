import { invokeCommand } from "./ipc";
import type { ScopeClock } from "./scope-cache";

/**
 * Asks the open streams of these connections to list again, so they agree with the cluster.
 * A refusal or a missing stream is not an error: the streams catch up by themselves.
 */
export async function refreshStreams(connectionIds: string[]): Promise<void> {
  await Promise.all(
    connectionIds.map((connectionId) =>
      invokeCommand("watch_refresh", { connectionId }).catch(() => undefined),
    ),
  );
}

/**
 * Everything the app knows about these connections is older than an operation (or a change of
 * credentials) that just finished: answers still in flight are refused, applied data is
 * forgotten, and the streams list again. The write operations of M09 call this when they end.
 */
export async function afterOperation(clock: ScopeClock, connectionIds: string[]): Promise<void> {
  for (const connectionId of connectionIds) clock.invalidate(connectionId);
  await refreshStreams(connectionIds);
}
