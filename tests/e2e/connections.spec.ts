import { test, expect, type Page } from "@playwright/test";
import type { ResourceRef } from "../../src/types";
import {
  installFixture,
  type FixtureWindow,
  type TransportScenario,
  openContextActions,
  openFilters,
  FOLLOWS_SYSTEM,
  openSection,
} from "./fixture";

// The requests a screen makes arrive after the click that asks for them, and later on a slow
// runner, so a mark taken right after the click can land before them and blame the next screen.
// The mark is taken once the count has stopped growing for a while.
async function quietRequestCount(page: Page): Promise<number> {
  let count = -1;
  for (let quiet = 0; quiet < 3;) {
    const now = await page.evaluate(
      () => (window as unknown as FixtureWindow).__fixtureRequests.length,
    );
    quiet = now === count ? quiet + 1 : 0;
    count = now;
    await page.waitForTimeout(200);
  }
  return count;
}

test("plugin metadata is visible before trust and renewal is disabled", async ({ page }) => {
  await installFixture(page, "auth-interactive");
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Confiança do kubeconfig" })).toContainText(
    "fixture-plugin.exe",
  );
  await page.getByText("Autenticação e dependências", { exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "terminal interativo" })).toBeVisible();
  await openContextActions(page);
  await expect(page.getByRole("button", { name: "Renovar autenticação" })).toBeDisabled();
  const calls = await page.evaluate(() => (window as unknown as FixtureWindow).__fixtureCalls);
  expect(calls).not.toContain("list_resources");
  expect(calls).not.toContain("renew_authentication");
  await page.screenshot({ path: "test-results/authentication-trust.png" });
});

test("the trust panel lists every context of the file, how each program is found and what to watch for", async ({
  page,
}) => {
  await installFixture(page, "auth-hostile");
  await page.goto("/");
  const panel = page.getByRole("region", { name: "Confiança do kubeconfig" });
  await expect(panel).toContainText(
    "prod: programa local aws (procurado no PATH do DimKube, 2 argumentos, variáveis de ambiente do arquivo: AWS_PROFILE, PATH).",
  );
  await expect(panel).toContainText(
    "Atenção em prod: o arquivo troca o PATH ou outra variável que decide quais programas",
  );
  // "staging" is in the same file but was never selected: it is listed before the file is trusted.
  await expect(panel).toContainText(
    "staging: programa local powershell.exe (caminho absoluto definido no arquivo, 3 argumentos).",
  );
  await expect(panel).toContainText(
    "Atenção em staging: o programa é um shell, interpretador ou baixador",
  );
  await expect(panel).toContainText(
    "Atenção em staging: o arquivo desliga a verificação do certificado do cluster",
  );
  const calls = await page.evaluate(() => (window as unknown as FixtureWindow).__fixtureCalls);
  expect(calls).not.toContain("list_resources");
  expect(calls).not.toContain("trust_connections");
  await page.screenshot({ path: "test-results/m12-03-confianca-kubeconfig.png" });
});

test("same name and UID in different connections and namespaces keeps selection isolated", async ({
  page,
}) => {
  await installFixture(page, "reference-identity");
  await page.goto("/");
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });
  await menu.getByRole("button").first().click();
  await menu.getByRole("button", { name: /fixture-b/ }).click();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  const rows = page.locator("tr.resource-table__row");
  await expect(rows).toHaveCount(4);
  await rows.nth(0).click();
  await expect(rows.nth(0)).toHaveAttribute("aria-current", "true");
  await expect(page.locator("tr[aria-current=true]")).toHaveCount(1);
  await rows.nth(3).click();
  await expect(rows.nth(0)).not.toHaveAttribute("aria-current");
  await expect(rows.nth(3)).toHaveAttribute("aria-current", "true");
  await expect(page.locator("tr[aria-current=true]")).toHaveCount(1);
});

test("refreshing a recreated resource does not select its new UID", async ({ page }) => {
  await installFixture(page, "reference-recreated");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  const row = page.locator("tr.resource-table__row");
  await row.click();
  await expect(row).toHaveAttribute("aria-current", "true");
  await page.getByRole("button", { name: "Atualizar" }).click();
  await expect(row).toHaveCount(1);
  await expect(row).not.toHaveAttribute("aria-current");
});

test("missing UID remains visible without a selectable resource target", async ({ page }) => {
  await installFixture(page, "reference-incomplete");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  const row = page.locator("tr.resource-table__row");
  await expect(row).toContainText("pod-from-a");
  await expect(row).toHaveAttribute("aria-disabled", "true");
  await row.click({ force: true });
  await expect(row).not.toHaveAttribute("aria-current");
  await row.dblclick({ force: true });
  await openContextActions(page);
  await expect(page.getByRole("tab")).toHaveCount(1);
});

for (const scenario of ["auth-missing", "auth-expired"] as const) {
  test(`${scenario}: provider error remains actionable and explicit renewal recovers`, async ({
    page,
  }) => {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "auth-missing" ? "PATH" : "credenciais expiradas",
    );
    await page.getByText("Autenticação e dependências", { exact: true }).click();
    await page.screenshot({ path: `test-results/${scenario}.png` });
    await openContextActions(page);
    await page.getByRole("button", { name: "Renovar autenticação" }).click();
    await expect(page.getByRole("cell", { name: "pod-after-renewal", exact: true })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Confiar e conectar" })).toHaveCount(0);
  });
}

test("explicit namespace works without permission to discover namespaces", async ({ page }) => {
  await installFixture(page, "namespace-rbac");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("alert")).toContainText("Sem permissão");
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await menu.getByRole("button", { name: "Todos", exact: true }).click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await expect(menu.getByRole("button", { name: "team-a", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.screenshot({ path: "test-results/namespace-rbac.png" });
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  expect(
    requests.some(
      (r) =>
        r.command === "list_resources" && r.args.kind === "pods" && r.args.namespace === "team-a",
    ),
  ).toBe(true);
  await menu.getByRole("button", { name: "team-a", exact: true }).click();
  await page.getByRole("button", { name: "Todos", exact: true }).last().click();
  await expect(page.getByRole("alert")).toContainText("Sem permissão");
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toHaveCount(0);
});

test("changing namespace discards the older all-namespace response", async ({ page }) => {
  await installFixture(page, "namespace-delayed");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect
    .poll(() => page.evaluate(() => typeof (window as unknown as FixtureWindow).__releaseFixture))
    .toBe("function");
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await menu.getByRole("button", { name: "Todos", exact: true }).click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
});

test("switching kind cancels an in-flight list and recovers without accepting its late response", async ({
  page,
}) => {
  await installFixture(page, "delayed");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect
    .poll(() => page.evaluate(() => typeof (window as unknown as FixtureWindow).__releaseFixture))
    .toBe("function");
  const before = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests.length,
  );
  await page.getByRole("button", { name: "Pods", exact: true }).click();
  await page.getByRole("button", { name: /^Deployments/ }).click();
  await expect(page.getByRole("heading", { name: "Deployments · Todos" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Atualizar F5", exact: true })).toBeEnabled();
  const cancellations = await page.evaluate(
    (offset) =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .slice(offset)
        .filter((r) => r.command === "cancel_queries"),
    before,
  );
  expect(cancellations.some((r) => (r.args.ticket as { lane: string }).lane === "foreground")).toBe(
    true,
  );
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  // Switching back must fetch pods again: the abandoned reply cannot populate its cache.
  await page.getByRole("button", { name: "Deployments", exact: true }).click();
  await page.getByRole("button", { name: /^Pods/ }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  const pods = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests.filter(
      (r) => r.command === "list_resources" && r.args.kind === "pods",
    ),
  );
  expect(pods).toHaveLength(2);
  await expect(page.getByText(/Versão desconhecida/)).toHaveCount(0);
});

test("deselecting every connection cancels table and catalog without a new network query", async ({
  page,
}) => {
  await installFixture(page, "reimport-namespace");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button", { name: "Todos", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => typeof (window as unknown as FixtureWindow).__releaseFixture))
    .toBe("function");
  const before = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests.length,
  );
  const contexts = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });
  await contexts.getByRole("button").first().click();
  await contexts.getByRole("button", { name: "prod", exact: true }).click();
  await expect(
    page.getByText("Nenhum contexto selecionado. Escolha um na barra lateral."),
  ).toBeVisible();
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  const after = await page.evaluate(
    (offset) => (window as unknown as FixtureWindow).__fixtureRequests.slice(offset),
    before,
  );
  expect(
    after.filter((r) => r.command === "list_resources" || r.command === "get_cluster_version"),
  ).toHaveLength(0);
  const lanes = after
    .filter((r) => r.command === "cancel_queries")
    .map((r) => (r.args.ticket as { lane: string }).lane);
  expect(lanes).toContain("foreground");
  expect(lanes).toContain("catalog");
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toHaveCount(0);
});

test("unavailable connection keeps successful rows from its peer", async ({ page }) => {
  await installFixture(page, "transport-isolation");
  await page.goto("/");
  // With no current-context, the context menu allows an explicit selection.
  const contextMenu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });
  await contextMenu.getByRole("button").first().click();
  await contextMenu.getByRole("button", { name: /unavailable não confiado/ }).click();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("Falha de rede");
});

test("renewal discards an older in-flight response", async ({ page }) => {
  await installFixture(page, "renew-delayed");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect
    .poll(() => page.evaluate(() => typeof (window as unknown as FixtureWindow).__releaseFixture))
    .toBe("function");
  await openContextActions(page);
  await page.getByRole("button", { name: "Renovar autenticação" }).click();
  await expect(page.getByRole("cell", { name: "pod-after-renewal", exact: true })).toBeVisible();
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "pod-after-renewal", exact: true })).toBeVisible();
});

test("failed renewal reports IPC failure without restoring old rows", async ({ page }) => {
  await installFixture(page, "renew-ipc-error");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await openContextActions(page);
  await page.getByRole("button", { name: "Renovar autenticação" }).click();
  await expect(page.getByRole("alert")).toContainText("Não foi possível renovar a autenticação.");
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toHaveCount(0);
});

test("does not query untrusted sources and connects after explicit trust", async ({ page }) => {
  await installFixture(page);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Confiar e conectar" })).toBeVisible();
  await page.screenshot({ path: "test-results/connections-trust.png" });
  const before = await page.evaluate(() => (window as unknown as FixtureWindow).__fixtureCalls);
  expect(before).not.toContain("list_resources");
  expect(before).not.toContain("get_cluster_version");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "prod", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confiar e conectar" })).toHaveCount(0);
});

test("homonymous import shows the source and does not reuse previous rows", async ({ page }) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await openContextActions(page);
  await page.getByRole("button", { name: "Importar kubeconfig" }).click();
  await expect(page.getByRole("region", { name: "Confiança do kubeconfig" })).toContainText(
    "fixture-b/config",
  );
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-b", exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", { name: "prod · fixture-b/config", exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/connections-import.png" });
});

test("cancelled import preserves selection and resumes querying", async ({ page }) => {
  await installFixture(page, "cancel");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await openContextActions(page);
  await page.getByRole("button", { name: "Importar kubeconfig" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confiar e conectar" })).toHaveCount(0);
});

test("old foreground response is discarded after source import", async ({ page }) => {
  await installFixture(page, "delayed");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect
    .poll(() => page.evaluate(() => typeof (window as unknown as FixtureWindow).__releaseFixture))
    .toBe("function");
  await openContextActions(page);
  await page.getByRole("button", { name: "Importar kubeconfig" }).click();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-b", exact: true })).toBeVisible();
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "pod-from-b", exact: true })).toBeVisible();
});

test("missing default kubeconfig still allows explicit import", async ({ page }) => {
  await installFixture(page, "missing-default");
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("Arquivo kubeconfig não encontrado.");
  await openContextActions(page);
  await page.getByRole("button", { name: "Importar kubeconfig" }).click();
  await expect(page.getByRole("button", { name: "Confiar e conectar" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("invalid import reports an error and keeps previous selection usable", async ({ page }) => {
  await installFixture(page, "import-error");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await openContextActions(page);
  await page.getByRole("button", { name: "Importar kubeconfig" }).click();
  await expect(page.getByRole("alert")).toContainText("YAML inválido");
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
});

test("old background namespace response cannot repopulate a replaced source", async ({ page }) => {
  await installFixture(page, "reimport-namespace");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  const namespaceMenu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaceMenu.getByRole("button", { name: "Todos", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => typeof (window as unknown as FixtureWindow).__releaseFixture))
    .toBe("function");
  await openContextActions(page);
  await page.getByRole("button", { name: "Importar kubeconfig" }).click();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  await namespaceMenu.getByRole("button", { name: "Todos", exact: true }).click();
  await expect(
    namespaceMenu.getByRole("button", { name: "fixture-team", exact: true }),
  ).toBeVisible();
  await expect(
    namespaceMenu.getByRole("button", { name: "stale-namespace", exact: true }),
  ).toHaveCount(0);
});

test("reload discards an old foreground result and requires trust before querying again", async ({
  page,
}) => {
  await installFixture(page, "reload-delayed");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect
    .poll(() => page.evaluate(() => typeof (window as unknown as FixtureWindow).__releaseFixture))
    .toBe("function");
  const callsBefore = await page.evaluate(
    () =>
      (window as unknown as FixtureWindow).__fixtureCalls.filter(
        (call) => call === "list_resources",
      ).length,
  );
  await openContextActions(page);
  await page.getByRole("button", { name: "Recarregar fontes" }).click();
  await expect(page.getByRole("button", { name: "Confiar e conectar" })).toBeVisible();
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as FixtureWindow).__fixtureCalls.filter(
          (call) => call === "list_resources",
        ).length,
    ),
  ).toBe(callsBefore);
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-after-reload", exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/connections-reload.png" });
});

test("reload discards old background namespaces", async ({ page }) => {
  await installFixture(page, "reload-namespace");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await menu.getByRole("button", { name: "Todos", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => typeof (window as unknown as FixtureWindow).__releaseFixture))
    .toBe("function");
  await openContextActions(page);
  await page.getByRole("button", { name: "Recarregar fontes" }).click();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-after-reload", exact: true })).toBeVisible();
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  await menu.getByRole("button", { name: "Todos", exact: true }).click();
  await expect(menu.getByRole("button", { name: "fixture-team", exact: true })).toBeVisible();
  await expect(menu.getByRole("button", { name: "stale-namespace", exact: true })).toHaveCount(0);
});

test("failed source stays blocked until a successful reload and explicit trust", async ({
  page,
}) => {
  await installFixture(page, "reload-error");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await openContextActions(page);
  await page.getByRole("button", { name: "Recarregar fontes" }).click();
  await expect(page.getByRole("alert").first()).toContainText("YAML inválido");
  await expect(page.getByRole("button", { name: "Confiar e conectar" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Atualizar" })).toBeDisabled();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toHaveCount(0);
  await openContextActions(page);
  await page.getByRole("button", { name: "Recarregar fontes" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-after-reload", exact: true })).toBeVisible();
});

test("removed selection is cleared and a new context can be chosen after reload", async ({
  page,
}) => {
  await installFixture(page, "reload-changed");
  await page.goto("/");
  await openContextActions(page);
  await page.getByRole("button", { name: "Recarregar fontes" }).click();
  await expect(
    page.getByText("Nenhum contexto selecionado. Escolha um na barra lateral."),
  ).toBeVisible();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });
  await menu.getByRole("button", { name: "Nenhum contexto", exact: true }).click();
  await menu.getByRole("button", { name: "staging" }).click();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-after-reload", exact: true })).toBeVisible();
});

test("IPC reload failure keeps the UI from querying its previous trusted snapshot", async ({
  page,
}) => {
  await installFixture(page, "reload-ipc-error");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await openContextActions(page);
  await page.getByRole("button", { name: "Recarregar fontes" }).click();
  await expect(page.getByRole("alert").first()).toContainText("Não foi possível recarregar");
  await expect(page.getByRole("button", { name: "Confiar e conectar" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Atualizar" })).toBeDisabled();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toHaveCount(0);
});

test("environment alias persists across sessions, is searchable, and clears to the original name", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByText("Aliases de ambiente", { exact: true }).click();
  const alias = page.getByRole("textbox", {
    name: "Alias de ambiente para prod em fixture-a/config",
    exact: true,
  });
  await alias.fill("Produção SP");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "Produção SP", exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "Produção SP", exact: true })).toBeVisible();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });
  await menu.getByRole("button", { name: "Todos os contextos", exact: true }).click();
  await page.getByRole("searchbox", { name: "Buscar contexto" }).fill("Produção SP");
  await expect(menu.getByRole("button", { name: "Produção SP", exact: true })).toBeVisible();
  await page.getByRole("searchbox", { name: "Buscar contexto" }).fill("fixture-a/config");
  await expect(menu.getByRole("button", { name: "Produção SP", exact: true })).toBeVisible();
  await menu.getByRole("button", { name: "Todos os contextos", exact: true }).click();
  await page.getByText("Aliases de ambiente", { exact: true }).click();
  await expect(alias).toHaveValue("Produção SP");
  await page.screenshot({ path: "test-results/connections-alias.png" });
  await alias.fill("");
  await expect(page.getByRole("cell", { name: "prod", exact: true })).toBeVisible();
});

test("a preferences file that cannot be saved keeps the alias usable with a warning", async ({
  page,
}) => {
  await installFixture(page, "normal", {
    problem: { kind: "save-failed", message: "Não foi possível salvar as preferências." },
  });
  await page.goto("/");
  await page.getByText("Aliases de ambiente", { exact: true }).click();
  await page
    .getByRole("textbox", { name: "Alias de ambiente para prod em fixture-a/config", exact: true })
    .fill("Equipe");
  await expect(page.getByRole("alert")).toContainText("não foi possível salvá-lo");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "Equipe", exact: true })).toBeVisible();
});

test("the aliases of the old local storage move to the backend once and nothing stays in the WebView", async ({
  page,
}) => {
  const backend = await installFixture(page);
  const legacy = JSON.stringify({ [JSON.stringify(["fixture-a/config", "prod"])]: "Antigo SP" });
  await page.addInitScript((json) => {
    // Seeded once per tab, so the reload below does not bring the old copy back.
    if (!window.sessionStorage.getItem("seeded")) {
      window.localStorage.setItem("dimkube.environment-aliases.v1", json);
      window.sessionStorage.setItem("seeded", "1");
    }
  }, legacy);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "Antigo SP", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.localStorage.length)).toBe(0);
  await page.reload();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "Antigo SP", exact: true })).toBeVisible();
  const commands = backend.calls.map((call) => call.command);
  expect(commands.filter((command) => command === "preferences_import_legacy")).toHaveLength(1);
  expect(commands.filter((command) => command === "preferences_get")).toHaveLength(1);
});

