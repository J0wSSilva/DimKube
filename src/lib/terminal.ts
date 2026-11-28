import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";

export type TerminalSize = { cols: number; rows: number };

export type TerminalEvents = {
  /** Keystrokes, pastes and the terminal's own answers (cursor position reports). */
  onInput: (data: string) => void;
  /** The terminal now has this many columns and rows (after fitting its container). */
  onResize: (size: TerminalSize) => void;
};

export type TerminalOptions = {
  /** Expose the output to screen readers (xterm's accessibility tree and live region). */
  screenReader?: boolean;
  /**
   * Keys that belong to the app (the shortcuts that lead out of the terminal): the emulator does
   * not send them to the program, and the event goes on to the page. Without this a terminal would
   * keep the keyboard for itself.
   */
  isAppKey?: (event: KeyboardEvent) => boolean;
};

export type TerminalSession = {
  write: (bytes: Uint8Array) => void;
  /** Turns the screen reader mode on or off while the terminal stays open. */
  setScreenReader: (on: boolean) => void;
  focus: () => void;
  fit: () => void;
  size: () => TerminalSize;
  /** The text of every line of the buffer (scrollback and screen), without trailing spaces. */
  lines: () => string[];
  dispose: () => void;
};

export { decodeBase64 } from "./base64";

/**
 * The most a single write to the backend may carry, in UTF-8 bytes. The backend refuses more than
 * 64 KiB per write; half of that leaves room and keeps each call quick.
 */
export const MAX_WRITE_BYTES = 32 * 1024;

const utf8Length = (point: number) =>
  point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;

/**
 * Splits what is typed or pasted into pieces of at most `limit` UTF-8 bytes, in order, never
 * inside a character (a surrogate pair stays whole), so that joining the pieces gives back the
 * input. The terminal's bytes are the same; only the calls are smaller.
 */
export function splitForWrite(data: string, limit = MAX_WRITE_BYTES): string[] {
  const pieces: string[] = [];
  let start = 0;
  let size = 0;
  for (let index = 0; index < data.length;) {
    const point = data.codePointAt(index) ?? 0;
    const width = utf8Length(point);
    const units = point > 0xffff ? 2 : 1;
    if (size + width > limit && index > start) {
      pieces.push(data.slice(start, index));
      start = index;
      size = 0;
    }
    size += width;
    index += units;
  }
  if (start < data.length) pieces.push(data.slice(start));
  return pieces;
}

/** The control characters the "send it literally" keys type (`^V`, the readline "quoted insert"; `^Q`, XON). */
export const LITERAL_CTRL_V = "\u0016";
export const LITERAL_CTRL_Q = "\u0011";

/**
 * What the terminal does with a key before the emulator sees it, or `null` when it is the
 * emulator's (`Ctrl+Shift+V` and `Shift+Insert` are, and already paste).
 *
 * - `Ctrl+V` pastes. The emulator would turn it into `^V` and cancel it, so only a shell that binds
 *   `^V` to "paste" (PSReadLine) got the text; readline in Git Bash or `sh` took it as "insert the
 *   next character literally" (found while testing on a real cluster).
 * - `Ctrl+Q` types `^V` for whoever needs it (quoted insert, vim's block selection); `Ctrl+Shift+Q`
 *   types `^Q`, which `Ctrl+Q` no longer sends (XON, to resume output stopped by `^S`).
 *
 * Exactly those combinations: with Alt (AltGr is Ctrl+Alt on Windows) or Meta, or while an input
 * method is composing, the key is not ours.
 */
export function terminalKeyAction(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey" | "isComposing">,
): { kind: "paste" } | { kind: "send"; data: string } | null {
  if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return null;
  const key = event.key.toLowerCase();
  if (key === "v" && !event.shiftKey) return { kind: "paste" };
  if (key === "q") return { kind: "send", data: event.shiftKey ? LITERAL_CTRL_Q : LITERAL_CTRL_V };
  return null;
}

/**
 * An emulator in `container`: it draws what a PTY prints (escape sequences included), turns keys
 * into the bytes a terminal sends (Ctrl+C is `\u0003`) and answers the queries ConPTY makes, which
 * is what lets the program start. Nothing else is enabled: no links, no clipboard access from
 * the program (OSC 52 is not handled) and no window manipulation. The terminal keeps the last
 * 5000 lines of scrollback in memory only.
 */
export function openTerminal(
  container: HTMLElement,
  events: TerminalEvents,
  label = "Terminal",
  options: TerminalOptions = {},
): TerminalSession {
  const terminal = new Terminal({
    cursorBlink: true,
    scrollback: 5000,
    screenReaderMode: options.screenReader ?? false,
    fontFamily: "ui-monospace, Consolas, 'Cascadia Mono', monospace",
    fontSize: 13,
    theme: { background: "#060a1a", foreground: "#e6edf0", cursor: "#e6edf0" },
    // xterm always recognises OSC 8 hyperlinks and, with no handler, asks confirm() and opens a new
    // window on a click. A program in the terminal (or in a container) chooses that address,
    // so the click does nothing: the text stays visible, the page is never opened.
    linkHandler: { activate: () => undefined, allowNonHttpProtocols: false },
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(container);
  terminal.textarea?.setAttribute("aria-label", label);
  const isAppKey = options.isAppKey;
  terminal.attachCustomKeyEventHandler((event) => {
    if (isAppKey?.(event)) return false;
    const action = terminalKeyAction(event);
    if (action === null) return true;
    if (action.kind === "send") {
      // Typed once, on the press: the release and a repeated `keypress` must not send it again.
      if (event.type === "keydown") {
        event.preventDefault();
        terminal.input(action.data, true);
      }
    }
    // "paste": the emulator leaves the key alone and does not cancel it, so the browser pastes and
    // the `paste` event of the input area reaches xterm, as it does for Ctrl+Shift+V.
    return false;
  });
  terminal.onData((data) => events.onInput(data));
  terminal.onResize((size) => events.onResize({ cols: size.cols, rows: size.rows }));
  const refit = () => {
    // A hidden or empty container has no size: keep the one the terminal has.
    if (container.clientWidth > 0 && container.clientHeight > 0) fit.fit();
  };
  const observer = new ResizeObserver(refit);
  observer.observe(container);
  refit();
  return {
    write: (bytes) => terminal.write(bytes),
    setScreenReader: (on) => {
      terminal.options.screenReaderMode = on;
    },
    focus: () => terminal.focus(),
    fit: refit,
    size: () => ({ cols: terminal.cols, rows: terminal.rows }),
    lines: () => {
      const buffer = terminal.buffer.active;
      const lines: string[] = [];
      for (let index = 0; index < buffer.length; index++) {
        lines.push(buffer.getLine(index)?.translateToString(true) ?? "");
      }
      return lines;
    },
    dispose: () => {
      observer.disconnect();
      terminal.dispose();
    },
  };
}
