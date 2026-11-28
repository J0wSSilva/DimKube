import { test, expect, type Page } from "@playwright/test";
import { createTranslate } from "../../src/lib/i18n";
import { installFixture, openSection, type FixtureWindow } from "./fixture";

// CertificateSigningRequests (certificates.k8s.io/v1, cluster scope), read-only. The
// per-kind journeys (menu, list, detail, the three failure states and both languages) live in
// cluster-classes.spec.ts, which CSRs share; this file reads the states a request can be in side
// by side and checks that nothing here decides, signs or leaks a request. The fixture plays the
// IPC with synthetic data; nothing here touches a real cluster.

const SHOTS = "coverage/capturas/MEL-08";

const resourceMenu = (page: Page) =>
  page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });

async function openCsrs(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await resourceMenu(page).getByRole("button", { name: "CSRs", exact: true }).click();
  await expect(page.getByRole("heading", { name: "CSRs · Cluster" })).toBeVisible();
}

test("CSRs show every decision as text with its own tone, and a row opens a read-only detail", async ({
  page,
}) => {
  await installFixture(page, "csr-states");
  await openCsrs(page);
  await expect(page.locator("tr.resource-table__row")).toHaveCount(5);
  await expect(page.getByRole("columnheader", { name: "Namespace", exact: true })).toHaveCount(0);
  const states: [string, string, string][] = [
    ["ops-pending", "Pending", "warn"],
    ["dev-approved", "Approved", "ok"],
    ["jane", "Approved,Issued", "ok"],
    ["intruder", "Denied", "error"],
    ["broken-signer", "Failed", "error"],
  ];
  for (const [name, state, tone] of states) {
    const row = page.locator("tr.resource-table__row").filter({ hasText: name });
    await expect(row.locator(`.pill--${tone}`)).toHaveText(state);
  }
  // Absent fields are told apart from a value, and what was never listed is not on the screen.
  await expect(
    page.getByRole("cell", {
      name: "Signatário: example.com/custom; usuário: —; grupos: 0; usos: nenhum; validade pedida: não informada",
    }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText("synthetic-private");
  await page.mouse.move(700, 700);
  await page.screenshot({ path: `${SHOTS}/csrs-lista.png` });

  await page.locator("tr.resource-table__row").filter({ hasText: "jane" }).press("Enter");
  await expect(page.getByText("Escopo do cluster", { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("synthetic-private");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  // Only the explicit detail brings the request and the certificate, in the YAML.
  await openSection(page, "YAML");
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: CertificateSigningRequest");
  await expect(page.getByLabel("YAML do recurso")).toContainText("synthetic-private-csr-request");
  await page.screenshot({ path: `${SHOTS}/csrs-detalhe.png`, fullPage: true });

  // No button decides a request: the detail only reads, edits and deletes like any kind.
  await expect(
    page.locator("button", { hasText: /aprovar|approve|negar|deny|assinar|sign|revogar/i }),
  ).toHaveCount(0);

  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests,
  );
  const lists = requests.filter((r) => r.command === "list_resources");
  expect(lists.filter((r) => r.args.kind === "certificatesigningrequests").length).toBeGreaterThan(
    0,
  );
  expect(
    lists
      .filter((r) => r.args.kind === "certificatesigningrequests")
      .every((r) => r.args.namespace === null),
  ).toBe(true);
  expect(
    lists
      .map((r) => r.args.kind as string)
      .filter((kind) => kind !== "certificatesigningrequests" && kind !== "pods"),
  ).toEqual(["namespaces"].filter((kind) => lists.some((r) => r.args.kind === kind)));
  const details = requests.filter((r) => r.command === "get_resource_detail");
  expect(details).toHaveLength(1);
  expect(details[0].args.reference).toMatchObject({
    group: "certificates.k8s.io",
    version: "v1",
    resource: "certificatesigningrequests",
    namespace: null,
    name: "jane",
  });
  // Nothing was written: no command of the session changes, creates, applies or deletes anything.
  const written = [...new Set(requests.map((r) => r.command))].filter((command) =>
    /apply|delete|create|update|edit|scale|restart|approve|deny|sign/i.test(command),
  );
  expect(written).toEqual([]);
});

test("CSRs in English keep the state words and read every fixed phrase in English", async ({
  page,
}) => {
  await installFixture(page, "csr-states", {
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
  } as never);
  await page.goto("/");
  await page.getByRole("button", { name: "Trust and connect" }).click();
  await page
    .locator("section.menu")
    .filter({
      has: page.getByRole("heading", { name: createTranslate("en")("menu.resource"), exact: true }),
    })
    .getByRole("button", { name: "CSRs", exact: true })
    .click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(5);
  await expect(
    page.getByRole("columnheader", { name: "Request state", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", {
      name: "Signer: example.com/custom; user: —; groups: 0; usages: none; requested validity: not given",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", {
      name: "Signer: kubernetes.io/kubelet-serving; user: system:node:worker-1; groups: 2; usages: digital signature, server auth; requested validity: not given",
    }),
  ).toBeVisible();
  await page.mouse.move(700, 700);
  await page.screenshot({ path: `${SHOTS}/csrs-lista-en.png` });
});
