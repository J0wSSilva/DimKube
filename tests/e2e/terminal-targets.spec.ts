import { expect, test, type Page } from "@playwright/test";
import { installFixture, openSection, type FixtureWindow, type Scenario } from "./fixture";

// Terminals that open already pointed at a target, from the first click to the closed
// session, in the browser with the real emulator. Which Pod a controller shortcut picks, and the
// private kubeconfig of a context shell, are proved in Rust (terminal_targets*.rs); here, the screen.

const requests = (page: Page, command: string) =>
  page.evaluate(
    (name) =>
      (window as unknown as FixtureWindow).__fixtureRequests
        .filter((request) => request.command === name)
        .map((request) => request.args),
    command,
  );

async function connect(page: Page, scenario: Scenario = "normal") {
  await installFixture(page, scenario);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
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

test("context shortcut: one labelled button opens the Terminal tab with a shell pointed at the context", async ({
  page,
}) => {
  await connect(page);
  const shortcuts = page.getByRole("region", { name: "Atalhos de terminal" });
  // With every namespace, only the context button: nothing is pinned.
  await expect(shortcuts.getByRole("button")).toHaveText(["Terminal em prod"]);
  expect(await requests(page, "terminal_open_scoped")).toEqual([]);
  await shortcuts.getByRole("button", { name: "Terminal em prod" }).focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("region", { name: "Terminal", exact: true });
  await expect(panel).toContainText("não é somente leitura");
  const scoped = panel.getByRole("region", { name: "Terminal de prod" });
  await expect(scoped).toContainText("kubeconfig privado só com este contexto");
  await expect(
    scoped.getByRole("status").filter({ hasText: "Terminal em execução" }),
  ).toBeVisible();
  const opened = await requests(page, "terminal_open_scoped");
  expect(opened.length).toBeGreaterThanOrEqual(1);
  expect(
    opened.every(
      (args) =>
        args.connectionId === "connection-a" && args.namespace === null && args.shell === "pwsh",
    ),
  ).toBe(true);
  // Nothing was typed: the only text that went out is the person's own keystrokes (none).
  expect(await requests(page, "terminal_write")).toEqual([]);
  await expect(scoped.getByRole("group", { name: "Terminal de prod" })).toContainText("ready");
  await page.screenshot({ path: "test-results/mel-01-contexto.png" });
  await scoped.getByRole("button", { name: "Encerrar terminal" }).click();
  await expect(scoped).toHaveCount(0);
  await expect
    .poll(async () => (await requests(page, "terminal_close")).length)
    .toBe(opened.length);
});

test("namespace shortcut: with a namespace chosen, a second button pins it", async ({ page }) => {
  await connect(page);
  const namespaceMenu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  await namespaceMenu.getByRole("button", { name: "Todos", exact: true }).click();
  await namespaceMenu.getByRole("button", { name: "fixture-team", exact: true }).click();
  const shortcuts = page.getByRole("region", { name: "Atalhos de terminal" });
  await expect(shortcuts.getByRole("button")).toHaveText([
    "Terminal em prod",
    "Terminal em prod / fixture-team",
  ]);
  await shortcuts.getByRole("button", { name: "Terminal em prod / fixture-team" }).click();
  const scoped = page
    .getByRole("region", { name: "Terminal", exact: true })
    .getByRole("region", { name: "Terminal de prod" });
  await expect(scoped).toContainText("namespace fixture-team");
  await expect(
    scoped.getByRole("status").filter({ hasText: "Terminal em execução" }),
  ).toBeVisible();
  const opened = await requests(page, "terminal_open_scoped");
  expect(opened.length).toBeGreaterThanOrEqual(1);
  expect(opened.every((args) => args.namespace === "fixture-team")).toBe(true);
  await page.screenshot({ path: "test-results/mel-01-namespace.png" });
});

test("Pod shortcut: one button per container opens it with the automatic shell, nothing typed", async ({
  page,
}) => {
  await connect(page);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Ações");
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  const panel = page.getByRole("region", { name: "Terminal no container" });
  const group = panel.getByRole("group", { name: "Atalhos por container" });
  await expect(group.getByRole("button")).toHaveText([
    "Abrir terminal em app",
    "Abrir terminal em sidecar",
    "Abrir terminal em init-db (inicialização)",
  ]);
  expect(await requests(page, "terminal_open_container")).toEqual([]);
  await group.getByRole("button", { name: "Abrir terminal em sidecar" }).click();
  await expect(panel.getByRole("status").filter({ hasText: "Terminal em execução" })).toBeVisible();
  const opened = await requests(page, "terminal_open_container");
  expect(opened.length).toBeGreaterThanOrEqual(1);
  expect(
    opened.every(
      (args) =>
        args.container === "sidecar" &&
        args.shell === "auto" &&
        args.command === null &&
        (args.reference as { uid: string }).uid === "connection-a-uid",
    ),
  ).toBe(true);
  expect(await requests(page, "terminal_write")).toEqual([]);
  await page.screenshot({ path: "test-results/mel-01-pod.png" });
  await panel.getByRole("button", { name: "Encerrar terminal" }).click();
  // The older form is still there, for another shell or a direct command.
  await expect(panel.getByRole("combobox", { name: "Shell no container" })).toBeVisible();
});

for (const [kind, label] of [
  [/^Deployments/, "Deployment"],
  [/^StatefulSets/, "StatefulSet"],
  [/^DaemonSets/, "DaemonSet"],
  [/^ReplicaSets/, "ReplicaSet"],
  [/^Jobs/, "Job"],
] as const) {
  test(`${label} shortcut: opens a Pod the backend picked and says which`, async ({ page }) => {
    await connect(page);
    await openKind(page, kind);
    const panel = page.getByRole("region", { name: "Terminal em um Pod do recurso" });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("não é somente leitura");
    await expect(panel).toContainText("pelo UID do dono, nunca por um nome parecido");
    expect(await requests(page, "terminal_open_workload")).toEqual([]);
    await panel.getByRole("button", { name: "Abrir terminal em um Pod pronto" }).click();
    await expect(
      panel.getByRole("status").filter({ hasText: "Terminal em execução" }),
    ).toBeVisible();
    await expect(panel).toContainText("Pod escolhido: web-5d8c9f-abcde · container app");
    const opened = await requests(page, "terminal_open_workload");
    expect(opened.length).toBeGreaterThanOrEqual(1);
    // Only the controller's identity went over: no Pod name, no command.
    for (const args of opened) {
      expect(Object.keys(args).sort()).toEqual([
        "binaryPath",
        "cols",
        "container",
        "reference",
        "rows",
      ]);
      expect(args.container).toBeNull();
      expect((args.reference as { uid: string }).uid).toBe("connection-a-uid");
    }
    expect(await requests(page, "terminal_write")).toEqual([]);
    await page.screenshot({ path: `test-results/mel-01-${label.toLowerCase()}.png` });
    await panel.getByRole("button", { name: "Encerrar terminal" }).click();
    await expect(
      panel.getByRole("button", { name: "Abrir terminal em um Pod pronto" }),
    ).toBeVisible();
    await expect
      .poll(async () => (await requests(page, "terminal_close")).length)
      .toBe(opened.length);
  });
}

test("controller shortcut: with no ready Pod the screen says so and nothing stays open", async ({
  page,
}) => {
  await connect(page, "no-ready-pod");
  await openKind(page, /^Deployments/);
  const panel = page.getByRole("region", { name: "Terminal em um Pod do recurso" });
  await panel.getByRole("button", { name: "Abrir terminal em um Pod pronto" }).click();
  await expect(panel.getByRole("alert")).toContainText(
    "Nada foi aberto: Nenhum Pod pronto é controlado por este recurso.",
  );
  await expect(
    panel.getByRole("button", { name: "Abrir terminal em um Pod pronto" }),
  ).toBeVisible();
  await expect(panel.getByRole("group", { name: /Terminal/ })).toHaveCount(0);
  expect(await requests(page, "terminal_poll")).toEqual([]);
  expect(await requests(page, "terminal_close")).toEqual([]);
  await page.screenshot({ path: "test-results/mel-01-sem-pod-pronto.png" });
});

test("shortcuts read in English and a controller refusal is translated", async ({ page }) => {
  await installFixture(page, "no-ready-pod", {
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
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await expect(
    page.getByRole("region", { name: "Terminal shortcuts" }).getByRole("button"),
  ).toHaveText(["Terminal in prod"]);
  await resourceMenu(page)
    .getByRole("button", { name: /^Deployments/ })
    .click();
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Actions");
  const panel = page.getByRole("region", { name: "Terminal in a Pod of this resource" });
  await panel.getByRole("button", { name: "Open terminal in a ready Pod" }).click();
  await expect(panel.getByRole("alert")).toContainText(
    "Nothing was opened: No ready Pod is controlled by this resource. Nothing was opened.",
  );
});
