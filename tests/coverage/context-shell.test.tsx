// @vitest-environment jsdom
// The new shell on the screen. The context rail (a multi-select list with one tab
// stop and its own keys), the colour of the tabs, the status bar per context, the arrows of the
// resource list, and the way the pieces work together in the app.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import { ContextRail } from "../../src/components/ContextRail";
import { ResourceMenu } from "../../src/components/ResourceMenu";
import { StatusBar } from "../../src/components/StatusBar";
import { TabBar } from "../../src/components/TabBar";
import { CONNECTION_COLORS } from "../../src/lib/connection-marks";
import type { ContextState, ContextStatus } from "../../src/lib/context-shell";
import { I18nProvider } from "../../src/lib/i18n-context";
import { DEFAULT_PREFERENCES } from "../../src/lib/preferences-contract";
import type { ProtectionView } from "../../src/lib/use-protection";
import type {
  ConnectionInfo,
  ConnectionMark,
  ContextResult,
  ListResourcesRequest,
  PreferencesView,
} from "../../src/types";
import { fakePreferences } from "./preferences-fake";
import { quietSession } from "./session-fake";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const key = (source: string, name: string) => JSON.stringify([source, name]);
const connection = (
  id: string,
  name: string,
  extra: Partial<ConnectionInfo> = {},
): ConnectionInfo => ({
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
const CONTEXTS = [A, B, C];

// --- the rail -------------------------------------------------------------------------------------

const NORMAL: ProtectionView = { mode: "normal", remainingSeconds: null };

function rail(
  props: Partial<React.ComponentProps<typeof ContextRail>> = {},
  language: "pt-BR" | "en" = "pt-BR",
) {
  const change = vi.fn();
  const view = render(
    <I18nProvider language={language}>
      <ContextRail
        contexts={CONTEXTS}
        labels={{ a: "Dev", b: "Prod", c: "Stage" }}
        marks={{}}
        protection={{}}
        states={{}}
        selected={["a"]}
        onChange={change}
        {...props}
      />
    </I18nProvider>,
  );
  return { change, ...view };
}
// The list of the rail only: the colour pickers of the sidebar have options of their own.
const railList = () =>
  screen.getByRole("listbox", { name: /^(Trilho de contextos|Context rail)$/ });
const options = () => within(railList()).getAllByRole("option");
const optionNamed = (name: RegExp | string) => within(railList()).getByRole("option", { name });

it("lists every context as an option of a multi-select list with a name and a help text", () => {
  rail();
  const list = screen.getByRole("listbox", { name: "Trilho de contextos" });
  expect(list.getAttribute("aria-multiselectable")).toBe("true");
  expect(list.getAttribute("aria-orientation")).toBe("vertical");
  const help = document.getElementById(list.getAttribute("aria-describedby")!);
  expect(help?.textContent).toMatch(/Espaço ou Enter seleciona ou tira a seleção/);
  expect(options().map((option) => option.getAttribute("aria-label"))).toEqual([
    "Dev",
    "Prod",
    "Stage",
  ]);
  expect(options().map((option) => option.getAttribute("aria-selected"))).toEqual([
    "true",
    "false",
    "false",
  ]);
});

it("puts the favourites first and says the colour, the star and the protection in the name", () => {
  const marks: Record<string, ConnectionMark> = {
    b: { color: "red", favorite: false },
    c: { color: "blue", favorite: true },
  };
  const protection: Record<string, ProtectionView> = {
    b: { mode: "protected", remainingSeconds: null },
    c: { mode: "readonly", remainingSeconds: null },
    a: NORMAL,
  };
  rail({ marks, protection });
  expect(options().map((option) => option.getAttribute("aria-label"))).toEqual([
    "Stage, Azul, Favorita, Somente leitura",
    "Dev",
    "Prod, Vermelho, Protegido",
  ]);
});

it("says an unlocked context is unlocked, and an unavailable or untrusted one in words", () => {
  rail({
    contexts: [
      A,
      connection("b", "prod", { error: "arquivo ausente" }),
      connection("c", "stage", { trusted: false }),
    ],
    protection: { a: { mode: "protected", remainingSeconds: 120 } },
  });
  expect(options().map((option) => option.getAttribute("aria-label"))).toEqual([
    "Dev, Protegido, desbloqueado",
    "Prod, indisponível",
    "Stage, não confiado",
  ]);
});

it("says what went wrong in a context in the name, and draws a warning mark", () => {
  const states: Record<string, ContextState> = { a: "ok", b: "error", c: "denied" };
  const { container } = rail({ states });
  expect(optionNamed("Prod, falhou").getAttribute("data-attention")).toBe("true");
  expect(optionNamed("Stage, acesso negado ao recurso").getAttribute("data-attention")).toBe(
    "true",
  );
  expect(optionNamed("Dev").getAttribute("data-attention")).toBeNull();
  expect(container.querySelectorAll(".context-rail__alert")).toHaveLength(2);
  // The states that are not trouble add nothing to the name.
  rail({ states: { a: "waiting", b: "partial", c: "idle" } });
  expect(screen.getAllByRole("option", { name: "Prod" }).length).toBeGreaterThan(0);
});

it("draws a shape for each colour, so the colour is never alone", () => {
  const marks = Object.fromEntries(
    ["a", "b", "c"].map((id, index) => [id, { color: CONNECTION_COLORS[index], favorite: false }]),
  );
  const { container } = rail({ marks });
  const shapes = [...container.querySelectorAll(".context-rail__shape")];
  expect(shapes.map((shape) => shape.getAttribute("data-color"))).toEqual(
    CONNECTION_COLORS.slice(0, 3),
  );
  expect(shapes.every((shape) => shape.getAttribute("aria-hidden") === "true")).toBe(true);
  expect(container.querySelector('[data-color="red"]')).not.toBeNull();
  // No colour, no shape.
  const bare = render(
    <I18nProvider language="pt-BR">
      <ContextRail
        contexts={[A]}
        labels={{}}
        marks={{}}
        protection={{}}
        states={{}}
        selected={[]}
        onChange={() => {}}
      />
    </I18nProvider>,
  );
  expect(bare.container.querySelector(".context-rail__shape")).toBeNull();
});

it("shows the tile's letters and the label from attributes, not as text, and keeps the full name in the tooltip", () => {
  const { container } = rail({
    contexts: [connection("a", "producao-regional-leste")],
    labels: { a: "Produção Regional Leste" },
  });
  const tile = container.querySelector(".context-rail__tile")!;
  expect(tile.getAttribute("data-monogram")).toBe("PR");
  expect(tile.textContent).toBe("");
  const name = container.querySelector(".context-rail__name")!;
  expect(name.getAttribute("data-label")).toBe("Produção …");
  expect(name.textContent).toBe("");
  expect(optionNamed("Produção Regional Leste").getAttribute("title")).toBe(
    "producao-regional-leste\nproducao-regional-leste/config",
  );
  // Neither is read twice by a screen reader: the option's name is the only text.
  expect(tile.getAttribute("aria-hidden")).toBe("true");
  expect(name.getAttribute("aria-hidden")).toBe("true");
});

it("selects a context with a click, keeping the kubeconfig order", () => {
  const { change } = rail({ selected: ["c"] });
  fireEvent.click(optionNamed("Dev"));
  expect(change).toHaveBeenLastCalledWith(["a", "c"]);
  fireEvent.click(optionNamed("Stage"));
  expect(change).toHaveBeenLastCalledWith([]);
});

it("selects with Space and with Enter, and does not scroll the list", () => {
  const { change } = rail();
  const prod = optionNamed("Prod");
  prod.focus();
  const space = fireEvent.keyDown(prod, { key: " " });
  expect(space).toBe(false);
  expect(change).toHaveBeenLastCalledWith(["a", "b"]);
  const enter = fireEvent.keyDown(prod, { key: "Enter" });
  expect(enter).toBe(false);
  expect(change).toHaveBeenCalledTimes(2);
});

it("moves along the rail with the arrows, wraps at the ends and jumps with Home and End", () => {
  rail();
  const [dev, prod, stage] = options();
  dev.focus();
  fireEvent.keyDown(dev, { key: "ArrowDown" });
  expect(document.activeElement).toBe(prod);
  fireEvent.keyDown(prod, { key: "ArrowDown" });
  expect(document.activeElement).toBe(stage);
  fireEvent.keyDown(stage, { key: "ArrowDown" });
  expect(document.activeElement).toBe(dev);
  fireEvent.keyDown(dev, { key: "ArrowUp" });
  expect(document.activeElement).toBe(stage);
  fireEvent.keyDown(stage, { key: "Home" });
  expect(document.activeElement).toBe(dev);
  fireEvent.keyDown(dev, { key: "End" });
  expect(document.activeElement).toBe(stage);
});

it("does not take a key it does not know: a letter, Tab and the left arrow go on their way", () => {
  const { change } = rail();
  const dev = optionNamed("Dev");
  dev.focus();
  for (const keyName of ["a", "Tab", "ArrowLeft", "ArrowRight", "Escape", "PageDown"]) {
    expect(fireEvent.keyDown(dev, { key: keyName }), keyName).toBe(true);
  }
  expect(change).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(dev);
});

it("has one tab stop: the first selected context, then the one the person moved to", () => {
  rail({ selected: ["b", "c"] });
  const stops = () => options().filter((option) => option.tabIndex === 0);
  expect(stops().map((option) => option.getAttribute("aria-label"))).toEqual(["Prod"]);
  expect(options().filter((option) => option.tabIndex === -1)).toHaveLength(2);
  fireEvent.keyDown(optionNamed("Prod"), { key: "ArrowDown" });
  expect(stops().map((option) => option.getAttribute("aria-label"))).toEqual(["Stage"]);
  // Focus by the mouse or by a script moves the stop as well.
  fireEvent.focus(optionNamed("Dev"));
  expect(stops().map((option) => option.getAttribute("aria-label"))).toEqual(["Dev"]);
});

it("starts on the first context when none is selected", () => {
  rail({ selected: [] });
  expect(options().filter((option) => option.tabIndex === 0)).toHaveLength(1);
  expect(options()[0].tabIndex).toBe(0);
});

it("with no context there is no list at all, and the space is kept", () => {
  const { container } = rail({ contexts: [] });
  expect(screen.queryByRole("listbox")).toBeNull();
  const empty = container.querySelector("#context-rail")!;
  expect(empty.getAttribute("aria-hidden")).toBe("true");
  expect(empty.className).toBe("context-rail");
});

it("speaks English", () => {
  rail({}, "en");
  expect(screen.getByRole("listbox", { name: "Context rail" })).toBeTruthy();
  expect(screen.getByText(/Space or Enter selects or deselects/)).toBeTruthy();
});

// --- the tabs ------------------------------------------------------------------------------------

const tabs = (color?: ConnectionMark["color"]) => [
  { id: "t1", label: "Pods · todos", color },
  { id: "t2", label: "api · prod", closable: true, color: "red" as const },
];

it("paints the tab of a context with its colour, and the tab's name stays as it was", () => {
  const { container } = render(
    <I18nProvider language="pt-BR">
      <TabBar tabs={tabs("green")} activeId="t1" onSelect={() => {}} onClose={() => {}} />
    </I18nProvider>,
  );
  const first = screen.getByRole("tab", { name: "Pods · todos" });
  expect(first.closest(".tabbar__tab")?.getAttribute("data-color")).toBe("green");
  expect(document.getElementById(first.getAttribute("aria-describedby")!)?.textContent).toBe(
    "Verde",
  );
  const second = screen.getByRole("tab", { name: "api · prod" });
  expect(document.getElementById(second.getAttribute("aria-describedby")!)?.textContent).toBe(
    "Vermelho",
  );
  expect(container.querySelectorAll(".conn-swatch")).toHaveLength(2);
  expect(
    [...container.querySelectorAll(".conn-swatch")].map((shape) =>
      shape.getAttribute("data-color"),
    ),
  ).toEqual(["green", "red"]);
});

it("leaves a tab with no colour exactly as it was", () => {
  const { container } = render(
    <I18nProvider language="pt-BR">
      <TabBar
        tabs={[
          { id: "t1", label: "Pods · todos" },
          { id: "t3", label: "Terminal", color: null },
        ]}
        activeId="t1"
        onSelect={() => {}}
        onClose={() => {}}
      />
    </I18nProvider>,
  );
  for (const name of ["Pods · todos", "Terminal"]) {
    const tab = screen.getByRole("tab", { name });
    expect(tab.getAttribute("aria-describedby")).toBeNull();
    expect(tab.closest(".tabbar__tab")?.hasAttribute("data-color")).toBe(false);
  }
  expect(container.querySelector(".tabbar__color")).toBeNull();
});

it("keeps the tab keys with a coloured tab: arrows move, Delete closes", () => {
  const select = vi.fn();
  const close = vi.fn();
  render(
    <I18nProvider language="pt-BR">
      <TabBar tabs={tabs("blue")} activeId="t1" onSelect={select} onClose={close} />
    </I18nProvider>,
  );
  const first = screen.getByRole("tab", { name: "Pods · todos" });
  fireEvent.keyDown(first, { key: "ArrowRight" });
  expect(select).toHaveBeenLastCalledWith("t2");
  fireEvent.keyDown(screen.getByRole("tab", { name: "api · prod" }), { key: "Delete" });
  expect(close).toHaveBeenCalledWith("t2");
});

// --- the status bar ------------------------------------------------------------------------------

const status = (
  extra: Partial<ContextStatus> & Pick<ContextStatus, "id" | "label">,
): ContextStatus => ({
  color: null,
  state: "ok",
  version: null,
  versionOutside: false,
  versionFailed: false,
  ...extra,
});

function bar(contexts: ContextStatus[], protection: Record<string, ProtectionView> = {}) {
  return render(
    <I18nProvider language="pt-BR">
      <StatusBar
        total={contexts.length}
        connected={contexts.length}
        fetchedAt={null}
        now={0}
        deadlineSeconds={30}
        versionUnknown={0}
        contexts={contexts}
        protection={protection}
      />
    </I18nProvider>,
  );
}

it("lists each selected context with its name, state, version and colour", () => {
  bar([
    status({ id: "a", label: "Dev", color: "green", version: "v1.35.1" }),
    status({ id: "b", label: "Prod", state: "waiting" }),
  ]);
  const list = screen.getByRole("list", { name: "Estado por contexto" });
  const items = within(list).getAllByRole("listitem");
  expect(items).toHaveLength(2);
  expect(items[0].textContent).toBe("VerdeDevrespondeuversão v1.35.1");
  expect(items[1].textContent).toBe("Prodconsultando");
  expect(items[0].querySelector(".conn-swatch")?.getAttribute("data-color")).toBe("green");
  expect(items[1].querySelector(".conn-swatch")).toBeNull();
});

it("marks a context that needs the eye with a warning icon and in words, not by colour alone", () => {
  bar([
    status({ id: "a", label: "Dev", state: "error" }),
    status({ id: "b", label: "Prod", state: "denied" }),
    status({ id: "c", label: "Stage", state: "unavailable" }),
    status({ id: "d", label: "Lab", state: "untrusted" }),
    status({ id: "e", label: "Ok", state: "ok" }),
    status({ id: "f", label: "Part", state: "partial" }),
  ]);
  const items = within(screen.getByRole("list", { name: "Estado por contexto" })).getAllByRole(
    "listitem",
  );
  expect(items.map((item) => item.getAttribute("data-attention"))).toEqual([
    "true",
    "true",
    "true",
    "true",
    null,
    null,
  ]);
  expect(items.slice(0, 4).every((item) => item.querySelector('[data-icon="warning"]'))).toBe(true);
  expect(items.slice(4).some((item) => item.querySelector('[data-icon="warning"]'))).toBe(false);
  expect(items.map((item) => item.textContent)).toEqual([
    "Devfalhou",
    "Prodacesso negado ao recurso",
    "Stageindisponível",
    "Labnão confiado",
    "Okrespondeu",
    "Partrespondeu em parte",
  ]);
});

it("notes a version outside the declared range and a version that could not be read", () => {
  bar([
    status({ id: "a", label: "Old", version: "v1.20.0", versionOutside: true }),
    status({ id: "b", label: "Dark", versionFailed: true }),
  ]);
  const items = within(screen.getByRole("list", { name: "Estado por contexto" })).getAllByRole(
    "listitem",
  );
  expect(items[0].textContent).toBe("Oldrespondeuversão v1.20.0 (fora da faixa declarada)");
  expect(items[1].textContent).toBe("Darkrespondeuversão não lida");
});

it("shows the protection of each context with its words", () => {
  bar([status({ id: "a", label: "Dev" }), status({ id: "b", label: "Prod" })], {
    b: { mode: "readonly", remainingSeconds: null },
    a: NORMAL,
  });
  const items = within(screen.getByRole("list", { name: "Estado por contexto" })).getAllByRole(
    "listitem",
  );
  expect(items[0].querySelector(".protection-badge")).toBeNull();
  expect(items[1].querySelector(".protection-badge")?.textContent).toBe("Somente leitura");
});

it("is a stop of Tab (it scrolls sideways), and is not drawn when nothing is selected", () => {
  const { unmount } = bar([status({ id: "a", label: "Dev" })]);
  expect(screen.getByRole("list", { name: "Estado por contexto" }).tabIndex).toBe(0);
  unmount();
  bar([]);
  expect(screen.queryByRole("list", { name: "Estado por contexto" })).toBeNull();
  // What the bar always said is still there.
  expect(screen.getByText("Nenhum contexto selecionado")).toBeTruthy();
  expect(screen.getByText("escrita só com confirmação")).toBeTruthy();
});

it("keeps what the bar said before without the new list", () => {
  render(
    <I18nProvider language="pt-BR">
      <StatusBar
        total={2}
        connected={1}
        fetchedAt={null}
        now={0}
        deadlineSeconds={30}
        versionUnknown={1}
      />
    </I18nProvider>,
  );
  expect(screen.getByText("1 de 2 conectados")).toBeTruthy();
  expect(screen.getByText("Versão desconhecida em 1 contexto")).toBeTruthy();
  expect(screen.queryByRole("list")).toBeNull();
});

// --- the arrows of the resource list ------------------------------------------------------------

function resources(selected: "pods" | "deployments" = "pods") {
  const pick = vi.fn();
  render(
    <I18nProvider language="pt-BR">
      <ResourceMenu selected={selected} getCounts={() => ({}) as never} onSelect={pick} />
    </I18nProvider>,
  );
  return pick;
}
const stops = () =>
  [...document.querySelectorAll<HTMLElement>("summary, button.menu__item")].filter(
    (stop) => stop.tagName === "SUMMARY" || stop.closest("details")?.open,
  );

it("walks the resource list with the arrows: headings and items, stopping at the ends", () => {
  resources();
  const all = stops();
  expect(all.length).toBeGreaterThan(20);
  all[0].focus();
  expect(all[0].tagName).toBe("SUMMARY");
  fireEvent.keyDown(all[0], { key: "ArrowDown" });
  expect(document.activeElement).toBe(all[1]);
  expect(all[1].tagName).toBe("BUTTON");
  fireEvent.keyDown(all[1], { key: "ArrowUp" });
  expect(document.activeElement).toBe(all[0]);
  fireEvent.keyDown(all[0], { key: "ArrowUp" });
  expect(document.activeElement).toBe(all[0]);
  fireEvent.keyDown(all[0], { key: "End" });
  expect(document.activeElement).toBe(all[all.length - 1]);
  fireEvent.keyDown(all[all.length - 1], { key: "ArrowDown" });
  expect(document.activeElement).toBe(all[all.length - 1]);
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  expect(document.activeElement).toBe(all[0]);
});

it("folds a group with the left arrow, opens it with the right one, and skips the items of a folded group", () => {
  resources();
  const heading = document.querySelector<HTMLElement>("summary")!;
  const group = heading.closest("details")!;
  const before = stops().length;
  heading.focus();
  fireEvent.keyDown(heading, { key: "ArrowLeft" });
  expect(group.open).toBe(false);
  expect(stops().length).toBeLessThan(before);
  // Down from a folded heading goes to the next heading, not into the folded group.
  fireEvent.keyDown(heading, { key: "ArrowDown" });
  expect(document.activeElement?.tagName).toBe("SUMMARY");
  expect(document.activeElement).not.toBe(heading);
  fireEvent.keyDown(heading, { key: "ArrowRight" });
  expect(group.open).toBe(true);
  expect(stops().length).toBe(before);
});

it("leaves the left and right arrows alone on an item, and Tab alone everywhere", () => {
  resources();
  const item = document.querySelector<HTMLElement>("button.menu__item")!;
  item.focus();
  expect(fireEvent.keyDown(item, { key: "ArrowLeft" })).toBe(true);
  expect(fireEvent.keyDown(item, { key: "ArrowRight" })).toBe(true);
  expect(fireEvent.keyDown(item, { key: "Tab" })).toBe(true);
  expect(fireEvent.keyDown(item, { key: "a" })).toBe(true);
  expect(document.activeElement).toBe(item);
  // No item has been taken out of the tab order.
  expect(
    [...document.querySelectorAll("button.menu__item")].every(
      (button) => (button as HTMLElement).tabIndex === 0,
    ),
  ).toBe(true);
});

it("still opens a resource with a click after the arrows", () => {
  const pick = resources();
  const heading = document.querySelector<HTMLElement>("summary")!;
  heading.focus();
  fireEvent.keyDown(heading, { key: "ArrowDown" });
  fireEvent.click(document.activeElement!);
  expect(pick).toHaveBeenCalledTimes(1);
});

it("does not walk when the key is typed in the filter field", () => {
  resources();
  const field = screen.getByRole("searchbox");
  field.focus();
  expect(fireEvent.keyDown(field, { key: "ArrowDown" })).toBe(true);
  expect(document.activeElement).toBe(field);
});

// --- the app -------------------------------------------------------------------------------------

let backend: ReturnType<typeof fakePreferences>;
let failing: string[];
let listed: ListResourcesRequest[];

function install(initial?: Partial<PreferencesView>) {
  backend = fakePreferences(initial);
  failing = [];
  listed = [];
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    const saved = backend.handle(command, args);
    if (saved) return saved;
    if (command === "list_connections") return CONTEXTS;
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
      return context === "c"
        ? { context, gitVersion: "v1.20.3", major: "1", minor: "20", supported: false }
        : { context, gitVersion: "v1.35.1", major: "1", minor: "35", supported: true };
    }
    if (command === "list_resources") {
      const request = (args as { request: ListResourcesRequest }).request;
      listed.push(request);
      return request.contexts.map((context): ContextResult => ({
        context,
        ok: !failing.includes(context),
        rows:
          request.kind === "pods" && !failing.includes(context)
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
        error: failing.includes(context) ? "connection refused" : null,
        partial: false,
        denied: false,
        continuation: null,
      }));
    }
    if (command === "cancel_queries") return;
    if (command === "ping") return "pong";
    if (command === "port_forward_list") return [];
    if (command.startsWith("session_state_")) return quietSession(command);
    throw Error(`Unexpected command ${command}`);
  });
}

