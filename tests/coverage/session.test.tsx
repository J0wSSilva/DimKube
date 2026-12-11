// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import { SessionSection } from "../../src/components/SessionSection";
import { EMPTY_SESSION } from "../../src/lib/session-contract";
import { SESSION_SAVE_DELAY_MS, useSession, type SessionApi } from "../../src/lib/use-session";
import type { ConnectionInfo, ListResourcesRequest, SavedSession } from "../../src/types";
import { fakePreferences } from "./preferences-fake";
import { fakeSession } from "./session-fake";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const connection: ConnectionInfo = {
  id: "run-7",
  name: "dev",
  source: "synthetic/config",
  trusted: false,
  current: true,
};
const key = JSON.stringify(["synthetic/config", "dev"]);

const tab = (name: string, uid: string) => ({
  connection: key,
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team",
  name,
  uid,
});

const saved = (over: Partial<SavedSession> = {}): SavedSession => ({
  ...EMPTY_SESSION,
  selected: [key],
  tabs: [tab("api-0", "uid-0"), tab("api-1", "uid-1")],
  active: { kind: "detail", index: 1 },
  ...over,
});

let store: ReturnType<typeof fakeSession>;
let overrides: Record<string, (args: unknown) => unknown>;
let connections: ConnectionInfo[];

function install(initial?: Parameters<typeof fakeSession>[0]) {
  store = fakeSession(initial);
  const preferences = fakePreferences();
  overrides = {};
  connections = [connection];
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    if (overrides[command]) return overrides[command](args);
    if (command.startsWith("session_state_")) return store.handle(command, args);
    const answer = preferences.handle(command, args);
    if (answer) return answer;
    if (command === "list_connections") return connections;
    if (command === "get_app_config")
      return {
        contextDeadlineSeconds: 30,
        supportedMin: 34,
        supportedMax: 37,
        maxPages: 20,
        pageSize: 500,
      };
    if (command === "list_resources") {
      const request = (args as { request: ListResourcesRequest }).request;
      return request.contexts.map((context) => ({
        context,
        ok: true,
        rows: [],
        error: null,
        partial: false,
        denied: false,
        continuation: null,
      }));
    }
    if (command === "cancel_queries") return;
    throw Error(`Unexpected command ${command}`);
  });
}

const calls = (command: string) => invoke.mock.calls.filter((call) => call[0] === command);

beforeEach(() => {
  localStorage.clear();
  install();
});

afterEach(() => {
  vi.useRealTimers();
});

// --- the hook ----------------------------------------------------------------------------------

it("reads the saved session once, even when effects run twice", async () => {
  install({ session: saved() });
  const { result } = renderHook(() => useSession(), { wrapper: StrictMode });
  const first = await act(() => result.current.load());
  const second = await act(() => result.current.load());
  expect(first?.session.tabs).toHaveLength(2);
  expect(second).toBe(first);
  expect(calls("session_state_get")).toHaveLength(1);
});

it("says nothing was saved when the read fails, and never throws", async () => {
  overrides.session_state_get = () => {
    throw "disk";
  };
  const { result } = renderHook(() => useSession());
  expect(await act(() => result.current.load())).toBeNull();
  expect(result.current.remember).toBe(true);
});

it("writes only the newest of a burst of changes, a moment after the last one", async () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useSession());
  act(() => {
    result.current.save(saved({ kind: "pods" }));
    result.current.save(saved({ kind: "jobs" }));
    result.current.save(saved({ kind: "deployments" }));
  });
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS - 1));
  expect(calls("session_state_save")).toHaveLength(0);
  await act(() => vi.advanceTimersByTimeAsync(2));
  expect(calls("session_state_save")).toEqual([
    ["session_state_save", { session: saved({ kind: "deployments" }) }],
  ]);
  // The same screen again writes nothing.
  act(() => result.current.save(saved({ kind: "deployments" })));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  expect(calls("session_state_save")).toHaveLength(1);
});

