// Run with: node --test "tests/*.test.ts"
// The bundled font, the type scale and the density of the tables. Every size the
// stylesheets paint comes from a token, the tokens are an ordered scale with a legible floor, the
// pixel heights the windowed table counts with are the ones the CSS paints, and nothing in the page
// asks the network for a font.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_DENSITY, DENSITIES, ROW_HEIGHTS, isDensity } from "../src/lib/density.ts";
import { DEFAULT_PREFERENCES, parsePreferences } from "../src/lib/preferences-contract.ts";

const tokens = readFileSync("src/styles/tokens.css", "utf8");

function files(dir: string, pattern: RegExp, found: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, pattern, found);
    else if (pattern.test(name)) found.push(path);
  }
  return found;
}

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const cssFiles = files("src", /\.css$/);

/** The `--name: value` declarations of the first block that starts with `selector`. */
function block(selector: string): Record<string, string> {
  const start = tokens.indexOf(selector + " {");
  assert.ok(start >= 0, `no block for ${selector}`);
  const body = strip(tokens.slice(tokens.indexOf("{", start) + 1, tokens.indexOf("}", start)));
  const found: Record<string, string> = {};
  for (const match of body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g))
    found[match[1]] = match[2].trim();
  return found;
}

const scale = Object.fromEntries(
  Object.entries(block(":root")).filter(([name]) => name.startsWith("--fs-")),
);
const lineHeights = Object.fromEntries(
  Object.entries(block(":root")).filter(([name]) => name.startsWith("--lh-")),
);
const px = (rem: string) => {
  const match = /^([0-9.]+)rem$/.exec(rem);
  assert.ok(match, `${rem} is not a rem size`);
  return Number(match[1]) * 16;
};

// --- the type scale --------------------------------------------------------------------------------

test("the scale is the seven sizes written out, in rem, in increasing order", () => {
  assert.deepEqual(Object.keys(scale), [
    "--fs-xs",
    "--fs-sm",
    "--fs-code",
    "--fs-md",
    "--fs-base",
    "--fs-lg",
    "--fs-xl",
  ]);
  const sizes = Object.values(scale).map(px);
  // The pixel sizes the app has always painted at the default size of 16 px.
  assert.deepEqual(sizes, [11, 12, 12.5, 13, 14, 16, 20]);
  for (let index = 1; index < sizes.length; index += 1)
    assert.ok(sizes[index] > sizes[index - 1], "the scale only goes up");
  // No two steps closer than half a pixel: a step nobody could tell from the next is not a step.
  for (let index = 1; index < sizes.length; index += 1)
    assert.ok(sizes[index] - sizes[index - 1] >= 0.5, `${sizes[index - 1]} and ${sizes[index]}`);
});

test("nothing is painted smaller than 11 px, and the body text is 14 px", () => {
  assert.ok(Math.min(...Object.values(scale).map(px)) >= 11);
  assert.equal(px(scale["--fs-base"]), 14);
  const body = /body\s*\{[^}]*\}/.exec(strip(tokens))?.[0] ?? "";
  assert.match(body, /font-size:\s*var\(--fs-base\);/);
  assert.match(body, /line-height:\s*var\(--lh-body\);/);
  assert.match(body, /font-family:\s*var\(--font-sans\);/);
});

test("the line heights are three unitless steps, in order", () => {
  assert.deepEqual(lineHeights, { "--lh-tight": "1.3", "--lh-body": "1.4", "--lh-relaxed": "1.5" });
  for (const value of Object.values(lineHeights)) assert.ok(Number(value) >= 1.3, value);
});

test("every font-size of every stylesheet is a token of the scale, and every step is used", () => {
  const used = new Set<string>();
  let declarations = 0;
  for (const file of cssFiles) {
    const css = strip(readFileSync(file, "utf8"));
    for (const match of css.matchAll(/font-size\s*:\s*([^;}]+)[;}]/g)) {
      declarations += 1;
      const value = /^var\((--fs-[a-z]+)\)$/.exec(match[1].trim());
      assert.ok(value, `${file}: font-size ${match[1].trim()} is not a token of the scale`);
      assert.ok(value[1] in scale, `${file}: ${value[1]} is not in the scale`);
      used.add(value[1]);
    }
    // The shorthand carries a size too: only `font: inherit` is let through, so none can sneak a size by.
    for (const match of css.matchAll(/[;{\s]font\s*:\s*([^;}]+)[;}]/g))
      assert.equal(match[1].trim(), "inherit", `${file}: font shorthand with a size`);
  }
  assert.ok(declarations > 50, `only ${declarations} font-size declarations found`);
  assert.deepEqual([...used].sort(), Object.keys(scale).sort(), "a step of the scale is unused");
});

