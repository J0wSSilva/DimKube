// Run with: node --test "tests/*.test.ts"
// The backend writes fixed Portuguese sentences; the screen shows them in the
// language chosen. These tests hold the catalog to the Rust source in both directions.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  findBackendMessage,
  isKnownBackendText,
  matchTemplate,
  MAX_BACKEND_TEXT,
  translateBackend,
} from "../src/lib/backend-messages.ts";
import { catalogOf, placeholders } from "../src/lib/i18n.ts";
import type { Message } from "../src/lib/i18n.ts";
import { looksLikeMessage, productionLiterals, shape } from "./support/rust-literals.ts";

const pt = catalogOf("pt-BR");
const en = catalogOf("en");
const keys = Object.keys(pt).filter((key) => key.startsWith("be."));
const text = (message: Message) => (typeof message === "string" ? message : message.other);
const fill = (template: string) => template.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, "‹$1›");

test("every backend sentence is a plain text with the same slots in both languages", () => {
  assert.ok(keys.length >= 580, `only ${keys.length} backend sentences`);
  for (const key of keys) {
    const k = key as keyof typeof pt;
    assert.equal(typeof pt[k], "string", `${key} is not a plain text`);
    assert.equal(typeof en[k], "string", `${key} is not a plain text in English`);
    assert.deepEqual(placeholders(pt[k]).sort(), placeholders(en[k]).sort(), `slots of ${key}`);
    assert.match(key, /^be\.[a-zA-Z0-9]+\.[a-zA-Z0-9]+$/, `${key} is not a be.<module>.<name> key`);
  }
  const portuguese = keys.map((key) => text(pt[key as keyof typeof pt]));
  assert.equal(new Set(portuguese).size, portuguese.length, "two keys for the same sentence");
});

test("every sentence in the catalog is still in the Rust source (nothing left behind)", () => {
  const shapes = new Set(productionLiterals().map((literal) => shape(literal.text)));
  const stale = keys.filter((key) => !shapes.has(shape(text(pt[key as keyof typeof pt]))));
  assert.deepEqual(stale, [], "catalog sentences that no Rust literal has: edit the catalog");
});

test("every Portuguese sentence the Rust code can send is in the catalog (nothing new is missing)", () => {
  const known = new Set(keys.map((key) => shape(text(pt[key as keyof typeof pt]))));
  const missing = productionLiterals()
    .filter((literal) => looksLikeMessage(literal.text))
    .filter((literal) => !known.has(shape(literal.text)))
    .map((literal) => `${literal.file}:${literal.line} ${JSON.stringify(literal.text)}`);
  assert.deepEqual(missing, [], "add these to src/lib/messages/backend-pt-BR.ts and backend-en.ts");
});

test("each sentence is found as itself, with the values of its slots", () => {
  for (const key of keys) {
    const source = text(pt[key as keyof typeof pt]);
    const probe = fill(source);
    const found = findBackendMessage(probe);
    assert.ok(found, `${key} is not found`);
    assert.equal(found.key, key, `${key} was taken for ${found.key}`);
    const names = placeholders(source);
    assert.equal(found.values.length, names.length, `values of ${key}`);
  }
});

test("a sentence read in English has no slot left and no Portuguese giveaway", () => {
  const giveaways = /\b(não|nenhum|nenhuma|você|nada foi|foi possível)\b|[ãõçáéíóú]/i;
  for (const key of keys) {
    const source = text(pt[key as keyof typeof pt]);
    const shown = translateBackend(fill(source), "en");
    assert.doesNotMatch(shown, /\{[a-zA-Z]+\}/, `${key} left a slot open`);
    assert.doesNotMatch(shown, giveaways, `${key}: ${shown}`);
    assert.notEqual(shown, fill(source), `${key} was not translated`);
  }
});

test("Portuguese is shown as the backend wrote it", () => {
  const sentence = "Sem permissão para alterar este recurso (HTTP 403). Nada foi gravado.";
  assert.equal(translateBackend(sentence, "pt-BR"), sentence);
  assert.equal(translateBackend("", "en"), "");
});

test("sentences the way the backend really builds them read in English", () => {
  const cases: Array<[string, string]> = [
    [
      "Sem permissão para alterar este recurso (HTTP 403). Nada foi gravado.",
      "No permission to change this resource (HTTP 403). Nothing was written.",
    ],
    ["Sem permissão para listar pods em dev-cluster", "No permission to list pods in dev-cluster"],
    ["O Pod não está em execução (fase Pending).", "The Pod is not running (phase Pending)."],
    [
      "O container de inicialização não está em execução (terminated: 1). Um container de inicialização só aceita terminal enquanto roda.",
      "The init container is not running (terminated: 1). An init container only accepts a terminal while it runs.",
    ],
    [
      "O container não está em execução (aguardando: ContainerCreating).",
      "The container is not running (waiting: ContainerCreating).",
    ],
    [
      "Reversão pedida para a revisão 3: o template do Pod foi restaurado. Acompanhe o rollout; réplicas, ConfigMaps, Secrets e dados não foram desfeitos.",
      "Rollback requested to revision 3: the Pod template was restored. Follow the rollout; replicas, ConfigMaps, Secrets and data were not undone.",
    ],
    [
      "O servidor aceitou o YAML (dry-run). Nada foi gravado.",
      "The server accepted the YAML (dry-run). Nothing was written.",
    ],
    ["A condição Ready do node está False.", "The Ready condition of the node is False."],
    [
      "O container web está aguardando: CrashLoopBackOff.",
      "The container web is waiting: CrashLoopBackOff.",
    ],
    [
      "O container efêmero dbg terminou com código de saída 137.",
      "The ephemeral container dbg finished with exit code 137.",
    ],
    [
      "Parâmetro inválido: use ${nome} com letras minúsculas, números e _ (até 32), começando por letra.",
      "Invalid parameter: use ${nome} with lowercase letters, numbers and _ (up to 32), starting with a letter.",
    ],
    [
      "O plugin de autenticação falhou. Faça login na ferramenta do provedor fora do DimKube e use Renovar autenticação para tentar novamente.",
      "The authentication plugin failed. Sign in with the provider's tool outside DimKube and use Renew authentication to try again.",
    ],
  ];
  for (const [portuguese, english] of cases) {
    assert.equal(translateBackend(portuguese, "en"), english);
  }
});

