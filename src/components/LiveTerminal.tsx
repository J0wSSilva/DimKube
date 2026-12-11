import { useEffect, useRef, useState } from "react";
import { decodeBase64 } from "../lib/base64";
import { useI18n, type Said } from "../lib/i18n-context";
import { invokeCommand } from "../lib/ipc";
import type { ResourceRef } from "../types";
import { splitForWrite, type TerminalSession, type TerminalSize } from "../lib/terminal";
import { TerminalView } from "./TerminalView";
import { useWriteBlock } from "../lib/write-guard-context";

/**
 * How the terminal is started: a local shell, a local shell already pointed at a context (and a
 * namespace), a shell inside a container of a Pod, or a shell in a Pod the backend picks among the
 * ones a controller owns.
 */
export type TerminalTarget =
  | { kind: "local"; shell: string; cwd: string | null }
  | { kind: "scoped"; connectionId: string; namespace: string | null; shell: string }
  | {
      kind: "workload";
      reference: ResourceRef;
      /** null: the Pod's default container. */
      container: string | null;
      binaryPath: string | null;
    }
  | {
      kind: "container";
      reference: ResourceRef;
      container: string;
      shell: string;
      /** Only with the shell `direct`: the program and its arguments, run without a shell. */
      command: string[] | null;
      binaryPath: string | null;
    };

/** Said after a container shell ends with an error: the usual cause is an image without a shell. */
const NO_SHELL_HINT: Said = { key: "term.noShellHint" };

/** Said after a direct command ends with an error: there was no shell to blame. */
const DIRECT_HINT: Said = { key: "term.directHint" };

type Status = "opening" | "running" | "ended" | "failed";

/**
 * One terminal: starts the session when its emulator is ready (with the size the emulator has),
 * shows what the program prints, sends what is typed in order, follows the size, and closes the
 * session when it goes away. Leaving never leaves a process behind: the backend session is closed
 * on unmount, and a start that was still in flight is closed when it answers.
 */
