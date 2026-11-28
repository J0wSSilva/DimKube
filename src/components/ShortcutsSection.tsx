import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { MessageKey } from "../lib/i18n";
import { useT } from "../lib/i18n-context";
import {
  comboProblem,
  eventCombo,
  SHORTCUT_ACTIONS,
  type ComboProblem,
  type ResolvedShortcuts,
} from "../lib/shortcuts";
import type { PreferencesApi } from "../lib/use-preferences";

const actionKey = (id: string) => `shortcut.${id}` as MessageKey;

/**
 * Every action with its keys, and a way to change them without the mouse: "Alterar" puts the focus
 * on a field that takes the next key combination (Esc or leaving the field cancels). A combination
 * that another action uses, that the system keeps, or that would steal typing is refused with the
 * reason, and nothing is saved then.
 */
export function ShortcutsSection({
  prefs,
  resolved,
}: {
  prefs: PreferencesApi;
  resolved: ResolvedShortcuts;
}) {
  const t = useT();
  const stored = prefs.preferences.shortcuts;
  const custom = Object.keys(stored).length;
  const [capturing, setCapturing] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const field = useRef<HTMLButtonElement>(null);
  const openers = useRef(new Map<string, HTMLButtonElement>());
  // Where the focus goes back to once the field is gone.
  const returnTo = useRef<string | null>(null);

  useEffect(() => {
    if (capturing !== null) field.current?.focus();
    else if (returnTo.current !== null) {
      openers.current.get(returnTo.current)?.focus();
      returnTo.current = null;
    }
  }, [capturing]);

  const name = (action: string) => t(actionKey(action));

  function describe(found: ComboProblem, combo: string): string {
    switch (found.kind) {
      case "conflict":
        return t("shortcuts.problem.conflict", { combo, other: name(found.with) });
      case "reserved":
        return t("shortcuts.problem.reserved", { combo });
      case "needs-modifier":
        return t("shortcuts.problem.needs-modifier", { combo });
      case "invalid":
        return t("shortcuts.problem.invalid", { combo });
    }
  }

  function finish(action: string) {
    returnTo.current = action;
    setCapturing(null);
  }

  async function assign(action: string, combo: string | null) {
    const standard = SHORTCUT_ACTIONS.find((item) => item.id === action)?.default;
    // The default is not stored: the file keeps only what the person changed.
    const value = combo === standard ? null : combo;
    const saved = await prefs.setShortcut(action, value);
    if (!saved) {
      setDone(null);
      setProblem(t("shortcuts.saveFailed"));
      return;
    }
    setProblem(null);
    setDone(
      t(value === null ? "shortcuts.restored" : "shortcuts.saved", {
        action: name(action),
        combo: combo ?? standard ?? "",
      }),
    );
  }

  function onKey(event: KeyboardEvent<HTMLButtonElement>, action: string) {
    // Tab moves on (and leaving the field cancels); the modifiers alone wait for the key.
    if (event.key === "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      setProblem(null);
      finish(action);
      return;
    }
    const combo = eventCombo(event.nativeEvent);
    if (combo === null) return;
    const found = comboProblem(combo, action, resolved.combos);
    if (found) {
      setDone(null);
      setProblem(describe(found, combo));
      return;
    }
    setProblem(null);
    finish(action);
    if (combo !== resolved.combos[action]) void assign(action, combo);
  }

  return (
    <section aria-label={t("shortcuts.list")} className="shortcuts">
      <h3>{t("shortcuts.title", { count: custom })}</h3>
      <p className="muted">{t("shortcuts.intro")}</p>
      <p className="muted">{t("shortcuts.terminalNote")}</p>

      <table className="shortcuts__table" aria-label={t("shortcuts.list")}>
        <thead>
          <tr>
            <th scope="col">{t("shortcuts.action")}</th>
            <th scope="col">{t("shortcuts.keys")}</th>
            <th scope="col" />
          </tr>
        </thead>
        <tbody>
          {SHORTCUT_ACTIONS.map((action) => {
            const changed = stored[action.id] !== undefined && stored[action.id] !== action.default;
            const active = capturing === action.id;
            return (
              <tr key={action.id} data-action={action.id}>
                <th scope="row">{name(action.id)}</th>
                <td>
                  {active ? (
                    <button
                      type="button"
                      ref={field}
                      className="btn btn--small shortcuts__capture"
                      aria-describedby="shortcut-capture-help"
                      onKeyDown={(event) => onKey(event, action.id)}
                      onBlur={() => {
                        setProblem(null);
                        setCapturing((now) => (now === action.id ? null : now));
                      }}
                    >
                      …
                    </button>
                  ) : (
                    <>
                      <kbd>{resolved.combos[action.id]}</kbd>{" "}
                      <span className="muted">
                        {changed ? t("shortcuts.custom") : t("shortcuts.default")}
                      </span>
                    </>
                  )}
                </td>
                <td className="shortcuts__actions">
                  <button
                    type="button"
                    className="btn btn--small"
                    aria-label={t("shortcuts.changeLabel", { action: name(action.id) })}
                    disabled={active}
                    ref={(element) => {
                      if (element) openers.current.set(action.id, element);
                      else openers.current.delete(action.id);
                    }}
                    onClick={() => {
                      setDone(null);
                      setProblem(null);
                      setCapturing(action.id);
                    }}
                  >
                    {t("shortcuts.change")}
                  </button>{" "}
                  {changed && (
                    <button
                      type="button"
                      className="btn btn--small"
                      aria-label={t("shortcuts.restoreLabel", { action: name(action.id) })}
                      onClick={() => void assign(action.id, null)}
                    >
                      {t("shortcuts.restore")}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <p id="shortcut-capture-help" className="muted" aria-live="polite">
        {capturing !== null ? t("shortcuts.capturing", { action: name(capturing) }) : done}
      </p>
      {problem && (
        <p role="alert" className="preferences__problem">
          {problem}
        </p>
      )}
      {resolved.ignored.map((item) => (
        <p key={item.action} role="status">
          {t("shortcuts.ignored", {
            combo: item.combo,
            action: name(item.action),
            reason: describe(item.problem, item.combo),
            default: SHORTCUT_ACTIONS.find((action) => action.id === item.action)?.default ?? "",
          })}
        </p>
      ))}
      {resolved.unknown.length > 0 && (
        <p className="muted">{t("shortcuts.unknown", { count: resolved.unknown.length })}</p>
      )}
      {Object.keys(stored).length > 0 && (
        <button
          type="button"
          className="btn btn--small"
          onClick={() => void prefs.reset("shortcuts")}
        >
          {t("shortcuts.restoreAll")}
        </button>
      )}
    </section>
  );
}
