// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TerminalPanel } from "../../src/components/TerminalPanel";
import { WANTED_DEPENDENCIES } from "../../src/lib/dependencies";
import type { DependencyInfo, ShellInfo, TerminalPoll } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

// The real emulator is exercised in a browser (tests/e2e/terminal.spec.ts); here only what the
// panel does around it.
const fakes = vi.hoisted(() => {
  const state = { terminals: [] as FakeTerminal[] };
  class FakeTerminal {
    options: Record<string, unknown>;
    cols = 80;
    rows = 24;
    textarea: HTMLTextAreaElement | undefined = document.createElement("textarea");
    written: Uint8Array[] = [];
    data: ((value: string) => void) | null = null;
    resize: ((value: { cols: number; rows: number }) => void) | null = null;
    disposed = false;
    constructor(options: Record<string, unknown>) {
      this.options = options;
      state.terminals.push(this);
    }
    keyHandler: ((event: KeyboardEvent) => boolean) | null = null;
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      this.keyHandler = handler;
    }
    loadAddon() {}
    open() {}
    onData(listener: (value: string) => void) {
      this.data = listener;
    }
    onResize(listener: (value: { cols: number; rows: number }) => void) {
      this.resize = listener;
    }
    write(bytes: Uint8Array) {
      this.written.push(bytes);
    }
    focus() {}
    dispose() {
      this.disposed = true;
    }
  }
  class FakeFit {
    fit = vi.fn();
  }
  class FakeObserver {
    observe() {}
    disconnect() {}
  }
  return { state, FakeTerminal, FakeFit, FakeObserver };
});
vi.mock("@xterm/xterm", () => ({ Terminal: fakes.FakeTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: fakes.FakeFit }));

const shells: ShellInfo[] = [
  {
    id: "pwsh",
    label: "PowerShell 7",
    path: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
    default: true,
  },
  { id: "cmd", label: "Prompt de Comando", path: "C:\\WINDOWS\\System32\\cmd.exe", default: false },
];
// Every program found: the list under the terminal is not what these tests are about.
const programs: DependencyInfo[] = WANTED_DEPENDENCIES.map((item) => ({
  ...item,
  status: "found" as const,
  path: "C:\\tools\\" + item.id + ".exe",
}));
const b64 = (text: string) => btoa(text);
const running = (seq: number, data: string, changes: Partial<TerminalPoll> = {}): TerminalPoll => ({
  seq,
  state: "running",
  exitCode: null,
  signal: null,
  message: null,
  data: b64(data),
  lost: 0,
  closed: false,
  ...changes,
});

let shellAnswer: ShellInfo[] | string;
let polls: Array<TerminalPoll | string | (() => Promise<TerminalPoll>)>;
let calls: Array<[string, Record<string, unknown> | undefined]>;
let openAnswers: Array<string | Error | string[]>;
let writeGate: Promise<void> | null;
/** Zero-based positions of the terminal_write calls that fail. */
let writeFailures: number[];

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", fakes.FakeObserver);
  fakes.state.terminals.length = 0;
  invoke.mockReset();
  shellAnswer = shells;
  polls = [];
  calls = [];
  openAnswers = ["term-1"];
  writeGate = null;
  writeFailures = [];
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    calls.push([command, args]);
    if (command === "terminal_dependencies") return programs;
    if (command === "terminal_shells") {
      if (typeof shellAnswer === "string") throw shellAnswer;
      return shellAnswer;
    }
    if (command === "terminal_open_local") {
      const next = openAnswers.length > 1 ? openAnswers.shift() : openAnswers[0];
      if (typeof next === "string" && next.startsWith("!")) throw next.slice(1);
      return next;
    }
    if (command === "terminal_poll") {
      // Like the long poll of the backend: when nothing is queued the answer waits.
      const next = polls.shift();
      if (next === undefined) return new Promise(() => undefined);
      if (typeof next === "string") throw next;
      return typeof next === "function" ? next() : next;
    }
    if (command === "terminal_write") {
      const position = calls.filter(([name]) => name === "terminal_write").length - 1;
      if (writeFailures.includes(position)) throw "Não foi possível enviar ao terminal.";
      if (writeGate) await writeGate;
    }
    return undefined;
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const calls_of = (command: string) =>
  calls.filter(([name]) => name === command).map(([, args]) => args);
