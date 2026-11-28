import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_PREFERENCES,
  MAX_ALIASES,
  MAX_ALIAS_CHARS,
  MAX_COLUMN_VIEWS,
  MAX_SHORTCUTS,
  aliasKeyParts,
  cleanAlias,
  parsePreferences,
  validAliasKey,
} from "../src/lib/preferences-contract.ts";
import {
  COLUMN_NAMES,
  HIDEABLE_COLUMNS,
  isHideable,
  tableColumns,
  visibleColumns,
} from "../src/lib/columns.ts";
import { RESOURCES } from "../src/lib/resources.ts";

const key = (source: string, name: string) => JSON.stringify([source, name]);

const view = (
  changes: Record<string, unknown> = {},
  preferences: Record<string, unknown> = {},
) => ({
  preferences: { ...DEFAULT_PREFERENCES, ...preferences },
  schemaVersion: 1,
  migratedFrom: null,
  dropped: 0,
  problem: null,
  backup: null,
  ...changes,
});

const rejects = (value: unknown, label: string) =>
  assert.throws(() => parsePreferences(value), /inválida/, label);

test("a complete answer is accepted as it is", () => {
  const full = view(
    {
      migratedFrom: 0,
      dropped: 3,
      problem: { kind: "newer", message: "Arquivo de versão mais nova." },
      backup: "preferences.json.newer",
    },
    {
      language: "en",
      theme: "dark",
      aliases: { [key("a/config", "prod")]: "Produção" },
      columns: { pods: ["restarts", "age"], custom: ["namespace"] },
      shortcuts: { refresh: "Ctrl+R" },
    },
  );
  assert.deepEqual(parsePreferences(structuredClone(full)), full);
  assert.deepEqual(parsePreferences(view()), view());
});

test("every problem kind the backend can report is accepted, and only those", () => {
  for (const kind of ["unreadable", "too-large", "newer", "save-failed"]) {
    assert.equal(parsePreferences(view({ problem: { kind, message: "x" } })).problem?.kind, kind);
  }
  for (const problem of [
    { kind: "other", message: "x" },
    { kind: "newer", message: "" },
    { kind: "newer", message: "x".repeat(1001) },
    { kind: "newer" },
    { kind: "newer", message: "x", path: "C:\\Users\\x" },
    { kind: 5, message: "x" },
    "newer",
    [],
  ]) {
    rejects(view({ problem }), JSON.stringify(problem));
  }
});

test("a shape that is not exactly the contract is refused", () => {
  for (const bad of [
    null,
    undefined,
    "text",
    42,
    [],
    {},
    { ...view(), extra: true },
    (() => {
      const { backup: _removed, ...rest } = view();
      return rest;
    })(),
    view({ schemaVersion: 0 }),
    view({ schemaVersion: 1.5 }),
    view({ schemaVersion: "1" }),
    view({ migratedFrom: 1 }),
    view({ migratedFrom: -1 }),
    view({ migratedFrom: "0" }),
    view({ dropped: -1 }),
    view({ dropped: 1.5 }),
    view({ dropped: "2" }),
    view({ backup: "C:\\Users\\x\\preferences.json.corrupt" }),
    view({ backup: "../preferences.json" }),
    view({ backup: "" }),
    view({ backup: 7 }),
    view({ preferences: null }),
    view({ preferences: [] }),
    view({ preferences: { ...DEFAULT_PREFERENCES, extra: 1 } }),
  ]) {
    rejects(bad, JSON.stringify(bad));
  }
});

test("language and theme come from their closed sets", () => {
  for (const language of ["pt-BR", "en"]) {
    assert.equal(parsePreferences(view({}, { language })).preferences.language, language);
  }
  for (const theme of ["system", "light", "dark", "brown", "contrast"]) {
    assert.equal(parsePreferences(view({}, { theme })).preferences.theme, theme);
  }
  for (const language of ["", "es", "pt-br", null, 1])
    rejects(view({}, { language }), String(language));
  for (const theme of [
    "",
    "neon",
    "Dark",
    null,
    1,
    "Brown",
    "CONTRAST",
    "high-contrast",
    "brown ",
    ["brown"],
  ])
    rejects(view({}, { theme }), String(theme));
});

