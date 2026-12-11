// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import { Modal } from "../../src/components/Modal";
import type { ConnectionInfo, ListResourcesRequest } from "../../src/types";
import { fakePreferences } from "./preferences-fake";
import { fakeSession, quietSession } from "./session-fake";
import { SESSION_SAVE_DELAY_MS } from "../../src/lib/use-session";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

// --- the component on its own ----------------------------------------------------------------------

function Host({ fallback }: { fallback?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        abrir
      </button>
      <span id="elsewhere" tabIndex={-1}>
        outro lugar
      </span>
      {open && (
        <Modal title="Ajustes" onClose={() => setOpen(false)} fallbackFocus={fallback}>
          <button type="button">primeiro</button>
          <input aria-label="campo" />
          <button type="button" disabled>
            desligado
          </button>
          <div hidden>
            <button type="button">escondido</button>
          </div>
          <button type="button">ultimo</button>
        </Modal>
      )}
    </div>
  );
}

const dialog = () => screen.getByRole("dialog", { name: "Ajustes" });

it("is a modal dialog named by its title, with the focus on the dialog itself", () => {
  render(<Host />);
  fireEvent.click(screen.getByRole("button", { name: "abrir" }));
  expect(dialog().getAttribute("aria-modal")).toBe("true");
  expect(screen.getByRole("heading", { name: "Ajustes" })).toBeTruthy();
  expect(document.activeElement).toBe(dialog());
});

it("holds the focus: Tab goes from the last control to the first and Shift+Tab the other way, skipping what cannot take it", () => {
  render(<Host />);
  fireEvent.click(screen.getByRole("button", { name: "abrir" }));
  const first = screen.getByRole("button", { name: "Fechar Ajustes" });
  const last = screen.getByRole("button", { name: "ultimo" });
  // The header button comes first, then the body; the disabled and the hidden ones are not stops.
  const tab = (shiftKey: boolean) => {
    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey,
      bubbles: true,
      cancelable: true,
    });
    document.activeElement!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  last.focus();
  expect(tab(false)).toBe(true);
  expect(document.activeElement).toBe(first);
  expect(tab(true)).toBe(true);
  expect(document.activeElement).toBe(last);
  // From the dialog itself, Shift+Tab also goes to the last; Tab in the middle is left to the browser.
  dialog().focus();
  expect(tab(true)).toBe(true);
  expect(document.activeElement).toBe(last);
  screen.getByRole("textbox", { name: "campo" }).focus();
  expect(tab(false)).toBe(false);
});

it("brings the focus back when something outside takes it", () => {
  render(<Host />);
  fireEvent.click(screen.getByRole("button", { name: "abrir" }));
  document.getElementById("elsewhere")!.focus();
  expect(document.activeElement).toBe(dialog());
});

