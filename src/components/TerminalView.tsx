import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import { useShortcuts } from "../lib/shortcuts-context";
import { leavesTerminal } from "../lib/shortcuts";
import {
  openTerminal,
  type TerminalEvents,
  type TerminalSession,
  type TerminalSize,
} from "../lib/terminal";

/**
 * The visual terminal: an emulator that shows the bytes of a PTY and sends back what is typed.
 * `onReady` gives the session once it is open (to write output into it) and `null` when it goes
 * away; the handlers can change between renders without restarting the terminal.
 */
export function TerminalView({
  label,
  onInput,
  onResize,
  onReady,
  screenReader = false,
}: {
  label: string;
  onInput: TerminalEvents["onInput"];
  onResize: (size: TerminalSize) => void;
  onReady: (session: TerminalSession | null) => void;
  /** Expose the output to screen readers; can change while the terminal is open. */
  screenReader?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const handlers = useRef({ onInput, onResize, onReady, screenReader });
  const opened = useRef<TerminalSession | null>(null);
  const { combos } = useShortcuts();
  const combosRef = useRef(combos);
  useEffect(() => {
    combosRef.current = combos;
  });
  useEffect(() => {
    handlers.current = { onInput, onResize, onReady, screenReader };
  });
  useEffect(() => {
    opened.current?.setScreenReader(screenReader);
  }, [screenReader]);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const session = openTerminal(
      element,
      {
        onInput: (data) => handlers.current.onInput(data),
        onResize: (size) => handlers.current.onResize(size),
      },
      label,
      {
        screenReader: handlers.current.screenReader,
        isAppKey: (event) => leavesTerminal(event, combosRef.current),
      },
    );
    opened.current = session;
    handlers.current.onReady(session);
    // The size the terminal opened with is the first one the program must know.
    handlers.current.onResize(session.size());
    return () => {
      handlers.current.onReady(null);
      opened.current = null;
      session.dispose();
    };
  }, [label]);
  return <div ref={container} className="terminal" role="group" aria-label={label} />;
}
