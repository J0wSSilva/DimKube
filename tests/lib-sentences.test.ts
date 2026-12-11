// Run with: node --test "tests/*.test.ts"
// The fixed sentences that the code in src/lib builds (and the screen then shows
// through `tb`) must all be in the catalog, in English too. Each test runs the real function over
// its inputs and asks that every sentence it returns reads in English with no Portuguese left.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isKnownBackendText, translateBackend } from "../src/lib/backend-messages.ts";
import {
  dependencySummary,
  diagnoseDependency,
  WANTED_DEPENDENCIES,
} from "../src/lib/dependencies.ts";
import { MAX_ARG_CHARS, MAX_ARGS, splitArguments } from "../src/lib/kubectl-contract.ts";
import { LOG_LABELS } from "../src/lib/logs-contract.ts";
import { WATCH_LABELS } from "../src/lib/watch-contract.ts";
import { commandProblem, commandWords, splitWords } from "../src/lib/exec-command.ts";
import type { DependencyInfo } from "../src/types.ts";

/** Words that only Portuguese text has; none may survive in the English reading of a sentence. */
export const PORTUGUESE =
  /\b(não|nenhum|nenhuma|você|para|com|uma|foi|está|estão|são|pode|deve|ainda|erro|programa|contexto|contextos|carregado|carregados|falhou|inválid\w*|obrigat\w*)\b|[ãõçáéíóú]/i;

export function readsInEnglish(sentence: string): string {
  const english = translateBackend(sentence, "en");
  assert.ok(isKnownBackendText(sentence), `not a known sentence: ${sentence}`);
  assert.doesNotMatch(english, PORTUGUESE, `Portuguese left in: ${english}`);
  assert.notEqual(english, sentence);
  return english;
}

test("every sentence of the external programs list reads in English", () => {
  const connection = (name: string, program: string) => ({
    name,
    authentication: { method: "exec" as const, program, status: "ready" as const },
  });
  const statuses: DependencyInfo["status"][] = ["found", "script", "missing"];
  const seen: string[] = [];
  for (const wanted of WANTED_DEPENDENCIES) {
    for (const status of statuses) {
      for (const using of [
        [],
        [connection("a", wanted.id)],
        [connection("a", wanted.id), connection("b", wanted.id)],
      ]) {
        const item: DependencyInfo = {
          id: wanted.id,
          label: wanted.label,
          role: wanted.role,
          status,
          path: status === "missing" ? null : `/usr/bin/${wanted.id}`,
        };
        const diagnosis = diagnoseDependency(item, using as never);
        seen.push(readsInEnglish(diagnosis.text));
      }
    }
  }
  assert.ok(new Set(seen).size > 10, "the sentences are varied");
  const level = (errors: number, warns: number) =>
    dependencySummary([
      ...Array.from({ length: errors }, () => ({
        level: "error" as const,
        text: "",
        contexts: [],
      })),
      ...Array.from({ length: warns }, () => ({ level: "warn" as const, text: "", contexts: [] })),
    ]).text;
  for (const [errors, warns] of [
    [0, 0],
    [1, 0],
    [3, 0],
    [0, 1],
    [0, 4],
  ]) {
    readsInEnglish(level(errors, warns));
  }
  assert.equal(
    translateBackend(level(2, 0), "en"),
    "2 programs that loaded contexts need are missing.",
  );
  assert.equal(translateBackend(level(0, 1), "en"), "1 program needs attention.");
});

test("every sentence of the direct command reads in English", () => {
  const long = Array.from({ length: 40 }, (_, index) => `w${index}`).join(" ");
  const problems = [
    commandProblem([]),
    commandProblem(["ls -la"]),
    commandProblem(["ls", "a\u0007b"]),
    commandProblem(["ls", "x".repeat(1100)]),
    commandProblem(["ls", ...long.split(" ")]),
    splitWords("echo 'open").hasOwnProperty("error")
      ? (splitWords("echo 'open") as { error: string }).error
      : null,
    commandWords("", "").error,
    commandWords("ls", "'open").error,
  ];
  for (const problem of problems) {
    assert.ok(problem, "a sentence");
    readsInEnglish(problem);
  }
});

test("the labels of the watch phases and of the log states read in English", () => {
  for (const label of Object.values(WATCH_LABELS)) readsInEnglish(label);
  for (const label of Object.values(LOG_LABELS)) readsInEnglish(label);
  assert.equal(translateBackend(LOG_LABELS.streaming, "en"), "Streaming");
  assert.equal(translateBackend(WATCH_LABELS.live, "en"), "Live");
});

test("every error and notice of the kubectl console line reads in English", () => {
  const split = (line: string) => splitArguments(line);
  const errors = [
    split("get 'pods"),
    split(Array.from({ length: MAX_ARGS + 1 }, () => "a").join(" ")),
    split("get " + "x".repeat(MAX_ARG_CHARS + 1)),
  ].map((result) => ("error" in result ? result.error : ""));
  for (const error of errors) readsInEnglish(error);
  const noticed = split("get pods | grep web ; ls > out");
  assert.ok("notices" in noticed && noticed.notices.length >= 2);
  for (const notice of "notices" in noticed ? noticed.notices : []) readsInEnglish(notice);
  assert.equal(translateBackend(errors[0], "en"), "Unclosed quotes in the command.");
});

test("the batch confirmation phrase is typed in the language of the screen", async () => {
  const { batchPhrase } = await import("../src/lib/batch-contract.ts");
  assert.equal(batchPhrase(3), "excluir 3");
  assert.equal(batchPhrase(3, "pt-BR"), "excluir 3");
  assert.equal(batchPhrase(3, "en"), "delete 3");
});

test("the table column labels read in English", async () => {
  const { tableColumns } = await import("../src/lib/columns.ts");
  const kinds = [
    "pods",
    "deployments",
    "statefulsets",
    "daemonsets",
    "jobs",
    "cronjobs",
    "nodes",
    "endpointslices",
    "ingresses",
    "networkpolicies",
    "configmaps",
    "serviceaccounts",
    "secrets",
    "persistentvolumeclaims",
    "persistentvolumes",
    "storageclasses",
    "horizontalpodautoscalers",
    "poddisruptionbudgets",
    "roles",
    "clusterroles",
    "rolebindings",
    "clusterrolebindings",
    "events",
    "customresourcedefinitions",
    "ingressclasses",
    "priorityclasses",
    "runtimeclasses",
    "csidrivers",
    "csinodes",
    "volumeattachments",
    "volumeattributesclasses",
    "leases",
    "limitranges",
    "resourcequotas",
    "podtemplates",
    "services",
    "namespaces",
  ] as const;
  const labels = new Set<string>();
  for (const kind of kinds) {
    for (const column of tableColumns(kind, false, true)) labels.add(column.label);
  }
  for (const column of tableColumns("custom", false, false)) labels.add(column.label);
  for (const column of tableColumns("custom", true, false)) labels.add(column.label);
  assert.ok(labels.size > 30);
  for (const label of labels) {
    assert.ok(isKnownBackendText(label), `unknown column label: ${label}`);
    assert.doesNotMatch(translateBackend(label, "en"), PORTUGUESE, label);
  }
});