it("does not write back what it just read unchanged, and does write a cleaned-up one", async () => {
  vi.useFakeTimers();
  install({ session: saved() });
  const { result } = renderHook(() => useSession());
  await act(() => result.current.load());
  act(() => result.current.save(saved()));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  expect(calls("session_state_save")).toHaveLength(0);

  // A file with entries that were left out is rewritten without them.
  install({ session: saved(), dropped: 2 });
  const dirty = renderHook(() => useSession());
  await act(() => dirty.result.current.load());
  act(() => dirty.result.current.save(saved()));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  expect(calls("session_state_save")).toHaveLength(1);
});

it("writes at once when the page is hidden, so the last change is not lost on closing", async () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useSession());
  act(() => result.current.save(saved({ kind: "jobs" })));
  await act(async () => {
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(calls("session_state_save")).toHaveLength(1);
  // Nothing is left on the timer to write twice.
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  expect(calls("session_state_save")).toHaveLength(1);
});

it("shows a failed write, tries the same screen again, and clears the notice on success", async () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useSession());
  store.failing = true;
  act(() => result.current.save(saved()));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  expect(result.current.saveFailed).toBe(true);
  store.failing = false;
  act(() => result.current.save(saved()));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  expect(result.current.saveFailed).toBe(false);
  expect(store.view.session).toEqual(saved());
});

it("turns the memory off at once, writes nothing while off, and starts again from what is shown", async () => {
  vi.useFakeTimers();
  install({ session: saved() });
  const { result } = renderHook(() => useSession());
  await act(() => result.current.load());
  act(() => result.current.save(saved({ kind: "jobs" })));
  await act(async () => {
    await result.current.setRemember(false);
  });
  expect(result.current.remember).toBe(false);
  expect(store.view.session).toEqual(EMPTY_SESSION);
  // What was waiting to be written died with the switch.
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  expect(calls("session_state_save")).toHaveLength(0);
  act(() => result.current.save(saved({ kind: "jobs" })));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  expect(calls("session_state_save")).toHaveLength(0);

  await act(async () => {
    await result.current.setRemember(true);
  });
  expect(result.current.remember).toBe(true);
  act(() => result.current.save(saved({ kind: "jobs" })));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  expect(store.view.session.kind).toBe("jobs");
});

it("a write that comes while the switch is still on its way waits for it", async () => {
  vi.useFakeTimers();
  install({ remember: false });
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const real = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    if (command === "session_state_remember") await gate;
    return real(command, args);
  });
  const { result } = renderHook(() => useSession());
  await act(() => result.current.load());
  let done = Promise.resolve();
  act(() => {
    done = result.current.setRemember(true);
    result.current.save(saved({ kind: "jobs" }));
  });
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  // The backend has not turned it on yet: nothing may be written as a no-op and then forgotten.
  expect(calls("session_state_save")).toHaveLength(0);
  release();
  await act(async () => {
    await done;
  });
  await act(() => vi.advanceTimersByTimeAsync(10));
  expect(store.view.session.kind).toBe("jobs");
});

it("shows what the backend really has when switching the memory fails", async () => {
  overrides.session_state_remember = () => {
    throw "disk";
  };
  const { result } = renderHook(() => useSession());
  await act(async () => {
    await result.current.setRemember(false);
  });
  expect(result.current.remember).toBe(true);
  expect(result.current.saveFailed).toBe(true);
  // Even the read-back can fail: the choice stays on screen and the notice says it may be lost.
  overrides.session_state_get = () => {
    throw "disk";
  };
  await act(async () => {
    await result.current.setRemember(false);
  });
  expect(result.current.remember).toBe(false);
  expect(result.current.saveFailed).toBe(true);
});

it("keeps the problem the backend told about the saved file", async () => {
  install({ problem: { kind: "newer", message: "Veio de uma versão mais nova." } });
  const { result } = renderHook(() => useSession());
  await act(() => result.current.load());
  expect(result.current.problem?.kind).toBe("newer");
});

// --- the section in Preferences ----------------------------------------------------------------

const api = (over: Partial<SessionApi> = {}): SessionApi => ({
  remember: true,
  saveFailed: false,
  problem: null,
  load: async () => null,
  save: () => {},
  flush: async () => {},
  setRemember: vi.fn(async () => {}),
  ...over,
});

