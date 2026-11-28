// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KubectlPanel } from "../../src/components/KubectlPanel";
import type {
  ConnectionInfo,
  KubectlFavorite,
  KubectlHistoryEntry,
  KubectlRunPoll,
  KubectlStoreView,
} from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const row = (id: string, name: string): ConnectionInfo =>
  ({
    id,
    name,
    source: `${id}.yaml`,
    trusted: true,
    current: false,
    error: null,
  }) as ConnectionInfo;
const connections = [row("a", "dev"), row("b", "prod")];

const entry = (id: string, args: string[], changes: Partial<KubectlHistoryEntry> = {}) => ({
  id,
  at: 1_800_000_000,
  context: "dev",
  namespace: "team-a",
  args,
  ...changes,
});
const favorite = (id: string, name: string, args: string[]): KubectlFavorite => ({
  id,
  name,
  args,
});

let store: KubectlStoreView;
let storeFailure: unknown;
let runs: Array<{ id: string; key: string; args: string[] }>;
let gates: Record<string, (poll: KubectlRunPoll) => void>;
let runFailure: string | null;
let recorded: boolean;

const running = (): KubectlRunPoll => ({
  seq: 1,
  state: "running",
  exitCode: null,
  signaled: false,
  message: null,
  durationMs: 10,
  lines: [{ stream: "stdout", text: "started" }],
  lost: 0,
  truncated: 0,
  closed: false,
});

beforeEach(() => {
  invoke.mockReset();
  store = { historyEnabled: false, history: [], favorites: [], warning: null };
  storeFailure = null;
  runs = [];
  gates = {};
  runFailure = null;
  recorded = false;
  const change = (apply: () => void) => {
    if (storeFailure !== null) throw storeFailure;
    apply();
    return store;
  };
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    switch (command) {
      case "kubectl_store":
        return change(() => {});
      case "kubectl_history_enable":
        return change(() => {
          store = { ...store, historyEnabled: args.enabled as boolean };
        });
      case "kubectl_history_delete":
        return change(() => {
          store = { ...store, history: store.history.filter((item) => item.id !== args.id) };
        });
      case "kubectl_history_clear":
        return change(() => {
          store = { ...store, history: [] };
        });
      case "kubectl_favorite_save":
        return change(() => {
          store = {
            ...store,
            favorites: [
              ...store.favorites,
              favorite(
                `f${store.favorites.length + 10}`,
                args.name as string,
                args.args as string[],
              ),
            ],
          };
        });
      case "kubectl_favorite_delete":
        return change(() => {
          store = { ...store, favorites: store.favorites.filter((item) => item.id !== args.id) };
        });
      case "kubectl_run": {
        if (runFailure) throw runFailure;
        const key = `${args.connectionId}/${args.namespace}`;
        const id = `kubectl-${runs.length + 1}`;
        runs.push({ id, key, args: args.args as string[] });
        return {
          id,
          recorded,
          preview: {
            path: "C:\\tools\\kubectl.exe",
            origin: "path",
            connectionId: args.connectionId,
            context: `ctx-${args.connectionId}`,
            namespace: args.namespace,
            argv: [
              "--kubeconfig=<kubeconfig da conexão>",
              `--context=ctx-${args.connectionId}`,
              `--namespace=${args.namespace}`,
              ...(args.args as string[]),
            ],
            display: `kubectl ${(args.args as string[]).join(" ")}`,
          },
        };
      }
      case "kubectl_poll":
        return new Promise((resolve) => {
          const id = args.id as string;
          if ((args.afterSeq as number) === 0) resolve(running());
          else gates[id] = resolve;
        });
      case "kubectl_cancel":
      case "kubectl_release":
        return undefined;
      default:
        throw Error(`Unexpected command ${command}`);
    }
  });
});
afterEach(cleanup);

const open = () =>
  render(
    <KubectlPanel connections={connections} labels={{}} preferred="a" defaultNamespace="team-a" />,
  );
