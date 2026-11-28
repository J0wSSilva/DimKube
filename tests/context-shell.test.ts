// Run with: node --test "tests/*.test.ts"
// The new shell. The rules of the context rail, the tabs' colour and the status
// bar per context are pure functions (checked here without a screen), and the files that draw
// them agree with each other: the width of the rail in the grid, a rule for every palette colour,
// the shortcut that reaches the rail, the words in both languages, and no new preference.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CONNECTION_COLORS } from "../src/lib/connection-marks.ts";
import {
  RAIL_LABEL_MAX,
  contextState,
  contextStatuses,
  listTabColor,
  menuTarget,
  monogram,
  needsAttention,
  railLabel,
  railStop,
  railTarget,
  type ContextState,
  type VersionKnown,
} from "../src/lib/context-shell.ts";
import { SHORTCUT_ACTIONS, resolveShortcuts } from "../src/lib/shortcuts.ts";
import { en } from "../src/lib/messages/en.ts";
import { ptBR } from "../src/lib/messages/pt-BR.ts";
import type { ConnectionInfo, ContextResult } from "../src/types";

const read = (path: string) => readFileSync(path, "utf8");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

const STATES: ContextState[] = [
  "unavailable",
  "untrusted",
  "idle",
  "waiting",
  "ok",
  "partial",
  "denied",
  "error",
];

const row = (id: string, extra: Partial<ConnectionInfo> = {}): ConnectionInfo => ({
  id,
  name: `ctx-${id}`,
  source: `cfg/${id}`,
  trusted: true,
  current: false,
  ...extra,
});
const result = (extra: Partial<ContextResult> = {}): ContextResult => ({
  context: "a",
  ok: true,
  rows: [],
  error: null,
  partial: false,
  denied: false,
  continuation: null,
  ...extra,
});

// --- the tile ------------------------------------------------------------------------------------

test("a tile reads the first letters of the first two words, or the first two of a single word", () => {
  assert.equal(monogram("prod"), "PR");
  assert.equal(monogram("prod-eu"), "PE");
  assert.equal(monogram("prod_eu_1"), "PE");
  assert.equal(monogram("Cluster de Produção"), "CD");
  assert.equal(monogram("a"), "A");
  assert.equal(monogram("é-ó"), "ÉÓ");
  // Two letters means two characters, not two UTF-16 units.
  assert.equal(monogram("𝒜𝒷𝒸"), "𝒜𝒷");
});

test("a name with no letter or digit still gets a tile, and nothing throws", () => {
  assert.equal(monogram(""), "?");
  assert.equal(monogram("   "), "?");
  assert.equal(monogram("---"), "?");
  assert.equal(monogram("🙂🙂"), "?");
});

test("the label under a tile is cut at the limit with an ellipsis, and a short one is kept", () => {
  assert.equal(RAIL_LABEL_MAX, 10);
  assert.equal(railLabel("prod"), "prod");
  assert.equal(railLabel("a".repeat(RAIL_LABEL_MAX)), "a".repeat(RAIL_LABEL_MAX));
  assert.equal(railLabel("a".repeat(RAIL_LABEL_MAX + 1)), `${"a".repeat(RAIL_LABEL_MAX - 1)}…`);
  assert.equal(Array.from(railLabel("b".repeat(80))).length, RAIL_LABEL_MAX);
  assert.equal(railLabel("  padded  "), "padded");
  // Cut by characters: a pair of UTF-16 units is never split in half.
  assert.equal(Array.from(railLabel("𝒜".repeat(30))).length, RAIL_LABEL_MAX);
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(railLabel("𝒜".repeat(30))));
});

// --- the keyboard --------------------------------------------------------------------------------

test("the rail's arrows wrap around, Home and End jump, and any other key is not the rail's", () => {
  assert.equal(railTarget("ArrowDown", 0, 3), 1);
  assert.equal(railTarget("ArrowDown", 2, 3), 0);
  assert.equal(railTarget("ArrowUp", 0, 3), 2);
  assert.equal(railTarget("ArrowUp", 2, 3), 1);
  assert.equal(railTarget("Home", 2, 3), 0);
  assert.equal(railTarget("End", 0, 3), 2);
  assert.equal(railTarget("ArrowDown", 0, 1), 0);
  for (const key of ["a", "Tab", "ArrowLeft", "ArrowRight", "PageDown", "Escape", " ", "Enter"]) {
    assert.equal(railTarget(key, 1, 3), null, key);
  }
  for (const key of ["ArrowDown", "ArrowUp", "Home", "End"]) {
    assert.equal(railTarget(key, 0, 0), null, `${key} on an empty rail`);
  }
});

