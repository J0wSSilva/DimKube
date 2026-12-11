// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RevisionHistory } from "../../src/components/RevisionHistory";
import { WorkloadPanel } from "../../src/components/WorkloadPanel";
import type { ApplyOutcome, ResourceRef, RolloutHistory } from "../../src/types";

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

const history = (changes: Partial<RolloutHistory> = {}): RolloutHistory => ({
  paused: false,
  currentRevision: 3,
  revisions: [
    {
      revision: 3,
      replicaSet: "web-3",
      images: ["web:3"],
      changeCause: "bump to 3",
      created: "2026-10-03T10:00:00Z",
      current: true,
    },
    {
      revision: 2,
      replicaSet: "web-2",
      images: ["web:2", "side:2"],
      changeCause: null,
      created: "2026-10-02T10:00:00Z",
      current: false,
    },
    {
      revision: 1,
      replicaSet: "web-1",
      images: [],
      changeCause: null,
      created: null,
      current: false,
    },
  ],
  partial: false,
  historyLimit: 10,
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

let histories: Array<RolloutHistory | string>;
let writes: Array<ApplyOutcome | string>;
let sent: Array<[string, Record<string, unknown>]>;
const onReload = vi.fn();
const onApplied = vi.fn();

beforeEach(() => {
  invoke.mockReset();
  onReload.mockReset();
  onApplied.mockReset();
  histories = [history()];
  writes = [];
  sent = [];
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    sent.push([command, args]);
    const queue =
      command === "rollout_history" ? histories : command === "rollback_deployment" ? writes : null;
    if (!queue) {
      if (command === "rollout_status")
        return {
          subject: "rollout",
          state: "complete",
          summary: "Rollout concluído.",
          desired: 3,
          updated: 3,
          ready: 3,
          available: 3,
          conditions: [],
        };
      throw new Error("unexpected " + command);
    }
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (typeof next === "string") throw next;
    return next;
  });
});
afterEach(cleanup);

const open = (strict = false) => {
  const view = (
    <RevisionHistory
      reference={reference}
      contextLabel="prod-eks"
      onReload={onReload}
      onApplied={onApplied}
    />
  );
  return render(strict ? <StrictMode>{view}</StrictMode> : view);
};
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(button(name));
  });
};
const calls = (command: string) =>
  sent.filter(([name]) => name === command).map(([, args]) => args);

it("reads nothing until asked, then lists the revisions with the current one marked", async () => {
  open();
  expect(invoke).not.toHaveBeenCalled();
  await click("Ver histórico de revisões");
  expect(calls("rollout_history")).toEqual([{ reference }]);
  const table = screen.getByRole("table", { name: "Revisões do Deployment" });
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows.map((row) => row.textContent)).toEqual([
    "3 (atual)web-3web:3bump to 32026-10-03T10:00:00Z",
    "2web-2web:2, side:2—2026-10-02T10:00:00ZReverter…",
    "1web-1———Reverter…",
  ]);
  // The limits of a rollback are said up front.
  const note = screen.getByText(/Reverter restaura só o template do Pod/);
  expect(note.textContent).toContain("não são desfeitos");
  expect(note.textContent).toContain("10 revisões antigas");
  // The current revision cannot be a target.
  expect(screen.queryByRole("button", { name: "Reverter para a revisão 3" })).toBeNull();
});

it("a rollback needs a confirmation that names the target and the revision", async () => {
  writes = [outcome("applied", { message: "Reversão pedida para a revisão 2" })];
  open();
  await click("Ver histórico de revisões");
  await click("Reverter para a revisão 2");
  const confirm = screen.getByRole("group", { name: "Confirmar reversão" });
  for (const part of ["deployments", "web", "2", "web:2, side:2", "prod-eks", "team-a", "uid-1"]) {
    expect(confirm.textContent).toContain(part);
  }
  expect(calls("rollback_deployment")).toEqual([]);
  await click("Cancelar");
  expect(screen.queryByRole("group", { name: "Confirmar reversão" })).toBeNull();
  expect(calls("rollback_deployment")).toEqual([]);
  await click("Reverter para a revisão 2");
  await act(async () => {
    fireEvent.click(button("Reverter no cluster"));
    fireEvent.click(button("Reverter no cluster"));
  });
  expect(calls("rollback_deployment")).toEqual([{ reference, revision: 2 }]);
  expect(onApplied).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert").textContent).toContain("Reversão pedida para a revisão 2");
  // The list is stale after a rollback: it must be read again.
  expect(screen.queryByRole("table")).toBeNull();
});

