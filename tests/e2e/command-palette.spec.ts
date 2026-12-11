import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import { DEFAULT_PREFERENCES } from "../../src/lib/preferences-contract";
import { installFixture, type FixtureWindow } from "./fixture";

// The command palette, the keyboard help and "G then a key", in the
// browser and with the keyboard only. IPC is the synthetic fixture; nothing here touches a cluster.
// Figures are also written to coverage/mel-28/frontend.jsonl.

const SHOTS = "coverage/capturas/MEL-28";
const PROD = JSON.stringify(["fixture-a/config", "prod"]);

function record(measure: string, values: Record<string, unknown>) {
  fs.mkdirSync("coverage/mel-28", { recursive: true });
  fs.appendFileSync(
    "coverage/mel-28/frontend.jsonl",
    JSON.stringify({ measure, ...values, at: new Date().toISOString() }) + "\n",
  );
}

async function connect(page: Page, mode: "protected" | "readonly" | null = null) {
  const backend = await installFixture(page);
  if (mode) {
    backend.state.preferences.protection[PROD] = mode;
    backend.guard.ids = { [PROD]: "connection-a" };
  }
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  return backend;
}

const palette = (page: Page) => page.getByRole("dialog", { name: "Paleta de comandos" });
const field = (page: Page) => page.getByRole("combobox", { name: "Digite o nome de um comando" });
const help = (page: Page) => page.getByRole("dialog", { name: "Atalhos de teclado" });
const hint = (page: Page) => page.locator("[data-sequence-hint]");
const root = (page: Page) => page.locator("html");

async function openPalette(page: Page) {
  await page.keyboard.press("Control+Shift+P");
  await expect(palette(page)).toBeVisible();
  await expect(field(page)).toBeFocused();
}

const requests = (page: Page, pattern: RegExp) =>
  page.evaluate(
    (source) =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .filter((request) => new RegExp(source).test(request.command))
        .map((request) => [request.command, request.args.dryRun ?? null]),
    pattern.source,
  );
const WRITES =
  /^(create_resource|apply_|delete_|scale_|restart_|rollback_|create_job|terminal_open|port_forward_open)/;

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

