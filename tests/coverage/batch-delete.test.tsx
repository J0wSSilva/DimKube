// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BatchDelete } from "../../src/components/BatchDelete";
import type { TableRow } from "../../src/lib/resources";
import type { ApplyOutcome, BatchItem, ResourceRef } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const reference = (name: string, extra: Partial<ResourceRef> = {}): ResourceRef => ({
  connectionId: "a",
  group: "",
  version: "v1",
  resource: "configmaps",
  namespace: "team-a",
  name,
  uid: "uid-" + name,
  ...extra,
});
const row = (name: string, extra: Partial<ResourceRef> = {}, context = "dev"): TableRow => {
  const ref = reference(name, extra);
  return {
    reference: ref,
    uid: ref.uid,
    name,
    namespace: ref.namespace,
    status: null,
    detail: null,
    ready: null,
    restarts: null,
    ageSeconds: 1,
    context,
  };
};
const outcome = (state: ApplyOutcome["state"], message = "mensagem"): ApplyOutcome => ({
  state,
  message,
  details: [],
  resourceVersion: null,
});
const result = (index: number, name: string, state: ApplyOutcome["state"]): BatchItem => ({
  index,
  resource: "configmaps",
  namespace: "team-a",
  name,
  outcome: outcome(state),
});

let started: Array<Record<string, unknown>>;
let cancels: string[];
let releases: string[];
let polls: Array<
  { results: BatchItem[]; done: boolean; cancelled?: boolean } | string | (() => unknown)
>;
const onFinished = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  onFinished.mockReset();
  started = [];
  cancels = [];
  releases = [];
  polls = [];
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command === "delete_batch_start") {
      started.push(args);
      return { id: "batch-1", total: (args.items as unknown[]).length };
    }
    if (command === "delete_batch_poll") {
      const next = polls.length > 1 ? polls.shift() : polls[0];
      if (typeof next === "string") throw next;
      const value = typeof next === "function" ? await next() : next;
      const poll = value as { results: BatchItem[]; done: boolean; cancelled?: boolean };
      return { total: args.total, cancelled: false, ...poll };
    }
    if (command === "delete_batch_cancel") {
      cancels.push(args.id as string);
      return undefined;
    }
    if (command === "delete_batch_release") {
      releases.push(args.id as string);
      return undefined;
    }
    throw new Error("unexpected " + command);
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const rows = [row("a"), row("b"), row("c")];
const open = (list: TableRow[] = rows, strict = false) => {
  const view = (
    <BatchDelete rows={list} contextLabels={{ a: "Dev", b: "Prod" }} onFinished={onFinished} />
  );
  return render(strict ? <StrictMode>{view}</StrictMode> : view);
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
// Straight from the DOM: with fifty rows, an accessibility query per click is slow under coverage.
const pick = (...names: string[]) => {
  for (const name of names) {
    const box = document.querySelector<HTMLInputElement>(`input[aria-label="Selecionar ${name}"]`);
    if (!box) throw new Error("no checkbox for " + name);
    fireEvent.click(box);
  }
};
const confirmWith = (text: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "Confirmar exclusão em lote" }), {
    target: { value: text },
  });

