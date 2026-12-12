import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import { installFixture, type FixtureWindow } from "./fixture";

// The states of the list while the contexts answer and the budgets for them.
// The IPC is the synthetic fixture with some answers replaced; every figure is also written to
// coverage/m15-11/frontend.jsonl. No cluster is involved.

const SHOTS = "coverage/capturas/M15";
/** The rows, the header and the toolbar may not move more than this (pixels) while the list fills. */
const SHIFT_BUDGET_PX = 0.5;
/** Layout-shift score (CLS) allowed from the moment the table first shows; Web Vitals call 0.1 good. */
const CLS_BUDGET = 0.01;
/** A namespace menu over thousands of names opens, and a key moves in it, inside this many ms. */
const MENU_OPEN_BUDGET_MS = 200;
const MENU_STEP_BUDGET_MS = 100;
const NAMESPACES = 5_000;
/** The rows of the first context are on screen, with the other never answering, inside this. */
const FIRST_ROWS_BUDGET_MS = 1_500;
const SEARCH_BUDGET_MS = 200;

function record(measure: string, values: Record<string, unknown>) {
  fs.mkdirSync("coverage/m15-11", { recursive: true });
  fs.appendFileSync(
    "coverage/m15-11/frontend.jsonl",
    JSON.stringify({ measure, ...values, at: new Date().toISOString() }) + "\n",
  );
}

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/** Layout-shift entries, with the moment the table first exists in the page. */
async function watchShifts(page: Page) {
  await page.addInitScript(() => {
    const state = { first: 0, entries: [] as { value: number; at: number }[] };
    Object.assign(window, { __shifts: state });
    new MutationObserver(() => {
      if (!state.first && document.querySelector("table.resource-table"))
        state.first = performance.now();
    }).observe(document, { childList: true, subtree: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as {
        value: number;
        startTime: number;
        hadRecentInput: boolean;
      }[])
        if (!entry.hadRecentInput) state.entries.push({ value: entry.value, at: entry.startTime });
    }).observe({ type: "layout-shift", buffered: true });
  });
}

const shiftsSinceTable = (page: Page) =>
  page.evaluate(() => {
    const state = (
      window as unknown as { __shifts: { first: number; entries: { value: number; at: number }[] } }
    ).__shifts;
    return state.entries
      .filter((entry) => entry.at >= state.first)
      .reduce((a, e) => a + e.value, 0);
  });

const geometry = (page: Page) =>
  page.evaluate(() => {
    const top = (selector: string) =>
      document.querySelector(selector)?.getBoundingClientRect().top ?? Number.NaN;
    return {
      toolbar: top(".toolbar"),
      header: top("table.resource-table thead"),
      firstRow: top("table.resource-table tbody tr"),
      rowHeight:
        document.querySelector("table.resource-table tbody tr")?.getBoundingClientRect().height ??
        Number.NaN,
      skeleton: document.querySelectorAll("tr.resource-table__skeleton").length,
    };
  });

async function openWithSlowPeer(page: Page) {
  await installFixture(page, "slow-peer");
  await page.goto("/");
  const menu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Contextos", exact: true }) });
  await menu.getByRole("button").first().click();
  await menu.getByRole("button", { name: /fixture-b/ }).click();
}

/** The Pod listing never answers, so the skeleton stays on screen. */
async function podsNeverAnswer(page: Page) {
  await page.addInitScript(() => {
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } })
      .__TAURI_INTERNALS__;
    const original = internals.invoke;
    internals.invoke = (command, args) => {
      const request = (args?.request ?? {}) as { kind?: string };
      if (command === "list_resources" && request.kind === "pods")
        return new Promise(() => undefined);
      return original(command, args);
    };
  });
}

/** `count` synthetic namespaces for every context that asks for the list of namespaces. */
async function manyNamespaces(page: Page, count: number) {
  await page.addInitScript((count) => {
    const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } })
      .__TAURI_INTERNALS__;
    const original = internals.invoke;
    internals.invoke = (command, args) => {
      const request = (args?.request ?? {}) as { kind?: string; contexts?: string[] };
      if (command !== "list_resources" || request.kind !== "namespaces")
        return original(command, args);
      return Promise.resolve(
        (request.contexts ?? []).map((context) => ({
          context,
          ok: true,
          denied: false,
          error: null,
          partial: false,
          continuation: null,
          rows: Array.from({ length: count }, (_, index) => {
            const name = `ns-${String(index).padStart(5, "0")}`;
            return {
              reference: {
                connectionId: context,
                group: "",
                version: "v1",
                resource: "namespaces",
                namespace: null,
                name,
                uid: `ns-uid-${index}`,
              },
              uid: `ns-uid-${index}`,
              name,
              namespace: null,
              status: "Active",
              detail: null,
              ready: null,
              restarts: null,
              ageSeconds: 100 + index,
            };
          }),
        })),
      );
    };
  }, count);
}

