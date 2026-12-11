import { test, expect, type Page } from "@playwright/test";
import { installFixture } from "./fixture";

// Protection of a context, through the real screen. IPC is the synthetic fixture and its
// test-side stand-in for the preferences file and for the backend's guard (the real guard is the
// Rust code, proven by its own tests); no cluster is involved. The "reference-identity" scenario has
// two contexts named `prod` that come from two different files, which a mark must tell apart.

const PROD_A = JSON.stringify(["fixture-a/config", "prod"]);
const PROD_B = JSON.stringify(["fixture-b/config", "prod"]);
const IDS = { [PROD_A]: "connection-a", [PROD_B]: "connection-b" };
const LABEL_A = "prod · fixture-a/config";
const LABEL_B = "prod · fixture-b/config";
const SHOTS = "coverage/capturas/MEL-11";

const contextMenu = (page: Page) =>
  page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });

async function openProtection(page: Page, title = "Proteção de contextos") {
  const section = page.locator("details.connection-protection").filter({ hasText: title });
  await expect(section).toBeVisible();
  if ((await section.getAttribute("open")) === null) await section.locator("summary").click();
  return section;
}

test("a context is marked protected, unlocked for a while and locked again, and only that one of two with the same name", async ({
  page,
}) => {
  const backend = await installFixture(page, "reference-identity");
  backend.guard.ids = IDS;
  await page.goto("/");
  const section = await openProtection(page);

  await section.getByRole("combobox", { name: `Proteção de ${LABEL_A}` }).selectOption("protected");
  await expect(section.getByRole("combobox", { name: `Proteção de ${LABEL_B}` })).toHaveValue(
    "normal",
  );
  expect(backend.state.preferences.protection).toEqual({ [PROD_A]: "protected" });

  // Locked: the badge says so in words, and only on the context that was marked.
  const menu = contextMenu(page);
  await menu.getByRole("button").first().click();
  const items = menu.locator(".menu__item");
  await expect(items).toHaveCount(2);
  await expect(items.first().locator(".protection-badge")).toHaveText("Protegido");
  await expect(items.first().locator(".protection-badge")).toHaveAttribute(
    "data-unlocked",
    "false",
  );
  await expect(items.nth(1).locator(".protection-badge")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // The unlock asks for one of the listed periods and shows the time left.
  const periods = section.getByRole("combobox", { name: `Prazo do desbloqueio de ${LABEL_A}` });
  await expect(periods.locator("option")).toHaveText(["5 min", "15 min", "30 min", "60 min"]);
  await periods.selectOption("30");
  await section.getByRole("button", { name: `Desbloquear ${LABEL_A}` }).click();
  await expect(section.getByRole("status")).toHaveText(/^Desbloqueado por mais 29:5\d$/);
  expect(backend.guard.calls).toEqual([
    { command: "protection_unlock", args: { connectionId: "connection-a", minutes: 30 } },
  ]);
  await menu.getByRole("button").first().click();
  await expect(items.first().locator(".protection-badge")).toHaveText("Protegido, desbloqueado");
  await page.keyboard.press("Escape");
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/mel-11-protegido-desbloqueado.png` });

  // The time counts down on the screen.
  const first = await section.getByRole("status").textContent();
  await expect.poll(async () => section.getByRole("status").textContent()).not.toBe(first);

  // Locking again is immediate.
  await section.getByRole("button", { name: `Bloquear ${LABEL_A} de novo` }).click();
  await expect(section.getByRole("status")).toHaveCount(0);
  await expect(section.getByRole("button", { name: `Desbloquear ${LABEL_A}` })).toBeVisible();
  await menu.getByRole("button").first().click();
  await expect(items.first().locator(".protection-badge")).toHaveText("Protegido");
});

test("a read-only context cannot be unlocked and the mark outlives a reload", async ({ page }) => {
  const backend = await installFixture(page, "reference-identity");
  backend.guard.ids = IDS;
  await page.goto("/");
  let section = await openProtection(page);
  await section.getByRole("combobox", { name: `Proteção de ${LABEL_B}` }).selectOption("readonly");
  await expect(section.getByText("Nada que altere o cluster é enviado a ele.")).toBeVisible();
  await expect(section.getByRole("button", { name: /^Desbloquear/ })).toHaveCount(0);
  await expect(section.getByRole("combobox", { name: /^Prazo do desbloqueio/ })).toHaveCount(0);

  await page.reload();
  section = await openProtection(page);
  await expect(section.getByRole("combobox", { name: `Proteção de ${LABEL_B}` })).toHaveValue(
    "readonly",
  );
  await expect(section.getByRole("combobox", { name: `Proteção de ${LABEL_A}` })).toHaveValue(
    "normal",
  );
  const menu = contextMenu(page);
  await menu.getByRole("button").first().click();
  await expect(menu.locator(".menu__item").nth(1).locator(".protection-badge")).toHaveText(
    "Somente leitura",
  );
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/mel-11-somente-leitura.png` });

  // Back to normal: the badge goes away and the context can be marked again.
  await page.keyboard.press("Escape");
  await section.getByRole("combobox", { name: `Proteção de ${LABEL_B}` }).selectOption("normal");
  expect(backend.state.preferences.protection).toEqual({});
  await menu.getByRole("button").first().click();
  await expect(menu.locator(".protection-badge")).toHaveCount(0);
});

