// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import type { ProblemObservation, ProblemsSnapshot, ResourceRef } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const pod: ResourceRef = {
  connectionId: "local",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team",
  name: "web-1",
  uid: "pod-uid",
};
const tab = (target: ResourceRef): DetailTab => ({
  id: "detail-1",
  key: "target",
  capturedAt: 0,
  row: {
    reference: target,
    context: "local",
    name: target.name,
    uid: target.uid,
    namespace: target.namespace,
    status: null,
    detail: null,
    ready: null,
    restarts: null,
    ageSeconds: 1,
  },
});
const observation = (changes: Partial<ProblemObservation> = {}): ProblemObservation => ({
  id: "container/app/waiting",
  severity: "error",
  summary: "O container app está aguardando: CrashLoopBackOff.",
  evidence: [
    {
      source: "status.containerStatuses[app].state.waiting.reason",
      value: "CrashLoopBackOff",
    },
    { source: "status.containerStatuses[app].state.waiting.message", value: "back-off 40s" },
  ],
  hypotheses: [
    {
      text: "O processo do container pode estar falhando ao iniciar.",
      check: "Ler os logs da instância anterior (seção Logs).",
    },
  ],
  ...changes,
});
const snapshot = (
  target: ResourceRef,
  changes: Partial<ProblemsSnapshot> = {},
): ProblemsSnapshot => ({
  reference: target,
  kind: "Pod",
  observations: [
    observation(),
    observation({
      id: "container/app/restarts",
      severity: "warning",
      summary: "O container app foi reiniciado 5 vez(es).",
      evidence: [{ source: "status.containerStatuses[app].restartCount", value: "5" }],
      hypotheses: [],
    }),
    observation({
      id: "pod/phase",
      severity: "info",
      summary: "O Pod está na fase Pending (ainda não iniciou todos os containers).",
      evidence: [{ source: "status.phase", value: "Pending" }],
      hypotheses: [],
    }),
  ],
  truncated: false,
  analyzed: ["status.phase, status.reason", "eventos do tipo Warning ligados ao objeto"],
  eventsError: null,
  eventsPartial: false,
  ...changes,
});

let answer: (target: ResourceRef) => unknown;
beforeEach(() => {
  invoke.mockReset();
  answer = (target) => snapshot(target);
  invoke.mockImplementation(async (command: string, args?: { reference: ResourceRef }) => {
    if (command === "get_problems") return answer(args!.reference);
    if (command === "cancel_queries") return;
    throw Error(`Unexpected command ${command}`);
  });
});
afterEach(cleanup);
const callsOf = (command: string) => invoke.mock.calls.filter(([name]) => name === command);
const load = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Analisar problemas" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Analisar problemas" })).toBeTruthy(),
  );
};
const open = (target: ResourceRef) =>
  render(<ResourceDetail tab={tab(target)} contextLabel="dev" onClose={() => {}} />);

