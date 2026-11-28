import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import { DEFAULT_PREFERENCES } from "../../src/lib/preferences-contract";
import type { PreferencesView } from "../../src/types";
import { installFixture } from "./fixture";

// The new shell, in the browser. The context rail at the left edge, the
// colour of the tabs, the status bar per context, the groups of the sidebar and the keys. IPC is
// the synthetic fixture ("reference-identity": two contexts named `prod` from two files); nothing
// here touches a cluster. Figures are also written to coverage/mel-26/frontend.jsonl.

const SHOTS = "coverage/capturas/MEL-26";
const PROD_A = JSON.stringify(["fixture-a/config", "prod"]);
const PROD_B = JSON.stringify(["fixture-b/config", "prod"]);
const LABEL_A = "prod · fixture-a/config";
const LABEL_B = "prod · fixture-b/config";

function record(measure: string, values: Record<string, unknown>) {
  fs.mkdirSync("coverage/mel-26", { recursive: true });
  fs.appendFileSync(
    "coverage/mel-26/frontend.jsonl",
    JSON.stringify({ measure, ...values, at: new Date().toISOString() }) + "\n",
  );
}

const marks: Partial<PreferencesView> = {
  preferences: {
    ...DEFAULT_PREFERENCES,
    connections: {
      [PROD_A]: { color: "orange", favorite: false },
      [PROD_B]: { color: "blue", favorite: true },
    },
  },
};

const rail = (page: Page) => page.getByRole("listbox", { name: "Trilho de contextos" });
const options = (page: Page) => rail(page).getByRole("option");
const chips = (page: Page) =>
  page.getByRole("list", { name: "Estado por contexto" }).getByRole("listitem");

async function connect(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row").first()).toBeVisible();
}

/** The computed colour a token has on the page, as `rgb(...)`, read through a probe element. */
async function tokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);
}

test("the rail takes the left edge: 72 px, then the sidebar, then the content, with no sideways scroll", async ({
  page,
}) => {
  await installFixture(page, "reference-identity", marks);
  await page.goto("/");
  await expect(rail(page)).toBeVisible();
  const railBox = await page.locator("#context-rail").boundingBox();
  const sidebarBox = await page.locator("#sidebar").boundingBox();
  const mainBox = await page.locator("#main-content").boundingBox();
  expect(railBox).not.toBeNull();
  expect(railBox!.x).toBe(0);
  expect(railBox!.width).toBe(72);
  expect(sidebarBox!.x).toBe(72);
  expect(sidebarBox!.width).toBe(216);
  expect(mainBox!.x).toBe(288);
  expect(railBox!.height).toBe(sidebarBox!.height);
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }));
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.inner);
  record("layout", { rail: railBox, sidebar: sidebarBox, main: mainBox, ...overflow });
});

