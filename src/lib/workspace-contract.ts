import type { WorkspaceLine, WorkspacePreview, WorkspaceSectionPlan } from "../types";

/** The same limit as the backend; a workspace name longer than this is not sent. */
export const MAX_WORKSPACE_NAME = 60;
const MAX_LINES = 100;
const MAX_TEXT = 400;
const MAX_FILE_NAME = 100;
const MAX_REASONS = 20;
const SECTIONS = ["appearance", "aliases", "columns", "shortcuts", "connections"];

const invalid = () => new Error("Resposta de workspace inválida.");

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const found = Object.keys(value);
  return found.length === keys.length && keys.every((key) => key in value);
}

const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

const text = (value: unknown, limit = MAX_TEXT): value is string =>
  typeof value === "string" && value.length <= limit;

const optionalText = (value: unknown): value is string | null => value === null || text(value);

/** What the workspace name becomes on its way to the backend: trimmed and at most 60 characters. */
export function cleanWorkspaceName(name: string): string | null {
  const cleaned = Array.from(
    name.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ""),
  )
    .slice(0, MAX_WORKSPACE_NAME)
    .join("")
    .trim();
  return cleaned === "" ? null : cleaned;
}

function parseLine(value: unknown): WorkspaceLine {
  if (
    !object(value) ||
    !exactKeys(value, ["label", "before", "after"]) ||
    !text(value.label) ||
    !optionalText(value.before) ||
    !optionalText(value.after)
  ) {
    throw invalid();
  }
  return { label: value.label, before: value.before, after: value.after };
}

function parseSection(value: unknown): WorkspaceSectionPlan {
  if (
    !object(value) ||
    !exactKeys(value, [
      "section",
      "added",
      "changed",
      "unchanged",
      "skipped",
      "lines",
      "moreLines",
    ]) ||
    typeof value.section !== "string" ||
    !SECTIONS.includes(value.section) ||
    !count(value.added) ||
    !count(value.changed) ||
    !count(value.unchanged) ||
    !count(value.skipped) ||
    !count(value.moreLines) ||
    !Array.isArray(value.lines) ||
    value.lines.length > MAX_LINES
  ) {
    throw invalid();
  }
  const lines = value.lines.map(parseLine);
  // Every change is either listed or counted as beyond the list.
  if (lines.length + value.moreLines !== value.added + value.changed) throw invalid();
  return {
    section: value.section as WorkspaceSectionPlan["section"],
    added: value.added,
    changed: value.changed,
    unchanged: value.unchanged,
    skipped: value.skipped,
    lines,
    moreLines: value.moreLines,
  };
}

/** What the backend says a workspace file would change, checked field by field. */
export function parseWorkspacePreview(value: unknown): WorkspacePreview | null {
  if (value === null) return null;
  if (
    !object(value) ||
    !exactKeys(value, [
      "id",
      "fileName",
      "name",
      "fileVersion",
      "migratedFrom",
      "sections",
      "ignored",
      "ignoredReasons",
      "changes",
    ])
  ) {
    throw invalid();
  }
  const { id, fileName, name, fileVersion, migratedFrom, sections, ignored, ignoredReasons } =
    value;
  if (
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    !text(fileName, MAX_FILE_NAME) ||
    !(name === null || text(name, MAX_WORKSPACE_NAME * 4)) ||
    typeof fileVersion !== "number" ||
    !Number.isInteger(fileVersion) ||
    fileVersion < 1 ||
    // The version a file was migrated from is the version it had.
    !(migratedFrom === null || migratedFrom === fileVersion) ||
    !Array.isArray(sections) ||
    sections.length === 0 ||
    sections.length > SECTIONS.length ||
    !count(ignored) ||
    !Array.isArray(ignoredReasons) ||
    ignoredReasons.length > MAX_REASONS ||
    !ignoredReasons.every((reason) => text(reason, 200)) ||
    !count(value.changes)
  ) {
    throw invalid();
  }
  const plans = sections.map(parseSection);
  if (new Set(plans.map((plan) => plan.section)).size !== plans.length) throw invalid();
  const changes = plans.reduce((total, plan) => total + plan.added + plan.changed, 0);
  if (value.changes !== changes) throw invalid();
  return {
    id,
    fileName,
    name,
    fileVersion,
    migratedFrom,
    sections: plans,
    ignored,
    ignoredReasons,
    changes,
  };
}

/** The file name the backend saved the export under (never a folder), or null if cancelled. */
export function parseExported(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value === "" || value.length > MAX_FILE_NAME) throw invalid();
  if (/[\\/]/.test(value)) throw invalid();
  return value;
}