it("Escape closes it and the focus goes back to what had it; a handled Escape does not close it", () => {
  render(<Host />);
  const opener = screen.getByRole("button", { name: "abrir" });
  opener.focus();
  fireEvent.click(opener);
  const field = screen.getByRole("textbox", { name: "campo" });
  field.addEventListener("keydown", (event) => event.preventDefault());
  fireEvent.keyDown(field, { key: "Escape" });
  expect(screen.queryByRole("dialog")).not.toBeNull();
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it("still answers Escape and Tab when the control that had the focus is gone and the focus fell to the page", () => {
  render(<Host />);
  const opener = screen.getByRole("button", { name: "abrir" });
  opener.focus();
  fireEvent.click(opener);
  const gone = screen.getByRole("button", { name: "primeiro" });
  gone.focus();
  gone.remove();
  expect(document.activeElement).toBe(document.body);
  const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  document.body.dispatchEvent(tab);
  expect(tab.defaultPrevented).toBe(true);
  expect(dialog().contains(document.activeElement)).toBe(true);
  (document.activeElement as HTMLElement).blur();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("closes with its button and with a click on the backdrop, but not with a click inside or a drag that ends on it", () => {
  render(<Host />);
  fireEvent.click(screen.getByRole("button", { name: "abrir" }));
  const backdrop = dialog().parentElement!;
  fireEvent.click(dialog());
  expect(screen.queryByRole("dialog")).not.toBeNull();
  // Pressed inside, released on the backdrop (a text selection that went too far): stays.
  fireEvent.mouseDown(dialog());
  fireEvent.click(backdrop);
  expect(screen.queryByRole("dialog")).not.toBeNull();
  fireEvent.mouseDown(backdrop);
  fireEvent.click(backdrop);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "abrir" }));
  fireEvent.click(screen.getByRole("button", { name: "Fechar Ajustes" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("sends the focus to the fallback when what had it is gone, and nowhere when there is none", () => {
  const { unmount } = render(<Host fallback="#elsewhere" />);
  // Opened with nothing focused (as by a shortcut): the page body has the focus.
  (document.activeElement as HTMLElement).blur();
  fireEvent.click(screen.getByRole("button", { name: "abrir" }));
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(document.activeElement).toBe(document.getElementById("elsewhere"));
  unmount();

  render(<Host />);
  (document.activeElement as HTMLElement).blur();
  fireEvent.click(screen.getByRole("button", { name: "abrir" }));
  fireEvent.keyDown(dialog(), { key: "Escape" });
  expect(document.activeElement).toBe(document.body);
});

// --- Preferences, in the whole app -----------------------------------------------------------------

const connection: ConnectionInfo = {
  id: "local",
  name: "dev",
  source: "synthetic/config",
  trusted: true,
  current: true,
};

beforeEach(() => {
  localStorage.clear();
  const backend = fakePreferences();
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: unknown) => {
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
        rows: [],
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
});

async function openApp() {
  render(<App />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Preferências" })).toBeTruthy());
}

it("Preferences open as a dialog with the focus on it, the page behind inert and hidden from the tree, and give the focus back on Esc", async () => {
  await openApp();
  const opener = screen.getByRole("button", { name: "Preferências" });
  opener.focus();
  fireEvent.click(opener);
  const box = screen.getByRole("dialog", { name: "Preferências" });
  expect(document.activeElement).toBe(box);
  expect(box.getAttribute("aria-modal")).toBe("true");
  // The sections are inside it, in a navigation of their own.
  expect(screen.getByRole("navigation", { name: "Seções das Preferências" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Preferências" })).toBeTruthy();
  for (const behind of [
    document.querySelector(".app__body"),
    document.querySelector(".skip-links"),
  ]) {
    expect(behind?.hasAttribute("inert")).toBe(true);
    expect(behind?.getAttribute("aria-hidden")).toBe("true");
  }
  expect(box.closest(".app__body")).toBeNull();
  fireEvent.keyDown(box, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.querySelector(".app__body")?.hasAttribute("inert")).toBe(false);
  expect(document.querySelector(".app__body")?.hasAttribute("aria-hidden")).toBe(false);
  expect(document.activeElement).toBe(opener);
});

it("opened by the keyboard shortcut from nowhere, closing puts the focus on the tab in front", async () => {
  await openApp();
  (document.activeElement as HTMLElement | null)?.blur();
  fireEvent.keyDown(window, { key: ",", code: "Comma", ctrlKey: true });
  const box = screen.getByRole("dialog", { name: "Preferências" });
  fireEvent.click(screen.getByRole("button", { name: "Fechar Preferências" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement?.getAttribute("role")).toBe("tab");
  expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
  expect(box.isConnected).toBe(false);
});

it("behind the dialog no shortcut acts on the screen, and F5 still never reloads the page", async () => {
  await openApp();
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  // The startup goes on asking the backend after the button is there; the session is saved by a
  // timer. Neither is what a shortcut would ask.
  const asked = () => invoke.mock.calls.filter(([command]) => command !== "session_state_save");
  for (let seen = -1; seen !== asked().length;) {
    seen = asked().length;
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
  }
  const before = asked().length;
  const refresh = new KeyboardEvent("keydown", { key: "F5", code: "F5", cancelable: true });
  window.dispatchEvent(refresh);
  expect(refresh.defaultPrevented).toBe(true);
  // Ctrl+K would go to the search, Ctrl+PageDown to the next tab, Alt+W would close a tab.
  for (const init of [
    { key: "k", code: "KeyK", ctrlKey: true },
    { key: "PageDown", code: "PageDown", ctrlKey: true },
    { key: "w", code: "KeyW", altKey: true },
  ]) {
    const event = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(asked().slice(before)).toEqual([]);
  expect(screen.getByRole("dialog", { name: "Preferências" })).toBeTruthy();
});

it("Preferences are never part of the saved session, but the other tools still are", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const store = fakeSession();
  const answer = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: unknown) =>
    command.startsWith("session_state_") ? store.handle(command, args) : answer(command, args),
  );
  await openApp();
  fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 3));
  // Something was saved while the dialog is open (the selection), and it names no tool at all.
  expect(store.saves.length).toBeGreaterThan(0);
  for (const session of store.saves) {
    expect(session.tools).toEqual([]);
    expect(session.active).toEqual({ kind: "list" });
  }
  // Another tool is remembered as before, with the dialog open or not.
  fireEvent.click(screen.getByRole("button", { name: "Fechar Preferências" }));
  fireEvent.click(screen.getByRole("button", { name: "Port-forwards" }));
  await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS * 3));
  await waitFor(() => expect(store.view.session.tools).toEqual(["port-forwards"]));
  expect(store.view.session.active).toEqual({ kind: "tool", name: "port-forwards" });
  vi.useRealTimers();
});
