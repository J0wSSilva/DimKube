// Run with: node --test "tests/*.test.ts"
// What the log screen does with the lines it holds, as pure functions: the level
// and the time read from the text of a line, the search box (text, regular expression, case,
// inversion) on the safe engine, the histogram and its period, the window of rows that is drawn.
// The component is covered by tests/coverage/logs.test.tsx and the journey by tests/e2e/logs.spec.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogOf } from "../src/lib/i18n.ts";
import type { LogSource, LogViewLine } from "../src/types.ts";
import {
  HISTOGRAM_BUCKETS,
  HISTOGRAM_PERIODS,
  LEVEL_KEYS,
  LOG_FILTER_BUDGET,
  MAX_LOG_TEXT,
  applyLogFilter,
  buildHistogram,
  buildLogFilter,
  countLevels,
  detectLevel,
  detectTime,
  filterLevels,
  filterWindow,
  formatClock,
  levelOf,
  lineInfo,
  type LevelKey,
  type LogFilterOptions,
} from "../src/lib/log-view.ts";
import {
  LOG_DEFAULT_VIEWPORT,
  LOG_OVERSCAN,
  LOG_ROW_HEIGHT,
  visibleRange,
} from "../src/lib/virtual-window.ts";

const sources: LogSource[] = [
  { index: 0, namespace: "team", pod: "web-1", container: "app" },
  { index: 1, namespace: "team", pod: "web-2", container: "sidecar" },
];
const line = (text: string, src = 0): LogViewLine => ({ src, text, notice: false });
const notice = (text: string): LogViewLine => ({ src: 0, text, notice: true });
const ending = (src = 0): LogViewLine => ({
  src,
  text: "",
  notice: false,
  end: { state: "ended", message: null },
});
const options = (changes: Partial<LogFilterOptions>): LogFilterOptions => ({
  query: "",
  regex: false,
  caseSensitive: false,
  invert: false,
  ...changes,
});
const texts = (lines: readonly LogViewLine[]) => lines.map((item) => item.text);
const BASE = Date.UTC(2026, 9, 26, 12, 0, 0);
const stamp = (ms: number) => new Date(ms).toISOString();

// --- level ------------------------------------------------------------------------------------

test("a level is read from the formats loggers really write", () => {
  const cases: [string, ReturnType<typeof detectLevel>][] = [
    // JSON lines: the key, in words and in the numbers of the common loggers.
    ['{"level":"error","msg":"boom"}', "error"],
    ['{"ts":1,"level":"WARN","msg":"slow"}', "warn"],
    ['{"severity":"CRITICAL","message":"x"}', "fatal"],
    ['{"lvl": "info"}', "info"],
    ['{"level":10}', "trace"],
    ['{"level":20}', "debug"],
    ['{"level":30,"msg":"up"}', "info"],
    ['{"level":40}', "warn"],
    ['{"level":50}', "error"],
    ['{"level":60}', "fatal"],
    ['{"level":35}', null],
    ['{"msg":"an error happened","code":500}', null],
    ['{"level":"verbose"}', null],
    ['2026-10-26T12:00:00Z {"level":"debug","msg":"x"}', "debug"],
    // klog: a letter and the date.
    ["I1026 12:00:00.123456       1 main.go:42] started", "info"],
    ["W1026 12:00:00.123456       1 main.go:42] slow", "warn"],
    ["E1026 12:00:00.123456       1 main.go:42] boom", "error"],
    ["F1026 12:00:00.123456       1 main.go:42] dead", "fatal"],
    ["2026-10-26T12:00:00.5Z E1026 12:00:00.123456 1 main.go:42] boom", "error"],
    ["X1026 12:00:00.123456 not klog", null],
    // logfmt.
    ['time=2026-10-26T12:00:00Z level=warn msg="slow"', "warn"],
    ["level=error msg=boom", "error"],
    ['ts=1 lvl=dbg msg="x"', "debug"],
    ['level="fatal" msg=x', "fatal"],
    ["level=loud msg=x", null],
    // A word at the very start, bracketed or with a colon.
    ["[error] cannot open", "error"],
    ["<debug> tick", "debug"],
    ["warn: disk at 91%", "warn"],
    ["error: falhou", "error"],
    ["ERROR cannot open", "error"],
    ["(info) ready", "info"],
    // A bare upper-case word near the start, as the common application frameworks write it.
    ["2026-10-26 12:00:00,123 [main] ERROR com.example.Main - boom", "error"],
    ["2026-10-26 12:00:00.123  INFO 1 --- [main] c.e.App : started", "info"],
    ["ERROR:root:something failed", "error"],
    ["2026-10-26T12:00:00Z\tWARN\tslow request", "warn"],
    ["2026-10-26T12:00:00Z AVISO disco quase cheio", "warn"],
    ["2026-10-26T12:00:00Z ERRO falha ao gravar", "error"],
    ["2026-10-26T12:00:00Z FATAL out of memory", "fatal"],
    ["2026-10-26T12:00:00Z PANIC: runtime error", "fatal"],
    ["2026-10-26T12:00:00Z TRACE entering", "trace"],
    // Prose that merely mentions a level is not a level.
    ["GET /saude 200 12ms", null],
    ["request failed with error 500", null],
    ["Error handling started", null],
    ["information about info-service", null],
    ["the ERRORS are counted", null],
    ["MYERROR happened", null],
    ["", null],
    ["   ", null],
  ];
  for (const [text, expected] of cases)
    assert.equal(detectLevel(text), expected, JSON.stringify(text));
});

