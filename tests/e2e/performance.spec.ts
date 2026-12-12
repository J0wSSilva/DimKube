import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import { installFixture, openSection } from "./fixture";

// The interface side of the performance budgets of the product - the app ready
// in 5 s without waiting for any cluster, a local search in 200 ms over 10,000 rows, and a
// windowed table that keeps the keyboard and the structure of a table. The IPC is the synthetic
// fixture with one answer replaced; every figure is also written to
// coverage/m12-02/frontend.jsonl. No cluster is involved.

const ROWS = 10_000;
const READY_BUDGET_MS = 5_000;
const SEARCH_BUDGET_MS = 200;

function record(measure: string, values: Record<string, unknown>) {
  fs.mkdirSync("coverage/m12-02", { recursive: true });
  fs.appendFileSync(
    "coverage/m12-02/frontend.jsonl",
    JSON.stringify({ measure, ...values, at: new Date().toISOString() }) + "\n",
  );
}

/** Replaces the answer to the Pod listing: `rows` synthetic Pods, or none ever when `never`. */
async function pods(page: Page, options: { rows: number } | { never: true }) {
  await page.addInitScript((options) => {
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
      if (command !== "list_resources" || request.kind !== "pods") return original(command, args);
      if ("never" in options) return new Promise(() => undefined);
      const names = ["web", "api", "worker", "batch", "cache"];
      return Promise.resolve(
        (request.contexts ?? []).map((context) => ({
          context,
          ok: true,
          denied: false,
          error: null,
          partial: false,
          continuation: null,
          rows: Array.from({ length: options.rows }, (_, index) => {
            const name = `${names[index % names.length]}-${String(index).padStart(5, "0")}`;
            return {
              reference: {
                connectionId: context,
                group: "",
                version: "v1",
                resource: "pods",
                namespace: "team-a",
                name,
                uid: `uid-${index}`,
              },
              uid: `uid-${index}`,
              name,
              namespace: "team-a",
              status: index % 7 === 0 ? "Pending" : "Running",
              detail: null,
              ready: "1/1",
              restarts: index % 11,
              ageSeconds: 60 + index,
            };
          }),
        })),
      );
    };
  }, options);
}

async function connect(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
}

/** Types into the search box like a person would and waits for the next painted frame. */
async function search(page: Page, text: string): Promise<number> {
  return page.evaluate(async (text) => {
    const input = document.querySelector<HTMLInputElement>(".toolbar__search")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    const started = performance.now();
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))),
    );
    return performance.now() - started;
  }, text);
}

const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

test("the interface is ready for use in under five seconds while no cluster ever answers @budget", async ({
  page,
}) => {
  await installFixture(page);
  await pods(page, { never: true });
  const started = Date.now();
  await page.goto("/");
  const connectButton = page.getByRole("button", { name: "Confiar e conectar" });
  await expect(connectButton).toBeEnabled();
  const ready = Date.now() - started;
  const paint = await page.evaluate(() =>
    Object.fromEntries(performance.getEntriesByType("paint").map((e) => [e.name, e.startTime])),
  );
  record("ready", { ms: ready, paint, server: "vite-preview", pendingClusters: 0 });
  expect(ready).toBeLessThan(READY_BUDGET_MS);

  // Connected, the cluster never answers: the table waits, the rest of the app does not.
  await connectButton.click();
  await expect(page.locator("table.resource-table[aria-busy='true']")).toBeVisible();
  const reaction = await page.evaluate(async () => {
    const started = performance.now();
    const search = document.querySelector<HTMLInputElement>(".toolbar__search")!;
    search.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(search, "x");
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))),
    );
    return performance.now() - started;
  });
  record("interaction-while-waiting", { ms: reaction });
  expect(reaction).toBeLessThan(SEARCH_BUDGET_MS);
});

