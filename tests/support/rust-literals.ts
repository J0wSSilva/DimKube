// Reads the string literals of the production Rust code, so a test can hold the message catalog to
// what the backend really says. A small lexer, not a parser: comments, char literals,
// raw strings and escapes are handled; macros are not expanded.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type RustLiteral = { file: string; line: number; text: string };

const LITERAL_START = /^b?r(#*)"/;
const CHAR_LITERAL = /^'(?:\\.[^']*|[^\\'])'/;

/** The source without its `#[cfg(test)] mod … { … }` blocks (the lines are kept). */
export function withoutTestModules(source: string): string {
  let out = "";
  let from = 0;
  const start = /#\[cfg\(test\)\]\s*(?:pub\s+)?mod\s+\w+\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = start.exec(source)) !== null) {
    out += source.slice(from, match.index);
    let depth = 1;
    let at = start.lastIndex;
    while (at < source.length && depth > 0) {
      const c = source[at];
      if (c === "/" && source[at + 1] === "/") {
        while (at < source.length && source[at] !== "\n") at++;
        continue;
      }
      if (c === "/" && source[at + 1] === "*") {
        at = source.indexOf("*/", at + 2) + 2;
        continue;
      }
      const raw = LITERAL_START.exec(source.slice(at, at + 12));
      if (c === "r" && raw !== null) {
        const end = source.indexOf('"' + raw[1], at + raw[0].length);
        at = end + 1 + raw[1].length;
        continue;
      }
      if (c === '"') {
        at++;
        while (at < source.length && source[at] !== '"') {
          if (source[at] === "\\") at++;
          at++;
        }
        at++;
        continue;
      }
      if (c === "'") {
        const ch = CHAR_LITERAL.exec(source.slice(at, at + 12));
        if (ch !== null) {
          at += ch[0].length;
          continue;
        }
      }
      if (c === "{") depth++;
      if (c === "}") depth--;
      at++;
    }
    out += "\n".repeat((source.slice(match.index, at).match(/\n/g) ?? []).length);
    from = at;
    start.lastIndex = at;
  }
  return out + source.slice(from);
}

function unescape(raw: string): string {
  return raw
    .replace(/\\\r?\n\s*/g, "")
    .replace(/\\(u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|.)/g, (_whole, e: string) => {
      if (e[0] === "u") return String.fromCodePoint(parseInt(e.slice(2, -1), 16));
      if (e[0] === "x") return String.fromCharCode(parseInt(e.slice(1), 16));
      const named: Record<string, string> = {
        n: "\n",
        t: "\t",
        r: "\r",
        "\\": "\\",
        '"': '"',
        "'": "'",
        "0": "\0",
      };
      return named[e] ?? e;
    });
}

/** Every non-raw string literal outside comments, with its line. */
export function stringLiterals(source: string, file = ""): RustLiteral[] {
  const out: RustLiteral[] = [];
  let at = 0;
  let line = 1;
  const moveTo = (to: number) => {
    line += (source.slice(at, to).match(/\n/g) ?? []).length;
    at = to;
  };
  while (at < source.length) {
    const c = source[at];
    if (c === "/" && source[at + 1] === "/") {
      const end = source.indexOf("\n", at);
      moveTo(end < 0 ? source.length : end);
      continue;
    }
    if (c === "/" && source[at + 1] === "*") {
      moveTo(source.indexOf("*/", at + 2) + 2);
      continue;
    }
    const raw = LITERAL_START.exec(source.slice(at, at + 12));
    if ((c === "r" || c === "b") && raw !== null && !/\w/.test(source[at - 1] ?? " ")) {
      const end = source.indexOf('"' + raw[1], at + raw[0].length);
      moveTo(end + 1 + raw[1].length);
      continue;
    }
    if (c === '"') {
      const startLine = line;
      let end = at + 1;
      while (end < source.length && source[end] !== '"') {
        if (source[end] === "\\") end++;
        end++;
      }
      out.push({ file, line: startLine, text: unescape(source.slice(at + 1, end)) });
      moveTo(end + 1);
      continue;
    }
    if (c === "'") {
      const ch = CHAR_LITERAL.exec(source.slice(at, at + 12));
      if (ch !== null) {
        moveTo(at + ch[0].length);
        continue;
      }
    }
    if (c === "\n") line++;
    at++;
  }
  return out;
}

/** The string literals of every production `.rs` file (the socket test file is all tests). */
export function productionLiterals(dir = "src-tauri/src"): RustLiteral[] {
  const out: RustLiteral[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".rs") || name === "transport_tests.rs") continue;
    const source = withoutTestModules(readFileSync(join(dir, name), "utf8"));
    out.push(...stringLiterals(source, name));
  }
  return out;
}

const PORTUGUESE =
  /[áàâãéêíóôõúçÁÉÍÓÚÇ]|\b(não|nenhum|nenhuma|para|com|sem|erro|inválid\w*|ainda|use|confira|tente|foi|ser|uma|um|deve|pode|aguard\w*|obrigat\w*|do|da|de|ao|na|no|os|as|ou|já|mais|só)\b/i;

/** A literal that reads as a Portuguese sentence a person could see (a heuristic, on purpose wide). */
export function looksLikeMessage(text: string): boolean {
  return text.length > 6 && /\s/.test(text) && PORTUGUESE.test(text);
}

/** A Rust format string as a comparison form: every `{…}` slot becomes `{}`. */
export function shape(text: string): string {
  return text.replace(/\{[^{}]*\}/g, "{}").trim();
}
