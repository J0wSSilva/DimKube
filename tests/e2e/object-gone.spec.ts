import { expect, test, type Page } from "@playwright/test";
import { installFixture, openSection, type FixtureWindow } from "./fixture";

// An object that is open in a detail tab and leaves the cluster stays open with its
// last content and a notice in words (with the time it was noticed); its write controls are off with
// the reason; another object under the same name is said to be another object. IPC is the synthetic
// fixture (the stream answers what the test pushes); no cluster and no real object is involved.

const SHOTS = "coverage/capturas/MEL-15";
const NOT_FOUND = "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).";
const REPLACED =
  "O recurso foi recriado ou a resposta não corresponde ao destino desta aba. Abra o recurso novamente pela listagem.";
const WRITES = [
  "apply_edit",
  "apply_patch",
  "create_resource",
  "delete_resource",
  "delete_batch_start",
  "scale_workload",
  "restart_workload",
  "create_job_from_cronjob",
  "rollback_deployment",
  "terminal_open_container",
  "terminal_open_workload",
  "terminal_open_scoped",
  "port_forward_open",
  "port_forward_reconnect",
  "port_forward_probe",
];

const base = () => ({ attempt: 0, message: null, phaseSince: Date.now(), closed: false });
const livePod = (status: string, uid = "connection-a-uid") => ({
  reference: {
    connectionId: "connection-a",
    group: "",
    version: "v1",
    resource: "pods",
    namespace: "fixture-team",
    name: "pod-from-a",
    uid,
  },
  uid,
  name: "pod-from-a",
  namespace: "fixture-team",
  status,
  detail: null,
  ready: "1/1",
  restarts: 0,
  ageSeconds: 30,
});

async function push(page: Page, poll: Record<string, unknown>, consumer: string) {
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
const live = (seq: number, data: unknown) => ({
  ...base(),
  seq,
  phase: "live",
  lastSync: Date.now(),
  data,
});
const writesSent = (page: Page) =>
  page.evaluate(
    (names) =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .filter((request) => names.includes(request.command))
        .map((request) => request.command),
    WRITES,
  );

/** Opens the Pod's tab with continuous updates on, loaded, and returns the stream of the tab. */
async function openLive(page: Page, language: "pt-BR" | "en" = "pt-BR") {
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
  await page
    .getByRole("checkbox", {
      name: language === "en" ? "Live updates" : "Atualização contínua",
    })
    .check();
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("heading", { name: "pod-from-a" })).toBeVisible();
  const starts = () =>
    page.evaluate(() => (window as unknown as { __watchStarts: string[] }).__watchStarts);
  await expect.poll(async () => (await starts()).some((c) => c.startsWith("detail:"))).toBe(true);
  const consumer = (await starts()).find((c) => c.startsWith("detail:"))!;
  await push(page, live(1, { kind: "snapshot", rows: [livePod("Running")] }), consumer);
  await expect(page.locator("dd", { hasText: "Running" })).toBeVisible();
  await page
    .getByRole("button", {
      name: language === "en" ? "Load details and events" : "Carregar detalhes e eventos",
    })
    .click();
  return consumer;
}
const gone = (page: Page) => page.locator("[data-object-gone]");

