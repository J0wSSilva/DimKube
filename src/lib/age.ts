export const MISSING = "—";

type AgeLanguage = "pt-BR" | "en";

/**
 * Relative age: "há 12 s", "há 40 min", "há 3 h", "há 2 d" (pt-BR, the default) or "12 s ago",
 * "40 min ago", "3 h ago", "2 d ago" (en). Accepts an ISO timestamp, epoch milliseconds or a Date;
 * anything that does not parse (or is absent) gives "—". A timestamp slightly in the future, from
 * clock skew, counts as zero seconds rather than a negative age.
 */
export function formatAge(
  timestamp: string | number | Date | null | undefined,
  now: number = Date.now(),
  language: AgeLanguage = "pt-BR",
): string {
  if (timestamp === null || timestamp === undefined || timestamp === "") {
    return MISSING;
  }
  const then = new Date(timestamp).getTime();
  if (Number.isNaN(then)) return MISSING;

  return formatSeconds(Math.floor((now - then) / 1000), language);
}

/**
 * Age for a row whose age was measured by the backend at `fetchedAt`
 * (epoch milliseconds): it keeps growing as the clock ticks, without a refetch.
 */
export function formatRowAge(
  ageSeconds: number | null,
  fetchedAt: number | null,
  now: number = Date.now(),
  language: AgeLanguage = "pt-BR",
): string {
  if (ageSeconds === null || !Number.isFinite(ageSeconds)) return MISSING;
  const elapsed = fetchedAt === null ? 0 : Math.max(0, now - fetchedAt) / 1000;
  return formatSeconds(Math.floor(ageSeconds + elapsed), language);
}

/** "há 12 s", "há 40 min", "há 3 h", "há 2 d"; a negative value counts as zero. */
export function formatSeconds(totalSeconds: number, language: AgeLanguage = "pt-BR"): string {
  const seconds = Math.max(0, totalSeconds);
  const say = (amount: number, unit: string) =>
    language === "en" ? `${amount} ${unit} ago` : `há ${amount} ${unit}`;
  if (seconds < 60) return say(seconds, "s");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return say(minutes, "min");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return say(hours, "h");
  return say(Math.floor(hours / 24), "d");
}