const marked = (...entries: [ConnectionInfo, ConnectionMark][]) =>
  Object.fromEntries(entries.map(([row, mark]) => [key(row.source, row.name), mark]));
const keyDown = (init: KeyboardEventInit) => fireEvent.keyDown(window, init);
/** The contexts every query asked for since `from` (each context may be asked by its own call). */
const askedSince = (from: number) =>
  [...new Set(listed.slice(from).flatMap((r) => r.contexts))].sort();

beforeEach(() => {
  localStorage.clear();
  install();
});

it("draws the rail before the sidebar, with every context and the current one selected", async () => {
  render(<App />);
  const list = await screen.findByRole("listbox", { name: "Trilho de contextos" });
  expect(within(list).getAllByRole("option")).toHaveLength(3);
  expect(optionNamed("dev").getAttribute("aria-selected")).toBe("true");
  expect(optionNamed("prod").getAttribute("aria-selected")).toBe("false");
  const rail = document.getElementById("context-rail")!;
  const sidebar = document.getElementById("sidebar")!;
  expect(rail.compareDocumentPosition(sidebar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(rail.parentElement).toBe(sidebar.parentElement);
  await screen.findByRole("cell", { name: "api-a" });
});

it("selects a second context from the rail: the list asks for both and the bar shows both", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api-a" });
  const from = listed.length;
  fireEvent.click(optionNamed("prod"));
  await screen.findByRole("cell", { name: "api-b" });
  expect(askedSince(from)).toContain("b");
  expect(optionNamed("prod").getAttribute("aria-selected")).toBe("true");
  const chips = within(screen.getByRole("list", { name: "Estado por contexto" })).getAllByRole(
    "listitem",
  );
  expect(chips.map((chip) => chip.querySelector(".statusbar__context-name")?.textContent)).toEqual([
    "dev",
    "prod",
  ]);
  await waitFor(() =>
    expect(chips.every((chip) => /respondeu/.test(chip.textContent ?? ""))).toBe(true),
  );
  // The context menu of the sidebar says the same thing: it is the same selection.
  expect(screen.getByRole("button", { name: /2 contextos/ })).toBeTruthy();
});

it("takes a context off the selection from the rail and queries only the others", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api-a" });
  fireEvent.click(optionNamed("prod"));
  await screen.findByRole("cell", { name: "api-b" });
  const from = listed.length;
  fireEvent.click(optionNamed("dev"));
  await waitFor(() => expect(listed.length).toBeGreaterThan(from));
  await waitFor(() => expect(screen.queryByRole("cell", { name: "api-a" })).toBeNull());
  expect(askedSince(from)).toEqual(["b"]);
  expect(
    within(screen.getByRole("list", { name: "Estado por contexto" })).getAllByRole("listitem"),
  ).toHaveLength(1);
});