test("the palette opens with the keyboard, finds a command, runs it, and Esc gives the focus back", async ({
  page,
}) => {
  const outside: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!/^(https?|wss?|ftp):/.test(url)) return;
    const { host } = new URL(url);
    if (host === "127.0.0.1:1425" || host.endsWith(".kaspersky-labs.com")) return;
    outside.push(url);
  });
  await connect(page);
  // From inside a text field too: the combination has Ctrl.
  await page.locator(".toolbar__search").focus();
  await openPalette(page);
  await expect(palette(page)).toHaveAttribute("aria-modal", "true");
  await expect(field(page)).toHaveAttribute("aria-expanded", "true");
  // The page behind cannot be reached.
  await expect(page.locator(".app__body")).toHaveAttribute("inert", "");
  // One context in the fixture: no context commands, so four groups.
  await expect(page.getByRole("listbox", { name: "Comandos" }).getByRole("group")).toHaveCount(4);
  await page.screenshot({ path: `${SHOTS}/paleta-aberta.png` });

  await page.keyboard.type("saude");
  const options = page.getByRole("listbox", { name: "Comandos" }).getByRole("option");
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText("Ir para Saúde");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await expect(field(page)).toHaveAttribute(
    "aria-activedescendant",
    (await options.first().getAttribute("id")) ?? "",
  );
  await page.screenshot({ path: `${SHOTS}/paleta-busca-saude.png` });
  await page.keyboard.press("Enter");
  await expect(palette(page)).toBeHidden();
  await expect(page.getByRole("tab", { name: "Saúde" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#health-tab")).toBeFocused();
  await expect(page.locator("[data-palette-note]")).toHaveText("Ir para Saúde: feito.");

  // Esc closes and the focus returns to what had it.
  await openPalette(page);
  await page.keyboard.press("Escape");
  await expect(palette(page)).toBeHidden();
  await expect(page.locator("#health-tab")).toBeFocused();
  await expect(page.locator(".app__body")).not.toHaveAttribute("inert", "");
  expect(outside, `requests outside the app: ${outside.join(", ")}`).toEqual([]);
});

test("the arrows wrap, PageDown jumps, and Tab never leaves the field", async ({ page }) => {
  await connect(page);
  await openPalette(page);
  const options = page.getByRole("listbox", { name: "Comandos" }).getByRole("option");
  const total = await options.count();
  expect(total).toBeGreaterThan(40);
  const selected = async () =>
    options.evaluateAll((list) =>
      list.findIndex((o) => o.getAttribute("aria-selected") === "true"),
    );
  expect(await selected()).toBe(0);
  await page.keyboard.press("ArrowUp");
  expect(await selected()).toBe(total - 1);
  await page.keyboard.press("ArrowDown");
  expect(await selected()).toBe(0);
  await page.keyboard.press("PageDown");
  expect(await selected()).toBe(8);
  await page.keyboard.press("PageUp");
  expect(await selected()).toBe(0);
  for (const key of ["Tab", "Tab", "Shift+Tab", "Tab"]) {
    await page.keyboard.press(key);
    await expect(field(page)).toBeFocused();
  }
  // The selected row stays inside the scrolling list.
  await page.keyboard.press("End").catch(() => undefined);
  for (let step = 0; step < 30; step++) await page.keyboard.press("ArrowDown");
  const inside = await page.evaluate(() => {
    const row = document.querySelector<HTMLElement>('.palette [aria-selected="true"]')!;
    const box = row.getBoundingClientRect();
    const list = document.querySelector<HTMLElement>(".palette__list")!.getBoundingClientRect();
    return box.top >= list.top - 1 && box.bottom <= list.bottom + 1;
  });
  expect(inside).toBe(true);
});

test("a resource and a theme by name, from the palette", async ({ page }) => {
  const backend = await connect(page);
  await openPalette(page);
  await page.keyboard.type("deployments");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: /^Deployments/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.locator("#namespace-tab")).toBeFocused();

  await openPalette(page);
  await page.keyboard.type("alto contraste");
  await page.screenshot({ path: `${SHOTS}/paleta-tema.png` });
  await page.keyboard.press("Enter");
  await expect(root(page)).toHaveAttribute("data-theme", "contrast");
  expect(backend.state.preferences.theme).toBe("contrast");

  await openPalette(page);
  await page.keyboard.type("tema");
  const inUse = page.getByRole("option", { name: /em uso/ });
  await expect(inUse).toHaveCount(1);
  await expect(inUse).toContainText("Tema: Alto contraste");
  await page.keyboard.press("Escape");
});

