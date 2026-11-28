import { test, expect, type Page } from "@playwright/test";
import { installFixture } from "./fixture";

// Colours and favourites of connections, through the real screen. IPC is the synthetic
// fixture (and its stand-in for the preferences file, which outlives a reload like the real one
// does); no cluster is involved. The "reference-identity" scenario has two contexts named `prod`
// that come from two different files, which is exactly what a mark must tell apart.

const PROD_A = JSON.stringify(["fixture-a/config", "prod"]);
const PROD_B = JSON.stringify(["fixture-b/config", "prod"]);
const SHOTS = "coverage/capturas/M14";

const contextMenu = (page: Page) =>
  page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });

const marksSection = (page: Page) =>
  page.locator("details.connection-marks").filter({ hasText: "Cores e favoritos" });

async function openMarks(page: Page) {
  const section = marksSection(page);
  await expect(section).toBeVisible();
  if ((await section.getAttribute("open")) === null) await section.locator("summary").click();
  return section;
}

/** The label of a context that shares its name with another: the name and where it comes from. */
const LABEL_A = "prod · fixture-a/config";
const LABEL_B = "prod · fixture-b/config";

test("a connection is starred and coloured in the sidebar, and only that one of two with the same name", async ({
  page,
}) => {
  const backend = await installFixture(page, "reference-identity");
  await page.goto("/");
  const section = await openMarks(page);
  await expect(section.locator(".connection-marks__row")).toHaveCount(2);

  // The rows reorder as soon as a star is set, so each control is found by its own name.
  await section.getByRole("button", { name: `Favorita: ${LABEL_B}` }).click();
  await section.getByRole("combobox", { name: `Cor de ${LABEL_B}` }).selectOption("red");

  await expect
    .poll(() => backend.state.preferences.connections[PROD_B])
    .toEqual({
      color: "red",
      favorite: true,
    });
  // The other `prod`, from another file, was not touched.
  expect(backend.state.preferences.connections[PROD_A]).toBeUndefined();
  expect(Object.keys(backend.state.preferences.connections)).toEqual([PROD_B]);

  // The marked one rises to the top of the marks list and the context menu, and is told apart by
  // text (not only by colour): its name has "Vermelho" and "Favorita".
  await expect(
    section
      .locator(".connection-marks__row")
      .first()
      .getByRole("button", { name: `Favorita: ${LABEL_B}` }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    section
      .locator(".connection-marks__row")
      .nth(1)
      .getByRole("button", { name: `Favorita: ${LABEL_A}` }),
  ).toHaveAttribute("aria-pressed", "false");

  const menu = contextMenu(page);
  await menu.getByRole("button").first().click();
  const items = menu.locator(".menu__item");
  await expect(items).toHaveCount(2);
  await expect(items.first()).toHaveAccessibleName(/prod · fixture-b\/config.*Vermelho, Favorita/);
  await expect(items.nth(1)).not.toContainText("Favorita");
  await expect(items.first().locator(".conn-swatch")).toHaveAttribute("data-color", "red");
  await expect(items.first().locator(".conn-star")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/m14-02-menu-de-contextos.png` });
});

test("the favourites are listed in the sidebar and selecting one picks its context", async ({
  page,
}) => {
  await installFixture(page, "reference-identity", {
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "pt-BR",
      theme: "system",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: {
        [PROD_B]: { color: "blue", favorite: true },
        [PROD_A]: { color: "orange", favorite: false },
      },
    },
  });
  await page.goto("/");
  const favorites = page.getByRole("region", { name: "Conexões favoritas" });
  await expect(favorites.getByRole("button")).toHaveCount(1);
  const favorite = favorites.getByRole("button").first();
  await expect(favorite).toContainText(LABEL_B);
  await expect(favorite).toContainText("Azul, Favorita");
  await expect(favorite).toHaveAttribute("aria-pressed", "false");
  const menu = contextMenu(page);
  await expect(menu.getByRole("button").first()).toContainText("1 contexto");

  // The first context (not starred) is selected from the start; the favourite adds its own.
  await favorite.click();
  await expect(favorite).toHaveAttribute("aria-pressed", "true");
  await expect(menu.getByRole("button").first()).toContainText("Todos os contextos");
  await favorites.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/m14-02-favoritas.png` });
  await menu.getByRole("button").first().click();
  // The menu agrees: the favourite is checked, and so is the context that was already selected.
  await expect(menu.locator(".menu__item").first()).toHaveAttribute("aria-pressed", "true");
  await expect(menu.locator(".menu__item").nth(1)).toHaveAttribute("aria-pressed", "true");

  // Clicking it again takes only the favourite out.
  await favorite.click();
  await expect(favorite).toHaveAttribute("aria-pressed", "false");
  // A click outside closed the menu; opening it again shows the new selection.
  await menu.getByRole("button").first().click();
  await expect(menu.locator(".menu__item").first()).toHaveAttribute("aria-pressed", "false");
  await expect(menu.locator(".menu__item").nth(1)).toHaveAttribute("aria-pressed", "true");
});

