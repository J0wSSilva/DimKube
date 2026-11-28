import { useId } from "react";
import { displayPath } from "../lib/display-path";
import type {
  ConnectionColor,
  ConnectionInfo,
  ConnectionMark,
  ProtectionMode,
  ResourceKind,
} from "../types";
import { ConnectionBadge } from "./ConnectionBadge";
import { ContextMenu } from "./ContextMenu";
import { NamespaceMenu } from "./NamespaceMenu";
import { ResourceMenu } from "./ResourceMenu";
import { writeBlockOf } from "../lib/write-guard";
import { WriteBlockNote, WriteButton } from "./WriteBlock";
import { useT } from "../lib/i18n-context";
import "./Sidebar.css";
import { aliasKey, type EnvironmentAliases } from "../lib/connections";
import { CONNECTION_COLORS, STAR_PATH, favoritesFirst } from "../lib/connection-marks";
import { Icon } from "./Icon";
import { Mascot } from "./Mascot";
import { ProtectionBadge, ProtectionSection } from "./ProtectionSection";
import type { ProtectionView } from "../lib/use-protection";

type Props = {
  pingReply: string;
  onPing: () => void;

  contexts: ConnectionInfo[];
  contextLabels: Record<string, string>;
  connectionsBusy: boolean;
  onImport: () => void;
  onReload: () => void;
  onRenew: () => void;
  aliases: EnvironmentAliases;
  onAliasChange: (row: ConnectionInfo, value: string) => void;
  aliasError: string;
  /** Colour and favourite of the contexts that have one, by connection id. */
  marks: Record<string, ConnectionMark>;
  onMarkColor: (row: ConnectionInfo, color: ConnectionColor | null) => void;
  onMarkFavorite: (row: ConnectionInfo, favorite: boolean) => void;
  markError: string;
  /** The backend's word on the protection of each marked connection, by connection id. */
  protection: Record<string, ProtectionView>;
  onProtectionMode: (row: ConnectionInfo, mode: ProtectionMode | null) => void;
  onProtectionUnlock: (row: ConnectionInfo, minutes: number) => void;
  onProtectionLock: (row: ConnectionInfo) => void;
  protectionError: string;
  selectedContexts: string[];
  onContextsChange: (selected: string[]) => void;

  namespaces: string[];
  namespace: string | null;
  onNamespaceChange: (namespace: string | null) => void;
  onNamespaceMenuOpenChange: (open: boolean) => void;

  onOpenKubectl: () => void;
  onOpenTerminal: () => void;
  /** Opens the Terminal tab with a shell already pointed at the context (and the namespace). */
  onOpenContextTerminal: (row: ConnectionInfo, namespace: string | null) => void;
  onOpenPortForwards: () => void;
  onOpenHealth: () => void;
  onOpenCreate: () => void;
  onOpenPreferences: () => void;
  onOpenDiagnostics: () => void;

  kind: ResourceKind;
  getCounts: () => Record<ResourceKind, string | null>;
  onKindChange: (kind: ResourceKind) => void;
};

/**
 * The connections the person starred, always in reach: each one selects or deselects its context
 * (the same choice the context menu makes), and its colour comes with a shape and a name.
 */
