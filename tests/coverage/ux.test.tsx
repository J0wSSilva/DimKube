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
import { beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import { AppearanceSection } from "../../src/components/AppearanceSection";
import { PreferencesTab } from "../../src/components/PreferencesTab";
import { I18nProvider, rich, useI18n } from "../../src/lib/i18n-context";
import { applyTheme, useResolvedTheme, useTheme } from "../../src/lib/theme";
import { DEFAULT_PREFERENCES } from "../../src/lib/preferences-contract";
import type { PreferencesApi } from "../../src/lib/use-preferences";
import type {
  ConnectionInfo,
  ListResourcesRequest,
  Preferences,
  PreferencesView,
} from "../../src/types";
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

let backend: ReturnType<typeof fakePreferences>;
let overrides: Record<string, (args: unknown) => unknown>;

function install(preferences: Partial<Preferences> = {}, extra: Partial<PreferencesView> = {}) {
  backend = fakePreferences({
    ...extra,
    // A copy: the fake changes its state in place and DEFAULT_PREFERENCES must stay what it is.
    preferences: structuredClone({ ...DEFAULT_PREFERENCES, ...preferences }),
  });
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

const calls = (command: string) => invoke.mock.calls.filter((call) => call[0] === command);
const last = <T,>(items: T[]) => items[items.length - 1];
const listCalls = () => calls("list_resources").length;
const keyDown = (init: KeyboardEventInit, target: Element | Window = window) =>
  fireEvent.keyDown(target, init);
const ctrl = (key: string, code: string, extra: KeyboardEventInit = {}) =>
  ({ key, code, ctrlKey: true, ...extra }) satisfies KeyboardEventInit;

async function open() {
  render(<App />);
  await screen.findByRole("cell", { name: "api" });
}

// matchMedia that the test can flip, like the operating system does.
function systemScheme(initiallyLight: boolean) {
  const listeners = new Set<() => void>();
  const state = { light: initiallyLight };
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query.includes("light") ? state.light : false;
    },
    media: query,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  return {
    set(light: boolean) {
      state.light = light;
      act(() => listeners.forEach((listener) => listener()));
    },
    listeners,
  };
}

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.themeChoice;
  document.documentElement.lang = "pt-BR";
  vi.unstubAllGlobals();
  install();
});

// --- language ------------------------------------------------------------------------------------

it("opens in Portuguese, and the page says so", async () => {
  await open();
  expect(document.documentElement.lang).toBe("pt-BR");
  expect(screen.getByRole("button", { name: "Importar kubeconfig" })).toBeTruthy();
  expect(screen.getByRole("tablist", { name: "Abas" })).toBeTruthy();
  expect(screen.getByText("1 de 1 conectados")).toBeTruthy();
});

it("shows the shell in English when that is the saved language, and says so to the page", async () => {
  install({ language: "en" });
  await open();
  await waitFor(() => expect(document.documentElement.lang).toBe("en"));
  expect(screen.getByRole("button", { name: "Import kubeconfig" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Reload sources" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Renew authentication" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "New resource" })).toBeTruthy();
  expect(screen.getByRole("tablist", { name: "Tabs" })).toBeTruthy();
  expect(screen.getByRole("complementary", { name: "Sidebar" })).toBeTruthy();
  expect(screen.getByText("1 of 1 connected")).toBeTruthy();
  expect(screen.getByText("Timeout 30 s per context")).toBeTruthy();
  expect(screen.getByText("writes only with confirmation")).toBeTruthy();
  expect(screen.getByRole("searchbox", { name: "Search by name" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Refresh/ })).toBeTruthy();
  expect(screen.getByText("Contexts")).toBeTruthy();
  expect(screen.getByRole("button", { name: /All contexts/ })).toBeTruthy();
  expect(screen.getByText("Network")).toBeTruthy();
  expect(screen.getByText("Storage")).toBeTruthy();
  expect(screen.getByRole("navigation", { name: "Kubernetes resources" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Skip to content" })).toBeTruthy();
  expect(screen.getByText("Favorite connections")).toBeTruthy();
  expect(screen.getByText(/No favorite connection/)).toBeTruthy();
  // A table is data from the cluster: its rows are not translated.
  expect(screen.getByRole("cell", { name: "api" })).toBeTruthy();
});

it("changes the language at once from Preferences, saves it, and changes it back", async () => {
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  expect(
    (screen.getByRole("radio", { name: "Português (Brasil)" }) as HTMLInputElement).checked,
  ).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "English" }));
  // Optimistic: the screen is already in English before the backend answers.
  await screen.findByRole("dialog", { name: "Preferences" });
  // `lang` is set by an effect after the paint, so it is awaited like the rest of the screen.
  await waitFor(() => expect(document.documentElement.lang).toBe("en"));
  expect(screen.getByRole("heading", { name: "Appearance" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Keyboard shortcuts (0 customized)" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Restore defaults" })).toBeTruthy();
  expect(last(calls("preferences_update"))).toEqual([
    "preferences_update",
    { change: { kind: "language", value: "en" } },
  ]);
  expect(backend.state.preferences.language).toBe("en");

  fireEvent.click(screen.getByRole("radio", { name: "Português (Brasil)" }));
  await screen.findByRole("dialog", { name: "Preferências" });
  await waitFor(() => expect(document.documentElement.lang).toBe("pt-BR"));
  expect(backend.state.preferences.language).toBe("pt-BR");
});

it("each language is named in itself, whichever language the screen is in", async () => {
  install({ language: "en" });
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Preferences" }));
  const portuguese = screen.getByRole("radio", { name: "Português (Brasil)" });
  expect(portuguese.closest("label")?.getAttribute("lang")).toBe("pt-BR");
  expect(
    screen.getByRole("radio", { name: "English" }).closest("label")?.getAttribute("lang"),
  ).toBe("en");
});

it("a language that cannot be saved still applies in this session and says it was not kept", async () => {
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  overrides.preferences_update = () => {
    throw "O disco está cheio.";
  };
  fireEvent.click(screen.getByRole("radio", { name: "English" }));
  expect(await screen.findByText("O disco está cheio.")).toBeTruthy();
  // The backend never took it: the screen shows what the backend really has.
  await waitFor(() =>
    expect(
      (screen.getByRole("radio", { name: "Português (Brasil)" }) as HTMLInputElement).checked,
    ).toBe(true),
  );
  await waitFor(() => expect(document.documentElement.lang).toBe("pt-BR"));
});

