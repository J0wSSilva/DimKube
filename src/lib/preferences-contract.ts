import { isHideable } from "./columns.ts";
import { isConnectionColor } from "./connection-marks.ts";
import { DEFAULT_DENSITY, isDensity } from "./density.ts";
import { DEFAULT_START_SCREEN, isStartScreen } from "./start-screen.ts";
import { isThemeChoice } from "./theme-choices.ts";
import { MAX_PROTECTED, isProtectionMode } from "./protection-contract.ts";
import { MAX_SAVED_FORWARDS, validSavedForward } from "./port-forward-contract.ts";
import type { Preferences, PreferencesView } from "../types";

/** The same limits as the backend; an answer beyond them is not trusted. */
export const MAX_ALIASES = 200;
export const MAX_ALIAS_CHARS = 80;
export const MAX_COLUMN_VIEWS = 64;
export const MAX_SHORTCUTS = 64;
export const MAX_MARKS = 200;
const MAX_ALIAS_KEY = 2048;
const MAX_MESSAGE = 1000;
const LANGUAGES = ["pt-BR", "en"];
const PROBLEMS = ["unreadable", "too-large", "newer", "save-failed"];
const NAME = /^[a-z][a-z0-9-]*$/;

/** Where the WebView used to keep the aliases, before the backend did. Read once, then removed. */
export const LEGACY_ALIASES_STORAGE_KEY = "dimkube.environment-aliases.v1";

export const DEFAULT_PREFERENCES: Preferences = {
  language: "pt-BR",
  theme: "dark",
  density: DEFAULT_DENSITY,
  startScreen: DEFAULT_START_SCREEN,
  aliases: {},
  columns: {},
  shortcuts: {},
  connections: {},
  protection: {},
  forwards: [],
};

const invalid = () => new Error("Resposta de preferências inválida.");

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const found = Object.keys(value);
  return found.length === keys.length && keys.every((key) => key in value);
}

const unsafe = (text: string) =>
  /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(text);

/** The identity an alias is stored under: a JSON array of two texts. */
export function validAliasKey(key: string): boolean {
  if (key.length === 0 || key.length > MAX_ALIAS_KEY) return false;
  try {
    const parsed: unknown = JSON.parse(key);
    return (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      parsed.every((part) => typeof part === "string")
    );
  } catch {
    return false;
  }
}

/** The two parts of an alias key, or null when it is not one. */
export function aliasKeyParts(key: string): { source: string; name: string } | null {
  if (!validAliasKey(key)) return null;
  const [source, name] = JSON.parse(key) as [string, string];
  return { source, name };
}

/** What an alias becomes on its way to the backend: no control or direction characters, ≤ 80. */
export function cleanAlias(text: string): string {
  return Array.from(
    text.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ""),
  )
    .slice(0, MAX_ALIAS_CHARS)
    .join("");
}

function parsePreferencesBody(value: unknown): Preferences {
  if (
    !object(value) ||
    !exactKeys(value, [
      "language",
      "theme",
      "density",
      "startScreen",
      "aliases",
      "columns",
      "shortcuts",
      "connections",
      "protection",
      "forwards",
    ]) ||
    typeof value.language !== "string" ||
    !LANGUAGES.includes(value.language) ||
    !isThemeChoice(value.theme) ||
    !isDensity(value.density) ||
    !isStartScreen(value.startScreen) ||
    !object(value.aliases) ||
    !object(value.columns) ||
    !object(value.shortcuts) ||
    !object(value.connections) ||
    !object(value.protection) ||
    !Array.isArray(value.forwards)
  ) {
    throw invalid();
  }
  const aliases = Object.entries(value.aliases);
  if (aliases.length > MAX_ALIASES) throw invalid();
  for (const [key, alias] of aliases) {
    if (
      !validAliasKey(key) ||
      typeof alias !== "string" ||
      alias.trim() === "" ||
      Array.from(alias).length > MAX_ALIAS_CHARS ||
      unsafe(alias)
    ) {
      throw invalid();
    }
  }
  const columns = Object.entries(value.columns);
  if (columns.length > MAX_COLUMN_VIEWS) throw invalid();
  for (const [view, hidden] of columns) {
    if (
      !NAME.test(view) ||
      view.length > 63 ||
      !Array.isArray(hidden) ||
      hidden.length === 0 ||
      hidden.length > 8 ||
      new Set(hidden).size !== hidden.length ||
      !hidden.every((id) => typeof id === "string" && isHideable(id))
    ) {
      throw invalid();
    }
  }
  const shortcuts = Object.entries(value.shortcuts);
  if (shortcuts.length > MAX_SHORTCUTS) throw invalid();
  for (const [action, combo] of shortcuts) {
    if (
      !NAME.test(action) ||
      action.length > 40 ||
      typeof combo !== "string" ||
      combo.length === 0 ||
      combo.length > 32
    ) {
      throw invalid();
    }
  }
  const marks = Object.entries(value.connections);
  if (marks.length > MAX_MARKS) throw invalid();
  for (const [key, mark] of marks) {
    if (
      !validAliasKey(key) ||
      !object(mark) ||
      !exactKeys(mark, ["color", "favorite"]) ||
      typeof mark.favorite !== "boolean" ||
      !(mark.color === null || isConnectionColor(mark.color)) ||
      // A mark with neither a colour nor a star is never kept by the backend.
      (mark.color === null && !mark.favorite)
    ) {
      throw invalid();
    }
  }
  const protection = Object.entries(value.protection);
  if (protection.length > MAX_PROTECTED) throw invalid();
  for (const [key, mode] of protection) {
    if (!validAliasKey(key) || !isProtectionMode(mode)) throw invalid();
  }
  if (value.forwards.length > MAX_SAVED_FORWARDS) throw invalid();
  const ids = new Set<string>();
  for (const saved of value.forwards) {
    if (!validSavedForward(saved) || ids.has(saved.id)) throw invalid();
    ids.add(saved.id);
  }
  return value as unknown as Preferences;
}

/** What the backend says about the preferences, checked field by field. */
export function parsePreferences(value: unknown): PreferencesView {
  if (
    !object(value) ||
    !exactKeys(value, [
      "preferences",
      "schemaVersion",
      "migratedFrom",
      "dropped",
      "problem",
      "backup",
    ])
  ) {
    throw invalid();
  }
  const { schemaVersion, migratedFrom, dropped, problem, backup } = value;
  if (
    typeof schemaVersion !== "number" ||
    !Number.isInteger(schemaVersion) ||
    schemaVersion < 1 ||
    !(
      migratedFrom === null ||
      (typeof migratedFrom === "number" &&
        Number.isInteger(migratedFrom) &&
        migratedFrom >= 0 &&
        migratedFrom < schemaVersion)
    ) ||
    typeof dropped !== "number" ||
    !Number.isInteger(dropped) ||
    dropped < 0 ||
    !(backup === null || (typeof backup === "string" && /^[\w. -]{1,100}$/.test(backup)))
  ) {
    throw invalid();
  }
  if (problem !== null) {
    if (
      !object(problem) ||
      !exactKeys(problem, ["kind", "message"]) ||
      typeof problem.kind !== "string" ||
      !PROBLEMS.includes(problem.kind) ||
      typeof problem.message !== "string" ||
      problem.message === "" ||
      problem.message.length > MAX_MESSAGE
    ) {
      throw invalid();
    }
  }
  return {
    preferences: parsePreferencesBody(value.preferences),
    schemaVersion,
    migratedFrom,
    dropped,
    problem: problem as PreferencesView["problem"],
    backup,
  };
}
