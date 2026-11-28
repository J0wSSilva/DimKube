import { displayPath } from "../lib/display-path";
import { useMemo, useRef, useState } from "react";
import { isHideable } from "../lib/columns";
import { rich, useT } from "../lib/i18n-context";
import { aliasKeyParts } from "../lib/preferences-contract";
import { tableName } from "../lib/preference-labels";
import { resolveShortcuts } from "../lib/shortcuts";
import type { PreferencesApi } from "../lib/use-preferences";
import type { SessionApi } from "../lib/use-session";
import { AppearanceSection } from "./AppearanceSection";
import { ConnectionBadge } from "./ConnectionBadge";
import { SessionSection } from "./SessionSection";
import { ShortcutsSection } from "./ShortcutsSection";
import { WorkspacePanel } from "./WorkspacePanel";

/**
 * What the app remembers on this computer, in one place, with a way to take each part back. Only
 * names, choices and shortcuts live here: no credentials, Secrets, logs or terminal history.
 */
export function PreferencesTab({
  prefs,
  session,
}: {
  prefs: PreferencesApi;
  /** The memory of the tabs and selection; without it the section is not shown. */
  session?: SessionApi;
}) {
  const t = useT();
  const { view, preferences, loadError, saveError } = prefs;
  const [confirming, setConfirming] = useState(false);
  const aliases = Object.entries(preferences.aliases);
  const marks = Object.entries(preferences.connections);
  const tables = Object.entries(preferences.columns);
  const resolved = useMemo(() => resolveShortcuts(preferences.shortcuts), [preferences.shortcuts]);
  const table = (name: string) => tableName(name, t("prefs.customTable"));
  const body = useRef<HTMLElement>(null);
  const [current, setCurrent] = useState("appearance");
  const sections = [
    ["appearance", t("prefs.nav.appearance")],
    ["aliases", t("prefs.nav.aliases")],
    ["connections", t("prefs.nav.connections")],
    ["columns", t("prefs.nav.columns")],
    ["shortcuts", t("prefs.nav.shortcuts")],
    ...(session ? ([["session", t("prefs.nav.session")]] as const) : []),
    ["workspace", t("prefs.nav.workspace")],
    ["reset", t("prefs.nav.reset")],
  ] as const;
  const go = (id: string) => {
    setCurrent(id);
    body.current
      ?.querySelector(`[data-prefs-section="${id}"]`)
      ?.scrollIntoView?.({ block: "start" });
  };

  return (
    <div className="preferences-layout">
      <nav className="preferences-nav" aria-label={t("prefs.nav.aria")}>
        {sections.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-current={current === id ? "true" : undefined}
            onClick={() => go(id)}
          >
            {label}
          </button>
        ))}
      </nav>
      <section aria-label={t("prefs.title")} className="editor__apply preferences" ref={body}>
        <p className="muted">{t("prefs.intro", { version: view.schemaVersion })}</p>

        {loadError && (
          <p role="alert" className="preferences__problem">
            {loadError}
          </p>
        )}
        {saveError && (
          <p role="alert" className="preferences__problem">
            {saveError}
          </p>
        )}
        {view.problem && (
          <p role="alert" className="preferences__problem" data-kind={view.problem.kind}>
            {view.problem.message}
          </p>
        )}
        {view.backup && (
          <p role="status">{rich(t("prefs.backup"), { file: <code>{view.backup}</code> })}</p>
        )}
        {view.migratedFrom !== null && (
          <p role="status">
            {t("prefs.migrated", { from: view.migratedFrom, to: view.schemaVersion })}
          </p>
        )}
        {view.dropped > 0 && <p role="status">{t("prefs.dropped", { count: view.dropped })}</p>}

        <div data-prefs-section="appearance">
          <AppearanceSection prefs={prefs} />
        </div>

        <div data-prefs-section="aliases">
          <h3>{t("prefs.aliases", { count: aliases.length })}</h3>
          {aliases.length === 0 ? (
            <p className="muted">{t("prefs.aliasesEmpty")}</p>
          ) : (
            <ul className="preferences__list">
              {aliases.map(([key, alias]) => {
                const parts = aliasKeyParts(key);
                return (
                  <li key={key}>
                    <span>
                      <strong>{alias}</strong> ·{" "}
                      <span className="muted">
                        {parts ? `${parts.name} · ${displayPath(parts.source)}` : key}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="btn btn--small"
                      aria-label={t("prefs.aliasRemoveLabel", { alias })}
                      onClick={() => void prefs.setAlias(key, null)}
                    >
                      {t("common.remove")}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div data-prefs-section="connections">
          <h3>{t("prefs.connections", { count: marks.length })}</h3>
          {marks.length === 0 ? (
            <p className="muted">{t("prefs.connectionsEmpty")}</p>
          ) : (
            <ul className="preferences__list">
              {marks.map(([key, mark]) => {
                const parts = aliasKeyParts(key);
                const name = parts ? parts.name : key;
                return (
                  <li key={key}>
                    <span>
                      <ConnectionBadge mark={mark} showName /> · <strong>{name}</strong>
                      {parts && <span className="muted"> · {displayPath(parts.source)}</span>}
                    </span>
                    <button
                      type="button"
                      className="btn btn--small"
                      aria-label={t("prefs.connectionRemoveLabel", { name })}
                      onClick={() => {
                        if (mark.color !== null) void prefs.setConnectionColor(key, null);
                        if (mark.favorite) void prefs.setConnectionFavorite(key, false);
                      }}
                    >
                      {t("common.remove")}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div data-prefs-section="columns">
          <h3>{t("prefs.columns", { count: tables.length })}</h3>
          {tables.length === 0 ? (
            <p className="muted">{t("prefs.columnsEmpty")}</p>
          ) : (
            <ul className="preferences__list">
              {tables.map(([name, hidden]) => (
                <li key={name}>
                  <span>
                    {rich(
                      t("prefs.columnsHides", {
                        table: "{table}",
                        columns: hidden
                          .map((id) => (isHideable(id) ? t(`column.${id}` as const) : id))
                          .join(", "),
                      }),
                      { table: <strong>{table(name)}</strong> },
                    )}
                  </span>
                  <button
                    type="button"
                    className="btn btn--small"
                    aria-label={t("prefs.columnsShowAllLabel", { table: table(name) })}
                    onClick={() => void prefs.setHiddenColumns(name, [])}
                  >
                    {t("prefs.columnsShowAll")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div data-prefs-section="shortcuts">
          <ShortcutsSection prefs={prefs} resolved={resolved} />
        </div>

        {session && (
          <div data-prefs-section="session">
            <SessionSection session={session} />
          </div>
        )}

        <div data-prefs-section="workspace">
          <WorkspacePanel prefs={prefs} />
        </div>

        <div data-prefs-section="reset">
          <h3>{t("prefs.reset")}</h3>
          {confirming ? (
            <p>
              <strong>{t("prefs.resetWarning")}</strong> {t("prefs.resetNote")}{" "}
              <button
                type="button"
                className="btn btn--small btn--primary"
                onClick={() => {
                  setConfirming(false);
                  void prefs.reset("all");
                }}
              >
                {t("prefs.resetConfirm")}
              </button>{" "}
              <button type="button" className="btn btn--small" onClick={() => setConfirming(false)}>
                {t("common.cancel")}
              </button>
            </p>
          ) : (
            <button type="button" className="btn btn--small" onClick={() => setConfirming(true)}>
              {t("prefs.reset")}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
