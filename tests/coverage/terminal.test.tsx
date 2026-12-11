// @vitest-environment jsdom
import { ShortcutsContext } from "../../src/lib/shortcuts-context";
import { resolveShortcuts } from "../../src/lib/shortcuts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TerminalView } from "../../src/components/TerminalView";
import {
  LITERAL_CTRL_Q,
  LITERAL_CTRL_V,
  MAX_WRITE_BYTES,
  decodeBase64,
  openTerminal,
  splitForWrite,
  terminalKeyAction,
} from "../../src/lib/terminal";

// The real emulator is exercised in a browser (tests/e2e/terminal.spec.ts); here only what this
// code does around it.
const fakes = vi.hoisted(() => {
  type Listener<T> = (value: T) => void;
  const state = {
    terminals: [] as FakeTerminal[],
    fits: [] as { fit: () => void }[],
    observers: [] as FakeObserver[],
  };
  class FakeTerminal {
    options: Record<string, unknown>;
    cols = 80;
    rows = 24;
    textarea: HTMLTextAreaElement | undefined = document.createElement("textarea");
    written: Uint8Array[] = [];
    disposed = false;
    focused = false;
    opened: HTMLElement | null = null;
    addons: unknown[] = [];
    data: Listener<string> | null = null;
    resize: Listener<{ cols: number; rows: number }> | null = null;
    rowsText = ["READY   ", "", "got:hello  "];
    buffer = {
      active: {
        length: 4,
        getLine: (index: number) =>
          index < this.rowsText.length
            ? {
                translateToString: (trim: boolean) =>
                  trim ? this.rowsText[index].trimEnd() : this.rowsText[index],
              }
            : undefined,
      },
    };
    constructor(options: Record<string, unknown>) {
      this.options = options;
      state.terminals.push(this);
    }
    typed: [string, boolean | undefined][] = [];
    input(data: string, wasUserInput?: boolean) {
      this.typed.push([data, wasUserInput]);
    }
    keyHandler: ((event: KeyboardEvent) => boolean) | null = null;
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      this.keyHandler = handler;
    }
    loadAddon(addon: unknown) {
      this.addons.push(addon);
    }
    open(element: HTMLElement) {
      this.opened = element;
    }
    onData(listener: Listener<string>) {
      this.data = listener;
    }
    onResize(listener: Listener<{ cols: number; rows: number }>) {
      this.resize = listener;
    }
    write(bytes: Uint8Array) {
      this.written.push(bytes);
    }
    focus() {
      this.focused = true;
    }
    dispose() {
      this.disposed = true;
    }
  }
  class FakeFit {
    fit = vi.fn();
    constructor() {
      state.fits.push(this);
    }
  }
  class FakeObserver {
    callback: () => void;
    observed: Element[] = [];
    disconnected = false;
    constructor(callback: () => void) {
      this.callback = callback;
      state.observers.push(this);
    }
    observe(element: Element) {
      this.observed.push(element);
    }
    disconnect() {
      this.disconnected = true;
    }
  }
  return { state, FakeTerminal, FakeFit, FakeObserver };
});
vi.mock("@xterm/xterm", () => ({ Terminal: fakes.FakeTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: fakes.FakeFit }));