it("a failure with no text of its own is shown as a fixed sentence in the language in use", async () => {
  install({ language: "en" });
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Preferences" }));
  overrides.preferences_update = () => {
    throw new Error("boom");
  };
  fireEvent.click(screen.getByRole("radio", { name: "Light" }));
  expect(await screen.findByText("The preference could not be saved.")).toBeTruthy();
});

it("a read that fails leaves the defaults and a fixed sentence", async () => {
  overrides.preferences_get = () => {
    throw new Error("unreadable");
  };
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  expect(
    await screen.findByText("Não foi possível ler as preferências: valem os padrões nesta sessão."),
  ).toBeTruthy();
  expect(
    (screen.getByRole("radio", { name: "Português (Brasil)" }) as HTMLInputElement).checked,
  ).toBe(true);
});

it("the status bar and ages follow the language", async () => {
  install({ language: "en" });
  await open();
  expect(await screen.findByText(/^Queried /)).toBeTruthy();
  expect(screen.getByText(/^Queried .* ago$/)).toBeTruthy();
  // The age column of the table follows the language too.
  expect(screen.getAllByText(/^\d+ s ago$/).some((element) => element.tagName === "TD")).toBe(true);
});

it("the English Preferences tab speaks English all the way down, with nothing left unfilled", async () => {
  const key = JSON.stringify(["synthetic/config", "dev"]);
  install(
    {
      language: "en",
      aliases: { [key]: "Production" },
      columns: { pods: ["restarts", "age"], custom: ["detail"] },
      shortcuts: { refresh: "Ctrl+K", "open-logs": "Ctrl+L", "close-tab": "Ctrl+J" },
    },
    { migratedFrom: 0, dropped: 2, backup: "preferences.json.corrupt", schemaVersion: 1 },
  );
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Preferences" }));
  const tab = screen.getByRole("region", { name: "Preferences" });
  const text = tab.textContent ?? "";
  expect(text).toContain("Environment aliases (1)");
  expect(text).toContain("Pods hides Restarts, Created");
  expect(text).toContain("Custom resource instances hides Detail");
  expect(text).toContain("2 entries of the file were ignored");
  expect(text).toContain("preferences.json.corrupt");
  expect(text).toContain("The file was version 0 and was updated to schema 1");
  expect(text).toContain("Keyboard shortcuts (3 customized)");
  expect(text).toContain("The saved shortcut Ctrl+K for “Refresh the list” is not used");
  expect(text).toContain("1 saved shortcut belongs to an action this version does not know");
  // No Portuguese of the app's own is left on this screen, and no {placeholder} was left unfilled.
  expect(text).not.toMatch(/\{[a-zA-Z]+\}/);
  expect(text).not.toMatch(/Aliases de ambiente|Restaurar|Atalhos|Aparência|Nenhum|Mostrar todas/);
  expect(within(tab).getByRole("button", { name: "Remove the alias Production" })).toBeTruthy();
  expect(within(tab).getByRole("button", { name: "Show all columns of Pods" })).toBeTruthy();
});

it("the Portuguese Preferences tab has no unfilled placeholder either", async () => {
  const key = JSON.stringify(["synthetic/config", "dev"]);
  install(
    {
      aliases: { [key]: "Produção" },
      columns: { pods: ["restarts"] },
      shortcuts: { refresh: "Ctrl+K", "open-logs": "Ctrl+L" },
    },
    { migratedFrom: 0, dropped: 1, backup: "preferences.json.newer" },
  );
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  const text = screen.getByRole("region", { name: "Preferências" }).textContent ?? "";
  expect(text).not.toMatch(/\{[a-zA-Z]+\}/);
  expect(text).toContain("1 entrada do arquivo foi ignorada");
  expect(text).toContain("O atalho guardado Ctrl+K de “Atualizar a lista” não é usado");
});

it("rich puts elements in the slots of a sentence and leaves other braces alone", () => {
  function Probe() {
    const { language } = useI18n();
    return (
      <p>
        {rich("A {one} and {two} {three}", { one: <b>1</b>, two: <i>2</i> })}
        {language}
      </p>
    );
  }
  const { container } = render(
    <I18nProvider language="en">
      <Probe />
    </I18nProvider>,
  );
  expect(container.querySelector("b")?.textContent).toBe("1");
  expect(container.querySelector("i")?.textContent).toBe("2");
  expect(container.textContent).toBe("A 1 and 2 {three}en");
});

// --- theme ---------------------------------------------------------------------------------------

it("applies the chosen theme to the page, saves it, and follows the system only for 'system'", async () => {
  const system = systemScheme(true);
  await open();
  const root = document.documentElement;
  // Nothing saved yet: dark is the default, whatever the OS asks for (here it asks for light).
  await waitFor(() => expect(root.dataset.theme).toBe("dark"));
  expect(root.dataset.themeChoice).toBe("dark");

  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  fireEvent.click(screen.getByRole("radio", { name: "Seguir o sistema" }));
  // "system" and the OS is light: light, and it follows the OS from then on.
  await waitFor(() => expect(root.dataset.theme).toBe("light"));
  expect(root.dataset.themeChoice).toBe("system");
  system.set(false);
  expect(root.dataset.theme).toBe("dark");
  system.set(true);
  expect(root.dataset.theme).toBe("light");

  fireEvent.click(screen.getByRole("radio", { name: "Escuro" }));
  await waitFor(() => expect(root.dataset.theme).toBe("dark"));
  expect(root.dataset.themeChoice).toBe("dark");
  expect(last(calls("preferences_update"))).toEqual([
    "preferences_update",
    { change: { kind: "theme", value: "dark" } },
  ]);
  // A fixed choice ignores the system.
  system.set(false);
  system.set(true);
  expect(root.dataset.theme).toBe("dark");

  fireEvent.click(screen.getByRole("radio", { name: "Claro" }));
  await waitFor(() => expect(root.dataset.theme).toBe("light"));
  system.set(false);
  expect(root.dataset.theme).toBe("light");

  fireEvent.click(screen.getByRole("radio", { name: "Seguir o sistema" }));
  await waitFor(() => expect(root.dataset.themeChoice).toBe("system"));
  expect(root.dataset.theme).toBe("dark");
  expect(backend.state.preferences.theme).toBe("system");
});

