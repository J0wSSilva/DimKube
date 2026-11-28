import { expect, test, type Page } from "@playwright/test";
import { installFixture, type FixtureWindow } from "./fixture";

// Two tabs side by side in the main area, with a divider that works from the
// keyboard, each pane with its own focus, one consumer per visible stream, and everything inside a
// 960x600 window. IPC is the synthetic fixture; no cluster and no real object is involved.

const SHOTS = "coverage/capturas/MEL-16";

type Recorded = { command: string; args: Record<string, unknown> };
const requests = (page: Page) =>
  page.evaluate(() => (window as unknown as FixtureWindow).__fixtureRequests as Recorded[]);

/** The streams open right now, by consumer, from what the screen started and stopped. */
async function openStreams(page: Page) {
  const open: Record<string, number> = {};
  for (const { command, args } of await requests(page)) {
    const consumer = String(args.consumer);
    if (command === "watch_start") open[consumer] = (open[consumer] ?? 0) + 1;
    if (command === "watch_stop") open[consumer] = (open[consumer] ?? 0) - 1;
  }
  return Object.fromEntries(Object.entries(open).filter(([, count]) => count !== 0));
}

async function boot(page: Page, language: "pt-BR" | "en" = "pt-BR") {
  await installFixture(
    page,
    "normal",
    language === "en"
      ? {
          preferences: {
            language: "en",
            theme: "system",
            aliases: {},
            columns: {},
            shortcuts: {},
            connections: {},
            protection: {},
            forwards: [],
            density: "compact",
            startScreen: "list",
          },
        }
      : undefined,
  );
  await page.goto("/");
  await page
    .getByRole("button", { name: language === "en" ? "Trust and connect" : "Confiar e conectar" })
    .click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
}

const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).boundingBox();
  expect(found, selector).not.toBeNull();
  return found!;
};

test("the list beside a detail: divider by keyboard, a visible focus in each pane, and it fits 960x600", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 600 });
  await boot(page);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("heading", { name: "pod-from-a" })).toBeVisible();

  await page.getByRole("button", { name: "Dividir" }).click();
  const divider = page.getByRole("separator", { name: "Divisor entre os painéis" });
  await expect(divider).toBeVisible();
  await expect(divider).toHaveAttribute("aria-valuenow", "50");
  await expect(page.getByRole("tab", { selected: true })).toHaveText(/pods\/pod-from-a/);
  await expect(page.getByRole("tab", { name: /aberta ao lado/ })).toHaveAttribute(
    "aria-selected",
    "false",
  );
  await expect(page.locator("#namespace-tab-panel")).toBeVisible();
  const detailPanel = page.locator('[data-pane="right"]');
  await expect(detailPanel).toBeVisible();
  await expect(page.locator("[data-split-note]")).toHaveText(/Painéis lado a lado/);

  // Both panes are inside the window, none is squeezed to nothing, and the page does not scroll.
  const left = await box(page, "#namespace-tab-panel");
  const right = await box(page, '[data-pane="right"]');
  const separator = await box(page, '[role="separator"]');
  for (const part of [left, right, separator]) {
    expect(part.x + part.width).toBeLessThanOrEqual(960 + 0.5);
    expect(part.y + part.height).toBeLessThanOrEqual(600 + 0.5);
  }
  expect(left.width).toBeGreaterThan(200);
  expect(right.width).toBeGreaterThan(200);
  expect(left.x + left.width).toBeLessThanOrEqual(separator.x + 0.5);
  expect(separator.x + separator.width).toBeLessThanOrEqual(right.x + 0.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(960);
  await page.screenshot({ path: `${SHOTS}/mel-16-lista-e-detalhe-960x600.png` });

  // The keyboard reaches the divider and moves it; Home and End go to the limits.
  await divider.focus();
  await expect(divider).toBeFocused();
  const shown = await divider.evaluate((element) => {
    const style = getComputedStyle(element);
    return { outline: style.outlineStyle, width: style.outlineWidth };
  });
  expect(shown.outline).not.toBe("none");
  expect(shown.width).not.toBe("0px");
  await page.keyboard.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "55");
  const wider = await box(page, "#namespace-tab-panel");
  expect(wider.width).toBeGreaterThan(left.width);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", "45");
  await page.keyboard.press("Home");
  await expect(divider).toHaveAttribute("aria-valuenow", "30");
  const narrow = await box(page, "#namespace-tab-panel");
  const roomy = await box(page, '[data-pane="right"]');
  expect(narrow.width).toBeLessThan(roomy.width);
  expect(narrow.width).toBeGreaterThan(150);
  await page.keyboard.press("ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", "30");
  await page.keyboard.press("End");
  await expect(divider).toHaveAttribute("aria-valuenow", "70");
  await page.keyboard.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "70");
  await page.screenshot({ path: `${SHOTS}/mel-16-divisor-no-limite-960x600.png` });

  // Each pane has its own focus: the pane that holds it is outlined, the other is not.
  const outlined = (selector: string) =>
    page.locator(selector).evaluate((element) => getComputedStyle(element).outlineStyle);
  await page.locator(".toolbar__search").focus();
  expect(await outlined("#namespace-tab-panel")).not.toBe("none");
  expect(await outlined('[data-pane="right"]')).toBe("none");
  await detailPanel.getByRole("button", { name: "Carregar detalhes e eventos" }).focus();
  expect(await outlined('[data-pane="right"]')).not.toBe("none");
  expect(await outlined("#namespace-tab-panel")).toBe("none");

  // Tab order is reading order: the list, the divider, then the detail.
  await page.locator(".toolbar__search").focus();
  const sequence: string[] = [];
  for (let n = 0; n < 40; n++) {
    await page.keyboard.press("Tab");
    sequence.push(
      await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        if (!active) return "none";
        if (active.getAttribute("role") === "separator") return "divider";
        if (active.closest("#namespace-tab-panel")) return "list";
        if (active.closest('[data-pane="right"]')) return "detail";
        return "outside";
      }),
    );
    if (sequence[sequence.length - 1] === "detail") break;
  }
  expect(sequence).toContain("divider");
  expect(sequence.indexOf("divider")).toBeLessThan(sequence.indexOf("detail"));
  expect(sequence.slice(0, sequence.indexOf("divider")).every((where) => where === "list")).toBe(
    true,
  );

  // Undoing the split gives one pane back and the focus to the selected tab.
  await page.getByRole("button", { name: "Desfazer divisão" }).click();
  await expect(divider).toHaveCount(0);
  await expect(page.locator("#namespace-tab-panel")).toBeHidden();
  await expect(page.getByRole("tab", { selected: true })).toBeFocused();
});

