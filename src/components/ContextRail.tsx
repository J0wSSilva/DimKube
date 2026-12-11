import { useId, useRef, useState, type KeyboardEvent } from "react";
import { displayPath } from "../lib/display-path";
import { favoritesFirst } from "../lib/connection-marks";
import {
  needsAttention,
  monogram,
  railLabel,
  railStop,
  railTarget,
  type ContextState,
} from "../lib/context-shell";
import { useT } from "../lib/i18n-context";
import type { ProtectionView } from "../lib/use-protection";
import type { ConnectionInfo, ConnectionMark } from "../types";
import { ConnectionShape } from "./ConnectionBadge";
import { Icon } from "./Icon";
import "./ConnectionBadge.css";
import "./ContextRail.css";

type Props = {
  /** Every context in the kubeconfig, in file order. */
  contexts: ConnectionInfo[];
  /** The name each context goes by on screen: its alias when it has one. */
  labels: Record<string, string>;
  marks: Record<string, ConnectionMark>;
  protection: Record<string, ProtectionView>;
  /** What each selected context is doing in the query on screen. */
  states: Record<string, ContextState>;
  selected: string[];
  /** The new selection, in kubeconfig order. */
  onChange: (selected: string[]) => void;
};

/**
 * The context rail: every context of the kubeconfig as a tile with its colour, its shape
 * and its name, always in view at the left edge. It is a multi-select list: a click, Space or Enter
 * on a tile selects or deselects the context (the same choice the context menu makes), the arrows,
 * Home and End move along the rail, and the rail is one stop of Tab. Colour never stands alone: the
 * shape is drawn and the colour's name, the protection and the state are in the tile's name.
 */
export function ContextRail({
  contexts,
  labels,
  marks,
  protection,
  states,
  selected,
  onChange,
}: Props) {
  const t = useT();
  const helpId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const ordered = favoritesFirst(contexts, (row) => marks[row.id]?.favorite === true);
  const ids = ordered.map((row) => row.id);
  const stop = railStop(ids, focused, selected);

  function toggle(id: string) {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    // Keep kubeconfig order, like the context menu, so results and banners do not jump around.
    onChange(contexts.map((row) => row.id).filter((known) => next.has(known)));
  }

  function press(event: KeyboardEvent, id: string, index: number) {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      toggle(id);
      return;
    }
    const target = railTarget(event.key, index, ids.length);
    if (target === null) return;
    event.preventDefault();
    setFocused(ids[target]);
    listRef.current?.querySelectorAll<HTMLElement>('[role="option"]')[target]?.focus();
  }

  if (ordered.length === 0) {
    return <div className="context-rail" id="context-rail" aria-hidden="true" />;
  }
  return (
    <div className="context-rail" id="context-rail">
      <p className="sr-only" id={helpId}>
        {t("rail.help")}
      </p>
      <div
        ref={listRef}
        className="context-rail__list"
        role="listbox"
        aria-multiselectable="true"
        aria-orientation="vertical"
        aria-label={t("rail.aria")}
        aria-describedby={helpId}
      >
        {ordered.map((row, index) => {
          const name = labels[row.id] ?? row.name;
          const mark = marks[row.id];
          const view = protection[row.id];
          const state = states[row.id];
          const chosen = selected.includes(row.id);
          const protectedWords =
            view === undefined || view.mode === "normal"
              ? null
              : view.mode === "readonly"
                ? t("protect.badge.readonly")
                : view.remainingSeconds !== null
                  ? t("protect.badge.unlocked")
                  : t("protect.badge.protected");
          const words = [
            name,
            mark?.color ? t(`conn.color.${mark.color}` as const) : null,
            mark?.favorite ? t("conn.favorite") : null,
            protectedWords,
            row.error ? t("menu.unavailable") : !row.trusted ? t("menu.untrusted") : null,
            state !== undefined && needsAttention(state) && !row.error && row.trusted
              ? t(`status.ctx.${state}` as const)
              : null,
          ].filter((word): word is string => word !== null);
          const attention =
            Boolean(row.error) || !row.trusted || (state !== undefined && needsAttention(state));
          return (
            <div
              key={row.id}
              role="option"
              aria-selected={chosen}
              aria-label={words.join(", ")}
              tabIndex={row.id === stop ? 0 : -1}
              className="context-rail__item"
              data-selected={chosen}
              data-color={mark?.color ?? undefined}
              data-attention={attention || undefined}
              title={`${row.name}\n${displayPath(row.source)}`}
              onClick={() => {
                setFocused(row.id);
                toggle(row.id);
              }}
              onFocus={() => setFocused(row.id)}
              onKeyDown={(event) => press(event, row.id, index)}
            >
              <span
                className="context-rail__tile"
                data-monogram={monogram(name)}
                aria-hidden="true"
              >
                {mark?.color && (
                  <ConnectionShape color={mark.color} className="context-rail__shape" />
                )}
                {protectedWords !== null && (
                  <Icon
                    name={
                      view?.mode === "readonly" ? "eye" : view?.remainingSeconds ? "unlock" : "lock"
                    }
                    size={12}
                    className="context-rail__lock"
                  />
                )}
                {attention && <Icon name="warning" size={12} className="context-rail__alert" />}
              </span>
              <span
                className="context-rail__name"
                data-label={railLabel(name)}
                aria-hidden="true"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
