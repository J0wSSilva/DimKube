// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ContainerTerminal } from "../../src/components/ContainerTerminal";
import type { ContainerInfo, ResourceRef, TerminalPoll } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const fakes = vi.hoisted(() => {
  const state = { terminals: [] as FakeTerminal[] };
  class FakeTerminal {
    options: Record<string, unknown>;
    cols = 100;
    rows = 30;
    textarea: HTMLTextAreaElement | undefined = document.createElement("textarea");
    written: Uint8Array[] = [];
    data: ((value: string) => void) | null = null;
    disposed = false;
    constructor(options: Record<string, unknown> = {}) {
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
    onResize() {}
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

const reference: ResourceRef = {
  connectionId: "a",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team-a",
  name: "web-1",
  uid: "uid-1",
};
const containers: ContainerInfo[] = [
  { name: "app", kind: "container" },
  { name: "sidecar", kind: "container" },
  { name: "init-db", kind: "init" },
  { name: "debug", kind: "ephemeral" },
];

let calls: Array<[string, Record<string, unknown> | undefined]>;
let openAnswer: string;
let polls: TerminalPoll[];

const poll = (seq: number, changes: Partial<TerminalPoll> = {}): TerminalPoll => ({
  seq,
  state: "running",
  exitCode: null,
  signal: null,
  message: null,
  data: "",
  lost: 0,
  closed: false,
  ...changes,
});

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", fakes.FakeObserver);
  fakes.state.terminals.length = 0;
  invoke.mockReset();
  calls = [];
  openAnswer = "term-1";
  polls = [];
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    calls.push([command, args]);
    if (command === "terminal_open_container") {
      if (openAnswer.startsWith("!")) throw openAnswer.slice(1);
      return openAnswer;
    }
    if (command === "terminal_poll") {
      const next = polls.shift();
      return next ?? new Promise(() => undefined);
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
const open = (list: ContainerInfo[] = containers, strict = false) => {
  const view = (
    <ContainerTerminal reference={reference} containers={list} contextLabel="prod-eks" />
  );
  return render(strict ? <StrictMode>{view}</StrictMode> : view);
};
const launch = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Abrir terminal no container" }));
  });
  await flush();
};
const of = (command: string) => calls.filter(([name]) => name === command).map(([, args]) => args);

it("says in the screen that it is not read-only and starts nothing until asked", () => {
  open();
  const note = screen.getByRole("note");
  expect(note.textContent).toContain("dentro do container");
  expect(note.textContent).toContain("não é somente leitura");
  expect(note.textContent).toContain("imediatamente antes de abrir");
  expect(note.textContent).toContain("recriado");
  expect(calls).toEqual([]);
});

it("offers the containers of the Pod to enter, init and ephemeral ones included", () => {
  open();
  const select = screen.getByLabelText("Container") as HTMLSelectElement;
  expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
    "app",
    "sidecar",
    "init-db (inicialização)",
    "debug (efêmero)",
  ]);
  const shell = screen.getByLabelText("Shell no container") as HTMLSelectElement;
  expect(Array.from(shell.options).map((option) => option.value)).toEqual([
    "auto",
    "sh",
    "bash",
    "ash",
    "direct",
  ]);
  expect(shell.value).toBe("auto");
  // The first container to open is a main one, not the init container that comes first in a list.
  cleanup();
  open([
    { name: "init-db", kind: "init" },
    { name: "app", kind: "container" },
  ]);
  expect((screen.getByLabelText("Container") as HTMLSelectElement).value).toBe("app");
  cleanup();
  // A Pod with only an init container still offers it; a Pod with no container offers nothing.
  open([{ name: "init-db", kind: "init" }]);
  expect((screen.getByLabelText("Container") as HTMLSelectElement).value).toBe("init-db");
  cleanup();
  const empty = open([]);
  expect(empty.container.textContent).toBe("");
});

