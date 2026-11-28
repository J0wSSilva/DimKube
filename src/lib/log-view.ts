import type { LogLine, LogSource, LogViewLine } from "../types";
import { formatLogLine } from "./logs-contract.ts";
import {
  BudgetExceeded,
  SafeRegex,
  SafeRegexError,
  compileSafeRegex,
  type Budget,
  type SafeRegexErrorCode,
} from "./safe-regex.ts";

// What the log screen does with the lines it already holds, all of it pure and in
// memory: a level read from the text of each line, a time read from its head, the search box with
// regex, case and inversion (on the safe regex engine), the histogram of lines over time and the
// window of rows that is drawn. Nothing here is sent anywhere or written to disk.

// ---------------------------------------------------------------------------------------------
// Level and time of a line
// ---------------------------------------------------------------------------------------------

export type LogLevel = "fatal" | "error" | "warn" | "info" | "debug" | "trace";
/** "none" is a line whose text names no level (the screen never guesses one). */
export type LevelKey = LogLevel | "none";
/** Most severe first: the order of the filter and of the colours. */
export const LEVEL_KEYS: readonly LevelKey[] = [
  "fatal",
  "error",
  "warn",
  "info",
  "debug",
  "trace",
  "none",
];

/** Only the head of a line is read for a level or a time: lines are cut at 16 KiB by the backend. */
const HEAD_CHARS = 512;
/** A bare upper-case level word is looked for only this far into the message. */
const WORD_CHARS = 120;

const LEVEL_WORDS: Readonly<Record<string, LogLevel>> = {
  trace: "trace",
  trc: "trace",
  debug: "debug",
  dbg: "debug",
  info: "info",
  inf: "info",
  information: "info",
  notice: "info",
  warn: "warn",
  warning: "warn",
  wrn: "warn",
  aviso: "warn",
  error: "error",
  err: "error",
  erro: "error",
  severe: "error",
  fatal: "fatal",
  ftl: "fatal",
  crit: "fatal",
  critical: "fatal",
  panic: "fatal",
  emerg: "fatal",
  emergency: "fatal",
};
/** The numeric levels of the common JSON loggers (10 trace ... 60 fatal), plus the syslog ones. */
const NUMERIC_LEVELS: Readonly<Record<string, LogLevel>> = {
  "10": "trace",
  "20": "debug",
  "30": "info",
  "40": "warn",
  "50": "error",
  "60": "fatal",
};
const KLOG_LEVELS: Readonly<Record<string, LogLevel>> = {
  I: "info",
  W: "warn",
  E: "error",
  F: "fatal",
};

const ISO_SOURCE =
  "(\\d{4})-(\\d\\d)-(\\d\\d)[T ](\\d\\d):(\\d\\d):(\\d\\d)(?:[.,](\\d{1,9}))?(Z|[+-]\\d\\d(?::?\\d\\d)?)?";
/** A timestamp the head of the line starts with (the one Kubernetes adds, or the application's own). */
const LEADING_TIME = new RegExp(`^\\s*\\[?${ISO_SOURCE}`);
/** A timestamp under the usual keys of JSON and logfmt lines. */
const KEYED_TIME = new RegExp(
  `(?:"(?:time|ts|timestamp|@timestamp|datetime)"\\s*:\\s*"|(?:^|[\\s,;])(?:time|ts|timestamp)=["']?)${ISO_SOURCE}`,
  "i",
);
/** What can come in front of a message: that same timestamp and a closing bracket. */
const TIME_PREFIX = new RegExp(`^\\s*\\[?${ISO_SOURCE}\\]?\\s*`);
const JSON_LEVEL =
  /"(?:level|severity|lvl|loglevel|log\.level|levelname)"\s*:\s*(?:"([A-Za-z]{3,11})"|(\d{2})\b)/i;
