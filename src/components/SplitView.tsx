import { useRef, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { useT } from "../lib/i18n-context";
import { SPLIT_MAX, SPLIT_MIN, ratioFromPointer, stepRatio } from "../lib/split-view";
import { Icon } from "./Icon";
import "./SplitView.css";

type Choice = { id: string; label: string };

/**
 * The split controls of the tab bar: "Split" puts another tab next to the selected one;
 * with a split open, a list picks which tab sits on the side and a button undoes it. With only one
 * tab there is nothing to put alongside, and the button says so instead of doing nothing silently.
 */
export function SplitControls({
  choices,
  side,
  canSplit,
  onStart,
  onPick,
  onEnd,
}: {
  /** Every tab but the selected one. */
  choices: Choice[];
  side: string | null;
  canSplit: boolean;
  onStart: () => void;
  onPick: (id: string) => void;
  onEnd: () => void;
}) {
  const t = useT();
  if (side === null) {
    return (
      <div className="split-controls">
        <button
          type="button"
          className="btn btn--small"
          aria-disabled={!canSplit || undefined}
          aria-describedby={canSplit ? undefined : "split-none"}
          title={canSplit ? t("split.startTitle") : t("split.none")}
          onClick={() => {
            if (canSplit) onStart();
          }}
        >
          <Icon name="split" size={14} />
          {t("split.start")}
        </button>
        {!canSplit && (
          <span id="split-none" className="sr-only">
            {t("split.none")}
          </span>
        )}
      </div>
    );
  }
  return (
    <div className="split-controls">
      <label className="split-controls__pick">
        <span className="sr-only">{t("split.side")}</span>
        <select value={side} onChange={(event) => onPick(event.target.value)}>
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="btn btn--small" onClick={onEnd}>
        <Icon name="close" size={14} />
        {t("split.end")}
      </button>
    </div>
  );
}

/**
 * The window splitter between two panes: focusable, with its value, moved by the arrows, Home and
 * End, or by dragging. The value is the width of the left pane in percent.
 */
export function SplitDivider({
  ratio,
  onChange,
  containerRef,
  controls,
}: {
  ratio: number;
  onChange: (ratio: number) => void;
  /** The element that holds both panes: the drag is measured against it. */
  containerRef: RefObject<HTMLElement | null>;
  /** The id of the left pane. */
  controls: string;
}) {
  const t = useT();
  const dragging = useRef(false);

  function onKeyDown(event: KeyboardEvent) {
    const next = stepRatio(ratio, event.key);
    if (next === null) return;
    event.preventDefault();
    onChange(next);
  }
  function move(event: PointerEvent) {
    if (!dragging.current) return;
    const box = containerRef.current?.getBoundingClientRect();
    if (box) onChange(ratioFromPointer(event.clientX, box.left, box.width));
  }

  return (
    <div
      className="split-divider"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t("split.divider")}
      aria-controls={controls}
      aria-valuemin={SPLIT_MIN}
      aria-valuemax={SPLIT_MAX}
      aria-valuenow={ratio}
      aria-valuetext={t("split.dividerValue", { percent: ratio })}
      aria-describedby="split-divider-help"
      title={t("split.dividerHelp")}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        dragging.current = true;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        move(event);
      }}
      onPointerMove={move}
      onPointerUp={(event) => {
        dragging.current = false;
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }}
      onPointerCancel={() => {
        dragging.current = false;
      }}
    >
      <span id="split-divider-help" className="sr-only">
        {t("split.dividerHelp")}
      </span>
    </div>
  );
}