it("says which theme is in use, in words, for each choice", async () => {
  const system = systemScheme(true);
  const prefs = (theme: Preferences["theme"]) =>
    ({
      preferences: { ...DEFAULT_PREFERENCES, theme },
      setLanguage: vi.fn(),
      setTheme: vi.fn(),
    }) as unknown as PreferencesApi;
  const view = render(<AppearanceSection prefs={prefs("system")} />);
  expect(screen.getByText(/Em uso agora: tema claro, porque o sistema está no claro/)).toBeTruthy();
  system.set(false);
  expect(screen.getByText(/tema escuro, porque o sistema está no escuro/)).toBeTruthy();
  view.rerender(<AppearanceSection prefs={prefs("light")} />);
  expect(screen.getByText(/Em uso agora: tema claro\./)).toBeTruthy();
  view.rerender(<AppearanceSection prefs={prefs("dark")} />);
  expect(screen.getByText(/Em uso agora: tema escuro\./)).toBeTruthy();
  expect(screen.getByText(/terminais continuam com fundo escuro/)).toBeTruthy();
});

it("Castanho and Alto contraste are chosen like the others, painted whatever the system says, and saved", async () => {
  const system = systemScheme(true);
  await open();
  const root = document.documentElement;
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  for (const [name, id] of [
    ["Castanho", "brown"],
    ["Alto contraste", "contrast"],
  ] as const) {
    fireEvent.click(screen.getByRole("radio", { name }));
    await waitFor(() => expect(root.dataset.theme).toBe(id));
    expect(root.dataset.themeChoice).toBe(id);
    expect(last(calls("preferences_update"))).toEqual([
      "preferences_update",
      { change: { kind: "theme", value: id } },
    ]);
    // A fixed choice ignores the system, both ways.
    system.set(false);
    system.set(true);
    expect(root.dataset.theme).toBe(id);
    expect(backend.state.preferences.theme).toBe(id);
  }
  // Back to a theme of the first set repaints the page.
  fireEvent.click(screen.getByRole("radio", { name: "Escuro" }));
  await waitFor(() => expect(root.dataset.theme).toBe("dark"));
});

it("the five choices are radio buttons in a fixed order, one checked, each named in words", () => {
  const prefs = (theme: Preferences["theme"]) =>
    ({
      preferences: { ...DEFAULT_PREFERENCES, theme },
      setLanguage: vi.fn(),
      setTheme: vi.fn(),
    }) as unknown as PreferencesApi;
  const view = render(<AppearanceSection prefs={prefs("contrast")} />);
  const group = screen.getByRole("group", { name: "Tema" });
  const radios = within(group).getAllByRole("radio");
  expect(radios.map((radio) => (radio as HTMLInputElement).value)).toEqual([
    "system",
    "light",
    "dark",
    "brown",
    "contrast",
  ]);
  expect(radios.map((radio) => (radio as HTMLInputElement).name)).toEqual(Array(5).fill("theme"));
  expect(radios.filter((radio) => (radio as HTMLInputElement).checked)).toHaveLength(1);
  expect(radios[4]).toHaveProperty("checked", true);
  // The names are words; the samples are decoration for the eye and hidden from assistive technology.
  const samples = group.querySelectorAll("[data-theme-sample]");
  expect([...samples].map((sample) => sample.getAttribute("data-theme-sample"))).toEqual([
    "light",
    "dark",
    "brown",
    "contrast",
  ]);
  for (const sample of samples) expect(sample.getAttribute("aria-hidden")).toBe("true");
  expect(screen.getByText(/Em uso agora: tema de alto contraste./)).toBeTruthy();
  view.rerender(<AppearanceSection prefs={prefs("brown")} />);
  expect(screen.getByText(/Em uso agora: tema castanho./)).toBeTruthy();
  expect(screen.getByText(/terminais continuam com fundo escuro em todos os temas/)).toBeTruthy();
  expect(screen.getByText(/Alto contraste usa preto e branco/)).toBeTruthy();
});

it("a click on a new choice asks for exactly that theme, one at a time", () => {
  const setTheme = vi.fn();
  const prefs = {
    preferences: { ...DEFAULT_PREFERENCES, theme: "dark" },
    setLanguage: vi.fn(),
    setTheme,
  } as unknown as PreferencesApi;
  render(<AppearanceSection prefs={prefs} />);
  // Arrow keys between the radios are the browser's own (checked in the E2E); here, the group is one:
  // the same name, so Tab stops once and the arrows move inside it.
  const group = screen.getByRole("group", { name: "Tema" });
  const names = new Set(
    within(group)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("name")),
  );
  expect([...names]).toEqual(["theme"]);
  fireEvent.click(screen.getByRole("radio", { name: "Castanho" }));
  expect(setTheme).toHaveBeenCalledTimes(1);
  expect(setTheme).toHaveBeenCalledWith("brown");
  fireEvent.click(screen.getByRole("radio", { name: "Alto contraste" }));
  expect(setTheme).toHaveBeenCalledTimes(2);
  expect(setTheme).toHaveBeenLastCalledWith("contrast");
});

it("the theme hooks tolerate a page without matchMedia and stop listening when unmounted", () => {
  vi.stubGlobal("matchMedia", undefined);
  expect(applyTheme("system")).toBe("dark");
  expect(applyTheme("light")).toBe("light");
  expect(applyTheme("brown")).toBe("brown");
  expect(applyTheme("contrast")).toBe("contrast");
  expect(renderHook(() => useResolvedTheme("system")).result.current).toBe("dark");
  vi.unstubAllGlobals();

  const system = systemScheme(true);
  const hook = renderHook(() => useTheme("system"));
  expect(hook.result.current).toBe("light");
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(system.listeners.size).toBe(1);
  hook.unmount();
  expect(system.listeners.size).toBe(0);
});

// --- shortcuts -----------------------------------------------------------------------------------

