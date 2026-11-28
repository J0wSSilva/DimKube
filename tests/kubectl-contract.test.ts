import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_ARGS,
  MAX_ARG_CHARS,
  expandFavorite,
  favoriteParameters,
  parseKubectlInfo,
  parsePreview,
  parseRunPoll,
  parseRunStarted,
  parseStore,
  quoteLine,
  splitArguments,
} from "../src/lib/kubectl-contract.ts";

const split = (line: string) => splitArguments(line);
const words = (line: string) => {
  const result = split(line);
  assert.ok("args" in result, line);
  return result.args;
};

test("words are split on whitespace and quotes keep spaces inside one word", () => {
  assert.deepEqual(words("get pods"), ["get", "pods"]);
  assert.deepEqual(words("  get   pods \t -o\nwide  "), ["get", "pods", "-o", "wide"]);
  assert.deepEqual(words(`get pods -l "tier in (a,b)"`), ["get", "pods", "-l", "tier in (a,b)"]);
  assert.deepEqual(words(`get pods -l 'a b'`), ["get", "pods", "-l", "a b"]);
  assert.deepEqual(words(`get -f "C:\\My Files\\pod.yaml"`), [
    "get",
    "-f",
    "C:\\My Files\\pod.yaml",
  ]);
  // Quotes join with the text around them, like in the arguments kubectl documents.
  assert.deepEqual(words(`-o=jsonpath="{.items[*]}"`), ["-o=jsonpath={.items[*]}"]);
  assert.deepEqual(words(`a"b c"d`), ["ab cd"]);
  // The other quote is plain text inside a quoted word.
  assert.deepEqual(words(`"it's" 'say "hi"'`), ["it's", 'say "hi"']);
  assert.deepEqual(words(""), []);
  assert.deepEqual(words("   "), []);
  // An empty quoted word is kept, so that the backend can refuse it instead of it vanishing.
  assert.deepEqual(words(`get ""`), ["get", ""]);
  assert.deepEqual(words("ç ã 日本"), ["ç", "ã", "日本"]);
});

test("nothing is expanded or escaped: the text stays as typed", () => {
  assert.deepEqual(words("get pods $HOME ~ * $(id) `id` %PATH% \\n"), [
    "get",
    "pods",
    "$HOME",
    "~",
    "*",
    "$(id)",
    "`id`",
    "%PATH%",
    "\\n",
  ]);
  assert.deepEqual(words(`get "a\\" b`), ["get", "a\\", "b"]);
});

test("unclosed quotes and limits are refused", () => {
  assert.deepEqual(split(`get "pods`), { error: "Aspas não fechadas no comando." });
  assert.deepEqual(split(`get 'pods`), { error: "Aspas não fechadas no comando." });
  assert.ok("args" in split(Array.from({ length: MAX_ARGS }, () => "a").join(" ")));
  const over = split(Array.from({ length: MAX_ARGS + 1 }, () => "a").join(" "));
  assert.ok("error" in over && over.error.includes("64 argumentos"));
  assert.ok("args" in split(`get ${"a".repeat(MAX_ARG_CHARS)}`));
  const long = split(`get ${"a".repeat(MAX_ARG_CHARS + 1)}`);
  assert.ok("error" in long && long.error.includes("4096 caracteres"));
});

test("unquoted shell symbols are reported once and quoted ones are not", () => {
  const piped = split("get pods | grep web > out.txt ; id && ls");
  assert.ok("notices" in piped);
  assert.deepEqual(piped.args.slice(0, 3), ["get", "pods", "|"]);
  assert.equal(piped.notices.length, 4);
  for (const symbol of ["|", ">", ";", "&&"]) {
    assert.ok(
      piped.notices.some((notice) => notice.includes(`“${symbol}”`)),
      symbol,
    );
  }
  assert.ok(piped.notices.every((notice) => notice.includes("não é interpretado como shell")));
  const repeated = split("get pods | | |");
  assert.ok("notices" in repeated && repeated.notices.length === 1);
  const quoted = split(`get pods -l "a|b" '>' ";"`);
  assert.ok("notices" in quoted && quoted.notices.length === 0);
  assert.deepEqual("args" in quoted ? quoted.args.slice(-3) : [], ["a|b", ">", ";"]);
  // A symbol outside the quotes in a word that also has quotes still counts.
  const mixed = split(`get pods a|"b"`);
  assert.ok("notices" in mixed && mixed.notices.length === 1);
  const plain = split("get pods -o name");
  assert.ok("notices" in plain && plain.notices.length === 0);
});