test("the object is removed while open: the tab stays, says when, keeps the YAML, and the writes are off with the reason", async ({
  page,
}) => {
  const consumer = await openLive(page);
  await openSection(page, "YAML");
  const yaml = page.getByLabel("YAML do recurso");
  await expect(yaml).toBeVisible();
  const before = await yaml.textContent();
  await expect(page.getByRole("button", { name: "Editar YAML" })).not.toHaveAttribute(
    "aria-disabled",
    /.*/,
  );

  await push(
    page,
    live(2, { kind: "delta", upserts: [], removed: ["connection-a-uid"] }),
    consumer,
  );
  const notice = gone(page);
  await expect(notice).toHaveAttribute("data-object-gone", "removed");
  await expect(notice).toHaveAttribute("role", "alert");
  await expect(notice).toContainText("Este objeto foi removido do cluster (UID connection-a-uid)");
  await expect(notice).toContainText(/A remoção foi notada às \d{2}:\d{2}:\d{2}/);
  await expect(notice).toContainText("as ações de escrita estão desligadas");
  // The tab is still open on the same object, with what it had.
  await expect(page.getByRole("heading", { name: "pod-from-a" })).toBeVisible();
  await expect(yaml).toHaveText(before!);
  await openSection(page, "Visão geral");
  await expect(page.locator("dd", { hasText: "Running" })).toBeVisible();
  await openSection(page, "YAML");

  // The openers of the editors are off, in the same words as the controls of Actions.
  const reason = /^Bloqueado: o objeto pod-from-a foi removido do cluster\./;
  for (const name of ["Editar YAML", "Patch parcial"]) {
    const control = page.getByRole("button", { name });
    await expect(control).toHaveAttribute("aria-disabled", "true");
    await expect(control).not.toHaveAttribute("disabled", /.*/);
    const note = page.locator(`[id="${(await control.getAttribute("aria-describedby"))!}"]`);
    await expect(note).toBeVisible();
    await expect(note).toHaveText(reason);
    await control.click({ force: true });
  }
  await expect(page.getByLabel("YAML", { exact: true })).toHaveCount(0);
  await page.mouse.move(700, 600);
  await page.screenshot({ path: `${SHOTS}/mel-15-removido-yaml.png`, fullPage: true });

  await openSection(page, "Ações");
  const remove = page.getByRole("region", { name: "Excluir recurso" });
  const open = remove.getByRole("button", { name: "Excluir…" });
  await expect(open).toHaveAttribute("aria-disabled", "true");
  await expect(remove.locator(".write-block")).toHaveText(reason);
  await expect(remove.locator(".write-block")).toBeVisible();
  // By keyboard it is reachable, says why, and does nothing.
  await open.focus();
  await expect(open).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await open.click({ force: true });
  await expect(remove.getByRole("group", { name: "Confirmar exclusão" })).toHaveCount(0);
  for (const name of [/^Abrir port-forward/, /^Abrir terminal/]) {
    for (const control of await page.getByRole("button", { name }).all()) {
      await expect(control).toHaveAttribute("aria-disabled", "true");
    }
  }
  expect(await writesSent(page)).toEqual([]);
  await page.mouse.move(700, 600);
  await page.screenshot({ path: `${SHOTS}/mel-15-removido-acoes.png`, fullPage: true });

  // The person closes it, when they decide to.
  await page.getByRole("button", { name: /Fechar detalhes/ }).click();
  await expect(page.getByRole("heading", { name: "pod-from-a" })).toHaveCount(0);
});

test("the name is taken by another object: the tab says it is another one and applies nothing to it", async ({
  page,
}) => {
  const consumer = await openLive(page);
  await openSection(page, "YAML");
  const yaml = page.getByLabel("YAML do recurso");
  const before = await yaml.textContent();
  await push(
    page,
    live(2, { kind: "delta", upserts: [], removed: ["connection-a-uid"] }),
    consumer,
  );
  await expect(gone(page)).toHaveAttribute("data-object-gone", "removed");
  await push(
    page,
    live(3, { kind: "delta", upserts: [livePod("Failed", "recreated-uid")], removed: [] }),
    consumer,
  );
  const notice = gone(page);
  await expect(notice).toHaveAttribute("data-object-gone", "replaced");
  await expect(notice).toContainText("é outro objeto, não este");
  await expect(notice).toContainText("UID antigo (connection-a-uid)");
  await expect(notice).toContainText(/notado às \d{2}:\d{2}:\d{2}/);
  await expect(page.locator("dd", { hasText: "Failed" })).toHaveCount(0);
  await openSection(page, "Visão geral");
  await expect(page.locator("dd", { hasText: "Running" })).toBeVisible();
  await openSection(page, "YAML");
  await expect(yaml).toHaveText(before!);
  const control = page.getByRole("button", { name: "Patch parcial" });
  await expect(control).toHaveAttribute("aria-disabled", "true");
  const note = page.locator(`[id="${(await control.getAttribute("aria-describedby"))!}"]`);
  await expect(note).toHaveText(
    /^Bloqueado: pod-from-a agora é outro objeto \(outro UID\) e esta aba/,
  );
  expect(await writesSent(page)).toEqual([]);
  await page.mouse.move(700, 600);
  await page.screenshot({ path: `${SHOTS}/mel-15-outro-objeto.png`, fullPage: true });
});

