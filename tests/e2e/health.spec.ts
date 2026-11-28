import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import { DEFAULT_PREFERENCES } from "../../src/lib/preferences-contract";
import type { PreferencesView } from "../../src/types";
import { installFixture, type FixtureWindow } from "./fixture";

// Health as a screen and as the start screen, in the browser. The IPC is the
// synthetic fixture ("health": `dev` answers at once with a few problems; `prod` answers its Pods only
// when the test releases them and is refused its Jobs). Nothing here touches a cluster. Figures are
// also written to coverage/mel-27/frontend.jsonl.

const SHOTS = "coverage/capturas/MEL-27";

function record(measure: string, values: Record<string, unknown>) {
  fs.mkdirSync("coverage/mel-27", { recursive: true });
  fs.appendFileSync(
    "coverage/mel-27/frontend.jsonl",
    JSON.stringify({ measure, ...values, at: new Date().toISOString() }) + "\n",
  );
}

const health = (extra: Partial<PreferencesView["preferences"]> = {}): Partial<PreferencesView> => ({
  preferences: { ...DEFAULT_PREFERENCES, ...extra },
});

const rail = (page: Page) => page.getByRole("listbox", { name: "Trilho de contextos" });
const tabNamed = (page: Page, name: RegExp) => page.getByRole("tab", { name });
const section = (page: Page, name: string) =>
  page.locator("section.health__context").filter({
    has: page.getByRole("heading", { level: 3, name: new RegExp(`^\\s*${name}\\s*$`) }),
  });
const stateOf = (page: Page, name: string) => section(page, name).locator(".health__state");

/** Trusts and selects both contexts, so the Health tab has two to read. */
async function connectBoth(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row").first()).toBeVisible();
  await rail(page).getByRole("option", { name: /^prod/ }).click();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
}

async function openHealth(page: Page) {
  await page.locator("#sidebar").getByRole("button", { name: "Saúde" }).click();
  await expect(page.getByRole("region", { name: "Saúde dos contextos" })).toBeVisible();
}

const release = (page: Page) =>
  page.evaluate(() => (window as unknown as { __releaseHealth: () => void }).__releaseHealth());

test("each context answers for itself: dev is read while prod waits, and prod then keeps its refusal in words", async ({
  page,
}) => {
  await installFixture(page, "health");
  await connectBoth(page);
  await openHealth(page);

  // dev is read in full and counts what it observed; prod is still being read.
  await expect(stateOf(page, "dev")).toHaveText("Lido");
  await expect(stateOf(page, "prod")).toHaveText("Consultando…");
  await expect(section(page, "dev").locator(".health__counts")).toHaveText(
    "5 objetos com problema observado: 4 com erro, 1 com aviso, 0 só com informação.",
  );
  await expect(section(page, "prod").getByText(/Aguardando resposta de: Pods\./)).toBeVisible();
  await expect(section(page, "prod").locator(".health__counts")).toHaveCount(0);
  await expect(section(page, "prod").locator(".health__none")).toHaveCount(0);
  const topBefore = await section(page, "dev").evaluate((node) => node.getBoundingClientRect().top);
  await page.screenshot({ path: `${SHOTS}/saude-um-contexto-ainda-consultando.png` });

  await release(page);
  await expect(stateOf(page, "prod")).toHaveText("Lido em parte");
  const prod = section(page, "prod");
  await expect(prod.getByText(/O cluster negou a leitura de: Jobs\./)).toBeVisible();
  await expect(
    prod.getByText(/Lido por completo, em todos os namespaces: Nodes, Pods/),
  ).toBeVisible();
  await expect(prod.locator(".health__counts")).toContainText("1 objeto com problema observado");
  // What is above does not move while the other context answers.
  const topAfter = await section(page, "dev").evaluate((node) => node.getBoundingClientRect().top);
  expect(Math.abs(topAfter - topBefore)).toBeLessThan(0.5);
  await page.screenshot({ path: `${SHOTS}/saude-por-contexto.png` });
  record("two-contexts", { topBefore, topAfter });
});

