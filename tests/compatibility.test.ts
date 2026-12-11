import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Docs/COMPATIBILIDADE.md publishes the Kubernetes range and the platforms. A published
// range is a promise, so this test holds it to the code: the constants, the crate features, the
// tests it cites, the fixtures, every other document that repeats the range and the words the
// interface uses. It also refuses to let the document claim a run that no record shows.

const DOC = "docs/COMPATIBILIDADE.md";
const doc = readFileSync(DOC, "utf8");

type Row = { id: string; cells: string[]; line: number };

function rowsOf(source: string, prefix: RegExp): Row[] {
  return source.split(/\r?\n/).flatMap((text, index) => {
    if (!text.startsWith("|")) return [];
    const cells = text
      .slice(1, text.lastIndexOf("|"))
      .split(" | ")
      .map((cell) => cell.trim());
    return prefix.test(cells[0]) ? [{ id: cells[0], cells, line: index + 1 }] : [];
  });
}

const tokens = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
const read = (path: string) => readFileSync(path, "utf8");

function walk(dir: string, pattern: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name).replace(/\\/g, "/");
    if (statSync(path).isDirectory()) return walk(path, pattern);
    return pattern.test(name) ? [path] : [];
  });
}

const K = rowsOf(doc, /^K-\d+$/);
const CP = rowsOf(doc, /^CP-\d+$/);
const SO = rowsOf(doc, /^SO-\d+$/);
const PV = rowsOf(doc, /^PV-\d+$/);
const LM = rowsOf(doc, /^LM-\d+$/);

function constant(name: string): number {
  const match = new RegExp(`const ${name}: u32 = (\\d+);`).exec(read("src-tauri/src/lib.rs"));
  assert.ok(match, `${name} sumiu de src-tauri/src/lib.rs`);
  return Number(match[1]);
}
const MIN = constant("SUPPORTED_MINOR_MIN");
const MAX = constant("SUPPORTED_MINOR_MAX");

let problems: string[] = [];
const fail = (row: Row, message: string) =>
  problems.push(`${row.id} (linha ${row.line}): ${message}`);

function rustPath(file: string): string | undefined {
  return ["src-tauri/src/tests", "src-tauri/src"].map((dir) => join(dir, file)).find(existsSync);
}

function rustFunction(token: string): string | undefined {
  const [file, fn] = token.split("::");
  const path = rustPath(file);
  if (!path || !file.endsWith(".rs") || !fn) return undefined;
  const source = read(path);
  const start = source.search(new RegExp(`\\bfn\\s+${fn}\\s*\\(`));
  if (start < 0) return undefined;
  const end = source.indexOf("\n}\n", start);
  return source.slice(start, end < 0 ? undefined : end);
}

test("the document has every table and the versions it publishes are the code's", () => {
  problems = [];
  assert.ok(MAX > MIN, "a faixa do código é vazia");
  assert.deepEqual(
    K.map((row) => row.cells.length),
    K.map(() => 5),
  );
  const declared = K.filter((row) => row.cells[2] === "Declarada");
  const outside = K.filter((row) => row.cells[2] === "Fora");
  assert.equal(declared.length + outside.length, K.length, "faixa deve ser Declarada ou Fora");
  assert.deepEqual(
    declared.map((row) => row.cells[1]),
    Array.from({ length: MAX - MIN + 1 }, (_, i) => `1.${MIN + i}`),
    "as versões declaradas no documento não são as das constantes",
  );
  assert.deepEqual(
    outside.map((row) => row.cells[1]),
    [`1.${MIN - 1}`, `1.${MAX + 1}`],
    "deve haver exatamente um minor Fora abaixo e um acima",
  );
  for (const row of K) {
    assert.equal(row.id, `K-${row.cells[1].slice(2)}`, `${row.id}: id e versão divergem`);
    const refs = tokens(row.cells[3]);
    if (refs.length === 0) fail(row, "sem teste que a sustente");
    for (const token of refs)
      if (!rustFunction(token)) fail(row, `teste Rust inexistente: ${token}`);
    // Kind clusters of the declared minors were used, so a row may say what was seen.
    const wanted =
      row.cells[2] === "Declarada"
        ? /^Declarada, (sem cluster real|exercitada em kind \((backend|backend e app), \d{2}\/\d{2}\/\d{4}\))$/
        : /^Fora da faixa/;
    if (!wanted.test(row.cells[4])) fail(row, `estado inválido: ${row.cells[4]}`);
  }
  assert.deepEqual(problems, []);
});

