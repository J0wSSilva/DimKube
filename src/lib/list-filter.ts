import {
  BudgetExceeded,
  SafeRegex,
  SafeRegexError,
  compileSafeRegex,
  type Budget,
  type SafeRegexErrorCode,
} from "./safe-regex.ts";

// The search box of the list. It was a name substring; it now reads a few terms,
// each with an optional negation and an optional regular expression, all of them local to the rows
// already on screen (the server-side filters of the filter panel are separate).
//
//   web         the name contains "web" (case ignored)           as before
//   !web        the name does NOT contain "web"
//   /^web-\d+/  the name matches the expression (see safe-regex.ts for the syntax, case ignored)
//   !/-canary$/ the name does NOT match the expression
//   web !test   terms are separated by blanks and ALL of them must hold
//
// A term that cannot be understood (an unclosed or empty expression, a feature the safe engine
// does not have, a limit) is never guessed at: the whole filter is NOT applied and the screen says
// why, so a half-typed `/pod-(` does not hide rows by accident and never freezes the page.

/** Longest text of the box and most terms read from it. */
export const MAX_FILTER_LENGTH = 512;
export const MAX_FILTER_TERMS = 8;
/** Steps all the regular-expression terms may spend on one pass over the list. */
export const FILTER_BUDGET = 10_000_000;

export type FilterIssueCode =
  SafeRegexErrorCode | "unclosed" | "trailing" | "filter-too-long" | "too-many-terms" | "budget";

/** What is wrong, in which term (as typed, shortened) and, for an expression, at which character. */
export type FilterIssue = { code: FilterIssueCode; term: string; position: number };

export type FilterTerm =
  | { negate: boolean; kind: "text"; needle: string }
  | { negate: boolean; kind: "regex"; regex: SafeRegex };

export type ListFilter = { terms: FilterTerm[]; issue: FilterIssue | null };

export const NO_FILTER: ListFilter = { terms: [], issue: null };

const isBlank = (char: string) => /\s/.test(char);

/** A term as the message shows it: never long enough to flood the line. */
function shown(term: string): string {
  const chars = Array.from(term);
  return chars.length > 40 ? `${chars.slice(0, 40).join("")}…` : term;
}

/** Index of the "/" that closes an expression opened before `from`, or -1. A "/" in a class counts as text. */
function closingSlash(input: string, from: number): number {
  let inClass = false;
  for (let index = from; index < input.length; index += 1) {
    const char = input[index];
    if (char === "\\") index += 1;
    else if (inClass) inClass = char !== "]";
    else if (char === "[") inClass = true;
    else if (char === "/") return index;
  }
  return -1;
}

/** Reads the box. Never throws: a problem comes back as `issue` and no term is used from it. */
export function parseListFilter(input: string): ListFilter {
  if (input.trim() === "") return NO_FILTER;
  if (input.length > MAX_FILTER_LENGTH)
    return { terms: [], issue: { code: "filter-too-long", term: "", position: 0 } };
  const terms: FilterTerm[] = [];
  let index = 0;
  while (index < input.length) {
    if (isBlank(input[index])) {
      index += 1;
      continue;
    }
    const start = index;
    const negate = input[index] === "!";
    if (negate) index += 1;
    if (index >= input.length || isBlank(input[index])) continue; // a lone "!" is still being typed
    if (terms.length >= MAX_FILTER_TERMS)
      return {
        terms: [],
        issue: { code: "too-many-terms", term: shown(input.slice(start)), position: 0 },
      };
    if (input[index] === "/") {
      const close = closingSlash(input, index + 1);
      const typed = (end: number) => shown(input.slice(start, end));
      if (close < 0)
        return {
          terms: [],
          issue: { code: "unclosed", term: typed(input.length), position: 0 },
        };
      const end = close + 1;
      if (end < input.length && !isBlank(input[end])) {
        let stop = end;
        while (stop < input.length && !isBlank(input[stop])) stop += 1;
        return { terms: [], issue: { code: "trailing", term: typed(stop), position: 0 } };
      }
      try {
        terms.push({
          negate,
          kind: "regex",
          regex: compileSafeRegex(input.slice(index + 1, close)),
        });
      } catch (error) {
        if (!(error instanceof SafeRegexError)) throw error;
        return {
          terms: [],
          issue: { code: error.code, term: typed(end), position: error.position },
        };
      }
      index = end;
      continue;
    }
    let stop = index;
    while (stop < input.length && !isBlank(input[stop])) stop += 1;
    terms.push({ negate, kind: "text", needle: input.slice(index, stop).toLowerCase() });
    index = stop;
  }
  return { terms, issue: null };
}

/** True when the name satisfies every term. Throws `BudgetExceeded` if the budget runs out. */
export function nameMatches(filter: ListFilter, name: string | null, budget: Budget): boolean {
  const text = name ?? "";
  for (const term of filter.terms) {
    const found =
      term.kind === "text"
        ? text.toLowerCase().includes(term.needle)
        : term.regex.test(text, budget);
    if (found === term.negate) return false;
  }
  return true;
}

/**
 * Applies the filter to names. When the filter is invalid, or the expressions would cost more than
 * the budget, nothing is filtered out and the issue says why.
 */
export function applyNameFilter<Row extends { name: string | null }>(
  rows: Row[],
  filter: ListFilter,
): { rows: Row[]; issue: FilterIssue | null } {
  if (filter.issue) return { rows, issue: filter.issue };
  if (filter.terms.length === 0) return { rows, issue: null };
  const budget: Budget = { remaining: FILTER_BUDGET };
  try {
    return { rows: rows.filter((row) => nameMatches(filter, row.name, budget)), issue: null };
  } catch (error) {
    if (!(error instanceof BudgetExceeded)) throw error;
    return { rows, issue: { code: "budget", term: "", position: 0 } };
  }
}
