// Run with: node --test "tests/*.test.ts"
// The colours of both themes are measured here against WCAG 2.2 AA, and the stylesheets are checked
// for anything that would put a colour (or remove the focus ring) outside the tokens.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveTheme } from "../src/lib/theme.ts";
import { RESOLVED_THEMES, THEME_CHOICES } from "../src/lib/theme-choices.ts";

type Rgb = [number, number, number];
type Tokens = Record<string, string>;

const css = readFileSync("src/styles/tokens.css", "utf8");

/** The `--name: value` declarations of the block that starts with `selector`. */
function block(selector: string): Tokens {
  const start = css.indexOf(selector + " {");
  assert.ok(start >= 0, `no block for ${selector}`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  const tokens: Tokens = {};
  for (const match of body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g))
    tokens[match[1]] = match[2].trim();
  return tokens;
}

const SELECTORS = {
  dark: ':root,\n:root[data-theme="dark"],\n[data-theme-sample="dark"]',
  light: ':root[data-theme="light"],\n[data-theme-sample="light"]',
  brown: ':root[data-theme="brown"],\n[data-theme-sample="brown"]',
  contrast: ':root[data-theme="contrast"],\n[data-theme-sample="contrast"]',
} as const;
const dark: Tokens = { ...block(SELECTORS.dark) };
const light: Tokens = { ...dark, ...block(SELECTORS.light) };
const brown: Tokens = { ...dark, ...block(SELECTORS.brown) };
const contrast: Tokens = { ...dark, ...block(SELECTORS.contrast) };

function parse(value: string): { rgb: Rgb; alpha: number } {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: 1 };
  }
  const rgb = /^rgb\((\d+) (\d+) (\d+)(?: \/ (\d+)%)?\)$/.exec(value);
  assert.ok(rgb, `cannot read the colour ${value}`);
  return {
    rgb: [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])],
    alpha: rgb[4] === undefined ? 1 : Number(rgb[4]) / 100,
  };
}

const channel = (value: number) => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: Rgb) =>
  0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

/** A colour as it looks over a background (a token with transparency is laid over it). */
function over(tokens: Tokens, foreground: string, background: string): Rgb {
  const back = parse(tokens[background]);
  assert.equal(back.alpha, 1, `${background} must be opaque`);
  const front = parse(tokens[foreground]);
  return front.rgb.map((c, i) =>
    Math.round(c * front.alpha + back.rgb[i] * (1 - front.alpha)),
  ) as Rgb;
}

