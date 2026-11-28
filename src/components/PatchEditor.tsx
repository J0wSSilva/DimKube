import { useEffect, useId, useRef, useState } from "react";
import { MAX_EDIT_BYTES, editBytes } from "../lib/edit-contract";
import { invokeCommand } from "../lib/ipc";
import type { ApplyOutcome, EditReview, PatchStrategy, ResourceRef } from "../types";
import { ReviewView } from "./ReviewView";
import { WriteFlow } from "./WriteFlow";
import { rich, useI18n, type Said } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";

/** Waits for a pause in typing before asking the backend to review. */
const REVIEW_DELAY_MS = 300;

const STRATEGIES: Record<PatchStrategy, { label: MessageKey; help: MessageKey }> = {
  merge: { label: "pe.mergeLabel", help: "pe.mergeHelp" },
  strategic: { label: "pe.strategicLabel", help: "pe.strategicHelp" },
};

/**
 * A partial patch of chosen fields of the object that was loaded: the fields are reviewed one by
 * one against the loaded object, the server validates the patch (dry-run) and only then, after a
 * confirmation that names the target, it is sent. The loaded `resourceVersion` goes in the patch
 * as the precondition: an object that changed meanwhile is refused, never overwritten, and nothing
 * is forced. The text lives only in this component.
 */
export function PatchEditor({
  reference,
  original: current,
  secret,
  contextLabel,
  onClose,
  onApplied,
  onReload,
}: {
  reference: ResourceRef;
  original: string;
  secret: boolean;
  contextLabel: string;
  onClose: () => void;
  onApplied: (outcome: ApplyOutcome) => void;
  onReload: () => void;
}) {
  const { t, say } = useI18n();
  const [busy, setBusy] = useState(false);
  // The version the patch starts from; a reload does not move it under the text being written.
  const [original, setOriginal] = useState(current);
  const stale = current !== original;
  const [text, setText] = useState("");
  const [strategy, setStrategy] = useState<PatchStrategy>("merge");
  const [review, setReview] = useState<EditReview | null>(null);
  const [failure, setFailure] = useState<Said | null>(null);
  const sequence = useRef(0);
  const hint = useId();
  const oversize = editBytes(text) > MAX_EDIT_BYTES;
  const empty = text.trim() === "";

  useEffect(() => {
    const mine = ++sequence.current;
    setFailure(null);
    if (empty || oversize) {
      setReview(null);
      return;
    }
    const timer = setTimeout(() => {
      invokeCommand("review_patch", { reference, original, patch: text, strategy })
        .then((next) => {
          if (sequence.current === mine) setReview(next);
        })
        .catch((error: unknown) => {
          if (sequence.current !== mine) return;
          setReview(null);
          setFailure(typeof error === "string" ? error : { key: "pe.reviewFailed" });
        });
    }, REVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, original, reference, strategy, empty, oversize]);
  // An answer that arrives after the editor closed is dropped.
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );

  const errors = review?.issues.filter((issue) => issue.severity === "error") ?? [];
  const fields = review?.changes.length ?? 0;
  const status: Said = oversize
    ? { key: "pe.oversize" }
    : empty
      ? { key: "pe.empty" }
      : failure
        ? failure
        : !review
          ? { key: "re.reviewing" }
          : !review.valid
            ? { key: "re.errors", params: { count: errors.length } }
            : review.changed
              ? {
                  key: "pe.validChanges",
                  params: { count: fields, plus: review.changesTruncated ? "+" : "" },
                }
              : { key: "pe.noChange" };

  return (
    <div className="editor">
      <p id={hint}>
        {rich(t("pe.hint"), { example: <code>spec.replicas: 3</code> })}{" "}
        {secret ? t("re.hintSecret") : t("pe.hintPlain")}
      </p>
      {stale && (
        <p role="alert" className="editor__issue editor__issue--warning">
          {t("pe.stale")}{" "}
          <button type="button" className="btn btn--small" onClick={() => setOriginal(current)}>
            {t("pe.useCurrent")}
          </button>
        </p>
      )}
      <fieldset className="editor__strategy" disabled={busy}>
        <legend>{t("pe.kind")}</legend>
        {(Object.keys(STRATEGIES) as PatchStrategy[]).map((key) => (
          <label key={key} className="editor__check">
            <input
              type="radio"
              name="patch-strategy"
              checked={strategy === key}
              onChange={() => setStrategy(key)}
            />
            {t(STRATEGIES[key].label)}
          </label>
        ))}
        <small>{t(STRATEGIES[strategy].help)}</small>
      </fieldset>
      <textarea
        className="editor__text"
        aria-label={t("pe.editor")}
        aria-describedby={hint}
        aria-invalid={review ? !review.valid : undefined}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        placeholder={"spec:\n  replicas: 3"}
        value={text}
        readOnly={busy}
        onChange={(event) => setText(event.target.value)}
        rows={10}
      />
      <p role="status" className="editor__status">
        {say(status)}
      </p>
      {review && (
        <ReviewView review={review} issuesLabel={t("pe.issues")} changesLabel={t("pe.fields")} />
      )}
      {review?.valid && review.changed && !oversize && (
        <WriteFlow
          connectionId={reference.connectionId}
          labels={{
            section: "pe.section",
            heading: "pe.heading",
            open: "pe.open",
            group: "pe.group",
            confirm: "pe.confirm",
          }}
          intro={
            <>
              {rich(t("pe.intro"), {
                strategy: strategy === "merge" ? "merge patch" : "strategic merge patch",
                manager: <code>dimkube</code>,
              })}
            </>
          }
          run={(dryRun) =>
            invokeCommand("apply_patch", {
              reference,
              original,
              patch: text,
              strategy,
              dryRun,
            })
          }
          describe={() => ({
            title: (
              <>
                {rich(t("pe.title"), {
                  count: <strong>{fields}</strong>,
                  resource: <code>{reference.resource}</code>,
                  name: <strong>{reference.name}</strong>,
                })}
              </>
            ),
            rows: [
              [t("rd.context"), contextLabel],
              [t("rd.namespace"), reference.namespace ?? "cluster"],
              ["UID", <code>{reference.uid}</code>],
              [t("pe.kind"), t(STRATEGIES[strategy].label)],
            ],
          })}
          inputs={[text, `${original}\u0000${strategy}`]}
          canTakeOver={false}
          onBusy={setBusy}
          onApplied={onApplied}
          onReload={onReload}
        />
      )}
      <div className="editor__actions">
        <button type="button" className="btn" disabled={empty || busy} onClick={() => setText("")}>
          {t("pe.clear")}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          {t("pe.close")}
        </button>
      </div>
    </div>
  );
}
