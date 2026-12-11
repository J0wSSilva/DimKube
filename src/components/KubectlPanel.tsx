import { displayPath } from "../lib/display-path";
import { useEffect, useRef, useState } from "react";
import { invokeCommand } from "../lib/ipc";
import { MAX_SCREEN_LINES, quoteLine, splitArguments } from "../lib/kubectl-contract";
import { busy, IDLE, useKubectlRuns, type RunView } from "../lib/use-kubectl-run";
import { useKubectlStore } from "../lib/use-kubectl-store";
import type { ConnectionInfo, KubectlHistoryEntry, KubectlInfo, KubectlPreview } from "../types";
import { KubectlFavorites } from "./KubectlFavorites";
import { KubectlHistory } from "./KubectlHistory";
import { useI18n, type Said } from "../lib/i18n-context";
import type { Language, MessageKey } from "../lib/i18n";

const ORIGINS: Record<"configured" | "path", MessageKey> = {
  configured: "kc.originConfigured",
  path: "kc.originPath",
};

const seconds = (ms: number, language: Language) =>
  ms < 1000
    ? `${ms} ms`
    : `${(ms / 1000).toFixed(1)}`.replace(".", language === "en" ? "." : ",") + " s";

/** The line that says how a run stands; the command's own words are never part of it. */
function runStatus(view: RunView, language: Language): Said {
  const took = seconds(view.durationMs, language);
  switch (view.state) {
    case "starting":
      return { key: "kc.starting" };
    case "running":
      return { key: "kc.running" };
    case "exited":
      if (view.signaled) return { key: "kc.signaled", params: { took } };
      return view.exitCode === 0
        ? { key: "kc.done", params: { took } }
        : view.exitCode === null
          ? { key: "kc.endedUnknown", params: { took } }
          : { key: "kc.ended", params: { code: view.exitCode, took } };
    case "cancelled":
      return { key: "kc.cancelled", params: { took } };
    default:
      return view.message ?? { key: "kc.finished" };
  }
}

const failureText = (failure: unknown, fallback: Said): Said =>
  typeof failure === "string" ? failure : fallback;

/**
 * The kubectl console: where the binary is, the exact command and target the DimKube runs for a
 * trusted connection and an explicit namespace, the run with its incremental output, and the
 * optional history and favourites. There is one session per destination (connection and
 * namespace): each keeps its own command line and its own run, and a destination runs one command
 * at a time. The backend validates everything again: a read-only verb first and no flag that
 * would change the context, kubeconfig, server, identity or namespace.
 */
