// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import type { DiscoveredSources, LogLine, LogPoll, ResourceRef } from "../../src/types";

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
const tab = (target: ResourceRef = reference): DetailTab => ({
  id: "detail-1",
  key: "k",
  capturedAt: 0,
  row: {
    reference: target,
    context: "local",
    name: target.name,
    uid: target.uid,
    namespace: target.namespace,
    status: "Running",
    detail: null,
    ready: "1/1",
    restarts: 0,
    ageSeconds: 1,
  },
});
const containers = [
  { name: "app", kind: "container" as const },
  { name: "sidecar", kind: "container" as const },
  { name: "init-db", kind: "init" as const },
];
const discovered = (
  pods = [{ reference, containers }],
  changes: Partial<DiscoveredSources> = {},
) => ({
  pods,
  truncated: false,
  note: null,
  ...changes,
});
const sourceInfo = (index: number, pod = "web-1", container = "app") => ({
  index,
  namespace: "team",
  pod,
  container,
});
const line = (src: number, text: string, notice = false): LogLine => ({ src, text, notice });
const poll = (seq: number, changes: Partial<LogPoll> = {}, sources = 1): LogPoll => ({
  seq,
  state: "streaming",
  message: null,
  sources: Array.from({ length: sources }, () => ({
    state: "streaming" as const,
    message: null,
    reconnects: 0,
  })),
  lines: [],
  lost: 0,
  truncated: 0,
  closed: false,
  ...changes,
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
};
const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);

let pending: ReturnType<typeof deferred<unknown>>[];
let found: DiscoveredSources;
let started: { id: string; sources: ReturnType<typeof sourceInfo>[] } | (() => never);
beforeEach(() => {
  invoke.mockReset();
  pending = [];
  found = discovered();
  started = { id: "logs-1", sources: [sourceInfo(0)] };
  invoke.mockImplementation(async (command: string, args?: { content?: string }) => {
    if (command === "logs_sources") return found;
    if (command === "logs_start") {
      if (typeof started === "function") return started();
      return started;
    }
    if (command === "logs_poll") {
      const next = deferred<unknown>();
      pending.push(next);
      return next.promise;
    }
    if (command === "export_logs") return args?.content ? "logs.txt" : null;
    return undefined;
  });
});

/** The logs are a section (tab) of the detail. */
const openLogsTab = () => fireEvent.click(screen.getByRole("button", { name: "Logs" }));

