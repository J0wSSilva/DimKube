// @vitest-environment jsdom
// Colours and favourites of connections, from the component to the hook to the screen.
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import { ConnectionBadge } from "../../src/components/ConnectionBadge";
import { ContextMenu } from "../../src/components/ContextMenu";
import { PreferencesTab } from "../../src/components/PreferencesTab";
import { ResourceTable } from "../../src/components/ResourceTable";
import { Sidebar } from "../../src/components/Sidebar";
import { CONNECTION_COLORS, MARK_SHAPES, SHAPE_PATHS } from "../../src/lib/connection-marks";
import { I18nProvider } from "../../src/lib/i18n-context";
import { DEFAULT_PREFERENCES } from "../../src/lib/preferences-contract";
import { usePreferences } from "../../src/lib/use-preferences";
import type {
  ConnectionColor,
  ConnectionInfo,
  ConnectionMark,
  ListResourcesRequest,
  PreferencesView,
} from "../../src/types";
import type { TableRow } from "../../src/lib/resources";
import { fakePreferences } from "./preferences-fake";
import { quietSession } from "./session-fake";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const key = (source: string, name: string) => JSON.stringify([source, name]);
const connection = (id: string, name: string, source: string): ConnectionInfo => ({
  id,
  name,
  source,
  trusted: true,
  current: id === "a",
});
const A = connection("a", "dev", "one/config");
const B = connection("b", "prod", "two/config");
const C = connection("c", "stage", "three/config");
const contexts = [A, B, C];
const labels = { a: "Dev", b: "Prod", c: "Stage" };

let backend: ReturnType<typeof fakePreferences>;
let overrides: Record<string, (args: unknown) => unknown>;

const podRow: TableRow = {
  context: "a",
  uid: "uid",
  name: "api",
  namespace: "team",
  status: "Running",
  detail: null,
  ready: "1/1",
  restarts: 0,
  ageSeconds: 10,
  reference: {
    connectionId: "a",
    group: "",
    version: "v1",
    resource: "pods",
    namespace: "team",
    name: "api",
    uid: "uid",
  },
};