it("F5 refreshes the list, from a field too, and never reloads the page", async () => {
  await open();
  const before = listCalls();
  const event = new KeyboardEvent("keydown", {
    key: "F5",
    code: "F5",
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    window.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
  await waitFor(() => expect(listCalls()).toBe(before + 1));
  // A refresh is ignored while a query runs: wait for this one to end.
  await waitFor(() =>
    expect((screen.getByRole("button", { name: /^Atualizar/ }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  const search = screen.getByRole("searchbox", { name: "Buscar por nome" });
  search.focus();
  keyDown({ key: "F5", code: "F5" }, search);
  await waitFor(() => expect(listCalls()).toBe(before + 2));
});

it("a refresh moved to another key leaves F5 doing nothing, and still not reloading", async () => {
  install({ shortcuts: { refresh: "Ctrl+J" } });
  await open();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /^Atualizar/ }).textContent).toContain("Ctrl+J"),
  );
  const before = listCalls();
  const f5 = new KeyboardEvent("keydown", {
    key: "F5",
    code: "F5",
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    window.dispatchEvent(f5);
  });
  expect(f5.defaultPrevented).toBe(true);
  expect(listCalls()).toBe(before);
  keyDown(ctrl("j", "KeyJ"));
  await waitFor(() => expect(listCalls()).toBe(before + 1));
});

it("Ctrl+K goes to the search field, also from another tab and from a field", async () => {
  await open();
  const search = screen.getByRole("searchbox", { name: "Buscar por nome" });
  keyDown(ctrl("k", "KeyK"));
  expect(document.activeElement).toBe(search);
  // From another tab: the list comes back and the field has the focus.
  fireEvent.click(screen.getByRole("button", { name: "Novo recurso" }));
  expect(screen.getByRole("tab", { name: "Novo recurso" }).getAttribute("aria-selected")).toBe(
    "true",
  );
  keyDown(ctrl("k", "KeyK"));
  await waitFor(() => expect(document.activeElement).toBe(search));
  expect(screen.getByRole("tab", { name: /Pods/ }).getAttribute("aria-selected")).toBe("true");
});

it("Ctrl+, opens Preferences once, Esc closes them, Alt+W never closes the list", async () => {
  await open();
  keyDown(ctrl(",", "Comma"));
  keyDown(ctrl(",", "Comma"));
  expect(screen.getAllByRole("dialog", { name: "Preferências" })).toHaveLength(1);
  // Behind a modal dialog no shortcut acts on the screen: Alt+W closes nothing.
  keyDown({ key: "w", code: "KeyW", altKey: true });
  expect(screen.getByRole("dialog", { name: "Preferências" })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape", code: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("tab", { name: /Pods/ }).getAttribute("aria-selected")).toBe("true");
  keyDown({ key: "w", code: "KeyW", altKey: true });
  expect(screen.getByRole("tab", { name: /Pods/ })).toBeTruthy();
});

it("Ctrl+PageDown and Ctrl+PageUp walk the tabs in a circle and put the focus on the tab", async () => {
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Novo recurso" }));
  fireEvent.click(screen.getByRole("button", { name: "Diagnóstico" }));
  const names = () => screen.getAllByRole("tab").map((tab) => tab.textContent);
  expect(names()).toEqual([expect.stringMatching(/Pods/), "Novo recurso", "Diagnóstico"]);
  const selected = () =>
    screen.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true")
      ?.textContent;
  expect(selected()).toBe("Diagnóstico");
  keyDown(ctrl("PageDown", "PageDown"));
  await waitFor(() => expect(selected()).toMatch(/Pods/));
  expect(document.activeElement?.textContent).toMatch(/Pods/);
  keyDown(ctrl("PageDown", "PageDown"));
  await waitFor(() => expect(selected()).toBe("Novo recurso"));
  keyDown(ctrl("PageUp", "PageUp"));
  await waitFor(() => expect(selected()).toMatch(/Pods/));
  keyDown(ctrl("PageUp", "PageUp"));
  await waitFor(() => expect(selected()).toBe("Diagnóstico"));
  expect(document.activeElement?.textContent).toBe("Diagnóstico");
});

it("Alt+Shift+1 and Alt+Shift+2 move between the sidebar and the content", async () => {
  await open();
  keyDown({ key: "!", code: "Digit1", altKey: true, shiftKey: true });
  expect(document.getElementById("sidebar")?.contains(document.activeElement)).toBe(true);
  keyDown({ key: "@", code: "Digit2", altKey: true, shiftKey: true });
  expect(document.activeElement?.getAttribute("role")).toBe("tab");
  expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
});

it("the skip links do the same for a person who reaches them first", async () => {
  await open();
  const links = screen.getByRole("navigation", { name: "Atalhos de navegação" });
  fireEvent.click(within(links).getByRole("button", { name: "Ir para a barra lateral" }));
  expect(document.getElementById("sidebar")?.contains(document.activeElement)).toBe(true);
  fireEvent.click(within(links).getByRole("button", { name: "Ir para o conteúdo" }));
  expect(document.activeElement?.getAttribute("role")).toBe("tab");
  // They come before everything else in the page.
  expect(
    links.compareDocumentPosition(document.getElementById("sidebar")!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("a key typed into a field is the field's; a combination with Ctrl still is the app's", async () => {
  install({ shortcuts: { refresh: "Ctrl+J" } });
  await open();
  const search = screen.getByRole("searchbox", { name: "Buscar por nome" });
  search.focus();
  // Plain letters never run an action, so typing is never taken away.
  for (const key of ["k", "j", "w", ","]) {
    const event = new KeyboardEvent("keydown", {
      key,
      code: `Key${key.toUpperCase()}`,
      bubbles: true,
      cancelable: true,
    });
    search.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  // The key only refreshes once the saved shortcut is in force and no query is running.
  await waitFor(() => {
    const refresh = screen.getByRole("button", { name: /^Atualizar/ }) as HTMLButtonElement;
    expect(refresh.textContent).toContain("Ctrl+J");
    expect(refresh.disabled).toBe(false);
  });
  const before = listCalls();
  keyDown(ctrl("j", "KeyJ"), search);
  await waitFor(() => expect(listCalls()).toBe(before + 1));
});

it("inside a terminal only the keys that lead out of it are the app's", async () => {
  await open();
  const xterm = document.createElement("div");
  xterm.className = "xterm";
  const helper = document.createElement("textarea");
  xterm.appendChild(helper);
  document.body.appendChild(xterm);
  helper.focus();

  const search = screen.getByRole("searchbox", { name: "Buscar por nome" });
  const tryKey = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    helper.dispatchEvent(event);
    return event.defaultPrevented;
  };
  // Ctrl+K, Alt+W, Ctrl+, and F5 belong to the program running in the terminal ...
  expect(tryKey(ctrl("k", "KeyK"))).toBe(false);
  expect(document.activeElement).not.toBe(search);
  expect(tryKey({ key: "w", code: "KeyW", altKey: true })).toBe(false);
  expect(tryKey(ctrl(",", "Comma"))).toBe(false);
  expect(screen.queryByRole("tab", { name: "Preferências" })).toBeNull();
  // ... except that F5 never reloads the page, whoever has the focus.
  expect(tryKey({ key: "F5", code: "F5" })).toBe(true);
  // The way out is open: the sidebar, the content and the tabs.
  expect(tryKey({ key: "!", code: "Digit1", altKey: true, shiftKey: true })).toBe(true);
  expect(document.getElementById("sidebar")?.contains(document.activeElement)).toBe(true);
  xterm.remove();
});

it("an unfinished composition (an input method at work) is never a shortcut", async () => {
  await open();
  const before = listCalls();
  keyDown({ key: "F5", code: "F5", isComposing: true });
  expect(listCalls()).toBe(before);
});

it("a combination with an unknown or conflicting stored entry still works with the defaults", async () => {
  install({ shortcuts: { "next-tab": "Ctrl+K", "open-logs": "Ctrl+L" } });
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Novo recurso" }));
  // Ctrl+K is still the search (the stored entry lost), Ctrl+PageDown is still the next tab.
  keyDown(ctrl("k", "KeyK"));
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: /Pods/ }).getAttribute("aria-selected")).toBe("true"),
  );
  keyDown(ctrl("PageDown", "PageDown"));
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: "Novo recurso" }).getAttribute("aria-selected")).toBe(
      "true",
    ),
  );
});