test("with no favourite the sidebar says so, and a colour alone does not make one", async ({
  page,
}) => {
  await installFixture(page, "reference-identity", {
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "pt-BR",
      theme: "system",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: { [PROD_A]: { color: "green", favorite: false } },
    },
  });
  await page.goto("/");
  const favorites = page.getByRole("region", { name: "Conexões favoritas" });
  await expect(favorites).toContainText("Nenhuma conexão favorita");
  await expect(favorites.getByRole("button")).toHaveCount(0);
});

test("marks outlive a reload, and the colour is told by shape and name, not only by hue", async ({
  page,
}) => {
  await installFixture(page, "reference-identity", {
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "pt-BR",
      theme: "system",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: {
        [PROD_A]: { color: "red", favorite: false },
        [PROD_B]: { color: "green", favorite: true },
      },
    },
  });
  await page.goto("/");
  await page.reload();
  const section = await openMarks(page);
  await expect(section.getByRole("combobox", { name: `Cor de ${LABEL_B}` })).toHaveValue("green");
  await expect(section.getByRole("combobox", { name: `Cor de ${LABEL_A}` })).toHaveValue("red");

  // Two different colours are two different shapes.
  const shapes = await page
    .locator(".connection-marks__controls .conn-swatch path")
    .evaluateAll((paths) => paths.map((path) => path.getAttribute("d")));
  expect(shapes).toHaveLength(2);
  expect(new Set(shapes).size).toBe(2);
  // And each swatch has its name as text for a screen reader.
  const names = await page.locator(".connection-marks__controls .conn-mark").allTextContents();
  expect(names.sort()).toEqual(["Verde", "Vermelho"]);
});

test("the swatches use the colour of the theme in use, in both themes", async ({ page }) => {
  await installFixture(page, "reference-identity", {
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "pt-BR",
      theme: "system",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: { [PROD_B]: { color: "blue", favorite: true } },
    },
  });
  const swatchColor = () =>
    page
      .locator(".favorite-connections .conn-swatch")
      .first()
      .evaluate((node) => getComputedStyle(node).color);

  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await expect(page.locator(".favorite-connections .conn-swatch")).toHaveCount(1);
  expect(await swatchColor()).toBe("rgb(106, 176, 255)");
  await openMarks(page);
  await page.screenshot({ path: `${SHOTS}/m14-02-barra-lateral-escuro.png` });

  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(swatchColor).toBe("rgb(26, 86, 184)");
  await page.screenshot({ path: `${SHOTS}/m14-02-barra-lateral-claro.png` });
});

test("the marks work from the keyboard alone", async ({ page }) => {
  const backend = await installFixture(page, "reference-identity");
  await page.goto("/");
  const section = await openMarks(page);
  const star = section.getByRole("button", { name: `Favorita: ${LABEL_A}` });
  await star.focus();
  await page.keyboard.press("Space");
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Tab");
  const select = section.getByRole("combobox", { name: `Cor de ${LABEL_A}` });
  await expect(select).toBeFocused();
  await select.selectOption({ label: "Roxo" });
  await expect
    .poll(() => backend.state.preferences.connections[PROD_A])
    .toEqual({ color: "purple", favorite: true });
  // Back to no colour and no star: the mark is forgotten, not kept empty.
  await select.selectOption({ label: "Sem cor" });
  await star.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => Object.keys(backend.state.preferences.connections)).toEqual([]);
});

