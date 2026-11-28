import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_OBSERVATIONS, countBySeverity, parseProblems } from "../src/lib/problems-contract.ts";
import type { ResourceRef } from "../src/types.ts";

const pod: ResourceRef = {
  connectionId: "connection-a",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team-a",
  name: "web-1",
  uid: "pod-uid",
};
const item = (id: string, changes: Record<string, unknown> = {}) => ({
  id,
  severity: "error",
  summary: `Resumo de ${id}`,
  evidence: [{ source: "status.phase", value: "Failed" }],
  hypotheses: [{ text: "Algo pode estar errado.", check: "Conferir o YAML." }],
  ...changes,
});
const answer = (changes: Record<string, unknown> = {}) => ({
  reference: pod,
  kind: "Pod",
  observations: [item("pod/phase"), item("event/BackOff", { severity: "warning" })],
  truncated: false,
  analyzed: ["status.phase, status.reason", "eventos do tipo Warning ligados ao objeto"],
  eventsError: null,
  eventsPartial: false,
  ...changes,
});
const invalid = { message: "Resposta do painel de problemas incompatível com o destino." };

test("a well-formed answer is accepted, including an empty one and one without hypotheses", () => {
  assert.equal(parseProblems(answer(), pod).observations.length, 2);
  assert.equal(parseProblems(answer({ observations: [] }), pod).observations.length, 0);
  assert.equal(
    parseProblems(answer({ observations: [item("pod/phase", { hypotheses: [] })] }), pod)
      .observations[0].hypotheses.length,
    0,
  );
  assert.equal(
    parseProblems(answer({ eventsError: "Sem acesso." }), pod).eventsError,
    "Sem acesso.",
  );
  assert.equal(parseProblems(answer({ eventsPartial: true }), pod).eventsPartial, true);
  const full = Array.from({ length: MAX_OBSERVATIONS }, (_, n) => item(`o${n}`));
  assert.equal(parseProblems(answer({ observations: full, truncated: true }), pod).truncated, true);
});

test("answers that contradict the contract are refused with a fixed diagnostic", () => {
  const long = (n: number) => "x".repeat(n);
  for (const bad of [
    null,
    undefined,
    [],
    "x",
    {},
    answer({ reference: { ...pod, uid: "other" } }),
    answer({ reference: null }),
    answer({ kind: "" }),
    answer({ kind: 3 }),
    answer({ observations: "x" }),
    answer({ observations: ["x"] }),
    answer({ observations: [item("a"), item("a")] }),
    answer({ observations: Array.from({ length: MAX_OBSERVATIONS + 1 }, (_, n) => item(`o${n}`)) }),
    answer({ observations: [item("")] }),
    answer({ observations: [item(long(301))] }),
    answer({ observations: [item("a", { severity: "critical" })] }),
    answer({ observations: [item("a", { severity: 1 })] }),
    answer({ observations: [item("a", { summary: "" })] }),
    answer({ observations: [item("a", { summary: 3 })] }),
    // An observation with no reported field would be an unsupported claim.
    answer({ observations: [item("a", { evidence: [] })] }),
    // ...and so would a hypothesis without evidence.
    answer({
      observations: [item("a", { evidence: [], hypotheses: [{ text: "t", check: "c" }] })],
    }),
    answer({ observations: [item("a", { evidence: "x" })] }),
    answer({ observations: [item("a", { evidence: [{ source: "", value: "v" }] })] }),
    answer({ observations: [item("a", { evidence: [{ source: "s", value: "" }] })] }),
    answer({ observations: [item("a", { evidence: [{ source: "s", value: 3 }] })] }),
    answer({
      observations: [
        item("a", { evidence: Array.from({ length: 21 }, () => ({ source: "s", value: "v" })) }),
      ],
    }),
    answer({ observations: [item("a", { hypotheses: "x" })] }),
    answer({ observations: [item("a", { hypotheses: [{ text: "", check: "c" }] })] }),
    answer({ observations: [item("a", { hypotheses: [{ text: "t", check: "" }] })] }),
    answer({ observations: [item("a", { hypotheses: [{ text: "t" }] })] }),
    answer({
      observations: [
        item("a", { hypotheses: Array.from({ length: 6 }, () => ({ text: "t", check: "c" })) }),
      ],
    }),
    answer({ truncated: "no" }),
    // A cut list is exactly full.
    answer({ truncated: true }),
    answer({ analyzed: [] }),
    answer({ analyzed: "x" }),
    answer({ analyzed: [""] }),
    answer({ analyzed: Array.from({ length: 11 }, () => "campo") }),
    answer({ eventsError: "" }),
    answer({ eventsError: 3 }),
    answer({ eventsPartial: "yes" }),
    // Events that failed cannot also be a partial page.
    answer({ eventsError: "Sem acesso.", eventsPartial: true }),
  ]) {
    assert.throws(
      () => parseProblems(bad, pod),
      invalid,
      String(JSON.stringify(bad)).slice(0, 120),
    );
  }
});

test("observations are counted by severity", () => {
  assert.deepEqual(
    countBySeverity([
      item("a"),
      item("b", { severity: "warning" }),
      item("c", { severity: "warning" }),
      item("d", { severity: "info" }),
    ] as never),
    { error: 1, warning: 2, info: 1 },
  );
  assert.deepEqual(countBySeverity([]), { error: 0, warning: 0, info: 0 });
});
