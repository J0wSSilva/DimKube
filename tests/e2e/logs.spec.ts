import { expect, test, type Page } from "@playwright/test";
import { installFixture, openSection, type FixtureWindow } from "./fixture";

// The renewed log screen in a real browser: levels read from the text, regular
// expression with case and inversion, the histogram and its interval, end-of-stream markers, aligned
// columns and a window of rows over thousands of lines. IPC is the synthetic fixture and every line
// is made up here: no real log, no cluster. The captures go to coverage/capturas/.

const SHOTS = "coverage/capturas/M15-09";
const live = { state: "streaming", message: null, reconnects: 0 };
const BASE = Date.UTC(2026, 9, 26, 12, 0, 0);
const at = (seconds: number) => new Date(BASE + seconds * 1000).toISOString().replace(".000", "");

type Answer = Record<string, unknown>;
const answer = (page: Page, value: Answer) =>
  page.evaluate((poll) => {
    const root = window as unknown as {
      __watchQueue: Record<string, unknown[]>;
      __watchWake: Record<string, (() => void) | undefined>;
    };
    (root.__watchQueue.logs ??= []).push(poll);
    root.__watchWake.logs?.();
  }, value);
const base = (seq: number, lines: unknown[], changes: Answer = {}): Answer => ({
  seq,
  state: "streaming",
  message: null,
  lost: 0,
  truncated: 0,
  closed: false,
  sources: [live, live],
  lines,
  ...changes,
});

async function openLogs(page: Page, language: "pt-BR" | "en" = "pt-BR") {
  await installFixture(
    page,
    "normal",
    language === "en"
      ? {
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
        }
      : undefined,
  );
  await page.goto("/");
  await page
    .getByRole("button", { name: language === "en" ? "Trust and connect" : "Confiar e conectar" })
    .click();
  await expect(page.locator("tr.resource-table__row")).toHaveCount(1);
  await page.locator("tr.resource-table__row").first().press("Enter");
  await openSection(page, language === "en" ? "Logs" : "Logs");
  await page
    .getByRole("button", { name: language === "en" ? "Load sources" : "Carregar origens" })
    .click();
  const origins = page.getByRole("group", { name: language === "en" ? /Sources/ : /Origens/ });
  await expect(origins.getByRole("checkbox")).toHaveCount(2);
  await origins.getByRole("checkbox").nth(1).check();
  await page.getByRole("button", { name: language === "en" ? "Read logs" : "Ler logs" }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as FixtureWindow).__fixtureRequests.filter(
            (request) => request.command === "logs_start",
          ).length,
      ),
    )
    .toBe(1);
}

const synthetic = [
  { src: 0, text: `${at(0)} INFO servidor iniciado na porta 8080` },
  { src: 1, text: `${at(5)} {"level":"warn","msg":"cache frio"}` },
  { src: 0, text: `${at(10)} level=error msg="falha ao gravar" code=500` },
  { src: 0, text: `${at(20)} E1026 12:00:20.000000 1 main.go:1] panico recuperado` },
  { src: 1, text: `${at(30)} GET /saude 200` },
  { src: 1, text: `${at(40)} DEBUG tick` },
  { src: 0, text: `${at(50)} FATAL sem memoria` },
  { src: 0, text: `${at(60)} INFO fim do lote` },
].map((line) => ({ ...line, notice: false }));

