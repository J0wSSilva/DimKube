import type { ResourceRef, ResourceRow, ServerQuery, ViewKey, WatchData } from "../types";

/**
 * A cache entry is one connection and one scope: the view (a kind or a custom type), the
 * namespace and the server filters. Nothing is shared across any of them.
 */
export function scopeKey(
  connectionId: string,
  view: ViewKey,
  namespace: string | null,
  query: ServerQuery,
): string {
  return JSON.stringify([connectionId, view, namespace, query.exactName, query.labelSelector]);
}

/**
 * Orders the writers of one scope. A list is stamped when it is *requested*, live data when it
 * *arrives*; an answer is applied only if nothing newer has been applied since it was requested,
 * so a slow list can never overwrite what a stream delivered meanwhile, and an old list can never
 * overwrite a newer one. Data of a connection is dropped wholesale by `invalidate`.
 */
export class ScopeClock {
  private clock = 0;
  private applied = new Map<string, { stamp: number; live: boolean }>();
  private floor = new Map<string, number>();

  /** The stamp of a request that is starting now. */
  begin(): number {
    return ++this.clock;
  }

  /**
   * Whether the answer of a list requested at `ticket` may be applied. It never overwrites a
   * newer list, nor live data while the stream is healthy. While the stream is not live
   * (reconnecting, stale, ended) its data is no fresher than the list, so only invalidation
   * and newer lists refuse it.
   */
  acceptList(connectionId: string, key: string, ticket: number, streamLive: boolean): boolean {
    if (ticket <= (this.floor.get(connectionId) ?? 0)) return false;
    const last = this.applied.get(key);
    if (last && ticket < last.stamp && (!last.live || streamLive)) return false;
    this.applied.set(key, { stamp: ticket, live: false });
    return true;
  }

  /** Live data of the scope arrived: anything requested before now is older. */
  applyLive(key: string): void {
    this.applied.set(key, { stamp: ++this.clock, live: true });
  }

  /**
   * After an operation or a change of credentials: whatever was requested before this moment
   * for the connection is refused when it answers, and what was applied is forgotten.
   */
  invalidate(connectionId: string): void {
    this.floor.set(connectionId, ++this.clock);
    for (const key of [...this.applied.keys()]) {
      if (JSON.parse(key)[0] === connectionId) this.applied.delete(key);
    }
  }
}

export type Lifecycle = "present" | "removed" | "replaced";

/**
 * What a stream says about one object, by UID. An object that disappears is removed; another
 * object with the same name and another UID is a replacement, and the old UID is never
 * updated from it.
 */
export function nextLifecycle(
  previous: Lifecycle,
  data: WatchData,
  ref: Pick<ResourceRef, "uid" | "name" | "namespace">,
): Lifecycle {
  const sameName = (row: ResourceRow) =>
    row.name === ref.name && (row.namespace ?? null) === (ref.namespace ?? null);
  if (data.kind === "snapshot") {
    if (data.rows.some((row) => row.uid === ref.uid)) return "present";
    return data.rows.some(sameName) ? "replaced" : "removed";
  }
  if (data.upserts.some((row) => row.uid === ref.uid)) return "present";
  if (data.removed.includes(ref.uid)) {
    return data.upserts.some(sameName) ? "replaced" : "removed";
  }
  // Another UID under the name: a replacement, whether the old one was seen leaving or not. A
  // removed object that comes back under a new UID must be said to be another object.
  if (previous !== "replaced" && data.upserts.some(sameName)) return "replaced";
  return previous;
}

/** Whether this row is the very object the target names (same UID, never just the same name). */
export function sameObject(row: ResourceRow, ref: Pick<ResourceRef, "uid">): boolean {
  return row.uid === ref.uid;
}