const info = (changes: Record<string, unknown> = {}) => ({
  path: "C:\\Program Files\\kubectl\\kubectl.exe",
  origin: "path",
  version: {
    gitVersion: "v1.37.1",
    major: "1",
    minor: "37",
    platform: "windows/amd64",
    tested: true,
  },
  ...changes,
});
const invalidInfo = { message: "Resposta do console kubectl incompatível com o pedido." };

test("a well-formed binary description is accepted and anything else is refused", () => {
  assert.equal(parseKubectlInfo(info()).version.gitVersion, "v1.37.1");
  assert.equal(parseKubectlInfo(info({ origin: "configured" })).origin, "configured");
  const version = (changes: Record<string, unknown>) => ({ ...info().version, ...changes });
  for (const bad of [
    null,
    undefined,
    [],
    "x",
    {},
    info({ path: "" }),
    info({ path: 3 }),
    info({ path: "a".repeat(1101) }),
    info({ origin: "elsewhere" }),
    info({ origin: undefined }),
    info({ version: null }),
    info({ version: [] }),
    info({ version: version({ gitVersion: "1.37.1" }) }),
    info({ version: version({ gitVersion: "" }) }),
    info({ version: version({ gitVersion: "v" + "1".repeat(70) }) }),
    info({ version: version({ major: "" }) }),
    info({ version: version({ minor: 37 }) }),
    info({ version: version({ platform: "" }) }),
    info({ version: version({ platform: "p".repeat(41) }) }),
    info({ version: version({ tested: "yes" }) }),
    info({ version: version({ tested: undefined }) }),
  ]) {
    assert.throws(() => parseKubectlInfo(bad), invalidInfo, JSON.stringify(bad)?.slice(0, 100));
  }
});

const request = {
  connectionId: "connection-1",
  namespace: "team-a",
  args: ["get", "pods", "-oname"],
};
const preview = (changes: Record<string, unknown> = {}) => ({
  path: "/usr/bin/kubectl",
  origin: "path",
  connectionId: "connection-1",
  context: "dev cluster",
  namespace: "team-a",
  argv: [
    "--kubeconfig=<kubeconfig da conexão>",
    "--context=dev cluster",
    "--namespace=team-a",
    "get",
    "pods",
    "-oname",
  ],
  display: "kubectl ... get pods -oname",
  ...changes,
});

test("a preview is shown only for the connection, namespace and words that were asked", () => {
  assert.equal(parsePreview(preview(), request).argv.length, 6);
  assert.equal(parsePreview(preview(), request).context, "dev cluster");
  const argv = preview().argv;
  for (const bad of [
    null,
    [],
    "x",
    {},
    preview({ connectionId: "connection-2" }),
    preview({ namespace: "kube-system" }),
    preview({ path: "" }),
    preview({ origin: "x" }),
    preview({ context: "" }),
    preview({ display: "" }),
    preview({ argv: "x" }),
    // The words were changed, dropped or added.
    preview({ argv: argv.slice(0, 5) }),
    preview({ argv: [...argv, "--namespace=other"] }),
    preview({ argv: [...argv.slice(0, 5), "-ojson"] }),
    preview({ argv: [argv[0], argv[1], argv[2], "delete", "pods", "-oname"] }),
    // The target flags are not the ones the backend must set.
    preview({ argv: ["--kubeconfig-x=1", ...argv.slice(1)] }),
    preview({ argv: [argv[0], "--context=prod", ...argv.slice(2)] }),
    preview({ argv: [argv[0], argv[1], "--namespace=other", ...argv.slice(3)] }),
    preview({ argv: [argv[1], argv[0], ...argv.slice(2)] }),
    preview({ argv: [...argv.slice(0, 5), 3] }),
  ]) {
    assert.throws(
      () => parsePreview(bad, request),
      invalidInfo,
      JSON.stringify(bad)?.slice(0, 100),
    );
  }
});

test("a started run carries an id of the console and the preview of what was asked", () => {
  const started = parseRunStarted(
    { id: "kubectl-7", preview: preview(), recorded: false },
    request,
  );
  assert.equal(started.id, "kubectl-7");
  assert.equal(started.preview.namespace, "team-a");
  for (const bad of [
    null,
    "x",
    {},
    { id: "kubectl-7" },
    { preview: preview() },
    { id: "logs-7", preview: preview() },
    { id: "kubectl-", preview: preview() },
    { id: "kubectl-7; rm", preview: preview() },
    { id: 7, preview: preview() },
    // A run of another connection, namespace or words is not the one that was asked.
    { id: "kubectl-7", preview: preview({ connectionId: "connection-2" }) },
    { id: "kubectl-7", preview: preview({ namespace: "kube-system" }) },
    { id: "kubectl-7", preview: preview({ argv: preview().argv.slice(0, 5) }) },
  ]) {
    assert.throws(
      () => parseRunStarted(bad, request),
      invalidInfo,
      JSON.stringify(bad)?.slice(0, 80),
    );
  }
});