test("only the head of a line is read for a level, so a long line costs what a short one does", () => {
  assert.equal(detectLevel("x".repeat(200) + " ERROR late"), null, "beyond 120 characters");
  assert.equal(detectLevel("x".repeat(100) + " ERROR near"), "error");
  assert.equal(detectLevel(" ".repeat(100) + "ERROR after blanks"), "error", "blanks are skipped");
  assert.equal(
    detectLevel(" ".repeat(600) + "ERROR after blanks"),
    null,
    "all of the head is blanks",
  );
  assert.equal(detectLevel("a".repeat(600) + " level=error"), null, "beyond 512 characters");
  const started = performance.now();
  const hostile = [
    "level=".repeat(3000),
    '"level"'.repeat(3000),
    "{" + '"level":'.repeat(2000),
    "[".repeat(16000),
    "E1026 ".repeat(3000),
    " ".repeat(16000) + "x",
    "2026-10-26T12:00:00".repeat(900),
    "(".repeat(16000) + "ERROR",
  ];
  for (let round = 0; round < 50; round += 1)
    for (const text of hostile) {
      detectLevel(text);
      detectTime(text);
    }
  assert.ok(performance.now() - started < 3000, "hostile lines are read in bounded time");
});

// --- time -------------------------------------------------------------------------------------

test("a time is read from the start of the line or from the usual keys", () => {
  const noon = Date.UTC(2026, 9, 26, 12, 0, 0);
  const cases: [string, number | null][] = [
    ["2026-10-26T12:00:00Z hello", noon],
    ["2026-10-26T12:00:00.123456789Z hello", noon + 123],
    ["2026-10-26T12:00:00.5Z hello", noon + 500],
    ["2026-10-26 12:00:00,250 hello", noon + 250],
    ["2026-10-26 12:00:00 hello", noon],
    ["  [2026-10-26T12:00:00Z] hello", noon],
    ["2026-10-26T14:00:00+02:00 hello", noon],
    ["2026-10-26T09:30:00-0230 hello", noon],
    ["2026-10-26T12:00:00+00 hello", noon],
    ['{"level":"info","time":"2026-10-26T12:00:00Z"}', noon],
    ['{"ts":"2026-10-26T12:00:00.1Z","msg":"x"}', noon + 100],
    ['{"@timestamp":"2026-10-26T12:00:00Z"}', noon],
    ["time=2026-10-26T12:00:00Z level=info", noon],
    ['ts="2026-10-26T12:00:00Z" level=info', noon],
    // Not a time (or not a believable one).
    ["12:00:01 hello", null],
    ["1761480000 hello", null],
    ['{"ts":1761480000.123}', null],
    ["2026-13-26T12:00:00Z hello", null],
    ["2026-10-32T12:00:00Z hello", null],
    ["2026-11-31T12:00:00Z hello", null],
    ["2026-02-29T12:00:00Z hello", null],
    ["2024-02-29T12:00:00Z hello", Date.UTC(2024, 1, 29, 12)],
    ["2026-10-26T24:00:00Z hello", null],
    ["2026-10-26T12:60:00Z hello", null],
    ["2026-10-26T12:00:60Z hello", null],
    ["2026-10-26T12:00:00+25:00 hello", null],
    ["2026-10-26T12:00:00+02:60 hello", null],
    ["1999-12-31T23:59:59Z hello", null],
    ["2101-01-01T00:00:00Z hello", null],
    ["0001-01-01T00:00:00Z hello", null],
    ["", null],
  ];
  for (const [text, expected] of cases)
    assert.equal(detectTime(text), expected, JSON.stringify(text));
  // The first and last believable years are accepted.
  assert.equal(detectTime("2000-01-01T00:00:00Z"), Date.UTC(2000, 0, 1));
  assert.equal(detectTime("2100-12-31T23:59:59Z"), Date.UTC(2100, 11, 31, 23, 59, 59));
});

