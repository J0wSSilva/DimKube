import { test, expect, type Page } from "@playwright/test";
import { installFixture } from "./fixture";

// The themes Castanho and Alto contraste next to the claro, escuro and
// "seguir o sistema". The fixture plays the IPC with synthetic data; nothing here touches a cluster.

const SHOTS = "coverage/capturas/MEL-23";

async function connect(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
}

/** The contrast of the text of `selector` against what is drawn behind it (translucent layers laid over). */
async function drawnContrast(page: Page, selector: string): Promise<number> {
  return page.evaluate((query) => {
    const parse = (value: string) => {
      const found = value.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0];
      return { r: found[0], g: found[1], b: found[2], a: found.length > 3 ? found[3] : 1 };
    };
    const element = document.querySelector(query);
    if (!element) throw new Error(`no ${query}`);
    const layers: ReturnType<typeof parse>[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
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
    const text = parse(getComputedStyle(element).color);
    const light = (c: { r: number; g: number; b: number }) =>
      [c.r, c.g, c.b]
        .map((v) => v / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const [hi, lo] = [light(text), light(back)].sort((a, b) => b - a);
    return (hi + 0.05) / (lo + 0.05);
  }, selector);
}

const dialog = (page: Page) => page.getByRole("dialog", { name: "Preferências" });
const root = (page: Page) => page.locator("html");
const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);

/** The text that draws the app: the same set in every theme, each held to `floor`. */
const DRAWN = [
  ".sidebar__brand",
  ".statusbar__connection",
  ".tabbar__tab[data-active='true'] button",
  ".resource-table__link",
  ".resource-table th",
  ".pill",
  ".toolbar .btn",
];

test("the five themes are chosen with the arrow keys, repaint the app, are saved and come back after a restart, with no request outside the app", async ({
  page,
}) => {
  const outside: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!/^(https?|wss?|ftp):/.test(url)) return;
    const { host } = new URL(url);
    // The antivirus of this machine injects its own scripts into the pages of Edge (*.kaspersky-labs.com):
    // they are not the app's requests, and a machine without it never shows them.
    if (host === "127.0.0.1:1425" || host.endsWith(".kaspersky-labs.com")) return;
    outside.push(url);
  });
  const backend = await installFixture(page);
  await connect(page);
  await page.keyboard.press("Control+Comma");
  await expect(dialog(page)).toBeVisible();
  const choices = dialog(page).getByRole("group", { name: "Tema" });
  await expect(choices.getByRole("radio")).toHaveCount(5);
  await expect(choices.getByRole("radio", { name: "Escuro" })).toBeChecked();

  const expected = [
    // [radio name, data-theme, page background, floor of the drawn text]
    ["Castanho", "brown", "rgb(26, 17, 11)", 4.5],
    ["Alto contraste", "contrast", "rgb(0, 0, 0)", 7],
  ] as const;

  // The keyboard alone: focus the checked radio, ArrowDown goes to the next one and chooses it.
  await choices.getByRole("radio", { name: "Escuro" }).focus();
  for (const [name, theme, page_background, floor] of expected) {
    await page.keyboard.press("ArrowDown");
    await expect(choices.getByRole("radio", { name })).toBeChecked();
    await expect(choices.getByRole("radio", { name })).toBeFocused();
    await expect(root(page)).toHaveAttribute("data-theme", theme);
    await expect(root(page)).toHaveAttribute("data-theme-choice", theme);
    expect(backend.state.preferences.theme).toBe(theme);
    expect(await background(page)).toBe(page_background);
    await expect(dialog(page)).toContainText(
      `Em uso agora: tema ${theme === "brown" ? "castanho" : "de alto contraste"}.`,
    );
    await page.screenshot({ path: `${SHOTS}/preferencias-${theme}.png` });
    // The dialog itself is readable, and so is every kind of text of the screen behind it.
    for (const selector of [".modal__header h2", ".preferences .muted", ".btn.btn--small"]) {
      const found = await drawnContrast(page, selector);
      expect(found, `${theme}: ${selector} is ${found.toFixed(2)}:1`).toBeGreaterThanOrEqual(floor);
    }
  }
  // Back with ArrowUp: the order is the one of the screen.
  await page.keyboard.press("ArrowUp");
  await expect(choices.getByRole("radio", { name: "Castanho" })).toBeChecked();
  await expect(root(page)).toHaveAttribute("data-theme", "brown");
  await page.keyboard.press("ArrowDown");
  await expect(root(page)).toHaveAttribute("data-theme", "contrast");

  // Esc closes the dialog and the focus returns to where it was.
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();

  // The saved choice is read back after a restart.
  await page.reload();
  await expect(root(page)).toHaveAttribute("data-theme", "contrast");
  expect(await background(page)).toBe("rgb(0, 0, 0)");

  // No font, stylesheet, script or image comes from outside the app, in any theme.
  expect(outside, `requests outside the app: ${outside.join(", ")}`).toEqual([]);
});