const poll = (changes: Record<string, unknown> = {}) => ({
  seq: 3,
  state: "running",
  exitCode: null,
  signaled: false,
  message: null,
  durationMs: 120,
  lines: [{ stream: "stdout", text: "NAME READY" }],
  lost: 0,
  truncated: 0,
  closed: false,
  ...changes,
});

test("an answer of a run is accepted only if it is consistent with the state it reports", () => {
  assert.equal(parseRunPoll(poll(), 2).lines[0].text, "NAME READY");
  // Unchanged answers carry no lines; a stream can be stdout or stderr; the line can be empty.
  assert.equal(parseRunPoll(poll({ seq: 2, lines: [] }), 2).lines.length, 0);
  assert.equal(parseRunPoll(poll({ lines: [{ stream: "stderr", text: "" }] }), 0).lines.length, 1);
  // The same sequence as the reader's cannot bring new lines.
  assert.throws(() => parseRunPoll(poll(), 3), invalidInfo);
  for (const closing of [
    { state: "exited", exitCode: 0, closed: true },
    { state: "exited", exitCode: 7, closed: true },
    { state: "exited", exitCode: null, signaled: true, closed: true },
    { state: "exited", exitCode: -1, closed: true },
    { state: "failed", message: "Falha.", closed: true },
    { state: "cancelled", message: "Execução cancelada.", closed: true },
    { state: "stopped", message: "Encerrada.", closed: true },
  ]) {
    assert.equal(parseRunPoll(poll(closing), 0).closed, true, JSON.stringify(closing));
  }
  for (const bad of [
    null,
    [],
    "x",
    {},
    poll({ seq: 1 }), // the sequence went back
    poll({ seq: -1 }),
    poll({ seq: 1.5 }),
    poll({ state: "zombie" }),
    poll({ state: 3 }),
    poll({ closed: "no" }),
    // Only a running command is open, and a closed one is not running.
    poll({ state: "running", closed: true }),
    poll({ state: "exited", exitCode: 0, closed: false }),
    // Exit code only for a process that exited by itself.
    poll({ state: "running", exitCode: 0 }),
    poll({ state: "cancelled", exitCode: 0, closed: true }),
    poll({ state: "exited", exitCode: 1.5, closed: true }),
    poll({ state: "exited", exitCode: "0", closed: true }),
    poll({ signaled: true }),
    poll({ signaled: "yes" }),
    poll({ message: 5 }),
    poll({ message: "x".repeat(301) }),
    poll({ durationMs: -1 }),
    poll({ durationMs: "1" }),
    poll({ lost: -1 }),
    poll({ truncated: 0.5 }),
    poll({ lines: "x" }),
    poll({ lines: [null] }),
    poll({ lines: [{ stream: "stdin", text: "x" }] }),
    poll({ lines: [{ stream: "stdout", text: 3 }] }),
    poll({ lines: [{ stream: "stdout", text: "x".repeat(16 * 1024 + 1) }] }),
    poll({ lines: Array.from({ length: 10_001 }, () => ({ stream: "stdout", text: "x" })) }),
  ]) {
    assert.throws(() => parseRunPoll(bad, 2), invalidInfo, JSON.stringify(bad)?.slice(0, 80));
  }
});

test("a started run must say whether it was recorded", () => {
  const good = { id: "kubectl-1", preview: preview(), recorded: true };
  assert.equal(parseRunStarted(good, request).recorded, true);
  assert.equal(parseRunStarted({ ...good, recorded: false }, request).recorded, false);
  for (const recorded of [undefined, null, "yes", 1]) {
    assert.throws(() => parseRunStarted({ ...good, recorded }, request), invalidInfo);
  }
});

test("words become a line that splits back into the same words, or they are refused", () => {
  for (const args of [
    ["get", "pods"],
    ["get", "pods", "-l", "tier in (a,b)"],
    ["get", "pods", "-o", 'jsonpath={.items[?(@.name=="a")]}'],
    ["logs", "it's here"],
    ["get", ""],
    ["get", "a\tb", "ç ã"],
    ["get", "pods", "$(id)", "a|b", ">x"],
  ]) {
    const line = quoteLine(args);
    assert.notEqual(line, null, JSON.stringify(args));
    const back = splitArguments(line as string);
    assert.ok("args" in back);
    assert.deepEqual(back.args, args);
  }
  // Both kinds of quote in one word cannot be written without escapes.
  assert.equal(quoteLine(["get", `a"b'c`]), null);
  assert.equal(quoteLine([]), "");
});

