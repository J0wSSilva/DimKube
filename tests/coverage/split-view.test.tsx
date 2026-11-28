// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import type { ConnectionInfo, ContextResult, ListResourcesRequest } from "../../src/types";
import { fakePreferences } from "./preferences-fake";
import { quietSession } from "./session-fake";

// Two tabs side by side. The synthetic IPC answers the list and the streams; the
// tests look at what is on screen, what the divider says and moves, and which streams are open.

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const connection: ConnectionInfo = {
  id: "local",
  name: "dev",
  source: "synthetic/config",
  trusted: true,
  current: true,
};
const rowOf = (name: string, uid: string) => ({
  uid,
  name,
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
    name,
    uid,
  },
});
const ROWS = [rowOf("api", "uid-api"), rowOf("web", "uid-web")];

// The streams the screen opened: what is open right now, per consumer.
let open: Record<string, number>;
let starts: string[];
let preferences: ReturnType<typeof fakePreferences>;
beforeEach(() => {
  invoke.mockReset();
  open = {};
  starts = [];
  preferences = fakePreferences();
  invoke.mockImplementation(
    async (command: string, args?: { request?: ListResourcesRequest; consumer?: string }) => {
      const saved = preferences.handle(command, args);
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
        return {
          context: "local",
          gitVersion: "v1.35.1",
          major: "1",
          minor: "35",
          supported: true,
        };
      if (command === "list_resources")
        return args!.request!.contexts.map((context): ContextResult => ({
          context,
          ok: true,
          rows: args!.request!.kind === "pods" ? ROWS : [],
          error: null,
          partial: false,
          denied: false,
          continuation: null,
        }));
      if (command === "cancel_queries") return;
      if (command === "ping") return "pong";
      if (command === "watch_start") {
        starts.push(args!.consumer!);
        open[args!.consumer!] = (open[args!.consumer!] ?? 0) + 1;
        return { id: `watch-${starts.length}`, shared: false, consumers: 1 };
      }
      if (command === "watch_stop") {
        open[args!.consumer!] = (open[args!.consumer!] ?? 0) - 1;
        return 0;
      }
      // A stream that never answers: the consumer stays open until the screen stops it.
      if (command === "watch_poll") return new Promise(() => {});
      if (command === "port_forward_list") return [];
      if (command.startsWith("session_state_")) return quietSession(command);
      throw Error(`Unexpected command ${command}`);
    },
  );
});

const loaded = () => screen.findByRole("cell", { name: "api" });
async function openBoth() {
  render(<App />);
  await loaded();
  fireEvent.doubleClick(screen.getByRole("cell", { name: "api" }));
  await screen.findByRole("heading", { name: "api" });
  fireEvent.click(screen.getByRole("tab", { name: /Pods · / }));
  fireEvent.doubleClick(await screen.findByRole("cell", { name: "web" }));
  await screen.findByRole("heading", { name: "web" });
}
const tab = (name: RegExp) => screen.getByRole("tab", { name });
// The pane of a tab: its host (the panel itself for the list and the tools).
const panelOf = (id: string) => document.getElementById(`${id}-panel`)!;
const panel = (id: string) => panelOf(id).closest<HTMLElement>(".main__detail-host") ?? panelOf(id);
const divider = () => screen.queryByRole("separator");
const body = () => document.querySelector<HTMLElement>(".main__body")!;
const splitButton = () => screen.getByRole("button", { name: "Dividir" });
const live = () => screen.getByRole("checkbox", { name: "Atualização contínua" });
const balance = () => Object.fromEntries(Object.entries(open).filter(([, count]) => count !== 0));

it("with only the list there is nothing to put beside it: the button says so and does nothing", async () => {
  render(<App />);
  await loaded();
  const button = splitButton();
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.getAttribute("title")).toMatch(/Não há outra aba/);
  const reason = document.getElementById(button.getAttribute("aria-describedby")!)!;
  expect(reason.textContent).toMatch(/Abra um objeto na lista primeiro/);
  fireEvent.click(button);
  expect(divider()).toBeNull();
  expect(body().getAttribute("data-split")).toBeNull();
});

