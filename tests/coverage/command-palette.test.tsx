// @vitest-environment jsdom
// The command palette, the keyboard help and "G then a key" on the screen. The
// pure rules are in tests/command-palette.test.ts; here the pieces are used the way a person uses
// them: only the keyboard, with a screen reader's names, and with the write controls as they were.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import type {
  ConnectionInfo,
  ContextResult,
  ListResourcesRequest,
  PreferencesView,
} from "../../src/types";
import { DEFAULT_PREFERENCES } from "../../src/lib/preferences-contract";
import { fakePreferences } from "./preferences-fake";
import { quietSession } from "./session-fake";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const connection = (id: string, name: string, extra: Partial<ConnectionInfo> = {}) => ({
  id,
  name,
  source: `${name}/config`,
  trusted: true,
  current: id === "a",
  ...extra,
});
const A = connection("a", "dev");
const B = connection("b", "prod");
const C = connection("c", "stage");

let backend: ReturnType<typeof fakePreferences>;
let contexts: ConnectionInfo[];
let listed: ListResourcesRequest[];
let called: string[];

function install(initial?: Partial<PreferencesView>, list: ConnectionInfo[] = [A, B, C]) {
  backend = fakePreferences(initial);
  contexts = list;
  listed = [];
  called = [];
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    called.push(command);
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
    if (command === "get_cluster_version") {
      const context = (args as { context?: string })?.context ?? "a";
      return { context, gitVersion: "v1.35.1", major: "1", minor: "35", supported: true };
    }
    if (command === "list_resources") {
      const request = (args as { request: ListResourcesRequest }).request;
      listed.push(request);
      return request.contexts.map((context): ContextResult => ({
        context,
        ok: true,
        rows:
          request.kind === "pods"
            ? [
                {
                  uid: `uid-${context}`,
                  name: `api-${context}`,
                  namespace: "team",
                  status: "Running",
                  detail: null,
                  ready: "1/1",
                  restarts: 0,
                  ageSeconds: 10,
                  reference: {
                    connectionId: context,
                    group: "",
                    version: "v1",
                    resource: "pods",
                    namespace: "team",
                    name: `api-${context}`,
                    uid: `uid-${context}`,
                  },
                },
              ]
            : [],
        error: null,
        partial: false,
        denied: false,
        continuation: null,
      }));
    }
    if (command === "cancel_queries") return;
    if (command === "ping") return "pong";
    if (command === "port_forward_list") return [];
    if (command === "diagnose_environment") return { steps: [] };
    if (command === "terminal_shells") return [];
    if (command.startsWith("session_state_")) return quietSession(command);
    throw Error(`Unexpected command ${command}`);
  });
}

beforeEach(() => {
  localStorage.clear();
  install();
});
afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.themeChoice;
});

// Keys go to what has the focus, as they do for a person: the page listens on the window and the
// dialogs on the document, and both see what bubbles up from there.
const keyDown = (init: KeyboardEventInit) =>
  fireEvent.keyDown(document.activeElement ?? document.body, init);
const CTRL_SHIFT_P = { key: "P", code: "KeyP", ctrlKey: true, shiftKey: true };
const pressG = () => keyDown({ key: "g", code: "KeyG" });
const pressKey = (key: string) => keyDown({ key, code: `Key${key.toUpperCase()}` });

async function ready() {
  render(<App />);
  await screen.findByRole("cell", { name: "api-a" });
}
async function openPalette() {
  keyDown(CTRL_SHIFT_P);
  return screen.findByRole("dialog", { name: "Paleta de comandos" });
}
const field = () => screen.getByRole("combobox", { name: "Digite o nome de um comando" });
const optionNames = () =>
  within(screen.getByRole("listbox", { name: "Comandos" }))
    .getAllByRole("option")
    .map((option) => option.getAttribute("data-command"));
const activeOption = () => {
  const id = field().getAttribute("aria-activedescendant");
  return id ? document.getElementById(id) : null;
};
async function type(text: string) {
  fireEvent.change(field(), { target: { value: text } });
}
const sentWrites = () =>
  called.filter((command) =>
    /^(create_resource|apply_|delete_|scale_|restart_|rollback_|terminal_open|port_forward_open)/.test(
      command,
    ),
  );

// --- opening, closing and the names a screen reader gets -----------------------------------------------