it("a paused deployment cannot be rolled back from the list", async () => {
  histories = [history({ paused: true })];
  open();
  await click("Ver histórico de revisões");
  expect(screen.getByText(/está pausado: retome-o antes de reverter/)).toBeTruthy();
  expect(button("Reverter para a revisão 2").disabled).toBe(true);
});

it("a cut list and an empty history are said", async () => {
  histories = [history({ partial: true, historyLimit: null })];
  open();
  await click("Ver histórico de revisões");
  expect(screen.getByText(/lista de ReplicaSets foi cortada/)).toBeTruthy();
  expect(screen.getByText(/Reverter restaura/).textContent).not.toContain("revisões antigas");
  cleanup();
  histories = [history({ revisions: [], currentRevision: null })];
  open();
  await click("Ver histórico de revisões");
  expect(screen.getByText("Nenhuma revisão registrada.")).toBeTruthy();
});

it("a refused or failed rollback is shown as what it is and is not followed", async () => {
  for (const [state, reload] of [
    ["failed", false],
    ["stale", true],
    ["unknown", true],
    ["denied", false],
  ] as const) {
    writes = [outcome(state)];
    onReload.mockClear();
    onApplied.mockClear();
    const view = open();
    await click("Ver histórico de revisões");
    await click("Reverter para a revisão 1");
    await click("Reverter no cluster");
    expect(screen.getByRole("alert").className).toContain("editor__outcome--" + state);
    const offered = screen.queryByRole("button", { name: "Recarregar o recurso" });
    expect(Boolean(offered), state).toBe(reload);
    expect(onApplied).not.toHaveBeenCalled();
    view.unmount();
  }
});

it("a refusal from the app and a history that cannot be read are shown", async () => {
  writes = ["Já há uma escrita em andamento neste recurso. Aguarde o resultado."];
  open();
  await click("Ver histórico de revisões");
  await click("Reverter para a revisão 2");
  await click("Reverter no cluster");
  expect(screen.getByRole("alert").textContent).toContain("em andamento");
  expect(onApplied).not.toHaveBeenCalled();
  cleanup();
  histories = ["Sem permissão para listar os ReplicaSets."];
  open();
  await click("Ver histórico de revisões");
  expect(screen.getByRole("alert").textContent).toContain("Sem permissão");
  expect(screen.queryByRole("table")).toBeNull();
});

it("locks the list while a rollback is in flight", async () => {
  let release: (value: ApplyOutcome) => void = () => {};
  invoke.mockImplementation(async (command: string) => {
    if (command === "rollout_history") return history();
    return new Promise<ApplyOutcome>((resolve) => (release = resolve));
  });
  open();
  await click("Ver histórico de revisões");
  await click("Reverter para a revisão 2");
  await act(async () => {
    fireEvent.click(button("Reverter no cluster"));
  });
  expect(button("Enviando…").disabled).toBe(true);
  expect(button("Cancelar").disabled).toBe(true);
  expect(button("Reverter para a revisão 1").disabled).toBe(true);
  expect(button("Atualizar histórico").disabled).toBe(true);
  await act(async () => release(outcome("applied")));
  expect(onApplied).toHaveBeenCalledTimes(1);
});

it("works in a development build that mounts every component twice", async () => {
  writes = [outcome("applied")];
  open(true);
  await click("Ver histórico de revisões");
  await click("Reverter para a revisão 2");
  await click("Reverter no cluster");
  expect(onApplied).toHaveBeenCalledTimes(1);
});

it("the panel of a Deployment has the history and follows the rollout after an applied rollback; a StatefulSet has none", async () => {
  writes = [outcome("applied")];
  render(<WorkloadPanel reference={reference} contextLabel="prod-eks" onReload={onReload} />);
  await click("Ver histórico de revisões");
  await click("Reverter para a revisão 2");
  await click("Reverter no cluster");
  const section = await screen.findByLabelText("Acompanhamento do rollout");
  expect(section.textContent).toContain("Concluído.");
  expect(calls("rollout_status")).toHaveLength(1);
  cleanup();
  render(
    <WorkloadPanel
      reference={{ ...reference, resource: "statefulsets" }}
      contextLabel="prod-eks"
      onReload={onReload}
    />,
  );
  expect(screen.queryByLabelText("Histórico de revisões")).toBeNull();
});
