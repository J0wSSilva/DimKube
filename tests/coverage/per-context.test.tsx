// @vitest-environment jsdom
// The table is filled context by context. Each context asks for itself, each answer
// is applied when it arrives, a slow cluster holds nobody back, and giving up ends every request.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import type { ConnectionInfo, ContextResult, ListResourcesRequest } from "../../src/types";
import { fakePreferences } from "./preferences-fake";
import { quietSession } from "./session-fake";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const connection = (id: string, name: string): ConnectionInfo => ({
  id,
  name,
  source: `${id}/config`,
  trusted: true,
  current: id === "a",
});
const contexts = [connection("a", "dev"), connection("b", "prod"), connection("c", "stage")];

const podRow = (context: string, name: string) => ({
  uid: `${context}-${name}`,
  name,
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
    name,
    uid: `${context}-${name}`,
  },
});
const answer = (context: string, patch: Partial<ContextResult> = {}): ContextResult => ({
  context,
  ok: true,
  rows: [podRow(context, `pod-${context}`)],
  error: null,
  partial: false,
  denied: false,
  continuation: null,
  ...patch,
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

type Held = ReturnType<typeof deferred<ContextResult[]>>;
let held: Record<string, Held>;
let listHandler: (request: ListResourcesRequest) => Promise<ContextResult[]> | ContextResult[];
let versionHandler: (context: string) => unknown;
let preferences: ReturnType<typeof fakePreferences>;

/** Makes the next list of `context` wait until the test settles it. */
function hold(context: string) {
  const entry = deferred<ContextResult[]>();
  held[context] = entry;
  return entry;
}

beforeEach(() => {
  invoke.mockReset();
  preferences = fakePreferences();
  held = {};
  listHandler = (request) => request.contexts.map((context) => answer(context));
  versionHandler = (context) => ({
    context,
    gitVersion: "v1.35.1",
    major: "1",
    minor: "35",
    supported: true,
  });
  invoke.mockImplementation(
    async (command: string, args?: { request?: ListResourcesRequest; context?: string }) => {
      const saved = preferences.handle(command, args);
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
      if (command === "get_cluster_version") return versionHandler(args!.context!);
      if (command === "list_resources") {
        const request = args!.request!;
        const waiting = held[request.contexts[0]];
        if (waiting && request.kind === "pods") {
          delete held[request.contexts[0]];
          return waiting.promise;
        }
        return listHandler(request);
      }
      if (command === "cancel_queries") return;
      if (command.startsWith("session_state_")) return quietSession(command);
      throw Error(`Unexpected command ${command}`);
    },
  );
});

const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);
const listed = () =>
  calls("list_resources").map(
    ([, args]) => args as { ticket: unknown; request: ListResourcesRequest },
  );

const contextMenu = () =>
  within(screen.getByRole("heading", { name: "Contextos" }).closest("section")!);
function toggleContextMenu() {
  const trigger = contextMenu()
    .getAllByRole("button")
    .find((button) => button.hasAttribute("aria-expanded"))!;
  fireEvent.click(trigger);
}
async function selectAll() {
  toggleContextMenu();
  fireEvent.click(contextMenu().getByRole("button", { name: /^prod/ }));
  fireEvent.click(contextMenu().getByRole("button", { name: /^stage/ }));
  toggleContextMenu();
}
const cell = (name: string) => screen.queryByRole("cell", { name });

it("asks for each context by itself, all under the same ticket, never for the three together", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "pod-a" });
  await selectAll();
  await screen.findByRole("cell", { name: "pod-c" });
  const pods = listed().filter(({ request }) => request.kind === "pods");
  expect(pods.every(({ request }) => request.contexts.length === 1)).toBe(true);
  // The last query is the one for the three contexts: three requests, one ticket.
  const last = pods.slice(-3);
  expect(last.map(({ request }) => request.contexts[0]).sort()).toEqual(["a", "b", "c"]);
  expect(new Set(last.map(({ ticket }) => JSON.stringify(ticket))).size).toBe(1);
  expect(screen.getByText(/3 itens carregados em/)).toBeTruthy();
});