test("hidden table columns are kept per table across restarts and managed in the Preferências tab", async ({
  page,
}) => {
  const backend = await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  const headers = () => page.getByRole("columnheader").allTextContents();
  expect(await headers()).toContain("Restarts");

  await page.getByText("Colunas", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Restarts" }).uncheck();
  await page.getByRole("checkbox", { name: "Criado" }).uncheck();
  expect(await headers()).not.toContain("Restarts");
  expect(await headers()).not.toContain("Criado");
  expect(await headers()).toContain("Nome");
  await expect(page.getByRole("checkbox", { name: "Nome" })).toHaveCount(0);
  await page.screenshot({ path: "coverage/capturas/M11/m11-01-colunas.png" });
  await expect
    .poll(() => backend.state.preferences.columns)
    .toEqual({
      pods: ["restarts", "age"],
    });

  // A restart (reload) keeps the choice; another table is not affected.
  await page.reload();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  expect(await headers()).not.toContain("Restarts");
  await page.getByRole("button", { name: /Deployments/ }).click();
  await expect(page.getByRole("heading", { name: "Deployments · Todos" })).toBeVisible();
  await expect(page.getByText(/^Colunas$/)).toBeVisible();

  // The tab lists it and takes it back.
  await page.getByRole("button", { name: "Preferências" }).click();
  const tab = page.getByRole("region", { name: "Preferências" });
  await expect(tab).toContainText("Pods oculta Restarts, Criado");
  await page.screenshot({ path: "coverage/capturas/M11/m11-01-preferencias.png" });
  await tab.getByRole("button", { name: "Restaurar padrões" }).click();
  await expect(tab).toContainText("Credenciais e kubeconfigs não são tocados");
  await tab.getByRole("button", { name: "Confirmar restauração" }).click();
  await expect(tab).toContainText("Todas as tabelas mostram todas as colunas");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Pods" }).click();
  await expect(page.getByRole("columnheader", { name: "Restarts" })).toBeVisible();
  expect(backend.state.preferences.columns).toEqual({});
  expect(await page.evaluate(() => window.localStorage.length + window.sessionStorage.length)).toBe(
    0,
  );
});

test("a damaged preferences file does not stop the app: defaults, a notice, and the first save moves on", async ({
  page,
}) => {
  const backend = await installFixture(page, "normal", {
    problem: {
      kind: "unreadable",
      message:
        "O arquivo de preferências estava ilegível (corrompido, incompleto ou fora do formato) e foi ignorado: valem os padrões, e as marcas de proteção dos contextos também deixam de valer (marque-os de novo em “Proteção de contextos”). Ao salvar a próxima mudança, uma cópia dele é guardada ao lado.",
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  // The app is fully usable with the defaults.
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  expect(await page.getByRole("columnheader").allTextContents()).toContain("Restarts");
  await page.getByRole("button", { name: "Preferências" }).click();
  const tab = page.getByRole("region", { name: "Preferências" });
  await expect(tab.getByRole("alert")).toContainText("estava ilegível");
  await page.screenshot({ path: "coverage/capturas/M11/m11-01-arquivo-corrompido.png" });
  // Saving anything keeps a copy of the damaged file and clears the notice.
  await page.keyboard.press("Escape");
  await page.getByText("Colunas", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Restarts" }).uncheck();
  await page.getByRole("button", { name: "Preferências" }).click();
  await expect(tab.getByRole("alert")).toHaveCount(0);
  await expect(tab).toContainText("preferences.json.corrupt");
  expect(backend.state.preferences.columns.pods).toEqual(["restarts"]);
});

test("preferences from an older version are migrated and said so until the next save", async ({
  page,
}) => {
  await installFixture(page, "normal", {
    migratedFrom: 0,
    dropped: 2,
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "pt-BR",
      connections: {},
      theme: "system",
      aliases: { [JSON.stringify(["fixture-a/config", "prod"])]: "Produção SP" },
      columns: {},
      shortcuts: {},
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  // What the old file held is in use right away.
  await expect(page.getByRole("cell", { name: "Produção SP", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Preferências" }).click();
  const tab = page.getByRole("region", { name: "Preferências" });
  await expect(tab).toContainText("O arquivo era da versão 0 e foi atualizado para o esquema 7");
  await expect(tab).toContainText("2 entradas do arquivo foram ignoradas");
  await expect(tab).toContainText("Produção SP");
  await page.screenshot({ path: "coverage/capturas/M11/m11-01-migracao.png" });
  await tab.getByRole("button", { name: "Remover o alias Produção SP" }).click();
  await expect(tab).not.toContainText("O arquivo era da versão 0");
  await expect(tab).toContainText("Nenhum alias");
});

const prodAlias = JSON.stringify(["fixture-a/config", "prod"]);

test("a workspace is exported by parts under a name, and the file name is all the screen learns", async ({
  page,
}) => {
  const backend = await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Preferências" }).click();
  const tab = page.getByRole("region", { name: "Preferências" });
  const exportPanel = tab.getByRole("region", { name: "Exportar workspace" });
  await expect(exportPanel.getByLabel("Aliases de ambiente")).not.toBeChecked();
  await expect(exportPanel).toContainText("caminho do kubeconfig");
  await exportPanel.getByLabel("Nome do workspace (opcional)").fill("  Equipe SRE  ");
  await exportPanel.getByLabel("Atalhos personalizados").uncheck();
  await exportPanel.getByRole("button", { name: "Exportar workspace…" }).click();
  await expect(exportPanel.getByRole("status")).toHaveText(
    "Workspace gravado como dimkube-workspace.json.",
  );
  expect(backend.workspace.exports).toEqual([
    {
      name: "Equipe SRE",
      sections: {
        appearance: true,
        aliases: false,
        columns: true,
        shortcuts: false,
        connections: false,
      },
    },
  ]);
  // Nothing of the file leaves the backend: no folder, no content, nothing in the WebView.
  await expect(tab).not.toContainText("C:\\");
  expect(await page.evaluate(() => window.localStorage.length + window.sessionStorage.length)).toBe(
    0,
  );
  // With nothing chosen there is nothing to export.
  for (const option of ["Aparência", "Colunas ocultas", "Atalhos personalizados"]) {
    await exportPanel.getByLabel(new RegExp(option)).uncheck();
  }
  await expect(exportPanel.getByRole("button", { name: "Exportar workspace…" })).toBeDisabled();
});

test("importing shows a preview first, applies nothing until confirmed and touches no cluster", async ({
  page,
}) => {
  const backend = await installFixture(page, "normal", FOLLOWS_SYSTEM);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Preferências" }).click();
  const tab = page.getByRole("region", { name: "Preferências" });

  backend.workspace.file = {
    name: "Equipe SRE",
    language: "en",
    theme: "dark",
    aliases: { [prodAlias]: "Produção SP" },
    columns: { pods: ["restarts", "age"] },
    shortcuts: { "open-logs": "Ctrl+L" },
    ignored: ["1 × alias com texto fora das regras"],
  };
  const commandsBefore = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureCalls.length,
  );
  await tab.getByRole("button", { name: "Importar workspace…" }).click();
  const preview = tab.getByRole("region", { name: "Pré-visualização da importação" });
  await expect(preview).toContainText("Equipe SRE");
  await expect(preview).toContainText("Nada foi aplicado ainda");
  await expect(preview).toContainText("1 entrada será ignorada por não seguir as regras");
  await expect(preview.getByRole("region", { name: "Prévia de Aparência" })).toContainText(
    "Idioma: Português (Brasil) → English",
  );
  await expect(
    preview.getByRole("region", { name: "Prévia de Colunas personalizadas" }),
  ).toContainText("Pods: Restarts, Criado");
  await expect(preview).toContainText("5 alterações serão aplicadas.");
  await page.setViewportSize({ width: 1280, height: 1250 });
  await preview.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "coverage/capturas/M11/m11-02-previa.png" });

  // Previewing changed nothing: not the preferences, not the table.
  expect(backend.state.preferences.theme).toBe("system");
  expect(backend.state.preferences.aliases).toEqual({});
  expect(backend.workspace.pending).not.toBeNull();

  await preview.getByRole("button", { name: "Aplicar importação" }).click();
  // The file brought English and the dark theme: the screen is already in both.
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const imported = page.getByRole("region", { name: "Preferences" });
  await expect(imported.getByRole("status").filter({ hasText: "Workspace imported" })).toHaveText(
    "Workspace imported: 5 changes applied.",
  );
  await expect(preview).toHaveCount(0);
  // Importing and applying never reached a cluster: the workspace and preference commands are
  // answered by the backend's own store, and nothing else was asked of the app. No connection was
  // opened, no query was started and nothing was written or run.
  const during = (
    await page.evaluate(() => (window as unknown as FixtureWindow).__fixtureCalls)
  ).slice(commandsBefore);
  expect(
    during.filter((command) =>
      /^(apply_|delete_|scale_|restart_|rollback_|create_|kubectl_|terminal_|port_forward_|container_|logs_|import_kubeconfig|reload_connections|trust)/.test(
        command,
      ),
    ),
  ).toEqual([]);
  expect(await page.evaluate(() => window.localStorage.length + window.sessionStorage.length)).toBe(
    0,
  );

  expect(backend.state.preferences).toEqual({
    language: "en",
    theme: "dark",
    aliases: { [prodAlias]: "Produção SP" },
    columns: { pods: ["restarts", "age"] },
    shortcuts: { "open-logs": "Ctrl+L" },
    connections: {},
    protection: {},
    forwards: [],
    density: "compact",
    startScreen: "list",
  });
  await expect(imported).toContainText("Produção SP");
  await expect(imported).toContainText("Pods hides Restarts, Created");
  await page.screenshot({ path: "coverage/capturas/M11/m11-02-aplicado.png" });

  // The imported alias and columns are in use in the table right away.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("cell", { name: "Produção SP", exact: true })).toBeVisible();
  expect(await page.getByRole("columnheader").allTextContents()).not.toContain("Restarts");

  // A restart keeps what was imported. Preferences are a dialog outside the session: it
  // does not come back by itself, and the list (in the language that was imported) is in front.
  await page.reload();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("tab", { selected: true })).toHaveText(/Pods/);
  await page.getByRole("button", { name: "Trust and connect" }).click();
  await expect(page.getByRole("cell", { name: "Produção SP", exact: true })).toBeVisible();
});

test("a workspace the reader refuses is explained and changes nothing", async ({ page }) => {
  const backend = await installFixture(page, "normal", FOLLOWS_SYSTEM);
  await page.goto("/");
  await page.getByRole("button", { name: "Preferências" }).click();
  const tab = page.getByRole("region", { name: "Preferências" });
  backend.workspace.refusal =
    "O arquivo tem um campo proibido (aliases[…].token): workspaces não carregam tokens, certificados, Secrets, comandos, logs nem histórico de terminal. Nada foi importado.";
  await tab.getByRole("button", { name: "Importar workspace…" }).click();
  await expect(tab.getByRole("alert")).toContainText("campo proibido (aliases[…].token)");
  await expect(tab.getByRole("alert")).toContainText("Nada foi importado");
  await expect(tab.getByRole("region", { name: "Pré-visualização da importação" })).toHaveCount(0);
  await page.screenshot({ path: "coverage/capturas/M11/m11-02-recusa.png" });
  expect(backend.state.preferences.theme).toBe("system");
  const applies = backend.calls.filter((call) => call.command === "workspace_import_apply");
  expect(applies).toEqual([]);

  // Cancelling a good preview applies nothing either.
  backend.workspace.refusal = null;
  backend.workspace.file = { theme: "dark" };
  await tab.getByRole("button", { name: "Importar workspace…" }).click();
  const preview = tab.getByRole("region", { name: "Pré-visualização da importação" });
  await expect(preview).toBeVisible();
  await expect(tab.getByRole("alert")).toHaveCount(0);
  await preview.getByRole("button", { name: "Cancelar" }).click();
  await expect(preview).toHaveCount(0);
  expect(backend.state.preferences.theme).toBe("system");
  expect(backend.workspace.pending).toBeNull();
});

test("a preview that went stale is refused when applied, and the file can be opened again", async ({
  page,
}) => {
  const backend = await installFixture(page, "normal", {
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "pt-BR",
      connections: {},
      theme: "system",
      aliases: { [prodAlias]: "Meu nome" },
      columns: {},
      shortcuts: {},
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Preferências" }).click();
  const tab = page.getByRole("region", { name: "Preferências" });
  backend.workspace.file = { aliases: { [prodAlias]: "Do arquivo" } };
  await tab.getByRole("button", { name: "Importar workspace…" }).click();
  const preview = tab.getByRole("region", { name: "Pré-visualização da importação" });
  await expect(preview).toContainText("Meu nome → Do arquivo");
  // The person's own alias changes before they confirm.
  backend.state.preferences.aliases[prodAlias] = "Digitado";
  await preview.getByRole("button", { name: "Aplicar importação" }).click();
  await expect(tab.getByRole("alert")).toContainText("mudaram desde a pré-visualização");
  await expect(preview).toHaveCount(0);
  expect(backend.state.preferences.aliases[prodAlias]).toBe("Digitado");
  await tab.getByRole("button", { name: "Importar workspace…" }).click();
  await expect(preview).toContainText("Digitado → Do arquivo");
  await preview.getByRole("button", { name: "Aplicar importação" }).click();
  await expect(tab.getByRole("status").filter({ hasText: "Workspace importado" })).toBeVisible();
  expect(backend.state.preferences.aliases[prodAlias]).toBe("Do arquivo");
});

async function openIdentityList(page: Page) {
  await installFixture(page, "reference-identity");
  await page.goto("/");
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });
  await menu.getByRole("button").first().click();
  await menu.getByRole("button", { name: /fixture-b/ }).click();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(4);
}

async function ipcCalls(page: Page) {
  return page.evaluate(() => (window as unknown as FixtureWindow).__fixtureCalls);
}

for (const [resource, kind] of [
  ["Pods", "Pod"],
  ["Deployments", "Deployment"],
  ["StatefulSets", "StatefulSet"],
  ["ReplicaSets", "ReplicaSet"],
  ["DaemonSets", "DaemonSet"],
  ["Jobs", "Job"],
  ["CronJobs", "CronJob"],
  ["Nodes", "Node"],
  ["EndpointSlices", "EndpointSlice"],
  ["Ingresses", "Ingress"],
  ["NetworkPolicies", "NetworkPolicy"],
  ["ConfigMaps", "ConfigMap"],
  ["ServiceAccounts", "ServiceAccount"],
  ["PVCs", "PersistentVolumeClaim"],
  ["PVs", "PersistentVolume"],
  ["StorageClasses", "StorageClass"],
  ["HPAs", "HorizontalPodAutoscaler"],
  ["Services", "Service"],
  ["Namespaces", "Namespace"],
]) {
  test(`explicit ${kind} detail loads YAML, metadata, conditions and UID events without requerying on tab switches`, async ({
    page,
  }) => {
    await installFixture(page);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("#namespace-tab-panel tr.resource-table__row")).toHaveCount(1);
    if (resource !== "Pods") {
      const menu = page
        .locator("section.menu")
        .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
      await menu.getByRole("button", { name: "Pods", exact: true }).click();
      await menu.getByRole("button", { name: new RegExp(`^${resource}`) }).click();
    }
    if (["StatefulSets", "ReplicaSets", "DaemonSets"].includes(resource)) {
      await expect(
        page.getByRole("columnheader", {
          name: resource === "DaemonSets" ? "Nós prontos" : "Réplicas prontas",
        }),
      ).toBeVisible();
      await expect(page.locator("#namespace-tab-panel tr.resource-table__row")).toContainText(
        "1/1",
      );
    }
    if (resource === "CronJobs") {
      await expect(page.getByRole("columnheader", { name: "Novos disparos" })).toBeVisible();
      await expect(page.getByRole("cell", { name: "Suspensos", exact: true })).toBeVisible();
      await expect(
        page.getByRole("cell", { name: "Agenda: @daily; Jobs ativos: 1", exact: true }),
      ).toBeVisible();
    }
    if (resource === "EndpointSlices") {
      await expect(page.getByRole("columnheader", { name: "Tipo de endereço" })).toBeVisible();
      await expect(page.getByRole("cell", { name: "IPv6", exact: true })).toBeVisible();
      await expect(
        page.getByRole("cell", { name: "Service: web; Endpoints: 2", exact: true }),
      ).toBeVisible();
    }
    if (resource === "Jobs") {
      await expect(page.getByRole("columnheader", { name: "Condição", exact: true })).toBeVisible();
      await expect(page.getByRole("cell", { name: "2/3 conclusões", exact: true })).toBeVisible();
    }
    await page.locator("#namespace-tab-panel tr.resource-table__row").press("Enter");
    await expect(page.getByLabel("YAML do recurso")).toHaveCount(0);
    await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
    await expect(page.getByLabel("Metadados do recurso")).toContainText("parent-uid");
    if (resource === "EndpointSlices") {
      await expect(page.getByRole("columnheader", { name: "Tipo de endereço" })).toHaveCount(0);
      await expect(page.getByText(/As contagens pertencem somente a este slice/)).toBeVisible();
      await expect(page.getByText("O recurso não informou condições.")).toBeVisible();
      await openSection(page, "YAML");
      for (const value of [
        "discovery.k8s.io/v1",
        "2001:db8::1",
        "serving: true",
        "terminating: true",
        "port: 8080",
        "worker-1",
        "zone-a",
      ])
        await expect(page.getByLabel("YAML do recurso")).toContainText(value);
    } else if (resource === "HPAs") {
      await expect(page.getByText(/condição ScalingActive do HPA/)).toBeVisible();
      await openSection(page, "YAML");
      for (const value of ["scaleTargetRef:", "kind: Deployment", "type: Resource"])
        await expect(page.getByLabel("YAML do recurso")).toContainText(value);
    } else if (resource === "StorageClasses") {
      await expect(page.getByText(/grupo storage\.k8s\.io/)).toBeVisible();
      await expect(page.getByText("O recurso não informou condições.")).toBeVisible();
      await openSection(page, "YAML");
      for (const value of [
        "provisioner: ebs.csi.aws.com",
        "synthetic-parameter",
        "synthetic-option",
      ])
        await expect(page.getByLabel("YAML do recurso")).toContainText(value);
    } else if (resource === "PVs") {
      await expect(page.getByText(/Recurso de escopo do cluster/)).toBeVisible();
      await expect(page.getByText("O recurso não informou condições.")).toBeVisible();
      await openSection(page, "YAML");
      for (const value of ["claimRef:", "storageClassName: fast", "path: /synthetic"])
        await expect(page.getByLabel("YAML do recurso")).toContainText(value);
    } else if (resource === "PVCs") {
      await expect(page.getByText(/não confirma montagem/)).toBeVisible();
      await expect(page.getByText("O recurso não informou condições.")).toBeVisible();
      await openSection(page, "YAML");
      for (const value of ["volumeName: pv-1", "storageClassName: fast", "phase: Bound"])
        await expect(page.getByLabel("YAML do recurso")).toContainText(value);
    } else if (resource === "ServiceAccounts") {
      await expect(page.getByText(/Automount declarado é a preferência/)).toBeVisible();
      await expect(page.getByText("O recurso não informou condições.")).toBeVisible();
      await openSection(page, "YAML");
      for (const value of ["automountServiceAccountToken: true", "do-not-resolve", "registry"])
        await expect(page.getByLabel("YAML do recurso")).toContainText(value);
    } else if (resource === "ConfigMaps") {
      await expect(page.getByText(/data contém texto UTF-8/)).toBeVisible();
      await expect(page.getByText("O recurso não informou condições.")).toBeVisible();
      await openSection(page, "YAML");
      for (const value of ["immutable: true", "data:", "linha 2 çã", "binaryData:", "AP8="])
        await expect(page.getByLabel("YAML do recurso")).toContainText(value);
    } else if (resource === "NetworkPolicies") {
      await expect(page.getByText(/As políticas são aditivas por direção/)).toBeVisible();
      await expect(page.getByText("O recurso não informou condições.")).toBeVisible();
      await openSection(page, "YAML");
      for (const value of [
        "networking.k8s.io/v1",
        "podSelector: {}",
        "policyTypes: [Ingress, Egress]",
        "ingress: []",
        "- {}",
      ])
        await expect(page.getByLabel("YAML do recurso")).toContainText(value);
    } else if (resource === "Ingresses") {
      await expect(page.getByText(/A classe declarada não confirma/)).toBeVisible();
      await expect(page.getByText("O recurso não informou condições.")).toBeVisible();
      await openSection(page, "YAML");
      for (const value of [
        "networking.k8s.io/v1",
        "ingressClassName: nginx",
        "pathType: Prefix",
        "secretName: web-tls",
        "192.0.2.1",
      ])
        await expect(page.getByLabel("YAML do recurso")).toContainText(value);
      expect((await ipcCalls(page)).filter((c) => /secret/i.test(c))).toEqual([]);
    } else {
      await expect(page.getByRole("table", { name: "Condições do recurso" })).toContainText(
        "False",
      );
    }
    await openSection(page, "YAML");
    await expect(page.getByLabel("YAML do recurso")).toContainText(`kind: ${kind}`);
    await openSection(page, /^Eventos/);
    await expect(page.getByRole("table", { name: "Eventos do recurso" })).toContainText("BackOff");
    await openSection(page, "Visão geral");
    const before = await ipcCalls(page);
    const selected = await page.getByRole("tab", { selected: true }).getAttribute("id");
    await page.getByRole("tab").first().click();
    await page.locator(`#${selected}`).click();
    expect(await ipcCalls(page)).toEqual(before);
    await page.screenshot({ path: `test-results/detail-${kind.toLowerCase()}.png` });
  });
}

test("event denial and partial pages remain distinct from unavailable detail", async ({ page }) => {
  for (const scenario of ["detail-denied", "detail-partial", "detail-recreated"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await page.locator("tr.resource-table__row").press("Enter");
    await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
    if (scenario === "detail-recreated") {
      await expect(page.getByRole("alert")).toContainText("recriado");
      await expect(page.getByLabel("YAML do recurso")).toHaveCount(0);
    } else {
      await openSection(page, "YAML");
      await expect(page.getByLabel("YAML do recurso")).toBeVisible();
      await openSection(page, /^Eventos/);
      await expect(page.getByRole("alert")).toContainText(
        scenario === "detail-denied" ? "HTTP 403" : "Eventos parciais",
      );
    }
  }
});

test("closing or hiding a pending detail cancels its lane and discards the late reply", async ({
  page,
}) => {
  await installFixture(page, "detail-delayed");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await page.locator("tr.resource-table__row").press("Enter");
  const selected = await page.getByRole("tab", { selected: true }).getAttribute("id");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Consultando" })).toBeVisible();
  await page.getByRole("tab").first().click();
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  await page.locator(`#${selected}`).click();
  await expect(page.getByLabel("YAML do recurso")).toHaveCount(0);
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await page.getByRole("button", { name: /Fechar detalhes/ }).click();
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  await expect(page.getByRole("tab")).toHaveCount(1);
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  expect(
    requests.filter(
      (r) =>
        r.command === "cancel_queries" && (r.args.ticket as { lane: string }).lane === "detail",
    ),
  ).toHaveLength(2);
});

test("detail tabs isolate homonyms, deduplicate targets and preserve focus without IPC", async ({
  page,
}) => {
  await openIdentityList(page);
  const before = await ipcCalls(page);
  const rows = page.locator("tr.resource-table__row");
  await rows.nth(0).focus();
  await rows.nth(0).press("Enter");
  const first = page.getByRole("tab", { selected: true });
  await expect(first).toBeFocused();
  await expect(page.getByRole("tabpanel")).toContainText("connection-a");
  await expect(page.getByRole("tabpanel")).toContainText("team-a");
  await first.press("Home");
  await expect(page.getByRole("tab", { name: "Pods · Todos", exact: true })).toBeFocused();
  await expect(rows.nth(0)).toHaveAttribute("aria-current", "true");
  await rows.nth(3).dblclick();
  await expect(page.getByRole("tabpanel")).toContainText("connection-b");
  await expect(page.getByRole("tabpanel")).toContainText("team-b");
  await page.getByRole("tab", { selected: true }).press("ArrowLeft");
  await expect(page.getByRole("tabpanel")).toContainText("connection-a");
  await page.getByRole("tab", { selected: true }).press("Home");
  await rows.nth(0).press("Enter");
  await expect(page.getByRole("tab")).toHaveCount(3);
  await page.keyboard.press("F5");
  await page.getByRole("tab", { selected: true }).press("Delete");
  await expect(page.getByRole("tabpanel")).toContainText("connection-b");
  await expect(page.getByRole("tab", { selected: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(rows.nth(3)).toBeFocused();
  expect(await ipcCalls(page)).toEqual(before);
});

test("local filters compose, survive tab navigation and clear without querying", async ({
  page,
}) => {
  await openIdentityList(page);
  const before = await ipcCalls(page);
  await page.getByRole("searchbox", { name: "Buscar por nome" }).fill("api");
  await openFilters(page);
  await page
    .getByRole("combobox", { name: "Filtrar contexto carregado" })
    .selectOption("connection-b");
  await openFilters(page);
  await page.getByRole("combobox", { name: "Filtrar status" }).selectOption("Running");
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").last().press("Enter");
  await page.getByRole("tab", { name: "Pods · Todos", exact: true }).click();
  await expect(page.getByRole("searchbox", { name: "Buscar por nome" })).toHaveValue("api");
  await openFilters(page);
  await expect(page.getByRole("combobox", { name: "Filtrar contexto carregado" })).toHaveValue(
    "connection-b",
  );
  await openFilters(page);
  await expect(page.getByRole("combobox", { name: "Filtrar status" })).toHaveValue("Running");
  await page.getByRole("searchbox", { name: "Buscar por nome" }).fill("ausente");
  await expect(
    page.getByText("Nenhum item corresponde aos filtros nos dados carregados."),
  ).toBeVisible();
  await openFilters(page);
  await page.getByRole("button", { name: "Limpar filtros" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(4);
  expect(await ipcCalls(page)).toEqual(before);
  await page.screenshot({ path: "test-results/navigation-list.png" });
});

test("row keyboard navigation and tab wrapping preserve the target and return focus", async ({
  page,
}) => {
  await openIdentityList(page);
  const before = await ipcCalls(page);
  const rows = page.locator("tr.resource-table__row");
  await rows.nth(0).focus();
  await page.keyboard.press("End");
  await expect(rows.nth(3)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(rows.nth(2)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(rows.nth(0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tabpanel")).toContainText("team-b");
  await page.getByRole("tab", { selected: true }).press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Pods · Todos", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.screenshot({ path: "test-results/navigation-detail.png" });
  await page.getByRole("button", { name: /Fechar detalhes/ }).click();
  await expect(rows.nth(1)).toBeFocused();
  expect(await ipcCalls(page)).toEqual(before);
});

test("a detail snapshot retains the old UID after recreation and a new UID opens separately", async ({
  page,
}) => {
  await installFixture(page, "reference-recreated");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  const row = page.locator("tr.resource-table__row");
  await row.press("Enter");
  await expect(page.getByRole("tabpanel")).toContainText("connection-a-uid");
  await page.getByRole("tab", { name: "Pods · Todos", exact: true }).click();
  await page.getByRole("button", { name: "Atualizar" }).click();
  await expect(row).not.toHaveAttribute("aria-current");
  await row.press("Enter");
  await expect(page.getByRole("tabpanel")).toContainText("new-uid");
  await expect(page.getByRole("tab")).toHaveCount(3);
  await page.getByRole("tab", { selected: true }).press("ArrowLeft");
  await expect(page.getByRole("tabpanel")).toContainText("connection-a-uid");
});

test("closing a filtered-out origin falls back to the list tab without changing filters", async ({
  page,
}) => {
  await openIdentityList(page);
  await page.locator("tr.resource-table__row").first().press("Enter");
  const detailId = await page.getByRole("tab", { selected: true }).getAttribute("id");
  await page.getByRole("tab", { name: "Pods · Todos", exact: true }).click();
  await page.getByRole("searchbox", { name: "Buscar por nome" }).fill("ausente");
  await page.locator(`#${detailId}`).click();
  const before = await ipcCalls(page);
  await page.keyboard.press("Delete");
  await expect(page.getByRole("tab", { name: "Pods · Todos", exact: true })).toBeFocused();
  await expect(page.getByRole("searchbox", { name: "Buscar por nome" })).toHaveValue("ausente");
  expect(await ipcCalls(page)).toEqual(before);
});

test("changing list namespace cannot retarget an open detail and closing uses a safe focus fallback", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await page.locator("tr.resource-table__row").press("Enter");
  const detailId = await page.getByRole("tab", { selected: true }).getAttribute("id");
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await menu.getByRole("button", { name: "Todos", exact: true }).click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-next");
  await page.getByRole("button", { name: "Usar namespace team-next", exact: true }).click();
  await expect(page.locator("#namespace-tab-panel tr.resource-table__row")).toContainText(
    "team-next",
  );
  await expect(page.getByRole("tabpanel")).toContainText("fixture-team");
  await expect(page.getByRole("tabpanel")).not.toContainText("team-next");
  const before = await ipcCalls(page);
  await page.getByRole("tab", { name: "Pods · team-next", exact: true }).click();
  await page.locator(`#${detailId}`).click();
  await page.keyboard.press("Delete");
  await expect(page.getByRole("tab", { name: "Pods · team-next", exact: true })).toBeFocused();
  expect(await ipcCalls(page)).toEqual(before);
});

async function startPages(page: Page, scenario: TransportScenario) {
  await installFixture(page, scenario);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-page-one", exact: true }).first()).toBeVisible();
}

test("server query accumulates pages and refresh starts again with applied selectors", async ({
  page,
}) => {
  await startPages(page, "server-pages");
  await expect(page.getByRole("alert")).toContainText("Consulta parcial");
  const resourceMenu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await resourceMenu.getByRole("button").first().click();
  await expect(resourceMenu.locator(".resource-menu__count").first()).toHaveText("1+");
  await page.keyboard.press("Escape");
  await openFilters(page);
  await page.getByRole("textbox", { name: "Nome exato no servidor" }).fill("api");
  await openFilters(page);
  await page
    .getByRole("textbox", { name: "Labels no servidor" })
    .fill("app=web,tier in (api,worker)");
  await openFilters(page);
  await page.getByRole("button", { name: "Aplicar consulta" }).click();
  await expect(page.getByRole("cell", { name: "api", exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Carregar próxima página" }).click();
  await expect(page.getByRole("cell", { name: "api", exact: true })).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Carregar próxima página" })).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await resourceMenu.getByRole("button").first().click();
  await expect(resourceMenu.locator(".resource-menu__count").first()).toHaveText("2");
  await page.keyboard.press("Escape");
  const requests = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests.filter(
      (r) => r.command === "list_resources",
    ),
  );
  const pages = requests.filter(
    (r) => (r.args.query as { exactName: string })?.exactName === "api",
  );
  expect(pages).toHaveLength(2);
  expect(pages[1].args.query).toEqual({
    exactName: "api",
    labelSelector: "app=web,tier in (api,worker)",
  });
  expect(pages[1].args.cursors).toEqual({ "connection-a": "cursor-connection-a" });
  await page.getByRole("button", { name: "Atualizar" }).click();
  await expect(page.getByRole("cell", { name: "api", exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Carregar próxima página" })).toBeEnabled();
  await page.screenshot({ path: "test-results/server-query-pages.png" });
});

test("local search only filters received rows and page errors preserve data and retry", async ({
  page,
}) => {
  await startPages(page, "server-page-error");
  const before = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureCalls.length,
  );
  await page.getByRole("searchbox", { name: "Buscar por nome", exact: true }).fill("unloaded");
  await expect(page.getByRole("cell", { name: "pod-page-one", exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as unknown as FixtureWindow).__fixtureCalls.length),
  ).toBe(before);
  await page.getByRole("searchbox", { name: "Buscar por nome", exact: true }).clear();
  await page.getByRole("button", { name: "Carregar próxima página" }).click();
  await expect(page.getByRole("cell", { name: "pod-page-one", exact: true })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "HTTP 410" })).toContainText(
    "Páginas anteriores preservadas",
  );
  await expect(page.getByRole("button", { name: "Carregar próxima página" })).toBeEnabled();
  await page.getByRole("button", { name: "Carregar próxima página" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "HTTP 410" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "pod-page-one", exact: true })).toHaveCount(1);
  const contexts = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });
  await contexts.getByRole("button").first().click();
  await contexts.getByRole("button", { name: "prod", exact: true }).click();
  await expect(
    page.getByText("Nenhum contexto selecionado. Escolha um na barra lateral."),
  ).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "HTTP 410" })).toHaveCount(0);
});

test("changing server filters discards an older continuation response", async ({ page }) => {
  await startPages(page, "server-page-delayed");
  await page.getByRole("button", { name: "Carregar próxima página" }).click();
  await expect
    .poll(() => page.evaluate(() => typeof (window as unknown as FixtureWindow).__releaseFixture))
    .toBe("function");
  await openFilters(page);
  await page.getByRole("textbox", { name: "Nome exato no servidor" }).fill("new-target");
  await openFilters(page);
  await page.getByRole("button", { name: "Aplicar consulta" }).click();
  await expect(page.getByRole("cell", { name: "new-target", exact: true })).toBeVisible();
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  await expect(page.getByRole("cell", { name: "pod-page-two", exact: true })).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "new-target", exact: true })).toHaveCount(1);
});

test("continuation queries only connections with remaining pages", async ({ page }) => {
  await installFixture(page, "server-pages-isolation");
  await page.goto("/");
  const contexts = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });
  await contexts.getByRole("button").first().click();
  await contexts.getByRole("button", { name: /unavailable/ }).click();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-page-one", exact: true })).toHaveCount(2);
  await page.getByRole("button", { name: "Carregar próxima página" }).click();
  await expect(page.getByRole("cell", { name: "pod-page-two", exact: true })).toHaveCount(1);
  await expect(page.getByRole("cell", { name: "pod-page-one", exact: true })).toHaveCount(2);
  const pages = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests.filter(
      (r) =>
        r.command === "list_resources" &&
        r.args.cursors &&
        Object.keys(r.args.cursors as object).length,
    ),
  );
  expect(pages).toHaveLength(1);
  expect(pages[0].args.contexts).toEqual(["connection-a"]);
  expect(pages[0].args.cursors).toEqual({ "connection-a": "cursor-connection-a" });
});

test("changing namespace resets the page chain and keeps server selectors", async ({ page }) => {
  await startPages(page, "server-pages");
  await openFilters(page);
  await page.getByRole("textbox", { name: "Labels no servidor" }).fill("app=web");
  await openFilters(page);
  await page.getByRole("button", { name: "Aplicar consulta" }).click();
  await expect(page.getByRole("button", { name: "Carregar próxima página" })).toBeEnabled();
  await page.getByRole("button", { name: "Carregar próxima página" }).click();
  await expect(page.getByRole("cell", { name: "pod-page-two", exact: true })).toBeVisible();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await menu.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  await expect(page.getByRole("cell", { name: "pod-page-one", exact: true })).toHaveCount(1);
  await expect(page.getByRole("cell", { name: "pod-page-two", exact: true })).toHaveCount(0);
  const requests = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests.filter(
      (r) => r.command === "list_resources" && r.args.namespace === "team-a",
    ),
  );
  expect(requests).toHaveLength(1);
  expect(requests[0].args.cursors).toBeUndefined();
  expect(requests[0].args.query).toEqual({ exactName: "", labelSelector: "app=web" });
  await expect(page.getByRole("button", { name: "Carregar próxima página" })).toBeEnabled();
});

test("StatefulSet API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["statefulset-denied", "statefulset-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^StatefulSets/ }).click();
    await expect(page.getByRole("heading", { name: "StatefulSets · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "statefulset-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "StatefulSets", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("ReplicaSet API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["replicaset-denied", "replicaset-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^ReplicaSets/ }).click();
    await expect(page.getByRole("heading", { name: "ReplicaSets · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "replicaset-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "ReplicaSets", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("DaemonSet API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["daemonset-denied", "daemonset-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^DaemonSets/ }).click();
    await expect(page.getByRole("heading", { name: "DaemonSets · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "daemonset-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "DaemonSets", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("Job API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["job-denied", "job-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^Jobs/ }).click();
    await expect(page.getByRole("heading", { name: "Jobs · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "job-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "Jobs", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("CronJob API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["cronjob-denied", "cronjob-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^CronJobs/ }).click();
    await expect(page.getByRole("heading", { name: "CronJobs · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "cronjob-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "CronJobs", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("Node API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["node-denied", "node-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^Nodes/ }).click();
    await expect(page.getByRole("heading", { name: "Nodes · Cluster" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "node-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "Nodes", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("Nodes ignore selected namespace and preserve it when returning to Pods", async ({ page }) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaceMenu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaceMenu.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  await menu.getByRole("button", { name: /^Nodes/ }).click();
  await expect(page.getByRole("heading", { name: "Nodes · Cluster" })).toBeVisible();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await expect(page.getByRole("columnheader", { name: "Namespace", exact: true })).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "Ready", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: /bloqueado.*3500m/ })).toBeVisible();
  const requests = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests.filter(
      (r) => r.command === "list_resources" && r.args.kind === "nodes",
    ),
  );
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every((r) => r.args.namespace === null)).toBe(true);
  await page.locator("tr.resource-table__row").press("Enter");
  await expect(page.getByText("Escopo do cluster", { exact: true })).toBeVisible();
  await expect(page.getByText(/cordon bloqueia novos agendamentos/)).toBeVisible();
  await page.screenshot({ path: "test-results/nodes-cluster.png" });
  await page.getByRole("button", { name: /Fechar detalhes/ }).click();
  await menu.getByRole("button", { name: "Nodes", exact: true }).click();
  await menu.getByRole("button", { name: /^Pods/ }).click();
  await expect(page.getByRole("heading", { name: "Pods · team-a" })).toBeVisible();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
});

test("EndpointSlice API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["endpointslice-denied", "endpointslice-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^EndpointSlices/ }).click();
    await expect(page.getByRole("heading", { name: "EndpointSlices · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "endpointslice-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "EndpointSlices", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("EndpointSlices bind explicit namespace to listing and detail", async ({ page }) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  await menu.getByRole("button", { name: /^EndpointSlices/ }).click();
  await expect(page.getByRole("heading", { name: "EndpointSlices · team-a" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "team-a", exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/endpointslices-namespace.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: EndpointSlice");
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "endpointslices",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === "team-a")).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "discovery.k8s.io",
    version: "v1",
    resource: "endpointslices",
    namespace: "team-a",
    uid: "connection-a-uid",
  });
});

test("Ingress API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["ingress-denied", "ingress-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^Ingresses/ }).click();
    await expect(page.getByRole("heading", { name: "Ingresses · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "ingress-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "Ingresses", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("Ingresses bind explicit namespace to listing and detail", async ({ page }) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  await menu.getByRole("button", { name: /^Ingresses/ }).click();
  await expect(page.getByRole("heading", { name: "Ingresses · team-a" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "team-a", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Classe declarada" })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Hosts, backend padrão e endereços" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "nginx", exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", { name: /Hosts: web.example.test; Endereços reportados/ }),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/ingresses-namespace.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: Ingress");
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "ingresses",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === "team-a")).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "networking.k8s.io",
    version: "v1",
    resource: "ingresses",
    namespace: "team-a",
    uid: "connection-a-uid",
  });
});

test("NetworkPolicy API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["networkpolicy-denied", "networkpolicy-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^NetworkPolicies/ }).click();
    await expect(page.getByRole("heading", { name: "NetworkPolicies · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "networkpolicy-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "NetworkPolicies", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("NetworkPolicies bind explicit namespace to listing and detail", async ({ page }) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  await menu.getByRole("button", { name: /^NetworkPolicies/ }).click();
  await expect(page.getByRole("heading", { name: "NetworkPolicies · team-a" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "team-a", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Direções da política" })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Seletor e regras declaradas" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "Ingress, Egress", exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", { name: /Pods: todos no namespace; Regras Ingress: 0/ }),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/networkpolicies-namespace.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: NetworkPolicy");
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "networkpolicies",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === "team-a")).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "networking.k8s.io",
    version: "v1",
    resource: "networkpolicies",
    namespace: "team-a",
    uid: "connection-a-uid",
  });
});

test("ConfigMap API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["configmap-denied", "configmap-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^ConfigMaps/ }).click();
    await expect(page.getByRole("heading", { name: "ConfigMaps · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "configmap-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "ConfigMaps", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("ConfigMaps bind explicit namespace to listing and detail", async ({ page }) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  await menu.getByRole("button", { name: /^ConfigMaps/ }).click();
  await expect(page.getByRole("heading", { name: "ConfigMaps · team-a" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "team-a", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Imutável" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Chaves por campo" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Sim", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: /data: 1; binaryData: 1/ })).toBeVisible();
  await page.screenshot({ path: "test-results/configmaps-namespace.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: ConfigMap");
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "configmaps",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === "team-a")).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "",
    version: "v1",
    resource: "configmaps",
    namespace: "team-a",
    uid: "connection-a-uid",
  });
});

test("resource menus group related entries and expand independently without internal scrolling", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  const nav = page.getByRole("navigation", { name: "Recursos Kubernetes" });
  await expect(nav.getByRole("button")).toHaveCount(44);
  await expect(nav.locator("[aria-expanded], .menu__list, .menu__panel")).toHaveCount(0);
  for (const label of [
    "Pods",
    "CronJobs",
    "Nodes",
    "ConfigMaps",
    "Secrets",
    "Namespaces",
    "Pods",
  ]) {
    const entry = nav.getByRole("button", { name: label, exact: true });
    await entry.focus();
    await page.keyboard.press("Enter");
    await expect(entry).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("heading", {
        name: `${label} · ${label === "Nodes" ? "Cluster" : "Todos"}`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(nav.getByRole("button")).toHaveCount(44);
  }
  const workloads = nav.locator("details").filter({ hasText: "Workloads" });
  await workloads.locator("summary").click();
  await expect(workloads).not.toHaveAttribute("open");
  await expect(nav.getByRole("group", { name: "Rede", exact: true })).toBeVisible();
  await workloads.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(workloads).toHaveAttribute("open", "");
  for (const [group, count] of [
    ["Workloads", 8],
    ["Cluster", 7],
    ["Rede", 5],
    ["Configuração", 5],
    ["Armazenamento", 7],
    ["Disponibilidade", 2],
    ["RBAC", 4],
    ["Extensões", 5],
    ["Helm", 1],
  ] as const) {
    const menu = nav.getByRole("group", { name: group, exact: true });
    await expect(menu.getByRole("button")).toHaveCount(count);
    const size = await menu.evaluate((element) => ({
      overflow: getComputedStyle(element).overflowY,
      height: element.clientHeight,
      content: element.scrollHeight,
    }));
    expect(size.overflow).toBe("visible");
    expect(size.height).toBe(size.content);
  }
  const overflow = await nav.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      y: style.overflowY,
      x: style.overflowX,
      height: element.clientHeight,
      content: element.scrollHeight,
    };
  });
  expect(overflow.y).toBe("visible");
  expect(overflow.height).toBe(overflow.content);
  for (const group of [
    "Cluster",
    "Rede",
    "Configuração",
    "Armazenamento",
    "Disponibilidade",
    "RBAC",
  ]) {
    await nav.locator("details > summary", { hasText: new RegExp(`^${group}$`) }).click();
  }
  await nav.getByText("Workloads", { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/resource-navigation.png" });
});

test("Secrets require explicit opening and reveal, then discard content on navigation", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  const nav = page.getByRole("navigation", { name: "Recursos Kubernetes" });
  await nav.getByRole("button", { name: "Secrets", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Secrets · Todos" })).toBeVisible();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").press("Enter");
  expect(
    await page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureCalls.filter(
        (c) => c === "get_resource_detail",
      ),
    ),
  ).toHaveLength(0);
  await expect(page.getByLabel("YAML do recurso")).toHaveCount(0);
  await page.screenshot({ path: "test-results/secrets-metadata-only.png" });
  await page.getByRole("button", { name: "Abrir conteúdo do Secret" }).click();
  await expect(page.getByRole("button", { name: "Revelar YAML do Secret" })).toBeVisible();
  await expect(page.getByLabel("YAML do recurso")).toHaveCount(0);
  await expect(page.getByText("c3ludGhldGljLW9ubHk=", { exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: "Revelar YAML do Secret" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("c3ludGhldGljLW9ubHk=");
  await openSection(page, "YAML");
  await page
    .getByLabel("YAML do recurso")
    .screenshot({ path: "test-results/secrets-explicit-reveal-synthetic.png" });
  await page.getByRole("button", { name: "Ocultar conteúdo", exact: true }).click();
  await expect(page.getByLabel("YAML do recurso")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Revelar YAML do Secret" })).toHaveCount(0);
  await page.getByRole("button", { name: "Abrir conteúdo do Secret" }).click();
  await page.getByRole("button", { name: "Revelar YAML do Secret" }).click();
  await nav.getByRole("button", { name: "Pods", exact: true }).click();
  await expect(page.getByLabel("YAML do recurso")).toHaveCount(0);
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(2);
  expect(details.every((r) => (r.args.reference as ResourceRef).resource === "secrets")).toBe(true);
  expect(details[0].args.reference).toMatchObject({
    group: "",
    version: "v1",
    resource: "secrets",
    namespace: "fixture-team",
    uid: "connection-a-uid",
  });
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "c3ludGhldGljLW9ubHk=",
  );
});

test("Secret list RBAC and absent API errors preserve access to Pods", async ({ page }) => {
  for (const scenario of ["secret-denied", "secret-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    const nav = page.getByRole("navigation", { name: "Recursos Kubernetes" });
    await nav.getByRole("button", { name: "Secrets", exact: true }).click();
    await expect(
      page
        .getByText(
          scenario === "secret-denied"
            ? "Sem permissão para listar secrets."
            : "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).",
          { exact: false },
        )
        .first(),
    ).toBeVisible();
    expect(
      await page.evaluate(() =>
        (window as unknown as FixtureWindow).__fixtureCalls.filter(
          (c) => c === "get_resource_detail",
        ),
      ),
    ).toHaveLength(0);
    await nav.getByRole("button", { name: "Pods", exact: true }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("ServiceAccount API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["serviceaccount-denied", "serviceaccount-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^ServiceAccounts/ }).click();
    await expect(page.getByRole("heading", { name: "ServiceAccounts · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "serviceaccount-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "ServiceAccounts", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("ServiceAccounts bind explicit namespace to listing and detail", async ({ page }) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  await menu.getByRole("button", { name: /^ServiceAccounts/ }).click();
  await expect(page.getByRole("heading", { name: "ServiceAccounts · team-a" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "team-a", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Automount declarado" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Referências declaradas" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Sim", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: /secrets: 1; imagePullSecrets: 1/ })).toBeVisible();
  await page.screenshot({ path: "test-results/serviceaccounts-namespace.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: ServiceAccount");
  await page.screenshot({ path: "test-results/serviceaccounts-detail.png" });
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "serviceaccounts",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === "team-a")).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(
    requests.every(
      (r) => !JSON.stringify(r.args).includes('"resource":"secrets"') && r.args.kind !== "secrets",
    ),
  ).toBe(true);
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "",
    version: "v1",
    resource: "serviceaccounts",
    namespace: "team-a",
    uid: "connection-a-uid",
  });
});

test("PVC API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["pvc-denied", "pvc-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^PVCs/ }).click();
    await expect(page.getByRole("heading", { name: "PVCs · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "pvc-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "PVCs", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("PVCs bind explicit namespace to listing and detail without resolving volumes", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  await menu.getByRole("button", { name: /^PVCs/ }).click();
  await expect(page.getByRole("heading", { name: "PVCs · team-a" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "team-a", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Fase" })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Solicitação, capacidade, classe, acesso e volume" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "Bound", exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", { name: /classe: fast; acesso: RWO; volume: pv-1/ }),
  ).toBeVisible();
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/pvcs-namespace.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: PersistentVolumeClaim");
  await page.screenshot({ path: "test-results/pvcs-detail.png" });
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "persistentvolumeclaims",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === "team-a")).toBe(true);
  expect(
    requests.every(
      (r) =>
        !["secrets", "persistentvolumes", "storageclasses"].includes(r.args.kind as string) &&
        !/"resource":"(persistentvolumes|storageclasses|secrets)"/.test(JSON.stringify(r.args)),
    ),
  ).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "",
    version: "v1",
    resource: "persistentvolumeclaims",
    namespace: "team-a",
    uid: "connection-a-uid",
  });
});

test("PV API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["pv-denied", "pv-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^PVs/ }).click();
    await expect(page.getByRole("heading", { name: "PVs · Cluster" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "pv-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "PVs", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("PVs ignore selected namespace, stay cluster-scoped and never resolve claims", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaceMenu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaceMenu.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  await menu.getByRole("button", { name: /^PVs/ }).click();
  await expect(page.getByRole("heading", { name: "PVs · Cluster" })).toBeVisible();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await expect(page.getByRole("columnheader", { name: "Namespace", exact: true })).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Fase" })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Capacidade, classe, acesso, recuperação e claim" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "Bound", exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", { name: /recuperação: Retain; claim: team-a\/data/ }),
  ).toBeVisible();
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/pvs-cluster.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await expect(page.getByText("Escopo do cluster", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: PersistentVolume");
  await page.screenshot({ path: "test-results/pvs-detail.png" });
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "persistentvolumes",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === null)).toBe(true);
  expect(
    requests.every(
      (r) =>
        !["secrets", "persistentvolumeclaims", "storageclasses"].includes(r.args.kind as string),
    ),
  ).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "",
    version: "v1",
    resource: "persistentvolumes",
    namespace: null,
    uid: "connection-a-uid",
  });
  await page.getByRole("button", { name: /Fechar detalhes/ }).click();
  await menu.getByRole("button", { name: "PVs", exact: true }).click();
  await menu.getByRole("button", { name: /^Pods/ }).click();
  await expect(page.getByRole("heading", { name: "Pods · team-a" })).toBeVisible();
});

test("StorageClass API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["sc-denied", "sc-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^StorageClasses/ }).click();
    await expect(page.getByRole("heading", { name: "StorageClasses · Cluster" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "sc-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "StorageClasses", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("StorageClasses are cluster-scoped, ignore namespace and never expose parameters", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaceMenu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaceMenu.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  await menu.getByRole("button", { name: /^StorageClasses/ }).click();
  await expect(page.getByRole("heading", { name: "StorageClasses · Cluster" })).toBeVisible();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await expect(page.getByRole("columnheader", { name: "Namespace", exact: true })).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Classe padrão" })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Provisionador, recuperação, vínculo e expansão" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "Sim", exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", { name: /ebs\.csi\.aws\.com; recuperação: Delete/ }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText("synthetic-parameter");
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/storageclasses-cluster.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await expect(page.getByText("Escopo do cluster", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: StorageClass");
  await page.screenshot({ path: "test-results/storageclasses-detail.png" });
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "storageclasses",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === null)).toBe(true);
  expect(
    requests.every(
      (r) =>
        !["secrets", "persistentvolumeclaims", "persistentvolumes"].includes(r.args.kind as string),
    ),
  ).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "storage.k8s.io",
    version: "v1",
    resource: "storageclasses",
    namespace: null,
    uid: "connection-a-uid",
  });
  await page.getByRole("button", { name: /Fechar detalhes/ }).click();
  await menu.getByRole("button", { name: "StorageClasses", exact: true }).click();
  await menu.getByRole("button", { name: /^Pods/ }).click();
  await expect(page.getByRole("heading", { name: "Pods · team-a" })).toBeVisible();
});

test("HPA API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["hpa-denied", "hpa-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^HPAs/ }).click();
    await expect(page.getByRole("heading", { name: "HPAs · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "hpa-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "HPAs", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("HPAs bind explicit namespace to listing and detail without resolving the target", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  await menu.getByRole("button", { name: /^HPAs/ }).click();
  await expect(page.getByRole("heading", { name: "HPAs · team-a" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "team-a", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Escala ativa" })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Alvo, réplicas, limites e métricas" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "Ativa", exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", { name: /Alvo: Deployment\/web; réplicas: 2 atual/ }),
  ).toBeVisible();
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/hpas-namespace.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: HorizontalPodAutoscaler");
  await page.screenshot({ path: "test-results/hpas-detail.png" });
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "horizontalpodautoscalers",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === "team-a")).toBe(true);
  expect(
    requests.every(
      (r) => !["deployments", "statefulsets", "secrets"].includes(r.args.kind as string),
    ),
  ).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "autoscaling",
    version: "v2",
    resource: "horizontalpodautoscalers",
    namespace: "team-a",
    uid: "connection-a-uid",
  });
});

test("PDB API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["pdb-denied", "pdb-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^PDBs/ }).click();
    await expect(page.getByRole("heading", { name: "PDBs · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "pdb-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "PDBs", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("PDBs bind explicit namespace to listing and detail without querying Pods or workloads", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  const requestsBefore = await quietRequestCount(page);
  await menu.getByRole("button", { name: /^PDBs/ }).click();
  await expect(page.getByRole("heading", { name: "PDBs · team-a" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "team-a", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Disrupções permitidas" })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Mínimo, máximo e saudáveis" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "1", exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", { name: /Mínimo disponível: 50%; máximo indisponível: —/ }),
  ).toBeVisible();
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/pdbs-namespace.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: PodDisruptionBudget");
  await page.screenshot({ path: "test-results/pdbs-detail.png" });
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "poddisruptionbudgets",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === "team-a")).toBe(true);
  expect(
    requests
      .slice(requestsBefore)
      .every(
        (r) => !["pods", "deployments", "statefulsets", "secrets"].includes(r.args.kind as string),
      ),
  ).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "policy",
    version: "v1",
    resource: "poddisruptionbudgets",
    namespace: "team-a",
    uid: "connection-a-uid",
  });
});

test("Role API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["role-denied", "role-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^Roles/ }).click();
    await expect(page.getByRole("heading", { name: "Roles · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "role-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "Roles", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("Roles bind explicit namespace to listing and detail without resolving bindings, Pods or Secrets", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  const requestsBefore = await quietRequestCount(page);
  await menu.getByRole("button", { name: /^Roles/ }).click();
  await expect(page.getByRole("heading", { name: "Roles · team-a" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "team-a", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Regras", exact: true })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Regras, verbos e recursos distintos" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "2", exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", { name: /Regras: 2; verbos distintos: 3; recursos distintos: 2/ }),
  ).toBeVisible();
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/roles-namespace.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: Role");
  await page.screenshot({ path: "test-results/roles-detail.png" });
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter((r) => r.command === "list_resources" && r.args.kind === "roles");
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === "team-a")).toBe(true);
  expect(
    requests
      .slice(requestsBefore)
      .every(
        (r) =>
          ![
            "pods",
            "deployments",
            "statefulsets",
            "secrets",
            "serviceaccounts",
            "rolebindings",
            "clusterroles",
          ].includes(r.args.kind as string),
      ),
  ).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "rbac.authorization.k8s.io",
    version: "v1",
    resource: "roles",
    namespace: "team-a",
    uid: "connection-a-uid",
  });
});

test("ClusterRole API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["clusterrole-denied", "clusterrole-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^ClusterRoles/ }).click();
    await expect(page.getByRole("heading", { name: "ClusterRoles · Cluster" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "clusterrole-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "ClusterRoles", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("ClusterRoles are cluster-scoped, ignore namespace and never resolve bindings, aggregation or Secrets", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaceMenu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaceMenu.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  const requestsBefore = await quietRequestCount(page);
  await menu.getByRole("button", { name: /^ClusterRoles/ }).click();
  await expect(page.getByRole("heading", { name: "ClusterRoles · Cluster" })).toBeVisible();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await expect(page.getByRole("columnheader", { name: "Namespace", exact: true })).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Regras", exact: true })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Regras, verbos, recursos, URLs e agregação" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "2", exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", {
      name: /Regras: 2; verbos distintos: 3; recursos distintos: 2; URLs não de recurso distintas: 1; agregação: declarada/,
    }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText("synthetic-selector");
  await expect(page.locator("body")).not.toContainText("synthetic-name");
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/clusterroles-cluster.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await expect(page.getByText("Escopo do cluster", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: ClusterRole");
  await expect(page.getByLabel("YAML do recurso")).toContainText("aggregationRule");
  await page.screenshot({ path: "test-results/clusterroles-detail.png" });
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "clusterroles",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === null)).toBe(true);
  expect(
    requests
      .slice(requestsBefore)
      .every(
        (r) =>
          ![
            "pods",
            "deployments",
            "statefulsets",
            "secrets",
            "serviceaccounts",
            "roles",
            "rolebindings",
            "clusterrolebindings",
          ].includes(r.args.kind as string),
      ),
  ).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "rbac.authorization.k8s.io",
    version: "v1",
    resource: "clusterroles",
    namespace: null,
    uid: "connection-a-uid",
  });
  await page.getByRole("button", { name: /Fechar detalhes/ }).click();
  await menu.getByRole("button", { name: "ClusterRoles", exact: true }).click();
  await menu.getByRole("button", { name: /^Pods/ }).click();
  await expect(page.getByRole("heading", { name: "Pods · team-a" })).toBeVisible();
});

test("RoleBinding API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["rolebinding-denied", "rolebinding-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^RoleBindings/ }).click();
    await expect(page.getByRole("heading", { name: "RoleBindings · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "rolebinding-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "RoleBindings", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("RoleBindings bind explicit namespace, declare roleRef and subject counts and never resolve roles, ServiceAccounts or Secrets", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  const requestsBefore = await quietRequestCount(page);
  await menu.getByRole("button", { name: /^RoleBindings/ }).click();
  await expect(page.getByRole("heading", { name: "RoleBindings · team-a" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "team-a", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Subjects", exact: true })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Referência e subjects por tipo" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "3", exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", {
      name: /Referência: ClusterRole\/view; subjects: 3; usuários: 1; grupos: 1; ServiceAccounts: 1; outros: 0/,
    }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText("synthetic-user");
  await expect(page.locator("body")).not.toContainText("synthetic-sa");
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/rolebindings-namespace.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: RoleBinding");
  await expect(page.getByLabel("YAML do recurso")).toContainText("synthetic-user");
  await page.screenshot({ path: "test-results/rolebindings-detail.png" });
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "rolebindings",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === "team-a")).toBe(true);
  expect(
    requests
      .slice(requestsBefore)
      .every(
        (r) =>
          ![
            "pods",
            "deployments",
            "statefulsets",
            "secrets",
            "serviceaccounts",
            "roles",
            "clusterroles",
            "clusterrolebindings",
          ].includes(r.args.kind as string),
      ),
  ).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "rbac.authorization.k8s.io",
    version: "v1",
    resource: "rolebindings",
    namespace: "team-a",
    uid: "connection-a-uid",
  });
});

test("ClusterRoleBinding API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["clusterrolebinding-denied", "clusterrolebinding-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^ClusterRoleBindings/ }).click();
    await expect(
      page.getByRole("heading", { name: "ClusterRoleBindings · Cluster" }),
    ).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "clusterrolebinding-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "ClusterRoleBindings", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("ClusterRoleBindings are cluster-scoped, ignore namespace, declare roleRef and subject counts and never resolve roles, ServiceAccounts or Secrets", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaceMenu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaceMenu.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  const requestsBefore = await quietRequestCount(page);
  await menu.getByRole("button", { name: /^ClusterRoleBindings/ }).click();
  await expect(page.getByRole("heading", { name: "ClusterRoleBindings · Cluster" })).toBeVisible();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await expect(page.getByRole("columnheader", { name: "Namespace", exact: true })).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Subjects", exact: true })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Referência e subjects por tipo" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "3", exact: true })).toBeVisible();
  await expect(
    page.getByRole("cell", {
      name: /Referência: ClusterRole\/view; subjects: 3; usuários: 1; grupos: 1; ServiceAccounts: 1; outros: 0/,
    }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText("synthetic-user");
  await expect(page.locator("body")).not.toContainText("synthetic-sa");
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/clusterrolebindings-cluster.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await expect(page.getByText("Escopo do cluster", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: ClusterRoleBinding");
  await expect(page.getByLabel("YAML do recurso")).toContainText("synthetic-user");
  await page.screenshot({ path: "test-results/clusterrolebindings-detail.png" });
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "clusterrolebindings",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === null)).toBe(true);
  expect(
    requests
      .slice(requestsBefore)
      .every(
        (r) =>
          ![
            "pods",
            "deployments",
            "statefulsets",
            "secrets",
            "serviceaccounts",
            "roles",
            "clusterroles",
            "rolebindings",
          ].includes(r.args.kind as string),
      ),
  ).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "rbac.authorization.k8s.io",
    version: "v1",
    resource: "clusterrolebindings",
    namespace: null,
    uid: "connection-a-uid",
  });
});

