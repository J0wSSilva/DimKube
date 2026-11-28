import { catalogOf, type Language } from "./i18n.ts";

/**
 * The backend writes its messages in Portuguese, as fixed sentences with a few values filled in.
 * Each sentence has a catalog entry `be.<module>.<name>` whose Portuguese text is that
 * sentence with `{name}` slots; the screen finds the entry by matching the received text against
 * those templates and shows the English one. Nothing from the server is ever a template: the
 * values that fill the slots are shown as received, only the fixed words around them change.
 */

type Template = {
  key: string;
  /** The literal parts around the slots: one more than the slots. */
  parts: string[];
  /** The slot names, in order. */
  names: string[];
  /** How many characters are fixed text: the most specific template wins. */
  fixed: number;
};

type Pair = { pt: Template; en: string };

const SLOT = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;

/** No sentence the backend sends is longer than this; anything longer is not looked up. */
export const MAX_BACKEND_TEXT = 4096;
const MAX_DEPTH = 4;

function parse(key: string, template: string): Template {
  const parts: string[] = [];
  const names: string[] = [];
  let last = 0;
  for (const match of template.matchAll(SLOT)) {
    parts.push(template.slice(last, match.index));
    names.push(match[1]);
    last = match.index + match[0].length;
  }
  parts.push(template.slice(last));
  return { key, parts, names, fixed: parts.reduce((total, part) => total + part.length, 0) };
}

/**
 * Matches `text` against a template, one slot at a time and taking the shortest value that lets the
 * rest fit. Linear in the text, with no backtracking: the text is never a pattern.
 */
export function matchTemplate(template: Template, text: string): string[] | null {
  const { parts } = template;
  const first = parts[0];
  if (!text.startsWith(first)) return null;
  if (parts.length === 1) return text === first ? [] : null;
  const last = parts[parts.length - 1];
  const end = text.length - last.length;
  if (end < first.length || !text.endsWith(last)) return null;
  const values: string[] = [];
  let position = first.length;
  for (let index = 1; index < parts.length - 1; index++) {
    const found = text.indexOf(parts[index], position);
    if (found < 0 || found + parts[index].length > end) return null;
    values.push(text.slice(position, found));
    position = found + parts[index].length;
  }
  if (end < position) return null;
  values.push(text.slice(position, end));
  return values;
}

let table: Pair[] | undefined;

/** Every backend sentence with its English form, the most specific (most fixed text) first. */
function pairsOf(): Pair[] {
  if (table === undefined) {
    const pt = catalogOf("pt-BR");
    const en = catalogOf("en");
    const built: Pair[] = [];
    for (const key of Object.keys(pt)) {
      if (!/^(be|fe)\./.test(key)) continue;
      const source = pt[key as keyof typeof pt];
      const target = en[key as keyof typeof en];
      if (typeof source !== "string" || typeof target !== "string") continue;
      built.push({ pt: parse(key, source), en: target });
    }
    built.sort((a, b) => b.pt.fixed - a.pt.fixed || a.pt.key.localeCompare(b.pt.key));
    table = built;
  }
  return table;
}

function lookup(text: string): { pair: Pair; values: string[] } | null {
  for (const pair of pairsOf()) {
    const values = matchTemplate(pair.pt, text);
    if (values !== null) return { pair, values };
  }
  return null;
}

/** The catalog entry a received text is, and the values that fill its slots; `null` when none. */
export function findBackendMessage(text: string): { key: string; values: string[] } | null {
  if (text.length > MAX_BACKEND_TEXT) return null;
  const found = lookup(text);
  return found === null ? null : { key: found.pair.pt.key, values: found.values };
}

/** Text of the form "Sentence one. Sentence two." where every sentence is a message by itself. */
function sentences(text: string): string[] {
  return text.split(/(?<=[.;!?]) +/).filter((piece) => piece.length > 0);
}

const CACHE = new Map<string, string>();

/** What a backend list is joined with, and the words that give a Portuguese leftover away. */
const LEVELS = [/(; )/, /(\(|\))/, /(, )/, /(: )/];

const PORTUGUESE =
  /[áàâãéêíóôõúçÁÉÍÓÚÇ]|\b(não|nenhum|nenhuma|para|com|sem|uma|dos|das|nos|nas|pelo|pela|este|esta|foi|são|está|deve|pode|erro|ainda|aguardando)\b/i;

function joinedParts(core: string, level: RegExp, depth: number): string | null {
  const parts = core.split(level);
  if (parts.length < 2) return null;
  let changed = false;
  let leftover = false;
  const done = parts.map((part, index) => {
    // The odd positions are the separators the split kept.
    if (index % 2 === 1 || part.trim() === "") return part;
    const shown = render(part, depth + 1);
    if (shown !== null) {
      changed = true;
      return shown;
    }
    if (PORTUGUESE.test(part)) leftover = true;
    return part;
  });
  return changed && !leftover ? done.join("") : null;
}

function render(text: string, depth: number): string | null {
  const core = text.trim();
  if (core === "" || depth > MAX_DEPTH) return null;
  const lead = text.slice(0, text.length - text.trimStart().length);
  const tail = text.slice(text.trimEnd().length);
  const found = lookup(core);
  if (found !== null) {
    const byName = new Map<string, string>();
    found.pair.pt.names.forEach((name, index) => {
      const value = found.values[index];
      byName.set(name, render(value, depth + 1) ?? value);
    });
    const shown = found.pair.en.replace(SLOT, (whole, name: string) => byName.get(name) ?? whole);
    return lead + shown + tail;
  }
  const pieces = sentences(core);
  if (pieces.length > 1) {
    const done = pieces.map((piece) => render(piece, depth + 1));
    if (done.every((piece) => piece !== null)) return lead + done.join(" ") + tail;
  }
  // A list the backend built by joining known words ("v1 (não servida, armazenada)", "Pods: todos
  // no namespace; Regras Ingress: 0", "Agenda: */5 * * * *"): each part that is a known sentence is
  // translated, the widest joins first ("; ", parentheses, ", ") and "label: value" last. It counts
  // only when no part left over reads as Portuguese, so a text is never half translated.
  for (const level of LEVELS) {
    const joined = joinedParts(core, level, depth);
    if (joined !== null) return lead + joined + tail;
  }
  return null;
}

/**
 * A backend text in the language of the screen. Portuguese is what the backend writes, so it is
 * shown as received; in English a text that is one of the known sentences (or a few of them in a
 * row) is replaced by its English form, and anything else is shown as received.
 */
export function translateBackend(text: string, language: Language): string {
  if (language === "pt-BR" || text.length === 0 || text.length > MAX_BACKEND_TEXT) return text;
  const cached = CACHE.get(text);
  if (cached !== undefined) return cached;
  const shown = render(text, 0) ?? text;
  if (CACHE.size > 2000) CACHE.clear();
  CACHE.set(text, shown);
  return shown;
}

/** Whether a text is entirely made of known sentences (what the drift test and the audit ask). */
export function isKnownBackendText(text: string): boolean {
  return render(text, 0) !== null;
}
