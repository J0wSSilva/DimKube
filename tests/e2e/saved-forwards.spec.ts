// A port-forward is saved as a reference, never starts by itself, starts only after
// the user confirms the Pod and its UID, follows a Service with every move on screen, and a
// protected context keeps its saved forwards from starting. Synthetic IPC: no cluster, no app window.
import { test, expect, type Page } from "@playwright/test";
import { installFixture, type FixtureWindow, openSection } from "./fixture";

const PROD_A = JSON.stringify(["fixture-a/config", "prod"]);
const forwardPanel = (page: Page) =>
  page.getByRole("region", { name: "Port-forward", exact: true });
const forwardsTab = (page: Page) => page.locator("#port-forwards-tab-panel");
const commands = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as FixtureWindow).__fixtureRequests.map((request) => request.command),
  );

async function openServiceForward(page: Page) {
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
  return panel;
}

test("saved port-forwards: saved as a reference, started only after the Pod and its UID are confirmed, followed with every move shown", async ({
  page,
}) => {
  const backend = await installFixture(page);
  const panel = await openServiceForward(page);

  // The Service can be followed; the choice and the name are the user's.
  await panel.getByRole("textbox", { name: "Porta do Service" }).fill("80");
  await panel.getByRole("textbox", { name: "Porta local" }).fill("9000");
  const follow = panel.getByRole("checkbox", { name: /Seguir o Service/ });
  await expect(follow).not.toBeChecked();
  await expect(panel).toContainText("Um Pod nunca é seguido");
  await follow.check();
  await panel.getByRole("textbox", { name: "Nome para salvar (opcional)" }).fill("Web de produção");
  await panel.getByRole("button", { name: "Salvar este port-forward" }).click();
  await expect(panel.getByText("Port-forward salvo. Inicie-o na aba Port-forwards.")).toBeVisible();

  // Only the reference went to the preferences: no UID, no token, and nothing was opened.
  const saved = (
    backend.calls.find((item) => item.command === "preferences_update")?.args as {
      change: { kind: string; forward: Record<string, unknown> };
    }
  ).change;
  expect(saved.kind).toBe("savedForwardAdd");
  expect(Object.keys(saved.forward).sort()).toEqual([
    "address",
    "context",
    "follow",
    "kind",
    "label",
    "localPort",
    "name",
    "namespace",
    "remotePort",
  ]);
  expect(saved.forward).toMatchObject({
    label: "Web de produção",
    context: PROD_A,
    namespace: "fixture-team",
    kind: "service",
    name: "pod-from-a",
    remotePort: 80,
    localPort: 9000,
    address: "127.0.0.1",
    follow: true,
  });
  expect(await commands(page)).not.toContain("port_forward_open");

  // It lives in the tab of the window, and reloading the app starts nothing by itself.
  await page.reload();
  await page.getByRole("button", { name: "Port-forwards", exact: true }).click();
  const tab = forwardsTab(page);
  const savedList = tab.getByRole("list", { name: "Port-forwards salvos" });
  await expect(savedList).toContainText("Web de produção");
  await expect(savedList).toContainText("Service fixture-team/pod-from-a:80");
  await expect(savedList).toContainText("127.0.0.1:9000");
  await expect(savedList).toContainText("segue o Service");
  await expect(tab.getByText("1 de 50 salvos")).toBeVisible();
  await expect(tab.getByText("Nenhum port-forward.")).toBeVisible();
  expect((await commands(page)).filter((name) => name.startsWith("port_forward_saved"))).toEqual(
    [],
  );
  expect(await commands(page)).not.toContain("port_forward_open");

  // Starting it: the target is read again, the Pod and its UID are shown, and the user confirms.
  await tab.getByRole("button", { name: "Iniciar o port-forward salvo Web de produção" }).click();
  const review = tab.getByRole("group", { name: "Iniciar o port-forward salvo Web de produção" });
  await expect(review).toContainText("web-abc");
  await expect(review).toContainText("uid-web-abc");
  await expect(review).toContainText("Segue o Service");
  const confirm = review.getByRole("button", { name: "Confirmar e iniciar" });
  await expect(confirm).toBeDisabled();
  await review.getByRole("checkbox").check();
  await page.mouse.move(700, 700);
  await review.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: "test-results/m15-10-iniciar-salvo.png" });
  await confirm.click();
  const list = tab.getByRole("list", { name: "Port-forwards abertos" });
  await expect(list).toContainText("127.0.0.1:9000");
  await expect(list).toContainText("0 trocas de Pod");
  await expect(list).toContainText("Segue o Service");
  const started = await page.evaluate(
    () =>
      (window as unknown as FixtureWindow).__fixtureRequests.find(
        (item) => item.command === "port_forward_saved_start",
      )?.args.request,
  );
  expect(started).toEqual({ id: "sf-1", podUid: "uid-web-abc", localPort: 9000 });

  // The Pod goes away: the session says it is looking for another one, refuses meanwhile, and
  // the screen does not offer to test or reconnect it.
  await page.evaluate(() => {
    const win = window as unknown as { __forwards: Record<string, unknown>[] };
    win.__forwards = win.__forwards.map((item) => ({
      ...item,
      state: "searching",
      message: "O Pod deixou de existir. Procurando outro Pod pronto deste Service.",
    }));
  });
  await expect(list).toContainText("Procurando Pod", { timeout: 6000 });
  await expect(list).toContainText("Conexões feitas agora são recusadas");
  await expect(tab.getByRole("button", { name: /Testar acesso/ })).toBeDisabled();
  await expect(tab.getByRole("button", { name: /Reconectar/ })).toHaveCount(0);

  // Another ready Pod was found: the move is written down, with the Pods, the time and why.
  await page.evaluate(() => {
    const win = window as unknown as { __forwards: Record<string, unknown>[] };
    win.__forwards = win.__forwards.map((item) => ({
      ...item,
      state: "listening",
      message: null,
      pod: "web-def",
      podUid: "uid-web-def",
      switches: 1,
      history: [
        {
          at: 1_800_000_000,
          fromPod: "web-abc",
          fromUid: "uid-web-abc",
          toPod: "web-def",
          toUid: "uid-web-def",
          reason: "O Pod deixou de existir.",
        },
      ],
    }));
  });
  await expect(list).toContainText("1 troca de Pod", { timeout: 6000 });
  const moves = list.getByRole("list", { name: "Trocas de Pod" });
  await expect(moves).toContainText("de web-abc (UID uid-web-abc) para web-def (UID uid-web-def)");
  await expect(moves).toContainText("Motivo: O Pod deixou de existir.");
  await expect(list).toContainText("Service fixture-team/pod-from-a:80 → Pod web-def:8080");
  await page.mouse.move(700, 700);
  await list.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: "test-results/m15-10-seguindo-service.png" });

  // Removing the saved one does not touch the session that is running, and is exact.
  await tab.getByRole("button", { name: "Remover Web de produção dos salvos" }).click();
  await expect(tab.getByText("Nenhum port-forward salvo.")).toBeVisible();
  await expect(list).toContainText("127.0.0.1:9000");
  expect(backend.calls.filter((item) => item.command === "preferences_update")).toHaveLength(2);
});