test("Event API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["event-denied", "event-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^Events/ }).click();
    await expect(page.getByRole("heading", { name: "Events · Todos" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "event-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "Events", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("Events bind explicit namespace, list reason and declared object without messages and never resolve the object, Pods or Secrets", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  const requestsBefore = await quietRequestCount(page);
  await menu.getByRole("button", { name: /^Events/ }).click();
  await expect(page.getByRole("heading", { name: "Events · team-a" })).toBeVisible();
  await expect(menu).not.toContainText("em breve");
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await expect(page.getByRole("cell", { name: "team-a", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Tipo", exact: true })).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Motivo, objeto, ocorrências e última" }),
  ).toBeVisible();
  await expect(page.locator(".pill--warn")).toHaveText("Warning");
  await expect(
    page.getByRole("cell", {
      name: "Motivo: BackOff; objeto: Pod/web-1; ocorrências: 4; última: 2026-10-21T11:59:00Z",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText("synthetic-event-message");
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/events-listagem.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await expect(page.getByText("Escopo do cluster", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: Event");
  await expect(page.getByLabel("YAML do recurso")).toContainText("synthetic-event-message");
  await openSection(page, "YAML");
  await page.getByLabel("YAML do recurso").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/events-detalhe.png" });
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter((r) => r.command === "list_resources" && r.args.kind === "events");
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === "team-a")).toBe(true);
  expect(
    requests
      .slice(requestsBefore)
      .every(
        (r) =>
          ![
            "pods",
            "deployments",
            "statefulsets",
            "secrets",
            "serviceaccounts",
            "nodes",
            "namespaces",
          ].includes(r.args.kind as string),
      ),
  ).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "",
    version: "v1",
    resource: "events",
    namespace: "team-a",
    uid: "connection-a-uid",
  });
});

test("CRD API absence and RBAC errors leave Pods available", async ({ page }) => {
  for (const scenario of ["crd-denied", "crd-absent"] as const) {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: "Pods", exact: true }).click();
    await menu.getByRole("button", { name: /^CRDs/ }).click();
    await expect(page.getByRole("heading", { name: "CRDs · Cluster" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText(
      scenario === "crd-denied" ? "Sem permissão" : "HTTP 404",
    );
    await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
    await menu.getByRole("button", { name: "CRDs", exact: true }).click();
    await menu.getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  }
});

test("CRDs are cluster-scoped, ignore namespace, list group, kind, scope and versions without schema or webhook and never query custom resources, Pods or Secrets", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const namespaceMenu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaceMenu.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
  await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  const requestsBefore = await quietRequestCount(page);
  await menu.getByRole("button", { name: /^CRDs/ }).click();
  await expect(page.getByRole("heading", { name: "CRDs · Cluster" })).toBeVisible();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await expect(page.getByRole("columnheader", { name: "Namespace", exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("columnheader", { name: "Estabelecimento", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "Grupo, kind, escopo e versões" }),
  ).toBeVisible();
  await expect(page.locator(".pill--ok")).toHaveText("Estabelecido");
  await expect(
    page.getByRole("cell", {
      name: "Grupo: example.com; kind: Widget; escopo: Namespaced; versões: v1 (servida, armazenada)",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText("synthetic-conversion");
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/crds-listagem.png" });
  await page.locator("tr.resource-table__row").press("Enter");
  await expect(page.getByText("Escopo do cluster", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: CustomResourceDefinition");
  await expect(page.getByLabel("YAML do recurso")).toContainText("synthetic-conversion");
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/crds-detalhe.png" });
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "customresourcedefinitions",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === null)).toBe(true);
  expect(
    requests
      .slice(requestsBefore)
      .every(
        (r) =>
          ![
            "pods",
            "deployments",
            "statefulsets",
            "secrets",
            "serviceaccounts",
            "nodes",
            "namespaces",
            "events",
          ].includes(r.args.kind as string),
      ),
  ).toBe(true);
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "apiextensions.k8s.io",
    version: "v1",
    resource: "customresourcedefinitions",
    namespace: null,
    uid: "connection-a-uid",
  });
});

for (const scenario of ["normal", "custom-cluster"] as const) {
  test(`custom resource instances of a CRD are listed generically (${scenario}) with the scope the API resolved and without any per-kind code`, async ({
    page,
  }) => {
    await installFixture(page, scenario);
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
    const namespaceMenu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
    await namespaceMenu.getByRole("button").first().click();
    await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("team-a");
    await page.getByRole("button", { name: "Usar namespace team-a", exact: true }).click();
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
    await menu.getByRole("button", { name: /^CRDs/ }).click();
    await expect(page.getByRole("heading", { name: "CRDs · Cluster" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Ações" })).toBeVisible();
    await page.mouse.move(700, 600);
    await page.screenshot({ path: "test-results/crd-instancias-acao.png" });
    await page.getByRole("button", { name: "Ver instâncias de widgets.example.com" }).click();
    const clusterWide = scenario === "custom-cluster";
    await expect(
      page.getByRole("heading", { name: clusterWide ? "Widget · Cluster" : "Widget · team-a" }),
    ).toBeVisible();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(2);
    await expect(page.getByRole("columnheader", { name: "Namespace", exact: true })).toHaveCount(
      clusterWide ? 0 : 1,
    );
    await expect(page.getByRole("columnheader", { name: "Estado" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Metadados" })).toBeVisible();
    await expect(page.locator(".pill--ok")).toHaveText("Pronto");
    await expect(
      page.getByText(clusterWide ? /escopo de cluster/ : /example\.com\/v1 · namespaced/),
    ).toBeVisible();
    await page.mouse.move(700, 600);
    await page.screenshot({
      path: `test-results/${clusterWide ? "crd-instancias-cluster" : "crd-instancias-listagem"}.png`,
    });
    const requests = await page.evaluate(
      () => (window as unknown as FixtureWindow).__fixtureRequests,
    );
    const customs = requests.filter((r) => r.command === "list_custom_resources");
    expect(customs).toHaveLength(1);
    expect(customs[0].args).toMatchObject({
      target: { group: "example.com", plural: "widgets" },
      namespace: "team-a",
    });
    // The CRD list is the only catalog list requested besides the first Pods list.
    expect(
      requests
        .filter((r) => r.command === "list_resources")
        .every((r) =>
          ["pods", "namespaces", "customresourcedefinitions"].includes(r.args.kind as string),
        ),
    ).toBe(true);
    expect(requests.some((r) => r.command === "get_resource_detail")).toBe(false);
    await page.getByRole("button", { name: "Voltar para CRDs" }).click();
    await expect(page.getByRole("heading", { name: "CRDs · Cluster" })).toBeVisible();
  });
}

test("a CRD removed between the list and the opening is a notice of that connection only", async ({
  page,
}) => {
  await installFixture(page, "custom-removed");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: /^CRDs/ }).click();
  await page.getByRole("button", { name: "Ver instâncias de widgets.example.com" }).click();
  await expect(page.getByRole("alert")).toContainText("não existe neste cluster");
  await expect(page.locator("tr.resource-table__row")).toHaveCount(0);
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/crd-instancias-removido.png" });
  await page.getByRole("button", { name: "Voltar para CRDs" }).click();
  await menu.getByRole("button", { name: /^Pods/ }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
});

test("an instance of a custom resource opens in a detail tab with generic YAML, conditions and events, read only on the explicit action", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: /^CRDs/ }).click();
  await page.getByRole("button", { name: "Ver instâncias de widgets.example.com" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(2);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("heading", { name: "widget-a" })).toBeVisible();
  await expect(
    page.getByText("Recurso customizado do tipo widgets.example.com (v1)"),
  ).toBeVisible();
  await expect(page.getByText("sincronizado")).toHaveCount(0);
  const before = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests.length,
  );
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: Widget");
  await expect(page.getByLabel("YAML do recurso")).toContainText("synthetic-operator.invalid");
  await expect(page.getByRole("table", { name: "Condições do recurso" })).toContainText("Synced");
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/crd-instancia-detalhe.png" });
  await page
    .getByRole("heading", { name: "Condições" })
    .evaluate((element) => element.scrollIntoView());
  await page.screenshot({ path: "test-results/crd-instancia-yaml.png" });
  await openSection(page, /^Eventos/);
  await expect(page.getByRole("table", { name: "Eventos do recurso" })).toContainText("BackOff");
  const requests = (
    await page.evaluate(() => (window as unknown as FixtureWindow).__fixtureRequests)
  ).slice(before);
  expect(requests.map((r) => r.command)).toEqual(["get_resource_detail"]);
  expect(requests[0].args.reference).toMatchObject({
    group: "example.com",
    version: "v1",
    resource: "widgets",
    namespace: "fixture-team",
    name: "widget-a",
    uid: "widget-a-uid",
  });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Widget · Todos" })).toBeVisible();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(2);
});

test("relations load on demand, show owners by UID with their states and open the found owner in its own tab", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("heading", { name: "pod-from-a" })).toBeVisible();
  const calls = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests.map((request) => request.command),
    );
  // Nothing about relations is requested until the explicit action.
  expect(await calls()).not.toContain("get_resource_relations");
  await page.getByRole("button", { name: "Carregar relações" }).click();
  const owners = page.getByRole("group", { name: /Proprietários/ });
  await expect(owners.getByText("Encontrado")).toBeVisible();
  await expect(owners.getByText("UID diferente (recriado)")).toBeVisible();
  await expect(owners.getByText("web-abc (controlador)")).toBeVisible();
  await expect(page.getByText(/não filtra por proprietário/)).toBeVisible();
  await page
    .getByRole("heading", { name: "Relações", exact: true })
    .evaluate((element) => element.scrollIntoView());
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/relacoes-proprietarios.png" });
  const relations = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests.filter(
      (request) => request.command === "get_resource_relations",
    ),
  );
  expect(relations).toHaveLength(1);
  expect(relations[0].args.reference).toMatchObject({ resource: "pods", name: "pod-from-a" });
  // Only the found owner can be opened, in a tab of its own with its own identity.
  await expect(owners.getByRole("button")).toHaveCount(1);
  await owners.getByRole("button", { name: "Abrir ReplicaSet web-abc" }).click();
  await expect(page.getByRole("heading", { name: "web-abc" })).toBeVisible();
  await expect(page.getByRole("tab", { name: /replicasets\/web-abc/ })).toBeVisible();
  await expect(page.getByText("apps / v1 / replicasets")).toBeVisible();
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/relacoes-abrir-proprietario.png" });
  expect(await calls()).not.toContain("get_resource_detail");
});

function livePod(name: string, status: string) {
  return {
    reference: {
      connectionId: "connection-a",
      group: "",
      version: "v1",
      resource: "pods",
      namespace: "fixture-team",
      name,
      uid: name + "-uid",
    },
    uid: name + "-uid",
    name,
    namespace: "fixture-team",
    status,
    detail: null,
    ready: "1/1",
    restarts: 0,
    ageSeconds: 30,
  };
}

async function push(page: Page, poll: Record<string, unknown>, consumer = "list") {
  await page.evaluate(
    ({ value, consumer }) => {
      const root = window as unknown as {
        __watchQueue: Record<string, unknown[]>;
        __watchWake: Record<string, (() => void) | undefined>;
      };
      (root.__watchQueue[consumer] ??= []).push(value);
      root.__watchWake[consumer]?.();
    },
    { value: poll, consumer },
  );
}

test("continuous updates apply live changes, show reconnection and staleness, recover and stop with the toggle", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const base = { attempt: 0, message: null, phaseSince: Date.now(), closed: false };
  await page.getByRole("checkbox", { name: "Atualização contínua" }).check();
  await push(page, {
    ...base,
    seq: 1,
    phase: "live",
    lastSync: Date.now(),
    data: { kind: "snapshot", rows: [livePod("api", "Running"), livePod("worker", "Running")] },
  });
  const status = page.getByRole("status", { name: "Estado da atualização contínua" });
  await expect(status).toContainText("Ao vivo");
  await expect(page.locator("tr.resource-table__row")).toHaveCount(2);
  // A change and a new object arrive without any refresh.
  await push(page, {
    ...base,
    seq: 2,
    phase: "live",
    lastSync: Date.now(),
    data: {
      kind: "delta",
      upserts: [livePod("api", "Failed"), livePod("batch", "Pending")],
      removed: ["worker-uid"],
    },
  });
  await expect(page.locator("tr.resource-table__row")).toHaveCount(2);
  await expect(page.getByRole("cell", { name: "batch" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "worker" })).toHaveCount(0);
  await expect(page.locator(".pill--error")).toHaveText("Failed");
  // The connection drops: reconnecting first, then stale, and the rows stay where they were.
  await push(page, {
    ...base,
    seq: 3,
    phase: "reconnecting",
    attempt: 2,
    message: "Conexão de atualização interrompida; reconectando.",
    lastSync: Date.now() - 20000,
    data: null,
  });
  await expect(status).toContainText("Reconectando");
  await expect(status).toContainText("tentativa 2");
  await push(page, {
    ...base,
    seq: 4,
    phase: "stale",
    attempt: 5,
    message: "Conexão de atualização interrompida; reconectando.",
    lastSync: Date.now() - 60000,
    data: null,
  });
  await expect(status).toContainText("Dados desatualizados");
  await expect(page.getByRole("cell", { name: "batch" })).toBeVisible();
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m05-01-desatualizado.png" });
  // The server expired the version: a relist replaces the data, then it is live again.
  await push(page, {
    ...base,
    seq: 5,
    phase: "live",
    lastSync: Date.now(),
    data: { kind: "snapshot", rows: [livePod("api", "Running"), livePod("relisted", "Running")] },
  });
  await expect(status).toContainText("Ao vivo");
  await expect(page.getByRole("cell", { name: "relisted" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "batch" })).toHaveCount(0);
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m05-01-ao-vivo.png" });
  // Turning it off stops the stream.
  await page.getByRole("checkbox", { name: "Atualização contínua" }).uncheck();
  await expect(status).toHaveCount(0);
  const commands = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests.map((request) => request.command),
  );
  expect(commands.filter((command) => command === "watch_start")).toHaveLength(1);
  expect(commands).toContain("watch_stop");
});

test("a detail tab is a consumer of its own object's stream: opening subscribes, closing releases, a limit refusal is shown", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.getByRole("checkbox", { name: "Atualização contínua" }).check();
  const base = { attempt: 0, message: null, phaseSince: Date.now(), closed: false };
  await push(page, {
    ...base,
    seq: 1,
    phase: "live",
    lastSync: Date.now(),
    data: { kind: "snapshot", rows: [livePod("pod-from-a", "Running")] },
  });
  await expect(page.getByRole("status", { name: "Estado da atualização contínua" })).toContainText(
    "Ao vivo",
  );
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("heading", { name: "pod-from-a" })).toBeVisible();
  const starts = () =>
    page.evaluate(() => (window as unknown as { __watchStarts: string[] }).__watchStarts);
  // In development React runs effects twice, so the tab may start (and release) once more.
  await expect
    .poll(async () => (await starts()).filter((c) => c.startsWith("detail:")).length)
    .toBeGreaterThan(0);
  const tabConsumer = (await starts()).find((c) => c.startsWith("detail:"))!;
  expect(tabConsumer).toMatch(/^detail:detail-tab-/);
  // The tab asked for this object only, as its own consumer.
  const request = await page.evaluate(
    () =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .filter((r) => r.command === "watch_start")
        .find((r) => String(r.args.consumer).startsWith("detail:"))!.args,
  );
  expect(request).toMatchObject({
    consumer: tabConsumer,
    request: { kind: "pods", query: { exactName: "pod-from-a" } },
  });
  await push(
    page,
    {
      ...base,
      seq: 1,
      phase: "live",
      lastSync: Date.now(),
      data: { kind: "snapshot", rows: [livePod("pod-from-a", "Failed")] },
    },
    tabConsumer,
  );
  await expect(page.getByText("Atualização contínua").last()).toBeVisible();
  await expect(page.locator("dd", { hasText: "Failed" })).toBeVisible();
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m05-02-aba-consumidor.png" });
  // The list is hidden while its tab is not shown, so it is released too; closing the detail tab
  // releases its consumer, and the list subscribes again when it comes back.
  await page.getByRole("button", { name: /Fechar detalhes/ }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as FixtureWindow).__fixtureRequests
          .filter((r) => r.command === "watch_stop")
          .map((r) => r.args.consumer)
          .filter((consumer, index, all) => all.indexOf(consumer) === index),
      ),
    )
    .toContain(tabConsumer);
  await expect
    .poll(async () => (await starts()).filter((consumer) => consumer === "list").length)
    .toBeGreaterThan(1);
  // At the limit the backend refuses and the tab says so.
  await page.evaluate(() => {
    (window as unknown as { __watchLimit: string }).__watchLimit =
      "Limite de 8 atualizações contínuas por conexão atingido. Feche abas ou desligue a atualização contínua.";
  });
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(
    page.getByText(/Limite de 8 atualizações contínuas por conexão atingido/),
  ).toBeVisible();
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m05-02-limite.png" });
});