const open = async (strict = false) => {
  render(
    strict ? (
      <StrictMode>
        <TerminalPanel />
      </StrictMode>
    ) : (
      <TerminalPanel />
    ),
  );
  await flush();
};
const launch = async () => {
  await act(async () => {
    fireEvent.click(button("Abrir terminal"));
  });
  await flush();
};

it("says in the screen that a terminal is not read-only and starts nothing until asked", async () => {
  await open();
  const note = screen.getByRole("note");
  expect(note.textContent).toContain("não é somente leitura");
  expect(note.textContent).toContain("kubectl delete");
  expect(note.textContent).toContain("não é gravada");
  expect(calls_of("terminal_shells")).toHaveLength(1);
  expect(calls_of("terminal_open_local")).toEqual([]);
  expect(fakes.state.terminals).toHaveLength(0);
});

it("lists the shells found, the default chosen, and shows which program each is", async () => {
  await open();
  const select = screen.getByLabelText("Shell") as HTMLSelectElement;
  expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
    "PowerShell 7 (padrão)",
    "Prompt de Comando",
  ]);
  expect(select.value).toBe("pwsh");
  expect(screen.getByText(/pwsh\.exe/)).toBeTruthy();
  fireEvent.change(select, { target: { value: "cmd" } });
  expect(screen.getByText(/cmd\.exe/)).toBeTruthy();
});

it("opens the shell chosen, in the directory typed, with the size the emulator has", async () => {
  polls = [running(1, "PS> ")];
  await open();
  fireEvent.change(screen.getByLabelText("Shell"), { target: { value: "cmd" } });
  fireEvent.change(screen.getByLabelText("Diretório inicial"), {
    target: { value: " C:\\Users\\Ana Maria\\projetos " },
  });
  await launch();
  expect(calls_of("terminal_open_local")).toEqual([
    { shell: "cmd", cwd: "C:\\Users\\Ana Maria\\projetos", rows: 24, cols: 80 },
  ]);
  expect(screen.getByRole("status").textContent).toContain("Terminal em execução");
  // What the program printed reaches the emulator as bytes.
  const terminal = fakes.state.terminals[0];
  expect(Array.from(terminal.written[0])).toEqual(Array.from(new TextEncoder().encode("PS> ")));
  // No directory typed: the home directory (null).
  cleanup();
  calls = [];
  await open();
  await launch();
  expect(calls_of("terminal_open_local")[0]).toMatchObject({ shell: "pwsh", cwd: null });
});

it("sends what is typed in the order it was typed, even when the first is slow", async () => {
  polls = [running(1, "")];
  await open();
  await launch();
  let release: () => void = () => undefined;
  writeGate = new Promise<void>((resolve) => (release = resolve));
  const terminal = fakes.state.terminals[0];
  terminal.data?.("ls");
  terminal.data?.("\r");
  terminal.data?.("\u0003");
  await flush();
  // Only the first has left: the others wait for it.
  expect(calls_of("terminal_write")).toEqual([{ id: "term-1", data: "ls" }]);
  writeGate = null;
  release();
  await flush();
  await flush();
  await flush();
  expect(calls_of("terminal_write")).toEqual([
    { id: "term-1", data: "ls" },
    { id: "term-1", data: "\r" },
    { id: "term-1", data: "\u0003" },
  ]);
});

it("tells the program the new size when the emulator is resized", async () => {
  polls = [running(1, "")];
  await open();
  await launch();
  fakes.state.terminals[0].resize?.({ cols: 120, rows: 40 });
  await flush();
  expect(calls_of("terminal_resize")).toEqual([{ id: "term-1", rows: 40, cols: 120 }]);
});

it("says how the program ended, and a fixed message from the app is shown as it is", async () => {
  polls = [running(1, "bye"), running(2, "", { state: "exited", exitCode: 3, closed: true })];
  await open();
  await launch();
  await flush();
  expect(screen.getByRole("status").textContent).toBe("O programa terminou com código 3.");
  // After the end, polling stops.
  const polled = calls_of("terminal_poll").length;
  await flush();
  expect(calls_of("terminal_poll")).toHaveLength(polled);
  cleanup();
  polls = [
    running(1, "", { state: "stopped", closed: true, message: "O terminal foi encerrado." }),
  ];
  await open();
  await launch();
  await flush();
  expect(screen.getByRole("status").textContent).toBe("O terminal foi encerrado.");
});