it("shows the contexts that answered while a slow one is still pending, and names the slow one", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "pod-a" });
  const slow = hold("b");
  await selectAll();
  // dev and stage answer at once: their rows are on screen although prod has not answered.
  await screen.findByRole("cell", { name: "pod-c" });
  expect(cell("pod-a")).toBeTruthy();
  expect(cell("pod-b")).toBeNull();
  const waiting = document.querySelector(".context-waiting")!;
  expect(waiting.textContent).toContain("Ainda aguardando: prod");
  expect(screen.getByText(/Consultando… 2 de 3 contextos já responderam/)).toBeTruthy();
  expect(document.querySelector("[role=status].sr-only")?.textContent).toContain("prod");
  // The slow one answers: its rows join the others and the notice goes away.
  await act(async () => slow.resolve([answer("b")]));
  await screen.findByRole("cell", { name: "pod-b" });
  expect(document.querySelector(".context-waiting")).toBeNull();
  expect(screen.getByText(/3 itens carregados em/)).toBeTruthy();
  expect(cell("pod-a") && cell("pod-c")).toBeTruthy();
});

it("a context that fails shows its own notice at once and does not touch the rows of the others", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "pod-a" });
  const slow = hold("b");
  listHandler = (request) =>
    request.contexts.map((context) =>
      context === "c"
        ? answer(context, { ok: false, rows: [], error: "Sem acesso ao cluster." })
        : answer(context),
    );
  await selectAll();
  await screen.findByText("Sem acesso ao cluster.");
  expect(cell("pod-a")).toBeTruthy();
  expect(document.querySelector(".context-waiting")?.textContent).toContain("prod");
  await act(async () => slow.reject(new Error("rede caiu")));
  await waitFor(() => expect(document.querySelector(".context-waiting")).toBeNull());
  // Both failures are shown, each with its own message, and dev's row is still there.
  expect(screen.getByText("Sem acesso ao cluster.")).toBeTruthy();
  expect(screen.getByText(/rede caiu/)).toBeTruthy();
  expect(cell("pod-a")).toBeTruthy();
});

it("keeps the skeleton until the first context answers, then the table", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "pod-a" });
  const a = hold("a");
  const b = hold("b");
  const c = hold("c");
  await selectAll();
  await waitFor(() => expect(document.querySelector(".context-waiting")).not.toBeNull());
  expect(document.querySelector(".context-waiting")?.textContent).toContain("Aguardando:");
  expect(screen.queryByRole("cell", { name: /pod-/ })).toBeNull();
  expect(screen.getByText("Consultando…")).toBeTruthy();
  await act(async () => c.resolve([answer("c")]));
  await screen.findByRole("cell", { name: "pod-c" });
  expect(document.querySelector(".context-waiting")?.textContent).toContain("Ainda aguardando");
  await act(async () => {
    a.resolve([answer("a")]);
    b.resolve([answer("b")]);
  });
  await waitFor(() => expect(document.querySelector(".context-waiting")).toBeNull());
  expect(screen.getByText(/3 itens carregados em/)).toBeTruthy();
});

it("the table does not wait for the cluster versions", async () => {
  const gate = deferred<unknown>();
  versionHandler = () => gate.promise;
  render(<App />);
  await screen.findByRole("cell", { name: "pod-a" });
  expect(document.querySelector(".context-waiting")).toBeNull();
  expect(calls("get_cluster_version").length).toBeGreaterThan(0);
  gate.resolve({ context: "a", gitVersion: "v1.35.1", major: "1", minor: "35", supported: true });
});

it("a version that arrives after the selection changed is dropped, and the lists still show", async () => {
  const old = deferred<unknown>();
  let first = true;
  versionHandler = (context) => {
    if (first) {
      first = false;
      return old.promise;
    }
    return { context, gitVersion: "v1.35.1", major: "1", minor: "35", supported: true };
  };
  render(<App />);
  await screen.findByRole("cell", { name: "pod-a" });
  await selectAll();
  await screen.findByRole("cell", { name: "pod-c" });
  await act(async () =>
    old.resolve({ context: "a", gitVersion: "v1.1.0", major: "1", minor: "1", supported: false }),
  );
  expect(screen.queryByText(/v1.1.0/)).toBeNull();
  expect(cell("pod-a")).toBeTruthy();
});