test("the list stops at its ends instead of wrapping", () => {
  assert.equal(menuTarget("ArrowDown", 0, 4), 1);
  assert.equal(menuTarget("ArrowDown", 3, 4), 3);
  assert.equal(menuTarget("ArrowUp", 3, 4), 2);
  assert.equal(menuTarget("ArrowUp", 0, 4), 0);
  assert.equal(menuTarget("Home", 2, 4), 0);
  assert.equal(menuTarget("End", 1, 4), 3);
  assert.equal(menuTarget("ArrowDown", -1, 4), null, "the focus is not on a stop");
  assert.equal(menuTarget("ArrowDown", 0, 0), null);
  for (const key of ["a", "Tab", "ArrowLeft", "ArrowRight", " ", "Enter"]) {
    assert.equal(menuTarget(key, 1, 4), null, key);
  }
});

test("the rail has one tab stop: the focused context, else the first selected, else the first", () => {
  const ids = ["a", "b", "c"];
  assert.equal(railStop(ids, "c", ["a"]), "c");
  assert.equal(railStop(ids, null, ["b", "c"]), "b");
  assert.equal(railStop(ids, null, []), "a");
  assert.equal(railStop(ids, "gone", ["c"]), "c", "a focused context that left is forgotten");
  assert.equal(railStop(ids, "gone", ["gone-too"]), "a");
  assert.equal(railStop([], null, ["a"]), null);
});

// --- the state of a context ----------------------------------------------------------------------

test("a context is unavailable, untrusted, waiting, idle, answered, partial, denied or failed", () => {
  const good = row("a");
  assert.equal(contextState(row("a", { error: "boom" }), result(), false), "unavailable");
  assert.equal(contextState(row("a", { trusted: false }), result(), false), "untrusted");
  assert.equal(contextState(good, undefined, true), "waiting");
  assert.equal(contextState(good, undefined, false), "idle");
  assert.equal(contextState(good, result(), false), "ok");
  assert.equal(contextState(good, result({ partial: true }), false), "partial");
  assert.equal(contextState(good, result({ ok: false, denied: true }), false), "denied");
  assert.equal(contextState(good, result({ ok: false, error: "x" }), false), "error");
});

test("what stops a context from being queried wins over any answer it once had", () => {
  assert.equal(contextState(row("a", { error: "x" }), result(), true), "unavailable");
  assert.equal(
    contextState(row("a", { error: "x", trusted: false }), result(), false),
    "unavailable",
  );
  assert.equal(contextState(row("a", { trusted: false }), result(), true), "untrusted");
  // Waiting beats an old answer: the answer on file belongs to the query before.
  assert.equal(contextState(row("a"), result({ ok: false }), true), "waiting");
  assert.equal(contextState(row("a"), result({ ok: true, denied: true }), false), "ok");
});

test("only what cannot be used or was refused needs the eye", () => {
  const eye = STATES.filter((state) => needsAttention(state));
  assert.deepEqual(eye, ["unavailable", "untrusted", "denied", "error"]);
});

test("the status of the selected contexts keeps the kubeconfig order and drops the ones that left", () => {
  const connections = [row("a"), row("b"), row("c", { error: "no file" })];
  const versions: Record<string, VersionKnown> = {
    a: { status: "ok", text: "v1.35.1", outside: false },
    b: { status: "ok", text: "v1.20.0", outside: true },
    c: { status: "error" },
  };
  const statuses = contextStatuses({
    connections,
    selected: ["c", "gone", "b", "a"],
    labels: { a: "Dev", b: "Prod" },
    colors: { a: "green", b: null },
    results: { a: result(), b: result({ ok: false, denied: true }) },
    waiting: [],
    versions,
  });
  assert.deepEqual(
    statuses.map((status) => status.id),
    ["a", "b", "c"],
  );
  assert.deepEqual(statuses[0], {
    id: "a",
    label: "Dev",
    color: "green",
    state: "ok",
    version: "v1.35.1",
    versionOutside: false,
    versionFailed: false,
  });
  assert.equal(statuses[1].state, "denied");
  assert.equal(statuses[1].color, null);
  assert.equal(statuses[1].versionOutside, true, "a version outside the range is only noted");
  assert.equal(statuses[2].label, "ctx-c", "no label falls back to the name");
  assert.equal(statuses[2].state, "unavailable");
  assert.equal(statuses[2].version, null);
  assert.equal(statuses[2].versionFailed, true);
});

test("a context still waiting shows no old answer and no version it has not read", () => {
  const [status] = contextStatuses({
    connections: [row("a")],
    selected: ["a"],
    labels: {},
    colors: {},
    results: { a: result() },
    waiting: ["a"],
    versions: {},
  });
  assert.equal(status.state, "waiting");
  assert.equal(status.version, null);
  assert.equal(status.versionFailed, false);
  assert.equal(status.color, null);
});

