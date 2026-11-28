import type { ProblemObservation, ProblemSeverity, ProblemsSnapshot } from "../types";
import { countBySeverity } from "../lib/problems-contract";
import { useI18n } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";

const SEVERITY_LABELS: Record<ProblemSeverity, MessageKey> = {
  error: "pb.severityError",
  warning: "pb.severityWarning",
  info: "pb.severityInfo",
};

function Observation({ item }: { item: ProblemObservation }) {
  const { t, tb } = useI18n();
  return (
    <article aria-label={tb(item.summary)} data-severity={item.severity}>
      <h3>
        <span className={`problem-severity problem-severity--${item.severity}`}>
          {t(SEVERITY_LABELS[item.severity])}
        </span>{" "}
        {tb(item.summary)}
      </h3>
      <h4>{t("pb.observed")}</h4>
      <table aria-label={t("pb.evidenceOf", { summary: tb(item.summary) })}>
        <thead>
          <tr>
            <th>{t("pb.field")}</th>
            <th>{t("pb.value")}</th>
          </tr>
        </thead>
        <tbody>
          {item.evidence.map((entry, index) => (
            <tr key={entry.source + index}>
              <td>{tb(entry.source)}</td>
              <td>{tb(entry.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h4>{t("pb.hypotheses")}</h4>
      {item.hypotheses.length === 0 ? (
        <p>{t("pb.noHypothesis")}</p>
      ) : (
        <ul aria-label={t("pb.hypothesesOf", { summary: tb(item.summary) })}>
          {item.hypotheses.map((hypothesis) => (
            <li key={hypothesis.text}>
              <strong>{t("pb.hypothesis")}</strong> {tb(hypothesis.text)}{" "}
              <strong>{t("pb.toCheck")}</strong> {tb(hypothesis.check)}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

/**
 * What the cluster reports as wrong with the object this tab is bound to, read on request. The
 * fields the cluster reported are shown apart from hypotheses, which come from a fixed catalog and
 * are never a conclusion; the panel does not name a root cause.
 */
export function ProblemsPanel({
  problems,
  loading,
  error,
  onLoad,
}: {
  problems: ProblemsSnapshot | null;
  loading: boolean;
  error: string | null;
  onLoad: () => void;
}) {
  const { t, tb } = useI18n();
  const counts = problems ? countBySeverity(problems.observations) : null;
  return (
    <section aria-label={t("pb.panel")}>
      <h2>{t("pb.title")}</h2>
      <p>{t("pb.help")}</p>
      <button type="button" className="btn" disabled={loading} onClick={onLoad}>
        {loading ? t("pb.analyzing") : t("pb.analyze")}
      </button>
      {loading && <p role="status">{t("pb.reading")}</p>}
      {error && <p role="alert">{tb(error)}</p>}
      {problems && counts && (
        <>
          <p role="status" aria-label={t("pb.summary")}>
            {problems.observations.length === 0
              ? t("pb.none")
              : t("pb.counts", {
                  total: problems.observations.length,
                  errors: counts.error,
                  warnings: counts.warning,
                  infos: counts.info,
                })}
          </p>
          {problems.truncated && <p role="alert">{t("pb.truncated")}</p>}
          {problems.eventsError && (
            <p role="alert">{t("pb.eventsUnavailable", { error: tb(problems.eventsError) })}</p>
          )}
          {problems.eventsPartial && <p role="alert">{t("pb.eventsPartial")}</p>}
          {problems.observations.map((item) => (
            <Observation key={item.id} item={item} />
          ))}
          <h3>{t("pb.analyzed")}</h3>
          <ul aria-label={t("pb.analyzed")}>
            {problems.analyzed.map((field) => (
              <li key={field}>{tb(field)}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
