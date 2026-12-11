import { expect, test, type Locator, type Page } from "@playwright/test";
import { installFixture, openSection, type FixtureWindow } from "./fixture";

// The write controls of the screen are off, with the reason in words, while the context is
// protected and locked or read-only, and on again when it is unlocked. IPC is the synthetic fixture
// (its guard is a test-side stand-in; the real one is the Rust code, proven by its own tests): the
// point here is what the person sees and that a blocked control sends nothing. No cluster is used.

const PROD = JSON.stringify(["fixture-a/config", "prod"]);
const SHOTS = "coverage/capturas/MEL-14";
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

const requests = (page: Page, command: string) =>
  page.evaluate(
    (name) =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .filter((request) => request.command === name)
        .map((request) => request.args),
    command,
  );
const writesSent = async (page: Page) => {
  const sent = await page.evaluate(
    (names) =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .filter((request) => names.includes(request.command))
        .map((request) => request.command),
    WRITES,
  );
  return sent;
};

async function connect(page: Page, mode: "protected" | "readonly" | null, language = "pt-BR") {
  const backend = await installFixture(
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
  if (mode) {
    backend.state.preferences.protection[PROD] = mode;
    backend.guard.ids = { [PROD]: "connection-a" };
  }
  await page.goto("/");
  await page
    .getByRole("button", { name: language === "en" ? "Trust and connect" : "Confiar e conectar" })
    .click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  return backend;
}

const resourceMenu = (page: Page) =>
  page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: /^(Recurso|Resource)$/ }) });

async function openKind(page: Page, kind: RegExp) {
  await resourceMenu(page).getByRole("button", { name: kind }).click();
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
}

/** Off, still reachable by keyboard, with the reason in words as its description. */
async function expectBlocked(control: Locator, words: RegExp) {
  await expect(control).toHaveAttribute("aria-disabled", "true");
  await expect(control).not.toHaveAttribute("disabled", /.*/);
  const described = (await control.getAttribute("aria-describedby")) ?? "";
  expect(described.length).toBeGreaterThan(0);
  const reason = control.page().locator(`[id="${described.split(" ")[0]}"]`);
  await expect(reason).toBeVisible();
  await expect(reason).toHaveText(words);
  await control.focus();
  await expect(control).toBeFocused();
}
const expectFree = (control: Locator) => expect(control).not.toHaveAttribute("aria-disabled", /.*/);

async function protection(page: Page) {
  const section = page.locator("details.connection-protection");
  if ((await section.getAttribute("open")) === null) await section.locator("summary").click();
  return section;
}

const LOCKED_WORDS =
  /^Bloqueado: o contexto prod está protegido\..*Proteção de contextos.*barra lateral\.$/;
const READONLY_WORDS = /^Bloqueado: o contexto prod está em somente leitura\./;