it("shows what each context did: one answers, the other fails, and both say so in the bar and the rail", async () => {
  failing = ["b"];
  render(<App />);
  await screen.findByRole("cell", { name: "api-a" });
  fireEvent.click(optionNamed("prod"));
  await waitFor(() => expect(screen.getByRole("option", { name: "prod, falhou" })).toBeTruthy());
  const chips = within(screen.getByRole("list", { name: "Estado por contexto" })).getAllByRole(
    "listitem",
  );
  expect(chips[0].textContent).toMatch(/dev.*respondeu/);
  expect(chips[1].textContent).toMatch(/prod.*falhou/);
  expect(chips[1].getAttribute("data-attention")).toBe("true");
  // The summary the bar had before is still there.
  expect(screen.getByText("1 de 2 conectados")).toBeTruthy();
});

it("reads the version of each context and notes the one outside the declared range", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api-a" });
  fireEvent.click(optionNamed("stage"));
  await waitFor(() => {
    const chips = within(screen.getByRole("list", { name: "Estado por contexto" })).getAllByRole(
      "listitem",
    );
    expect(chips).toHaveLength(2);
    expect(chips[0].textContent).toMatch(/versão v1\.35\.1/);
    expect(chips[1].textContent).toMatch(/versão v1\.20\.3 \(fora da faixa declarada\)/);
  });
});