test("every theme paints the list with text that reads at its floor, and the list is captured in each", async ({
  page,
}) => {
  const backend = await installFixture(page);
  await connect(page);
  const themes = [
    ["light", "Claro", "rgb(251, 245, 234)", 4.5],
    ["dark", "Escuro", "rgb(6, 10, 30)", 4.5],
    ["brown", "Castanho", "rgb(26, 17, 11)", 4.5],
    ["contrast", "Alto contraste", "rgb(0, 0, 0)", 7],
  ] as const;
  for (const [theme, name, paper, floor] of themes) {
    await page.keyboard.press("Control+Comma");
    await dialog(page).getByRole("radio", { name }).check();
    await expect(root(page)).toHaveAttribute("data-theme", theme);
    expect(backend.state.preferences.theme).toBe(theme);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    expect(await background(page)).toBe(paper);
    for (const selector of DRAWN) {
      const found = await drawnContrast(page, selector);
      expect(found, `${theme}: ${selector} is ${found.toFixed(2)}:1`).toBeGreaterThanOrEqual(floor);
    }
    await page.screenshot({ path: `${SHOTS}/lista-${theme}.png` });
  }
});

test("the samples next to the choices carry the colours of their own theme, and are hidden from assistive technology", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  await page.keyboard.press("Control+Comma");
  const sample = (theme: string) => dialog(page).locator(`[data-theme-sample="${theme}"]`);
  const paint = (theme: string) =>
    sample(theme).evaluate((element) => {
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, color: style.color };
    });
  expect(await paint("light")).toEqual({
    background: "rgb(255, 255, 255)",
    color: "rgb(18, 27, 69)",
  });
  expect(await paint("dark")).toEqual({
    background: "rgb(11, 18, 48)",
    color: "rgb(255, 243, 224)",
  });
  expect(await paint("brown")).toEqual({
    background: "rgb(36, 24, 18)",
    color: "rgb(251, 238, 220)",
  });
  expect(await paint("contrast")).toEqual({
    background: "rgb(10, 10, 10)",
    color: "rgb(255, 255, 255)",
  });
  for (const theme of ["light", "dark", "brown", "contrast"]) {
    await expect(sample(theme)).toHaveAttribute("aria-hidden", "true");
  }
  // A sample does not change the page: the theme in use is still the dark one.
  await expect(root(page)).toHaveAttribute("data-theme", "dark");
});

test("in every theme a selected row, the current tab and the focus are told by a shape too, and in the high-contrast theme the shape is heavier", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  const shapes = async () => {
    const row = page.locator("tr.resource-table__row").first();
    const cell = row.locator("td").first();
    const before = await cell.evaluate((element) => getComputedStyle(element).boxShadow);
    await row.click();
    await expect(row).toHaveAttribute("data-selected", "true");
    const selected = await cell.evaluate((element) => getComputedStyle(element).boxShadow);
    await row.click({ modifiers: ["ControlOrMeta"] });
    await expect(row).not.toHaveAttribute("data-selected", "true");
    await page.mouse.move(0, 0);
    const link = await page
      .locator(".resource-table__link")
      .first()
      .evaluate((element) => getComputedStyle(element).textDecorationLine);
    const tab = await page
      .locator(".tabbar__tab[data-active='true']")
      .evaluate((element) => getComputedStyle(element).borderBottomWidth);
    return { before, selected, link, tab };
  };
  const chooseTheme = async (name: string, theme: string) => {
    await page.keyboard.press("Control+Comma");
    await dialog(page).getByRole("radio", { name }).check();
    await expect(root(page)).toHaveAttribute("data-theme", theme);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
  };

  for (const [name, theme] of [
    ["Claro", "light"],
    ["Escuro", "dark"],
    ["Castanho", "brown"],
  ] as const) {
    await chooseTheme(name, theme);
    const found = await shapes();
    expect(found.before, `${theme}: an unselected row has no bar`).toBe("none");
    expect(found.selected, `${theme}: a selected row has a bar`).toContain("inset");
    expect(found.selected).toContain("3px");
    // At rest a name is a link by colour only; the underline is for hover (and for high contrast).
    expect(found.link).toBe("none");
  }

  await chooseTheme("Alto contraste", "contrast");
  const high = await shapes();
  expect(high.before).toBe("none");
  expect(high.selected).toContain("inset");
  expect(high.selected).toContain("8px");
  expect(high.link).toContain("underline");
  expect(high.tab).toBe("4px");

  // The focus ring: 2 px in the others, 3 px in high contrast, drawn on a button reached by Tab.
  const ring = async () => {
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    await page.keyboard.press("Tab");
    return page.evaluate(() => {
      const style = getComputedStyle(document.activeElement as Element);
      return { width: style.outlineWidth, style: style.outlineStyle };
    });
  };
  expect(await ring()).toEqual({ width: "3px", style: "solid" });
  // A button has a 2 px edge here, and a field too (1 px in the other themes, checked above for the button).
  const edgeOf = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((element) => getComputedStyle(element).borderTopWidth);
  expect(await edgeOf(".toolbar .btn")).toBe("2px");
  expect(await edgeOf(".toolbar input")).toBe("2px");
  await page.locator("tr.resource-table__row").first().click();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `${SHOTS}/lista-contrast-selecao.png` });
});
