// Run with: node --test "tests/*.test.ts"
// The natural sort order, the range of rows picked by dragging and the picked
// rows as CSV. Everything is pure; the component is covered by tests/coverage/list-selection.test.tsx
// and the journeys by tests/e2e/list-selection.spec.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tableColumns, type Column } from "../src/lib/columns.ts";
import {
  SORTABLE_COLUMNS,
  buildCsv,
  cellText,
  csvField,
  isSortable,
  naturalCompare,
  nextSort,
  rangeKeys,
  sortRows,
  type CellEnv,
} from "../src/lib/list-table.ts";
import type { TableRow } from "../src/lib/resources.ts";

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

const NAME: Column = { id: "name", label: "Nome" };
const podColumns = tableColumns("pods", false, false);
const names = (rows: TableRow[]) => rows.map((item) => item.name);

test("natural order puts pod-2 before pod-10 and compares digit runs by value, of any length", () => {
  const sorted = ["pod-10", "pod-2", "pod-1", "pod-20", "pod-3"].sort(naturalCompare);
  assert.deepEqual(sorted, ["pod-1", "pod-2", "pod-3", "pod-10", "pod-20"]);
  assert.ok(naturalCompare("a9", "a10") < 0);
  assert.ok(naturalCompare("a10", "a9") > 0);
  // Longer than any number a double can hold: still compared by value, never turned into a number.
  const big = "9".repeat(60);
  const bigger = `1${"0".repeat(60)}`;
  assert.ok(naturalCompare(`x${big}`, `x${bigger}`) < 0);
  assert.ok(naturalCompare(`x${bigger}`, `x${big}`) > 0);
  assert.ok(naturalCompare("v1.2.10", "v1.10.2") < 0);
});

test("natural order ignores case, puts digits before letters and a prefix before its extension", () => {
  assert.ok(naturalCompare("Alpha", "beta") < 0);
  assert.ok(naturalCompare("alpha", "Beta") < 0);
  assert.ok(naturalCompare("1abc", "abc") < 0);
  assert.ok(naturalCompare("web", "web-1") < 0);
  assert.ok(naturalCompare("", "a") < 0);
  assert.equal(naturalCompare("", ""), 0);
  assert.equal(naturalCompare("web-1", "web-1"), 0);
});

test("natural order is total: texts equal but for case or leading zeros are still ordered, both ways", () => {
  const pairs: [string, string][] = [
    ["Web", "web"],
    ["web-01", "web-1"],
    ["web-007", "web-7"],
    ["a-001-b", "a-1-b"],
  ];
  for (const [a, b] of pairs) {
    const forward = naturalCompare(a, b);
    assert.notEqual(forward, 0, `${a} vs ${b}`);
    assert.equal(Math.sign(naturalCompare(b, a)), -Math.sign(forward), `${a} vs ${b} is symmetric`);
  }
  assert.ok(naturalCompare("web-1", "web-01") < 0, "the shorter digit run comes first");
  assert.ok(naturalCompare("web-02", "web-1") > 0, "by value first, zeros only break a tie");
});

test("natural order handles hostile text without throwing: emoji, controls, a long text, unicode digits", () => {
  const texts = [
    "",
    "\u0000",
    "😀-2",
    "😀-10",
    "é",
    "e",
    "٣",
    "3",
    "a".repeat(10_000),
    "1".repeat(10_000),
  ];
  const sorted = [...texts].sort(naturalCompare);
  assert.equal(sorted.length, texts.length);
  assert.ok(naturalCompare("😀-2", "😀-10") < 0);
  // Arabic-Indic digits are not ASCII digits: they are text, so "3" (a digit) comes before them.
  assert.ok(naturalCompare("3", "٣") < 0);
});

test("a header click goes ascending, descending and back to the arrival order; another column starts over", () => {
  const first = nextSort(null, "name");
  assert.deepEqual(first, { column: "name", direction: "asc" });
  const second = nextSort(first, "name");
  assert.deepEqual(second, { column: "name", direction: "desc" });
  assert.equal(nextSort(second, "name"), null);
  assert.deepEqual(nextSort(second, "age"), { column: "age", direction: "asc" });
});

test("only data columns sort: the actions column does not", () => {
  assert.ok(isSortable("name") && isSortable("age") && isSortable("restarts"));
  assert.ok(!isSortable("actions"));
  assert.equal(SORTABLE_COLUMNS.includes("actions"), false);
});