it("opens the container and shell chosen, with the size the emulator has", async () => {
  open();
  fireEvent.change(screen.getByLabelText("Container"), { target: { value: "sidecar" } });
  fireEvent.change(screen.getByLabelText("Shell no container"), { target: { value: "bash" } });
  fireEvent.change(screen.getByLabelText("Caminho do kubectl"), {
    target: { value: "  C:\\tools\\kubectl.exe " },
  });
  await launch();
  expect(of("terminal_open_container")).toEqual([
    {
      reference,
      container: "sidecar",
      shell: "bash",
      command: null,
      binaryPath: "C:\\tools\\kubectl.exe",
      rows: 30,
      cols: 100,
    },
  ]);
  expect(screen.getByRole("status").textContent).toContain("Terminal em execução");
  expect(screen.getByText("sidecar", { selector: "code" })).toBeTruthy();
  // Without a path, the kubectl of the PATH (null).
  cleanup();
  calls = [];
  open();
  await launch();
  expect(of("terminal_open_container")[0]).toMatchObject({
    container: "app",
    shell: "auto",
    binaryPath: null,
  });
});

it("sends what is typed to the container and ends it on request, closing the session", async () => {
  open();
  await launch();
  fakes.state.terminals[0].data?.("ls\r");
  await flush();
  expect(of("terminal_write")).toEqual([{ id: "term-1", data: "ls\r" }]);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Encerrar terminal" }));
  });
  await flush();
  expect(of("terminal_close")).toEqual([{ id: "term-1" }]);
  expect(screen.getByRole("button", { name: "Abrir terminal no container" })).toBeTruthy();
});

it("a Pod that was recreated or cannot be entered is refused with the reason and no terminal stays", async () => {
  openAnswer =
    "!O recurso foi recriado ou a resposta não corresponde ao destino desta aba. Abra o recurso novamente pela listagem.";
  open();
  await launch();
  expect(screen.getByRole("status").textContent).toContain("recriado");
  expect(of("terminal_poll")).toEqual([]);
  expect(of("terminal_close")).toEqual([]);
});

it("a shell that fails to run suggests what to do, but a clean exit or Ctrl+C does not", async () => {
  for (const [code, hint] of [
    [126, true],
    [127, true],
    [1, true],
    [0, false],
    [130, false],
  ] as const) {
    polls = [poll(1, { state: "exited", exitCode: code, closed: true })];
    calls = [];
    const view = open();
    await launch();
    const text = screen.getByRole("status").textContent!;
    expect(text).toContain(`O programa terminou com código ${code}.`);
    expect(text.includes("distroless"), `${code}`).toBe(hint);
    // The session is released as soon as it is over.
    expect(of("terminal_close")).toEqual([{ id: "term-1" }]);
    view.unmount();
  }
});

it("a message from the app is shown as it is, without the hint for a shell", async () => {
  polls = [
    poll(1, {
      state: "stopped",
      closed: true,
      message:
        "O terminal foi encerrado porque a conexão mudou (recarregada, importada ou renovada).",
    }),
  ];
  open();
  await launch();
  const text = screen.getByRole("status").textContent!;
  expect(text).toContain("a conexão mudou");
  expect(text).not.toContain("distroless");
});

it("leaving the screen closes the session", async () => {
  const view = open();
  await launch();
  view.unmount();
  expect(of("terminal_close")).toEqual([{ id: "term-1" }]);
});

it("works in a development build that mounts every component twice", async () => {
  open(containers, true);
  await launch();
  const opened = of("terminal_open_container").length;
  const closed = of("terminal_close").length;
  expect(opened - closed).toBe(1);
});

