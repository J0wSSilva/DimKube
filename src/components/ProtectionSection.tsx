import { useState } from "react";
import { displayPath } from "../lib/display-path";
import { useT } from "../lib/i18n-context";
import { NORMAL, type ProtectionView } from "../lib/use-protection";
import { UNLOCK_MINUTES, isProtectionMode } from "../lib/protection-contract";
import type { ConnectionInfo, ProtectionMode } from "../types";
import { Icon } from "./Icon";

type Props = {
  contexts: ConnectionInfo[];
  labels: Record<string, string>;
  /** The backend's word on each marked connection, by connection id. */
  protection: Record<string, ProtectionView>;
  onMode: (row: ConnectionInfo, mode: ProtectionMode | null) => void;
  onUnlock: (row: ConnectionInfo, minutes: number) => void;
  onLock: (row: ConnectionInfo) => void;
  /** A fixed sentence, or what the backend said, when the last change did not go through. */
  error: string;
};

/** `mm:ss`, so the time left reads the same in both languages. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

/**
 * The protection of each context: normal, protected (writes, commands and terminals only after an
 * unlock with a deadline) or read-only (never). The unlock lives in memory only. The help says what
 * this is not: it is a guard against mistakes made through DimKube, not access control.
 */
export function ProtectionSection({
  contexts,
  labels,
  protection,
  onMode,
  onUnlock,
  onLock,
  error,
}: Props) {
  const t = useT();
  const [period, setPeriod] = useState<Record<string, number>>({});
  return (
    <details className="connection-aliases connection-protection">
      <summary>{t("protect.title")}</summary>
      <p>{t("protect.help")}</p>
      <p role="note" className="connection-protection__limits">
        {t("protect.limits")}
      </p>
      {contexts.map((row) => {
        const name = labels[row.id] ?? row.name;
        const view = protection[row.id] ?? NORMAL;
        const minutes = period[row.id] ?? 15;
        return (
          <div key={row.id} className="connection-marks__row">
            <span title={displayPath(row.source)}>{name}</span>
            <div className="connection-marks__controls">
              <select
                aria-label={t("protect.modeOf", { name })}
                value={view.mode}
                onChange={(event) =>
                  onMode(row, isProtectionMode(event.target.value) ? event.target.value : null)
                }
              >
                <option value="normal">{t("protect.mode.normal")}</option>
                <option value="protected">{t("protect.mode.protected")}</option>
                <option value="readonly">{t("protect.mode.readonly")}</option>
              </select>
            </div>
            {view.mode === "protected" &&
              (view.remainingSeconds === null ? (
                <div className="connection-marks__controls">
                  <select
                    aria-label={t("protect.periodOf", { name })}
                    value={minutes}
                    onChange={(event) =>
                      setPeriod({ ...period, [row.id]: Number(event.target.value) })
                    }
                  >
                    {UNLOCK_MINUTES.map((option) => (
                      <option key={option} value={option}>
                        {t("protect.minutes", { count: option })}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn--small"
                    aria-label={t("protect.unlockOf", { name })}
                    onClick={() => onUnlock(row, minutes)}
                  >
                    {t("protect.unlock")}
                  </button>
                </div>
              ) : (
                <div className="connection-marks__controls">
                  <span role="status">
                    {t("protect.unlockedFor", { time: clock(view.remainingSeconds) })}
                  </span>
                  <button
                    type="button"
                    className="btn btn--small"
                    aria-label={t("protect.lockOf", { name })}
                    onClick={() => onLock(row)}
                  >
                    {t("protect.lock")}
                  </button>
                </div>
              ))}
            {view.mode === "readonly" && <span>{t("protect.readonlyNote")}</span>}
          </div>
        );
      })}
      {contexts.length === 0 && <p>{t("protect.none")}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}

/**
 * The badge of a protected or read-only context: a lock or a bar, always with its words (never
 * colour alone), so a screen reader gets it too.
 */
export function ProtectionBadge({ view }: { view: ProtectionView | undefined }) {
  const t = useT();
  if (view === undefined || view.mode === "normal") return null;
  const unlocked = view.mode === "protected" && view.remainingSeconds !== null;
  const words =
    view.mode === "readonly"
      ? t("protect.badge.readonly")
      : unlocked
        ? t("protect.badge.unlocked")
        : t("protect.badge.protected");
  return (
    <span className="protection-badge" data-mode={view.mode} data-unlocked={unlocked}>
      <Icon name={unlocked ? "unlock" : view.mode === "readonly" ? "eye" : "lock"} size={12} />
      <span>{words}</span>
    </span>
  );
}