// --- editing a shortcut --------------------------------------------------------------------------

async function openShortcuts() {
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
}
const changeButton = (action: string) =>
  screen.getByRole("button", { name: `Alterar o atalho de ${action}` });
const capture = () => document.activeElement as HTMLButtonElement;
const shortcutRow = (action: string) =>
  screen.getByRole("rowheader", { name: action }).closest("tr")!;
const saved = () =>
  calls("preferences_update").filter(
    (call) => (call[1] as { change: { kind: string } }).change.kind === "shortcut",
  );

it("lists every action with its keys, marked as default, and says how to change them", async () => {
  await openShortcuts();
  const rows = screen.getAllByRole("row").slice(1);
  // The palette, the help and the first key of "G then a key" joined the first nine shortcuts.
  expect(rows).toHaveLength(12);
  expect(within(shortcutRow("Abrir a paleta de comandos")).getByText("Ctrl+Shift+P")).toBeTruthy();
  expect(within(shortcutRow("Abrir a ajuda de atalhos")).getByText("F1")).toBeTruthy();
  expect(within(shortcutRow("Começar “G depois uma tecla”")).getByText("G")).toBeTruthy();
  expect(
    within(shortcutRow("Ir para o trilho de contextos")).getByText("Alt+Shift+3"),
  ).toBeTruthy();
  expect(within(shortcutRow("Atualizar a lista")).getByText("F5")).toBeTruthy();
  expect(within(shortcutRow("Atualizar a lista")).getByText("padrão")).toBeTruthy();
  expect(within(shortcutRow("Próxima aba")).getByText("Ctrl+PageDown")).toBeTruthy();
  expect(screen.getByText(/Dentro de um terminal as teclas vão para o programa/)).toBeTruthy();
  // How to paste and how to type ^V are told where the terminal keys are told.
  expect(
    screen.getByText(/Ctrl\+V, Ctrl\+Shift\+V e Shift\+Insert colam\. Ctrl\+Q digita \^V/),
  ).toBeTruthy();
  expect(screen.getByText(/Ctrl\+Shift\+Q digita \^Q/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Restaurar todos os atalhos" })).toBeNull();
});

it("changes a shortcut with the keyboard alone, saves it and puts the focus back", async () => {
  await openShortcuts();
  const opener = changeButton("Atualizar a lista");
  opener.focus();
  fireEvent.click(opener);
  await waitFor(() => expect(capture().className).toContain("shortcuts__capture"));
  expect(
    screen.getByText("Pressione a nova combinação para “Atualizar a lista”. Esc cancela."),
  ).toBeTruthy();
  keyDown(ctrl("j", "KeyJ"), capture());
  await waitFor(() =>
    expect(screen.getByText("O atalho de “Atualizar a lista” agora é Ctrl+J.")).toBeTruthy(),
  );
  expect(last(saved())).toEqual([
    "preferences_update",
    { change: { kind: "shortcut", action: "refresh", combo: "Ctrl+J" } },
  ]);
  expect(backend.state.preferences.shortcuts).toEqual({ refresh: "Ctrl+J" });
  expect(document.activeElement).toBe(changeButton("Atualizar a lista"));
  expect(within(shortcutRow("Atualizar a lista")).getByText("Ctrl+J")).toBeTruthy();
  expect(within(shortcutRow("Atualizar a lista")).getByText("personalizado")).toBeTruthy();
  expect(
    screen.getByRole("heading", { name: "Atalhos de teclado (1 personalizado)" }),
  ).toBeTruthy();
  // The new keys work at once and the old ones do not.
  const before = listCalls();
  keyDown({ key: "F5", code: "F5" });
  expect(listCalls()).toBe(before);
});

it("the combination being captured is taken, not run", async () => {
  await openShortcuts();
  // The tabs are behind the dialog, hidden from the tree.
  const selected = () =>
    screen
      .getAllByRole("tab", { hidden: true })
      .find((tab) => tab.getAttribute("aria-selected") === "true")?.textContent;
  expect(selected()).toMatch(/Pods/);
  fireEvent.click(changeButton("Atualizar a lista"));
  await waitFor(() => expect(capture().className).toContain("shortcuts__capture"));
  // Ctrl+PageDown is "Próxima aba": it is refused as a conflict, and it did not move to the next tab.
  keyDown(ctrl("PageDown", "PageDown"), capture());
  expect((await screen.findByRole("alert")).textContent).toContain(
    "já é o atalho de “Próxima aba”",
  );
  expect(selected()).toMatch(/Pods/);
  // A free combination that is also an action's key in another context (Alt+W closes the tab) is just saved.
  keyDown({ key: "w", code: "KeyW", altKey: true }, capture());
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain(
      "já é o atalho de “Fechar a aba atual”",
    ),
  );
  expect(screen.getByRole("dialog", { name: "Preferências" })).toBeTruthy();
  expect(saved()).toHaveLength(0);
});

it("refuses a combination another action uses, naming it, and keeps waiting for another", async () => {
  await openShortcuts();
  fireEvent.click(changeButton("Atualizar a lista"));
  await waitFor(() => expect(capture().className).toContain("shortcuts__capture"));
  keyDown(ctrl("k", "KeyK"), capture());
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Ctrl+K já é o atalho de “Buscar por nome”. Mude aquele primeiro.",
  );
  expect(saved()).toHaveLength(0);
  expect(capture().className).toContain("shortcuts__capture");
  // A good one afterwards is accepted and the alert goes away.
  keyDown(ctrl("j", "KeyJ"), capture());
  await waitFor(() => expect(backend.state.preferences.shortcuts).toEqual({ refresh: "Ctrl+J" }));
  await waitFor(() => expect(screen.queryByText(/já é o atalho de/)).toBeNull());
});

