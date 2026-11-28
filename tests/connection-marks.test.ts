// Run with: node --test "tests/*.test.ts"
// The palette of connection colours is one closed list, the same on both sides of the IPC,
// every colour is a token of both themes with a shape of its own, and the marks are read by the
// stable identity of a connection (never its per-run id).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CONNECTION_COLORS,
  EMPTY_MARK,
  MARK_SHAPES,
  SHAPE_PATHS,
  STAR_PATH,
  favoritesFirst,
  isConnectionColor,
  markOf,
  marksById,
} from "../src/lib/connection-marks.ts";
import { aliasKey } from "../src/lib/connections.ts";
import {
  DEFAULT_PREFERENCES,
  MAX_MARKS,
  parsePreferences,
} from "../src/lib/preferences-contract.ts";
import { en } from "../src/lib/messages/en.ts";
import { ptBR } from "../src/lib/messages/pt-BR.ts";
import type { ConnectionInfo, ConnectionMark } from "../src/types";

const rust = readFileSync("src-tauri/src/preferences.rs", "utf8");
const tokens = readFileSync("src/styles/tokens.css", "utf8");
const badgeCss = readFileSync("src/components/ConnectionBadge.css", "utf8");

const connection = (id: string, name: string, source: string): ConnectionInfo => ({
  id,
  name,
  source,
  trusted: true,
  current: false,
});

test("the palette is the backend's list, in the same order", () => {
  const block = /pub\(crate\) const CONNECTION_COLORS: \[&str; (\d+)\] = \[([^\]]*)\];/.exec(rust);
  assert.ok(block, "the backend palette was not found");
  const backend = [...block[2].matchAll(/"([a-z]+)"/g)].map((match) => match[1]);
  assert.equal(Number(block[1]), backend.length);
  assert.deepEqual([...CONNECTION_COLORS], backend);
  assert.equal(CONNECTION_COLORS.length, 8);
  assert.equal(new Set(CONNECTION_COLORS).size, 8);
});

test("only a palette id is a colour: no CSS, no hex, no other case", () => {
  for (const id of CONNECTION_COLORS) assert.ok(isConnectionColor(id), id);
  for (const bad of [
    "",
    "Red",
    "RED",
    " red",
    "#ff0000",
    "rgb(1,2,3)",
    "red; background: url(x)",
    "var(--accent)",
    "vermelho",
    null,
    undefined,
    7,
    {},
    ["red"],
  ]) {
    assert.equal(isConnectionColor(bad), false, String(bad));
  }
});

test("every colour has its own shape, so the mark never depends on the hue alone", () => {
  const shapes = CONNECTION_COLORS.map((color) => MARK_SHAPES[color]);
  assert.equal(new Set(shapes).size, CONNECTION_COLORS.length, "two colours share a shape");
  assert.deepEqual(Object.keys(MARK_SHAPES).sort(), [...CONNECTION_COLORS].sort());
  const paths = shapes.map((shape) => SHAPE_PATHS[shape]);
  assert.equal(new Set(paths).size, paths.length);
  for (const path of [...paths, STAR_PATH]) {
    assert.match(path, /^M[\d. -]+[\dA-Za-z. -]*z$/i);
    // Drawn inside the 12 × 12 box.
    for (const number of path.match(/-?\d+(\.\d+)?/g) ?? []) {
      assert.ok(Math.abs(Number(number)) <= 12, `${number} is outside the box in ${path}`);
    }
  }
  assert.ok(!paths.includes(STAR_PATH), "no colour looks like the favourite star");
});