test("a local search over 10,000 rows answers in under 200 ms and the table stays windowed @budget", async ({
  page,
}) => {
  await installFixture(page);
  await pods(page, { rows: ROWS });
  await connect(page);
  const rows = page.locator("tr.resource-table__row");
  await expect(rows.first()).toBeVisible();
  const table = page.locator("table.resource-table");
  await expect(table).toHaveAttribute("aria-rowcount", String(ROWS + 1));
  const inDom = await rows.count();
  expect(inDom).toBeGreaterThan(10);
  expect(inDom).toBeLessThan(120);

  const needles: [string, string][] = [
    ["narrow", "web-04217"],
    ["broad", "api"],
    ["every-row", "-"],
    ["nothing", "zzz-no-such-pod"],
    ["narrow-again", "worker-0042"],
  ];
  const figures: Record<string, number[]> = {};
  for (let round = 0; round < 6; round++) {
    for (const [label, needle] of needles) {
      (figures[label] ??= []).push(await search(page, needle));
      (figures["clear"] ??= []).push(await search(page, ""));
    }
  }
  const summary = Object.fromEntries(
    Object.entries(figures).map(([label, values]) => [
      label,
      { median: Number(median(values).toFixed(1)), max: Number(Math.max(...values).toFixed(1)) },
    ]),
  );
  record("search-10k", { rows: ROWS, inDom, ...summary });
  for (const [label, values] of Object.entries(figures))
    expect(median(values), label).toBeLessThan(SEARCH_BUDGET_MS);

  // And the result is right, not just fast.
  await search(page, "web-04215");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("web-04215");
  await search(page, "zzz-no-such-pod");
  await expect(page.getByText("Nenhum item corresponde aos filtros")).toBeVisible();
});

test("the windowed table scrolls through every row and keeps selection and keyboard by identity", async ({
  page,
}) => {
  await installFixture(page);
  await pods(page, { rows: 1_000 });
  await connect(page);
  const rows = page.locator("tr.resource-table__row");
  await expect(rows.first()).toContainText("web-00000");
  const wrap = page.locator(".resource-table__wrap");
  const names = () =>
    rows.evaluateAll((all) => all.map((row) => row.getAttribute("aria-rowindex")));

  // The row height the CSS gives is the one the arithmetic assumes.
  const height = await rows.first().evaluate((row) => row.getBoundingClientRect().height);
  expect(height).toBe(30);

  // Scrolling by the wheel renders the rows that come into view and drops the ones that left.
  await wrap.evaluate((element) => (element.scrollTop = 500 * 30));
  await expect(rows.filter({ hasText: "web-00500" })).toHaveCount(1);
  expect(await rows.filter({ hasText: "web-00000" }).count()).toBe(0);
  expect((await names()).length).toBeLessThan(120);

  // Keyboard: End goes to the last row, Home to the first, arrows move by one row.
  await rows.filter({ hasText: "web-00500" }).click();
  await page.keyboard.press("End");
  const lastFocused = await page.evaluate(() =>
    document.activeElement?.getAttribute("aria-rowindex"),
  );
  expect(lastFocused).toBe("1001");
  await page.keyboard.press("ArrowUp");
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-rowindex"))).toBe(
    "1000",
  );
  await page.keyboard.press("Home");
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-rowindex"))).toBe(
    "2",
  );
  await page.keyboard.press("ArrowDown");
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-rowindex"))).toBe(
    "3",
  );
  record("windowed-keyboard", { rowsInDom: (await names()).length, rowHeight: height });
});

/**
 * The log screen under an aggregated stream: the "backend" below answers a poll the moment a
 * line is due and never keeps more than its 5,000-line buffer, like the real one, at
 * `rate` lines per second spread over the origins the screen opened.
 */
