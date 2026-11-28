import { test, expect, type Page } from "@playwright/test";
import { installFixture } from "./fixture";

// The search box reads negation and safe regular expressions, and a table can
// show columns by label. The IPC is the synthetic fixture with the Pod listing replaced by
// synthetic Pods that carry labels; nothing here touches a real cluster.

const SHOTS = "coverage/capturas/MEL-13";

type PodSpec = { name: string; labels?: Record<string, string> };

const PODS: PodSpec[] = [
  { name: "web-1", labels: { app: "web", tier: "front", "app.kubernetes.io/name": "web" } },
  { name: "web-2", labels: { app: "web", tier: "front" } },
  { name: "web-10", labels: { app: "web", tier: "front" } },
  { name: "web-canary", labels: { app: "web", track: "canary" } },
  { name: "api-1", labels: { app: "api", tier: "back" } },
  { name: "api-canary-1", labels: { app: "api", tier: "back", track: "canary" } },
  { name: "Worker" },
  { name: "evil", labels: { app: '=HYPERLINK("http://x","y")', tier: "<b>bold</b>" } },
];

async function pods(page: Page, specs: PodSpec[] | number) {
  await page.addInitScript((specs) => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = internals.invoke;
    const list =
      typeof specs === "number"
        ? Array.from({ length: specs }, (_, index) => ({
            name: `pod-${String(index).padStart(5, "0")}-${"x".repeat(180)}`,
            labels: { app: `app-${index % 7}` },
          }))
        : specs;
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
          rows: list.map((spec: PodSpec, index: number) => ({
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
            detail: null,
            ready: "1/1",
            restarts: 0,
            ageSeconds: 60 + index,
            ...(spec.labels ? { labels: spec.labels } : {}),
          })),
        })),
      );
    };
  }, specs);
}

async function open(page: Page, specs: PodSpec[] | number = PODS) {
  await installFixture(page);
  await pods(page, specs);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: "http://127.0.0.1:1425",
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Confiar e conectar" }).click();
  await expect(page.locator("tr.resource-table__row").first()).toBeVisible();
}

const rowsOf = (page: Page) => page.locator("tr.resource-table__row");
const names = (page: Page) =>
  rowsOf(page).evaluateAll((all) => all.map((row) => row.querySelector("td")?.textContent));
const searchBox = (page: Page) => page.getByRole("searchbox", { name: "Buscar por nome" });

test("negation and several terms filter by name as the person types", async ({ page }) => {
  await open(page);
  const search = searchBox(page);
  await search.fill("web !canary");
  expect(await names(page)).toEqual(["web-1", "web-2", "web-10"]);
  await search.fill("!web !api");
  expect(await names(page)).toEqual(["Worker", "evil"]);
  await search.fill("canary");
  expect(await names(page)).toEqual(["web-canary", "api-canary-1"]);
  await search.fill("");
  expect(await names(page)).toHaveLength(PODS.length);
});

test("a regular expression filters, an invalid one explains itself and hides nothing", async ({
  page,
}) => {
  await open(page);
  const search = searchBox(page);
  await search.fill("/^web-\\d+$/");
  expect(await names(page)).toEqual(["web-1", "web-2", "web-10"]);
  await search.fill("!/-canary/ /^(web|api)/");
  expect(await names(page)).toEqual(["web-1", "web-2", "web-10", "api-1"]);
  await page.screenshot({ path: `${SHOTS}/filtro-regex-negacao.png` });

  await search.fill("/web-(/");
  const issue = page.getByRole("alert").filter({ hasText: "Filtro de nome não aplicado" });
  await expect(issue).toBeVisible();
  await expect(issue).toContainText("/web-(/");
  await expect(search).toHaveAttribute("aria-invalid", "true");
  expect(await names(page)).toHaveLength(PODS.length);
  await page.screenshot({ path: `${SHOTS}/filtro-regex-invalida.png` });

  for (const [text, fragment] of [
    ["/(?=a)/", "não existe aqui"],
    ["/(a+)+$/ /web", "barra final"],
    ["/a{101}/", "mais de 100"],
    ["/((a{100}){100}){100}/", "complexa demais"],
  ] as const) {
    await search.fill(text);
    await expect(issue).toContainText(fragment);
    expect(await names(page)).toHaveLength(PODS.length);
  }
  await search.fill("/^web-1$/");
  await expect(issue).toHaveCount(0);
  expect(await names(page)).toEqual(["web-1"]);
});