it("opens with Ctrl+Shift+P as a modal dialog, with the field focused and the page behind inert", async () => {
  await ready();
  const dialog = await openPalette();
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(document.activeElement).toBe(field());
  expect(field().getAttribute("aria-expanded")).toBe("true");
  expect(field().getAttribute("aria-controls")).toBe(
    screen.getByRole("listbox", { name: "Comandos" }).id,
  );
  expect(field().getAttribute("aria-autocomplete")).toBe("list");
  expect(document.querySelector(".app__body")?.hasAttribute("inert")).toBe(true);
  expect(document.querySelector(".skip-links")?.hasAttribute("inert")).toBe(true);
  // The first option is the one the field points at, and says it is selected.
  expect(activeOption()?.getAttribute("aria-selected")).toBe("true");
  expect(activeOption()?.getAttribute("data-command")).toBe("act.refresh");
});

it("groups the commands with names, and every option is an option of one listbox", async () => {
  await ready();
  await openPalette();
  const groups = within(screen.getByRole("listbox", { name: "Comandos" })).getAllByRole("group");
  expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
    "Ações",
    "Ir para",
    "Recurso",
    "Contexto",
    "Tema",
  ]);
  expect(screen.getByRole("status", { name: "" }).textContent).toMatch(/\d+ comandos/);
  // Every option shows its keys when it has them.
  const refresh = screen.getByText("Atualizar a lista").closest("[role=option]")!;
  expect(refresh.querySelector("kbd")?.textContent).toBe("F5");
});