test("aliases are checked key by key and value by value", () => {
  const ok = (aliases: Record<string, unknown>) => parsePreferences(view({}, { aliases }));
  assert.equal(Object.keys(ok({ [key("a", "b")]: "Nome" }).preferences.aliases).length, 1);
  ok({ [key("a", "b")]: "ç".repeat(MAX_ALIAS_CHARS) });
  ok({ [key("a", "b")]: "🚀".repeat(MAX_ALIAS_CHARS) });
  for (const aliases of [
    { "not a key": "x" },
    { '["one"]': "x" },
    { '["a","b","c"]': "x" },
    { '["a",1]': "x" },
    { '{"a":"b"}': "x" },
    { [key("a", "b")]: "" },
    { [key("a", "b")]: "   " },
    { [key("a", "b")]: 7 },
    { [key("a", "b")]: null },
    { [key("a", "b")]: "ç".repeat(MAX_ALIAS_CHARS + 1) },
    { [key("a", "b")]: "line\nbreak" },
    { [key("a", "b")]: "tab\there" },
    { [key("a", "b")]: "nul\u0000" },
    { [key("a", "b")]: "del\u007f" },
    { [key("a", "b")]: "c1\u0085" },
    { [key("a", "b")]: "rtl\u202eoverride" },
    { [key("a", "b")]: "isolate\u2066x" },
    { [key("a", "b")]: "mark\u200f" },
    { [key("s".repeat(2048), "b")]: "x" },
  ]) {
    assert.throws(() => ok(aliases), /inválida/, JSON.stringify(aliases).slice(0, 60));
  }
  const many = Object.fromEntries(
    Array.from({ length: MAX_ALIASES + 1 }, (_, index) => [key("a", `c${index}`), "Nome"]),
  );
  assert.throws(() => ok(many), /inválida/);
  assert.equal(
    Object.keys(
      ok(Object.fromEntries(Object.entries(many).slice(0, MAX_ALIASES))).preferences.aliases,
    ).length,
    MAX_ALIASES,
  );
});

test("columns may only hide what a table lets the user hide", () => {
  const ok = (columns: Record<string, unknown>) => parsePreferences(view({}, { columns }));
  ok({ pods: ["restarts"], custom: ["age", "detail"], "role-bindings": ["context"] });
  for (const id of HIDEABLE_COLUMNS) ok({ nodes: [id] });
  for (const columns of [
    { pods: ["name"] },
    { pods: ["actions"] },
    { pods: ["unknown"] },
    { pods: [] },
    { pods: "age" },
    { pods: [1] },
    { pods: ["age", "age"] },
    { pods: HIDEABLE_COLUMNS.concat(["age" as never]) },
    { Pods: ["age"] },
    { "1pods": ["age"] },
    { "": ["age"] },
    { ["p".repeat(64)]: ["age"] },
  ]) {
    assert.throws(() => ok(columns), /inválida/, JSON.stringify(columns));
  }
  const many = Object.fromEntries(
    Array.from({ length: MAX_COLUMN_VIEWS + 1 }, (_, index) => [`view-${index}`, ["age"]]),
  );
  assert.throws(() => ok(many), /inválida/);
});

test("shortcuts are bounded in number, name and size", () => {
  const ok = (shortcuts: Record<string, unknown>) => parsePreferences(view({}, { shortcuts }));
  ok({ refresh: "F5", "open-tab": "Ctrl+T" });
  for (const shortcuts of [
    { Refresh: "F5" },
    { refresh: "" },
    { refresh: "x".repeat(33) },
    { refresh: 5 },
    { ["a".repeat(41)]: "F5" },
    { "1a": "F5" },
  ]) {
    assert.throws(() => ok(shortcuts), /inválida/, JSON.stringify(shortcuts));
  }
  const many = Object.fromEntries(
    Array.from({ length: MAX_SHORTCUTS + 1 }, (_, index) => [`action-${index}`, "F5"]),
  );
  assert.throws(() => ok(many), /inválida/);
});

test("alias keys are told apart from any other text", () => {
  assert.equal(validAliasKey(key("a/config", "prod")), true);
  assert.deepEqual(aliasKeyParts(key("a/config", "prod")), { source: "a/config", name: "prod" });
  for (const bad of [
    "",
    "x",
    "[]",
    '["a"]',
    "[1,2]",
    "null",
    '{"a":1}',
    key("s".repeat(2048), "b"),
  ]) {
    assert.equal(validAliasKey(bad), false, bad);
    assert.equal(aliasKeyParts(bad), null, bad);
  }
});

test("a typed alias is cleaned the way the backend would refuse it", () => {
  assert.equal(cleanAlias("Produção SP"), "Produção SP");
  assert.equal(cleanAlias("com espaço no fim "), "com espaço no fim ");
  assert.equal(cleanAlias("a\nb\tc\u0000d\u007fe\u0085f"), "abcdef");
  assert.equal(cleanAlias("a\u202eb\u2066c\u200fd"), "abcd");
  assert.equal(cleanAlias("x".repeat(100)).length, MAX_ALIAS_CHARS);
  assert.equal(Array.from(cleanAlias("🚀".repeat(100))).length, MAX_ALIAS_CHARS);
  assert.equal(cleanAlias(""), "");
});