function install(initial?: Partial<PreferencesView>) {
  backend = fakePreferences(initial);
  overrides = {};
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    if (overrides[command]) return overrides[command](args);
    const saved = backend.handle(command, args);
    if (saved) return saved;
    if (command === "list_connections") return contexts;
    if (command === "get_app_config")
      return {
        contextDeadlineSeconds: 30,
        supportedMin: 34,
        supportedMax: 37,
        maxPages: 20,
        pageSize: 500,
      };
    if (command === "get_cluster_version")
      return { context: "a", gitVersion: "v1.35.1", major: "1", minor: "35", supported: true };
    if (command === "list_resources") {
      const request = (args as { request: ListResourcesRequest }).request;
      return request.contexts.map((context) => ({
        context,
        ok: true,
        rows: request.kind === "pods" ? [{ ...podRow, context }] : [],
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

const calls = (command: string) => invoke.mock.calls.filter((call) => call[0] === command);
const lastUpdate = () => {
  const updates = calls("preferences_update");
  return updates[updates.length - 1]?.[1];
};

const marked = (...entries: [ConnectionInfo, ConnectionMark][]) =>
  Object.fromEntries(entries.map(([row, mark]) => [key(row.source, row.name), mark]));

beforeEach(() => {
  localStorage.clear();
  install();
});

// --- the badge ----------------------------------------------------------------------------------------

it("draws nothing for a connection with no mark", () => {
  const { container } = render(<ConnectionBadge mark={{ color: null, favorite: false }} />);
  expect(container.firstChild).toBeNull();
});

it("draws a star for a favourite and says so in text, with no colour", () => {
  const { container } = render(<ConnectionBadge mark={{ color: null, favorite: true }} />);
  expect(container.querySelector(".conn-star")).not.toBeNull();
  expect(container.querySelector(".conn-swatch")).toBeNull();
  expect(container.textContent).toBe("Favorita");
  expect(container.querySelector(".sr-only")?.textContent).toBe("Favorita");
});

it("gives every palette colour its own shape and its name as text, in both languages", () => {
  const seen = new Set<string>();
  for (const color of CONNECTION_COLORS) {
    const { container, unmount } = render(<ConnectionBadge mark={{ color, favorite: false }} />);
    const swatch = container.querySelector(".conn-swatch");
    expect(swatch?.getAttribute("data-color")).toBe(color);
    expect(swatch?.getAttribute("aria-hidden")).toBe("true");
    const path = swatch?.querySelector("path")?.getAttribute("d");
    expect(path).toBe(SHAPE_PATHS[MARK_SHAPES[color]]);
    seen.add(path ?? "");
    expect(container.textContent).not.toBe("");
    unmount();
  }
  expect(seen.size).toBe(CONNECTION_COLORS.length);

  const names = (language: "pt-BR" | "en") =>
    CONNECTION_COLORS.map((color) => {
      const { container, unmount } = render(
        <I18nProvider language={language}>
          <ConnectionBadge mark={{ color, favorite: true }} />
        </I18nProvider>,
      );
      const text = container.textContent;
      unmount();
      return text;
    });
  expect(names("pt-BR")[0]).toBe("Vermelho, Favorita");
  expect(names("en")[0]).toBe("Red, Favorite");
  expect(new Set(names("en")).size).toBe(8);
});

it("shows the name beside the swatch when asked, and hides it from the eye otherwise", () => {
  const mark = { color: "blue", favorite: true } as const;
  const hidden = render(<ConnectionBadge mark={mark} />);
  expect(hidden.container.querySelector(".sr-only")?.textContent).toBe("Azul, Favorita");
  expect(hidden.container.querySelector(".conn-mark__name")).toBeNull();
  hidden.unmount();
  const shown = render(<ConnectionBadge mark={mark} showName />);
  expect(shown.container.querySelector(".conn-mark__name")?.textContent).toBe("Azul, Favorita");
  expect(shown.container.querySelector(".sr-only")).toBeNull();
});

// --- the context menu -----------------------------------------------------------------------------------

it("lists favourites first in the context menu and keeps the kubeconfig order in the selection", () => {
  const change = vi.fn();
  render(
    <ContextMenu
      contexts={contexts}
      labels={labels}
      marks={{ c: { color: "green", favorite: true }, b: { color: null, favorite: true } }}
      selected={[]}
      onChange={change}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Nenhum contexto|contexto/ }));
  const items = screen.getAllByRole("button", { pressed: false });
  expect(items.map((item) => item.querySelector(".menu__text")?.textContent)).toEqual([
    "Prod",
    "Stage",
    "Dev",
  ]);
  // The colour and the star are part of the accessible name, not only of the picture.
  expect(screen.getByRole("button", { name: /Stage.*Verde, Favorita/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /Prod.*Favorita/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Dev/ }).textContent).not.toContain("Favorita");
  fireEvent.click(items[1]); // Stage
  fireEvent.click(items[0]); // Prod
  expect(change).toHaveBeenLastCalledWith(["b"]);
});

it("filters the menu by name and keeps the favourites first inside the result", () => {
  render(
    <ContextMenu
      contexts={contexts}
      labels={labels}
      marks={{ c: { color: null, favorite: true } }}
      selected={[]}
      onChange={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /contexto/i }));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "st" } });
  const names = screen
    .getAllByRole("button", { pressed: false })
    .map((item) => item.querySelector(".menu__text")?.textContent);
  expect(names).toEqual(["Stage"]);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "e" } });
  expect(
    screen
      .getAllByRole("button", { pressed: false })
      .map((item) => item.querySelector(".menu__text")?.textContent),
  ).toEqual(["Stage", "Dev"]);
});

it("shows no mark in the menu for a context that has none", () => {
  render(<ContextMenu contexts={contexts} labels={labels} selected={[]} onChange={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /contexto/i }));
  expect(document.querySelector(".conn-mark")).toBeNull();
});

// --- the table --------------------------------------------------------------------------------------------