test("the namespaces count by severity and the list opens by keyboard, with the observed apart from the hypothesis", async ({
  page,
}) => {
  await installFixture(page, "health");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await openHealth(page);
  const dev = section(page, "dev");
  await expect(stateOf(page, "dev")).toHaveText("Lido");
  const rows = dev.locator("table.health__namespaces tbody tr");
  // team-a: two errors (a crash loop and a failed Pod) and the degraded Deployment; team-b: one warning.
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).locator("th")).toHaveText("team-a");
  await expect(rows.nth(0).locator("td").nth(0)).toHaveText("3");
  await expect(rows.nth(1).locator("th")).toHaveText("team-b");
  await expect(rows.nth(1).locator("td").nth(1)).toHaveText("1");
  await expect(rows.nth(2).locator("th")).toHaveText("Sem namespace (nodes)");

  // By keyboard: Tab to the first button of the table, Enter opens, Enter closes.
  const first = rows.nth(0).getByRole("button");
  await first.focus();
  await expect(first).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(first).toHaveAttribute("aria-expanded", "true");
  await expect(first).toBeFocused();
  const list = dev.getByRole("region", { name: "Lista de problemas: team-a em dev" });
  await expect(list.getByRole("article")).toHaveCount(3);

  const crash = list.getByRole("article", { name: "Pods team-a/api-7d9" });
  await expect(crash.getByText("Um container informa o motivo CrashLoopBackOff.")).toBeVisible();
  await expect(crash.getByRole("cell", { name: "status.phase" }).first()).toBeVisible();
  await expect(
    crash.getByRole("cell", { name: "status.containerStatuses[].restartCount" }),
  ).toBeVisible();
  const hypothesis = crash.locator(".health__hypothesis");
  await expect(hypothesis).toHaveCount(1);
  await expect(
    hypothesis.getByRole("heading", { name: "Hipótese (não confirmada)" }),
  ).toBeVisible();
  await expect(hypothesis).toContainText("pode estar falhando");
  // The hypothesis is drawn apart (dashed edge) and below the observed fields; the observed fields are not.
  const styles = await crash.evaluate((article) => {
    const hyp = article.querySelector(".health__hypothesis")!;
    const observed = article.querySelector(".health__findings table")!;
    return {
      hypothesisBorder: getComputedStyle(hyp).borderTopStyle,
      observedBorder: getComputedStyle(observed).borderTopStyle,
      hypothesisBelow: hyp.getBoundingClientRect().top >= observed.getBoundingClientRect().bottom,
    };
  });
  expect(styles.hypothesisBorder).toBe("dashed");
  expect(styles.observedBorder).not.toBe("dashed");
  expect(styles.hypothesisBelow).toBe(true);
  // A failed Pod has a reported phase and no explanation made up for it.
  const failed = list.getByRole("article", { name: "Pods team-a/worker-1" });
  await expect(failed.getByText("O Pod está na fase Failed.")).toBeVisible();
  await expect(failed.locator(".health__hypothesis")).toHaveCount(0);
  // The Deployment's row says "Degradado"; its hypothesis is the generic, unconfirmed one.
  await expect(list.getByRole("article", { name: "Deployments team-a/api" })).toContainText(
    "O Deployment informa o estado Degradado.",
  );
  await page.screenshot({ path: `${SHOTS}/saude-lista-de-problemas.png` });

  // Closing it by keyboard leaves the table as it was.
  await page.keyboard.press("Enter");
  await expect(first).toHaveAttribute("aria-expanded", "false");
  await expect(list).toHaveCount(0);
});

test("opening an object from the list opens its tab, where the full problems panel is", async ({
  page,
}) => {
  await installFixture(page, "health");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await openHealth(page);
  const dev = section(page, "dev");
  await dev.getByRole("button", { name: /Ver problemas team-a/ }).click();
  await dev.getByRole("button", { name: "Abrir Pods team-a/worker-1" }).click();
  await expect(tabNamed(page, /pods\/worker-1/)).toHaveAttribute("aria-selected", "true");
});

test("the start screen: the list by default, Health when chosen, and the choice survives a reload", async ({
  page,
}) => {
  const backend = await installFixture(page, "health");
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(tabNamed(page, /^Pods/)).toHaveAttribute("aria-selected", "true");
  await expect(tabNamed(page, /^Saúde/)).toHaveCount(0);

  await page.getByRole("button", { name: "Preferências" }).click();
  const group = page.getByRole("group", { name: "Tela inicial" });
  await expect(group.getByRole("radio", { name: "Lista de recursos" })).toBeChecked();
  await group.getByRole("radio", { name: "Saúde" }).check();
  await expect.poll(() => backend.state.preferences.startScreen).toBe("health");
  await page.keyboard.press("Escape");

  // The choice is for the next run: this one is not moved.
  await expect(tabNamed(page, /^Pods/)).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await expect(tabNamed(page, /^Saúde/)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "Saúde dos contextos" })).toBeVisible();
  // The list is still a tab away, with the same name it always had.
  await tabNamed(page, /^Pods/).click();
  await expect(tabNamed(page, /^Pods/)).toHaveAttribute("aria-selected", "true");
});

