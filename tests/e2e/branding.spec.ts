import { expect, test } from "@playwright/test";
import { installFixture } from "./fixture";

test("the mascot is in the sidebar and on the empty screen, as decoration only", async ({
  page,
}) => {
  await installFixture(page, "reimport-namespace");
  await page.goto("/");
  const brand = page.locator(".sidebar__header");
  await expect(brand).toContainText("DimKube");
  const small = brand.locator("img.mascot");
  await expect(small).toBeVisible();
  // It really loaded: the browser decoded the picture.
  expect(await small.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(256);
  // Decoration: hidden from the accessibility tree, so the name is the only thing announced.
  await expect(small).toHaveAttribute("alt", "");
  await expect(small).toHaveAttribute("aria-hidden", "true");
  expect(await page.getByRole("img").count()).toBe(0);
  // The favicon is the mascot too.
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/favicon.png");
  // With every context deselected the empty screen shows it large, above the message.
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  const contexts = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });
  await contexts.getByRole("button").first().click();
  await contexts.getByRole("button", { name: "prod", exact: true }).click();
  await expect(
    page.getByText("Nenhum contexto selecionado. Escolha um na barra lateral."),
  ).toBeVisible();
  const welcome = page.locator("img.mascot--welcome");
  await expect(welcome).toBeVisible();
  expect((await welcome.boundingBox())?.width).toBe(160);
  await page.screenshot({ path: "test-results/mascote-interface.png" });
});