it("output that was lost is said without hiding what arrived", async () => {
  polls = [running(1, "partial", { lost: 4 })];
  await open();
  await launch();
  expect(screen.getByRole("status").textContent).toContain("Parte da saída foi perdida");
  expect(fakes.state.terminals[0].written).toHaveLength(1);
});

it("a shell that cannot be started is said, and the form is still there to try another", async () => {
  openAnswers = ["!O programa do terminal precisa de um caminho absoluto válido."];
  await open();
  await launch();
  expect(screen.getByRole("status").textContent).toBe(
    "O programa do terminal precisa de um caminho absoluto válido.",
  );
  expect(calls_of("terminal_poll")).toEqual([]);
  // Closing it brings the form back.
  fireEvent.click(button("Encerrar terminal"));
  expect(button("Abrir terminal")).toBeTruthy();
});

it("a poll that fails ends the follow-up with the reason and a malformed one is not trusted", async () => {
  polls = ["Terminal desconhecido ou encerrado."];
  await open();
  await launch();
  expect(screen.getByRole("status").textContent).toBe("Terminal desconhecido ou encerrado.");
  cleanup();
  fakes.state.terminals.length = 0;
  polls = [{ ...running(1, ""), state: "running", closed: true }];
  await open();
  await launch();
  expect(screen.getByRole("status").textContent).toBe("A conexão com o terminal falhou.");
  expect(fakes.state.terminals[0].written).toHaveLength(0);
});

it("ending the terminal closes the session and brings the form back, and it can be opened again", async () => {
  polls = [running(1, "")];
  await open();
  await launch();
  fireEvent.click(button("Encerrar terminal"));
  await flush();
  expect(calls_of("terminal_close")).toEqual([{ id: "term-1" }]);
  expect(fakes.state.terminals[0].disposed).toBe(true);
  expect(screen.getByText("Terminal encerrado.")).toBeTruthy();
  openAnswers = ["term-2"];
  await launch();
  expect(calls_of("terminal_open_local")).toHaveLength(2);
  fireEvent.click(button("Reabrir com o mesmo shell"));
  await flush();
  expect(calls_of("terminal_close").map((args) => args?.id)).toEqual(["term-1", "term-2"]);
});

it("leaving the screen closes the session, and a start that was still in flight is closed when it answers", async () => {
  let answer: (id: string) => void = () => undefined;
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    calls.push([command, args]);
    if (command === "terminal_dependencies") return programs;
    if (command === "terminal_shells") return shells;
    if (command === "terminal_open_local")
      return new Promise<string>((resolve) => (answer = resolve));
    return undefined;
  });
  const view = render(<TerminalPanel />);
  await flush();
  await launch();
  view.unmount();
  await act(async () => answer("late-session"));
  await flush();
  expect(calls_of("terminal_close")).toEqual([{ id: "late-session" }]);
  expect(calls_of("terminal_poll")).toEqual([]);
});

it("no shell and a failure to look for shells are told, and nothing can be opened", async () => {
  shellAnswer = [];
  await open();
  expect(screen.getByRole("alert").textContent).toContain("Nenhum shell conhecido");
  expect(screen.queryByRole("button", { name: "Abrir terminal" })).toBeNull();
  cleanup();
  shellAnswer = "Falha ao procurar.";
  await open();
  expect(screen.getByRole("alert").textContent).toBe("Falha ao procurar.");
  expect(screen.queryByRole("button", { name: "Abrir terminal" })).toBeNull();
});

it("in a development build that mounts twice, no session is left running", async () => {
  openAnswers = ["term-1", "term-2"];
  polls = [running(1, "")];
  await open(true);
  await launch();
  const opened = calls_of("terminal_open_local").length;
  const closed = calls_of("terminal_close").map((args) => args?.id);
  // Every session opened but the one in use was closed.
  expect(opened - closed.length).toBe(1);
  expect(screen.getByRole("status").textContent).toContain("Terminal em execução");
});

