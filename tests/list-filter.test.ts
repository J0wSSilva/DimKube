// Run with: node --test "tests/*.test.ts"
// The search box of the list (terms, negation, regular expressions) and the
// columns by label. Pure functions; the component is covered by tests/coverage/list-filter.test.tsx
// and the journeys by tests/e2e/list-filter.spec.ts. The regex engine has its own file.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_LABEL_COLUMNS,
  isLabelKey,
  labelColumnId,
  labelKeyOf,
  labelKeysOf,
  tableColumns,
  usableLabelKeys,
  visibleColumns,
  withLabelColumns,
} from "../src/lib/columns.ts";
import {
  FILTER_BUDGET,
  MAX_FILTER_LENGTH,
  MAX_FILTER_TERMS,
  applyNameFilter,
  parseListFilter,
  type FilterIssueCode,
} from "../src/lib/list-filter.ts";
import {
  buildCsv,
  cellText,
  isSortable,
  labelValue,
  sortRows,
  type CellEnv,
} from "../src/lib/list-table.ts";
import { catalogOf } from "../src/lib/i18n.ts";
import { filterRows, filterRowsChecked, type TableRow } from "../src/lib/resources.ts";

const env: CellEnv = {
  tb: (text) => text,
  contextLabels: {},
  language: "pt-BR",
  fetchedAt: 0,
  now: 0,
};

const row = (name: string | null, over: Partial<TableRow> = {}): TableRow => ({
  context: "local",
  reference: null,
  uid: null,
  name,
  namespace: "team",
  status: "Running",
  detail: null,
  ready: "1/1",
  restarts: 0,
  ageSeconds: 60,
  ...over,
});

const names = (rows: TableRow[]) => rows.map((item) => item.name);
const NAMES = [
  "web-1",
  "web-2",
  "web-10",
  "web-canary",
  "api-1",
  "api-canary-1",
  "Worker",
  "db",
].map((name) => row(name));
const search = (text: string) => names(filterRows(NAMES, "pods", null, text));

test("a plain term is a case-insensitive name substring, as before", () => {
  assert.deepEqual(search("web-1"), ["web-1", "web-10"]);
  assert.deepEqual(search("WORKER"), ["Worker"]);
  assert.deepEqual(search("  db  "), ["db"]);
  assert.equal(search("").length, NAMES.length);
  assert.equal(search("   ").length, NAMES.length);
  assert.deepEqual(search("nothing"), []);
});

test("a ! negates a term; several terms must all hold", () => {
  assert.deepEqual(search("!canary"), ["web-1", "web-2", "web-10", "api-1", "Worker", "db"]);
  assert.deepEqual(search("web !canary"), ["web-1", "web-2", "web-10"]);
  assert.deepEqual(search("web !canary !10"), ["web-1", "web-2"]);
  assert.deepEqual(search("canary api"), ["api-canary-1"]);
  assert.deepEqual(search("!WEB !api"), ["Worker", "db"]);
  assert.deepEqual(search("!web web"), [], "a term and its negation exclude everything");
  assert.equal(search("!").length, NAMES.length, "a lone ! is still being typed and is ignored");
  assert.equal(search("! web").length, 3 + 1 + 0 + 0 + 0, "...and does not negate the next term");
});

test("a /regex/ term matches the name, ignoring case; !/regex/ is its negation", () => {
  assert.deepEqual(search("/^web-\\d+$/"), ["web-1", "web-2", "web-10"]);
  assert.deepEqual(search("!/^web-\\d+$/"), [
    "web-canary",
    "api-1",
    "api-canary-1",
    "Worker",
    "db",
  ]);
  assert.deepEqual(search("/^(web|api)-\\d$/"), ["web-1", "web-2", "api-1"]);
  assert.deepEqual(search("/WORK/"), ["Worker"]);
  assert.deepEqual(search("/-canary/ !/^web/"), ["api-canary-1"]);
  assert.deepEqual(search("web /\\d{2}/"), ["web-10"]);
  assert.deepEqual(search("/a|b/ !/web|api|worker/"), ["db"]);
});

test("an expression may hold blanks, slashes in a class or escaped, and ends at its own slash", () => {
  const rows = [row("a b"), row("a/b"), row("ab")];
  const run = (text: string) => names(filterRows(rows, "pods", null, text));
  assert.deepEqual(run("/a b/"), ["a b"]);
  assert.deepEqual(run("/a\\/b/"), ["a/b"]);
  assert.deepEqual(run("/a[/]b/"), ["a/b"]);
  assert.deepEqual(run("/a.b/ !/ /"), ["a/b"]);
  assert.deepEqual(run("/^ab$/ ab"), ["ab"]);
  assert.deepEqual(run("/[ ]/"), ["a b"]);
});

