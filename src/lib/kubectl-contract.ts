import type {
  KubectlInfo,
  KubectlLine,
  KubectlPreview,
  KubectlRunPoll,
  KubectlRunStarted,
  KubectlRunState,
  KubectlStoreView,
} from "../types";

/** The backend refuses more than this many arguments or characters in one; so does the form. */
export const MAX_ARGS = 64;
export const MAX_ARG_CHARS = 4096;

export type SplitResult = { args: string[]; notices: string[] } | { error: string };

/** Characters that mean something to a shell and nothing to this console. */
const SHELL_SYMBOLS = /[|<>&;]/;

/**
 * Splits the typed line into the words kubectl will receive. Whitespace separates words; single or
 * double quotes keep spaces inside one word and are removed. There are no escapes and nothing is
 * expanded: `$VAR`, `*`, `~`, pipes and redirections stay literal text. Words with such symbols
 * outside quotes are reported in `notices`, since a user may expect a shell to act on them.
 */
export function splitArguments(line: string): SplitResult {
  const args: string[] = [];
  const symbols = new Set<string>();
  let word = "";
  let started = false;
  let quote: string | null = null;
  let symbolic = false;
  const finish = () => {
    if (started) {
      args.push(word);
      if (symbolic) symbols.add(word);
    }
    word = "";
    started = false;
    symbolic = false;
  };
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = null;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      finish();
    } else {
      word += char;
      started = true;
      if (SHELL_SYMBOLS.test(char)) symbolic = true;
    }
  }
  if (quote) return { error: "Aspas não fechadas no comando." };
  finish();
  if (args.length > MAX_ARGS)
    return { error: `O comando excede o limite de ${MAX_ARGS} argumentos.` };
  if (args.some((arg) => arg.length > MAX_ARG_CHARS)) {
    return { error: `Um argumento excede o limite de ${MAX_ARG_CHARS} caracteres.` };
  }
  const notices = [...symbols].map(
    (symbol) =>
      `“${symbol.slice(0, 40)}” não é interpretado como shell neste console: será enviado ao kubectl como texto. Para pipes e redirecionamentos use o terminal local.`,
  );
  return { args, notices };
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;

const invalid = () => Error("Resposta do console kubectl incompatível com o pedido.");

function origin(value: unknown): value is "configured" | "path" {
  return value === "configured" || value === "path";
}

export function parseKubectlInfo(value: unknown): KubectlInfo {
  if (!object(value) || !text(value.path, 1100) || !origin(value.origin)) throw invalid();
  const version = value.version;
  if (
    !object(version) ||
    !text(version.gitVersion, 64) ||
    !/^v\d+\.\d+\.\d+/.test(version.gitVersion) ||
    !text(version.major, 8) ||
    !text(version.minor, 8) ||
    !text(version.platform, 40) ||
    typeof version.tested !== "boolean"
  ) {
    throw invalid();
  }
  return {
    path: value.path,
    origin: value.origin,
    version: {
      gitVersion: version.gitVersion,
      major: version.major,
      minor: version.minor,
      platform: version.platform,
      tested: version.tested,
    },
  };
}

/**
 * The preview must be for what was asked: the same connection and namespace, the user's words
 * untouched after exactly one `--kubeconfig`, one `--context` and one `--namespace` set by the
 * backend. Anything else is not displayed.
 */
export function parsePreview(
  value: unknown,
  request: { connectionId: string; namespace: string; args: string[] },
): KubectlPreview {
  if (
    !object(value) ||
    !text(value.path, 1100) ||
    !origin(value.origin) ||
    value.connectionId !== request.connectionId ||
    value.namespace !== request.namespace ||
    !text(value.context, 1000) ||
    !text(value.display, 20_000) ||
    !Array.isArray(value.argv)
  ) {
    throw invalid();
  }
  const argv = value.argv;
  if (
    argv.length !== request.args.length + 3 ||
    !argv.every((word) => typeof word === "string") ||
    !(argv[0] as string).startsWith("--kubeconfig=") ||
    argv[1] !== `--context=${value.context}` ||
    argv[2] !== `--namespace=${request.namespace}` ||
    request.args.some((word, index) => argv[index + 3] !== word)
  ) {
    throw invalid();
  }
  return {
    path: value.path,
    origin: value.origin,
    connectionId: value.connectionId,
    context: value.context,
    namespace: value.namespace,
    argv: argv as string[],
    display: value.display,
  };
}

/** Lines the console keeps on screen; the backend keeps up to `MAX_RUN_LINES`. */
export const MAX_SCREEN_LINES = 5000;
/** Most lines the backend keeps for a run, and so the most one answer can carry. */
const MAX_RUN_LINES = 10_000;
/** The backend cuts lines at 16 KiB. */
const MAX_LINE_CHARS = 16 * 1024;
const MAX_MESSAGE_CHARS = 300;
const STATES: readonly string[] = ["running", "exited", "failed", "cancelled", "stopped"];

const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** A started run is for the command that was asked, with the backend's own preview of it. */
export function parseRunStarted(
  value: unknown,
  request: { connectionId: string; namespace: string; args: string[] },
): KubectlRunStarted {
  if (!object(value) || typeof value.id !== "string" || !/^kubectl-[0-9]{1,15}$/.test(value.id)) {
    throw invalid();
  }
  if (typeof value.recorded !== "boolean") throw invalid();
  return {
    id: value.id,
    preview: parsePreview(value.preview, request),
    recorded: value.recorded,
  };
}