test("favourite parameters are found in order and a malformed one is refused", () => {
  assert.deepEqual(favoriteParameters(["get", "pods"]), []);
  assert.deepEqual(favoriteParameters(["logs", "${pod}", "-c", "${c1}", "x${pod}y", "${c1}"]), [
    "pod",
    "c1",
  ]);
  // Braces of jsonpath and go templates are not parameters.
  assert.deepEqual(favoriteParameters(["-o", "jsonpath={.items[*]}", "go-template={{.a}}"]), []);
  for (const bad of ["${}", "${Pod}", "${1a}", "${a-b}", "${a", "${", `\${${"a".repeat(33)}}`]) {
    assert.equal(favoriteParameters(["get", bad]), null, bad);
  }
});

test("a value fills its place inside one word and never makes another word", () => {
  const args = ["logs", "${pod}", "--tail=${lines}", "-l", "app=${pod}"];
  assert.deepEqual(expandFavorite(args, { pod: "web-1", lines: "50" }), [
    "logs",
    "web-1",
    "--tail=50",
    "-l",
    "app=web-1",
  ]);
  // Spaces, quotes, pipes and a `${other}` inside a value stay text of that same word.
  assert.deepEqual(expandFavorite(["get", "${x}"], { x: "a b | c ${y} 'd'" }), [
    "get",
    "a b | c ${y} 'd'",
  ]);
  assert.deepEqual(expandFavorite(["get", "pods"], {}), ["get", "pods"]);
  // A missing or empty value, or a malformed parameter, gives nothing to run.
  assert.equal(expandFavorite(args, { pod: "web-1" }), null);
  assert.equal(expandFavorite(args, { pod: "", lines: "5" }), null);
  assert.equal(expandFavorite(["get", "${Bad}"], { Bad: "x" }), null);
  // The final words are still refused by the backend when they are not allowed (a flag by value).
  assert.deepEqual(expandFavorite(["get", "pods", "${f}"], { f: "--token=abc" }), [
    "get",
    "pods",
    "--token=abc",
  ]);
});

const storeView = (changes: Record<string, unknown> = {}) => ({
  historyEnabled: true,
  history: [
    { id: "h2", at: 1_800_000_100, context: "dev", namespace: "team-a", args: ["get", "pods"] },
    { id: "h1", at: 1_800_000_000, context: "dev", namespace: "team-a", args: ["get", "nodes"] },
  ],
  favorites: [{ id: "f3", name: "Logs", args: ["logs", "${pod}"] }],
  warning: null,
  ...changes,
});

test("what the console remembers is checked entry by entry", () => {
  assert.equal(parseStore(storeView()).history.length, 2);
  assert.equal(
    parseStore(storeView({ history: [], favorites: [], warning: "Falhou." })).warning,
    "Falhou.",
  );
  const entry = storeView().history[0];
  const favorite = storeView().favorites[0];
  for (const bad of [
    null,
    [],
    "x",
    {},
    storeView({ historyEnabled: "yes" }),
    storeView({ history: "x" }),
    storeView({ favorites: null }),
    storeView({ warning: 5 }),
    storeView({ warning: "x".repeat(301) }),
    storeView({ history: Array.from({ length: 101 }, (_, n) => ({ ...entry, id: `h${n}` })) }),
    storeView({ favorites: Array.from({ length: 51 }, (_, n) => ({ ...favorite, id: `f${n}` })) }),
    storeView({ history: [{ ...entry, id: "x1" }] }),
    storeView({ history: [{ ...entry, id: "f1" }] }),
    storeView({ history: [entry, entry] }),
    storeView({ history: [{ ...entry, at: -1 }] }),
    storeView({ history: [{ ...entry, at: "now" }] }),
    storeView({ history: [{ ...entry, context: "" }] }),
    storeView({ history: [{ ...entry, namespace: "n".repeat(64) }] }),
    storeView({ history: [{ ...entry, args: [] }] }),
    storeView({ history: [{ ...entry, args: ["get", ""] }] }),
    storeView({ history: [{ ...entry, args: ["get", 3] }] }),
    storeView({ history: [{ ...entry, args: Array.from({ length: 65 }, () => "a") }] }),
    storeView({ history: [{ ...entry, args: ["a".repeat(4097)] }] }),
    storeView({ history: [null] }),
    storeView({ favorites: [{ ...favorite, id: "h9" }] }),
    storeView({ favorites: [{ ...favorite, name: "" }] }),
    storeView({ favorites: [{ ...favorite, args: [] }] }),
    storeView({ favorites: [favorite, favorite] }),
    storeView({ favorites: [null] }),
  ]) {
    assert.throws(() => parseStore(bad), invalidInfo, JSON.stringify(bad)?.slice(0, 80));
  }
});
