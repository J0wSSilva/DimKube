// Run with: node --test "tests/*.test.ts"
// The command palette and "G then a key". The rules are pure functions and are
// checked here without a screen: what the catalog offers, how a query finds it, what a key press means
// while a sequence waits, the prefix key as a shortcut that can be moved, and the promises that matter
// for safety: nothing here reaches a backend, and nothing writes to a cluster.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import {
  COMMAND_GROUPS,
  MAX_RESULTS,
  buildCommands,
  filterCommands,
  normalize,
  type CatalogEnv,
  type Command,
} from "../src/lib/command-catalog.ts";
import { catalogOf, createTranslate, type Language } from "../src/lib/i18n.ts";
import {
  SEQUENCES,
  SEQUENCE_WINDOW_MS,
  beginSequence,
  sequenceKeyOf,
  sequenceOpen,
  stepSequence,
} from "../src/lib/key-sequences.ts";
import { RESOURCES } from "../src/lib/resources.ts";
import {
  SEQUENCE_PREFIX_ACTION,
  SHORTCUT_ACTIONS,
  actionFor,
  comboProblem,
  eventCombo,
  resolveShortcuts,
} from "../src/lib/shortcuts.ts";
import { THEME_CHOICES } from "../src/lib/theme-choices.ts";

const read = (path: string) => readFileSync(path, "utf8");

// Node has no DOM. `inTextField` and `inTerminal` only read a few members of an element, so a small
// stand-in with the same `instanceof` surface is enough to prove what a key does in a field.
class FakeElement {
  tagName: string;
  isContentEditable = false;
  type = "";
  private inside: boolean;
  constructor(tagName: string, inside = false) {
    this.tagName = tagName;
    this.inside = inside;
  }
  closest(selector: string) {
    return selector === ".xterm" && this.inside ? this : null;
  }
}
Object.assign(globalThis, { Element: FakeElement, HTMLElement: FakeElement });

// --- a fake app: every callback records its name ---------------------------------------------------

type Calls = string[];
function envOf(language: Language, calls: Calls, over: Partial<CatalogEnv> = {}): CatalogEnv {
  const spy =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args.map((arg) => JSON.stringify(arg))].join(" "));
    };
  return {
    t: createTranslate(language),
    combos: resolveShortcuts({}).combos,
    kind: "pods",
    customOpen: false,
    tabs: [
      { id: "namespace-tab", label: "Pods · team", closable: false, detail: false },
      { id: "detail-tab-1", label: "pods/api · dev", closable: true, detail: true },
    ],
    activeTab: "detail-tab-1",
    contexts: [
      { id: "a", label: "dev" },
      { id: "b", label: "prod" },
      { id: "c", label: "stage" },
    ],
    selectedContexts: ["a"],
    theme: "dark",
    canSplit: true,
    split: false,
    go: {
      list: spy("go.list"),
      health: spy("go.health"),
      kubectl: spy("go.kubectl"),
      terminal: spy("go.terminal"),
      portForwards: spy("go.portForwards"),
      diagnostics: spy("go.diagnostics"),
      preferences: spy("go.preferences"),
      sidebar: spy("go.sidebar"),
      contexts: spy("go.contexts"),
      content: spy("go.content"),
      tab: spy("go.tab"),
    },
    act: {
      refresh: spy("act.refresh"),
      search: spy("act.search"),
      newResource: spy("act.newResource"),
      toggleSplit: spy("act.toggleSplit"),
      closeTab: spy("act.closeTab"),
      nextTab: spy("act.nextTab"),
      previousTab: spy("act.previousTab"),
      shortcuts: spy("act.shortcuts"),
    },
    setKind: spy("setKind"),
    selectContexts: spy("selectContexts"),
    setTheme: spy("setTheme"),
    sequenceKey: sequenceKeyOf,
    ...over,
  };
}
const build = (language: Language = "pt-BR", over: Partial<CatalogEnv> = {}) => {
  const calls: Calls = [];
  return { calls, commands: buildCommands(envOf(language, calls, over)) };
};
const byId = (commands: Command[], id: string) => {
  const found = commands.find((command) => command.id === id);
  assert.ok(found, `no command ${id}`);
  return found;
};
const groupNames = (language: Language) => {
  const t = createTranslate(language);
  return Object.fromEntries(
    COMMAND_GROUPS.map((group) => [group, t(`palette.group.${group}` as never)]),
  ) as Record<(typeof COMMAND_GROUPS)[number], string>;
};

