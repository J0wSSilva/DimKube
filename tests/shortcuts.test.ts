// Run with: node --test "tests/*.test.ts"
import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogOf } from "../src/lib/i18n.ts";
import {
  ACTION_IDS,
  comboProblem,
  eventCombo,
  formatCombo,
  isKnownAction,
  parseCombo,
  resolveShortcuts,
  SHORTCUT_ACTIONS,
} from "../src/lib/shortcuts.ts";

const key = (init: Partial<Parameters<typeof eventCombo>[0]> & { key: string }) =>
  eventCombo({
    code: "",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...init,
  });

test("the actions are valid backend names with a text in both languages", () => {
  assert.ok(SHORTCUT_ACTIONS.length >= 8);
  assert.equal(new Set(ACTION_IDS).size, ACTION_IDS.length);
  for (const id of ACTION_IDS) {
    assert.match(id, /^[a-z][a-z0-9-]*$/);
    assert.ok(id.length <= 40);
    for (const language of ["pt-BR", "en"] as const) {
      assert.ok(`shortcut.${id}` in catalogOf(language), `${id} has no ${language} name`);
    }
  }
  assert.equal(isKnownAction("refresh"), true);
  assert.equal(isKnownAction("open-logs"), false);
});

test("the defaults are canonical, usable, reserved by nobody and different from one another", () => {
  const seen = new Set<string>();
  for (const action of SHORTCUT_ACTIONS) {
    assert.notEqual(parseCombo(action.default), null, `${action.id} default is not canonical`);
    assert.equal(comboProblem(action.default, action.id, {}), null, `${action.id} default`);
    assert.ok(!seen.has(action.default), `${action.default} is used twice`);
    seen.add(action.default);
    // What the backend accepts for a combination (its character set and length).
    assert.match(action.default, /^[A-Za-z0-9+\-_[\],./;='`\\]{1,32}$/);
  }
  assert.equal(SHORTCUT_ACTIONS.find((a) => a.id === "refresh")?.default, "F5");
});

test("a combination is only valid in its one canonical spelling", () => {
  for (const good of [
    "F5",
    "Ctrl+K",
    "Alt+Shift+1",
    "Ctrl+Alt+Shift+Meta+Z",
    "Ctrl+,",
    "Alt+/",
    "Ctrl+PageDown",
    "Ctrl+-",
    "Ctrl+\\",
    "Ctrl+`",
  ]) {
    const parsed = parseCombo(good);
    assert.notEqual(parsed, null, good);
    assert.equal(formatCombo(parsed!.modifiers, parsed!.key), good);
  }
  for (const bad of [
    "",
    "ctrl+k",
    "Ctrl+k",
    "K+Ctrl",
    "Shift+Ctrl+K",
    "Ctrl+Ctrl+K",
    "Ctrl+",
    "+",
    "Ctrl++",
    "Ctrl+K+L",
    "Ctrl+Enter",
    "Ctrl+Tab",
    "Ctrl+Space",
    "Escape",
    "Ctrl+Escape",
    "Backspace",
    "Ctrl+ArrowLeft",
    "F13",
    "F0",
    "Ctrl+KK",
    "Ctrl+é",
    "Ctrl+ ",
    "Alt+Control",
    "Ctrl+Shift",
    "Ctrl+K\u0000",
    "Ctrl+K‮",
    "A".repeat(33),
  ]) {
    assert.equal(parseCombo(bad), null, JSON.stringify(bad));
  }
  assert.equal(parseCombo(undefined as unknown as string), null);
  assert.equal(parseCombo(5 as unknown as string), null);
});

test("a combination is refused when it is not canonical, steals typing, is taken by the system or by another action", () => {
  assert.deepEqual(comboProblem("ctrl+k", "refresh", {}), { kind: "invalid" });
  // A key that is typed into a field cannot be an action by itself, nor with Shift alone.
  for (const bare of ["K", "Shift+K", "1", "Shift+1", ",", "Shift+,", "PageDown", "Shift+Home"]) {
    assert.deepEqual(comboProblem(bare, "refresh", {}), { kind: "needs-modifier" }, bare);
  }
  // Function keys are fine alone, F10-F12 are not (menu, full screen, developer tools).
  for (const fine of ["F1", "F5", "F9", "Shift+F2"])
    assert.equal(comboProblem(fine, "refresh", {}), null, fine);
  for (const reserved of [
    "F10",
    "F11",
    "F12",
    "Ctrl+C",
    "Ctrl+V",
    "Ctrl+X",
    "Ctrl+A",
    "Ctrl+Z",
    "Ctrl+Y",
    "Ctrl+W",
    "Ctrl+Q",
    "Ctrl+P",
    "Alt+F4",
    "Ctrl+Shift+I",
  ]) {
    assert.deepEqual(comboProblem(reserved, "refresh", {}), { kind: "reserved" }, reserved);
  }
  assert.deepEqual(comboProblem("Ctrl+K", "refresh", { "focus-search": "Ctrl+K" }), {
    kind: "conflict",
    with: "focus-search",
  });
  // The action's own combination is not a conflict with itself.
  assert.equal(comboProblem("Ctrl+K", "focus-search", { "focus-search": "Ctrl+K" }), null);
  assert.equal(comboProblem("Ctrl+J", "refresh", { "focus-search": "Ctrl+K" }), null);
});

test("with nothing stored, every action answers to its default", () => {
  const resolved = resolveShortcuts({});
  assert.deepEqual(
    resolved.combos,
    Object.fromEntries(SHORTCUT_ACTIONS.map((a) => [a.id, a.default])),
  );
  assert.deepEqual(resolved.ignored, []);
  assert.deepEqual(resolved.unknown, []);
});

test("a stored combination replaces the default, and two actions never share keys", () => {
  const one = resolveShortcuts({ refresh: "Ctrl+R" });
  assert.equal(one.combos.refresh, "Ctrl+R");
  assert.equal(one.combos["focus-search"], "Ctrl+K");

  // Another action's default wins over a stored combination that takes it.
  const taken = resolveShortcuts({ refresh: "Ctrl+K" });
  assert.equal(taken.combos.refresh, "F5");
  assert.equal(taken.combos["focus-search"], "Ctrl+K");
  assert.deepEqual(taken.ignored, [
    { action: "refresh", combo: "Ctrl+K", problem: { kind: "conflict", with: "focus-search" } },
  ]);

  // Moving both away from their defaults is fine as long as they end up different.
  const swapped = resolveShortcuts({ refresh: "Ctrl+K", "focus-search": "F5" });
  assert.equal(swapped.combos.refresh, "Ctrl+K");
  assert.equal(swapped.combos["focus-search"], "F5");
  assert.deepEqual(swapped.ignored, []);

  // Two stored combinations that collide with each other: neither is used.
  const clash = resolveShortcuts({ refresh: "Ctrl+J", "close-tab": "Ctrl+J" });
  assert.equal(clash.combos.refresh, "F5");
  assert.equal(clash.combos["close-tab"], "Alt+W");
  assert.equal(clash.ignored.length, 2);
});

test("a fallback to a default that another stored combination uses is settled in rounds", () => {
  // refresh/focus-search collide on Ctrl+J and fall back to F5 / Ctrl+K; close-tab wanted F5 and loses too.
  const resolved = resolveShortcuts({
    refresh: "Ctrl+J",
    "focus-search": "Ctrl+J",
    "close-tab": "F5",
  });
  assert.equal(resolved.combos.refresh, "F5");
  assert.equal(resolved.combos["focus-search"], "Ctrl+K");
  assert.equal(resolved.combos["close-tab"], "Alt+W");
  const used = Object.values(resolved.combos);
  assert.equal(new Set(used).size, used.length);
  assert.equal(resolved.ignored.length, 3);
});

test("stored combinations that break a rule, and actions this version lacks, are never used", () => {
  const resolved = resolveShortcuts({
    refresh: "f5",
    "focus-search": "K",
    "close-tab": "Ctrl+W",
    "next-tab": "Ctrl+Enter",
    "open-logs": "Ctrl+L",
    "from-the-future": "Ctrl+9",
  });
  for (const action of ["refresh", "focus-search", "close-tab", "next-tab"]) {
    assert.equal(resolved.combos[action], SHORTCUT_ACTIONS.find((a) => a.id === action)!.default);
  }
  assert.deepEqual(resolved.ignored.map((i) => [i.action, i.problem.kind]).sort(), [
    ["close-tab", "reserved"],
    ["focus-search", "needs-modifier"],
    ["next-tab", "invalid"],
    ["refresh", "invalid"],
  ]);
  assert.deepEqual(resolved.unknown.sort(), ["from-the-future", "open-logs"]);
  assert.equal("open-logs" in resolved.combos, false);
});

test("a stored combination equal to the default is the default", () => {
  const resolved = resolveShortcuts({ refresh: "F5" });
  assert.equal(resolved.combos.refresh, "F5");
  assert.deepEqual(resolved.ignored, []);
});

test("a key press becomes the canonical combination, whatever the layout does to the character", () => {
  assert.equal(key({ key: "F5", code: "F5" }), "F5");
  assert.equal(key({ key: "k", code: "KeyK", ctrlKey: true }), "Ctrl+K");
  assert.equal(key({ key: "K", code: "KeyK", ctrlKey: true, shiftKey: true }), "Ctrl+Shift+K");
  // Shift turns 1 into "!" and "," into "<": the physical key decides.
  assert.equal(key({ key: "!", code: "Digit1", altKey: true, shiftKey: true }), "Alt+Shift+1");
  assert.equal(key({ key: "<", code: "Comma", ctrlKey: true, shiftKey: true }), "Ctrl+Shift+,");
  assert.equal(key({ key: ",", code: "Comma", ctrlKey: true }), "Ctrl+,");
  assert.equal(key({ key: "PageDown", code: "PageDown", ctrlKey: true }), "Ctrl+PageDown");
  assert.equal(
    key({ key: "a", code: "KeyA", ctrlKey: true, altKey: true, shiftKey: true, metaKey: true }),
    "Ctrl+Alt+Shift+Meta+A",
  );
  // Only a modifier, or a key that cannot be a shortcut: nothing yet.
  for (const pressed of [
    "Control",
    "Shift",
    "Alt",
    "Meta",
    "Enter",
    "Tab",
    " ",
    "Escape",
    "Backspace",
    "ArrowLeft",
    "Dead",
    "Unidentified",
    "F13",
    "é",
  ]) {
    assert.equal(key({ key: pressed, ctrlKey: true }), null, pressed);
  }
  // AltGr types characters on many layouts: it is never a shortcut.
  assert.equal(
    eventCombo({
      key: "@",
      code: "KeyQ",
      ctrlKey: true,
      altKey: true,
      shiftKey: false,
      metaKey: false,
      getModifierState: (name) => name === "AltGraph",
    }),
    null,
  );
});

test("every default can be produced by the event it is meant for", () => {
  const events: Record<string, Parameters<typeof eventCombo>[0]> = {
    F5: { key: "F5", code: "F5", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
    "Ctrl+K": {
      key: "k",
      code: "KeyK",
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    },
    "Alt+Shift+1": {
      key: "!",
      code: "Digit1",
      ctrlKey: false,
      altKey: true,
      shiftKey: true,
      metaKey: false,
    },
    "Alt+Shift+2": {
      key: "@",
      code: "Digit2",
      ctrlKey: false,
      altKey: true,
      shiftKey: true,
      metaKey: false,
    },
    "Alt+Shift+3": {
      key: "#",
      code: "Digit3",
      ctrlKey: false,
      altKey: true,
      shiftKey: true,
      metaKey: false,
    },
    "Ctrl+PageDown": {
      key: "PageDown",
      code: "PageDown",
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    },
    "Ctrl+PageUp": {
      key: "PageUp",
      code: "PageUp",
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    },
    "Alt+W": {
      key: "w",
      code: "KeyW",
      ctrlKey: false,
      altKey: true,
      shiftKey: false,
      metaKey: false,
    },
    "Ctrl+,": {
      key: ",",
      code: "Comma",
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    },
    "Ctrl+Shift+P": {
      key: "P",
      code: "KeyP",
      ctrlKey: true,
      altKey: false,
      shiftKey: true,
      metaKey: false,
    },
    F1: { key: "F1", code: "F1", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
    G: { key: "g", code: "KeyG", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
  };
  for (const action of SHORTCUT_ACTIONS) {
    assert.ok(action.default in events, `${action.default} has no sample event`);
    assert.equal(eventCombo(events[action.default]), action.default);
  }
});

test("only the actions that lead out of a terminal are marked to work inside one", () => {
  assert.deepEqual(
    SHORTCUT_ACTIONS.filter((action) => action.inTerminal).map((action) => action.id),
    [
      "focus-sidebar",
      "focus-content",
      "focus-contexts",
      "next-tab",
      "previous-tab",
      "open-palette",
    ],
  );
});
