import { expect, test, type Page } from "@playwright/test";
import { installFixture } from "./fixture";

// The New resource and Terminal tabs are taller than a small window. Each one scrolls inside
// itself, with the mouse wheel, and the page around it never moves. IPC is the synthetic fixture; no cluster is used.

const YAML = [
  "apiVersion: v1",
  "kind: ConfigMap",
  "metadata:",
  "  name: exemplo",
  "  namespace: fixture-team",
  "data:",
  "  chave: valor",
  "",
].join("\n");

async function openCreate(page: Page) {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.getByRole("button", { name: "Novo recurso" }).click();
  return page.getByRole("region", { name: "Novo recurso" });
}

const pageScroll = (page: Page) =>
  page.evaluate(() => ({
    top: document.documentElement.scrollTop + document.body.scrollTop,
    overflow: document.documentElement.scrollHeight - window.innerHeight,
  }));

for (const size of [
  { width: 1280, height: 800 },
  { width: 1024, height: 600 },
]) {
  test(`new resource at ${size.width}x${size.height}: the wheel reaches Create and the page stays put`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const panel = await openCreate(page);
    await panel.getByLabel("YAML do novo recurso").fill(YAML);
    await panel.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
    await expect(panel.getByText(/Aceito pelo servidor/)).toBeAttached();
    const create = panel.getByRole("button", { name: "Criar…" });
    await expect(create).toBeEnabled();

    // The tab ends inside the window: whatever does not fit is scrolled to, not clipped.
    const box = (await panel.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);
    expect(await pageScroll(page)).toEqual({ top: 0, overflow: 0 });

    // Only the wheel, as a person would: no element is scrolled into view by the test.
    await panel.evaluate((element) => (element.scrollTop = 0));
    await page.mouse.move(box.x + box.width - 40, box.y + box.height / 2);
    await expect(async () => {
      await page.mouse.wheel(0, 400);
      await expect(create).toBeInViewport({ ratio: 1, timeout: 200 });
    }).toPass({ timeout: 5000 });
    expect(await pageScroll(page)).toEqual({ top: 0, overflow: 0 });

    // The last control of the tab is reachable too, and the wheel goes back to the heading.
    const clear = panel.getByRole("button", { name: "Limpar" });
    await expect(async () => {
      await page.mouse.wheel(0, 400);
      await expect(clear).toBeInViewport({ ratio: 1, timeout: 200 });
    }).toPass({ timeout: 5000 });
    await expect(async () => {
      await page.mouse.wheel(0, -800);
      await expect(panel.getByRole("heading", { name: "Novo recurso" })).toBeInViewport({
        ratio: 1,
        timeout: 200,
      });
    }).toPass({ timeout: 5000 });

    await create.click();
    await expect(page.getByRole("group", { name: "Confirmar criação" })).toBeVisible();
    await page.screenshot({
      path: `test-results/create-resource-${size.width}x${size.height}.png`,
    });
  });
}

test("terminal at 1024x600: the wheel reaches the form and the end of the tab, the page stays put", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const panel = page.getByRole("region", { name: "Terminal", exact: true });
  const open = panel.getByRole("button", { name: "Abrir terminal" });
  await expect(open).toBeEnabled();

  const box = (await panel.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(600);
  expect(await pageScroll(page)).toEqual({ top: 0, overflow: 0 });
  expect(
    await panel.evaluate((element) => element.scrollHeight - element.clientHeight),
  ).toBeGreaterThan(0);

  await page.mouse.move(box.x + box.width - 40, box.y + box.height / 2);
  await expect(async () => {
    await page.mouse.wheel(0, 200);
    await expect(open).toBeInViewport({ ratio: 1, timeout: 200 });
  }).toPass({ timeout: 5000 });
  await expect(async () => {
    await page.mouse.wheel(0, 600);
    expect(
      await panel.evaluate(
        (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
      ),
    ).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 5000 });
  expect(await pageScroll(page)).toEqual({ top: 0, overflow: 0 });
  await page.screenshot({ path: "test-results/terminal-1024x600.png" });
});
