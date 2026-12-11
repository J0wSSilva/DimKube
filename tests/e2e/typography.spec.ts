import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import { DEFAULT_PREFERENCES } from "../../src/lib/preferences-contract";
import { installFixture } from "./fixture";

// The bundled font, the type scale and the density of the tables, measured
// in the browser. The fixture plays the IPC with synthetic data; nothing here touches a cluster.
// Figures are also written to coverage/mel-25/frontend.jsonl.

const SHOTS = "coverage/capturas/MEL-25";
const SCALE_PX = [11, 12, 12.5, 13, 14, 16, 20];
const ROWS = { compact: 30, comfortable: 38 } as const;

function record(measure: string, values: Record<string, unknown>) {
  fs.mkdirSync("coverage/mel-25", { recursive: true });
  fs.appendFileSync(
    "coverage/mel-25/frontend.jsonl",
    JSON.stringify({ measure, ...values, at: new Date().toISOString() }) + "\n",
  );
}

/** Replaces the answer to the Pod listing with `rows` synthetic Pods. */
async function pods(page: Page, rows: number) {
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
      if (command !== "list_resources" || request.kind !== "pods") return original(command, args);
      const names = ["web", "api", "worker", "batch", "cache"];
      return Promise.resolve(
        (request.contexts ?? []).map((context) => ({
          context,
          ok: true,
          denied: false,
          error: null,
          partial: false,
          continuation: null,
          rows: Array.from({ length: count }, (_, index) => {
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
  }, rows);
}

async function connect(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row").first()).toBeVisible();
}

const dialog = (page: Page) => page.getByRole("dialog", { name: "Preferências" });
const root = (page: Page) => page.locator("html");

/** Every request that is not the app's own (the antivirus of this machine injects scripts into Edge). */
function watchOutside(page: Page) {
  const outside: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!/^(https?|wss?|ftp):/.test(url)) return;
    const { host } = new URL(url);
    if (host === "127.0.0.1:1425" || host.endsWith(".kaspersky-labs.com")) return;
    outside.push(url);
  });
  return outside;
}

async function chooseDensity(page: Page, name: "Compacta" | "Confortável") {
  if (!(await dialog(page).isVisible())) await page.keyboard.press("Control+Comma");
  await expect(dialog(page)).toBeVisible();
  await dialog(page)
    .getByRole("group", { name: "Densidade das tabelas" })
    .getByRole("radio", { name })
    .check();
}

const rowHeights = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("table.resource-table tbody tr.resource-table__row")]
      .slice(0, 12)
      .map((row) => row.getBoundingClientRect().height),
  );

test("Open Sans is drawn from the app's own files: four faces load, none from another address", async ({
  page,
}) => {
  const outside = watchOutside(page);
  const fontRequests: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "font") fontRequests.push(request.url());
  });
  await installFixture(page);
  await connect(page);
  const state = await page.evaluate(async () => {
    await document.fonts.ready;
    const faces = [...document.fonts].map((face) => ({
      family: face.family.replace(/"/g, ""),
      weight: face.weight,
      status: face.status,
    }));
    return {
      faces,
      body: getComputedStyle(document.body).fontFamily,
      checks: ["400", "500", "600", "700"].map((weight) =>
        document.fonts.check(`${weight} 14px "Open Sans"`),
      ),
    };
  });
  expect(state.body).toMatch(/^"?Open Sans"?, /);
  expect(state.faces.map((face) => face.family)).toEqual(Array(4).fill("Open Sans"));
  expect(state.faces.map((face) => face.weight).sort()).toEqual(["400", "500", "600", "700"]);
  expect(state.checks).toEqual([true, true, true, true]);
  // What the screen uses is loaded: the regular and the bold of the table and its header.
  const loaded = state.faces.filter((face) => face.status === "loaded").map((face) => face.weight);
  expect(loaded).toContain("400");
  expect(loaded.length).toBeGreaterThanOrEqual(2);
  // Every font file asked for came from the app's own address.
  expect(fontRequests.length).toBeGreaterThan(0);
  for (const url of fontRequests) expect(new URL(url).origin, url).toBe("http://127.0.0.1:1425");
  expect(outside, `requests outside the app: ${outside.join(", ")}`).toEqual([]);
  record("font", {
    faces: state.faces.length,
    loaded: loaded.length,
    fontRequests: fontRequests.length,
  });
});

