import { useId, useState } from "react";
import type { ConnectionColor } from "../types";
import {
  HEALTH_KINDS,
  MAX_LISTED_ITEMS,
  MAX_LISTED_NAMESPACES,
  countItems,
  itemsIn,
  namespacesOf,
  type ContextHealth,
  type HealthItem,
  type HealthKind,
  type HealthSeverity,
} from "../lib/health";
import { htmlLang } from "../lib/i18n";
import { useI18n } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";
import { resourceLabel, type TableRow } from "../lib/resources";
import { useHealth } from "../lib/use-health";
import { ConnectionShape } from "./ConnectionBadge";
import { Icon } from "./Icon";
import "./HealthTab.css";

export type HealthContext = { id: string; label: string; color: ConnectionColor | null };

const SEVERITY_LABELS: Record<HealthSeverity, MessageKey> = {
  error: "pb.severityError",
  warning: "pb.severityWarning",
  info: "pb.severityInfo",
};

/** The open list of a context: one namespace, the objects without one, or everything it read. */
type Scope = { namespace: string | null } | "all";

const kindsText = (kinds: readonly HealthKind[]) =>
  kinds.map((kind) => resourceLabel(kind)).join(", ");

function Item({ item, onOpen }: { item: HealthItem; onOpen: (row: TableRow) => void }) {
  const { t, tb } = useI18n();
  const object = `${resourceLabel(item.kind)} ${item.namespace ? `${item.namespace}/` : ""}${item.name}`;
  return (
    <article className="health__item" aria-label={object} data-severity={item.severity}>
      <h5>
        <span className={`problem-severity problem-severity--${item.severity}`}>
          {t(SEVERITY_LABELS[item.severity])}
        </span>{" "}
        <span className="health__object">{object}</span>
      </h5>
      <h6 className="health__label">{t("health.observed")}</h6>
      <ul className="health__findings" aria-label={t("health.observed")}>
        {item.findings.map((found) => (
          <li key={found.rule} data-severity={found.severity}>
            <p>{t(`health.rule.${found.rule}` as MessageKey, { value: tb(found.value) })}</p>
            <table aria-label={`${t("health.observed")}: ${object}`}>
              <thead>
                <tr>
                  <th>{t("health.field")}</th>
                  <th>{t("health.value")}</th>
                </tr>
              </thead>
              <tbody>
                {found.evidence.map((entry) => (
                  <tr key={entry.source}>
                    <td>{entry.source}</td>
                    <td>{tb(entry.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {found.hypothesis && (
              <div className="health__hypothesis" data-hypothesis={found.hypothesis}>
                <h6 className="health__label">{t("health.hypothesis")}</h6>
                <p>
                  <strong>{t("health.hypothesisLabel")}</strong>{" "}
                  {t(`health.hyp.${found.hypothesis}.text` as MessageKey)}{" "}
                  <strong>{t("health.toCheck")}</strong>{" "}
                  {t(`health.hyp.${found.hypothesis}.check` as MessageKey)}
                </p>
              </div>
            )}
          </li>
        ))}
      </ul>
      {item.row.reference && (
        <p>
          <button
            type="button"
            className="btn btn--small"
            title={t("health.openHelp")}
            onClick={() => onOpen(item.row)}
          >
            {t("health.open", { object })}
          </button>
        </p>
      )}
    </article>
  );
}

function ContextSection({
  context,
  health,
  readAt,
  onOpen,
}: {
  context: HealthContext;
  health: ContextHealth;
  readAt: number | null;
  onOpen: (row: TableRow) => void;
}) {
  const { t, language } = useI18n();
  const base = useId();
  const [scope, setScope] = useState<Scope | null>(null);
  const counts = countItems(health.items);
  const allNamespaces = namespacesOf(health.items);
  const namespaces = allNamespaces.slice(0, MAX_LISTED_NAMESPACES);
  const waiting = HEALTH_KINDS.filter((kind) => health.outcomes[kind].state === "waiting");
  const reading = health.state === "reading";
  const shown = scope === null ? [] : scope === "all" ? health.items : itemsIn(health.items, scope);
  const listed = shown.slice(0, MAX_LISTED_ITEMS);
  const scopeName = (target: Scope) =>
    target === "all" ? t("health.allNamespaces") : (target.namespace ?? t("health.noNamespace"));
  const same = (a: Scope | null, b: Scope) =>
    a !== null && (a === "all" ? b === "all" : b !== "all" && a.namespace === b.namespace);
  const toggle = (target: Scope) => setScope((now) => (same(now, target) ? null : target));
  const listId = `${base}-list`;
  const clock =
    readAt === null
      ? ""
      : new Date(readAt).toLocaleTimeString(htmlLang(language), {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });

  return (
    <section
      className="health__context"
      aria-labelledby={`${base}-title`}
      data-state={health.state}
      data-context={context.id}
    >
      <header className="health__head">
        <h3 id={`${base}-title`}>
          {context.color && <ConnectionShape color={context.color} />} {context.label}
        </h3>
        <span className="health__state" data-state={health.state}>
          {(health.state === "partial" ||
            health.state === "denied" ||
            health.state === "failed") && <Icon name="warning" size={14} />}
          {t(`health.state.${health.state}` as MessageKey)}
        </span>
        {clock && <span className="muted health__time">{t("health.readAt", { time: clock })}</span>}
      </header>

      <ul className="health__coverage" aria-label={t("health.contexts")}>
        {health.read.length > 0 && (
          <li data-coverage="read">
            {t("health.coverage.read", { kinds: kindsText(health.read) })}
          </li>
        )}
        {health.limited.length > 0 && (
          <li data-coverage="limited">
            {t("health.coverage.limited", { kinds: kindsText(health.limited) })}
          </li>
        )}
        {health.denied.length > 0 && (
          <li data-coverage="denied">
            {t("health.coverage.denied", { kinds: kindsText(health.denied) })}
          </li>
        )}
        {health.failed.length > 0 && (
          <li data-coverage="failed">
            {t("health.coverage.failed", { kinds: kindsText(health.failed) })}
          </li>
        )}
        {waiting.length > 0 && (
          <li data-coverage="waiting">
            {t("health.coverage.waiting", { kinds: kindsText(waiting) })}
          </li>
        )}
      </ul>

      {health.items.length > 0 ? (
        <>
          <p className="health__counts" role="status">
            {t("health.counts", {
              count: health.items.length,
              errors: counts.error,
              warnings: counts.warning,
              infos: counts.info,
            })}
          </p>
          {allNamespaces.length > namespaces.length && (
            <p role="status">
              {t("health.namespacesListed", {
                shown: namespaces.length,
                total: allNamespaces.length,
              })}
            </p>
          )}
          <table
            className="health__namespaces"
            aria-label={t("health.namespaces", { context: context.label })}
          >
            <thead>
              <tr>
                <th>{t("health.col.namespace")}</th>
                <th>{t("health.col.errors")}</th>
                <th>{t("health.col.warnings")}</th>
                <th>{t("health.col.infos")}</th>
                <th>{t("health.col.list")}</th>
              </tr>
            </thead>
            <tbody>
              {namespaces.map((entry) => {
                const target: Scope = { namespace: entry.namespace };
                const name = scopeName(target);
                const open = same(scope, target);
                return (
                  <tr key={entry.namespace ?? "\u0000"} data-namespace={entry.namespace ?? ""}>
                    <th scope="row">{name}</th>
                    <td data-count="error">{entry.error}</td>
                    <td data-count="warning">{entry.warning}</td>
                    <td data-count="info">{entry.info}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn--small"
                        aria-expanded={open}
                        aria-controls={listId}
                        onClick={() => toggle(target)}
                      >
                        {t(open ? "health.hideProblems" : "health.showProblems")}{" "}
                        <span className="sr-only">{name}</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p>
            <button
              type="button"
              className="btn btn--small"
              aria-expanded={scope === "all"}
              aria-controls={listId}
              onClick={() => toggle("all")}
            >
              {t(scope === "all" ? "health.hideAll" : "health.showAll", {
                context: context.label,
              })}
            </button>
          </p>
        </>
      ) : (
        !reading &&
        health.state !== "denied" &&
        health.state !== "failed" && (
          <p className="health__none" role="status">
            {t("health.none", { objects: health.objectsRead })}
          </p>
        )
      )}

      <div id={listId} className="health__list">
        {scope !== null && (
          <section
            aria-label={t("health.listOf", { scope: scopeName(scope), context: context.label })}
          >
            <h4>{t("health.listOf", { scope: scopeName(scope), context: context.label })}</h4>
            {shown.length > listed.length && (
              <p role="status">
                {t("health.listed", { shown: listed.length, total: shown.length })}
              </p>
            )}
            {listed.map((item) => (
              <Item key={item.id} item={item} onOpen={onOpen} />
            ))}
          </section>
        )}
      </div>
    </section>
  );
}

/**
 * The health of every selected context: what each cluster answered, by context and
 * by namespace, with what was observed kept apart from what is only a hypothesis. It reads on opening
 * and when asked; it never writes, and a context that fails or is refused is its own section, not a
 * blank in the others.
 */
export function HealthTab({
  contexts,
  onOpen,
  onOpenList,
}: {
  contexts: HealthContext[];
  onOpen: (row: TableRow) => void;
  /** Where a new context is trusted: the list tab (the notice that asks for it is there). */
  onOpenList: () => void;
}) {
  const { t } = useI18n();
  const { health, readAt, refresh } = useHealth(
    contexts.map((context) => context.id),
    true,
  );
  const busy = contexts.some((context) => health[context.id]?.state === "reading");
  return (
    <section className="health" aria-label={t("health.title")}>
      <header className="health__top">
        <h2>{t("health.title")}</h2>
        <button
          type="button"
          className="btn btn--small"
          disabled={busy || contexts.length === 0}
          onClick={refresh}
        >
          <Icon name="refresh" size={14} />
          {t("health.refresh")}
        </button>
      </header>
      <p className="muted">{t("health.help")}</p>
      {contexts.length === 0 ? (
        <div className="health__empty">
          <p role="status">{t("health.noContexts")}</p>
          <p>
            <button type="button" className="btn btn--small" onClick={onOpenList}>
              {t("health.openList")}
            </button>
          </p>
        </div>
      ) : (
        contexts.map((context) => (
          <ContextSection
            key={context.id}
            context={context}
            health={health[context.id]}
            readAt={readAt[context.id] ?? null}
            onOpen={onOpen}
          />
        ))
      )}
    </section>
  );
}
