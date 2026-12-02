import { useEffect, useId, useRef, useState } from "react";
import { invokeCommand } from "../lib/ipc";
import type { ApplyOutcome, ResourceRef, Revision, RolloutHistory } from "../types";
import { GitOpsNotice } from "./GitOpsNotice";
import { OutcomeBox } from "./OutcomeBox";
import { rich, useI18n, type Said } from "../lib/i18n-context";
import { useWriteBlock } from "../lib/write-guard-context";
import { WriteBlockNote, WriteButton } from "./WriteBlock";

/**
 * The recorded revisions of a Deployment and the rollback to one of them. A rollback restores the
 * Pod template (images, variables, resources) of that revision and nothing else; the screen says
 * what it does not undo, and the confirmation names the target and the revision.
 */
export function RevisionHistory({
  reference,
  contextLabel,
  onReload,
  onApplied,
}: {
  reference: ResourceRef;
  contextLabel: string;
  onReload: () => void;
  /** The cluster applied the rollback: the rollout is followed. */
  onApplied: () => void;
}) {
  const { t, say } = useI18n();
  const block = useWriteBlock(reference.connectionId);
  const note = useId();
  const [history, setHistory] = useState<RolloutHistory | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Said | null>(null);
  const [chosen, setChosen] = useState<Revision | null>(null);
  const [working, setWorking] = useState(false);
  const [outcome, setOutcome] = useState<ApplyOutcome | null>(null);
  const [failure, setFailure] = useState<Said | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  // Set on every mount: a development build mounts, unmounts and mounts again.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const next = await invokeCommand("rollout_history", { reference });
      if (!mounted.current) return;
      setHistory(next);
      setChosen(null);
    } catch (failed) {
      if (!mounted.current) return;
      setHistory(null);
      setError(typeof failed === "string" ? failed : { key: "rh.failedRead" });
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  async function rollback(revision: Revision) {
    if (inFlight.current || block !== null) return;
    inFlight.current = true;
    setWorking(true);
    setFailure(null);
    setOutcome(null);
    try {
      const result = await invokeCommand("rollback_deployment", {
        reference,
        revision: revision.revision,
      });
      if (!mounted.current) return;
      setOutcome(result);
      setChosen(null);
      if (result.state === "applied") {
        onApplied();
        setHistory(null);
      }
    } catch (failed) {
      if (!mounted.current) return;
      setFailure(typeof failed === "string" ? failed : { key: "wf.failed" });
      setChosen(null);
    } finally {
      inFlight.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  return (
    <section aria-label={t("rh.title")} className="editor__rollout">
      <h3>{t("rh.title")}</h3>
      <div className="editor__actions">
        <button type="button" className="btn" disabled={loading || working} onClick={load}>
          {loading ? t("wl.reading") : history ? t("rh.refresh") : t("rh.view")}
        </button>
      </div>
      {error && <p role="alert">{say(error)}</p>}
      {history && (
        <>
          <WriteBlockNote block={block} id={note} />
          <p role="note">
            {t("rh.help")}
            {history.historyLimit !== null && ` ${t("rh.limit", { count: history.historyLimit })}`}
          </p>
          {history.paused && (
            <p role="note" className="editor__issue editor__issue--warning">
              {t("rh.paused")}
            </p>
          )}
          {history.partial && <p role="note">{t("rh.partial")}</p>}
          {history.revisions.length === 0 ? (
            <p>{t("rh.none")}</p>
          ) : (
            <table aria-label={t("rh.table")}>
              <thead>
                <tr>
                  <th>{t("rh.revision")}</th>
                  <th>ReplicaSet</th>
                  <th>{t("rh.images")}</th>
                  <th>{t("rd.colReason")}</th>
                  <th>{t("rh.created")}</th>
                  <th>{t("rd.colAction")}</th>
                </tr>
              </thead>
              <tbody>
                {history.revisions.map((revision) => (
                  <tr key={revision.revision}>
                    <td>
                      {revision.revision}
                      {revision.current ? ` (${t("rh.current")})` : ""}
                    </td>
                    <td>
                      <code>{revision.replicaSet}</code>
                    </td>
                    <td>{revision.images.join(", ") || "—"}</td>
                    <td>{revision.changeCause ?? "—"}</td>
                    <td>{revision.created ?? "—"}</td>
                    <td>
                      {!revision.current && (
                        <WriteButton
                          block={block}
                          noteId={note}
                          className="btn btn--small"
                          disabled={working || history.paused}
                          aria-label={t("rh.rollbackTo", { revision: revision.revision })}
                          onClick={() => setChosen(revision)}
                        >
                          {t("rh.rollback")}
                        </WriteButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {chosen && (
            <div role="group" aria-label={t("rh.confirmGroup")} className="editor__confirm">
              <p>
                {rich(t("rh.confirmTitle"), {
                  resource: <code>{reference.resource}</code>,
                  name: <strong>{reference.name}</strong>,
                  revision: <strong>{chosen.revision}</strong>,
                  images: chosen.images.join(", ") || t("rh.noImages"),
                })}
              </p>
              <dl>
                <dt>{t("rd.context")}</dt>
                <dd>{contextLabel}</dd>
                <dt>{t("rd.namespace")}</dt>
                <dd>{reference.namespace ?? "cluster"}</dd>
                <dt>UID</dt>
                <dd>
                  <code>{reference.uid}</code>
                </dd>
              </dl>
              <GitOpsNotice beforeWrite />
              <div className="editor__actions">
                <WriteButton
                  block={block}
                  noteId={note}
                  className="btn btn--primary"
                  disabled={working}
                  onClick={() => rollback(chosen)}
                >
                  {working ? t("wf.sending") : t("rh.send")}
                </WriteButton>
                <button
                  type="button"
                  className="btn"
                  disabled={working}
                  onClick={() => setChosen(null)}
                >
                  {t("common.cancel")}
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {failure && <p role="alert">{say(failure)}</p>}
      {outcome && <OutcomeBox outcome={outcome} onReload={onReload} />}
    </section>
  );
}