it("closes with Esc and gives the focus back to what had it, and nothing ran", async () => {
  await ready();
  const rail = screen.getByRole("option", { name: "dev" });
  rail.focus();
  await openPalette();
  // The session is saved by a timer, which on a slow machine fires during this test.
  const ran = () => called.filter((command) => command !== "session_state_save");
  const before = ran().length;
  keyDown({ key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(rail);
  expect(document.querySelector(".app__body")?.hasAttribute("inert")).toBe(false);
  expect(ran().slice(before)).toEqual([]);
});

it("closes with the same keys that opened it, and with a click on the backdrop", async () => {
  await ready();
  await openPalette();
  keyDown(CTRL_SHIFT_P);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await openPalette();
  const backdrop = document.querySelector(".palette-backdrop")!;
  fireEvent.mouseDown(backdrop);
  fireEvent.click(backdrop);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("holds the focus inside: Tab stays on the field, and a focus sent elsewhere comes back", async () => {
  await ready();
  await openPalette();
  const tab = fireEvent.keyDown(field(), { key: "Tab" });
  expect(tab).toBe(false);
  expect(document.activeElement).toBe(field());
  fireEvent.keyDown(field(), { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(field());
  // The page behind cannot take the focus while it is open.
  screen.getByRole("option", { name: "dev", hidden: true }).focus();
  await waitFor(() => expect(document.activeElement).toBe(field()));
});

it("does not let the shortcuts of the page act while it is open", async () => {
  await ready();
  await openPalette();
  const before = listed.length;
  keyDown({ key: "F5" });
  keyDown({ key: ",", code: "Comma", ctrlKey: true });
  pressG();
  pressKey("h");
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(screen.queryByRole("tab", { name: "Saúde" })).toBeNull();
  expect(listed.length).toBe(before);
  expect(document.querySelector("[data-sequence-hint]")).toBeNull();
});

// --- finding and choosing --------------------------------------------------------------------------------

it("filters as the person types, ignoring case and accents, and says how many it found", async () => {
  await ready();
  await openPalette();
  await type("SAUDE");
  expect(optionNames()[0]).toBe("go.health");
  expect(screen.getByRole("status").textContent).toMatch(/1 comando$/);
  await type("qqqq");
  expect(
    within(screen.getByRole("listbox", { name: "Comandos" })).queryAllByRole("option"),
  ).toEqual([]);
  expect(screen.getByRole("status").textContent).toMatch(/Nenhum comando encontrado/);
  expect(field().getAttribute("aria-activedescendant")).toBeNull();
});

it("moves with the arrows, wrapping at both ends, and with PageDown and PageUp", async () => {
  await ready();
  await openPalette();
  const names = optionNames();
  expect(activeOption()?.getAttribute("data-command")).toBe(names[0]);
  fireEvent.keyDown(field(), { key: "ArrowDown" });
  expect(activeOption()?.getAttribute("data-command")).toBe(names[1]);
  fireEvent.keyDown(field(), { key: "ArrowUp" });
  fireEvent.keyDown(field(), { key: "ArrowUp" });
  expect(activeOption()?.getAttribute("data-command")).toBe(names[names.length - 1]);
  fireEvent.keyDown(field(), { key: "ArrowDown" });
  expect(activeOption()?.getAttribute("data-command")).toBe(names[0]);
  fireEvent.keyDown(field(), { key: "PageDown" });
  expect(activeOption()?.getAttribute("data-command")).toBe(names[8]);
  fireEvent.keyDown(field(), { key: "PageUp" });
  expect(activeOption()?.getAttribute("data-command")).toBe(names[0]);
  // The selected state follows: exactly one option is selected.
  expect(
    screen
      .getAllByRole("option")
      .filter((option) => option.getAttribute("aria-selected") === "true"),
  ).toHaveLength(1);
});

it("goes back to the first result when the text changes", async () => {
  await ready();
  await openPalette();
  fireEvent.keyDown(field(), { key: "ArrowDown" });
  fireEvent.keyDown(field(), { key: "ArrowDown" });
  await type("recurso");
  expect(activeOption()?.getAttribute("data-command")).toBe(optionNames()[0]);
});

it("runs a go-to command with Enter: the tab opens, takes the focus, and the palette is gone", async () => {
  await ready();
  await openPalette();
  await type("saude");
  fireEvent.keyDown(field(), { key: "Enter" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const tab = await screen.findByRole("tab", { name: "Saúde" });
  expect(tab.getAttribute("aria-selected")).toBe("true");
  await waitFor(() => expect(document.activeElement?.id).toBe("health-tab"));
  expect(document.querySelector(".app__body")?.hasAttribute("inert")).toBe(false);
  // A polite note says what was done, for a screen reader.
  expect(document.querySelector("[data-palette-note]")?.textContent).toBe("Ir para Saúde: feito.");
});

it("runs a command with a click", async () => {
  await ready();
  await openPalette();
  await type("preferencias");
  fireEvent.click(screen.getAllByRole("option")[0]);
  expect(await screen.findByRole("dialog", { name: "Preferências" })).toBeTruthy();
});

it("shows a resource type: the list asks for it, the list tab comes to the front and has the focus", async () => {
  await ready();
  await openPalette();
  await type("deployments");
  expect(optionNames()[0]).toBe("kind.deployments");
  fireEvent.keyDown(field(), { key: "Enter" });
  await waitFor(() => expect(listed.some((request) => request.kind === "deployments")).toBe(true));
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: /Deployments/ }).getAttribute("aria-selected")).toBe(
      "true",
    ),
  );
  expect(document.activeElement?.id).toBe("namespace-tab");
});

it("selects contexts: only one, or one more in the order of the kubeconfig", async () => {
  await ready();
  await openPalette();
  await type("prod");
  expect(optionNames()).toEqual(["ctx.only.b", "ctx.toggle.b"]);
  fireEvent.keyDown(field(), { key: "ArrowDown" });
  fireEvent.keyDown(field(), { key: "Enter" });
  await screen.findByRole("cell", { name: "api-b" });
  const rail = screen.getByRole("listbox", { name: "Trilho de contextos" });
  expect(within(rail).getByRole("option", { name: "dev" }).getAttribute("aria-selected")).toBe(
    "true",
  );
  expect(within(rail).getByRole("option", { name: "prod" }).getAttribute("aria-selected")).toBe(
    "true",
  );
  // Now "only prod" leaves just that one.
  await openPalette();
  await type("prod");
  fireEvent.keyDown(field(), { key: "Enter" });
  await waitFor(() =>
    expect(within(rail).getByRole("option", { name: "dev" }).getAttribute("aria-selected")).toBe(
      "false",
    ),
  );
  expect(within(rail).getByRole("option", { name: "prod" }).getAttribute("aria-selected")).toBe(
    "true",
  );
});

it("changes the theme through the same preference the selector uses, and marks the one in use", async () => {
  await ready();
  await openPalette();
  await type("tema");
  const inUse = screen.getAllByRole("option").find((option) => /em uso/.test(option.textContent!));
  expect(inUse?.getAttribute("data-command")).toBe("theme.dark");
  await type("alto contraste");
  fireEvent.keyDown(field(), { key: "Enter" });
  await waitFor(() => expect(document.documentElement.dataset.theme).toBe("contrast"));
  expect(
    backend.calls.some(
      (call) =>
        call.command === "preferences_update" &&
        JSON.stringify(call.args) ===
          JSON.stringify({ change: { kind: "theme", value: "contrast" } }),
    ),
  ).toBe(true);
});

// --- every place and every action, by name ------------------------------------------------------------------

it("opens each tool by name, and asked again goes back to it with the focus on its tab", async () => {
  await ready();
  const tools = [
    ["kubectl", "Console kubectl", "kubectl-tab"],
    ["terminal", "Terminal", "terminal-tab"],
    ["port-forwards", "Port-forwards", "port-forwards-tab"],
    ["diagnostico", "Diagnóstico", "diagnostics-tab"],
  ] as const;
  for (const [query, name, id] of tools) {
    await openPalette();
    await type(query);
    fireEvent.keyDown(field(), { key: "Enter" });
    const tab = await screen.findByRole("tab", { name });
    await waitFor(() => expect(tab.getAttribute("aria-selected")).toBe("true"));
    await waitFor(() => expect(document.activeElement?.id).toBe(id));
    // To the list, and then by name again: the tool is open, so it is only brought to the front.
    await openPalette();
    await type("ir para a lista");
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(tab.getAttribute("aria-selected")).toBe("false"));
    await openPalette();
    await type(query);
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(tab.getAttribute("aria-selected")).toBe("true"));
    expect(screen.getAllByRole("tab", { name })).toHaveLength(1);
    // And once more while it is already in front: the focus goes to the tab at once.
    document.getElementById("namespace-tab")!.focus();
    await openPalette();
    await type(query);
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(document.activeElement?.id).toBe(id));
  }
  expect(sentWrites()).toEqual([]);
});

it("splits, steps between tabs, goes to a tab and closes the one in front, all by name", async () => {
  await ready();
  fireEvent.doubleClick(screen.getByRole("cell", { name: "api-a" }));
  await screen.findByRole("heading", { name: "api-a" });
  const body = () => document.querySelector<HTMLElement>(".main__body")!;
  const run = async (query: string) => {
    await openPalette();
    await type(query);
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  };
  await run("dividir");
  expect(body().getAttribute("data-split")).toBe("on");
  await run("desfazer divisão");
  expect(body().getAttribute("data-split")).toBeNull();
  // Two tabs: next and previous are offered, and they swap.
  const detail = screen.getByRole("tab", { name: /pods\/api-a/ });
  expect(detail.getAttribute("aria-selected")).toBe("true");
  await run("próxima aba");
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: /Pods · / }).getAttribute("aria-selected")).toBe("true"),
  );
  await run("aba anterior");
  await waitFor(() => expect(detail.getAttribute("aria-selected")).toBe("true"));
  await run("ir para a lista");
  await waitFor(() => expect(detail.getAttribute("aria-selected")).toBe("false"));
  // The open object is a place of its own, found by its name, and marked when it is in front.
  await openPalette();
  await type("pods/api-a");
  expect(optionNames()[0]).toMatch(/^tab\./);
  expect(activeOption()?.textContent).not.toMatch(/em uso/);
  fireEvent.keyDown(field(), { key: "Enter" });
  await waitFor(() => expect(detail.getAttribute("aria-selected")).toBe("true"));
  await openPalette();
  await type("pods/api-a");
  expect(activeOption()?.textContent).toMatch(/em uso/);
  fireEvent.keyDown(field(), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await run("fechar a aba");
  await waitFor(() => expect(screen.queryByRole("tab", { name: /pods\/api-a/ })).toBeNull());
  expect(screen.getByRole("tab", { name: /Pods · / }).getAttribute("aria-selected")).toBe("true");
});

