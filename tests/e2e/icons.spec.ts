import { test, expect, type Page } from "@playwright/test";
import { installFixture } from "./fixture";

// The icon set on the real screen, in the five themes. The fixture plays
// the IPC with synthetic data; nothing here touches a cluster. Icons are decoration or inside a
// control that has words; they draw with the colour of the text and read at 3:1 or more.

const SHOTS = "coverage/capturas/MEL-24";
const THEMES = ["light", "dark", "brown", "contrast"] as const;

async function connect(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
}

const setTheme = (page: Page, theme: string) =>
  page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);

/** What the screen has drawn, icon by icon (the browser's own numbers, not the source). */
type Drawn = {
  name: string;
  hidden: boolean;
  named: boolean;
  width: number;
  height: number;
  box: number;
  stroke: string;
  color: string;
  strokeWidth: string;
  visible: boolean;
  inactive: boolean;
  contrast: number;
  inControl: boolean;
  controlText: string;
  focusable: boolean;
};

async function drawnIcons(page: Page): Promise<Drawn[]> {
  return page.evaluate(() => {
    const parse = (value: string) => {
      const found = value.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0];
      return { r: found[0], g: found[1], b: found[2], a: found.length > 3 ? found[3] : 1 };
    };
    const light = (c: { r: number; g: number; b: number }) =>
      [c.r, c.g, c.b]
        .map((v) => v / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    return [...document.querySelectorAll("svg.icon")].map((svg) => {
      const style = getComputedStyle(svg);
      const layers: ReturnType<typeof parse>[] = [];
      for (let node: Element | null = svg; node; node = node.parentElement) {
        const layer = parse(getComputedStyle(node).backgroundColor);
        if (layer.a > 0) layers.push(layer);
        if (layer.a === 1) break;
      }
      let back = { r: 255, g: 255, b: 255 };
      for (const layer of layers.reverse()) {
        back = {
          r: layer.r * layer.a + back.r * (1 - layer.a),
          g: layer.g * layer.a + back.g * (1 - layer.a),
          b: layer.b * layer.a + back.b * (1 - layer.a),
        };
      }
      const [hi, lo] = [light(parse(style.stroke)), light(back)].sort((a, b) => b - a);
      const control = svg.closest("button, summary, a");
      const rect = svg.getBoundingClientRect();
      return {
        name: svg.getAttribute("data-icon") ?? "",
        hidden: svg.getAttribute("aria-hidden") === "true",
        named: svg.getAttribute("role") === "img" && !!svg.getAttribute("aria-label"),
        width: Number(svg.getAttribute("width")),
        height: Number(svg.getAttribute("height")),
        box: Math.round(rect.width * 100) / 100,
        stroke: style.stroke,
        color: getComputedStyle(svg.parentElement!).color,
        strokeWidth: style.strokeWidth,
        visible: rect.width > 0 && rect.height > 0,
        inactive:
          !!control &&
          (control.matches(":disabled") || control.getAttribute("aria-disabled") === "true"),
        contrast: (hi + 0.05) / (lo + 0.05),
        inControl: control !== null,
        controlText:
          (control?.getAttribute("aria-label") ?? "") + (control?.textContent ?? "").trim(),
        focusable: svg.hasAttribute("tabindex") || svg.getAttribute("focusable") !== "false",
      };
    });
  });
}

test("every icon on the screen is hidden from assistive technology or named, takes no focus, and sits inside a control that has words", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  // The closed "Ações dos contextos" holds two icons that are not rendered: open it, so they count.
  await page.getByText("Ações dos contextos", { exact: true }).click();
  const icons = await drawnIcons(page);
  expect(icons.length).toBeGreaterThanOrEqual(10);
  for (const icon of icons) {
    expect(icon.hidden !== icon.named, `${icon.name}: oculto ou com nome`).toBe(true);
    expect(icon.focusable, `${icon.name} não pode receber foco`).toBe(false);
    if (icon.inControl) {
      expect(icon.controlText, `${icon.name}: controle sem texto nem nome`).not.toBe("");
    }
  }
  // The names, by the browser's own accessibility computation: no icon-bearing control is unnamed.
  const controls = page.locator("button:has(svg.icon), summary:has(svg.icon)");
  const count = await controls.count();
  expect(count).toBeGreaterThanOrEqual(10);
  for (let index = 0; index < count; index++) {
    await expect(controls.nth(index)).toHaveAccessibleName(/\S/);
  }
  // Decoration is not announced: the accessibility tree has no image for any of them.
  expect(await page.getByRole("img").count()).toBe(0);
  // The set is on the screen: these are the icons the first screen draws.
  const found = new Set(icons.map((icon) => icon.name));
  for (const name of [
    "refresh",
    "filter",
    "columns",
    "chevron-down",
    "prompt",
    "terminal",
    "plug",
    "plus",
    "sliders",
    "pulse",
    "lock",
  ]) {
    expect(found.has(name), `falta o ícone ${name} na tela`).toBe(true);
  }
});