it("splitting puts the list beside the selected detail, each pane named by its tab, and undoing it restores one pane", async () => {
  render(<App />);
  await loaded();
  fireEvent.doubleClick(screen.getByRole("cell", { name: "api" }));
  await screen.findByRole("heading", { name: "api" });
  // One pane: the list is hidden behind the detail, no divider.
  expect(panel("namespace-tab").hidden).toBe(true);
  expect(divider()).toBeNull();

  fireEvent.click(splitButton());
  const separator = divider()!;
  expect(body().getAttribute("data-split")).toBe("on");
  expect(panel("namespace-tab").hidden).toBe(false);
  const detailId = tab(/pods\/api/).id;
  expect(panel(detailId).hidden).toBe(false);
  // The list is on the left of the divider and the detail on the right, in the order of the DOM.
  expect(panel("namespace-tab").getAttribute("data-pane")).toBe("left");
  expect(panel(detailId).getAttribute("data-pane")).toBe("right");
  expect(panel("namespace-tab").nextElementSibling).toBe(separator);
  expect(separator.nextElementSibling).toBe(panel(detailId));
  // The tabs: the detail stays selected, the list is marked as the one beside (in words, too).
  expect(tab(/pods\/api/).getAttribute("aria-selected")).toBe("true");
  const side = screen.getByRole("tab", { name: /Pods · .*aberta ao lado/ });
  expect(side.getAttribute("aria-selected")).toBe("false");
  expect(side.closest("[data-side]")).not.toBeNull();
  // Each panel is labelled by its tab, and the splitter names the left pane it controls.
  expect(panelOf(detailId).getAttribute("role")).toBe("tabpanel");
  expect(panelOf(detailId).getAttribute("aria-labelledby")).toBe(detailId);
  expect(separator.getAttribute("aria-controls")).toBe("namespace-tab-panel");
  // A polite announcement tells which two panes are side by side.
  expect(document.querySelector("[data-split-note]")!.textContent).toMatch(
    /Painéis lado a lado: Pods · .* e pods\/api/,
  );

  fireEvent.click(screen.getByRole("button", { name: "Desfazer divisão" }));
  expect(divider()).toBeNull();
  expect(panel("namespace-tab").hidden).toBe(true);
  expect(panel(detailId).hidden).toBe(false);
  expect(panel(detailId).getAttribute("data-pane")).toBeNull();
  expect(document.querySelector("[data-split-note]")!.textContent).toBe("Divisão desfeita.");
  // The keyboard goes back to the selected tab, not to a control that is gone.
  await waitFor(() => expect(document.activeElement).toBe(tab(/pods\/api/)));
});

it("the divider is a splitter: name, value and limits, moved by the arrows, Home and End, never past the limits", async () => {
  await openBoth();
  fireEvent.click(splitButton());
  const separator = divider()!;
  expect(separator.getAttribute("aria-label")).toBe("Divisor entre os painéis");
  expect(separator.getAttribute("aria-orientation")).toBe("vertical");
  expect(separator.getAttribute("tabindex")).toBe("0");
  expect(separator.getAttribute("aria-valuemin")).toBe("30");
  expect(separator.getAttribute("aria-valuemax")).toBe("70");
  expect(separator.getAttribute("aria-valuenow")).toBe("50");
  expect(separator.getAttribute("aria-valuetext")).toBe("Painel da esquerda com 50% da largura");
  expect(document.getElementById("split-divider-help")!.textContent).toMatch(/Setas esquerda/);

  const value = () => separator.getAttribute("aria-valuenow");
  fireEvent.keyDown(separator, { key: "ArrowRight" });
  expect(value()).toBe("55");
  expect(panel("namespace-tab").style.flex).toBe("55 1 0%");
  fireEvent.keyDown(separator, { key: "ArrowLeft" });
  fireEvent.keyDown(separator, { key: "ArrowLeft" });
  expect(value()).toBe("45");
  for (let n = 0; n < 10; n++) fireEvent.keyDown(separator, { key: "ArrowLeft" });
  expect(value()).toBe("30");
  for (let n = 0; n < 12; n++) fireEvent.keyDown(separator, { key: "ArrowRight" });
  expect(value()).toBe("70");
  fireEvent.keyDown(separator, { key: "Home" });
  expect(value()).toBe("30");
  fireEvent.keyDown(separator, { key: "End" });
  expect(value()).toBe("70");
  // The two panes weigh the whole width between them.
  const [left, right] = [
    panel("namespace-tab").style.flex,
    panel(tab(/pods\/web/).id).style.flex,
  ].map((flex) => Number(flex.split(" ")[0]));
  expect(left + right).toBe(100);
  // A key that is not for the divider moves nothing and is not swallowed.
  const handled = fireEvent.keyDown(separator, { key: "a" });
  expect(handled).toBe(true);
  expect(value()).toBe("70");
  expect(fireEvent.keyDown(separator, { key: "ArrowLeft" })).toBe(false);
});

