import { test, expect, type Page } from "@playwright/test";
import { installFixture, openSection, type FixtureWindow } from "./fixture";

// Journeys that cross features. Each feature has its own spec with the detail; these
// follow one person through the main flows of the product and check what only a chain can
// show: the target never drifts between steps, nothing writes by accident and nothing is left
// running when the screens are closed. IPC is the synthetic fixture; no cluster is involved.

type Recorded = { command: string; args: Record<string, unknown> };

const requests = (page: Page) =>
  page.evaluate(() => (window as unknown as FixtureWindow).__fixtureRequests as Recorded[]);

const commandsOf = async (page: Page) => (await requests(page)).map((request) => request.command);

const MUTATING = [
  "apply_edit",
  "create_resource",
  "apply_patch",
  "scale_workload",
  "restart_workload",
  "rollback_deployment",
  "create_job_from_cronjob",
  "delete_resource",
  "delete_batch_start",
  "kubectl_run",
  "terminal_open_container",
  "terminal_open_local",
  "port_forward_open",
];

async function connect(page: Page) {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
}

// Every identity that crosses the IPC names the one connection the person chose.
function connectionsNamed(recorded: Recorded[]): Set<string> {
  const found = new Set<string>();
  for (const { args } of recorded) {
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object")
        for (const [key, inner] of Object.entries(value)) {
          if (key === "connectionId" && typeof inner === "string") found.add(inner);
          else if (key === "contexts" && Array.isArray(inner))
            inner.forEach((id) => typeof id === "string" && found.add(id));
          else walk(inner);
        }
    };
    walk(args);
  }
  return found;
}

test("flow 2: from a Pod to its events, its owner and the logs of the owner's Pods, read only and on one connection", async ({
  page,
}) => {
  await connect(page);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("heading", { name: "pod-from-a" })).toBeVisible();
  // Opening a row only shows what the list already knew.
  expect(await commandsOf(page)).not.toContain("get_resource_detail");

  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: Pod");
  await openSection(page, /^Eventos/);
  await expect(page.getByText("Tentando novamente")).toBeVisible();
  await openSection(page, "Visão geral");

  await page.getByRole("button", { name: "Carregar relações" }).click();
  const owners = page.getByRole("group", { name: /Proprietários/ });
  await owners.getByRole("button", { name: "Abrir ReplicaSet web-abc" }).click();
  await expect(page.getByRole("tab", { name: /replicasets\/web-abc/ })).toBeVisible();

  // The owner is a workload: its Pods are the log origins, and nothing is read until asked.
  await openSection(page, "Logs");
  await page.getByRole("button", { name: "Carregar origens" }).click();
  const origins = page.getByRole("group", { name: /Origens/ });
  await expect(origins.getByRole("checkbox")).toHaveCount(4);
  expect(await commandsOf(page)).not.toContain("logs_start");
  await page.getByRole("button", { name: "Ler logs" }).click();
  await expect
    .poll(async () => (await commandsOf(page)).filter((c) => c === "logs_start").length)
    .toBe(1);
  await page.evaluate(() => {
    const root = window as unknown as {
      __watchQueue: Record<string, unknown[]>;
      __watchWake: Record<string, (() => void) | undefined>;
    };
    const live = { state: "streaming", message: null, reconnects: 0 };
    (root.__watchQueue.logs ??= []).push({
      seq: 2,
      state: "streaming",
      message: null,
      lost: 0,
      truncated: 0,
      closed: false,
      sources: [live, live],
      lines: [
        { src: 0, text: "primeiro pod: servidor pronto", notice: false },
        { src: 1, text: "segundo pod: servidor pronto", notice: false },
      ],
    });
    root.__watchWake.logs?.();
  });
  const log = page.getByRole("log", { name: "Logs das origens" });
  await expect(log).toContainText("[fixture-team/web-abc-1/app] primeiro pod");
  await expect(log).toContainText("[fixture-team/web-abc-2/app] segundo pod");

  // Back on the Pod, what was loaded is still there and nothing was asked again.
  await page.getByRole("tab", { name: /pods\/pod-from-a/ }).click();
  await openSection(page, /^Eventos/);
  await expect(page.getByText("Tentando novamente")).toBeVisible();

  // Closing the owner's tab releases its log read.
  await page.getByRole("tab", { name: /replicasets\/web-abc/ }).click();
  await page.getByRole("button", { name: /Fechar detalhes/ }).click();
  await expect
    .poll(async () => (await commandsOf(page)).filter((c) => c === "logs_stop").length)
    .toBeGreaterThan(0);

  const all = await requests(page);
  const sources = (
    all.find((r) => r.command === "logs_start")!.args.request as {
      sources: {
        reference: { name: string; connectionId: string; uid: string };
        container: string;
      }[];
    }
  ).sources;
  expect(sources.map((s) => `${s.reference.name}/${s.container}`)).toEqual([
    "web-abc-1/app",
    "web-abc-2/app",
  ]);
  expect(all.filter((r) => r.command === "get_resource_detail")).toHaveLength(1);
  expect(all.filter((r) => r.command === "get_resource_relations")).toHaveLength(1);
  expect([...connectionsNamed(all)]).toEqual(["connection-a"]);
  // Reading never wrote anything, ran a process or opened a session.
  expect(all.filter((r) => MUTATING.includes(r.command))).toEqual([]);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  await page.screenshot({ path: "test-results/m12-01-jornada-investigacao.png" });
});

