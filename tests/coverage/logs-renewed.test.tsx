// @vitest-environment jsdom
// The log screen with levels, regular expression, case, inversion, the histogram,
// end-of-stream markers, aligned columns and a window of rows. The pure parts are in
// tests/log-view.test.ts; the base behaviour of the screen is in tests/coverage/logs.test.tsx.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import type { LogLine, LogPoll, LogSourceState, ResourceRef } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const podRef = (name: string, uid: string): ResourceRef => ({
  connectionId: "local",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team",
  name,
  uid,
});
const reference = podRef("web-1", "pod-uid");
const second = podRef("web-2", "pod-uid-2");
const tab: DetailTab = {
  id: "detail-1",
  key: "k",
  capturedAt: 0,
  row: {
    reference,
    context: "local",
    name: "web-1",
    uid: "pod-uid",
    namespace: "team",
    status: "Running",
    detail: null,
    ready: "1/1",
    restarts: 0,
    ageSeconds: 1,
  },
};
const containers = [{ name: "app", kind: "container" as const }];
const sourceInfo = (index: number, pod = "web-1") => ({
  index,
  namespace: "team",
  pod,
  container: "app",
});
const line = (src: number, text: string, notice = false): LogLine => ({ src, text, notice });
const live: LogSourceState = { state: "streaming", message: null, reconnects: 0 };
const ended = (message: string | null = null): LogSourceState => ({
  state: "ended",
  message,
  reconnects: 0,
});
const poll = (seq: number, changes: Partial<LogPoll> = {}, sources = 1): LogPoll => ({
  seq,
  state: "streaming",
  message: null,
  sources: Array.from({ length: sources }, () => live),
  lines: [],
  lost: 0,
  truncated: 0,
  closed: false,
  ...changes,
});

type Pending = { resolve: (value: unknown) => void; reject: (reason: unknown) => void };
let pending: Pending[];
let origins: 1 | 2;
beforeEach(() => {
  invoke.mockReset();
  pending = [];
  origins = 1;
  invoke.mockImplementation(async (command: string, args?: { content?: string }) => {
    if (command === "logs_sources")
      return {
        pods: [
          { reference, containers },
          ...(origins === 2 ? [{ reference: second, containers }] : []),
        ],
        truncated: false,
        note: null,
      };
    if (command === "logs_start")
      return {
        id: "logs-1",
        sources: [sourceInfo(0), ...(origins === 2 ? [sourceInfo(1, "web-2")] : [])],
      };
    if (command === "logs_poll")
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    if (command === "export_logs") return args?.content ? "logs.txt" : null;
    return undefined;
  });
});

