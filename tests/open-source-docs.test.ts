import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { test } from "node:test";

// The open source documents are a promise to people outside the project, so this test
// holds them to the repository: links that resolve, one private reporting channel repeated the
// same everywhere, no invented contact, build steps that name real scripts and the pinned
// toolchains, a README that says nothing about Linux, macOS or providers without "not verified",
// and the Apache-2.0 licence byte for byte.

const read = (path: string) => readFileSync(path, "utf8");
const DOCS = [
  "README.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "CODE_OF_CONDUCT.md",
  ".github/PULL_REQUEST_TEMPLATE.md",
  ".github/ISSUE_TEMPLATE/bug_report.yml",
  ".github/ISSUE_TEMPLATE/feature_request.yml",
  ".github/ISSUE_TEMPLATE/config.yml",
];
const MARKDOWN = DOCS.filter((path) => path.endsWith(".md"));

const REPO = "https://github.com/J0wSSilva/DimKube";
const PRIVATE_CHANNEL = `${REPO}/security/advisories/new`;

const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;

function slug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

function headings(path: string): Set<string> {
  let fenced = false;
  const found = new Set<string>();
  for (const line of read(path).split(/\r?\n/)) {
    if (line.startsWith("```")) fenced = !fenced;
    const match = !fenced && /^#{1,6}\s+(.+)$/.exec(line);
    if (match) found.add(slug(match[1]));
  }
  return found;
}

test("the licence is the Apache-2.0 text that was already in the repository", () => {
  const licence = read("LICENSE").replace(/\r\n/g, "\n");
  assert.match(licence, /Apache License\s+Version 2\.0, January 2004/);
  assert.match(licence, /END OF TERMS AND CONDITIONS/);
  assert.equal(
    createHash("sha256").update(licence).digest("hex"),
    "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
    "LICENSE mudou: a M13-01 preserva a licença existente",
  );
  assert.match(read("README.md"), /## License\s+Apache-2\.0\. See \[LICENSE\]\(LICENSE\)/);
  assert.match(read("CONTRIBUTING.md"), /Apache-2\.0 \(\[LICENSE\]\(LICENSE\)\)/);
});

test("every document exists, has content and carries no placeholder or invented contact", () => {
  const problems: string[] = [];
  for (const path of DOCS) {
    if (!existsSync(path)) {
      problems.push(`${path}: não existe`);
      continue;
    }
    const text = read(path);
    if (text.trim().length < 200) problems.push(`${path}: vazio demais`);
    if (/\b(TODO|TBD|FIXME|XXX|lorem ipsum)\b/i.test(text)) problems.push(`${path}: marcador`);
    if (/<(your|seu|sua)[^>]*>|\[(insert|inserir)[^\]]*\]|example\.(com|org)/i.test(text))
      problems.push(`${path}: contato ou texto de exemplo no lugar do real`);
    // An address is a contact. Adding one must be a deliberate edit of this test, confirmed by
    // the maintainer.
    const emails = text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? [];
    if (emails.length > 0) problems.push(`${path}: e-mail publicado (${emails.join(", ")})`);
  }
  assert.deepEqual(problems, []);
});