it("paints the list tab with the colour of the one selected context, and not with two", async () => {
  install({
    preferences: {
      ...DEFAULT_PREFERENCES,
      connections: marked(
        [A, { color: "green", favorite: false }],
        [B, { color: "red", favorite: false }],
      ),
    },
  });
  render(<App />);
  const listTab = await screen.findByRole("tab", { name: /^Pods · / });
  await waitFor(() =>
    expect(listTab.closest(".tabbar__tab")?.getAttribute("data-color")).toBe("green"),
  );
  expect(optionNamed("dev, Verde").getAttribute("data-color")).toBe("green");
  fireEvent.click(optionNamed("prod, Vermelho"));
  await waitFor(() =>
    expect(listTab.closest(".tabbar__tab")?.hasAttribute("data-color")).toBe(false),
  );
});

it("paints the tab of an object with the colour of its own context", async () => {
  install({
    preferences: {
      ...DEFAULT_PREFERENCES,
      connections: marked(
        [A, { color: "green", favorite: false }],
        [B, { color: "red", favorite: false }],
      ),
    },
  });
  render(<App />);
  await screen.findByRole("cell", { name: "api-a" });
  fireEvent.click(optionNamed("prod, Vermelho"));
  fireEvent.doubleClick(await screen.findByRole("cell", { name: "api-b" }));
  await screen.findByRole("heading", { name: "api-b" });
  const objectTab = screen.getByRole("tab", { name: /pods\/api-b/ });
  expect(objectTab.closest(".tabbar__tab")?.getAttribute("data-color")).toBe("red");
  expect(document.getElementById(objectTab.getAttribute("aria-describedby")!)?.textContent).toBe(
    "Vermelho",
  );
  // Back to the list: two contexts are selected, so the list has no one colour.
  fireEvent.click(screen.getByRole("tab", { name: /^Pods · / }));
  expect(
    screen
      .getByRole("tab", { name: /^Pods · / })
      .closest(".tabbar__tab")
      ?.hasAttribute("data-color"),
  ).toBe(false);
});