async function opened(count: 1 | 2 = 1) {
  origins = count;
  render(<ResourceDetail tab={tab} contextLabel="dev" onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Logs" }));
  fireEvent.click(screen.getByRole("button", { name: "Carregar origens" }));
  await screen.findByRole("group", { name: /Origens/ });
  fireEvent.click(screen.getByRole("button", { name: "Ler logs" }));
  await waitFor(() => expect(pending).toHaveLength(1));
}
const answer = (index: number, value: LogPoll) => act(async () => pending[index].resolve(value));
const rows = () =>
  Array.from(screen.getByRole("log").querySelectorAll(".log-row")).map((row) =>
    (row.textContent ?? "").replace(/\s+/g, " ").trim(),
  );
const rowCount = () => Number(screen.getByRole("log").getAttribute("data-rows"));
const box = () => screen.getByRole("searchbox", { name: "Filtrar linhas" });
const toggle = (name: string | RegExp) => fireEvent.click(screen.getByRole("checkbox", { name }));
const typed = (value: string) => fireEvent.change(box(), { target: { value } });
const status = () => screen.getByRole("status", { name: "Estado dos logs" }).textContent ?? "";
const BASE = Date.UTC(2026, 9, 26, 12, 0, 0);
const stamp = (ms: number) => new Date(ms).toISOString();
const MIXED = [
  line(0, "ERROR cannot reach upstream"),
  line(0, "WARN slow request"),
  line(0, "INFO started"),
  line(0, "plain message"),
  line(0, "DEBUG tick"),
  line(0, "FATAL out of memory"),
  line(0, "ERROR second failure"),
];

it("shows the level of every line as a word, and counts each level", async () => {
  await opened();
  await answer(0, poll(1, { lines: MIXED }));
  await waitFor(() => expect(rowCount()).toBe(7));
  const group = screen.getByRole("group", { name: "Níveis" });
  const names = within(group)
    .getAllByRole("checkbox")
    .map((item) => item.closest("label")?.textContent);
  expect(names).toEqual([
    "Fatal (1)",
    "Erro (2)",
    "Aviso (1)",
    "Info (1)",
    "Debug (1)",
    "Trace (0)",
    "Sem nível (1)",
  ]);
  const tags = Array.from(screen.getByRole("log").querySelectorAll(".log-row__level")).map(
    (node) => node.textContent,
  );
  expect(tags).toEqual(["ERRO", "AVISO", "INFO", "", "DEBUG", "FATAL", "ERRO"]);
  // The colour is an addition: the same word is in the row's text for a reader of the page.
  expect(rows()[0]).toBe("[team/web-1/app] ERRO ERROR cannot reach upstream");
  expect(screen.getByRole("log").querySelector("[data-level='fatal']")).toBeTruthy();
});

it("hides and shows levels, keeps the reader's lines, and counts follow the search", async () => {
  await opened();
  await answer(
    0,
    poll(1, { lines: [...MIXED, line(0, "Conexão encerrada; reconectando.", true)] }),
  );
  await waitFor(() => expect(rowCount()).toBe(8));
  expect(screen.queryByRole("button", { name: "Mostrar todos os níveis" })).toBeNull();
  toggle("Erro (2)");
  expect(rowCount()).toBe(6);
  expect(rows().some((row) => row.includes("cannot reach"))).toBe(false);
  expect(rows().some((row) => row.includes("reconectando"))).toBe(true);
  toggle("Sem nível (1)");
  expect(rowCount()).toBe(5);
  expect(screen.getByText(/5 de 8 linhas/)).toBeTruthy();
  // Hide all but the reader's own line.
  for (const name of ["Fatal (1)", "Aviso (1)", "Info (1)", "Debug (1)", "Trace (0)"]) toggle(name);
  expect(rows()).toEqual(["[team/web-1/app] ⚠ Conexão encerrada; reconectando."]);
  // The counts follow the search, not the levels being hidden.
  typed("second");
  await waitFor(() => expect(screen.getByRole("checkbox", { name: "Erro (1)" })).toBeTruthy());
  expect(screen.getByRole("checkbox", { name: "Fatal (0)" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Mostrar todos os níveis" }));
  await waitFor(() => expect(rowCount()).toBe(1));
  expect(rows()[0]).toContain("second failure");
  expect(screen.queryByRole("button", { name: "Mostrar todos os níveis" })).toBeNull();
});

it("regular expression, case and inversion, each of them on its own and together", async () => {
  await opened();
  await answer(
    0,
    poll(1, {
      lines: [
        line(0, "GET /saude 200"),
        line(0, "get /x 500"),
        line(0, "POST /y 201"),
        line(0, "error: timeout after 30s"),
      ],
    }),
  );
  await waitFor(() => expect(rowCount()).toBe(4));
  toggle("Expressão regular");
  typed("^get");
  await waitFor(() => expect(rowCount()).toBe(2));
  expect(screen.getByText(/2 de 4 linhas/)).toBeTruthy();
  toggle("Diferenciar maiúsculas");
  await waitFor(() => expect(rows()).toEqual(["[team/web-1/app] get /x 500"]));
  toggle("Diferenciar maiúsculas");
  toggle(/Inverter/);
  await waitFor(() => expect(rowCount()).toBe(2));
  expect(rows().join("|")).toContain("POST /y 201");
  expect(rows().join("|")).toContain("error: timeout");
  // In regex mode ^ is the start of the message, not of the "[origin]" prefix.
  toggle(/Inverter/);
  typed("^\\[team");
  await waitFor(() => expect(rowCount()).toBe(0));
  // The same words in text mode see the origin, as the plain filter always did.
  toggle("Expressão regular");
  typed("[team/web-1/app] post");
  await waitFor(() => expect(rowCount()).toBe(1));
  typed("");
  await waitFor(() => expect(rowCount()).toBe(4));
  expect(screen.queryByText(/de 4 linhas/)).toBeNull();
});

it("an invalid expression shows every line and says why, and typing it out again clears the warning", async () => {
  await opened();
  await answer(0, poll(1, { lines: [line(0, "one"), line(0, "two")] }));
  await waitFor(() => expect(rowCount()).toBe(2));
  toggle("Expressão regular");
  typed("(");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(
    "Filtro não aplicado: a expressão /(/ é inválida (caractere 1). Todas as linhas aparecem.",
  );
  expect(box().getAttribute("aria-invalid")).toBe("true");
  expect(box().getAttribute("aria-describedby")).toBe(alert.id);
  expect(rowCount()).toBe(2);
  typed("(\\1)");
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain("recurso que não existe"),
  );
  typed("a{101}");
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("mais de 100 vezes"));
  typed("(".repeat(17));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("grupos demais"));
  typed("^t");
  await waitFor(() => expect(rowCount()).toBe(1));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(box().getAttribute("aria-invalid")).toBe("false");
  // The invalid pattern does not hide anything with the inversion on either.
  toggle(/Inverter/);
  typed("(");
  await waitFor(() => expect(rowCount()).toBe(2));
});

it("a catastrophic expression over long lines is answered, and a hopeless one is refused in words", async () => {
  await opened();
  const long = "a".repeat(16 * 1024);
  await answer(0, poll(1, { lines: [line(0, long + "!"), line(0, long), line(0, "short")] }));
  await waitFor(() => expect(rowCount()).toBe(3));
  toggle("Expressão regular");
  const started = performance.now();
  typed("(a+)+$");
  await waitFor(() => expect(rowCount()).toBe(1));
  expect(rows()[0]).toBe(`[team/web-1/app] ${long}`);
  expect(performance.now() - started).toBeLessThan(5000);
  // Enough long lines for the pass to spend its whole budget: nothing is hidden, and it says so.
  await waitFor(() => expect(pending).toHaveLength(2));
  await answer(
    1,
    poll(2, { lines: Array.from({ length: 700 }, (_, n) => line(0, long + (n % 2 ? "!" : ""))) }),
  );
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("custa demais"));
  expect(screen.getByRole("alert").textContent).toBe(
    "Filtro não aplicado: a expressão custa demais para estas linhas. Todas as linhas aparecem.",
  );
  expect(status()).toContain("703 linhas");
  expect(box().getAttribute("aria-invalid")).toBe("true");
  // Without the expression the same text is a plain, cheap search, and the warning goes.
  toggle("Expressão regular");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(rowCount()).toBe(0);
});

