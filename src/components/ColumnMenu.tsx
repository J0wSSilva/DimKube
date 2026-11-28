import { useId, useState } from "react";
import { HIDEABLE_COLUMNS, MAX_LABEL_COLUMNS, isLabelKey, type Column } from "../lib/columns";
import { useT } from "../lib/i18n-context";
import { Icon } from "./Icon";

type Props = {
  /** Every column of the table on screen; the name and the actions are never offered. */
  columns: Column[];
  hidden: readonly string[];
  onChange: (hidden: string[]) => void;
  /** The label keys shown as columns, kept in memory by the screen. */
  labelKeys?: readonly string[];
  /** Label keys the loaded rows have, most common first: offered while typing. */
  labelSuggestions?: readonly string[];
  onLabelKeysChange?: (keys: string[]) => void;
};

const NO_KEYS: readonly string[] = [];

/**
 * Which columns of the table on screen are shown. What is hidden is kept per table in the
 * preferences; the name can never be hidden, so a row is always recognisable. Label columns
 * are added by key and removed one by one; they are not part of the preferences.
 */
export function ColumnMenu({
  columns,
  hidden,
  onChange,
  labelKeys = NO_KEYS,
  labelSuggestions = NO_KEYS,
  onLabelKeysChange,
}: Props) {
  const t = useT();
  const listId = useId();
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<"invalid" | "max" | null>(null);
  const choices = columns.filter((column) =>
    (HIDEABLE_COLUMNS as readonly string[]).includes(column.id),
  );
  const shown = choices.filter((column) => !hidden.includes(column.id)).length;
  const customised = choices.some((column) => hidden.includes(column.id));

  function toggle(id: string, show: boolean) {
    // Only columns this table has are kept: an id that no longer applies is dropped on the way.
    const next = choices
      .map((column) => column.id as string)
      .filter((candidate) => (candidate === id ? !show : hidden.includes(candidate)));
    onChange(next);
  }

  function addLabel() {
    const key = draft.trim();
    if (key === "") return;
    if (!isLabelKey(key)) return setProblem("invalid");
    if (labelKeys.includes(key)) {
      setDraft("");
      return setProblem(null);
    }
    if (labelKeys.length >= MAX_LABEL_COLUMNS) return setProblem("max");
    onLabelKeysChange?.([...labelKeys, key]);
    setDraft("");
    setProblem(null);
  }

  return (
    <details className="column-menu">
      <summary>
        <Icon name="columns" />
        {customised ? t("columns.menuCount", { shown, total: choices.length }) : t("columns.menu")}
      </summary>
      <div className="column-menu__list" role="group" aria-label={t("columns.visible")}>
        <p className="column-menu__fixed">{t("columns.nameFixed")}</p>
        {choices.map((column) => (
          <label key={column.id}>
            <input
              type="checkbox"
              checked={!hidden.includes(column.id)}
              onChange={(event) => toggle(column.id, event.target.checked)}
            />
            {column.label}
          </label>
        ))}
        <button
          type="button"
          className="btn btn--small"
          disabled={!customised}
          onClick={() => onChange([])}
        >
          {t("columns.showAll")}
        </button>
        {onLabelKeysChange && (
          <div className="column-menu__labels" role="group" aria-label={t("columns.labels")}>
            <p className="column-menu__fixed">{t("columns.labels")}</p>
            {labelKeys.length === 0 ? (
              <p className="column-menu__fixed">{t("columns.labelNone")}</p>
            ) : (
              <ul className="column-menu__label-list">
                {labelKeys.map((key) => (
                  <li key={key}>
                    <span className="column-menu__label-key" title={key}>
                      {key}
                    </span>
                    <button
                      type="button"
                      className="btn btn--small"
                      aria-label={t("columns.labelRemove", { key })}
                      onClick={() => onLabelKeysChange(labelKeys.filter((item) => item !== key))}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="column-menu__label-add">
              <input
                type="text"
                list={listId}
                value={draft}
                maxLength={317}
                autoComplete="off"
                spellCheck={false}
                placeholder={t("columns.labelPlaceholder")}
                aria-label={t("columns.labelInput")}
                aria-invalid={problem === "invalid" || undefined}
                aria-describedby={problem ? `${listId}-problem` : undefined}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setProblem(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addLabel();
                  }
                }}
              />
              <datalist id={listId}>
                {labelSuggestions
                  .filter((key) => !labelKeys.includes(key))
                  .map((key) => (
                    <option key={key} value={key} />
                  ))}
              </datalist>
              <button type="button" className="btn btn--small" onClick={addLabel}>
                {t("columns.labelAdd")}
              </button>
            </div>
            {problem && (
              <p id={`${listId}-problem`} role="alert" className="column-menu__problem">
                {problem === "max"
                  ? t("columns.labelMax", { max: MAX_LABEL_COLUMNS })
                  : t("columns.labelInvalid")}
              </p>
            )}
            <p className="column-menu__fixed">{t("columns.labelNote")}</p>
          </div>
        )}
      </div>
    </details>
  );
}
