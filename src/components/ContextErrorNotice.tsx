import { useI18n } from "../lib/i18n-context";
import { Icon } from "./Icon";
import "./ContextErrorNotice.css";

type Props = {
  context: string;
  message: string;
  /**
   * "failure" is a context that did not answer; "denied" is one that answered with
   * no permission; "partial" is a list cut at the page limit. The last two are
   * warnings: the context is reachable.
   */
  kind?: "failure" | "denied" | "partial";
  /** Opens the diagnostics for this context. Offered for a failure, not for a denied list. */
  onDiagnose?: () => void;
};

/** One notice per affected context. The other contexts keep their rows in the table. */
export function ContextErrorNotice({ context, message, kind = "failure", onDiagnose }: Props) {
  const { t, tb } = useI18n();
  return (
    <div className={`context-error context-error--${kind}`} role="alert">
      <Icon name="warning" size={14} />
      {kind === "failure" && <strong>{t("cen.failure", { context })}</strong>}
      {kind === "partial" && <strong>{t("cen.partial", { context })}</strong>}{" "}
      {kind === "denied" ? <strong>{tb(message)}</strong> : tb(message)}
      {onDiagnose && kind === "failure" && (
        <>
          {" "}
          <button type="button" className="btn btn--small" onClick={onDiagnose}>
            {t("diag.open", { context })}
          </button>
        </>
      )}
    </div>
  );
}
