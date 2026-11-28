// Run with: node --test "tests/*.test.ts"
import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogOf, createTranslate, htmlLang, LANGUAGES, placeholders } from "../src/lib/i18n.ts";
import type { Message } from "../src/lib/i18n.ts";
import { formatAge, formatSeconds } from "../src/lib/age.ts";
import { timeoutLabel } from "../src/lib/labels.ts";

const pt = catalogOf("pt-BR");
const en = catalogOf("en");
const keys = Object.keys(pt);

const forms = (message: Message) =>
  typeof message === "string" ? [message] : [message.one, message.other];

// Texts that are the same in both languages on purpose: a name, a technical word, a symbol.
const SAME_IN_BOTH = new Set([
  "protect.mode.normal",
  "protect.minutes",
  "prefs.nav.aliases",
  "rd.tabLogs",
  // The names of the log levels that both languages write the same, and the count format.
  "lp.levelCount",
  "lp.level.fatal",
  "lp.level.info",
  "lp.level.debug",
  "lp.level.trace",
  "lp.tag.fatal",
  "lp.tag.info",
  "lp.tag.debug",
  "lp.tag.trace",
  "rd.tabYaml",
  "rd.cardLabels",
  "sidebar.ping",
  "workspace.fileName",
  "tabs.terminal",
  "tabs.portForwards",
  "tabs.cluster",
  "nav.group.clusters",
  "menu.namespace",
  "group.Workloads",
  "group.Cluster",
  "group.RBAC",
  "column.namespace",
  "health.col.namespace",
  "column.status",
  "column.ready",
  "column.restarts",
  "list.filterStatus",
  "language.pt-BR",
  "language.en",
  "diag.noValue",
  "diag.env.kubectl",
  "diag.status.ok",
  "diag.step.proxy",
  "exec.container",
  "tp.title",
  "tp.shell",
  "tp.terminalOf",
  "rd.namespace",
  "rd.sReady",
  "rd.sSubjects",
  "rd.sStatus",
  "rd.cluster",
  "mp.roleContainer",
  "mp.roleInit",
  "mp.container",
  "mp.request",
  "mp.limit",
  "lp.title",
  "lp.roleContainer",
  "lp.roleInit",
  "kc.commandHint",
  "pe.mergeLabel",
  "pe.strategicLabel",
  "pf.title",
  "pf.choicePod",
  "fe.col.namespace",
  "fe.col.ready",
  "fe.col.restarts",
  "fe.col.status",
  "fe.col.subjects",
  "group.Helm",
]);

test("both languages have exactly the same keys", () => {
  assert.deepEqual(Object.keys(en).sort(), [...keys].sort());
  assert.deepEqual([...LANGUAGES], ["pt-BR", "en"]);
});

test("every text has the same {placeholders} in both languages", () => {
  for (const key of keys) {
    const k = key as keyof typeof pt;
    assert.deepEqual(
      placeholders(pt[k]).sort(),
      placeholders(en[k]).sort(),
      `placeholders of ${key}`,
    );
  }
});

test("a text with a count has both forms in both languages, and only those texts do", () => {
  for (const key of keys) {
    const k = key as keyof typeof pt;
    assert.equal(typeof pt[k] === "string", typeof en[k] === "string", `shape of ${key}`);
    if (typeof pt[k] !== "string") {
      for (const language of [pt, en]) {
        const message = language[k] as { one: string; other: string };
        assert.deepEqual(Object.keys(message).sort(), ["one", "other"]);
        assert.ok(message.one.includes("{count}"), `${key} one has {count}`);
        assert.ok(message.other.includes("{count}"), `${key} other has {count}`);
      }
    }
  }
});

test("no text is empty, padded, multi-line or carries control or direction characters", () => {
  for (const [name, catalog] of [
    ["pt-BR", pt],
    ["en", en],
  ] as const) {
    for (const key of keys) {
      for (const form of forms(catalog[key as keyof typeof catalog] as Message)) {
        assert.ok(form.length > 0, `${name} ${key} is empty`);
        assert.equal(form, form.trim(), `${name} ${key} has padding`);
        assert.doesNotMatch(
          form,
          /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/,
          `${name} ${key} has a control or direction character`,
        );
        assert.doesNotMatch(form, /\{\s|\s\}|\{\}/, `${name} ${key} has a broken placeholder`);
      }
    }
  }
});

test("the English texts are translated, not copied from the Portuguese", () => {
  for (const key of keys) {
    if (SAME_IN_BOTH.has(key)) continue;
    const k = key as keyof typeof pt;
    assert.notDeepEqual(en[k], pt[k], `${key} was left in Portuguese`);
  }
  // The allow-list stays honest: everything on it really is the same.
  for (const key of SAME_IN_BOTH) {
    const k = key as keyof typeof pt;
    assert.deepEqual(en[k], pt[k], `${key} is on the allow-list but differs`);
  }
});

test("the English texts have no Portuguese words that give the copy away", () => {
  const giveaways =
    /\b(não|nenhum|nenhuma|você|com o|para o|para a|alteraç|ação|aplicad|janela)\b|[ãõçáéíóú]/i;
  const exceptions = new Set([
    "language.pt-BR",
    "group.Rede",
    "group.Configuração",
    "group.Armazenamento",
    "group.Disponibilidade",
    "group.Extensões",
  ]);
  for (const key of keys) {
    if (exceptions.has(key)) continue;
    for (const form of forms(en[key as keyof typeof en])) {
      assert.doesNotMatch(form, giveaways, `${key}: ${form}`);
    }
  }
});

