import { useEffect, useId, useRef, useState } from "react";
import { invokeCommand } from "../lib/ipc";
import type { ApplyOutcome, ResourceRef } from "../types";
import { GitOpsNotice } from "./GitOpsNotice";
import { OutcomeBox } from "./OutcomeBox";
import { rich, useI18n, type Said } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";
import { useWriteBlock } from "../lib/write-guard-context";
import { WriteBlockNote, WriteButton } from "./WriteBlock";
import { Icon } from "./Icon";

/** What deleting each kind takes with it, beyond the object itself. */
const IMPACT: Record<string, { text: MessageKey; severe: boolean }> = {
  namespaces: { text: "dp.impactNamespaces", severe: true },
  customresourcedefinitions: { text: "dp.impactCrd", severe: true },
  nodes: { text: "dp.impactNodes", severe: false },
  persistentvolumes: { text: "dp.impactPv", severe: false },
  persistentvolumeclaims: { text: "dp.impactPvc", severe: false },
  secrets: { text: "dp.impactSecrets", severe: false },
  storageclasses: { text: "dp.impactStorageClasses", severe: false },
};

/**
 * Deletes the opened object. The target is named in full, its name is typed back, and a namespace
 * or a CRD (which take everything inside with them) also needs an explicit acknowledgement. The
 * delete is never forced: finalizers and graceful termination are respected, and an accepted
 * delete that leaves the object is shown as "in progress", never as "deleted".
 */
export function DeletePanel({
  reference,
  contextLabel,
  onReload,
}: {
  reference: ResourceRef;
  contextLabel: string;
  onReload: () => void;
}) {
  const { t, say } = useI18n();
  const block = useWriteBlock(reference.connectionId);
  const note = useId();
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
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

  const impact = IMPACT[reference.resource];
  const gone = outcome?.state === "deleted";
  const ready = typed === reference.name && (!impact?.severe || acknowledged);

  async function send() {
    if (inFlight.current || !ready || block !== null) return;
    inFlight.current = true;
    setWorking(true);
    setFailure(null);
    setOutcome(null);
    try {
      const result = await invokeCommand("delete_resource", {
        reference,
        confirmation: typed,
      });
      if (!mounted.current) return;
      setOutcome(result);
      setConfirming(false);
    } catch (error) {
      if (!mounted.current) return;
      setFailure(typeof error === "string" ? error : { key: "wf.failed" });
      setConfirming(false);
    } finally {
      inFlight.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  return (
    <section aria-label={t("dp.label")} className="editor__apply">
      <h2>{t("dp.title")}</h2>
      <p>{t("dp.help")}</p>
      <WriteBlockNote block={block} id={note} />
      <div className="editor__actions">
        <WriteButton
          block={block}
          noteId={note}
          className="btn"
          disabled={working || confirming || gone}
          onClick={() => {
            setTyped("");
            setAcknowledged(false);
            setConfirming(true);
          }}
        >
          <Icon name="trash" size={14} />
          {t("dp.open")}
        </WriteButton>
      </div>
      {confirming && (
        <div role="group" aria-label={t("dp.group")} className="editor__confirm">
          <p>
            {rich(t("dp.confirmTitle"), {
              resource: <code>{reference.resource}</code>,
              name: <strong>{reference.name}</strong>,
            })}
          </p>
          <dl>
            <dt>{t("rd.context")}</dt>
            <dd>{contextLabel}</dd>
            <dt>{t("rd.namespace")}</dt>
            <dd>{reference.namespace ?? "cluster"}</dd>
            <dt>{t("rd.colType")}</dt>
            <dd>
              <code>
                {reference.group ? reference.group + "/" : ""}
                {reference.version}
              </code>{" "}
              <code>{reference.resource}</code>
            </dd>
            <dt>UID</dt>
            <dd>
              <code>{reference.uid}</code>
            </dd>
          </dl>
          {impact && (
            <p
              role="note"
              className={"editor__issue editor__issue--" + (impact.severe ? "error" : "warning")}
            >
              {t(impact.text)}
            </p>
          )}
          <GitOpsNotice beforeWrite />
          <label>
            {rich(t("dp.type"), { name: <strong>{reference.name}</strong> })}{" "}
            <input
              type="text"
              aria-label={t("dp.typeLabel")}
              autoComplete="off"
              spellCheck={false}
              value={typed}
              disabled={working}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          {impact?.severe && (
            <label className="editor__check">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              {t("dp.acknowledge")}
            </label>
          )}
          <div className="editor__actions">
            <WriteButton
              block={block}
              noteId={note}
              className="btn btn--primary"
              disabled={working || !ready}
              onClick={send}
            >
              {working ? t("wf.sending") : t("dp.send")}
            </WriteButton>
            <button
              type="button"
              className="btn"
              disabled={working}
              onClick={() => setConfirming(false)}
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}
      {failure && <p role="alert">{say(failure)}</p>}
      {outcome && <OutcomeBox outcome={outcome} onReload={onReload} />}
      {(outcome?.state === "deleted" || outcome?.state === "terminating") && (
        <p role="note">{t("dp.refresh")}</p>
      )}
    </section>
  );
}
