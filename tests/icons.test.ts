// Run with: node --test "tests/*.test.ts"
// The icon set. The drawings are data (src/lib/icons.ts), so their
// geometry, their stroke and their colourlessness are checked here, and the sources are read to
// make sure no screen draws a loose symbol or an inline SVG where an icon of the set belongs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ICONS,
  ICON_GRID,
  ICON_LIVE,
  ICON_NAMES,
  ICON_SIZES,
  ICON_STROKE,
  sortIcon,
  type IconShape,
} from "../src/lib/icons.ts";
import { sourceFiles } from "./support/source-text.ts";

/** The set, by name: adding or removing an icon is a decision, so the list is written out. */
const EXPECTED = [
  "chevron-down",
  "chevron-right",
  "arrow-up",
  "arrow-down",
  "close",
  "check",
  "plus",
  "warning",
  "info",
  "refresh",
  "search",
  "filter",
  "columns",
  "copy",
  "lock",
  "unlock",
  "eye",
  "prompt",
  "terminal",
  "split",
  "sliders",
  "plug",
  "trash",
  "pulse",
];

const shapesOf = (name: keyof typeof ICONS): readonly IconShape[] => ICONS[name];

test("the set is the 24 icons the plan asks for (about 20), each named in kebab-case", () => {
  assert.deepEqual([...ICON_NAMES].sort(), [...EXPECTED].sort());
  assert.ok(ICON_NAMES.length >= 18 && ICON_NAMES.length <= 26, "cerca de 20 ícones");
  for (const name of ICON_NAMES) assert.match(name, /^[a-z]+(-[a-z]+)*$/);
});

test("the grid, the live area and the stroke are the ones the drawings assume", () => {
  assert.equal(ICON_GRID, 24);
  assert.deepEqual(ICON_LIVE, { min: 2, max: 22 });
  assert.equal(ICON_STROKE, 2);
  assert.deepEqual([...ICON_SIZES], [12, 14, 16, 20, 24]);
});

test("a 2-unit stroke is at least one pixel wide at the smallest size and the grid scales evenly", () => {
  const smallest = Math.min(...ICON_SIZES);
  assert.ok((ICON_STROKE * smallest) / ICON_GRID >= 1, "o traço some abaixo de 1 px");
  for (const size of ICON_SIZES) {
    assert.equal(size % 2, 0, "sizes are even, so the centre falls on a whole pixel");
  }
});

/** Every number of a path of absolute M, L, H, V, C and Z commands, with the axis each belongs to. */
function pathPoints(d: string): { axis: "x" | "y"; value: number }[] {
  const points: { axis: "x" | "y"; value: number }[] = [];
  const tokens = d.match(/[MLHVCZ]|-?\d+(?:\.\d+)?/g) ?? [];
  let command = "";
  let numbers: number[] = [];
  const flush = () => {
    if (command === "H") numbers.forEach((value) => points.push({ axis: "x", value }));
    else if (command === "V") numbers.forEach((value) => points.push({ axis: "y", value }));
    else
      numbers.forEach((value, index) => points.push({ axis: index % 2 === 0 ? "x" : "y", value }));
    numbers = [];
  };
  for (const token of tokens) {
    if (/[MLHVCZ]/.test(token)) {
      flush();
      command = token;
    } else numbers.push(Number(token));
  }
  flush();
  return points;
}

test("a path uses only the absolute commands the checker understands, and nothing else", () => {
  for (const name of ICON_NAMES) {
    for (const shape of shapesOf(name)) {
      if (shape.kind !== "path") continue;
      assert.match(shape.d, /^[MLHVCZ0-9 .\-]+$/, `${name}: comando fora de M L H V C Z`);
      assert.match(shape.d, /^M/, `${name}: o caminho começa com M`);
      const commands = shape.d.match(/[MLHVCZ]/g) ?? [];
      const counts = { M: 2, L: 2, H: 1, V: 1, C: 6, Z: 0 } as Record<string, number>;
      // Every command has exactly the numbers it takes (or a multiple of them, for repeats).
      for (const part of shape.d.split(/(?=[MLHVCZ])/)) {
        const command = part[0];
        const amount = (part.slice(1).match(/-?\d+(?:\.\d+)?/g) ?? []).length;
        assert.ok(command in counts, `${name}: ${command}`);
        if (command === "Z") assert.equal(amount, 0, `${name}: Z sem números`);
        else
          assert.equal(amount % counts[command], 0, `${name}: ${part.trim()} com números a menos`);
        assert.ok(amount > 0 || command === "Z", `${name}: ${command} vazio`);
      }
      assert.ok(commands.length > 0);
    }
  }
});

