// Run with: node --test "tests/*.test.ts"
// No text a person reads is written in a component. The sources are read and every
// Portuguese-looking string must be a catalog key or a sentence the catalog knows; the
// text between JSX tags may not be Portuguese at all.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isKnownBackendText } from "../src/lib/backend-messages.ts";
import { catalogOf } from "../src/lib/i18n.ts";
import { sourceFiles, textsOf } from "./support/source-text.ts";

const catalogKeys = new Set(Object.keys(catalogOf("pt-BR")));

/** Letters only Portuguese uses, and the function words that give a Portuguese sentence away. */
const PORTUGUESE =
  /[áàâãéêíóôõúçÁÉÍÓÚÇ]|\b(não|nenhum|nenhuma|para|com|sem|uma|dos|das|nos|nas|pelo|pela|este|esta|esse|essa|você|mais|como|foi|são|está|deve|pode|erro|ainda|aguardando|carregando|cancelar|remover|fechar|abrir|salvar|aplicar|excluir|atualizar|voltar)\b/i;

/**
 * Strings that look Portuguese and are not sentences to show: identifiers the code compares with
 * (the resource groups of the list, which are also catalog suffixes), the name of the language, an
 * id built for a row without a UID, and the two words of the Portuguese branch of a formatter
 * whose English branch sits next to it (the relative age "há 12 s" / "12 s ago" and the batch
 * phrase "excluir 3" / "delete 3"; tests/i18n.test.ts and tests/lib-sentences.test.ts read both).
 */
const IDENTIFIERS = new Set([
  "sem-uid",
  "há {} {}",
  "excluir",
  "Rede",
  "Configuração",
  "Armazenamento",
  "Disponibilidade",
  "Extensões",
  "Português (Brasil)",
]);

test("no string in the sources is a Portuguese sentence the catalog does not know", () => {
  const found: string[] = [];
  for (const file of sourceFiles()) {
    for (const item of textsOf(file)) {
      if (item.kind !== "string") continue;
      const text = item.text.trim();
      if (!PORTUGUESE.test(text)) continue;
      if (catalogKeys.has(text) || IDENTIFIERS.has(text)) continue;
      if (isKnownBackendText(text)) continue;
      found.push(`${file}:${item.line} ${JSON.stringify(text.slice(0, 100))}`);
    }
  }
  assert.deepEqual(found, [], "move these into src/lib/messages (as keys, or as fe.* sentences)");
});

test("no text between JSX tags is Portuguese", () => {
  const found: string[] = [];
  for (const file of sourceFiles()) {
    if (!file.endsWith(".tsx")) continue;
    for (const item of textsOf(file)) {
      if (item.kind === "jsx" && PORTUGUESE.test(item.text)) {
        found.push(`${file} ${JSON.stringify(item.text.slice(0, 100))}`);
      }
    }
  }
  assert.deepEqual(found, [], "text in JSX must come from the catalog");
});

test("the guard sees what it should: it finds Portuguese in a sample, and ignores comments", async () => {
  const { sourceTexts } = await import("./support/source-text.ts");
  const sample = [
    "// um comentário em português não conta",
    'const a = "Texto sem acento mas com ação";',
    "const b = `Olá ${nome} não`;",
    "const r = /não/.test(x);",
    "const jsx = <p>Nenhum item para mostrar</p>;",
  ].join("\n");
  const texts = sourceTexts(sample, "sample.tsx", true);
  const strings = texts.filter((item) => item.kind === "string").map((item) => item.text);
  assert.ok(strings.some((text) => PORTUGUESE.test(text) && text.includes("ação")));
  assert.ok(strings.some((text) => text.includes("Olá")));
  assert.ok(!texts.some((item) => item.text.includes("comentário")));
  assert.ok(!texts.some((item) => item.text === "não"));
  assert.ok(texts.some((item) => item.kind === "jsx" && item.text.includes("Nenhum item")));
});

test("every fe.* sentence still has its fixed words in the code that builds it", () => {
  const sources = sourceFiles()
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
  const stale: string[] = [];
  const pt = catalogOf("pt-BR");
  for (const key of Object.keys(pt)) {
    if (!key.startsWith("fe.")) continue;
    const message = pt[key as keyof typeof pt];
    const forms = typeof message === "string" ? [message] : [message.one, message.other];
    for (const form of forms) {
      for (const part of form.split(/\{[a-zA-Z][a-zA-Z0-9]*\}/)) {
        const fixed = part.trim();
        if (fixed.length >= 4 && !sources.includes(fixed)) stale.push(`${key}: ${fixed}`);
      }
    }
  }
  assert.deepEqual(stale, [], "fe.* sentences whose words are no longer in the sources");
});