test("relative links resolve to files and headings that exist", () => {
  const problems: string[] = [];
  for (const path of MARKDOWN) {
    const text = read(path).replace(/```[\s\S]*?```/g, "");
    for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1];
      if (/^(https?:|mailto:)/.test(target)) continue;
      const [file, anchor] = target.split("#");
      const resolved = file === "" ? path : normalize(join(dirname(path), file));
      if (!existsSync(resolved)) {
        problems.push(`${path}: link quebrado ${target}`);
        continue;
      }
      if (anchor && resolved.endsWith(".md") && !headings(resolved).has(anchor))
        problems.push(`${path}: âncora inexistente ${target}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("GitHub links name this repository and point at files that exist", () => {
  const problems: string[] = [];
  const allowed = [
    PRIVATE_CHANNEL,
    "https://github.com/J0wSSilva",
    REPO,
    `${REPO}.git`,
    `${REPO}/releases`,
  ];
  for (const path of DOCS) {
    const text = read(path);
    for (const match of text.matchAll(/https:\/\/github\.com\/[^\s)>"'`]+/g)) {
      const url = match[0].replace(/[.,;:]+$/, "");
      const blob = /^https:\/\/github\.com\/J0wSSilva\/DimKube\/blob\/main\/(.+)$/.exec(url);
      if (blob) {
        if (!existsSync(blob[1])) problems.push(`${path}: ${url} aponta para arquivo inexistente`);
      } else if (!allowed.includes(url)) {
        problems.push(`${path}: link inesperado ${url}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("one private channel, said the same way in the security policy, the conduct code and the issue chooser", () => {
  const security = read("SECURITY.md");
  const conduct = read("CODE_OF_CONDUCT.md");
  const config = read(".github/ISSUE_TEMPLATE/config.yml");
  for (const [name, text] of [
    ["SECURITY.md", security],
    ["CODE_OF_CONDUCT.md", conduct],
    [".github/ISSUE_TEMPLATE/config.yml", config],
  ] as const)
    assert.ok(text.includes(PRIVATE_CHANNEL), `${name} não cita o canal privado`);
  // The channel only exists once the feature is on; the file must say what a 404 means and give
  // the fallback that needs no secret contact, instead of pretending it is always open.
  assert.match(security, /GitHub private vulnerability reporting/);
  assert.match(security, /404/);
  assert.match(security, /\*\*no technical detail\*\*/);
  assert.match(security, /Do not open a public issue/);
  assert.match(conduct, /SECURITY\.md/);
  assert.match(conduct, /only "I need a private channel for a conduct report"/);
  assert.match(config, /^blank_issues_enabled: false$/m);
  // The review the file mentions is the authors' own; it must not read as an audit.
  assert.match(security, /not an independent audit/);
});

test("the clean build steps use the real scripts and the pinned toolchains", () => {
  const readme = read("README.md");
  const section = /## Build from a clean checkout([\s\S]*?)\n## /.exec(readme);
  assert.ok(section, "a seção de build limpo sumiu do README");
  const fence = /```powershell\n([\s\S]*?)```/.exec(section[1]);
  assert.ok(fence, "o README perdeu o bloco de comandos de build");
  const commands = fence[1].trim().split("\n");
  assert.deepEqual(commands, [
    "git clone https://github.com/J0wSSilva/DimKube.git",
    "cd DimKube",
    "npm ci",
    "npm run check",
    "npm run test:rust",
    "npm run tauri build -- --no-bundle",
  ]);
  for (const path of ["README.md", "CONTRIBUTING.md", ".github/PULL_REQUEST_TEMPLATE.md"]) {
    for (const match of read(path).matchAll(/npm run ([\w:-]+)/g))
      assert.ok(scripts[match[1]], `${path}: npm run ${match[1]} não existe em package.json`);
  }
  const engines = (JSON.parse(read("package.json")) as { engines: { node: string; npm: string } })
    .engines;
  assert.equal(engines.node, ">=24.20.0 <25");
  assert.match(section[1], /Node\.js 24\.20 or newer within 24\.x, and npm 11/);
  assert.match(engines.npm, /^>=11 /);
  const channel = /channel = "([^"]+)"/.exec(read("rust-toolchain.toml"))?.[1];
  assert.ok(channel);
  assert.ok(section[1].includes(`(${channel}, with`), "a toolchain Rust do README não é a fixada");
  assert.match(section[1], /src-tauri\/target\/release\/dimkube\.exe/);
  assert.match(section[1], /No installer or package is built/);
  // The script the guide runs is the one that really builds: check -> typecheck, tests, build.
  assert.match(scripts.check, /typecheck.*test.*build/);
  assert.equal(scripts.tauri, "tauri");
});

test("the local gates in CONTRIBUTING, the pull request template and the README are the same list", () => {
  const contributing = /### Local gates([\s\S]*?)\n## /.exec(read("CONTRIBUTING.md"));
  assert.ok(contributing);
  const fromContributing = [
    ...contributing[1].matchAll(/^npm (?:run )?([\w:-]+)(?: -- ([^\n]*))?$/gm),
  ].map((match) => match[1] + (match[2] ? ` -- ${match[2]}` : ""));
  assert.ok(fromContributing.length >= 9);
  const template = read(".github/PULL_REQUEST_TEMPLATE.md");
  const inTemplate = new Set(
    [...template.matchAll(/`npm (?:run )?([\w:-]+)(?: -- ([^`]*))?`/g)].map(
      (match) => match[1] + (match[2] ? ` -- ${match[2]}` : ""),
    ),
  );
  for (const gate of fromContributing)
    assert.ok(inTemplate.has(gate), `o template de PR não lista o gate "${gate}"`);
  const readmeTests = /### Tests\s+```powershell\n([\s\S]*?)```/.exec(read("README.md"));
  assert.ok(readmeTests);
  const inReadme = readmeTests[1].trim().split("\n");
  for (const gate of fromContributing)
    assert.ok(
      inReadme.includes(gate === "test" ? "npm test" : `npm run ${gate}`),
      `o README não lista o gate "${gate}"`,
    );
});

test("the README announces nothing the compatibility matrix does not show", () => {
  const readme = read("README.md");
  assert.match(readme, /\(docs\/COMPATIBILIDADE\.md\)/);
  assert.match(readme, /Windows 11 x64 is the only platform where the app was used by hand/);
  assert.match(readme, /exercised only on disposable kind clusters/);
  assert.match(readme, /features added after that date were tested only against synthetic servers/);
  assert.match(readme, /Apache-2\.0/);
  assert.match(readme, /## Resumo em português/);
  assert.match(readme, /unsigned installers on the \[Releases page\]/);
  assert.match(readme, /there is no update channel/);
  assert.match(readme, /\*\*Status:\*\* pre-release/);
  const unverified = /not verified|não verificad|not executed|não executad/i;
  const offenders: string[] = [];
  for (const sentence of readme.replace(/```[\s\S]*?```/g, "").split(/(?<=[.!?])\s+|\n/)) {
    if (
      /Linux|macOS|\bEKS\b|\bGKE\b|\bAKS\b|OpenShift|Rancher/.test(sentence) &&
      !unverified.test(sentence)
    )
      offenders.push(sentence.trim());
  }
  assert.deepEqual(
    offenders,
    [],
    "o README cita plataforma ou provedor sem dizer que não foi verificado",
  );
  const match = /1\.(\d\d)–1\.(\d\d)/.exec(readme);
  assert.ok(match, "o README deve citar a faixa declarada");
  const lib = read("src-tauri/src/lib.rs");
  assert.equal(Number(match[1]), Number(/const SUPPORTED_MINOR_MIN: u32 = (\d+);/.exec(lib)?.[1]));
  assert.equal(Number(match[2]), Number(/const SUPPORTED_MINOR_MAX: u32 = (\d+);/.exec(lib)?.[1]));
  assert.ok(!/\b(stable|production[- ]ready|fully supported|released)\b/i.test(readme));
});

test("the issue forms and the pull request template keep secrets out", () => {
  const forms = [
    ".github/ISSUE_TEMPLATE/bug_report.yml",
    ".github/ISSUE_TEMPLATE/feature_request.yml",
  ].map((path) => [path, read(path)] as const);
  for (const [path, text] of forms) {
    for (const key of ["name:", "description:", "body:", "labels:"])
      assert.match(text, new RegExp(`^${key}`, "m"), `${path}: falta ${key}`);
    assert.match(text, /type: checkboxes/, `${path}: sem confirmação`);
    assert.match(text, /credentials, tokens or Secret values/, `${path}: sem aviso de segredos`);
    assert.ok(!/\t/.test(text), `${path}: tab em YAML`);
  }
  assert.match(forms[0][1], /SECURITY\.md/);
  assert.match(forms[0][1], /Windows 11 x64 has been executed so far/);
  assert.match(read(".github/PULL_REQUEST_TEMPLATE.md"), /kubeconfig, token, certificate/);
  assert.match(read(".github/PULL_REQUEST_TEMPLATE.md"), /Pull requests do not run CI/);
});

test("CONTRIBUTING states the rules the project already enforces", () => {
  const text = read("CONTRIBUTING.md");
  for (const phrase of [
    "tests/compatibility.test.ts",
    "SUPPORTED_MINOR_MIN",
    "docs/COMPATIBILIDADE.md",
    "Never commit",
    "not on pull requests",
    "rust-toolchain.toml",
    "Describe in the pull request",
  ])
    assert.ok(text.includes(phrase), `CONTRIBUTING.md perdeu "${phrase}"`);
  assert.ok(existsSync(".github/dependabot.yml"));
  assert.match(text, /Dependabot proposes npm, Cargo and GitHub Actions updates every week/);
  const dependabot = read(".github/dependabot.yml");
  for (const ecosystem of ["npm", "cargo", "github-actions"])
    assert.match(dependabot, new RegExp(`package-ecosystem: ${ecosystem}`));
  assert.match(dependabot, /interval: weekly/);
});

test("the README says English is complete, and its images exist", () => {
  const readme = read("README.md");
  // The old notice said English was selectable but partial; it must not come back.
  assert.doesNotMatch(readme, /English[^.\n]*\bpartial\b|\bpartial\b[^.\n]*English/i);
  assert.doesNotMatch(readme, /ainda em português|continuam em português/i);
  assert.match(readme, /available in English and in Brazilian Portuguese/);
  assert.match(readme, /existe em português do Brasil \(padrão\) e em inglês/);
  for (const image of ["docs/images/dimkube-pods-pt-br.png", "docs/images/dimkube-pods-en.png"]) {
    assert.ok(existsSync(image), `${image} sumiu`);
    assert.ok(readme.includes(image), `o README não mostra ${image}`);
  }
});