test("level and time are read once per line and a reader's own line has neither", () => {
  const item = line("2026-10-26T12:00:00Z ERROR boom");
  const first = lineInfo(item);
  assert.deepEqual(first, { level: "error", time: BASE });
  assert.equal(lineInfo(item), first, "the same answer, not read again");
  assert.deepEqual(lineInfo(notice("2026-10-26T12:00:00Z ERROR reconnecting")), {
    level: null,
    time: null,
  });
  assert.deepEqual(lineInfo(ending()), { level: null, time: null });
  assert.equal(levelOf(notice("x")), null);
  assert.equal(levelOf(ending()), null);
  assert.equal(levelOf(line("plain text")), "none");
  assert.equal(levelOf(item), "error");
});

// --- levels -----------------------------------------------------------------------------------

test("levels are counted and filtered, and what the reader wrote is never hidden by them", () => {
  const lines = [
    line("ERROR a"),
    line("ERROR b"),
    line("WARN c"),
    line("INFO d"),
    line("plain e"),
    line("FATAL f"),
    line("DEBUG g"),
    line("TRACE h"),
    notice("reconnecting"),
    ending(),
  ];
  assert.deepEqual(countLevels(lines), {
    fatal: 1,
    error: 2,
    warn: 1,
    info: 1,
    debug: 1,
    trace: 1,
    none: 1,
  });
  assert.deepEqual(LEVEL_KEYS, ["fatal", "error", "warn", "info", "debug", "trace", "none"]);
  assert.equal(filterLevels(lines, new Set()), lines, "nothing hidden: the same array");
  const hide = (...keys: LevelKey[]) => texts(filterLevels(lines, new Set(keys)));
  assert.deepEqual(hide("debug", "trace"), [
    "ERROR a",
    "ERROR b",
    "WARN c",
    "INFO d",
    "plain e",
    "FATAL f",
    "reconnecting",
    "",
  ]);
  assert.deepEqual(hide("none"), [
    "ERROR a",
    "ERROR b",
    "WARN c",
    "INFO d",
    "FATAL f",
    "DEBUG g",
    "TRACE h",
    "reconnecting",
    "",
  ]);
  // Hiding every level still leaves the reader's own lines.
  assert.deepEqual(hide(...LEVEL_KEYS), ["reconnecting", ""]);
});

// --- the search box ---------------------------------------------------------------------------