// --- the catalog -----------------------------------------------------------------------------------

test("every group has commands, ids are unique and every text is there in both languages", () => {
  for (const language of ["pt-BR", "en"] as const) {
    const { commands } = build(language);
    assert.equal(new Set(commands.map((command) => command.id)).size, commands.length);
    for (const group of COMMAND_GROUPS) {
      assert.ok(
        commands.some((command) => command.group === group),
        `${group} (${language}) has no command`,
      );
    }
    for (const command of commands) {
      assert.ok(command.label.trim().length > 0, `${command.id} has no label`);
      assert.ok(!/\{[a-z]+\}/i.test(command.label), `${command.id} has an unfilled slot`);
      assert.ok(!/\bundefined\b/.test(command.label), `${command.id}`);
    }
  }
});

test("the palette lists every resource type, every theme and the places of the app", () => {
  const { commands } = build();
  const kinds = commands.filter((command) => command.group === "resource");
  assert.equal(kinds.length, RESOURCES.length);
  assert.deepEqual(
    kinds.map((command) => command.id),
    RESOURCES.map((resource) => `kind.${resource.id}`),
  );
  assert.deepEqual(
    commands.filter((command) => command.group === "theme").map((command) => command.id),
    THEME_CHOICES.map((theme) => `theme.${theme}`),
  );
  for (const id of [
    "go.list",
    "go.health",
    "go.kubectl",
    "go.terminal",
    "go.port-forwards",
    "go.diagnostics",
    "go.preferences",
    "go.sidebar",
    "go.contexts",
    "go.content",
    "act.refresh",
    "act.search",
    "act.new-resource",
    "act.shortcuts",
  ]) {
    byId(commands, id);
  }
});

test("the current resource, tab and theme say they are in use; a custom list does not mark a kind", () => {
  const { commands } = build();
  assert.equal(byId(commands, "kind.pods").current, true);
  assert.ok(!byId(commands, "kind.nodes").current);
  assert.equal(byId(commands, "tab.detail-tab-1").current, true);
  assert.equal(byId(commands, "theme.dark").current, true);
  assert.equal(byId(commands, "theme.light").current, false);
  const custom = build("pt-BR", { customOpen: true }).commands;
  assert.equal(byId(custom, "kind.pods").current, false);
});

test("a command runs the one thing it names and nothing else", () => {
  const { commands, calls } = build();
  const run = (id: string) => {
    calls.length = 0;
    byId(commands, id).run();
    return [...calls];
  };
  assert.deepEqual(run("go.list"), ["go.list"]);
  assert.deepEqual(run("go.health"), ["go.health"]);
  assert.deepEqual(run("go.kubectl"), ["go.kubectl"]);
  assert.deepEqual(run("go.terminal"), ["go.terminal"]);
  assert.deepEqual(run("go.port-forwards"), ["go.portForwards"]);
  assert.deepEqual(run("go.diagnostics"), ["go.diagnostics"]);
  assert.deepEqual(run("go.preferences"), ["go.preferences"]);
  assert.deepEqual(run("go.sidebar"), ["go.sidebar"]);
  assert.deepEqual(run("go.contexts"), ["go.contexts"]);
  assert.deepEqual(run("go.content"), ["go.content"]);
  assert.deepEqual(run("tab.detail-tab-1"), ['go.tab "detail-tab-1"']);
  assert.deepEqual(run("act.refresh"), ["act.refresh"]);
  assert.deepEqual(run("act.search"), ["act.search"]);
  assert.deepEqual(run("act.new-resource"), ["act.newResource"]);
  assert.deepEqual(run("act.split"), ["act.toggleSplit"]);
  assert.deepEqual(run("act.close-tab"), ["act.closeTab"]);
  assert.deepEqual(run("act.next-tab"), ["act.nextTab"]);
  assert.deepEqual(run("act.previous-tab"), ["act.previousTab"]);
  assert.deepEqual(run("act.shortcuts"), ["act.shortcuts"]);
  assert.deepEqual(run("kind.deployments"), ['setKind "deployments"']);
  assert.deepEqual(run("theme.brown"), ['setTheme "brown"']);
  assert.deepEqual(run("theme.system"), ['setTheme "system"']);
});

