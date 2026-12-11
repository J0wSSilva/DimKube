import { useCallback, useEffect, useRef, useState } from "react";
import {
  firstProblem,
  fixKey,
  hintsFor,
  type CheckCode,
  type EnvironmentId,
  type StepId,
  type Via,
} from "../lib/diagnostics-contract";
import { rich, useT } from "../lib/i18n-context";
import { invokeCommand } from "../lib/ipc";
import type {
  ConnectionInfo,
  ConnectivityReport,
  DiagnosticCheck,
  DiagnosticStatus,
  EnvironmentReport,
} from "../types";
import "./StatusPill.css";
import "./DiagnosticsTab.css";

/** Asks the tab to diagnose a connection, as the "Diagnosticar" button of a failure notice does. */
export type DiagnosticsRequest = { connectionId: string; seq: number };

type Props = {
  connections: ConnectionInfo[];
  labels: Record<string, string>;
  /** The connection to start with: the first one being queried. */
  preferred: string | null;
  request: DiagnosticsRequest | null;
};

type Load<T> =
  { kind: "idle" } | { kind: "running" } | { kind: "failed" } | { kind: "done"; report: T };

const TONES: Record<DiagnosticStatus, string> = {
  ok: "ok",
  warn: "warn",
  fail: "error",
  skipped: "muted",
};

const PLATFORMS = { windows: "Windows", macos: "macOS", linux: "Linux" } as const;

function StatusBadge({ status }: { status: DiagnosticStatus }) {
  const t = useT();
  return (
    <span className={`pill pill--${TONES[status]}`}>
      <span className="pill__dot" aria-hidden="true" />
      {t(`diag.status.${status}` as const)}
    </span>
  );
}

/**
 * One result: the status in words (never only a color), what was found, what to do when it is a
 * problem, and the advice that depends on where the address lies and whether a proxy is in the way.
 */
function CheckRow({ check, name, via }: { check: DiagnosticCheck; name: string; via: Via }) {
  const t = useT();
  const code = check.code as CheckCode;
  const value = check.value ?? t("diag.noValue");
  const params = { value: "{value}", count: Number(check.value) || 0 };
  // The text of a client that could not be built is a sentence of the app's own, shown as it is.
  const found =
    code === "api-client"
      ? t("diag.code.api-client", { value })
      : rich(t(`diag.code.${code}` as const, params), { value: <code>{value}</code> });
  const advice = check.status === "warn" || check.status === "fail" ? fixKey(code) : null;
  const hints = hintsFor(check, via);
  return (
    <li className="diagnostics__row" data-status={check.status}>
      <div className="diagnostics__head">
        <StatusBadge status={check.status} />
        <strong>{name}</strong>
      </div>
      <p>{found}</p>
      {check.scope && <p className="muted">{t(`diag.scope.${check.scope}` as const)}</p>}
      {advice && (
        <p className="diagnostics__fix">
          <strong>{t("diag.fixLabel")}</strong> {t(advice)}
        </p>
      )}
      {hints.map((hint) => (
        <p key={hint} className="diagnostics__fix">
          {t(hint)}
        </p>
      ))}
    </li>
  );
}

function Limits() {
  const t = useT();
  return (
    <section aria-labelledby="diagnostics-limits" className="diagnostics__block">
      <h3 id="diagnostics-limits">{t("diag.limits.title")}</h3>
      <p>{t("diag.limits.intro")}</p>
      <ul className="diagnostics__limits">
        <li>{t("diag.limits.vpn")}</li>
        <li>{t("diag.limits.proxy")}</li>
        <li>{t("diag.limits.bastion")}</li>
        <li>{t("diag.limits.wsl")}</li>
        <li>{t("diag.limits.tools")}</li>
      </ul>
      <p className="muted">{t("diag.limits.secrets")}</p>
    </section>
  );
}

/**
 * One request at a time: `start()` returns a check that stays true until a newer request starts or
 * the tab is left. An answer that fails the check is dropped. (A flag set by the effect, not a
 * counter bumped by its cleanup: React runs a cleanup and the effect again in development, and an
 * answer to a request made in between must still count.)
 */
function useLatest() {
  const counter = useRef(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useCallback(() => {
    const mine = ++counter.current;
    return () => mounted.current && counter.current === mine;
  }, []);
}

function useEnvironment() {
  const [state, setState] = useState<Load<EnvironmentReport>>({ kind: "running" });
  const start = useLatest();
  const started = useRef(false);
  const run = useCallback(() => {
    const current = start();
    setState({ kind: "running" });
    invokeCommand("diagnose_environment").then(
      (report) => {
        if (current()) setState({ kind: "done", report });
      },
      () => {
        if (current()) setState({ kind: "failed" });
      },
    );
  }, [start]);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    run();
  }, [run]);
  return [state, run] as const;
}