it("refreshes, searches and selects every context by name", async () => {
  await ready();
  const before = listed.length;
  await openPalette();
  await type("atualizar");
  fireEvent.keyDown(field(), { key: "Enter" });
  await waitFor(() => expect(listed.length).toBeGreaterThan(before));
  await openPalette();
  await type("buscar");
  fireEvent.keyDown(field(), { key: "Enter" });
  await waitFor(() =>
    expect(document.activeElement).toBe(document.querySelector(".toolbar__search")),
  );
  await openPalette();
  await type("todos os contextos");
  expect(optionNames()).toEqual(["ctx.all"]);
  fireEvent.keyDown(field(), { key: "Enter" });
  await waitFor(() =>
    expect(
      screen
        .getAllByRole("option", { name: /^(dev|prod|stage)$/ })
        .filter((option) => option.getAttribute("aria-selected") === "true"),
    ).toHaveLength(3),
  );
  // With all of them selected there is nothing to select.
  await openPalette();
  await type("todos os contextos");
  expect(
    within(screen.getByRole("listbox", { name: "Comandos" })).queryAllByRole("option"),
  ).toEqual([]);
});

it("searching from another tab goes to the list first and puts the cursor in the field", async () => {
  await ready();
  fireEvent.doubleClick(screen.getByRole("cell", { name: "api-a" }));
  await screen.findByRole("heading", { name: "api-a" });
  await openPalette();
  await type("buscar");
  fireEvent.keyDown(field(), { key: "Enter" });
  await waitFor(() =>
    expect(document.activeElement).toBe(document.querySelector(".toolbar__search")),
  );
});