it("offers screen reader mode off by default, applies it at once and keeps it for the next terminal", async () => {
  open();
  const option = () =>
    screen.getByRole("checkbox", { name: "Modo para leitor de tela" }) as HTMLInputElement;
  expect(option().checked).toBe(false);
  await launch();
  const first = fakes.state.terminals[0];
  expect(first.options.screenReaderMode).toBe(false);
  fireEvent.click(option());
  expect(first.options.screenReaderMode).toBe(true);
  expect(of("terminal_open_container")).toHaveLength(1);
  // Closing and opening again keeps the choice.
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Encerrar terminal" }));
  });
  await flush();
  expect(option().checked).toBe(true);
  await launch();
  expect(fakes.state.terminals[fakes.state.terminals.length - 1].options.screenReaderMode).toBe(
    true,
  );
  expect(localStorage.length + sessionStorage.length).toBe(0);
});

it("a large paste into a container terminal goes in pieces of at most 32 KiB, in order", async () => {
  open();
  await launch();
  const paste = "kubectl ".repeat(20_000);
  fakes.state.terminals[0].data?.(paste);
  fakes.state.terminals[0].data?.("\r");
  for (let turn = 0; turn < 10; turn++) await flush();
  const sent = of("terminal_write").map((args) => args?.data as string);
  expect(sent.slice(0, -1).join("")).toBe(paste);
  expect(sent[sent.length - 1]).toBe("\r");
  expect(sent.length).toBe(Math.ceil(paste.length / (32 * 1024)) + 1);
  expect(sent.every((piece) => new TextEncoder().encode(piece).length <= 32 * 1024)).toBe(true);
  expect(of("terminal_write").every((args) => args?.id === "term-1")).toBe(true);
});

it("an init container is said to open only while it runs, and is opened like any other", async () => {
  open();
  expect(screen.queryByText(/Container de inicialização: o terminal só abre/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Container"), { target: { value: "init-db" } });
  expect(screen.getByText(/Container de inicialização: o terminal só abre/).textContent).toContain(
    "enquanto ele estiver em execução",
  );
  await launch();
  expect(of("terminal_open_container")).toEqual([
    {
      reference,
      container: "init-db",
      shell: "auto",
      command: null,
      binaryPath: null,
      rows: 30,
      cols: 100,
    },
  ]);
  // The backend refusing (the init container finished) is shown with its reason.
  cleanup();
  calls = [];
  openAnswer =
    "!O container de inicialização não está em execução (terminado: Completed). Um container de inicialização só aceita terminal enquanto roda.";
  open();
  fireEvent.change(screen.getByLabelText("Container"), { target: { value: "init-db" } });
  await launch();
  expect(screen.getByRole("status").textContent).toContain("terminado: Completed");
  expect(of("terminal_poll")).toEqual([]);
});

const pickDirect = () => {
  fireEvent.change(screen.getByLabelText("Shell no container"), { target: { value: "direct" } });
};
const openButton = () =>
  screen.getByRole("button", { name: "Abrir terminal no container" }) as HTMLButtonElement;
const confirmation = () => screen.getByRole("checkbox", { name: /Confirmo/ }) as HTMLInputElement;

it("a direct command shows the words, asks to confirm exactly them and sends them as words", async () => {
  open();
  expect(screen.queryByLabelText("Programa no container")).toBeNull();
  pickDirect();
  expect(openButton().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Programa no container"), {
    target: { value: "/bin/ls" },
  });
  fireEvent.change(screen.getByLabelText("Argumentos"), {
    target: { value: "-la '/var/log/my dir' \"a;b\" $(id) ''" },
  });
  const words = Array.from(screen.getByRole("list", { name: "Palavras do comando" }).children).map(
    (item) => item.textContent,
  );
  expect(words).toEqual(["/bin/ls", "-la", "/var/log/my dir", "a;b", "$(id)", "(vazio)"]);
  // Nothing opens, nothing is sent, until the exact command is confirmed.
  expect(openButton().disabled).toBe(true);
  await act(async () => {
    fireEvent.submit(openButton().closest("form")!);
  });
  expect(of("terminal_open_container")).toEqual([]);
  expect(confirmation().parentElement?.textContent).toContain("dentro do container app");
  fireEvent.click(confirmation());
  expect(openButton().disabled).toBe(false);
  // Changing a word withdraws the confirmation: it was for the command as shown.
  fireEvent.change(screen.getByLabelText("Argumentos"), { target: { value: "-la" } });
  expect(confirmation().checked).toBe(false);
  expect(openButton().disabled).toBe(true);
  fireEvent.click(confirmation());
  await launch();
  expect(of("terminal_open_container")).toEqual([
    {
      reference,
      container: "app",
      shell: "direct",
      command: ["/bin/ls", "-la"],
      binaryPath: null,
      rows: 30,
      cols: 100,
    },
  ]);
  expect(screen.getByText("/bin/ls -la", { selector: "code" })).toBeTruthy();
  // Ending and opening again asks again.
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Encerrar terminal" }));
  });
  await flush();
  expect(confirmation().checked).toBe(false);
  expect(openButton().disabled).toBe(true);
});