it("refuses reserved keys, bare keys and spellings it does not know, and ignores a lone modifier", async () => {
  await openShortcuts();
  fireEvent.click(changeButton("Buscar por nome"));
  await waitFor(() => expect(capture().className).toContain("shortcuts__capture"));
  const alert = () => screen.findByRole("alert");

  keyDown({ key: "Control", code: "ControlLeft", ctrlKey: true }, capture());
  keyDown({ key: "Shift", code: "ShiftLeft", shiftKey: true }, capture());
  expect(screen.queryByRole("alert")).toBeNull();

  keyDown(ctrl("c", "KeyC"), capture());
  expect((await alert()).textContent).toBe(
    "Ctrl+C já tem outro uso no sistema ou nos campos de texto.",
  );
  keyDown({ key: "k", code: "KeyK" }, capture());
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "K precisa de Ctrl, Alt ou Meta junto (só F1 a F9 valem sozinhas).",
    ),
  );
  keyDown({ key: "F12", code: "F12" }, capture());
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain("F12 já tem outro uso"),
  );
  keyDown({ key: "Enter", code: "Enter", ctrlKey: true }, capture());
  keyDown({ key: " ", code: "Space", ctrlKey: true }, capture());
  expect(saved()).toHaveLength(0);
  // F9 alone is a function key: allowed.
  keyDown({ key: "F9", code: "F9" }, capture());
  await waitFor(() =>
    expect(backend.state.preferences.shortcuts).toEqual({ "focus-search": "F9" }),
  );
});

it("Esc cancels without saving, a held key is read once, and moving away cancels too", async () => {
  await openShortcuts();
  fireEvent.click(changeButton("Atualizar a lista"));
  await waitFor(() => expect(capture().className).toContain("shortcuts__capture"));
  keyDown(ctrl("j", "KeyJ", { repeat: true }), capture());
  expect(saved()).toHaveLength(0);
  keyDown({ key: "Escape", code: "Escape" }, capture());
  await waitFor(() => expect(document.activeElement).toBe(changeButton("Atualizar a lista")));
  expect(saved()).toHaveLength(0);
  expect(screen.queryByText(/Pressione a nova combinação/)).toBeNull();

  // Leaving the field by Tab (the key is not swallowed) or by blur ends the capture.
  fireEvent.click(changeButton("Atualizar a lista"));
  await waitFor(() => expect(capture().className).toContain("shortcuts__capture"));
  const tab = new KeyboardEvent("keydown", {
    key: "Tab",
    code: "Tab",
    bubbles: true,
    cancelable: true,
  });
  capture().dispatchEvent(tab);
  expect(tab.defaultPrevented).toBe(false);
  fireEvent.blur(capture());
  await waitFor(() => expect(screen.queryByText(/Pressione a nova combinação/)).toBeNull());
  expect(saved()).toHaveLength(0);

  // Ctrl+Esc is a combination (refused as invalid), not a cancel.
  fireEvent.click(changeButton("Atualizar a lista"));
  await waitFor(() => expect(capture().className).toContain("shortcuts__capture"));
  keyDown({ key: "Escape", code: "Escape", ctrlKey: true }, capture());
  expect(screen.queryByText(/Pressione a nova combinação/)).toBeTruthy();
});

it("choosing the default again clears the entry instead of storing it, and Restaurar does the same", async () => {
  install({ shortcuts: { refresh: "Ctrl+J", "close-tab": "Ctrl+Alt+Q" } });
  await openShortcuts();
  expect(
    screen.getByRole("heading", { name: "Atalhos de teclado (2 personalizados)" }),
  ).toBeTruthy();
  fireEvent.click(changeButton("Atualizar a lista"));
  await waitFor(() => expect(capture().className).toContain("shortcuts__capture"));
  keyDown({ key: "F5", code: "F5" }, capture());
  await waitFor(() =>
    expect(backend.state.preferences.shortcuts).toEqual({ "close-tab": "Ctrl+Alt+Q" }),
  );
  expect(last(saved())).toEqual([
    "preferences_update",
    { change: { kind: "shortcut", action: "refresh", combo: null } },
  ]);
  expect(
    await screen.findByText("O atalho de “Atualizar a lista” voltou ao padrão (F5)."),
  ).toBeTruthy();

  fireEvent.click(
    screen.getByRole("button", { name: "Restaurar o atalho padrão de Fechar a aba atual" }),
  );
  await waitFor(() => expect(backend.state.preferences.shortcuts).toEqual({}));
  expect(
    await screen.findByText("O atalho de “Fechar a aba atual” voltou ao padrão (Alt+W)."),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Restaurar o atalho padrão/ })).toBeNull();
  // Capturing the combination it already has changes nothing.
  const sent = saved().length;
  fireEvent.click(changeButton("Atualizar a lista"));
  await waitFor(() => expect(capture().className).toContain("shortcuts__capture"));
  keyDown({ key: "F5", code: "F5" }, capture());
  await waitFor(() => expect(document.activeElement).toBe(changeButton("Atualizar a lista")));
  expect(saved()).toHaveLength(sent);
});

