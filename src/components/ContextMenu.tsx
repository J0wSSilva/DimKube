import { displayPath } from "../lib/display-path";
import { useState } from "react";
import { summarizeContexts } from "../lib/resources";
import { DropdownMenu } from "./DropdownMenu";
import { favoritesFirst } from "../lib/connection-marks";
import { useI18n } from "../lib/i18n-context";
import type { ConnectionInfo, ConnectionMark } from "../types";
import { ConnectionBadge } from "./ConnectionBadge";
import { Icon } from "./Icon";
import { ProtectionBadge } from "./ProtectionSection";
import type { ProtectionView } from "../lib/use-protection";

type Props = {
  /** Every context in the kubeconfig, in file order. */
  contexts: ConnectionInfo[];
  labels: Record<string, string>;
  /** Colour and favourite of the contexts that have one, by connection id. */
  marks?: Record<string, ConnectionMark>;
  /** The protection of the marked connections, by connection id. */
  protection?: Record<string, ProtectionView>;
  selected: string[];
  onChange: (selected: string[]) => void;
};

/** Multi-select of contexts. Each toggle reports the new selection at once. */
export function ContextMenu({
  contexts,
  labels,
  marks = {},
  protection = {},
  selected,
  onChange,
}: Props) {
  const { t, language } = useI18n();
  const [query, setQuery] = useState("");
  const chosen = new Set(selected);
  const needle = query.trim().toLowerCase();
  const ids = contexts.map((row) => row.id);
  // Favourites are listed first; the selection itself keeps the kubeconfig order (see `toggle`).
  const visible = favoritesFirst(
    contexts.filter((row) =>
      `${labels[row.id]} ${row.name} ${displayPath(row.source)}`.toLowerCase().includes(needle),
    ),
    (row) => marks[row.id]?.favorite === true,
  );

  function toggle(name: string) {
    const next = new Set(chosen);
    if (!next.delete(name)) next.add(name);
    // Keep kubeconfig order, so results and banners do not jump around.
    onChange(ids.filter((id) => next.has(id)));
  }

  return (
    <DropdownMenu
      label={t("menu.contexts")}
      summary={summarizeContexts(selected, ids, language)}
      searchLabel={t("menu.contextSearch")}
      query={query}
      onQueryChange={setQuery}
    >
      {() => (
        <>
          {visible.map((row) => {
            const checked = chosen.has(row.id);
            return (
              <button
                key={row.id}
                type="button"
                className="menu__item menu__item--wrap"
                aria-pressed={checked}
                title={`${row.name}\n${displayPath(row.source)}`}
                onClick={() => toggle(row.id)}
              >
                <span className="menu__check" aria-hidden="true">
                  {checked && <Icon name="check" size={12} />}
                </span>
                <span className="menu__text menu__text--wrap">{labels[row.id] ?? row.name}</span>
                {marks[row.id] && <ConnectionBadge mark={marks[row.id]} />}
                <ProtectionBadge view={protection[row.id]} />
                <span className="menu__tag">
                  {row.error
                    ? t("menu.unavailable")
                    : row.trusted
                      ? row.current
                        ? t("menu.current")
                        : ""
                      : t("menu.untrusted")}
                </span>
              </button>
            );
          })}
          {visible.length === 0 && (
            <p className="menu__empty">
              {contexts.length === 0 ? t("menu.noContexts") : t("menu.noContextFound")}
            </p>
          )}
        </>
      )}
    </DropdownMenu>
  );
}
