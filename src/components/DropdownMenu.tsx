import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { useT } from "../lib/i18n-context";
import { Icon } from "./Icon";
import "./DropdownMenu.css";

type Props = {
  /** Section label above the button. */
  label: string;
  /** Text on the button: the current selection in words. */
  summary: string;
  /** The search field is shown only when `onQueryChange` is given. */
  searchLabel?: string;
  query?: string;
  onQueryChange?: (query: string) => void;
  /** Called with true when the panel opens and false when it closes. */
  onOpenChange?: (open: boolean) => void;
  /** Extra class of the scrolling list (the namespace menu pins the row height when it windows). */
  listClassName?: string;
  /** Lets a menu that windows its rows read the scrolling list while the panel is open. */
  listRef?: RefObject<HTMLDivElement | null>;
  /** Receives `close`, for menus where picking an item should dismiss the panel. */
  children: (close: () => void) => ReactNode;
};

/**
 * A collapsible list with a search field, shown inline so it scrolls with the
 * sidebar. Closes on Escape and on a click outside, like a native menu.
 */
export function DropdownMenu({
  label,
  summary,
  searchLabel,
  query,
  onQueryChange,
  onOpenChange,
  listClassName,
  listRef,
  children,
}: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    onOpenChange?.(open);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onMouseDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <section className="menu" ref={rootRef}>
      <h2 className="menu__label">{label}</h2>
      <button
        ref={buttonRef}
        type="button"
        className="menu__button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="menu__summary">{summary}</span>
        <Icon name="chevron-down" size={14} />
      </button>
      {open && (
        <div id={panelId} className="menu__panel">
          {onQueryChange && (
            <input
              type="search"
              className="menu__search"
              placeholder={t("menu.search")}
              aria-label={searchLabel}
              value={query ?? ""}
              onChange={(event) => onQueryChange(event.target.value)}
              autoFocus
            />
          )}
          <div className={`menu__list${listClassName ? ` ${listClassName}` : ""}`} ref={listRef}>
            {children(() => setOpen(false))}
          </div>
        </div>
      )}
    </section>
  );
}
