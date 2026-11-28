import { test, expect, type Page } from "@playwright/test";
import { catalogOf, createTranslate, type Language } from "../../src/lib/i18n";
import { installFixture, openSection, type FixtureWindow, type Scenario } from "./fixture";

// Helm releases in the catalog, read-only and by metadata only. The fixture
// plays the IPC with synthetic data; nothing here touches a real cluster. The release payload is
// never part of what the screen is given, so these journeys look for what is absent as much as for
// what is shown.

const SHOTS = "coverage/capturas/MEL-10";

const resourceMenu = (page: Page) =>
  page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });

async function connect(page: Page, trust = "Confiar e conectar") {
  await page.goto("/");
  await page.getByRole("button", { name: trust }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
}

async function useNamespace(page: Page, name: string) {
  const namespaces = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaces.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill(name);
  await page.getByRole("button", { name: `Usar namespace ${name}`, exact: true }).click();
}

async function openReleases(page: Page, scenario: Scenario = "normal") {
  await installFixture(page, scenario);
  await connect(page);
  await resourceMenu(page).getByRole("button", { name: "HelmReleases", exact: true }).click();
  await expect(page.getByRole("heading", { name: /^HelmReleases · / })).toBeVisible();
}

test("HelmReleases sit in their own menu group and list one row per release with its revision, status and age", async ({
  page,
}) => {
  await openReleases(page);
  const nav = page.getByRole("navigation", { name: "Recursos Kubernetes" });
  await expect(
    nav.getByRole("group", { name: "Helm", exact: true }).getByRole("button"),
  ).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "HelmReleases · Todos" })).toBeVisible();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(4);
  for (const header of [
    "Nome",
    "Namespace",
    "Contexto",
    "Status",
    "Revisão",
    "Revisões guardadas",
    "Atualizada",
  ])
    await expect(page.getByRole("columnheader", { name: header, exact: true })).toBeVisible();
  const row = (name: string) =>
    page
      .locator("tr.resource-table__row")
      .filter({ has: page.getByRole("cell", { name, exact: true }) });
  const expected: [string, string, string, string, string][] = [
    ["web", "team-a", "deployed", "3", "ok"],
    ["db", "team-a", "failed", "1", "error"],
    ["cache", "team-b", "pending-upgrade", "5", "warn"],
    ["old", "team-b", "superseded", "2", "muted"],
  ];
  for (const [name, namespace, status, revision, tone] of expected) {
    await expect(row(name).getByRole("cell", { name: namespace, exact: true })).toBeVisible();
    await expect(row(name).locator(`.pill--${tone}`)).toHaveText(status);
    await expect(row(name).getByRole("cell", { name: revision, exact: true })).toBeVisible();
  }
  await expect(
    page.getByRole("cell", { name: "Revisões guardadas: 3", exact: true }),
  ).toBeVisible();
  // Nothing of a release but what its labels say.
  await expect(page.locator("body")).not.toContainText("synthetic-private");
  await page.mouse.move(700, 700);
  await page.screenshot({ path: `${SHOTS}/helm-lista.png` });
});

test("the selected namespace filters the releases and Todos lists them all", async ({ page }) => {
  await installFixture(page);
  await connect(page);
  await useNamespace(page, "team-b");
  await resourceMenu(page).getByRole("button", { name: "HelmReleases", exact: true }).click();
  await expect(page.getByRole("heading", { name: "HelmReleases · team-b" })).toBeVisible();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(2);
  await expect(page.getByRole("cell", { name: "team-a", exact: true })).toHaveCount(0);
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter(
    (r) => r.command === "list_resources" && r.args.kind === "helmreleases",
  );
  expect(lists.length).toBeGreaterThan(0);
  expect(lists.every((r) => r.args.namespace === "team-b")).toBe(true);
});

test("a release opens a read-only detail with its history, no payload, no actions and no editor", async ({
  page,
}) => {
  await openReleases(page);
  await page.locator("tr.resource-table__row").filter({ hasText: "web" }).press("Enter");
  // The tab names the release, not the record.
  await expect(page.getByRole("heading", { level: 1, name: "web" })).toBeVisible();
  await expect(page.getByText("Escopo do cluster", { exact: true })).toHaveCount(0);
  await expect(
    page.getByText(/^Recurso de escopo de namespace, mas não é uma API do Kubernetes/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  const history = page.getByRole("table", { name: "Revisões da release" });
  await expect(history.locator("tbody tr")).toHaveCount(3);
  await expect(history.locator("tbody tr").first()).toContainText("3 (mais recente)");
  await expect(history.locator("tbody tr").first()).toContainText("deployed");
  await expect(history.locator("tbody tr").nth(1)).toContainText("superseded");
  await page.screenshot({ path: `${SHOTS}/helm-detalhe.png`, fullPage: true });

  // The sections are the overview and the YAML only: nothing here changes a release.
  const nav = page.locator("nav.rd-tabs");
  await expect(nav.getByRole("button")).toHaveCount(2);
  await expect(page.getByRole("button", { name: /^Eventos/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ações", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Carregar relações" })).toHaveCount(0);
  await openSection(page, "YAML");
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: PartialObjectMetadata");
  await expect(page.getByLabel("YAML do recurso")).not.toContainText("release:");
  await expect(page.getByText(/^Release do Helm, só leitura/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Editar YAML|Patch/ })).toHaveCount(0);
  await expect(
    page.locator("button", {
      hasText:
        /excluir|delete|instalar|install|atualizar release|upgrade|reverter|rollback|desinstalar|uninstall/i,
    }),
  ).toHaveCount(0);

  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "",
    version: "v1",
    resource: "helmreleases",
    namespace: "team-a",
    name: "sh.helm.release.v1.web.v3",
    uid: "uid-web-3",
  });
  // Reading releases never lists Secrets as such, and never writes or follows relations.
  expect(JSON.stringify(requests.map((r) => r.args))).not.toMatch(/"secrets"/);
  expect(
    requests.filter((r) =>
      /^(delete_|apply_|review_|patch_|create_|get_resource_relations|watch_)/.test(r.command),
    ),
  ).toEqual([]);
});