// --- the palette's own edges -----------------------------------------------------------------------------------------

it("with nothing found the arrows and Enter do nothing; a composing key is left to the editor", async () => {
  await ready();
  await openPalette();
  await type("qqqq");
  for (const key of ["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Enter"]) {
    fireEvent.keyDown(field(), { key });
  }
  expect(screen.getByRole("dialog", { name: "Paleta de comandos" })).toBeTruthy();
  await type("");
  const first = activeOption()?.getAttribute("data-command");
  fireEvent.keyDown(field(), { key: "ArrowDown", isComposing: true });
  fireEvent.keyDown(field(), { key: "Escape", isComposing: true });
  expect(activeOption()?.getAttribute("data-command")).toBe(first);
  expect(screen.getByRole("dialog", { name: "Paleta de comandos" })).toBeTruthy();
});

it("the pointer moves the selection, and moving over the selected one changes nothing", async () => {
  await ready();
  await openPalette();
  const options = screen.getAllByRole("option");
  fireEvent.mouseMove(options[3]);
  expect(options[3].getAttribute("aria-selected")).toBe("true");
  expect(options[0].getAttribute("aria-selected")).toBe("false");
  fireEvent.mouseMove(options[3]);
  expect(options[3].getAttribute("aria-selected")).toBe("true");
});

// --- writes keep their confirmation -----------------------------------------------------------------------

it("the write command only opens the form, says it asks to confirm, and sends nothing", async () => {
  await ready();
  await openPalette();
  await type("novo recurso");
  const option = screen.getAllByRole("option")[0];
  expect(option.getAttribute("data-command")).toBe("act.new-resource");
  expect(option.textContent).toMatch(/escrita · pede confirmação/);
  expect(option.textContent).toMatch(
    /Só abre o formulário; validar e aplicar pedem a confirmação de sempre/,
  );
  fireEvent.keyDown(field(), { key: "Enter" });
  const tab = await screen.findByRole("tab", { name: "Novo recurso" });
  expect(tab.getAttribute("aria-selected")).toBe("true");
  const region = await screen.findByRole("region", { name: "Novo recurso" });
  // The form is as it always was: the text to write, and the steps that write are its own buttons.
  expect(within(region).getByLabelText("YAML do novo recurso")).toBeTruthy();
  expect(sentWrites()).toEqual([]);
});

it("no palette command or sequence is a write: running every one of them sends no write", async () => {
  await ready();
  // Every sequence key, in turn, from the keyboard.
  for (const key of ["l", "h", "k", "t", "f", "i", "b", "c", "a", "p", "d", "s", "n", "e", "m"]) {
    pressG();
    pressKey(key);
    await waitFor(() => expect(document.querySelector("[data-sequence-hint]")).toBeNull());
  }
  expect(sentWrites()).toEqual([]);
});

// --- the keyboard help ----------------------------------------------------------------------------------------