function runLine(value: unknown): value is KubectlLine {
  return (
    object(value) &&
    (value.stream === "stdout" || value.stream === "stderr") &&
    typeof value.text === "string" &&
    value.text.length <= MAX_LINE_CHARS
  );
}

/**
 * One answer of a run: output lines in arrival order, the state and, once over, the exit code.
 * The sequence never goes back, an unchanged answer carries no lines, only a running command is
 * open and only a process that exited by itself has an exit code.
 */
export function parseRunPoll(value: unknown, after: number): KubectlRunPoll {
  if (
    !object(value) ||
    !count(value.seq) ||
    (value.seq as number) < after ||
    typeof value.state !== "string" ||
    !STATES.includes(value.state) ||
    !(
      value.exitCode === null ||
      (typeof value.exitCode === "number" && Number.isInteger(value.exitCode))
    ) ||
    (value.exitCode !== null && value.state !== "exited") ||
    typeof value.signaled !== "boolean" ||
    (value.signaled && value.state !== "exited") ||
    !(
      value.message === null ||
      (typeof value.message === "string" && value.message.length <= MAX_MESSAGE_CHARS)
    ) ||
    !count(value.durationMs) ||
    !Array.isArray(value.lines) ||
    value.lines.length > MAX_RUN_LINES ||
    !value.lines.every(runLine) ||
    !count(value.lost) ||
    !count(value.truncated) ||
    typeof value.closed !== "boolean" ||
    value.closed !== ((value.state as KubectlRunState) !== "running") ||
    (value.seq === after && value.lines.length > 0)
  ) {
    throw invalid();
  }
  return value as KubectlRunPoll;
}

// ---- history and favourites -------------------------------------------------------------------

const PARAMETER = /\$\{([^}]*)\}/g;
const PARAMETER_NAME = /^[a-z][a-z0-9_]{0,31}$/;
/** Most history entries and favourites the backend keeps. */
export const MAX_HISTORY = 100;
export const MAX_FAVORITES = 50;

/**
 * The words as a line the console can split back into the same words, or `null` when a word has
 * both kinds of quote (there are no escapes, so it cannot be written as a line).
 */
export function quoteLine(args: string[]): string | null {
  const words: string[] = [];
  for (const word of args) {
    if (word !== "" && !/[\s"']/.test(word)) words.push(word);
    else if (!word.includes('"')) words.push(`"${word}"`);
    else if (!word.includes("'")) words.push(`'${word}'`);
    else return null;
  }
  return words.join(" ");
}

/** `${name}` parameters of the words, in order of first appearance, or `null` if one is malformed. */
export function favoriteParameters(args: string[]): string[] | null {
  const found: string[] = [];
  for (const word of args) {
    // A `${` that does not close or does not name a parameter is malformed, not literal text.
    if ((word.match(/\$\{/g) ?? []).length !== (word.match(PARAMETER) ?? []).length) return null;
    for (const match of word.matchAll(PARAMETER)) {
      if (!PARAMETER_NAME.test(match[1])) return null;
      if (!found.includes(match[1])) found.push(match[1]);
    }
  }
  return found;
}

/**
 * Fills the parameters of a favourite. A value replaces the `${name}` text inside its word and
 * nothing else: it never splits into two words, and the final words are validated by the backend
 * again when they run. Returns `null` if a parameter has no value.
 */
export function expandFavorite(args: string[], values: Record<string, string>): string[] | null {
  const names = favoriteParameters(args);
  if (names === null || names.some((name) => (values[name] ?? "") === "")) return null;
  return args.map((word) => word.replace(PARAMETER, (_, name: string) => values[name]));
}

function entryFields(value: unknown): value is Record<string, unknown> {
  return object(value);
}

const wordList = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length >= 1 &&
  value.length <= MAX_ARGS &&
  value.every((word) => typeof word === "string" && word !== "" && word.length <= MAX_ARG_CHARS);

/** What the console remembers, checked field by field; one bad entry makes the whole answer bad. */
export function parseStore(value: unknown): KubectlStoreView {
  if (
    !object(value) ||
    typeof value.historyEnabled !== "boolean" ||
    !Array.isArray(value.history) ||
    value.history.length > MAX_HISTORY ||
    !Array.isArray(value.favorites) ||
    value.favorites.length > MAX_FAVORITES ||
    !(
      value.warning === null ||
      (typeof value.warning === "string" && value.warning.length <= MAX_MESSAGE_CHARS)
    )
  ) {
    throw invalid();
  }
  const ids = new Set<string>();
  const unique = (id: unknown): id is string => {
    if (typeof id !== "string" || !/^[hf][0-9]{1,15}$/.test(id) || ids.has(id)) return false;
    ids.add(id);
    return true;
  };
  for (const entry of value.history) {
    if (
      !entryFields(entry) ||
      !unique(entry.id) ||
      !String(entry.id).startsWith("h") ||
      !count(entry.at) ||
      !text(entry.context, 1000) ||
      !text(entry.namespace, 63) ||
      !wordList(entry.args)
    ) {
      throw invalid();
    }
  }
  for (const favorite of value.favorites) {
    if (
      !entryFields(favorite) ||
      !unique(favorite.id) ||
      !String(favorite.id).startsWith("f") ||
      !text(favorite.name, 240) ||
      !wordList(favorite.args)
    ) {
      throw invalid();
    }
  }
  return value as KubectlStoreView;
}