test("text mode matches the line as displayed, ignoring case unless asked, and can be inverted", () => {
  const lines = [line("GET /saude 200"), line("Erro: falhou"), line("get /x 500", 1)];
  const run = (changes: Partial<LogFilterOptions>) =>
    applyLogFilter(lines, sources, buildLogFilter(options(changes)));
  assert.deepEqual(texts(run({ query: "ERRO" }).lines), ["Erro: falhou"]);
  assert.deepEqual(texts(run({ query: "get" }).lines), ["GET /saude 200", "get /x 500"]);
  assert.deepEqual(texts(run({ query: "get", caseSensitive: true }).lines), ["get /x 500"]);
  assert.deepEqual(texts(run({ query: "GET", caseSensitive: true }).lines), ["GET /saude 200"]);
  // The origin is part of what text mode sees, as before.
  assert.deepEqual(texts(run({ query: "web-2/sidecar]" }).lines), ["get /x 500"]);
  assert.deepEqual(texts(run({ query: "get", invert: true }).lines), ["Erro: falhou"]);
  assert.deepEqual(texts(run({ query: "get", caseSensitive: true, invert: true }).lines), [
    "GET /saude 200",
    "Erro: falhou",
  ]);
  // The box is trimmed in text mode; a blank box is no filter whatever the toggles say.
  assert.deepEqual(texts(run({ query: "  erro  " }).lines), ["Erro: falhou"]);
  for (const blank of ["", "   "])
    for (const toggles of [{}, { invert: true }, { regex: true }, { caseSensitive: true }]) {
      const result = run({ query: blank, ...toggles });
      assert.equal(result.lines, lines);
      assert.equal(result.issue, null);
    }
  // A reader's notice goes through the text filter like any line; the end marker never does.
  const mixed = [line("keep me"), notice("keep me too"), line("drop"), ending()];
  assert.deepEqual(
    applyLogFilter(mixed, sources, buildLogFilter(options({ query: "keep" }))).lines.length,
    3,
  );
  assert.deepEqual(
    applyLogFilter(mixed, sources, buildLogFilter(options({ query: "keep", invert: true }))).lines,
    [mixed[2], mixed[3]],
  );
});

test("regex mode matches the message of the container, with anchors, case and inversion", () => {
  const lines = [
    line("GET /saude 200"),
    line("get /x 500"),
    line("POST /y 201"),
    line("error: timeout after 30s"),
  ];
  const run = (changes: Partial<LogFilterOptions>) =>
    applyLogFilter(lines, sources, buildLogFilter(options({ regex: true, ...changes })));
  // ^ and $ are the start and the end of the message, not of "[team/web-1/app] ...".
  assert.deepEqual(texts(run({ query: "^get" }).lines), ["GET /saude 200", "get /x 500"]);
  assert.deepEqual(texts(run({ query: "^get", caseSensitive: true }).lines), ["get /x 500"]);
  assert.deepEqual(texts(run({ query: "\\s5\\d\\d$" }).lines), ["get /x 500"]);
  assert.deepEqual(texts(run({ query: "timeout|201" }).lines), [
    "POST /y 201",
    "error: timeout after 30s",
  ]);
  assert.deepEqual(texts(run({ query: "^(get|post)", invert: true }).lines), [
    "error: timeout after 30s",
  ]);
  // The origin is not in what a regex sees.
  assert.deepEqual(texts(run({ query: "web-1" }).lines), []);
  // Spaces count in a pattern (the box is not trimmed), a pattern of blanks only is no filter.
  assert.deepEqual(texts(run({ query: "x 5" }).lines), ["get /x 500"]);
  assert.equal(run({ query: "   " }).lines, lines);
});

test("a pattern that cannot be used shows every line and says why, never guessing", () => {
  const lines = [line("alpha"), line("beta")];
  const expected: [string, string][] = [
    ["(", "syntax"],
    ["a)", "syntax"],
    ["[a-", "syntax"],
    ["*a", "syntax"],
    ["a**", "syntax"],
    ["(?=a)", "unsupported"],
    ["(a)\\1", "unsupported"],
    ["\\bword", "unsupported"],
    ["\\p{L}", "unsupported"],
    ["a{101}", "repeat-limit"],
    ["x".repeat(201), "too-long"],
    ["((a{100}){100}){100}", "too-complex"],
    ["(".repeat(17) + "a" + ")".repeat(17), "too-deep"],
  ];
  for (const [pattern, code] of expected) {
    const filter = buildLogFilter(options({ regex: true, query: pattern }));
    assert.equal(filter.kind, "invalid", pattern);
    const result = applyLogFilter(lines, sources, filter);
    assert.equal(result.lines, lines, `${pattern}: nothing is hidden`);
    assert.equal(result.issue?.code, code, pattern);
    assert.ok((result.issue?.position ?? -1) >= 0);
  }
  // With the inversion on, an invalid pattern still hides nothing.
  const inverted = buildLogFilter(options({ regex: true, query: "(", invert: true }));
  assert.equal(applyLogFilter(lines, sources, inverted).lines, lines);
  // And every refusal is a SafeRegexError code: anything else would have thrown out of the box.
  assert.doesNotThrow(() => buildLogFilter(options({ regex: true, query: "\\" })));
  assert.doesNotThrow(() => buildLogFilter(options({ regex: true, query: "\u0000\ud800" })));
});