test("logs: levels, regular expression with case and inversion, histogram, end markers and aligned columns", async ({
  page,
}) => {
  await openLogs(page);
  const log = page.getByRole("log", { name: "Logs das origens" });
  const rows = log.locator(".log-row");
  const box = page.getByRole("searchbox", { name: "Filtrar linhas" });
  await expect(page.getByText(/Nenhuma linha traz horário/)).toBeVisible();

  await answer(page, base(2, synthetic));
  await expect(rows).toHaveCount(8);
  // The level of every line is a word, read from JSON, logfmt, klog and the bare word alike.
  await expect(rows.nth(1).locator(".log-row__level")).toHaveText("AVISO");
  await expect(rows.nth(2).locator(".log-row__level")).toHaveText("ERRO");
  await expect(rows.nth(3).locator(".log-row__level")).toHaveText("ERRO");
  await expect(rows.nth(4).locator(".log-row__level")).toHaveText("");
  await expect(rows.nth(6).locator(".log-row__level")).toHaveText("FATAL");
  const levels = page.getByRole("group", { name: "Níveis" });
  await expect(levels.getByRole("checkbox", { name: "Erro (2)" })).toBeChecked();
  await expect(levels.getByRole("checkbox", { name: "Info (2)" })).toBeChecked();
  await expect(levels.getByRole("checkbox", { name: "Sem nível (1)" })).toBeChecked();

  // Levels hide and show; the words stay in the rows that remain.
  await levels.getByRole("checkbox", { name: "Info (2)" }).uncheck();
  await levels.getByRole("checkbox", { name: "Debug (1)" }).uncheck();
  await expect(rows).toHaveCount(5);
  await expect(page.getByText("5 de 8 linhas")).toBeVisible();
  await page.getByRole("button", { name: "Mostrar todos os níveis" }).click();
  await expect(rows).toHaveCount(8);

  // Regular expression: anchors are the message's, then case, then the inversion.
  await page.getByRole("checkbox", { name: "Expressão regular" }).check();
  await box.fill("^\\S+ (GET|POST) /\\w+ \\d{3}$");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("GET /saude 200");
  await box.fill("^\\d{4}-\\d\\d-\\d\\dT\\S+ (INFO|DEBUG)");
  await expect(rows).toHaveCount(3);
  await page.getByRole("checkbox", { name: "Diferenciar maiúsculas" }).check();
  await box.fill("^\\S+ info");
  await expect(rows).toHaveCount(0);
  await box.fill("^\\S+ INFO");
  await expect(rows).toHaveCount(2);
  await page.getByRole("checkbox", { name: /Inverter/ }).check();
  await expect(rows).toHaveCount(6);
  await page.getByRole("checkbox", { name: /Inverter/ }).uncheck();
  await page.getByRole("checkbox", { name: "Diferenciar maiúsculas" }).uncheck();

  // An expression that cannot be used shows every line and says why, in words.
  await box.fill("(");
  const issue = page.getByRole("alert").filter({ hasText: "Filtro não aplicado" });
  await expect(issue).toHaveText(
    "Filtro não aplicado: a expressão /(/ é inválida (caractere 1). Todas as linhas aparecem.",
  );
  await expect(box).toHaveAttribute("aria-invalid", "true");
  await expect(rows).toHaveCount(8);
  await box.fill("(a+)+!$");
  await expect(issue).toHaveCount(0);
  await expect(rows).toHaveCount(0);
  await box.fill("");
  await page.getByRole("checkbox", { name: "Expressão regular" }).uncheck();

  // The histogram: one bar per interval, reached with the keyboard.
  await expect(
    page.getByText(/8 linhas com horário, de 12:00:00 a 12:01:00 UTC; 3 com erro ou fatal/),
  ).toBeVisible();
  const bars = page.getByRole("button", { name: /UTC · linhas:/ });
  await expect(bars).toHaveCount(30);
  await bars.first().focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowLeft");
  await expect(bars.first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(bars.first()).toHaveAttribute("aria-pressed", "true");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("servidor iniciado");
  await expect(page.getByText(/Intervalo escolhido: 12:00:00 a 12:00:02 UTC/)).toBeVisible();
  await page.keyboard.press("End");
  await expect(bars.last()).toBeFocused();
  await page.keyboard.press("Space");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("fim do lote");
  await page.getByRole("button", { name: "Limpar intervalo" }).click();
  await expect(rows).toHaveCount(8);
  await page
    .getByRole("combobox", { name: "Período do histograma" })
    .selectOption({ label: "Último minuto" });
  await expect(rows).toHaveCount(7);
  await page
    .getByRole("combobox", { name: "Período do histograma" })
    .selectOption({ label: "Todo o período carregado" });

  // The streams end: a marker under the last line of each origin, and under every filter.
  await answer(
    page,
    base(3, [], {
      state: "ended",
      closed: true,
      message: "2 de 2 leituras terminaram normalmente; veja o estado de cada origem.",
      sources: [
        { state: "ended", message: "O cluster encerrou a leitura.", reconnects: 0 },
        { state: "ended", message: "O cluster encerrou a leitura.", reconnects: 0 },
      ],
    }),
  );
  const ends = log.locator("[data-kind='end']");
  await expect(ends).toHaveCount(2);
  await expect(ends.first()).toContainText("Fim do fluxo");
  await expect(ends.first()).toContainText("fixture-team/pod-from-a/app");
  await expect(ends.last()).toContainText("fixture-team/pod-from-a/sidecar");
  await expect(ends.last()).toContainText("Encerrado pelo cluster");
  await box.fill("GET");
  await expect(rows).toHaveCount(3);
  await box.fill("");

  // Aligned columns, then packed: the same text either way.
  await page
    .getByRole("heading", { name: "Logs", exact: true })
    .evaluate((element) => element.scrollIntoView());
  await page.mouse.move(700, 600);
  await page.screenshot({ path: `${SHOTS}/m15-09-logs-niveis-e-histograma.png`, fullPage: true });
  await log.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await page.screenshot({ path: `${SHOTS}/m15-09-logs-linhas-alinhadas.png`, fullPage: true });
  const aligned = await rows.allTextContents();
  const originBox = await rows.nth(0).locator(".log-row__origin").boundingBox();
  const originBoxLast = await rows.nth(1).locator(".log-row__origin").boundingBox();
  const messageStarts = await log
    .locator(".log-row:not(.log-row--end)")
    .evaluateAll((all) =>
      all.map(
        (row) => (row.querySelector(".log-row__text") as HTMLElement).getBoundingClientRect().left,
      ),
    );
  expect(originBox?.width).toBe(originBoxLast?.width);
  expect(new Set(messageStarts.map(Math.round)).size, "the messages start at one column").toBe(1);
  await page.getByRole("checkbox", { name: "Alinhar colunas" }).uncheck();
  const packed = await rows.allTextContents();
  const packedStarts = await log
    .locator(".log-row:not(.log-row--end)")
    .evaluateAll((all) =>
      all.map((row) =>
        Math.round(
          (row.querySelector(".log-row__text") as HTMLElement).getBoundingClientRect().left,
        ),
      ),
    );
  expect(new Set(packedStarts).size, "packed rows do not share a column").toBeGreaterThan(1);
  expect(packed.map((text) => text.replace(/\s+/g, " ").trim())).toEqual(
    aligned.map((text) => text.replace(/\s+/g, " ").trim()).map((text) => text),
  );
  await page.getByRole("checkbox", { name: "Alinhar colunas" }).check();

  // The export says what narrowed the lines.
  await page.getByRole("checkbox", { name: "Expressão regular" }).check();
  await box.fill("^\\S+ (INFO|FATAL)");
  await levels.getByRole("checkbox", { name: "Debug (0)" }).uncheck();
  await expect(rows).toHaveCount(5);
  await page.getByRole("button", { name: "Exportar linhas exibidas…" }).click();
  await expect(page.getByText("Exportado para logs.txt.")).toBeVisible();
  const exported = await page.evaluate(
    () => (window as unknown as { __exported: string }).__exported,
  );
  expect(exported.split("\n").slice(0, 3)).toEqual([
    "# DimKube · logs · contexto: prod",
    "# 3 linhas exibidas (filtro: ^\\S+ (INFO|FATAL))",
    "# Filtros: expressão regular; níveis: Fatal, Erro, Aviso, Info, Trace, Sem nível",
  ]);
  expect(exported).toContain(
    "── Fim do fluxo · fixture-team/pod-from-a/app · Encerrado pelo cluster · O cluster encerrou a leitura. ──",
  );
  await page.mouse.move(700, 600);
  await log.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await page.screenshot({ path: `${SHOTS}/m15-09-logs-regex-e-fim-de-fluxo.png`, fullPage: true });
});

test("logs: five thousand long lines are a window of rows, scrolling and the keyboard move it, and a catastrophic expression never freezes the page", async ({
  page,
}) => {
  await openLogs(page);
  const log = page.getByRole("log", { name: "Logs das origens" });
  const rows = log.locator(".log-row");
  const lines = Array.from({ length: 5000 }, (_, n) => ({
    src: n % 2,
    text: `${at(n / 10)} ${["INFO", "WARN", "ERROR", "DEBUG"][n % 4]} linha sintetica numero ${n} ${"x".repeat(150)}`,
    notice: false,
  }));
  await answer(page, base(2, lines));
  await expect(log).toHaveAttribute("data-rows", "5000");
  expect(await rows.count()).toBeLessThan(60);
  // The page holds a few dozen rows, not five thousand.
  const nodes = await page.evaluate(() => document.querySelectorAll(".log-row").length);
  expect(nodes).toBeLessThan(60);
  await expect(log).toContainText("numero 4999");
  // Scrolling moves the window; End and Home work with the log focused.
  await log.evaluate((element) => (element.scrollTop = 0));
  await expect(log).toContainText("numero 0 ");
  await log.focus();
  await page.keyboard.press("End");
  await expect(log).toContainText("numero 4999");
  await page.keyboard.press("Home");
  await expect(log).toContainText("numero 0 ");
  await log.evaluate((element) => (element.scrollTop = 20 * 2500));
  await expect(log).toContainText(/numero 25\d\d /);
  expect(await rows.count()).toBeLessThan(60);

  // A pattern that would freeze a backtracking engine for longer than the test runs.
  await page.getByRole("checkbox", { name: "Expressão regular" }).check();
  const box = page.getByRole("searchbox", { name: "Filtrar linhas" });
  const started = Date.now();
  await box.fill("(x+x+)+y$");
  // Thousands of long lines are more than one pass may spend: nothing is hidden, and it says so.
  await expect(page.getByRole("alert").filter({ hasText: "custa demais" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(log).toHaveAttribute("data-rows", "5000");
  const elapsed = Date.now() - started;
  expect(elapsed).toBeLessThan(15_000);
  // The page answered in the meantime: a click still works and the filter can be changed.
  await box.fill("numero 4999 ");
  await expect(log).toHaveAttribute("data-rows", "1");
  await box.fill("^\\S+ ERROR");
  await expect(log).toHaveAttribute("data-rows", "1250");
  await expect(page.getByText("1250 de 5000 linhas")).toBeVisible();
});

test("logs in English: the new controls, the levels and the end marker read in English", async ({
  page,
}) => {
  await openLogs(page, "en");
  const log = page.getByRole("log", { name: "Logs of the sources" });
  await answer(page, base(2, synthetic));
  await expect(log.locator(".log-row")).toHaveCount(8);
  const levels = page.getByRole("group", { name: "Levels" });
  await expect(levels.getByRole("checkbox", { name: "Warning (1)" })).toBeVisible();
  await expect(levels.getByRole("checkbox", { name: "No level (1)" })).toBeVisible();
  await expect(log.locator(".log-row").nth(1).locator(".log-row__level")).toHaveText("WARN");
  await expect(page.getByRole("checkbox", { name: "Regular expression" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Match case" })).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "Invert (only what does not match)" }),
  ).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Align columns" })).toBeChecked();
  await expect(
    page.getByText(/8 lines with a time, from 12:00:00 to 12:01:00 UTC; 3 with error or fatal/),
  ).toBeVisible();
  await page.getByRole("checkbox", { name: "Regular expression" }).check();
  await page.getByRole("searchbox", { name: "Filter lines" }).fill("(");
  await expect(page.getByRole("alert").filter({ hasText: "Filter not applied" })).toHaveText(
    "Filter not applied: the expression /(/ is invalid (character 1). Every line is shown.",
  );
  await answer(
    page,
    base(3, [], {
      state: "ended",
      closed: true,
      sources: [
        { state: "ended", message: null, reconnects: 0 },
        { state: "ended", message: null, reconnects: 0 },
      ],
    }),
  );
  await expect(log.locator("[data-kind='end']").first()).toContainText("End of stream");
});
