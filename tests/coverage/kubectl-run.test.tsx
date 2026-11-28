// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KubectlPanel } from "../../src/components/KubectlPanel";
import type { ConnectionInfo, KubectlLine, KubectlRunPoll } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const connections: ConnectionInfo[] = [
  {
    id: "a",
    name: "ctx-a",
    source: "a.yaml",
    trusted: true,
    current: false,
    error: null,
  } as ConnectionInfo,
];

const out = (text: string): KubectlLine => ({ stream: "stdout", text });
const err = (text: string): KubectlLine => ({ stream: "stderr", text });

const poll = (changes: Partial<KubectlRunPoll> = {}): KubectlRunPoll => ({
  seq: 1,
  state: "running",
  exitCode: null,
  signaled: false,
  message: null,
  durationMs: 40,
  lines: [],
  lost: 0,
  truncated: 0,
  closed: false,
  ...changes,
});
const exited = (seq: number, changes: Partial<KubectlRunPoll> = {}) =>
  poll({ seq, state: "exited", exitCode: 0, closed: true, durationMs: 1500, ...changes });

let started: (request: {
  connectionId: string;
  namespace: string;
  args: string[];
  binaryPath: string | null;
  record: boolean;
}) => unknown;
let polls: Array<unknown | (() => Promise<unknown>)>;
let idCounter: number;
/** When set, the start of a run waits for it. */
let runGate: Promise<unknown> | null;

beforeEach(() => {
  invoke.mockReset();
  idCounter = 0;
  runGate = null;
  polls = [];
  started = (request) => ({
    id: `kubectl-${++idCounter}`,
    recorded: false,
    preview: {
      path: "C:\\tools\\kubectl.exe",
      origin: "path",
      connectionId: request.connectionId,
      context: "ctx-a",
      namespace: request.namespace,
      argv: [
        "--kubeconfig=<kubeconfig da conexão>",
        "--context=ctx-a",
        `--namespace=${request.namespace}`,
        ...request.args,
      ],
      display: `kubectl --context=ctx-a --namespace=${request.namespace} ${request.args.join(" ")}`,
    },
  });
  invoke.mockImplementation(async (command: string, args: never) => {
    if (command === "kubectl_run") {
      if (runGate) return runGate;
      const result = started(args);
      if (typeof result === "string") throw result;
      return result;
    }
    if (command === "kubectl_poll") {
      const next = polls.shift();
      if (next === undefined) return new Promise(() => {});
      if (typeof next === "function") return next();
      if (typeof next === "string") throw next;
      return next;
    }
    if (command === "kubectl_cancel" || command === "kubectl_release") return undefined;
    if (command === "kubectl_store")
      return { historyEnabled: false, history: [], favorites: [], warning: null };
    throw Error(`Unexpected command ${command}`);
  });
});
afterEach(cleanup);

const open = () =>
  render(
    <KubectlPanel
      connections={connections}
      labels={{ a: "Dev" }}
      preferred="a"
      defaultNamespace="team-a"
    />,
  );