test("Preferências lists the marks and takes each one back", async ({ page }) => {
  const backend = await installFixture(page, "reference-identity", {
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "pt-BR",
      theme: "system",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: {
        [PROD_A]: { color: "pink", favorite: true },
        [PROD_B]: { color: "teal", favorite: false },
      },
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Preferências" }).click();
  const tab = page.getByRole("region", { name: "Preferências" });
  await expect(
    tab.getByRole("heading", { name: "Cores e favoritos de conexão (2)" }),
  ).toBeVisible();
  const items = tab.locator("li").filter({ hasText: "fixture-a/config" });
  await expect(items).toContainText("Rosa, Favorita");
  await page.screenshot({ path: `${SHOTS}/m14-02-preferencias.png` });

  await tab.getByRole("button", { name: "Remover a cor e o favorito de prod" }).first().click();
  await expect(
    tab.getByRole("heading", { name: "Cores e favoritos de conexão (1)" }),
  ).toBeVisible();
  expect(backend.state.preferences.connections[PROD_A]).toBeUndefined();
  expect(backend.state.preferences.connections[PROD_B]).toEqual({ color: "teal", favorite: false });

  // "Restaurar padrões" takes the rest.
  await tab.getByRole("button", { name: "Restaurar padrões" }).click();
  await tab.getByRole("button", { name: "Confirmar restauração" }).click();
  await expect(
    tab.getByRole("heading", { name: "Cores e favoritos de conexão (0)" }),
  ).toBeVisible();
  expect(backend.state.preferences.connections).toEqual({});
});

test("a workspace carries the marks only when asked, and an imported one is previewed first", async ({
  page,
}) => {
  const backend = await installFixture(page, "reference-identity", {
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "pt-BR",
      theme: "system",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: { [PROD_A]: { color: "red", favorite: false } },
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Preferências" }).click();
  const tab = page.getByRole("region", { name: "Preferências" });

  const exportBlock = tab.getByRole("region", { name: "Exportar workspace" });
  const option = exportBlock.getByLabel(/Cores e favoritos de conexão/);
  await expect(option).not.toBeChecked();
  await expect(exportBlock).toContainText("caminho do kubeconfig");
  await exportBlock.getByRole("button", { name: "Exportar workspace…" }).click();
  await expect.poll(() => backend.workspace.exports.length).toBe(1);
  expect(backend.workspace.exports[0].sections.connections).toBe(false);
  await option.check();
  await exportBlock.getByRole("button", { name: "Exportar workspace…" }).click();
  await expect.poll(() => backend.workspace.exports.length).toBe(2);
  expect(backend.workspace.exports[1].sections.connections).toBe(true);

  backend.workspace.file = {
    connections: {
      [PROD_B]: { color: "purple", favorite: true },
      [PROD_A]: { color: "red", favorite: false },
    },
  };
  await tab.getByRole("button", { name: "Importar workspace…" }).click();
  const preview = tab.getByRole("region", { name: "Pré-visualização da importação" });
  const plan = preview.getByRole("region", { name: "Prévia de Cores e favoritos de conexão" });
  await expect(plan).toContainText("1 novo");
  await expect(plan).toContainText("1 já igual");
  await expect(plan).toContainText("Roxo, Favorita");
  // Nothing is applied before the preview is confirmed.
  expect(backend.state.preferences.connections[PROD_B]).toBeUndefined();
  await page.screenshot({ path: `${SHOTS}/m14-02-workspace-previa.png` });
  await preview.getByRole("button", { name: "Aplicar importação" }).click();
  await expect(tab.getByRole("status").filter({ hasText: "Workspace importado" })).toBeVisible();
  expect(backend.state.preferences.connections[PROD_B]).toEqual({
    color: "purple",
    favorite: true,
  });
  expect(backend.state.preferences.connections[PROD_A]).toEqual({ color: "red", favorite: false });
  // The sidebar is behind the dialog until it closes.
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("region", { name: "Conexões favoritas" }).getByRole("button"),
  ).toContainText("Roxo, Favorita");
});

test("a failed save is said aloud and the mark stays for the session", async ({ page }) => {
  const backend = await installFixture(page, "reference-identity", {
    problem: { kind: "save-failed", message: "Não foi possível salvar as preferências." },
  });
  await page.goto("/");
  const section = await openMarks(page);
  await expect(section.getByRole("alert")).toContainText("não foi possível salvá-la");
  await section.getByRole("button", { name: `Favorita: ${LABEL_A}` }).click();
  await expect(
    page.getByRole("region", { name: "Conexões favoritas" }).getByRole("button"),
  ).toHaveCount(1);
  expect(backend.state.preferences.connections[PROD_A]).toEqual({ color: null, favorite: true });
});

test("the whole marks section speaks English when the language is English", async ({ page }) => {
  await installFixture(page, "reference-identity", {
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "en",
      theme: "system",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: { [PROD_B]: { color: "yellow", favorite: true } },
    },
  });
  await page.goto("/");
  const favorites = page.getByRole("region", { name: "Favorite connections" });
  await expect(favorites.getByRole("button")).toContainText("Yellow, Favorite");
  await page.getByText("Colors and favorites").click();
  await expect(page.getByRole("combobox", { name: `Color of ${LABEL_B}` })).toHaveValue("yellow");
  await expect(page.getByRole("button", { name: `Favorite: ${LABEL_B}` })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});