test("a detail tab belongs to its UID: a recreated object never updates it, a removed one is reported, and F5 refreshes the streams", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.getByRole("checkbox", { name: "Atualização contínua" }).check();
  // The listed pod keeps the UID the fixture gives it; live rows must describe that same object.
  const same = (status: string) => {
    const pod = livePod("pod-from-a", status);
    return {
      ...pod,
      uid: "connection-a-uid",
      reference: { ...pod.reference, uid: "connection-a-uid" },
    };
  };
  const base = { attempt: 0, message: null, phaseSince: Date.now(), closed: false };
  await push(page, {
    ...base,
    seq: 1,
    phase: "live",
    lastSync: Date.now(),
    data: { kind: "snapshot", rows: [same("Running")] },
  });
  await expect(page.getByRole("status", { name: "Estado da atualização contínua" })).toContainText(
    "Ao vivo",
  );
  // F5 asks the streams of the connection to list again, besides the list itself.
  await page.keyboard.press("F5");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as FixtureWindow).__fixtureRequests.filter(
            (r) => r.command === "watch_refresh",
          ).length,
      ),
    )
    .toBe(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("heading", { name: "pod-from-a" })).toBeVisible();
  const starts = () =>
    page.evaluate(() => (window as unknown as { __watchStarts: string[] }).__watchStarts);
  await expect
    .poll(async () => (await starts()).some((consumer) => consumer.startsWith("detail:")))
    .toBe(true);
  const tabConsumer = (await starts()).find((consumer) => consumer.startsWith("detail:"))!;
  await push(
    page,
    {
      ...base,
      seq: 1,
      phase: "live",
      lastSync: Date.now(),
      data: { kind: "snapshot", rows: [same("Pending")] },
    },
    tabConsumer,
  );
  await expect(page.locator("dd", { hasText: "Pending" })).toBeVisible();
  // The pod is deleted and recreated under the same name, with another UID.
  const recreated = {
    ...livePod("pod-from-a", "Failed"),
    uid: "new-uid",
    reference: { ...livePod("pod-from-a", "Failed").reference, uid: "new-uid" },
  };
  await push(
    page,
    {
      ...base,
      seq: 2,
      phase: "live",
      lastSync: Date.now(),
      data: { kind: "delta", upserts: [recreated], removed: ["connection-a-uid"] },
    },
    tabConsumer,
  );
  await expect(page.getByRole("alert").filter({ hasText: "outro UID" })).toBeVisible();
  await expect(page.locator("dd", { hasText: "Failed" })).toHaveCount(0);
  await expect(page.locator("dd", { hasText: "Pending" })).toBeVisible();
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m05-03-uid-antigo.png" });
});

test("logs of several containers and Pods: choose the origins, read with the options, filter, pause, export, stop, and a limit refusal is explained", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Logs");
  await expect(page.getByRole("button", { name: "Ler logs" })).toHaveCount(0);
  await page.getByRole("button", { name: "Carregar origens" }).click();
  const origins = page.getByRole("group", { name: /Origens/ });
  await expect(origins.getByRole("checkbox")).toHaveCount(2);
  await origins.getByRole("checkbox").nth(1).check();
  await page.getByRole("spinbutton", { name: "Últimas linhas" }).fill("50");
  await page
    .getByRole("combobox", { name: "Período", exact: true })
    .selectOption({ label: "Última hora" });
  await page.getByRole("checkbox", { name: "Timestamps" }).check();
  await page.getByRole("button", { name: "Ler logs" }).click();
  const requests = () =>
    page.evaluate(() => (window as unknown as FixtureWindow).__fixtureRequests);
  await expect
    .poll(async () => (await requests()).filter((r) => r.command === "logs_start").length)
    .toBe(1);
  const [started] = (await requests()).filter((r) => r.command === "logs_start");
  expect(started.args.request).toMatchObject({
    sources: [{ container: "app" }, { container: "sidecar" }],
    tailLines: 50,
    sinceSeconds: 3600,
    previous: false,
    timestamps: true,
  });
  const state = page.getByRole("status", { name: "Estado dos logs" });
  await expect(state).toContainText("Conectando");
  const answer = (value: Record<string, unknown>) =>
    page.evaluate((poll) => {
      const root = window as unknown as {
        __watchQueue: Record<string, unknown[]>;
        __watchWake: Record<string, (() => void) | undefined>;
      };
      (root.__watchQueue.logs ??= []).push(poll);
      root.__watchWake.logs?.();
    }, value);
  const live = { state: "streaming", message: null, reconnects: 0 };
  const base = {
    state: "streaming",
    message: null,
    lost: 0,
    truncated: 0,
    closed: false,
    sources: [live, live],
  };
  await answer({
    ...base,
    seq: 2,
    state: "streaming",
    lines: [
      { src: 0, text: "2026-10-26T12:00:00Z servidor iniciado na porta 8080", notice: false },
      { src: 1, text: "2026-10-26T12:00:01Z proxy pronto", notice: false },
      { src: 0, text: "2026-10-26T12:00:02Z requisição GET /saude 200", notice: false },
    ],
  });
  await expect(state).toContainText("Transmitindo");
  const log = page.getByRole("log", { name: "Logs das origens" });
  await expect(log).toContainText("[fixture-team/pod-from-a/app] 2026-10-26T12:00:00Z servidor");
  await expect(log).toContainText("[fixture-team/pod-from-a/sidecar] 2026-10-26T12:00:01Z proxy");
  await answer({
    ...base,
    seq: 3,
    lost: 4,
    truncated: 1,
    sources: [{ ...live, reconnects: 1 }, live],
    lines: [
      { src: 0, text: "Conexão de logs encerrada pelo cluster; reconectando.", notice: true },
      { src: 0, text: "erro: falha ao gravar", notice: false },
    ],
  });
  await expect(page.getByText(/4 linhas antigas foram descartadas/)).toBeVisible();
  await expect(log).toContainText("⚠ Conexão de logs encerrada");
  await expect(page.getByRole("table", { name: "Estado de cada origem" })).toContainText(
    "Transmitindo",
  );
  await page
    .getByRole("heading", { name: "Logs", exact: true })
    .evaluate((element) => element.scrollIntoView());
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m06-02-logs-agregados.png" });
  // Filtering narrows the screen; pausing freezes it while the buffer keeps receiving.
  await page.getByRole("searchbox", { name: "Filtrar linhas" }).fill("erro");
  await expect(log).toHaveText("[fixture-team/pod-from-a/app] ERRO erro: falha ao gravar");
  await page.getByRole("searchbox", { name: "Filtrar linhas" }).fill("");
  await page.getByRole("button", { name: "Pausar tela" }).click();
  await answer({
    ...base,
    seq: 4,
    sources: [live, live],
    lines: [{ src: 1, text: "linha nova durante a pausa", notice: false }],
  });
  await expect(page.getByText(/Tela pausada: 1 nova linha/)).toBeVisible();
  await expect(log).not.toContainText("durante a pausa");
  await page.getByRole("button", { name: "Retomar" }).click();
  await expect(log).toContainText("durante a pausa");
  // Exporting is explicit and carries exactly what is shown.
  await page.getByRole("searchbox", { name: "Filtrar linhas" }).fill("proxy");
  await page.getByRole("button", { name: "Exportar linhas exibidas…" }).click();
  await expect(page.getByText("Exportado para logs.txt.")).toBeVisible();
  const exported = await page.evaluate(
    () => (window as unknown as { __exported: string }).__exported,
  );
  expect(exported).toBe(
    "# DimKube · logs · contexto: prod\n# 1 linha exibida (filtro: proxy)\n[fixture-team/pod-from-a/sidecar] 2026-10-26T12:00:01Z proxy pronto\n",
  );
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m06-02-logs-exportar.png" });
  await page.getByRole("searchbox", { name: "Filtrar linhas" }).fill("");
  // The cluster closes the streams: the last state says so, and possible gaps are warned.
  await answer({
    ...base,
    seq: 5,
    state: "ended",
    closed: true,
    message: "2 de 2 leituras terminaram normalmente; veja o estado de cada origem.",
    sources: [
      { state: "ended", message: "O cluster encerrou a leitura.", reconnects: 1 },
      { state: "ended", message: "O cluster encerrou a leitura.", reconnects: 0 },
    ],
    lines: [],
  });
  await expect(state).toContainText("Encerrado pelo cluster");
  await expect(page.getByRole("button", { name: "Ler logs" })).toBeEnabled();
  // A refusal by the backend (the limit) is shown as it came.
  await page.evaluate(() => {
    (window as unknown as { __logsLimit: string }).__logsLimit =
      "Limite de 6 leituras de logs simultâneas atingido. Pare uma leitura para abrir outra.";
  });
  await page.getByRole("button", { name: "Ler logs" }).click();
  await expect(state).toContainText("Limite de 6 leituras de logs");
  await page.evaluate(() => {
    (window as unknown as { __logsLimit?: string }).__logsLimit = undefined;
  });
  // Closing the tab while a read runs releases it.
  await page.getByRole("button", { name: "Ler logs" }).click();
  await expect(state).toContainText("Conectando");
  await page.getByRole("button", { name: /Fechar detalhes/ }).click();
  await expect
    .poll(async () => (await requests()).filter((r) => r.command === "logs_stop").length)
    .toBeGreaterThan(0);
});

