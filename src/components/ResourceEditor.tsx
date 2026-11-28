import { useEffect, useId, useRef, useState } from "react";
import { MAX_EDIT_BYTES, editBytes } from "../lib/edit-contract";
import { invokeCommand } from "../lib/ipc";
import type { ApplyOutcome, EditReview, ResourceRef } from "../types";
import { ApplyPanel } from "./ApplyPanel";
import { ReviewView } from "./ReviewView";
import { useI18n, type Said } from "../lib/i18n-context";

/** Waits for a pause in typing before asking the backend to review. */
const REVIEW_DELAY_MS = 300;

/**
 * Edits the YAML of the object that was loaded and reviews it: syntax, identity and the changes.
 * Nothing is sent to the cluster until the server has validated this very text and the apply was
 * confirmed (`ApplyPanel`). The text lives only in this component: it is not saved anywhere and
 * goes away when the editor closes, the Secret is hidden or the tab closes.
 */
export function ResourceEditor({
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
  /** The cluster applied the edit: the detail is loaded again. */
  onApplied: (outcome: ApplyOutcome) => void;
  /** The object on screen is out of date (it changed, was recreated or the result is unknown). */
  onReload: () => void;
}) {
  const { t, say } = useI18n();
  // A request in flight cannot be left behind: the text, the discard and the close wait for it.
  const [busy, setBusy] = useState(false);
  // The version the edit starts from. A reload does not move it under the text being edited.
  const [original, setOriginal] = useState(current);
  const stale = current !== original;
  const [text, setText] = useState(current);
  const [review, setReview] = useState<EditReview | null>(null);
  const [failure, setFailure] = useState<Said | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const sequence = useRef(0);
  const hint = useId();
  const oversize = editBytes(text) > MAX_EDIT_BYTES;
  const untouched = text === original;

  useEffect(() => {
    const mine = ++sequence.current;
    setFailure(null);
    if (untouched || oversize) {
      setReview(null);
      return;
    }
    const timer = setTimeout(() => {
      invokeCommand("review_edit", { reference, original, edited: text })
        .then((next) => {
          if (sequence.current === mine) setReview(next);
        })
        .catch((error: unknown) => {
          if (sequence.current !== mine) return;
          setReview(null);
          setFailure(typeof error === "string" ? error : { key: "re.reviewFailed" });
        });
    }, REVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, original, reference, untouched, oversize]);
  // An answer that arrives after the editor closed is dropped.
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );

  function goTo(line: number, column: number | null) {
    const area = field.current;
    if (!area) return;
    let offset = 0;
    const lines = text.split("\n");
    for (let index = 0; index < Math.min(line - 1, lines.length); index++) {
      offset += lines[index].length + 1;
    }
    const at = Math.min(offset + Math.max((column ?? 1) - 1, 0), text.length);
    area.focus();
    area.setSelectionRange(at, at);
  }

  const errors = review?.issues.filter((issue) => issue.severity === "error") ?? [];
  const status: Said = oversize
    ? { key: "re.oversize" }
    : untouched
      ? { key: "re.untouched" }
      : failure
        ? failure
        : !review
          ? { key: "re.reviewing" }
          : !review.valid
            ? { key: "re.errors", params: { count: errors.length } }
            : review.changed
              ? {
                  key: "re.validChanges",
                  params: {
                    count: review.changes.filter((c) => !c.ignored).length,
                    plus: review.changesTruncated ? "+" : "",
                  },
                }
              : { key: "re.validNoChanges" };

  return (
    <div className="editor">
      <p id={hint}>
        {t("re.hint")} {secret ? t("re.hintSecret") : t("re.hintPlain")}
      </p>
      {stale && (
        <p role="alert" className="editor__issue editor__issue--warning">
          {t("re.stale")}{" "}
          <button
            type="button"
            className="btn btn--small"
            onClick={() => {
              setOriginal(current);
              setText(current);
            }}
          >
            {t("re.restart")}
          </button>
        </p>
      )}
      <textarea
        ref={field}
        className="editor__text"
        aria-label={t("re.editor")}
        aria-describedby={hint}
        aria-invalid={review ? !review.valid : undefined}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        value={text}
        readOnly={busy}
        onChange={(event) => setText(event.target.value)}
        rows={20}
      />
      <p role="status" className="editor__status">
        {say(status)}
      </p>
      {review && (
        <ReviewView
          review={review}
          onGoTo={goTo}
          issuesLabel={t("re.issues")}
          changesLabel={t("re.changes")}
        />
      )}
      {review?.valid && review.changed && !oversize && (
        <ApplyPanel
          reference={reference}
          original={original}
          text={text}
          review={review}
          contextLabel={contextLabel}
          onBusy={setBusy}
          onApplied={onApplied}
          onReload={onReload}
        />
      )}
      <div className="editor__actions">
        <button
          type="button"
          className="btn"
          disabled={untouched || busy}
          onClick={() => setText(original)}
        >
          {t("re.discard")}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          {t("re.close")}
        </button>
      </div>
    </div>
  );
}