it("Alt+Shift+3 and the skip link take the focus to the rail's tab stop", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api-a" });
  keyDown({ key: "#", code: "Digit3", altKey: true, shiftKey: true });
  expect(document.activeElement).toBe(optionNamed("dev"));
  // The other two shortcuts still go where they went.
  keyDown({ key: "!", code: "Digit1", altKey: true, shiftKey: true });
  expect(document.getElementById("sidebar")?.contains(document.activeElement)).toBe(true);
  keyDown({ key: "@", code: "Digit2", altKey: true, shiftKey: true });
  expect(document.activeElement?.getAttribute("role")).toBe("tab");
  fireEvent.click(screen.getByRole("button", { name: "Ir para o trilho de contextos" }));
  expect(document.activeElement).toBe(optionNamed("dev"));
});

it("the whole selection can be made from the keyboard alone", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api-a" });
  keyDown({ key: "#", code: "Digit3", altKey: true, shiftKey: true });
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(optionNamed("prod"));
  fireEvent.keyDown(document.activeElement!, { key: " " });
  await screen.findByRole("cell", { name: "api-b" });
  expect(optionNamed("prod").getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  await waitFor(() =>
    expect(options().map((option) => option.getAttribute("aria-selected"))).toEqual([
      "true",
      "true",
      "true",
    ]),
  );
  expect(screen.getByRole("button", { name: /3 contextos|Todos os contextos/ })).toBeTruthy();
});