// A small budget keeps the tests that run the budget out quick (the screen's own is 20 million).
const SMALL_BUDGET = 1_000_000;

test("catastrophic patterns over whole lines answer at once and correctly", () => {
  const hostile = [
    "(a+)+$",
    "^(a*)*$",
    "(a|aa)+$",
    "(.*a){20}",
    "^(\\w+\\s?)*$",
    "(x+x+)+y",
    "(a?){100}a{100}",
  ];
  const lines = [
    line("a".repeat(2000) + "!"),
    line("a".repeat(16 * 1024)),
    line("word ".repeat(3000) + "!"),
    line("x".repeat(5000)),
  ];
  const started = performance.now();
  for (const pattern of hostile)
    for (const caseSensitive of [false, true]) {
      const result = applyLogFilter(
        lines,
        sources,
        buildLogFilter(options({ regex: true, query: pattern, caseSensitive })),
        SMALL_BUDGET,
      );
      assert.ok(result.issue === null || result.issue.code === "budget", pattern);
    }
  assert.ok(performance.now() - started < 20_000, "fourteen passes over hostile lines");
  // The answers are right, not only fast.
  const only = (pattern: string, text: string) =>
    applyLogFilter([line(text)], sources, buildLogFilter(options({ regex: true, query: pattern })))
      .lines.length === 1;
  assert.equal(only("(a+)+$", "a".repeat(5000)), true);
  assert.equal(only("(a+)+$", "a".repeat(5000) + "!"), false);
  assert.equal(only("^(a*)*$", "a".repeat(5000) + "b"), false);
  assert.equal(only("(x+x+)+y", "x".repeat(5000)), false);
  assert.equal(only("(x+x+)+y", "x".repeat(5000) + "y"), true);
});

test("a line longer than the limit matches nothing, and the limit is the backend's line cut", () => {
  assert.equal(MAX_LOG_TEXT, 16 * 1024 + 64);
  const filter = buildLogFilter(options({ regex: true, query: "needle$" }));
  const fits = line("a".repeat(MAX_LOG_TEXT - 6) + "needle");
  const over = line("a".repeat(MAX_LOG_TEXT - 5) + "needle");
  assert.deepEqual(applyLogFilter([fits, over], sources, filter).lines, [fits]);
  // A line the screen displays whole (up to 16 KiB and the marker) is matched whole.
  const whole = line("a".repeat(16 * 1024) + " … [cortada]");
  assert.equal(
    applyLogFilter([whole], sources, buildLogFilter(options({ regex: true, query: "cortada\\]$" })))
      .lines.length,
    1,
  );
});

test("the cost of a pass is a budget of steps, partial work is kept and the next pass goes on", () => {
  assert.equal(LOG_FILTER_BUDGET, 20_000_000);
  const filter = buildLogFilter(options({ regex: true, query: "(a|aa)+$" }));
  const lines = Array.from({ length: 120 }, (_, n) =>
    line("a".repeat(16 * 1024) + (n % 2 === 0 ? "!" : "")),
  );
  const first = applyLogFilter(lines, sources, filter, SMALL_BUDGET);
  assert.deepEqual(first.issue, { code: "budget", position: 0 });
  assert.equal(first.lines, lines, "when the budget runs out nothing is hidden");
  // Each pass keeps what it finished, so passes eventually complete.
  let result = first;
  let passes = 1;
  while (result.issue && passes < 50) {
    result = applyLogFilter(lines, sources, filter, SMALL_BUDGET);
    passes += 1;
  }
  assert.equal(result.issue, null, `finished after ${passes} passes`);
  assert.ok(passes > 1);
  // Only the lines that end in "a" match (a+ up to the end): the odd ones, ending in "!", do not.
  assert.equal(result.lines.length, 60);
  // A finished pass costs a lookup per line: a budget of one step is enough when the memo has it all.
  const again = applyLogFilter(lines, sources, filter, 1);
  assert.equal(again.issue, null);
  assert.equal(again.lines.length, 60);
});