it("nothing typed or printed is written to browser storage", async () => {
  const set = vi.spyOn(Storage.prototype, "setItem");
  polls = [running(1, "secret-output")];
  await open();
  await launch();
  fakes.state.terminals[0].data?.("a-secret-typed\r");
  await flush();
  expect(set).not.toHaveBeenCalled();
  expect(JSON.stringify(Object.entries(localStorage))).not.toContain("secret");
  set.mockRestore();
});

it("a large paste goes in pieces the backend accepts, whole and in order, before what is typed next", async () => {
  polls = [running(1, "")];
  await open();
  await launch();
  const limit = 32 * 1024;
  // 40 000 emoji are 160 000 bytes (a surrogate pair each), then ASCII, then a keystroke.
  const paste = "😀".repeat(40_000) + "z".repeat(10_000) + "é".repeat(5_000);
  const terminal = fakes.state.terminals[0];
  terminal.data?.(paste);
  terminal.data?.("\r");
  await flush();
  for (let wait = 0; wait < 20; wait++) await flush();
  const sent = calls_of("terminal_write").map((args) => args?.data as string);
  expect(sent.length).toBeGreaterThan(5);
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  for (const piece of sent) {
    expect(bytes(piece)).toBeLessThanOrEqual(limit);
    // No half of a surrogate pair at either end.
    expect(piece.codePointAt(0)).toBeDefined();
    expect(piece.charCodeAt(0) >= 0xdc00 && piece.charCodeAt(0) <= 0xdfff).toBe(false);
    const last = piece.charCodeAt(piece.length - 1);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
  }
  expect(sent.slice(0, -1).join("")).toBe(paste);
  expect(sent[sent.length - 1]).toBe("\r");
  expect(calls_of("terminal_write").every((args) => args?.id === "term-1")).toBe(true);
});

it("when a piece of a paste fails the rest of that paste is dropped and later typing still goes", async () => {
  polls = [running(1, "")];
  await open();
  await launch();
  writeFailures.push(1);
  const terminal = fakes.state.terminals[0];
  terminal.data?.("a".repeat(100_000));
  terminal.data?.("next");
  for (let wait = 0; wait < 20; wait++) await flush();
  const sent = calls_of("terminal_write").map((args) => args?.data as string);
  // The first piece went, the second failed, the third and fourth of the paste were not sent.
  expect(sent).toHaveLength(3);
  expect(sent[0]).toHaveLength(32 * 1024);
  expect(sent[2]).toBe("next");
});

it("screen reader mode is off by default, can be chosen before opening and follows the open terminal", async () => {
  polls = [running(1, "")];
  await open();
  const option = screen.getByRole("checkbox", { name: "Modo para leitor de tela" });
  expect((option as HTMLInputElement).checked).toBe(false);
  await launch();
  const terminal = fakes.state.terminals[0];
  expect(terminal.options.screenReaderMode).toBe(false);
  // Turned on while the terminal is open: the same emulator, no new session.
  fireEvent.click(screen.getByRole("checkbox", { name: "Modo para leitor de tela" }));
  expect(terminal.options.screenReaderMode).toBe(true);
  expect(calls_of("terminal_open_local")).toHaveLength(1);
  fireEvent.click(screen.getByRole("checkbox", { name: "Modo para leitor de tela" }));
  expect(terminal.options.screenReaderMode).toBe(false);
  // Chosen before opening, it is how the next terminals start (also when reopened).
  fireEvent.click(button("Encerrar terminal"));
  await flush();
  fireEvent.click(screen.getByRole("checkbox", { name: "Modo para leitor de tela" }));
  openAnswers = ["term-2"];
  await launch();
  const second = fakes.state.terminals[fakes.state.terminals.length - 1];
  expect(second.options.screenReaderMode).toBe(true);
  expect(
    (screen.getByRole("checkbox", { name: "Modo para leitor de tela" }) as HTMLInputElement)
      .checked,
  ).toBe(true);
  openAnswers = ["term-3"];
  fireEvent.click(button("Reabrir com o mesmo shell"));
  await flush();
  expect(fakes.state.terminals[fakes.state.terminals.length - 1].options.screenReaderMode).toBe(
    true,
  );
  expect(localStorage.length + sessionStorage.length).toBe(0);
});
