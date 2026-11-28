// @vitest-environment jsdom
// Terminals that open already pointed at a target. The real emulator is exercised in a
// browser (tests/e2e/terminal-targets.spec.ts); here, what each screen asks the backend for, in
// both languages, and what it says when nothing opens.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ContainerTerminal } from "../../src/components/ContainerTerminal";
import { Sidebar } from "../../src/components/Sidebar";
import { TargetTerminal } from "../../src/components/TargetTerminal";
import { TerminalPanel, type TerminalLaunch } from "../../src/components/TerminalPanel";
import { WANTED_DEPENDENCIES } from "../../src/lib/dependencies";
import { I18nProvider } from "../../src/lib/i18n-context";
import type {
  ConnectionInfo,
  ContainerInfo,
  DependencyInfo,
  ResourceRef,
  ShellInfo,
} from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const fakes = vi.hoisted(() => {
  const state = { terminals: [] as FakeTerminal[] };
  class FakeTerminal {
    options: Record<string, unknown>;
    cols = 100;
    rows = 30;
    textarea: HTMLTextAreaElement | undefined = document.createElement("textarea");
    constructor(options: Record<string, unknown> = {}) {
      this.options = options;
      state.terminals.push(this);
    }
    attachCustomKeyEventHandler() {}
    loadAddon() {}
    open() {}
    onData() {}
    onResize() {}
    write() {}
    focus() {}
    dispose() {}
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

const deployment: ResourceRef = {
  connectionId: "a",
  group: "apps",
  version: "v1",
  resource: "deployments",
  namespace: "team-a",
  name: "web",
  uid: "dep-1",
};
const pod: ResourceRef = {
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
const shells: ShellInfo[] = [
  { id: "pwsh", label: "PowerShell 7", path: "C:\\pwsh.exe", default: true },
  { id: "cmd", label: "Prompt de Comando", path: "C:\\cmd.exe", default: false },
];
const programs: DependencyInfo[] = WANTED_DEPENDENCIES.map((item) => ({
  ...item,
  status: "found" as const,
  path: "C:\\tools\\" + item.id + ".exe",
}));

let calls: Array<[string, Record<string, unknown> | undefined]>;
let opened: Array<string | { error: string }>;
let workload: { id: string; pod: string; container: string } | { error: string };

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", fakes.FakeObserver);
  fakes.state.terminals.length = 0;
  invoke.mockReset();
  calls = [];
  opened = ["term-1", "term-2", "term-3"];
  workload = { id: "pty-7", pod: "web-abc-xyz", container: "app" };
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    calls.push([command, args]);
    if (command === "terminal_dependencies") return programs;
    if (command === "terminal_shells") return shells;
    if (command === "terminal_open_workload") {
      if ("error" in workload) throw workload.error;
      return workload;
    }
    if (command === "terminal_open_scoped" || command === "terminal_open_container") {
      const next = opened.shift();
      if (typeof next === "object") throw next.error;
      return next;
    }
    if (command === "terminal_poll") return new Promise(() => undefined);
    return undefined;
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const flush = () =>
  act(async () => {
    for (let n = 0; n < 6; n += 1) await Promise.resolve();
  });
const of = (command: string) => calls.filter(([name]) => name === command).map(([, args]) => args);
const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
  await flush();
};
const english = (node: React.ReactNode) => <I18nProvider language="en">{node}</I18nProvider>;

// ---- controllers ---------------------------------------------------------------------------------

it("a controller has one labelled button, warns first, and starts nothing until it is pressed", () => {
  render(<TargetTerminal reference={deployment} contextLabel="prod-eks" />);
  const note = screen.getByRole("note");
  expect(note.textContent).toContain("não é somente leitura");
  expect(screen.getByText(/pelo UID do dono, nunca por um nome parecido/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Abrir terminal em um Pod pronto" })).toBeTruthy();
  expect(calls).toEqual([]);
  expect(fakes.state.terminals).toHaveLength(0);
});

it("asks the backend with the controller's identity only, then says which Pod it picked", async () => {
  render(<TargetTerminal reference={deployment} contextLabel="prod-eks" />);
  await click("Abrir terminal em um Pod pronto");
  expect(of("terminal_open_workload")).toEqual([
    { reference: deployment, container: null, binaryPath: null, rows: 30, cols: 100 },
  ]);
  expect(screen.getByText("Pod escolhido: web-abc-xyz · container app")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("Terminal em execução");
  // Nothing typed, no Pod name, no command: only the identity went over.
  expect(JSON.stringify(of("terminal_open_workload"))).not.toContain("web-abc-xyz");
  // Closing ends the session and brings the button back.
  await click("Encerrar terminal");
  expect(of("terminal_close")).toEqual([{ id: "pty-7" }]);
  expect(screen.getByRole("button", { name: "Abrir terminal em um Pod pronto" })).toBeTruthy();
});

it("with no ready Pod it says so, in both languages, and no terminal stays open", async () => {
  workload = { error: "Nenhum Pod pronto é controlado por este recurso. Nada foi aberto." };
  const view = render(<TargetTerminal reference={deployment} contextLabel="prod-eks" />);
  await click("Abrir terminal em um Pod pronto");
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toBe(
    "Nada foi aberto: Nenhum Pod pronto é controlado por este recurso. Nada foi aberto.",
  );
  expect(of("terminal_poll")).toEqual([]);
  expect(of("terminal_close")).toEqual([]);
  expect(screen.getByRole("button", { name: "Abrir terminal em um Pod pronto" })).toBeTruthy();
  view.unmount();

  render(english(<TargetTerminal reference={deployment} contextLabel="prod-eks" />));
  await click("Open terminal in a ready Pod");
  expect(screen.getByRole("alert").textContent).toBe(
    "Nothing was opened: No ready Pod is controlled by this resource. Nothing was opened.",
  );
  // Pressing again asks again.
  await click("Open terminal in a ready Pod");
  expect(of("terminal_open_workload")).toHaveLength(3);
});

it("a Pod recreated between the pick and the exec is refused and nothing opens", async () => {
  workload = { error: "O recurso foi recriado ou substituído; reabra-o pela lista." };
  render(<TargetTerminal reference={deployment} contextLabel="prod-eks" />);
  await click("Abrir terminal em um Pod pronto");
  expect(screen.getByRole("alert").textContent).toContain("recriado");
  expect(screen.queryByText(/Pod escolhido/)).toBeNull();
});

// ---- a Pod ---------------------------------------------------------------------------------------

it("a Pod has one labelled button per container, which opens it with the automatic shell", async () => {
  render(<ContainerTerminal reference={pod} containers={containers} contextLabel="prod-eks" />);
  const group = screen.getByRole("group", { name: "Atalhos por container" });
  expect(
    within(group)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual([
    "Abrir terminal em app",
    "Abrir terminal em sidecar",
    "Abrir terminal em init-db (inicialização)",
    "Abrir terminal em debug (efêmero)",
  ]);
  expect(calls).toEqual([]);
  await click("Abrir terminal em sidecar");
  expect(of("terminal_open_container")).toEqual([
    {
      reference: pod,
      container: "sidecar",
      shell: "auto",
      command: null,
      binaryPath: null,
      rows: 30,
      cols: 100,
    },
  ]);
  expect(screen.getByRole("status").textContent).toContain("Terminal em execução");
  // While a terminal is open the shortcuts step aside.
  expect(screen.queryByRole("group", { name: "Atalhos por container" })).toBeNull();
});

it("a shortcut forgets a direct command that was being typed: it opens the shell of the container", async () => {
  render(<ContainerTerminal reference={pod} containers={containers} contextLabel="prod-eks" />);
  fireEvent.change(screen.getByLabelText("Shell no container"), { target: { value: "direct" } });
  fireEvent.change(screen.getByLabelText("Programa no container"), { target: { value: "ls" } });
  await click("Abrir terminal em app");
  const [call] = of("terminal_open_container");
  expect(call).toMatchObject({ container: "app", shell: "auto", command: null });
});

it("a init container shortcut is offered, and the backend decides if it still runs", async () => {
  opened = [{ error: "O container de inicialização não está em execução (terminado: Completed)." }];
  render(<ContainerTerminal reference={pod} containers={containers} contextLabel="prod-eks" />);
  await click("Abrir terminal em init-db (inicialização)");
  expect(of("terminal_open_container")[0]).toMatchObject({ container: "init-db", shell: "auto" });
  expect(screen.getByRole("status").textContent).toContain("não está em execução");
});

it("the Pod shortcuts read in English", () => {
  render(
    english(<ContainerTerminal reference={pod} containers={containers} contextLabel="prod-eks" />),
  );
  const group = screen.getByRole("group", { name: "Shortcuts by container" });
  expect(
    within(group)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual([
    "Open terminal in app",
    "Open terminal in sidecar",
    "Open terminal in init-db (init)",
    "Open terminal in debug (ephemeral)",
  ]);
});

// ---- a context and a namespace -------------------------------------------------------------------

const launchOf = (changes: Partial<TerminalLaunch> = {}): TerminalLaunch => ({
  n: 1,
  connectionId: "a",
  namespace: null,
  name: "Dev",
  ...changes,
});

it("a context shortcut opens the default shell already pointed at the context", async () => {
  render(<TerminalPanel launch={launchOf()} />);
  await flush();
  expect(of("terminal_open_scoped")).toEqual([
    { connectionId: "a", namespace: null, shell: "pwsh", rows: 30, cols: 100 },
  ]);
  const section = screen.getByRole("region", { name: "Terminal de Dev" });
  expect(section.textContent).toContain("kubeconfig privado só com este contexto");
  expect(section.textContent).toContain("apagado quando o terminal termina");
  // The panel's own warning is still the first thing on the screen.
  expect(screen.getAllByRole("note")[0].textContent).toContain("não é somente leitura");
  // The shell the person picks for ordinary terminals follows.
  expect(of("terminal_open_local")).toEqual([]);
});

it("a namespace shortcut fixes the namespace and says so", async () => {
  render(<TerminalPanel launch={launchOf({ namespace: "team-a" })} />);
  await flush();
  expect(of("terminal_open_scoped")).toEqual([
    { connectionId: "a", namespace: "team-a", shell: "pwsh", rows: 30, cols: 100 },
  ]);
  const section = screen.getByRole("region", { name: "Terminal de Dev" });
  expect(section.textContent).toContain("namespace team-a");
});

it("closing ends the session, and another request opens a new terminal", async () => {
  const view = render(<TerminalPanel launch={launchOf()} />);
  await flush();
  const section = screen.getByRole("region", { name: "Terminal de Dev" });
  await act(async () => {
    fireEvent.click(within(section).getByRole("button", { name: "Encerrar terminal" }));
  });
  await flush();
  expect(of("terminal_close")).toEqual([{ id: "term-1" }]);
  expect(screen.queryByRole("region", { name: "Terminal de Dev" })).toBeNull();
  // The same request does not come back by itself; a new one does.
  view.rerender(<TerminalPanel launch={launchOf()} />);
  await flush();
  expect(of("terminal_open_scoped")).toHaveLength(1);
  view.rerender(<TerminalPanel launch={launchOf({ n: 2, namespace: "team-b" })} />);
  await flush();
  expect(of("terminal_open_scoped")).toHaveLength(2);
  expect(of("terminal_open_scoped")[1]).toMatchObject({ namespace: "team-b" });
});

it("a refused context shortcut says why and leaves no terminal running", async () => {
  opened = [
    {
      error: "Confie na origem do kubeconfig antes de conectar; ela pode executar plugins locais.",
    },
  ];
  render(<TerminalPanel launch={launchOf()} />);
  await flush();
  const section = screen.getByRole("region", { name: "Terminal de Dev" });
  expect(section.textContent).toContain("Confie na origem do kubeconfig");
  expect(of("terminal_poll")).toEqual([]);
});

it("the context shortcut reads in English", async () => {
  render(english(<TerminalPanel launch={launchOf({ namespace: "team-a" })} />));
  await flush();
  const section = screen.getByRole("region", { name: "Terminal of Dev" });
  expect(section.textContent).toContain("private kubeconfig with only this context");
  expect(section.textContent).toContain("namespace team-a");
});

// ---- the sidebar ---------------------------------------------------------------------------------

const row = (id: string, changes: Partial<ConnectionInfo> = {}): ConnectionInfo => ({
  id,
  name: `ctx-${id}`,
  source: `C:\\kube\\${id}.yaml`,
  trusted: true,
  current: false,
  ...changes,
});

function sidebar(
  props: { selected: string[]; namespace: string | null; contexts?: ConnectionInfo[] },
  language: "pt-BR" | "en" = "pt-BR",
) {
  const onOpenContextTerminal = vi.fn();
  const contexts = props.contexts ?? [
    row("a"),
    row("b", { trusted: false }),
    row("c"),
    row("d", { error: "kubeconfig inválido" }),
  ];
  render(
    <I18nProvider language={language}>
      <Sidebar
        pingReply=""
        onPing={vi.fn()}
        protection={{}}
        onProtectionMode={vi.fn()}
        onProtectionUnlock={vi.fn()}
        onProtectionLock={vi.fn()}
        protectionError=""
        contexts={contexts}
        contextLabels={{ a: "Dev", b: "Prod", c: "Stage", d: "Broken" }}
        connectionsBusy={false}
        onImport={vi.fn()}
        onReload={vi.fn()}
        onRenew={vi.fn()}
        aliases={{}}
        onAliasChange={vi.fn()}
        aliasError=""
        marks={{}}
        onMarkColor={vi.fn()}
        onMarkFavorite={vi.fn()}
        markError=""
        selectedContexts={props.selected}
        onContextsChange={vi.fn()}
        namespaces={[]}
        namespace={props.namespace}
        onNamespaceChange={vi.fn()}
        onNamespaceMenuOpenChange={vi.fn()}
        onOpenKubectl={vi.fn()}
        onOpenTerminal={vi.fn()}
        onOpenContextTerminal={onOpenContextTerminal}
        onOpenPortForwards={vi.fn()}
        onOpenHealth={vi.fn()}
        onOpenCreate={vi.fn()}
        onOpenPreferences={vi.fn()}
        onOpenDiagnostics={vi.fn()}
        kind="pods"
        getCounts={() => ({}) as never}
        onKindChange={vi.fn()}
      />
    </I18nProvider>,
  );
  return { onOpenContextTerminal, contexts };
}

it("the sidebar offers a terminal only for the selected contexts that are trusted and loaded", () => {
  sidebar({ selected: ["a", "b", "d"], namespace: null });
  const section = screen.getByRole("region", { name: "Atalhos de terminal" });
  expect(
    within(section)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Terminal em Dev"]);
});

it("a namespace in use adds a second button per context, which fixes it", () => {
  const { onOpenContextTerminal, contexts } = sidebar({
    selected: ["a", "c"],
    namespace: "team-a",
  });
  const section = screen.getByRole("region", { name: "Atalhos de terminal" });
  expect(
    within(section)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual([
    "Terminal em Dev",
    "Terminal em Dev / team-a",
    "Terminal em Stage",
    "Terminal em Stage / team-a",
  ]);
  fireEvent.click(within(section).getByRole("button", { name: "Terminal em Dev" }));
  expect(onOpenContextTerminal).toHaveBeenLastCalledWith(contexts[0], null);
  fireEvent.click(within(section).getByRole("button", { name: "Terminal em Stage / team-a" }));
  expect(onOpenContextTerminal).toHaveBeenLastCalledWith(contexts[2], "team-a");
});

it("without a selected trusted context the sidebar says what is needed, in both languages", () => {
  sidebar({ selected: [], namespace: null });
  expect(
    screen.getByText("Selecione um contexto confiável para abrir um terminal já apontado a ele."),
  ).toBeTruthy();
  cleanup();
  sidebar({ selected: ["b"], namespace: "x" }, "en");
  expect(
    screen.getByText("Select a trusted context to open a terminal already pointed at it."),
  ).toBeTruthy();
  expect(screen.getByRole("region", { name: "Terminal shortcuts" })).toBeTruthy();
});
