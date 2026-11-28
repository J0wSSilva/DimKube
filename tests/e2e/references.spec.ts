import { expect, test, type Page } from "@playwright/test";
import { createTranslate } from "../../src/lib/i18n";
import { installFixture, type FixtureWindow } from "./fixture";

// The detail of a Pod lists the names its spec declares (ServiceAccount,
// ConfigMaps, PVCs) and opens the ones that exist in a tab of their own; a Secret appears only by
// name, with no action. IPC is the synthetic fixture; no cluster, token or Secret is involved.

const SHOTS = "coverage/capturas/MEL-17";

async function openPodWithReferences(page: Page, language: "pt-BR" | "en" = "pt-BR") {
  const t = createTranslate(language);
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
  await page.addInitScript(() => {
    (window as unknown as { __relationReferences: boolean }).__relationReferences = true;
  });
  await page.goto("/");
  await page.getByRole("button", { name: t("app.trustConnect"), exact: true }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("heading", { name: "pod-from-a" })).toBeVisible();
  await page.getByRole("button", { name: t("rd.loadRelations"), exact: true }).click();
  const group = page.getByRole("group", { name: t("rd.relReferences"), exact: true });
  await expect(group).toBeVisible();
  return { t, group };
}

const sent = (page: Page) =>
  page.evaluate(() => (window as unknown as FixtureWindow).__fixtureRequests);

test("references list what the spec names, with a state each, and only existing objects can be opened", async ({
  page,
}) => {
  const { group } = await openPodWithReferences(page);
  const rows = group.locator("tbody tr");
  await expect(rows).toHaveCount(6);
  const row = (name: string) => rows.filter({ hasText: name });
  await expect(row("web-sa")).toContainText("ServiceAccount");
  await expect(row("web-sa")).toContainText("Encontrado");
  await expect(row("web-sa")).toContainText("spec.serviceAccountName");
  await expect(row("web-config")).toContainText("ConfigMap");
  await expect(row("web-config")).toContainText("spec.volumes");
  await expect(row("web-data")).toContainText("PersistentVolumeClaim");
  await expect(row("web-data")).toContainText("Não encontrado");
  await expect(row("locked-config")).toContainText("Sem permissão");
  await expect(row("locked-config")).toContainText("spec.containers.envFrom");
  // A Secret is only a name written in the spec: not queried, nothing to open.
  for (const secret of ["registry-pull", "web-tls"]) {
    await expect(row(secret)).toContainText("Secret");
    await expect(row(secret)).toContainText("Não consultado");
    await expect(row(secret).getByRole("button")).toHaveCount(0);
  }
  // Missing and denied ones have nothing to open either: only the two found objects have an action.
  await expect(group.getByRole("button")).toHaveCount(2);
  await expect(group.getByRole("button", { name: "Abrir ConfigMap web-config" })).toBeVisible();
  await expect(group.getByRole("button", { name: "Abrir ServiceAccount web-sa" })).toBeVisible();
  await group.evaluate((element) => element.scrollIntoView());
  await page.mouse.move(700, 600);
  await page.screenshot({ path: `${SHOTS}/mel-17-1-referencias.png` });
  // The request names only the object of the tab: no Secret, no other object.
  const requests = await sent(page);
  const relations = requests.filter((request) => request.command === "get_resource_relations");
  expect(relations).toHaveLength(1);
  expect(JSON.stringify(requests)).not.toMatch(/"resource":"secrets"/);
});

test("a found reference opens in its own tab by the keyboard, and the Secret never does", async ({
  page,
}) => {
  const { group } = await openPodWithReferences(page);
  const open = group.getByRole("button", { name: "Abrir ConfigMap web-config" });
  await open.focus();
  await expect(open).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "web-config", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: /configmaps\/web-config/ })).toBeVisible();
  await expect(page.getByText("v1 / configmaps")).toBeVisible();
  await page.mouse.move(700, 600);
  await page.screenshot({ path: `${SHOTS}/mel-17-2-abrir-configmap.png` });
  // Opening a row only shows what is already known: no detail was read and no Secret was asked for.
  const requests = await sent(page);
  expect(requests.map((request) => request.command)).not.toContain("get_resource_detail");
  expect(JSON.stringify(requests)).not.toMatch(/secrets/);
  // Back to the Pod: the references are still there, and the Secret rows still have no action.
  await page.getByRole("tab", { name: /pods\/pod-from-a/ }).click();
  const again = page.getByRole("group", { name: "Referências (nomes que o spec do Pod declara)" });
  await expect(again.getByRole("button")).toHaveCount(2);
});

test("references read in English, with nothing of Portuguese and no unfilled slot", async ({
  page,
}) => {
  const { t, group } = await openPodWithReferences(page, "en");
  await expect(group.getByRole("button")).toHaveCount(2);
  await expect(group.getByRole("button", { name: "Open ConfigMap web-config" })).toBeVisible();
  const text = await group.innerText();
  expect(text).toContain("Not queried");
  expect(text).toContain("Not found");
  expect(text).toContain("No permission");
  expect(text).not.toMatch(/[áàâãéêíóôõúç]|não|encontrad|consultad/i);
  expect(text).not.toMatch(/\{[a-zA-Z]+\}/);
  expect(t("rd.relReferences")).toBe("References (names the Pod spec declares)");
  await group.evaluate((element) => element.scrollIntoView());
  await page.mouse.move(700, 600);
  await page.screenshot({ path: `${SHOTS}/mel-17-3-references-en.png` });
});

test("the references table stays inside a narrow window", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 600 });
  const { group } = await openPodWithReferences(page);
  await group.evaluate((element) => element.scrollIntoView());
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(group.getByRole("button", { name: "Abrir ServiceAccount web-sa" })).toBeVisible();
});

test("relations without a Pod spec keep their sections and add no references", async ({ page }) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await page.getByRole("button", { name: "Carregar relações" }).click();
  await expect(page.getByRole("group", { name: /Proprietários/ })).toBeVisible();
  await expect(page.getByRole("group", { name: /Referências/ })).toHaveCount(0);
});