test("the hideable set is the one the backend knows, and the name is never in it", () => {
  assert.deepEqual(
    [...HIDEABLE_COLUMNS],
    ["namespace", "context", "status", "reason", "ready", "restarts", "detail", "age"],
  );
  assert.equal(isHideable("name"), false);
  assert.equal(isHideable("actions"), false);
  assert.equal(isHideable("age"), true);
  assert.equal(isHideable("nope"), false);
  for (const id of HIDEABLE_COLUMNS) assert.ok(COLUMN_NAMES[id], id);
});

test("every table has its name first, unique ids and only ids a preference can name", () => {
  const kinds = [...RESOURCES.map((resource) => resource.id), "custom"] as const;
  for (const kind of kinds)
    for (const clusterWide of [false, true])
      for (const instances of [false, true]) {
        const columns = tableColumns(kind, clusterWide, instances);
        const ids = columns.map((column) => column.id);
        const where = `${kind} clusterWide=${clusterWide} instances=${instances}`;
        assert.equal(ids[0], "name", where);
        assert.equal(new Set(ids).size, ids.length, where);
        assert.equal(ids.includes("actions"), instances, where);
        assert.ok(
          columns.every((column) => column.label.length > 0),
          where,
        );
        assert.ok(ids.includes("age"), where);
      }
});

test("hiding a column removes only it, never the name or the actions", () => {
  const columns = tableColumns("pods", false, false);
  const shown = visibleColumns(columns, ["restarts", "age", "name", "actions", "nope"]);
  assert.deepEqual(
    shown.map((column) => column.id),
    ["name", "namespace", "context", "status", "reason", "ready"],
  );
  assert.deepEqual(visibleColumns(columns, []), columns);
  const instances = tableColumns("customresourcedefinitions", false, true);
  assert.equal(instances[instances.length - 1].id, "actions");
  assert.equal(visibleColumns(instances, [...HIDEABLE_COLUMNS]).length, 2, "name and actions stay");
});

test("secrets show neither status nor summary, and cluster-scoped kinds no namespace", () => {
  assert.deepEqual(
    tableColumns("secrets", false, false).map((column) => column.id),
    ["name", "namespace", "context", "age"],
  );
  assert.equal(
    tableColumns("nodes", false, false).some((column) => column.id === "namespace"),
    false,
  );
  assert.equal(
    tableColumns("custom", true, false).some((column) => column.id === "namespace"),
    false,
  );
  assert.equal(
    tableColumns("custom", false, false).some((column) => column.id === "namespace"),
    true,
  );
});

test("dark is the default theme in the screen, in the backend and on the first paint", async () => {
  const { readFileSync } = await import("node:fs");
  assert.equal(DEFAULT_PREFERENCES.theme, "dark");
  const rust = readFileSync("src-tauri/src/preferences.rs", "utf8");
  assert.match(rust, /pub\(crate\) const DEFAULT_THEME: &str = "dark";/);
  // Light and "follow the system" stay choices, and the stored value wins over the default.
  // The theme work added "brown" and "contrast" (and the schema 5); the order of the first three is kept.
  assert.match(
    rust,
    /const THEMES: \[&str; 5\] = \["system", "light", "dark", "brown", "contrast"\];/,
  );
  assert.match(readFileSync("src/main.tsx", "utf8"), /applyTheme\("dark"\);/);
});

// --- saved port-forwards ---------------------------------------------------------------

const savedForward = (changes: Record<string, unknown> = {}) => ({
  id: "sf-1",
  label: "Web",
  context: key("~/.kube/config", "prod"),
  namespace: "team-a",
  kind: "service",
  name: "web",
  remotePort: 80,
  localPort: 0,
  address: "127.0.0.1",
  follow: true,
  ...changes,
});

test("the saved port-forwards are part of the answer, a list of references with their own limit", () => {
  const withForwards = view(
    {},
    { forwards: [savedForward(), savedForward({ id: "sf-2", name: "api" })] },
  );
  assert.deepEqual(parsePreferences(structuredClone(withForwards)), withForwards);
  assert.deepEqual(DEFAULT_PREFERENCES.forwards, []);
  // The list is required: an answer from a backend that does not know it is not trusted.
  const missing = view();
  delete (missing.preferences as Record<string, unknown>).forwards;
  rejects(missing, "no forwards");
  rejects(view({}, { forwards: {} }), "forwards as an object");
  rejects(view({}, { forwards: [savedForward(), savedForward()] }), "repeated id");
  const many = Array.from({ length: 51 }, (_, index) =>
    savedForward({ id: `sf-${index + 1}`, name: `svc-${index}` }),
  );
  rejects(view({}, { forwards: many }), "over the limit");
  assert.doesNotThrow(() => parsePreferences(view({}, { forwards: many.slice(0, 50) })));
  for (const bad of [
    savedForward({ address: "0.0.0.0" }),
    savedForward({ kind: "pod", follow: true }),
    savedForward({ token: "secret" }),
    savedForward({ remotePort: 0 }),
    "web",
  ]) {
    rejects(view({}, { forwards: [bad] }), JSON.stringify(bad));
  }
});