const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const line = () => (screen.getByLabelText(/Comando \(sem/) as HTMLInputElement).value;

// ---- one session per destination ---------------------------------------------------------------

it("each destination keeps its own command line and its own run, and runs one command at a time", async () => {
  open();
  type(/Comando \(sem/, "logs -f web");
  press("Executar");
  await screen.findByText("started");
  expect(runs).toEqual([{ id: "kubectl-1", key: "a/team-a", args: ["logs", "-f", "web"] }]);
  // The destination is busy: nothing more can start there.
  expect((screen.getByRole("button", { name: "Executar" }) as HTMLButtonElement).disabled).toBe(
    true,
  );

  // Another namespace is another session: empty line, nothing of the first one on screen.
  type("Namespace", "team-b");
  expect(line()).toBe("");
  expect(screen.queryByLabelText("Saída do kubectl")).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancelar execução" })).toBeNull();
  type(/Comando \(sem/, "get pods");
  press("Executar");
  await waitFor(() => expect(runs).toHaveLength(2));
  expect(runs[1]).toEqual({ id: "kubectl-2", key: "a/team-b", args: ["get", "pods"] });

  // So is another connection with the same namespace.
  fireEvent.change(screen.getByLabelText("Conexão"), { target: { value: "b" } });
  type("Namespace", "team-a");
  expect(line()).toBe("");
  expect(screen.queryByLabelText("Estado da execução")).toBeNull();

  // Back to the first one: its words and its run are still there, still running.
  fireEvent.change(screen.getByLabelText("Conexão"), { target: { value: "a" } });
  expect(line()).toBe("logs -f web");
  expect(screen.getByLabelText("Estado da execução").textContent).toBe("Executando…");
  expect(screen.getByLabelText("Saída do kubectl").textContent).toContain("started");
  // Cancelling acts on this destination's run only.
  press("Cancelar execução");
  expect(calls("kubectl_cancel")).toEqual([["kubectl_cancel", { id: "kubectl-1" }]]);
  await act(async () => {
    gates["kubectl-1"]({
      ...running(),
      seq: 2,
      state: "cancelled",
      message: "Execução cancelada.",
      closed: true,
      lines: [],
    });
  });
  await waitFor(() =>
    expect(screen.getByLabelText("Estado da execução").textContent).toContain("cancelada"),
  );
  // The other destination's run was untouched and is still running.
  type("Namespace", "team-b");
  expect(screen.getByLabelText("Estado da execução").textContent).toBe("Executando…");
});

it("a refusal because the destination is busy is shown as it came", async () => {
  runFailure =
    "Já existe uma execução em andamento para este destino (conexão e namespace). Cancele-a ou aguarde o término.";
  open();
  type(/Comando \(sem/, "get pods");
  press("Executar");
  const status = await screen.findByLabelText("Estado da execução");
  expect(status.textContent).toContain("Já existe uma execução em andamento");
  expect(calls("kubectl_poll")).toHaveLength(0);
});

it("leaving the console releases the runs of every destination", async () => {
  const view = open();
  type(/Comando \(sem/, "logs -f web");
  press("Executar");
  await screen.findByText("started");
  type("Namespace", "team-b");
  type(/Comando \(sem/, "logs -f api");
  press("Executar");
  await waitFor(() => expect(runs).toHaveLength(2));
  await screen.findByText("started");
  view.unmount();
  expect(calls("kubectl_release").map(([, args]) => args)).toEqual([
    { id: "kubectl-1" },
    { id: "kubectl-2" },
  ]);
});

// ---- history -----------------------------------------------------------------------------------

it("the history is off until it is turned on, and then it can be skipped for one command", async () => {
  open();
  const toggle = (await screen.findByLabelText(
    /Gravar o histórico de comandos/,
  )) as HTMLInputElement;
  expect(toggle.checked).toBe(false);
  expect(screen.getByText("O histórico está vazio.")).toBeTruthy();
  // No opt-out box while nothing can be recorded; the run asks not to record by default only
  // when the user opts out, so it is sent as a plain request.
  expect(screen.queryByLabelText(/Não gravar este comando/)).toBeNull();
  expect(screen.getByText(/Desligado por padrão/).textContent).toContain("a saída nunca é gravada");

  fireEvent.click(toggle);
  await screen.findByLabelText(/Não gravar este comando/);
  expect(calls("kubectl_history_enable")).toEqual([["kubectl_history_enable", { enabled: true }]]);
  expect(screen.getByText("Nenhum comando gravado.")).toBeTruthy();

  type(/Comando \(sem/, "get pods");
  fireEvent.click(screen.getByLabelText(/Não gravar este comando/));
  press("Executar");
  await screen.findByText("started");
  expect(calls("kubectl_run")[0][1]).toMatchObject({ record: false });
  press("Cancelar execução");

  recorded = true;
  type("Namespace", "team-b");
  type(/Comando \(sem/, "get nodes");
  fireEvent.click(screen.getByLabelText(/Não gravar este comando/));
  press("Executar");
  await waitFor(() => expect(calls("kubectl_run")).toHaveLength(2));
  expect(calls("kubectl_run")[1][1]).toMatchObject({ record: true });
  await screen.findByText("Comando gravado no histórico.");
  // A recorded command makes the list reload.
  await waitFor(() => expect(calls("kubectl_store").length).toBeGreaterThanOrEqual(2));
});

it("entries are listed with their target, can be used, deleted one by one or all at once", async () => {
  store = {
    historyEnabled: true,
    history: [
      entry("h3", ["logs", "it's here"], { context: "prod", namespace: "team-c" }),
      entry("h2", ["get", "pods", "-l", "tier in (a,b)"]),
      entry("h1", ["get", `a"b'c`]),
    ],
    favorites: [],
    warning: null,
  };
  open();
  const history = await screen.findByRole("region", { name: "Histórico" });
  const items = within(history).getAllByRole("listitem");
  expect(items).toHaveLength(3);
  expect(items[0].textContent).toContain("prod · team-c");
  expect(items[0].textContent).toContain(`logs "it's here"`);
  expect(items[1].textContent).toContain(`get pods -l "tier in (a,b)"`);

  // Using an entry fills the line and the namespace and picks the connection of the same name.
  fireEvent.click(within(history).getByRole("button", { name: /Usar o comando logs "it's here"/ }));
  expect((screen.getByLabelText("Conexão") as HTMLSelectElement).value).toBe("b");
  expect((screen.getByLabelText("Namespace") as HTMLInputElement).value).toBe("team-c");
  expect(line()).toBe(`logs "it's here"`);
  fireEvent.click(within(history).getByRole("button", { name: /Usar o comando get pods/ }));
  expect((screen.getByLabelText("Conexão") as HTMLSelectElement).value).toBe("a");
  expect(line()).toBe(`get pods -l "tier in (a,b)"`);

  // A word with both kinds of quote cannot be written back as a line.
  const impossible = within(history).getByRole("button", { name: /Usar o comando get a"b'c/ });
  expect((impossible as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(within(history).getByRole("button", { name: /Apagar do histórico get pods/ }));
  await waitFor(() => expect(within(history).getAllByRole("listitem")).toHaveLength(2));
  expect(calls("kubectl_history_delete")).toEqual([["kubectl_history_delete", { id: "h2" }]]);
  fireEvent.click(within(history).getByRole("button", { name: "Apagar todo o histórico" }));
  await screen.findByText("Nenhum comando gravado.");
  expect(calls("kubectl_history_clear")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Apagar todo o histórico" })).toBeNull();
});

it("an entry whose connection name matches no connection keeps the one on screen", async () => {
  store = {
    historyEnabled: true,
    history: [entry("h1", ["get", "pods"], { context: "unknown", namespace: "kube-system" })],
    favorites: [],
    warning: null,
  };
  open();
  fireEvent.click(await screen.findByRole("button", { name: /Usar o comando get pods/ }));
  expect((screen.getByLabelText("Conexão") as HTMLSelectElement).value).toBe("a");
  expect((screen.getByLabelText("Namespace") as HTMLInputElement).value).toBe("kube-system");
  expect(line()).toBe("get pods");
});

// ---- favourites --------------------------------------------------------------------------------

it("a favourite without parameters fills the line and one with parameters asks for them first", async () => {
  store = {
    ...store,
    favorites: [
      favorite("f1", "Pods", ["get", "pods", "-o", "wide"]),
      favorite("f2", "Logs", ["logs", "${pod}", "--tail=${lines}", "-l", "app=${pod}"]),
    ],
  };
  open();
  const region = await screen.findByRole("region", { name: "Favoritos" });
  fireEvent.click(within(region).getByRole("button", { name: "Usar o favorito Pods" }));
  expect(line()).toBe("get pods -o wide");

  fireEvent.click(within(region).getByRole("button", { name: "Usar o favorito Logs" }));
  const form = within(region).getByRole("form", { name: "Parâmetros de Logs" });
  // One field per parameter, in order, even if it is used twice.
  expect(
    within(form)
      .getAllByRole("textbox")
      .map((box) => box.parentElement?.textContent),
  ).toEqual(["pod", "lines"]);
  fireEvent.submit(form);
  expect(within(region).getByRole("alert").textContent).toBe("Preencha todos os parâmetros.");
  expect(line()).toBe("get pods -o wide");
  fireEvent.change(within(form).getByLabelText("pod"), { target: { value: "web 1; rm -rf /" } });
  fireEvent.change(within(form).getByLabelText("lines"), { target: { value: "50" } });
  fireEvent.submit(form);
  // The value stays inside its word: quoted in the line, not split, no shell.
  expect(line()).toBe(`logs "web 1; rm -rf /" --tail=50 -l "app=web 1; rm -rf /"`);
  expect(within(region).queryByRole("form")).toBeNull();
  // The words that will be sent are the ones the line splits into, executed by the backend.
  press("Executar");
  await screen.findByText("started");
  expect(runs[0].args).toEqual([
    "logs",
    "web 1; rm -rf /",
    "--tail=50",
    "-l",
    "app=web 1; rm -rf /",
  ]);
});

it("a favourite that cannot be written as a line says so", async () => {
  store = { ...store, favorites: [favorite("f1", "Odd", ["get", `a"b'c`])] };
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Usar o favorito Odd" }));
  expect((await screen.findByRole("alert")).textContent).toContain("aspas simples e duplas");
  expect(line()).toBe("");
});

it("the current line is saved as a favourite, removed again, and refused ones show the reason", async () => {
  open();
  const region = await screen.findByRole("region", { name: "Favoritos" });
  const name = within(region).getByLabelText("Nome do favorito");
  const save = within(region).getByRole("button", { name: "Salvar a linha como favorito" });
  expect((save as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(name, { target: { value: "Logs de um pod" } });
  // Nothing typed yet, and an unclosed quote, are not a command to save.
  fireEvent.click(save);
  expect((await within(region).findByRole("alert")).textContent).toContain("Digite um comando");
  type(/Comando \(sem/, 'logs "${pod}');
  fireEvent.click(save);
  expect(calls("kubectl_favorite_save")).toHaveLength(0);

  type(/Comando \(sem/, 'logs ${pod} --tail="${lines}"');
  fireEvent.click(save);
  await within(region).findByText("Logs de um pod");
  expect(calls("kubectl_favorite_save")).toEqual([
    [
      "kubectl_favorite_save",
      { name: "Logs de um pod", args: ["logs", "${pod}", "--tail=${lines}"] },
    ],
  ]);
  expect((name as HTMLInputElement).value).toBe("");

  fireEvent.click(
    within(region).getByRole("button", { name: "Remover o favorito Logs de um pod" }),
  );
  await within(region).findByText("Nenhum favorito salvo.");
  expect(calls("kubectl_favorite_delete")).toHaveLength(1);
});

// ---- the store failing -------------------------------------------------------------------------

it("a refusal of the store is shown as given and what was on screen stays", async () => {
  store = { ...store, favorites: [favorite("f1", "Pods", ["get", "pods"])] };
  open();
  await screen.findByText("Pods");
  storeFailure = "Já existe um favorito com esse nome.";
  type(/Comando \(sem/, "get nodes");
  fireEvent.change(screen.getByLabelText("Nome do favorito"), { target: { value: "pods" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar a linha como favorito" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Já existe um favorito com esse nome.",
  );
  expect(screen.getByText("Pods")).toBeTruthy();
  // The name stays so it can be fixed.
  expect((screen.getByLabelText("Nome do favorito") as HTMLInputElement).value).toBe("pods");
});

it("an unexpected store failure never shows its own text", async () => {
  storeFailure = Error("token=synthetic-secret at C:\\Users\\someone\\kubeconfig");
  open();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Não foi possível acessar o histórico e os favoritos do console.");
  expect(document.body.textContent).not.toContain("synthetic-secret");
  expect(screen.queryByRole("region", { name: "Histórico" })).toBeNull();
});

it("an answer of the store that is not well-formed is not displayed", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "kubectl_store") return { historyEnabled: true, history: [{ id: "x" }] };
    return undefined;
  });
  open();
  expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível acessar");
  expect(screen.queryByRole("region", { name: "Histórico" })).toBeNull();
});

it("a warning about the saved file is shown without the file's path", async () => {
  store = { ...store, warning: "O arquivo salvo do console estava ilegível e foi ignorado." };
  open();
  expect((await screen.findByText(/estava ilegível e foi ignorado/)).getAttribute("role")).toBe(
    "status",
  );
});

// ---- the UI is not the boundary ------------------------------------------------------------------

it("the words go to the backend exactly as typed, flags that move the target included", async () => {
  runFailure =
    "A flag --context não é permitida: o contexto, o kubeconfig, o servidor, a identidade e o namespace são fixados pelo DimKube.";
  open();
  const hostile = 'get pods --context=prod -n kube-system --token "synthetic secret" --as=root';
  type(/Comando \(sem/, hostile);
  press("Executar");
  const status = await screen.findByLabelText("Estado da execução");
  // The screen filters nothing: the decision is the backend's, and its refusal is what is shown.
  expect(status.textContent).toContain("A flag --context não é permitida");
  expect(calls("kubectl_run")).toHaveLength(1);
  expect(calls("kubectl_run")[0][1]).toMatchObject({
    connectionId: "a",
    namespace: "team-a",
    args: [
      "get",
      "pods",
      "--context=prod",
      "-n",
      "kube-system",
      "--token",
      "synthetic secret",
      "--as=root",
    ],
  });
  // The refusal names the flag; the value that was typed is not shown anywhere.
  expect(document.body.textContent).not.toContain("synthetic secret");
});

it("a run that the backend ended because the connection changed says so and frees the destination", async () => {
  open();
  type(/Comando \(sem/, "logs -f web");
  press("Executar");
  await screen.findByText("started");
  await waitFor(() => expect(gates["kubectl-1"]).toBeTypeOf("function"));
  await act(async () => {
    gates["kubectl-1"]({
      ...running(),
      seq: 2,
      state: "stopped",
      message: "A conexão foi recarregada ou deixou de ser confiável; a execução foi encerrada.",
      closed: true,
      lines: [],
    });
  });
  await waitFor(() =>
    expect(screen.getByLabelText("Estado da execução").textContent).toContain(
      "recarregada ou deixou de ser confiável",
    ),
  );
  expect(screen.queryByRole("button", { name: "Cancelar execução" })).toBeNull();
  expect((screen.getByRole("button", { name: "Executar" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
  expect(calls("kubectl_release")).toEqual([["kubectl_release", { id: "kubectl-1" }]]);
});