test("an icon is drawn at the size it declares, 12 px or more, and never stretched or squeezed by its control", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  for (const icon of await drawnIcons(page)) {
    expect(icon.visible).toBe(true);
    expect(icon.width).toBe(icon.height);
    expect(icon.width).toBeGreaterThanOrEqual(12);
    expect([12, 14, 16, 20, 24]).toContain(icon.width);
    expect(icon.box, `${icon.name}: ${icon.box}px desenhado, ${icon.width}px declarado`).toBe(
      icon.width,
    );
  }
});

test("in every theme the icons draw with the colour of their text, read at 3:1 or more (7:1 in Alto contraste) and the contrast theme draws them heavier", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  for (const theme of THEMES) {
    await setTheme(page, theme);
    const icons = await drawnIcons(page);
    expect(icons.length).toBeGreaterThanOrEqual(10);
    const floor = theme === "contrast" ? 7 : 3;
    for (const icon of icons) {
      expect(icon.stroke, `${theme}/${icon.name}: o traço usa a cor do texto`).toBe(icon.color);
      expect(icon.strokeWidth).toBe(theme === "contrast" ? "2.5px" : "2px");
      if (icon.inactive) continue;
      expect(
        icon.contrast,
        `${theme}/${icon.name}: ${icon.contrast.toFixed(2)}:1 abaixo de ${floor}:1`,
      ).toBeGreaterThanOrEqual(floor);
    }
    await page.screenshot({ path: `${SHOTS}/icones-${theme}.png` });
  }
});

test("with the system forced colours on, the icons keep their stroke and follow the text", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  await page.emulateMedia({ forcedColors: "active" });
  const icons = await drawnIcons(page);
  expect(icons.length).toBeGreaterThanOrEqual(10);
  for (const icon of icons) {
    expect(icon.stroke).not.toBe("none");
    expect(icon.stroke, `${icon.name} perdeu o traço`).toBe(icon.color);
  }
});

test("the sort arrow is an icon in the sorted header only, and it follows the direction announced by aria-sort", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  const header = page.getByRole("columnheader", { name: "Nome" });
  await expect(header.locator("svg.icon")).toHaveCount(0);
  await header.getByRole("button").click();
  await expect(header).toHaveAttribute("aria-sort", "ascending");
  await expect(header.locator('svg.icon[data-icon="arrow-up"]')).toHaveCount(1);
  await expect(header.locator("svg.icon")).toHaveCount(1);
  await header.getByRole("button").click();
  await expect(header).toHaveAttribute("aria-sort", "descending");
  await expect(header.locator('svg.icon[data-icon="arrow-down"]')).toHaveCount(1);
  // The other headers have no arrow, and the header's name is still its text.
  await expect(page.locator("thead svg.icon")).toHaveCount(1);
  await expect(page.getByRole("columnheader", { name: "Nome" })).toHaveCount(1);
});

test("the chevron of a menu turns when the menu opens, the tab close is an icon with a name, and the face badge is the small mascot", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  const contexts = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });
  const button = contexts.getByRole("button").first();
  const chevron = button.locator('svg.icon[data-icon="chevron-down"]');
  const turn = () => chevron.evaluate((svg) => getComputedStyle(svg).transform);
  const closed = await turn();
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const open = await turn();
  expect(open).not.toBe(closed);
  expect(open).toMatch(/^matrix\(-1, /); // a half turn
  // The check of a chosen context is an icon too.
  await expect(contexts.locator('svg.icon[data-icon="check"]').first()).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Port-forwards", exact: true }).click();
  const close = page.locator(".tabbar__close").first();
  await expect(close).toBeVisible();
  await expect(close.locator('svg.icon[data-icon="close"]')).toHaveCount(1);
  await expect(close).toHaveAccessibleName(/^Fechar /);
  expect((await close.boundingBox())!.width).toBeGreaterThanOrEqual(20);

  // The sidebar mascot (36 px) is the face-only badge: a round picture, not the full art.
  const small = page.locator(".sidebar__header img.mascot");
  expect(await small.getAttribute("src")).toMatch(/mascot-face/);
  expect(await small.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(256);
  await expect(small).toHaveAttribute("aria-hidden", "true");
  await page.screenshot({ path: `${SHOTS}/detalhe-icones.png` });
});

test("no icon or picture comes from outside the app", async ({ page }) => {
  const outside: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!/^(https?|wss?|ftp):/.test(url)) return;
    const { host } = new URL(url);
    if (host === "127.0.0.1:1425" || host.endsWith(".kaspersky-labs.com")) return;
    outside.push(url);
  });
  await installFixture(page);
  await connect(page);
  // Everything the screen draws is an element of the page: the icons are inline, with no file to fetch.
  expect(await page.locator("svg.icon use, svg.icon image").count()).toBe(0);
  expect(outside, `requests outside the app: ${outside.join(", ")}`).toEqual([]);
});
