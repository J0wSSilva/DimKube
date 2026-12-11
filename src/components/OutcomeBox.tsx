import type { ApplyOutcome, ApplyState } from "../types";
import { useI18n } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";

export const OUTCOME_LABELS: Record<ApplyState, MessageKey> = {
  valid: "ob.valid",
  applied: "ob.applied",
  deleted: "ob.deleted",
  terminating: "ob.terminating",
  skipped: "ob.skipped",
  conflict: "ob.conflict",
  exists: "ob.exists",
  hpa: "ob.hpa",
  stale: "ob.stale",
  replaced: "ob.replaced",
  invalid: "ob.invalid",
  denied: "ob.denied",
  gone: "ob.gone",
  failed: "ob.failed",
  unknown: "ob.unknown",
};

/** States after which the object on screen is out of date and must be loaded again. */
const RELOAD: ApplyState[] = ["stale", "replaced", "unknown", "gone"];

/** What the cluster did, worded as exactly that, with the server's own details and a reload. */
export function OutcomeBox({
  outcome,
  onReload,
}: {
  outcome: ApplyOutcome;
  /** Loads the object again; absent when there is no object on screen to load (a creation). */
  onReload?: () => void;
}) {
  const { t, tb } = useI18n();
  return (
    <div
      role={outcome.state === "valid" ? "status" : "alert"}
      className={"editor__outcome editor__outcome--" + outcome.state}
    >
      <strong>{t(OUTCOME_LABELS[outcome.state])}.</strong> {tb(outcome.message)}
      {outcome.details.length > 0 && (
        <ul aria-label={t("ob.details")}>
          {outcome.details.map((detail, index) => (
            <li key={index}>
              {detail.field && <code>{detail.field}</code>}
              {detail.field && detail.message ? " — " : ""}
              {detail.message}
            </li>
          ))}
        </ul>
      )}
      {onReload && RELOAD.includes(outcome.state) && (
        <button type="button" className="btn btn--small" onClick={onReload}>
          {t("ob.reload")}
        </button>
      )}
    </div>
  );
}