const frame = (page: Page) =>
  page.evaluate(async () => {
    const started = performance.now();
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))),
    );
    return performance.now() - started;
  });

test("the list holds its place while the contexts answer one by one", async ({ page }) => {
  await watchShifts(page);
  await openWithSlowPeer(page);
  await page.getByRole("button", { name: "Confiar e conectar" }).click();

  // Phase 1: the skeleton, no context has answered yet.
  await page.locator("table.resource-table").waitFor();
  const skeleton = await geometry(page);
  // Phase 2: the first context answered, the slow one is still pending.
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  const partial = await geometry(page);
  await expect(page.locator(".context-dock .context-waiting")).toContainText("prod");
  await page.screenshot({ path: `${SHOTS}/m15-11-uma-resposta-outra-pendente.png` });
  // Phase 3: everything answered, the notice is gone.
  await page.evaluate(() => (window as unknown as FixtureWindow).__releaseFixture());
  await expect(page.getByRole("cell", { name: "pod-from-b", exact: true })).toBeVisible();
  await expect(page.locator(".context-waiting")).toHaveCount(0);
  await page.waitForTimeout(300);
  const done = await geometry(page);
  await page.screenshot({ path: `${SHOTS}/m15-11-todos-responderam.png` });
  const cls = await shiftsSinceTable(page);

  record("layout-stability", { skeleton, partial, done, clsSinceTable: cls });
  for (const key of ["toolbar", "header", "firstRow"] as const) {
    expect(Math.abs(partial[key] - skeleton[key]), `${key} skeleton to partial`).toBeLessThan(
      SHIFT_BUDGET_PX,
    );
    expect(Math.abs(done[key] - skeleton[key]), `${key} skeleton to done`).toBeLessThan(
      SHIFT_BUDGET_PX,
    );
  }
  // A placeholder row is as tall as a real one.
  expect(skeleton.skeleton).toBeGreaterThan(8);
  expect(partial.rowHeight).toBe(30);
  expect(cls).toBeLessThan(CLS_BUDGET);
});

test("the contexts that answered are on screen at once and the keyboard is never held up", async ({
  page,
}) => {
  await openWithSlowPeer(page);
  const started = Date.now();
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  const firstRows = Date.now() - started;
  await expect(page.locator(".context-waiting")).toContainText("prod");

  // Typing and switching the kind of resource answer while the peer is still pending.
  const typed = await page.evaluate(async () => {
    const input = document.querySelector<HTMLInputElement>(".toolbar__search")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const begun = performance.now();
    setter.call(input, "pod-from");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))),
    );
    return performance.now() - begun;
  });
  record("first-rows-with-a-peer-pending", { firstRowsMs: firstRows, typedMs: typed });
  expect(firstRows).toBeLessThan(FIRST_ROWS_BUDGET_MS);
  expect(typed).toBeLessThan(SEARCH_BUDGET_MS);
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Cancelar espera" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".context-waiting")).toHaveCount(0);
  await expect(page.getByRole("cell", { name: "pod-from-a", exact: true })).toBeVisible();
});

