import { MISSING, formatRowAge } from "./age.ts";
import { labelKeyOf, type Column, type ColumnId } from "./columns.ts";
import type { Language } from "./i18n.ts";
import type { TableRow } from "./resources.ts";

// What the list does with its rows besides showing them: a natural sort order,
// a range of rows picked by dragging, and the picked rows as CSV. Everything here is pure and
// works on what the screen shows, so nothing reaches the CSV that the table does not display.

/** What turns a row into the text its cell shows: the same function sorts and exports. */
export type CellEnv = {
  /** Translates the backend's sentences (statuses, summaries, column labels). */
  tb: (text: string) => string;
  contextLabels: Record<string, string | undefined>;
  language: Language;
  fetchedAt: number | null;
  now: number;
};

/** The sort of a table: one column, one direction. `null` is the order the rows arrived in. */
export type SortState = { column: ColumnId; direction: "asc" | "desc" } | null;

/** The columns whose header sorts. The actions column is a button, not data. */
export const SORTABLE_COLUMNS: readonly ColumnId[] = [
  "name",
  "namespace",
  "context",
  "status",
  "reason",
  "ready",
  "restarts",
  "detail",
  "age",
];

export function isSortable(id: ColumnId): boolean {
  return SORTABLE_COLUMNS.includes(id) || labelKeyOf(id) !== null;
}

const isDigit = (code: number) => code >= 48 && code <= 57;

/** Splits a text into runs of ASCII digits and runs of everything else. */
function chunks(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let index = 1; index <= text.length; index += 1) {
    if (
      index === text.length ||
      isDigit(text.charCodeAt(index)) !== isDigit(text.charCodeAt(index - 1))
    ) {
      parts.push(text.slice(start, index));
      start = index;
    }
  }
  return text === "" ? [] : parts;
}

/** Digits compared as numbers of any length, without ever turning them into a (lossy) number. */
function compareDigits(a: string, b: string): number {
  const x = a.replace(/^0+/, "");
  const y = b.replace(/^0+/, "");
  if (x.length !== y.length) return x.length < y.length ? -1 : 1;
  return x === y ? 0 : x < y ? -1 : 1;
}

/**
 * Natural order: "pod-2" before "pod-10", "a9" before "a10", case ignored. The
 * digit runs are compared by value and may be any length. It never depends on the locale of the
 * machine. Two texts that differ only in case or in leading zeros are still ordered (shorter digit
 * run first, then by code unit), so the order is total and a sort is repeatable.
 */
export function naturalCompare(a: string, b: string): number {
  const left = chunks(a);
  const right = chunks(b);
  const shared = Math.min(left.length, right.length);
  for (let index = 0; index < shared; index += 1) {
    const x = left[index];
    const y = right[index];
    const digits = isDigit(x.charCodeAt(0));
    if (digits !== isDigit(y.charCodeAt(0))) return digits ? -1 : 1;
    const order = digits ? compareDigits(x, y) : compareText(x.toLowerCase(), y.toLowerCase());
    if (order !== 0) return order;
  }
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  // Equal ignoring case and leading zeros: keep the order total.
  for (let index = 0; index < shared; index += 1) {
    if (left[index] !== right[index]) {
      if (isDigit(left[index].charCodeAt(0)) && left[index].length !== right[index].length)
        return left[index].length < right[index].length ? -1 : 1;
      return compareText(left[index], right[index]);
    }
  }
  return 0;
}

