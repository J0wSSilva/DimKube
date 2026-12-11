import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { ProtectionView } from "./use-protection";
import { writeBlockOf, type WriteBlock } from "./write-guard";

/** Which block, if any, a connection id has. Without a provider nothing is blocked on the screen. */
export type BlockOf = (connectionId: string | null | undefined) => WriteBlock | null;

const NONE: BlockOf = () => null;

const WriteGuardContext = createContext<BlockOf>(NONE);

/**
 * Gives every write control below it the protection of the contexts. The value follows
 * `protection` (the hook that counts the unlock down), so unlocking enables the controls at once and
 * an unlock that runs out blocks them again without a reload. `labels` is the name shown for each
 * connection id.
 */
export function WriteGuardProvider({
  protection,
  labels,
  children,
}: {
  protection: Record<string, ProtectionView>;
  labels: Record<string, string>;
  children: ReactNode;
}) {
  const value = useMemo<BlockOf>(
    () => (connectionId) =>
      connectionId === null || connectionId === undefined
        ? null
        : writeBlockOf(protection[connectionId], labels[connectionId] ?? connectionId),
    [protection, labels],
  );
  return <WriteGuardContext.Provider value={value}>{children}</WriteGuardContext.Provider>;
}

/**
 * A detail tab whose object is gone: every write control below it, for the
 * connection of that object, is blocked with the reason of the object. It comes before the block
 * of the context, because unlocking the context would not bring the object back.
 */
export function ObjectGoneProvider({
  connectionId,
  block,
  children,
}: {
  connectionId: string;
  block: WriteBlock | null;
  children: ReactNode;
}) {
  const outer = useContext(WriteGuardContext);
  const value = useMemo<BlockOf>(
    () => (id) => (block !== null && id === connectionId ? block : outer(id)),
    [outer, block, connectionId],
  );
  return <WriteGuardContext.Provider value={value}>{children}</WriteGuardContext.Provider>;
}

/** The block of any connection id (for a control that depends on a chosen context). */
export function useBlockOf(): BlockOf {
  return useContext(WriteGuardContext);
}

/** The block of one connection, or `null` when it can be written to. */
export function useWriteBlock(connectionId: string | null | undefined): WriteBlock | null {
  return useContext(WriteGuardContext)(connectionId);
}
