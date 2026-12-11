// @vitest-environment jsdom
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import { ColumnMenu } from "../../src/components/ColumnMenu";
import { PreferencesTab } from "../../src/components/PreferencesTab";
import { ResourceTable } from "../../src/components/ResourceTable";
import { tableColumns } from "../../src/lib/columns";
import {
  DEFAULT_PREFERENCES,
  LEGACY_ALIASES_STORAGE_KEY,
} from "../../src/lib/preferences-contract";
import { usePreferences, type PreferencesApi } from "../../src/lib/use-preferences";
import type { ConnectionInfo, ListResourcesRequest, PreferencesView } from "../../src/types";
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
const aliasKey = JSON.stringify(["synthetic/config", "dev"]);
const row = {
  uid: "uid",
  name: "api",
  namespace: "team",
  status: "Running",
  detail: null,
  ready: "1/1",
  restarts: 2,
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

let backend: ReturnType<typeof fakePreferences>;
let overrides: Record<string, (args: unknown) => unknown>;

function install(initial?: Partial<PreferencesView>) {
  backend = fakePreferences(initial);
  overrides = {};
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    if (overrides[command]) return overrides[command](args);
    const saved = backend.handle(command, args);
    if (saved) return saved;
    if (command === "list_connections") return [connection];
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
    if (command === "list_resources") {
      const request = (args as { request: ListResourcesRequest }).request;
      return request.contexts.map((context) => ({
        context,
        ok: true,
        rows: request.kind === "pods" ? [row] : [],
        error: null,
        partial: false,
        denied: false,
        continuation: null,
      }));
    }
    if (command === "cancel_queries") return;
    if (command.startsWith("session_state_")) return quietSession(command);
    throw Error(`Unexpected command ${command}`);
  });
}

const headers = () => screen.queryAllByRole("columnheader").map((header) => header.textContent);
const calls = (command: string) => invoke.mock.calls.filter((call) => call[0] === command);
const columnsMenu = () => screen.getByText(/^Colunas/).closest("details")!;
const openColumns = () => within(columnsMenu());
const columnsSummary = () => columnsMenu().querySelector("summary")!.textContent;

beforeEach(() => {
  localStorage.clear();
  install();
});

// --- aliases, kept by the backend ----------------------------------------------------------------

it("shows the aliases the backend holds and asks it for them once", async () => {
  install({
    preferences: { ...DEFAULT_PREFERENCES, aliases: { [aliasKey]: "Produção SP" } },
  });
  render(<App />);
  expect(await screen.findByRole("cell", { name: "Produção SP" })).toBeTruthy();
  expect(calls("preferences_get")).toHaveLength(1);
  expect(calls("preferences_import_legacy")).toHaveLength(0);
});

it("brings the aliases of the old local storage in once and forgets that copy", async () => {
  const legacy = JSON.stringify({ [aliasKey]: "Do navegador", "not a key": "x" });
  localStorage.setItem(LEGACY_ALIASES_STORAGE_KEY, legacy);
  render(<App />);
  expect(await screen.findByRole("cell", { name: "Do navegador" })).toBeTruthy();
  // The backend decides what is valid; the screen sends the text as it was.
  expect(calls("preferences_import_legacy")).toEqual([
    ["preferences_import_legacy", { json: legacy }],
  ]);
  expect(calls("preferences_get")).toHaveLength(0);
  expect(localStorage.getItem(LEGACY_ALIASES_STORAGE_KEY)).toBeNull();
  expect(localStorage.length).toBe(0);
});

it("keeps the old copy when the import cannot be confirmed, and still opens", async () => {
  localStorage.setItem(LEGACY_ALIASES_STORAGE_KEY, "{}");
  overrides.preferences_import_legacy = () => {
    throw "falhou";
  };
  render(<App />);
  expect(await screen.findByRole("cell", { name: "api" })).toBeTruthy();
  expect(localStorage.getItem(LEGACY_ALIASES_STORAGE_KEY)).toBe("{}");
  expect(screen.queryByText(/O alias vale nesta sessão/)).toBeNull();
});