function compareText(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Click on a sortable header: ascending, then descending, then the arrival order again. */
export function nextSort(current: SortState, column: ColumnId): SortState {
  if (!current || current.column !== column) return { column, direction: "asc" };
  return current.direction === "asc" ? { column, direction: "desc" } : null;
}

/** The text a cell shows; `null` when it shows the placeholder for a missing value. */
export function cellText(column: Column, row: TableRow, env: CellEnv): string | null {
  const labelKey = labelKeyOf(column.id);
  // A label column shows the value of that label as the cluster sent it, or the placeholder.
  if (labelKey !== null) return labelValue(row, labelKey);
  switch (column.id) {
    case "name":
      return row.name;
    case "namespace":
      return row.namespace;
    case "context":
      return env.contextLabels[row.context] ?? row.context;
    case "status":
      return row.status ? env.tb(row.status) : null;
    // The pod table calls the summary "Motivo"; the other tables call it the detail.
    case "reason":
    case "detail":
      return row.detail === null ? null : env.tb(row.detail);
    case "ready":
      return row.ready;
    case "restarts":
      return row.restarts === null ? null : String(row.restarts);
    case "age": {
      const age = formatRowAge(row.ageSeconds, env.fetchedAt, env.now, env.language);
      return age === MISSING ? null : age;
    }
    default:
      return null;
  }
}

/** One label of a row; only its own labels count (a key such as `constructor` is a valid label). */
export function labelValue(row: TableRow, key: string): string | null {
  const labels = row.labels;
  if (!labels || !Object.prototype.hasOwnProperty.call(labels, key)) return null;
  const value = labels[key];
  return typeof value === "string" ? value : null;
}

/** What a column sorts by: the number for the numeric columns, the displayed text for the rest. */
function sortKey(column: Column, row: TableRow, env: CellEnv): string | number | null {
  if (column.id === "restarts") return row.restarts;
  if (column.id === "age")
    return row.ageSeconds !== null && Number.isFinite(row.ageSeconds) ? row.ageSeconds : null;
  return cellText(column, row, env);
}

/**
 * The rows in the order of the sort. The sort is stable, so rows that tie stay in the order they
 * arrived. A row with nothing to show in the column goes last in either direction. A numeric
 * "age" column sorts by seconds of age: ascending is the newest first (the smallest age).
 */
export function sortRows(
  rows: TableRow[],
  sort: SortState,
  columns: readonly Column[],
  env: CellEnv,
): TableRow[] {
  const column = sort && columns.find((item) => item.id === sort.column);
  if (!sort || !column) return rows;
  const sign = sort.direction === "asc" ? 1 : -1;
  const keyed = rows.map((row, index) => ({ row, index, key: sortKey(column, row, env) }));
  keyed.sort((a, b) => {
    if (a.key === null || b.key === null) {
      if (a.key === b.key) return a.index - b.index;
      return a.key === null ? 1 : -1;
    }
    const order =
      typeof a.key === "number" && typeof b.key === "number"
        ? a.key - b.key
        : naturalCompare(String(a.key), String(b.key));
    return order === 0 ? a.index - b.index : sign * order;
  });
  return keyed.map((item) => item.row);
}

/** The keys from `from` to `to` (both included, in either direction) of the ordered list. */
export function rangeKeys(ordered: readonly string[], from: string, to: string): string[] {
  const start = ordered.indexOf(from);
  const end = ordered.indexOf(to);
  if (start < 0 || end < 0) return end >= 0 ? [to] : [];
  return ordered.slice(Math.min(start, end), Math.max(start, end) + 1);
}

/** Control characters other than tab, line feed and carriage return have no place in a cell. */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * One CSV field (RFC 4180): quoted when it holds a comma, a quote or a line break, with the quotes
 * doubled. A text a spreadsheet would read as a formula (it starts with `=`, `+`, `-`, `@`, a tab
 * or a carriage return) gets a leading apostrophe, so pasting never runs anything.
 */
export function csvField(value: string | null): string {
  if (value === null) return "";
  let text = value.replace(CONTROL, "");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * The rows as CSV: a header with the labels of the shown columns, then one line per row, the cells
 * exactly as the table shows them (a hidden column is not exported; a missing value is empty).
 * Lines end with CRLF, with none after the last. Secret values never get here: the table has no
 * column for them.
 */
export function buildCsv(
  columns: readonly Column[],
  rows: readonly TableRow[],
  env: CellEnv,
): string {
  const shown = columns.filter((column) => column.id !== "actions");
  const lines = [
    shown.map((column) => csvField(env.tb(column.label))).join(","),
    ...rows.map((row) => shown.map((column) => csvField(cellText(column, row, env))).join(",")),
  ];
  return lines.join("\r\n");
}