it("analyzes only on the explicit action and separates what was observed from the hypotheses", async () => {
  open(pod);
  expect(screen.getByText(/não determina a causa raiz/)).toBeTruthy();
  expect(callsOf("get_problems")).toHaveLength(0);
  await load();
  const summary = await screen.findByRole("status", { name: "Resumo dos problemas" });
  expect(summary.textContent).toBe("3 observação(ões): 1 erro(s), 1 aviso(s), 1 informação(ões).");
  expect(callsOf("get_problems")).toHaveLength(1);
  expect(callsOf("get_problems")[0][1].reference).toEqual(pod);

  const crash = within(screen.getByRole("article", { name: /CrashLoopBackOff/ }));
  expect(crash.getByText("Erro")).toBeTruthy();
  // The fields the cluster reported, as a table apart from the hypotheses.
  const evidence = within(crash.getByRole("table", { name: /Evidências/ }));
  expect(
    evidence.getByText("status.containerStatuses[app].state.waiting.reason").nextElementSibling
      ?.textContent,
  ).toBe("CrashLoopBackOff");
  expect(evidence.getByText("back-off 40s")).toBeTruthy();
  expect(crash.getByRole("heading", { name: "Observado no cluster" })).toBeTruthy();
  expect(crash.getByRole("heading", { name: "Hipóteses (não confirmadas)" })).toBeTruthy();
  const hypotheses = within(crash.getByRole("list", { name: /Hipóteses/ }));
  expect(hypotheses.getByText(/pode estar falhando ao iniciar/)).toBeTruthy();
  expect(hypotheses.getByText(/Ler os logs da instância anterior/)).toBeTruthy();
  expect(hypotheses.getByText("Hipótese:")).toBeTruthy();
  // Evidence without a catalogued hypothesis says nothing was presumed.
  const restarts = within(screen.getByRole("article", { name: /reiniciado 5/ }));
  expect(restarts.getByText(/nada foi presumido/)).toBeTruthy();
  expect(restarts.getByText("Aviso")).toBeTruthy();
  expect(
    within(screen.getByRole("article", { name: /fase Pending/ })).getByText("Informação"),
  ).toBeTruthy();
  // What was looked at is listed.
  const analyzed = within(screen.getByRole("list", { name: "Campos analisados" }));
  expect(analyzed.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("a clean result says what was analyzed and does not claim the object is healthy", async () => {
  answer = (target) => snapshot(target, { observations: [] });
  open(pod);
  await load();
  const summary = await screen.findByRole("status", { name: "Resumo dos problemas" });
  expect(summary.textContent).toContain("Nenhum problema observado nos campos analisados");
  expect(summary.textContent).toContain("não prova que o objeto esteja saudável");
  expect(screen.queryByRole("article")).toBeNull();
  expect(screen.getByRole("list", { name: "Campos analisados" })).toBeTruthy();
});

it("events that failed, a cut page of events and a cut list of observations are each flagged", async () => {
  answer = (target) => snapshot(target, { eventsError: "Acesso negado pelo cluster (HTTP 403)." });
  const view = open(pod);
  await load();
  expect(
    (await screen.findByText(/Eventos indisponíveis: Acesso negado/)).getAttribute("role"),
  ).toBe("alert");
  // The object's own observations are still shown.
  expect(screen.getAllByRole("article")).toHaveLength(3);
  view.unmount();

  answer = (target) => snapshot(target, { eventsPartial: true });
  const second = open(pod);
  await load();
  await screen.findByText(/lista de eventos foi cortada/);
  second.unmount();

  answer = (target) => {
    const full = Array.from({ length: 100 }, (_, n) =>
      observation({ id: `o${n}`, summary: `Observação ${n}` }),
    );
    return snapshot(target, { observations: full, truncated: true });
  };
  open(pod);
  await load();
  await screen.findByText(/Lista parcial: há mais observações/);
  expect(screen.getAllByRole("article")).toHaveLength(100);
});

it("is offered for Pods, Nodes and the workloads that report status, and for nothing else", () => {
  for (const [group, resource] of [
    ["", "pods"],
    ["", "nodes"],
    ["apps", "deployments"],
    ["apps", "replicasets"],
    ["apps", "statefulsets"],
    ["apps", "daemonsets"],
    ["batch", "jobs"],
  ] as const) {
    const view = open({ ...pod, group, resource });
    expect(screen.getByRole("button", { name: "Analisar problemas" }), resource).toBeTruthy();
    view.unmount();
  }
  for (const [group, resource] of [
    ["", "secrets"],
    ["", "services"],
    ["", "configmaps"],
    ["batch", "cronjobs"],
    ["example.dev", "widgets"],
  ] as const) {
    const view = open({ ...pod, group, resource });
    expect(screen.queryByRole("button", { name: "Analisar problemas" }), resource).toBeNull();
    view.unmount();
  }
});

it("a refusal is shown as given and an answer for another object or with an unsupported claim is not displayed", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "get_problems") throw "O recurso foi recriado ou a resposta não corresponde.";
    if (command === "cancel_queries") return;
    throw Error(`Unexpected command ${command}`);
  });
  const view = open(pod);
  await load();
  expect((await screen.findByRole("alert")).textContent).toBe(
    "O recurso foi recriado ou a resposta não corresponde.",
  );
  expect(screen.queryByRole("status", { name: "Resumo dos problemas" })).toBeNull();
  view.unmount();

  for (const bad of [
    (target: ResourceRef) => snapshot({ ...target, uid: "other" }),
    // A hypothesis whose observation reports no field at all.
    (target: ResourceRef) => snapshot(target, { observations: [observation({ evidence: [] })] }),
  ]) {
    invoke.mockImplementation(async (command: string, args?: { reference: ResourceRef }) => {
      if (command === "get_problems") return bad(args!.reference);
      if (command === "cancel_queries") return;
      throw Error(`Unexpected command ${command}`);
    });
    const next = open(pod);
    await load();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Não foi possível analisar os problemas",
    );
    expect(screen.queryByRole("article")).toBeNull();
    next.unmount();
  }
});