test("translating fills the placeholders and picks the form by count", () => {
  const t = createTranslate("pt-BR");
  assert.equal(t("status.connected", { connected: 1, total: 3 }), "1 de 3 conectados");
  assert.equal(t("status.versionUnknown", { count: 0 }), "Versão desconhecida em 0 contextos");
  assert.equal(t("status.versionUnknown", { count: 1 }), "Versão desconhecida em 1 contexto");
  assert.equal(t("status.versionUnknown", { count: 2 }), "Versão desconhecida em 2 contextos");
  const english = createTranslate("en");
  assert.equal(english("status.versionUnknown", { count: 1 }), "Version unknown in 1 context");
  assert.equal(english("status.versionUnknown", { count: 5 }), "Version unknown in 5 contexts");
  assert.equal(english("status.connected", { connected: 2, total: 2 }), "2 of 2 connected");
});

test("a missing value stays visible, an unknown key shows itself, and values are not re-read", () => {
  const t = createTranslate("en");
  assert.equal(t("status.connected", { connected: 1 }), "1 of {total} connected");
  assert.equal(t("status.connected"), "{connected} of {total} connected");
  // @ts-expect-error a key built at run time that the catalog does not have
  assert.equal(t("no.such.key"), "no.such.key");
  // A value that looks like a placeholder is text, not a second round of filling.
  assert.equal(t("tabs.close", { label: "{label} {x}" }), "Close {label} {x}");
  assert.equal(t("tabs.close", { label: "a$&b" }), "Close a$&b");
});

test("every key used by the source exists (and no key the source never uses is left)", async () => {
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name) && !path.includes("messages")) files.push(path);
    }
  };
  walk("src");
  const source = files.map((file) => readFileSync(file, "utf8")).join("\n");
  const used = new Set<string>();
  for (const match of source.matchAll(/\bt\(\s*"([a-zA-Z][\w.-]*)"/g)) used.add(match[1]);
  for (const match of source.matchAll(/["'`]([a-z]+\.[A-Za-zÀ-ú][\w.-]*)["'`]/g)) {
    if (keys.includes(match[1])) used.add(match[1]);
  }
  for (const key of used) assert.ok(keys.includes(key), `${key} is used but not in the catalog`);
  // Keys built from a prefix at run time (`theme.${value}`, `shortcut.${id}`, …).
  const prefixes = [
    "theme.",
    // The name of a density is picked by its id; tests/typography.test.ts proves each one has
    // a name in both languages.
    "density.",
    // The start screens are named by their id, and the health sentences by the id of the rule and of the
    // hypothesis; tests/health.test.ts proves each one has a sentence in both languages.
    "startScreen.",
    "health.rule.",
    "health.hyp.",
    "health.state.",
    "shortcut.",
    // The palette names its groups by their id, and its commands carry words that find them;
    // tests/command-palette.test.ts proves each group and each command has them in both languages.
    "palette.group.",
    "column.",
    "group.",
    "workspace.section.",
    "workspace.option.",
    "conn.color.",
    // The status bar and the rail pick the sentence of a context's state by its name.
    "status.ctx.",
    "shortcuts.problem.",
    "language.",
    // The reason a name filter was not applied is picked by the code of the issue;
    // tests/list-filter.test.ts proves every code has a sentence in both languages.
    "filter.issue.",
    // The level of a log line is named by its key, in the label of the filter and in the tag of the
    // row; tests/log-view.test.ts and the log tests prove each one is shown.
    "lp.level.",
    "lp.tag.",
    // The diagnostics pick their sentences by code; tests/diagnostics-contract.test.ts proves that
    // every code has exactly one sentence (and every problem one piece of advice) in both languages.
    "diag.code.",
    "diag.fix.",
    "diag.status.",
    "diag.step.",
    "diag.env.",
    "diag.scope.",
    "diag.deps.verdict.",
    "diag.conn.verdict.",
    "diag.conn.via.",
    // The backend sentences are found by their text (src/lib/backend-messages.ts), not by key.
    "be.",
    // The sentences of src/lib that the screen shows through `tb` (src/lib/backend-messages.ts).
    "fe.",
  ];
  const unused = keys.filter(
    (key) => !used.has(key) && !prefixes.some((prefix) => key.startsWith(prefix)),
  );
  assert.deepEqual(unused, [], "keys the source never uses");
});

test("the page language tag follows the language", () => {
  assert.equal(htmlLang("pt-BR"), "pt-BR");
  assert.equal(htmlLang("en"), "en");
});

test("ages and the timeout read in both languages", () => {
  assert.equal(formatSeconds(12), "há 12 s");
  assert.equal(formatSeconds(12, "en"), "12 s ago");
  assert.equal(formatSeconds(125, "en"), "2 min ago");
  assert.equal(formatSeconds(7300, "en"), "2 h ago");
  assert.equal(formatSeconds(200000, "en"), "2 d ago");
  assert.equal(formatSeconds(-5, "en"), "0 s ago");
  assert.equal(formatAge("garbage", 0, "en"), "—");
  assert.equal(formatAge(null, 0, "en"), "—");
  assert.equal(formatAge(0, 12_000, "en"), "12 s ago");
  assert.equal(timeoutLabel(30, "en"), "Timeout 30 s per context");
  assert.equal(timeoutLabel(null, "en"), "Timeout — per context");
  assert.equal(timeoutLabel(30), "Timeout 30 s por contexto");
});