export function DiagnosticsTab({ connections, labels, preferred, request }: Props) {
  const t = useT();
  const [environment, recheck] = useEnvironment();
  const [chosen, setChosen] = useState<string | null>(request?.connectionId ?? preferred);
  const [connection, setConnection] = useState<{ id: string; state: Load<ConnectivityReport> }>({
    id: "",
    state: { kind: "idle" },
  });
  const start = useLatest();
  const handled = useRef(0);

  // The connection shown is the chosen one while it still exists, else the first.
  const selected = connections.find((row) => row.id === chosen)?.id ?? connections[0]?.id ?? null;

  const run = useCallback(
    (id: string) => {
      const current = start();
      setConnection({ id, state: { kind: "running" } });
      invokeCommand("diagnose_connection", { connectionId: id }).then(
        (report) => {
          if (current()) setConnection({ id, state: { kind: "done", report } });
        },
        () => {
          if (current()) setConnection({ id, state: { kind: "failed" } });
        },
      );
    },
    [start],
  );

  // A request from a failure notice selects that connection and runs once per request.
  useEffect(() => {
    if (!request || request.seq === handled.current) return;
    handled.current = request.seq;
    if (connections.some((row) => row.id === request.connectionId)) {
      setChosen(request.connectionId);
      run(request.connectionId);
    }
  }, [request, connections, run]);

  const shown = connection.id === selected ? connection.state : ({ kind: "idle" } as const);
  const busy = shown.kind === "running";
  const label = (id: string) => labels[id] ?? connections.find((row) => row.id === id)?.name ?? id;

  return (
    <section aria-label={t("diag.title")} className="editor__apply diagnostics">
      <h2>{t("diag.title")}</h2>
      <p className="muted">{t("diag.intro")}</p>

      <section aria-labelledby="diagnostics-deps" className="diagnostics__block">
        <h3 id="diagnostics-deps">{t("diag.deps.title")}</h3>
        <p>{t("diag.deps.intro")}</p>
        <button
          type="button"
          className="btn btn--small"
          onClick={recheck}
          disabled={environment.kind === "running"}
        >
          {environment.kind === "running" ? t("diag.deps.running") : t("diag.deps.refresh")}
        </button>
        {/* Only this line is a live region: a screen reader hears the verdict, not the whole list. */}
        <p aria-live="polite" className="diagnostics__verdict">
          {environment.kind === "done" && (
            <>
              <StatusBadge status={environment.report.verdict} />{" "}
              {t(
                `diag.deps.verdict.${environment.report.verdict as "ok" | "warn" | "fail"}` as const,
              )}{" "}
              <span className="muted">
                {t("diag.deps.platform", { platform: PLATFORMS[environment.report.platform] })}
              </span>
            </>
          )}
        </p>
        {environment.kind === "failed" && (
          <p role="alert" className="diagnostics__problem">
            {t("diag.deps.failed")}
          </p>
        )}
        {environment.kind === "done" && (
          <ul className="diagnostics__list">
            {environment.report.checks.map((check, index) => (
              <CheckRow
                key={`${check.id}-${check.code}-${index}`}
                check={check}
                name={t(`diag.env.${check.id as EnvironmentId}` as const)}
                via="unknown"
              />
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="diagnostics-conn" className="diagnostics__block">
        <h3 id="diagnostics-conn">{t("diag.conn.title")}</h3>
        <p>{t("diag.conn.intro")}</p>
        {connections.length === 0 ? (
          <p className="muted">{t("diag.conn.none")}</p>
        ) : (
          <div className="diagnostics__controls">
            <label>
              {t("diag.conn.select")}{" "}
              <select
                value={selected ?? ""}
                disabled={busy}
                onChange={(event) => setChosen(event.target.value)}
              >
                {connections.map((row) => (
                  <option key={row.id} value={row.id}>
                    {label(row.id)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn btn--small btn--primary"
              disabled={busy || selected === null}
              onClick={() => selected && run(selected)}
            >
              {busy ? t("diag.conn.running") : t("diag.conn.run")}
            </button>
          </div>
        )}
        <p aria-live="polite" className="diagnostics__verdict">
          {shown.kind === "done" && <Verdict report={shown.report} />}
        </p>
        {shown.kind === "failed" && (
          <p role="alert" className="diagnostics__problem">
            {t("diag.conn.failed")}
          </p>
        )}
        {shown.kind === "done" && <ConnectivityResult report={shown.report} />}
      </section>

      <Limits />
    </section>
  );
}

function Verdict({ report }: { report: ConnectivityReport }) {
  const t = useT();
  const problem = firstProblem(report);
  const verdict = report.verdict as "ok" | "warn" | "fail";
  return (
    <>
      <StatusBadge status={report.verdict} />{" "}
      {verdict === "fail" && problem
        ? t("diag.conn.verdict.fail", { step: t(`diag.step.${problem.id as StepId}` as const) })
        : t(`diag.conn.verdict.${verdict}` as const)}
    </>
  );
}

function ConnectivityResult({ report }: { report: ConnectivityReport }) {
  const t = useT();
  return (
    <>
      <p className="muted">{t(`diag.conn.via.${report.via}` as const)}</p>
      <ol className="diagnostics__list">
        {report.steps.map((step) => (
          <CheckRow
            key={step.id}
            check={step}
            name={t(`diag.step.${step.id as StepId}` as const)}
            via={report.via}
          />
        ))}
      </ol>
    </>
  );
}