it("giving up on the wait ends every open request at once and marks only the silent contexts", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "pod-a" });
  const b = hold("b");
  const c = hold("c");
  await selectAll();
  await waitFor(() =>
    expect(document.querySelector(".context-waiting")?.textContent).toContain("prod, stage"),
  );
  await screen.findByRole("cell", { name: "pod-a" });
  const before = listed()
    .filter(({ request }) => request.kind === "pods")
    .slice(-3);
  const cancelsBefore = calls("cancel_queries").length;
  fireEvent.click(screen.getByRole("button", { name: "Cancelar espera" }));
  // One cancellation with a newer ticket reaches the three requests of the query.
  const cancels = calls("cancel_queries");
  expect(cancels.length).toBe(cancelsBefore + 1);
  const ticket = cancels[cancels.length - 1][1].ticket as { lane: string; generation: number };
  expect(ticket.lane).toBe("foreground");
  expect(ticket.generation).toBeGreaterThan(
    (before[0].ticket as { generation: number }).generation,
  );
  await waitFor(() => expect(document.querySelector(".context-waiting")).toBeNull());
  expect(cell("pod-a")).toBeTruthy();
  const notices = screen.getAllByText(/Consulta cancelada/);
  expect(notices.length).toBe(2);
  // Answers that come back later are from a query that no longer exists.
  await act(async () => {
    b.resolve([answer("b")]);
    c.reject(new Error("tarde demais"));
  });
  expect(cell("pod-b")).toBeNull();
  expect(screen.queryByText(/tarde demais/)).toBeNull();
  expect(screen.getAllByText(/Consulta cancelada/).length).toBe(2);
});

it("a newer selection ends the waiting query and ignores its late answers", async () => {
  render(<App />);
  await screen.findByRole("cell", { name: "pod-a" });
  const b = hold("b");
  await selectAll();
  await waitFor(() => expect(document.querySelector(".context-waiting")).not.toBeNull());
  const cancelsBefore = calls("cancel_queries").length;
  // Back to a single context: the query for the three is replaced.
  toggleContextMenu();
  fireEvent.click(contextMenu().getByRole("button", { name: /^prod/ }));
  fireEvent.click(contextMenu().getByRole("button", { name: /^stage/ }));
  expect(calls("cancel_queries").length).toBeGreaterThan(cancelsBefore);
  await act(async () => b.resolve([answer("b")]));
  await waitFor(() => expect(document.querySelector(".context-waiting")).toBeNull());
  expect(cell("pod-b")).toBeNull();
});

it("a cancelled next-page load keeps the pages already held and says why", async () => {
  listHandler = (request) =>
    request.cursors && request.cursors.a
      ? new Promise<ContextResult[]>(() => {})
      : request.contexts.map((context) =>
          answer(context, context === "a" ? { continuation: "token-a", partial: true } : {}),
        );
  render(<App />);
  await screen.findByRole("cell", { name: "pod-a" });
  fireEvent.click(screen.getByRole("button", { name: "Carregar próxima página" }));
  await waitFor(() => expect(document.querySelector(".context-waiting")).not.toBeNull());
  const page = listed().filter(({ request }) => request.cursors?.a === "token-a");
  expect(page).toHaveLength(1);
  // Only the context that has a cursor is asked, with only its own cursor.
  expect(page[0].request.contexts).toEqual(["a"]);
  expect(page[0].request.cursors).toEqual({ a: "token-a" });
  fireEvent.click(screen.getByRole("button", { name: "Cancelar espera" }));
  await waitFor(() => expect(document.querySelector(".context-waiting")).toBeNull());
  expect(cell("pod-a")).toBeTruthy();
  expect(screen.getByText(/Consulta cancelada/)).toBeTruthy();
});