test("the inversion and the markers hold when the budget runs out too", () => {
  const filter = buildLogFilter(options({ regex: true, query: "(a|aa)+$", invert: true }));
  const lines = [...Array.from({ length: 120 }, () => line("a".repeat(16 * 1024) + "!")), ending()];
  let result = applyLogFilter(lines, sources, filter, SMALL_BUDGET);
  assert.equal(result.issue?.code, "budget");
  assert.equal(result.lines, lines);
  for (let pass = 0; result.issue && pass < 50; pass += 1)
    result = applyLogFilter(lines, sources, filter, SMALL_BUDGET);
  assert.equal(result.issue, null);
  // Every "a…a!" line fails to match, so the inversion keeps them all, and the marker stays.
  assert.equal(result.lines.length, 121);
});

test("five thousand ordinary lines are filtered, levelled and counted in well under a second", () => {
  const messages = [
    "GET /saude 200 3ms",
    'level=info msg="request served" path=/api/v1/pods status=200',
    "ERROR cannot reach upstream timeout after 30s",
    "W1026 12:00:01.000000 1 reflector.go:100] watch of *v1.Pod ended",
    '{"level":"error","msg":"boom","code":500}',
    "plain message without much to say about anything in particular",
  ];
  const lines = Array.from({ length: 5000 }, (_, n) =>
    line(`${stamp(BASE + n * 100)} ${messages[n % messages.length]} #${n}`, n % 2),
  );
  const started = performance.now();
  const filter = buildLogFilter(options({ regex: true, query: "error|timeout|\\d{3} \\d+ms" }));
  const found = applyLogFilter(lines, sources, filter);
  assert.equal(found.issue, null);
  const counts = countLevels(found.lines);
  const histogram = buildHistogram(filterLevels(found.lines, new Set(["trace"] as const)), null);
  const elapsed = performance.now() - started;
  assert.ok(found.lines.length > 1000 && found.lines.length < 5000);
  assert.ok(counts.error > 0);
  assert.ok(histogram && histogram.buckets.length <= HISTOGRAM_BUCKETS);
  assert.ok(elapsed < 1000, `the whole pipeline took ${elapsed.toFixed(0)} ms`);
});

// --- histogram --------------------------------------------------------------------------------

test("no time, no histogram", () => {
  assert.equal(buildHistogram([], null), null);
  assert.equal(buildHistogram([line("no time here"), notice("x"), ending()], null), null);
  assert.equal(buildHistogram([line("0001-01-01T00:00:00Z ERROR zero time")], 60_000), null);
});

test("lines are counted into at most thirty equal bars over the period", () => {
  const lines = Array.from({ length: 61 }, (_, n) =>
    line(`${stamp(BASE + n * 1000)} INFO tick ${n}`),
  );
  const all = buildHistogram(lines, null);
  assert.ok(all);
  assert.equal(all.from, BASE);
  assert.equal(all.to, BASE + 60_000);
  // 60 001 ms in 30 bars: 2 001 ms wide, 30 bars.
  assert.equal(all.width, Math.ceil(60_001 / HISTOGRAM_BUCKETS));
  assert.equal(all.buckets.length, HISTOGRAM_BUCKETS);
  assert.equal(
    all.buckets.reduce((sum, bucket) => sum + bucket.total, 0),
    61,
  );
  assert.equal(all.inPeriod, 61);
  assert.equal(all.untimed, 0);
  assert.equal(all.outside, 0);
  assert.equal(all.max, Math.max(...all.buckets.map((bucket) => bucket.total)));
  // The bars are contiguous and cover the whole period.
  all.buckets.forEach((bucket, index) => {
    assert.equal(bucket.end - bucket.start, all.width);
    if (index > 0) assert.equal(bucket.start, all.buckets[index - 1].end);
  });
  assert.equal(all.buckets[0].start, all.from);
  assert.ok(all.buckets[all.buckets.length - 1]!.end > all.to);
  // The first and the newest line land in the first and the last bar.
  assert.ok(all.buckets[0].total > 0);
  assert.ok(all.buckets[all.buckets.length - 1]!.total > 0);
});