it("is closed until asked, and unavailable without rows", () => {
  open([]);
  expect(button("Excluir em lote…").disabled).toBe(true);
  cleanup();
  open();
  expect(button("Excluir em lote…").disabled).toBe(false);
  expect(screen.queryByRole("list", { name: "Recursos do lote" })).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

it("lists the loaded rows to choose from, none chosen, and says what a batch is", async () => {
  open();
  await click("Excluir em lote…");
  const list = screen.getByRole("list", { name: "Recursos do lote" });
  expect(within(list).getAllByRole("checkbox")).toHaveLength(3);
  expect(within(list).queryAllByRole("checkbox", { checked: true })).toHaveLength(0);
  expect(screen.getByText(/Não há transação/)).toBeTruthy();
  expect(screen.getByText(/os anteriores continuam excluídos/)).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("0 selecionado(s)");
  expect(button("Revisar exclusão…").disabled).toBe(true);
});

it("a namespace or a CRD cannot be chosen for a batch, a Pod can", async () => {
  open([
    row("p", { resource: "pods" }),
    row("ns", { resource: "namespaces", namespace: null }),
    row("crd", {
      resource: "customresourcedefinitions",
      namespace: null,
      group: "apiextensions.k8s.io",
    }),
  ]);
  await click("Excluir em lote…");
  expect(
    (screen.getByRole("checkbox", { name: "Selecionar p" }) as HTMLInputElement).disabled,
  ).toBe(false);
  expect(
    (screen.getByRole("checkbox", { name: "Selecionar ns" }) as HTMLInputElement).disabled,
  ).toBe(true);
  expect(
    (screen.getByRole("checkbox", { name: "Selecionar crd" }) as HTMLInputElement).disabled,
  ).toBe(true);
  expect(screen.getAllByText(/só individualmente/)).toHaveLength(2);
});

it("a batch is limited to fifty items", async () => {
  const many = Array.from({ length: 60 }, (_, n) => row("r" + String(n).padStart(2, "0")));
  open(many);
  await click("Excluir em lote…");
  for (let n = 0; n < 50; n++) pick("r" + String(n).padStart(2, "0"));
  expect(screen.getByRole("status").textContent).toContain("50 selecionado(s) de no máximo 50");
  expect(
    (screen.getByRole("checkbox", { name: "Selecionar r55" }) as HTMLInputElement).disabled,
  ).toBe(true);
  // A chosen one can still be unchosen.
  pick("r00");
  expect(screen.getByRole("status").textContent).toContain("49 selecionado(s)");
  expect(
    (screen.getByRole("checkbox", { name: "Selecionar r55" }) as HTMLInputElement).disabled,
  ).toBe(false);
});

it("only one context at a time: the rows are those of the chosen context", async () => {
  open([row("a"), row("x", { connectionId: "b" }, "prod")]);
  await click("Excluir em lote…");
  const select = screen.getByLabelText("Contexto do lote") as HTMLSelectElement;
  expect(Array.from(select.options).map((option) => option.textContent)).toEqual(["Dev", "Prod"]);
  expect(screen.getByRole("checkbox", { name: "Selecionar a" })).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "Selecionar x" })).toBeNull();
  pick("a");
  fireEvent.change(select, { target: { value: "b" } });
  // The choice is cleared when the context changes.
  expect(screen.getByRole("status").textContent).toContain("0 selecionado(s)");
  expect(screen.queryByRole("checkbox", { name: "Selecionar a" })).toBeNull();
  pick("x");
  await click("Revisar exclusão…");
  expect(screen.getByRole("group", { name: "Confirmar exclusão em lote" }).textContent).toContain(
    "Prod",
  );
});

it("the review names every item and needs the phrase with the size before anything is sent", async () => {
  open();
  await click("Excluir em lote…");
  pick("a", "c");
  await click("Revisar exclusão…");
  const confirm = screen.getByRole("group", { name: "Confirmar exclusão em lote" });
  const list = within(confirm).getByRole("list", { name: "Recursos que serão excluídos" });
  expect(
    within(list)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual(["configmaps team-a / a", "configmaps team-a / c"]);
  const send = button("Excluir 2 recurso(s) no cluster");
  expect(send.disabled).toBe(true);
  for (const wrong of ["", "excluir", "excluir 3", "EXCLUIR 2", "excluir 2 ", " excluir 2"]) {
    confirmWith(wrong);
    expect(send.disabled, JSON.stringify(wrong)).toBe(true);
  }
  confirmWith("excluir 2");
  expect(send.disabled).toBe(false);
  expect(started).toEqual([]);
  // Going back sends nothing and keeps the choice.
  await click("Voltar");
  expect(screen.getByRole("checkbox", { name: "Selecionar a" })).toHaveProperty("checked", true);
  expect(started).toEqual([]);
});

it("each item shows its own result as it arrives, then a summary that says nothing is undone", async () => {
  polls = [
    { results: [result(0, "a", "deleted")], done: false },
    { results: [result(1, "c", "denied")], done: true },
  ];
  open();
  await click("Excluir em lote…");
  pick("a", "c");
  await click("Revisar exclusão…");
  confirmWith("excluir 2");
  await click("Excluir 2 recurso(s) no cluster");
  expect(started).toEqual([
    {
      items: [reference("a"), reference("c")],
      confirmation: ["a", "c"],
    },
  ]);
  const table = screen.getByRole("table", { name: "Resultado por item" });
  const rowsText = () =>
    within(table)
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.textContent);
  expect(rowsText()[0]).toContain("Excluído");
  expect(rowsText()[1]).toContain("Aguardando");
  expect(screen.getByRole("status").textContent).toContain("1 de 2 com resultado");
  await tick(700);
  expect(rowsText()[1]).toContain("Sem permissão");
  expect(screen.getByRole("status").textContent).toBe(
    "Concluído: 1 excluído(s), 0 em andamento, 0 não enviado(s) e 1 com problema, de 2.",
  );
  expect(screen.getByRole("note").textContent).toContain("não é desfeito automaticamente");
  // Done: released, and polling stopped.
  expect(releases).toEqual(["batch-1"]);
  const polled = invoke.mock.calls.filter(([command]) => command === "delete_batch_poll").length;
  await tick(5000);
  expect(invoke.mock.calls.filter(([command]) => command === "delete_batch_poll")).toHaveLength(
    polled,
  );
  // Poll arguments continue from where the last one ended.
  const afters = invoke.mock.calls
    .filter(([command]) => command === "delete_batch_poll")
    .map(([, args]) => args.after);
  expect(afters).toEqual([0, 1]);
});