it("marks the context cell of a row with the colour and star of its connection", () => {
  render(
    <ResourceTable
      kind="pods"
      rows={[
        podRow,
        {
          ...podRow,
          context: "b",
          uid: "u2",
          name: "worker",
          reference: { ...podRow.reference!, connectionId: "b", name: "worker", uid: "u2" },
        },
      ]}
      loading={false}
      fetchedAt={null}
      now={0}
      contextLabels={{ a: "Dev", b: "Prod" }}
      contextMarks={{ b: { color: "red", favorite: false } }}
    />,
  );
  const cells = screen
    .getAllByRole("cell")
    .filter((cell) => /^(Dev|Prod)/.test(cell.textContent ?? ""));
  expect(cells.map((cell) => cell.textContent)).toEqual(["Dev", "Prod Vermelho"]);
  expect(cells[1].querySelector(".conn-swatch")?.getAttribute("data-color")).toBe("red");
  expect(cells[0].querySelector(".conn-mark")).toBeNull();
});

// --- the sidebar -----------------------------------------------------------------------------------------

function sidebar(
  extra: Partial<Parameters<typeof Sidebar>[0]> = {},
  language: "pt-BR" | "en" = "pt-BR",
) {
  const handlers = {
    onMarkColor: vi.fn(),
    onMarkFavorite: vi.fn(),
    onContextsChange: vi.fn(),
  };
  const props: Parameters<typeof Sidebar>[0] = {
    pingReply: "",
    onPing: vi.fn(),
    contexts,
    contextLabels: labels,
    protection: {},
    onProtectionMode: vi.fn(),
    onProtectionUnlock: vi.fn(),
    onProtectionLock: vi.fn(),
    protectionError: "",
    connectionsBusy: false,
    onImport: vi.fn(),
    onReload: vi.fn(),
    onRenew: vi.fn(),
    aliases: {},
    onAliasChange: vi.fn(),
    aliasError: "",
    marks: {},
    markError: "",
    selectedContexts: [],
    namespaces: [],
    namespace: null,
    onNamespaceChange: vi.fn(),
    onNamespaceMenuOpenChange: vi.fn(),
    onOpenKubectl: vi.fn(),
    onOpenTerminal: vi.fn(),
    onOpenContextTerminal: vi.fn(),
    onOpenPortForwards: vi.fn(),
    onOpenHealth: vi.fn(),
    onOpenCreate: vi.fn(),
    onOpenPreferences: vi.fn(),
    onOpenDiagnostics: vi.fn(),
    kind: "pods",
    getCounts: () => ({}) as never,
    onKindChange: vi.fn(),
    ...handlers,
    ...extra,
  };
  const view = render(
    <I18nProvider language={language}>
      <Sidebar {...props} />
    </I18nProvider>,
  );
  return { ...handlers, ...view, props };
}

const marksSection = () => screen.getByText("Cores e favoritos").closest("details")!;

it("lists every context under 'Cores e favoritos', favourites first, each with a star and a colour", () => {
  sidebar({ marks: { c: { color: "teal", favorite: true } } });
  const rows = [...marksSection().querySelectorAll(".connection-marks__row")];
  expect(rows.map((row) => row.querySelector("span")?.textContent)).toEqual([
    "Stage",
    "Dev",
    "Prod",
  ]);
  const stage = within(rows[0] as HTMLElement);
  expect(
    (stage.getByRole("button", { name: "Favorita: Stage" }) as HTMLButtonElement).getAttribute(
      "aria-pressed",
    ),
  ).toBe("true");
  expect((stage.getByRole("combobox", { name: "Cor de Stage" }) as HTMLSelectElement).value).toBe(
    "teal",
  );
  const dev = within(rows[1] as HTMLElement);
  expect(dev.getByRole("button", { name: "Favorita: Dev" }).getAttribute("aria-pressed")).toBe(
    "false",
  );
  expect((dev.getByRole("combobox", { name: "Cor de Dev" }) as HTMLSelectElement).value).toBe("");
});