test("the Pods of a workload are offered as log origins, up to eight at a time", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: /^Deployments/ }).click();
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Logs");
  await page.getByRole("button", { name: "Carregar origens" }).click();
  const origins = page.getByRole("group", { name: /Origens/ });
  await expect(origins.getByRole("checkbox")).toHaveCount(4);
  await expect(origins).toContainText("web-abc-1/app");
  await expect(origins).toContainText("web-abc-2/sidecar");
  // The first container of each Pod is chosen; nothing is read until the action.
  await expect(origins.getByRole("checkbox", { checked: true })).toHaveCount(2);
  const commands = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests.map((r) => r.command),
  );
  expect(commands).not.toContain("logs_start");
  await page.getByRole("button", { name: "Ler logs" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as FixtureWindow).__fixtureRequests.filter(
            (r) => r.command === "logs_start",
          ).length,
      ),
    )
    .toBe(1);
  await expect(page.getByRole("table", { name: "Estado de cada origem" })).toContainText(
    "fixture-team/web-abc-2/app",
  );
});

test("metrics of a Pod and of a Node: figures with their dashes, and every way of missing data is told apart", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  const calls = () =>
    page.evaluate(
      () =>
        (window as unknown as FixtureWindow).__fixtureRequests.filter(
          (r) => r.command === "get_metrics",
        ).length,
    );
  // Nothing is asked of the metrics API until the action.
  expect(await calls()).toBe(0);
  await page.getByRole("button", { name: "Carregar métricas" }).click();
  const cpu = page.getByRole("table", { name: "CPU por container" });
  await expect(cpu).toBeVisible();
  expect(await calls()).toBe(1);
  await expect(page.getByText(/Amostra de 2026-10-26T12:00:00Z · janela de 15 s/)).toBeVisible();
  const app = cpu.getByRole("row", { name: /^app \(container\)/ });
  await expect(app).toContainText("20 m");
  await expect(app).toContainText("500 m");
  await expect(app).toContainText("4 %");
  // The sidecar declares no limit, so the total of limits does not exist: a dash, not zero.
  await expect(cpu.getByRole("row", { name: /^Total dos containers/ })).toContainText("—");
  const memory = page.getByRole("table", { name: "Memória por container" });
  await expect(memory.getByRole("row", { name: /^app \(container\)/ })).toContainText("100 Mi");
  await expect(memory.getByRole("row", { name: /^sidecar/ })).toContainText("30 Mi");
  await page
    .getByRole("heading", { name: "Métricas", exact: true })
    .evaluate((element) => element.scrollIntoView());
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m06-03-metricas-pod.png" });

  // No metrics API: its own state, no figures at all.
  await page.evaluate(() => {
    (window as unknown as { __metricsState?: string }).__metricsState = "api-missing";
  });
  await page.getByRole("button", { name: "Carregar métricas" }).click();
  const banner = page.getByRole("alert", { name: "Estado das métricas" });
  await expect(banner).toContainText("API de métricas ausente");
  await expect(banner).toContainText("metrics-server");
  await expect(cpu).toHaveCount(0);
  await expect(memory).toHaveCount(0);
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m06-03-metricas-api-ausente.png" });
  for (const [state, title] of [
    ["denied", "Sem permissão"],
    ["not-collected", "Ainda não coletado"],
    ["unavailable", "API de métricas indisponível"],
  ] as const) {
    await page.evaluate((value) => {
      (window as unknown as { __metricsState?: string }).__metricsState = value;
    }, state);
    await page.getByRole("button", { name: "Carregar métricas" }).click();
    await expect(banner).toContainText(title);
    await expect(banner).toHaveAttribute("data-state", state);
    await expect(cpu).toHaveCount(0);
  }
  await page.evaluate(() => {
    (window as unknown as { __metricsState?: string }).__metricsState = undefined;
  });

  // A Node shows usage next to what it can schedule and its capacity.
  await page.getByRole("button", { name: /Fechar detalhes/ }).click();
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: /^Nodes/ }).click();
  await expect(page.getByRole("heading", { name: "Nodes · Cluster" })).toBeVisible();
  await page.locator("tr.resource-table__row").first().press("Enter");
  await page.getByRole("button", { name: "Carregar métricas" }).click();
  const nodeTable = page.getByRole("table", { name: "Métricas do node" });
  await expect(nodeTable).toBeVisible();
  await expect(nodeTable.getByRole("row", { name: /^CPU/ })).toContainText("850 m");
  await expect(nodeTable.getByRole("row", { name: /^CPU/ })).toContainText("22 %");
  await expect(nodeTable.getByRole("row", { name: /^Memória/ })).toContainText("5,86 Gi");
  await page
    .getByRole("heading", { name: "Métricas", exact: true })
    .evaluate((element) => element.scrollIntoView());
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m06-03-metricas-node.png" });
});

test("problems panel: what the cluster reports with its fields, apart from the unconfirmed hypotheses, and a clean result claims nothing", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  const calls = () =>
    page.evaluate(
      () =>
        (window as unknown as FixtureWindow).__fixtureRequests.filter(
          (r) => r.command === "get_problems",
        ).length,
    );
  // Nothing is asked of the cluster until the action.
  expect(await calls()).toBe(0);
  await page.getByRole("button", { name: "Analisar problemas" }).click();
  const summary = page.getByRole("status", { name: "Resumo dos problemas" });
  await expect(summary).toContainText(
    "3 observação(ões): 1 erro(s), 2 aviso(s), 0 informação(ões).",
  );
  expect(await calls()).toBe(1);
  const crash = page.getByRole("article", { name: /CrashLoopBackOff/ });
  await expect(crash).toContainText("Erro");
  await expect(
    crash.getByRole("table", { name: /Evidências/ }).getByRole("row", { name: /waiting\.reason/ }),
  ).toContainText("CrashLoopBackOff");
  await expect(crash.getByRole("heading", { name: "Observado no cluster" })).toBeVisible();
  await expect(crash.getByRole("heading", { name: "Hipóteses (não confirmadas)" })).toBeVisible();
  await expect(crash.getByRole("list", { name: /Hipóteses/ })).toContainText("pode estar falhando");
  // Evidence the catalog says nothing about is not given an explanation.
  await expect(page.getByRole("article", { name: /reiniciado 5/ })).toContainText(
    "nada foi presumido",
  );
  await page
    .getByRole("heading", { name: "Problemas", exact: true })
    .evaluate((element) => element.scrollIntoView());
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m06-04-problemas.png" });

  await page.evaluate(() => {
    (window as unknown as { __problemsClean?: boolean }).__problemsClean = true;
  });
  await page.getByRole("button", { name: "Analisar problemas" }).click();
  await expect(summary).toContainText("Nenhum problema observado nos campos analisados");
  await expect(summary).toContainText("não prova que o objeto esteja saudável");
  await expect(page.getByRole("article")).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Campos analisados" })).toContainText(
    "status.containerStatuses",
  );
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m06-04-problemas-nenhum.png" });
});