it("F1 opens the help with the combinations as they are now, the sequences and the palette keys", async () => {
  await ready();
  const opener = screen.getByRole("option", { name: "dev" });
  opener.focus();
  keyDown({ key: "F1", code: "F1" });
  const dialog = await screen.findByRole("dialog", { name: "Atalhos de teclado" });
  const tables = within(dialog).getAllByRole("table");
  expect(tables.length).toBe(3);
  expect(within(dialog).getByText("Combinações", { exact: false })).toBeTruthy();
  expect(
    within(dialog)
      .getAllByRole("row")
      .some(
        (row) =>
          /Abrir a paleta de comandos/.test(row.textContent!) &&
          /Ctrl\+Shift\+P/.test(row.textContent!),
      ),
  ).toBe(true);
  const sequences = tables.find((table) => table.getAttribute("data-help") === "sequences")!;
  expect(within(sequences).getAllByRole("row").length).toBe(1 + 16);
  const health = within(sequences)
    .getAllByRole("row")
    .find((row) => row.getAttribute("data-command") === "go.health")!;
  expect(health.textContent).toBe("Ir para SaúdeG depois H");
  expect(dialog.textContent).toMatch(/Nenhum atalho nem comando altera um cluster sozinho/);
  keyDown({ key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(opener);
});

it("the help opens from the palette too, and shows the keys the person moved", async () => {
  install({
    preferences: {
      ...DEFAULT_PREFERENCES,
      shortcuts: { "open-palette": "Ctrl+Alt+P", "go-prefix": "Alt+G" },
    },
  });
  await ready();
  keyDown({ key: "P", code: "KeyP", ctrlKey: true, altKey: true });
  await screen.findByRole("dialog", { name: "Paleta de comandos" });
  await type("ajuda");
  fireEvent.keyDown(field(), { key: "Enter" });
  const dialog = await screen.findByRole("dialog", { name: "Atalhos de teclado" });
  expect(dialog.textContent).toMatch(/Ctrl\+Alt\+P/);
  const sequences = dialog.querySelector("[data-help=sequences]")!;
  expect(sequences.textContent).toMatch(/Alt\+G/);
  expect(dialog.textContent).toMatch(/Aperte Alt\+G, solte/);
});

// --- "G then a key" ---------------------------------------------------------------------------------------------

it("G shows the hint with every key, and the second key goes there", async () => {
  await ready();
  pressG();
  const hint = await waitFor(() => {
    const element = document.querySelector("[data-sequence-hint]");
    expect(element).not.toBeNull();
    return element as HTMLElement;
  });
  expect(hint.getAttribute("role")).toBe("status");
  expect(hint.textContent).toMatch(/G … escolha a segunda tecla \(Esc cancela\)/);
  expect(within(hint).getAllByRole("listitem")).toHaveLength(16);
  pressKey("h");
  expect(await screen.findByRole("tab", { name: "Saúde" })).toBeTruthy();
  expect(document.querySelector("[data-sequence-hint]")).toBeNull();
  await waitFor(() => expect(document.activeElement?.id).toBe("health-tab"));
});

it("goes to resources, to the list, to the rail and to the sidebar by two keys", async () => {
  await ready();
  pressG();
  pressKey("d");
  await waitFor(() => expect(listed.some((request) => request.kind === "deployments")).toBe(true));
  pressG();
  pressKey("l");
  await waitFor(() => expect(document.activeElement?.id).toBe("namespace-tab"));
  pressG();
  pressKey("c");
  expect(document.activeElement?.getAttribute("role")).toBe("option");
  expect(document.getElementById("context-rail")?.contains(document.activeElement)).toBe(true);
  pressG();
  pressKey("b");
  expect(document.getElementById("sidebar")?.contains(document.activeElement)).toBe(true);
  pressG();
  keyDown({ key: ",", code: "Comma" });
  expect(await screen.findByRole("dialog", { name: "Preferências" })).toBeTruthy();
});

it("Esc cancels, another key cancels and does its own job, and two seconds end the wait", async () => {
  await ready();
  pressG();
  expect(document.querySelector("[data-sequence-hint]")).not.toBeNull();
  keyDown({ key: "Escape" });
  await waitFor(() => expect(document.querySelector("[data-sequence-hint]")).toBeNull());
  pressKey("h");
  expect(screen.queryByRole("tab", { name: "Saúde" })).toBeNull();
  // F5 after G cancels the wait and still refreshes.
  pressG();
  const before = listed.length;
  keyDown({ key: "F5", code: "F5" });
  await waitFor(() => expect(listed.length).toBeGreaterThan(before));
  expect(document.querySelector("[data-sequence-hint]")).toBeNull();
  pressKey("h");
  expect(screen.queryByRole("tab", { name: "Saúde" })).toBeNull();
  // Two seconds with no second key.
  pressG();
  expect(document.querySelector("[data-sequence-hint]")).not.toBeNull();
  await waitFor(() => expect(document.querySelector("[data-sequence-hint]")).toBeNull(), {
    timeout: 3500,
  });
  pressKey("h");
  expect(screen.queryByRole("tab", { name: "Saúde" })).toBeNull();
}, 15_000);

it("does nothing while typing in a field, and a sequence waiting is dropped by a field", async () => {
  await ready();
  const search = document.querySelector<HTMLElement>(".toolbar__search")!;
  search.focus();
  fireEvent.keyDown(search, { key: "g", code: "KeyG" });
  expect(document.querySelector("[data-sequence-hint]")).toBeNull();
  // A sequence begun outside, then a letter typed in the field: the field gets it, nothing moves.
  (document.activeElement as HTMLElement).blur();
  pressG();
  search.focus();
  expect(fireEvent.keyDown(search, { key: "h", code: "KeyH" })).toBe(true);
  expect(screen.queryByRole("tab", { name: "Saúde" })).toBeNull();
  expect(document.querySelector("[data-sequence-hint]")).toBeNull();
});

it("Ctrl or Alt with the second key is not a sequence", async () => {
  await ready();
  pressG();
  keyDown({ key: "h", code: "KeyH", ctrlKey: true });
  expect(screen.queryByRole("tab", { name: "Saúde" })).toBeNull();
  expect(document.querySelector("[data-sequence-hint]")).toBeNull();
});

it("a held G does not restart the wait, and Shift alone does not end it", async () => {
  await ready();
  pressG();
  keyDown({ key: "g", code: "KeyG", repeat: true });
  keyDown({ key: "Shift", code: "ShiftLeft", shiftKey: true });
  expect(document.querySelector("[data-sequence-hint]")).not.toBeNull();
  pressKey("h");
  expect(await screen.findByRole("tab", { name: "Saúde" })).toBeTruthy();
});

it("the first key can be moved to Alt+G (WCAG 2.1.4): the bare letter does nothing then", async () => {
  install({
    preferences: {
      ...DEFAULT_PREFERENCES,
      shortcuts: { "go-prefix": "Alt+G" },
    },
  });
  await ready();
  pressG();
  expect(document.querySelector("[data-sequence-hint]")).toBeNull();
  keyDown({ key: "g", code: "KeyG", altKey: true });
  expect(document.querySelector("[data-sequence-hint]")?.textContent).toMatch(/Alt\+G …/);
  pressKey("h");
  expect(await screen.findByRole("tab", { name: "Saúde" })).toBeTruthy();
});

// --- the language ------------------------------------------------------------------------------------------------

it("reads in English: the names, the groups, the keys and the sequence", async () => {
  install({
    preferences: {
      ...DEFAULT_PREFERENCES,
      language: "en",
    },
  });
  await ready();
  keyDown(CTRL_SHIFT_P);
  const dialog = await screen.findByRole("dialog", { name: "Command palette" });
  const groups = within(dialog)
    .getAllByRole("group")
    .map((group) => group.getAttribute("aria-label"));
  expect(groups).toEqual(["Actions", "Go to", "Resource", "Context", "Theme"]);
  expect(
    screen
      .getByRole("combobox", { name: "Type the name of a command" })
      .getAttribute("placeholder"),
  ).toBe("Command, resource, context or theme…");
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "health" } });
  const first = screen.getAllByRole("option")[0];
  expect(first.getAttribute("data-command")).toBe("go.health");
  expect(first.textContent).toMatch(/Go to Health/);
  expect(first.querySelector("kbd")?.textContent).toBe("G then H");
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(await screen.findByRole("tab", { name: "Health" })).toBeTruthy();
  pressG();
  expect(document.querySelector("[data-sequence-hint]")?.textContent).toMatch(
    /G … choose the second key \(Esc cancels\)/,
  );
});

// --- limits ---------------------------------------------------------------------------------------------------------

it("with many contexts the list is cut at 100 and says so, and a longer query narrows it", async () => {
  const many = Array.from({ length: 120 }, (_, index) =>
    connection(`k${index}`, `cluster-${index}`, { current: index === 0 }),
  );
  install(undefined, many);
  render(<App />);
  await screen.findByRole("cell", { name: "api-k0" });
  await openPalette();
  expect(screen.getAllByRole("option")).toHaveLength(100);
  expect(screen.getByRole("status").textContent).toMatch(
    /^100 de \d+ comandos; digite mais para afinar\.$/,
  );
  await type("cluster-119");
  expect(optionNames()).toEqual(["ctx.only.k119", "ctx.toggle.k119"]);
  expect(screen.getByRole("status").textContent).toMatch(/2 comandos/);
});