function FavoriteConnections({
  favorites,
  labels,
  marks,
  protection,
  selected,
  onToggle,
}: {
  favorites: ConnectionInfo[];
  labels: Record<string, string>;
  marks: Record<string, ConnectionMark>;
  protection: Record<string, ProtectionView>;
  selected: string[];
  onToggle: (id: string) => void;
}) {
  const t = useT();
  return (
    <section className="favorite-connections" aria-label={t("sidebar.favorites")}>
      <h2>{t("sidebar.favorites")}</h2>
      {favorites.length === 0 ? (
        <p className="favorite-connections__empty">{t("sidebar.favoritesEmpty")}</p>
      ) : (
        <ul>
          {favorites.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                aria-pressed={selected.includes(row.id)}
                title={`${row.name}\n${displayPath(row.source)}`}
                onClick={() => onToggle(row.id)}
              >
                <span className="favorite-connections__name">{labels[row.id] ?? row.name}</span>
                <ConnectionBadge mark={marks[row.id]} />
                <ProtectionBadge view={protection[row.id]} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Sidebar({
  pingReply,
  onPing,
  contexts,
  contextLabels,
  connectionsBusy,
  onImport,
  onReload,
  onRenew,
  aliases,
  onAliasChange,
  aliasError,
  marks,
  onMarkColor,
  onMarkFavorite,
  markError,
  protection,
  onProtectionMode,
  onProtectionUnlock,
  onProtectionLock,
  protectionError,
  selectedContexts,
  onContextsChange,
  namespaces,
  namespace,
  onNamespaceChange,
  onNamespaceMenuOpenChange,
  onOpenKubectl,
  onOpenTerminal,
  onOpenContextTerminal,
  onOpenPortForwards,
  onOpenHealth,
  onOpenCreate,
  onOpenPreferences,
  onOpenDiagnostics,
  kind,
  getCounts,
  onKindChange,
}: Props) {
  const t = useT();
  const noteBase = useId();
  const groupBase = useId();
  const favorites = contexts.filter((row) => marks[row.id]?.favorite === true);
  // Only a context the person selected and trusts can have a terminal pointed at it.
  const shortcutRows = contexts.filter(
    (row) => selectedContexts.includes(row.id) && row.trusted && !row.error,
  );
  const toggleContext = (id: string) => {
    const next = new Set(selectedContexts);
    if (!next.delete(id)) next.add(id);
    // Keep kubeconfig order, like the context menu, so results and banners do not jump around.
    onContextsChange(contexts.map((row) => row.id).filter((known) => next.has(known)));
  };
  return (
    <aside className="sidebar" id="sidebar" tabIndex={-1} aria-label={t("sidebar.aria")}>
      <div className="sidebar__header">
        <Mascot size={36} className="sidebar__mascot" />
        <span className="sidebar__brand">DimKube</span>
        <span className="sidebar__ping" aria-live="polite">
          {pingReply}
        </span>
        <button type="button" className="btn btn--ghost btn--small" onClick={onPing}>
          <Icon name="pulse" size={14} />
          {t("sidebar.ping")}
        </button>
      </div>
      <div className="sidebar__body">
        <div role="group" className="nav-group" aria-labelledby={`${groupBase}-clusters`}>
          <p className="nav-group__title" id={`${groupBase}-clusters`}>
            {t("nav.group.clusters")}
          </p>
          <ContextMenu
            contexts={contexts}
            labels={contextLabels}
            marks={marks}
            protection={protection}
            selected={selectedContexts}
            onChange={onContextsChange}
          />
          <details className="context-actions">
            <summary>{t("sidebar.contextActions")}</summary>
            <div className="context-actions__items">
              <button
                type="button"
                className="btn btn--ghost btn--small"
                onClick={onImport}
                disabled={connectionsBusy}
              >
                {connectionsBusy ? t("sidebar.busy") : t("sidebar.import")}
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--small"
                onClick={onReload}
                disabled={connectionsBusy}
              >
                <Icon name="refresh" size={14} />
                {t("sidebar.reload")}
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--small"
                onClick={onRenew}
                disabled={
                  connectionsBusy ||
                  !contexts.some(
                    (row) => selectedContexts.includes(row.id) && row.trusted && !row.error,
                  )
                }
              >
                <Icon name="refresh" size={14} />
                {t("sidebar.renew")}
              </button>
            </div>
          </details>
          <details className="connection-aliases">
            <summary>{t("sidebar.aliases")}</summary>
            <p>{t("sidebar.aliasesHelp")}</p>
            {contexts
              .filter((row) => selectedContexts.includes(row.id))
              .map((row) => (
                <label key={row.id}>
                  <span title={displayPath(row.source)}>
                    {row.name} · {displayPath(row.source)}
                  </span>
                  <input
                    aria-label={t("sidebar.aliasLabel", {
                      name: row.name,
                      source: displayPath(row.source),
                    })}
                    maxLength={80}
                    value={aliases[aliasKey(row)] ?? ""}
                    placeholder={row.name}
                    onChange={(event) => onAliasChange(row, event.target.value)}
                  />
                </label>
              ))}
            {selectedContexts.length === 0 && <p>{t("sidebar.aliasNone")}</p>}
            {aliasError && <p role="alert">{aliasError}</p>}
          </details>
          <details className="connection-aliases connection-marks">
            <summary>{t("sidebar.marks")}</summary>
            <p>{t("sidebar.marksHelp")}</p>
            {favoritesFirst(contexts, (row) => marks[row.id]?.favorite === true).map((row) => {
              const name = contextLabels[row.id] ?? row.name;
              const mark = marks[row.id];
              return (
                <div key={row.id} className="connection-marks__row">
                  <span title={displayPath(row.source)}>{name}</span>
                  <div className="connection-marks__controls">
                    <button
                      type="button"
                      className="btn btn--small"
                      aria-pressed={mark?.favorite === true}
                      aria-label={t("conn.favoriteOf", { name })}
                      onClick={() => onMarkFavorite(row, mark?.favorite !== true)}
                    >
                      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                        <path
                          d={STAR_PATH}
                          fill={mark?.favorite ? "currentColor" : "none"}
                          stroke="currentColor"
                          strokeWidth="1"
                        />
                      </svg>
                    </button>
                    <select
                      aria-label={t("conn.colorOf", { name })}
                      value={mark?.color ?? ""}
                      onChange={(event) =>
                        onMarkColor(
                          row,
                          event.target.value === ""
                            ? null
                            : (event.target.value as ConnectionColor),
                        )
                      }
                    >
                      <option value="">{t("conn.noColor")}</option>
                      {CONNECTION_COLORS.map((color) => (
                        <option key={color} value={color}>
                          {t(`conn.color.${color}` as const)}
                        </option>
                      ))}
                    </select>
                    {mark?.color && (
                      <ConnectionBadge mark={{ color: mark.color, favorite: false }} />
                    )}
                  </div>
                </div>
              );
            })}
            {contexts.length === 0 && <p>{t("sidebar.marksNone")}</p>}
            {markError && <p role="alert">{markError}</p>}
          </details>
          <ProtectionSection
            contexts={contexts}
            labels={contextLabels}
            protection={protection}
            onMode={onProtectionMode}
            onUnlock={onProtectionUnlock}
            onLock={onProtectionLock}
            error={protectionError}
          />
        </div>
        <div role="group" className="nav-group" aria-labelledby={`${groupBase}-explore`}>
          <p className="nav-group__title" id={`${groupBase}-explore`}>
            {t("nav.group.explore")}
          </p>
          <NamespaceMenu
            options={namespaces}
            selected={namespace}
            onSelect={onNamespaceChange}
            onOpenChange={onNamespaceMenuOpenChange}
          />
          <ResourceMenu selected={kind} getCounts={getCounts} onSelect={onKindChange} />
        </div>

        <section className="terminal-shortcuts" aria-label={t("quick.sidebarTitle")}>
          <h2>{t("quick.sidebarTitle")}</h2>
          {shortcutRows.length === 0 ? (
            <p className="terminal-shortcuts__empty">{t("quick.sidebarNone")}</p>
          ) : (
            shortcutRows.map((row) => {
              const name = contextLabels[row.id] ?? row.name;
              const block = writeBlockOf(protection[row.id], name);
              const note = `${noteBase}-${row.id}`;
              return (
                <div key={row.id} className="terminal-shortcuts__row">
                  <WriteBlockNote block={block} id={note} />
                  <WriteButton
                    block={block}
                    noteId={note}
                    className="btn btn--ghost btn--small"
                    onClick={() => onOpenContextTerminal(row, null)}
                  >
                    {t("quick.contextOpen", { name })}
                  </WriteButton>
                  {namespace !== null && (
                    <WriteButton
                      block={block}
                      noteId={note}
                      className="btn btn--ghost btn--small"
                      onClick={() => onOpenContextTerminal(row, namespace)}
                    >
                      {t("quick.namespaceOpen", { name, namespace })}
                    </WriteButton>
                  )}
                </div>
              );
            })
          )}
        </section>
        <FavoriteConnections
          favorites={favorites}
          labels={contextLabels}
          marks={marks}
          protection={protection}
          selected={selectedContexts}
          onToggle={toggleContext}
        />
      </div>
      <nav className="sidebar__tools" aria-label={t("sidebar.tools")}>
        <button type="button" className="btn btn--ghost btn--small" onClick={onOpenHealth}>
          <Icon name="warning" size={14} />
          {t("tabs.health")}
        </button>
        <button type="button" className="btn btn--ghost btn--small" onClick={onOpenKubectl}>
          <Icon name="prompt" size={14} />
          {t("tabs.kubectl")}
        </button>
        <button type="button" className="btn btn--ghost btn--small" onClick={onOpenTerminal}>
          <Icon name="terminal" size={14} />
          {t("tabs.terminal")}
        </button>
        <button type="button" className="btn btn--ghost btn--small" onClick={onOpenPortForwards}>
          <Icon name="plug" size={14} />
          {t("tabs.portForwards")}
        </button>
        <button type="button" className="btn btn--ghost btn--small" onClick={onOpenCreate}>
          <Icon name="plus" size={14} />
          {t("tabs.create")}
        </button>
        <button type="button" className="btn btn--ghost btn--small" onClick={onOpenPreferences}>
          <Icon name="sliders" size={14} />
          {t("tabs.preferences")}
        </button>
        <button type="button" className="btn btn--ghost btn--small" onClick={onOpenDiagnostics}>
          <Icon name="pulse" size={14} />
          {t("tabs.diagnostics")}
        </button>
      </nav>
    </aside>
  );
}
