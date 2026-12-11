// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ContainerTerminal } from "../../src/components/ContainerTerminal";
import { LiveTerminal } from "../../src/components/LiveTerminal";
import type { ProtectionView } from "../../src/lib/use-protection";
import { WriteGuardProvider } from "../../src/lib/write-guard-context";
import type { ContainerInfo, ResourceRef } from "../../src/types";

// A terminal that was opened while the context accepted changes keeps running
// when the protection comes back. The backend cannot take it back, so the screen says so.

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const fakes = vi.hoisted(() => {
  class FakeTerminal {
    cols = 100;
    rows = 30;
    textarea: HTMLTextAreaElement | undefined = document.createElement("textarea");
    attachCustomKeyEventHandler() {}
    loadAddon() {}
    open() {}
    onData() {}
    onResize() {}
    write() {}
    focus() {}
    dispose() {}
  }
  class FakeFit {
    fit = vi.fn();
  }
  class FakeObserver {
    observe() {}
    disconnect() {}
  }
  return { FakeTerminal, FakeFit, FakeObserver };
});
vi.mock("@xterm/xterm", () => ({ Terminal: fakes.FakeTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: fakes.FakeFit }));

const reference: ResourceRef = {
  connectionId: "a",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team-a",
  name: "web-1",
  uid: "uid-1",
};
const containers: ContainerInfo[] = [{ name: "app", kind: "container" }];

const unlocked: ProtectionView = { mode: "protected", remainingSeconds: 60 };
const locked: ProtectionView = { mode: "protected", remainingSeconds: null };
const readonly: ProtectionView = { mode: "readonly", remainingSeconds: null };

let calls: string[];

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", fakes.FakeObserver);
  invoke.mockReset();
  calls = [];
  invoke.mockImplementation(async (command: string) => {
    calls.push(command);
    if (command === "terminal_open_container" || command === "terminal_open_scoped")
      return "term-1";
    if (command === "terminal_poll") return new Promise(() => undefined);
    return undefined;
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

function guarded(protection: Record<string, ProtectionView>, children: React.ReactNode) {
  return (
    <WriteGuardProvider protection={protection} labels={{ a: "Produção" }}>
      {children}
    </WriteGuardProvider>
  );
}

const container = (protection: Record<string, ProtectionView>) =>
  guarded(
    protection,
    <ContainerTerminal reference={reference} containers={containers} contextLabel="Produção" />,
  );

const openNote = () => document.querySelector('[data-write-block="open-session"]');

it("says an open container terminal stays open when the protection comes back", async () => {
  const view = render(container({ a: unlocked }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Abrir terminal no container" }));
  });
  await flush();
  expect(calls).toContain("terminal_open_container");
  expect(openNote()).toBeNull();

  // The unlock ran out (or was taken back): the terminal is not closed, and the screen says so.
  view.rerender(container({ a: locked }));
  const note = openNote();
  expect(note?.getAttribute("role")).toBe("note");
  expect(note?.textContent).toContain("Produção");
  expect(note?.textContent).toContain("continua aberto");
  expect(note?.textContent).toContain("ainda chega ao cluster");
  expect(calls).not.toContain("terminal_close");

  // Unlocking again takes the warning away; a read-only mark brings it back.
  view.rerender(container({ a: unlocked }));
  expect(openNote()).toBeNull();
  view.rerender(container({ a: readonly }));
  expect(openNote()).not.toBeNull();
  expect(calls).not.toContain("terminal_close");
});

it("says the same for a local shell bound to a context, and for no other target", async () => {
  const scoped = (protection: Record<string, ProtectionView>) =>
    guarded(
      protection,
      <LiveTerminal
        target={{ kind: "scoped", connectionId: "a", namespace: null, shell: "auto" }}
        label="Shell de Produção"
      />,
    );
  const view = render(scoped({ a: unlocked }));
  await flush();
  expect(calls).toContain("terminal_open_scoped");
  expect(openNote()).toBeNull();
  view.rerender(scoped({ a: locked }));
  expect(openNote()).not.toBeNull();
  cleanup();

  // A local shell without a context has no target to protect: no warning, whatever is marked.
  render(
    guarded(
      { a: locked },
      <LiveTerminal target={{ kind: "local", shell: "pwsh", cwd: null }} label="Shell local" />,
    ),
  );
  await flush();
  expect(openNote()).toBeNull();
});

it("shows nothing for another context, for an unmarked one or before the terminal runs", async () => {
  const other = render(
    guarded(
      { b: locked },
      <LiveTerminal
        target={{ kind: "scoped", connectionId: "a", namespace: null, shell: "auto" }}
        label="Shell"
      />,
    ),
  );
  await flush();
  expect(openNote()).toBeNull();
  other.unmount();

  // Still opening (the open call has not answered): the backend decides, the screen says nothing.
  invoke.mockImplementation(async (command: string) => {
    calls.push(command);
    return new Promise(() => undefined);
  });
  render(
    guarded(
      { a: locked },
      <LiveTerminal
        target={{ kind: "scoped", connectionId: "a", namespace: null, shell: "auto" }}
        label="Shell"
      />,
    ),
  );
  await flush();
  expect(openNote()).toBeNull();
});