test("two contexts: the palette picks one or adds one, in the order of the kubeconfig", async ({
  page,
}) => {
  await installFixture(page, "reference-identity", {
    preferences: { ...structuredClone(DEFAULT_PREFERENCES) },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row").first()).toBeVisible();
  const rail = page.getByRole("listbox", { name: "Trilho de contextos" }).getByRole("option");
  const selected = () =>
    rail.evaluateAll(
      (list) => list.filter((o) => o.getAttribute("aria-selected") === "true").length,
    );
  expect(await selected()).toBe(1);
  await openPalette(page);
  await page.keyboard.type("fixture-b");
  const options = page.getByRole("listbox", { name: "Comandos" }).getByRole("option");
  await expect(options).toHaveCount(2);
  await expect(options.nth(0)).toContainText("Só o contexto prod · fixture-b/config");
  await expect(options.nth(1)).toContainText(
    "Incluir o contexto prod · fixture-b/config na seleção",
  );
  await page.screenshot({ path: `${SHOTS}/paleta-contextos.png` });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect.poll(selected).toBe(2);
  await expect(page.getByRole("option", { name: /fixture-b/ }).first()).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await openPalette(page);
  await page.keyboard.type("fixture-b");
  await expect(options.nth(0)).toContainText("Só o contexto prod · fixture-b/config");
  await expect(options.nth(1)).toContainText("Tirar o contexto prod · fixture-b/config da seleção");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect.poll(selected).toBe(1);
  await expect(rail.filter({ has: page.locator("[data-label]") }).first()).toBeVisible();
  await expect(page.getByRole("option", { name: /fixture-b/ }).first()).toHaveAttribute(
    "aria-selected",
    "false",
  );
});

test("every theme paints the palette with text that reads at its floor", async ({ page }) => {
  await connect(page);
  const themes = [
    ["light", "Claro", 4.5],
    ["dark", "Escuro", 4.5],
    ["brown", "Castanho", 4.5],
    ["contrast", "Alto contraste", 7],
  ] as const;
  for (const [theme, name, floor] of themes) {
    await openPalette(page);
    await page.keyboard.type(`tema: ${name}`);
    await page.keyboard.press("Enter");
    await expect(root(page)).toHaveAttribute("data-theme", theme);
    await openPalette(page);
    // Move off the first row so the text of a selected and of a plain row are both on screen.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    const figures: Record<string, number> = {};
    for (const selector of [
      ".palette__input",
      ".palette__label",
      ".palette__note",
      ".palette__heading",
      ".palette__status",
      ".palette__hint",
      ".palette__option kbd",
      '.palette__option[data-active="true"] .palette__label',
    ]) {
      const found = await drawnContrast(page, selector);
      figures[selector] = Number(found.toFixed(2));
      expect(found, `${theme}: ${selector} is ${found.toFixed(2)}:1`).toBeGreaterThanOrEqual(floor);
    }
    // The focus ring of the field is drawn (3 px in high contrast) and the selected row has a bar.
    const ring = await field(page).evaluate((element) => {
      const style = getComputedStyle(element);
      return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
    });
    expect(ring.style).not.toBe("none");
    expect(ring.width).toBeGreaterThanOrEqual(theme === "contrast" ? 3 : 2);
    const bar = await page.locator('.palette__option[data-active="true"]').evaluate((element) => {
      const style = getComputedStyle(element, "::before");
      return { width: parseFloat(style.width), content: style.content };
    });
    expect(bar.width).toBeGreaterThanOrEqual(theme === "contrast" ? 8 : 3);
    record("palette-contrast", { theme, floor, ring: ring.width, bar: bar.width, figures });
    await page.screenshot({ path: `${SHOTS}/paleta-${theme}.png` });
    await page.keyboard.press("Escape");
  }
});

test("the keyboard help lists the combinations, the sequences and the palette keys, and Esc gives the focus back", async ({
  page,
}) => {
  await connect(page);
  await page.locator("#namespace-tab").focus();
  await page.keyboard.press("F1");
  await expect(help(page)).toBeVisible();
  await expect(help(page).getByRole("table")).toHaveCount(3);
  await expect(
    help(page).getByRole("row", { name: /Abrir a paleta de comandos Ctrl\+Shift\+P/ }),
  ).toBeVisible();
  const sequences = help(page).locator("[data-help=sequences]");
  await expect(sequences.getByRole("row")).toHaveCount(17);
  await expect(sequences.getByRole("row", { name: /Ir para Saúde G depois H/ })).toBeVisible();
  await expect(help(page)).toContainText("Nenhum atalho nem comando altera um cluster sozinho");
  await page.screenshot({ path: `${SHOTS}/ajuda-de-atalhos.png` });
  // The focus is held in the dialog.
  for (let step = 0; step < 6; step++) {
    await page.keyboard.press("Tab");
    expect(await help(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(help(page)).toBeHidden();
  await expect(page.locator("#namespace-tab")).toBeFocused();

  // From the palette too.
  await openPalette(page);
  await page.keyboard.type("ajuda");
  await page.keyboard.press("Enter");
  await expect(help(page)).toBeVisible();
  // The palette opens it from an effect, so the dialog is in the page a moment before it holds the
  // focus and listens for Esc (the same effect does both); Esc pressed in between is lost.
  await expect(help(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(help(page)).toBeHidden();
});

test("G then a key goes there: with the hint, by Esc cancelled, never inside a field", async ({
  page,
}) => {
  await connect(page);
  // Resource lists.
  await page.keyboard.press("g");
  await expect(hint(page)).toBeVisible();
  await expect(hint(page)).toContainText("G … escolha a segunda tecla (Esc cancela)");
  await expect(hint(page).getByRole("listitem")).toHaveCount(16);
  await page.screenshot({ path: `${SHOTS}/g-depois-tecla-dica.png` });
  await page.keyboard.press("d");
  await expect(hint(page)).toBeHidden();
  await expect(page.getByRole("tab", { name: /^Deployments/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("g");
  await page.keyboard.press("h");
  await expect(page.locator("#health-tab")).toBeFocused();
  await page.keyboard.press("g");
  await page.keyboard.press("l");
  await expect(page.locator("#namespace-tab")).toBeFocused();
  await page.keyboard.press("g");
  await page.keyboard.press("c");
  await expect(page.locator("#context-rail").locator('[role="option"]:focus')).toHaveCount(1);
  await page.keyboard.press("g");
  await page.keyboard.press("b");
  expect(await page.locator("#sidebar").evaluate((el) => el.contains(document.activeElement))).toBe(
    true,
  );
  await page.keyboard.press("g");
  await page.keyboard.press("k");
  await expect(page.getByRole("tab", { name: "Console kubectl" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("g");
  await page.keyboard.press(",");
  await expect(page.getByRole("dialog", { name: "Preferências" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Esc cancels; another key cancels and does its job; Control with the key is not the key.
  await page.keyboard.press("g");
  await page.keyboard.press("Escape");
  await expect(hint(page)).toBeHidden();
  await page.keyboard.press("h");
  await expect(page.getByRole("tab", { name: "Saúde", selected: true })).toHaveCount(0);
  await page.keyboard.press("g");
  await page.keyboard.press("Control+h");
  await expect(hint(page)).toBeHidden();
  // Two seconds with no second key.
  await page.keyboard.press("g");
  await expect(hint(page)).toBeVisible();
  await expect(hint(page)).toBeHidden({ timeout: 4000 });

  // In a text field the letter is just a letter.
  const search = page.locator(".toolbar__search");
  await page
    .getByRole("tab", { name: /^Deployments|Pods/ })
    .first()
    .click();
  await search.focus();
  await page.keyboard.type("gh");
  await expect(search).toHaveValue("gh");
  await expect(hint(page)).toBeHidden();
  expect(await requests(page, WRITES)).toEqual([]);
});

test("the first key moves to Alt+G in Preferences, and the bare letter stops being a shortcut", async ({
  page,
}) => {
  const backend = await connect(page);
  await page.keyboard.press("Control+Comma");
  const prefs = page.getByRole("dialog", { name: "Preferências" });
  await prefs.getByRole("button", { name: "Atalhos", exact: true }).click();
  const row = prefs.locator('tr[data-action="go-prefix"]');
  await expect(row).toContainText("Começar “G depois uma tecla”");
  await expect(row.locator("kbd")).toHaveText("G");
  // Bare G is the default; another bare letter is not allowed for any other action, but a plain
  // letter is for this one, so capturing "Alt+G" is the way to see it move.
  await row.getByRole("button", { name: /^Alterar o atalho de/ }).click();
  await page.keyboard.press("Alt+g");
  await expect(row.locator("kbd")).toHaveText("Alt+G");
  expect(backend.state.preferences.shortcuts["go-prefix"]).toBe("Alt+G");
  await page.screenshot({ path: `${SHOTS}/prefixo-movido.png` });
  await page.keyboard.press("Escape");
  await expect(prefs).toBeHidden();

  await page.locator("#namespace-tab").focus();
  await page.keyboard.press("g");
  await expect(hint(page)).toBeHidden();
  await page.keyboard.press("Alt+g");
  await expect(hint(page)).toContainText("Alt+G …");
  await page.keyboard.press("h");
  await expect(page.getByRole("tab", { name: "Saúde" })).toHaveAttribute("aria-selected", "true");

  // Another action cannot take Alt+G.
  await page.keyboard.press("Control+Comma");
  await prefs.getByRole("button", { name: "Atalhos", exact: true }).click();
  await prefs
    .locator('tr[data-action="refresh"]')
    .getByRole("button", { name: /^Alterar o atalho de/ })
    .click();
  await page.keyboard.press("Alt+g");
  await expect(prefs.getByRole("alert")).toContainText("Alt+G já é o atalho de");
  expect(backend.state.preferences.shortcuts.refresh).toBeUndefined();
});

test("the write command only opens the form: the dry-run and the named confirmation are still asked", async ({
  page,
}) => {
  await connect(page);
  await openPalette(page);
  await page.keyboard.type("novo recurso");
  const option = page.getByRole("option").first();
  await expect(option).toContainText("escrita · pede confirmação");
  await expect(option).toContainText("Só abre o formulário");
  await page.screenshot({ path: `${SHOTS}/paleta-acao-de-escrita.png` });
  await page.keyboard.press("Enter");
  const panel = page.getByRole("region", { name: "Novo recurso" });
  await expect(panel).toBeVisible();
  // Opening it sent nothing that writes, and nothing at all to review.
  expect(await requests(page, WRITES)).toEqual([]);
  await panel
    .getByLabel("YAML do novo recurso")
    .fill(
      "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: exemplo\n  namespace: fixture-team\ndata:\n  chave: valor\n",
    );
  const create = panel.getByRole("button", { name: "Criar…" });
  await expect(create).toBeDisabled();
  await panel.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
  await expect(panel.getByText(/Aceito pelo servidor/)).toBeVisible();
  await create.click();
  const confirm = panel.getByRole("group", { name: "Confirmar criação" });
  await expect(confirm).toContainText("ConfigMap exemplo");
  await page.screenshot({ path: `${SHOTS}/paleta-escrita-confirmacao.png` });
  // Only the dry-run went out; the object is created by the button of the form alone.
  expect(await requests(page, /^create_resource$/)).toEqual([["create_resource", true]]);
  await confirm.getByRole("button", { name: "Criar no cluster" }).click();
  await expect(panel.getByText(/Criado:/)).toBeVisible();
  expect(await requests(page, /^create_resource$/)).toEqual([
    ["create_resource", true],
    ["create_resource", false],
  ]);
});

test("a protected context still blocks the form opened by the palette, with the reason, and sends nothing", async ({
  page,
}) => {
  await connect(page, "protected");
  await openPalette(page);
  await page.keyboard.type("novo recurso");
  await page.keyboard.press("Enter");
  const panel = page.getByRole("region", { name: "Novo recurso" });
  await expect(panel.getByRole("note")).toContainText("Bloqueado: o contexto prod está protegido");
  await panel
    .getByLabel("YAML do novo recurso")
    .fill(
      "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: exemplo\n  namespace: fixture-team\ndata:\n  chave: valor\n",
    );
  const validate = panel
    .getByRole("region", { name: "Criação no cluster" })
    .getByRole("button", { name: "Validar no servidor (dry-run)" });
  await expect(validate).toHaveAttribute("aria-disabled", "true");
  await validate.click({ force: true });
  await page.screenshot({ path: `${SHOTS}/paleta-contexto-protegido.png` });
  expect(await requests(page, WRITES)).toEqual([]);
  // No sequence reaches a write either: try every key.
  for (const key of ["l", "h", "k", "t", "f", "i", "b", "c", "a", "p", "d", "s", "n", "e", "m"]) {
    await page.keyboard.press("g");
    await page.keyboard.press(key);
  }
  expect(await requests(page, WRITES)).toEqual([]);
});

test("the palette reads in English", async ({ page }) => {
  const backend = await installFixture(page, "normal", {
    preferences: { ...structuredClone(DEFAULT_PREFERENCES), language: "en" },
  });
  expect(backend.state.preferences.language).toBe("en");
  await page.goto("/");
  await page.getByRole("button", { name: "Trust and connect" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.keyboard.press("Control+Shift+P");
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(dialog).toBeVisible();
  await page.keyboard.type("health");
  await expect(page.getByRole("option").first()).toContainText("Go to Health");
  await expect(page.getByRole("option").first()).toContainText("G then H");
  await page.screenshot({ path: `${SHOTS}/palette-en.png` });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "Health" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("F1");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toContainText(
    "No shortcut or command changes a cluster by itself",
  );
  await page.keyboard.press("Escape");
  await page.keyboard.press("g");
  await expect(hint(page)).toContainText("G … choose the second key (Esc cancels)");
});

test("opening and filtering is fast, with no layout jump", async ({ page }) => {
  await connect(page);
  const opened = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const start = performance.now();
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "P",
            code: "KeyP",
            ctrlKey: true,
            shiftKey: true,
            bubbles: true,
          }),
        );
        const wait = () =>
          document.querySelector(".palette__input")
            ? resolve(performance.now() - start)
            : requestAnimationFrame(wait);
        wait();
      }),
  );
  const typed = await page.evaluate(async () => {
    const input = document.querySelector<HTMLInputElement>(".palette__input")!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const times: number[] = [];
    for (const text of ["p", "po", "pod", "pods", "pods ", "pods r"]) {
      const start = performance.now();
      set.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      times.push(performance.now() - start);
    }
    return Math.max(...times);
  });
  record("palette-speed", { openedMs: Math.round(opened), slowestKeystrokeMs: Math.round(typed) });
  expect(opened).toBeLessThan(500);
  expect(typed).toBeLessThan(500);
});