test("two details side by side keep one stream each; hiding or closing one releases it", async ({
  page,
}) => {
  await boot(page);
  await page.getByRole("checkbox", { name: "Atualização contínua" }).check();
  await expect.poll(() => openStreams(page)).toEqual({ list: 1 });
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("tab", { name: /pods\/pod-from-a/ })).toBeVisible();
  await page.getByRole("button", { name: /Deployments/ }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("tab", { name: /deployments\/pod-from-a/ })).toBeVisible();
  const podTab = await page.getByRole("tab", { name: /pods\/pod-from-a/ }).getAttribute("id");
  const deploymentTab = await page
    .getByRole("tab", { name: /deployments\/pod-from-a/ })
    .getAttribute("id");
  await expect.poll(() => openStreams(page)).toEqual({ [`detail:${deploymentTab}`]: 1 });

  // The pod beside the deployment: both streams are open, once each, and the list has none.
  await page.getByRole("button", { name: "Dividir" }).click();
  await page.getByRole("combobox", { name: "Aba ao lado" }).selectOption(podTab!);
  await expect
    .poll(() => openStreams(page))
    .toEqual({ [`detail:${podTab}`]: 1, [`detail:${deploymentTab}`]: 1 });
  await expect(page.locator('[data-pane="left"]')).toBeVisible();
  await expect(page.locator('[data-pane="right"]')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/mel-16-dois-detalhes-lado-a-lado.png` });

  // Moving the divider and swapping the selected tab open nothing new.
  const startsBefore = (await requests(page)).filter((r) => r.command === "watch_start").length;
  await page.getByRole("separator").focus();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("tab", { name: /pods\/pod-from-a/ }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveText(/pods\/pod-from-a/);
  expect((await requests(page)).filter((r) => r.command === "watch_start").length).toBe(
    startsBefore,
  );
  await expect
    .poll(() => openStreams(page))
    .toEqual({ [`detail:${podTab}`]: 1, [`detail:${deploymentTab}`]: 1 });

  // Closing the side tab ends the split and releases its stream.
  await page.getByRole("button", { name: /Fechar deployments\/pod-from-a/ }).click();
  await expect(page.getByRole("separator")).toHaveCount(0);
  await expect.poll(() => openStreams(page)).toEqual({ [`detail:${podTab}`]: 1 });

  // Undoing a split releases the stream of the pane that leaves the screen.
  await page.getByRole("button", { name: "Dividir" }).click();
  await expect.poll(() => openStreams(page)).toEqual({ [`detail:${podTab}`]: 1, list: 1 });
  await page.getByRole("button", { name: "Desfazer divisão" }).click();
  await expect.poll(() => openStreams(page)).toEqual({ [`detail:${podTab}`]: 1 });
});

test("opening an object from the list beside the split puts it in the side pane", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 600 });
  await boot(page);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("tab", { name: /pods\/pod-from-a/ })).toBeVisible();
  await page.getByRole("button", { name: "Dividir" }).click();
  await page.getByRole("tab", { name: /^Pods · / }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveText(/^Pods · /);
  await page.getByRole("button", { name: /Deployments/ }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveText(/^Deployments · /);
  await page.locator("tr.resource-table__row").first().press("Enter");
  // The list (now Deployments) stays selected; the new detail sits beside it.
  await expect(page.getByRole("tab", { selected: true })).toHaveText(/^Deployments · /);
  await expect(
    page.getByRole("tab", { name: /deployments\/pod-from-a.*aberta ao lado/ }),
  ).toBeVisible();
  await expect(page.locator('[data-pane="right"]').getByRole("heading", { level: 1 })).toHaveText(
    "pod-from-a",
  );
  await page.screenshot({ path: `${SHOTS}/mel-16-abrir-ao-lado-da-lista-960x600.png` });
});

test("with a single tab the split is off and says why; in English the controls and the divider speak English", async ({
  page,
}) => {
  await boot(page, "en");
  const split = page.getByRole("button", { name: "Split" });
  await expect(split).toHaveAttribute("aria-disabled", "true");
  await split.click({ force: true });
  await expect(page.getByRole("separator")).toHaveCount(0);
  await expect(split).toHaveAccessibleDescription(/There is no other tab to put alongside/);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(split).not.toHaveAttribute("aria-disabled", "true");
  await split.click();
  const divider = page.getByRole("separator", { name: "Divider between the panes" });
  await expect(divider).toHaveAttribute("aria-valuetext", "Left pane at 50% of the width");
  await expect(page.getByRole("tab", { name: /open on the side/ })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Side tab" })).toBeVisible();
  await expect(page.locator("[data-split-note]")).toHaveText(/Panes side by side/);
  await divider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuetext", "Left pane at 55% of the width");
  await page.screenshot({ path: `${SHOTS}/mel-16-split-english.png` });
  await page.getByRole("button", { name: "Undo split" }).click();
  await expect(page.locator("[data-split-note]")).toHaveText("Split undone.");
});

test("the divider follows the mouse and stays between the limits", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 600 });
  await boot(page);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await page.getByRole("button", { name: "Dividir" }).click();
  const divider = page.getByRole("separator");
  const body = await box(page, ".main__body");
  const handle = await divider.boundingBox();
  const y = handle!.y + handle!.height / 2;
  await page.mouse.move(handle!.x + 3, y);
  await page.mouse.down();
  await page.mouse.move(body.x + body.width * 0.6, y, { steps: 6 });
  await page.mouse.up();
  const value = Number(await divider.getAttribute("aria-valuenow"));
  expect(value).toBeGreaterThanOrEqual(58);
  expect(value).toBeLessThanOrEqual(62);
  await page.mouse.move((await divider.boundingBox())!.x + 3, y);
  await page.mouse.down();
  await page.mouse.move(body.x + 2, y, { steps: 6 });
  await page.mouse.up();
  await expect(divider).toHaveAttribute("aria-valuenow", "30");
  await page.mouse.move((await divider.boundingBox())!.x + 3, y);
  await page.mouse.down();
  await page.mouse.move(body.x + body.width - 2, y, { steps: 6 });
  await page.mouse.up();
  await expect(divider).toHaveAttribute("aria-valuenow", "70");
});