function ratio(tokens: Tokens, foreground: string, background: string, under = background): number {
  // `background` may itself be transparent (a tinted banner): lay it over `under` first.
  const back =
    background === under ? parse(tokens[background]).rgb : over(tokens, background, under);
  const front = over({ ...tokens, "--shown": rgbHex(back) }, foreground, "--shown");
  const [lighter, darker] = [luminance(front), luminance(back)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}
const rgbHex = (rgb: Rgb) => "#" + rgb.map((c) => c.toString(16).padStart(2, "0")).join("");

const SURFACES = ["--bg", "--surface", "--surface-2"];

/** The four themes and the floor each is held to for text (WCAG 2.2 AA is 4.5:1; "contrast" is AAA). */
const THEMES_MEASURED = [
  ["dark", dark, 4.5],
  ["light", light, 4.5],
  ["brown", brown, 4.5],
  ["contrast", contrast, 7],
] as const;

for (const [name, tokens, floor] of THEMES_MEASURED) {
  test(`${name}: body text, muted text and the accent read at ${floor}:1 or more on every surface`, () => {
    for (const surface of SURFACES) {
      for (const text of ["--text", "--text-muted", "--accent", "--warn", "--error", "--ok"]) {
        const found = ratio(tokens, text, surface);
        assert.ok(found >= floor, `${name}: ${text} on ${surface} is ${found.toFixed(2)}:1`);
      }
      // The main text has margin to spare: it is what most of the screen is made of.
      assert.ok(ratio(tokens, "--text", surface) >= 7, `${name}: --text on ${surface} under 7:1`);
    }
  });

  test(`${name}: text on the primary button and on the tinted banners reads at ${floor}:1 or more`, () => {
    const primary = ratio(tokens, "--accent-ink", "--accent");
    assert.ok(primary >= floor, `${name}: button text is ${primary.toFixed(2)}:1`);
    for (const surface of SURFACES) {
      for (const [tint, ink] of [
        ["--warn-weak", "--warn"],
        ["--warn-hover", "--warn"],
        ["--error-weak", "--error"],
        ["--accent-weak", "--accent"],
      ]) {
        for (const text of [ink, "--text", "--text-muted"]) {
          const found = ratio(tokens, text, tint, surface);
          assert.ok(
            found >= floor,
            `${name}: ${text} on ${tint} over ${surface} is ${found.toFixed(2)}:1`,
          );
        }
      }
    }
  });

  test(`${name}: the focus ring and the edge of a field stand out at 3:1 or more from what is around them`, () => {
    for (const surface of SURFACES) {
      const ring = ratio(tokens, "--accent", surface);
      assert.ok(ring >= 3, `${name}: focus ring on ${surface} is ${ring.toFixed(2)}:1`);
      const edge = ratio(tokens, "--control-border", surface);
      assert.ok(edge >= 3, `${name}: field edge on ${surface} is ${edge.toFixed(2)}:1`);
    }
  });
}

test("contrast: the decorative border is also drawn at 3:1 or more, and the field edge at 7:1", () => {
  for (const surface of SURFACES) {
    const border = ratio(contrast, "--border", surface);
    assert.ok(border >= 3, `contrast: --border on ${surface} is ${border.toFixed(2)}:1`);
    const edge = ratio(contrast, "--control-border", surface);
    assert.ok(edge >= 7, `contrast: --control-border on ${surface} is ${edge.toFixed(2)}:1`);
  }
});

// The palette of connection colours. Each is a mark drawn next to a name, so 3:1 would do for a
// graphic (WCAG 1.4.11); they are held to 4.5:1 so that they would also pass as the colour of text.
const CONNECTION_COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"];

for (const [name, tokens] of THEMES_MEASURED) {
  test(`${name}: every connection colour reads at 4.5:1 or more on every surface`, () => {
    for (const color of CONNECTION_COLORS) {
      assert.ok(`--conn-${color}` in tokens, `--conn-${color} is missing in ${name}`);
      for (const surface of SURFACES) {
        const found = ratio(tokens, `--conn-${color}`, surface);
        assert.ok(found >= 4.5, `${name}: --conn-${color} on ${surface} is ${found.toFixed(2)}:1`);
      }
    }
  });

  test(`${name}: the connection colours are told apart from each other`, () => {
    const values = CONNECTION_COLORS.map((color) => tokens[`--conn-${color}`]);
    assert.equal(new Set(values).size, values.length, "two colours of the palette are identical");
    // Opaque: a translucent swatch would change with what is behind it.
    for (const value of values) assert.match(value, /^#[0-9a-f]{6}$/i);
  });
}

test("brown and contrast redefine every colour of the surface, text and state, and leave the connection colours and the terminal alone", () => {
  const colours = Object.keys(dark).filter((token) => /^#|^rgb\(/.test(dark[token]));
  const own = (selector: string) => block(selector);
  for (const [name, selector] of [
    ["brown", SELECTORS.brown],
    ["contrast", SELECTORS.contrast],
  ] as const) {
    const defined = own(selector);
    for (const token of colours) {
      if (token === "--terminal-bg" || token.startsWith("--conn-")) {
        assert.ok(!(token in defined), `${name} redefines ${token}`);
        continue;
      }
      assert.ok(token in defined, `${token} is not redefined for ${name}`);
      assert.notEqual(defined[token], dark[token], `${token} is the same in dark and ${name}`);
      assert.notEqual(defined[token], block(SELECTORS.light)[token], `${token} is as in light`);
    }
    for (const token of Object.keys(defined))
      assert.ok(token in dark, `${token} only exists in ${name}`);
    assert.match(defined["--bg"], /^#[0-9a-f]{6}$/i);
  }
  // Two themes never share a page colour, or a choice would look like another.
  const pages = [dark, light, brown, contrast].map((tokens) => tokens["--bg"]);
  assert.equal(new Set(pages).size, 4);
});

test("every theme has a sample selector, and every sample is drawn from the same block as its theme", () => {
  for (const theme of ["dark", "light", "brown", "contrast"]) {
    assert.ok(
      css.includes(`[data-theme-sample="${theme}"]`),
      `no sample selector for the ${theme} theme`,
    );
  }
  const sampled = [...css.matchAll(/\[data-theme-sample="([a-z]+)"\]/g)].map((match) => match[1]);
  assert.equal(new Set(sampled).size, sampled.length, "a sample selector is repeated");
  assert.deepEqual([...sampled].sort(), ["brown", "contrast", "dark", "light"]);
});

test("the two original themes define the same tokens, and the light one changes every colour", () => {
  const lightOnly = block(':root[data-theme="light"],\n[data-theme-sample="light"]');
  const colours = Object.keys(dark).filter((token) => /^#|^rgb\(/.test(dark[token]));
  for (const token of colours) {
    if (token === "--terminal-bg") continue; // the terminal is dark in both themes, on purpose
    assert.ok(token in lightOnly, `${token} is not redefined for the light theme`);
    assert.notEqual(lightOnly[token], dark[token], `${token} is the same in both themes`);
  }
  for (const token of Object.keys(lightOnly))
    assert.ok(token in dark, `${token} only exists in light`);
  assert.ok(!("--terminal-bg" in lightOnly));
  assert.match(css, /color-scheme: dark/);
  assert.match(css, /color-scheme: light/);
});

function files(dir: string, pattern: RegExp, found: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, pattern, found);
    else if (pattern.test(name)) found.push(path);
  }
  return found;
}

test("no stylesheet or component holds a colour of its own: they all come from the tokens", () => {
  const literal = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\bhwb\(|\blab\(|\boklch\(/;
  for (const file of files("src", /\.(css|tsx)$/)) {
    if (file.endsWith("tokens.css")) continue;
    const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(text, literal, `${file} has a colour literal`);
  }
  // The one JavaScript place: the emulator's palette, dark in both themes.
  const terminal = readFileSync("src/lib/terminal.ts", "utf8");
  assert.match(terminal, /theme: \{ background: "#060a1a"/);
  const tokens = parse(dark["--terminal-bg"]);
  assert.equal(rgbHex(tokens.rgb), "#060a1a");
});

test("every variable the stylesheets use is defined, and none is defined twice in a theme", () => {
  const used = new Set<string>();
  for (const file of files("src", /\.(css|tsx)$/)) {
    for (const match of readFileSync(file, "utf8").matchAll(/var\((--[a-z0-9-]+)/g))
      used.add(match[1]);
  }
  // The type scale and the density have blocks of their own; tests/typography.test.ts measures them.
  const defined: Tokens = {
    ...dark,
    ...block(":root"),
    ...block(':root,\n:root[data-density="compact"]'),
    ...block(':root[data-density="comfortable"]'),
  };
  for (const token of used) assert.ok(token in defined, `${token} is used but not defined`);
  for (const selector of Object.values(SELECTORS)) {
    const start = css.indexOf(selector + " {");
    const body = css.slice(start, css.indexOf("}", start));
    const names = [...body.matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]);
    assert.equal(new Set(names).size, names.length, `${selector} repeats a token`);
  }
});

test("nothing removes the keyboard focus ring, and the ring survives forced-colors mode", () => {
  assert.match(css, /:focus-visible\s*\{\s*outline: 2px solid var\(--accent\);/);
  assert.match(css, /@media \(forced-colors: active\)[\s\S]*:focus-visible[\s\S]*Highlight/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  for (const file of files("src", /\.(css|tsx)$/)) {
    const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(text, /outline\s*:\s*(none|0)\b/, `${file} removes the outline`);
    assert.doesNotMatch(text, /outline-style\s*:\s*none/, `${file} removes the outline`);
  }
  // A custom focus style, where there is one, still draws something visible.
  for (const file of files("src", /\.css$/)) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/:focus(?:-visible)?[^{]*\{([^}]*)\}/g)) {
      assert.match(
        match[1],
        /outline|box-shadow|border/,
        `${file}: a :focus rule that draws nothing`,
      );
    }
  }
});

test("the page is delivered in the app's language and starts on a known theme", () => {
  const html = readFileSync("index.html", "utf8");
  assert.match(html, /<html lang="pt-BR">/);
  assert.equal(resolveTheme("system", true), "light");
  assert.equal(resolveTheme("system", false), "dark");
  assert.equal(resolveTheme("light", false), "light");
  assert.equal(resolveTheme("dark", true), "dark");
});

test("a fixed choice resolves to itself whatever the system says, and only 'system' follows it", () => {
  for (const systemIsLight of [true, false]) {
    assert.equal(resolveTheme("brown", systemIsLight), "brown");
    assert.equal(resolveTheme("contrast", systemIsLight), "contrast");
  }
  for (const choice of THEME_CHOICES) {
    const resolved = resolveTheme(choice, false);
    assert.ok((RESOLVED_THEMES as readonly string[]).includes(resolved), choice);
    // "system" is never painted: it is always one of the others.
    assert.notEqual(resolved as string, "system");
  }
});

test("the choices are the same in the screen, the backend and the messages", () => {
  assert.deepEqual([...THEME_CHOICES], ["system", "light", "dark", "brown", "contrast"]);
  assert.deepEqual([...RESOLVED_THEMES], ["light", "dark", "brown", "contrast"]);
  const rust = readFileSync("src-tauri/src/preferences.rs", "utf8");
  const listed = /const THEMES: \[&str; (\d+)\] = \[([^\]]*)\];/.exec(rust);
  assert.ok(listed, "THEMES not found in preferences.rs");
  const ids = [...listed[2].matchAll(/"([a-z]+)"/g)].map((match) => match[1]);
  assert.deepEqual(ids, [...THEME_CHOICES]);
  assert.equal(Number(listed[1]), ids.length);
  assert.match(rust, /SCHEMA_VERSION: u32 = 7;/);
  for (const language of ["pt-BR", "en"]) {
    const messages = readFileSync(`src/lib/messages/${language}.ts`, "utf8");
    for (const choice of THEME_CHOICES)
      assert.match(
        messages,
        new RegExp(`"theme\\.${choice}":`),
        `${language} lacks theme.${choice}`,
      );
  }
  // Every painted theme has its block in the stylesheet.
  for (const theme of RESOLVED_THEMES)
    assert.ok(css.includes(`:root[data-theme="${theme}"]`), `no block for ${theme}`);
});

/** The part of tokens.css after the colour blocks: the shapes that stand beside colour in "contrast". */
const cues = css.slice(css.indexOf("/*\n * Alto contraste: what colour tells"));

test("in the high-contrast theme state is also told by a shape, never by colour alone", () => {
  assert.ok(cues.length > 200, "the high-contrast shapes are missing");
  // Focus: thicker ring.
  assert.match(cues, /:root\[data-theme="contrast"\] :focus-visible\s*\{\s*outline-width: 3px;/);
  // Fields and buttons: a heavier edge.
  assert.match(cues, /\.btn\s*\{\s*border-width: 2px;/);
  // Links: underlined all the time, not only on hover.
  assert.match(cues, /\.resource-table__link,[\s\S]*?\{\s*text-decoration: underline;/);
  // A selected row: a wide bar on its edge. A current tab: a thick bar and an underline.
  assert.match(
    cues,
    /\[data-selected\] > td:first-child\s*\{\s*box-shadow: inset 8px 0 0 var\(--text\);/,
  );
  assert.match(cues, /\.tabbar__tab\[data-active="true"\]\s*\{\s*border-bottom-width: 4px;/);
  assert.match(cues, /text-decoration-thickness: 2px;/);
  assert.match(cues, /\.log-hist__bar\[aria-pressed="true"\]\s*\{\s*border-width: 3px;/);
  // No colour of its own: every colour comes from a token.
  const literal = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\bhwb\(|\blab\(|\boklch\(/;
  const withoutComments = cues.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(withoutComments, literal);
  // The ring is still the accent, and the system's high-contrast mode keeps its own ring.
  assert.match(css, /@media \(forced-colors: active\)[\s\S]*Highlight/);
});

test("a selected row has a bar as well as a tint in every theme (WCAG 1.4.1)", () => {
  const table = readFileSync("src/components/ResourceTable.css", "utf8");
  assert.match(
    table,
    /\.resource-table__row\[data-selected\] > td:first-child\s*\{\s*box-shadow: inset 3px 0 0 var\(--accent\);/,
  );
});