test("invalid input is reported, never guessed at, and filters nothing", () => {
  const cases: [string, FilterIssueCode][] = [
    ["//", "empty"],
    ["!//", "empty"],
    ["/(/", "syntax"],
    ["/[a/", "unclosed"],
    ["/web", "unclosed"],
    ["web !/api", "unclosed"],
    ["/web/i", "trailing"],
    ["/web/x y", "trailing"],
    ["/a/b/", "trailing"],
    ["/(?=a)/", "unsupported"],
    ["/(a)\\1/", "unsupported"],
    ["/a{999}/", "repeat-limit"],
    ["/a**/", "syntax"],
    ["/" + "a".repeat(201) + "/", "too-long"],
    ["/((a{100}){100}){100}/", "too-complex"],
    ["/" + "(".repeat(40) + "a" + ")".repeat(40) + "/", "too-deep"],
    ["x".repeat(MAX_FILTER_LENGTH + 1), "filter-too-long"],
    [Array.from({ length: MAX_FILTER_TERMS + 1 }, (_, n) => `t${n}`).join(" "), "too-many-terms"],
  ];
  for (const [text, code] of cases) {
    const filter = parseListFilter(text);
    assert.equal(filter.issue?.code, code, text);
    assert.deepEqual(filter.terms, [], "a filter with an issue keeps no term");
    const checked = filterRowsChecked(NAMES, "pods", null, text);
    assert.equal(checked.rows.length, NAMES.length, `${text}: nothing may be hidden`);
    assert.equal(checked.issue?.code, code);
    assert.ok(checked.issue!.term.length <= 41, "the term quoted in the message is short");
  }
  assert.equal(parseListFilter("/(/").issue?.position, 1);
  assert.equal(parseListFilter("/ab(/").issue?.position, 3);
});

test("the namespace filter still applies when the name filter is invalid", () => {
  const rows = [row("a", { namespace: "one" }), row("b", { namespace: "two" })];
  const checked = filterRowsChecked(rows, "pods", "one", "/(/");
  assert.deepEqual(names(checked.rows), ["a"]);
  assert.equal(checked.issue?.code, "syntax");
  assert.deepEqual(names(filterRowsChecked(rows, "pods", "one", "!a").rows), []);
});

test("the limits on terms and length are exact", () => {
  const eight = Array.from({ length: MAX_FILTER_TERMS }, () => "a").join(" ");
  assert.equal(parseListFilter(eight).issue, null);
  assert.equal(parseListFilter(eight).terms.length, MAX_FILTER_TERMS);
  assert.equal(parseListFilter(`${eight} a`).issue?.code, "too-many-terms");
  assert.equal(parseListFilter("a".repeat(MAX_FILTER_LENGTH)).issue, null);
  assert.equal(parseListFilter("a".repeat(MAX_FILTER_LENGTH + 1)).issue?.code, "filter-too-long");
  // A very long term shown in a message is cut.
  const long = parseListFilter("/" + "(".repeat(100)).issue;
  assert.equal(long?.code, "unclosed");
  assert.ok((long?.term ?? "").length <= 41);
});

test("a row without a name matches only what an empty name matches", () => {
  const rows = [row(null), row("x")];
  assert.deepEqual(names(filterRows(rows, "pods", null, "x")), ["x"]);
  assert.deepEqual(names(filterRows(rows, "pods", null, "!x")), [null]);
  assert.deepEqual(names(filterRows(rows, "pods", null, "/^$/")), [null]);
});

test("pathological expressions on a long list finish at once and never freeze the filter", () => {
  const rows = Array.from({ length: 5000 }, (_, n) =>
    row(`${"a".repeat(240)}-${n}!`.slice(0, 253)),
  );
  const started = performance.now();
  for (const text of ["/(a+)+$/", "/^(a*)*$/", "/(a|aa)+c/", "!/(.*a){10}b/"]) {
    const checked = filterRowsChecked(rows, "pods", null, text);
    assert.ok(checked.rows.length <= rows.length, text);
  }
  const elapsed = performance.now() - started;
  // The step budget makes the cost of a whole pass a constant, whatever the expression is.
  assert.ok(
    elapsed < 8000,
    `four hostile passes over 5000 long names took ${elapsed.toFixed(0)} ms`,
  );
});

