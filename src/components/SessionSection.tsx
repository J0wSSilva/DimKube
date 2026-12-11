import { useT } from "../lib/i18n-context";
import type { SessionApi } from "../lib/use-session";

/**
 * Whether the app puts the tabs and the selection back when it opens. The switch is the privacy
 * control for the session file: off, nothing is kept and what was saved is forgotten at once.
 */
export function SessionSection({ session }: { session: SessionApi }) {
  const t = useT();
  return (
    <section aria-label={t("session.title")} className="session-memory">
      <h3>{t("session.title")}</h3>
      <label>
        <input
          type="checkbox"
          checked={session.remember}
          onChange={(event) => void session.setRemember(event.target.checked)}
        />{" "}
        {t("session.remember")}
      </label>
      <p className="muted">{t("session.help")}</p>
      {!session.remember && <p role="status">{t("session.off")}</p>}
      {session.problem && (
        <p role="alert" className="preferences__problem" data-kind={session.problem.kind}>
          {session.problem.message}
        </p>
      )}
      {session.saveFailed && (
        <p role="alert" className="preferences__problem">
          {t("session.saveFailed")}
        </p>
      )}
    </section>
  );
}