test("a short span gets narrow bars, a single instant gets one bar", () => {
  const one = buildHistogram([line(`${stamp(BASE)} INFO once`)], null);
  assert.ok(one);
  assert.equal(one.buckets.length, 1);
  assert.equal(one.width, 1);
  assert.equal(one.buckets[0].total, 1);
  const short = buildHistogram([line(`${stamp(BASE)} a`), line(`${stamp(BASE + 99)} b`)], null);
  assert.ok(short);
  assert.equal(short.width, 4);
  assert.equal(short.buckets.length, 25);
  assert.equal(short.buckets[0].total, 1);
  assert.equal(short.buckets[short.buckets.length - 1]!.total, 1);
  assert.equal(formatClock(BASE + 123, true), "12:00:00.123");
  assert.equal(formatClock(BASE + 123, false), "12:00:00");
});

test("a period counts back from the newest line, and what is older is said, not drawn", () => {
  const lines = [
    line(`${stamp(BASE)} INFO oldest`),
    line(`${stamp(BASE + 30 * 60_000)} ERROR middle`),
    line(`${stamp(BASE + 59 * 60_000)} INFO recent`),
    line(`${stamp(BASE + 60 * 60_000)} FATAL newest`),
    line("no time at all"),
    notice("reconnecting"),
    ending(),
  ];
  assert.deepEqual(HISTOGRAM_PERIODS, [null, 60_000, 300_000, 900_000, 3_600_000]);
  const minute = buildHistogram(lines, 60_000);
  assert.ok(minute);
  assert.equal(minute.to, BASE + 60 * 60_000);
  assert.equal(
    minute.from,
    BASE + 60 * 60_000 - 59_999,
    "a minute is 60 000 ms ending at the newest",
  );
  assert.equal(minute.inPeriod, 1, "only the newest is in the last minute");
  assert.equal(minute.outside, 3);
  assert.equal(minute.untimed, 1, "the reader's lines and markers are not counted at all");
  assert.equal(minute.severe, 1);
  const hour = buildHistogram(lines, 3_600_000);
  assert.ok(hour);
  assert.equal(hour.from, BASE + 1, "an hour back from the newest ends one ms after the oldest");
  assert.equal(hour.inPeriod, 3);
  assert.equal(hour.outside, 1);
  // A period longer than the whole span is the whole span.
  const wide = buildHistogram(lines.slice(0, 2), 3_600_000);
  assert.ok(wide);
  assert.equal(wide.from, BASE);
  assert.equal(wide.outside, 0);
});

test("errors and fatals are counted apart in each bar, and the order of the lines does not matter", () => {
  const lines = [
    line(`${stamp(BASE + 5000)} ERROR b`),
    line(`${stamp(BASE)} INFO a`),
    line(`${stamp(BASE + 5000)} FATAL c`),
    line(`${stamp(BASE + 5000)} WARN d`),
  ];
  const histogram = buildHistogram(lines, null);
  assert.ok(histogram);
  const last = histogram.buckets[histogram.buckets.length - 1]!;
  assert.equal(last.total, 3);
  assert.equal(last.severe, 2);
  assert.equal(histogram.severe, 2);
  assert.equal(histogram.buckets[0].severe, 0);
  assert.equal(histogram.max, 3);
});

test("a window keeps the lines inside it, bounds included, and the reader's lines always", () => {
  const lines = [
    line(`${stamp(BASE)} a`),
    line(`${stamp(BASE + 1000)} b`),
    line(`${stamp(BASE + 2000)} c`),
    line("no time"),
    notice("reconnecting"),
    ending(),
  ];
  assert.equal(filterWindow(lines, null), lines);
  assert.deepEqual(
    texts(filterWindow(lines, { from: BASE + 1000, to: BASE + 2000 })).map((text) =>
      text.slice(-1),
    ),
    ["b", "c", "g", ""],
  );
  assert.deepEqual(texts(filterWindow(lines, { from: BASE + 1, to: BASE + 999 })), [
    "reconnecting",
    "",
  ]);
  assert.deepEqual(texts(filterWindow(lines, { from: BASE, to: BASE })).slice(0, 1).length, 1);
});