test("nothing runs while the catalog is built", () => {
  const { calls } = build();
  assert.deepEqual(calls, []);
});

test("only the new-resource command is marked as a write, and it says it asks to confirm", () => {
  for (const language of ["pt-BR", "en"] as const) {
    const { commands } = build(language);
    assert.deepEqual(
      commands.filter((command) => command.write).map((command) => command.id),
      ["act.new-resource"],
    );
    const note = byId(commands, "act.new-resource").note ?? "";
    assert.match(note, language === "pt-BR" ? /confirmação/ : /confirmation/);
  }
});

test("contexts: pick one, add or take out of the selection in kubeconfig order, or select all", () => {
  const { commands, calls } = build("pt-BR", { selectedContexts: ["c"] });
  // A selection of one only offers "only" for the other two, and toggles for them.
  assert.equal(
    commands.find((command) => command.id === "ctx.only.c"),
    undefined,
  );
  assert.equal(
    commands.find((command) => command.id === "ctx.toggle.c"),
    undefined,
  );
  byId(commands, "ctx.only.a").run();
  assert.equal(calls[calls.length - 1], 'selectContexts ["a"]');
  byId(commands, "ctx.toggle.a").run();
  // "a" joins "c": the order of the kubeconfig, not of the selection.
  assert.equal(calls[calls.length - 1], 'selectContexts ["a","c"]');
  byId(commands, "ctx.all").run();
  assert.equal(calls[calls.length - 1], 'selectContexts ["a","b","c"]');
  assert.match(byId(commands, "ctx.toggle.a").label, /^Incluir/);

  const two = build("pt-BR", { selectedContexts: ["a", "c"] });
  assert.match(byId(two.commands, "ctx.toggle.a").label, /^Tirar/);
  byId(two.commands, "ctx.toggle.a").run();
  assert.equal(two.calls[two.calls.length - 1], 'selectContexts ["c"]');
  // Everything selected: no "select all".
  const all = build("pt-BR", { selectedContexts: ["a", "b", "c"] });
  assert.equal(
    all.commands.find((command) => command.id === "ctx.all"),
    undefined,
  );
  // One context only: nothing to add or take out.
  const lone = build("pt-BR", {
    contexts: [{ id: "a", label: "dev" }],
    selectedContexts: ["a"],
  });
  assert.deepEqual(
    lone.commands.filter((command) => command.group === "context"),
    [],
  );
});

test("the commands that need something to act on are left out when there is nothing", () => {
  const lone = build("pt-BR", {
    tabs: [{ id: "namespace-tab", label: "Pods", closable: false, detail: false }],
    activeTab: "namespace-tab",
    canSplit: false,
  }).commands;
  for (const id of ["act.close-tab", "act.next-tab", "act.previous-tab", "act.split"]) {
    assert.equal(
      lone.find((command) => command.id === id),
      undefined,
      id,
    );
  }
  // A split already open is offered for undoing even when nothing else could be put beside it.
  const open = build("pt-BR", { split: true, canSplit: false }).commands;
  assert.equal(byId(open, "act.split").label, createTranslate("pt-BR")("split.end"));
});