test("a saved forward whose Pod changed while the user reviewed is refused and asks again", async ({
  page,
}) => {
  await installFixture(page, "normal", {
    preferences: {
      language: "pt-BR",
      theme: "system",
      density: "compact",
      startScreen: "list",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: {},
      protection: {},
      forwards: [
        {
          id: "sf-1",
          label: "Web",
          context: PROD_A,
          namespace: "team-a",
          kind: "service",
          name: "web",
          remotePort: 80,
          localPort: 0,
          address: "127.0.0.1",
          follow: false,
        },
      ],
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await page.getByRole("button", { name: "Port-forwards", exact: true }).click();
  const tab = forwardsTab(page);
  await expect(tab.getByRole("list", { name: "Port-forwards salvos" })).toContainText("Pod fixo");
  await tab.getByRole("button", { name: "Iniciar o port-forward salvo Web" }).click();
  const review = tab.getByRole("group", { name: "Iniciar o port-forward salvo Web" });
  await expect(review).toContainText("uid-web-abc");
  await expect(review).toContainText("Pod fixo");
  await review.getByRole("checkbox").check();
  // The Pod is replaced between the review and the click.
  await page.evaluate(() => {
    (window as unknown as { __savedPod: { pod: string; uid: string } }).__savedPod = {
      pod: "web-new",
      uid: "uid-web-new",
    };
  });
  await review.getByRole("button", { name: "Confirmar e iniciar" }).click();
  await expect(review.getByRole("alert")).toContainText("mudou desde que você revisou");
  await expect(review.getByRole("checkbox")).not.toBeChecked();
  await expect(tab.getByText("Nenhum port-forward.")).toBeVisible();
  // Read again: the new Pod is shown, and only its UID can be confirmed.
  await review.getByRole("button", { name: "Ler o destino de novo" }).click();
  await expect(review).toContainText("uid-web-new");
  await review.getByRole("checkbox").check();
  await review.getByRole("button", { name: "Confirmar e iniciar" }).click();
  await expect(tab.getByRole("list", { name: "Port-forwards abertos" })).toContainText(
    "Pod web-new:8080",
  );
});

test("a protected context keeps its saved port-forwards from starting, in words, and nothing is read", async ({
  page,
}) => {
  const backend = await installFixture(page, "normal", {
    preferences: {
      language: "pt-BR",
      theme: "system",
      density: "compact",
      startScreen: "list",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: {},
      protection: { [PROD_A]: "protected" },
      forwards: [
        {
          id: "sf-1",
          label: "Web",
          context: PROD_A,
          namespace: "team-a",
          kind: "pod",
          name: "web-1",
          remotePort: 8080,
          localPort: 0,
          address: "::1",
          follow: false,
        },
      ],
    },
  });
  backend.guard.ids = { [PROD_A]: "connection-a" };
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await page.getByRole("button", { name: "Port-forwards", exact: true }).click();
  const tab = forwardsTab(page);
  const start = tab.getByRole("button", { name: "Iniciar o port-forward salvo Web" });
  await expect(start).toHaveAttribute("aria-disabled", "true");
  await expect(start).toHaveAttribute("data-write-blocked", "protected");
  await expect(tab.getByRole("note").filter({ hasText: "protegido" })).toBeVisible();
  await start.click({ force: true });
  await expect(tab.getByRole("group", { name: /Iniciar o port-forward salvo/ })).toHaveCount(0);
  const asked = await commands(page);
  expect(asked.filter((name) => name.startsWith("port_forward_saved"))).toEqual([]);
  expect(asked).not.toContain("port_forward_open");
  await page.mouse.move(700, 700);
  await tab.evaluate((element) => element.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: "test-results/m15-10-salvo-protegido.png" });
});

test("the saved port-forwards speak English", async ({ page }) => {
  await installFixture(page, "normal", {
    preferences: {
      language: "en",
      theme: "system",
      density: "compact",
      startScreen: "list",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: {},
      protection: {},
      forwards: [
        {
          id: "sf-1",
          label: "Web",
          context: PROD_A,
          namespace: "team-a",
          kind: "service",
          name: "web",
          remotePort: 80,
          localPort: 0,
          address: "127.0.0.1",
          follow: true,
        },
      ],
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Trust and connect" }).click();
  await page.getByRole("button", { name: "Port-forwards", exact: true }).click();
  const tab = forwardsTab(page);
  await expect(tab.getByRole("heading", { name: "Saved port-forwards" })).toBeVisible();
  await expect(tab).toContainText("never starts by itself");
  await expect(tab.getByRole("list", { name: "Saved port-forwards" })).toContainText(
    "follows the Service",
  );
  await tab.getByRole("button", { name: "Start the saved port-forward Web" }).click();
  const review = tab.getByRole("group", { name: "Start the saved port-forward Web" });
  await expect(review).toContainText("uid-web-abc");
  await expect(review.getByRole("button", { name: "Confirm and start" })).toBeDisabled();
});
