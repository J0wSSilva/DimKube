import { test, expect, type Page } from "@playwright/test";
import { installFixture } from "./fixture";

// Preferences are a modal dialog over the screen, outside the saved session.
// The fixture plays the IPC with synthetic data; nothing here touches a real cluster.

const SHOTS = "coverage/capturas/MEL-07";

async function connect(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
}

const dialog = (page: Page) => page.getByRole("dialog", { name: "Preferências" });

test("Preferences open as a dialog over the list, in the dark and in the light theme, and close with Esc, the button or the backdrop", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  await page.screenshot({ path: `${SHOTS}/antes-lista-dark.png` });

  const opener = page.getByRole("button", { name: "Preferências" });
  await opener.click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toBeFocused();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // A dialog, not a tab: the tab list is what it was and the page behind is out of reach.
  await expect(page.getByRole("tab", { includeHidden: true })).toHaveCount(1);
  await expect(page.locator(".app__body")).toHaveAttribute("inert", "");
  await expect(page.locator(".app__body")).toHaveAttribute("aria-hidden", "true");
  await expect(page.getByRole("navigation", { name: "Seções das Preferências" })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/depois-preferencias-dark.png` });

  // The sections of the list at the left take the reader to each one.
  await page
    .getByRole("navigation", { name: "Seções das Preferências" })
    .getByRole("button", { name: "Atalhos" })
    .click();
  await expect(page.getByRole("heading", { name: /Atalhos de teclado/ })).toBeInViewport();

  // The light theme is chosen from the dialog itself and repaints it at once.
  await page
    .getByRole("navigation", { name: "Seções das Preferências" })
    .getByRole("button", { name: "Aparência" })
    .click();
  await dialog(page).getByRole("radio", { name: "Claro" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.screenshot({ path: `${SHOTS}/depois-preferencias-light.png` });
  await dialog(page).getByRole("radio", { name: "Escuro" }).check();

  // Esc, the close button and a click on the backdrop each close it and give the focus back.
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(page.locator(".app__body")).not.toHaveAttribute("inert", "");

  await opener.click();
  await dialog(page).getByRole("button", { name: "Fechar Preferências" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener).toBeFocused();

  await opener.click();
  await page.mouse.click(4, 4);
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener).toBeFocused();

  // A click inside never closes it.
  await opener.click();
  await dialog(page).getByRole("heading", { name: "Preferências" }).click();
  await expect(dialog(page)).toBeVisible();
});

test("the dialog fits the smallest window (960 by 600), scrolls inside and never spills past the screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 600 });
  await installFixture(page);
  await connect(page);
  await page.getByRole("button", { name: "Preferências" }).click();
  const box = await dialog(page).boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(960);
  expect(box!.y + box!.height).toBeLessThanOrEqual(600);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  // The last section is reachable inside the dialog (the content scrolls, not the page).
  await dialog(page)
    .getByRole("navigation", { name: "Seções das Preferências" })
    .getByRole("button", { name: "Restaurar", exact: true })
    .click();
  await expect(
    dialog(page).getByRole("button", { name: "Restaurar padrões" }).last(),
  ).toBeInViewport();
  await page.screenshot({ path: `${SHOTS}/depois-janela-minima.png` });
});

test("the dialog reads in English, with its own name and close button", async ({ page }) => {
  await installFixture(page, "normal", {
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "en",
      theme: "dark",
      aliases: {},
      connections: {},
      columns: {},
      shortcuts: {},
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Trust and connect" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.getByRole("button", { name: "Preferences" }).click();
  await expect(page.getByRole("dialog", { name: "Preferences" })).toBeFocused();
  await expect(page.getByRole("button", { name: "Close Preferences" })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/depois-preferencias-en.png` });
  await page.getByRole("button", { name: "Close Preferences" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the focus ring is visible on the dialog's controls and the keys of the page stay out while it is open", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  await page.getByRole("button", { name: "Preferências" }).click();
  await page.keyboard.press("Tab");
  const ring = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const style = getComputedStyle(element);
    return {
      inside: Boolean(element.closest("[role=dialog]")),
      width: parseFloat(style.outlineWidth),
      kind: style.outlineStyle,
    };
  });
  expect(ring.inside).toBe(true);
  expect(ring.kind).not.toBe("none");
  expect(ring.width).toBeGreaterThanOrEqual(2);
  // Ctrl+K would go to the search, Ctrl+PageDown to the next tab, Alt+W would close one.
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Control+PageDown");
  await page.keyboard.press("Alt+w");
  await expect(dialog(page)).toBeVisible();
  await expect(page.locator(".toolbar__search")).not.toBeFocused();
  // F5 never reloads the page.
  await page.keyboard.press("F5");
  await expect(dialog(page)).toBeVisible();
});