test("the keys that already do a command are shown beside it, as the person set them", () => {
  const stored = resolveShortcuts({ refresh: "Ctrl+R", "go-prefix": "Alt+G" });
  const { commands } = build("pt-BR", { combos: stored.combos });
  assert.deepEqual(byId(commands, "act.refresh").keys, ["Ctrl+R"]);
  assert.deepEqual(byId(commands, "go.health").keys, ["Alt+G depois H"]);
  assert.deepEqual(byId(commands, "go.sidebar").keys, ["Alt+Shift+1", "Alt+G depois B"]);
  assert.deepEqual(byId(commands, "kind.pods").keys, ["Alt+G depois P"]);
  const english = build("en").commands;
  assert.deepEqual(byId(english, "go.health").keys, ["G then H"]);
});

test("every sequence goes to a command that exists, and a command has at most one sequence", () => {
  const { commands } = build();
  const ids = new Set(commands.map((command) => command.id));
  for (const sequence of SEQUENCES) {
    assert.ok(ids.has(sequence.command), `${sequence.command} is not a palette command`);
  }
  assert.equal(new Set(SEQUENCES.map((s) => s.command)).size, SEQUENCES.length);
  assert.equal(new Set(SEQUENCES.map((s) => s.key)).size, SEQUENCES.length);
  assert.equal(sequenceKeyOf("go.health"), "H");
  assert.equal(sequenceKeyOf("act.refresh"), null);
});

test("no sequence reaches a command that writes: they only move", () => {
  const { commands } = build();
  const written = new Set(commands.filter((command) => command.write).map((c) => c.id));
  for (const sequence of SEQUENCES) {
    assert.ok(!written.has(sequence.command), `${sequence.command} writes`);
    assert.match(sequence.command, /^(go|kind)\./);
  }
});

// --- finding a command -----------------------------------------------------------------------------

test("normalizing drops case, accents and extra spaces", () => {
  assert.equal(normalize("  SAÚDE   Çá "), "saude ca");
  assert.equal(normalize("Ação"), "acao");
});

test("an empty query lists everything, grouped in the order of the groups", () => {
  const { commands } = build();
  const found = filterCommands(commands, "", groupNames("pt-BR"));
  assert.equal(found.length, commands.length);
  const order = found.map((command) => COMMAND_GROUPS.indexOf(command.group));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
});

test("a word finds the command whatever the accents and the case", () => {
  const { commands } = build();
  const names = groupNames("pt-BR");
  assert.equal(filterCommands(commands, "saude", names)[0].id, "go.health");
  assert.equal(filterCommands(commands, "SAÚDE", names)[0].id, "go.health");
  assert.equal(filterCommands(commands, "preferencias", names)[0].id, "go.preferences");
  assert.ok(filterCommands(commands, "tema escuro", names).some((c) => c.id === "theme.dark"));
});

test("every word of the query has to be in the command, and the best match comes first", () => {
  const { commands } = build();
  const names = groupNames("pt-BR");
  const pods = filterCommands(commands, "pods", names);
  assert.equal(pods[0].id, "kind.pods");
  assert.equal(pods[0].group, "resource");
  assert.deepEqual(filterCommands(commands, "pods zzzz", names), []);
  const found = filterCommands(commands, "recurso config", names).map((c) => c.id);
  assert.ok(found.includes("kind.configmaps"));
  assert.ok(!found.includes("kind.pods"));
  // The label beats the keywords: "tema" is in a label (theme) and in the keywords of nothing else.
  const theme = filterCommands(commands, "tema", names);
  assert.equal(theme[0].group, "theme");
});

test("the words of a command are searched in the language of the screen", () => {
  const english = build("en").commands;
  const names = groupNames("en");
  assert.equal(filterCommands(english, "settings", names)[0].id, "go.preferences");
  assert.equal(filterCommands(english, "health", names)[0].id, "go.health");
  const portuguese = build().commands;
  assert.equal(filterCommands(portuguese, "porta", groupNames("pt-BR"))[0].id, "go.port-forwards");
});