const timed = (count: number, step = 1000, level = "INFO") =>
  Array.from({ length: count }, (_, n) =>
    line(0, `${stamp(BASE + n * step)} ${n % 10 === 9 ? "ERROR" : level} tick ${n}`),
  );

it("draws the histogram of the lines over time and narrows to the interval of a bar", async () => {
  await opened();
  expect(screen.getByText(/Nenhuma linha traz horário/)).toBeTruthy();
  await answer(0, poll(1, { lines: [...timed(61), line(0, "no time here")] }));
  await waitFor(() => expect(rowCount()).toBe(62));
  expect(screen.queryByText(/Nenhuma linha traz horário/)).toBeNull();
  const summary = screen.getByText(/61 linhas com horário, de 12:00:00 a 12:01:00 UTC; 6 com erro/);
  expect(summary.textContent).toContain("1 linha sem horário fica fora do histograma");
  const bars = screen.getAllByRole("button", { name: /UTC · linhas:/ });
  expect(bars).toHaveLength(30);
  expect(bars[0].getAttribute("aria-label")).toBe(
    "12:00:00 a 12:00:02 UTC · linhas: 3 · erro ou fatal: 0",
  );
  expect(bars[29].getAttribute("aria-pressed")).toBe("false");
  // A bar narrows the lines to its interval, and a second click (or the button) lets go.
  fireEvent.click(bars[1]);
  expect(rows()).toHaveLength(2);
  expect(rows()[0]).toContain("tick 3");
  expect(screen.getByText("Intervalo escolhido: 12:00:02 a 12:00:04 UTC")).toBeTruthy();
  expect(
    screen.getAllByRole("button", { name: /UTC · linhas:/ })[1].getAttribute("aria-pressed"),
  ).toBe("true");
  expect(screen.getByText(/2 de 62 linhas/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Limpar intervalo" }));
  expect(rowCount()).toBe(62);
  fireEvent.click(screen.getAllByRole("button", { name: /UTC · linhas:/ })[1]);
  fireEvent.click(screen.getAllByRole("button", { name: /UTC · linhas:/ })[1]);
  expect(rowCount()).toBe(62);
  // The histogram follows the search and the levels (only the lines that pass them are drawn).
  toggle("Info (55)");
  await waitFor(() => expect(screen.getByText(/6 linhas com horário/)).toBeTruthy());
});

it("limits the histogram to the last minute to hour before the newest line", async () => {
  await opened();
  await answer(0, poll(1, { lines: timed(121, 60_000) }));
  await waitFor(() => expect(rowCount()).toBe(121));
  const period = screen.getByRole("combobox", { name: "Período do histograma" });
  expect(
    within(period)
      .getAllByRole("option")
      .map((item) => item.textContent),
  ).toEqual([
    "Todo o período carregado",
    "Último minuto",
    "Últimos 5 minutos",
    "Últimos 15 minutos",
    "Última hora",
  ]);
  fireEvent.change(period, { target: { value: "900000" } });
  // 121 lines a minute apart: the last 15 minutes hold 15 of them.
  expect(rowCount()).toBe(15);
  expect(screen.getByText(/15 linhas com horário, de 13:45:00 a 14:00:00 UTC/)).toBeTruthy();
  expect(screen.getByText(/106 linhas anteriores ao período não entram/)).toBeTruthy();
  fireEvent.change(period, { target: { value: "60000" } });
  expect(rowCount()).toBe(1);
  fireEvent.change(period, { target: { value: "all" } });
  expect(rowCount()).toBe(121);
  // A new line moves the period with it (it counts back from the newest line, not the clock).
  fireEvent.change(period, { target: { value: "300000" } });
  expect(rowCount()).toBe(5);
  await waitFor(() => expect(pending).toHaveLength(2));
  await answer(1, poll(2, { lines: [line(0, `${stamp(BASE + 121 * 60_000)} INFO later`)] }));
  await waitFor(() => expect(rows().slice(-1)[0]).toContain("later"));
  expect(rowCount()).toBe(5);
  // Choosing a period lets go of an interval picked before it.
  fireEvent.change(period, { target: { value: "all" } });
  fireEvent.click(screen.getAllByRole("button", { name: /UTC · linhas:/ })[0]);
  expect(screen.getByText(/Intervalo escolhido/)).toBeTruthy();
  fireEvent.change(period, { target: { value: "300000" } });
  expect(screen.queryByText(/Intervalo escolhido/)).toBeNull();
});

it("the bars of the histogram are reached with the keyboard", async () => {
  await opened();
  await answer(0, poll(1, { lines: timed(61) }));
  await waitFor(() => expect(rowCount()).toBe(61));
  const bars = () => screen.getAllByRole("button", { name: /UTC · linhas:/ });
  // One bar is in the tab order, the others are reached with the arrows.
  expect(bars().filter((bar) => bar.tabIndex === 0)).toHaveLength(1);
  bars()[0].focus();
  fireEvent.keyDown(bars()[0], { key: "ArrowRight" });
  expect(document.activeElement).toBe(bars()[1]);
  expect(bars()[1].tabIndex).toBe(0);
  fireEvent.keyDown(bars()[1], { key: "End" });
  expect(document.activeElement).toBe(bars()[29]);
  fireEvent.keyDown(bars()[29], { key: "ArrowRight" });
  expect(document.activeElement).toBe(bars()[29]);
  fireEvent.keyDown(bars()[29], { key: "Home" });
  expect(document.activeElement).toBe(bars()[0]);
  fireEvent.keyDown(bars()[0], { key: "ArrowLeft" });
  expect(document.activeElement).toBe(bars()[0]);
  fireEvent.keyDown(bars()[0], { key: "x" });
  expect(document.activeElement).toBe(bars()[0]);
  // Enter and Space press a button: the native click does it, here it is the click itself.
  fireEvent.click(bars()[0]);
  expect(rows()).toHaveLength(3);
});

it("puts an end-of-stream marker after the last line of each origin that stops", async () => {
  await opened(2);
  await answer(
    0,
    poll(
      1,
      {
        lines: [line(0, "first"), line(1, "second")],
        sources: [live, live],
      },
      2,
    ),
  );
  await waitFor(() => expect(rowCount()).toBe(2));
  expect(rows().some((row) => row.includes("Fim do fluxo"))).toBe(false);
  // The second origin ends first; its marker comes after the lines that arrived with it.
  await waitFor(() => expect(pending).toHaveLength(2));
  await answer(
    1,
    poll(
      2,
      {
        lines: [line(1, "bye")],
        sources: [
          live,
          { state: "ended", message: "O cluster encerrou a leitura.", reconnects: 0 },
        ],
      },
      2,
    ),
  );
  await waitFor(() => expect(rowCount()).toBe(4));
  expect(rows()).toEqual([
    "[team/web-1/app] first",
    "[team/web-2/app] second",
    "[team/web-2/app] bye",
    "── Fim do fluxo · team/web-2/app · Encerrado pelo cluster · O cluster encerrou a leitura. ──",
  ]);
  // Then the first one ends and the whole read is over.
  await waitFor(() => expect(pending).toHaveLength(3));
  await answer(
    2,
    poll(
      3,
      {
        state: "ended",
        closed: true,
        lines: [line(0, "last")],
        sources: [ended(), ended()],
      },
      2,
    ),
  );
  await waitFor(() => expect(rowCount()).toBe(6));
  expect(rows().slice(4)).toEqual([
    "[team/web-1/app] last",
    "── Fim do fluxo · team/web-1/app · Encerrado pelo cluster ──",
  ]);
  expect(screen.getByRole("log").querySelectorAll("[data-kind='end']")).toHaveLength(2);
  // The line count of the status is lines, not markers.
  expect(status()).toContain("4 linhas");
});

it("the end marker stays under every filter, and nothing but a stop or an end puts one", async () => {
  await opened();
  await answer(0, poll(1, { lines: [line(0, "ERROR boom"), line(0, "INFO fine")] }));
  await waitFor(() => expect(rowCount()).toBe(2));
  await waitFor(() => expect(pending).toHaveLength(2));
  await answer(1, poll(2, { state: "ended", closed: true, sources: [ended("Fim.")] }));
  await waitFor(() => expect(rowCount()).toBe(3));
  typed("boom");
  await waitFor(() => expect(rowCount()).toBe(2));
  expect(rows()[1]).toContain("Fim do fluxo");
  toggle("Expressão regular");
  typed("^nothing$");
  await waitFor(() => expect(rowCount()).toBe(1));
  toggle(/Inverter/);
  await waitFor(() => expect(rowCount()).toBe(3));
  toggle(/Inverter/);
  typed("");
  // Every level hidden leaves the marker alone, and nothing but a marker is not worth exporting.
  for (const name of [
    "Fatal (0)",
    "Erro (1)",
    "Aviso (0)",
    "Info (1)",
    "Debug (0)",
    "Trace (0)",
    "Sem nível (0)",
  ])
    toggle(name);
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toContain("Fim do fluxo");
  expect(screen.getByRole("button", { name: "Exportar linhas exibidas…" })).toHaveProperty(
    "disabled",
    true,
  );
  toggle("Info (1)");
  // The marker is in the export, so the file does not read as a log that never ended.
  fireEvent.click(screen.getByRole("button", { name: "Exportar linhas exibidas…" }));
  await screen.findByText("Exportado para logs.txt.");
  const content = invoke.mock.calls.find(([name]) => name === "export_logs")![1].content as string;
  expect(content).toBe(
    [
      "# DimKube · logs · contexto: dev",
      "# 1 linha exibida",
      "# Filtros: níveis: Info",
      "[team/web-1/app] INFO fine",
      "── Fim do fluxo · team/web-1/app · Encerrado pelo cluster · Fim. ──",
      "",
    ].join("\n"),
  );
});

it("stopping a read, or a read that fails, marks the end of the origins still open", async () => {
  await opened(2);
  await answer(0, poll(1, { lines: [line(0, "a"), line(1, "b")], sources: [live, live] }, 2));
  await waitFor(() => expect(rowCount()).toBe(2));
  fireEvent.click(screen.getByRole("button", { name: "Parar" }));
  await waitFor(() => expect(rowCount()).toBe(4));
  expect(rows().slice(2)).toEqual([
    "── Fim do fluxo · team/web-1/app · Leitura encerrada ──",
    "── Fim do fluxo · team/web-2/app · Leitura encerrada ──",
  ]);
  // A new read replaces everything, markers included.
  pending = [];
  fireEvent.click(screen.getByRole("button", { name: "Ler logs" }));
  await waitFor(() => expect(pending).toHaveLength(1));
  expect(rowCount()).toBe(0);
  await answer(0, poll(1, { lines: [line(0, "c")], sources: [live, live] }, 2));
  await waitFor(() => expect(rowCount()).toBe(1));
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () => pending[1].reject("not a known sentence"));
  await waitFor(() => expect(status()).toContain("Falha na leitura"));
  expect(rows()).toEqual([
    "[team/web-1/app] c",
    "── Fim do fluxo · team/web-1/app · Falha na leitura ──",
    "── Fim do fluxo · team/web-2/app · Falha na leitura ──",
  ]);
});

it("aligns the origin and the level into columns, or packs them, without changing the text", async () => {
  await opened(2);
  await answer(
    0,
    poll(1, { lines: [line(0, "ERROR a"), line(1, "plain b")], sources: [live, live] }, 2),
  );
  await waitFor(() => expect(rowCount()).toBe(2));
  const log = screen.getByRole("log");
  const origin = () => log.querySelector<HTMLElement>(".log-row__origin")!;
  const level = () => log.querySelector<HTMLElement>(".log-row__level")!;
  expect(log.className).toContain("log-output--aligned");
  // The origin column is as wide as the longest origin, brackets included; the level column as the longest tag.
  expect(origin().style.width).toBe(`${"[team/web-1/app]".length}ch`);
  expect(level().style.width).toBe("5ch");
  expect(origin().title).toBe("team/web-1/app");
  const aligned = rows();
  toggle("Alinhar colunas");
  expect(log.className).not.toContain("log-output--aligned");
  expect(origin().style.width).toBe("");
  // Packed: no empty level column for a line without a level.
  expect(log.querySelectorAll(".log-row__level")).toHaveLength(1);
  expect(rows()[0]).toBe(aligned[0]);
  expect(rows()[1]).toBe("[team/web-2/app] plain b");
  toggle("Alinhar colunas");
  expect(log.querySelectorAll(".log-row__level")).toHaveLength(2);
});

it("five thousand lines are drawn as a window, whatever the filters, and scrolling moves it", async () => {
  await opened();
  const lines = Array.from({ length: 5000 }, (_, n) =>
    line(0, `${stamp(BASE + n * 200)} ${["INFO", "WARN", "ERROR", "DEBUG"][n % 4]} message ${n}`),
  );
  const started = performance.now();
  await answer(0, poll(1, { lines }));
  await waitFor(() => expect(rowCount()).toBe(5000));
  expect(rows().length).toBeLessThan(60);
  expect(screen.getByRole("log").querySelector(".log-output__rows")).toHaveProperty(
    "style.height",
    "100000px",
  );
  // Narrowing keeps the window small; the counts are of the whole buffer.
  toggle("Erro (1250)");
  expect(rowCount()).toBe(3750);
  toggle("Expressão regular");
  typed("message \\d*7$");
  await waitFor(() => expect(rowCount()).toBe(500));
  expect(rows().length).toBeLessThan(60);
  expect(screen.getByText(/500 de 5000 linhas/)).toBeTruthy();
  typed("");
  await waitFor(() => expect(rowCount()).toBe(3750));
  toggle("Erro (1250)");
  expect(rowCount()).toBe(5000);
  expect(performance.now() - started).toBeLessThan(15_000);
});

it("a hostile line is only ever text in the log, in the level word and in the end marker", async () => {
  await opened();
  const html =
    '<img src=x onerror="document.title=\'pwned\'"><script>document.title="pwned"</script>';
  await answer(
    0,
    poll(1, {
      lines: [
        line(0, html),
        line(0, `{"level":"error","msg":"${html.replace(/"/g, "'")}"}`),
        line(0, "Conexão <b>encerrada</b>", true),
      ],
    }),
  );
  await waitFor(() => expect(rowCount()).toBe(3));
  const log = screen.getByRole("log");
  expect(log.querySelector("img, script, b")).toBeNull();
  expect(log.textContent).toContain("<img src=x");
  expect(document.title).not.toBe("pwned");
  toggle("Expressão regular");
  typed("<img|<b>");
  await waitFor(() => expect(rowCount()).toBe(3));
  expect(log.querySelector("img, script, b")).toBeNull();
});

it("the export says what else narrowed the lines, so a file never reads as the whole log", async () => {
  await opened();
  await answer(0, poll(1, { lines: timed(30) }));
  await waitFor(() => expect(rowCount()).toBe(30));
  const exported = async () => {
    invoke.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Exportar linhas exibidas…" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("export_logs", expect.anything()));
    return (invoke.mock.calls.find(([name]) => name === "export_logs")![1].content as string).split(
      "\n",
    );
  };
  expect((await exported()).slice(0, 3)).toEqual([
    "# DimKube · logs · contexto: dev",
    "# 30 linhas exibidas",
    "[team/web-1/app] 2026-10-26T12:00:00.000Z INFO tick 0",
  ]);
  toggle("Expressão regular");
  toggle("Diferenciar maiúsculas");
  toggle(/Inverter/);
  typed("ERROR");
  await waitFor(() => expect(rowCount()).toBe(27));
  toggle("Sem nível (0)");
  fireEvent.click(screen.getAllByRole("button", { name: /UTC · linhas:/ })[0]);
  await waitFor(() => expect(screen.getByText(/Intervalo escolhido/)).toBeTruthy());
  const head = (await exported()).slice(0, 4);
  expect(head[0]).toBe("# DimKube · logs · contexto: dev");
  expect(head[1]).toBe("# 1 linha exibida (filtro: ERROR)");
  expect(head[2]).toBe(
    "# Filtros: expressão regular; diferencia maiúsculas; inverso; níveis: Fatal, Erro, Aviso, Info, Debug, Trace; período: 12:00:00.000 a 12:00:00.933 UTC",
  );
});