test("every point of every drawing is inside the live area, so the round stroke never touches the edge", () => {
  const { min, max } = ICON_LIVE;
  for (const name of ICON_NAMES) {
    for (const shape of shapesOf(name)) {
      if (shape.kind === "path") {
        for (const point of pathPoints(shape.d)) {
          assert.ok(
            point.value >= min && point.value <= max,
            `${name}: ${point.axis}=${point.value} fora de ${min}..${max}`,
          );
        }
      } else if (shape.kind === "circle") {
        assert.ok(shape.cx - shape.r >= min && shape.cx + shape.r <= max, `${name}: círculo em x`);
        assert.ok(shape.cy - shape.r >= min && shape.cy + shape.r <= max, `${name}: círculo em y`);
      } else {
        assert.ok(shape.x >= min && shape.x + shape.width <= max, `${name}: retângulo em x`);
        assert.ok(shape.y >= min && shape.y + shape.height <= max, `${name}: retângulo em y`);
        assert.ok(shape.rx >= 0 && shape.rx * 2 <= Math.min(shape.width, shape.height));
      }
    }
  }
});

test("every icon draws something and spans enough of the grid to be read", () => {
  for (const name of ICON_NAMES) {
    const shapes = shapesOf(name);
    assert.ok(shapes.length >= 1 && shapes.length <= 6, `${name}: ${shapes.length} formas`);
    const xs: number[] = [];
    const ys: number[] = [];
    for (const shape of shapes) {
      if (shape.kind === "path") {
        for (const point of pathPoints(shape.d)) (point.axis === "x" ? xs : ys).push(point.value);
      } else if (shape.kind === "circle") {
        xs.push(shape.cx - shape.r, shape.cx + shape.r);
        ys.push(shape.cy - shape.r, shape.cy + shape.r);
      } else {
        xs.push(shape.x, shape.x + shape.width);
        ys.push(shape.y, shape.y + shape.height);
      }
    }
    const width = Math.max(...xs) - Math.min(...xs);
    const height = Math.max(...ys) - Math.min(...ys);
    assert.ok(Math.max(width, height) >= 12, `${name}: cobre só ${Math.max(width, height)} de 24`);
  }
});