it("restores every shortcut at once, and only the shortcuts", async () => {
  install({
    shortcuts: { refresh: "Ctrl+J" },
    theme: "dark",
    aliases: { [JSON.stringify(["a", "b"])]: "X" },
  });
  await openShortcuts();
  fireEvent.click(screen.getByRole("button", { name: "Restaurar todos os atalhos" }));
  await waitFor(() => expect(backend.state.preferences.shortcuts).toEqual({}));
  expect(backend.state.preferences.theme).toBe("dark");
  expect(Object.keys(backend.state.preferences.aliases)).toHaveLength(1);
  expect(last(calls("preferences_update"))).toEqual([
    "preferences_update",
    { change: { kind: "reset", scope: "shortcuts" } },
  ]);
});

it("a shortcut that cannot be saved says so and shows what is really kept", async () => {
  await openShortcuts();
  overrides.preferences_update = () => {
    throw new Error("disk");
  };
  fireEvent.click(changeButton("Atualizar a lista"));
  await waitFor(() => expect(capture().className).toContain("shortcuts__capture"));
  keyDown(ctrl("j", "KeyJ"), capture());
  expect((await screen.findAllByText("Não foi possível salvar o atalho.")).length).toBeGreaterThan(
    0,
  );
  expect(within(shortcutRow("Atualizar a lista")).getByText("F5")).toBeTruthy();
});