test("every line-height is a step, or a fixed row height listed here", () => {
  const FIXED_ROWS = ["16px", "20px"];
  const used = new Set<string>();
  for (const file of cssFiles) {
    const css = strip(readFileSync(file, "utf8"));
    for (const match of css.matchAll(/line-height\s*:\s*([^;}]+)[;}]/g)) {
      const value = match[1].trim();
      const token = /^var\((--lh-[a-z]+)\)$/.exec(value);
      if (token) {
        assert.ok(token[1] in lineHeights, `${file}: ${token[1]}`);
        used.add(token[1]);
      } else assert.ok(FIXED_ROWS.includes(value), `${file}: line-height ${value}`);
    }
  }
  assert.deepEqual([...used].sort(), Object.keys(lineHeights).sort());
});

test("no screen sets a size, a family or a weight inline", () => {
  // The one exception is the terminal emulator, which takes its font as an option of xterm.js.
  for (const file of files("src", /\.tsx?$/)) {
    if (file.split("\\").join("/") === "src/lib/terminal.ts") continue;
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(
      source,
      /fontSize|font-size|fontFamily|fontWeight/,
      `${file} styles text inline`,
    );
  }
});

// --- the bundled font ------------------------------------------------------------------------------

const imported = [
  ...readFileSync("src/main.tsx", "utf8").matchAll(/@fontsource\/open-sans\/(latin-\d+)\.css/g),
].map((match) => match[1]);

test("the screen is drawn with Open Sans from the package: four weights, latin only, no network", () => {
  assert.deepEqual(imported, ["latin-400", "latin-500", "latin-600", "latin-700"]);
  for (const name of imported) {
    const path = `node_modules/@fontsource/open-sans/${name}.css`;
    assert.ok(existsSync(path), `${path} is not installed`);
    const css = readFileSync(path, "utf8");
    // Every source is a file next to the stylesheet, which the bundler copies into the app.
    const urls = [...css.matchAll(/url\(([^)]+)\)/g)].map((match) => match[1]);
    assert.ok(urls.length >= 2, name);
    for (const url of urls) {
      assert.match(url, /^\.\/files\/open-sans-latin-\d+-normal\.woff2?$/, `${name}: ${url}`);
      assert.ok(existsSync(join("node_modules/@fontsource/open-sans", url)), `${url} is missing`);
    }
    assert.match(css, /font-family:\s*'Open Sans'/);
    assert.match(css, /font-style:\s*normal/);
  }
  // Only the weights of the font are asked for: 400, 500, 600 and 700 are all there is to paint.
  const weights = new Set<string>();
  for (const file of cssFiles)
    for (const match of strip(readFileSync(file, "utf8")).matchAll(
      /font-weight\s*:\s*([^;}]+)[;}]/g,
    ))
      weights.add(match[1].trim());
  const imports = imported.map((name) => name.replace("latin-", ""));
  for (const weight of weights)
    assert.ok(imports.includes(weight), `weight ${weight} is not bundled`);
});

test("the family is Open Sans first, then local fonts; the monospace stack is all local", () => {
  const root = block(':root,\n:root[data-theme="dark"],\n[data-theme-sample="dark"]');
  assert.match(root["--font-sans"], /^"Open Sans", system-ui, "Segoe UI", sans-serif$/);
  assert.match(root["--font-mono"], /^ui-monospace, Consolas, "Cascadia Mono", monospace$/);
  for (const file of cssFiles) {
    const css = strip(readFileSync(file, "utf8"));
    for (const match of css.matchAll(/font-family\s*:\s*([^;}]+)[;}]/g))
      assert.match(match[1].trim(), /^var\(--font-(sans|mono)(,[^)]*)?\)$/, `${file}: ${match[1]}`);
    assert.doesNotMatch(css, /@font-face/, `${file} declares a font of its own`);
  }
});