test("kubectl console: shows the binary and version, then the exact command and fixed target without executing anything", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const calls = (command: string) =>
    page.evaluate(
      (name) =>
        (window as unknown as FixtureWindow).__fixtureRequests.filter((r) => r.command === name)
          .length,
      command,
    );
  await page.getByRole("button", { name: "Console kubectl" }).click();
  const panel = page.getByRole("region", { name: "Console kubectl" });
  await expect(panel).toBeVisible();
  await expect(page.getByRole("tab", { name: "Console kubectl" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Nothing is asked of the backend until an action.
  expect(await calls("locate_kubectl")).toBe(0);
  expect(await calls("preview_kubectl")).toBe(0);

  await panel.getByRole("button", { name: "Localizar kubectl" }).click();
  const binary = panel.getByRole("status", { name: "Binário do kubectl" });
  await expect(binary).toContainText("v1.37.1");
  await expect(binary).toContainText("PATH do sistema");

  await panel.getByLabel(/Comando \(sem/).fill('get pods -l "tier in (a,b)" -o name');
  await panel.getByRole("button", { name: "Mostrar comando" }).click();
  const shown = panel.getByRole("region", { name: "Comando e destino" });
  await expect(shown.getByLabel("Linha de comando")).toContainText(
    '"--kubeconfig=<kubeconfig da conexão>"',
  );
  await expect(shown.getByLabel("Linha de comando")).toContainText('-l "tier in (a,b)" -o name');
  await expect(shown.getByRole("listitem")).toHaveCount(9);
  await expect(shown).toContainText("Namespace");
  await panel
    .getByRole("heading", { name: "Destino e comando" })
    .evaluate((element) => element.scrollIntoView());
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m07-01-console-kubectl.png" });

  // A flag that moves the target and a verb that changes the cluster are refused with the reason.
  await panel.getByLabel(/Comando \(sem/).fill("get pods --context=production");
  await panel.getByRole("button", { name: "Mostrar comando" }).click();
  await expect(panel.getByRole("alert")).toContainText("A flag --context não é permitida");
  await expect(shown).toHaveCount(0);
  await panel.getByLabel(/Comando \(sem/).fill("delete pod web");
  await panel.getByRole("button", { name: "Mostrar comando" }).click();
  await expect(panel.getByRole("alert")).toContainText("não está na lista de leitura");
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m07-01-console-kubectl-recusa.png" });
  // Showing commands never started anything else: only the two commands above ran.
  expect(await calls("locate_kubectl")).toBe(1);

  await page.getByRole("button", { name: "Fechar Console kubectl" }).click();
  await expect(page.getByRole("tab", { name: "Console kubectl" })).toHaveCount(0);
  await expect(page.getByRole("tab", { selected: true })).toContainText("Pods");
});

test("kubectl console: runs a read-only command with incremental output, cancels a long one and refuses a write verb", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const calls = (command: string) =>
    page.evaluate(
      (name) =>
        (window as unknown as FixtureWindow).__fixtureRequests.filter((r) => r.command === name)
          .length,
      command,
    );
  const answer = (value: Record<string, unknown>) =>
    page.evaluate((payload) => {
      const root = window as unknown as {
        __watchQueue: Record<string, unknown[]>;
        __watchWake: Record<string, () => void>;
      };
      (root.__watchQueue.kubectl ??= []).push(payload);
      root.__watchWake.kubectl?.();
    }, value);
  const poll = (changes: Record<string, unknown>) => ({
    seq: 1,
    state: "running",
    exitCode: null,
    signaled: false,
    message: null,
    durationMs: 120,
    lines: [],
    lost: 0,
    truncated: 0,
    closed: false,
    ...changes,
  });
  await page.getByRole("button", { name: "Console kubectl" }).click();
  const panel = page.getByRole("region", { name: "Console kubectl" });
  const state = panel.getByRole("status", { name: "Estado da execução" });
  const output = panel.getByLabel("Saída do kubectl");

  // Nothing runs until the button is pressed.
  expect(await calls("kubectl_run")).toBe(0);
  await panel.getByLabel(/Comando \(sem/).fill("get pods -o wide");
  await panel.getByRole("button", { name: "Executar" }).click();
  await expect(state).toHaveText("Executando…");
  expect(await calls("kubectl_run")).toBe(1);
  await answer(
    poll({
      seq: 2,
      lines: [
        { stream: "stdout", text: "NAME      READY   STATUS" },
        { stream: "stderr", text: "Warning: synthetic deprecation notice" },
      ],
    }),
  );
  await expect(output).toContainText("NAME      READY   STATUS");
  await expect(output).toContainText("Warning: synthetic deprecation notice");
  await expect(state).toHaveText("Executando…");
  await answer(
    poll({
      seq: 3,
      state: "exited",
      exitCode: 0,
      closed: true,
      durationMs: 1500,
      lines: [{ stream: "stdout", text: "web-1     1/1     Running" }],
    }),
  );
  await expect(state).toHaveText("Concluído, código de saída 0, em 1,5 s.");
  await expect(output).toContainText("web-1     1/1     Running");
  await expect(panel.getByRole("button", { name: "Cancelar execução" })).toHaveCount(0);
  await output.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m07-02-execucao-concluida.png" });

  // A long command can be cancelled while it is silent.
  await panel.getByLabel(/Comando \(sem/).fill("logs -f web-1");
  await panel.getByRole("button", { name: "Executar" }).click();
  await answer(poll({ seq: 1, lines: [{ stream: "stdout", text: "listening on :8080" }] }));
  await expect(output).toContainText("listening on :8080");
  await expect(output).not.toContainText("web-1     1/1     Running");
  await output.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m07-02-execucao-em-andamento.png" });
  await panel.getByRole("button", { name: "Cancelar execução" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __kubectlCancelled?: string }).__kubectlCancelled,
      ),
    )
    .toBe("kubectl-1");
  await answer(
    poll({
      seq: 2,
      state: "cancelled",
      message: "Execução cancelada.",
      closed: true,
      durationMs: 4200,
    }),
  );
  await expect(state).toHaveText("Execução cancelada após 4,2 s.");
  await expect(panel.getByRole("button", { name: "Cancelar execução" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Executar" })).toBeEnabled();
  await output.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m07-02-execucao-cancelada.png" });

  // A verb that changes the cluster is refused by the backend and nothing is polled.
  const polls = await calls("kubectl_poll");
  await panel.getByLabel(/Comando \(sem/).fill("delete pod web-1");
  await panel.getByRole("button", { name: "Executar" }).click();
  await expect(state).toContainText("não está na lista de leitura");
  await expect(output).toHaveText("");
  expect(await calls("kubectl_poll")).toBe(polls);
  expect(await calls("kubectl_run")).toBe(3);
});

test("kubectl console: optional history that can be skipped and deleted, and parameterised favourites", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const answer = (value: Record<string, unknown>) =>
    page.evaluate((payload) => {
      const root = window as unknown as {
        __watchQueue: Record<string, unknown[]>;
        __watchWake: Record<string, () => void>;
      };
      (root.__watchQueue.kubectl ??= []).push(payload);
      root.__watchWake.kubectl?.();
    }, value);
  const finished = {
    seq: 2,
    state: "exited",
    exitCode: 0,
    signaled: false,
    message: null,
    durationMs: 300,
    lines: [{ stream: "stdout", text: "ok" }],
    lost: 0,
    truncated: 0,
    closed: true,
  };
  await page.getByRole("button", { name: "Console kubectl" }).click();
  const panel = page.getByRole("region", { name: "Console kubectl" });
  const history = panel.getByRole("region", { name: "Histórico" });
  const favorites = panel.getByRole("region", { name: "Favoritos" });
  const line = panel.getByLabel(/Comando \(sem/);

  // The history is off by default: a run leaves nothing behind.
  await expect(history.getByRole("checkbox")).not.toBeChecked();
  await expect(panel.getByLabel(/Não gravar este comando/)).toHaveCount(0);
  await line.fill("get pods -o name");
  await panel.getByRole("button", { name: "Executar" }).click();
  await answer(finished);
  await expect(panel.getByRole("status", { name: "Estado da execução" })).toContainText(
    "Concluído",
  );
  await expect(history.getByRole("listitem")).toHaveCount(0);
  await expect(panel.getByText("Comando gravado no histórico.")).toHaveCount(0);

  // Turned on: the command is recorded, one marked "not recorded" is not.
  await history.getByRole("checkbox").check();
  await expect(panel.getByLabel(/Não gravar este comando/)).toBeVisible();
  await line.fill("get pods -o name");
  await panel.getByRole("button", { name: "Executar" }).click();
  await answer(finished);
  await expect(panel.getByText("Comando gravado no histórico.")).toBeVisible();
  await expect(history.getByRole("listitem")).toHaveCount(1);
  await expect(history.getByRole("listitem")).toContainText("get pods -o name");
  await line.fill("describe pod web --show-events");
  await panel.getByLabel(/Não gravar este comando/).check();
  await panel.getByRole("button", { name: "Executar" }).click();
  await answer(finished);
  await expect(panel.getByRole("status", { name: "Estado da execução" })).toContainText(
    "Concluído",
  );
  await expect(panel.getByText("Comando gravado no histórico.")).toHaveCount(0);
  await expect(history.getByRole("listitem")).toHaveCount(1);

  // Favourite with a parameter: the value is quoted inside its word, never split.
  await line.fill("logs ${pod} --tail=${lines}");
  await favorites.getByLabel("Nome do favorito").fill("Logs de um pod");
  await favorites.getByRole("button", { name: "Salvar a linha como favorito" }).click();
  await expect(favorites.getByRole("listitem")).toContainText("Logs de um pod");
  await line.fill("");
  await favorites.getByRole("button", { name: "Usar o favorito Logs de um pod" }).click();
  const form = favorites.getByRole("form", { name: "Parâmetros de Logs de um pod" });
  await form.getByLabel("pod").fill("web 1");
  await form.getByLabel("lines").fill("50");
  await form.getByRole("button", { name: "Aplicar na linha" }).click();
  await expect(line).toHaveValue('logs "web 1" --tail=50');
  await favorites.scrollIntoViewIfNeeded();
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m07-03-favoritos.png" });

  // Using an entry fills the line again; deleting it empties the history.
  await line.fill("");
  await history.getByRole("button", { name: /Usar o comando get pods -o name/ }).click();
  await expect(line).toHaveValue("get pods -o name");
  await history.scrollIntoViewIfNeeded();
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m07-03-historico.png" });
  await history.getByRole("button", { name: "Apagar todo o histórico" }).click();
  await expect(history.getByRole("listitem")).toHaveCount(0);
  await expect(history.getByText("Nenhum comando gravado.")).toBeVisible();
  await favorites.getByRole("button", { name: /Remover o favorito Logs de um pod/ }).click();
  await expect(favorites.getByText("Nenhum favorito salvo.")).toBeVisible();
});

test("kubectl console: hostile input is sent unfiltered and the backend's refusal is what the user sees", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.getByRole("button", { name: "Console kubectl" }).click();
  const panel = page.getByRole("region", { name: "Console kubectl" });
  const line = panel.getByLabel(/Comando \(sem/);
  const sentWords = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .filter((request) => request.command === "kubectl_run")
        .map((request) => request.args.args),
    );

  await line.fill("get pods --context=production -n kube-system --token synthetic-secret");
  await panel.getByRole("button", { name: "Executar" }).click();
  const state = panel.getByRole("status", { name: "Estado da execução" });
  await expect(state).toContainText("A flag --context não é permitida");
  // The request did leave the page with the words as typed (the screen is not the boundary)...
  expect(await sentWords()).toEqual([
    ["get", "pods", "--context=production", "-n", "kube-system", "--token", "synthetic-secret"],
  ]);
  // ...and the refusal never repeats the value that was typed.
  await expect(panel).not.toContainText("synthetic-secret");
  await panel.scrollIntoViewIfNeeded();
  await state.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.mouse.move(700, 600);
  await page.screenshot({ path: "test-results/m07-04-entrada-hostil.png" });

  // A write verb, and a destination that stays usable afterwards.
  await line.fill("delete pod web --all");
  await panel.getByRole("button", { name: "Executar" }).click();
  await expect(state).toContainText("não está na lista de leitura");
  await line.fill("get pods -o name");
  await expect(panel.getByRole("button", { name: "Executar" })).toBeEnabled();
});

test("YAML editor: edits are reviewed with errors and changes, and nothing is sent to the cluster", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").press("Enter");
  await openSection(page, "YAML");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: Pod");
  await page.getByRole("button", { name: "Editar YAML" }).click();
  const editor = page.getByLabel("Editor de YAML");
  await expect(editor).toHaveValue(/kind: Pod/);
  await expect(page.getByRole("status").filter({ hasText: "Sem alterações." })).toBeVisible();

  // A syntax error is shown with its line, and the button moves the cursor there.
  await editor.fill((await editor.inputValue()) + "BROKEN: [\n");
  await expect(page.getByRole("status").filter({ hasText: "1 erro(s)" })).toBeVisible();
  const issues = page.getByRole("list", { name: "Problemas do YAML" });
  await expect(issues).toContainText("YAML inválido: bloco não fechado");
  await expect(editor).toHaveAttribute("aria-invalid", "true");
  await issues.getByRole("button", { name: /^Linha \d+, coluna 1$/ }).click();
  await expect(editor).toBeFocused();
  await page.screenshot({ path: "test-results/m09-01-editor-erro.png" });

  // A valid edit lists what would change.
  await editor.fill((await editor.inputValue()).replace("BROKEN: [\n", "") + "x: 1\n");
  const table = page.getByRole("table", { name: "Alterações propostas" });
  await expect(table).toContainText("metadata.labels.tier");
  await expect(table).toContainText("Adicionado");
  await expect(
    page.getByRole("status").filter({ hasText: "Válido, com 1 alteração" }),
  ).toBeVisible();
  await expect(page.getByText("Nada é enviado ao cluster")).toBeVisible();
  await page.screenshot({ path: "test-results/m09-01-editor-diff.png" });

  // Discarding goes back to the loaded text; closing returns to the read-only view.
  await page.getByRole("button", { name: "Descartar alterações" }).click();
  await expect(editor).toHaveValue(/^apiVersion: v1\nkind: Pod/);
  await expect(page.getByRole("status").filter({ hasText: "Sem alterações." })).toBeVisible();
  await page.getByRole("button", { name: "Fechar editor" }).click();
  await expect(page.getByLabel("YAML do recurso")).toBeVisible();

  // Only reads and reviews crossed the boundary: no command that writes exists to be called.
  const commands = (
    await page.evaluate(() => (window as unknown as FixtureWindow).__fixtureRequests)
  ).map((request) => request.command);
  expect(commands).toContain("review_edit");
  expect(
    commands.filter((command) => /apply|patch|delete|create|update|scale|restart/i.test(command)),
  ).toEqual([]);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("YAML editor: dry-run first, a named confirmation, conflicts shown and never forced on their own", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").press("Enter");
  await openSection(page, "YAML");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: Pod");
  await page.getByRole("button", { name: "Editar YAML" }).click();
  const editor = page.getByLabel("Editor de YAML");
  const base = await editor.inputValue();
  const calls = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .filter((request) => request.command === "apply_edit")
        .map((request) => [request.args.dryRun, request.args.forceConflicts]),
    );

  // A refused text: the server's answer is shown and Apply stays unavailable.
  await editor.fill(base + "x: INVALID\n");
  await page.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Recusado pelo servidor" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Aplicar…" })).toBeDisabled();

  // A text with a field another manager owns: dry-run, confirmation naming the target.
  await editor.fill(base + "x: CONFLICT\n");
  await page.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
  await expect(page.getByText(/Aceito pelo servidor/)).toBeVisible();
  await page.getByRole("button", { name: "Aplicar…" }).click();
  const confirm = page.getByRole("group", { name: "Confirmar aplicação" });
  await expect(confirm).toContainText("pods");
  await expect(confirm).toContainText("pod-from-a");
  await expect(confirm).toContainText("connection-a-uid");
  await page.screenshot({ path: "test-results/m09-02-confirmacao.png" });
  await confirm.getByRole("button", { name: "Aplicar no cluster" }).click();

  // The conflict is shown with its field; nothing was forced.
  const conflict = page.getByRole("alert").filter({ hasText: "Conflito de propriedade de campos" });
  await expect(conflict).toContainText(".spec.x");
  await expect(conflict).toContainText("helm");
  expect(await calls()).toEqual([
    [true, false],
    [true, false],
    [false, false],
  ]);
  const takeOver = page.getByRole("button", { name: "Aplicar assumindo a propriedade" });
  await expect(takeOver).toBeDisabled();
  await page.screenshot({ path: "test-results/m09-02-conflito.png" });
  await page.getByRole("checkbox", { name: /Entendi/ }).check();
  await takeOver.click();

  // Applied: the editor closes, a notice says so and the detail is loaded again.
  await expect(page.getByText(/Alterações aplicadas em/)).toBeVisible();
  await expect(page.getByText(/versão 101/)).toBeVisible();
  await expect(page.getByLabel("Editor de YAML")).toHaveCount(0);
  await expect(page.getByLabel("YAML do recurso")).toBeVisible();
  expect(await calls()).toEqual([
    [true, false],
    [true, false],
    [false, false],
    [false, true],
  ]);
  await page.screenshot({ path: "test-results/m09-02-aplicado.png" });

  // A stale object: the result is shown and the object is loaded again on request.
  await page.getByRole("button", { name: "Editar YAML" }).click();
  await page
    .getByLabel("Editor de YAML")
    .fill((await page.getByLabel("Editor de YAML").inputValue()) + "x: STALE\n");
  await page.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "O recurso mudou no cluster" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Recarregar o recurso" }).click();
  await expect(page.getByLabel("Editor de YAML")).toHaveCount(0);
  await expect(page.getByLabel("YAML do recurso")).toBeVisible();
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("new resource: reviewed, dry-run first, a named confirmation, an existing object refused, nothing persisted", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.getByRole("button", { name: "Novo recurso" }).click();
  const panel = page.getByRole("region", { name: "Novo recurso" });
  await expect(panel).toBeVisible();
  const editor = panel.getByLabel("YAML do novo recurso");
  const commands = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .filter((request) => /^(review|create)_/.test(request.command))
        .map((request) => [request.command, request.args.dryRun ?? null]),
    );
  // Opening and looking at an empty editor asks the backend for nothing.
  await expect(panel).toContainText("todos os namespaces");
  await expect(panel.getByRole("status").filter({ hasText: "Escreva ou cole" })).toBeVisible();
  expect(await commands()).toEqual([]);

  // A text with a syntax error is shown with its line and never reaches the server.
  await editor.fill("apiVersion: v1\nkind: ConfigMap\nBROKEN: [\n");
  await expect(panel.getByRole("status").filter({ hasText: "1 erro(s)" })).toBeVisible();
  await expect(editor).toHaveAttribute("aria-invalid", "true");
  await expect(panel.getByRole("button", { name: /^Linha 1, coluna 1$/ })).toBeVisible();
  await expect(panel.getByRole("region", { name: "Criação no cluster" })).toHaveCount(0);

  // No namespace anywhere: refused before sending, with the reason.
  const object = (extra: string) =>
    `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: exemplo\n${extra}data:\n  chave: valor\n`;
  await editor.fill(object(""));
  await expect(panel.getByRole("list", { name: "Problemas do YAML" })).toContainText(
    "Escolha um namespace",
  );
  await expect(panel.getByRole("region", { name: "Criação no cluster" })).toHaveCount(0);
  await page.screenshot({ path: "test-results/m09-02b-criar-erro.png" });

  // A valid text: the fields are listed and Create waits for a dry-run of this very text.
  await editor.fill(object("  namespace: fixture-team\n"));
  await expect(
    panel.getByRole("status").filter({ hasText: "Válido: cria ConfigMap exemplo" }),
  ).toBeVisible();
  await expect(panel.getByRole("table", { name: "Campos do novo recurso" })).toContainText(
    "metadata.namespace",
  );
  const create = panel.getByRole("button", { name: "Criar…" });
  await expect(create).toBeDisabled();

  // An object that exists is refused, and nothing is reported as created.
  await editor.fill(object("  namespace: fixture-team\n") + "# EXISTS\n");
  await panel.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
  await expect(panel.getByRole("alert").filter({ hasText: "Já existe" })).toContainText(
    "Nada foi sobrescrito",
  );
  await expect(create).toBeDisabled();
  await expect(panel.getByText(/Criado:/)).toHaveCount(0);

  // The dry-run, then the confirmation naming context, type, name and namespace.
  await editor.fill(object("  namespace: fixture-team\n"));
  await panel.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
  await expect(panel.getByText(/Aceito pelo servidor/)).toBeVisible();
  await create.click();
  const confirm = panel.getByRole("group", { name: "Confirmar criação" });
  await expect(confirm).toContainText("ConfigMap exemplo");
  await expect(confirm.getByText("v1", { exact: true })).toBeVisible();
  await expect(confirm).toContainText("fixture-team");
  await expect(confirm.getByText("Contexto")).toBeVisible();
  await confirm.getByRole("button", { name: "Criar no cluster" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/m09-02b-criar-confirmacao.png" });
  expect(await commands()).toContainEqual(["create_resource", true]);
  expect((await commands()).filter(([name, dry]) => name === "create_resource" && !dry)).toEqual(
    [],
  );
  await confirm.getByRole("button", { name: "Criar no cluster" }).click();
  const done = panel.getByText(/Criado:/);
  await expect(done).toContainText("ConfigMap exemplo");
  await expect(done).toContainText("created-uid-1");
  await expect(done).toContainText("versão 501");
  await expect(editor).toHaveValue("");
  await done.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/m09-02b-criar-criado.png" });
  expect(
    (await commands()).filter(([name, dry]) => name === "create_resource" && dry === false),
  ).toHaveLength(1);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("new resource: the server's refusal is shown and a Secret's values never are", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.getByRole("button", { name: "Novo recurso" }).click();
  const panel = page.getByRole("region", { name: "Novo recurso" });
  const editor = panel.getByLabel("YAML do novo recurso");
  await editor.fill(
    "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: x\n  namespace: fixture-team\ndata:\n  chave: INVALID\n",
  );
  await panel.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
  const refused = panel.getByRole("alert").filter({ hasText: "Recusado pelo servidor" });
  await expect(refused).toContainText("data.chave");
  await expect(panel.getByRole("button", { name: "Criar…" })).toBeDisabled();

  await editor.fill(
    "apiVersion: v1\nkind: Secret\nmetadata:\n  name: creds\n  namespace: fixture-team\ndata:\n  chave: VE9QU0VDUkVU\n",
  );
  await expect(panel.getByRole("table", { name: "Campos do novo recurso" })).toContainText(
    "valor oculto",
  );
  // The values are in the text area the user typed, and nowhere else on the screen.
  await expect(panel.getByRole("table", { name: "Campos do novo recurso" })).not.toContainText(
    "VE9QU0VDUkVU",
  );
  await page.screenshot({ path: "test-results/m09-02b-criar-secret.png" });
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("partial patch: fields reviewed, dry-run first, a named confirmation, never forced", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").press("Enter");
  await openSection(page, "YAML");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: Pod");
  await page.getByRole("button", { name: "Patch parcial" }).click();
  const editor = page.getByLabel("Editor de patch");
  await expect(editor).toHaveValue("");
  await expect(page.getByRole("radio", { name: /Merge patch/ })).toBeChecked();
  const sent = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .filter((request) => request.command === "apply_patch")
        .map((request) => [request.args.dryRun, request.args.strategy]),
    );

  // A refused patch names the problem and never reaches the server.
  await editor.fill("STATUS: 1\n");
  await expect(page.getByRole("list", { name: "Problemas do patch" })).toContainText(
    "controlado pelo cluster",
  );
  await expect(page.getByRole("region", { name: "Aplicação do patch" })).toHaveCount(0);
  await editor.fill("a: [BROKEN\n");
  await expect(page.getByRole("status").filter({ hasText: "1 erro(s)" })).toBeVisible();
  await page.screenshot({ path: "test-results/m09-02b-patch-erro.png" });

  // A patch that changes nothing is valid and offers nothing to send.
  await editor.fill("NOCHANGE: 1\n");
  await expect(page.getByRole("status").filter({ hasText: "não altera nada" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Aplicação do patch" })).toHaveCount(0);

  // The fields are listed one by one; Apply waits for a dry-run of this very patch.
  await editor.fill("spec.replicas: 5\nmetadata.labels.tier: front\n");
  const table = page.getByRole("table", { name: "Campos do patch" });
  await expect(table).toContainText("spec.replicas");
  await expect(table).toContainText("metadata.labels.tier");
  await expect(
    page.getByRole("status").filter({ hasText: "Válido, com 2 campo(s)" }),
  ).toBeVisible();
  const apply = page.getByRole("button", { name: "Aplicar patch…" });
  await expect(apply).toBeDisabled();
  await page.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
  await expect(page.getByText(/Aceito pelo servidor/)).toBeVisible();
  // Another type of patch is another request: the dry-run is forgotten.
  await page.getByRole("radio", { name: /Strategic/ }).check();
  await expect(apply).toBeDisabled();
  await page.getByRole("radio", { name: /Merge patch/ }).check();
  await expect(apply).toBeDisabled();
  await page.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
  await apply.click();
  const confirm = page.getByRole("group", { name: "Confirmar patch" });
  await expect(confirm).toContainText("pods");
  await expect(confirm).toContainText("pod-from-a");
  await expect(confirm).toContainText("connection-a-uid");
  await expect(confirm).toContainText("Merge patch");
  await page.screenshot({ path: "test-results/m09-02b-patch-confirmacao.png" });
  await confirm.getByRole("button", { name: "Aplicar patch no cluster" }).click();

  // Applied: the editor closes, a notice says so and the detail is loaded again.
  await expect(page.getByText(/Patch aplicado em/)).toBeVisible();
  await expect(page.getByText(/versão 102/)).toBeVisible();
  await expect(page.getByLabel("Editor de patch")).toHaveCount(0);
  await expect(page.getByLabel("YAML do recurso")).toBeVisible();
  expect(await sent()).toEqual([
    [true, "merge"],
    [true, "merge"],
    [false, "merge"],
  ]);
  await page.screenshot({ path: "test-results/m09-02b-patch-aplicado.png" });

  // A stale object: no take-over is offered, and the object is loaded again on request.
  await page.getByRole("button", { name: "Patch parcial" }).click();
  await page.getByLabel("Editor de patch").fill("spec.x: STALE\n");
  await page.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "O recurso mudou no cluster" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Aplicação do patch" }).getByRole("checkbox"),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Recarregar o recurso" }).click();
  await expect(page.getByLabel("Editor de patch")).toHaveCount(0);
  await expect(page.getByLabel("YAML do recurso")).toBeVisible();
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("workload operations: HPA warning, scale and restart with confirmation, and the rollout followed to the end", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: /^Deployments/ }).click();
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  const panel = page.getByRole("region", { name: "Operações do workload" });
  await expect(panel).toBeVisible();
  const commands = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests.map((request) => request.command),
    );
  // Nothing is read or sent until asked.
  expect(await commands()).not.toContain("workload_plan");
  await panel.getByRole("button", { name: "Carregar estado para operar" }).click();
  await expect(panel.getByRole("list", { name: "HPAs deste workload" })).toContainText("web-hpa");

  // A scale: the number, the confirmation naming the target, the HPA acknowledged.
  await panel.getByLabel("Novo número de réplicas").fill("5");
  await panel.getByRole("button", { name: "Escalar…" }).click();
  const confirm = panel.getByRole("group", { name: "Confirmar operação" });
  await expect(confirm).toContainText("de 2 para 5");
  await expect(confirm).toContainText("fixture-team");
  const send = confirm.getByRole("button", { name: "Escalar no cluster" });
  await expect(send).toBeDisabled();
  await page.screenshot({ path: "test-results/m09-03-hpa-confirmacao.png" });
  await confirm.getByRole("checkbox").check();
  await send.click();
  await expect(panel.getByRole("alert").filter({ hasText: "Aplicado" })).toBeVisible();

  // The rollout is followed to its end and then polling stops.
  const rollout = panel.getByRole("region", { name: "Acompanhamento do rollout" });
  await expect(rollout).toContainText("Em andamento");
  await expect(rollout).toContainText("Concluído.", { timeout: 10_000 });
  await page.screenshot({ path: "test-results/m09-03-rollout.png" });
  const polls = (await commands()).filter((command) => command === "rollout_status").length;
  await page.waitForTimeout(2500);
  expect((await commands()).filter((command) => command === "rollout_status").length).toBe(polls);

  // A restart: confirmation, then the follow-up again.
  await panel.getByRole("button", { name: "Reiniciar…" }).click();
  await expect(panel.getByRole("group", { name: "Confirmar operação" })).toContainText(
    "Reiniciar os Pods",
  );
  await panel.getByRole("button", { name: "Reiniciar no cluster" }).click();
  await expect(panel.getByText("Reinício pedido")).toBeVisible();
  const sent = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests
      .filter((request) => ["scale_workload", "restart_workload"].includes(request.command))
      .map((request) => [
        request.command,
        request.args.replicas ?? null,
        request.args.confirmHpa ?? null,
      ]),
  );
  expect(sent).toEqual([
    ["scale_workload", 5, true],
    ["restart_workload", null, null],
  ]);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("deployment rollback: history, the limits said up front, a named confirmation and the rollout followed", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: /^Deployments/ }).click();
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  const history = page.getByRole("region", { name: "Histórico de revisões" });
  await expect(history).toBeVisible();
  await history.getByRole("button", { name: "Ver histórico de revisões" }).click();
  const table = history.getByRole("table", { name: "Revisões do Deployment" });
  await expect(table).toContainText("3 (atual)");
  await expect(table).toContainText("web:2");
  await expect(history).toContainText("não são desfeitos");
  await expect(history.getByRole("button", { name: "Reverter para a revisão 3" })).toHaveCount(0);

  await history.getByRole("button", { name: "Reverter para a revisão 2" }).click();
  const confirm = history.getByRole("group", { name: "Confirmar reversão" });
  await expect(confirm).toContainText("revisão 2");
  await expect(confirm).toContainText("web:2");
  await expect(confirm).toContainText("fixture-team");
  await page.screenshot({ path: "test-results/m09-04a-reversao.png" });
  await confirm.getByRole("button", { name: "Reverter no cluster" }).click();
  await expect(history.getByRole("alert").filter({ hasText: "Aplicado" })).toBeVisible();
  const rollout = page.getByRole("region", { name: "Acompanhamento do rollout" });
  await expect(rollout).toContainText("Concluído.", { timeout: 10_000 });
  const sent = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests
      .filter((request) => request.command === "rollback_deployment")
      .map((request) => request.args.revision),
  );
  expect(sent).toEqual([2]);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("CronJob: a Job is created after a named confirmation and its result is followed to the end", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: /^CronJobs/ }).click();
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  const panel = page.getByRole("region", { name: "Operações do workload" });
  await expect(panel).toContainText("O agendamento não muda");
  // Nothing is sent until the confirmation.
  const commands = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests.map((request) => request.command),
    );
  await panel.getByRole("button", { name: "Criar Job agora…" }).click();
  const confirm = panel.getByRole("group", { name: "Confirmar criação do Job" });
  await expect(confirm).toContainText("fixture-team");
  expect(await commands()).not.toContain("create_job_from_cronjob");
  await page.screenshot({ path: "test-results/m09-04b-confirmacao.png" });
  await confirm.getByRole("button", { name: "Criar Job no cluster" }).click();
  await expect(
    panel.getByRole("alert").filter({ hasText: "Job report-manual-abcde criado" }),
  ).toBeVisible();
  const result = panel.getByRole("region", { name: "Acompanhamento do rollout" });
  await expect(result).toContainText("Resultado do Job");
  await expect(result).toContainText("Concluído: 1 de 1", { timeout: 10_000 });
  await page.screenshot({ path: "test-results/m09-04b-resultado.png" });
  const followed = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests
      .filter((request) => request.command === "rollout_status")
      .map((request) => (request.args.reference as ResourceRef).name),
  );
  expect(new Set(followed)).toEqual(new Set(["report-manual-abcde"]));
  expect(
    (await commands()).filter((command) => command === "create_job_from_cronjob"),
  ).toHaveLength(1);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("delete: the target is named, the name is typed back and the result is shown as what happened", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  const panel = page.getByRole("region", { name: "Excluir recurso" });
  await expect(panel).toContainText("Não há exclusão forçada");
  const sent = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .filter((request) => request.command === "delete_resource")
        .map((request) => request.args.confirmation),
    );
  await panel.getByRole("button", { name: "Excluir…" }).click();
  const confirm = panel.getByRole("group", { name: "Confirmar exclusão" });
  await expect(confirm).toContainText("pod-from-a");
  await expect(confirm).toContainText("fixture-team");
  await expect(confirm).toContainText("connection-a-uid");
  const send = confirm.getByRole("button", { name: "Excluir no cluster" });
  await expect(send).toBeDisabled();
  await confirm.getByLabel("Confirmar nome do recurso").fill("pod-from");
  await expect(send).toBeDisabled();
  await confirm.getByLabel("Confirmar nome do recurso").fill("pod-from-a");
  await expect(send).toBeEnabled();
  await page.screenshot({ path: "test-results/m09-05a-exclusao.png" });
  expect(await sent()).toEqual([]);
  await send.click();
  await expect(panel.getByRole("alert").filter({ hasText: "Excluído" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Excluir…" })).toBeDisabled();
  expect(await sent()).toEqual(["pod-from-a"]);
  await page.screenshot({ path: "test-results/m09-05a-excluido.png" });
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("batch delete: items are chosen from the list, named, confirmed with a phrase and each shows its result", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const batch = page.getByRole("region", { name: "Exclusão em lote" });
  await expect(batch).toHaveCount(0);
  await page.getByRole("button", { name: "Excluir em lote…" }).click();
  await expect(batch).toContainText("Não há transação");
  await expect(batch).toContainText("os anteriores continuam excluídos");
  await batch.getByRole("checkbox", { name: "Selecionar pod-from-a" }).check();
  await batch.getByRole("button", { name: "Revisar exclusão…" }).click();
  const confirm = batch.getByRole("group", { name: "Confirmar exclusão em lote" });
  await expect(confirm).toContainText("pod-from-a");
  const send = confirm.getByRole("button", { name: "Excluir 1 recurso(s) no cluster" });
  await expect(send).toBeDisabled();
  await confirm.getByRole("textbox", { name: "Confirmar exclusão em lote" }).fill("excluir 2");
  await expect(send).toBeDisabled();
  await confirm.getByRole("textbox", { name: "Confirmar exclusão em lote" }).fill("excluir 1");
  await expect(send).toBeEnabled();
  await page.screenshot({ path: "test-results/m09-05b-lote-confirmacao.png" });
  const started = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .filter((request) => request.command === "delete_batch_start")
        .map((request) => request.args.confirmation),
    );
  expect(await started()).toEqual([]);
  await send.click();
  const table = batch.getByRole("table", { name: "Resultado por item" });
  await expect(table).toContainText("Excluído", { timeout: 10_000 });
  await expect(batch.getByRole("status")).toContainText("Concluído: 1 excluído(s)");
  await expect(batch.getByRole("note")).toContainText("não é desfeito automaticamente");
  await page.screenshot({ path: "test-results/m09-05b-lote-resultado.png" });
  expect(await started()).toEqual([["pod-from-a"]]);
  // Refreshing the list closes the panel.
  const listsBefore = await page.evaluate(
    () =>
      (window as unknown as FixtureWindow).__fixtureRequests.filter(
        (request) => request.command === "list_resources",
      ).length,
  );
  await batch.getByRole("button", { name: "Atualizar listagem e fechar" }).click();
  await expect(batch).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as FixtureWindow).__fixtureRequests.filter(
            (request) => request.command === "list_resources",
          ).length,
      ),
    )
    .toBeGreaterThan(listsBefore);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("terminal: a warning that it is not read-only, a real emulator drawing the output, keys sent in order and the session closed", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const panel = page.getByRole("region", { name: "Terminal", exact: true });
  await expect(panel).toContainText("não é somente leitura");
  await expect(panel).toContainText("kubectl delete");
  await expect(panel.getByLabel("Shell")).toHaveValue("pwsh");
  await expect(panel).toContainText("pwsh.exe");
  const commands = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests.map((request) => request.command),
    );
  // Nothing is started until asked.
  expect(await commands()).not.toContain("terminal_open_local");
  await page.screenshot({ path: "test-results/m08-03-aviso.png" });
  await panel.getByLabel("Diretório inicial").fill("C:\\Users\\Ana Maria");
  await panel.getByRole("button", { name: "Abrir terminal" }).click();
  await expect(panel.getByRole("status").filter({ hasText: "Terminal em execução" })).toBeVisible();
  // The real emulator drew the bytes (colour included) and the escape sequences are not text.
  const terminal = panel.getByRole("group", { name: "Terminal PowerShell 7" });
  await expect(terminal).toContainText("PS C:\\Users\\Ana Maria> ready");
  await expect(terminal.locator(".xterm-fg-2").first()).toBeVisible();
  expect(await terminal.innerText()).not.toContain("[32m");
  const opened = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests
      .filter((request) => request.command === "terminal_open_local")
      .map((request) => ({ shell: request.args.shell, cwd: request.args.cwd })),
  );
  // The development build mounts every component twice, so a session may be opened and closed
  // again before the one in use; every request asks for the same shell and directory.
  expect(opened.length).toBeGreaterThanOrEqual(1);
  expect(
    opened.every((request) => request.shell === "pwsh" && request.cwd === "C:\\Users\\Ana Maria"),
  ).toBe(true);

  // Keys reach the program as a terminal sends them, in order, including Ctrl+C.
  await panel.getByLabel("Terminal PowerShell 7").first().click();
  await page.keyboard.type("dir");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+C");
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as FixtureWindow).__fixtureRequests
          .filter((request) => request.command === "terminal_write")
          .map((request) => request.args.data as string)
          .join(""),
      ),
    )
    .toContain("dir\r\u0003");
  await page.mouse.move(700, 700);
  await page.screenshot({ path: "test-results/m08-03-terminal.png" });

  // Ending it closes the session in the backend.
  await panel.getByRole("button", { name: "Encerrar terminal" }).click();
  await expect
    .poll(async () => (await commands()).filter((command) => command === "terminal_close").length)
    .toBe(opened.length);
  await expect(panel.getByRole("button", { name: "Abrir terminal" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("container terminal: warned, the container and shell chosen, the Pod checked by the backend and the session closed", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  const panel = page.getByRole("region", { name: "Terminal no container" });
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("não é somente leitura");
  await expect(panel).toContainText("imediatamente antes de abrir");
  const commands = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests.map((request) => request.command),
    );
  // Init containers are offered (the backend lets one in only while it runs); nothing starts
  // until asked.
  await expect(
    panel.getByRole("combobox", { name: "Container", exact: true }).locator("option"),
  ).toHaveText(["app", "sidecar", "init-db (inicialização)"]);
  expect(await commands()).not.toContain("terminal_open_container");
  await page.screenshot({ path: "test-results/m08-02-aviso.png" });
  await panel.getByRole("combobox", { name: "Container", exact: true }).selectOption("sidecar");
  await panel.getByRole("combobox", { name: "Shell no container" }).selectOption("sh");
  await panel.getByRole("button", { name: "Abrir terminal no container" }).click();
  await expect(panel.getByRole("status").filter({ hasText: "Terminal em execução" })).toBeVisible();
  const opened = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests
      .filter((request) => request.command === "terminal_open_container")
      .map((request) => ({
        pod: (request.args.reference as { name: string; uid: string }).uid,
        container: request.args.container,
        shell: request.args.shell,
        binaryPath: request.args.binaryPath,
      })),
  );
  // The development build mounts twice: every request names the same Pod, container and shell.
  expect(opened.length).toBeGreaterThanOrEqual(1);
  expect(
    opened.every(
      (request) =>
        request.pod === "connection-a-uid" &&
        request.container === "sidecar" &&
        request.shell === "sh" &&
        request.binaryPath === null,
    ),
  ).toBe(true);
  const terminal = panel.getByRole("group", { name: "Terminal do container sidecar" });
  await expect(terminal).toContainText("ready");
  await panel.getByLabel("Terminal do container sidecar").first().click();
  await page.keyboard.type("ls");
  await page.keyboard.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as FixtureWindow).__fixtureRequests
          .filter((request) => request.command === "terminal_write")
          .map((request) => request.args.data as string)
          .join(""),
      ),
    )
    .toContain("ls\r");
  await page.screenshot({ path: "test-results/m08-02-terminal-container.png" });
  await panel.getByRole("button", { name: "Encerrar terminal" }).click();
  await expect
    .poll(async () => (await commands()).filter((command) => command === "terminal_close").length)
    .toBe(opened.length);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("container terminal: an init container and a direct command, confirmed word by word, reach the backend as words", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  const panel = page.getByRole("region", { name: "Terminal no container" });
  await expect(panel).toBeVisible();
  const requests = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .filter((request) => request.command === "terminal_open_container")
        .map((request) => ({
          container: request.args.container,
          shell: request.args.shell,
          command: request.args.command,
        })),
    );
  const container = panel.getByRole("combobox", { name: "Container", exact: true });
  await container.selectOption("init-db");
  await expect(panel).toContainText("só abre enquanto ele estiver em execução");
  await panel.getByRole("combobox", { name: "Shell no container" }).selectOption("direct");
  const open = panel.getByRole("button", { name: "Abrir terminal no container" });
  await expect(open).toBeDisabled();
  await panel.getByLabel("Programa no container").fill("/usr/bin/env");
  await panel.getByLabel("Argumentos", { exact: true }).fill("printf '%s\\n' \"a;b\" $(id) '' *");
  const words = panel.getByRole("list", { name: "Palavras do comando" }).getByRole("listitem");
  await expect(words).toHaveText([
    "/usr/bin/env",
    "printf",
    "%s\\n",
    "a;b",
    "$(id)",
    "(vazio)",
    "*",
  ]);
  // Not confirmed: nothing may open, not even with the keyboard.
  await expect(open).toBeDisabled();
  await page.screenshot({ path: "test-results/m14-03-comando-direto.png" });
  expect(await requests()).toEqual([]);
  await panel
    .getByRole("checkbox", { name: /Confirmo: este comando roda dentro do container init-db/ })
    .check();
  await expect(open).toBeEnabled();
  await open.click();
  await expect(panel.getByRole("status").filter({ hasText: "Terminal em execução" })).toBeVisible();
  const sent = await requests();
  expect(sent.length).toBeGreaterThanOrEqual(1);
  for (const request of sent) {
    expect(request).toEqual({
      container: "init-db",
      shell: "direct",
      command: ["/usr/bin/env", "printf", "%s\\n", "a;b", "$(id)", "", "*"],
    });
  }
  await expect(panel).toContainText("Comando direto:");
  await page.screenshot({ path: "test-results/m14-03-terminal-init.png" });
  await panel.getByRole("button", { name: "Encerrar terminal" }).click();
  // Opening again asks again.
  await expect(panel.getByRole("checkbox", { name: /Confirmo/ })).not.toBeChecked();
  await expect(open).toBeDisabled();
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