it("explains what is kept and what is not, and offers the switch", () => {
  const setRemember = vi.fn(async () => {});
  render(<SessionSection session={api({ setRemember })} />);
  expect(screen.getByRole("checkbox", { name: /Lembrar as abas/ })).toHaveProperty("checked", true);
  expect(screen.getByText(/Nada é consultado ao restaurar/)).toBeTruthy();
  expect(screen.getByText(/identidade de cada objeto/)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  expect(setRemember).toHaveBeenCalledWith(false);
});

it("says when the memory is off and tells about problems", () => {
  const { rerender } = render(<SessionSection session={api({ remember: false })} />);
  expect(screen.getByText(/A memória está desligada/)).toBeTruthy();
  rerender(
    <SessionSection
      session={api({ problem: { kind: "unreadable", message: "O arquivo estava ilegível." } })}
    />,
  );
  expect(screen.getByRole("alert").textContent).toBe("O arquivo estava ilegível.");
  rerender(<SessionSection session={api({ saveFailed: true })} />);
  expect(screen.getByRole("alert").textContent).toBe(
    "Não foi possível guardar a sessão neste computador.",
  );
});

// --- the whole app ---------------------------------------------------------------------------------

const tabNames = () => screen.queryAllByRole("tab").map((element) => element.textContent ?? "");

it("puts the tabs back in order with the same one in front, asking nothing of any cluster", async () => {
  install({ session: saved({ kind: "deployments" }) });
  render(<App />);
  await waitFor(() => expect(tabNames()).toHaveLength(3));
  expect(tabNames()[1]).toMatch(/pods\/api-0/);
  expect(tabNames()[2]).toMatch(/pods\/api-1/);
  const front = screen.getAllByRole("tab").find((element) => element.ariaSelected === "true");
  expect(front?.textContent).toMatch(/pods\/api-1/);
  expect(screen.getByRole("heading", { name: "api-1" })).toBeTruthy();
  expect(screen.getAllByText(/Aba restaurada da execução anterior/).length).toBeGreaterThan(0);
  expect(screen.getByRole("button", { name: /Deployments/ }).getAttribute("aria-current")).toBe(
    "page",
  );
  for (const command of [
    "list_resources",
    "list_custom_resources",
    "get_resource_detail",
    "watch_start",
    "kubectl_run",
  ])
    expect(calls(command)).toHaveLength(0);
  // What was read is not written back unchanged.
  await new Promise((resolve) => setTimeout(resolve, SESSION_SAVE_DELAY_MS * 2));
  expect(calls("session_state_save")).toHaveLength(0);
});

it("matches the saved connection by source and name, whatever id it has in this run", async () => {
  install({
    session: saved({ tabs: [tab("api-0", "uid-0")], active: { kind: "detail", index: 0 } }),
  });
  connections = [{ ...connection, id: "run-99" }];
  render(<App />);
  await waitFor(() => expect(tabNames()).toHaveLength(2));
  expect(screen.getByText("ConnectionId").nextElementSibling?.textContent).toBe("run-99");
  expect(screen.queryByText(/não puderam ser restaurados/)).toBeNull();
});

it("counts what could not come back, and lets the person dismiss the notice", async () => {
  const ghost = JSON.stringify(["gone/config", "ghost"]);
  install({
    dropped: 1,
    session: saved({
      selected: [key, ghost],
      tabs: [tab("api-0", "uid-0"), { ...tab("lost", "uid-9"), connection: ghost }],
      active: { kind: "detail", index: 1 },
    }),
  });
  render(<App />);
  expect(
    await screen.findByText(/3 itens da sessão anterior não puderam ser restaurados/),
  ).toBeTruthy();
  expect(tabNames()).toHaveLength(2);
  // The tab that had the focus is gone: the table has it.
  expect(
    screen.getAllByRole("tab").find((element) => element.ariaSelected === "true")?.textContent,
  ).toMatch(/Pods/);
  fireEvent.click(screen.getByRole("button", { name: "Dispensar" }));
  expect(screen.queryByText(/não puderam ser restaurados/)).toBeNull();
  // The next write is the cleaned-up session.
  await waitFor(() => expect(store.saves.length).toBeGreaterThan(0));
  expect(store.view.session.tabs).toHaveLength(1);
});

it("opens as on a first run when the saved session cannot be read", async () => {
  overrides.session_state_get = () => {
    throw "disk";
  };
  render(<App />);
  expect(await screen.findByRole("button", { name: "Confiar e conectar" })).toBeTruthy();
  expect(tabNames()).toHaveLength(1);
});

it("a session of another shape from the backend is ignored", async () => {
  overrides.session_state_get = () => ({ remember: true, session: { tabs: "x" } });
  render(<App />);
  expect(await screen.findByRole("button", { name: "Confiar e conectar" })).toBeTruthy();
  expect(tabNames()).toHaveLength(1);
});

it("does not put anything back while the memory is off", async () => {
  install({ remember: false, session: saved() });
  render(<App />);
  expect(await screen.findByRole("button", { name: "Confiar e conectar" })).toBeTruthy();
  expect(tabNames()).toHaveLength(1);
});

it("never writes before the saved session was put back, and writes what the person does after", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  install({ session: saved({ active: { kind: "list" } }) });
  render(<App />);
  await waitFor(() => expect(tabNames()).toHaveLength(3));
  fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  await waitFor(() => expect(store.saves.length).toBeGreaterThan(0));
  // The first thing ever written already has the restored tabs: nothing was erased on the way.
  expect(store.saves[0].tabs).toHaveLength(2);
  expect(store.saves[0].kind).toBe("jobs");
  expect(store.saves[0].selected).toEqual([key]);
});