it("dragging the divider follows the pointer inside the limits and stops on release", async () => {
  await openBoth();
  fireEvent.click(splitButton());
  const separator = divider()!;
  vi.spyOn(body(), "getBoundingClientRect").mockReturnValue({
    left: 100,
    width: 800,
    right: 900,
    top: 0,
    bottom: 400,
    height: 400,
    x: 100,
    y: 0,
    toJSON: () => ({}),
  });
  const value = () => separator.getAttribute("aria-valuenow");
  // A move before pressing does nothing.
  fireEvent.pointerMove(separator, { clientX: 300, pointerId: 1 });
  expect(value()).toBe("50");
  fireEvent.pointerDown(separator, { clientX: 340, pointerId: 1 });
  expect(value()).toBe("30");
  fireEvent.pointerMove(separator, { clientX: 580, pointerId: 1 });
  expect(value()).toBe("60");
  fireEvent.pointerMove(separator, { clientX: 5000, pointerId: 1 });
  expect(value()).toBe("70");
  fireEvent.pointerMove(separator, { clientX: -50, pointerId: 1 });
  expect(value()).toBe("30");
  fireEvent.pointerUp(separator, { clientX: -50, pointerId: 1 });
  fireEvent.pointerMove(separator, { clientX: 500, pointerId: 1 });
  expect(value()).toBe("30");
  // A cancelled drag (the pointer was taken away) also ends it.
  fireEvent.pointerDown(separator, { clientX: 500, pointerId: 1 });
  expect(value()).toBe("50");
  fireEvent.pointerCancel(separator, { pointerId: 1 });
  fireEvent.pointerMove(separator, { clientX: 800, pointerId: 1 });
  expect(value()).toBe("50");
});

it("the side tab is picked from a list, selecting it swaps the two, and the ratio is kept", async () => {
  await openBoth();
  // The newest detail (web) is selected; the first split puts the list beside it.
  fireEvent.click(splitButton());
  fireEvent.keyDown(divider()!, { key: "ArrowRight" });
  const pick = screen.getByRole("combobox", { name: "Aba ao lado" });
  expect(within(pick).getAllByRole("option")).toHaveLength(2);
  // Picking the other detail: the list leaves, api sits beside web (left: api, in panel order).
  fireEvent.change(pick, { target: { value: tab(/pods\/api/).id } });
  const apiId = tab(/pods\/api/).id;
  const webId = tab(/pods\/web/).id;
  expect(panel("namespace-tab").hidden).toBe(true);
  expect(panel(apiId).getAttribute("data-pane")).toBe("left");
  expect(panel(webId).getAttribute("data-pane")).toBe("right");
  expect(divider()!.getAttribute("aria-controls")).toBe(`${apiId}-panel`);
  expect(divider()!.getAttribute("aria-valuenow")).toBe("55");
  expect(tab(/pods\/web/).getAttribute("aria-selected")).toBe("true");
  // Selecting the tab that is beside swaps: api becomes the selected one, web the side one.
  fireEvent.click(tab(/pods\/api/));
  expect(tab(/pods\/api/).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: /pods\/web.*aberta ao lado/ })).toBeTruthy();
  expect(divider()).not.toBeNull();
  expect(panel(apiId).hidden).toBe(false);
  expect(panel(webId).hidden).toBe(false);
  // The combobox now lists the other tabs (list and web), and the selected one is not in it.
  const options = within(screen.getByRole("combobox", { name: "Aba ao lado" })).getAllByRole(
    "option",
  );
  expect(options.map((option) => option.textContent)).toEqual([
    expect.stringMatching(/^Pods · /),
    expect.stringMatching(/^pods\/web/),
  ]);
});

