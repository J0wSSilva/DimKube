import { useCallback, useEffect, useState } from "react";
import { diagnoseDependency, dependencySummary } from "../lib/dependencies";
import type { DependencyLevel } from "../lib/dependencies";
import { invokeCommand } from "../lib/ipc";
import { useI18n, type Said } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";
import type { ConnectionInfo, DependencyInfo } from "../types";
import "./StatusPill.css";

const LEVEL_TONE: Record<DependencyLevel, string> = {
  ok: "ok",
  info: "muted",
  warn: "warn",
  error: "error",
};

const STATUS_TEXT: Record<DependencyInfo["status"], MessageKey> = {
  found: "dl.found",
  script: "dl.script",
  missing: "dl.missing",
};

const ROLE_TEXT: Record<DependencyInfo["role"], MessageKey> = {
  kubectl: "dl.roleKubectl",
  helm: "dl.roleHelm",
  "cloud-cli": "dl.roleCloud",
  "credential-plugin": "dl.rolePlugin",
};

/**
 * The programs outside the app (kubectl, Helm, the cloud CLIs and the credential plugins of managed
 * clusters), looked for in the PATH of the app. The search only looks at the file system: nothing is
 * started, so no version is shown, and nothing is installed. A program a loaded kubeconfig needs as
 * its credential plugin is called out together with the contexts that need it.
 */
export function DependencyList({
  connections = [],
}: {
  connections?: ReadonlyArray<Pick<ConnectionInfo, "name" | "authentication">>;
}) {
  const [items, setItems] = useState<DependencyInfo[] | null>(null);
  const { t, tb, say } = useI18n();
  const [error, setError] = useState<Said | null>(null);
  const [checking, setChecking] = useState(false);

  const check = useCallback(async (isCurrent: () => boolean = () => true) => {
    setChecking(true);
    try {
      const found = await invokeCommand("terminal_dependencies");
      if (!isCurrent()) return;
      setItems(found);
      setError(null);
    } catch (failure) {
      if (!isCurrent()) return;
      setItems(null);
      setError(typeof failure === "string" && failure !== "" ? failure : { key: "dl.failed" });
    } finally {
      if (isCurrent()) setChecking(false);
    }
  }, []);

  useEffect(() => {
    let current = true;
    void check(() => current);
    return () => {
      current = false;
    };
  }, [check]);

  const diagnoses = items?.map((item) => ({
    item,
    diagnosis: diagnoseDependency(item, connections),
  }));
  const summary = diagnoses ? dependencySummary(diagnoses.map((entry) => entry.diagnosis)) : null;

  return (
    <section className="dependencies" aria-label={t("dl.title")}>
      <h3>{t("dl.title")}</h3>
      <p className="terminal-panel__path">{t("dl.intro")}</p>
      {error && <p role="alert">{say(error)}</p>}
      {summary && (
        <p
          aria-live="polite"
          className={`dependencies__summary dependencies__summary--${summary.level}`}
        >
          {tb(summary.text)}
        </p>
      )}
      {diagnoses && (
        <ul className="dependencies__list">
          {diagnoses.map(({ item, diagnosis }) => (
            <li
              key={item.id}
              className={`dependencies__item dependencies__item--${diagnosis.level}`}
              aria-label={`${item.label}: ${t(STATUS_TEXT[item.status])}`}
            >
              <p className="dependencies__head">
                <strong>{item.label}</strong>{" "}
                <span className={`pill pill--${LEVEL_TONE[diagnosis.level]}`}>
                  <span className="pill__dot" aria-hidden="true" />
                  {t(STATUS_TEXT[item.status])}
                </span>{" "}
                <span className="muted">({t(ROLE_TEXT[item.role])})</span>
              </p>
              {item.path && (
                <p className="terminal-panel__path">
                  <code>{item.path}</code>
                </p>
              )}
              <p className="dependencies__text">{tb(diagnosis.text)}</p>
              {diagnosis.contexts.length > 0 && (
                <p className="terminal-panel__path">
                  {t("dl.contexts")}{" "}
                  {diagnosis.contexts.map((name) => (
                    <code key={name}>{name} </code>
                  ))}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="editor__actions">
        <button
          type="button"
          className="btn btn--small"
          disabled={checking}
          onClick={() => void check()}
        >
          {t("dl.recheck")}
        </button>
      </div>
    </section>
  );
}
