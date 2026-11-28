// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkloadPanel } from "../../src/components/WorkloadPanel";
import type { ApplyOutcome, ResourceRef, RolloutStatus, WorkloadPlan } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const reference: ResourceRef = {
  connectionId: "a",
  group: "apps",
  version: "v1",
  resource: "deployments",
  namespace: "team-a",
  name: "web",
  uid: "uid-1",
};

const plan = (changes: Partial<WorkloadPlan> = {}): WorkloadPlan => ({
  kind: "Deployment",
  replicas: 2,
  paused: false,
  scalable: true,
  restartable: true,
  hpas: [],
  hpasError: null,
  hpasPartial: false,
  ...changes,
});
const outcome = (
  state: ApplyOutcome["state"],
  changes: Partial<ApplyOutcome> = {},
): ApplyOutcome => ({
  state,
  message: "mensagem",
  details: [],
  resourceVersion: state === "applied" ? "101" : null,
  ...changes,
});
const status = (state: RolloutStatus["state"], summary: string): RolloutStatus => ({
  subject: "rollout",
  state,
  summary,
  desired: 3,
  updated: 1,
  ready: 1,
  available: 1,
  conditions: [{ type: "Progressing", status: "True", reason: "ReplicaSetUpdated", message: null }],
});

let plans: Array<WorkloadPlan | string>;
let writes: Array<ApplyOutcome | string>;
let rollouts: Array<RolloutStatus | string>;
let sent: Array<[string, Record<string, unknown>]>;
const onReload = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  onReload.mockReset();
  plans = [plan()];
  writes = [];
  rollouts = [];
  sent = [];
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    sent.push([command, args]);
    const queue =
      command === "workload_plan" ? plans : command === "rollout_status" ? rollouts : writes;
    if (
      command !== "workload_plan" &&
      command !== "rollout_status" &&
      command !== "scale_workload" &&
      command !== "restart_workload"
    )
      throw new Error("unexpected " + command);
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (typeof next === "string") throw next;
    return next;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const open = (target: ResourceRef = reference, strict = false) => {
  const panel = <WorkloadPanel reference={target} contextLabel="prod-eks" onReload={onReload} />;
  return render(strict ? <StrictMode>{panel}</StrictMode> : panel);
};
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(button(name));
  });
};
const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const input = () => screen.getByLabelText("Novo número de réplicas") as HTMLInputElement;
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const calls = (command: string) =>
  sent.filter(([name]) => name === command).map(([, args]) => args);

it("renders nothing for a kind that has no operation", () => {
  for (const [group, resource] of [
    ["", "pods"],
    ["batch", "jobs"],
    ["apps", "widgets"],
  ]) {
    const view = open({ ...reference, group, resource });
    expect(view.container.textContent).toBe("");
    view.unmount();
  }
  expect(invoke).not.toHaveBeenCalled();
});

it("reads nothing until asked, then shows the state of the workload", async () => {
  open();
  expect(screen.getByText(/Escalar e reiniciar alteram o cluster/)).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("Novo número de réplicas")).toBeNull();
  await click("Carregar estado para operar");
  expect(calls("workload_plan")).toEqual([{ reference }]);
  const facts = screen.getByLabelText("Estado do workload");
  expect(facts.textContent).toContain("Deployment");
  expect(facts.textContent).toContain("2");
  expect(input().value).toBe("2");
  expect(button("Escalar…").disabled).toBe(true);
  expect(button("Reiniciar…").disabled).toBe(false);
});

it("offers each operation only to what supports it", async () => {
  plans = [plan({ kind: "DaemonSet", replicas: null, scalable: false })];
  open({ ...reference, resource: "daemonsets" });
  await click("Carregar estado para operar");
  expect(screen.queryByLabelText("Novo número de réplicas")).toBeNull();
  expect(button("Reiniciar…")).toBeTruthy();
  cleanup();
  plans = [plan({ kind: "ReplicaSet", restartable: false })];
  open({ ...reference, resource: "replicasets" });
  await click("Carregar estado para operar");
  expect(input()).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Reiniciar…" })).toBeNull();
});