const forwardPanel = (page: Page) =>
  page.getByRole("region", { name: "Port-forward", exact: true });

test("port-forward of a Pod: warned, ports read on request, a busy port named, opened, lost and removed", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  const panel = forwardPanel(page);
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("somente nesta máquina");
  await expect(panel).toContainText("as suas credenciais");
  await expect(panel).toContainText("Nada no cluster é alterado");
  const commands = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests.map((request) => request.command),
    );
  // Nothing is read for the target, and nothing is opened, until asked.
  expect(await commands()).not.toContain("port_forward_plan");
  expect(await commands()).not.toContain("port_forward_open");
  await expect(panel.getByText("Nenhum port-forward aberto.")).toBeVisible();

  await panel.getByRole("button", { name: "Verificar portas e destino" }).click();
  const target = panel.getByLabel("Destino do port-forward");
  await expect(target).toContainText("O tráfego irá para o Pod");
  await expect(target.getByRole("list", { name: "Portas do destino" })).toContainText(
    "8080 · http",
  );
  await expect(panel.getByRole("textbox", { name: "Porta no Pod" })).toHaveValue("8080");

  // A port another program holds is refused with its name and nothing is listed.
  await panel.getByRole("textbox", { name: "Porta local" }).fill("8080");
  await panel.getByRole("button", { name: "Abrir port-forward" }).click();
  await expect(panel.getByRole("alert").filter({ hasText: "já está em uso" })).toBeVisible();
  await expect(panel.getByText("Nenhum port-forward aberto.")).toBeVisible();
  await panel
    .getByRole("alert")
    .filter({ hasText: "já está em uso" })
    .evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: "test-results/m10-01-porta-ocupada.png" });

  // Invalid ports never leave the screen.
  await panel.getByRole("textbox", { name: "Porta local" }).fill("70000");
  await expect(panel.getByRole("button", { name: "Abrir port-forward" })).toBeDisabled();
  await panel.getByRole("textbox", { name: "Porta local" }).fill("");
  await panel.getByRole("button", { name: "Abrir port-forward" }).click();
  const list = panel.getByRole("list", { name: "Port-forwards abertos" });
  await expect(list).toContainText("Ativo");
  await expect(list).toContainText("127.0.0.1:51313");
  await expect(list).toContainText("1 ativa(s) · 3 no total · 0 com falha");
  const opened = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests
      .filter((request) => request.command === "port_forward_open")
      .map((request) => request.args.request as Record<string, unknown>),
  );
  expect(opened.map((request) => [request.remotePort, request.localPort, request.address])).toEqual(
    [
      [8080, 8080, "127.0.0.1"],
      [8080, 0, "127.0.0.1"],
    ],
  );
  expect(
    opened.every((request) => (request.reference as { uid: string }).uid === "connection-a-uid"),
  ).toBe(true);
  await page.mouse.move(700, 700);
  await list.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await page.screenshot({ path: "test-results/m10-01-pod.png" });

  // The Pod is replaced: the session says so, with its reason, and is not shown as active.
  await page.evaluate(() => {
    const win = window as unknown as { __forwards: Record<string, unknown>[] };
    win.__forwards = win.__forwards.map((item) => ({
      ...item,
      state: "target-lost",
      message:
        "O Pod foi recriado: o nome existe, mas é outro Pod (UID diferente). O port-forward foi encerrado em vez de redirecionar o tráfego.",
      failed: 1,
    }));
  });
  await expect(list).toContainText("Pod perdido", { timeout: 6000 });
  await expect(panel.getByRole("alert").filter({ hasText: "UID diferente" })).toBeVisible();
  await expect(list).not.toContainText("Ativo");
  await list.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await page.screenshot({ path: "test-results/m10-01-pod-perdido.png" });
  await panel.getByRole("button", { name: "Remover da lista 127.0.0.1:51313" }).click();
  await expect(panel.getByText("Nenhum port-forward aberto.")).toBeVisible();
  expect(await commands()).toContain("port_forward_close");
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("port-forward of a Service: the ready Pods per port are shown and the Service port is what is sent", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("#namespace-tab-panel tr.resource-table__row")).toHaveCount(1);
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  await menu.getByRole("button", { name: /^Services/ }).click();
  await page.locator("#namespace-tab-panel tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  const panel = forwardPanel(page);
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("porta do Service");
  await panel.getByRole("button", { name: "Verificar portas e destino" }).click();
  const ports = panel.getByRole("list", { name: "Portas do destino" });
  await expect(ports).toContainText("80 · http → 8080 (2 Pod(s) prontos)");
  await expect(ports).toContainText("81 · admin → admin (0 Pod(s) prontos)");
  await ports.getByRole("button", { name: "Usar 81" }).click();
  await expect(panel.getByText(/Nenhum Pod pronto atende esta porta/)).toBeVisible();
  await ports.getByRole("button", { name: "Usar 80" }).click();
  await expect(panel.getByText(/Nenhum Pod pronto atende/)).toHaveCount(0);
  await panel.getByRole("combobox", { name: "Endereço local" }).selectOption("::1");
  await panel.getByRole("textbox", { name: "Porta local" }).fill("9000");
  await panel.getByRole("button", { name: "Abrir port-forward" }).click();
  const list = panel.getByRole("list", { name: "Port-forwards abertos" });
  await expect(list).toContainText("[::1]:9000");
  await expect(list).toContainText(/Service .*:80 → Pod web-abc:8080/);
  const request = await page.evaluate(
    () =>
      (window as unknown as FixtureWindow).__fixtureRequests.find(
        (item) => item.command === "port_forward_open",
      )?.args.request as Record<string, unknown>,
  );
  expect(request).toMatchObject({ remotePort: 80, localPort: 9000, address: "::1" });
  await page.mouse.move(700, 700);
  await list.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await page.screenshot({ path: "test-results/m10-01-service.png" });
  await panel.getByRole("button", { name: "Encerrar port-forward [::1]:9000" }).click();
  await expect(panel.getByText("Nenhum port-forward aberto.")).toBeVisible();
});

const forwardsTab = (page: Page) => page.locator("#port-forwards-tab-panel");

test("port-forward sessions of the window: a typed problem with its advice, a probe, and a deliberate reconnection on a confirmed UID", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  const panel = forwardPanel(page);
  await panel.getByRole("button", { name: "Verificar portas e destino" }).click();
  await expect(panel.getByRole("textbox", { name: "Porta no Pod" })).toHaveValue("8080");
  await panel.getByRole("button", { name: "Abrir port-forward" }).click();
  await expect(panel.getByRole("list", { name: "Port-forwards abertos" })).toContainText(
    "127.0.0.1:51313",
  );
  const commands = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests.map((request) => request.command),
    );

  // The sessions of the whole window live in their own tab.
  await page.getByRole("button", { name: "Port-forwards", exact: true }).click();
  const tab = forwardsTab(page);
  await expect(tab).toBeVisible();
  await expect(tab).toContainText("Nada é reconectado sozinho");
  const list = tab.getByRole("list", { name: "Port-forwards abertos" });
  await expect(list).toContainText("127.0.0.1:51313");
  await expect(tab.getByRole("status").first()).toContainText("1 ativo(s) · 0 encerrado(s)");

  // A problem of a live session: shown as a problem, with what to do, never as success.
  await page.evaluate(() => {
    const win = window as unknown as { __forwards: Record<string, unknown>[] };
    win.__forwards = win.__forwards.map((item) => ({
      ...item,
      issue: "denied",
      failed: 1,
      message:
        "Acesso negado pelo cluster (HTTP 403): a identidade precisa da permissão create em pods/portforward.",
    }));
  });
  await expect(list).toContainText("Último erro: Acesso negado pelo cluster", { timeout: 6000 });
  await expect(list).toContainText("Peça ao administrador do cluster a permissão");
  await tab.getByRole("button", { name: "Testar acesso 127.0.0.1:51313" }).click();
  await expect(
    tab.getByRole("alert").filter({ hasText: "Teste de acesso: Acesso negado" }),
  ).toBeVisible();
  await page.mouse.move(700, 700);
  await list.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: "test-results/m10-02-erro-recuperavel.png" });
  // Access fixed in the cluster: the same button now proves it and the old error is gone.
  await page.evaluate(() => {
    (window as unknown as { __probeFixed: boolean }).__probeFixed = true;
  });
  await tab.getByRole("button", { name: "Testar acesso 127.0.0.1:51313" }).click();
  await expect(
    tab.getByRole("status").filter({ hasText: "Teste de acesso: O túnel até o Pod" }),
  ).toBeVisible();
  await expect(list).not.toContainText("Último erro", { timeout: 6000 });
  expect(await commands()).toContain("port_forward_probe");

  // The Pod is recreated: the session says so and nothing reconnects by itself.
  await page.evaluate(() => {
    const win = window as unknown as { __forwards: Record<string, unknown>[]; __busy: number[] };
    win.__busy = [51313];
    win.__forwards = win.__forwards.map((item) => ({
      ...item,
      state: "target-lost",
      issue: null,
      failed: 2,
      message:
        "O Pod foi recriado: o nome existe, mas é outro Pod (UID diferente). O port-forward foi encerrado em vez de redirecionar o tráfego.",
    }));
  });
  await expect(list).toContainText("Pod perdido", { timeout: 6000 });
  await expect(list).not.toContainText("Ativo");
  expect(await commands()).not.toContain("port_forward_reconnect_plan");
  expect(await commands()).not.toContain("port_forward_reconnect");

  // Reconnecting reads the target and shows the other Pod with its UID; the old port is taken.
  await tab.getByRole("button", { name: "Reconectar 127.0.0.1:51313" }).click();
  const box = tab.getByRole("group", { name: "Reconectar 127.0.0.1:51313" });
  await expect(box).toContainText("UID uid-recreated");
  await expect(box).toContainText("outro Pod");
  await expect(box).toContainText("A porta anterior 127.0.0.1:51313 não está livre agora");
  await expect(box.getByRole("textbox", { name: "Porta local da reconexão" })).toHaveValue("");
  const confirm = box.getByRole("button", { name: "Confirmar e reconectar" });
  await expect(confirm).toBeDisabled();
  await box.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: "test-results/m10-02-reconectar.png" });

  // The port another program holds is refused, and the confirmation has to be given again.
  await box.getByRole("checkbox").check();
  await box.getByRole("textbox", { name: "Porta local da reconexão" }).fill("51313");
  await confirm.click();
  await expect(box.getByRole("alert").filter({ hasText: "já está em uso" })).toBeVisible();
  await expect(box.getByRole("checkbox")).not.toBeChecked();
  await expect(confirm).toBeDisabled();
  await expect(list).toContainText("Pod perdido");
  await box.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: "test-results/m10-02-porta-ocupada.png" });

  // Another port and the confirmation: a new session on the confirmed Pod, nothing inherited.
  await box.getByRole("textbox", { name: "Porta local da reconexão" }).fill("51400");
  await box.getByRole("checkbox").check();
  await confirm.click();
  await expect(box).toHaveCount(0);
  await expect(list).toContainText("127.0.0.1:51400");
  await expect(list).toContainText("0 ativa(s) · 0 no total · 0 com falha");
  await expect(list).not.toContainText("Pod perdido");
  await expect(list).not.toContainText("127.0.0.1:51313");
  const asked = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests
      .filter((request) => request.command === "port_forward_reconnect")
      .map((request) => request.args.request as Record<string, unknown>),
  );
  expect(asked.map((request) => [request.podUid, request.localPort])).toEqual([
    ["uid-recreated", 51313],
    ["uid-recreated", 51400],
  ]);
  await page.mouse.move(700, 700);
  await list.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: "test-results/m10-02-reconectado.png" });

  await tab.getByRole("button", { name: "Encerrar port-forward 127.0.0.1:51400" }).click();
  await expect(tab.getByText("Nenhum port-forward aberto.")).toBeVisible();
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("other kinds have no port-forward", async ({ page }) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("#namespace-tab-panel tr.resource-table__row")).toHaveCount(1);
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: "Pods", exact: true }).click();
  await menu.getByRole("button", { name: /^ConfigMaps/ }).click();
  await page.locator("#namespace-tab-panel tr.resource-table__row").first().press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: ConfigMap");
  await expect(forwardPanel(page)).toHaveCount(0);
});

const terminalWrites = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests
      .filter((request) => request.command === "terminal_write")
      .map((request) => request.args.data as string),
  );

