import { quoteLine } from "../lib/kubectl-contract";
import type { KubectlHistoryEntry } from "../types";
import { htmlLang } from "../lib/i18n";
import { useI18n } from "../lib/i18n-context";

/**
 * The optional history of commands. Off until the user turns it on; it holds the context, the
 * namespace and the words, never the output. Commands may carry secrets and nothing here masks
 * them, so each command can also be left out and every entry can be deleted.
 */
export function KubectlHistory({
  enabled,
  entries,
  onToggle,
  onUse,
  onDelete,
  onClear,
}: {
  enabled: boolean;
  entries: KubectlHistoryEntry[];
  onToggle: (enabled: boolean) => void;
  onUse: (entry: KubectlHistoryEntry) => void;
  onDelete: (id: string) => void;
  onClear: () => void;
}) {
  const { t, language } = useI18n();
  const when = (seconds: number) => new Date(seconds * 1000).toLocaleString(htmlLang(language));
  return (
    <section aria-label={t("kh.title")} className="kubectl__history">
      <h3>{t("kh.title")}</h3>
      <label className="kubectl__check">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => onToggle(event.target.checked)}
        />
        {t("kh.record")}
      </label>
      <p>{t("kh.help")}</p>
      {entries.length === 0 ? (
        <p>{enabled ? t("kh.noneRecorded") : t("kh.empty")}</p>
      ) : (
        <ul>
          {entries.map((entry) => {
            const line = quoteLine(entry.args);
            return (
              <li key={entry.id}>
                <small>
                  {when(entry.at)} · {entry.context} · {entry.namespace}
                </small>{" "}
                <code>{line ?? entry.args.join(" ")}</code>{" "}
                <button
                  type="button"
                  className="btn"
                  disabled={line === null}
                  title={line === null ? t("kh.noQuote") : undefined}
                  aria-label={t("kh.useNamed", { command: line ?? entry.args.join(" ") })}
                  onClick={() => onUse(entry)}
                >
                  {t("kf.use")}
                </button>{" "}
                <button
                  type="button"
                  className="btn"
                  aria-label={t("kh.deleteNamed", { command: line ?? entry.args.join(" ") })}
                  onClick={() => onDelete(entry.id)}
                >
                  {t("kh.delete")}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {entries.length > 0 && (
        <button type="button" className="btn" onClick={onClear}>
          {t("kh.clear")}
        </button>
      )}
    </section>
  );
}