const LOGFMT_LEVEL = /(?:^|[\s,;])(?:level|lvl|severity|loglevel)=["']?([A-Za-z]{3,11})\b/i;
const KLOG = /^([IWEF])\d{4}\s\d\d:\d\d:\d\d/;
const LEADING_WORD =
  /^[[<(]?\s*(trace|debug|info|notice|warn|warning|error|erro|aviso|fatal|panic|critical)\s*[\]>):|]/i;
const UPPER_WORD =
  /(?:^|[^A-Za-z0-9_])(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|ERR|ERRO|AVISO|FATAL|CRITICAL|PANIC)(?![A-Za-z0-9_])/;

function wordLevel(word: string | undefined): LogLevel | null {
  return word ? (LEVEL_WORDS[word.toLowerCase()] ?? null) : null;
}

/**
 * The level the text of a line names, or null. It reads, in this order, the `level` key of a JSON
 * line (word or the numeric levels of the common loggers), the klog letter (`E0102 ...`), a
 * `level=` pair of logfmt, a word at the very start (`[error]`, `warn:`) and a bare upper-case word
 * (`ERROR`, `WARN`) in the first 120 characters of the message. Anything else is "no level": a line
 * that merely contains the word "error" in prose is not an error line. Only the first 512
 * characters are read, so the cost of one line never depends on its length.
 */
export function detectLevel(text: string): LogLevel | null {
  const head = text.length > HEAD_CHARS ? text.slice(0, HEAD_CHARS) : text;
  const stamp = TIME_PREFIX.exec(head);
  const rest = stamp ? head.slice(stamp[0].length) : head.trimStart();
  if (rest.startsWith("{")) {
    const match = JSON_LEVEL.exec(head);
    return match
      ? (wordLevel(match[1]) ?? (match[2] ? (NUMERIC_LEVELS[match[2]] ?? null) : null))
      : null;
  }
  const klog = KLOG.exec(rest);
  if (klog) return KLOG_LEVELS[klog[1]];
  const pair = LOGFMT_LEVEL.exec(head);
  if (pair) {
    const found = wordLevel(pair[1]);
    if (found) return found;
  }
  const lead = LEADING_WORD.exec(rest);
  if (lead) return wordLevel(lead[1]);
  const upper = UPPER_WORD.exec(rest.length > WORD_CHARS ? rest.slice(0, WORD_CHARS) : rest);
  return upper ? wordLevel(upper[1]) : null;
}

/** Years outside this range are not a real log time (a zero `0001-01-01` would stretch the axis). */
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const isLeap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

function isoToMs(match: RegExpExecArray, at: number): number | null {
  const [year, month, day, hour, minute, second] = [1, 2, 3, 4, 5, 6].map((n) =>
    Number(match[at + n]),
  );
  if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12) return null;
  if (day < 1 || day > DAYS[month - 1] + (month === 2 && isLeap(year) ? 1 : 0)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const fraction = match[at + 7];
  const millis = fraction ? Number(fraction.slice(0, 3).padEnd(3, "0")) : 0;
  let offset = 0;
  const zone = match[at + 8];
  if (zone && zone !== "Z" && zone !== "z") {
    const digits = zone.slice(1).replace(":", "");
    const hours = Number(digits.slice(0, 2));
    const minutes = digits.length > 2 ? Number(digits.slice(2, 4)) : 0;
    if (hours > 23 || minutes > 59) return null;
    offset = (hours * 60 + minutes) * 60_000 * (zone[0] === "-" ? -1 : 1);
  }
  return Date.UTC(year, month - 1, day, hour, minute, second, millis) - offset;
}

/**
 * The time a line says it happened (milliseconds since the epoch, UTC), or null: an ISO 8601 / RFC
 * 3339 time at the very start (what the "Timestamps" option makes Kubernetes add) or under a
 * `time`, `ts`, `timestamp` or `@timestamp` key of a JSON or logfmt line. A time with no zone is
 * read as UTC. Anything else, such as a bare `12:00:01` or an epoch number, is "no time".
 */
export function detectTime(text: string): number | null {
  const head = text.length > HEAD_CHARS ? text.slice(0, HEAD_CHARS) : text;
  const lead = LEADING_TIME.exec(head);
  if (lead) return isoToMs(lead, 0);
  const keyed = KEYED_TIME.exec(head);
  return keyed ? isoToMs(keyed, 0) : null;
}

export type LineInfo = { level: LogLevel | null; time: number | null };
const NO_INFO: LineInfo = { level: null, time: null };
const infos = new WeakMap<LogLine, LineInfo>();

/** Level and time of a line, read once per line object (a line is never changed after it arrives). */
export function lineInfo(line: LogViewLine): LineInfo {
  if (line.notice || line.end) return NO_INFO;
  let info = infos.get(line);
  if (!info) {
    info = { level: detectLevel(line.text), time: detectTime(line.text) };
    infos.set(line, info);
  }
  return info;
}

/**
 * The level key of a line, or null for a line that is not the container's own (a message of the
 * reader or the end-of-stream marker): those are never hidden by a level or a period.
 */
export function levelOf(line: LogViewLine): LevelKey | null {
  if (line.notice || line.end) return null;
  return lineInfo(line).level ?? "none";
}

export function countLevels(lines: readonly LogViewLine[]): Record<LevelKey, number> {
  const counts: Record<LevelKey, number> = {
    fatal: 0,
    error: 0,
    warn: 0,
    info: 0,
    debug: 0,
    trace: 0,
    none: 0,
  };
  for (const line of lines) {
    const key = levelOf(line);
    if (key) counts[key] += 1;
  }
  return counts;
}

/** The lines whose level is not hidden. */
export function filterLevels(
  lines: readonly LogViewLine[],
  hidden: ReadonlySet<LevelKey>,
): LogViewLine[] {
  if (hidden.size === 0) return lines as LogViewLine[];
  return lines.filter((line) => {
    const key = levelOf(line);
    return key === null || !hidden.has(key);
  });
}

// ---------------------------------------------------------------------------------------------
// The search box: text or regular expression, case, inversion
// ---------------------------------------------------------------------------------------------

/** Longest line the engine reads: the backend cuts lines at 16 KiB and appends a short marker. */
export const MAX_LOG_TEXT = 16 * 1024 + 64;
/** Steps all the lines of one pass may spend in regular expressions (counted, not timed). */
export const LOG_FILTER_BUDGET = 20_000_000;
/** Longest search typed, in characters (the pattern limit of the safe engine). */
export const MAX_LOG_QUERY = 200;

export type LogFilterOptions = {
  query: string;
  regex: boolean;
  caseSensitive: boolean;
  invert: boolean;
};
export const NO_LOG_FILTER_OPTIONS: LogFilterOptions = {
  query: "",
  regex: false,
  caseSensitive: false,
  invert: false,
};

export type LogFilterIssue = { code: SafeRegexErrorCode | "budget"; position: number };

export type LogFilter =
  | { kind: "none" }
  | { kind: "invalid"; issue: LogFilterIssue }
  | { kind: "text"; needle: string; caseSensitive: boolean; invert: boolean }
  | {
      kind: "regex";
      regex: SafeRegex;
      invert: boolean;
      /** The answer for each line already evaluated: a new line costs one run, an old one none. */
      memo: WeakMap<LogLine, boolean>;
    };

/**
 * Reads the box. Text mode matches the line as displayed (origin included), like the plain filter
 * of before; regex mode matches the message of the container (so `^` and `$` mean its start and
 * end). A blank box is no filter, whatever the toggles say. A pattern that cannot be used comes
 * back as `invalid`: the screen then shows every line and says why, instead of guessing.
 */
export function buildLogFilter(options: LogFilterOptions): LogFilter {
  const query = options.regex ? options.query : options.query.trim();
  if (query.trim() === "") return { kind: "none" };
  if (!options.regex)
    return {
      kind: "text",
      needle: options.caseSensitive ? query : query.toLowerCase(),
      caseSensitive: options.caseSensitive,
      invert: options.invert,
    };
  try {
    return {
      kind: "regex",
      regex: compileSafeRegex(query, {
        caseSensitive: options.caseSensitive,
        maxText: MAX_LOG_TEXT,
      }),
      invert: options.invert,
      memo: new WeakMap(),
    };
  } catch (error) {
    if (!(error instanceof SafeRegexError)) throw error;
    return { kind: "invalid", issue: { code: error.code, position: error.position } };
  }
}

/**
 * Applies the filter. End-of-stream markers always stay. When the filter is invalid, or the
 * expression would cost more than the budget for these lines, nothing is filtered out and the
 * issue says why (lines already evaluated stay memorized, so the next pass goes further).
 */
export function applyLogFilter(
  lines: readonly LogViewLine[],
  sources: readonly LogSource[],
  filter: LogFilter,
  steps: number = LOG_FILTER_BUDGET,
): { lines: LogViewLine[]; issue: LogFilterIssue | null } {
  if (filter.kind === "none") return { lines: lines as LogViewLine[], issue: null };
  if (filter.kind === "invalid") return { lines: lines as LogViewLine[], issue: filter.issue };
  if (filter.kind === "text") {
    const kept = lines.filter((line) => {
      if (line.end) return true;
      const shown = formatLogLine(line, sources as LogSource[]);
      const found = (filter.caseSensitive ? shown : shown.toLowerCase()).includes(filter.needle);
      return found !== filter.invert;
    });
    return { lines: kept, issue: null };
  }
  const budget: Budget = { remaining: steps };
  try {
    const kept = lines.filter((line) => {
      if (line.end) return true;
      let found = filter.memo.get(line);
      if (found === undefined) {
        found = filter.regex.test(line.text, budget);
        filter.memo.set(line, found);
      }
      return found !== filter.invert;
    });
    return { lines: kept, issue: null };
  } catch (error) {
    if (!(error instanceof BudgetExceeded)) throw error;
    return { lines: lines as LogViewLine[], issue: { code: "budget", position: 0 } };
  }
}

// ---------------------------------------------------------------------------------------------
// Histogram and period
// ---------------------------------------------------------------------------------------------

/** Bars of the histogram. */
export const HISTOGRAM_BUCKETS = 30;
/**
 * The periods the histogram can be limited to, counted back from the newest line that has a time
 * (not from the clock, so the same lines always draw the same histogram). `null` is all of it.
 */
export const HISTOGRAM_PERIODS: readonly (number | null)[] = [
  null,
  60_000,
  300_000,
  900_000,
  3_600_000,
];

export type TimeWindow = { from: number; to: number };
export type Bucket = { start: number; end: number; total: number; severe: number };
export type Histogram = {
  /** Inclusive limits of the period drawn, in milliseconds since the epoch (UTC). */
  from: number;
  to: number;
  /** Width of a bar, in milliseconds. */
  width: number;
  buckets: Bucket[];
  /** The tallest bar, never 0. */
  max: number;
  /** Lines in the period, lines with no time, lines older than the period, errors and fatals. */
  inPeriod: number;
  untimed: number;
  outside: number;
  severe: number;
};

/**
 * Counts the lines that have a time into at most 30 equal bars over the period (the whole span of
 * the lines, or the last minute, 5, 15 or 60 minutes before the newest one). `severe` counts the
 * error and fatal lines of each bar. Null when no line has a time (the histogram has nothing to
 * draw: lines carry a time when the "Timestamps" option is on or the application writes one).
 */
export function buildHistogram(
  lines: readonly LogViewLine[],
  periodMs: number | null,
): Histogram | null {
  let min = Infinity;
  let max = -Infinity;
  for (const line of lines) {
    const { time } = lineInfo(line);
    if (time === null) continue;
    if (time < min) min = time;
    if (time > max) max = time;
  }
  if (min === Infinity) return null;
  const from = periodMs === null ? min : Math.max(min, max - periodMs + 1);
  const to = max;
  const span = to - from + 1;
  const width = Math.max(1, Math.ceil(span / HISTOGRAM_BUCKETS));
  const count = Math.ceil(span / width);
  const buckets: Bucket[] = Array.from({ length: count }, (_, index) => ({
    start: from + index * width,
    end: from + (index + 1) * width,
    total: 0,
    severe: 0,
  }));
  let untimed = 0;
  let outside = 0;
  let severe = 0;
  let inPeriod = 0;
  for (const line of lines) {
    if (line.notice || line.end) continue;
    const { time, level } = lineInfo(line);
    if (time === null) untimed += 1;
    else if (time < from) outside += 1;
    else {
      const bucket = buckets[Math.min(count - 1, Math.floor((time - from) / width))];
      bucket.total += 1;
      inPeriod += 1;
      if (level === "error" || level === "fatal") {
        bucket.severe += 1;
        severe += 1;
      }
    }
  }
  return {
    from,
    to,
    width,
    buckets,
    max: Math.max(1, ...buckets.map((bucket) => bucket.total)),
    inPeriod,
    untimed,
    outside,
    severe,
  };
}

/**
 * The lines inside the window, by the time each one says. A line with no time cannot be placed, so
 * it is left out of a window; messages of the reader and end-of-stream markers always stay.
 */
export function filterWindow(
  lines: readonly LogViewLine[],
  window: TimeWindow | null,
): LogViewLine[] {
  if (!window) return lines as LogViewLine[];
  return lines.filter((line) => {
    if (line.notice || line.end) return true;
    const { time } = lineInfo(line);
    return time !== null && time >= window.from && time <= window.to;
  });
}

/** `12:00:01` in UTC, with milliseconds when the bars are narrower than a second. */
export function formatClock(ms: number, withMillis: boolean): string {
  const iso = new Date(ms).toISOString();
  return withMillis ? iso.slice(11, 23) : iso.slice(11, 19);
}