test("the step budget turns an expression too costly for the list into a clear issue", () => {
  const rows = Array.from({ length: 20000 }, (_, n) => ({ name: `${"x".repeat(250)}${n}` }));
  const filter = parseListFilter("/(x?){100}x{100}y/");
  const started = performance.now();
  const result = applyNameFilter(rows, filter);
  assert.equal(result.issue?.code, "budget");
  assert.equal(result.rows.length, rows.length, "nothing is hidden when the budget runs out");
  assert.ok(performance.now() - started < 8000);
  assert.ok(FILTER_BUDGET > 0);
  // A cheap expression on a list of real names (a long name is 60 characters) stays within budget.
  const real = Array.from({ length: 20000 }, (_, n) => ({ name: `team-payments-api-${n}-7d9f8b` }));
  const cheap = applyNameFilter(real, parseListFilter("/^(team|svc)-\\w+-api-\\d+-[0-9a-f]+$/"));
  assert.equal(cheap.issue, null);
  assert.equal(cheap.rows.length, 20000);
});

test("every issue code has a sentence in both languages that uses its placeholders", () => {
  const codes: FilterIssueCode[] = [
    "empty",
    "too-long",
    "syntax",
    "unsupported",
    "repeat-limit",
    "too-complex",
    "too-deep",
    "unclosed",
    "trailing",
    "filter-too-long",
    "too-many-terms",
    "budget",
  ];
  for (const language of ["pt-BR", "en"] as const) {
    const catalog = catalogOf(language) as Record<string, unknown>;
    for (const code of codes) {
      const message = catalog[`filter.issue.${code}`];
      assert.equal(typeof message, "string", `${language} ${code}`);
      if (["empty", "too-long", "syntax", "unsupported", "repeat-limit"].includes(code))
        assert.match(message as string, /\{term\}/, `${language} ${code}`);
      if (["syntax", "unsupported", "repeat-limit"].includes(code))
        assert.match(message as string, /\{position\}/, `${language} ${code}`);
    }
    assert.match(String(catalog["filter.notApplied"]), /\{reason\}/);
  }
});

// --- columns by label -------------------------------------------------------------------------

test("a label key is a Kubernetes qualified name and nothing else", () => {
  for (const good of [
    "app",
    "app.kubernetes.io/name",
    "a",
    "A1",
    "my_key-1.x",
    "example.com/Key",
    "x".repeat(63),
    `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}/${"n".repeat(63)}`,
  ])
    assert.equal(isLabelKey(good), true, good.slice(0, 40));
  for (const bad of [
    "",
    " ",
    "app ",
    " app",
    "-app",
    "app-",
    ".app",
    "a b",
    "a,b",
    "a=b",
    "a/b/c",
    "/app",
    "app/",
    "UPPER.example.com/name",
    "-x.com/name",
    "x".repeat(64),
    `${"a".repeat(254)}/n`,
    "a\nb",
    "<b>x</b>",
    "label:app",
    "a\u0000",
    "á",
    `${"a".repeat(250)}/${"n".repeat(64)}`,
  ])
    assert.equal(isLabelKey(bad), false, JSON.stringify(bad).slice(0, 40));
});

test("label columns are added before the actions column; bad, repeated and extra keys are ignored", () => {
  const base = tableColumns("customresourcedefinitions", false, true);
  assert.equal(base[base.length - 1].id, "actions");
  const columns = withLabelColumns(base, ["app", "app", "bad key", "tier"]);
  const ids = columns.map((column) => column.id as string);
  assert.deepEqual(ids.slice(-3), ["label:app", "label:tier", "actions"]);
  assert.equal(columns.find((column) => column.id === "label:app")?.label, "app");
  assert.equal(withLabelColumns(base, []), base);
  assert.equal(withLabelColumns(base, ["bad key"]), base);
  const many = Array.from({ length: MAX_LABEL_COLUMNS + 4 }, (_, n) => `k${n}`);
  assert.equal(usableLabelKeys(many).length, MAX_LABEL_COLUMNS);
  const plain = withLabelColumns(tableColumns("pods", false, false), ["app"]);
  assert.equal(plain[plain.length - 1].id, "label:app");
  // Hiding a standard column never hides a label column, and the reverse.
  assert.ok(visibleColumns(plain, ["status", "age"]).some((column) => column.id === "label:app"));
  assert.equal(labelKeyOf(labelColumnId("a/b")), "a/b");
  assert.equal(labelKeyOf("status"), null);
});

