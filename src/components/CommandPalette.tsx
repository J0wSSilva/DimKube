import { useEffect, useId, useMemo, useRef, useState } from "react";
import { COMMAND_GROUPS, MAX_RESULTS, filterCommands, type Command } from "../lib/command-catalog";
import type { MessageKey } from "../lib/i18n";
import { useT } from "../lib/i18n-context";
import { eventCombo } from "../lib/shortcuts";
import { Icon } from "./Icon";
import "./CommandPalette.css";

type Props = {
  commands: readonly Command[];
  /** The combination that opens the palette, so the same keys close it. */
  toggleCombo: string;
  /** Close without running anything. */
  onClose: () => void;
  /** Close and run. The caller runs it once the page behind is usable again. */
  onRun: (command: Command) => void;
};

const groupKey = (group: string) => `palette.group.${group}` as MessageKey;

/**
 * The command palette: a text field that finds a command by name, and the list it
 * finds. The pattern is the ARIA combobox with a listbox: the focus stays in the field and
 * `aria-activedescendant` names the option the arrow keys are on, so a screen reader reads the
 * option while the person keeps typing. Up and Down move (and wrap), PageUp and PageDown move by
 * eight, Enter runs, Escape closes. The focus is held inside until it closes and then goes back to
 * what had it. Nothing here calls the backend: it lists and it hands the chosen command back.
 */
export function CommandPalette({ commands, toggleCombo, onClose, onRun }: Props) {
  const t = useT();
  const titleId = useId();
  const listId = useId();
  const hintId = useId();
  const statusId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pressedOnBackdrop = useRef(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const groupNames = useMemo(
    () =>
      Object.fromEntries(COMMAND_GROUPS.map((group) => [group, t(groupKey(group))])) as Record<
        (typeof COMMAND_GROUPS)[number],
        string
      >,
    [t],
  );
  const found = useMemo(
    () => filterCommands(commands, query, groupNames),
    [commands, query, groupNames],
  );
  const shown = found.slice(0, MAX_RESULTS);
  const activeIndex = Math.min(active, Math.max(shown.length - 1, 0));
  const optionId = (index: number) => `${listId}-option-${index}`;

  // What had the focus before the palette existed (read while rendering: the page behind turns
  // `inert` in the same commit and the browser takes the focus off it).
  const openerRef = useRef<HTMLElement | null | undefined>(undefined);
  if (openerRef.current === undefined) {
    openerRef.current = document.activeElement as HTMLElement | null;
  }

  // The keys are read through a ref so the listener is added once.
  const state = useRef({ shown, activeIndex, onClose, onRun, toggleCombo });
  useEffect(() => {
    state.current = { shown, activeIndex, onClose, onRun, toggleCombo };
  });

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const opener = openerRef.current;
    input.current?.focus();
    function keepFocusInside(event: FocusEvent) {
      if (event.target instanceof Node && !element!.contains(event.target)) input.current?.focus();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.isComposing) return;
      const { shown: list, activeIndex: index, onClose: close, onRun: run } = state.current;
      const move = (to: number) => {
        event.preventDefault();
        if (list.length === 0) return;
        setActive(((to % list.length) + list.length) % list.length);
      };
      if (event.key === "Escape" || eventCombo(event) === state.current.toggleCombo) {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (event.key === "ArrowDown") move(index + 1);
      else if (event.key === "ArrowUp") move(index - 1);
      else if (event.key === "PageDown") move(Math.min(index + 8, list.length - 1));
      else if (event.key === "PageUp") move(Math.max(index - 8, 0));
      else if (event.key === "Enter") {
        event.preventDefault();
        if (list[index]) run(list[index]);
      } else if (event.key === "Tab") {
        // One control to rest on: the field. Tab neither leaves the palette nor lands on an option.
        event.preventDefault();
        input.current?.focus();
      }
    }
    document.addEventListener("focusin", keepFocusInside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("focusin", keepFocusInside);
      document.removeEventListener("keydown", onKeyDown);
      // Back to what had the focus; a command that moves the focus does it after this (the caller
      // runs it in an effect that follows this clean-up).
      if (opener && opener.isConnected && opener !== document.body) opener.focus();
      else document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    };
  }, []);

  useEffect(() => {
    document.getElementById(optionId(activeIndex))?.scrollIntoView?.({ block: "nearest" });
  });

  // Group headings, drawn once per run of the same group (the list comes grouped).
  const rows: { group: string; items: { command: Command; index: number }[] }[] = [];
  shown.forEach((command, index) => {
    const last = rows[rows.length - 1];
    if (last && last.group === command.group) last.items.push({ command, index });
    else rows.push({ group: command.group, items: [{ command, index }] });
  });

  const status =
    found.length === 0
      ? t("palette.empty")
      : found.length > shown.length
        ? t("palette.capped", { shown: shown.length, count: found.length })
        : t("palette.count", { count: found.length });

  return (
    <div
      className="palette-backdrop"
      onMouseDown={(event) => {
        pressedOnBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedOnBackdrop.current && event.target === event.currentTarget) onClose();
        pressedOnBackdrop.current = false;
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={hintId}
        ref={dialog}
      >
        <h2 id={titleId} className="sr-only">
          {t("palette.title")}
        </h2>
        <div className="palette__field">
          <Icon name="search" size={16} />
          <input
            ref={input}
            type="text"
            role="combobox"
            className="palette__input"
            aria-label={t("palette.input")}
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={shown.length > 0 ? optionId(activeIndex) : undefined}
            placeholder={t("palette.placeholder")}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
          />
        </div>
        <div id={listId} role="listbox" aria-label={t("palette.list")} className="palette__list">
          {rows.map((row) => (
            <div
              key={row.group}
              role="group"
              aria-label={t(groupKey(row.group))}
              className="palette__group"
            >
              <div className="palette__heading" aria-hidden="true">
                {t(groupKey(row.group))}
              </div>
              {row.items.map(({ command, index }) => (
                <div
                  key={command.id}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === activeIndex}
                  data-command={command.id}
                  data-active={index === activeIndex ? "true" : undefined}
                  className="palette__option"
                  onMouseMove={() => {
                    if (index !== state.current.activeIndex) setActive(index);
                  }}
                  onClick={() => onRun(command)}
                >
                  <Icon name={command.icon} size={16} />
                  <span className="palette__text">
                    <span className="palette__label">{command.label}</span>
                    {command.note && <span className="palette__note">{command.note}</span>}
                  </span>
                  {command.current && <span className="palette__tag">{t("palette.current")}</span>}
                  {command.write && <span className="palette__tag">{t("palette.writeTag")}</span>}
                  {command.keys?.map((keys) => (
                    <kbd key={keys}>{keys}</kbd>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
        <p id={statusId} role="status" aria-live="polite" className="palette__status">
          {status}
        </p>
        <p id={hintId} className="palette__hint">
          {t("palette.hint")}
        </p>
      </div>
    </div>
  );
}