test("every piece of text on screen is drawn at a size of the scale, none below 11 px, in the app and in the dialog", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  const measure = () =>
    page.evaluate(() => {
      const sizes = new Map<number, { count: number; who: string[] }>();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;
        const element = node.parentElement;
        if (!element) continue;
        const style = getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const size = parseFloat(style.fontSize);
        const found = sizes.get(size) ?? { count: 0, who: [] };
        found.count += 1;
        const who =
          element.tagName.toLowerCase() +
          (element.className ? "." + String(element.className).split(" ")[0] : "");
        if (found.who.length < 4 && !found.who.includes(who)) found.who.push(who);
        sizes.set(size, found);
      }
      return [...sizes.entries()];
    });
  const seen = new Map<number, number>();
  const offenders = new Map<number, string[]>();
  const take = async () => {
    for (const [size, { count, who }] of await measure()) {
      seen.set(size, (seen.get(size) ?? 0) + count);
      offenders.set(size, [...(offenders.get(size) ?? []), ...who]);
    }
  };
  await take();
  await page.keyboard.press("Control+Comma");
  await expect(dialog(page)).toBeVisible();
  await take();
  const sizes = [...seen.keys()].sort((a, b) => a - b);
  expect(sizes.length).toBeGreaterThan(3);
  for (const size of sizes)
    expect(
      SCALE_PX,
      `${size}px is not a step of the scale (${(offenders.get(size) ?? []).join(", ")})`,
    ).toContain(size);
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(11);
  // The table text and the body text are the ones the scale says.
  const named = await page.evaluate(() => {
    const px = (selector: string) => {
      const element = document.querySelector(selector);
      return element ? parseFloat(getComputedStyle(element).fontSize) : NaN;
    };
    return {
      body: px("body"),
      header: px(".resource-table th"),
    };
  });
  expect(named).toEqual({ body: 14, header: 12 });
  // The screen uses the steps of a working window, not one size: the table, the controls and the titles.
  for (const size of [12, 13, 14, 16]) expect(sizes, `no text at ${size}px`).toContain(size);
  record("scale", { sizes: Object.fromEntries(seen) });
});

test("the scale follows the size the browser is set to: it is in rem, not in pixels", async ({
  page,
}) => {
  await installFixture(page);
  await connect(page);
  const at = (size: string) =>
    page.evaluate((fontSize) => {
      document.documentElement.style.fontSize = fontSize;
      const px = (selector: string) =>
        parseFloat(getComputedStyle(document.querySelector(selector)!).fontSize);
      const found = { body: px("body"), header: px(".resource-table th") };
      document.documentElement.style.fontSize = "";
      return found;
    }, size);
  expect(await at("16px")).toEqual({ body: 14, header: 12 });
  expect(await at("20px")).toEqual({ body: 17.5, header: 15 });
  expect(await at("12px")).toEqual({ body: 10.5, header: 9 });
});

for (const [density, name] of [
  ["compact", "Compacta"],
  ["comfortable", "Confortável"],
] as const) {
  test(`${density}: no row of the list is shorter than ${ROWS[density]} px, the text fits in it and the header is the same in both`, async ({
    page,
  }) => {
    await installFixture(page);
    await pods(page, 12);
    await connect(page);
    if (density === "comfortable") await chooseDensity(page, name);
    await expect(root(page)).toHaveAttribute("data-density", density);
    if (density === "comfortable") await page.keyboard.press("Escape");
    const heights = await rowHeights(page);
    expect(heights.length).toBe(12);
    // A list of up to 200 rows is not windowed: a row is at least the height of its density, and the one
    // line of text with the monospace name can make a compact row a fraction of a pixel taller (the
    // windowed table, with no padding, is exact: see the test of the long list).
    for (const height of heights) {
      expect(height).toBeGreaterThanOrEqual(ROWS[density]);
      expect(height).toBeLessThan(ROWS[density] + 1);
    }
    // Nothing is cut: the text of each cell fits in the row that holds it.
    const clipped = await page.evaluate(() =>
      [...document.querySelectorAll("table.resource-table tbody td")]
        .filter((cell) => cell.scrollHeight > cell.clientHeight)
        .map((cell) => cell.textContent),
    );
    expect(clipped).toEqual([]);
    const head = await page.evaluate(
      () => document.querySelector("table.resource-table th")!.getBoundingClientRect().height,
    );
    expect(head).toBeGreaterThan(18);
    record(`rows-${density}`, { rowHeight: heights[0], header: head });
    await page.screenshot({ path: `${SHOTS}/lista-${density}.png` });
  });
}