test("nothing selected, nothing to show", () => {
  assert.deepEqual(
    contextStatuses({
      connections: [row("a")],
      selected: [],
      labels: {},
      colors: {},
      results: {},
      waiting: [],
      versions: {},
    }),
    [],
  );
});

test("the list tab has a colour only when exactly one context is selected and it has one", () => {
  const colors = { a: "red", b: "blue", c: null } as const;
  assert.equal(listTabColor(["a"], colors), "red");
  assert.equal(listTabColor(["c"], colors), null);
  assert.equal(listTabColor(["zz"], colors), null);
  assert.equal(listTabColor([], colors), null);
  assert.equal(listTabColor(["a", "b"], colors), null, "two contexts: no one colour is the list's");
});

// --- the files that draw it ----------------------------------------------------------------------

test("the grid reserves exactly the width the rail has", () => {
  const layout = strip(read("src/styles/layout.css"));
  assert.match(
    layout,
    /\.app__body\s*\{[^}]*grid-template-columns:\s*72px 216px minmax\(0, 1fr\);/,
  );
  // One row as tall as the window: a long rail or sidebar scrolls inside itself, not the page.
  assert.match(layout, /\.app__body\s*\{[^}]*grid-template-rows:\s*minmax\(0, 1fr\);/);
  const rail = strip(read("src/components/ContextRail.css"));
  assert.match(rail, /\.context-rail\s*\{[^}]*width:\s*72px;/);
});

test("the scrolling bodies contain their hidden texts, so a long list never makes the page scroll", () => {
  assert.match(
    strip(read("src/components/Sidebar.css")),
    /\.sidebar__body\s*\{[^}]*position:\s*relative;/,
  );
  assert.match(
    strip(read("src/components/ContextRail.css")),
    /\.context-rail__list\s*\{[^}]*position:\s*relative;/,
  );
});

test("every palette colour paints its own tile border and its own tab bar, only with its token", () => {
  const rail = strip(read("src/components/ContextRail.css"));
  const tabs = strip(read("src/components/TabBar.css"));
  for (const color of CONNECTION_COLORS) {
    const tile = new RegExp(
      `\\.context-rail__item\\[data-color="${color}"\\] \\.context-rail__tile\\s*\\{\\s*border-color: var\\(--conn-${color}\\);\\s*\\}`,
    );
    assert.match(rail, tile, `rail ${color}`);
    const tab = new RegExp(
      `\\.tabbar__tab\\[data-color="${color}"\\]\\s*\\{\\s*border-top-color: var\\(--conn-${color}\\);\\s*\\}`,
    );
    assert.match(tabs, tab, `tab ${color}`);
  }
  // No colour of its own: everything comes from a token, or from a system colour in forced colors.
  for (const css of [rail, tabs, strip(read("src/components/StatusBar.css"))]) {
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
  }
});

test("the rail does not hang on colour alone: a shape, a bar for the selection and words in the name", () => {
  const component = read("src/components/ContextRail.tsx");
  assert.match(component, /<ConnectionShape/);
  assert.match(component, /aria-selected=\{chosen\}/);
  assert.match(component, /aria-label=\{words\.join\(", "\)\}/);
  assert.match(component, /role="listbox"/);
  assert.match(component, /aria-multiselectable="true"/);
  const css = strip(read("src/components/ContextRail.css"));
  assert.match(css, /\[data-selected="true"\]::before/);
  assert.match(css, /@media \(forced-colors: active\)/);
  // The tile's letters and the label under it are drawn from attributes, so the name of a
  // context is in the page once (in the option's name), not three times.
  assert.match(css, /content: attr\(data-monogram\)/);
  assert.match(css, /content: attr\(data-label\)/);
});

