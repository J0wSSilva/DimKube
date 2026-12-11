import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { test } from "node:test";

// What a release would promise is held to the repository: the project documents link only to files
// that exist and carry no invented contact, the signing guide names the real variables and scripts,
// the release workflow runs only by hand, the signing one stays inactive, nothing claims a signature, and the three
// manifests carry one version.

const read = (path: string) => readFileSync(path, "utf8");
const GUIDE = "docs/ASSINATURA-E-ATUALIZACAO.md";
const DOCS = [GUIDE, "docs/COMPATIBILIDADE.md"];

test("relative links of the project documents resolve to files that exist", () => {
  const problems: string[] = [];
  for (const path of DOCS) {
    const text = read(path).replace(/```[\s\S]*?```/g, "");
    for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1];
      if (/^(https?:|mailto:)/.test(target)) continue;
      const file = target.split("#")[0];
      const resolved = file === "" ? path : normalize(join(dirname(path), file));
      if (!existsSync(resolved)) problems.push(`${path}: link quebrado ${target}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("the project documents carry no placeholder marker, contact or local user folder", () => {
  const problems: string[] = [];
  for (const path of DOCS) {
    const text = read(path);
    if (/\b(TODO|TBD|FIXME|XXX|lorem ipsum)\b/.test(text)) problems.push(`${path}: marcador`);
    const emails = text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? [];
    if (emails.length > 0) problems.push(`${path}: e-mail (${emails.join(", ")})`);
    if (/[A-Za-z]:\\Users\\|\/home\/[a-z]+\//.test(text)) problems.push(`${path}: caminho local`);
  }
  assert.deepEqual(problems, []);
});

test("the names of variables, secrets, environment and scripts in the signing guide are real", () => {
  const sign = read(".github/release/sign.workflow.yml");
  const guide = read(GUIDE);
  for (const name of [
    "TAURI_SIGNING_PRIVATE_KEY",
    "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
    "DIMKUBE_UPDATER_PUBKEY",
    "DIMKUBE_UPDATE_BASE_URL",
    "release-signing",
  ])
    assert.ok(guide.includes(name), `o guia de assinatura não cita ${name}`);
  for (const name of [
    "TAURI_SIGNING_PRIVATE_KEY",
    "DIMKUBE_UPDATER_PUBKEY",
    "DIMKUBE_UPDATE_BASE_URL",
  ])
    assert.ok(sign.includes(name), `sign.workflow.yml não usa ${name}`);
  for (const script of ["prepare.mjs", "update.mjs", "sign.mjs"])
    assert.ok(existsSync(`scripts/release/${script}`), `scripts/release/${script} não existe`);
  for (const command of ["prepare.mjs verify", "update.mjs verify"])
    assert.ok(guide.includes(command), `o guia de assinatura não cita ${command}`);
  for (const key of ["APPLE_CERTIFICATE", "APPLE_SIGNING_IDENTITY", "APPLE_TEAM_ID"])
    assert.ok(guide.includes(key), `${key} não está no guia de assinatura`);
});

test("the release workflow runs only by hand and the signing one stays an inactive draft", () => {
  const sign = read(".github/release/sign.workflow.yml");
  assert.match(sign, /DRAFT/, "sign.workflow.yml perdeu o aviso de rascunho");
  const release = read(".github/workflows/release.yml");
  for (const [name, text] of [
    ["sign.workflow.yml", sign],
    ["release.yml", release],
  ]) {
    assert.doesNotMatch(
      text,
      /^on:\s*\n\s+(push|pull_request|schedule)/m,
      `${name} tem gatilho automático`,
    );
    assert.match(text, /workflow_dispatch/);
  }
  const active = readdirSync(".github/workflows");
  assert.deepEqual(
    active.filter((name) => /release|sign|publish/i.test(name)),
    ["release.yml"],
    "ativar assinatura ou publicação é decisão do mantenedor e exige atualizar este teste",
  );
  assert.match(
    read(".gitignore"),
    /^\/release\/$/m,
    "o diretório de release deixou de ser ignorado",
  );
});

test("nothing claims a signature, and the guide says out loud that no release was signed", () => {
  assert.match(read(GUIDE), /nenhuma release\s+foi assinada/);
  for (const path of [GUIDE, "README.md"]) {
    assert.doesNotMatch(read(path), /\bis signed\b|\bare signed\b|\bsigned by the maintainer/i);
    assert.doesNotMatch(read(path), /\b(all|every) (checks|tests) (are )?green\b/i);
  }
});

test("the three manifests carry one version", () => {
  const pkg = (JSON.parse(read("package.json")) as { version: string }).version;
  const tauri = (JSON.parse(read("src-tauri/tauri.conf.json")) as { version: string }).version;
  const cargo = /^\[package\][^[]*?^version = "([^"]+)"/ms.exec(read("src-tauri/Cargo.toml"))?.[1];
  assert.equal(tauri, pkg);
  assert.equal(cargo, pkg);
});

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(dir + "/" + entry.name) : [dir + "/" + entry.name],
  );

test("the tutorials link only to what exists, use every picture and match in both languages", () => {
  const pictures: Record<string, string[]> = {};
  for (const lang of ["pt", "en"]) {
    const used = new Set<string>();
    for (const page of walk("docs/tutorial/" + lang)) {
      for (const match of read(page).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
        if (/^https?:/.test(match[1])) continue;
        const target = normalize(join(dirname(page), match[1])).replace(/\\/g, "/");
        assert.ok(existsSync(target), page + ": link quebrado " + match[1]);
        if (target.startsWith("docs/images/tutorial/")) {
          assert.ok(target.startsWith("docs/images/tutorial/" + lang + "/"), page + ": " + target);
          used.add(target);
        }
      }
    }
    const files = walk("docs/images/tutorial/" + lang);
    assert.deepEqual([...used].sort(), files.sort(), lang);
    pictures[lang] = files.map((file) => file.replace("/" + lang + "/", "/")).sort();
    assert.ok(read("README.md").includes("(docs/tutorial/" + lang + "/README.md)"), lang);
  }
  assert.deepEqual(pictures.pt, pictures.en);
  for (const page of walk("docs/tutorial")) {
    if (page.endsWith("/README.md")) continue;
    assert.ok(read("README.md").includes("(" + page + ")"), "o README não aponta para " + page);
  }
});

test("every resource kind of the catalog has its section in both tutorials", () => {
  const script = read("scripts/tutorial/capture.mjs");
  const block = /const KINDS = \[([\s\S]*?)\n\];/.exec(script)?.[1] ?? "";
  const kinds = [...block.matchAll(/\["([A-Za-z]+)",/g)].map((match) => match[1]);
  assert.equal(kinds.length, 44);
  for (const lang of ["pt", "en"]) {
    const text = walk("docs/tutorial/" + lang + "/recursos")
      .map(read)
      .join("\n");
    for (const kind of kinds) assert.match(text, new RegExp("^## " + kind + "$", "m"), lang);
  }
});
