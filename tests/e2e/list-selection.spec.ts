import { test, expect, type Page } from "@playwright/test";
import { installFixture } from "./fixture";

// The list sorts in natural order from its headers, selects rows by dragging with
// the mouse and copies them as CSV. The IPC is the synthetic fixture with the Pod listing replaced
// by synthetic Pods; nothing here touches a real cluster. The clipboard is the browser's own.

const SHOTS = "coverage/capturas/MEL-12";

type PodSpec = { name: string; detail?: string | null; restarts?: number; age?: number };

/** Replaces the answer to the Pod listing with these synthetic Pods (or `count` numbered ones). */
async function pods(page: Page, rows: PodSpec[] | number) {
  await page.addInitScript((rows) => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = internals.invoke;
    const specs =
      typeof rows === "number"
        ? Array.from({ length: rows }, (_, index) => ({
            name: `pod-${String(index).padStart(5, "0")}`,
          }))
        : rows;
    internals.invoke = (command, args) => {
      const request = (args?.request ?? {}) as { kind?: string; contexts?: string[] };
      if (command !== "list_resources" || request.kind !== "pods") return original(command, args);
      return Promise.resolve(
        (request.contexts ?? []).map((context) => ({
          context,
          ok: true,
          denied: false,
          error: null,
          partial: false,
          continuation: null,
          rows: specs.map((spec: PodSpec, index: number) => ({
            reference: {
              connectionId: context,
              group: "",
              version: "v1",
              resource: "pods",
              namespace: "team-a",
              name: spec.name,
              uid: `uid-${index}`,
            },
            uid: `uid-${index}`,
            name: spec.name,
            namespace: "team-a",
            status: "Running",
            detail: spec.detail ?? null,
            ready: "1/1",
            restarts: spec.restarts ?? 0,
            ageSeconds: spec.age ?? 60 + index,
          })),
        })),
      );
    };
  }, rows);
}

async function open(page: Page, rows: PodSpec[] | number) {
  await installFixture(page);
  await pods(page, rows);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: "http://127.0.0.1:1425",
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row").first()).toBeVisible();
}

const rowsOf = (page: Page) => page.locator("tr.resource-table__row");
const rowNamed = (page: Page, name: string) =>
  rowsOf(page).filter({ has: page.getByRole("cell", { name, exact: true }) });
const names = (page: Page) =>
  rowsOf(page).evaluateAll((all) => all.map((row) => row.querySelector("td")?.textContent));
const picked = (page: Page) =>
  page.locator("tr.resource-table__row[data-selected] td:first-child").allTextContents();
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

