/**
 * Keyboard shortcuts: the actions the app offers, their default combinations, and the rules that
 * keep a combination usable. The preferences file keeps only what the person changed (`action ->
 * combo`); the backend checks the characters of a combo, this module checks what it means.
 */

export const MODIFIERS = ["Ctrl", "Alt", "Shift", "Meta"] as const;
type Modifier = (typeof MODIFIERS)[number];

/** The action whose key starts a two-key sequence ("G" then a key); see `key-sequences.ts`. */
export const SEQUENCE_PREFIX_ACTION = "go-prefix";

export type ShortcutAction = {
  id: string;
  /** The combination used until the person changes it. */
  default: string;
  /** Still works when a terminal has the focus (it is how the person leaves the terminal). */
  inTerminal?: boolean;
};

/** Order is the order on screen. Every id is a valid backend action name (≤ 40, `[a-z0-9-]`). */
export const SHORTCUT_ACTIONS: readonly ShortcutAction[] = [
  { id: "refresh", default: "F5" },
  { id: "focus-search", default: "Ctrl+K" },
  { id: "focus-sidebar", default: "Alt+Shift+1", inTerminal: true },
  { id: "focus-content", default: "Alt+Shift+2", inTerminal: true },
  { id: "focus-contexts", default: "Alt+Shift+3", inTerminal: true },
  { id: "next-tab", default: "Ctrl+PageDown", inTerminal: true },
  { id: "previous-tab", default: "Ctrl+PageUp", inTerminal: true },
  { id: "close-tab", default: "Alt+W" },
  { id: "open-preferences", default: "Ctrl+," },
  { id: "open-palette", default: "Ctrl+Shift+P", inTerminal: true },
  { id: "open-shortcuts", default: "F1" },
  // The first key of the "G then a key" sequences. It is the one action that may be a plain
  // letter, and it can be moved to a combination with Ctrl, Alt or Meta (WCAG 2.1.4).
  { id: SEQUENCE_PREFIX_ACTION, default: "G" },
];

export const ACTION_IDS: readonly string[] = SHORTCUT_ACTIONS.map((action) => action.id);

export function isKnownAction(id: string): boolean {
  return ACTION_IDS.includes(id);
}

const FUNCTION_KEY = /^F([1-9]|1[0-2])$/;
const NAMED_KEYS = ["PageUp", "PageDown", "Home", "End", "Insert"];
// Punctuation by physical key, so Shift does not turn "," into "<".
const CODE_PUNCTUATION: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Equal: "=",
  Minus: "-",
  BracketLeft: "[",
  BracketRight: "]",
  Backquote: "`",
  Quote: "'",
  Backslash: "\\",
};
const PUNCTUATION = Object.values(CODE_PUNCTUATION);

/** Combinations that already mean something to the system, the page or the text being edited. */
const RESERVED = [
  "Ctrl+C",
  "Ctrl+V",
  "Ctrl+X",
  "Ctrl+A",
  "Ctrl+Z",
  "Ctrl+Y",
  "Ctrl+Insert",
  "Shift+Insert",
  "Ctrl+Home",
  "Ctrl+End",
  "Ctrl+W",
  "Ctrl+Q",
  "Ctrl+N",
  "Ctrl+T",
  "Ctrl+P",
  "Ctrl+S",
  "Ctrl+O",
  "Ctrl+F",
  "Ctrl+L",
  "Ctrl+Shift+I",
  "Ctrl+Shift+J",
  "Alt+F4",
  "F10",
  "F11",
  "F12",
];

export type ParsedCombo = { modifiers: Modifier[]; key: string };

function isKey(key: string): boolean {
  return (
    /^[A-Z0-9]$/.test(key) ||
    FUNCTION_KEY.test(key) ||
    NAMED_KEYS.includes(key) ||
    PUNCTUATION.includes(key)
  );
}

/** The canonical text of a combination: modifiers as Ctrl, Alt, Shift, Meta, then the key. */
export function formatCombo(modifiers: readonly Modifier[], key: string): string {
  return [...MODIFIERS.filter((modifier) => modifiers.includes(modifier)), key].join("+");
}

/** Reads a stored combination; null unless it is exactly the canonical text of a known key. */
export function parseCombo(combo: string): ParsedCombo | null {
  if (typeof combo !== "string" || combo.length === 0 || combo.length > 32) return null;
  const parts = combo.split("+");
  const key = parts.pop() ?? "";
  if (!isKey(key) || parts.length > MODIFIERS.length) return null;
  const modifiers: Modifier[] = [];
  for (const part of parts) {
    if (!(MODIFIERS as readonly string[]).includes(part)) return null;
    modifiers.push(part as Modifier);
  }
  return formatCombo(modifiers, key) === combo ? { modifiers, key } : null;
}

export type ComboProblem =
  | { kind: "invalid" }
  | { kind: "needs-modifier" }
  | { kind: "reserved" }
  | { kind: "conflict"; with: string };

/**
 * Whether a combination can be given to an action. A key typed in a field must stay typeable, so
 * only function keys may go without Ctrl, Alt or Meta. `others` maps the other actions to the
 * combination they use now.
 */
