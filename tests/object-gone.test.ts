// Run with: node --test "tests/*.test.ts"
// A detail tab whose object is gone. The rules that decide it are plain functions
// and fixed backend sentences; the screen is exercised in tests/coverage/object-gone.test.tsx.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { catalogOf, placeholders } from "../src/lib/i18n.ts";
import { goneBlock, goneFromError, type Gone } from "../src/lib/object-gone.ts";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

/** The sentences the Rust code really sends: read from the source, so a change there fails here. */
const rust = {
  notFound: /404 => "([^"]+)"\.to_string\(\)/.exec(read("src-tauri/src/lib.rs"))?.[1],
  replaced: /const REPLACED: &str = "([^"]+)";/.exec(read("src-tauri/src/resource_detail.rs"))?.[1],
  crd: /"(O CRD \{name\} não existe neste cluster[^"]+)"/.exec(
    read("src-tauri/src/custom_resources.rs"),
  )?.[1],
};

test("the three sentences are found in the Rust source", () => {
  assert.match(rust.notFound ?? "", /HTTP 404/);
  assert.match(rust.replaced ?? "", /recriado/);
  assert.match(rust.crd ?? "", /\{name\}/);
});

test("a 404 on the object, or its CRD gone, is a removal; the identity mismatch is a replacement", () => {
  assert.equal(goneFromError(rust.notFound), "removed");
  assert.equal(goneFromError(rust.crd!.replace("{name}", "widgets.example.com")), "removed");
  assert.equal(goneFromError(rust.replaced), "replaced");
  // Surrounding blanks do not matter.
  assert.equal(goneFromError(`  ${rust.notFound}\n`), "removed");
});

test("any other failure says nothing about the object", () => {
  for (const failure of [
    "Acesso negado pelo cluster (HTTP 403).",
    "Autenticação recusada pelo cluster (HTTP 401). Confira suas credenciais ou o login do provedor e use Renovar autenticação.",
    "Tempo limite de 15 s excedido.",
    "Falha de rede ao conectar ao cluster. Confira endereço, DNS, VPN e proxy.",
    "O cluster retornou um erro (HTTP 500).",
    "Referência de recurso inválida.",
    // The discovery 404 (no such kind served) is about the type, not about this object.
    "O recurso solicitado não foi encontrado na API do cluster.",
    // A look-alike with more text, or in another language, is not the fixed sentence.
    `${rust.notFound} Mais um texto.`,
    "The requested resource was not found in the cluster API (HTTP 404).",
    "",
    "x".repeat(10_000),
  ]) {
    assert.equal(goneFromError(failure), null, failure.slice(0, 60));
  }
  for (const failure of [undefined, null, 404, {}, new Error(rust.notFound), [rust.notFound]]) {
    assert.equal(goneFromError(failure), null);
  }
});

test("the block names the object and the way it is gone, and there is none while it is here", () => {
  assert.equal(goneBlock(null, "web"), null);
  const removed: Gone = { state: "removed", at: 1, how: "watch" };
  const replaced: Gone = { state: "replaced", at: 2, how: "reload" };
  assert.deepEqual(goneBlock(removed, "web"), { mode: "removed", name: "web" });
  assert.deepEqual(goneBlock(replaced, "web"), { mode: "replaced", name: "web" });
});

test("every notice and reason exists in both languages, says when, which object and what is off", () => {
  for (const language of ["pt-BR", "en"] as const) {
    const catalog = catalogOf(language);
    for (const key of [
      "rd.removed",
      "rd.removedReload",
      "rd.replaced",
      "rd.replacedReload",
    ] as const) {
      const message = catalog[key] as string;
      assert.deepEqual(placeholders(message).sort(), ["time", "uid"], `${language} ${key}`);
    }
    for (const key of ["guard.removed", "guard.replaced"] as const) {
      assert.deepEqual(placeholders(catalog[key] as string), ["name"], `${language} ${key}`);
    }
    // A replacement says it is another object and that nothing is applied to it.
    for (const key of ["rd.replaced", "rd.replacedReload"] as const) {
      assert.match(
        catalog[key] as string,
        language === "en" ? /another object/ : /outro objeto/,
        `${language} ${key}`,
      );
    }
    // The removal says the data is the last seen, the tab stays, and the writes are off.
    for (const key of ["rd.removed", "rd.removedReload"] as const) {
      assert.match(
        catalog[key] as string,
        language === "en"
          ? /last seen.*stays open.*write actions are off/s
          : /últimos vistos.*continua aberta.*escrita estão desligadas/s,
        `${language} ${key}`,
      );
    }
  }
});

test("the detail tab uses the blocked-aware parts: a provider around it, the YAML openers as write buttons", () => {
  const source = read("src/components/ResourceDetail.tsx");
  assert.match(source, /<ObjectGoneProvider connectionId=\{ref\.connectionId\} block=\{block\}>/);
  assert.match(source, /goneFromError\(failure\)/);
  assert.match(source, /lastSeen\.current/);
  // Neither opener of an editor may be a plain button: both are write buttons with the reason.
  for (const label of ["rd.editYaml", "rd.patch"]) {
    // The button element holds an arrow function (a ">"), so the match is on the whole element.
    const opener = new RegExp(
      String.raw`<WriteButton\b(?:(?!</WriteButton>)[\s\S])*?\{t\("${label}"\)\}\s*</WriteButton>`,
    );
    assert.match(source, opener, label);
  }
  assert.doesNotMatch(source, /<button[^>]*onClick=\{\(\) => set(Editing|Patching)\(true\)\}/);
});

test("the stream never closes or erases the tab by itself", () => {
  const source = read("src/components/ResourceDetail.tsx");
  // `onClose` is only wired to the person's own close button and Escape.
  assert.equal([...source.matchAll(/onClose\(\)/g)].length, 1, "Escape");
  assert.equal([...source.matchAll(/onClick=\{onClose\}/g)].length, 1, "the close button");
  // The removal path never clears the content it keeps.
  const removal = /if \(state !== null\) \{[\s\S]*?return;\n      \}/.exec(source)?.[0] ?? "";
  assert.ok(removal.length > 0, "the removal path");
  assert.doesNotMatch(removal, /setSnapshot\(null\)|setError|onClose/);
});