test("sorting by name uses the natural order, in both directions, and leaves the input alone", () => {
  const rows = ["pod-10", "pod-2", "Pod-1", "pod-3"].map((name) => row(name));
  const before = names(rows);
  assert.deepEqual(names(sortRows(rows, { column: "name", direction: "asc" }, podColumns, env)), [
    "Pod-1",
    "pod-2",
    "pod-3",
    "pod-10",
  ]);
  assert.deepEqual(names(sortRows(rows, { column: "name", direction: "desc" }, podColumns, env)), [
    "pod-10",
    "pod-3",
    "pod-2",
    "Pod-1",
  ]);
  assert.deepEqual(names(rows), before, "the received rows are not reordered in place");
  assert.equal(sortRows(rows, null, podColumns, env), rows, "no sort is the arrival order itself");
});

test("a sort by a column that is not shown is ignored", () => {
  const rows = [row("b"), row("a")];
  const columns = podColumns.filter((column) => column.id !== "restarts");
  assert.equal(sortRows(rows, { column: "restarts", direction: "asc" }, columns, env), rows);
});

test("ties keep the arrival order, also when descending; the sort is repeatable", () => {
  const rows = ["a", "b", "c", "d"].map((name, index) =>
    row(name, { status: index % 2 === 0 ? "Running" : "Pending" }),
  );
  const asc = names(sortRows(rows, { column: "status", direction: "asc" }, podColumns, env));
  assert.deepEqual(asc, ["b", "d", "a", "c"]);
  const desc = names(sortRows(rows, { column: "status", direction: "desc" }, podColumns, env));
  assert.deepEqual(desc, ["a", "c", "b", "d"]);
  assert.deepEqual(
    names(sortRows(rows, { column: "status", direction: "asc" }, podColumns, env)),
    asc,
  );
});

test("a row with nothing in the column goes last in either direction", () => {
  const rows = [
    row("a", { status: null, restarts: null, ageSeconds: null, ready: null }),
    row("b", { status: "Running", restarts: 3, ageSeconds: 30, ready: "1/1" }),
    row("c", { status: "Pending", restarts: 1, ageSeconds: 90, ready: "0/1" }),
  ];
  for (const column of ["status", "restarts", "age", "ready"] as const) {
    const asc = sortRows(rows, { column, direction: "asc" }, podColumns, env);
    const desc = sortRows(rows, { column, direction: "desc" }, podColumns, env);
    assert.equal(asc[2].name, "a", `${column} ascending`);
    assert.equal(desc[2].name, "a", `${column} descending`);
  }
});

test("numbers sort as numbers and the age by seconds: ascending is the newest first", () => {
  const rows = [
    row("a", { restarts: 10, ageSeconds: 7200 }),
    row("b", { restarts: 9, ageSeconds: 59 }),
    row("c", { restarts: 100, ageSeconds: 3600 }),
  ];
  assert.deepEqual(
    names(sortRows(rows, { column: "restarts", direction: "asc" }, podColumns, env)),
    ["b", "a", "c"],
  );
  assert.deepEqual(names(sortRows(rows, { column: "age", direction: "asc" }, podColumns, env)), [
    "b",
    "c",
    "a",
  ]);
  assert.deepEqual(names(sortRows(rows, { column: "age", direction: "desc" }, podColumns, env)), [
    "a",
    "c",
    "b",
  ]);
});

test("ready is natural too: 2/3 before 10/10, and what is shown is what is sorted (translated, labelled)", () => {
  const rows = [row("a", { ready: "10/10" }), row("b", { ready: "2/3" })];
  assert.deepEqual(names(sortRows(rows, { column: "ready", direction: "asc" }, podColumns, env)), [
    "b",
    "a",
  ]);
  const shown: CellEnv = {
    ...env,
    tb: (text) => (text === "Running" ? "Zz" : text),
    contextLabels: { local: "Producao", other: "Beta" },
  };
  const status = [row("a", { status: "Running" }), row("b", { status: "Pending" })];
  assert.deepEqual(
    names(sortRows(status, { column: "status", direction: "asc" }, podColumns, shown)),
    ["b", "a"],
  );
  const contexts = [row("a", { context: "local" }), row("b", { context: "other" })];
  assert.deepEqual(
    names(sortRows(contexts, { column: "context", direction: "asc" }, podColumns, shown)),
    ["b", "a"],
    "the context column sorts by the label the table shows",
  );
});

test("a thousand rows sort in natural order and the result is a permutation", () => {
  const rows = Array.from({ length: 1000 }, (_, index) => row(`pod-${(index * 7919) % 1000}`));
  const sorted = names(sortRows(rows, { column: "name", direction: "asc" }, podColumns, env));
  const expected = Array.from({ length: 1000 }, (_, index) => `pod-${index}`);
  assert.deepEqual(sorted, expected);
});