const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);
const type = (value: string) =>
  fireEvent.change(screen.getByLabelText(/Comando \(sem/), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const status = () => screen.getByRole("status", { name: "Estado da execução" }).textContent;
const output = () => screen.getByLabelText("Saída do kubectl");

it("runs the typed words in the chosen namespace and shows the output as it arrives", async () => {
  polls = [
    poll({ seq: 1, lines: [out("NAME READY")] }),
    poll({ seq: 3, lines: [err("Warning: synthetic"), out("web 1/1")] }),
    exited(4),
  ];
  open();
  type('get pods -l "tier in (a,b)"');
  press("Executar");
  await waitFor(() => expect(status()).toContain("Concluído, código de saída 0, em 1,5 s."));
  expect(calls("kubectl_run")[0][1]).toEqual({
    connectionId: "a",
    namespace: "team-a",
    args: ["get", "pods", "-l", "tier in (a,b)"],
    binaryPath: null,
    record: true,
  });
  const lines = within(output()).getAllByText(/./);
  expect(lines.map((line) => line.textContent?.trimEnd())).toEqual([
    "NAME READY",
    "Warning: synthetic",
    "web 1/1",
  ]);
  expect(lines.map((line) => line.getAttribute("data-stream"))).toEqual([
    "stdout",
    "stderr",
    "stdout",
  ]);
  // The polls continue from the sequence each answer reported.
  expect(calls("kubectl_poll").map(([, args]) => (args as { afterSeq: number }).afterSeq)).toEqual([
    0, 1, 3,
  ]);
  expect(calls("kubectl_poll")[0][1]).toMatchObject({ id: "kubectl-1", waitMs: 25_000 });
  // The finished run is released, and there is nothing left to cancel.
  expect(calls("kubectl_release")).toEqual([["kubectl_release", { id: "kubectl-1" }]]);
  expect(screen.queryByRole("button", { name: "Cancelar execução" })).toBeNull();
  expect(screen.getByText(/kubectl --context=ctx-a --namespace=team-a get pods/)).toBeTruthy();
});

it("output is text: markup in it is never rendered", async () => {
  polls = [poll({ seq: 1, lines: [out('<img src=x onerror="alert(1)"><b>bold</b>')] }), exited(2)];
  open();
  type("logs web");
  press("Executar");
  await waitFor(() => expect(status()).toContain("Concluído"));
  expect(output().querySelector("img, b")).toBeNull();
  expect(output().textContent).toContain('<img src=x onerror="alert(1)"><b>bold</b>');
});

it("a non-zero exit code, a signal and a command that never printed are told apart", async () => {
  polls = [exited(1, { exitCode: 7, durationMs: 80 })];
  open();
  type("get pod missing");
  press("Executar");
  await waitFor(() => expect(status()).toBe("Terminou com código de saída 7 em 80 ms."));
  expect(output().textContent).toBe("");

  polls = [exited(1, { exitCode: null, signaled: true, durationMs: 2100 })];
  press("Executar");
  await waitFor(() => expect(status()).toBe("Encerrado por um sinal do sistema após 2,1 s."));
});

it("cancelling asks the backend to end the run and reports the cancellation", async () => {
  let release: (value: unknown) => void = () => {};
  polls = [
    poll({ seq: 1, lines: [out("started")] }),
    () => new Promise((resolve) => (release = resolve)),
  ];
  open();
  type("logs -f web");
  press("Executar");
  await screen.findByText("started");
  expect(status()).toBe("Executando…");
  // Only one run at a time: the button is off while it runs.
  expect((screen.getByRole("button", { name: "Executar" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  press("Cancelar execução");
  expect(calls("kubectl_cancel")).toEqual([["kubectl_cancel", { id: "kubectl-1" }]]);
  await act(async () => {
    release(
      poll({
        seq: 2,
        state: "cancelled",
        message: "Execução cancelada.",
        closed: true,
        durationMs: 900,
      }),
    );
  });
  await waitFor(() => expect(status()).toBe("Execução cancelada após 900 ms."));
  expect(screen.queryByRole("button", { name: "Cancelar execução" })).toBeNull();
  expect(calls("kubectl_release")).toHaveLength(1);
  expect((screen.getByRole("button", { name: "Executar" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});

it("a refusal of the backend is shown as it came and starts no polling", async () => {
  started = () => "O verbo “delete” não está na lista de leitura do console (get, describe).";
  open();
  type("delete pod web");
  press("Executar");
  await screen.findByRole("status", { name: "Estado da execução" });
  expect(status()).toBe(
    "O verbo “delete” não está na lista de leitura do console (get, describe).",
  );
  // Said once: the status line is the message.
  expect(screen.queryByRole("alert")).toBeNull();
  expect(calls("kubectl_poll")).toHaveLength(0);
  expect(calls("kubectl_release")).toHaveLength(0);
});

it("a start answer that is not an error string gets a fixed message", async () => {
  started = () => ({ id: "not-an-id" });
  open();
  type("get pods");
  press("Executar");
  await screen.findByRole("status", { name: "Estado da execução" });
  await waitFor(() => expect(status()).toBe("Não foi possível acompanhar a execução do kubectl."));
});

it("unclosed quotes never reach the backend", () => {
  open();
  type('get pods -l "a');
  press("Executar");
  expect(screen.getByRole("alert").textContent).toBe("Aspas não fechadas no comando.");
  expect(calls("kubectl_run")).toHaveLength(0);
});

it("an answer that contradicts itself stops the follow-up and releases the run", async () => {
  polls = [poll({ seq: 1, state: "exited", exitCode: 0, closed: false })];
  open();
  type("get pods");
  press("Executar");
  await waitFor(() => expect(status()).toBe("Não foi possível acompanhar a execução do kubectl."));
  await waitFor(() => expect(calls("kubectl_release")).toHaveLength(1));
  expect(calls("kubectl_poll")).toHaveLength(1);
});

it("leaving the panel releases the run and stops polling", async () => {
  polls = [poll({ seq: 1, lines: [out("started")] })];
  const view = open();
  type("logs -f web");
  press("Executar");
  await screen.findByText("started");
  view.unmount();
  expect(calls("kubectl_release")).toEqual([["kubectl_release", { id: "kubectl-1" }]]);
  const before = calls("kubectl_poll").length;
  await new Promise((resolve) => setTimeout(resolve, 350));
  expect(calls("kubectl_poll").length).toBe(before);
});

it("a run that is answered after the panel was left is released without being polled", async () => {
  let answer: (value: unknown) => void = () => {};
  const request = {
    connectionId: "a",
    namespace: "team-a",
    args: ["get", "pods"],
    binaryPath: null,
    record: true,
  };
  const result = started(request) as { id: string; preview: unknown };
  runGate = new Promise((resolve) => (answer = resolve));
  const view = open();
  type("get pods");
  press("Executar");
  view.unmount();
  await act(async () => {
    answer(result);
  });
  await waitFor(() =>
    expect(calls("kubectl_release")).toEqual([["kubectl_release", { id: result.id }]]),
  );
  expect(calls("kubectl_poll")).toHaveLength(0);
});

it("a new run replaces the previous one and releases it", async () => {
  polls = [exited(1, { lines: [out("first run")] })];
  open();
  type("get pods");
  press("Executar");
  await screen.findByText("first run");
  polls = [exited(1, { lines: [out("second run")] })];
  press("Executar");
  await screen.findByText("second run");
  expect(screen.queryByText("first run")).toBeNull();
  expect(calls("kubectl_run")).toHaveLength(2);
  expect(calls("kubectl_release").map(([, args]) => args)).toEqual([
    { id: "kubectl-1" },
    { id: "kubectl-2" },
  ]);
});

it("an unchanged answer waits before the next poll instead of spinning", async () => {
  polls = [poll({ seq: 0 }), poll({ seq: 0 }), exited(1, { lines: [out("done")] })];
  open();
  type("wait --for=condition=Ready pod/web");
  press("Executar");
  await screen.findByText("done");
  expect(calls("kubectl_poll")).toHaveLength(3);
  expect(calls("kubectl_poll").map(([, args]) => (args as { afterSeq: number }).afterSeq)).toEqual([
    0, 0, 0,
  ]);
});

it("only the latest lines stay on screen and what was lost or cut is told", async () => {
  const many = Array.from({ length: 6000 }, (_, index) => out(`line ${index}`));
  polls = [exited(6001, { lines: many, lost: 12, truncated: 3 })];
  open();
  type("logs web");
  press("Executar");
  await waitFor(() => expect(status()).toContain("Concluído"));
  expect(screen.getByText("Mostrando as últimas 5000 de 6000 linhas.")).toBeTruthy();
  expect(screen.getByText(/12 linha\(s\) não foram lidas a tempo/)).toBeTruthy();
  expect(screen.getByText(/3 linha\(s\) muito longas foram cortadas em 16 KiB/)).toBeTruthy();
  const shown = output().textContent ?? "";
  expect(shown.startsWith("line 1000\n")).toBe(true);
  expect(shown.endsWith("line 5999\n")).toBe(true);
  expect(shown).not.toContain("line 999\n");
});

it("the view follows new output unless the reader scrolled up", async () => {
  const gates: Array<(value: unknown) => void> = [];
  const gate = () => new Promise((resolve) => gates.push(resolve));
  polls = [poll({ seq: 1, lines: [out("one")] }), gate, gate];
  open();
  type("logs -f web");
  press("Executar");
  await screen.findByText("one");
  const box = output();
  Object.defineProperty(box, "scrollHeight", { value: 1000, configurable: true });
  Object.defineProperty(box, "clientHeight", { value: 100, configurable: true });
  Object.defineProperty(box, "scrollTop", { value: 0, writable: true, configurable: true });
  await waitFor(() => expect(gates).toHaveLength(1));
  await act(async () => {
    gates[0](poll({ seq: 2, lines: [out("two")] }));
  });
  await screen.findByText("two");
  expect(box.scrollTop).toBe(1000);
  // Scrolled up: the position is kept when more arrives.
  box.scrollTop = 10;
  fireEvent.scroll(box);
  await waitFor(() => expect(gates).toHaveLength(2));
  await act(async () => {
    gates[1](poll({ seq: 3, lines: [out("three")] }));
  });
  await screen.findByText("three");
  expect(box.scrollTop).toBe(10);
});
