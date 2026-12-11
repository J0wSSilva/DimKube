import { useEffect, useState } from "react";
import { invokeCommand } from "../lib/ipc";
import { rich, useI18n, type Said } from "../lib/i18n-context";
import type { ConnectionInfo, ShellInfo } from "../types";
import { DependencyList } from "./DependencyList";
import { LiveTerminal } from "./LiveTerminal";
import { ScreenReaderOption } from "./ScreenReaderOption";

/** A request, from the sidebar, for a shell already pointed at a context (and a namespace). */
export type TerminalLaunch = {
  /** Changes with every request, so asking again opens a new terminal. */
  n: number;
  connectionId: string;
  namespace: string | null;
  /** The name shown for the context. */
  name: string;
};

/**
 * Terminals of this machine. The warning is part of the screen on purpose: a terminal is not
 * read-only, and what is typed in it does not pass through the confirmations of the rest of the
 * app. Nothing that is typed or printed is saved or recorded.
 */
export function TerminalPanel({
  connections = [],
  launch = null,
}: {
  /** A shell already pointed at a context, asked for from the sidebar. */
  launch?: TerminalLaunch | null;
  /** The loaded contexts, to say which of them need a missing program as their credential plugin. */
  connections?: ReadonlyArray<Pick<ConnectionInfo, "name" | "authentication">>;
}) {
  const [shells, setShells] = useState<ShellInfo[] | null>(null);
  const { t, tb, say } = useI18n();
  const [error, setError] = useState<Said | null>(null);
  const [shell, setShell] = useState("");
  const [cwd, setCwd] = useState("");
  const [running, setRunning] = useState<{
    shell: ShellInfo;
    cwd: string | null;
    n: number;
  } | null>(null);
  const [count, setCount] = useState(0);
  const [ended, setEnded] = useState<Said | null>(null);
  const [screenReader, setScreenReader] = useState(false);
  // The request whose terminal was closed: a request is shown until its terminal is closed.
  const [closedLaunch, setClosedLaunch] = useState(0);

  useEffect(() => {
    let cancelled = false;
    invokeCommand("terminal_shells")
      .then((found) => {
        if (cancelled) return;
        setShells(found);
        setShell(found.find((item) => item.default)?.id ?? found[0]?.id ?? "");
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setShells([]);
        setError(typeof failure === "string" ? failure : { key: "tp.shellsFailed" });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const chosen = shells?.find((item) => item.id === shell) ?? null;

  return (
    <section className="terminal-panel" aria-label={t("tp.title")}>
      <h2>{t("tp.title")}</h2>
      <p role="note" className="terminal-panel__warning">
        {rich(t("tp.warning"), {
          lead: <strong>{t("exec.warningLead")}</strong>,
          notReadonly: <strong>{t("exec.warningNotReadonly")}</strong>,
          code: <code>kubectl delete</code>,
        })}
      </p>
      {error && <p role="alert">{say(error)}</p>}
      {shells !== null && shells.length === 0 && !error && <p role="alert">{t("tp.noShells")}</p>}
      {shells !== null && shells.length > 0 && (
        <ScreenReaderOption checked={screenReader} onChange={setScreenReader} />
      )}
      {launch && launch.n !== closedLaunch && chosen && (
        <section aria-label={t("quick.scopedTitle", { name: launch.name })}>
          <h3>{t("quick.scopedTitle", { name: launch.name })}</h3>
          <p role="note" className="terminal-panel__path">
            {launch.namespace === null
              ? t("quick.scopedNote", { name: launch.name })
              : t("quick.scopedNoteNamespace", { name: launch.name, namespace: launch.namespace })}
          </p>
          <div className="editor__actions">
            <p>
              <strong>{tb(chosen.label)}</strong>
            </p>
            <button type="button" className="btn" onClick={() => setClosedLaunch(launch.n)}>
              {t("exec.close")}
            </button>
          </div>
          <LiveTerminal
            key={launch.n}
            target={{
              kind: "scoped",
              connectionId: launch.connectionId,
              namespace: launch.namespace,
              shell: chosen.id,
            }}
            label={t("quick.scopedTerminalOf", { name: launch.name })}
            screenReader={screenReader}
          />
        </section>
      )}
      {shells !== null && shells.length > 0 && !running && (
        <form
          className="terminal-panel__form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!chosen) return;
            setEnded(null);
            setRunning({ shell: chosen, cwd: cwd.trim() || null, n: count + 1 });
            setCount(count + 1);
          }}
        >
          <label>
            {t("tp.shell")}
            <select
              aria-label={t("tp.shell")}
              value={shell}
              onChange={(event) => setShell(event.target.value)}
            >
              {shells.map((item) => (
                <option key={item.id} value={item.id}>
                  {tb(item.label)}
                  {item.default ? ` (${t("tp.default")})` : ""}
                </option>
              ))}
            </select>
          </label>
          {chosen && (
            <p className="terminal-panel__path">
              {t("tp.program")} <code>{chosen.path}</code>
            </p>
          )}
          <label>
            {t("tp.cwd")}
            <input
              aria-label={t("tp.cwdShort")}
              value={cwd}
              placeholder={t("tp.cwdHint")}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setCwd(event.target.value)}
            />
          </label>
          <button type="submit" className="btn btn--primary" disabled={!chosen}>
            {t("tp.open")}
          </button>
          {ended && <p role="status">{say(ended)}</p>}
        </form>
      )}
      {running && (
        <>
          <div className="editor__actions">
            <p>
              <strong>{tb(running.shell.label)}</strong>
              {running.cwd ? (
                <>
                  {" "}
                  {t("tp.in")} <code>{running.cwd}</code>
                </>
              ) : null}
            </p>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setEnded({ key: "term.endedStatus" });
                setRunning(null);
              }}
            >
              {t("exec.close")}
            </button>
          </div>
          <LiveTerminal
            key={running.n}
            target={{ kind: "local", shell: running.shell.id, cwd: running.cwd }}
            label={t("tp.terminalOf", { shell: tb(running.shell.label) })}
            screenReader={screenReader}
            onEnded={() => undefined}
          />
          <div className="editor__actions">
            <button
              type="button"
              className="btn btn--small"
              onClick={() => {
                setEnded(null);
                setRunning({ ...running, n: count + 1 });
                setCount(count + 1);
              }}
            >
              {t("tp.reopen")}
            </button>
          </div>
        </>
      )}
      <DependencyList connections={connections} />
    </section>
  );
}