test("it opens on Health from the start and reads only what is trusted", async ({ page }) => {
  await installFixture(page, "health", health({ startScreen: "health" }));
  await page.goto("/");
  await expect(tabNamed(page, /^Saúde/)).toHaveAttribute("aria-selected", "true");
  // Nothing is trusted yet, so nothing is read: the screen says so instead of an empty page.
  await expect(page.getByText(/Nenhum contexto selecionado e confiável/)).toBeVisible();
  const asked = await page.evaluate(
    () =>
      (window as unknown as FixtureWindow).__fixtureRequests.filter(
        (request) => request.command === "list_resources",
      ).length,
  );
  expect(asked).toBe(0);
  await page.getByRole("button", { name: "Ir para a lista de recursos" }).click();
  await expect(tabNamed(page, /^Pods/)).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await tabNamed(page, /^Saúde/).click();
  await expect(stateOf(page, "dev")).toHaveText("Lido");
  await page.screenshot({ path: `${SHOTS}/saude-tela-inicial.png` });
});

test("the screen keeps the page still: no sideways scroll, no page scroll, and the type is the scale's", async ({
  page,
}) => {
  await installFixture(page, "health");
  await connectBoth(page);
  await openHealth(page);
  await expect(stateOf(page, "dev")).toHaveText("Lido");
  await section(page, "dev").getByRole("button", { name: "Ver todos os problemas de dev" }).click();
  await release(page);
  await expect(stateOf(page, "prod")).toHaveText("Lido em parte");
  const metrics = await page.evaluate(() => {
    const scale = new Set(
      ["--fs-xs", "--fs-sm", "--fs-code", "--fs-md", "--fs-base", "--fs-lg", "--fs-xl"].map(
        (token) => {
          const probe = document.createElement("span");
          probe.style.fontSize = `var(${token})`;
          document.body.append(probe);
          const size = getComputedStyle(probe).fontSize;
          probe.remove();
          return size;
        },
      ),
    );
    const sizes = new Set<string>();
    for (const element of document.querySelectorAll(".health, .health *"))
      if (element.childNodes.length && element.textContent?.trim())
        sizes.add(getComputedStyle(element).fontSize);
    const host = document.querySelector(".main__detail-host > .health") as HTMLElement;
    return {
      scale: [...scale],
      sizes: [...sizes],
      pageScrollX: document.documentElement.scrollWidth - window.innerWidth,
      pageScrollY: document.documentElement.scrollHeight - window.innerHeight,
      hostScrolls: host.scrollHeight >= host.clientHeight,
      bodyOverflow: getComputedStyle(document.body).overflow,
    };
  });
  for (const size of metrics.sizes) expect(metrics.scale, `font-size ${size}`).toContain(size);
  expect(metrics.pageScrollX).toBeLessThanOrEqual(0);
  expect(metrics.pageScrollY).toBeLessThanOrEqual(0);
  expect(metrics.hostScrolls).toBe(true);
  record("layout", metrics);
});

test("the table of the list keeps its row height after Health was open, in both densities", async ({
  page,
}) => {
  for (const [density, height] of [
    ["compact", 30],
    ["comfortable", 38],
  ] as const) {
    await installFixture(page, "health", health({ density }));
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    const rowHeight = () =>
      page
        .locator("tr.resource-table__row")
        .first()
        .evaluate((row) => row.getBoundingClientRect().height);
    await expect(page.locator("tr.resource-table__row").first()).toBeVisible();
    expect(await rowHeight()).toBe(height);
    await openHealth(page);
    await expect(stateOf(page, "dev")).toHaveText("Lido");
    await tabNamed(page, /^Pods/).click();
    expect(await rowHeight()).toBe(height);
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--row-h"),
      ),
    ).toBe(`${height}px`);
  }
});

/** Contrast of the text of one element against the first opaque background above it. */
async function contrastOf(page: Page, selector: string): Promise<number> {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const parse = (color: string) => color.match(/[\d.]+/g)!.map(Number);
      const luminance = ([r, g, b]: number[]) => {
        const lin = (value: number) => {
          const unit = value / 255;
          return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      };
      let node: Element | null = element;
      let background = [0, 0, 0];
      while (node) {
        const value = parse(getComputedStyle(node).backgroundColor);
        if (value.length === 3 || (value.length === 4 && value[3] === 1)) {
          background = value.slice(0, 3);
          break;
        }
        node = node.parentElement;
      }
      const text = parse(getComputedStyle(element).color).slice(0, 3);
      const [a, b] = [luminance(text), luminance(background)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    });
}