test("a namespace menu over thousands of names stays a window and keeps the keyboard @budget", async ({
  page,
}) => {
  await installFixture(page);
  await manyNamespaces(page, NAMESPACES);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row").first()).toBeVisible();

  const namespaceMenu = page
    .locator("section.menu")
    .filter({ has: page.getByRole("heading", { name: "Namespace", exact: true }) });
  // The time is read in the page, from the click to the frame that shows the first name: timed from
  // here it would also count the round trips of the test driver and the intervals at which it
  // looks again (100, 250, 500 ms), which on a slow runner alone are most of the budget.
  await page.evaluate(() => {
    const w = window as unknown as { __menuOpenMs: Promise<number> };
    w.__menuOpenMs = new Promise<number>((resolve) => {
      document.addEventListener(
        "click",
        () => {
          const begun = performance.now();
          const look = () => {
            if (document.querySelector(".menu__list button[data-index]")) {
              requestAnimationFrame(() => resolve(performance.now() - begun));
            } else {
              requestAnimationFrame(look);
            }
          };
          look();
        },
        { capture: true, once: true },
      );
    });
  });
  await namespaceMenu.getByRole("button").first().click();
  const items = namespaceMenu.locator(".menu__list button[data-index]");
  await expect(items.first()).toBeVisible();
  const openMs = Math.round(
    await page.evaluate(
      () => (window as unknown as { __menuOpenMs: Promise<number> }).__menuOpenMs,
    ),
  );
  const group = namespaceMenu.getByRole("group");
  await expect(group).toHaveAttribute("aria-label", new RegExp(String(NAMESPACES)));
  const inDom = await items.count();
  expect(inDom).toBeGreaterThan(5);
  expect(inDom).toBeLessThan(60);
  const totalHeight = await page.locator(".menu__list").evaluate((element) => element.scrollHeight);
  await page.screenshot({ path: `${SHOTS}/m15-11-menu-de-namespaces-em-janela.png` });

  // The keyboard walks the whole list from one tab stop; each step is a frame, not a rebuild.
  await items.first().focus();
  const steps: number[] = [];
  for (let step = 0; step < 40; step++) {
    const begun = Date.now();
    await page.keyboard.press("PageDown");
    steps.push(Date.now() - begun);
  }
  await page.keyboard.press("End");
  await expect(page.locator(".menu__list button[data-index]:focus")).toHaveText(
    `ns-${String(NAMESPACES - 1).padStart(5, "0")}`,
  );
  const afterEnd = await items.count();
  const stepFrame = await frame(page);
  const stops = await page.locator(".menu__list button[data-index][tabindex='0']").count();
  expect(stops).toBe(1);
  expect(afterEnd).toBeLessThan(60);
  steps.sort((a, b) => a - b);
  const stepMedian = steps[Math.floor(steps.length / 2)];
  record("namespace-menu", {
    names: NAMESPACES,
    openMs,
    rowsInDom: inDom,
    rowsInDomAtEnd: afterEnd,
    scrollHeight: totalHeight,
    pageDownMedianMs: stepMedian,
    pageDownMaxMs: steps[steps.length - 1],
    frameAfterEndMs: stepFrame,
  });
  expect(openMs).toBeLessThan(MENU_OPEN_BUDGET_MS);
  expect(stepMedian).toBeLessThan(MENU_STEP_BUDGET_MS);

  // Enter on the last name picks it, like a click on any other menu.
  await page.keyboard.press("Enter");
  await expect(page.locator(".toolbar__title h1")).toContainText(
    `ns-${String(NAMESPACES - 1).padStart(5, "0")}`,
  );

  // Searching narrows to a plain list again, and still counts.
  await namespaceMenu.getByRole("button").first().click();
  await page.getByRole("searchbox", { name: "Buscar namespace" }).fill("ns-0421");
  await expect(namespaceMenu.getByRole("group")).toHaveCount(0);
  await expect(namespaceMenu.getByRole("button", { name: /^ns-0421/ })).toHaveCount(10);
});

test("the placeholder only changes opacity, and stands still when motion is reduced", async ({
  page,
}) => {
  await installFixture(page);
  await podsNeverAnswer(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(
    page.locator("table.resource-table[aria-busy='true'] .skeleton").first(),
  ).toBeVisible();

  // Motion allowed: one running animation per placeholder, and the only property it moves is opacity,
  // which the browser draws without layout and without paint.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const moving = await page.evaluate(() => {
    const target = document.querySelector(".skeleton")!;
    const animations = target.getAnimations();
    const properties = new Set<string>();
    for (const animation of animations)
      for (const keyframe of (animation.effect as KeyframeEffect).getKeyframes())
        for (const key of Object.keys(keyframe))
          if (!["offset", "easing", "composite", "computedOffset"].includes(key))
            properties.add(key);
    return {
      animations: animations.length,
      properties: [...properties],
      all: document.getAnimations().length,
    };
  });
  expect(moving.animations).toBe(1);
  expect(moving.properties).toEqual(["opacity"]);

  // Motion reduced: nothing moves on the page at all.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForTimeout(100);
  const still = await page.evaluate(() => ({
    running: document.getAnimations().filter((a) => a.playState === "running").length,
    name: getComputedStyle(document.querySelector(".skeleton")!).animationName,
    opacity: getComputedStyle(document.querySelector(".skeleton")!).opacity,
  }));
  record("placeholder-motion", { moving, still });
  expect(still.running).toBe(0);
  expect(still.name).toBe("none");
  expect(Number(still.opacity)).toBeGreaterThan(0.5);
  await page.screenshot({ path: `${SHOTS}/m15-11-esqueleto-sem-movimento.png` });
});
