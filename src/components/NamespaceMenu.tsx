import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useT } from "../lib/i18n-context";
import { MENU_ROW_HEIGHT, MENU_WINDOW_ABOVE, visibleRange } from "../lib/virtual-window";
import { DropdownMenu } from "./DropdownMenu";

type Props = {
  /** Union of the namespaces of the selected contexts. */
  options: string[];
  /** `null` means "Todos". */
  selected: string | null;
  onSelect: (namespace: string | null) => void;
  /** Lets the parent load the namespaces only once the menu is opened. */
  onOpenChange?: (open: boolean) => void;
};

/** Rows drawn beyond each edge of the list. */
const MENU_OVERSCAN = 6;
/** The height of the list when it cannot be measured (the stylesheet lays it out at 220 px). */
const MENU_VIEWPORT = 220;

/**
 * The names of a long list, drawn as a window. Only the rows near the visible part
 * exist in the page. The arrows, Home, End and the page keys move through all of them (one tab stop,
 * as in any list), the group says how many there are, and a click or Enter picks like before.
 */
function WindowedNames({
  names,
  selected,
  list,
  offset,
  label,
  onPick,
}: {
  names: string[];
  selected: string | null;
  list: RefObject<HTMLDivElement | null>;
  /** Height of what sits above the names inside the same scroll box (the "Todos" row). */
  offset: number;
  label: string;
  onPick: (name: string) => void;
}) {
  const [scrollTop, setScrollTop] = useState(0);
  const [active, setActive] = useState(() => Math.max(0, selected ? names.indexOf(selected) : 0));
  const focusAfter = useRef<number | null>(null);

  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const onScroll = () => setScrollTop(element.scrollTop);
    element.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => element.removeEventListener("scroll", onScroll);
  }, [list]);

  // A narrower search can leave the active row past the end of the new, shorter list.
  const current = Math.min(active, names.length - 1);
  const viewport = list.current?.clientHeight || MENU_VIEWPORT;
  const range = visibleRange(
    names.length,
    Math.max(0, scrollTop - offset),
    viewport,
    MENU_ROW_HEIGHT,
    MENU_OVERSCAN,
  );
  // The active row stays in the page even when it scrolled away, so the tab stop never disappears.
  const first = Math.min(range.start, current);
  const last = Math.max(range.end, current + 1);

  useEffect(() => {
    const target = focusAfter.current;
    if (target === null) return;
    focusAfter.current = null;
    list.current?.querySelector<HTMLElement>(`[data-index="${target}"]`)?.focus();
  });

  function move(index: number) {
    const element = list.current;
    if (!element) return;
    const next = Math.max(0, Math.min(names.length - 1, index));
    const top = offset + next * MENU_ROW_HEIGHT;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + MENU_ROW_HEIGHT > element.scrollTop + viewport)
      element.scrollTop = top + MENU_ROW_HEIGHT - viewport;
    setScrollTop(element.scrollTop);
    setActive(next);
    focusAfter.current = next;
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const page = Math.max(1, Math.floor(viewport / MENU_ROW_HEIGHT) - 1);
    const keys: Record<string, number> = {
      ArrowDown: current + 1,
      ArrowUp: current - 1,
      PageDown: current + page,
      PageUp: current - page,
      Home: 0,
      End: names.length - 1,
    };
    if (!(event.key in keys)) return;
    event.preventDefault();
    move(keys[event.key]);
  }

  return (
    <div role="group" aria-label={label} onKeyDown={onKeyDown}>
      {first > 0 && <div aria-hidden="true" style={{ height: first * MENU_ROW_HEIGHT }} />}
      {names.slice(first, last).map((name, position) => {
        const index = first + position;
        return (
          <button
            key={name}
            type="button"
            className="menu__item"
            title={name}
            data-index={index}
            tabIndex={index === current ? 0 : -1}
            aria-current={name === selected ? "true" : undefined}
            onFocus={() => setActive(index)}
            onClick={() => onPick(name)}
          >
            <span className="menu__text">{name}</span>
          </button>
        );
      })}
      {last < names.length && (
        <div aria-hidden="true" style={{ height: (names.length - last) * MENU_ROW_HEIGHT }} />
      )}
    </div>
  );
}

/** Single-select of a namespace; the first option, "Todos", removes the filter. */
export function NamespaceMenu({ options, selected, onSelect, onOpenChange }: Props) {
  const t = useT();
  const allLabel = t("menu.all");
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const needle = query.trim().toLowerCase();
  const visible = options.filter((name) => name.toLowerCase().includes(needle));
  const showAll = needle === "" || allLabel.toLowerCase().includes(needle);
  const windowed = visible.length > MENU_WINDOW_ABOVE;
  const canUseExplicit =
    /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(query.trim()) &&
    query.trim().length <= 63 &&
    !options.includes(query.trim());

  return (
    <DropdownMenu
      label={t("menu.namespace")}
      summary={selected ?? allLabel}
      searchLabel={t("menu.namespaceSearch")}
      query={query}
      onQueryChange={setQuery}
      onOpenChange={onOpenChange}
      listClassName={windowed ? "menu__list--rows" : undefined}
      listRef={list}
    >
      {(close) => {
        function pick(namespace: string | null) {
          onSelect(namespace);
          setQuery("");
          close();
        }
        return (
          <>
            {showAll && (
              <button
                type="button"
                className="menu__item"
                aria-current={selected === null ? "true" : undefined}
                onClick={() => pick(null)}
              >
                <span className="menu__text">{allLabel}</span>
              </button>
            )}
            {windowed ? (
              <WindowedNames
                names={visible}
                selected={selected}
                list={list}
                offset={showAll ? MENU_ROW_HEIGHT : 0}
                label={t("menu.namespaceGroup", { count: visible.length })}
                onPick={pick}
              />
            ) : (
              visible.map((name) => (
                <button
                  key={name}
                  type="button"
                  className="menu__item"
                  title={name}
                  aria-current={name === selected ? "true" : undefined}
                  onClick={() => pick(name)}
                >
                  <span className="menu__text">{name}</span>
                </button>
              ))
            )}
            {!showAll && visible.length === 0 && (
              <p className="menu__empty">{t("menu.namespaceNone")}</p>
            )}
            {canUseExplicit && (
              <button type="button" className="menu__item" onClick={() => pick(query.trim())}>
                <span className="menu__text">{t("menu.namespaceUse", { name: query.trim() })}</span>
              </button>
            )}
            <p className="menu__empty">{t("menu.namespaceLimited")}</p>
            <p className="menu__empty">{t("menu.namespaceNoList")}</p>
          </>
        );
      }}
    </DropdownMenu>
  );
}