test("a locked context: a Pod's delete, shell and port-forward are off with the reason, and unlocking turns them on at once", async ({
  page,
}) => {
  await connect(page, "protected");
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();

  const shell = page.getByRole("region", { name: "Terminal no container" });
  const forward = page.getByRole("region", { name: "Port-forward" });
  const remove = page.getByRole("region", { name: "Excluir recurso" });
  const deleteOpen = remove.getByRole("button", { name: "Excluir…" });
  const quick = shell.getByRole("group", { name: "Atalhos por container" });

  await expectBlocked(deleteOpen, LOCKED_WORDS);
  await expectBlocked(quick.getByRole("button", { name: "Abrir terminal em app" }), LOCKED_WORDS);
  await expectBlocked(
    shell.getByRole("button", { name: "Abrir terminal no container" }),
    LOCKED_WORDS,
  );
  await expectBlocked(forward.getByRole("button", { name: "Abrir port-forward" }), LOCKED_WORDS);
  // Reading stays on: checking the target of a port-forward is not a write.
  await expectFree(forward.getByRole("button", { name: "Verificar portas e destino" }));
  await page.screenshot({ path: `${SHOTS}/mel-14-bloqueado-acoes-do-pod.png`, fullPage: true });

  // Click and keyboard do nothing, and nothing leaves for a cluster.
  await deleteOpen.click({ force: true });
  await deleteOpen.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await quick.getByRole("button", { name: "Abrir terminal em app" }).click({ force: true });
  await forward.getByLabel("Porta no Pod").fill("8080");
  await page.keyboard.press("Enter");
  await expect(remove.getByRole("group", { name: "Confirmar exclusão" })).toHaveCount(0);
  await expect(shell.getByRole("status")).toHaveCount(0);
  expect(await writesSent(page)).toEqual([]);

  // Unlock in the sidebar: the controls are free at once, the reason is gone.
  const section = await protection(page);
  await section.getByRole("button", { name: "Desbloquear prod" }).click();
  await expect(section.getByRole("status")).toHaveText(/^Desbloqueado por mais/);
  await expectFree(deleteOpen);
  await expectFree(quick.getByRole("button", { name: "Abrir terminal em app" }));
  await expectFree(forward.getByRole("button", { name: "Abrir port-forward" }));
  await expect(page.locator("main .write-block")).toHaveCount(0);
  await deleteOpen.click();
  await expect(remove.getByRole("group", { name: "Confirmar exclusão" })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/mel-14-desbloqueado-acoes-do-pod.png`, fullPage: true });

  // Locking again blocks the control again, even with the confirmation open: it sends nothing.
  await remove.getByLabel("Confirmar nome do recurso").fill("pod-from-a");
  await section.getByRole("button", { name: "Bloquear prod de novo" }).click();
  const send = remove.getByRole("button", { name: "Excluir no cluster" });
  await expectBlocked(send, LOCKED_WORDS);
  await send.click({ force: true });
  expect(await writesSent(page)).toEqual([]);
});

test("a read-only context never offers an unlock; scale, restart and rollback are off with the reason", async ({
  page,
}) => {
  await connect(page, "readonly");
  await openKind(page, /^Deployments/);
  const workload = page.getByRole("region", { name: "Operações do workload" });
  // Reading the state and the history is free.
  await workload.getByRole("button", { name: "Carregar estado para operar" }).click();
  await workload.getByLabel("Novo número de réplicas").fill("4");
  const scale = workload.getByRole("button", { name: "Escalar…" });
  const restart = workload.getByRole("button", { name: "Reiniciar…" });
  await expectBlocked(scale, READONLY_WORDS);
  await expectBlocked(restart, READONLY_WORDS);
  await scale.click({ force: true });
  await restart.click({ force: true });
  await expect(workload.getByRole("group", { name: "Confirmar operação" })).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/mel-14-somente-leitura-workload.png`, fullPage: true });

  const section = await protection(page);
  await expect(section.getByRole("button", { name: /^Desbloquear/ })).toHaveCount(0);
  await expectBlocked(page.getByRole("button", { name: "Excluir…" }), READONLY_WORDS);
  expect(await writesSent(page)).toEqual([]);
});