async function openedPanel(target: ResourceRef = reference) {
  const view = render(<ResourceDetail tab={tab(target)} contextLabel="dev" onClose={() => {}} />);
  openLogsTab();
  expect(screen.queryByRole("button", { name: "Ler logs" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Carregar origens" }));
  await screen.findByRole("group", { name: /Origens/ });
  return view;
}
const state = () => screen.getByRole("status", { name: "Estado dos logs" }).textContent ?? "";
const answer = (index: number, value: LogPoll) => act(async () => pending[index].resolve(value));
// The log draws a window of its rows: these read the rows in the page, whitespace
// normalized (the aligned columns are padded by the stylesheet), and the number of rows it holds.
const rowTexts = () =>
  Array.from(screen.getByRole("log").querySelectorAll(".log-row")).map((row) =>
    (row.textContent ?? "").replace(/\s+/g, " ").trim(),
  );
const output = () => rowTexts().join("\n");
const rowCount = () => Number(screen.getByRole("log").getAttribute("data-rows"));
/** Scrolls the log as the browser would, with a 320 px viewport, and returns the rows then drawn. */
const scrollLogTo = (top: number, height = 320, total = rowCount() * 20) => {
  const box = screen.getByRole("log");
  Object.defineProperty(box, "clientHeight", { value: height, configurable: true });
  Object.defineProperty(box, "scrollHeight", { value: total, configurable: true });
  box.scrollTop = top;
  fireEvent.scroll(box);
  return rowTexts();
};
const read = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Ler logs" }));
  await waitFor(() => expect(pending).toHaveLength(1));
};

it("offers logs for Pods and workloads that own Pods, and for nothing else", () => {
  for (const [group, resource] of [
    ["", "pods"],
    ["apps", "deployments"],
    ["apps", "replicasets"],
    ["apps", "statefulsets"],
    ["apps", "daemonsets"],
    ["batch", "jobs"],
  ]) {
    const view = render(
      <ResourceDetail
        tab={tab({ ...reference, group, resource, name: "x" })}
        contextLabel="dev"
        onClose={() => {}}
      />,
    );
    if (screen.queryByRole("button", { name: "Logs" })) openLogsTab();
    expect(screen.getByRole("button", { name: "Carregar origens" })).toBeTruthy();
    view.unmount();
  }
  for (const [group, resource] of [
    ["", "services"],
    ["", "secrets"],
    ["batch", "cronjobs"],
    ["example.com", "widgets"],
  ]) {
    const view = render(
      <ResourceDetail
        tab={tab({ ...reference, group, resource, name: "x" })}
        contextLabel="dev"
        onClose={() => {}}
      />,
    );
    if (screen.queryByRole("button", { name: "Logs" })) openLogsTab();
    expect(screen.queryByRole("button", { name: "Carregar origens" })).toBeNull();
    view.unmount();
  }
});

it("lists the sources, picks the first container of each Pod and never asks for logs before the action", async () => {
  found = discovered([
    { reference, containers },
    { reference: podRef("web-2", "uid-2"), containers: [{ name: "app", kind: "container" }] },
  ]);
  await openedPanel();
  const legend = screen.getByRole("group", { name: /Origens/ });
  expect(within(legend).getAllByRole("checkbox")).toHaveLength(4);
  expect(
    within(legend)
      .getAllByRole("checkbox")
      .map((box) => (box as HTMLInputElement).checked),
  ).toEqual([true, false, false, true]);
  expect(legend.textContent).toContain("2 de 8 no máximo");
  expect(calls("logs_sources")[0][1].reference).toEqual(reference);
  expect(calls("logs_start")).toHaveLength(0);
});

it("a workload with no Pods or an unusable selector says so instead of offering anything", async () => {
  found = discovered([], { note: "O seletor do workload está ausente." });
  render(<ResourceDetail tab={tab()} contextLabel="dev" onClose={() => {}} />);
  openLogsTab();
  fireEvent.click(screen.getByRole("button", { name: "Carregar origens" }));
  await screen.findByText("O seletor do workload está ausente.");
  expect(screen.queryByRole("button", { name: "Ler logs" })).toBeNull();
  found = discovered([], { truncated: true });
  fireEvent.click(screen.getByRole("button", { name: "Carregar origens" }));
  await screen.findByText(/Nenhum Pod com container/);
  expect(screen.getByText(/mais Pods do que os listados/)).toBeTruthy();
});

it("reads the chosen sources with the default options, with every line showing its origin", async () => {
  found = discovered([
    { reference, containers },
    { reference: podRef("web-2", "uid-2"), containers: [{ name: "app", kind: "container" }] },
  ]);
  started = { id: "logs-1", sources: [sourceInfo(0), sourceInfo(1, "web-2")] };
  await openedPanel();
  await read();
  expect(calls("logs_start")[0][1].request).toEqual({
    sources: [
      { reference, container: "app" },
      { reference: podRef("web-2", "uid-2"), container: "app" },
    ],
    tailLines: 200,
    previous: false,
    timestamps: false,
  });
  expect(calls("logs_poll")[0][1]).toEqual({ id: "logs-1", afterSeq: 0, waitMs: 25000 });
  // While reading, the choices cannot change and Parar is the way out.
  expect(screen.getByRole("button", { name: "Ler logs" })).toHaveProperty("disabled", true);
  expect(
    within(screen.getByRole("group", { name: /Origens/ }))
      .getAllByRole("checkbox")[1]
      .matches(":disabled"),
  ).toBe(true);
  await answer(0, poll(2, { lines: [line(0, "first"), line(1, "second")] }, 2));
  await waitFor(() => expect(output()).toBe("[team/web-1/app] first\n[team/web-2/app] second"));
  expect(state()).toContain("Transmitindo");
  expect(state()).toContain("2 linhas");
  const sources = within(screen.getByRole("table", { name: "Estado de cada origem" }));
  expect(sources.getByText("team/web-1/app")).toBeTruthy();
  expect(sources.getByText("team/web-2/app")).toBeTruthy();
  // A reconnection is a notice in the output and a count in the table.
  await waitFor(() => expect(pending).toHaveLength(2));
  await answer(
    1,
    poll(
      3,
      {
        lines: [line(0, "Conexão encerrada; reconectando.", true), line(0, "again")],
        sources: [{ state: "streaming", message: null, reconnects: 1 }, poll(0).sources[0]],
      },
      2,
    ),
  );
  await waitFor(() => expect(output()).toContain("[team/web-1/app] ⚠ Conexão encerrada"));
  expect(sources.getAllByRole("cell").some((cell) => cell.textContent === "1")).toBe(true);
  // The cluster ends the streams: the last state is explained and the controls come back.
  await waitFor(() => expect(pending).toHaveLength(3));
  await answer(
    2,
    poll(4, {
      state: "ended",
      closed: true,
      message: "2 de 2 leituras terminaram normalmente.",
      sources: [
        { state: "ended", message: "Fim.", reconnects: 1 },
        { state: "ended", message: "Fim.", reconnects: 0 },
      ],
    }),
  );
  await waitFor(() => expect(state()).toContain("Encerrado pelo cluster"));
  expect(screen.getByRole("button", { name: "Ler logs" })).toHaveProperty("disabled", false);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("logs_stop", { id: "logs-1" }));
});

it("never selects more than eight sources and cannot start with none", async () => {
  const many = Array.from({ length: 10 }, (_, n) => ({
    reference: podRef(`web-${n}`, `uid-${n}`),
    containers: [{ name: "app", kind: "container" as const }],
  }));
  found = discovered(many);
  await openedPanel();
  const boxes = within(screen.getByRole("group", { name: /Origens/ })).getAllByRole("checkbox");
  expect(boxes.filter((box) => (box as HTMLInputElement).checked)).toHaveLength(8);
  // At the limit the unchecked ones are disabled; unchecking frees one.
  expect(boxes.slice(8).every((box) => (box as HTMLInputElement).disabled)).toBe(true);
  fireEvent.click(boxes[0]);
  expect((boxes[8] as HTMLInputElement).disabled).toBe(false);
  for (const box of boxes) if ((box as HTMLInputElement).checked) fireEvent.click(box);
  expect(screen.getByRole("button", { name: "Ler logs" })).toHaveProperty("disabled", true);
  expect(calls("logs_start")).toHaveLength(0);
});

it("sends the tail, period, previous instance and timestamps", async () => {
  await openedPanel();
  fireEvent.change(screen.getByRole("spinbutton", { name: "Últimas linhas" }), {
    target: { value: "50" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Período" }), {
    target: { value: "3600" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: /Instância anterior/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Timestamps" }));
  fireEvent.click(screen.getByRole("button", { name: "Ler logs" }));
  await waitFor(() => expect(calls("logs_start")).toHaveLength(1));
  expect(calls("logs_start")[0][1].request).toEqual({
    sources: [{ reference, container: "app" }],
    tailLines: 50,
    sinceSeconds: 3600,
    previous: true,
    timestamps: true,
  });
});

it("an invalid tail blocks the read before anything is sent", async () => {
  await openedPanel();
  const tail = screen.getByRole("spinbutton", { name: "Últimas linhas" });
  for (const value of ["0", "5001", "-3", "1.5", ""]) {
    fireEvent.change(tail, { target: { value } });
    expect(screen.getByRole("button", { name: "Ler logs" })).toHaveProperty("disabled", true);
    expect(screen.getByText("Use de 1 a 5000 linhas.")).toBeTruthy();
  }
  fireEvent.change(tail, { target: { value: "5000" } });
  expect(screen.getByRole("button", { name: "Ler logs" })).toHaveProperty("disabled", false);
  expect(calls("logs_start")).toHaveLength(0);
});

it("the filter narrows what is shown without touching the buffer", async () => {
  await openedPanel();
  await read();
  await answer(
    0,
    poll(1, {
      lines: [line(0, "GET /saude 200"), line(0, "erro: falhou"), line(0, "GET /x 500")],
    }),
  );
  await waitFor(() => expect(output().split("\n")).toHaveLength(3));
  const box = screen.getByRole("searchbox", { name: "Filtrar linhas" });
  fireEvent.change(box, { target: { value: "ERRO" } });
  expect(output()).toBe("[team/web-1/app] ERRO erro: falhou");
  expect(screen.getByText(/1 de 3 linhas/)).toBeTruthy();
  // The origin is part of what the filter sees.
  fireEvent.change(box, { target: { value: "web-1/app] get" } });
  expect(output().split("\n")).toHaveLength(2);
  fireEvent.change(box, { target: { value: "" } });
  expect(output().split("\n")).toHaveLength(3);
});

it("pausing freezes the screen while new lines keep arriving into the bounded buffer", async () => {
  await openedPanel();
  await read();
  await answer(0, poll(1, { lines: [line(0, "one"), line(0, "two")] }));
  await waitFor(() => expect(output()).toContain("two"));
  fireEvent.click(screen.getByRole("button", { name: "Pausar tela" }));
  await waitFor(() => expect(pending).toHaveLength(2));
  await answer(1, poll(2, { lines: [line(0, "three"), line(0, "four")] }));
  await waitFor(() => expect(pending).toHaveLength(3));
  // The screen did not move, and it says how much it is missing.
  expect(output()).toBe("[team/web-1/app] one\n[team/web-1/app] two");
  expect(screen.getByText(/Tela pausada: 2 novas linhas/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retomar" }));
  expect(output().split("\n")).toHaveLength(4);
  expect(screen.queryByText(/Tela pausada/)).toBeNull();
  // Pausing never makes the buffer grow past its bound.
  fireEvent.click(screen.getByRole("button", { name: "Pausar tela" }));
  await answer(2, poll(3, { lines: Array.from({ length: 5000 }, (_, n) => line(0, `x${n}`)) }));
  await waitFor(() => expect(screen.getByText(/Tela pausada: 5000 novas linhas/)).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Retomar" }));
  // Only the newest 5000 lines are kept, and only a window of them is drawn.
  expect(rowCount()).toBe(5000);
  expect(rowTexts().length).toBeLessThan(100);
});

it("exports only on the explicit action, exactly the lines shown, and reports the outcome", async () => {
  await openedPanel();
  await read();
  await answer(0, poll(1, { lines: [line(0, "keep me"), line(0, "drop me")] }));
  await waitFor(() => expect(output()).toContain("drop me"));
  expect(calls("export_logs")).toHaveLength(0);
  fireEvent.change(screen.getByRole("searchbox", { name: "Filtrar linhas" }), {
    target: { value: "keep" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Exportar linhas exibidas…" }));
  await screen.findByText("Exportado para logs.txt.");
  expect(calls("export_logs")).toHaveLength(1);
  const content = calls("export_logs")[0][1].content as string;
  expect(content).toBe(
    "# DimKube · logs · contexto: dev\n# 1 linha exibida (filtro: keep)\n[team/web-1/app] keep me\n",
  );
  expect(content).not.toContain("drop me");
  // A cancelled dialog, a refusal and a strange failure each have their own fixed text.
  invoke.mockImplementation(async (command: string) =>
    command === "export_logs" ? null : undefined,
  );
  fireEvent.click(screen.getByRole("button", { name: "Exportar linhas exibidas…" }));
  await screen.findByText("Exportação cancelada.");
  invoke.mockImplementation(async (command: string) => {
    if (command === "export_logs") throw "Não foi possível gravar o arquivo.";
  });
  fireEvent.click(screen.getByRole("button", { name: "Exportar linhas exibidas…" }));
  await screen.findByText("Não foi possível gravar o arquivo.");
  invoke.mockImplementation(async (command: string) => {
    if (command === "export_logs") throw "C:\\Users\\private\\secret.txt";
  });
  fireEvent.click(screen.getByRole("button", { name: "Exportar linhas exibidas…" }));
  await screen.findByText("Não foi possível exportar os logs.");
});

it("Parar cancels the read: the session is stopped and a late answer never changes the screen", async () => {
  await openedPanel();
  await read();
  await answer(0, poll(1, { lines: [line(0, "kept")] }));
  await waitFor(() => expect(pending).toHaveLength(2));
  fireEvent.click(screen.getByRole("button", { name: "Parar" }));
  expect(invoke).toHaveBeenCalledWith("logs_stop", { id: "logs-1" });
  expect(state()).toContain("Parado");
  await answer(1, poll(2, { lines: [line(0, "late")] }));
  // Stopping puts the end of the origin on the screen; the late answer adds nothing.
  expect(output()).toBe(
    "[team/web-1/app] kept\n── Fim do fluxo · team/web-1/app · Leitura encerrada ──",
  );
  expect(state()).toContain("Parado");
  expect(calls("logs_poll")).toHaveLength(2);
  started = { id: "logs-2", sources: [sourceInfo(0)] };
  fireEvent.click(screen.getByRole("button", { name: "Ler logs" }));
  await waitFor(() => expect(calls("logs_start")).toHaveLength(2));
});

it("leaving the tab stops the stream and a start that finishes afterwards is stopped at once", async () => {
  const slow = deferred<unknown>();
  invoke.mockImplementation(async (command: string) => {
    if (command === "logs_sources") return found;
    if (command === "logs_start") return slow.promise;
    return undefined;
  });
  const view = await openedPanel();
  fireEvent.click(screen.getByRole("button", { name: "Ler logs" }));
  await waitFor(() => expect(calls("logs_start")).toHaveLength(1));
  view.unmount();
  await act(async () => slow.resolve({ id: "logs-9", sources: [sourceInfo(0)] }));
  expect(invoke).toHaveBeenCalledWith("logs_stop", { id: "logs-9" });
  expect(calls("logs_poll")).toHaveLength(0);
});

it("states of failure are explained with fixed texts", async () => {
  for (const [value, label] of [
    ["denied", "Sem permissão"],
    ["not-found", "Não encontrado"],
    ["failed", "Falha na leitura"],
    ["stopped", "Leitura encerrada"],
  ] as const) {
    invoke.mockClear();
    pending = [];
    const view = await openedPanel();
    await read();
    await answer(
      0,
      poll(1, {
        state: value,
        closed: true,
        message: "Texto fixo do backend.",
        sources: [{ state: value, message: "Texto fixo do backend.", reconnects: 0 }],
      }),
    );
    await waitFor(() => expect(state()).toContain(label));
    expect(state()).toContain("Texto fixo do backend.");
    expect(screen.getByRole("button", { name: "Ler logs" })).toHaveProperty("disabled", false);
    view.unmount();
  }
});

it("only the backend's own refusals are shown as they are; anything else is generic", async () => {
  await openedPanel();
  const limit =
    "Limite de 6 leituras de logs simultâneas atingido. Pare uma leitura para abrir outra.";
  started = () => {
    throw limit;
  };
  fireEvent.click(screen.getByRole("button", { name: "Ler logs" }));
  await waitFor(() => expect(state()).toContain(limit));
  expect(state()).toContain("Falha na leitura");
  started = () => {
    throw "token=private-secret https://private.invalid";
  };
  fireEvent.click(screen.getByRole("button", { name: "Ler logs" }));
  await waitFor(() => expect(state()).toContain("Não foi possível ler os logs"));
  expect(state()).not.toContain("private");
  // An answer for sources this session does not have, or a violation of the protocol, ends it.
  started = { id: "logs-3", sources: [sourceInfo(0)] };
  fireEvent.click(screen.getByRole("button", { name: "Ler logs" }));
  await waitFor(() => expect(pending).toHaveLength(1));
  await act(async () => pending[0].resolve(poll(1, {}, 2)));
  await waitFor(() => expect(state()).toContain("Não foi possível ler os logs"));
  fireEvent.click(screen.getByRole("button", { name: "Ler logs" }));
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () => pending[1].resolve({ seq: 1, state: "streaming", lines: [7] }));
  await waitFor(() => expect(state()).toContain("Não foi possível ler os logs"));
});

it("lost and cut lines are reported and only the most recent 5000 lines are kept", async () => {
  await openedPanel();
  await read();
  await answer(
    0,
    poll(1, {
      lines: Array.from({ length: 4000 }, (_, n) => line(0, `a${n}`)),
      lost: 12,
      truncated: 2,
    }),
  );
  await waitFor(() => expect(pending).toHaveLength(2));
  await answer(
    1,
    poll(2, {
      lines: Array.from({ length: 2000 }, (_, n) => line(0, `b${n}`)),
      lost: 3,
      truncated: 2,
    }),
  );
  await waitFor(() => expect(state()).toContain("5000 linhas"));
  expect(rowCount()).toBe(5000);
  expect(rowTexts()[0]).toBe("[team/web-1/app] a1000");
  const last = scrollLogTo(5000 * 20 - 320);
  expect(last[last.length - 1]).toBe("[team/web-1/app] b1999");
  expect(last.length).toBeLessThan(100);
  expect(screen.getByText(/15 linhas antigas foram descartadas/)).toBeTruthy();
  expect(screen.getByText(/2 linhas passaram do tamanho máximo e foram cortadas/)).toBeTruthy();
  await waitFor(() => expect(pending).toHaveLength(3));
  await answer(2, poll(3, { lines: [line(0, "c")], lost: 1, truncated: 1 }));
  await waitFor(() =>
    expect(screen.getByText(/1 linha passou do tamanho máximo e foi cortada/)).toBeTruthy(),
  );
  expect(screen.getByText(/16 linhas antigas foram descartadas/)).toBeTruthy();
});

it("an answer that does not change anything never spins the loop", async () => {
  await openedPanel();
  await read();
  const before = Date.now();
  await answer(0, poll(0));
  await act(async () => {});
  expect(pending).toHaveLength(1);
  await waitFor(() => expect(pending).toHaveLength(2));
  expect(Date.now() - before).toBeGreaterThanOrEqual(200);
});

it("failures to look for sources are shown and the other buttons are blocked meanwhile", async () => {
  const slow = deferred<unknown>();
  invoke.mockImplementation(async (command: string) => {
    if (command === "logs_sources") return slow.promise;
    return undefined;
  });
  render(<ResourceDetail tab={tab()} contextLabel="dev" onClose={() => {}} />);
  openLogsTab();
  fireEvent.click(screen.getByRole("button", { name: "Carregar origens" }));
  expect(screen.getByRole("button", { name: "Procurando origens…" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByRole("button", { name: "Carregar detalhes e eventos" })).toHaveProperty(
    "disabled",
    true,
  );
  await act(async () =>
    slow.resolve({
      pods: [{ reference: podRef("web-1", "pod-uid"), containers: [] }],
      truncated: "x",
      note: null,
    }),
  );
  await screen.findByText(/Não foi possível procurar as origens de logs/);
  invoke.mockImplementation(async (command: string) => {
    if (command === "logs_sources") throw "Este tipo não tem logs para ler.";
  });
  fireEvent.click(screen.getByRole("button", { name: "Carregar origens" }));
  await screen.findByText("Este tipo não tem logs para ler.");
});