test("a tab with a colour says so in words without changing its name", () => {
  const tabs = read("src/components/TabBar.tsx");
  assert.match(tabs, /aria-describedby=\{tab\.color \?/);
  assert.match(tabs, /<ConnectionBadge mark=\{\{ color: tab\.color, favorite: false \}\} \/>/);
});

test("the status bar is a named list that Tab reaches, because it scrolls sideways", () => {
  const bar = read("src/components/StatusBar.tsx");
  assert.match(bar, /aria-label=\{t\("status\.ctx\.aria"\)\}/);
  assert.match(bar, /tabIndex=\{0\}/);
  const css = strip(read("src/components/StatusBar.css"));
  assert.match(css, /\.statusbar__contexts\s*\{[^}]*overflow-x:\s*auto;/);
});

// --- the shortcut and the words ------------------------------------------------------------------

test("one shortcut reaches the rail, works inside a terminal and does not collide with another", () => {
  const action = SHORTCUT_ACTIONS.find((candidate) => candidate.id === "focus-contexts");
  assert.ok(action, "no focus-contexts action");
  assert.equal(action.default, "Alt+Shift+3");
  assert.equal(action.inTerminal, true);
  const defaults = SHORTCUT_ACTIONS.map((candidate) => candidate.default);
  assert.equal(new Set(defaults).size, defaults.length);
  assert.equal(resolveShortcuts({}).combos["focus-contexts"], "Alt+Shift+3");
  // The backend keeps only what the person changed, under a name it checks by characters.
  assert.match("focus-contexts", /^[a-z0-9-]{1,40}$/);
});

test("the shell adds no preference: the shortcut is only a default (the schema moved to 7 for another feature)", () => {
  const rust = read("src-tauri/src/preferences.rs");
  assert.match(rust, /SCHEMA_VERSION: u32 = 7;/);
  assert.doesNotMatch(rust, /focus-contexts|context-rail|rail/i);
  const workspace = read("src-tauri/src/workspace.rs");
  assert.doesNotMatch(workspace, /focus-contexts|rail/i);
});

test("every state and every word of the shell exists in both languages, and the languages differ", () => {
  const wanted = [
    ...STATES.map((state) => `status.ctx.${state}`),
    "status.ctx.aria",
    "status.ctx.version",
    "status.ctx.versionOutside",
    "status.ctx.versionFailed",
    "rail.aria",
    "rail.help",
    "nav.group.clusters",
    "nav.group.explore",
    "skip.contexts",
    "shortcut.focus-contexts",
  ];
  for (const key of wanted) {
    assert.ok(key in ptBR, `pt-BR: ${key}`);
    assert.ok(key in en, `en: ${key}`);
  }
  for (const key of wanted.filter((key) => key !== "nav.group.clusters")) {
    assert.notEqual(
      JSON.stringify(ptBR[key as keyof typeof ptBR]),
      JSON.stringify(en[key as keyof typeof en]),
      key,
    );
  }
  assert.match(String(ptBR["status.ctx.version"]), /\{version\}/);
  assert.match(String(en["status.ctx.version"]), /\{version\}/);
});

test("the declared range is never called tested and a version outside it blocks nothing", () => {
  assert.match(String(ptBR["status.ctx.versionOutside"]), /declarada/);
  assert.match(String(en["status.ctx.versionOutside"]), /declared/);
  const source = read("src/lib/context-shell.ts");
  assert.doesNotMatch(source, /\.supported\b/, "only the banner and the warning list read it");
});

test("the sidebar names its two groups and keeps every part it had", () => {
  const sidebar = read("src/components/Sidebar.tsx");
  assert.match(sidebar, /nav\.group\.clusters/);
  assert.match(sidebar, /nav\.group\.explore/);
  for (const part of [
    "<ContextMenu",
    "context-actions",
    "connection-aliases",
    "connection-marks",
    "<ProtectionSection",
    "<NamespaceMenu",
    "<ResourceMenu",
    "terminal-shortcuts",
    "<FavoriteConnections",
    "sidebar__tools",
  ]) {
    assert.ok(sidebar.includes(part), `the sidebar lost ${part}`);
  }
  // Clusters first, then what is explored in them.
  assert.ok(sidebar.indexOf("nav.group.clusters") < sidebar.indexOf("nav.group.explore"));
  assert.ok(sidebar.indexOf("<ContextMenu") < sidebar.indexOf("<ResourceMenu"));
  // The favourites stay at the foot of the body: a click on one closes the context menu above it
  // and must not find the button moved from under the pointer.
  assert.ok(sidebar.indexOf("<FavoriteConnections") > sidebar.indexOf("terminal-shortcuts"));
});

test("the shell paints only with tokens whose contrast tests/theme-contrast.test.ts measures", () => {
  // The text and the marks of the rail, the tab and the bar use the colours measured on every
  // surface of every theme (text, muted text, accent, warning), the connection palette (measured on
  // the surfaces too) and the surfaces and borders themselves; nothing new to measure.
  const measured = new Set([
    "--text",
    "--text-muted",
    "--accent",
    "--warn",
    "--error",
    "--ok",
    "--bg",
    "--surface",
    "--surface-2",
    "--border",
    ...CONNECTION_COLORS.map((color) => `--conn-${color}`),
  ]);
  const files = [
    "src/components/ContextRail.css",
    "src/components/TabBar.css",
    "src/components/StatusBar.css",
  ];
  for (const file of files) {
    for (const [, token] of strip(read(file)).matchAll(/var\((--[a-z0-9-]+)\)/g)) {
      if (/^--(fs|lh|radius|font|row|head)/.test(token)) continue;
      assert.ok(measured.has(token), `${file} paints with ${token}, which no contrast test covers`);
    }
  }
});