test("the Rust boundary test exercises the four edges of the code's own range", () => {
  const body = rustFunction("lib.rs::minor_range_is_inclusive_on_both_ends");
  assert.ok(body, "o teste de limites sumiu");
  const asserted = [...body.matchAll(/supported\("(\d+)"\)/g)].map((match) => Number(match[1]));
  assert.deepEqual(asserted, [MIN - 1, MIN, MAX, MAX + 1]);
  assert.match(body, /assert!\(!supported\("\d+"\)\);\s+assert!\(supported/);
  const config = read("src-tauri/src/tests/lib.rs");
  assert.match(config, /json\["supportedMin"\], SUPPORTED_MINOR_MIN/);
  assert.match(config, /json\["supportedMax"\], SUPPORTED_MINOR_MAX/);
});

test("the component table matches the manifests", () => {
  problems = [];
  const value = (id: string) => {
    const row = CP.find((candidate) => candidate.id === id);
    assert.ok(row, `${id} sumiu do documento`);
    assert.equal(row.cells.length, 4, `${id}: esperava 4 colunas`);
    return row.cells[2];
  };
  const cargo = read("src-tauri/Cargo.toml");
  const dependency = (name: string) =>
    new RegExp(
      `^${name} = \\{ version = "([^"]+)"(?:[^\\n]*features = \\[([^\\]]*)\\])?`,
      "m",
    ).exec(cargo);
  assert.equal(value("CP-01"), String(MIN));
  assert.equal(value("CP-02"), String(MAX));
  const openapi = dependency("k8s-openapi");
  assert.ok(openapi, "k8s-openapi sumiu do Cargo.toml");
  assert.equal(value("CP-03"), openapi[1]);
  const features = [...(openapi[2] ?? "").matchAll(/"(v1_\d+)"/g)].map((match) => match[1]);
  assert.deepEqual(features, [value("CP-04")], "uma só feature de API, a do documento");
  // The generated types are for the lowest declared minor: every declared server has them.
  assert.equal(value("CP-04"), `v1_${MIN}`, "a feature de API deve ser a do menor minor declarado");
  const kube = dependency("kube");
  assert.ok(kube, "kube sumiu do Cargo.toml");
  assert.equal(value("CP-05"), kube[1]);
  assert.equal(value("CP-06"), /channel = "([^"]+)"/.exec(read("rust-toolchain.toml"))?.[1]);
  const engines = (JSON.parse(read("package.json")) as { engines: { node: string } }).engines;
  assert.equal(value("CP-07"), engines.node);
  assert.match(value("CP-08"), /^igual à do cluster$/);
  const lockCrate = (name: string) =>
    new RegExp(`name = "${name}"\\r?\nversion = "([^"]+)"`).exec(read("src-tauri/Cargo.lock"))?.[1];
  assert.equal(
    lockCrate("k8s-openapi"),
    "0.29.0",
    "o lockfile não resolve o k8s-openapi publicado",
  );
  assert.equal(lockCrate("k8s-openapi"), openapi[1].replace(/^[=^~]/, ""));
  assert.equal(lockCrate("kube"), kube[1].replace(/^[=^~]/, ""));
  assert.deepEqual(problems, []);
});

test("only the version checks read the range: no write path is gated by the cluster version", () => {
  const sources = walk("src-tauri/src", /\.rs$/).filter(
    (path) => !path.includes("/tests/") && !path.endsWith("transport_tests.rs"),
  );
  const users = (pattern: RegExp) =>
    sources.filter((path) => pattern.test(read(path))).map((path) => path.split("/").pop());
  assert.deepEqual(users(/SUPPORTED_MINOR_(MIN|MAX)/).sort(), ["kubectl.rs", "lib.rs"]);
  // `.supported` is the flag cluster_version computes; the diagnostics step turns it into a warning.
  assert.deepEqual(users(/\.supported\b/).sort(), ["diagnostics.rs"]);
  const frontend = walk("src", /\.tsx?$/).filter((path) => /\.supported\b/.test(read(path)));
  assert.deepEqual(
    frontend,
    ["src/App.tsx", "src/components/VersionBanner.tsx"],
    "só a lista de avisos e o banner leem a marca de suporte",
  );
});

test("every fixture and every document that repeats the range repeats the code's", () => {
  problems = [];
  const fixtures = [...walk("tests", /\.(ts|tsx)$/), ...walk("src", /\.(ts|tsx)$/)];
  let seen = 0;
  for (const path of fixtures) {
    const text = read(path);
    for (const match of text.matchAll(/supported(Min|Max):\s*(\d+)/g)) {
      seen++;
      const expected = match[1] === "Min" ? MIN : MAX;
      // The banner test builds a config below the range on purpose in no place; all must agree.
      if (Number(match[2]) !== expected)
        problems.push(`${path}: supported${match[1]} = ${match[2]}, o código declara ${expected}`);
    }
  }
  assert.ok(seen >= 20, `esperava achar as fixtures de faixa (${seen})`);
  const docs = [...walk("docs", /\.md$/), "README.md"];
  const range = /\b1\.(\d{2})\s*(?:–|-|a)\s*1\.(\d{2})\b/g;
  let mentions = 0;
  for (const path of docs) {
    for (const match of read(path).matchAll(range)) {
      mentions++;
      if (Number(match[1]) !== MIN || Number(match[2]) !== MAX)
        problems.push(`${path}: cita a faixa ${match[0]}, o código declara 1.${MIN} a 1.${MAX}`);
    }
  }
  assert.ok(mentions >= 3, "os documentos que repetem a faixa sumiram");
  assert.deepEqual(problems, []);
});