test("the sidebar shell shortcut and the batch delete are off while locked, and on when unlocked", async ({
  page,
}) => {
  await connect(page, "protected");
  const shortcut = page
    .getByRole("region", { name: "Atalhos de terminal" })
    .getByRole("button", { name: "Terminal em prod" });
  await expectBlocked(shortcut, LOCKED_WORDS);
  await shortcut.click({ force: true });
  await expect(page.getByRole("region", { name: "Terminal", exact: true })).toHaveCount(0);

  const batch = page.getByRole("button", { name: "Excluir em lote…" });
  await expectBlocked(batch, LOCKED_WORDS);
  await batch.click({ force: true });
  await expect(page.getByRole("region", { name: "Exclusão em lote" })).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/mel-14-bloqueado-atalho-e-lote.png` });
  expect(await writesSent(page)).toEqual([]);

  // Unlocked, the shortcut works and the shell is asked for.
  const section = await protection(page);
  await section.getByRole("button", { name: "Desbloquear prod" }).click();
  await expectFree(shortcut);
  await expectFree(batch);
  await batch.click();
  await expect(page.getByRole("region", { name: "Exclusão em lote" })).toBeVisible();
  await page.getByRole("button", { name: "Cancelar" }).click();
  await shortcut.click();
  await expect
    .poll(async () => (await requests(page, "terminal_open_scoped")).length)
    .toBeGreaterThan(0);
});

test("the new resource tab names the blocked context, and the note goes away when it is unlocked", async ({
  page,
}) => {
  await connect(page, "protected");
  await page.getByRole("button", { name: "Novo recurso" }).click();
  const creation = page.getByRole("region", { name: "Novo recurso" });
  await expect(creation.getByRole("note")).toHaveText(LOCKED_WORDS);
  await expect(creation.getByLabel("Contexto do novo recurso").locator("option")).toHaveText([
    "prod (bloqueado)",
  ]);
  // A valid text reaches the write steps, and every one of them is off.
  await creation
    .getByLabel("YAML do novo recurso")
    .fill(
      [
        "apiVersion: v1",
        "kind: ConfigMap",
        "metadata:",
        "  name: exemplo",
        "  namespace: fixture-team",
        "data:",
        "  chave: valor",
        "",
      ].join("\n"),
    );
  const flow = creation.getByRole("region", { name: "Criação no cluster" });
  const validate = flow.getByRole("button", { name: "Validar no servidor (dry-run)" });
  await expectBlocked(validate, LOCKED_WORDS);
  await validate.click({ force: true });
  await page.screenshot({ path: `${SHOTS}/mel-14-bloqueado-novo-recurso.png`, fullPage: true });
  expect(await writesSent(page)).toEqual([]);

  const section = await protection(page);
  await section.getByRole("button", { name: "Desbloquear prod" }).click();
  await expectFree(validate);
  await expect(creation.locator(".write-block")).toHaveCount(0);
  await expect(creation.getByLabel("Contexto do novo recurso").locator("option")).toHaveText([
    "prod",
  ]);
});

test("a context that is not marked has no block anywhere", async ({ page }) => {
  await connect(page, null);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  await expect(page.getByRole("button", { name: "Excluir…" })).not.toHaveAttribute(
    "aria-disabled",
    /.*/,
  );
  await expect(page.locator(".write-block")).toHaveCount(0);
});

test("the reason reads in English", async ({ page }) => {
  await connect(page, "protected", "en");
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Actions");
  const reason = page.getByRole("region", { name: "Delete resource" }).getByRole("note").first();
  await expect(reason).toHaveText(
    "Blocked: the context prod is protected. To change the cluster or open a terminal or port-forward in it, unlock it under “Context protection” in the sidebar.",
  );
});

const M15_08 = "coverage/capturas/M15-08";

test("a terminal opened while unlocked stays open when the lock comes back, and the screen says so", async ({
  page,
}) => {
  // The backend refuses new terminals, but one that was already open keeps
  // running, so the screen names it instead of letting the lock look like it closed everything.
  await connect(page, "protected");
  const section = await protection(page);
  await section.getByRole("button", { name: "Desbloquear prod" }).click();
  await page
    .getByRole("region", { name: "Atalhos de terminal" })
    .getByRole("button", { name: "Terminal em prod" })
    .click();
  const terminal = page.getByRole("region", { name: "Terminal de prod" });
  await expect(terminal.getByRole("status")).toContainText("Terminal em execução");
  await expect(page.locator('[data-write-block="open-session"]')).toHaveCount(0);

  const closedBefore = (await requests(page, "terminal_close")).length;
  await section.getByRole("button", { name: "Bloquear prod de novo" }).click();
  const note = page.locator('[data-write-block="open-session"]');
  await expect(note).toBeVisible();
  await expect(note).toHaveAttribute("role", "note");
  await expect(note).toContainText("O contexto prod voltou a ser bloqueado");
  await expect(note).toContainText("continua aberto");
  await expect(terminal.getByRole("status")).toContainText("Terminal em execução");
  expect((await requests(page, "terminal_close")).length).toBe(closedBefore);
  await expect(section.getByText(/O que a trava não alcança/)).toContainText("RBAC do cluster");
  await page.screenshot({
    path: `${M15_08}/m15-08-terminal-aberto-apos-bloqueio.png`,
    fullPage: true,
  });

  // The note is not a toast: it stays, and the terminal can still be closed by the person.
  await terminal.getByRole("button", { name: "Encerrar terminal" }).click();
  await expect(page.locator('[data-write-block="open-session"]')).toHaveCount(0);
});
