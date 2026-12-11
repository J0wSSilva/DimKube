/**
 * The command run directly in a container (`kubectl exec … -- program args`), without a shell. The
 * screen splits the text into words with the rules below and the backend checks the same limits
 * again (`container_exec.rs::direct_argv`); a shared fixture holds both to the same cases.
 *
 * Words are separated by spaces. Single quotes keep everything inside literally; double quotes keep
 * everything too, except `\"` and `\\`, which stand for `"` and `\`. Outside quotes a backslash is a
 * plain character (Windows paths are not mangled). Nothing is ever expanded: `$HOME`, `*`, `;`,
 * `&&`, `|`, `>` and backticks are ordinary text, because no shell reads them.
 */
export const MAX_WORDS = 32;
export const MAX_WORD_BYTES = 1024;
export const MAX_COMMAND_BYTES = 8192;
const MAX_PROGRAM = 255;

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;

/** Control characters, and the ones that reorder or hide text. */
const FORBIDDEN = /[\p{Cc}؜‎‏‪-‮⁦-⁩]/u;

export type ParsedWords = { words: string[] } | { error: string };

/** Splits `text` into words. A quote that is never closed is an error. */
export function splitWords(text: string): ParsedWords {
  const words: string[] = [];
  let current = "";
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote === "'") {
      if (char === "'") quote = null;
      else current += char;
    } else if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\")) {
        current += text[i + 1];
        i += 1;
      } else current += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (char === " ") {
      if (started) words.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (quote !== null) return { error: "Há uma aspa aberta nos argumentos." };
  if (started) words.push(current);
  return { words };
}

/** Why `words` (program first) would be refused, or null. Mirrors the backend. */
export function commandProblem(words: readonly string[]): string | null {
  const program = words[0];
  if (program === undefined) return "Informe o programa a executar no container.";
  if (words.length > MAX_WORDS) {
    return `O comando tem palavras demais (no máximo ${MAX_WORDS}, programa incluído).`;
  }
  const programOk =
    program.length > 0 &&
    program.length <= MAX_PROGRAM &&
    !program.startsWith("-") &&
    /^[A-Za-z0-9/._+-]+$/.test(program) &&
    (!program.includes("/") ||
      (program.startsWith("/") && !program.split("/").some((part) => part === "..")));
  if (!programOk) {
    return "O programa deve ser um nome (como ls) ou um caminho absoluto no container (como /usr/bin/ls), sem espaços; os argumentos vão no outro campo.";
  }
  let total = 0;
  for (const word of words) {
    const size = bytes(word);
    total += size;
    if (size > MAX_WORD_BYTES) return `Uma palavra do comando passa de ${MAX_WORD_BYTES} bytes.`;
    if (FORBIDDEN.test(word)) {
      return "O comando tem caracteres de controle ou de direção de texto.";
    }
  }
  if (total > MAX_COMMAND_BYTES) return `O comando passa de ${MAX_COMMAND_BYTES} bytes.`;
  return null;
}

/** The program and the text of its arguments, as typed, to the words sent to the backend. */
export function commandWords(
  program: string,
  argumentsText: string,
): { words: string[]; error: null } | { words: null; error: string } {
  const typed = program.trim();
  if (typed === "") return { words: null, error: commandProblem([]) ?? "" };
  const parsed = splitWords(argumentsText);
  if ("error" in parsed) return { words: null, error: parsed.error };
  const words = [typed, ...parsed.words];
  const problem = commandProblem(words);
  return problem === null ? { words, error: null } : { words: null, error: problem };
}