async function streamLogs(page: Page, rate: number) {
  await page.addInitScript((rate) => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = internals.invoke;
    const stats = { polls: 0, lines: 0, lost: 0 };
    Object.assign(window, { __logStats: stats });
    let begun = 0;
    let delivered = 0;
    let origins = 1;
    internals.invoke = (command, args) => {
      if (command === "logs_start") {
        begun = performance.now();
        return (original(command, args) as Promise<{ sources: unknown[] }>).then((started) => {
          origins = started.sources.length;
          return started;
        });
      }
      if (command !== "logs_poll") return original(command, args);
      return new Promise((resolve) => {
        const answer = () => {
          const produced = Math.floor(((performance.now() - begun) * rate) / 1000);
          if (produced <= delivered) return setTimeout(answer, 1);
          const first = Math.max(delivered, produced - 5000);
          const lost = first - delivered;
          const lines = Array.from({ length: produced - first }, (_, k) => ({
            src: (first + k) % origins,
            text: `synthetic line ${first + k} with a moderate amount of text 0123456789`,
            notice: false,
          }));
          delivered = produced;
          stats.polls++;
          stats.lines += lines.length;
          stats.lost += lost;
          const live = { state: "streaming", message: null, reconnects: 0 };
          resolve({
            seq: produced,
            state: "streaming",
            message: null,
            sources: Array.from({ length: origins }, () => live),
            lines,
            lost,
            truncated: 0,
            closed: false,
          });
        };
        setTimeout(answer, 1);
      });
    };
  }, rate);
}

test("the log screen keeps up with 1,000 lines per second and stays bounded", async ({ page }) => {
  const seconds = Number(process.env.DIMKUBE_PERF_LOG_SECONDS ?? 20);
  test.setTimeout(seconds * 1000 + 60_000);
  await installFixture(page);
  await streamLogs(page, 1000);
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, "Logs");
  await page.getByRole("button", { name: "Carregar origens" }).click();
  await page.getByRole("button", { name: "Ler logs" }).click();
  const log = page.getByRole("log", { name: "Logs das origens" });
  await expect(log).toContainText("synthetic line");

  await page.evaluate(() => {
    const frames = { count: 0, worstGap: 0, last: performance.now() };
    const long = { count: 0, total: 0, worst: 0 };
    Object.assign(window, { __frames: frames, __long: long });
    const tick = (now: number) => {
      frames.count++;
      frames.worstGap = Math.max(frames.worstGap, now - frames.last);
      frames.last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        long.count++;
        long.total += entry.duration;
        long.worst = Math.max(long.worst, entry.duration);
      }
    }).observe({ entryTypes: ["longtask"] });
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const sample = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    const { metrics } = await cdp.send("Performance.getMetrics");
    const get = (name: string) => metrics.find((m) => m.name === name)?.value ?? 0;
    const page_ = await page.evaluate(() => ({
      stats: (window as unknown as { __logStats: object }).__logStats,
      frames: (window as unknown as { __frames: object }).__frames,
      long: (window as unknown as { __long: object }).__long,
      logChars: document.querySelector('[role="log"]')?.textContent?.length ?? 0,
    }));
    return {
      heapMiB: Number((get("JSHeapUsedSize") / 1048576).toFixed(1)),
      nodes: get("Nodes"),
      ...page_,
    };
  };
  const samples = [await sample()];
  const started = Date.now();
  while (Date.now() - started < seconds * 1000) {
    await page.waitForTimeout(Math.min(15_000, seconds * 1000 - (Date.now() - started)));
    samples.push(await sample());
  }
  const last = samples[samples.length - 1] as Awaited<ReturnType<typeof sample>> & {
    stats: { polls: number; lines: number; lost: number };
    frames: { count: number; worstGap: number };
    long: { count: number; total: number; worst: number };
  };
  const elapsed = (Date.now() - started) / 1000;
  record("logs-1000-per-second", {
    seconds: elapsed,
    samples,
    linesPerSecond: Math.round((last.stats.lines + last.stats.lost) / elapsed),
    framesPerSecond: Math.round(last.frames.count / elapsed),
  });
  // Bounded: the log element never holds more than the 5,000 lines the hook keeps.
  expect(last.logChars).toBeLessThan(5_000 * 120);
  expect(last.nodes).toBeLessThan(samples[0].nodes + 2_000);
  expect((last.stats.lines + last.stats.lost) / elapsed).toBeGreaterThan(800);
});
