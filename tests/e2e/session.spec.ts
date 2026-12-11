import { test, expect, type Page } from "@playwright/test";
import { installFixture, sessionBackend, type FixtureWindow } from "./fixture";

// The screen comes back the way it was left. IPC is the synthetic fixture (and its stand-in
// for the session store, which outlives a reload like the real file does); no cluster is involved.

type Recorded = { command: string; args: Record<string, unknown> };

const commandsOf = async (page: Page) =>
  (
    await page.evaluate(() => (window as unknown as FixtureWindow).__fixtureRequests as Recorded[])
  ).map((request) => request.command);

// Everything that reads a cluster or runs something. Putting the screen back must call none of it.
const ASKS_THE_CLUSTER = [
  "list_resources",
  "list_custom_resources",
  "get_resource_detail",
  "get_resource_relations",
  "get_cluster_version",
  "watch_start",
  "logs_start",
  "kubectl_run",
  "terminal_open_local",
  "terminal_open_container",
  "port_forward_open",
  "apply_edit",
  "delete_resource",
];

const PROD = JSON.stringify(["fixture-a/config", "prod"]);

const savedTab = (name: string, uid: string) => ({
  connection: PROD,
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "fixture-team",
  name,
  uid,
});

type Saved = ReturnType<typeof sessionBackend>["saves"][number];

// The write is debounced, so a fixed wait raced the reload on a slow machine (the screen came back
// from an older save). Wait for the save that says what the test just did instead, and fail with
// the last thing written if it never shows up.
async function lastSave(page: Page, ready: (save: Saved) => boolean = () => true) {
  await expect
    .poll(() => {
      const saves = sessionBackend(page).saves;
      return saves.length > 0 && ready(saves[saves.length - 1]);
    })
    .toBe(true);
  const saves = sessionBackend(page).saves;
  return saves[saves.length - 1];
}

test("reopening puts back the selection, the table and the tabs in order, and asks nothing of any cluster", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);

  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("heading", { name: "pod-from-a" })).toBeVisible();
  await page.getByRole("button", { name: /Deployments/ }).click();
  await page.getByRole("button", { name: "Port-forwards" }).click();
  await page.getByRole("tab", { name: /pods\/pod-from-a/ }).click();

  const saved = await lastSave(
    page,
    (save) =>
      save.kind === "deployments" &&
      save.tabs.length === 1 &&
      save.tools.length === 1 &&
      save.active?.kind === "detail",
  );
  expect(saved.selected).toEqual([PROD]);
  expect(saved.kind).toBe("deployments");
  expect(saved.tools).toEqual(["port-forwards"]);
  expect(saved.tabs).toHaveLength(1);
  expect(saved.tabs[0]).toMatchObject({ connection: PROD, resource: "pods", name: "pod-from-a" });
  expect(saved.active).toEqual({ kind: "detail", index: 0 });
  // Identity only: no content, no ids of this run.
  expect(JSON.stringify(saved)).not.toMatch(
    /"connection-a"|connectionId|detail-tab|yaml|kind: Pod/,
  );

  await page.reload();
  // Before anyone trusts anything: the tabs are back, in order, with the same one in front.
  await expect(page.getByRole("tab")).toHaveCount(3);
  await expect(page.getByRole("tab", { selected: true })).toHaveText(/pods\/pod-from-a/);
  await expect(page.getByRole("button", { name: /Deployments/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByRole("heading", { name: "pod-from-a" })).toBeVisible();
  await expect(page.getByText("Aba restaurada da execução anterior")).toBeVisible();
  await expect(page.getByRole("button", { name: "Carregar detalhes e eventos" })).toBeEnabled();
  const order = await page.getByRole("tab").allTextContents();
  expect(order[0]).toMatch(/Deployments/);
  expect(order[1]).toBe("Port-forwards");
  expect(order[2]).toMatch(/pods\/pod-from-a/);
  await page.screenshot({ path: "coverage/capturas/M14/m14-01-abas-restauradas.png" });

  const asked = await commandsOf(page);
  expect(asked.filter((command) => ASKS_THE_CLUSTER.includes(command))).toEqual([]);

  // Trusting the origin is still the person's act, and the table then loads like on any run.
  await page.getByRole("tab", { name: /Deployments/ }).click();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("heading", { name: /Deployments/ })).toBeVisible();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);

  // Loading the details is the first time the object is asked for, and the notice then goes away.
  await page.getByRole("tab", { name: /pods\/pod-from-a/ }).click();
  await page.getByRole("button", { name: "Carregar detalhes e eventos" }).click();
  await expect(page.getByLabel("YAML do recurso")).toContainText("kind: Pod");
  await expect(page.getByText("Aba restaurada da execução anterior")).toHaveCount(0);
});