it("offers exactly 'Sem cor' and the eight palette colours, by name", () => {
  sidebar();
  const select = screen.getByRole("combobox", { name: "Cor de Dev" });
  const options = [...select.querySelectorAll("option")];
  expect(options.map((option) => option.value)).toEqual(["", ...CONNECTION_COLORS]);
  expect(options.map((option) => option.textContent)).toEqual([
    "Sem cor",
    "Vermelho",
    "Laranja",
    "Amarelo",
    "Verde",
    "Verde-azulado",
    "Azul",
    "Roxo",
    "Rosa",
  ]);
});

it("reports the colour chosen as a palette id, and null for 'Sem cor'", () => {
  const { onMarkColor } = sidebar({ marks: { a: { color: "red", favorite: false } } });
  fireEvent.change(screen.getByRole("combobox", { name: "Cor de Prod" }), {
    target: { value: "purple" },
  });
  expect(onMarkColor).toHaveBeenLastCalledWith(B, "purple");
  fireEvent.change(screen.getByRole("combobox", { name: "Cor de Dev" }), {
    target: { value: "" },
  });
  expect(onMarkColor).toHaveBeenLastCalledWith(A, null);
});

it("toggles a favourite from the star, from the keyboard too", () => {
  const { onMarkFavorite } = sidebar({ marks: { b: { color: null, favorite: true } } });
  const star = screen.getByRole("button", { name: "Favorita: Dev" });
  fireEvent.click(star);
  expect(onMarkFavorite).toHaveBeenLastCalledWith(A, true);
  fireEvent.click(screen.getByRole("button", { name: "Favorita: Prod" }));
  expect(onMarkFavorite).toHaveBeenLastCalledWith(B, false);
  star.focus();
  expect(document.activeElement).toBe(star);
  expect(star.tagName).toBe("BUTTON");
});

it("lists the favourites in the sidebar and selects them in kubeconfig order", () => {
  const { onContextsChange } = sidebar({
    marks: {
      c: { color: "blue", favorite: true },
      a: { color: null, favorite: true },
      b: { color: "red", favorite: false },
    },
    selectedContexts: ["c"],
  });
  const section = within(screen.getByRole("region", { name: "Conexões favoritas" }));
  const buttons = section.getAllByRole("button");
  expect(
    buttons.map((button) => button.querySelector(".favorite-connections__name")?.textContent),
  ).toEqual(["Dev", "Stage"]);
  expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
  // The colour of a favourite comes with its name.
  expect(buttons[1].textContent).toContain("Azul, Favorita");
  fireEvent.click(buttons[0]);
  expect(onContextsChange).toHaveBeenLastCalledWith(["a", "c"]);
  fireEvent.click(buttons[1]);
  expect(onContextsChange).toHaveBeenLastCalledWith([]);
});

it("says there is no favourite when none is starred, and a colour alone does not make one", () => {
  sidebar({ marks: { a: { color: "pink", favorite: false } } });
  const section = screen.getByRole("region", { name: "Conexões favoritas" });
  expect(within(section).queryAllByRole("button")).toHaveLength(0);
  expect(within(section).getByText(/Nenhuma conexão favorita/)).toBeTruthy();
});

it("says when there is no connection to mark and shows a failed save as an alert", () => {
  const { unmount } = sidebar({ contexts: [], markError: "" });
  expect(screen.getByText("Nenhuma conexão carregada.")).toBeTruthy();
  unmount();
  sidebar({
    markError: "A marca vale nesta sessão, mas não foi possível salvá-la neste computador.",
  });
  expect(screen.getByRole("alert").textContent).toContain("não foi possível salvá-la");
});

it("speaks English in the whole marks section", () => {
  sidebar({ marks: { a: { color: "green", favorite: true } } }, "en");
  expect(screen.getByText("Colors and favorites")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Favorite connections" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Favorite: Dev" })).toBeTruthy();
  const select = screen.getByRole("combobox", { name: "Color of Dev" });
  expect([...select.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
    "No color",
    "Red",
    "Orange",
    "Yellow",
    "Green",
    "Teal",
    "Blue",
    "Purple",
    "Pink",
  ]);
});

// --- the hook ---------------------------------------------------------------------------------------------