it("changing the container withdraws the confirmation of a direct command", () => {
  open();
  pickDirect();
  fireEvent.change(screen.getByLabelText("Programa no container"), { target: { value: "ls" } });
  fireEvent.click(confirmation());
  expect(openButton().disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Container"), { target: { value: "sidecar" } });
  expect(confirmation().checked).toBe(false);
  expect(openButton().disabled).toBe(true);
});

it("a direct command that would be refused says why and cannot be confirmed", () => {
  open();
  pickDirect();
  const program = screen.getByLabelText("Programa no container");
  // Nothing typed yet: no complaint, no words, nothing to confirm.
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("checkbox", { name: /Confirmo/ })).toBeNull();
  for (const [value, argumentsText, message] of [
    ["ls -la", "", /programa deve ser/],
    ["./run", "", /programa deve ser/],
    ["ls;id", "", /programa deve ser/],
    ["ls", "'open", /aspa aberta/],
    ["ls", "a\u001bb", /controle/],
    ["ls", "x".repeat(1025), /1024 bytes/],
  ] as const) {
    fireEvent.change(program, { target: { value } });
    fireEvent.change(screen.getByLabelText("Argumentos"), { target: { value: argumentsText } });
    expect(screen.getByRole("alert").textContent).toMatch(message);
    expect(screen.queryByRole("checkbox", { name: /Confirmo/ })).toBeNull();
    expect(openButton().disabled).toBe(true);
  }
  expect(of("terminal_open_container")).toEqual([]);
});

it("a direct command that fails does not blame a missing shell, and a shell still does", async () => {
  polls = [poll(1, { state: "exited", exitCode: 127, closed: true })];
  open();
  pickDirect();
  fireEvent.change(screen.getByLabelText("Programa no container"), { target: { value: "nope" } });
  fireEvent.click(confirmation());
  await launch();
  const text = screen.getByRole("status").textContent!;
  expect(text).toContain("O programa terminou com código 127.");
  expect(text).toContain("roda sem shell");
  expect(text).not.toContain("distroless");
  // Ctrl+C is not a failure of the command.
  cleanup();
  polls = [poll(1, { state: "exited", exitCode: 130, closed: true })];
  open();
  pickDirect();
  fireEvent.change(screen.getByLabelText("Programa no container"), { target: { value: "sleep" } });
  fireEvent.click(confirmation());
  await launch();
  expect(screen.getByRole("status").textContent).not.toContain("roda sem shell");
});

it("going back to a shell sends no command", async () => {
  open();
  pickDirect();
  fireEvent.change(screen.getByLabelText("Programa no container"), { target: { value: "ls" } });
  fireEvent.change(screen.getByLabelText("Shell no container"), { target: { value: "sh" } });
  expect(screen.queryByLabelText("Programa no container")).toBeNull();
  await launch();
  expect(of("terminal_open_container")[0]).toMatchObject({ shell: "sh", command: null });
});