async function center(page: Page, name: string) {
  const box = await rowNamed(page, name).locator("td").first().boundingBox();
  if (!box) throw new Error(`row ${name} is not visible`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** A real press on `from`, moving the mouse over `to`, and the release there. */
async function dragRows(page: Page, from: string, to: string) {
  const start = await center(page, from);
  const end = await center(page, to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 6 });
  await page.mouse.up();
}

const SMALL: PodSpec[] = [
  { name: "pod-10", restarts: 2, age: 600 },
  { name: "pod-2", restarts: 11, age: 60 },
  { name: "pod-1", detail: 'Motivo, "citado"', restarts: 0, age: 3600 },
  { name: "pod-20", restarts: 1, age: 120 },
  { name: "pod-3", restarts: 0, age: 30 },
  { name: "Pod-4", detail: "=1+1", restarts: 5, age: 7200 },
];

test("the Name header sorts in natural order, descending, and back to the order the rows came in", async ({
  page,
}) => {
  await open(page, SMALL);
  const received = ["pod-10", "pod-2", "pod-1", "pod-20", "pod-3", "Pod-4"];
  expect(await names(page)).toEqual(received);
  const header = page.getByRole("columnheader", { name: "Nome", exact: true });
  await header.getByRole("button").click();
  expect(await names(page)).toEqual(["pod-1", "pod-2", "pod-3", "Pod-4", "pod-10", "pod-20"]);
  await expect(header).toHaveAttribute("aria-sort", "ascending");
  await page.screenshot({ path: `${SHOTS}/ordem-natural.png` });
  await header.getByRole("button").click();
  expect(await names(page)).toEqual(["pod-20", "pod-10", "Pod-4", "pod-3", "pod-2", "pod-1"]);
  await expect(header).toHaveAttribute("aria-sort", "descending");
  await header.getByRole("button").click();
  expect(await names(page)).toEqual(received);
  await expect(header).not.toHaveAttribute("aria-sort", /.+/);
});

test("the number and age columns sort by value and the sort works from the keyboard", async ({
  page,
}) => {
  await open(page, SMALL);
  await page
    .getByRole("columnheader", { name: "Restarts", exact: true })
    .getByRole("button")
    .click();
  expect((await names(page)).slice(0, 3)).toEqual(["pod-1", "pod-3", "pod-20"]);
  const age = page.getByRole("columnheader", { name: "Criado", exact: true }).getByRole("button");
  await age.focus();
  await page.keyboard.press("Enter");
  expect(await names(page)).toEqual(["pod-3", "pod-2", "pod-20", "pod-10", "pod-1", "Pod-4"]);
});

test("dragging with the mouse selects the rows between, and the bar copies them as CSV", async ({
  page,
}) => {
  await open(page, SMALL);
  await page.getByRole("columnheader", { name: "Nome", exact: true }).getByRole("button").click();
  await dragRows(page, "pod-2", "Pod-4");
  expect(await picked(page)).toEqual(["pod-2", "pod-3", "Pod-4"]);
  const bar = page.getByRole("group", { name: "Linhas selecionadas" });
  await expect(bar).toContainText("3 linhas selecionadas");
  await page.screenshot({ path: `${SHOTS}/selecao-por-arrastar.png` });

  await bar.getByRole("button", { name: "Copiar como CSV" }).click();
  await expect(bar).toContainText("3 linhas copiadas como CSV");
  const lines = (await clipboard(page)).split("\r\n");
  expect(lines[0]).toBe("Nome,Namespace,Contexto,Fase,Motivo,Ready,Restarts,Criado");
  expect(lines).toHaveLength(4);
  expect(lines[1]).toMatch(/^pod-2,team-a,.+,Running,,1\/1,11,há 1 min$/);
  expect(lines[2]).toMatch(/^pod-3,/);
  expect(lines[3], "a text a spreadsheet would run as a formula is neutralised").toMatch(
    /^Pod-4,team-a,.+,Running,'=1\+1,1\/1,5,há 2 h$/,
  );
  await page.screenshot({ path: `${SHOTS}/copiado-como-csv.png` });
});

test("commas, quotes and the context label are quoted correctly in what is copied", async ({
  page,
}) => {
  await open(page, SMALL);
  await dragRows(page, "pod-2", "pod-1");
  await page.keyboard.press("Control+c");
  await expect(page.getByRole("group", { name: "Linhas selecionadas" })).toContainText(
    "2 linhas copiadas como CSV",
  );
  const lines = (await clipboard(page)).split("\r\n");
  expect(lines).toHaveLength(3);
  expect(lines[2]).toContain('"Motivo, ""citado"""');
});

test("a click, shift and control click, Escape and the clear button manage the selection", async ({
  page,
}) => {
  await open(page, SMALL);
  await rowNamed(page, "pod-10").click();
  await rowNamed(page, "pod-1").click({ modifiers: ["Shift"] });
  expect(await picked(page)).toEqual(["pod-10", "pod-2", "pod-1"]);
  // Command on macOS, where a Control click opens the context menu instead.
  await rowNamed(page, "pod-3").click({ modifiers: ["ControlOrMeta"] });
  expect(await picked(page)).toEqual(["pod-10", "pod-2", "pod-1", "pod-3"]);
  await page.keyboard.press("Escape");
  expect(await picked(page)).toHaveLength(1);
  await rowNamed(page, "pod-10").click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  expect(await picked(page)).toEqual(["pod-10", "pod-2", "pod-1"]);
  await page.getByRole("button", { name: "Limpar seleção" }).click();
  expect(await picked(page)).toEqual([]);
  await expect(page.getByRole("group", { name: "Linhas selecionadas" })).toHaveCount(0);
});

test("a double click still opens the object after the list learned to drag", async ({ page }) => {
  await open(page, SMALL);
  await rowNamed(page, "pod-2").dblclick();
  await expect(page.getByRole("tab", { name: /pod-2/ }).first()).toBeVisible();
});

test("in a long list the drag scrolls at the edge and the selection and the copy cover every row between", async ({
  page,
}) => {
  await open(page, 1000);
  const wrap = page.locator(".resource-table__wrap");
  const start = await center(page, "pod-00002");
  const box = (await wrap.boundingBox())!;
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x, box.y + box.height - 8, { steps: 8 });
  // Held at the bottom edge the list keeps scrolling and the selection keeps growing.
  await expect
    .poll(() => wrap.evaluate((element) => element.scrollTop), { timeout: 5000 })
    .toBeGreaterThan(900);
  await page.mouse.up();
  await page.keyboard.press("Control+c");
  await expect(page.getByRole("group", { name: "Linhas selecionadas" })).toContainText(
    "linhas copiadas como CSV",
  );
  const lines = (await clipboard(page)).split("\r\n").slice(1);
  expect(lines.length, "more rows than the window holds").toBeGreaterThan(40);
  lines.forEach((line, index) =>
    expect(line.startsWith(`pod-${String(index + 2).padStart(5, "0")},`)).toBe(true),
  );
  await page.screenshot({ path: `${SHOTS}/lista-longa.png` });
});

test("control A takes every row of a long list, drawn or not, into the copy", async ({ page }) => {
  await open(page, 1000);
  await rowsOf(page).first().click();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  await expect(page.getByRole("group", { name: "Linhas selecionadas" })).toContainText(
    "1000 linhas copiadas como CSV",
  );
  const lines = (await clipboard(page)).split("\r\n");
  expect(lines).toHaveLength(1001);
  expect(lines[1000]).toMatch(/^pod-00999,/);
});