it("shows a mark at once, sends it as a change and keeps only what the backend answers", async () => {
  const { result } = renderHook(() => usePreferences());
  await waitFor(() => expect(result.current.loaded).toBe(true));
  const k = key("one/config", "dev");
  await act(async () => {
    await result.current.setConnectionColor(k, "orange");
  });
  expect(lastUpdate()).toEqual({
    change: { kind: "connectionColor", key: k, color: "orange" },
  });
  expect(result.current.preferences.connections[k]).toEqual({ color: "orange", favorite: false });
  await act(async () => {
    await result.current.setConnectionFavorite(k, true);
  });
  expect(lastUpdate()).toEqual({
    change: { kind: "connectionFavorite", key: k, favorite: true },
  });
  expect(result.current.preferences.connections[k]).toEqual({ color: "orange", favorite: true });
  expect(backend.state.preferences.connections[k]).toEqual({ color: "orange", favorite: true });
});

it("forgets a connection left with neither colour nor star", async () => {
  const k = key("one/config", "dev");
  install({
    preferences: { ...DEFAULT_PREFERENCES, connections: { [k]: { color: "red", favorite: true } } },
  });
  const { result } = renderHook(() => usePreferences());
  await waitFor(() => expect(result.current.loaded).toBe(true));
  await act(async () => {
    await result.current.setConnectionColor(k, null);
  });
  expect(result.current.preferences.connections[k]).toEqual({ color: null, favorite: true });
  await act(async () => {
    await result.current.setConnectionFavorite(k, false);
  });
  expect(result.current.preferences.connections).toEqual({});
  expect(backend.state.preferences.connections).toEqual({});
});

it("shows the guess at once, then what the backend really has when it refuses the mark", async () => {
  const { result } = renderHook(() => usePreferences());
  await waitFor(() => expect(result.current.loaded).toBe(true));
  overrides.preferences_update = () => {
    throw "O limite de 200 conexões com cor ou favorito foi atingido.";
  };
  const k = key("one/config", "dev");
  let accepted = true;
  await act(async () => {
    accepted = await result.current.setConnectionFavorite(k, true);
  });
  expect(accepted).toBe(false);
  expect(result.current.saveError).toBe(
    "O limite de 200 conexões com cor ou favorito foi atingido.",
  );
  expect(result.current.preferences.connections).toEqual({});
});

it("restores the marks with 'connections' and with 'all', and with nothing else", async () => {
  const k = key("one/config", "dev");
  install({
    preferences: {
      ...DEFAULT_PREFERENCES,
      aliases: { [k]: "Nome" },
      connections: { [k]: { color: "red", favorite: true } },
    },
  });
  const { result } = renderHook(() => usePreferences());
  await waitFor(() => expect(result.current.loaded).toBe(true));
  await act(async () => {
    await result.current.reset("aliases");
  });
  expect(result.current.preferences.connections[k]).toBeTruthy();
  await act(async () => {
    await result.current.reset("connections");
  });
  expect(result.current.preferences.connections).toEqual({});
  await act(async () => {
    await result.current.setConnectionFavorite(k, true);
  });
  await act(async () => {
    await result.current.reset("all");
  });
  expect(result.current.preferences.connections).toEqual({});
});

// --- the preferences tab ------------------------------------------------------------------------------------

function Harness() {
  return <PreferencesTab prefs={usePreferences()} />;
}

it("lists the marks in Preferências with their names and takes each back", async () => {
  install({
    preferences: {
      ...DEFAULT_PREFERENCES,
      connections: marked(
        [B, { color: "red", favorite: true }],
        [A, { color: null, favorite: true }],
        [C, { color: "teal", favorite: false }],
      ),
    },
  });
  render(<Harness />);
  expect(await screen.findByText("Cores e favoritos de conexão (3)")).toBeTruthy();
  const item = screen.getByText("prod").closest("li")!;
  expect(item.textContent).toContain("Vermelho, Favorita");
  expect(item.textContent).toContain("two/config");
  fireEvent.click(within(item).getByRole("button", { name: "Remover a cor e o favorito de prod" }));
  await waitFor(() =>
    expect(backend.state.preferences.connections[key("two/config", "prod")]).toBeUndefined(),
  );
  // A mark with both goes away in two changes; one with a single part in one.
  expect(
    calls("preferences_update").map(
      (call) => (call[1] as { change: { kind: string } }).change.kind,
    ),
  ).toEqual(["connectionColor", "connectionFavorite"]);
  fireEvent.click(await screen.findByRole("button", { name: "Remover a cor e o favorito de dev" }));
  await waitFor(() => expect(calls("preferences_update")).toHaveLength(3));
  expect(await screen.findByText("Cores e favoritos de conexão (1)")).toBeTruthy();
});

