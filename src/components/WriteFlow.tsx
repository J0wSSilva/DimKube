import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { ApplyOutcome } from "../types";
import { GitOpsNotice } from "./GitOpsNotice";
import { OutcomeBox } from "./OutcomeBox";
import { useI18n, type Said } from "../lib/i18n-context";
import { useWriteBlock } from "../lib/write-guard-context";
import { WriteBlockNote, WriteButton } from "./WriteBlock";
import type { MessageKey } from "../lib/i18n";

/** The words of one kind of write, so that the same steps serve an apply, a patch and a creation. */
export type WriteLabels = {
  section: MessageKey;
  heading: MessageKey;
  /** "Apply…" / "Create…": opens the confirmation. */
  open: MessageKey;
  /** The group of the confirmation and its button. */
  group: MessageKey;
  confirm: MessageKey;
};

/**
 * The deliberate steps of a write: first a dry-run (the server validates and nothing is stored),
 * then a confirmation that names the target, then the write. A conflict is shown and stops there:
 * taking over another manager's fields is a separate, explicit choice (only where it applies).
 * Whatever comes back is shown as exactly what it is: checked, written, refused, or not known.
 */
export function WriteFlow({
  connectionId,
  noteId,
  labels,
  intro,
  run,
  describe,
  inputs,
  canTakeOver,
  onBusy,
  onApplied,
  onReload,
}: {
  /** The context the write goes to: while it is protected and locked, or read-only, every step is blocked. */
  connectionId: string;
  /** The note that already says why, when the caller shows it; otherwise this flow shows one. */
  noteId?: string;
  labels: WriteLabels;
  intro: ReactNode;
  /** Sends the dry-run or the write. `force` is only ever true after a conflict was chosen. */
  run: (dryRun: boolean, force: boolean) => Promise<ApplyOutcome>;
  /** The confirmation's title and the target rows; `checked` is what the dry-run answered. */
  describe: (checked: ApplyOutcome | null) => { title: ReactNode; rows: [string, ReactNode][] };
  /** What the server was asked about: another text or target is another request. */
  inputs: readonly [string, string];
  canTakeOver: boolean;
  onBusy: (busy: boolean) => void;
  onApplied: (outcome: ApplyOutcome) => void;
  /** Absent when there is no object on screen to load again (a creation). */
  onReload?: () => void;
}) {
  const { t, say } = useI18n();
  const block = useWriteBlock(connectionId);
  const ownNote = useId();
  const note = noteId ?? ownNote;
  const [working, setWorking] = useState(false);
  const [checked, setChecked] = useState<ApplyOutcome | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [takeOver, setTakeOver] = useState(false);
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
  // Another text is another request: what the server said about the old one says nothing about it.
  useEffect(() => {
    setChecked(null);
    setConfirming(false);
    setTakeOver(false);
    setOutcome(null);
    setFailure(null);
  }, [inputs[0], inputs[1]]);

  async function send(dryRun: boolean, force: boolean) {
    if (inFlight.current || block !== null) return;
    inFlight.current = true;
    setWorking(true);
    onBusy(true);
    setFailure(null);
    setConfirming(false);
    try {
      const result = await run(dryRun, force);
      if (!mounted.current) return;
      if (result.state === "applied") {
        onApplied(result);
        return;
      }
      setOutcome(result);
      setChecked(dryRun && result.state === "valid" ? result : null);
      setTakeOver(false);
    } catch (error) {
      if (!mounted.current) return;
      setOutcome(null);
      setChecked(null);
      setFailure(typeof error === "string" ? error : { key: "wf.failed" });
    } finally {
      inFlight.current = false;
      if (mounted.current) setWorking(false);
      onBusy(false);
    }
  }

  const conflict = canTakeOver && outcome?.state === "conflict";
  const confirmation = confirming ? describe(checked) : null;
  return (
    <section aria-label={t(labels.section)} className="editor__apply">
      <h3>{t(labels.heading)}</h3>
      <p>{intro}</p>
      {noteId === undefined && <WriteBlockNote block={block} id={note} />}
      <div className="editor__actions">
        <WriteButton
          block={block}
          noteId={note}
          className="btn"
          disabled={working}
          onClick={() => send(true, false)}
        >
          {working ? t("wf.sending") : t("wf.validate")}
        </WriteButton>
        <WriteButton
          block={block}
          noteId={note}
          className="btn btn--primary"
          disabled={working || !checked || confirming}
          onClick={() => setConfirming(true)}
        >
          {t(labels.open)}
        </WriteButton>
      </div>
      {!checked && !working && !outcome && (
        <p className="editor__hint">{t("wf.hint", { action: t(labels.open).replace("…", "") })}</p>
      )}
      {confirmation && (
        <div role="group" aria-label={t(labels.group)} className="editor__confirm">
          <p>{confirmation.title}</p>
          <dl>
            {confirmation.rows.map(([term, value]) => (
              <Fragment key={term}>
                <dt>{term}</dt>
                <dd>{value}</dd>
              </Fragment>
            ))}
          </dl>
          <GitOpsNotice beforeWrite />
          <div className="editor__actions">
            <WriteButton
              block={block}
              noteId={note}
              className="btn btn--primary"
              disabled={working}
              onClick={() => send(false, false)}
            >
              {t(labels.confirm)}
            </WriteButton>
            <button type="button" className="btn" onClick={() => setConfirming(false)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}
      {failure && <p role="alert">{say(failure)}</p>}
      {outcome && <OutcomeBox outcome={outcome} onReload={onReload} />}
      {conflict && (
        <div className="editor__takeover">
          {/* Taking over writes at once, without the confirmation above. */}
          <GitOpsNotice beforeWrite />
          <label className="editor__check">
            <input
              type="checkbox"
              checked={takeOver}
              onChange={(event) => setTakeOver(event.target.checked)}
            />
            {t("wf.takeOver")}
          </label>
          <WriteButton
            block={block}
            noteId={note}
            className="btn"
            disabled={!takeOver || working}
            onClick={() => send(false, true)}
          >
            {t("wf.takeOverApply")}
          </WriteButton>
        </div>
      )}
    </section>
  );
}