export function KubectlPanel({
  connections,
  labels,
  preferred,
  defaultNamespace,
}: {
  connections: ConnectionInfo[];
  labels: Record<string, string>;
  /** The connection to start from, if it is usable. */
  preferred: string | null;
  defaultNamespace: string;
}) {
  const { t, tb, say, language } = useI18n();
  const usable = connections.filter((row) => row.trusted && !row.error);
  const [selected, setSelected] = useState("");
  const [namespace, setNamespace] = useState<string | null>(null);
  const [lines, setLines] = useState<Record<string, string>>({});
  const [skipHistory, setSkipHistory] = useState(false);
  const [binaryPath, setBinaryPath] = useState("");
  const [info, setInfo] = useState<KubectlInfo | null>(null);
  const [infoError, setInfoError] = useState<Said | null>(null);
  const [locating, setLocating] = useState(false);
  const [preview, setPreview] = useState<KubectlPreview | null>(null);
  const [previewError, setPreviewError] = useState<Said | null>(null);
  const [notices, setNotices] = useState<string[]>([]);
  const [previewing, setPreviewing] = useState(false);
  const { views, start, cancel } = useKubectlRuns();
  const store = useKubectlStore();
  const output = useRef<HTMLPreElement>(null);
  const following = useRef(true);

  const connectionId = usable.some((row) => row.id === selected)
    ? selected
    : usable.some((row) => row.id === preferred)
      ? (preferred as string)
      : (usable[0]?.id ?? "");
  const currentNamespace = namespace ?? defaultNamespace;
  const path = binaryPath.trim() === "" ? null : binaryPath.trim();
  // One session per destination.
  const key = `${connectionId}/${currentNamespace}`;
  const line = lines[key] ?? "";
  const view = views[key] ?? IDLE;
  const setLine = (text: string) =>
    setLines((all) => {
      const { [key]: _removed, ...rest } = all;
      return text === "" ? rest : { ...rest, [key]: text };
    });

  // What was shown for another destination does not describe this one.
  useEffect(() => {
    setPreview(null);
    setPreviewError(null);
    setNotices([]);
    following.current = true;
  }, [key]);

  // Keeps the newest line in view, unless the reader scrolled up to look at something.
  useEffect(() => {
    const element = output.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [view.lines]);

  async function locate() {
    setLocating(true);
    setInfoError(null);
    setInfo(null);
    try {
      setInfo(await invokeCommand("locate_kubectl", { binaryPath: path }));
    } catch (failure) {
      setInfoError(failureText(failure, { key: "kc.locateFailed" }));
    } finally {
      setLocating(false);
    }
  }

  async function execute() {
    setPreviewError(null);
    setNotices([]);
    const split = splitArguments(line);
    if ("error" in split) {
      setPreviewError(split.error);
      return;
    }
    setNotices(split.notices);
    following.current = true;
    await start(
      key,
      {
        connectionId,
        namespace: currentNamespace,
        args: split.args,
        binaryPath: path,
        record: !skipHistory,
      },
      // A command that went into the history shows up in the list right away.
      (recorded) => {
        if (recorded) void store.reload();
      },
    );
  }

  async function show() {
    setPreview(null);
    setPreviewError(null);
    setNotices([]);
    const split = splitArguments(line);
    if ("error" in split) {
      setPreviewError(split.error);
      return;
    }
    setNotices(split.notices);
    setPreviewing(true);
    try {
      setPreview(
        await invokeCommand("preview_kubectl", {
          connectionId,
          namespace: currentNamespace,
          args: split.args,
          binaryPath: path,
        }),
      );
    } catch (failure) {
      setPreviewError(failureText(failure, { key: "kc.previewFailed" }));
    } finally {
      setPreviewing(false);
    }
  }

  /** From the history: the namespace and the connection of the same name, then the words. */
  function applyEntry(entry: KubectlHistoryEntry) {
    const same = usable.filter((row) => row.name === entry.context);
    const target = same.length === 1 ? same[0].id : connectionId;
    if (same.length === 1) setSelected(target);
    setNamespace(entry.namespace);
    const text = quoteLine(entry.args);
    if (text === null) return;
    setLines((all) => ({ ...all, [`${target}/${entry.namespace}`]: text }));
  }

  // The words of the line when it can be saved as a favourite.
  const split = splitArguments(line);
  const savable = "args" in split && split.args.length > 0 ? split.args : null;

  return (
    <section aria-label={t("kc.title")} className="kubectl">
      <h2>{t("kc.title")}</h2>
      <p>{t("kc.help")}</p>
      <h3>{t("kc.binary")}</h3>
      <label>
        {t("exec.kubectlPath")}
        <input
          value={binaryPath}
          maxLength={1024}
          placeholder={t("kc.pathHint")}
          onChange={(event) => setBinaryPath(event.target.value)}
        />
      </label>{" "}
      <button type="button" className="btn" disabled={locating} onClick={() => void locate()}>
        {locating ? t("kc.locating") : t("kc.locate")}
      </button>
      {infoError && <p role="alert">{say(infoError)}</p>}
      {info && (
        <div role="status" aria-label={t("kc.binaryLabel")}>
          <p>
            {t("kc.clientVersion")} <strong>{info.version.gitVersion}</strong> (
            {info.version.platform})
          </p>
          <p>
            {t("kc.path")} <code>{info.path}</code> · {t("kc.origin")} {t(ORIGINS[info.origin])}
          </p>
          {!info.version.tested && <p role="alert">{t("kc.untested")}</p>}
        </div>
      )}
      <h3>{t("kc.target")}</h3>
      {usable.length === 0 ? (
        <p role="status">{t("kc.noConnection")}</p>
      ) : (
        <>
          <label>
            {t("kc.connection")}
            <select value={connectionId} onChange={(event) => setSelected(event.target.value)}>
              {usable.map((row) => (
                <option key={row.id} value={row.id}>
                  {labels[row.id] ?? row.name} · {displayPath(row.source)}
                </option>
              ))}
            </select>
          </label>{" "}
          <label>
            {t("rd.namespace")}
            <input
              value={currentNamespace}
              maxLength={63}
              onChange={(event) => setNamespace(event.target.value)}
            />
          </label>
          <label>
            {t("kc.command")}
            <input
              value={line}
              maxLength={8192}
              placeholder={t("kc.commandHint")}
              onChange={(event) => setLine(event.target.value)}
            />
          </label>{" "}
          {store.view?.historyEnabled && (
            <label className="kubectl__check">
              <input
                type="checkbox"
                checked={skipHistory}
                onChange={(event) => setSkipHistory(event.target.checked)}
              />
              {t("kc.skipHistory")}
            </label>
          )}
          <button
            type="button"
            className="btn"
            disabled={previewing || line.trim() === ""}
            onClick={() => void show()}
          >
            {previewing ? t("kc.building") : t("kc.show")}
          </button>{" "}
          <button
            type="button"
            className="btn"
            disabled={busy(view) || line.trim() === ""}
            onClick={() => void execute()}
          >
            {t("kc.execute")}
          </button>
          {busy(view) && (
            <>
              {" "}
              <button type="button" className="btn" onClick={() => cancel(key)}>
                {t("kc.cancelRun")}
              </button>
            </>
          )}
        </>
      )}
      {previewError && <p role="alert">{say(previewError)}</p>}
      {notices.map((notice) => (
        <p key={notice} role="status">
          {tb(notice)}
        </p>
      ))}
      {preview && (
        <div role="region" aria-label={t("kc.targetLabel")}>
          <dl>
            <dt>{t("kc.binary")}</dt>
            <dd>
              <code>{preview.path}</code> ({t(ORIGINS[preview.origin])})
            </dd>
            <dt>{t("rd.context")}</dt>
            <dd>{preview.context}</dd>
            <dt>{t("rd.namespace")}</dt>
            <dd>{preview.namespace}</dd>
          </dl>
          <p>{t("kc.displayOnly")}</p>
          <pre aria-label={t("kc.commandLine")}>
            <code>{preview.display}</code>
          </pre>
          <p>{t("kc.argsOne")}</p>
          <ol aria-label={t("exec.arguments")}>
            {preview.argv.map((word, index) => (
              <li key={index}>
                <code>{word}</code>
              </li>
            ))}
          </ol>
          <p>{t("kc.kubeconfigNote")}</p>
        </div>
      )}
      {view.state !== "idle" && (
        <section aria-label={t("kc.run")} className="kubectl__run">
          <h3>{t("kc.run")}</h3>
          {view.preview && (
            <p>
              <code>{view.preview.display}</code>
            </p>
          )}
          <p role="status" aria-label={t("kc.runState")}>
            {say(runStatus(view, language))}
          </p>
          {view.recorded && <p role="status">{t("kc.recorded")}</p>}
          {view.lost > 0 && <p role="status">{t("kc.lost", { count: view.lost })}</p>}
          {view.total > view.lines.length && (
            <p role="status">{t("kc.showingLast", { max: MAX_SCREEN_LINES, total: view.total })}</p>
          )}
          {view.truncated > 0 && (
            <p role="status">{t("kc.truncated", { count: view.truncated })}</p>
          )}
          <pre
            ref={output}
            className="kubectl__output"
            aria-label={t("kc.output")}
            tabIndex={0}
            onScroll={(event) => {
              const element = event.currentTarget;
              following.current =
                element.scrollHeight - element.scrollTop - element.clientHeight < 24;
            }}
          >
            {view.lines.map((item, index) => (
              <span
                key={view.total - view.lines.length + index}
                className={`kubectl__line kubectl__line--${item.stream}`}
                data-stream={item.stream}
              >
                {item.text}
                {"\n"}
              </span>
            ))}
          </pre>
        </section>
      )}
      {store.error && <p role="alert">{say(store.error)}</p>}
      {store.view?.warning && <p role="status">{tb(store.view.warning)}</p>}
      {store.view && (
        <>
          <KubectlFavorites
            favorites={store.view.favorites}
            currentLine={savable}
            onUse={setLine}
            onSave={store.saveFavorite}
            onDelete={(id) => void store.deleteFavorite(id)}
          />
          <KubectlHistory
            enabled={store.view.historyEnabled}
            entries={store.view.history}
            onToggle={(enabled) => void store.setHistory(enabled)}
            onUse={applyEntry}
            onDelete={(id) => void store.deleteEntry(id)}
            onClear={() => void store.clearHistory()}
          />
        </>
      )}
    </section>
  );
}