for (const theme of ["dark", "light", "brown", "contrast"] as const) {
  test(`the words of the screen read at 4.5:1 in the ${theme} theme (7:1 in the high-contrast one)`, async ({
    page,
  }) => {
    await installFixture(page, "health", health({ theme }));
    await connectBoth(page);
    await openHealth(page);
    await expect(stateOf(page, "dev")).toHaveText("Lido");
    await section(page, "dev")
      .getByRole("button", { name: "Ver todos os problemas de dev" })
      .click();
    await release(page);
    await expect(stateOf(page, "prod")).toHaveText("Lido em parte");
    const need = theme === "contrast" ? 7 : 4.5;
    const seen: Record<string, number> = {};
    for (const selector of [
      ".health h2",
      ".health__context h3",
      ".health__state",
      ".health__counts",
      ".health__coverage li[data-coverage='read']",
      ".health__coverage li[data-coverage='denied']",
      ".health__label",
      ".health__item .health__findings p",
      ".health__hypothesis p",
      ".health__namespaces thead th",
      ".health__item th",
    ]) {
      seen[selector] = await contrastOf(page, selector);
      expect(seen[selector], `${selector} in ${theme}`).toBeGreaterThanOrEqual(need);
    }
    record("contrast", { theme, need, ...seen });
    await page.screenshot({ path: `${SHOTS}/saude-tema-${theme}.png` });
  });
}

// The budgets of the screen, measured here and written to coverage/mel-27/frontend.jsonl.
const MANY_NAMESPACES = 5_000;
const OPEN_BUDGET_MS = 1_500;
const DOM_BUDGET = 8_000;

test(`a context with ${MANY_NAMESPACES} namespaces in trouble is read, listed in 200 lines, and the keyboard stays fast`, async ({
  page,
}) => {
  await installFixture(page, "health");
  await page.addInitScript((count) => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = internals.invoke;
    internals.invoke = (command, args) => {
      const request = (args?.request ?? {}) as { kind?: string; contexts?: string[] };
      const lane = (args?.ticket as { lane?: string } | undefined)?.lane;
      if (command === "list_resources" && lane === "health" && request.kind === "pods") {
        const context = request.contexts![0];
        return Promise.resolve([
          {
            context,
            ok: true,
            rows: Array.from({ length: count }, (_, index) => ({
              reference: {
                connectionId: context,
                group: "",
                version: "v1",
                resource: "pods",
                namespace: `ns-${String(index).padStart(5, "0")}`,
                name: `pod-${index}`,
                uid: `uid-${index}`,
              },
              uid: `uid-${index}`,
              name: `pod-${index}`,
              namespace: `ns-${String(index).padStart(5, "0")}`,
              status: "Failed",
              detail: null,
              ready: null,
              restarts: null,
              ageSeconds: 10,
            })),
            error: null,
            partial: false,
            denied: false,
            continuation: null,
          },
        ]);
      }
      return original(command, args);
    };
  }, MANY_NAMESPACES);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row").first()).toBeVisible();
  await page.locator("#sidebar").getByRole("button", { name: "Saúde" }).click();
  const started = Date.now();
  await expect(stateOf(page, "dev")).toHaveText("Lido");
  await expect(section(page, "dev").locator(".health__namespaces tbody tr")).toHaveCount(200);
  const opened = Date.now() - started;
  // The 5 000 of the Pods plus the ones the fixture adds (a Deployment, and the node with no namespace).
  await expect(
    section(page, "dev").getByText(/Mostrando 200 de 5002 namespaces, os mais graves primeiro./),
  ).toBeVisible();
  await section(page, "dev").getByRole("button", { name: "Ver todos os problemas de dev" }).click();
  await expect(section(page, "dev").getByRole("article")).toHaveCount(200);
  const nodes = await page.locator(".health *").count();
  // A key on a button of the table answers inside a frame or two.
  const toggle = section(page, "dev")
    .locator(".health__namespaces tbody tr")
    .nth(5)
    .getByRole("button");
  await toggle.focus();
  const key = await page.evaluate(async () => {
    const started = performance.now();
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))),
    );
    return performance.now() - started;
  });
  record("many-namespaces", { namespaces: MANY_NAMESPACES, opened, nodes, key });
  expect(opened).toBeLessThan(OPEN_BUDGET_MS);
  expect(nodes).toBeLessThan(DOM_BUDGET);
  expect(key).toBeLessThan(200);
  await page.screenshot({ path: `${SHOTS}/saude-5000-namespaces.png` });
});