test("changing the mark drops an unlock and a context that is protected again starts locked", async ({
  page,
}) => {
  const backend = await installFixture(page, "reference-identity");
  backend.guard.ids = IDS;
  await page.goto("/");
  const section = await openProtection(page);
  await section.getByRole("combobox", { name: `Proteção de ${LABEL_A}` }).selectOption("protected");
  await section.getByRole("button", { name: `Desbloquear ${LABEL_A}` }).click();
  await expect(section.getByRole("status")).toBeVisible();
  // Switching the mark to read-only drops the unlock, as the backend does.
  await section.getByRole("combobox", { name: `Proteção de ${LABEL_A}` }).selectOption("readonly");
  await expect(section.getByRole("status")).toHaveCount(0);
  await section.getByRole("combobox", { name: `Proteção de ${LABEL_A}` }).selectOption("protected");
  await expect(section.getByRole("button", { name: `Desbloquear ${LABEL_A}` })).toBeVisible();
  await expect(section.getByRole("status")).toHaveCount(0);
});

test("the protection speaks English, with the words of the mode on the badge", async ({ page }) => {
  const backend = await installFixture(page, "reference-identity", {
    preferences: {
      language: "en",
      theme: "system",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: {},
      protection: { [PROD_A]: "protected" },
      forwards: [],
      density: "compact",
      startScreen: "list",
    },
  });
  backend.guard.ids = IDS;
  await page.goto("/");
  const section = await openProtection(page, "Context protection");
  await expect(
    section.getByText(/does not replace the cluster's permissions \(RBAC\)/),
  ).toBeVisible();
  await expect(
    section.getByRole("combobox", { name: `Protection of ${LABEL_A}` }).locator("option"),
  ).toHaveText(["Normal", "Protected", "Read-only"]);
  await section.getByRole("button", { name: `Unlock ${LABEL_A}` }).click();
  await expect(section.getByRole("status")).toHaveText(/^Unlocked for 14:5\d more$/);
  await section.getByRole("button", { name: `Lock ${LABEL_A} again` }).click();
  await expect(section.getByRole("button", { name: `Unlock ${LABEL_A}` })).toBeVisible();
});

test("the protection fits a small window and is reachable by keyboard", async ({ page }) => {
  const backend = await installFixture(page, "reference-identity");
  backend.guard.ids = IDS;
  await page.setViewportSize({ width: 960, height: 600 });
  await page.goto("/");
  const section = await openProtection(page);
  const select = section.getByRole("combobox", { name: `Proteção de ${LABEL_A}` });
  await select.focus();
  // On macOS the arrows open the list; typing the first letter chooses without opening it.
  await page.keyboard.press(process.platform === "darwin" ? "p" : "ArrowDown");
  await expect(select).toHaveValue("protected");
  await expect(section.getByRole("button", { name: `Desbloquear ${LABEL_A}` })).toBeVisible();
  const box = await section.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
});