test("a range is every key between two, in the order shown, in either direction", () => {
  const ordered = ["a", "b", "c", "d", "e"];
  assert.deepEqual(rangeKeys(ordered, "b", "d"), ["b", "c", "d"]);
  assert.deepEqual(rangeKeys(ordered, "d", "b"), ["b", "c", "d"]);
  assert.deepEqual(rangeKeys(ordered, "c", "c"), ["c"]);
  assert.deepEqual(rangeKeys(ordered, "a", "e"), ordered);
  assert.deepEqual(
    rangeKeys(ordered, "gone", "c"),
    ["c"],
    "an anchor that left the list is dropped",
  );
  assert.deepEqual(
    rangeKeys(ordered, "c", "gone"),
    [],
    "a target that is not there selects nothing",
  );
  assert.deepEqual(rangeKeys([], "a", "b"), []);
});

test("a CSV field is quoted for commas, quotes and line breaks, and quotes are doubled", () => {
  assert.equal(csvField("plain"), "plain");
  assert.equal(csvField("a,b"), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField("two\nlines"), '"two\nlines"');
  assert.equal(csvField("two\r\nlines"), '"two\r\nlines"');
  assert.equal(csvField('"'), '""""');
  assert.equal(csvField(""), "");
  assert.equal(csvField(null), "");
  assert.equal(csvField("  padded  "), "  padded  ");
  assert.equal(csvField("ação, 😀"), '"ação, 😀"');
});

test("a field a spreadsheet would run as a formula gets a leading apostrophe; control characters go", () => {
  for (const text of ["=1+1", "+1", "-1", "@SUM(A1)", "\tcmd", "\rcmd"])
    assert.ok(csvField(text).startsWith("'") || csvField(text).startsWith(`"'`), text);
  assert.equal(csvField('=HYPERLINK("x","y")'), '"\'=HYPERLINK(""x"",""y"")"');
  assert.equal(csvField("a=b"), "a=b", "only a leading sign is a formula");
  assert.equal(csvField("a\u0000b\u0007c\u007f"), "abc");
  assert.equal(csvField("keeps\ttab"), "keeps\ttab");
});

test("the CSV has the header of the shown columns, CRLF between lines and none after the last", () => {
  const rows = [
    row("web-1", {
      namespace: "team-a",
      status: "Running",
      ready: "1/1",
      restarts: 0,
      ageSeconds: 120,
    }),
    row("db,1", { namespace: null, status: null, ready: "0/1", restarts: 4, ageSeconds: null }),
  ];
  const csv = buildCsv(podColumns, rows, env);
  assert.equal(
    csv,
    [
      "Nome,Namespace,Contexto,Fase,Motivo,Ready,Restarts,Criado",
      "web-1,team-a,local,Running,,1/1,0,há 2 min",
      '"db,1",,local,,,0/1,4,',
    ].join("\r\n"),
  );
  assert.ok(!csv.endsWith("\r\n"));
});

test("the CSV leaves out a hidden column and the actions column, and exports the label, not the context id", () => {
  const columns = tableColumns("customresourcedefinitions", false, true).filter(
    (column) => column.id !== "age",
  );
  assert.ok(columns.some((column) => column.id === "actions"));
  const csv = buildCsv(columns, [row("a.example.io", { detail: "Grupo: example.io" })], {
    ...env,
    contextLabels: { local: "Produção, EU" },
  });
  const [header, line] = csv.split("\r\n");
  assert.ok(!header.includes("Ações") && !header.includes("Criado"));
  assert.ok(line.includes('"Produção, EU"'));
  assert.ok(!line.includes("Instâncias"));
});

test("a Secret table has no status or summary column, so a hostile detail never reaches the CSV", () => {
  const columns = tableColumns("secrets", false, false);
  const csv = buildCsv(
    columns,
    [row("db-password", { status: "SENHA-NO-STATUS", detail: "SENHA-NO-DETALHE" })],
    env,
  );
  assert.ok(!csv.includes("SENHA"), csv);
  assert.deepEqual(
    columns.map((column) => column.id),
    ["name", "namespace", "context", "age"],
  );
});

test("a cell shows what the table shows: the missing marker is an empty field, an age is relative", () => {
  const age = podColumns.find((column) => column.id === "age")!;
  assert.equal(cellText(age, row("a", { ageSeconds: null }), env), null);
  assert.equal(cellText(age, row("a", { ageSeconds: 7200 }), env), "há 2 h");
  assert.equal(
    cellText(age, row("a", { ageSeconds: 7200 }), { ...env, language: "en" }),
    "2 h ago",
  );
  assert.equal(cellText(NAME, row(null), env), null);
  assert.equal(cellText({ id: "actions", label: "Ações" }, row("a"), env), null);
});
