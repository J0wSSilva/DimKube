import { test, expect, type Page } from "@playwright/test";
import { installFixture, type FixtureWindow } from "./fixture";

// The table is filled context by context. One cluster that answers late never holds
// the other one back, and giving up on it ends its request and says so.

const SHOTS = "coverage/capturas/M14";

async function openWithSlowPeer(page: Page) {
  await installFixture(page, "slow-peer");
  await page.goto("/");
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });
  await menu.getByRole("button").first().click();
  await menu.getByRole("button", { name: /fixture-b/ }).click();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
}

const requests = (page: Page) =>
  page.evaluate(() => (window as unknown as FixtureWindow).__fixtureRequests);

test("the context that answered is on screen while the slow one is still pending", async ({
  page,
}) => {
  await openWithSlowPeer(page);
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  const waiting = page.locator(".context-waiting");
  await expect(waiting).toContainText("Ainda aguardando: prod");
  await expect(page.getByText(/Consultando… 1 de 2 contextos já responderam/)).toBeVisible();
  await expect(page.getByRole("cell", { name: "pod-from-b", exact: true })).toHaveCount(0);
  // One request per context, never both in one.
  const pods = (await requests(page)).filter(
    (r) => r.command === "list_resources" && r.args.kind === "pods",
  );
  expect(pods.length).toBeGreaterThanOrEqual(2);
  expect(pods.every((r) => (r.args.contexts as string[]).length === 1)).toBe(true);
  const last = pods.slice(-2);
  expect(last.map((r) => (r.args.contexts as string[])[0]).sort()).toEqual([
    "connection-a",
    "connection-b",
  ]);
  expect(JSON.stringify(last[0].args.ticket)).toBe(JSON.stringify(last[1].args.ticket));
  await page.screenshot({ path: `${SHOTS}/m14-04-um-contexto-ja-respondeu.png` });
  // The slow one answers: its rows join the table and the notice goes away.
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  await expect(page.getByRole("cell", { name: "pod-from-b", exact: true })).toBeVisible();
  await expect(waiting).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await expect(page.getByText(/2 itens carregados/)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/m14-04-todos-responderam.png` });
});

test("giving up on the slow context ends its request and keeps the rows of the other", async ({
  page,
}) => {
  await openWithSlowPeer(page);
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await expect(page.locator(".context-waiting")).toContainText("prod");
  const before = (await requests(page)).filter((r) => r.command === "cancel_queries").length;
  await page.getByRole("button", { name: "Cancelar espera" }).click();
  await expect(page.locator(".context-waiting")).toHaveCount(0);
  const cancels = (await requests(page)).filter((r) => r.command === "cancel_queries");
  expect(cancels.length).toBe(before + 1);
  expect((cancels[cancels.length - 1].args.ticket as { lane: string }).lane).toBe("foreground");
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await expect(page.getByText(/Consulta cancelada/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Atualizar F5", exact: true })).toBeEnabled();
  await page.screenshot({ path: `${SHOTS}/m14-04-espera-cancelada.png` });
  // The reply that comes back after giving up belongs to a query that no longer exists.
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  await page.waitForTimeout(300);
  await expect(page.getByRole("cell", { name: "pod-from-b", exact: true })).toHaveCount(0);
  await expect(page.getByText(/Consulta cancelada/)).toBeVisible();
});