it("a paused workload cannot be restarted from here", async () => {
  plans = [plan({ paused: true })];
  open();
  await click("Carregar estado para operar");
  expect(button("Reiniciar…").disabled).toBe(true);
  expect(screen.getByText(/Pausado: reiniciar não teria efeito/)).toBeTruthy();
});

it("a scale needs a valid different number and a confirmation that names the target", async () => {
  writes = [outcome("applied")];
  rollouts = [status("progressing", "1 de 3 réplicas atualizadas.")];
  open();
  await click("Carregar estado para operar");
  for (const bad of ["", "abc", "-1", "1.5", "10001"]) {
    type(bad);
    expect(button("Escalar…").disabled, bad).toBe(true);
  }
  expect(screen.getByRole("note").textContent).toContain("entre 0 e 10000");
  type("2");
  expect(button("Escalar…").disabled).toBe(true);
  type("5");
  expect(button("Escalar…").disabled).toBe(false);
  await click("Escalar…");
  const confirm = screen.getByRole("group", { name: "Confirmar operação" });
  for (const part of ["deployments", "web", "de 2 para 5", "prod-eks", "team-a", "uid-1"]) {
    expect(confirm.textContent).toContain(part);
  }
  // Cancelling, or changing the number, writes nothing.
  await click("Cancelar");
  expect(calls("scale_workload")).toEqual([]);
  await click("Escalar…");
  type("6");
  expect(screen.queryByRole("group", { name: "Confirmar operação" })).toBeNull();
  type("5");
  await click("Escalar…");
  await click("Escalar no cluster");
  expect(calls("scale_workload")).toEqual([{ reference, replicas: 5, from: 2, confirmHpa: false }]);
  expect(screen.getByRole("alert").textContent).toContain("Aplicado");
  expect(screen.queryByRole("group", { name: "Confirmar operação" })).toBeNull();
});