// --- the window of rows -----------------------------------------------------------------------

test("only the rows in view and a few around them are drawn", () => {
  assert.equal(LOG_ROW_HEIGHT, 20);
  assert.deepEqual(visibleRange(0, 0, 320), { start: 0, end: 0 });
  assert.deepEqual(visibleRange(5, 0, 320), { start: 0, end: 5 });
  assert.deepEqual(visibleRange(5000, 0, 320), { start: 0, end: 16 + LOG_OVERSCAN });
  assert.deepEqual(visibleRange(5000, 2000, 320), {
    start: 100 - LOG_OVERSCAN,
    end: 116 + LOG_OVERSCAN,
  });
  const bottom = 5000 * 20 - 320;
  assert.deepEqual(visibleRange(5000, bottom, 320), { start: 4984 - LOG_OVERSCAN, end: 5000 });
  // A scroll past the end (a fast flick) still draws the last rows, never nothing.
  const past = visibleRange(5000, 10 ** 9, 320);
  assert.equal(past.end, 5000);
  assert.equal(past.start, 5000);
  // An unmeasured viewport, and numbers that are not numbers, never throw or draw everything.
  assert.deepEqual(visibleRange(5000, 0, 0), visibleRange(5000, 0, LOG_DEFAULT_VIEWPORT));
  assert.deepEqual(visibleRange(5000, Number.NaN, Number.NaN), visibleRange(5000, 0, 320));
  assert.deepEqual(visibleRange(5000, -50, 320), visibleRange(5000, 0, 320));
  assert.deepEqual(visibleRange(Number.NaN, 0, 320), { start: 0, end: 0 });
  assert.deepEqual(visibleRange(-4, 0, 320), { start: 0, end: 0 });
  assert.deepEqual(visibleRange(Number.POSITIVE_INFINITY, 0, 320), { start: 0, end: 0 });
});

test("for any scroll position the window is ordered, inside the list and small", () => {
  let seed = 12345;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let round = 0; round < 2000; round += 1) {
    const total = Math.floor(random() * 6000);
    const range = visibleRange(total, random() * 130_000, 50 + random() * 900);
    assert.ok(range.start >= 0 && range.start <= range.end && range.end <= total);
    assert.ok(range.end - range.start <= 50 + 900 / 20 + 2 * LOG_OVERSCAN + 2);
  }
});

// --- words ------------------------------------------------------------------------------------

test("every level has a name and a tag in both languages, and no tag is wider than its column", () => {
  for (const language of ["pt-BR", "en"] as const) {
    const catalog = catalogOf(language) as Record<string, string>;
    for (const key of LEVEL_KEYS) {
      assert.equal(typeof catalog[`lp.level.${key}`], "string", `${language} lp.level.${key}`);
      if (key === "none") continue;
      const tag = catalog[`lp.tag.${key}`];
      assert.equal(typeof tag, "string", `${language} lp.tag.${key}`);
      // The aligned column is 5 characters wide (LEVEL_CHARS in LogOutput): a wider tag is cut.
      assert.ok(tag.length <= 5, `${language} ${tag}`);
      assert.equal(tag, tag.toUpperCase(), `${language} ${tag}`);
    }
    for (const key of ["lp.histSummary", "lp.histUntimed", "lp.histOutside"])
      assert.equal(typeof (catalog[key] as unknown), "object", `${language} ${key} has plurals`);
    assert.match(catalog["lp.histBar"], /\{from\}.*\{to\}.*\{count\}.*\{severe\}/);
    assert.match(catalog["lp.endMarker"], /\{origin\}.*\{state\}/);
    assert.match(catalog["lp.filterNotApplied"], /\{reason\}/);
  }
  // Every code the safe engine can refuse a pattern with has a sentence the box can show.
  for (const language of ["pt-BR", "en"] as const) {
    const catalog = catalogOf(language) as Record<string, string>;
    for (const code of [
      "empty",
      "too-long",
      "syntax",
      "unsupported",
      "repeat-limit",
      "too-complex",
      "too-deep",
    ])
      assert.equal(typeof catalog[`filter.issue.${code}`], "string", `${language} ${code}`);
    assert.equal(typeof catalog["lp.issueBudget"], "string");
  }
});