test("the namespace and the instances of a custom type come back too", async ({ page }) => {
  await installFixture(page, "normal", undefined, {
    session: {
      selected: [PROD],
      namespace: "fixture-team",
      kind: "customresourcedefinitions",
      custom: { group: "example.com", plural: "widgets" },
      tools: [],
      tabs: [],
      active: { kind: "list" },
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect
    .poll(async () => (await commandsOf(page)).includes("list_custom_resources"))
    .toBe(true);
  const requests = await page.evaluate(
    () => (window as unknown as FixtureWindow).__fixtureRequests as Recorded[],
  );
  const asked = requests.find((request) => request.command === "list_custom_resources")!;
  expect(asked.args).toMatchObject({ target: { group: "example.com", plural: "widgets" } });
});

test("turning the memory off forgets at once and the next run opens without tabs", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await lastSave(page, (save) => save.tabs.length === 1);
  expect(sessionBackend(page).view.session.tabs).toHaveLength(1);

  await page.getByRole("button", { name: "Preferências" }).click();
  const tab = page.getByRole("region", { name: "Preferências" });
  const section = tab.getByRole("region", { name: "Abas e seleção" });
  await expect(page.getByRole("dialog", { name: "Preferências" })).toBeVisible();
  await expect(section.getByRole("checkbox")).toBeChecked();
  await expect(section).toContainText("Nada é consultado ao restaurar");
  await section.getByRole("checkbox").uncheck();
  await expect(section).toContainText("A memória está desligada");
  expect(sessionBackend(page).view.remember).toBe(false);
  expect(sessionBackend(page).view.session.tabs).toEqual([]);
  await page.screenshot({ path: "coverage/capturas/M14/m14-01-memoria-desligada.png" });

  // While it is off, nothing is written, however much the screen changes.
  const writes = sessionBackend(page).saves.length;
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Deployments/ }).click();
  await page.waitForTimeout(700);
  expect(sessionBackend(page).saves.length).toBe(writes);

  await page.reload();
  await expect(page.getByRole("tab")).toHaveCount(1);
  await page.getByRole("button", { name: "Preferências" }).click();
  await expect(
    page.getByRole("region", { name: "Abas e seleção" }).getByRole("checkbox"),
  ).not.toBeChecked();

  // Turning it on again remembers what is on the screen now (and Preferences, a dialog, are not it).
  const savesBefore = sessionBackend(page).saves.length;
  await page.getByRole("region", { name: "Abas e seleção" }).getByRole("checkbox").check();
  await expect.poll(() => sessionBackend(page).view.remember).toBe(true);
  await expect.poll(() => sessionBackend(page).saves.length).toBeGreaterThan(savesBefore);
  const remembered = sessionBackend(page).saves[sessionBackend(page).saves.length - 1];
  expect(remembered.tools).toEqual([]);
  expect(remembered.active).toEqual({ kind: "list" });
});

test("a connection that is gone and an entry that broke a rule are counted; the rest comes back", async ({
  page,
}) => {
  await installFixture(page, "normal", undefined, {
    dropped: 1,
    session: {
      selected: [PROD, JSON.stringify(["somewhere/else", "ghost"])],
      namespace: null,
      kind: "pods",
      custom: null,
      tools: [],
      tabs: [
        savedTab("pod-from-a", "connection-a-uid"),
        {
          ...savedTab("pod-of-a-ghost", "ghost-uid"),
          connection: JSON.stringify(["somewhere/else", "ghost"]),
        },
      ],
      active: { kind: "detail", index: 1 },
    },
  });
  await page.goto("/");
  await expect(page.getByRole("tab")).toHaveCount(2);
  // The focus was on the tab that is gone: the table gets it.
  await expect(page.getByRole("tab", { selected: true })).toHaveText(/Pods/);
  // 1 entry the backend dropped + the selected ghost + the ghost tab.
  await expect(
    page.getByRole("status").filter({ hasText: "não puderam ser restaurados" }),
  ).toContainText("3 itens");
  await page.screenshot({ path: "coverage/capturas/M14/m14-01-itens-nao-restaurados.png" });
  await page.getByRole("button", { name: "Dispensar" }).click();
  await expect(page.getByText("não puderam ser restaurados")).toHaveCount(0);
});

