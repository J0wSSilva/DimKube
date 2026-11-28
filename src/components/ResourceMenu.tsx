import { useState, type KeyboardEvent } from "react";
import { menuTarget } from "../lib/context-shell";
import { useT } from "../lib/i18n-context";
import { RESOURCES } from "../lib/resources";
import type { ResourceKind } from "../types";
import "./ResourceMenu.css";

type Props = {
  selected: ResourceKind;
  /** Counts of loaded rows in the current scope; null means not queried. */
  getCounts: () => Record<ResourceKind, string | null>;
  onSelect: (kind: ResourceKind) => void;
};

/** The group names the resource list carries, and the texts that name them on screen. */
const GROUPS = [
  ["Workloads", "group.Workloads"],
  ["Cluster", "group.Cluster"],
  ["Rede", "group.Rede"],
  ["Configuração", "group.Configuração"],
  ["Armazenamento", "group.Armazenamento"],
  ["Disponibilidade", "group.Disponibilidade"],
  ["RBAC", "group.RBAC"],
  ["Extensões", "group.Extensões"],
  ["Helm", "group.Helm"],
] as const;

/** What the arrow keys visit in the list: the group headings and the visible items. */
const STOPS = "summary, button.menu__item";

/**
 * Up and down move between the group headings and the items (Home and End to the first and the
 * last); on a heading, left folds the group and right opens it. Tab still visits every control, as
 * before: the arrows are one more way along the list, not a replacement.
 */
function walk(event: KeyboardEvent<HTMLElement>) {
  const target = event.target as HTMLElement;
  if (!target.matches(STOPS)) return;
  const group = target.closest("details");
  if (
    target.tagName === "SUMMARY" &&
    group &&
    (event.key === "ArrowLeft" || event.key === "ArrowRight")
  ) {
    event.preventDefault();
    group.open = event.key === "ArrowRight";
    return;
  }
  const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(STOPS)).filter(
    (stop) => stop.closest("details")?.open === true || stop.tagName === "SUMMARY",
  );
  const next = menuTarget(event.key, stops.indexOf(target), stops.length);
  if (next === null) return;
  event.preventDefault();
  stops[next]?.focus();
}

/** Resource families expand independently, without nested scroll areas. */
export function ResourceMenu({ selected, getCounts, onSelect }: Props) {
  const t = useT();
  const counts = getCounts();
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLowerCase();
  const matches = (label: string) => needle === "" || label.toLowerCase().includes(needle);
  const anyMatch = RESOURCES.some(({ label }) => matches(label));
  const anyPartial = RESOURCES.some(({ id }) => counts[id]?.endsWith("+"));
  return (
    <section className="menu resource-menu">
      <h2 className="menu__label">{t("menu.resource")}</h2>
      <input
        type="search"
        className="resource-menu__filter"
        placeholder={t("menu.resourceFilter")}
        aria-label={t("menu.resourceFilter")}
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      <nav aria-label={t("menu.resourcesAria")} className="resource-menu__items" onKeyDown={walk}>
        {GROUPS.filter(([group]) =>
          RESOURCES.some((resource) => resource.group === group && matches(resource.label)),
        ).map(([group, groupKey]) => (
          <details key={group} className="resource-menu__group" open>
            <summary>{t(groupKey)}</summary>
            <div role="group" aria-label={t(groupKey)}>
              {RESOURCES.filter(
                (resource) => resource.group === group && matches(resource.label),
              ).map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  className="menu__item"
                  aria-label={label}
                  aria-current={id === selected ? "page" : undefined}
                  onClick={() => onSelect(id)}
                >
                  <span className="menu__text">{label}</span>
                  <span
                    className="resource-menu__count"
                    title={
                      counts[id]?.endsWith("+") ? t("menu.countPartialTitle") : t("menu.countTitle")
                    }
                  >
                    {counts[id] ?? "—"}
                  </span>
                </button>
              ))}
            </div>
          </details>
        ))}
        {!anyMatch && <p className="menu__empty">{t("menu.resourceFilterNone")}</p>}
      </nav>
      {anyPartial && <p className="menu__empty">{t("menu.partialNote")}</p>}
      <p className="menu__empty">{t("menu.countsNote")}</p>
    </section>
  );
}