it("selecting a tab that is neither pane keeps the side tab and shows the new one in the selected pane", async () => {
  await openBoth();
  fireEvent.click(splitButton()); // web selected, list beside
  fireEvent.click(tab(/pods\/api/)); // another detail selected: the list stays beside
  expect(tab(/pods\/api/).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: /Pods · .*aberta ao lado/ })).toBeTruthy();
  expect(panel(tab(/pods\/web/).id).hidden).toBe(true);
  expect(panel(tab(/pods\/api/).id).hidden).toBe(false);
  expect(panel("namespace-tab").hidden).toBe(false);
});

it("opening an object from the list while split puts it in the side pane and leaves the list selected", async () => {
  render(<App />);
  await loaded();
  fireEvent.doubleClick(screen.getByRole("cell", { name: "api" }));
  await screen.findByRole("heading", { name: "api" });
  fireEvent.click(splitButton()); // api selected, list beside
  // Select the list: now the list is the selected pane and api the one beside it.
  fireEvent.click(screen.getByRole("tab", { name: /Pods · / }));
  expect(screen.getByRole("tab", { name: /Pods · / }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: /pods\/api.*aberta ao lado/ })).toBeTruthy();
  // web opens beside the list, in place of api in the pane; api stays open as a tab.
  fireEvent.doubleClick(screen.getByRole("cell", { name: "web" }));
  await screen.findByRole("heading", { name: "web" });
  expect(screen.getByRole("tab", { name: /Pods · / }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: /pods\/web.*aberta ao lado/ })).toBeTruthy();
  expect(tab(/pods\/api/)).toBeTruthy();
  expect(panel(tab(/pods\/api/).id).hidden).toBe(true);
  expect(panel("namespace-tab").hidden).toBe(false);
  expect(divider()).not.toBeNull();
  // Without a split, opening still takes over the pane, as before.
  fireEvent.click(screen.getByRole("button", { name: "Desfazer divisão" }));
  fireEvent.doubleClick(screen.getByRole("cell", { name: "api" }));
  expect(tab(/pods\/api/).getAttribute("aria-selected")).toBe("true");
  expect(divider()).toBeNull();
});