it("a kubeconfig that cannot be read never erases the saved tabs", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  install({ session: saved() });
  overrides.list_connections = () => {
    throw "kubeconfig ilegível";
  };
  render(<App />);
  await screen.findByText(/kubeconfig ilegível/);
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 3));
  expect(store.saves).toEqual([]);
  expect(store.view.session.tabs).toHaveLength(2);
});

it("a session saved when Preferences were a tab still restores, with no Preferences tab or dialog, and the next save drops it", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  install({
    session: saved({ tools: ["preferences"], active: { kind: "tool", name: "preferences" } }),
  });
  render(<App />);
  await waitFor(() => expect(tabNames()).toHaveLength(3));
  expect(tabNames().some((name) => name === "Preferências")).toBe(false);
  expect(screen.queryByRole("dialog")).toBeNull();
  // The list is in front, as for any session whose active tab is gone.
  const front = screen.getAllByRole("tab").find((element) => element.ariaSelected === "true");
  expect(front?.textContent).toMatch(/Pods/);
  fireEvent.click(screen.getByRole("button", { name: /Fechar pods\/api-0/ }));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  await waitFor(() => expect(store.view.session.tabs.map((item) => item.name)).toEqual(["api-1"]));
  expect(store.view.session.tools).toEqual([]);
  expect(store.view.session.active).toEqual({ kind: "list" });
});

it("closing a restored tab is remembered, and the Preferences dialog has the switch", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  install({ session: saved() });
  render(<App />);
  await waitFor(() => expect(tabNames()).toHaveLength(3));
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  expect(screen.getByRole("checkbox", { name: /Lembrar as abas/ })).toHaveProperty("checked", true);
  fireEvent.click(screen.getByRole("button", { name: "Fechar Preferências" }));
  fireEvent.click(screen.getByRole("button", { name: /Fechar pods\/api-0/ }));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  await waitFor(() => expect(store.view.session.tabs.map((item) => item.name)).toEqual(["api-1"]));
  expect(store.view.session.active).toEqual({ kind: "detail", index: 0 });
  // Opening the dialog is never saved: it is not part of the session.
  expect(store.view.session.tools).toEqual([]);
});

it("an empty list of connections never erases the saved tabs", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  install({ session: saved() });
  connections = [];
  render(<App />);
  await waitFor(() => expect(calls("list_connections")).toHaveLength(1));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 3));
  expect(store.saves).toEqual([]);
  expect(store.view.session.tabs).toHaveLength(2);
});

it("keeps the problem told about the saved file after the first write, so it can be read", async () => {
  vi.useFakeTimers();
  install({ problem: { kind: "unreadable", message: "O arquivo estava ilegível." } });
  const { result } = renderHook(() => useSession());
  await act(() => result.current.load());
  act(() => result.current.save(saved()));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 2));
  expect(store.saves).toHaveLength(1);
  expect(result.current.saveFailed).toBe(false);
  expect(result.current.problem?.message).toBe("O arquivo estava ilegível.");
});
