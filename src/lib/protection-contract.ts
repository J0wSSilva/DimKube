import type { ConnectionProtection, ProtectionMode } from "../types";

/**
 * How long an unlock can last, in minutes: the same closed list as `UNLOCK_MINUTES` in
 * `protection.rs` (compared in a test), so no screen can ask for "forever".
 */
export const UNLOCK_MINUTES: readonly number[] = [5, 15, 30, 60];

export const PROTECTION_MODES: readonly ProtectionMode[] = ["protected", "readonly"];

/** The same limit as the backend; an answer beyond it is not trusted. */
export const MAX_PROTECTED = 200;
const MAX_STATUSES = 10_000;
const MAX_ID = 64;
const MAX_SECONDS = Math.max(...UNLOCK_MINUTES) * 60;

export function isProtectionMode(value: unknown): value is ProtectionMode {
  return typeof value === "string" && (PROTECTION_MODES as readonly string[]).includes(value);
}

const invalid = () => new Error("Resposta de proteção inválida.");

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One connection's protection, checked field by field. */
export function parseConnectionProtection(value: unknown): ConnectionProtection {
  if (!object(value)) throw invalid();
  const keys = Object.keys(value);
  if (keys.length !== 3 || !["connectionId", "mode", "unlockedSeconds"].every((k) => k in value)) {
    throw invalid();
  }
  const { connectionId, mode, unlockedSeconds } = value;
  if (
    typeof connectionId !== "string" ||
    connectionId === "" ||
    connectionId.length > MAX_ID ||
    !(mode === "normal" || isProtectionMode(mode)) ||
    !(
      unlockedSeconds === null ||
      (typeof unlockedSeconds === "number" &&
        Number.isInteger(unlockedSeconds) &&
        unlockedSeconds >= 1 &&
        unlockedSeconds <= MAX_SECONDS)
    ) ||
    // Only a protected context can be unlocked.
    (unlockedSeconds !== null && mode !== "protected")
  ) {
    throw invalid();
  }
  return { connectionId, mode, unlockedSeconds };
}

/** The marked connections the backend lists. */
export function parseProtectionStatuses(value: unknown): ConnectionProtection[] {
  if (!Array.isArray(value) || value.length > MAX_STATUSES) throw invalid();
  const seen = new Set<string>();
  return value.map((entry) => {
    const status = parseConnectionProtection(entry);
    if (seen.has(status.connectionId)) throw invalid();
    seen.add(status.connectionId);
    return status;
  });
}