test("each context is a tile with its own colour, a shape and its name in words, favourites first", async ({
  page,
}) => {
  await installFixture(page, "reference-identity", marks);
  await page.goto("/");
  await expect(options(page)).toHaveCount(2);
  // The starred blue one rises to the top; the names say colour, star and state in words.
  await expect(options(page).nth(0)).toHaveAccessibleName(
    new RegExp(`^${LABEL_B}, Azul, Favorita`),
  );
  await expect(options(page).nth(1)).toHaveAccessibleName(new RegExp(`^${LABEL_A}, Laranja`));
  await expect(options(page).nth(0).locator(".conn-swatch")).toHaveAttribute("data-color", "blue");
  await expect(options(page).nth(1).locator(".conn-swatch")).toHaveAttribute(
    "data-color",
    "orange",
  );
  const blue = await tokenColor(page, "--conn-blue");
  const orange = await tokenColor(page, "--conn-orange");
  const border = (index: number) =>
    options(page)
      .nth(index)
      .locator(".context-rail__tile")
      .evaluate((tile) => getComputedStyle(tile).borderTopColor);
  expect(await border(0)).toBe(blue);
  expect(await border(1)).toBe(orange);
  // The letters and the label are painted from attributes: the page has the name once, in the option.
  const tile = options(page).nth(1).locator(".context-rail__tile");
  await expect(tile).toHaveAttribute("data-monogram", "PF");
  expect(await tile.evaluate((node) => getComputedStyle(node, "::after").content)).toBe('"PF"');
  const label = options(page).nth(1).locator(".context-rail__name");
  expect(await label.evaluate((node) => getComputedStyle(node, "::after").content)).toBe(
    '"prod · fi…"',
  );
  // Neither the fixture's untrusted contexts nor a tile's colour hides the trouble: the warning shows.
  await expect(options(page).nth(0)).toHaveAccessibleName(/não confiado/);
  await expect(options(page).nth(0).locator('[data-icon="warning"]')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/trilho-de-contextos.png` });
});

test("the tab and the status bar carry the colour of the context, and a second context adds its own", async ({
  page,
}) => {
  await installFixture(page, "reference-identity", marks);
  await connect(page);
  const orange = await tokenColor(page, "--conn-orange");
  const blue = await tokenColor(page, "--conn-blue");

  // One context selected (the first, orange): the list tab has its colour on top.
  const listTab = page.getByRole("tab", { name: /^Pods · / }).locator("xpath=ancestor::span[1]");
  await expect(listTab).toHaveAttribute("data-color", "orange");
  expect(await listTab.evaluate((tab) => getComputedStyle(tab).borderTopColor)).toBe(orange);
  expect(await listTab.evaluate((tab) => getComputedStyle(tab).borderTopWidth)).toBe("3px");
  await expect(listTab.locator(".conn-swatch")).toHaveAttribute("data-color", "orange");
  await expect(page.getByRole("tab", { name: /^Pods · / })).toHaveAccessibleDescription("Laranja");
  // The name of the tab did not change with the colour.
  await expect(page.getByRole("tab", { name: /^Pods · / })).not.toHaveAccessibleName(/Laranja/);

  // The bar says the same of that context.
  await expect(chips(page)).toHaveCount(1);
  await expect(chips(page).first()).toContainText(LABEL_A);
  await expect(chips(page).first()).toContainText("respondeu");
  await expect(chips(page).first().locator(".conn-swatch")).toHaveAttribute("data-color", "orange");
  await expect(page.locator(".statusbar")).toContainText("1 de 1 conectados");

  // The second context is selected from the rail: two chips, the second says it is not trusted,
  // and the list tab has no one colour any more.
  await options(page).nth(0).click();
  await expect(options(page).nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(chips(page)).toHaveCount(2);
  await expect(chips(page).nth(1)).toContainText(LABEL_B);
  await expect(chips(page).nth(1)).toContainText("não confiado");
  await expect(chips(page).nth(1)).toHaveAttribute("data-attention", "true");
  await expect(chips(page).nth(1).locator('[data-icon="warning"]')).toBeVisible();
  await expect(listTab).not.toHaveAttribute("data-color", /.+/);
  expect(
    await chips(page)
      .nth(1)
      .locator(".conn-swatch")
      .evaluate((s) => getComputedStyle(s).color),
  ).toBe(blue);
  record("selection", {
    chips: await chips(page).allTextContents(),
    optionNames: await Promise.all(
      (await options(page).all()).map((option) => option.getAttribute("aria-label")),
    ),
  });
  await page.screenshot({ path: `${SHOTS}/casco-novo.png` });
});

test("an object opened from a coloured context gets a tab of that colour", async ({ page }) => {
  await installFixture(page, "reference-identity", marks);
  await connect(page);
  const orange = await tokenColor(page, "--conn-orange");
  await page.locator("tr.resource-table__row").first().dblclick();
  const objectTab = page.getByRole("tab", { name: /^pods\/api/ });
  await expect(objectTab).toBeVisible();
  const holder = objectTab.locator("xpath=ancestor::span[1]");
  await expect(holder).toHaveAttribute("data-color", "orange");
  expect(await holder.evaluate((tab) => getComputedStyle(tab).borderTopColor)).toBe(orange);
  await expect(objectTab).toHaveAccessibleDescription("Laranja");
  await page.screenshot({ path: `${SHOTS}/aba-colorida.png` });
});

test("the whole rail works from the keyboard: Alt+Shift+3, the arrows, Space, Tab to leave", async ({
  page,
}) => {
  await installFixture(page, "reference-identity", marks);
  await connect(page);
  await page.keyboard.press("Alt+Shift+3");
  // The tab stop of the rail is the selected context (the orange one, second in the list).
  await expect(options(page).nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(options(page).nth(0)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(options(page).nth(1)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(options(page).nth(0)).toBeFocused();
  await page.keyboard.press("End");
  await expect(options(page).nth(1)).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("Space");
  await expect(options(page).nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(chips(page)).toHaveCount(2);
  await page.keyboard.press("Enter");
  await expect(options(page).nth(0)).toHaveAttribute("aria-selected", "false");
  await expect(chips(page)).toHaveCount(1);
  // Only one stop of Tab in the rail: the next Tab leaves it for the sidebar.
  await page.keyboard.press("Tab");
  const place = await page.evaluate(() => ({
    inRail: Boolean(document.activeElement?.closest("#context-rail")),
    inSidebar: Boolean(document.activeElement?.closest("#sidebar")),
  }));
  expect(place).toEqual({ inRail: false, inSidebar: true });
  // And back with the shift key: the rail's one stop.
  await page.keyboard.press("Shift+Tab");
  await expect(options(page).nth(0)).toBeFocused();
});

test("the skip link reaches the rail, and the rail keeps its place when the preferences are open", async ({
  page,
}) => {
  await installFixture(page, "reference-identity", marks);
  await page.goto("/");
  // The links are on screen before the contexts are: the rail is only reachable once it has them.
  await expect(options(page).nth(1)).toHaveAttribute("tabindex", "0");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Ir para a barra lateral" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Ir para o trilho de contextos" })).toBeFocused();
  await page.keyboard.press("Enter");
  // The rail's one stop is the selected context (the orange one).
  await expect(options(page).nth(1)).toBeFocused();
  await page.keyboard.press("Control+,");
  await expect(page.getByRole("dialog", { name: "Preferências" })).toBeVisible();
  await expect(page.locator(".app__body")).toHaveAttribute("inert", "");
});

test("the resource list answers the arrows, and Tab still visits every item", async ({ page }) => {
  await installFixture(page, "reference-identity", marks);
  await page.goto("/");
  const first = page.locator(".resource-menu__items summary").first();
  await first.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".resource-menu__items .menu__item").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".resource-menu__items .menu__item").nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(first).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  expect(
    await first.evaluate((summary) => (summary.parentElement as HTMLDetailsElement).open),
  ).toBe(false);
  await page.keyboard.press("ArrowRight");
  expect(
    await first.evaluate((summary) => (summary.parentElement as HTMLDetailsElement).open),
  ).toBe(true);
  // Tab goes item by item, as it always did.
  await page.keyboard.press("Tab");
  await expect(page.locator(".resource-menu__items .menu__item").first()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator(".resource-menu__items .menu__item").nth(1)).toBeFocused();
});

test("the sidebar names its two groups, and every control it had is still in it", async ({
  page,
}) => {
  await installFixture(page, "reference-identity", marks);
  await page.goto("/");
  const sidebar = page.locator("#sidebar");
  const groups = sidebar.getByRole("group", { name: /^(Clusters|Explorar)$/ });
  await expect(groups).toHaveCount(2);
  await expect(groups.nth(0)).toHaveAccessibleName("Clusters");
  await expect(groups.nth(0).getByRole("heading", { name: "Contextos" })).toBeVisible();
  await expect(groups.nth(0).getByText("Aliases de ambiente")).toBeVisible();
  await expect(groups.nth(0).getByText("Cores e favoritos")).toBeVisible();
  await expect(groups.nth(0).getByRole("region", { name: "Conexões favoritas" })).toHaveCount(0);
  await expect(sidebar.getByRole("region", { name: "Conexões favoritas" })).toBeVisible();
  await expect(groups.nth(1)).toHaveAccessibleName("Explorar");
  await expect(groups.nth(1).getByRole("heading", { name: "Namespace" })).toBeVisible();
  await expect(groups.nth(1).getByRole("button", { name: "Pods" })).toBeVisible();
  await expect(sidebar.getByRole("navigation", { name: "Ferramentas" })).toBeVisible();
  for (const tool of [
    "kubectl",
    "Terminal",
    "Port-forwards",
    "Novo recurso",
    "Preferências",
    "Diagnóstico",
  ]) {
    await expect(sidebar.getByRole("navigation", { name: "Ferramentas" })).toContainText(tool);
  }
  await page.screenshot({ path: `${SHOTS}/barra-lateral-agrupada.png` });
});

test("in every theme the rail uses the theme's own tokens, the selection has a bar, and forced colours keep a border", async ({
  page,
}) => {
  await installFixture(page, "reference-identity", marks);
  await connect(page);
  for (const theme of ["dark", "light", "brown", "contrast"]) {
    await page.evaluate((name) => {
      document.documentElement.dataset.theme = name;
    }, theme);
    const tile = options(page).nth(1).locator(".context-rail__tile");
    expect(await tile.evaluate((node) => getComputedStyle(node).borderTopColor), theme).toBe(
      await tokenColor(page, "--conn-orange"),
    );
    // The selected context has a bar on its edge in the accent colour, besides the fill.
    const bar = await options(page)
      .nth(1)
      .evaluate((node) => getComputedStyle(node, "::before").backgroundColor);
    expect(bar, `${theme} bar`).toBe(await tokenColor(page, "--accent"));
    await expect(options(page).nth(1)).toHaveAttribute("aria-selected", "true");
    // A context that is not selected has neither.
    const none = await options(page)
      .nth(0)
      .evaluate((node) => getComputedStyle(node, "::before").content);
    expect(none, `${theme} no bar`).toBe("none");
  }
  await page.emulateMedia({ forcedColors: "active" });
  const forced = await options(page)
    .nth(1)
    .evaluate((node) => {
      const style = getComputedStyle(node);
      return { width: style.borderTopWidth, style: style.borderTopStyle };
    });
  expect(forced).toEqual({ width: "2px", style: "solid" });
});

test("sixty contexts scroll inside the rail and End brings the last one into view", async ({
  page,
}) => {
  await installFixture(page, "reference-identity", marks);
  await page.addInitScript(() => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = internals.invoke;
    internals.invoke = async (command, args) => {
      if (command !== "list_connections") return original(command, args);
      const rows = (await original(command, args)) as Record<string, unknown>[];
      const extra = Array.from({ length: 58 }, (_, index) => ({
        id: `extra-${index}`,
        name: `cluster-${String(index).padStart(2, "0")}`,
        source: "fixture-c/config",
        trusted: false,
        current: false,
      }));
      return [...rows, ...extra];
    };
  });
  await page.goto("/");
  await expect(options(page)).toHaveCount(60);
  const list = page.locator(".context-rail__list");
  const sizes = await list.evaluate((node) => ({
    client: node.clientHeight,
    scroll: node.scrollHeight,
  }));
  expect(sizes.scroll).toBeGreaterThan(sizes.client);
  // The page itself does not grow: the rail scrolls by itself.
  expect(
    await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight),
  ).toBe(true);
  await page.keyboard.press("Alt+Shift+3");
  await page.keyboard.press("End");
  const last = options(page).last();
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport();
  // One tab stop for sixty contexts.
  expect(
    await options(page).evaluateAll(
      (all) => all.filter((o) => (o as HTMLElement).tabIndex === 0).length,
    ),
  ).toBe(1);
  record("sixty-contexts", sizes);
});