it("an HPA is shown before the scale and must be acknowledged", async () => {
  plans = [
    plan({
      hpas: [{ name: "web-hpa", min: 2, max: 8, current: 2, desired: 3 }],
    }),
  ];
  writes = [outcome("applied")];
  rollouts = [status("complete", "Rollout concluído.")];
  open();
  await click("Carregar estado para operar");
  const note = screen.getByRole("list", { name: "HPAs deste workload" });
  expect(note.textContent).toContain("web-hpa");
  expect(note.textContent).toContain("máx. 8");
  type("5");
  await click("Escalar…");
  const send = button("Escalar no cluster");
  expect(send.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  expect(send.disabled).toBe(false);
  await click("Escalar no cluster");
  expect(calls("scale_workload")[0]).toMatchObject({ confirmHpa: true });
});

it("an HPA list that could not be read also needs the acknowledgement", async () => {
  plans = [plan({ hpasError: "Sem permissão para listar HPAs: não é possível saber." })];
  writes = [outcome("applied")];
  rollouts = [status("complete", "ok")];
  open();
  await click("Carregar estado para operar");
  expect(screen.getByText(/Sem permissão para listar HPAs/)).toBeTruthy();
  type("5");
  await click("Escalar…");
  expect(button("Escalar no cluster").disabled).toBe(true);
});

it("an HPA that appeared after the plan keeps the confirmation open for the acknowledgement", async () => {
  writes = [
    outcome("hpa", { details: [{ field: "late-hpa", message: "mín. 1 · máx. 4" }] }),
    outcome("applied"),
  ];
  rollouts = [status("complete", "ok")];
  open();
  await click("Carregar estado para operar");
  type("5");
  await click("Escalar…");
  await click("Escalar no cluster");
  expect(calls("scale_workload")[0]).toMatchObject({ confirmHpa: false });
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("late-hpa");
  // Still confirming, now with the acknowledgement required.
  expect(screen.getByRole("group", { name: "Confirmar operação" })).toBeTruthy();
  expect(button("Escalar no cluster").disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  await click("Escalar no cluster");
  expect(calls("scale_workload")[1]).toMatchObject({ confirmHpa: true });
});

it("a restart is confirmed with the target and sent once", async () => {
  writes = [outcome("applied", { message: "Reinício pedido" })];
  rollouts = [status("progressing", "x")];
  open();
  await click("Carregar estado para operar");
  await click("Reiniciar…");
  const confirm = screen.getByRole("group", { name: "Confirmar operação" });
  expect(confirm.textContent).toContain("Reiniciar os Pods");
  expect(confirm.textContent).toContain("web");
  expect(calls("restart_workload")).toEqual([]);
  await act(async () => {
    fireEvent.click(button("Reiniciar no cluster"));
    fireEvent.click(button("Reiniciar no cluster"));
  });
  expect(calls("restart_workload")).toEqual([{ reference }]);
});

it("the outcome is shown as what the cluster did, and an out-of-date one offers the reload", async () => {
  for (const [state, reload] of [
    ["stale", true],
    ["unknown", true],
    ["denied", false],
    ["failed", false],
  ] as const) {
    writes = [outcome(state)];
    onReload.mockClear();
    const view = open();
    await click("Carregar estado para operar");
    await click("Reiniciar…");
    await click("Reiniciar no cluster");
    expect(screen.getByRole("alert").className).toContain("editor__outcome--" + state);
    const offered = screen.queryByRole("button", { name: "Recarregar o recurso" });
    expect(Boolean(offered), state).toBe(reload);
    if (offered) {
      fireEvent.click(offered);
      expect(onReload).toHaveBeenCalledTimes(1);
    }
    // No follow-up for a write that was not applied.
    expect(screen.queryByLabelText("Acompanhamento do rollout")).toBeNull();
    view.unmount();
  }
});

it("a refusal from the app and a malformed answer are shown, never taken for success", async () => {
  writes = ["Já há uma escrita em andamento neste recurso. Aguarde o resultado."];
  open();
  await click("Carregar estado para operar");
  await click("Reiniciar…");
  await click("Reiniciar no cluster");
  expect(screen.getByRole("alert").textContent).toContain("em andamento");
  expect(screen.queryByLabelText("Acompanhamento do rollout")).toBeNull();
  expect(screen.queryByRole("group", { name: "Confirmar operação" })).toBeNull();
});

it("an applied write is followed until the rollout is complete, then stops polling", async () => {
  writes = [outcome("applied")];
  rollouts = [
    status("progressing", "1 de 3 réplicas atualizadas."),
    status("progressing", "2 de 3 réplicas atualizadas."),
    status("complete", "Rollout concluído."),
  ];
  open();
  await click("Carregar estado para operar");
  await click("Reiniciar…");
  await click("Reiniciar no cluster");
  const section = screen.getByLabelText("Acompanhamento do rollout");
  expect(section.textContent).toContain("1 de 3 réplicas atualizadas.");
  expect(section.textContent).toContain("Desejadas 3");
  expect(within(section).getByRole("list", { name: "Condições do rollout" }).textContent).toContain(
    "ReplicaSetUpdated",
  );
  expect(button("Parar de acompanhar")).toBeTruthy();
  await tick(2000);
  expect(section.textContent).toContain("2 de 3");
  await tick(2000);
  expect(section.textContent).toContain("Concluído.");
  expect(section.textContent).toContain("Rollout concluído.");
  expect(screen.queryByRole("button", { name: "Parar de acompanhar" })).toBeNull();
  const polled = calls("rollout_status").length;
  await tick(10_000);
  expect(calls("rollout_status")).toHaveLength(polled);
  expect(polled).toBe(3);
  // It can be asked again.
  await click("Acompanhar rollout");
  expect(calls("rollout_status").length).toBe(polled + 1);
});

it("the follow-up can be stopped, fails visibly and gives up after five minutes", async () => {
  writes = [outcome("applied")];
  rollouts = [status("progressing", "x")];
  open();
  await click("Carregar estado para operar");
  await click("Reiniciar…");
  await click("Reiniciar no cluster");
  await click("Parar de acompanhar");
  const stopped = calls("rollout_status").length;
  await tick(10_000);
  expect(calls("rollout_status")).toHaveLength(stopped);
  // A failure of the read is shown and stops the follow-up.
  rollouts = ["Tempo esgotado ao consultar prod-eks"];
  await click("Acompanhar rollout");
  expect(
    within(screen.getByLabelText("Acompanhamento do rollout")).getByRole("alert").textContent,
  ).toContain("Tempo esgotado");
  expect(screen.queryByRole("button", { name: "Parar de acompanhar" })).toBeNull();
  // Endless progress stops by itself.
  rollouts = [status("progressing", "ainda")];
  await click("Acompanhar rollout");
  await tick(2000 * 160);
  expect(screen.getByText(/Parou de acompanhar após 5 minutos/)).toBeTruthy();
  expect(calls("rollout_status").length).toBeLessThanOrEqual(stopped + 1 + 150 + 1);
});

it("failed and paused rollouts are said as such", async () => {
  writes = [outcome("applied")];
  rollouts = [status("failed", "Falha: ProgressDeadlineExceeded")];
  open();
  await click("Carregar estado para operar");
  await click("Reiniciar…");
  await click("Reiniciar no cluster");
  expect(screen.getByLabelText("Acompanhamento do rollout").textContent).toContain("Falhou.");
  expect(screen.getByLabelText("Acompanhamento do rollout").textContent).toContain(
    "ProgressDeadlineExceeded",
  );
});

it("leaving the panel stops the follow-up", async () => {
  writes = [outcome("applied")];
  rollouts = [status("progressing", "x")];
  const view = open();
  await click("Carregar estado para operar");
  await click("Reiniciar…");
  await click("Reiniciar no cluster");
  const before = calls("rollout_status").length;
  view.unmount();
  await tick(10_000);
  expect(calls("rollout_status")).toHaveLength(before);
});

it("a plan that cannot be read is shown and nothing is offered", async () => {
  plans = ["Sem permissão para ler este recurso."];
  open();
  await click("Carregar estado para operar");
  expect(screen.getByRole("alert").textContent).toContain("Sem permissão");
  expect(screen.queryByLabelText("Novo número de réplicas")).toBeNull();
  expect(screen.queryByRole("button", { name: "Reiniciar…" })).toBeNull();
});

it("locks the form while a request is in flight", async () => {
  let release: (value: ApplyOutcome) => void = () => {};
  invoke.mockImplementation(async (command: string) => {
    if (command === "workload_plan") return plan();
    if (command === "rollout_status") return status("complete", "ok");
    return new Promise<ApplyOutcome>((resolve) => (release = resolve));
  });
  open();
  await click("Carregar estado para operar");
  type("5");
  await click("Escalar…");
  await act(async () => {
    fireEvent.click(button("Escalar no cluster"));
  });
  expect(button("Enviando…").disabled).toBe(true);
  expect(button("Cancelar").disabled).toBe(true);
  expect(input().disabled).toBe(true);
  expect(button("Atualizar estado").disabled).toBe(true);
  await act(async () => release(outcome("applied")));
  expect(input().disabled).toBe(false);
});

it("works in a development build that mounts every component twice", async () => {
  writes = [outcome("applied")];
  rollouts = [status("complete", "Rollout concluído.")];
  open(reference, true);
  await click("Carregar estado para operar");
  await click("Reiniciar…");
  await click("Reiniciar no cluster");
  expect(screen.getByLabelText("Acompanhamento do rollout").textContent).toContain("Concluído.");
});

const cronjob: ResourceRef = {
  ...reference,
  group: "batch",
  resource: "cronjobs",
  name: "report",
  uid: "cron-uid",
};
const jobStatus = (state: RolloutStatus["state"], summary: string): RolloutStatus => ({
  subject: "job",
  state,
  summary,
  desired: 1,
  updated: state === "complete" ? 1 : 0,
  ready: state === "progressing" ? 1 : 0,
  available: 0,
  conditions: [],
});
const created = { name: "report-manual-abcde", uid: "job-uid" };

it("a CronJob offers a Job on demand, not the workload operations", async () => {
  open(cronjob);
  expect(screen.getByText(/Cria um Job novo com o template do CronJob/)).toBeTruthy();
  expect(screen.getByText(/O agendamento não muda/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Carregar estado para operar" })).toBeNull();
  expect(screen.queryByLabelText("Histórico de revisões")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

it("a Job is created after a confirmation that names the CronJob, and its result is followed", async () => {
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    sent.push([command, args]);
    if (command === "create_job_from_cronjob")
      return outcome("applied", { message: "Job report-manual-abcde criado.", created });
    if (command === "rollout_status") return rollouts.length > 1 ? rollouts.shift() : rollouts[0];
    throw new Error("unexpected " + command);
  });
  rollouts = [
    jobStatus("progressing", "0 de 1 concluída(s), 1 ativa(s), 0 falha(s)."),
    jobStatus("complete", "Concluído: 1 de 1 execução(ões) com sucesso."),
  ];
  open(cronjob);
  await click("Criar Job agora…");
  const confirm = screen.getByRole("group", { name: "Confirmar criação do Job" });
  for (const part of ["report", "prod-eks", "team-a", "cron-uid"]) {
    expect(confirm.textContent).toContain(part);
  }
  // Cancelling creates nothing.
  await click("Cancelar");
  expect(calls("create_job_from_cronjob")).toEqual([]);
  await click("Criar Job agora…");
  await act(async () => {
    fireEvent.click(button("Criar Job no cluster"));
    fireEvent.click(button("Criar Job no cluster"));
  });
  expect(calls("create_job_from_cronjob")).toEqual([{ reference: cronjob }]);
  expect(screen.getByRole("alert").textContent).toContain("Job report-manual-abcde criado.");
  // The result followed is the Job that was created, not the CronJob.
  expect(calls("rollout_status")[0]).toEqual({
    reference: {
      ...cronjob,
      group: "batch",
      version: "v1",
      resource: "jobs",
      name: "report-manual-abcde",
      uid: "job-uid",
    },
  });
  const section = screen.getByLabelText("Acompanhamento do rollout");
  expect(section.textContent).toContain("Resultado do Job");
  expect(section.textContent).toContain("Job report-manual-abcde");
  expect(section.textContent).toContain("execuções pedidas 1");
  expect(section.textContent).toContain("ativas 1");
  await tick(2000);
  expect(section.textContent).toContain("Concluído.");
  expect(section.textContent).toContain("Concluído: 1 de 1 execução(ões) com sucesso.");
  expect(screen.queryByRole("button", { name: "Parar de acompanhar" })).toBeNull();
});

it("a Job that failed is said as such", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "create_job_from_cronjob") return outcome("applied", { created });
    if (command === "rollout_status") return jobStatus("failed", "Falhou: backoff limit");
    throw new Error("unexpected " + command);
  });
  open(cronjob);
  await click("Criar Job agora…");
  await click("Criar Job no cluster");
  const section = screen.getByLabelText("Acompanhamento do rollout");
  expect(section.textContent).toContain("Falhou.");
  expect(section.textContent).toContain("backoff limit");
});

it("a Job that was not created is not followed, whatever the reason", async () => {
  for (const state of ["failed", "unknown", "denied", "stale"] as const) {
    writes = [outcome(state)];
    invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      sent.push([command, args]);
      if (command === "create_job_from_cronjob") return writes[0];
      throw new Error("unexpected " + command);
    });
    sent = [];
    const view = open(cronjob);
    await click("Criar Job agora…");
    await click("Criar Job no cluster");
    expect(screen.getByRole("alert").className).toContain("editor__outcome--" + state);
    expect(screen.queryByLabelText("Acompanhamento do rollout")).toBeNull();
    expect(calls("rollout_status")).toEqual([]);
    view.unmount();
  }
});

it("an applied answer without the created Job is shown but cannot be followed", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "create_job_from_cronjob") return outcome("applied");
    throw new Error("unexpected " + command);
  });
  open(cronjob);
  await click("Criar Job agora…");
  await click("Criar Job no cluster");
  expect(screen.getByRole("alert").textContent).toContain("Aplicado");
  expect(screen.queryByLabelText("Acompanhamento do rollout")).toBeNull();
});

it("a refusal from the app is shown for a Job creation", async () => {
  invoke.mockImplementation(async () => {
    throw "Já há uma escrita em andamento neste recurso. Aguarde o resultado.";
  });
  open(cronjob);
  await click("Criar Job agora…");
  await click("Criar Job no cluster");
  expect(screen.getByRole("alert").textContent).toContain("em andamento");
  expect(screen.queryByRole("group", { name: "Confirmar criação do Job" })).toBeNull();
});