test("a text that is not a known sentence is shown as received, never half translated", () => {
  const unknown = "O servidor disse algo que ninguém previu.";
  assert.equal(translateBackend(unknown, "en"), unknown);
  assert.equal(isKnownBackendText(unknown), false);
  // One known sentence next to an unknown one: all or nothing.
  const mixed = "Execução cancelada. Algo que ninguém previu.";
  assert.equal(translateBackend(mixed, "en"), mixed);
  assert.equal(
    translateBackend("Execução cancelada. Nada foi gravado.", "en"),
    "Run canceled. Nothing was written.",
  );
});

test("the values that fill a slot are shown as received and are never read as a template", () => {
  const hostile = "Sem permissão para listar {p1} em {context}";
  assert.equal(translateBackend(hostile, "en"), "No permission to list {p1} in {context}");
  const named = translateBackend("Sem permissão para listar $&$1 em <b>x</b>", "en");
  assert.equal(named, "No permission to list $&$1 in <b>x</b>");
  // A value with the words of another sentence is not turned into it unless it is that sentence.
  assert.equal(
    translateBackend("Sem permissão para listar Execução cancelada. em Nada foi gravado.", "en"),
    "No permission to list Run canceled. in Nothing was written.",
  );
});

test("matching is linear: a huge or adversarial text is cheap, and past the limit it is left alone", () => {
  const long = "Sem permissão para listar " + "a ".repeat(1900) + "em " + "b ".repeat(100);
  const started = Date.now();
  for (let i = 0; i < 50; i++) translateBackend(long + i, "en");
  assert.ok(Date.now() - started < 2000, "translation took too long");
  const over = "Execução cancelada. ".repeat(Math.ceil(MAX_BACKEND_TEXT / 20) + 1);
  assert.ok(over.length > MAX_BACKEND_TEXT);
  assert.equal(translateBackend(over, "en"), over);
  const dots = ". ".repeat(2000);
  assert.equal(translateBackend(dots, "en"), dots);
});

test("matchTemplate takes the shortest value that lets the rest fit", () => {
  const template = { key: "t", parts: ["a ", " b ", " c"], names: ["x", "y"], fixed: 7 };
  assert.deepEqual(matchTemplate(template, "a 1 b 2 b 3 c"), ["1", "2 b 3"]);
  assert.deepEqual(
    matchTemplate(template, "a  b  c"),
    ["", ""],
    "a part the backend leaves empty is a value",
  );
  assert.equal(matchTemplate(template, "a 1 b 2"), null);
  assert.deepEqual(matchTemplate({ key: "k", parts: ["fixed"], names: [], fixed: 5 }, "fixed"), []);
});

test("a list the backend builds by joining known words is read part by part, never half translated", () => {
  const cases: Array<[string, string]> = [
    ["v1 (não servida, armazenada)", "v1 (not served, stored)"],
    ["v1 (servida), v2 (obsoleta)", "v1 (served), v2 (deprecated)"],
    [
      "Pods: todos no namespace; Regras Ingress: 0; Regras Egress: 1",
      "Pods: all in the namespace; Ingress rules: 0; Egress rules: 1",
    ],
    [
      "Grupo: example.com; kind: Widget; escopo: Namespaced; versões: v1 (não servida, armazenada)",
      "Group: example.com; kind: Widget; scope: Namespaced; versions: v1 (not served, stored)",
    ],
  ];
  for (const [portuguese, english] of cases) {
    assert.equal(translateBackend(portuguese, "en"), english);
  }
  // One part that is Portuguese and unknown: the whole list stays as the backend wrote it.
  const mixed = "v1 (servida), v2 (coisa que ninguém previu)";
  assert.equal(translateBackend(mixed, "en"), mixed);
});

test("the label and value pairs of a detail line read part by part", () => {
  assert.equal(
    translateBackend(
      "Agenda: */5 * * * *; Fuso: UTC; Concorrência: Forbid; Último agendamento: 2026-01-01T00:00:00Z; Jobs ativos: 2",
      "en",
    ),
    "Schedule: */5 * * * *; Time zone: UTC; Concurrency: Forbid; Last schedule: 2026-01-01T00:00:00Z; Active Jobs: 2",
  );
  assert.equal(
    translateBackend(
      "Agendamento: bloqueado (cordon); Capacidade cpu: 4; Allocatable cpu: 3",
      "en",
    ),
    "Scheduling: blocked (cordon); Capacity cpu: 4; Allocatable cpu: 3",
  );
});