test("a word inside another word still finds it, after the ones that start with it", () => {
  const { commands } = build();
  const found = filterCommands(commands, "ods", groupNames("pt-BR")).map((c) => c.id);
  assert.ok(found.includes("kind.pods"));
  const inside = filterCommands(commands, "eployment", groupNames("pt-BR")).map((c) => c.id);
  assert.ok(inside.includes("kind.deployments"));
  // "pod" starts a word of Pods; in "recurso: pod" the label that starts with the word comes first.
  const start = filterCommands(commands, "recurso: pod", groupNames("pt-BR")).map((c) => c.id);
  assert.equal(start[0], "kind.pods");
});

test("a query that nothing matches finds nothing, and the cap is fixed", () => {
  const { commands } = build();
  assert.deepEqual(filterCommands(commands, "qqqqqqqq", groupNames("pt-BR")), []);
  assert.equal(MAX_RESULTS, 100);
  assert.ok(commands.length > 0);
});

test("a context name finds its commands", () => {
  const { commands } = build("pt-BR", { selectedContexts: ["a"] });
  const found = filterCommands(commands, "prod", groupNames("pt-BR")).map((c) => c.id);
  assert.deepEqual(found, ["ctx.only.b", "ctx.toggle.b"]);
});

// --- "G then a key" --------------------------------------------------------------------------------

const press = (
  init: Partial<Parameters<typeof eventCombo>[0]> & {
    key: string;
    target?: EventTarget | null;
    repeat?: boolean;
  },
) => ({
  code: "",
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  target: null as EventTarget | null,
  ...init,
});

test("the second key of a sequence must be one of the listed keys, with no modifier", () => {
  for (const sequence of SEQUENCES) {
    assert.match(sequence.key, /^([A-Z]|,)$/);
    assert.equal(eventCombo(press({ key: sequence.key.toLowerCase() })), sequence.key);
  }
});

test("a sequence completes with its second key and gives the command", () => {
  const start = beginSequence(1000);
  const step = stepSequence(start, press({ key: "h" }), 1500);
  assert.deepEqual(step, { state: null, command: "go.health", consumed: true });
  // Caps Lock or Shift pressed first: the same letter.
  assert.equal(
    stepSequence(start, press({ key: "H", shiftKey: false }), 1500).command,
    "go.health",
  );
  assert.equal(
    stepSequence(start, press({ key: ",", code: "Comma" }), 1500).command,
    "go.preferences",
  );
});

test("a modifier alone keeps waiting; a repeat of the key held down keeps waiting too", () => {
  const start = beginSequence(0);
  for (const key of ["Shift", "Control", "Alt", "Meta", "CapsLock"]) {
    const step = stepSequence(start, press({ key }), 100);
    assert.deepEqual(step, { state: start, command: null, consumed: false }, key);
  }
  assert.deepEqual(stepSequence(start, { ...press({ key: "h" }), repeat: true }, 100), {
    state: start,
    command: null,
    consumed: false,
  });
});

test("Esc cancels and is consumed; another key cancels and still does its own job", () => {
  const start = beginSequence(0);
  assert.deepEqual(stepSequence(start, press({ key: "Escape" }), 100), {
    state: null,
    command: null,
    consumed: true,
  });
  for (const key of ["x", "Tab", "Enter", "ArrowDown", "F5", "1"]) {
    assert.deepEqual(
      stepSequence(start, press({ key }), 100),
      { state: null, command: null, consumed: false },
      key,
    );
  }
});

test("a sequence key with Ctrl, Alt or Meta is not the second key", () => {
  const start = beginSequence(0);
  for (const modifier of ["ctrlKey", "altKey", "metaKey"] as const) {
    const step = stepSequence(start, press({ key: "l", [modifier]: true }), 100);
    assert.equal(step.command, null, modifier);
    assert.equal(step.consumed, false, modifier);
    assert.equal(step.state, null, modifier);
  }
});