it("stopping asks the backend to end the batch before the next item, and skipped items are said", async () => {
  polls = [
    { results: [result(0, "a", "deleted")], done: false },
    () => ({
      results: [result(1, "b", "skipped"), result(2, "c", "skipped")],
      done: true,
      cancelled: true,
    }),
  ];
  open();
  await click("Excluir em lote…");
  pick("a", "b", "c");
  await click("Revisar exclusão…");
  confirmWith("excluir 3");
  await click("Excluir 3 recurso(s) no cluster");
  await click("Interromper");
  expect(cancels).toEqual(["batch-1"]);
  expect(screen.getByRole("status").textContent).toContain("o item em andamento termina");
  expect(
    (screen.getByRole("button", { name: "Interrompendo…" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  await tick(700);
  expect(screen.getByRole("status").textContent).toBe(
    "Concluído (interrompido): 1 excluído(s), 0 em andamento, 2 não enviado(s) e 0 com problema, de 3.",
  );
  const table = screen.getByRole("table", { name: "Resultado por item" });
  expect(table.textContent).toContain("Não enviado");
});

it("an accepted delete that is still in progress is counted apart from a deleted one", async () => {
  polls = [
    {
      results: [result(0, "a", "terminating"), result(1, "b", "deleted")],
      done: true,
    },
  ];
  open();
  await click("Excluir em lote…");
  pick("a", "b");
  await click("Revisar exclusão…");
  confirmWith("excluir 2");
  await click("Excluir 2 recurso(s) no cluster");
  expect(screen.getByRole("status").textContent).toBe(
    "Concluído: 1 excluído(s), 1 em andamento, 0 não enviado(s) e 0 com problema, de 2.",
  );
});

it("a batch the backend refuses stays in the review with its reason", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "delete_batch_start")
      throw "Um lote só pode ter recursos de um único contexto.";
    throw new Error("unexpected " + command);
  });
  open();
  await click("Excluir em lote…");
  pick("a");
  await click("Revisar exclusão…");
  confirmWith("excluir 1");
  await click("Excluir 1 recurso(s) no cluster");
  expect(screen.getByRole("alert").textContent).toContain("único contexto");
  expect(screen.getByRole("group", { name: "Confirmar exclusão em lote" })).toBeTruthy();
  expect(screen.queryByRole("table", { name: "Resultado por item" })).toBeNull();
});

it("a poll that fails ends the follow-up with the reason, and a malformed one is not trusted", async () => {
  polls = ["Lote desconhecido ou encerrado."];
  open();
  await click("Excluir em lote…");
  pick("a");
  await click("Revisar exclusão…");
  confirmWith("excluir 1");
  await click("Excluir 1 recurso(s) no cluster");
  expect(screen.getByRole("alert").textContent).toContain("Lote desconhecido");
  expect(screen.getByRole("status").textContent).toContain("Concluído");
  cleanup();
  polls = [{ results: [result(5, "a", "deleted")], done: true }];
  open();
  await click("Excluir em lote…");
  pick("a");
  await click("Revisar exclusão…");
  confirmWith("excluir 1");
  await click("Excluir 1 recurso(s) no cluster");
  expect(screen.getByRole("alert").textContent).toBe("Não foi possível acompanhar o lote.");
});

it("closing after the end, with or without refreshing, leaves the panel closed", async () => {
  polls = [{ results: [result(0, "a", "deleted")], done: true }];
  open();
  await click("Excluir em lote…");
  pick("a");
  await click("Revisar exclusão…");
  confirmWith("excluir 1");
  await click("Excluir 1 recurso(s) no cluster");
  await click("Atualizar listagem e fechar");
  expect(onFinished).toHaveBeenCalledTimes(1);
  expect(button("Excluir em lote…")).toBeTruthy();
  // The next batch starts from nothing.
  await click("Excluir em lote…");
  expect(screen.getByRole("status").textContent).toContain("0 selecionado(s)");
  await click("Cancelar");
  expect(onFinished).toHaveBeenCalledTimes(1);
});

it("leaving the screen while a batch runs stops it before the next item", async () => {
  polls = [{ results: [], done: false }];
  const view = open();
  await click("Excluir em lote…");
  pick("a", "b");
  await click("Revisar exclusão…");
  confirmWith("excluir 2");
  await click("Excluir 2 recurso(s) no cluster");
  view.unmount();
  expect(cancels).toEqual(["batch-1"]);
  const polled = invoke.mock.calls.filter(([command]) => command === "delete_batch_poll").length;
  await tick(5000);
  expect(invoke.mock.calls.filter(([command]) => command === "delete_batch_poll")).toHaveLength(
    polled,
  );
});

it("works in a development build that mounts every component twice", async () => {
  polls = [{ results: [result(0, "a", "deleted")], done: true }];
  open(rows, true);
  await click("Excluir em lote…");
  pick("a");
  await click("Revisar exclusão…");
  confirmWith("excluir 1");
  await click("Excluir 1 recurso(s) no cluster");
  expect(screen.getByRole("status").textContent).toContain("Concluído");
});