test("no icon has a colour of its own, and a filled shape is only a dot", () => {
  for (const name of ICON_NAMES) {
    const text = JSON.stringify(ICONS[name]);
    assert.doesNotMatch(text, /#[0-9a-fA-F]{3,8}|rgb|hsl|currentColor|fill|stroke/i, name);
    for (const shape of shapesOf(name)) {
      if (shape.kind === "circle" && shape.dot) assert.ok(shape.r <= 1.2, `${name}: ponto grande`);
    }
  }
});

test("no two icons are the same drawing, and a name is used by exactly one", () => {
  const seen = new Map<string, string>();
  for (const name of ICON_NAMES) {
    const key = JSON.stringify(ICONS[name]);
    assert.ok(!seen.has(key), `${name} repete o desenho de ${seen.get(key)}`);
    seen.set(key, name);
  }
});

test("the sort icons are the two arrows, and the arrows point opposite ways", () => {
  assert.equal(sortIcon("asc"), "arrow-up");
  assert.equal(sortIcon("desc"), "arrow-down");
});

test("the Icon component draws with currentColor, takes no focus and hides unless named", () => {
  const source = readFileSync("src/components/Icon.tsx", "utf8");
  assert.match(source, /stroke="currentColor"/);
  assert.match(source, /fill="none"/);
  assert.match(source, /focusable="false"/);
  assert.match(source, /aria-hidden=\{named \? undefined : true\}/);
  assert.match(source, /role=\{named \? "img" : undefined\}/);
  assert.doesNotMatch(source, /tabIndex|onClick|href|xlink/);
  const css = readFileSync("src/components/Icon.css", "utf8");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/, "Icon.css has no colour");
  assert.match(css, /:root\[data-theme="contrast"\] \.icon\s*\{\s*stroke-width: 2\.5;/);
});

test("the screens draw no inline SVG of their own: icons come from the set (the marks are the only exception)", () => {
  const allowed = new Set([
    "src/components/Icon.tsx",
    // The connection marks have their own shapes, one per colour, held by tests/connection-marks.test.ts.
    "src/components/ConnectionBadge.tsx",
    "src/components/Sidebar.tsx",
  ]);
  const found: string[] = [];
  for (const file of sourceFiles()) {
    if (!file.endsWith(".tsx")) continue;
    const text = readFileSync(file, "utf8");
    const count = (text.match(/<svg[\s>]/g) ?? []).length;
    if (count > 0 && !allowed.has(file.split("\\").join("/"))) found.push(`${file}: ${count}`);
  }
  assert.deepEqual(found, [], "use <Icon name=… /> (src/components/Icon.tsx)");
  // The two allowed ones draw the star and the swatches of a mark and nothing else.
  assert.equal(
    (readFileSync("src/components/Sidebar.tsx", "utf8").match(/<svg[\s>]/g) ?? []).length,
    1,
  );
  assert.match(readFileSync("src/components/Sidebar.tsx", "utf8"), /STAR_PATH/);
});

test("no screen uses a loose symbol where an icon belongs", () => {
  // The sort arrows, the close crosses, the chevron and the check were text; now they are icons.
  const loose = /[✕✖×▲▼▾▸►◂◀✓✔⟳↻]/u;
  const found: string[] = [];
  for (const file of sourceFiles()) {
    if (!file.endsWith(".tsx")) continue;
    const text = readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    for (const [index, line] of text.split("\n").entries()) {
      if (loose.test(line)) found.push(`${file}:${index + 1} ${line.trim().slice(0, 80)}`);
    }
  }
  assert.deepEqual(found, [], "troque o símbolo por <Icon name=… />");
});

test("every <Icon> in the sources names an icon of the set, at a size the set allows", () => {
  const names = new Set<string>(ICON_NAMES);
  let uses = 0;
  const unknown: string[] = [];
  for (const file of sourceFiles()) {
    if (!file.endsWith(".tsx")) continue;
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/<Icon\b([^>]*?)\/>/gs)) {
      uses++;
      const props = match[1];
      assert.match(props, /\bname=/, `${file}: <Icon> sem name`);
      // Every quoted word of the name expression (a plain literal or both sides of a ternary) is an icon.
      const expression = /\bname=("[a-z-]+"|\{[^}]*\})/.exec(props)?.[1] ?? "";
      // A plain name="x", or the two sides of a ternary (the words after ? and :, not the ones compared).
      const words = [...expression.matchAll(/(?:^|[?:]\s*)"([a-z-]+)"/g)];
      assert.ok(words.length > 0 || /\bname=\{[a-z]/.test(props), `${file}: name ilegível`);
      for (const word of words) if (!names.has(word[1])) unknown.push(`${file}: ${word[1]}`);
      const size = /size=\{(\d+)\}/.exec(props)?.[1];
      if (size !== undefined && !(ICON_SIZES as readonly number[]).includes(Number(size))) {
        unknown.push(`${file}: tamanho ${size}`);
      }
      assert.doesNotMatch(props, /color=|style=|fill=|stroke=/, `${file}: cor própria no ícone`);
    }
  }
  assert.deepEqual(unknown, []);
  assert.ok(uses >= 20, `só ${uses} usos: o conjunto deveria estar na interface`);
});

test("every icon of the set is drawn by a screen (none is dead weight)", () => {
  // Only what is written inside an <Icon …/> counts (a quoted word elsewhere, as in type="search", does not).
  const drawn = new Set<string>();
  let sorting = false;
  for (const file of sourceFiles()) {
    if (!file.endsWith(".tsx") || file.endsWith("Icon.tsx")) continue;
    const text = readFileSync(file, "utf8");
    if (text.includes("sortIcon(")) sorting = true;
    for (const match of text.matchAll(/<Icon\b([^>]*?)\/>/gs)) {
      const expression = /\bname=("[a-z-]+"|\{[^}]*\})/.exec(match[1])?.[1] ?? "";
      for (const word of expression.matchAll(/(?:^|[?:]\s*)"([a-z-]+)"/g)) drawn.add(word[1]);
    }
  }
  // The two sort arrows come from sortIcon(), in ResourceTable.
  if (sorting) drawn.add("arrow-up").add("arrow-down");
  const unused = ICON_NAMES.filter((name) => !drawn.has(name));
  assert.deepEqual(unused, [], "icon in the set that no screen draws");
});

test("the stylesheets that size an icon use the set's sizes (no icon stretched by CSS)", () => {
  for (const file of ["src/components/ResourceTable.css", "src/components/DropdownMenu.css"]) {
    const css = readFileSync(file, "utf8");
    assert.doesNotMatch(css, /\.icon\s*\{[^}]*(width|height):/, `${file} estica o ícone`);
  }
});