test("the choice is made with the keyboard, repaints the list at once, is saved and comes back after a restart", async ({
  page,
}) => {
  const backend = await installFixture(page);
  await pods(page, 12);
  await connect(page);
  await expect(root(page)).toHaveAttribute("data-density", "compact");
  const before = await page.evaluate(
    () => document.querySelector("table.resource-table thead")!.getBoundingClientRect().height,
  );

  await page.keyboard.press("Control+Comma");
  const group = dialog(page).getByRole("group", { name: "Densidade das tabelas" });
  await expect(group.getByRole("radio")).toHaveCount(2);
  await expect(group.getByRole("radio", { name: "Compacta" })).toBeChecked();
  await expect(group).toContainText("Em uso agora: linhas de 30 px.");
  // Focus the checked radio; ArrowUp goes to the previous one (Confortável) and chooses it.
  await group.getByRole("radio", { name: "Compacta" }).focus();
  await page.keyboard.press("ArrowUp");
  await expect(group.getByRole("radio", { name: "Confortável" })).toBeChecked();
  await expect(group.getByRole("radio", { name: "Confortável" })).toBeFocused();
  await expect(root(page)).toHaveAttribute("data-density", "comfortable");
  expect(backend.state.preferences.density).toBe("comfortable");
  await expect(group).toContainText("Em uso agora: linhas de 38 px.");
  // The list behind the dialog is already taller.
  expect((await rowHeights(page))[0]).toBeGreaterThanOrEqual(38);
  const after = await page.evaluate(
    () => document.querySelector("table.resource-table thead")!.getBoundingClientRect().height,
  );
  expect(after - before).toBe(8);
  await page.screenshot({ path: `${SHOTS}/preferencias-densidade.png` });

  await page.keyboard.press("Escape");
  await page.reload();
  await expect(root(page)).toHaveAttribute("data-density", "comfortable");
  const trust = page.getByRole("button", { name: "Confiar e conectar" });
  if (await trust.isVisible()) await trust.click();
  await expect(page.locator("tr.resource-table__row").first()).toBeVisible();
  expect((await rowHeights(page))[0]).toBe(38);
});

test("a long list is windowed with the row of the density, and the keyboard reaches both ends", async ({
  page,
}) => {
  await installFixture(page);
  await pods(page, 1_200);
  await connect(page);
  await chooseDensity(page, "Confortável");
  await page.keyboard.press("Escape");
  await expect(root(page)).toHaveAttribute("data-density", "comfortable");
  const wrap = page.locator(".resource-table__wrap");
  const rows = page.locator("tr.resource-table__row");
  const drawn = async () => await rows.count();
  const inDom = await drawn();
  expect(inDom).toBeLessThan(120);
  expect((await rowHeights(page))[0]).toBe(38);

  // The spacers add up: what is drawn plus what stands in for the rest is the whole list, at 38 px.
  const total = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("table.resource-table tbody > tr")].reduce(
        (sum, row) => sum + row.getBoundingClientRect().height,
        0,
      ),
    );
  const start = await total();
  expect(start).toBe(1_200 * 38);

  // A scroll to row 500 draws it, and drops the first one.
  await wrap.evaluate((element) => (element.scrollTop = 500 * 38));
  await expect(rows.filter({ hasText: "web-00500" })).toHaveCount(1);
  expect(await rows.filter({ hasText: "web-00000" }).count()).toBe(0);
  const middle = await total();
  expect(middle).toBe(1_200 * 38);

  await rows.filter({ hasText: "web-00500" }).click();
  await page.keyboard.press("End");
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-rowindex"))).toBe(
    "1201",
  );
  // The last row is in view: its bottom edge is inside the box.
  const inside = await page.evaluate(() => {
    const box = document.querySelector(".resource-table__wrap")!.getBoundingClientRect();
    const last = document.activeElement!.getBoundingClientRect();
    return last.top >= box.top && last.bottom <= box.bottom + 1;
  });
  expect(inside).toBe(true);
  await page.keyboard.press("Home");
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-rowindex"))).toBe(
    "2",
  );
  const first = await page.evaluate(() => {
    const box = document.querySelector(".resource-table__wrap")!.getBoundingClientRect();
    const row = document.activeElement!.getBoundingClientRect();
    const head = document.querySelector("table.resource-table thead")!.getBoundingClientRect();
    return row.top >= head.bottom - 1 && row.bottom <= box.bottom;
  });
  expect(first).toBe(true);
  record("windowed-comfortable", { rowsInDom: inDom, rowHeight: 38 });
});

for (const density of ["compact", "comfortable"] as const) {
  test(`${density}: the placeholder rows while a context has not answered are as tall as a real row, so nothing jumps`, async ({
    page,
  }) => {
    await installFixture(page, "normal", {
      preferences: { ...DEFAULT_PREFERENCES, density },
    });
    await page.addInitScript(() => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const original = internals.invoke;
      internals.invoke = (command, args) => {
        const request = (args?.request ?? {}) as { kind?: string };
        if (command === "list_resources" && request.kind === "pods")
          return new Promise(() => undefined);
        return original(command, args);
      };
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Confiar e conectar" }).click();
    const skeleton = page.locator("tr.resource-table__skeleton");
    await expect(skeleton.first()).toBeVisible();
    await expect(root(page)).toHaveAttribute("data-density", density);
    const heights = await skeleton.evaluateAll((rows) =>
      rows.slice(0, 8).map((row) => row.getBoundingClientRect().height),
    );
    expect(heights.length).toBe(8);
    for (const height of heights) expect(height).toBe(ROWS[density]);
    record(`skeleton-${density}`, { rowHeight: heights[0] });
  });
}
