// @vitest-environment jsdom
// The whole screen. The context `dev` is marked protected; the sidebar's terminal shortcut
// and the creation tab are blocked with the reason in words, unlocking enables them at once, and
// locking again (or an unlock that runs out) blocks them again. Nothing is sent to a cluster.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import { WriteButton } from "../../src/components/WriteBlock";
import { useProtection } from "../../src/lib/use-protection";
import { WriteGuardProvider, useWriteBlock } from "../../src/lib/write-guard-context";
import type { ConnectionInfo, ListResourcesRequest } from "../../src/types";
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
const contexts = [connection("a", "dev", "one/config"), connection("b", "prod", "two/config")];
const DEV = key("one/config", "dev");

let backend: ReturnType<typeof fakePreferences>;

beforeEach(() => {
  invoke.mockReset();
  backend = fakePreferences();
  backend.state.preferences.protection[DEV] = "protected";
  backend.guard.ids = { [DEV]: "a" };
  invoke.mockImplementation(async (command: string, args?: { request?: ListResourcesRequest }) => {
    const saved = backend.handle(command, args);
    if (saved !== undefined) return saved;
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
    if (command === "list_resources")
      return args!.request!.contexts.map((context) => ({
        context,
        ok: true,
        rows: [],
        error: null,
        partial: false,
        denied: false,
        continuation: null,
      }));
    if (command === "cancel_queries") return;
    if (command === "ping") return "pong";
    if (command.startsWith("session_state_")) return quietSession(command);
    throw Error(`Unexpected command ${command}`);
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const calls = (command: string) =>
  invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);

const blocked = (item: HTMLElement) => item.getAttribute("aria-disabled") === "true";

async function protectionSection() {
  const summary = await screen.findByText("Proteção de contextos");
  fireEvent.click(summary);
  const details = summary.closest("details")!;
  await within(details).findByRole("combobox", { name: "Proteção de dev" });
  return details;
}

it("the terminal shortcut of a locked context is off with the reason, on when unlocked, off when locked again", async () => {
  render(<App />);
  const shortcut = await screen.findByRole("button", { name: "Terminal em dev" });
  await waitFor(() => expect(blocked(shortcut)).toBe(true));
  const reason = document.getElementById(shortcut.getAttribute("aria-describedby")!)!;
  expect(reason.textContent).toMatch(/^Bloqueado: o contexto dev está protegido\./);
  expect(reason.textContent).toContain("Proteção de contextos");
  fireEvent.click(shortcut);
  // No terminal was asked for: no tab, no command.
  expect(screen.queryByRole("tab", { name: /Terminal/ })).toBeNull();

  const details = await protectionSection();
  fireEvent.click(await within(details).findByRole("button", { name: "Desbloquear dev" }));
  await waitFor(() => expect(calls("protection_unlock")).toHaveLength(1));
  // Unlocking enables the control at once, and the reason is gone.
  await waitFor(() =>
    expect(blocked(screen.getByRole("button", { name: "Terminal em dev" }))).toBe(false),
  );
  expect(document.querySelector(".terminal-shortcuts .write-block")).toBeNull();

  fireEvent.click(within(details).getByRole("button", { name: "Bloquear dev de novo" }));
  await waitFor(() =>
    expect(blocked(screen.getByRole("button", { name: "Terminal em dev" }))).toBe(true),
  );
});

function Gate() {
  const block = useWriteBlock("a");
  return (
    <WriteButton block={block} onClick={() => invoke("write_probe")}>
      Escrever
    </WriteButton>
  );
}
function Screen({ marks }: { marks: string }) {
  const guard = useProtection(marks);
  return (
    <WriteGuardProvider protection={guard.byId} labels={{ a: "dev" }}>
      <Gate />
    </WriteGuardProvider>
  );
}
const unlockedFor = (seconds: number | null) => [
  { connectionId: "a", mode: "protected", unlockedSeconds: seconds },
];

it("an unlock that runs out blocks the control again at its end, with no reload and no click", async () => {
  vi.useFakeTimers();
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => {
    if (command === "protection_status") return unlockedFor(90);
    return undefined;
  });
  render(<Screen marks="k" />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const write = () => screen.getByRole("button", { name: "Escrever" });
  expect(blocked(write())).toBe(false);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(89_000);
  });
  expect(blocked(write())).toBe(false);
  // The backend now says locked, as it will at that instant.
  invoke.mockImplementation(async (command: string) =>
    command === "protection_status" ? unlockedFor(null) : undefined,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_100);
  });
  expect(blocked(write())).toBe(true);
  fireEvent.click(write());
  expect(calls("write_probe")).toEqual([]);
  // Staying blocked: more time never unlocks it.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(blocked(write())).toBe(true);
});

it("the block is read at the end of the unlock, not up to a second later", async () => {
  vi.useFakeTimers();
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) =>
    command === "protection_status" ? unlockedFor(2) : undefined,
  );
  render(<Screen marks="k" />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const write = () => screen.getByRole("button", { name: "Escrever" });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_900);
  });
  expect(blocked(write())).toBe(false);
  invoke.mockImplementation(async (command: string) =>
    command === "protection_status" ? unlockedFor(null) : undefined,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120);
  });
  expect(blocked(write())).toBe(true);
});

it("a read-only context is blocked and never offers an unlock", async () => {
  backend.state.preferences.protection[DEV] = "readonly";
  render(<App />);
  const shortcut = await screen.findByRole("button", { name: "Terminal em dev" });
  await waitFor(() => expect(blocked(shortcut)).toBe(true));
  const reason = document.getElementById(shortcut.getAttribute("aria-describedby")!)!;
  expect(reason.textContent).toContain("está em somente leitura");
  const details = await protectionSection();
  expect(within(details).queryByRole("button", { name: /Desbloquear/ })).toBeNull();
  expect(blocked(screen.getByRole("button", { name: "Terminal em dev" }))).toBe(true);
});

it("a context that is not marked has no block and no note", async () => {
  delete backend.state.preferences.protection[DEV];
  render(<App />);
  const shortcut = await screen.findByRole("button", { name: "Terminal em dev" });
  await protectionSection();
  expect(blocked(shortcut)).toBe(false);
  expect(document.querySelector(".write-block")).toBeNull();
});

it("the creation tab says the chosen context is blocked, and marks it in the list", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Novo recurso" }));
  const chooser = await screen.findByLabelText("Contexto do novo recurso");
  await waitFor(() =>
    expect(within(chooser).getByRole("option", { name: "dev (bloqueado)" })).toBeTruthy(),
  );
  const note = await screen.findAllByText(/^Bloqueado: o contexto dev está protegido\./);
  expect(note.length).toBeGreaterThan(0);
  expect(invoke.mock.calls.some(([name]) => name === "create_resource")).toBe(false);
});