beforeEach(() => {
  fakes.state.terminals.length = 0;
  fakes.state.fits.length = 0;
  fakes.state.observers.length = 0;
  vi.stubGlobal("ResizeObserver", fakes.FakeObserver);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sized = (element: HTMLElement, width: number, height: number) => {
  Object.defineProperty(element, "clientWidth", { value: width, configurable: true });
  Object.defineProperty(element, "clientHeight", { value: height, configurable: true });
};

it("decodes base64 and refuses anything that is not", () => {
  expect(Array.from(decodeBase64("")!)).toEqual([]);
  expect(Array.from(decodeBase64("Zg==")!)).toEqual([0x66]);
  expect(Array.from(decodeBase64("Zm8=")!)).toEqual([0x66, 0x6f]);
  expect(Array.from(decodeBase64("Zm9v")!)).toEqual([0x66, 0x6f, 0x6f]);
  // Escape sequences and bytes that are not UTF-8 survive.
  expect(Array.from(decodeBase64("G1szMW3//g==")!)).toEqual([
    0x1b, 0x5b, 0x33, 0x31, 0x6d, 0xff, 0xfe,
  ]);
  for (const bad of ["Zg=", "Zg", "Z===", "Zm9v!", "Zm 9v", "Zm9v\n", "=Zm9", "Zm9vY", "é"]) {
    expect(decodeBase64(bad), bad).toBeNull();
  }
});

it("opens one emulator in the container with the fit addon and names its input", () => {
  const container = document.createElement("div");
  sized(container, 640, 360);
  const session = openTerminal(
    container,
    { onInput: vi.fn(), onResize: vi.fn() },
    "Terminal do pod web",
  );
  const [terminal] = fakes.state.terminals;
  expect(fakes.state.terminals).toHaveLength(1);
  expect(terminal.opened).toBe(container);
  expect(terminal.addons).toEqual(fakes.state.fits);
  // Memory-only scrollback, bounded; no addon beyond the fit one (no links, no clipboard).
  expect(terminal.options.scrollback).toBe(5000);
  expect(terminal.addons).toHaveLength(1);
  expect(terminal.textarea?.getAttribute("aria-label")).toBe("Terminal do pod web");
  // It fitted once on opening and watches the container.
  expect(fakes.state.fits[0].fit).toHaveBeenCalledTimes(1);
  expect(fakes.state.observers[0].observed).toEqual([container]);
  expect(session.size()).toEqual({ cols: 80, rows: 24 });
});

it("sends what is typed and what the terminal answers, and reports each new size", () => {
  const container = document.createElement("div");
  sized(container, 640, 360);
  const onInput = vi.fn();
  const onResize = vi.fn();
  openTerminal(container, { onInput, onResize });
  const [terminal] = fakes.state.terminals;
  terminal.data?.("ls\r");
  terminal.data?.("\u0003");
  terminal.data?.("\u001b[12;1R");
  expect(onInput.mock.calls.map(([data]) => data)).toEqual(["ls\r", "\u0003", "\u001b[12;1R"]);
  terminal.resize?.({ cols: 120, rows: 40 });
  expect(onResize).toHaveBeenCalledWith({ cols: 120, rows: 40 });
});

it("fits again when the container changes size, but never to an empty container", () => {
  const container = document.createElement("div");
  sized(container, 640, 360);
  openTerminal(container, { onInput: vi.fn(), onResize: vi.fn() });
  const [observer] = fakes.state.observers;
  const [{ fit }] = fakes.state.fits;
  observer.callback();
  expect(fit).toHaveBeenCalledTimes(2);
  // A hidden tab has no size: the terminal keeps the one it has.
  sized(container, 0, 0);
  observer.callback();
  sized(container, 640, 0);
  observer.callback();
  expect(fit).toHaveBeenCalledTimes(2);
});

it("writes output bytes, focuses, lists the lines without trailing spaces and cleans up", () => {
  const container = document.createElement("div");
  sized(container, 640, 360);
  const session = openTerminal(container, { onInput: vi.fn(), onResize: vi.fn() });
  const [terminal] = fakes.state.terminals;
  const bytes = new Uint8Array([0x1b, 0x5b, 0x41]);
  session.write(bytes);
  expect(terminal.written).toEqual([bytes]);
  session.focus();
  expect(terminal.focused).toBe(true);
  expect(session.lines()).toEqual(["READY", "", "got:hello", ""]);
  session.fit();
  expect(fakes.state.fits[0].fit).toHaveBeenCalledTimes(2);
  session.dispose();
  expect(terminal.disposed).toBe(true);
  expect(fakes.state.observers[0].disconnected).toBe(true);
});

it("a terminal without an input area still opens", () => {
  const container = document.createElement("div");
  sized(container, 10, 10);
  fakes.state.terminals.length = 0;
  const original = fakes.FakeTerminal.prototype.open;
  fakes.FakeTerminal.prototype.open = function (this: { textarea: unknown }, element: HTMLElement) {
    this.textarea = undefined;
    original.call(this, element);
  };
  expect(() => openTerminal(container, { onInput: vi.fn(), onResize: vi.fn() })).not.toThrow();
  fakes.FakeTerminal.prototype.open = original;
});

it("the view opens a terminal, hands over the session with its first size and releases it", () => {
  const onInput = vi.fn();
  const onResize = vi.fn();
  const onReady = vi.fn();
  const view = render(
    <TerminalView label="Terminal local" onInput={onInput} onResize={onResize} onReady={onReady} />,
  );
  expect(screen.getByRole("group", { name: "Terminal local" })).toBeTruthy();
  expect(onReady).toHaveBeenCalledTimes(1);
  expect(onReady.mock.calls[0][0]).toMatchObject({ size: expect.any(Function) });
  // The size it opened with is the first the program is told.
  expect(onResize).toHaveBeenCalledWith({ cols: 80, rows: 24 });
  fakes.state.terminals[0].data?.("pwd\r");
  expect(onInput).toHaveBeenCalledWith("pwd\r");

  // New handlers are used without opening another terminal.
  const nextInput = vi.fn();
  view.rerender(
    <TerminalView
      label="Terminal local"
      onInput={nextInput}
      onResize={onResize}
      onReady={onReady}
    />,
  );
  expect(fakes.state.terminals).toHaveLength(1);
  fakes.state.terminals[0].data?.("ls\r");
  expect(nextInput).toHaveBeenCalledWith("ls\r");
  expect(onInput).toHaveBeenCalledTimes(1);
  fakes.state.terminals[0].resize?.({ cols: 100, rows: 30 });
  expect(onResize).toHaveBeenLastCalledWith({ cols: 100, rows: 30 });

  view.unmount();
  expect(onReady).toHaveBeenLastCalledWith(null);
  expect(fakes.state.terminals[0].disposed).toBe(true);
});

it("a different label opens a new terminal and disposes the old one", () => {
  const onReady = vi.fn();
  const handlers = { onInput: vi.fn(), onResize: vi.fn(), onReady };
  const view = render(<TerminalView label="Terminal A" {...handlers} />);
  view.rerender(<TerminalView label="Terminal B" {...handlers} />);
  expect(fakes.state.terminals).toHaveLength(2);
  expect(fakes.state.terminals[0].disposed).toBe(true);
  expect(fakes.state.terminals[1].disposed).toBe(false);
  expect(screen.getByRole("group", { name: "Terminal B" })).toBeTruthy();
  expect(onReady.mock.calls.map(([session]) => session === null)).toEqual([false, true, false]);
});

const utf8 = (text: string) => new TextEncoder().encode(text).length;

it("splits a paste by bytes, in order, without cutting a character or a surrogate pair", () => {
  expect(splitForWrite("")).toEqual([]);
  expect(splitForWrite("ls\r")).toEqual(["ls\r"]);
  expect(MAX_WRITE_BYTES).toBe(32 * 1024);
  // Exactly the limit is one piece; one byte more is two.
  expect(splitForWrite("a".repeat(MAX_WRITE_BYTES))).toHaveLength(1);
  expect(splitForWrite("a".repeat(MAX_WRITE_BYTES + 1)).map((piece) => piece.length)).toEqual([
    MAX_WRITE_BYTES,
    1,
  ]);
  // Characters of 2, 3 and 4 bytes never straddle two pieces, whatever the limit.
  const mixed = "aé€😀".repeat(500) + "😀";
  for (const limit of [4, 5, 7, 10, 33, 1000]) {
    const pieces = splitForWrite(mixed, limit);
    expect(pieces.join("")).toBe(mixed);
    for (const piece of pieces) {
      expect(utf8(piece)).toBeLessThanOrEqual(limit);
      expect(piece.length).toBeGreaterThan(0);
      const first = piece.charCodeAt(0);
      const last = piece.charCodeAt(piece.length - 1);
      expect(first >= 0xdc00 && first <= 0xdfff, `${limit} starts inside a pair`).toBe(false);
      expect(last >= 0xd800 && last <= 0xdbff, `${limit} ends inside a pair`).toBe(false);
    }
  }
  // A paste of 1 MiB of emoji: every piece within the limit and nothing lost.
  const big = "😀".repeat(262_144);
  const pieces = splitForWrite(big);
  expect(pieces).toHaveLength(32);
  expect(pieces.every((piece) => utf8(piece) <= MAX_WRITE_BYTES)).toBe(true);
  expect(pieces.join("")).toBe(big);
  // A limit smaller than a character still moves forward, one character at a time.
  expect(splitForWrite("😀😀", 1)).toEqual(["😀", "😀"]);
  // A lone surrogate is data like any other (the backend rejects what is not text, not this).
  expect(splitForWrite("a\ud800b", 2).join("")).toBe("a\ud800b");
});

it("the emulator starts with screen reader mode off, on request, and can be switched while open", () => {
  const container = document.createElement("div");
  sized(container, 640, 360);
  const plain = openTerminal(container, { onInput: vi.fn(), onResize: vi.fn() });
  const [first] = fakes.state.terminals;
  expect(first.options.screenReaderMode).toBe(false);
  plain.setScreenReader(true);
  expect(first.options.screenReaderMode).toBe(true);
  plain.setScreenReader(false);
  expect(first.options.screenReaderMode).toBe(false);
  openTerminal(container, { onInput: vi.fn(), onResize: vi.fn() }, "Terminal", {
    screenReader: true,
  });
  expect(fakes.state.terminals[1].options.screenReaderMode).toBe(true);
});

it("the view passes screen reader mode on opening and when it changes, without a new terminal", () => {
  const handlers = { onInput: vi.fn(), onResize: vi.fn(), onReady: vi.fn() };
  const view = render(<TerminalView label="Terminal local" screenReader {...handlers} />);
  expect(fakes.state.terminals[0].options.screenReaderMode).toBe(true);
  view.rerender(<TerminalView label="Terminal local" screenReader={false} {...handlers} />);
  expect(fakes.state.terminals).toHaveLength(1);
  expect(fakes.state.terminals[0].options.screenReaderMode).toBe(false);
  view.rerender(<TerminalView label="Terminal local" screenReader {...handlers} />);
  expect(fakes.state.terminals[0].options.screenReaderMode).toBe(true);
  // Not given: off.
  cleanup();
  fakes.state.terminals.length = 0;
  render(<TerminalView label="Outro" {...handlers} />);
  expect(fakes.state.terminals[0].options.screenReaderMode).toBe(false);
});

it("no addon and no option turns on links, clipboard or window manipulation", () => {
  const container = document.createElement("div");
  sized(container, 640, 360);
  openTerminal(container, { onInput: vi.fn(), onResize: vi.fn() });
  const options = fakes.state.terminals[0].options;
  expect(fakes.state.terminals[0].addons).toHaveLength(1);
  for (const risky of ["windowOptions", "allowProposedApi", "windowsMode"]) {
    expect(options[risky], risky).toBeUndefined();
  }
});

// Xterm always recognises OSC 8 hyperlinks; with no handler a click asks confirm()
// and opens the address the program chose. The handler the app sets does nothing.
it("a hyperlink the program prints does nothing when it is clicked", () => {
  const container = document.createElement("div");
  sized(container, 640, 360);
  openTerminal(container, { onInput: vi.fn(), onResize: vi.fn() });
  const handler = fakes.state.terminals[0].options.linkHandler as {
    activate: (event: MouseEvent, text: string) => unknown;
    allowNonHttpProtocols?: boolean;
  };
  expect(handler).toBeTypeOf("object");
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  for (const address of [
    "https://evil.invalid",
    "http://127.0.0.1:1420/",
    "file:///C:/Windows/System32/calc.exe",
    "javascript:alert(1)",
  ])
    expect(handler.activate(new MouseEvent("click"), address)).toBeUndefined();
  expect(handler.allowNonHttpProtocols).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  open.mockRestore();
  confirm.mockRestore();
});

// --- keys that belong to the app --------------------------------------------------------------

const press = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);

it("a terminal does not keep the keyboard: the keys that lead out of it are not sent to the program", () => {
  render(
    <TerminalView label="Terminal local" onInput={vi.fn()} onResize={vi.fn()} onReady={vi.fn()} />,
  );
  const handler = fakes.state.terminals[0].keyHandler!;
  expect(handler).toBeTypeOf("function");
  // true = the emulator handles the key (sends it to the program); false = it is left to the page.
  expect(handler(press({ key: "PageDown", code: "PageDown", ctrlKey: true }))).toBe(false);
  expect(handler(press({ key: "PageUp", code: "PageUp", ctrlKey: true }))).toBe(false);
  expect(handler(press({ key: "!", code: "Digit1", altKey: true, shiftKey: true }))).toBe(false);
  expect(handler(press({ key: "@", code: "Digit2", altKey: true, shiftKey: true }))).toBe(false);
  // Everything else is the program's: letters, Ctrl+C, Tab, Escape, F5, and the shortcuts that
  // are not for leaving the terminal.
  for (const init of [
    { key: "a", code: "KeyA" },
    { key: "c", code: "KeyC", ctrlKey: true },
    { key: "Tab", code: "Tab" },
    { key: "Escape", code: "Escape" },
    { key: "F5", code: "F5" },
    { key: "k", code: "KeyK", ctrlKey: true },
    { key: "w", code: "KeyW", altKey: true },
    { key: ",", code: "Comma", ctrlKey: true },
    { key: "Control", code: "ControlLeft", ctrlKey: true },
  ]) {
    expect(handler(press(init)), JSON.stringify(init)).toBe(true);
  }
});

it("the keys that lead out of a terminal follow the shortcuts the person chose", () => {
  const combos = {
    ...resolveShortcuts({ "next-tab": "Ctrl+Alt+N", "focus-sidebar": "Alt+Shift+9" }).combos,
  };
  render(
    <ShortcutsContext.Provider
      value={resolveShortcuts({ "next-tab": "Ctrl+Alt+N", "focus-sidebar": "Alt+Shift+9" })}
    >
      <TerminalView label="Terminal local" onInput={vi.fn()} onResize={vi.fn()} onReady={vi.fn()} />
    </ShortcutsContext.Provider>,
  );
  expect(combos["next-tab"]).toBe("Ctrl+Alt+N");
  const handler = fakes.state.terminals[0].keyHandler!;
  expect(handler(press({ key: "n", code: "KeyN", ctrlKey: true, altKey: true }))).toBe(false);
  expect(handler(press({ key: "(", code: "Digit9", altKey: true, shiftKey: true }))).toBe(false);
  // The old defaults are the program's again.
  expect(handler(press({ key: "PageDown", code: "PageDown", ctrlKey: true }))).toBe(true);
  expect(handler(press({ key: "!", code: "Digit1", altKey: true, shiftKey: true }))).toBe(true);
});

// --- Ctrl+V pastes, ^V literal has its own key ------------------------------------------

const keyEvent = (type: string, init: KeyboardEventInit) =>
  new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });

/** A terminal opened the way the app opens it, and the handler the emulator was given. */
function openedTerminal(screenReader = false) {
  render(
    <TerminalView
      label="Terminal local"
      screenReader={screenReader}
      onInput={vi.fn()}
      onResize={vi.fn()}
      onReady={vi.fn()}
    />,
  );
  const terminal = fakes.state.terminals[0];
  return { terminal, handler: terminal.keyHandler! };
}

it("Ctrl+V is left to the browser so that it pastes: the emulator neither sends ^V nor cancels the key", () => {
  const { terminal, handler } = openedTerminal();
  for (const type of ["keydown", "keypress", "keyup"]) {
    const event = keyEvent(type, { key: "v", code: "KeyV", ctrlKey: true });
    // false = the emulator does not handle the key (so it sends nothing and does not cancel it).
    expect(handler(event), type).toBe(false);
    expect(event.defaultPrevented, `${type} must reach the browser`).toBe(false);
  }
  // Caps Lock or another layout's capital V is the same key.
  expect(handler(keyEvent("keydown", { key: "V", code: "KeyV", ctrlKey: true }))).toBe(false);
  expect(terminal.typed).toEqual([]);
});

it("Ctrl+Shift+V, Shift+Insert and the other paste keys stay with the emulator, which lets the paste event through", () => {
  const { terminal, handler } = openedTerminal();
  for (const init of [
    { key: "V", code: "KeyV", ctrlKey: true, shiftKey: true },
    { key: "Insert", code: "Insert", shiftKey: true },
    { key: "v", code: "KeyV", metaKey: true },
    { key: "v", code: "KeyV" },
  ]) {
    const event = keyEvent("keydown", init);
    expect(handler(event), JSON.stringify(init)).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(terminal.typed).toEqual([]);
});

it("Ctrl+Q types ^V and Ctrl+Shift+Q types ^Q, once per press and as the person's own input", () => {
  const { terminal, handler } = openedTerminal();
  const down = keyEvent("keydown", { key: "q", code: "KeyQ", ctrlKey: true });
  expect(handler(down)).toBe(false);
  expect(down.defaultPrevented).toBe(true);
  expect(terminal.typed).toEqual([["\u0016", true]]);
  // The other events of the same press add nothing.
  expect(handler(keyEvent("keypress", { key: "q", code: "KeyQ", ctrlKey: true }))).toBe(false);
  expect(handler(keyEvent("keyup", { key: "q", code: "KeyQ", ctrlKey: true }))).toBe(false);
  expect(terminal.typed).toHaveLength(1);
  // XON stays reachable (it resumes output stopped by ^S).
  const xon = keyEvent("keydown", { key: "Q", code: "KeyQ", ctrlKey: true, shiftKey: true });
  expect(handler(xon)).toBe(false);
  expect(xon.defaultPrevented).toBe(true);
  expect(terminal.typed).toEqual([
    ["\u0016", true],
    ["\u0011", true],
  ]);
});

it("keys that are not Ctrl+V or Ctrl+Q are untouched, including AltGr, Alt, Meta and a composing input method", () => {
  const { terminal, handler } = openedTerminal();
  for (const init of [
    { key: "q", code: "KeyQ" },
    { key: "q", code: "KeyQ", ctrlKey: true, altKey: true },
    { key: "q", code: "KeyQ", altKey: true },
    { key: "q", code: "KeyQ", ctrlKey: true, metaKey: true },
    { key: "q", code: "KeyQ", metaKey: true },
    { key: "v", code: "KeyV", ctrlKey: true, altKey: true },
    { key: "v", code: "KeyV", ctrlKey: true, metaKey: true },
    { key: "v", code: "KeyV", ctrlKey: true, isComposing: true },
    { key: "q", code: "KeyQ", ctrlKey: true, isComposing: true },
    { key: "w", code: "KeyW", ctrlKey: true },
    { key: "c", code: "KeyC", ctrlKey: true },
    { key: "Dead", code: "KeyV", ctrlKey: true },
  ]) {
    const event = keyEvent("keydown", init);
    expect(handler(event), JSON.stringify(init)).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(terminal.typed).toEqual([]);
});

it("a key that leads out of the terminal still wins over the paste and literal keys", () => {
  // The person gave "next tab" to Ctrl+Alt+V; the app key check comes first, so nothing is sent.
  const shortcuts = resolveShortcuts({ "next-tab": "Ctrl+Alt+V" });
  render(
    <ShortcutsContext.Provider value={shortcuts}>
      <TerminalView label="Terminal local" onInput={vi.fn()} onResize={vi.fn()} onReady={vi.fn()} />
    </ShortcutsContext.Provider>,
  );
  const terminal = fakes.state.terminals[0];
  const event = keyEvent("keydown", { key: "v", code: "KeyV", ctrlKey: true, altKey: true });
  expect(terminal.keyHandler!(event)).toBe(false);
  expect(terminal.typed).toEqual([]);
  expect(event.defaultPrevented).toBe(false);
  // Ctrl+V is reserved, so no shortcut can take it from the paste.
  const paste = keyEvent("keydown", { key: "v", code: "KeyV", ctrlKey: true });
  expect(terminal.keyHandler!(paste)).toBe(false);
  expect(paste.defaultPrevented).toBe(false);
});

it("screen reader mode keeps the same keys: Ctrl+V pastes and Ctrl+Q types ^V", () => {
  const { terminal, handler } = openedTerminal(true);
  expect(terminal.options.screenReaderMode).toBe(true);
  const paste = keyEvent("keydown", { key: "v", code: "KeyV", ctrlKey: true });
  expect(handler(paste)).toBe(false);
  expect(paste.defaultPrevented).toBe(false);
  expect(terminal.typed).toEqual([]);
  expect(handler(keyEvent("keydown", { key: "q", code: "KeyQ", ctrlKey: true }))).toBe(false);
  expect(terminal.typed).toEqual([["\u0016", true]]);
  // Switched off while open, the handler is the same and still answers the same way.
  terminal.options.screenReaderMode = false;
  expect(terminal.keyHandler).toBe(handler);
  expect(handler(keyEvent("keydown", { key: "v", code: "KeyV", ctrlKey: true }))).toBe(false);
});

it("a terminal opened without an app-key function still pastes with Ctrl+V and types ^V on Ctrl+Q", () => {
  const container = document.createElement("div");
  sized(container, 640, 360);
  openTerminal(container, { onInput: vi.fn(), onResize: vi.fn() });
  const terminal = fakes.state.terminals[0];
  expect(terminal.keyHandler).toBeTypeOf("function");
  expect(terminal.keyHandler!(keyEvent("keydown", { key: "v", ctrlKey: true }))).toBe(false);
  expect(terminal.keyHandler!(keyEvent("keydown", { key: "a", ctrlKey: true }))).toBe(true);
  terminal.keyHandler!(keyEvent("keydown", { key: "q", ctrlKey: true }));
  expect(terminal.typed).toEqual([["\u0016", true]]);
});

it("terminalKeyAction answers only for the exact combinations", () => {
  const base = {
    key: "",
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
  };
  expect(terminalKeyAction({ ...base, key: "v", ctrlKey: true })).toEqual({ kind: "paste" });
  expect(terminalKeyAction({ ...base, key: "q", ctrlKey: true })).toEqual({
    kind: "send",
    data: LITERAL_CTRL_V,
  });
  expect(terminalKeyAction({ ...base, key: "Q", ctrlKey: true, shiftKey: true })).toEqual({
    kind: "send",
    data: LITERAL_CTRL_Q,
  });
  expect(LITERAL_CTRL_V).toBe("\x16");
  expect(LITERAL_CTRL_Q).toBe("\x11");
  expect(terminalKeyAction({ ...base, key: "v", ctrlKey: true, shiftKey: true })).toBeNull();
  expect(terminalKeyAction({ ...base, key: "v" })).toBeNull();
});

// A paste of any size reaches the program whole and in order: the emulator hands it over as one
// string and the app writes it in pieces of at most 32 KiB.
it("a pasted text goes to the program in pieces that join back to it, in order", () => {
  const pasted = "kubectl get pods\r".repeat(5000) + "é€😀";
  const pieces = splitForWrite(pasted);
  expect(pieces.length).toBeGreaterThan(1);
  expect(pieces.join("")).toBe(pasted);
  expect(pieces.every((piece) => utf8(piece) <= MAX_WRITE_BYTES)).toBe(true);
});