test("the live updates switch is off for releases, with the reason, and a release is never in a batch delete", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  const live = page.getByRole("checkbox", { name: "Atualização contínua" });
  await live.check();
  await resourceMenu(page).getByRole("button", { name: "HelmReleases", exact: true }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(4);
  await expect(live).toBeDisabled();
  await expect(live).not.toBeChecked();
  await expect(live).toHaveAttribute(
    "title",
    "Releases do Helm não têm atualização contínua; use Atualizar.",
  );
  await expect(
    page.getByRole("button", { name: /Excluir vários|Selecionar para excluir/i }),
  ).toHaveCount(0);
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  expect(
    requests.filter(
      (r) => r.command.startsWith("watch_") && JSON.stringify(r.args).includes("helmreleases"),
    ),
  ).toEqual([]);
  // Back to another kind, the switch is the user's again.
  await resourceMenu(page).getByRole("button", { name: /^Pods/ }).click();
  await expect(live).toBeEnabled();
});

for (const scenario of ["helm-empty", "helm-denied", "helm-absent"] as const) {
  test(`${scenario}: empty, no permission and unavailable are told apart`, async ({ page }) => {
    await openReleases(page, scenario);
    const alert = page.getByRole("alert");
    const nothing = page.getByText("Nenhum item nos contextos e no namespace selecionados.");
    if (scenario === "helm-empty") {
      await expect(nothing).toBeVisible();
      await expect(alert).toHaveCount(0);
    } else if (scenario === "helm-denied") {
      await expect(alert.first()).toContainText("Sem permissão para listar helmreleases");
      await expect(page.locator(".context-error--denied")).toHaveCount(1);
      await expect(page.locator(".context-error--failure")).toHaveCount(0);
      await expect(nothing).toHaveCount(0);
    } else {
      await expect(alert.first()).toContainText("HTTP 404");
      await expect(page.locator(".context-error--failure")).toHaveCount(1);
      await expect(page.locator(".context-error--denied")).toHaveCount(0);
      await expect(nothing).toHaveCount(0);
    }
    await page.screenshot({ path: `${SHOTS}/estado-${scenario}.png` });
    await resourceMenu(page).getByRole("button", { name: /^Pods/ }).click();
    await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  });
}

test("a history the cluster refuses is said, and the release stays readable", async ({ page }) => {
  await openReleases(page, "helm-history-denied");
  await page.locator("tr.resource-table__row").filter({ hasText: "web" }).press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByText(/^Não foi possível ler o histórico: Sem permissão/)).toBeVisible();
  await expect(page.getByRole("table", { name: "Revisões da release" })).toHaveCount(0);
  await openSection(page, "YAML");
  await expect(page.getByLabel("YAML do recurso")).toContainText("PartialObjectMetadata");
});

for (const language of ["en", "pt-BR"] as const satisfies readonly Language[]) {
  test(`releases read in ${language}: menu, columns, rows, detail and help, with nothing left in the other language`, async ({
    page,
  }) => {
    const t = createTranslate(language);
    const keys = Object.keys(catalogOf("pt-BR"));
    await installFixture(page, "normal", {
      preferences: {
        language,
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
    } as never);
    await connect(page, t("app.trustConnect"));
    const english = language === "en";
    const menu = page
      .locator("section.menu")
      .filter({ has: page.getByRole("heading", { name: t("menu.resource"), exact: true }) });
    await menu.getByRole("button", { name: "HelmReleases", exact: true }).click();
    for (const header of english
      ? ["Name", "Namespace", "Status", "Revision", "Stored revisions", "Updated"]
      : ["Nome", "Namespace", "Status", "Revisão", "Revisões guardadas", "Atualizada"])
      await expect(page.getByRole("columnheader", { name: header, exact: true })).toBeVisible();
    await expect(
      page.getByRole("cell", {
        name: english ? "Stored revisions: 3" : "Revisões guardadas: 3",
        exact: true,
      }),
    ).toBeVisible();
    await page.locator("tr.resource-table__row").filter({ hasText: "web" }).press("Enter");
    await page.getByRole("button", { name: t("rd.loadDetails") }).click();
    await expect(page.getByRole("table", { name: t("rd.revisionsLabel") })).toBeVisible();
    const text = await page.evaluate(() => document.body.innerText);
    for (const key of keys) expect(text.includes(key), `key ${key} shown as text`).toBe(false);
    expect(text.replace(/\{[a-zA-Z0-9]+\}/g, "@@")).not.toContain("@@");
    if (english) {
      const lines = text
        .split("\n")
        .filter((line) =>
          /[áàâãéêíóôõúç]|\b(não|nenhum|nenhuma|para|sem|uma|dos|das|este|esta|erro|declarad[oa]s?|padrão)\b/i.test(
            line,
          ),
        );
      expect(
        lines.filter((line) => !line.includes("Português")),
        "Portuguese on the English screen",
      ).toEqual([]);
    }
    await page.screenshot({ path: `${SHOTS}/idioma-${language}.png`, fullPage: true });
  });
}