test("a label column shows the value of that label, or the placeholder, and only its own keys", () => {
  const withLabels = row("a", { labels: { app: "web", tier: "" } });
  const [app, tier, other] = withLabelColumns([], ["app", "tier", "env"]);
  assert.equal(cellText(app, withLabels, env), "web");
  assert.equal(cellText(tier, withLabels, env), "", "an empty value is a value, not a missing one");
  assert.equal(cellText(other, withLabels, env), null);
  assert.equal(cellText(app, row("b"), env), null, "a row without labels");
  // Keys that exist on every plain object must not be taken for labels.
  const inherited = withLabelColumns([], ["constructor", "toString", "valueOf"]);
  for (const column of inherited) assert.equal(cellText(column, withLabels, env), null);
  assert.equal(labelValue(withLabels, "hasOwnProperty"), null);
  // A hostile value that is not text never becomes a cell.
  const hostile = row("c", { labels: { app: 7 as unknown as string } });
  assert.equal(labelValue(hostile, "app"), null);
});

test("label columns sort in natural order, empty values last, and are exported to CSV", () => {
  const rows = [
    row("p1", { labels: { app: "web-10" } }),
    row("p2", { labels: { app: "web-2" } }),
    row("p3"),
    row("p4", { labels: { app: "API" } }),
  ];
  const columns = withLabelColumns([{ id: "name", label: "Nome" }], ["app"]);
  assert.equal(isSortable("label:app"), true);
  const asc = sortRows(rows, { column: "label:app", direction: "asc" }, columns, env);
  assert.deepEqual(names(asc), ["p4", "p2", "p1", "p3"]);
  const desc = sortRows(rows, { column: "label:app", direction: "desc" }, columns, env);
  assert.deepEqual(names(desc), ["p1", "p2", "p4", "p3"]);
  assert.equal(
    buildCsv(columns, rows, env),
    ["Nome,app", "p1,web-10", "p2,web-2", "p3,", "p4,API"].join("\r\n"),
  );
  // A formula in a label value is neutralised like any other cell.
  const attack = row("x", { labels: { app: '=HYPERLINK("http://evil","x")' } });
  assert.equal(
    buildCsv(columns, [attack], env),
    `Nome,app\r\nx,"'=HYPERLINK(""http://evil"",""x"")"`,
  );
});

test("suggestions are the valid keys of the rows, commonest first, at most fifty", () => {
  const rows = [
    row("a", { labels: { app: "x", tier: "y", "bad key": "z" } }),
    row("b", { labels: { app: "x", env: "p" } }),
    row("c", { labels: { app: "x", env: "p", tier: "y" } }),
    row("d"),
  ];
  assert.deepEqual(labelKeysOf(rows), ["app", "env", "tier"]);
  assert.deepEqual(labelKeysOf([]), []);
  const wide = [
    row("w", { labels: Object.fromEntries(Array.from({ length: 80 }, (_, n) => [`k${n}`, "v"])) }),
  ];
  assert.equal(labelKeysOf(wide).length, 50);
});

test("the local search stays inside the scope's 200 ms on 10 000 synthetic rows, with a regex too", () => {
  const rows = Array.from({ length: 10000 }, (_, n) =>
    row(`team-payments-api-${n}-7d9f8b-${(n * 7919).toString(36)}`),
  );
  const shape = "/^team-\\w+-api-\\d+-[0-9a-f]+-\\w+$/";
  const timed = (query: string) => {
    const started = performance.now();
    const result = filterRowsChecked(rows, "pods", null, query);
    return { ms: performance.now() - started, count: result.rows.length, issue: result.issue };
  };
  timed("warm-up");
  for (const query of ["api-4", "!api-4", shape, "!/-(1|2|3)\\d*-/ api"]) {
    const { ms, issue } = timed(query);
    assert.equal(issue, null, query);
    // The 200 ms of the scope is held by `npm test` (plain Node). The same file also runs under
    // Vitest with coverage, where instrumented code is several times slower, so the clock is
    // not read there; correctness and the step budget (no issue) still are.
    if (!process.env.VITEST) assert.ok(ms < 200, `${query}: ${ms.toFixed(0)} ms`);
  }
  assert.equal(timed(shape).count, 10000);
});