test("reloading finds the object gone: the YAML stays, the notice says it was found on reloading, and it clears when the same object answers", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await openSection(page, "YAML");
  const yaml = page.getByLabel("YAML do recurso");
  const before = await yaml.textContent();
  expect(before).toContain("kind: Pod");

  await page.evaluate((text) => {
    (window as unknown as { __detailRefusal?: string }).__detailRefusal = text;
  }, NOT_FOUND);
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  const notice = gone(page);
  await expect(notice).toHaveAttribute("data-object-gone", "removed");
  await expect(notice).toContainText(/Ao recarregar às \d{2}:\d{2}:\d{2}, o cluster respondeu/);
  await expect(page.getByText(/HTTP 404/)).toHaveCount(0);
  await expect(yaml).toHaveText(before!);
  await expect(page.getByRole("button", { name: "Editar YAML" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.mouse.move(700, 600);
  await page.screenshot({ path: `${SHOTS}/mel-15-removido-ao-recarregar.png`, fullPage: true });

  // Another object answers under the name: another object, and the old content stays.
  await page.evaluate((text) => {
    (window as unknown as { __detailRefusal?: string }).__detailRefusal = text;
  }, REPLACED);
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(notice).toHaveAttribute("data-object-gone", "replaced");
  await expect(notice).toContainText("é outro objeto");
  await expect(yaml).toHaveText(before!);

  // The same object answering again clears the notice and the writes are free.
  await page.evaluate(() => {
    (window as unknown as { __detailRefusal?: string }).__detailRefusal = "";
  });
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Editar YAML" })).not.toHaveAttribute(
    "aria-disabled",
    /.*/,
  );
  expect(await writesSent(page)).toEqual([]);
});

test("a failure that says nothing about the object (403) is an error, not a removal", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await page.locator("tr.resource-table__row").first().press("Enter");
  await page.evaluate(() => {
    (window as unknown as { __detailRefusal?: string }).__detailRefusal =
      "Acesso negado pelo cluster (HTTP 403).";
  });
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByRole("alert")).toContainText("HTTP 403");
  await expect(gone(page)).toHaveCount(0);
  await openSection(page, "Ações");
  await expect(
    page.getByRole("region", { name: "Excluir recurso" }).getByRole("button", { name: "Excluir…" }),
  ).not.toHaveAttribute("aria-disabled", /.*/);
});

test("in English the notice, the time and the reason are in English", async ({ page }) => {
  const consumer = await openLive(page, "en");
  await push(
    page,
    live(2, { kind: "delta", upserts: [], removed: ["connection-a-uid"] }),
    consumer,
  );
  const notice = gone(page);
  await expect(notice).toHaveAttribute("data-object-gone", "removed");
  await expect(notice).toContainText("This object was removed from the cluster");
  await expect(notice).toContainText(/noticed at \d{1,2}:\d{2}:\d{2}/);
  await openSection(page, "Actions");
  const remove = page.getByRole("region", { name: "Delete resource" });
  const open = remove.getByRole("button", { name: "Delete…" });
  await expect(open).toHaveAttribute("aria-disabled", "true");
  await expect(remove.locator(".write-block")).toHaveText(
    /^Blocked: the object pod-from-a was removed from the cluster\./,
  );
  await page.mouse.move(700, 600);
  await page.screenshot({ path: `${SHOTS}/mel-15-removed-english.png`, fullPage: true });
});
