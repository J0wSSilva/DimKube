import { formatAge } from "../lib/age";
import { timeoutLabel } from "../lib/labels";
import { useI18n } from "../lib/i18n-context";
import { needsAttention, type ContextStatus } from "../lib/context-shell";
import type { ProtectionView } from "../lib/use-protection";
import { ConnectionBadge } from "./ConnectionBadge";
import { Icon } from "./Icon";
import { ProtectionBadge } from "./ProtectionSection";
import "./StatusBar.css";

type Props = {
  /** Contexts selected in the sidebar. */
  total: number;
  /** Selected contexts that answered the current query; null before any answer. */
  connected: number | null;
  /** Epoch milliseconds of the last completed query. */
  fetchedAt: number | null;
  now: number;
  /** Total time per context, from get_app_config; null until it has loaded. */
  deadlineSeconds: number | null;
  /** Selected contexts whose version could not be read. */
  versionUnknown: number;
  /** One entry per selected context: its colour, state, version and protection. */
  contexts?: ContextStatus[];
  /** The protection of each connection, by connection id. */
  protection?: Record<string, ProtectionView>;
};

export function StatusBar({
  total,
  connected,
  fetchedAt,
  now,
  deadlineSeconds,
  versionUnknown,
  contexts = [],
  protection = {},
}: Props) {
  const { t, language } = useI18n();
  let state: "idle" | "ok" | "warn" = "idle";
  let text = t("status.waiting");
  if (total === 0) {
    text = t("status.noContext");
  } else if (connected !== null) {
    state = connected === total ? "ok" : "warn";
    text = t("status.connected", { connected, total });
  }

  return (
    <footer className="statusbar">
      <span className="statusbar__item statusbar__connection" data-state={state}>
        <span className="statusbar__dot" aria-hidden="true" />
        {text}
      </span>

      {fetchedAt !== null && (
        <span className="statusbar__item">
          {t("status.queried", { age: formatAge(fetchedAt, now, language) })}
        </span>
      )}

      {contexts.length > 0 && (
        // Scrolls sideways when the contexts do not fit, so it is a stop of Tab (and has a name).
        <ul className="statusbar__contexts" aria-label={t("status.ctx.aria")} tabIndex={0}>
          {contexts.map((context) => (
            <li
              key={context.id}
              className="statusbar__context"
              data-state={context.state}
              data-attention={needsAttention(context.state) || undefined}
            >
              {context.color && (
                <ConnectionBadge mark={{ color: context.color, favorite: false }} />
              )}
              <span className="statusbar__context-name">{context.label}</span>
              <span className="statusbar__context-state">
                {needsAttention(context.state) ? (
                  <Icon name="warning" size={12} />
                ) : (
                  <span className="statusbar__dot" aria-hidden="true" />
                )}
                {t(`status.ctx.${context.state}` as const)}
              </span>
              {context.version !== null && (
                <span className="statusbar__context-version">
                  {t("status.ctx.version", { version: context.version })}
                  {context.versionOutside && ` (${t("status.ctx.versionOutside")})`}
                </span>
              )}
              {context.versionFailed && (
                <span className="statusbar__context-version">{t("status.ctx.versionFailed")}</span>
              )}
              <ProtectionBadge view={protection[context.id]} />
            </li>
          ))}
        </ul>
      )}

      <span className="statusbar__item">{timeoutLabel(deadlineSeconds, language)}</span>

      {versionUnknown > 0 && (
        <span className="statusbar__item statusbar__warn">
          {t("status.versionUnknown", { count: versionUnknown })}
        </span>
      )}

      <span className="statusbar__item statusbar__readonly" title={t("status.readonlyTitle")}>
        <Icon name="lock" size={12} />
        {t("status.readonly")}
      </span>
    </footer>
  );
}