test("the second key has two seconds; after that it is an ordinary key", () => {
  const start = beginSequence(10_000);
  assert.equal(sequenceOpen(start, 10_000 + SEQUENCE_WINDOW_MS), true);
  assert.equal(sequenceOpen(start, 10_000 + SEQUENCE_WINDOW_MS + 1), false);
  assert.equal(sequenceOpen(null, 0), false);
  const late = stepSequence(start, press({ key: "h" }), 10_000 + SEQUENCE_WINDOW_MS + 1);
  assert.deepEqual(late, { state: null, command: null, consumed: false });
  assert.equal(SEQUENCE_WINDOW_MS, 2000);
});

test("nothing waiting means nothing happens", () => {
  assert.deepEqual(stepSequence(null, press({ key: "h" }), 0), {
    state: null,
    command: null,
    consumed: false,
  });
});

test("typing in a field or in a terminal cancels the sequence and leaves the key alone", () => {
  const start = beginSequence(0);
  for (const target of [new FakeElement("INPUT"), new FakeElement("TEXTAREA")]) {
    const step = stepSequence(start, press({ key: "h", target: target as never }), 100);
    assert.deepEqual(step, { state: null, command: null, consumed: false }, target.tagName);
  }
  const terminal = new FakeElement("DIV", true);
  assert.deepEqual(stepSequence(start, press({ key: "h", target: terminal as never }), 100), {
    state: null,
    command: null,
    consumed: false,
  });
  // A button is not a text field: the sequence works from a focused button.
  const button = new FakeElement("BUTTON");
  assert.equal(
    stepSequence(start, press({ key: "h", target: button as never }), 100).command,
    "go.health",
  );
});

// --- the first key is a shortcut that can be moved ----------------------------------------------------

test("the first key is the letter G, and the only action that may be a letter alone", () => {
  const prefix = SHORTCUT_ACTIONS.find((action) => action.id === SEQUENCE_PREFIX_ACTION);
  assert.equal(prefix?.default, "G");
  assert.equal(SEQUENCE_PREFIX_ACTION, "go-prefix");
  assert.equal(comboProblem("G", SEQUENCE_PREFIX_ACTION, {}), null);
  assert.deepEqual(comboProblem("G", "refresh", {}), { kind: "needs-modifier" });
  assert.deepEqual(comboProblem("Shift+G", "open-palette", {}), { kind: "needs-modifier" });
  // It can be moved to a combination with Ctrl, Alt or Meta (WCAG 2.1.4), or to another letter.
  assert.equal(comboProblem("Alt+G", SEQUENCE_PREFIX_ACTION, {}), null);
  assert.equal(comboProblem("Ctrl+Alt+G", SEQUENCE_PREFIX_ACTION, {}), null);
  // Nobody else may take its keys, and it may not take the keys of another action.
  assert.deepEqual(comboProblem("Alt+G", "refresh", { [SEQUENCE_PREFIX_ACTION]: "Alt+G" }), {
    kind: "conflict",
    with: SEQUENCE_PREFIX_ACTION,
  });
  assert.deepEqual(comboProblem("F5", SEQUENCE_PREFIX_ACTION, { refresh: "F5" }), {
    kind: "conflict",
    with: "refresh",
  });
  assert.deepEqual(comboProblem("Ctrl+W", SEQUENCE_PREFIX_ACTION, {}), { kind: "reserved" });
});

test("a stored move of the first key is used; a bad one falls back to G", () => {
  assert.equal(resolveShortcuts({ "go-prefix": "Alt+G" }).combos["go-prefix"], "Alt+G");
  assert.equal(resolveShortcuts({ "go-prefix": "Alt+G" }).ignored.length, 0);
  assert.equal(resolveShortcuts({ "go-prefix": "Ctrl+W" }).combos["go-prefix"], "G");
  const clash = resolveShortcuts({ "go-prefix": "F5" });
  assert.equal(clash.combos["go-prefix"], "G");
  assert.equal(clash.combos.refresh, "F5");
  assert.equal(clash.ignored.length, 1);
});