export function LiveTerminal({
  target,
  label,
  screenReader = false,
  onEnded,
  onOpened,
}: {
  target: TerminalTarget;
  label: string;
  /** Expose the output to screen readers. */
  screenReader?: boolean;
  /** The program ended (or could not start): said once, with a fixed reason. */
  onEnded?: (reason: Said) => void;
  /** A controller shortcut started: which Pod and container the backend picked. */
  onOpened?: (picked: { pod: string; container: string }) => void;
}) {
  const { t, say } = useI18n();
  // A shell bound to a context was let in while the context was open to changes. If the protection
  // comes back (the unlock ran out, was taken back, or the mark changed) the backend refuses new
  // terminals but cannot take this one back, so the screen says so.
  const block = useWriteBlock(
    target.kind === "scoped"
      ? target.connectionId
      : target.kind === "workload" || target.kind === "container"
        ? target.reference.connectionId
        : null,
  );
  const [status, setStatus] = useState<Status>("opening");
  const [note, setNote] = useState<Said | null>(null);
  const generation = useRef(0);
  const sessionId = useRef<string | null>(null);
  const screen = useRef<TerminalSession | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const ended = useRef(onEnded);
  const opened = useRef(onOpened);
  useEffect(() => {
    ended.current = onEnded;
    opened.current = onOpened;
  });

  function finish(mine: number, next: Status, reason: Said) {
    if (generation.current !== mine) return;
    setStatus(next);
    setNote(reason);
    ended.current?.(reason);
  }

  async function start(session: TerminalSession, mine: number) {
    const size = session.size();
    let id: string;
    let picked: { pod: string; container: string } | null = null;
    try {
      if (target.kind === "workload") {
        const found = await invokeCommand("terminal_open_workload", {
          reference: target.reference,
          container: target.container,
          binaryPath: target.binaryPath,
          rows: size.rows,
          cols: size.cols,
        });
        id = found.id;
        picked = { pod: found.pod, container: found.container };
      } else if (target.kind === "scoped") {
        id = await invokeCommand("terminal_open_scoped", {
          connectionId: target.connectionId,
          namespace: target.namespace,
          shell: target.shell,
          rows: size.rows,
          cols: size.cols,
        });
      } else {
        id =
          target.kind === "local"
            ? await invokeCommand("terminal_open_local", {
                shell: target.shell,
                cwd: target.cwd,
                rows: size.rows,
                cols: size.cols,
              })
            : await invokeCommand("terminal_open_container", {
                reference: target.reference,
                container: target.container,
                shell: target.shell,
                command: target.command,
                binaryPath: target.binaryPath,
                rows: size.rows,
                cols: size.cols,
              });
      }
    } catch (error) {
      finish(mine, "failed", typeof error === "string" ? error : { key: "term.openFailed" });
      return;
    }
    // The emulator went away while the session was starting: nothing is left running.
    if (generation.current !== mine) {
      void invokeCommand("terminal_close", { id }).catch(() => undefined);
      return;
    }
    sessionId.current = id;
    if (picked) opened.current?.(picked);
    setStatus("running");
    let after = 0;
    while (generation.current === mine) {
      try {
        const poll = await invokeCommand("terminal_poll", { id, after, waitMs: 25_000 });
        if (generation.current !== mine) return;
        after = poll.seq;
        const bytes = decodeBase64(poll.data);
        if (bytes && bytes.length > 0) session.write(bytes);
        if (poll.lost > 0) {
          setNote({ key: "term.outputLost" });
        }
        if (poll.closed) {
          const failed = poll.state === "exited" && poll.exitCode !== null && poll.exitCode !== 0;
          const why: Said =
            poll.message ??
            (poll.state === "exited"
              ? poll.exitCode !== null
                ? { key: "term.exitedWith", params: { code: poll.exitCode } }
                : { key: "term.exited" }
              : { key: "term.ended" });
          const reason: Said =
            (target.kind === "container" || target.kind === "workload") &&
            failed &&
            poll.exitCode !== 130
              ? [
                  why,
                  target.kind === "container" && target.command !== null
                    ? DIRECT_HINT
                    : NO_SHELL_HINT,
                ]
              : why;
          // The session is over: what the backend held for it is released now, not at the unmount.
          sessionId.current = null;
          void invokeCommand("terminal_close", { id }).catch(() => undefined);
          finish(mine, "ended", reason);
          return;
        }
      } catch (error) {
        finish(
          mine,
          "failed",
          typeof error === "string" ? error : { key: "term.connectionFailed" },
        );
        return;
      }
    }
  }

  function onReady(session: TerminalSession | null) {
    if (session === null) {
      // The emulator is going away (or restarting): this start is over and its session closed.
      generation.current += 1;
      screen.current = null;
      const id = sessionId.current;
      sessionId.current = null;
      if (id) void invokeCommand("terminal_close", { id }).catch(() => undefined);
      return;
    }
    screen.current = session;
    generation.current += 1;
    setStatus("opening");
    setNote(null);
    void start(session, generation.current);
  }

  function onInput(data: string) {
    const id = sessionId.current;
    if (!id) return;
    // One after the other, so that what is typed arrives in order. A large paste goes in pieces
    // the backend accepts; if one fails the rest of that paste is not sent (no half-lines out of
    // order), and what is typed afterwards still goes.
    queue.current = queue.current
      .then(async () => {
        for (const piece of splitForWrite(data)) {
          await invokeCommand("terminal_write", { id, data: piece });
        }
      })
      .catch(() => undefined);
  }

  function onResize(size: TerminalSize) {
    const id = sessionId.current;
    if (!id) return;
    void invokeCommand("terminal_resize", { id, rows: size.rows, cols: size.cols }).catch(
      () => undefined,
    );
  }

  return (
    <div className="terminal-live">
      <TerminalView
        label={label}
        onInput={onInput}
        onResize={onResize}
        onReady={onReady}
        screenReader={screenReader}
      />
      {status === "running" && (block?.mode === "protected" || block?.mode === "readonly") && (
        <p role="note" className="write-block" data-write-block="open-session">
          {t("guard.openSession", { name: block.name })}
        </p>
      )}
      <p role="status" className="terminal-live__status">
        {status === "opening" && t("term.opening")}
        {status === "running" && t("term.running")}
        {(status === "ended" || status === "failed") && (note ? say(note) : t("term.endedStatus"))}
        {status === "running" && note ? ` ${say(note)}` : ""}
      </p>
    </div>
  );
}