export function comboProblem(
  combo: string,
  action: string,
  others: Readonly<Record<string, string>>,
): ComboProblem | null {
  const parsed = parseCombo(combo);
  if (!parsed) return { kind: "invalid" };
  const strong = parsed.modifiers.some((modifier) => modifier !== "Shift");
  if (!strong && !FUNCTION_KEY.test(parsed.key) && action !== SEQUENCE_PREFIX_ACTION)
    return { kind: "needs-modifier" };
  if (RESERVED.includes(combo)) return { kind: "reserved" };
  for (const [other, used] of Object.entries(others)) {
    if (other !== action && used === combo) return { kind: "conflict", with: other };
  }
  return null;
}

export type ResolvedShortcuts = {
  /** The combination every known action answers to now. */
  combos: Record<string, string>;
  /** Stored combinations that were not used, with the reason. */
  ignored: { action: string; combo: string; problem: ComboProblem }[];
  /** Stored actions this version does not know (kept in the file, not used). */
  unknown: string[];
};

/**
 * Turns what the file keeps into what the app uses. A stored combination that breaks a rule, or
 * that another action also uses, loses to the default (the file is never rewritten for this), so
 * two actions can never answer to the same keys.
 */
export function resolveShortcuts(stored: Readonly<Record<string, string>>): ResolvedShortcuts {
  const unknown = Object.keys(stored).filter((action) => !isKnownAction(action));
  const overrides = new Map<string, string>();
  const ignored: ResolvedShortcuts["ignored"] = [];
  for (const action of ACTION_IDS) {
    const combo = stored[action];
    if (combo === undefined) continue;
    const problem = comboProblem(combo, action, {});
    if (problem) ignored.push({ action, combo, problem });
    else overrides.set(action, combo);
  }
  const effective = (): Record<string, string> =>
    Object.fromEntries(
      SHORTCUT_ACTIONS.map((action) => [action.id, overrides.get(action.id) ?? action.default]),
    );
  // Each round drops every override that shares its keys; it ends because overrides only shrink.
  for (;;) {
    const combos = effective();
    const losers = [...overrides].filter(([action, combo]) =>
      Object.entries(combos).some(([other, used]) => other !== action && used === combo),
    );
    if (losers.length === 0) return { combos, ignored, unknown };
    for (const [action, combo] of losers) {
      const sharer = Object.entries(combos).find(
        ([other, used]) => other !== action && used === combo,
      );
      ignored.push({ action, combo, problem: { kind: "conflict", with: sharer?.[0] ?? "" } });
      overrides.delete(action);
    }
  }
}

type KeyEventLike = {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  getModifierState?: (name: string) => boolean;
};

/** What a keyboard event says, in the canonical form; null for a key that is only a modifier. */
export function eventCombo(event: KeyEventLike): string | null {
  // AltGr is Ctrl+Alt on Windows: it types characters, it is not a shortcut.
  if (event.getModifierState?.("AltGraph")) return null;
  let key: string;
  if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5);
  else if (event.code in CODE_PUNCTUATION) key = CODE_PUNCTUATION[event.code];
  else if (event.key.length === 1) key = event.key.toUpperCase();
  else key = event.key;
  if (!isKey(key)) return null;
  const modifiers: Modifier[] = [];
  if (event.ctrlKey) modifiers.push("Ctrl");
  if (event.altKey) modifiers.push("Alt");
  if (event.shiftKey) modifiers.push("Shift");
  if (event.metaKey) modifiers.push("Meta");
  return formatCombo(modifiers, key);
}

/** Whether a key press happens inside a terminal emulator, which gets every key it can use. */
export function inTerminal(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".xterm") !== null;
}

function isButtonLike(element: HTMLElement): boolean {
  const type = (element as HTMLInputElement).type;
  return ["button", "checkbox", "radio", "submit", "reset"].includes(type);
}

/** Whether the person is typing text, where a key without Ctrl, Alt or Meta belongs to the field. */
export function inTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "TEXTAREA" || tag === "SELECT" || (tag === "INPUT" && !isButtonLike(target));
}

/**
 * The action a key press runs, or null. Inside a terminal only the actions that lead out of it
 * answer; in a text field a combination without Ctrl, Alt or Meta is left to the field.
 */
export function actionFor(
  event: KeyEventLike & { target: EventTarget | null },
  combos: Readonly<Record<string, string>>,
): string | null {
  const combo = eventCombo(event);
  if (combo === null) return null;
  const action = Object.keys(combos).find((id) => combos[id] === combo);
  if (!action) return null;
  if (inTerminal(event.target) && !SHORTCUT_ACTIONS.find((item) => item.id === action)?.inTerminal)
    return null;
  const parsed = parseCombo(combo);
  if (
    inTextField(event.target) &&
    parsed &&
    !parsed.modifiers.some((modifier) => modifier !== "Shift") &&
    !FUNCTION_KEY.test(parsed.key)
  )
    return null;
  return action;
}

/** True when the combination is one an action answers to in a terminal (it must not reach the shell). */
export function leavesTerminal(
  event: KeyEventLike,
  combos: Readonly<Record<string, string>>,
): boolean {
  const combo = eventCombo(event);
  if (combo === null) return false;
  return SHORTCUT_ACTIONS.some((action) => action.inTerminal && combos[action.id] === combo);
}