test("the first key starts a sequence outside fields, and not inside a text field", () => {
  const { combos } = resolveShortcuts({});
  const g = press({ key: "g", code: "KeyG" });
  assert.equal(actionFor(g, combos), SEQUENCE_PREFIX_ACTION);
  // With the key moved, the letter alone is just a letter again.
  const moved = resolveShortcuts({ "go-prefix": "Alt+G" }).combos;
  assert.equal(actionFor(g, moved), null);
  assert.equal(
    actionFor(press({ key: "g", code: "KeyG", altKey: true }), moved),
    SEQUENCE_PREFIX_ACTION,
  );
  // The palette and the help have keys of their own that work with the defaults.
  assert.equal(
    actionFor(press({ key: "P", code: "KeyP", ctrlKey: true, shiftKey: true }), combos),
    "open-palette",
  );
  assert.equal(actionFor(press({ key: "F1", code: "F1" }), combos), "open-shortcuts");
});

// --- the promises ------------------------------------------------------------------------------------

function sources(dir: string): string[] {
  return readdirSync(dir).map((name) => `${dir}/${name}`);
}

test("the palette, the help, the hint and the rules never call the backend or the network", () => {
  const files = [
    "src/lib/command-catalog.ts",
    "src/lib/key-sequences.ts",
    "src/components/CommandPalette.tsx",
    "src/components/ShortcutsHelp.tsx",
    "src/components/SequenceHint.tsx",
  ];
  for (const file of files) {
    const text = read(file);
    assert.doesNotMatch(
      text,
      /invokeCommand|@tauri-apps|\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|\bipc\b/,
      file,
    );
    assert.doesNotMatch(text, /https?:\/\//, file);
  }
  assert.ok(sources("src/components").includes("src/components/CommandPalette.tsx"));
});

test("the catalog can only call what the screen hands it, and none of it is a write call", () => {
  // The environment of the catalog is the whole of what a command can reach.
  const text = read("src/lib/command-catalog.ts");
  const env = text.slice(text.indexOf("export type CatalogEnv"), text.indexOf("const groupName"));
  const calls = [...env.matchAll(/^\s{4}(\w+): \(/gm)].map((match) => match[1]).sort();
  assert.deepEqual(calls, [
    "closeTab",
    "content",
    "contexts",
    "diagnostics",
    "health",
    "kubectl",
    "list",
    "newResource",
    "nextTab",
    "portForwards",
    "preferences",
    "previousTab",
    "refresh",
    "search",
    "shortcuts",
    "sidebar",
    "tab",
    "terminal",
    "toggleSplit",
  ]);
  // None of the names is a delete, apply, scale, restart, rollback, exec or forward start.
  assert.doesNotMatch(
    calls.join(" "),
    /delete|apply|scale|restart|rollback|exec|create|patch|edit/i,
  );
});

test("the group, the sequence and the help words exist in both languages", () => {
  for (const language of ["pt-BR", "en"] as const) {
    const catalog = catalogOf(language);
    for (const group of COMMAND_GROUPS) {
      assert.ok(`palette.group.${group}` in catalog, `${group} (${language})`);
    }
    for (const key of [
      "palette.title",
      "palette.input",
      "palette.list",
      "palette.empty",
      "palette.count",
      "palette.hint",
      "palette.writeTag",
      "palette.writeNote",
      "help.title",
      "help.sequencesNote",
      "help.writeNote",
      "sequence.waiting",
      "shortcut.open-palette",
      "shortcut.open-shortcuts",
      "shortcut.go-prefix",
    ]) {
      assert.ok(key in catalog, `${key} (${language})`);
    }
  }
});
