import type { EditChange, EditReview } from "../types";
import { useI18n } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";

const OPERATIONS: Record<EditChange["op"], MessageKey> = {
  added: "rv.added",
  removed: "rv.removed",
  changed: "rv.changed",
};

/**
 * What a review found: the problems (errors first), each with its place in the text when the
 * backend knows it, and the field-by-field changes. A masked value (a Secret's) is never shown.
 */
export function ReviewView({
  review,
  onGoTo,
  issuesLabel,
  changesLabel,
}: {
  review: EditReview;
  onGoTo?: (line: number, column: number | null) => void;
  issuesLabel: string;
  changesLabel: string;
}) {
  const { t, tb } = useI18n();
  const errors = review.issues.filter((issue) => issue.severity === "error");
  const warnings = review.issues.filter((issue) => issue.severity === "warning");
  return (
    <>
      {review.issues.length > 0 && (
        <ul aria-label={issuesLabel} className="editor__issues">
          {[...errors, ...warnings].map((issue, index) => (
            <li key={index} className={"editor__issue editor__issue--" + issue.severity}>
              <strong>
                {issue.severity === "error" ? t("pb.severityError") : t("pb.severityWarning")}
              </strong>
              {issue.line !== null && (
                <>
                  {" "}
                  <button
                    type="button"
                    className="btn btn--small"
                    onClick={() => onGoTo?.(issue.line!, issue.column)}
                  >
                    {issue.column !== null
                      ? t("rv.lineColumn", { line: issue.line, column: issue.column })
                      : t("rv.line", { line: issue.line })}
                  </button>
                </>
              )}
              {issue.path && <code> {issue.path}</code>} — {tb(issue.message)}
            </li>
          ))}
        </ul>
      )}
      {review.changes.length > 0 && (
        <table aria-label={changesLabel}>
          <thead>
            <tr>
              <th>{t("pb.field")}</th>
              <th>{t("rv.operation")}</th>
              <th>{t("rv.before")}</th>
              <th>{t("rv.after")}</th>
            </tr>
          </thead>
          <tbody>
            {review.changes.map((change) => (
              <tr key={change.path} className={change.ignored ? "editor__ignored" : undefined}>
                <td>
                  <code>{change.path}</code>
                </td>
                <td>
                  {t(OPERATIONS[change.op])}
                  {change.ignored ? ` (${t("rv.ignored")})` : ""}
                </td>
                <td>{change.masked ? <em>{t("rv.masked")}</em> : (change.before ?? "—")}</td>
                <td>{change.masked ? <em>{t("rv.masked")}</em> : (change.after ?? "—")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {review.changesTruncated && <p role="note">{t("rv.truncated")}</p>}
    </>
  );
}