test("platforms: only Windows 11 x64 is executed, nothing else is claimed", () => {
  problems = [];
  assert.equal(SO.length, 4);
  for (const row of SO) {
    if (row.cells.length !== 4) {
      fail(row, `esperava 4 colunas, achou ${row.cells.length}`);
      continue;
    }
    const [id, system, state] = row.cells;
    const windows11 = /^Windows 11 x64$/.test(system);
    if (windows11) {
      if (id !== "SO-01" || state !== "Executado (automação)") fail(row, `estado: ${state}`);
    } else if (/Ubuntu|macOS 14/.test(system)) {
      if (state !== "Não executado") fail(row, `${system} não pode ser "${state}"`);
    } else if (state !== "Não anunciado") {
      fail(row, `${system}: estado "${state}"`);
    }
  }
  assert.ok(SO.some((row) => /^Ubuntu 24\.04 x64$/.test(row.cells[1])));
  assert.ok(SO.some((row) => /^macOS 14\+ arm64$/.test(row.cells[1])));
  assert.deepEqual(problems, []);
  assert.match(doc, /Windows 11 x64 é a única plataforma/);
  assert.match(doc, /exercitadas só em clusters kind descartáveis/);
});

test("providers and networks stay unverified", () => {
  problems = [];
  const required = ["EKS", "GKE", "AKS", "Plugin de credencial", "proxy", "VPN", "Bastion", "mTLS"];
  for (const name of required)
    assert.ok(
      PV.some((row) => row.cells[1].toLowerCase().includes(name.toLowerCase())),
      `${name} ausente da tabela de provedores`,
    );
  for (const row of PV) {
    if (row.cells.length !== 4) {
      fail(row, `esperava 4 colunas, achou ${row.cells.length}`);
      continue;
    }
    // kind is a disposable cluster, not a managed provider: it may verify only the two rows it covers.
    const kindRows = ["PV-01", "PV-10"];
    const stateOk = kindRows.includes(row.id)
      ? /^Verificado em kind \(\d{2}\/\d{2}\/\d{4}\)$/.test(row.cells[2])
      : row.cells[2] === "Não verificado";
    if (!stateOk) fail(row, `estado: ${row.cells[2]}`);
    if (row.cells[3].length < 10) fail(row, "diga o que é coberto de forma sintética");
  }
  assert.deepEqual(problems, []);
});

test("every limitation says what it is", () => {
  problems = [];
  assert.ok(LM.length >= 7);
  for (const row of LM) {
    if (row.cells.length !== 2) {
      fail(row, `esperava 2 colunas, achou ${row.cells.length}`);
      continue;
    }
    if (row.cells[1].length < 20) fail(row, "limitação sem texto");
  }
  assert.deepEqual(problems, []);
});

test("the interface says declared, never tested, and never calls an out-of-range screen read-only", () => {
  const offenders: string[] = [];
  const phrases = /faixa testada|versão não testada|tested range|DimKube tested|Faixa suportada/;
  for (const path of walk("src", /\.(ts|tsx)$/)) {
    const text = read(path);
    if (phrases.test(text)) offenders.push(`${path}: usa "testada/suportada" para a faixa`);
  }
  assert.deepEqual(offenders, []);
  // The words of the banner live in the catalog; both languages say the same thing.
  const portuguese = read("src/lib/messages/pt-BR.ts");
  const english = read("src/lib/messages/en.ts");
  const bannerPt = /"vb\.outside":\s*"([^"]*)"/.exec(portuguese)?.[1] ?? "";
  const bannerEn = /"vb\.outside":\s*"([^"]*)"/.exec(english)?.[1] ?? "";
  assert.ok(bannerPt.length > 0 && bannerEn.length > 0, "o banner saiu do catálogo");
  assert.ok(!/somente leitura/i.test(bannerPt), "o banner voltou a prometer somente leitura");
  assert.ok(!/read-only/i.test(bannerEn), "the banner promises read-only again");
  assert.match(bannerPt, /as escritas não são bloqueadas/);
  assert.match(bannerEn, /writes are not blocked/);
});

test("the README links the matrix and does not announce more than it shows", () => {
  const readme = read("README.md");
  assert.match(readme, /\(docs\/COMPATIBILIDADE\.md\)/);
  assert.match(readme, /Windows 11/);
  assert.ok(
    !/(suporta|compatível com|funciona (em|no|com)|supports|works (on|with))[^.\n]*(Linux|macOS|EKS|GKE|AKS)/i.test(
      readme,
    ),
    "o README anuncia suporte que a matriz não mostra",
  );
});
