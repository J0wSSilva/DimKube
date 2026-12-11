import { useState } from "react";
import { invokeCommand } from "../lib/ipc";
import { ForwardList, failureOf, useForwardSessions } from "./ForwardList";
import { rich, useI18n, type Said } from "../lib/i18n-context";
import { isGoneForward } from "../lib/port-forward-contract";
import { SavedForwards } from "./SavedForwards";

/**
 * Every port-forward of this window in one place, whatever Pod, Service or connection it belongs
 * to. Ending, retrying the access and reconnecting are the same actions as in a resource detail;
 * the list is polled only while this tab exists.
 */
export function PortForwardsTab({ labels }: { labels: Record<string, string> }) {
  const { t, say } = useI18n();
  const { forwards, listError, refresh, add } = useForwardSessions();
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<Said | null>(null);
  const live = forwards.filter((forward) => forward.state === "listening").length;
  const ended = forwards.length - live;

  async function clearEnded() {
    if (clearing) return;
    setClearing(true);
    setClearError(null);
    try {
      for (const forward of forwards.filter((item) => item.state !== "listening")) {
        try {
          await invokeCommand("port_forward_close", { id: forward.id });
        } catch (error) {
          const text = failureOf(error);
          // Already gone is what removing wanted; anything else stops here and is shown.
          if (!(typeof text === "string" && isGoneForward(text))) throw error;
        }
      }
    } catch (error) {
      setClearError(typeof error === "string" ? error : { key: "pf.removeFailed" });
    } finally {
      setClearing(false);
      await refresh();
    }
  }

  return (
    <section aria-label={t("pf.tabLabel")} className="editor__apply port-forward">
      <h2>{t("pf.thisWindow")}</h2>
      <p role="note" className="terminal-panel__warning">
        {rich(t("pf.tabWarning"), {
          lead: <strong>{t("exec.warningLead")}</strong>,
          v4: <strong>127.0.0.1</strong>,
          v6: <strong>::1</strong>,
          creds: <strong>{t("pf.yourCredentials")}</strong>,
        })}
      </p>
      <p role="status">
        {forwards.length === 0 ? t("pf.noneShort") : t("pf.counts", { live, ended })}
      </p>
      {listError && (
        <p role="alert" className="port-forward__error">
          {t("pf.listFailed", { error: say(listError) })}
        </p>
      )}
      {clearError && (
        <p role="alert" className="port-forward__error">
          {say(clearError)}
        </p>
      )}
      <SavedForwards
        labels={labels}
        onStarted={(opened) => {
          add(opened);
          void refresh();
        }}
      />
      {ended > 0 && (
        <div className="editor__actions">
          <button
            type="button"
            className="btn btn--small"
            disabled={clearing}
            onClick={() => void clearEnded()}
          >
            {t("pf.removeEnded", { count: ended })}
          </button>
        </div>
      )}
      <ForwardList forwards={forwards} refresh={refresh} onOpened={add} labels={labels} />
    </section>
  );
}
