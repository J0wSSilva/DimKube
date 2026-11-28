import type { KeyboardEvent, ReactNode } from "react";
import { useT } from "../lib/i18n-context";
import type { ConnectionColor } from "../types";
import { ConnectionBadge } from "./ConnectionBadge";
import { Icon } from "./Icon";
import "./TabBar.css";

type Tab = {
  id: string;
  label: string;
  closable?: boolean;
  /** The colour of the context the tab belongs to, if it has one. */
  color?: ConnectionColor | null;
};
type Props = {
  tabs: Tab[];
  activeId: string;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  /** The tab shown next to the selected one in a split; it is not selected. */
  sideId?: string | null;
  /** Controls at the end of the bar (the split controls). */
  extra?: ReactNode;
};

export function TabBar({ tabs, activeId, onSelect, onClose, sideId = null, extra }: Props) {
  const t = useT();
  function navigate(event: KeyboardEvent, index: number) {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else if ((event.key === "Delete" || event.key === "Escape") && tabs[index].closable) {
      event.preventDefault();
      onClose(tabs[index].id);
      return;
    } else return;
    event.preventDefault();
    onSelect(tabs[next].id);
    document.getElementById(tabs[next].id)?.focus();
  }

  return (
    <div className="tabbar">
      <div className="tabbar__tablist" role="tablist" aria-label={t("tabs.aria")}>
        {tabs.map((tab, index) => (
          <span
            className="tabbar__tab"
            key={tab.id}
            data-active={tab.id === activeId}
            data-side={tab.id === sideId || undefined}
            data-color={tab.color ?? undefined}
          >
            {tab.color && (
              <span id={`${tab.id}-color`} className="tabbar__color">
                <ConnectionBadge mark={{ color: tab.color, favorite: false }} />
              </span>
            )}
            <button
              type="button"
              role="tab"
              id={tab.id}
              aria-controls={`${tab.id}-panel`}
              aria-selected={tab.id === activeId}
              aria-describedby={tab.color ? `${tab.id}-color` : undefined}
              tabIndex={tab.id === activeId ? 0 : -1}
              title={tab.label}
              onClick={() => onSelect(tab.id)}
              onKeyDown={(event) => navigate(event, index)}
            >
              {tab.label}
              {tab.id === sideId && <span className="sr-only"> ({t("split.sideMark")})</span>}
            </button>
            {tab.closable && (
              <button
                type="button"
                className="tabbar__close"
                aria-label={t("tabs.close", { label: tab.label })}
                tabIndex={tab.id === activeId ? 0 : -1}
                onClick={() => onClose(tab.id)}
              >
                <Icon name="close" size={12} />
              </button>
            )}
          </span>
        ))}
      </div>
      {extra}
    </div>
  );
}