it("names the two groups of the sidebar and keeps every control that was in it", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api-a" });
  const sidebar = document.getElementById("sidebar")!;
  const groups = within(sidebar).getAllByRole("group", { name: /^(Clusters|Explorar)$/ });
  expect(
    groups.map((group) => group.getAttribute("aria-label") ?? group.textContent?.slice(0, 8)),
  ).toHaveLength(2);
  const [clusters, explore] = groups;
  expect(within(clusters).getByText("Contextos")).toBeTruthy();
  expect(within(clusters).getByText("Aliases de ambiente")).toBeTruthy();
  expect(within(clusters).getByText("Cores e favoritos")).toBeTruthy();
  // The favourites stay at the foot of the sidebar, where a click on one cannot move under the
  // pointer when the context menu closes.
  expect(within(clusters).queryByRole("region", { name: "Conexões favoritas" })).toBeNull();
  expect(within(sidebar).getByRole("region", { name: "Conexões favoritas" })).toBeTruthy();
  expect(within(explore).getByText("Namespace")).toBeTruthy();
  expect(within(explore).getByRole("button", { name: "Pods" })).toBeTruthy();
  expect(within(sidebar).getByRole("navigation", { name: "Ferramentas" })).toBeTruthy();
  expect(within(sidebar).getByText("Atalhos de terminal")).toBeTruthy();
});

it("keeps the rail out of reach while Preferences is open, like the rest of the screen", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api-a" });
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  await screen.findByRole("dialog");
  const body = document.querySelector(".app__body")!;
  expect(body.hasAttribute("inert")).toBe(true);
  expect(body.contains(document.getElementById("context-rail"))).toBe(true);
});

it("a context the person marked in the sidebar shows up in the rail at once", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "api-a" });
  const marks = screen.getByText("Cores e favoritos").closest("details")!;
  fireEvent.change(within(marks).getByRole("combobox", { name: "Cor de prod" }), {
    target: { value: "purple" },
  });
  expect(await screen.findByRole("option", { name: "prod, Roxo" })).toBeTruthy();
  fireEvent.click(within(marks).getByRole("button", { name: "Favorita: stage" }));
  await waitFor(() =>
    expect(options().map((option) => option.getAttribute("aria-label"))).toEqual([
      "stage, Favorita",
      "dev",
      "prod, Roxo",
    ]),
  );
});
