// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import type { ConnectionInfo, ContextResult, ListResourcesRequest } from "../../src/types";
import { fakePreferences } from "./preferences-fake";
import { quietSession } from "./session-fake";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const connection: ConnectionInfo = {
  id: "local",
  name: "dev",
  source: "synthetic/config",
  trusted: true,
  current: true,
};
const row = {
  uid: "uid",
  name: "api",
  namespace: "team",
  status: "Running",
  detail: null,
  ready: "1/1",
  restarts: 0,
  ageSeconds: 10,
  reference: {
    connectionId: "local",
    group: "",
    version: "v1",
    resource: "pods",
    namespace: "team",
    name: "api",
    uid: "uid",
  },
};
let connections: ConnectionInfo[];
let response: (request: ListResourcesRequest) => ContextResult[];
let preferences: ReturnType<typeof fakePreferences>;
beforeEach(() => {
  invoke.mockReset();
  preferences = fakePreferences();
  connections = [connection];
  response = (request) =>
    request.contexts.map((context) => ({
      context,
      ok: true,
      rows: request.kind === "pods" ? [row] : [],
      error: null,
      partial: false,
      denied: false,
      continuation: null,
    }));
  invoke.mockImplementation(async (command: string, args?: { request?: ListResourcesRequest }) => {
    const saved = preferences.handle(command, args);
    if (saved) return saved;
    if (command === "list_connections") return connections;
    if (command === "get_app_config")
      return {
        contextDeadlineSeconds: 30,
        supportedMin: 34,
        supportedMax: 37,
        maxPages: 20,
        pageSize: 500,
      };
    if (command === "get_cluster_version")
      return { context: "local", gitVersion: "v1.35.1", major: "1", minor: "35", supported: true };
    if (command === "list_resources") return response(args!.request!);
    if (command === "cancel_queries") return;
    if (command === "ping") return "pong";
    if (command === "reload_connections") return { connections, errors: [] };
    if (command === "import_kubeconfig") return null;
    if (command === "trust_connections" || command === "renew_authentication")
      return connections.map((c) => ({ ...c, trusted: true }));
    if (command.startsWith("session_state_")) return quietSession(command);
    throw Error(`Unexpected command ${command}`);
  });
});
const loaded = async () => {
  await screen.findByRole("cell", { name: "api" });
};

it.each([false, true])(
  "discards old resources, versions and errors during A→none→A debounce (reject=%s)",
  async (reject) => {
    const original = invoke.getMockImplementation()!;
    let settleResources!: (value: unknown) => void;
    let settleVersion!: (value: unknown) => void;
    let heldResources = false;
    let heldVersion = false;
    invoke.mockImplementation((command: string, args: unknown) => {
      if (command === "list_resources" && !heldResources) {
        heldResources = true;
        return new Promise((resolve, fail) => {
          settleResources = reject ? fail : resolve;
        });
      }
      if (command === "get_cluster_version" && !heldVersion) {
        heldVersion = true;
        return new Promise((resolve) => {
          settleVersion = resolve;
        });
      }
      return original(command, args);
    });
    render(<App />);
    await waitFor(() => expect(heldResources && heldVersion).toBe(true));
    const old = invoke.mock.calls.find(([command]) => command === "list_resources")![1];
    const menu = within(screen.getByRole("heading", { name: "Contextos" }).closest("section")!);
    fireEvent.click(menu.getByRole("button", { name: "Todos os contextos" }));
    fireEvent.click(menu.getByRole("button", { name: /dev\s*atual/ }));
    fireEvent.click(menu.getByRole("button", { name: /dev\s*atual/ }));
    expect(
      invoke.mock.calls.some(
        ([command, args]) =>
          command === "cancel_queries" &&
          args.ticket.lane === "foreground" &&
          args.ticket.generation > old.ticket.generation,
      ),
    ).toBe(true);
    await act(async () => {
      settleResources(
        reject
          ? Error("obsolete-error")
          : [
              {
                ...response(old.request)[0],
                rows: [
                  {
                    ...row,
                    name: "obsolete-pod",
                    reference: { ...row.reference, name: "obsolete-pod" },
                  },
                ],
              },
            ],
      );
      settleVersion({
        context: "local",
        gitVersion: "v1.1.0",
        major: "1",
        minor: "1",
        supported: false,
      });
    });
    expect(screen.queryByRole("cell", { name: "obsolete-pod" })).toBeNull();
    expect(screen.queryByText(/obsolete-error|versão fora da faixa declarada/)).toBeNull();
    await loaded();
    expect(screen.queryByRole("cell", { name: "obsolete-pod" })).toBeNull();
    expect(screen.queryByText(/obsolete-error|versão fora da faixa declarada/)).toBeNull();
  },
);