test("a saved file that could not be used leaves the app opening as on a first run", async ({
  page,
}) => {
  await installFixture(page, "normal", undefined, {
    problem: {
      kind: "unreadable",
      message:
        "O arquivo da sessão estava ilegível e foi ignorado: o aplicativo abre vazio. Ao salvar a próxima mudança, uma cópia dele é guardada ao lado.",
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await expect(page.getByRole("tab")).toHaveCount(1);
  await page.getByRole("button", { name: "Preferências" }).click();
  // The first write has happened by now (the tab list changed), and the notice is still there.
  await expect.poll(() => sessionBackend(page).saves.length).toBeGreaterThan(0);
  await expect(page.getByRole("region", { name: "Abas e seleção" })).toContainText(
    "estava ilegível",
  );
});

test("an answer that breaks the contract is ignored and the app opens as on a first run", async ({
  page,
}) => {
  await installFixture(page, "normal", undefined, {
    session: {
      selected: [PROD],
      namespace: "NOT A NAMESPACE/../..",
      kind: "pods",
      custom: null,
      tools: [],
      tabs: [],
      active: { kind: "list" },
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await expect(page.getByRole("tab")).toHaveCount(1);
});

test("a save that fails is shown in Preferences and the app keeps working", async ({ page }) => {
  await installFixture(page);
  sessionBackend(page).failing = true;
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.getByRole("button", { name: "Preferências" }).click();
  const section = page.getByRole("region", { name: "Abas e seleção" });
  await expect(section.getByRole("alert")).toContainText("Não foi possível guardar a sessão");
  // The disk comes back: the next change is written and the notice goes away.
  sessionBackend(page).failing = false;
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Deployments/ }).click();
  await page.getByRole("button", { name: "Preferências" }).click();
  await expect(section.getByRole("alert")).toHaveCount(0);
  await expect.poll(() => sessionBackend(page).view.session.kind).toBe("deployments");
});

test("closing a tab and reopening: the closed tab does not come back", async ({ page }) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await lastSave(page, (save) => save.tabs.length === 1);
  await page
    .getByRole("button", { name: /Fechar/ })
    .first()
    .click();
  await expect.poll(() => sessionBackend(page).view.session.tabs).toEqual([]);
  await page.reload();
  await expect(page.getByRole("tab")).toHaveCount(1);
});

test("a session saved when Preferences were a tab still opens, without the tab or the dialog, and is written again without it", async ({
  page,
}) => {
  await installFixture(page, "normal", undefined, {
    session: {
      selected: [PROD],
      namespace: null,
      kind: "pods",
      custom: null,
      tools: ["preferences"],
      tabs: [],
      active: { kind: "tool", name: "preferences" },
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(page.getByRole("tab", { selected: true })).toHaveText(/Pods/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: /Deployments/ }).click();
  const saved = await lastSave(page, (save) => save.kind === "deployments");
  expect(saved.tools).toEqual([]);
  expect(saved.active).toEqual({ kind: "list" });
});

test("opening Preferences changes nothing in the session and closing them gives the focus back", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.getByRole("button", { name: /Deployments/ }).click();
  await lastSave(page, (save) => save.kind === "deployments");
  const writes = sessionBackend(page).saves.length;
  const opener = page.getByRole("button", { name: "Preferências" });
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Preferências" })).toBeFocused();
  await page.waitForTimeout(700);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(opener).toBeFocused();
  await page.waitForTimeout(700);
  expect(sessionBackend(page).saves.length).toBe(writes);
  expect(sessionBackend(page).view.session.tools).toEqual([]);
});

test("a save the old page sends after a second scenario is installed stays in the first one", async ({
  page,
}) => {
  await installFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await page.locator("tr.resource-table__row").first().press("Enter");
  await expect(page.getByRole("heading", { name: "pod-from-a" })).toBeVisible();
  const first = sessionBackend(page);

  // A test that runs several scenarios on one page installs the next one while the old page may
  // still write (its debounced save, or the one on pagehide). Make that write come after the
  // install, every time: it must land in the scenario that loaded the page, not in the new one.
  await installFixture(page);
  const second = sessionBackend(page);
  expect(second).not.toBe(first);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
  await expect
    .poll(() => first.saves.some((save) => save.tabs.length > 0), {
      message: "the old page saved its detail tab in the scenario that loaded it",
    })
    .toBe(true);
  expect(second.calls).toEqual([]);

  await page.goto("/");
  await expect(page.getByRole("button", { name: "Confiar e conectar" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "pod-from-a" })).toHaveCount(0);
  expect(second.saves.filter((save) => save.tabs.length > 0)).toEqual([]);
  expect(second.view.session.tabs).toEqual([]);
});