test("flows 3 to 5: console, container shell and local terminal keep their own targets and leave nothing open", async ({
  page,
}) => {
  await connect(page);

  // Flow 4: the console shows the fixed target and runs nothing.
  await page.getByRole("button", { name: "Console kubectl" }).click();
  const console_ = page.getByRole("region", { name: "Console kubectl" });
  await console_.getByRole("button", { name: "Localizar kubectl" }).click();
  await console_.getByLabel(/Comando \(sem/).fill("get pods");
  await console_.getByRole("button", { name: "Mostrar comando" }).click();
  const shown = console_.getByRole("region", { name: "Comando e destino" });
  await expect(shown.getByLabel("Linha de comando")).toContainText("--context=connection-a");
  await expect(shown.getByLabel("Linha de comando")).toContainText("--namespace=default");
  expect(await commandsOf(page)).not.toContain("kubectl_run");
  await page.getByRole("button", { name: "Fechar Console kubectl" }).click();

  // Flow 3: the shell in a container of the Pod that was opened, on the Pod's identity.
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  const container = page.getByRole("region", { name: "Terminal no container" });
  await container.getByRole("combobox", { name: "Container", exact: true }).selectOption("sidecar");
  await container.getByRole("combobox", { name: "Shell no container" }).selectOption("sh");
  await container.getByRole("button", { name: "Abrir terminal no container" }).click();
  await expect(
    container.getByRole("status").filter({ hasText: "Terminal em execução" }),
  ).toBeVisible();
  await container.getByRole("button", { name: "Encerrar terminal" }).click();
  await expect(
    container.getByRole("button", { name: "Abrir terminal no container" }),
  ).toBeVisible();

  // Flow 5: the local terminal is another capability with its own session.
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const local = page.getByRole("region", { name: "Terminal", exact: true });
  await expect(local).toContainText("não é somente leitura");
  await local.getByRole("button", { name: "Abrir terminal" }).click();
  await expect(local.getByRole("status").filter({ hasText: "Terminal em execução" })).toBeVisible();
  await local.getByRole("button", { name: "Encerrar terminal" }).click();
  await expect(local.getByRole("button", { name: "Abrir terminal" })).toBeVisible();

  const all = await requests(page);
  const opens = (name: string) => all.filter((r) => r.command === name);
  // The development build mounts each panel twice, so a session may be opened and closed again:
  // what matters is that every one that was opened was closed and none is left.
  await expect
    .poll(async () => {
      const now = await requests(page);
      const opened = now.filter(
        (r) => r.command === "terminal_open_container" || r.command === "terminal_open_local",
      ).length;
      return now.filter((r) => r.command === "terminal_close").length - opened;
    })
    .toBe(0);
  for (const open of opens("terminal_open_container")) {
    expect(open.args.reference).toMatchObject({
      connectionId: "connection-a",
      resource: "pods",
      uid: "connection-a-uid",
    });
    expect(open.args.container).toBe("sidecar");
  }
  expect(opens("terminal_open_container").length).toBeGreaterThanOrEqual(1);
  expect(opens("terminal_open_local").length).toBeGreaterThanOrEqual(1);
  expect(opens("kubectl_run")).toEqual([]);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  await page.screenshot({ path: "test-results/m12-01-jornada-terminais.png" });
});

test("flows 6 and 7: edit a manifest, then scale and follow the rollout, every write on the same explicit target", async ({
  page,
}) => {
  await connect(page);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: Pod");

  // Flow 6: edit, review, dry-run, a confirmation that names the target, then apply.
  await openSection(page, "YAML");
  await page.getByRole("button", { name: "Editar YAML" }).click();
  const editor = page.getByLabel("Editor de YAML");
  await editor.fill((await editor.inputValue()) + "x: 1\n");
  expect(await commandsOf(page)).not.toContain("apply_edit");
  await page.getByRole("button", { name: "Validar no servidor (dry-run)" }).click();
  await expect(page.getByText(/Aceito pelo servidor/)).toBeVisible();
  await page.getByRole("button", { name: "Aplicar…" }).click();
  const confirmApply = page.getByRole("group", { name: "Confirmar aplicação" });
  await expect(confirmApply).toContainText("pod-from-a");
  await expect(confirmApply).toContainText("connection-a-uid");
  await confirmApply.getByRole("button", { name: "Aplicar no cluster" }).click();
  await expect(page.getByText(/Alterações aplicadas em/)).toBeVisible();

  // Flow 7: a different object, a different panel; the HPA must be acknowledged before scaling.
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Recurso", exact: true }) });
  await menu.getByRole("button", { name: /^Deployments/ }).click();
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  const workload = page.getByRole("region", { name: "Operações do workload" });
  await workload.getByRole("button", { name: "Carregar estado para operar" }).click();
  await workload.getByLabel("Novo número de réplicas").fill("4");
  await workload.getByRole("button", { name: "Escalar…" }).click();
  const confirmScale = workload.getByRole("group", { name: "Confirmar operação" });
  await expect(confirmScale).toContainText("fixture-team");
  const send = confirmScale.getByRole("button", { name: "Escalar no cluster" });
  await expect(send).toBeDisabled();
  await confirmScale.getByRole("checkbox").check();
  await send.click();
  await expect(workload.getByRole("region", { name: "Acompanhamento do rollout" })).toContainText(
    "Concluído.",
    { timeout: 10_000 },
  );

  const all = await requests(page);
  const writes = all.filter((r) => MUTATING.includes(r.command));
  // Order and number: one dry-run, the real apply, then one scale.
  expect(writes.map((r) => r.command)).toEqual(["apply_edit", "apply_edit", "scale_workload"]);
  expect(writes.slice(0, 2).map((r) => [r.args.dryRun, r.args.forceConflicts])).toEqual([
    [true, false],
    [false, false],
  ]);
  expect(writes[2].args.replicas).toBe(4);
  expect(writes[2].args.confirmHpa).toBe(true);
  // Each write names the connection, and only the one the person connected.
  for (const write of writes)
    expect([...connectionsNamed([write])], write.command).toEqual(["connection-a"]);
  expect(writes[0].args.reference).toMatchObject({ resource: "pods", name: "pod-from-a" });
  expect(writes[2].args.reference).toMatchObject({ resource: "deployments" });
  // Following the rollout is reading: no further write came after it.
  expect(all.slice(all.indexOf(writes[2])).filter((r) => MUTATING.includes(r.command))).toEqual([
    writes[2],
  ]);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  await page.screenshot({ path: "test-results/m12-01-jornada-escrita.png" });
});

// The banner for a cluster outside the declared range. It used to promise "Somente
// leitura" although nothing in the backend gates a write by version, and it called the range
// "testada" although no real cluster has been used. It now says declared, and that writes are
// not blocked (docs/COMPATIBILIDADE.md).
test("a cluster outside the declared range is warned about without promising a read-only app", async ({
  page,
}) => {
  await installFixture(page);
  await page.addInitScript(() => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = internals.invoke;
    internals.invoke = (command, args) =>
      command === "get_cluster_version"
        ? Promise.resolve({
            context: args?.context,
            major: "1",
            minor: "33",
            gitVersion: "v1.33.2",
            supported: false,
          })
        : original(command, args);
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);

  const banner = page.getByRole("status").filter({ hasText: "fora da faixa declarada" });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("v1.33.2");
  await expect(banner).toContainText("Faixa declarada 1.34 a 1.37");
  await expect(banner).toContainText("as escritas não são bloqueadas");
  await expect(banner).not.toContainText(/somente leitura|testada|suportada/i);
  await banner.getByRole("button", { name: "Ver detalhes" }).click();
  await expect(banner.getByText("Faixa declarada", { exact: true })).toBeVisible();
  // The warning blocks nothing: the table is still there and no request was refused for the version.
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.screenshot({ path: "coverage/capturas/M12/m12-04-faixa-declarada.png" });
});