test("terminal dependencies: kubectl, Helm and the cloud CLIs are looked for without running or installing anything, and a missing credential plugin names the contexts that need it", async ({
  page,
}) => {
  await installFixture(page, "auth-hostile");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const region = page.getByRole("region", { name: "Programas externos" });
  await expect(region).toBeVisible();
  await expect(region).toContainText("não os executa");
  await expect(region).toContainText("não instala nada");
  await expect(region.getByRole("listitem")).toHaveCount(8);
  const item = (label: string) =>
    region.getByRole("listitem", { name: new RegExp("^" + label + ":") });
  await expect(item("kubectl")).toContainText("Encontrado");
  await expect(item("kubectl")).toContainText("C:\\Program Files\\Tools\\kubectl.exe");
  await expect(item("Helm")).toContainText("Encontrado");
  await expect(item("Azure CLI")).toContainText("Só como script");
  await expect(item("Azure CLI")).toContainText("funciona no terminal local");
  await expect(item("Google Cloud CLI")).toContainText("Não encontrado");
  await expect(item("Google Cloud CLI")).toContainText(
    "Só faz falta se você usar o Google Cloud CLI no terminal local",
  );
  // The context "prod" of the loaded file uses `aws` as its credential plugin and it is missing.
  await expect(item("AWS CLI")).toContainText("não conseguem autenticar");
  await expect(item("AWS CLI")).toContainText("prod");
  await expect(item("AWS CLI")).toHaveClass(/dependencies__item--error/);
  await expect(region).toContainText("1 programa que contextos carregados precisam está faltando.");
  await page.screenshot({ path: "test-results/m14-03-dependencias.png" });
  // Nothing is started, installed or written: only looking.
  const commands = () =>
    page.evaluate(() =>
      (window as unknown as FixtureWindow).__fixtureRequests.map((request) => request.command),
    );
  // The development build mounts twice: it looked once or twice before anyone asked again.
  const lookups = () =>
    commands().then((all) => all.filter((name) => name === "terminal_dependencies").length);
  const before = await lookups();
  expect(before).toBeGreaterThanOrEqual(1);
  expect(await commands()).not.toContain("terminal_open_local");
  // Installed outside the app, then looked at again.
  await page.evaluate(() => {
    const wanted = [
      ["kubectl", "kubectl", "kubectl", "found", "C:\\tools\\kubectl.exe"],
      ["helm", "Helm", "helm", "found", "C:\\tools\\helm.exe"],
      ["aws", "AWS CLI", "cloud-cli", "found", "C:\\tools\\aws.exe"],
      ["gcloud", "Google Cloud CLI", "cloud-cli", "missing", null],
      ["az", "Azure CLI", "cloud-cli", "script", "C:\\tools\\az.cmd"],
      ["aws-iam-authenticator", "AWS IAM Authenticator", "credential-plugin", "missing", null],
      ["gke-gcloud-auth-plugin", "GKE auth plugin", "credential-plugin", "missing", null],
      ["kubelogin", "kubelogin (Azure AD)", "credential-plugin", "missing", null],
    ];
    (window as unknown as { __dependencies: unknown }).__dependencies = wanted.map(
      ([id, label, role, status, path]) => ({ id, label, role, status, path }),
    );
  });
  await region.getByRole("button", { name: "Verificar de novo" }).click();
  await expect(item("AWS CLI")).toContainText("plugin de credencial de 1 contexto carregado");
  await expect(item("AWS CLI")).not.toHaveClass(/dependencies__item--error/);
  await expect(region).toContainText("Nenhum programa necessário está faltando.");
  expect(await lookups()).toBe(before + 1);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("terminal: escape sequences from the program cannot reach the clipboard, the title, the window or the page, nor make the app answer", async ({
  page,
}) => {
  await installFixture(page);
  const hostile =
    // OSC 52 (set the clipboard, then ask for it), OSC 0 and 2 (title), CSI 8 t (resize the
    // window), CSI 22 t / 23 t (push and pop the title), CSI 21 t (report the title), CSI 18 t and
    // 14 t (report sizes), OSC 8 (hyperlink) and a bell.
    "\u001b]52;c;c2VjcmV0\u0007\u001b]52;c;?\u0007\u001b]0;pwned\u0007\u001b]2;pwned\u0007" +
    "\u001b[8;50;200t\u001b[22;0t\u001b[23;0t\u001b[21t\u001b[18t\u001b[14t" +
    "\u001b]8;;https://evil.invalid\u0007link\u001b]8;;\u0007 plain\u0007\r\n";
  await page.addInitScript((text) => {
    const win = window as unknown as { __terminalText: string; __calls: string[] };
    win.__terminalText = text;
    win.__calls = [];
    // Everything that could take something out of the page is watched from the start.
    if (navigator.clipboard) {
      navigator.clipboard.writeText = async (value: string) => {
        win.__calls.push(`writeText:${value}`);
      };
      navigator.clipboard.readText = async () => {
        win.__calls.push("readText");
        return "";
      };
    }
    const exec = document.execCommand.bind(document);
    document.execCommand = (command: string, ...rest: [boolean?, string?]) => {
      win.__calls.push(`exec:${command}`);
      return exec(command, ...rest);
    };
    window.open = () => {
      win.__calls.push("open");
      return null;
    };
  }, hostile);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  const title = await page.title();
  const href = page.url();
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const panel = page.getByRole("region", { name: "Terminal", exact: true });
  await panel.getByRole("button", { name: "Abrir terminal" }).click();
  await expect(panel.getByRole("status").filter({ hasText: "Terminal em execução" })).toBeVisible();
  const terminal = panel.getByRole("group", { name: "Terminal PowerShell 7" });
  // The plain text around the sequences is drawn; the sequences themselves are not text.
  await expect(terminal).toContainText("link plain");
  const shown = await terminal.innerText();
  for (const leak of ["pwned", "evil.invalid", "c2VjcmV0", "secret", "52;c", "\u001b"]) {
    expect(shown, leak).not.toContain(leak);
  }
  // The page is the same: title and address, no link, nothing written to or read from the clipboard.
  expect(await page.title()).toBe(title);
  expect(page.url()).toBe(href);
  await expect(page.locator("a[href]")).toHaveCount(0);
  await expect(terminal.locator("a")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)).toEqual(
    [],
  );
  // The app did not answer for the program: nothing was sent to the terminal, and the window
  // size request (CSI 8 t) did not change what the program is told the size is.
  expect(await terminalWrites(page)).toEqual([]);
  const resizes = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests
      .filter((request) => request.command === "terminal_resize")
      .map((request) => `${String(request.args.rows)}x${String(request.args.cols)}`),
  );
  expect(resizes).not.toContain("50x200");
  // And what is typed afterwards still reaches the program as typed.
  await panel.getByLabel("Terminal PowerShell 7").first().click();
  await page.keyboard.type("ok");
  await expect.poll(async () => (await terminalWrites(page)).join("")).toContain("ok");
  await page.mouse.move(700, 700);
  await page.screenshot({ path: "test-results/m08-04-sequencias.png" });
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("terminal: a large paste reaches the program whole, in order, in pieces the backend accepts", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const panel = page.getByRole("region", { name: "Terminal", exact: true });
  await panel.getByRole("button", { name: "Abrir terminal" }).click();
  await expect(panel.getByRole("status").filter({ hasText: "Terminal em execução" })).toBeVisible();
  await panel.getByLabel("Terminal PowerShell 7").first().click();
  // 100 000 characters, emoji among them (a surrogate pair each), well past the 64 KiB the
  // backend takes per write.
  const paste = ("kubectl get pods 😀 ção ".repeat(5000) + "fim").slice(0, 100_000);
  await page.evaluate((text) => {
    const area = document.querySelector(".xterm-helper-textarea") as HTMLTextAreaElement;
    const data = new DataTransfer();
    data.setData("text/plain", text);
    area.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, paste);
  await expect
    .poll(async () => (await terminalWrites(page)).join("").length, { timeout: 15_000 })
    .toBeGreaterThanOrEqual(paste.length);
  const pieces = await terminalWrites(page);
  // The terminal turns the line feeds of a paste into carriage returns; this one has none.
  expect(pieces.join("")).toBe(paste);
  expect(pieces.length).toBeGreaterThan(2);
  for (const piece of pieces) {
    expect(new TextEncoder().encode(piece).length).toBeLessThanOrEqual(32 * 1024);
  }
  // Pieces end at whole characters.
  for (const piece of pieces) {
    expect(
      piece.charCodeAt(piece.length - 1) >= 0xd800 && piece.charCodeAt(piece.length - 1) <= 0xdbff,
    ).toBe(false);
  }
});

test("terminal: screen reader mode exposes the output to assistive technology in the local and container terminals", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const panel = page.getByRole("region", { name: "Terminal", exact: true });
  const option = panel.getByRole("checkbox", { name: "Modo para leitor de tela" });
  await expect(option).not.toBeChecked();
  await panel.getByRole("button", { name: "Abrir terminal" }).click();
  await expect(panel.getByRole("status").filter({ hasText: "Terminal em execução" })).toBeVisible();
  const terminal = panel.getByRole("group", { name: "Terminal PowerShell 7" });
  await expect(terminal).toContainText("PS C:\\Users\\Ana Maria> ready");
  // Off: the emulator keeps no accessible copy of the output.
  await expect(terminal.locator(".xterm-accessibility")).toHaveCount(0);
  await option.check();
  // On, at once and in the terminal that is open: the rows are in an accessibility tree and a
  // live region announces new output.
  const tree = terminal.locator(".xterm-accessibility-tree");
  await expect(tree).toContainText("PS C:\\Users\\Ana Maria> ready");
  await expect(terminal.locator(".xterm-accessibility .live-region")).toHaveCount(1);
  expect(
    await terminal.locator(".xterm-accessibility-tree [role='listitem']").count(),
  ).toBeGreaterThan(0);
  await page.mouse.move(700, 700);
  await page.screenshot({ path: "test-results/m08-04-leitor-de-tela.png" });
  await option.uncheck();
  await expect(terminal.locator(".xterm-accessibility")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("container terminal: screen reader mode is offered, off by default, and applied to the terminal in the container", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  const container = page.getByRole("region", { name: "Terminal no container" });
  const containerOption = container.getByRole("checkbox", { name: "Modo para leitor de tela" });
  await expect(containerOption).not.toBeChecked();
  await containerOption.check();
  await container.getByRole("button", { name: "Abrir terminal no container" }).click();
  const inContainer = container.getByRole("group", { name: "Terminal do container app" });
  await expect(inContainer).toContainText("ready");
  await expect(inContainer.locator(".xterm-accessibility-tree")).toContainText("ready");
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

// --- Languages, themes, shortcuts and the keyboard ---------------------------------------

const listCalls = async (page: Page) =>
  (await ipcCalls(page)).filter((command) => command === "list_resources").length;

/** WCAG contrast of what the browser really draws for the first element matching `selector`. */
async function drawnContrast(page: Page, selector: string): Promise<number> {
  return page.evaluate((query) => {
    const parse = (value: string) => {
      const found = value.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0];
      return { r: found[0], g: found[1], b: found[2], a: found.length > 3 ? found[3] : 1 };
    };
    const element = document.querySelector(query);
    if (!element) throw new Error(`no ${query}`);
    // The colour behind the text: every translucent layer from the root down, laid over the next.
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

async function connect(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
}

const inSidebar = (page: Page) =>
  page.evaluate(() => document.getElementById("sidebar")!.contains(document.activeElement));

test("without a mouse: skip links, shortcuts and tabs take the person everywhere", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  const selected = () => page.getByRole("tab", { selected: true });

  // From the top of the page, the first Tab reaches a link that jumps over the sidebar; it is
  // out of sight until it has the focus.
  const skipSidebar = page.getByRole("button", { name: "Ir para a barra lateral" });
  const skipContent = page.getByRole("button", { name: "Ir para o conteúdo" });
  await expect(skipSidebar).not.toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(skipSidebar).toBeFocused();
  await expect(skipSidebar).toBeInViewport();
  // The link to the context rail sits between the two that were there.
  const skipContexts = page.getByRole("button", { name: "Ir para o trilho de contextos" });
  await page.keyboard.press("Tab");
  await expect(skipContexts).toBeFocused();
  await expect(skipContexts).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(skipContent).toBeFocused();
  await expect(skipContent).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(selected()).toBeFocused();
  await skipSidebar.focus();
  await expect(skipSidebar).toBeInViewport();
  await page.keyboard.press("Enter");
  expect(await inSidebar(page)).toBe(true);

  // Connect from the keyboard, then: search, Preferences, tabs in a circle, close, sidebar, content.
  await page.getByRole("button", { name: "Confiar e conectar" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("searchbox", { name: "Buscar por nome" })).toBeFocused();
  await page.keyboard.type("pod-from");
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.keyboard.press("Control+Comma");
  const dialog = page.getByRole("dialog", { name: "Preferências" });
  await expect(dialog).toBeFocused();
  // Preferences are not a tab, and behind the dialog no shortcut acts on the screen.
  await expect(page.getByRole("tab", { name: "Preferências" })).toHaveCount(0);
  await page.keyboard.press("Control+PageDown");
  await page.keyboard.press("Alt+w");
  await expect(dialog).toBeVisible();
  // Tab never leaves the dialog, whichever way it goes.
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let step = 0; step < 60; step++) {
      await page.keyboard.press(key);
      expect(await dialog.evaluate((box) => box.contains(document.activeElement))).toBe(true);
    }
  }
  // Esc closes it and the focus goes back to the field that had it.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Buscar por nome" })).toBeFocused();
  await expect(selected()).toHaveText(/Pods/);
  // The list tab cannot be closed: the shortcut leaves it alone.
  await page.keyboard.press("Alt+w");
  await expect(selected()).toHaveText(/Pods/);
  await page.keyboard.press("Alt+Shift+1");
  expect(await inSidebar(page)).toBe(true);
  await page.keyboard.press("Alt+Shift+2");
  await expect(selected()).toBeFocused();
  // Ctrl+K from another tab comes back to the list with the field ready.
  await page.keyboard.press("Alt+Shift+1");
  await page.getByRole("button", { name: "Novo recurso" }).focus();
  await page.keyboard.press("Enter");
  await expect(selected()).toHaveText("Novo recurso");
  await page.keyboard.press("Control+k");
  await expect(selected()).toHaveText(/Pods/);
  await expect(page.getByRole("searchbox", { name: "Buscar por nome" })).toBeFocused();
});

test("Tab visits the controls in order, never gets stuck, and every stop shows where it is", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  await page.keyboard.press("Control+Comma");
  await expect(page.getByRole("region", { name: "Preferências" })).toBeVisible();

  type Stop = { name: string; ring: boolean; inView: boolean };
  const here = (): Promise<Stop | null> =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const label = (el as HTMLInputElement).labels?.[0]?.textContent;
      return {
        name: (el.getAttribute("aria-label") || label || el.textContent || el.tagName)
          .trim()
          .slice(0, 40),
        ring: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2,
        inView: box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight,
      };
    });
  // Walk back from where the focus is to the top of the page, then forward through all of it.
  const stops: Stop[] = [];
  for (let press = 0; press < 80; press++) {
    await page.keyboard.press("Shift+Tab");
    const stop = await here();
    if (stop === null) break;
    stops.unshift(stop);
  }
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let press = 0; press < 120; press++) {
    await page.keyboard.press("Tab");
    const stop = await here();
    if (stop === null) break;
    stops.push(stop);
  }
  // A long, uninterrupted walk through the page: no trap, and every stop shows a ring.
  expect(stops.length).toBeGreaterThanOrEqual(40);
  for (const stop of stops) {
    expect(stop.ring, `${stop.name} shows no focus ring`).toBe(true);
    expect(stop.inView, `${stop.name} is out of sight while focused`).toBe(true);
  }
  expect(new Set(stops.map((stop) => stop.name)).size).toBeGreaterThanOrEqual(25);
});

test("the language is chosen with the keyboard, applies at once and is still there after reload", async ({
  page,
}) => {
  const backend = await installFixture(page);
  await connect(page);
  await page.keyboard.press("Control+Comma");
  const tab = page.getByRole("region", { name: "Preferências" });
  await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
  await tab.getByRole("radio", { name: "Português (Brasil)" }).focus();
  await page.keyboard.press("ArrowDown");
  // The whole shell changed, the page says so, and the choice was saved by the backend.
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  const english = page.getByRole("region", { name: "Preferences" });
  await expect(english.getByRole("radio", { name: "English" })).toBeChecked();
  await expect(english.getByRole("heading", { name: "Appearance" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Preferences" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Close Preferences" })).toBeVisible();
  await page.keyboard.press("Escape");
  await openContextActions(page);
  await expect(page.getByRole("button", { name: "Import kubeconfig" })).toBeVisible();
  await expect(page.getByText("1 of 1 connected")).toBeVisible();
  await expect(page.getByText(/^Queried \d+ s ago$/)).toBeVisible();
  await expect(page.getByText("writes only with confirmation")).toBeVisible();
  await expect(page.getByRole("tablist", { name: "Tabs" })).toBeVisible();
  await expect(page.getByRole("button", { name: /All contexts/ })).toBeVisible();
  expect(backend.state.preferences.language).toBe("en");
  // The list's own toolbar is in English too.
  await page.getByRole("tab", { name: /Pods/ }).click();
  await expect(page.getByRole("searchbox", { name: "Search by name" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Refresh/ })).toBeVisible();
  await openFilters(page);
  await expect(page.getByRole("button", { name: "Clear filters" })).toBeVisible();
  await page.keyboard.press("Control+Comma");
  await page.screenshot({ path: "coverage/capturas/M11/m11-03-ingles.png" });

  // After a restart the choice is read back and the shell comes up in English.
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await openContextActions(page);
  await expect(page.getByRole("button", { name: "Import kubeconfig" })).toBeVisible();

  // And back, again with the keys.
  await page.getByRole("button", { name: "Trust and connect" }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+Comma");
  await page.getByRole("radio", { name: "English" }).focus();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("radio", { name: "Português (Brasil)" })).toBeChecked();
  await page.keyboard.press("Escape");
  await openContextActions(page);
  await expect(page.getByRole("button", { name: "Importar kubeconfig" })).toBeVisible();
  expect(backend.state.preferences.language).toBe("pt-BR");
});

test("the theme is chosen with the keyboard, repaints the whole app and keeps the text readable", async ({
  page,
}) => {
  const backend = await installFixture(page, "normal", FOLLOWS_SYSTEM);
  await page.emulateMedia({ colorScheme: "dark" });
  await connect(page);
  await page.keyboard.press("Control+Comma");
  const root = page.locator("html");
  const tab = page.getByRole("region", { name: "Preferências" });
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(tab).toContainText("Em uso agora: tema escuro, porque o sistema está no escuro.");
  const bodyBackground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(await bodyBackground()).toBe("rgb(6, 10, 30)");

  // "System" follows the operating system while it is chosen.
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root).toHaveAttribute("data-theme", "light");
  expect(await bodyBackground()).toBe("rgb(251, 245, 234)");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-theme", "dark");

  // A fixed choice does not.
  await tab.getByRole("radio", { name: "Seguir o sistema" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(tab.getByRole("radio", { name: "Claro" })).toBeChecked();
  await expect(root).toHaveAttribute("data-theme", "light");
  expect(backend.state.preferences.theme).toBe("light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-theme", "light");
  expect(await bodyBackground()).toBe("rgb(251, 245, 234)");
  await page.screenshot({ path: "coverage/capturas/M11/m11-03-tema-claro.png" });

  // What is drawn is readable in both themes: headings, muted text, the status bar, the tabs,
  // the buttons.
  for (const choice of ["Claro", "Escuro"]) {
    await tab.getByRole("radio", { name: choice }).check();
    await expect(root).toHaveAttribute("data-theme", choice === "Claro" ? "light" : "dark");
    for (const selector of [
      ".modal__header h2",
      ".modal__header .btn",
      ".preferences .muted",
      ".statusbar__connection",
      ".sidebar__brand",
      ".tabbar__tab[data-active='true'] button",
      ".btn.btn--small",
    ]) {
      const contrast = await drawnContrast(page, selector);
      expect(contrast, `${choice}: ${selector} is ${contrast.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  }
  await page.screenshot({ path: "coverage/capturas/M11/m11-03-tema-escuro.png" });
  await page.keyboard.press("Escape");
  expect(await drawnContrast(page, ".btn.btn--primary")).toBeGreaterThanOrEqual(4.5);

  // The saved choice is read back after a restart.
  expect(backend.state.preferences.theme).toBe("dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.reload();
  await expect(root).toHaveAttribute("data-theme", "dark");
});

test("the focus ring is drawn in the system colour when high contrast is on", async ({ page }) => {
  await installFixture(page);
  await page.emulateMedia({ forcedColors: "active" });
  await connect(page);
  await openContextActions(page);
  await page.getByRole("button", { name: "Importar kubeconfig" }).focus();
  const ring = await page.evaluate(() => {
    const style = getComputedStyle(document.activeElement as HTMLElement);
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
  expect(ring).toEqual({ style: "solid", width: 2 });
});

test("a shortcut is changed with the keyboard alone: captured, checked, saved and used", async ({
  page,
}) => {
  const backend = await installFixture(page);
  await connect(page);
  await page.keyboard.press("Control+Comma");
  const tab = page.getByRole("region", { name: "Preferências" });
  const change = (action: string) =>
    tab.getByRole("button", { name: `Alterar o atalho de ${action}` });
  const row = (action: string) =>
    tab
      .getByRole("row")
      .filter({ has: page.getByRole("rowheader", { name: action, exact: true }) });
  await expect(row("Atualizar a lista")).toContainText("F5");
  await expect(row("Atualizar a lista")).toContainText("padrão");

  // Captured by keys; Esc gives up without saving.
  await change("Atualizar a lista").focus();
  await page.keyboard.press("Enter");
  await expect(
    tab.getByText("Pressione a nova combinação para “Atualizar a lista”. Esc cancela."),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(change("Atualizar a lista")).toBeFocused();
  // Esc ended the capture; it did not close the dialog.
  await expect(page.getByRole("dialog", { name: "Preferências" })).toBeVisible();
  expect(backend.state.preferences.shortcuts).toEqual({});

  // The capture takes the combination instead of running it, and refuses what cannot work.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+k");
  await expect(tab.getByRole("alert")).toHaveText(
    "Ctrl+K já é o atalho de “Buscar por nome”. Mude aquele primeiro.",
  );
  await expect(page.locator(".toolbar__search")).not.toBeFocused();
  await page.keyboard.press("Control+c");
  await expect(tab.getByRole("alert")).toHaveText(
    "Ctrl+C já tem outro uso no sistema ou nos campos de texto.",
  );
  await page.keyboard.press("x");
  await expect(tab.getByRole("alert")).toContainText("precisa de Ctrl, Alt ou Meta");
  await page.keyboard.press("Control+PageDown");
  await expect(tab.getByRole("alert")).toContainText("já é o atalho de “Próxima aba”");
  await expect(page.getByRole("dialog", { name: "Preferências" })).toBeVisible();
  await expect(page.getByRole("tab", { selected: true, includeHidden: true })).toHaveText(/Pods/);
  expect(backend.state.preferences.shortcuts).toEqual({});

  // A good one is saved, the focus returns, and the new keys work while the old ones do not.
  await page.keyboard.press("Control+j");
  await expect(tab.getByText("O atalho de “Atualizar a lista” agora é Ctrl+J.")).toBeVisible();
  await expect(change("Atualizar a lista")).toBeFocused();
  expect(backend.state.preferences.shortcuts).toEqual({ refresh: "Ctrl+J" });
  await expect(row("Atualizar a lista")).toContainText("Ctrl+J");
  await expect(row("Atualizar a lista")).toContainText("personalizado");
  await page.screenshot({ path: "coverage/capturas/M11/m11-03-atalhos.png" });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^Atualizar/ })).toContainText("Ctrl+J");
  const before = await listCalls(page);
  await page.keyboard.press("F5");
  await page.waitForTimeout(300);
  expect(await listCalls(page)).toBe(before);
  await page.keyboard.press("Control+j");
  await expect.poll(() => listCalls(page)).toBe(before + 1);

  // It survives a restart, and one button takes it back to the default.
  await page.reload();
  await page.getByRole("button", { name: "Confiar e conectar" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /^Atualizar/ })).toContainText("Ctrl+J");
  await page.keyboard.press("Control+Comma");
  await tab.getByRole("button", { name: "Restaurar o atalho padrão de Atualizar a lista" }).focus();
  await page.keyboard.press("Enter");
  await expect(
    tab.getByText("O atalho de “Atualizar a lista” voltou ao padrão (F5)."),
  ).toBeVisible();
  expect(backend.state.preferences.shortcuts).toEqual({});
});

test("stored shortcuts that clash or break a rule are shown and not used; the defaults keep working", async ({
  page,
}) => {
  await installFixture(page, "normal", {
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "pt-BR",
      connections: {},
      theme: "system",
      aliases: {},
      columns: {},
      shortcuts: {
        refresh: "Ctrl+K",
        "close-tab": "Ctrl+W",
        "next-tab": "ctrl+pagedown",
        "open-logs": "Ctrl+L",
      },
    },
  });
  await connect(page);
  await page.keyboard.press("Control+Comma");
  const tab = page.getByRole("region", { name: "Preferências" });
  await expect(tab).toContainText("O atalho guardado Ctrl+K de “Atualizar a lista” não é usado");
  await expect(tab).toContainText("O atalho guardado Ctrl+W de “Fechar a aba atual” não é usado");
  await expect(tab).toContainText("O atalho guardado ctrl+pagedown de “Próxima aba” não é usado");
  await expect(tab).toContainText("1 atalho guardado é de uma ação que esta versão não conhece");
  await page.keyboard.press("Escape");
  // Ctrl+K is still the search and F5 still refreshes.
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("searchbox", { name: "Buscar por nome" })).toBeFocused();
  const before = await listCalls(page);
  await page.keyboard.press("F5");
  await expect.poll(() => listCalls(page)).toBe(before + 1);
});

// ---------------------------------------------------------------------------------------------
// Dependencies and connectivity.
// ---------------------------------------------------------------------------------------------

type Plan = { environment?: unknown; connections?: Record<string, unknown>; fail?: boolean };
const plan = (page: Page, value: Plan) =>
  page.evaluate((next) => {
    (window as unknown as { __diagnosis?: Plan }).__diagnosis = next;
  }, value);

const step = (
  id: string,
  status: string,
  code: string,
  value: string | null = null,
  scope: string | null = null,
) => ({ id, status, code, value, scope });

/** A connection that dies at the TCP step on a private address: the typical VPN that is off. */
const vpnOff = (id: string) => ({
  connectionId: id,
  via: "direct",
  verdict: "fail",
  steps: [
    step("source", "ok", "source-ready"),
    step("authentication", "ok", "auth-direct"),
    step("plugin", "skipped", "not-applicable"),
    step("address", "ok", "server-ok", "k8s.corp.example:6443"),
    step("proxy", "ok", "proxy-none"),
    step("dns", "ok", "dns-ok", "1"),
    step("tcp", "fail", "tcp-timeout", "k8s.corp.example:6443", "private"),
    step("api", "skipped", "skipped-previous"),
  ],
});

const diagnostics = (page: Page) =>
  page.getByRole("region", { name: "Diagnóstico de dependências e conectividade" });

test("diagnostics: a failing connection is explained and fixed with the keyboard alone", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  await plan(page, { connections: { "connection-a": vpnOff("connection-a") } });

  // The sidebar button opens the tab, which comes up selected with the dependencies already read.
  await page.getByRole("button", { name: "Diagnóstico" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "Diagnóstico", selected: true })).toBeFocused();
  const panel = diagnostics(page);
  await expect(panel.getByText("Há avisos; veja abaixo o que fazer.")).toBeVisible();
  await expect(panel).toContainText("kubectl não foi encontrado no PATH.");
  await expect(panel).toContainText("Sistema: Windows.");

  // The connection is chosen and diagnosed by keys.
  const select = panel.getByRole("combobox", { name: "Conexão" });
  await select.focus();
  const run = panel.getByRole("button", { name: "Diagnosticar" });
  await page.keyboard.press("Tab");
  await expect(run).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    panel.getByText("O caminho tem uma falha. Comece pela primeira etapa com falha: Conexão TCP."),
  ).toBeVisible();
  const row = panel.locator("li.diagnostics__row").filter({ hasText: "não respondeu a tempo" });
  await expect(row).toContainText("Falha");
  await expect(row).toContainText("Endereço de rede privada.");
  await expect(row).toContainText("O que fazer:");
  await expect(row).toContainText("confira se a VPN está conectada");
  // The step after the failure did not run, and says why.
  await expect(
    panel.locator("li.diagnostics__row").filter({ hasText: "API do cluster" }),
  ).toContainText("Não executado, porque uma etapa anterior falhou.");
  // The limits are explained on the same screen.
  await expect(panel.getByRole("heading", { name: "Limites: VPN, proxy e bastion" })).toBeVisible();
  await expect(panel).toContainText("não abre túneis nem executa comandos em um bastion");
  // Nothing that looks like a credential, a path or a full URL is on the screen.
  // (The explanation of the limits names a tunnel address as an example; the results do not.)
  const text = (await panel.locator("li.diagnostics__row").allTextContents()).join(" | ");
  expect(text).not.toMatch(/https?:\/\/|[A-Z]:\\|password|senha|secret|Bearer/);
  const requests = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests.filter((r) =>
      r.command.startsWith("diagnose_"),
    ),
  );
  expect(requests).toEqual([
    { command: "diagnose_environment", args: {} },
    { command: "diagnose_connection", args: { connectionId: "connection-a" } },
  ]);
  await panel.locator(".diagnostics__verdict").last().scrollIntoViewIfNeeded();
  await page.screenshot({ path: "coverage/capturas/M11/m11-04-diagnostico.png" });

  // Alt+W closes the tab and the focus goes back to the list.
  await page.keyboard.press("Alt+w");
  await expect(page.getByRole("tab", { name: "Diagnóstico" })).toHaveCount(0);
  await expect(page.getByRole("tab", { selected: true })).toHaveText(/Pods/);
});

test("diagnostics: a failure notice offers the diagnosis and runs it for that context", async ({
  page,
}) => {
  await installFixture(page, "transport-isolation");
  await page.goto("/");
  await plan(page, { connections: { "connection-b": vpnOff("connection-b") } });
  const contextMenu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });
  await contextMenu.getByRole("button").first().click();
  await contextMenu.getByRole("button", { name: /unavailable não confiado/ }).click();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  const notice = page.getByRole("alert").filter({ hasText: "Falha de rede" });
  await expect(notice).toContainText("Falha em");
  await notice.getByRole("button", { name: /^Diagnosticar/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "Diagnóstico", selected: true })).toBeVisible();
  await expect(
    diagnostics(page).getByText("O caminho tem uma falha. Comece pela primeira etapa com falha"),
  ).toBeVisible();
  const asked = await page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests
      .filter((r) => r.command === "diagnose_connection")
      .map((r) => r.args),
  );
  expect(asked).toEqual([{ connectionId: "connection-b" }]);
});

test("diagnostics: a backend failure is a short message, never the backend text", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  await plan(page, { fail: true });
  await page.getByRole("button", { name: "Diagnóstico" }).click();
  const panel = diagnostics(page);
  await expect(panel.getByRole("alert")).toHaveText("Não foi possível verificar as dependências.");
  await panel.getByRole("button", { name: "Diagnosticar" }).click();
  await expect(panel.getByRole("alert")).toHaveCount(2);
  await expect(panel.getByRole("alert").last()).toHaveText(
    "Não foi possível diagnosticar a conexão.",
  );
  expect(await panel.textContent()).not.toContain("secret-looking");
  // And an answer that breaks the contract is refused the same way.
  await plan(page, {
    connections: { "connection-a": { connectionId: "connection-a", steps: [] } },
  });
  await panel.getByRole("button", { name: "Verificar de novo" }).click();
  await expect(panel.getByText("Nada a corrigir").or(panel.getByText("Há avisos"))).toBeVisible();
  await panel.getByRole("button", { name: "Diagnosticar" }).click();
  await expect(panel.getByRole("alert")).toHaveText("Não foi possível diagnosticar a conexão.");
});

test("diagnostics: every stop of Tab shows a ring, and the status never depends on colour", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  await plan(page, { connections: { "connection-a": vpnOff("connection-a") } });
  await page.getByRole("button", { name: "Diagnóstico" }).click();
  const panel = diagnostics(page);
  await panel.getByRole("button", { name: "Diagnosticar" }).click();
  await expect(panel.getByText("Comece pela primeira etapa com falha")).toBeVisible();

  // Keyboard focus, as a person who tabs would have it (a script's focus after a click shows no ring).
  await panel.getByRole("button", { name: "Verificar de novo" }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  const stops: { name: string; ring: boolean; inView: boolean; inside: boolean }[] = [];
  for (let press = 0; press < 3; press++) {
    stops.push(
      await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        return {
          name: (el.getAttribute("aria-label") || el.textContent || el.tagName).trim(),
          ring: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2,
          inView: box.width > 0 && box.bottom > 0 && box.top < innerHeight,
          inside: Boolean(el.closest(".diagnostics")),
        };
      }),
    );
    await page.keyboard.press("Tab");
  }
  // The select is named by the connection it shows.
  expect(stops.map((stop) => stop.name)).toEqual(["Verificar de novo", "prod", "Diagnosticar"]);
  for (const stop of stops) {
    expect(stop.ring, `${stop.name} shows no focus ring`).toBe(true);
    expect(stop.inView, `${stop.name} is out of sight`).toBe(true);
    expect(stop.inside).toBe(true);
  }
  // Each result says OK, Aviso or Falha in words; the colour only repeats it.
  const labels = await panel.locator(".diagnostics__row .pill").allTextContents();
  expect(labels.length).toBeGreaterThanOrEqual(10);
  expect(new Set(labels.map((label) => label.trim()))).toEqual(
    new Set(["OK", "Aviso", "Falha", "Não executado"]),
  );
});

test("diagnostics: the text is readable in both themes, in the colours the browser paints", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  await plan(page, {
    environment: {
      platform: "windows",
      verdict: "fail",
      checks: [
        step("connections", "ok", "connections-loaded", "2"),
        step("kubectl", "warn", "kubectl-missing"),
        step("shells", "ok", "shells-found", "2"),
        step("proxy", "ok", "proxy-none"),
        step("plugin", "fail", "plugin-missing", "aws"),
      ],
    },
    connections: { "connection-a": vpnOff("connection-a") },
  });
  const preferences = page.getByRole("region", { name: "Preferências" });
  await page.getByRole("button", { name: "Diagnóstico" }).click();
  await diagnostics(page).getByRole("button", { name: "Diagnosticar" }).click();
  await expect(diagnostics(page).getByText("Comece pela primeira etapa")).toBeVisible();
  for (const choice of ["Claro", "Escuro"]) {
    await page.getByRole("button", { name: "Preferências" }).click();
    await preferences.getByRole("radio", { name: choice }).check();
    await page.keyboard.press("Escape");
    await page.getByRole("tab", { name: "Diagnóstico" }).click();
    for (const selector of [
      ".diagnostics h2",
      ".diagnostics .muted",
      ".diagnostics__row[data-status='ok'] .pill--ok",
      ".diagnostics__row[data-status='warn'] .pill--warn",
      ".diagnostics__row[data-status='fail'] .pill--error",
      ".diagnostics__row[data-status='skipped'] .pill--muted",
      ".diagnostics__row p",
      ".diagnostics__fix",
      ".diagnostics__verdict",
      ".diagnostics__limits li",
    ]) {
      const contrast = await drawnContrast(page, selector);
      expect(contrast, `${choice}: ${selector} is ${contrast.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
    await page.screenshot({
      path: `coverage/capturas/M11/m11-04-${choice === "Claro" ? "claro" : "escuro"}.png`,
    });
  }
});

test("diagnostics: in English, with the language of the page, and narrow without sideways scroll", async ({
  page,
}) => {
  await installFixture(page, "normal", {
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
      connections: {},
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Trust and connect" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await plan(page, { connections: { "connection-a": vpnOff("connection-a") } });
  await page.getByRole("button", { name: "Diagnostics" }).click();
  const panel = page.getByRole("region", { name: "Dependency and connectivity diagnostics" });
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(panel.getByText("There are warnings; see below what to do.")).toBeVisible();
  await panel.getByRole("button", { name: "Diagnose" }).click();
  await expect(
    panel.getByText("The way has a failure. Start with the first failed step: TCP connection."),
  ).toBeVisible();
  await expect(panel).toContainText("check that the VPN is connected");
  await expect(panel).toContainText("does not open tunnels or run commands on a bastion");
  expect(await panel.textContent()).not.toMatch(/Diagnosticar|Falha|Conexão/);

  await page.setViewportSize({ width: 560, height: 800 });
  const overflow = await page.evaluate(() => {
    const host = document.querySelector(".diagnostics") as HTMLElement;
    return host.scrollWidth - host.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(0);
});