it("opens normally when local storage cannot be read", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw Error("blocked");
  });
  render(<App />);
  expect(await screen.findByRole("cell", { name: "api" })).toBeTruthy();
  expect(calls("preferences_get")).toHaveLength(1);
  vi.restoreAllMocks();
});

it("opens normally when the old copy cannot be removed", async () => {
  localStorage.setItem(LEGACY_ALIASES_STORAGE_KEY, JSON.stringify({ [aliasKey]: "Antigo" }));
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
    throw Error("blocked");
  });
  render(<App />);
  expect(await screen.findByRole("cell", { name: "Antigo" })).toBeTruthy();
  vi.restoreAllMocks();
});

it("opens with the defaults when the preferences cannot be read, and says so only in their tab", async () => {
  overrides.preferences_get = () => {
    throw "boom";
  };
  render(<App />);
  expect(await screen.findByRole("cell", { name: "api" })).toBeTruthy();
  // The alias box does not claim a failed save that never happened.
  expect(screen.queryByText(/O alias vale nesta sessão/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  const tab = within(screen.getByRole("region", { name: "Preferências" }));
  expect(tab.getByRole("alert").textContent).toContain("Não foi possível ler as preferências");
  expect(tab.getByText(/Todas as tabelas mostram todas as colunas/)).toBeTruthy();
});

it("shows an alias at once, in order, and only the newest answer wins", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api" });
  const settle: ((value: unknown) => void)[] = [];
  overrides.preferences_update = (args) =>
    new Promise((resolve) => {
      const change = (args as { change: { alias: string } }).change;
      settle.push(() => {
        backend.handle("preferences_update", args);
        resolve({ ...backend.view(), dropped: change.alias.length });
      });
    });
  const input = screen.getByRole("textbox", { name: /Alias de ambiente/ });
  fireEvent.change(input, { target: { value: "A" } });
  fireEvent.change(input, { target: { value: "AB" } });
  expect(screen.getByRole("cell", { name: "AB" })).toBeTruthy();
  // The first answer arrives last: it must not put "A" back.
  await act(async () => {
    settle[1](undefined);
    settle[0](undefined);
  });
  expect(screen.getByRole("cell", { name: "AB" })).toBeTruthy();
  expect(calls("preferences_update").map(([, args]) => args.change.alias)).toEqual(["A", "AB"]);
});

it("shows what the backend really holds when it refuses a change", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api" });
  overrides.preferences_update = () => {
    throw "O alias deve ter até 80 caracteres.";
  };
  fireEvent.change(screen.getByRole("textbox", { name: /Alias de ambiente/ }), {
    target: { value: "Recusado" },
  });
  expect(await screen.findByText(/O alias vale nesta sessão/)).toBeTruthy();
  await waitFor(() => expect(screen.getByRole("cell", { name: "dev" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  const tab = within(screen.getByRole("region", { name: "Preferências" }));
  expect(tab.getByRole("alert").textContent).toBe("O alias deve ter até 80 caracteres.");
});

it("keeps the guess on screen when the refusal cannot be reconciled either", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api" });
  overrides.preferences_update = () => {
    throw new Error("ipc down");
  };
  overrides.preferences_get = () => {
    throw new Error("ipc down");
  };
  fireEvent.change(screen.getByRole("textbox", { name: /Alias de ambiente/ }), {
    target: { value: "Provisório" },
  });
  expect(await screen.findByText(/O alias vale nesta sessão/)).toBeTruthy();
  expect(screen.getByRole("cell", { name: "Provisório" })).toBeTruthy();
});

it("cleans what is typed before it leaves the screen", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api" });
  fireEvent.change(screen.getByRole("textbox", { name: /Alias de ambiente/ }), {
    target: { value: "a‮b\u0000c" },
  });
  await waitFor(() => expect(calls("preferences_update")).toHaveLength(1));
  expect(calls("preferences_update")[0][1]).toEqual({
    change: { kind: "alias", key: aliasKey, alias: "abc" },
  });
});

it("a blank alias is sent as a removal", async () => {
  install({ preferences: { ...DEFAULT_PREFERENCES, aliases: { [aliasKey]: "Nome" } } });
  render(<App />);
  await screen.findByRole("cell", { name: "Nome" });
  fireEvent.change(screen.getByRole("textbox", { name: /Alias de ambiente/ }), {
    target: { value: "   " },
  });
  await waitFor(() => expect(calls("preferences_update")).toHaveLength(1));
  expect(calls("preferences_update")[0][1]).toEqual({
    change: { kind: "alias", key: aliasKey, alias: null },
  });
  expect(await screen.findByRole("cell", { name: "dev" })).toBeTruthy();
});

// --- columns --------------------------------------------------------------------------------------

it("hides a column per table, keeps the choice and never offers the name", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api" });
  expect(headers()).toEqual([
    "Nome",
    "Namespace",
    "Contexto",
    "Fase",
    "Motivo",
    "Ready",
    "Restarts",
    "Criado",
  ]);
  expect(columnsSummary()).toBe("Colunas");
  expect(openColumns().queryByRole("checkbox", { name: "Nome" })).toBeNull();
  expect(openColumns().getByText("Nome fica sempre visível.")).toBeTruthy();

  fireEvent.click(openColumns().getByRole("checkbox", { name: "Restarts" }));
  fireEvent.click(openColumns().getByRole("checkbox", { name: "Criado" }));
  expect(headers()).not.toContain("Restarts");
  expect(headers()).not.toContain("Criado");
  expect(screen.queryByRole("cell", { name: "2" })).toBeNull();
  expect(columnsSummary()).toContain("Colunas · 5 de 7");
  await waitFor(() => expect(calls("preferences_update")).toHaveLength(2));
  expect(calls("preferences_update")[1][1]).toEqual({
    change: { kind: "columns", view: "pods", hidden: ["restarts", "age"] },
  });
  expect(backend.state.preferences.columns.pods).toEqual(["restarts", "age"]);

  // Another table has its own columns and keeps all of them.
  fireEvent.click(screen.getByRole("button", { name: /Deployments/ }));
  await screen.findByRole("heading", { name: "Deployments · Todos" });
  expect(columnsSummary()).toBe("Colunas");
  fireEvent.click(screen.getByRole("button", { name: "Pods" }));
  await screen.findByRole("heading", { name: "Pods · Todos" });
  expect(columnsSummary()).toContain("5 de 7");

  fireEvent.click(openColumns().getByRole("button", { name: "Mostrar todas" }));
  await waitFor(() => expect(headers()).toContain("Restarts"));
  expect(backend.state.preferences.columns).toEqual({});
  expect(openColumns().getByRole("button", { name: "Mostrar todas" })).toHaveProperty(
    "disabled",
    true,
  );
});

it("starts with the columns the backend says are hidden", async () => {
  install({
    preferences: { ...DEFAULT_PREFERENCES, columns: { pods: ["namespace", "context"] } },
  });
  render(<App />);
  await screen.findByRole("cell", { name: "api" });
  expect(headers()).toEqual(["Nome", "Fase", "Motivo", "Ready", "Restarts", "Criado"]);
  expect(screen.queryByRole("cell", { name: "team" })).toBeNull();
});

it("shows every column again after the defaults are restored", async () => {
  install({
    preferences: { ...DEFAULT_PREFERENCES, columns: { pods: ["restarts"] } },
  });
  render(<App />);
  await screen.findByRole("cell", { name: "api" });
  expect(headers()).not.toContain("Restarts");
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  const tab = within(screen.getByRole("region", { name: "Preferências" }));
  expect(tab.getByText(/oculta Restarts/)).toBeTruthy();
  fireEvent.click(tab.getByRole("button", { name: "Restaurar padrões" }));
  fireEvent.click(tab.getByRole("button", { name: "Confirmar restauração" }));
  await waitFor(() => expect(calls("preferences_update")).toHaveLength(1));
  expect(calls("preferences_update")[0][1]).toEqual({ change: { kind: "reset", scope: "all" } });
  // The table is behind the dialog (hidden from the tree) until it closes.
  fireEvent.click(screen.getByRole("button", { name: "Fechar Preferências" }));
  await waitFor(() => expect(headers()).toContain("Restarts"));
});

it("Preferences open as a modal dialog from the sidebar, once, and close with their button", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api" });
  const open = screen.getByRole("button", { name: "Preferências" });
  fireEvent.click(open);
  fireEvent.click(open);
  expect(screen.getAllByRole("dialog", { name: "Preferências" })).toHaveLength(1);
  // It is a dialog over the screen, not a tab: the tabs are what they were.
  expect(screen.getAllByRole("tab", { hidden: true })).toHaveLength(1);
  expect(
    screen.getByRole("tab", { name: /Pods/, hidden: true }).getAttribute("aria-selected"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Fechar Preferências" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("tab", { name: /Pods/ }).getAttribute("aria-selected")).toBe("true");
  // It opens again, and the tab in front stays the one that was.
  fireEvent.click(open);
  expect(screen.getByRole("dialog", { name: "Preferências" })).toBeTruthy();
  expect(
    screen.getByRole("tab", { name: /Pods/, hidden: true }).getAttribute("aria-selected"),
  ).toBe("true");
});

// --- the column menu and the table on their own -------------------------------------------------

it("the column menu only keeps columns its table has", () => {
  const onChange = vi.fn();
  const columns = tableColumns("secrets", false, false);
  render(<ColumnMenu columns={columns} hidden={["restarts", "age"]} onChange={onChange} />);
  const labels = screen.getAllByRole("checkbox").map((box) => box.parentElement?.textContent);
  expect(labels).toEqual(["Namespace", "Contexto", "Criado"]);
  // "restarts" is not a Secret column: it is dropped when the table changes its choice.
  fireEvent.click(screen.getByRole("checkbox", { name: "Namespace" }));
  expect(onChange).toHaveBeenLastCalledWith(["namespace", "age"]);
});

it("a table whose columns are all hidden still shows the name and the actions", () => {
  const rows = [{ ...row, context: "local" }];
  const { container } = render(
    <ResourceTable
      kind="customresourcedefinitions"
      rows={rows}
      loading={false}
      fetchedAt={1000}
      now={2000}
      onInstances={() => {}}
      hiddenColumns={[
        "namespace",
        "context",
        "status",
        "reason",
        "ready",
        "restarts",
        "detail",
        "age",
      ]}
    />,
  );
  expect(container.querySelectorAll("th")).toHaveLength(2);
  expect([...container.querySelectorAll("th")].map((th) => th.textContent)).toEqual([
    "Nome",
    "Ações",
  ]);
  expect(screen.getByRole("button", { name: /Ver instâncias de api/ })).toBeTruthy();
});

it("hidden columns also apply to the loading skeleton", () => {
  const { container } = render(
    <ResourceTable
      kind="pods"
      rows={[]}
      loading
      fetchedAt={null}
      now={0}
      hiddenColumns={["restarts", "age", "reason"]}
    />,
  );
  expect(container.querySelectorAll("th")).toHaveLength(5);
  expect(container.querySelectorAll("col")).toHaveLength(5);
  expect(container.querySelector("tbody tr")?.querySelectorAll("td")).toHaveLength(5);
});

// --- the preferences tab ---------------------------------------------------------------------------

function api(view: Partial<PreferencesView> = {}, extra: Partial<PreferencesApi> = {}) {
  const full: PreferencesView = {
    preferences: DEFAULT_PREFERENCES,
    schemaVersion: 1,
    migratedFrom: null,
    dropped: 0,
    problem: null,
    backup: null,
    ...view,
  };
  const prefs = {
    view: full,
    preferences: full.preferences,
    loaded: true,
    loadError: null,
    saveError: null,
    setAlias: vi.fn(async () => true),
    setHiddenColumns: vi.fn(async () => true),
    reset: vi.fn(async () => true),
    ...extra,
  } as unknown as PreferencesApi;
  return prefs;
}

it("tells a damaged file from a newer one and says where the copy is", () => {
  const messages = {
    unreadable: "O arquivo estava ilegível.",
    "too-large": "O arquivo passava do limite.",
    newer: "Veio de uma versão mais nova.",
    "save-failed": "Não foi possível salvar.",
  } as const;
  for (const [kind, message] of Object.entries(messages)) {
    const { unmount } = render(
      <PreferencesTab
        prefs={api({
          problem: { kind: kind as keyof typeof messages, message },
          backup: kind === "save-failed" ? null : "preferences.json.corrupt",
        })}
      />,
    );
    expect(screen.getByRole("alert").textContent).toBe(message);
    expect(screen.getByRole("alert").getAttribute("data-kind")).toBe(kind);
    expect(screen.queryByText("preferences.json.corrupt") !== null).toBe(kind !== "save-failed");
    unmount();
  }
});

it("reports a migration and the entries that were left out, in the singular and the plural", () => {
  const { rerender } = render(<PreferencesTab prefs={api({ migratedFrom: 0, dropped: 1 })} />);
  expect(
    screen.getByText(/O arquivo era da versão 0 e foi atualizado para o esquema 1/),
  ).toBeTruthy();
  expect(screen.getByText(/1 entrada do arquivo foi ignorada/)).toBeTruthy();
  rerender(<PreferencesTab prefs={api({ dropped: 3 })} />);
  expect(screen.getByText(/3 entradas do arquivo foram ignoradas/)).toBeTruthy();
  expect(screen.queryByText(/O arquivo era da versão/)).toBeNull();
  rerender(<PreferencesTab prefs={api()} />);
  expect(screen.queryByText(/ignorada/)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("lists aliases and custom columns with a way to take each back", () => {
  const prefs = api({
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "en",
      connections: {},
      theme: "dark",
      aliases: {
        [JSON.stringify(["a/config", "prod"])]: "Produção",
        "odd key": "Sem formato",
      },
      columns: {
        pods: ["restarts", "age"],
        custom: ["detail"],
        "future-kind": ["context"],
      },
      shortcuts: { refresh: "F5" },
    },
  });
  render(<PreferencesTab prefs={prefs} />);
  expect(screen.getByText("English")).toBeTruthy();
  expect(screen.getByText("Escuro")).toBeTruthy();
  expect(screen.getByText(/prod · a\/config/)).toBeTruthy();
  expect(screen.getByText("odd key")).toBeTruthy();
  expect(screen.getByText(/oculta Restarts, Criado/)).toBeTruthy();
  expect(screen.getByText("Instâncias de recursos customizados")).toBeTruthy();
  expect(screen.getByText("future-kind")).toBeTruthy();
  expect(screen.getByText(/Atalhos de teclado \(1 personalizado\)/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remover o alias Produção" }));
  expect(prefs.setAlias).toHaveBeenCalledWith(JSON.stringify(["a/config", "prod"]), null);
  fireEvent.click(screen.getByRole("button", { name: "Mostrar todas as colunas de Pods" }));
  expect(prefs.setHiddenColumns).toHaveBeenCalledWith("pods", []);
});

it("restoring the defaults asks first and can be cancelled", () => {
  const prefs = api();
  render(<PreferencesTab prefs={prefs} />);
  fireEvent.click(screen.getByRole("button", { name: "Restaurar padrões" }));
  expect(screen.getByText(/Credenciais e kubeconfigs não são tocados/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(prefs.reset).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Restaurar padrões" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Restaurar padrões" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirmar restauração" }));
  expect(prefs.reset).toHaveBeenCalledTimes(1);
  expect(prefs.reset).toHaveBeenCalledWith("all");
  expect(screen.queryByRole("button", { name: "Confirmar restauração" })).toBeNull();
});

it("promises nothing the file cannot hold", () => {
  render(<PreferencesTab prefs={api()} />);
  expect(screen.getByText(/nunca tokens, certificados, Secrets, logs/)).toBeTruthy();
  // Language, theme and shortcuts are chosen here now: nothing is announced as "coming soon".
  expect(screen.queryByText(/em breve/i)).toBeNull();
  expect(screen.queryByText(/chega em breve/)).toBeNull();
  expect(screen.getByRole("radio", { name: "Português (Brasil)" })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Alterar o atalho de Atualizar a lista" }),
  ).toBeTruthy();
});

// --- the hook on its own ----------------------------------------------------------------------------

it("a change made before the file is read is not undone by that late read", async () => {
  let release!: () => void;
  const late = new Promise<void>((resolve) => {
    release = resolve;
  });
  overrides.preferences_get = async () => {
    await late;
    return fakePreferences({ preferences: { ...DEFAULT_PREFERENCES, theme: "light" } }).view();
  };
  const { result } = renderHook(() => usePreferences());
  expect(result.current.loaded).toBe(false);
  await act(async () => {
    await result.current.setHiddenColumns("pods", ["age"]);
  });
  expect(result.current.preferences.columns).toEqual({ pods: ["age"] });
  await act(async () => {
    release();
    await late;
  });
  // The late answer describes a file older than the change: it must not replace it.
  expect(result.current.preferences.columns).toEqual({ pods: ["age"] });
  expect(result.current.preferences.theme).toBe("dark");
});

it("answers that arrive after the screen is gone change nothing and raise nothing", async () => {
  let release!: () => void;
  const late = new Promise<void>((resolve) => {
    release = resolve;
  });
  overrides.preferences_get = async () => {
    await late;
    throw "too late";
  };
  const { unmount } = renderHook(() => usePreferences());
  unmount();
  release();
  await late;
  await Promise.resolve();
});

it("a failed change after the screen is gone is ignored", async () => {
  const { result, unmount } = renderHook(() => usePreferences());
  await waitFor(() => expect(result.current.loaded).toBe(true));
  overrides.preferences_update = async () => {
    await Promise.resolve();
    throw "late failure";
  };
  const pending = result.current.setAlias(aliasKey, "Nome");
  unmount();
  expect(await pending).toBe(false);
});

it("reads the file once even where effects run twice", async () => {
  renderHook(() => usePreferences(), { wrapper: StrictMode });
  await waitFor(() => expect(calls("preferences_get")).toHaveLength(1));
  await Promise.resolve();
  expect(calls("preferences_get")).toHaveLength(1);
});

it("every reset scope clears what it names and shows it at once", async () => {
  install({
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "en",
      connections: {},
      theme: "dark",
      aliases: { [aliasKey]: "Nome" },
      columns: { pods: ["age"] },
      shortcuts: { refresh: "F5" },
    },
  });
  const { result } = renderHook(() => usePreferences());
  await waitFor(() => expect(result.current.loaded).toBe(true));
  const after = async (scope: "aliases" | "columns" | "shortcuts" | "appearance") => {
    await act(async () => {
      await result.current.reset(scope);
    });
    return result.current.preferences;
  };
  expect((await after("aliases")).aliases).toEqual({});
  expect((await after("columns")).columns).toEqual({});
  expect((await after("shortcuts")).shortcuts).toEqual({});
  const appearance = await after("appearance");
  expect([appearance.language, appearance.theme]).toEqual(["pt-BR", "dark"]);
});