test("every colour is a token of both themes and has a rule that uses only that token", () => {
  for (const color of CONNECTION_COLORS) {
    const matches = [...tokens.matchAll(new RegExp(`--conn-${color}:\\s*(#[0-9a-f]{6});`, "gi"))];
    assert.equal(matches.length, 2, `--conn-${color} must be defined in the dark and light sets`);
    assert.notEqual(matches[0][1], matches[1][1], `--conn-${color} is the same in both themes`);
    const rule = new RegExp(
      `\\.conn-swatch\\[data-color="${color}"\\]\\s*\\{\\s*color:\\s*var\\(--conn-${color}\\);\\s*\\}`,
    );
    assert.match(badgeCss, rule, `no rule for ${color}`);
  }
  // Nothing else in the badge sheet holds a colour of its own.
  assert.doesNotMatch(badgeCss, /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
});

test("the names of the colours and of the favourite exist in both languages", () => {
  for (const messages of [ptBR, en] as Record<string, unknown>[]) {
    const names = CONNECTION_COLORS.map((color) => messages[`conn.color.${color}`]);
    assert.ok(names.every((name) => typeof name === "string" && name.length > 0));
    assert.equal(new Set(names).size, names.length, "two colours share a name");
    for (const key of ["conn.noColor", "conn.favorite", "conn.colorOf", "conn.favoriteOf"]) {
      assert.equal(typeof messages[key], "string", key);
    }
  }
  assert.equal(ptBR["conn.color.red"], "Vermelho");
  assert.equal(en["conn.color.red"], "Red");
});

test("a mark is found by the stable identity of the connection, not by its id", () => {
  const prod = connection("connection-1", "prod", "a/config");
  const sameNameOtherFile = connection("connection-2", "prod", "b/config");
  const marks: Record<string, ConnectionMark> = {
    [aliasKey(prod)]: { color: "red", favorite: true },
  };
  assert.deepEqual(markOf(marks, prod), { color: "red", favorite: true });
  assert.deepEqual(markOf(marks, sameNameOtherFile), EMPTY_MARK);
  // The id changes on the next run; the mark follows the same context.
  const nextRun = connection("connection-9", "prod", "a/config");
  assert.deepEqual(markOf(marks, nextRun), { color: "red", favorite: true });
  assert.deepEqual(marksById([prod, sameNameOtherFile], marks), {
    "connection-1": { color: "red", favorite: true },
  });
  assert.deepEqual(marksById([], marks), {});
  assert.deepEqual(marksById([prod], {}), {});
});

test("favourites go first, and the order inside each group is the kubeconfig's", () => {
  const rows = ["a", "b", "c", "d", "e"];
  assert.deepEqual(
    favoritesFirst(rows, (row) => row === "d" || row === "b"),
    ["b", "d", "a", "c", "e"],
  );
  assert.deepEqual(
    favoritesFirst(rows, () => false),
    rows,
  );
  assert.deepEqual(
    favoritesFirst(rows, () => true),
    rows,
  );
  assert.deepEqual(
    favoritesFirst([], () => true),
    [],
  );
  const input = ["x", "y"];
  favoritesFirst(input, (row) => row === "y");
  assert.deepEqual(input, ["x", "y"], "the list given is not reordered in place");
});

// --- what the backend says about the marks ----------------------------------------------------------

const key = (source: string, name: string) => JSON.stringify([source, name]);

const answer = (connections: unknown) => ({
  preferences: { ...DEFAULT_PREFERENCES, connections },
  schemaVersion: 2,
  migratedFrom: null,
  dropped: 0,
  problem: null,
  backup: null,
});

test("marks in an answer are accepted when they follow the contract", () => {
  const connections = {
    [key("a/config", "prod")]: { color: "red", favorite: true },
    [key("a/config", "dev")]: { color: null, favorite: true },
    [key("b/config", "dev")]: { color: "teal", favorite: false },
  };
  assert.deepEqual(parsePreferences(answer(connections)).preferences.connections, connections);
  assert.deepEqual(parsePreferences(answer({})).preferences.connections, {});
  assert.deepEqual(DEFAULT_PREFERENCES.connections, {});
});

test("marks that break the contract refuse the whole answer", () => {
  const good = key("a", "b");
  for (const bad of [
    null,
    [],
    "red",
    { "not a key": { color: "red", favorite: false } },
    { [good]: null },
    { [good]: "red" },
    { [good]: { color: "red" } },
    { [good]: { favorite: true } },
    { [good]: { color: "red", favorite: "yes" } },
    { [good]: { color: "red", favorite: 1 } },
    { [good]: { color: "#ff0000", favorite: true } },
    { [good]: { color: "Red", favorite: true } },
    { [good]: { color: "red; x", favorite: true } },
    { [good]: { color: 3, favorite: true } },
    { [good]: { color: "red", favorite: true, extra: 1 } },
    // The backend never keeps a mark that holds nothing.
    { [good]: { color: null, favorite: false } },
  ]) {
    assert.throws(() => parsePreferences(answer(bad)), /inválida/, JSON.stringify(bad));
  }
  const tooMany = Object.fromEntries(
    Array.from({ length: MAX_MARKS + 1 }, (_, n) => [
      key("a", `ctx-${n}`),
      { color: null, favorite: true },
    ]),
  );
  assert.throws(() => parsePreferences(answer(tooMany)), /inválida/);
  const atTheLimit = Object.fromEntries(
    Array.from({ length: MAX_MARKS }, (_, n) => [
      key("a", `ctx-${n}`),
      { color: null, favorite: true },
    ]),
  );
  assert.equal(
    Object.keys(parsePreferences(answer(atTheLimit)).preferences.connections).length,
    MAX_MARKS,
  );
  // An answer without the field (an older backend) is not trusted either.
  const old = answer({}) as { preferences: Record<string, unknown> };
  delete old.preferences.connections;
  assert.throws(() => parsePreferences(old), /inválida/);
});

test("the limit of marks is the backend's", () => {
  const limit = /pub\(crate\) const MAX_MARKS: usize = (\d+);/.exec(rust);
  assert.ok(limit);
  assert.equal(Number(limit[1]), MAX_MARKS);
});