it("shows stored shortcuts that are not used, with the reason, and keeps them in the file", async () => {
  install({
    shortcuts: {
      refresh: "Ctrl+K",
      "close-tab": "ctrl+w",
      "next-tab": "Ctrl+C",
      "open-logs": "Ctrl+L",
      "x-y": "F9",
    },
  });
  await openShortcuts();
  expect(
    screen.getByText(
      "O atalho guardado Ctrl+K de “Atualizar a lista” não é usado (Ctrl+K já é o atalho de “Buscar por nome”. Mude aquele primeiro.); vale o padrão F5.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByText(
      /O atalho guardado ctrl\+w de “Fechar a aba atual” não é usado \(Combinação não reconhecida: ctrl\+w\.\); vale o padrão Alt\+W\./,
    ),
  ).toBeTruthy();
  expect(screen.getByText(/O atalho guardado Ctrl\+C de “Próxima aba” não é usado/)).toBeTruthy();
  expect(
    screen.getByText(
      "2 atalhos guardados são de ações que esta versão não conhece: ficam no arquivo e não são usados.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByRole("heading", { name: "Atalhos de teclado (5 personalizados)" }),
  ).toBeTruthy();
  // Nothing was rewritten just because it could not be used.
  expect(saved()).toHaveLength(0);
  expect(Object.keys(backend.state.preferences.shortcuts)).toHaveLength(5);
});

it("PreferencesTab works with the shortcuts of any state the backend can hold", () => {
  const prefs = {
    view: {
      preferences: DEFAULT_PREFERENCES,
      schemaVersion: 1,
      migratedFrom: null,
      dropped: 0,
      problem: null,
      backup: null,
    },
    preferences: DEFAULT_PREFERENCES,
    loadError: null,
    saveError: null,
    setShortcut: vi.fn(async () => true),
    setLanguage: vi.fn(),
    setTheme: vi.fn(),
    reset: vi.fn(),
  } as unknown as PreferencesApi;
  render(<PreferencesTab prefs={prefs} />);
  expect(screen.getAllByRole("button", { name: /^Alterar o atalho de / })).toHaveLength(12);
});

// --- the workspace panel in the language in use --------------------------------------------------

it("an import that changes the language says it was applied in the new language", async () => {
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  backend.workspace.file = { language: "en" };
  fireEvent.click(screen.getByRole("button", { name: "Importar workspace…" }));
  const preview = await screen.findByRole("region", { name: "Pré-visualização da importação" });
  fireEvent.click(within(preview).getByRole("button", { name: "Aplicar importação" }));
  // The sentence is made when it is shown: it is not the Portuguese one kept from before the switch.
  expect(await screen.findByText("Workspace imported: 1 change applied.")).toBeTruthy();
  expect(screen.queryByText(/Workspace importado/)).toBeNull();
  await waitFor(() => expect(document.documentElement.lang).toBe("en"));
});

it("the workspace panel previews and fails in English, with the backend's own sentences kept as they are", async () => {
  install({ language: "en", theme: "system" });
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Preferences" }));
  const tab = screen.getByRole("region", { name: "Preferences" });
  backend.workspace.file = {
    name: "Team",
    theme: "dark",
    columns: { pods: ["restarts"] },
    ignored: ["1 × alias fora das regras"],
  };
  fireEvent.click(within(tab).getByRole("button", { name: "Import workspace…" }));
  const preview = await within(tab).findByRole("region", { name: "Import preview" });
  const text = preview.textContent ?? "";
  expect(text).toContain("File ");
  expect(text).toContain("workspace Team");
  expect(text).toContain("format version 2");
  expect(text).toContain("Nothing has been applied yet.");
  expect(text).toContain("Theme: Follow the system → Dark");
  expect(text).toContain("Pods: Restarts");
  expect(text).toContain("1 new");
  expect(text).toContain("2 changes will be applied.");
  expect(text).toContain("1 entry will be ignored because it breaks the rules:");
  // What the backend said is shown as it came.
  expect(text).toContain("1 × alias fora das regras");
  expect(text).not.toMatch(/\{[a-zA-Z]+\}/);

  // A failure with no sentence of its own is the fixed one, in English; the backend's is kept.
  // One operation at a time: wait for each to end before starting the next.
  const click = async (name: string) => {
    await waitFor(() =>
      expect((within(tab).getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(within(tab).getByRole("button", { name }));
  };
  fireEvent.click(within(preview).getByRole("button", { name: "Cancel" }));
  overrides.workspace_import_preview = () => {
    throw new Error("boom");
  };
  await click("Import workspace…");
  expect(
    await within(tab).findByText("The workspace operation could not be completed."),
  ).toBeTruthy();
  overrides.workspace_import_preview = () => {
    throw "O arquivo é grande demais.";
  };
  await click("Import workspace…");
  expect(await within(tab).findByText("O arquivo é grande demais.")).toBeTruthy();
  overrides.workspace_export = () => {
    throw new Error("boom");
  };
  await click("Export workspace…");
  expect(
    await within(tab).findAllByText("The workspace operation could not be completed."),
  ).toHaveLength(1);
  overrides.workspace_export = () => "team.json";
  await click("Export workspace…");
  expect(await within(tab).findByText("team.json")).toBeTruthy();
  expect(tab.textContent).toContain("Workspace saved as team.json.");
});

// --- The toolbar, the compact sidebar, the table and the Preferences sections -----------

it("one toolbar holds the controls of the list; the server query and the filters sit behind 'Filtros'", async () => {
  await open();
  const toolbar = screen.getByRole("group", { name: "Ferramentas da lista" });
  for (const name of ["Buscar por nome", "Atualização contínua"])
    expect(
      within(toolbar).getByRole(name === "Buscar por nome" ? "searchbox" : "checkbox", { name }),
    ).toBeTruthy();
  expect(within(toolbar).getByRole("button", { name: /^Atualizar/ })).toBeTruthy();
  expect(within(toolbar).getByRole("heading", { name: /Pods/ })).toBeTruthy();
  // Closed by default: nothing of the query or of the loaded-row filters is on the page.
  const filters = within(toolbar).getByRole("button", { name: "Filtros" });
  expect(filters.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("textbox", { name: "Nome exato no servidor" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Filtrar status" })).toBeNull();

  fireEvent.click(filters);
  expect(filters.getAttribute("aria-expanded")).toBe("true");
  expect(filters.getAttribute("aria-controls")).toBe("list-filters");
  expect(document.getElementById("list-filters")).toBeTruthy();
  expect(screen.getByRole("form", { name: "Consulta no servidor" })).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Filtrar status" })).toBeTruthy();
  expect(filters.textContent).toBe("Filtros");

  // A filter that is in force is counted on the button, so it is not forgotten behind it.
  fireEvent.change(screen.getByRole("combobox", { name: "Filtrar status" }), {
    target: { value: "Running" },
  });
  expect(filters.textContent).toBe("Filtros1");
  fireEvent.change(screen.getByRole("textbox", { name: "Nome exato no servidor" }), {
    target: { value: "api" },
  });
  fireEvent.submit(screen.getByRole("form", { name: "Consulta no servidor" }));
  await waitFor(() => expect(filters.textContent).toBe("Filtros2"));
  fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
  expect(filters.textContent).toBe("Filtros1");

  fireEvent.click(filters);
  expect(document.getElementById("list-filters")).toBeNull();
});

it("the table reads compactly: the name is a link colour, the state is coloured text with its word", async () => {
  await open();
  const name = screen.getByRole("cell", { name: "api" });
  expect(name.className).toContain("resource-table__link");
  const state = screen.getByText("Running");
  expect(state.className).toContain("pill--ok");
  expect(state.textContent).toBe("Running");
});

it("the sidebar keeps import, reload and renew in one menu, and the tools in a footer that is always there", async () => {
  await open();
  const sidebar = screen.getByRole("complementary", { name: "Barra lateral" });
  const actions = sidebar.querySelector("details.context-actions") as HTMLDetailsElement;
  expect(actions.open).toBe(false);
  expect(within(actions).getByText("Ações dos contextos")).toBeTruthy();
  expect(
    within(actions)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Importar kubeconfig", "Recarregar fontes", "Renovar autenticação"]);
  const tools = within(sidebar).getByRole("navigation", { name: "Ferramentas" });
  expect(
    within(tools)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual([
    "Saúde",
    "Console kubectl",
    "Terminal",
    "Port-forwards",
    "Novo recurso",
    "Preferências",
    "Diagnóstico",
  ]);
  // The namespace stays where it can be changed from any tab, the sidebar.
  expect(within(sidebar).getByRole("heading", { name: "Namespace" })).toBeTruthy();
});

it("the resource menu filters by name, hides the groups left empty and gives every button back when cleared", async () => {
  await open();
  const navigation = screen.getByRole("navigation", { name: "Recursos Kubernetes" });
  const field = screen.getByRole("searchbox", { name: "Filtrar recursos" });
  fireEvent.change(field, { target: { value: "  CLASS " } });
  expect(
    within(navigation)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([
    "PriorityClasses",
    "RuntimeClasses",
    "IngressClasses",
    "StorageClasses",
    "VolumeAttributesClasses",
  ]);
  expect(within(navigation).queryByRole("group", { name: "Workloads" })).toBeNull();
  fireEvent.change(field, { target: { value: "zzz" } });
  expect(within(navigation).queryAllByRole("button")).toHaveLength(0);
  expect(screen.getByText("Nenhum recurso corresponde ao filtro.")).toBeTruthy();
  fireEvent.change(field, { target: { value: "" } });
  expect(within(navigation).getAllByRole("button")).toHaveLength(44);
});

it("Preferences lists its sections at the left and each one brings its section into view", async () => {
  const scrolled: string[] = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.getAttribute("data-prefs-section") ?? "");
  };
  try {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
    const nav = screen.getByRole("navigation", { name: "Seções das Preferências" });
    const buttons = within(nav).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Aparência",
      "Aliases",
      "Conexões",
      "Colunas das tabelas",
      "Atalhos",
      "Sessão",
      "Espaço de trabalho",
      "Restaurar",
    ]);
    expect(buttons[0].getAttribute("aria-current")).toBe("true");
    fireEvent.click(within(nav).getByRole("button", { name: "Atalhos" }));
    expect(scrolled).toEqual(["shortcuts"]);
    expect(within(nav).getByRole("button", { name: "Atalhos" }).getAttribute("aria-current")).toBe(
      "true",
    );
    expect(buttons[0].getAttribute("aria-current")).toBeNull();
    // Every section is still on the page: the list only moves to it.
    expect(screen.getByRole("heading", { name: /Atalhos de teclado/ })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Preferências" })).toBeTruthy();
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

it("without the session memory the Preferences list has no 'Sessão' entry", () => {
  const prefs = {
    view: {
      preferences: DEFAULT_PREFERENCES,
      schemaVersion: 1,
      migratedFrom: null,
      dropped: 0,
      problem: null,
      backup: null,
    },
    preferences: DEFAULT_PREFERENCES,
    loadError: null,
    saveError: null,
    setLanguage: vi.fn(),
    setTheme: vi.fn(),
    reset: vi.fn(),
  } as unknown as PreferencesApi;
  render(<PreferencesTab prefs={prefs} />);
  const nav = screen.getByRole("navigation", { name: "Seções das Preferências" });
  expect(within(nav).queryByRole("button", { name: "Sessão" })).toBeNull();
  expect(within(nav).getAllByRole("button")).toHaveLength(7);
});