test("a catastrophic expression on a long list of long names answers and the page stays alive", async ({
  page,
}) => {
  await open(page, 3000);
  const search = searchBox(page);
  const started = Date.now();
  await search.fill("/(x+x+)+y/");
  await expect(rowsOf(page).first()).toBeVisible();
  await search.fill("/^(.*x){30}y$/ !/(a|aa)+$/");
  await expect(rowsOf(page).first()).toBeVisible();
  expect(Date.now() - started).toBeLessThan(15000);
  // Still responsive: a plain term works right after.
  await search.fill("pod-00042");
  await expect(rowsOf(page)).toHaveCount(1);
});

test("label columns are added by key, sorted, exported to CSV and removed", async ({ page }) => {
  await open(page);
  await page.getByText("Colunas", { exact: true }).click();
  const group = page.getByRole("group", { name: "Rótulos como colunas" });
  const key = group.getByLabel("Chave do rótulo");
  await key.fill("app");
  await key.press("Enter");
  await key.fill("tier");
  await key.press("Enter");
  await page.getByText("Colunas · ", { exact: false }).count();
  const headers = page.locator("thead th");
  await expect(headers.filter({ hasText: /^app/ })).toHaveCount(1);
  await expect(headers.filter({ hasText: /^tier/ })).toHaveCount(1);
  const column = async (title: string) => {
    const index = await headers.evaluateAll(
      (all, wanted) =>
        all.findIndex((th) => (th.textContent ?? "").replace(/[▲▼]/g, "") === wanted),
      title,
    );
    return rowsOf(page).evaluateAll(
      (all, at) => all.map((row) => row.querySelectorAll("td")[at]?.textContent),
      index,
    );
  };
  expect(await column("app")).toEqual([
    "web",
    "web",
    "web",
    "web",
    "api",
    "api",
    "—",
    '=HYPERLINK("http://x","y")',
  ]);
  // Text is text: markup in a value is not drawn as markup.
  expect(await column("tier")).toEqual([
    "front",
    "front",
    "front",
    "—",
    "back",
    "back",
    "—",
    "<b>bold</b>",
  ]);
  await expect(page.locator("tr.resource-table__row b")).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/colunas-por-rotulo.png` });

  // Sorting by a label column, then Ctrl+A and the CSV with the label columns and a safe formula.
  await headers.filter({ hasText: /^tier/ }).getByRole("button").click();
  // Natural order by code point: "<b>bold</b>" comes before "back", then "front"; empty values last.
  expect((await names(page)).slice(0, 3)).toEqual(["evil", "api-1", "api-canary-1"]);
  expect((await names(page)).slice(-2)).toEqual(["web-canary", "Worker"]);
  await rowsOf(page).first().click();
  await page.keyboard.press("Control+a");
  await page.getByRole("button", { name: "Copiar como CSV" }).click();
  const csv = await page.evaluate(() => navigator.clipboard.readText());
  const lines = csv.split("\r\n");
  expect(lines[0].split(",").slice(-2)).toEqual(["app", "tier"]);
  expect(lines).toHaveLength(PODS.length + 1);
  expect(csv).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
  expect(csv).not.toMatch(/(^|,)=HYPERLINK/m);
  await page.screenshot({ path: `${SHOTS}/colunas-por-rotulo-csv.png` });
  // The table alone, with the menu closed.
  await page.getByText("Colunas", { exact: true }).click();
  await page.screenshot({ path: `${SHOTS}/colunas-por-rotulo-tabela.png` });
  await page.getByText("Colunas", { exact: true }).click();

  // The menu is the same one: remove a column, the other stays; an invalid key is refused.
  await group.getByRole("button", { name: "Remover a coluna app" }).click();
  await expect(headers.filter({ hasText: /^app/ })).toHaveCount(0);
  await expect(headers.filter({ hasText: /^tier/ })).toHaveCount(1);
  await key.fill("não vale");
  await key.press("Enter");
  await expect(group.getByRole("alert")).toContainText("Chave de rótulo inválida");
  await expect(headers.filter({ hasText: /^não/ })).toHaveCount(0);
});
