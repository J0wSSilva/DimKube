// Reads the text a TypeScript/TSX file shows or keeps: its string literals, the fixed parts of its
// template literals and, in TSX, the text between tags. Comments and regular expressions are
// skipped. A small lexer, not a parser; enough to hold the sources to the message catalog.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export type SourceText = { file: string; line: number; kind: "string" | "jsx"; text: string };

const REGEX_AFTER = /[(,=:[!&|?{};+\-*%<>~^]$/;
const KEYWORD_BEFORE_REGEX = /\b(return|typeof|case|in|of|delete|void|throw|new|else|do)$/;

/** Splits `source` into its string-like pieces and the code between them (strings blanked out). */
export function sourceTexts(source: string, file: string, jsx: boolean): SourceText[] {
  const out: SourceText[] = [];
  let code = "";
  const lineAt = (index: number) => 1 + (source.slice(0, index).match(/\n/g) ?? []).length;

  function readString(start: number, quote: string): number {
    let i = start + 1;
    let value = "";
    while (i < source.length && source[i] !== quote) {
      if (source[i] === "\\") {
        value += source[i + 1] ?? "";
        i += 2;
        continue;
      }
      value += source[i];
      i++;
    }
    out.push({ file, line: lineAt(start), kind: "string", text: value });
    return i + 1;
  }

  function readTemplate(start: number): number {
    let i = start + 1;
    let value = "";
    const from = start;
    const flush = () => {
      if (value.trim() !== "") out.push({ file, line: lineAt(from), kind: "string", text: value });
      value = "";
    };
    while (i < source.length && source[i] !== "`") {
      if (source[i] === "\\") {
        value += source[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (source[i] === "$" && source[i + 1] === "{") {
        value += "{}";
        // The expression is code: scan it with the same rules until its closing brace.
        let depth = 1;
        let j = i + 2;
        const innerStart = j;
        while (j < source.length && depth > 0) {
          const c = source[j];
          if (c === '"' || c === "'") j = readString(j, c);
          else if (c === "`") j = readTemplate(j);
          else {
            if (c === "{") depth++;
            if (c === "}") depth--;
            j++;
          }
        }
        void innerStart;
        i = j;
        continue;
      }
      value += source[i];
      i++;
    }
    flush();
    return i + 1;
  }

  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      i = readString(i, c);
      code += `${c}${c}`;
      continue;
    }
    if (c === "`") {
      i = readTemplate(i);
      code += "``";
      continue;
    }
    if (c === "/") {
      const before = code.trimEnd();
      if (before === "" || REGEX_AFTER.test(before) || KEYWORD_BEFORE_REGEX.test(before)) {
        // A regular expression literal: skipped.
        let j = i + 1;
        let inClass = false;
        while (j < source.length && (source[j] !== "/" || inClass)) {
          if (source[j] === "\\") j++;
          else if (source[j] === "[") inClass = true;
          else if (source[j] === "]") inClass = false;
          j++;
        }
        i = j + 1;
        while (/[a-z]/.test(source[i] ?? "")) i++;
        code += "/r/";
        continue;
      }
    }
    code += c;
    i++;
  }

  if (jsx) {
    for (const match of code.matchAll(/>([^<>{}]+)(?=[<{])/g)) {
      const text = match[1].replace(/\s+/g, " ").trim();
      if (/[A-Za-zÀ-ú]{2,}/.test(text)) {
        out.push({ file, line: 0, kind: "jsx", text });
      }
    }
  }
  return out;
}

/** Every `.ts`/`.tsx` file under `dir`, except the catalogs. */
export function sourceFiles(dir = "src"): string[] {
  const files: string[] = [];
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name).replace(/\\/g, "/");
      if (statSync(path).isDirectory()) {
        if (!path.endsWith("/messages") && !path.endsWith("/assets")) walk(path);
      } else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) files.push(path);
    }
  };
  walk(dir);
  return files;
}

export function textsOf(file: string): SourceText[] {
  return sourceTexts(readFileSync(file, "utf8"), file, file.endsWith(".tsx"));
}