it("cancels both lanes on unmount and rejects responses after disposal", async () => {
  const original = invoke.getMockImplementation()!;
  let finish!: (value: unknown) => void;
  invoke.mockImplementation((command: string, args: unknown) =>
    command === "list_resources"
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : original(command, args),
  );
  const view = render(<App />);
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  const old = invoke.mock.calls.find(([command]) => command === "list_resources")![1];
  const before = invoke.mock.calls.length;
  view.unmount();
  const cancelled = invoke.mock.calls
    .slice(before)
    .filter(([command]) => command === "cancel_queries");
  expect(new Set(cancelled.map(([, args]) => args.ticket.lane))).toEqual(
    new Set(["foreground", "catalog"]),
  );
  expect(cancelled.every(([, args]) => args.ticket.generation > old.ticket.generation)).toBe(true);
  await act(async () => finish(response(old.request)));
  expect(screen.queryByRole("cell", { name: "api" })).toBeNull();
});

it("loads real IPC parsing, filters loaded data and opens/closes a stable detail identity", async () => {
  render(<App />);
  await loaded();
  expect(screen.getByText("1 de 1 conectados")).toBeTruthy();
  fireEvent.doubleClick(screen.getByRole("cell", { name: "api" }));
  expect(screen.getByRole("heading", { name: "api" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Fechar detalhes/ }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Buscar por nome" }), {
    target: { value: "missing" },
  });
  expect(
    screen.getByText("Nenhum item corresponde aos filtros nos dados carregados."),
  ).toBeTruthy();
  // The server query and the filters of the loaded rows are behind the "Filtros" button.
  fireEvent.click(screen.getByRole("button", { name: "Filtros" }));
  fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
  await loaded();
  fireEvent.change(screen.getByRole("combobox", { name: "Filtrar status" }), {
    target: { value: "Running" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Filtrar contexto carregado" }), {
    target: { value: "local" },
  });
  expect(screen.getByRole("cell", { name: "api" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Ping" }));
  await screen.findByText("pong");
  // F5 is ignored while a query is still running.
  await waitFor(() => {
    const refresh = screen.getByRole("button", { name: /^Atualizar/ }) as HTMLButtonElement;
    expect(refresh.disabled).toBe(false);
  });
  const before = invoke.mock.calls.filter((c) => c[0] === "list_resources").length;
  fireEvent.keyDown(window, { key: "F5" });
  await waitFor(() =>
    expect(invoke.mock.calls.filter((c) => c[0] === "list_resources").length).toBe(before + 1),
  );
});

it("requires trust before any query and persists aliases without changing the connection id", async () => {
  connections = [
    {
      ...connection,
      trusted: false,
      authentication: { method: "exec", program: "synthetic-auth", issue: null },
    },
  ];
  render(<App />);
  await screen.findByRole("button", { name: "Confiar e conectar" });
  expect(invoke.mock.calls.some((c) => c[0] === "list_resources")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Confiar e conectar" }));
  await loaded();
  const input = screen.getByRole("textbox", { name: /Alias de ambiente/ });
  fireEvent.change(input, { target: { value: "Dev local" } });
  // The alias is kept by the backend, never by the WebView.
  expect(screen.getByRole("cell", { name: "Dev local" })).toBeTruthy();
  await waitFor(() =>
    expect(Object.values(preferences.state.preferences.aliases)).toEqual(["Dev local"]),
  );
  expect(Object.keys(preferences.state.preferences.aliases)).toEqual([
    JSON.stringify(["synthetic/config", "dev"]),
  ]);
  expect(localStorage.length).toBe(0);
  fireEvent.change(input, { target: { value: "" } });
  expect(screen.getByRole("cell", { name: "dev" })).toBeTruthy();
  await waitFor(() => expect(preferences.state.preferences.aliases).toEqual({}));
  fireEvent.click(screen.getByRole("button", { name: "Renovar autenticação" }));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("renew_authentication", { ids: ["local"] }),
  );
});

it("reports initial kubeconfig failure and disables network actions", async () => {
  invoke.mockRejectedValue(Error("Falha sintética"));
  render(<App />);
  expect(await screen.findByText("Error: Falha sintética")).toBeTruthy();
  expect(screen.getByRole("button", { name: /Atualizar/ }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByText(/Nenhum contexto selecionado\. Escolha/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Ping" }));
  await screen.findByText("falha");
});

it("preserves pages after a server error and retries the same cursor", async () => {
  response = (request) => [
    {
      context: "local",
      ok: true,
      rows: [row],
      error: null,
      partial: true,
      denied: false,
      continuation: request.cursors ? null : "cursor",
    },
  ];
  render(<App />);
  await loaded();
  const page = screen.getByRole("button", { name: /Carregar próxima página/ });
  response = () => [
    {
      context: "local",
      ok: false,
      rows: [],
      error: "Falha sintética 500",
      partial: false,
      denied: false,
      continuation: null,
    },
  ];
  fireEvent.click(page);
  await screen.findByText(/Páginas anteriores preservadas/);
  expect(screen.getByRole("cell", { name: "api" })).toBeTruthy();
  response = () => [
    {
      context: "local",
      ok: true,
      rows: [],
      error: null,
      partial: false,
      denied: false,
      continuation: null,
    },
  ];
  fireEvent.click(screen.getByRole("button", { name: /Carregar próxima página/ }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /Carregar próxima página/ })).toBeNull(),
  );
  expect(screen.getByRole("cell", { name: "api" })).toBeTruthy();
  const pageRequests = invoke.mock.calls
    .filter(([command, args]) => command === "list_resources" && args.request.cursors)
    .map(([, args]) => args.request.cursors);
  expect(pageRequests).toEqual([{ local: "cursor" }, { local: "cursor" }]);
});

it("isolates a rejected resource call and unknown version", async () => {
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command: string, args: unknown) =>
    ["list_resources", "get_cluster_version"].includes(command)
      ? Promise.reject(Error("Indisponível"))
      : original(command, args),
  );
  render(<App />);
  expect(await screen.findByText("Error: Indisponível")).toBeTruthy();
  expect(screen.getByText("0 de 1 conectados")).toBeTruthy();
  expect(screen.getByText("Versão desconhecida em 1 contexto")).toBeTruthy();
});

it("queries an explicit namespace and server selector, then resets them", async () => {
  render(<App />);
  await loaded();
  fireEvent.click(screen.getByRole("button", { name: "Todos" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Buscar namespace" }), {
    target: { value: "team" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Usar namespace team" }));
  await loaded();
  // The server query and the filters of the loaded rows are behind the "Filtros" button.
  fireEvent.click(screen.getByRole("button", { name: "Filtros" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Nome exato no servidor" }), {
    target: { value: "api" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Labels no servidor" }), {
    target: { value: "app=api" },
  });
  fireEvent.submit(screen.getByRole("form", { name: "Consulta no servidor" }));
  await loaded();
  expect(
    invoke.mock.calls.filter((c) => c[0] === "list_resources").slice(-1)[0]?.[1].request,
  ).toMatchObject({ namespace: "team", query: { exactName: "api", labelSelector: "app=api" } });
});

it("cancels import without losing connections and surfaces reload/renew errors", async () => {
  render(<App />);
  await loaded();
  fireEvent.click(screen.getByRole("button", { name: "Importar kubeconfig" }));
  await loaded();
  expect(invoke).toHaveBeenCalledWith("import_kubeconfig", undefined);
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation((command: string, args: unknown) =>
    command === "renew_authentication" || command === "reload_connections"
      ? Promise.reject(Error("Fonte indisponível"))
      : original(command, args),
  );
  fireEvent.click(screen.getByRole("button", { name: "Renovar autenticação" }));
  await screen.findByText("Error: Fonte indisponível");
  fireEvent.click(screen.getByRole("button", { name: "Recarregar fontes" }));
  await screen.findByText(/Reload incompleto/);
  expect(screen.getByRole("button", { name: /Atualizar/ }).hasAttribute("disabled")).toBe(true);
});

it("renders an empty successful result, changes resource kind and survives storage and save failures", async () => {
  response = (request) =>
    request.contexts.map((context) => ({
      context,
      ok: true,
      rows: [],
      error: null,
      partial: false,
      denied: false,
      continuation: null,
    }));
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw Error("storage blocked");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error("storage full");
  });
  render(<App />);
  await screen.findByText("Nenhum item nos contextos e no namespace selecionados.");
  // The backend could not write the file: the alias still works, and the screen says so.
  preferences.state.problem = { kind: "save-failed", message: "Não foi possível salvar." };
  fireEvent.change(screen.getByRole("textbox", { name: /Alias de ambiente/ }), {
    target: { value: "Session alias" },
  });
  expect(await screen.findByText(/O alias vale nesta sessão/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Pods" }));
  fireEvent.click(screen.getByRole("button", { name: /Deployments/ }));
  await screen.findByRole("heading", { name: "Deployments · Todos" });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 260));
  });
  expect(
    invoke.mock.calls.some((c) => c[0] === "list_resources" && c[1].request.kind === "deployments"),
  ).toBe(true);
});