test("no stylesheet, page or content-security policy leaves the app for a font or anything else", () => {
  for (const file of cssFiles) {
    const css = strip(readFileSync(file, "utf8"));
    assert.doesNotMatch(css, /@import/, `${file} imports a stylesheet`);
    assert.doesNotMatch(css, /https?:\/\//, `${file} names a remote address`);
    assert.doesNotMatch(
      css,
      /\/\/[a-z0-9.-]+\.[a-z]{2,}\//i,
      `${file} names a protocol-relative address`,
    );
    for (const match of css.matchAll(/url\(([^)]*)\)/g))
      assert.doesNotMatch(match[1], /^['"]?(https?:|\/\/)/, `${file}: ${match[1]}`);
  }
  const html = readFileSync("index.html", "utf8");
  assert.doesNotMatch(html, /https?:\/\//, "index.html names a remote address");
  assert.doesNotMatch(html, /<link[^>]+rel=["']?(stylesheet|preload|preconnect|dns-prefetch)/i);
  const config = readFileSync("src-tauri/tauri.conf.json", "utf8");
  const csp = /"csp":\s*"([^"]+)"/.exec(config)?.[1] ?? "";
  assert.match(csp, /^default-src 'self';/);
  // A font may only come from the app: there is no `font-src` that opens it to anyone else.
  assert.doesNotMatch(csp, /font-src/);
  const remote = [...csp.matchAll(/(?:https?:)?\/\/[^\s;]+|\*|\bhttps?:(?=[\s;]|$)/g)].map(
    (match) => match[0],
  );
  assert.deepEqual(remote, ["http://ipc.localhost"], "the policy opens the app to a remote source");
});

test("the font is a pinned dependency under the licence the policy allows for it, with the text shipped", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8")) as {
    dependencies: Record<string, string>;
  };
  assert.match(manifest.dependencies["@fontsource/open-sans"], /^\^?\d+\.\d+\.\d+$/);
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as {
    packages: Record<string, { version: string; integrity?: string; license?: string }>;
  };
  const locked = lock.packages["node_modules/@fontsource/open-sans"];
  assert.match(locked.integrity ?? "", /^sha512-/);
  assert.equal(locked.license, "OFL-1.1");
  const installed = JSON.parse(
    readFileSync("node_modules/@fontsource/open-sans/package.json", "utf8"),
  ) as { version: string; license: string };
  assert.equal(installed.version, locked.version);
  assert.equal(installed.license, "OFL-1.1");
  const text = readFileSync("node_modules/@fontsource/open-sans/LICENSE", "utf8");
  assert.match(text, /Copyright 2020 The Open Sans Project Authors/);
  assert.match(text, /SIL OPEN FONT LICENSE Version 1\.1/);
  const policy = JSON.parse(readFileSync(".github/security/license-policy.json", "utf8")) as {
    reviewed: { license: string; packages: string[] }[];
  };
  const ofl = policy.reviewed.filter((entry) => entry.license === "OFL-1.1");
  assert.equal(ofl.length, 1);
  assert.deepEqual(ofl[0].packages, ["@fontsource/open-sans"]);
});

// --- the density ------------------------------------------------------------------------------------

test("the two densities are named, compact is the default and the heights are what the CSS paints", () => {
  assert.deepEqual([...DENSITIES], ["comfortable", "compact"]);
  assert.equal(DEFAULT_DENSITY, "compact");
  assert.equal(DEFAULT_PREFERENCES.density, "compact");
  assert.equal(isDensity("compact"), true);
  for (const forged of [
    "",
    "Compact",
    "dense",
    "cozy",
    " compact",
    null,
    undefined,
    30,
    ["compact"],
  ])
    assert.equal(isDensity(forged), false, String(forged));
  // The row the app has always had, and a clearly roomier one.
  assert.equal(ROW_HEIGHTS.compact, 30);
  assert.ok(ROW_HEIGHTS.comfortable >= ROW_HEIGHTS.compact + 6);
  const compact = block(':root,\n:root[data-density="compact"]');
  const comfortable = block(':root[data-density="comfortable"]');
  assert.equal(compact["--row-h"], `${ROW_HEIGHTS.compact}px`);
  assert.equal(comfortable["--row-h"], `${ROW_HEIGHTS.comfortable}px`);
  // Both define the same tokens, so a density never leaves one of them to the other.
  assert.deepEqual(Object.keys(comfortable), Object.keys(compact));
  assert.ok(
    px(`${Number.parseInt(comfortable["--head-pad-y"], 10) / 16}rem`) >
      Number.parseInt(compact["--head-pad-y"], 10),
  );
});

test("a row is tall enough for its text in both densities, with a line of the scale", () => {
  const line = px(scale["--fs-base"]) * Number(lineHeights["--lh-body"]);
  // 4 px above and below the text, like the cells of a table that is not windowed.
  for (const density of DENSITIES) assert.ok(ROW_HEIGHTS[density] >= line + 8, density);
});

test("the table takes its row height and its header padding from the tokens, never from a number", () => {
  const css = strip(readFileSync("src/components/ResourceTable.css", "utf8"));
  const heights = [...css.matchAll(/(?<![-\w])height\s*:\s*([^;]+);/g)].map((match) =>
    match[1].trim(),
  );
  // The skeleton block (12 px) is not a row; the two rules of the rows use the token.
  assert.equal(heights.filter((value) => value === "var(--row-h)").length, 2);
  for (const value of heights)
    assert.ok(value === "var(--row-h)" || value === "12px" || value === "auto", value);
  assert.match(css, /\.resource-table th\s*\{[^}]*padding:\s*var\(--head-pad-y\) 12px;/);
  const source = readFileSync("src/components/ResourceTable.tsx", "utf8");
  assert.match(source, /const rowHeight = useRowHeight\(\);/);
  // The windowed arithmetic uses the height of the density, not a constant.
  const body = source.slice(source.indexOf("export function ResourceTable("));
  assert.doesNotMatch(body, /VIRTUAL_ROW_HEIGHT/);
  assert.match(source, /export const VIRTUAL_ROW_HEIGHT = ROW_HEIGHTS\.compact;/);
});

test("the page starts on the default density and the saved choice is put on the root", () => {
  assert.match(readFileSync("src/main.tsx", "utf8"), /applyDensity\(DEFAULT_DENSITY\);/);
  const app = readFileSync("src/App.tsx", "utf8");
  assert.match(app, /useApplyDensity\(density\);/);
  assert.match(app, /<DensityContext\.Provider value=\{density\}>/);
});

test("the backend and the front agree on the densities, the default and the schema", () => {
  const rust = readFileSync("src-tauri/src/preferences.rs", "utf8");
  const listed = /const DENSITIES: \[&str; (\d+)\] = \[([^\]]*)\];/.exec(rust);
  assert.ok(listed, "DENSITIES not found in preferences.rs");
  const ids = [...listed[2].matchAll(/"([a-z]+)"/g)].map((match) => match[1]);
  assert.deepEqual(ids, [...DENSITIES]);
  assert.equal(Number(listed[1]), ids.length);
  assert.match(rust, /const DEFAULT_DENSITY: &str = "compact";/);
  assert.match(rust, /SCHEMA_VERSION: u32 = 7;/);
  assert.match(rust, /fn v5_to_v6\(/);
  assert.match(
    rust,
    /const STEPS: \[Step; 7\] = \[\s*v0_to_v1,\s*v1_to_v2,\s*v2_to_v3,\s*v3_to_v4,\s*v4_to_v5,\s*v5_to_v6,\s*v6_to_v7,?\s*\];/,
  );
  assert.match(rust, /fn v6_to_v7\(/);
  // The workspace file (version 2) does not carry it: it stays on the machine.
  assert.doesNotMatch(readFileSync("src-tauri/src/workspace.rs", "utf8"), /density/);
});

test("the contract takes a density, and only one of the two", () => {
  const view = (density: unknown, extra: Record<string, unknown> = {}) => ({
    preferences: { ...DEFAULT_PREFERENCES, ...extra, density },
    schemaVersion: 6,
    migratedFrom: null,
    dropped: 0,
    problem: null,
    backup: null,
  });
  for (const density of DENSITIES)
    assert.equal(parsePreferences(view(density)).preferences.density, density);
  for (const forged of ["", "Compact", "dense", 30, null, undefined, ["compact"], { a: 1 }])
    assert.throws(
      () => parsePreferences(view(forged)),
      /Resposta de preferências inválida/,
      String(forged),
    );
  // A body without the field, or with one more, is not this schema.
  const missing = view("compact");
  delete (missing.preferences as Partial<typeof DEFAULT_PREFERENCES>).density;
  assert.throws(() => parsePreferences(missing), /inválida/);
  assert.throws(() => parsePreferences(view("compact", { zoom: 2 })), /inválida/);
});

test("both languages name each density, and the help says the heights the code uses", () => {
  const text = (language: string) => readFileSync(`src/lib/messages/${language}.ts`, "utf8");
  const names = { "pt-BR": ["Confortável", "Compacta"], en: ["Comfortable", "Compact"] } as const;
  for (const language of ["pt-BR", "en"] as const) {
    const messages = text(language);
    assert.match(messages, new RegExp(`"density.comfortable": "${names[language][0]}"`));
    assert.match(messages, new RegExp(`"density.compact": "${names[language][1]}"`));
    const help = /"appearance\.densityHelp":\s*"([^"]+)"/.exec(messages)?.[1] ?? "";
    assert.ok(help.includes(`${ROW_HEIGHTS.compact} px`), `${language}: ${help}`);
    assert.ok(help.includes(`${ROW_HEIGHTS.comfortable} px`), `${language}: ${help}`);
    assert.match(messages, /"appearance\.densityNow": "[^"]*\{height\} px/);
  }
});