it("closing the side tab ends the split; closing the selected one keeps the side one when it is not its neighbour", async () => {
  await openBoth();
  fireEvent.click(splitButton()); // web selected, list beside
  fireEvent.click(screen.getByRole("combobox", { name: "Aba ao lado" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Aba ao lado" }), {
    target: { value: tab(/pods\/api/).id },
  });
  // Close the side tab (api): the split ends and web fills the area.
  fireEvent.click(screen.getByRole("button", { name: /Fechar pods\/api/ }));
  expect(divider()).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Aba ao lado" })).toBeNull();
  expect(panel(tab(/pods\/web/).id).hidden).toBe(false);
  expect(panel(tab(/pods\/web/).id).getAttribute("data-pane")).toBeNull();
  // The "Dividir" button is back, and a closed tab never comes back as the side one by itself.
  fireEvent.click(splitButton());
  expect(screen.getByRole("tab", { name: /Pods · .*aberta ao lado/ })).toBeTruthy();
  // Closing the selected tab while the list is beside: the list is the only tab left, no split.
  fireEvent.click(screen.getByRole("button", { name: /Fechar pods\/web/ }));
  expect(divider()).toBeNull();
  expect(screen.getByRole("tab", { name: /Pods · / }).getAttribute("aria-selected")).toBe("true");
  expect(splitButton().getAttribute("aria-disabled")).toBe("true");
});

it("tools such as the kubectl console split too, in the order of the panels", async () => {
  render(<App />);
  await loaded();
  fireEvent.click(screen.getByRole("button", { name: /Console kubectl/ }));
  await screen.findByRole("tab", { name: "Console kubectl" });
  fireEvent.click(splitButton());
  expect(panel("namespace-tab").getAttribute("data-pane")).toBe("left");
  expect(panel("kubectl-tab").getAttribute("data-pane")).toBe("right");
  expect(divider()!.getAttribute("aria-controls")).toBe("namespace-tab-panel");
  expect(screen.getByRole("tab", { name: /Pods · .*aberta ao lado/ })).toBeTruthy();
});

it("each visible tab is one consumer of its stream: both panes live, the hidden ones none, and nothing is opened twice", async () => {
  render(<App />);
  await loaded();
  fireEvent.click(live());
  await waitFor(() => expect(balance()).toEqual({ list: 1 }));
  fireEvent.doubleClick(screen.getByRole("cell", { name: "api" }));
  await screen.findByRole("heading", { name: "api" });
  const apiId = tab(/pods\/api/).id;
  // The detail is selected and the list is hidden: one consumer for the detail, none for the list.
  await waitFor(() => expect(balance()).toEqual({ [`detail:${apiId}`]: 1 }));

  fireEvent.click(splitButton()); // the list returns beside it: two panes, two consumers
  await waitFor(() => expect(balance()).toEqual({ list: 1, [`detail:${apiId}`]: 1 }));
  // Moving the divider or resizing opens and closes nothing.
  const before = starts.length;
  fireEvent.keyDown(divider()!, { key: "ArrowRight" });
  fireEvent.keyDown(divider()!, { key: "End" });
  await act(async () => {});
  expect(starts.length).toBe(before);

  // A second detail in the side pane: the list leaves the screen and its stream with it.
  fireEvent.click(screen.getByRole("tab", { name: /Pods · / }));
  fireEvent.doubleClick(screen.getByRole("cell", { name: "web" }));
  await screen.findByRole("heading", { name: "web" });
  const webId = tab(/pods\/web/).id;
  await waitFor(() => expect(balance()).toEqual({ list: 1, [`detail:${webId}`]: 1 }));
  fireEvent.change(screen.getByRole("combobox", { name: "Aba ao lado" }), {
    target: { value: apiId },
  });
  // Selected: list. Beside: api. The web tab is hidden and has no consumer.
  await waitFor(() => expect(balance()).toEqual({ list: 1, [`detail:${apiId}`]: 1 }));

  // Undoing the split leaves the selected pane only.
  fireEvent.click(screen.getByRole("button", { name: "Desfazer divisão" }));
  await waitFor(() => expect(balance()).toEqual({ list: 1 }));
  // At no point was a consumer open more than once, and nothing is left open at the end.
  expect(Object.values(open).every((count) => count === 0 || count === 1)).toBe(true);
  expect(Object.keys(open).every((consumer) => !consumer.includes("undefined"))).toBe(true);
});

it("the list stays refreshable and searchable while it is the pane beside", async () => {
  render(<App />);
  await loaded();
  fireEvent.doubleClick(screen.getByRole("cell", { name: "api" }));
  await screen.findByRole("heading", { name: "api" });
  const before = invoke.mock.calls.filter(([name]) => name === "list_resources").length;
  fireEvent.click(splitButton());
  // F5 and the search shortcut act on the list because it is on screen.
  fireEvent.keyDown(window, { key: "F5" });
  await waitFor(() =>
    expect(invoke.mock.calls.filter(([name]) => name === "list_resources").length).toBeGreaterThan(
      before,
    ),
  );
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  await waitFor(() =>
    expect(document.activeElement).toBe(document.querySelector(".toolbar__search")),
  );
  // The selected tab did not change: the list was already beside.
  expect(tab(/pods\/api/).getAttribute("aria-selected")).toBe("true");
});

it("the split speaks English with the same controls", async () => {
  preferences = fakePreferences({
    preferences: {
      protection: {},
      forwards: [],
      density: "compact",
      startScreen: "list",
      language: "en",
      theme: "dark",
      aliases: {},
      columns: {},
      shortcuts: {},
      connections: {},
    },
  });
  render(<App />);
  await screen.findByRole("cell", { name: "api" });
  fireEvent.doubleClick(screen.getByRole("cell", { name: "api" }));
  await screen.findByRole("heading", { name: "api" });
  fireEvent.click(screen.getByRole("button", { name: "Split" }));
  const separator = divider()!;
  expect(separator.getAttribute("aria-label")).toBe("Divider between the panes");
  expect(separator.getAttribute("aria-valuetext")).toBe("Left pane at 50% of the width");
  expect(screen.getByRole("combobox", { name: "Side tab" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: /open on the side/ })).toBeTruthy();
  expect(document.querySelector("[data-split-note]")!.textContent).toMatch(
    /Panes side by side: .* and pods\/api/,
  );
  fireEvent.click(screen.getByRole("button", { name: "Undo split" }));
  expect(document.querySelector("[data-split-note]")!.textContent).toBe("Split undone.");
});