it("says no connection is marked when none is", async () => {
  render(<Harness />);
  expect(await screen.findByText("Cores e favoritos de conexão (0)")).toBeTruthy();
  expect(screen.getByText(/Nenhuma conexão marcada/)).toBeTruthy();
});

// --- the whole screen ---------------------------------------------------------------------------------------------

it("marks a connection in the sidebar, saves it in the backend and lists it as a favourite", async () => {
  render(<App />);
  const marks = (await screen.findByText("Cores e favoritos")).closest("details")!;
  fireEvent.click(within(marks).getByRole("button", { name: "Favorita: dev" }));
  fireEvent.change(within(marks).getByRole("combobox", { name: "Cor de dev" }), {
    target: { value: "blue" },
  });
  await waitFor(() =>
    expect(backend.state.preferences.connections[key("one/config", "dev")]).toEqual({
      color: "blue",
      favorite: true,
    }),
  );
  const favorites = screen.getByRole("region", { name: "Conexões favoritas" });
  expect(within(favorites).getByRole("button", { name: /dev.*Azul, Favorita/ })).toBeTruthy();
});

it("brings the saved marks back on the next run, keyed by the context and not by the run's id", async () => {
  install({
    preferences: {
      ...DEFAULT_PREFERENCES,
      connections: marked([A, { color: "orange", favorite: true }]),
    },
  });
  render(<App />);
  const favorites = await screen.findByRole("region", { name: "Conexões favoritas" });
  expect(
    await within(favorites).findByRole("button", { name: /dev.*Laranja, Favorita/ }),
  ).toBeTruthy();
  const select = screen.getByRole("combobox", { name: "Cor de dev" }) as HTMLSelectElement;
  expect(select.value).toBe("orange");
});

it("shows the colour in the context column of the table", async () => {
  install({
    preferences: {
      ...DEFAULT_PREFERENCES,
      connections: marked([A, { color: "green", favorite: false }]),
    },
  });
  render(<App />);
  const favorites = await screen.findByRole("region", { name: "Conexões favoritas" });
  expect(within(favorites).queryAllByRole("button")).toHaveLength(0);
  const cell = await screen.findByRole("cell", { name: /Verde$/ });
  expect(cell.querySelector(".conn-swatch")?.getAttribute("data-color")).toBe("green");
});

it("a colour that is not in the palette never reaches the screen: the answer is refused", async () => {
  const bad = { color: "#ff0000", favorite: true } as unknown as ConnectionMark;
  install({
    preferences: { ...DEFAULT_PREFERENCES, connections: marked([A, bad]) },
  });
  const { result } = renderHook(() => usePreferences());
  // The answer breaks the contract, so the screen keeps the defaults and says it could not read.
  await waitFor(() => expect(result.current.loaded).toBe(true));
  expect(result.current.loadError).toMatch(/Não foi possível ler as preferências/);
  expect(result.current.preferences.connections).toEqual({});
});

it("every colour of the palette can be picked and is kept", async () => {
  render(<App />);
  const marks = (await screen.findByText("Cores e favoritos")).closest("details")!;
  for (const color of CONNECTION_COLORS as readonly ConnectionColor[]) {
    fireEvent.change(within(marks).getByRole("combobox", { name: "Cor de dev" }), {
      target: { value: color },
    });
    await waitFor(() =>
      expect(backend.state.preferences.connections[key("one/config", "dev")]?.color).toBe(color),
    );
  }
});
