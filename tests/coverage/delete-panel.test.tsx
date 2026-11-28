// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeletePanel } from "../../src/components/DeletePanel";
import type { ApplyOutcome, ResourceRef } from "../../src/types";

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
const outcome = (
  state: ApplyOutcome["state"],
  changes: Partial<ApplyOutcome> = {},
): ApplyOutcome => ({
  state,
  message: "mensagem do servidor",
  details: [],
  resourceVersion: null,
  ...changes,
});

let answers: Array<ApplyOutcome | string>;
let sent: Array<Record<string, unknown>>;
const onReload = vi.fn();

beforeEach(() => {
  invoke.mockReset();
  onReload.mockReset();
  answers = [outcome("deleted", { message: "Excluído: o servidor confirmou a remoção." })];
  sent = [];
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command !== "delete_resource") throw new Error("unexpected " + command);
    sent.push(args);
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (typeof next === "string") throw next;
    return next;
  });
});
afterEach(cleanup);

const open = (target: ResourceRef = reference, strict = false) => {
  const panel = <DeletePanel reference={target} contextLabel="prod-eks" onReload={onReload} />;
  return render(strict ? <StrictMode>{panel}</StrictMode> : panel);
};
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(button(name));
  });
};
const typeName = (value: string) =>
  fireEvent.change(screen.getByLabelText("Confirmar nome do recurso"), { target: { value } });

it("states what the delete does and does not do, and sends nothing until confirmed", () => {
  open();
  expect(screen.getByText(/precondição de UID/)).toBeTruthy();
  expect(screen.getByText(/Não há exclusão forçada/)).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.queryByRole("group", { name: "Confirmar exclusão" })).toBeNull();
});

it("the confirmation names every part of the target and needs the name typed back", async () => {
  open();
  await click("Excluir…");
  const confirm = screen.getByRole("group", { name: "Confirmar exclusão" });
  for (const part of ["deployments", "web", "prod-eks", "team-a", "apps/v1", "uid-1"]) {
    expect(confirm.textContent).toContain(part);
  }
  const send = button("Excluir no cluster");
  expect(send.disabled).toBe(true);
  for (const wrong of ["", "WEB", "web ", " web", "we", "webs", "team-a/web"]) {
    typeName(wrong);
    expect(send.disabled, JSON.stringify(wrong)).toBe(true);
  }
  typeName("web");
  expect(send.disabled).toBe(false);
  await click("Excluir no cluster");
  expect(sent).toEqual([{ reference, confirmation: "web" }]);
  expect(screen.getByRole("alert").textContent).toContain("Excluído");
  expect(screen.getByText(/Atualize a listagem/)).toBeTruthy();
  // It is gone: nothing more to delete.
  expect(button("Excluir…").disabled).toBe(true);
  expect(screen.queryByRole("group", { name: "Confirmar exclusão" })).toBeNull();
});

it("cancelling, or reopening, sends nothing and starts from an empty field", async () => {
  open();
  await click("Excluir…");
  typeName("web");
  await click("Cancelar");
  expect(sent).toEqual([]);
  await click("Excluir…");
  expect((screen.getByLabelText("Confirmar nome do recurso") as HTMLInputElement).value).toBe("");
  expect(button("Excluir no cluster").disabled).toBe(true);
});

it("a namespace or a CRD also needs an acknowledgement, and says what goes with it", async () => {
  for (const [resource, group, text] of [
    ["namespaces", "", "apaga TODOS os recursos"],
    ["customresourcedefinitions", "apiextensions.k8s.io", "TODAS as instâncias"],
  ]) {
    const view = open({ ...reference, resource, group, namespace: null, version: "v1" });
    await click("Excluir…");
    expect(screen.getByRole("note").textContent).toContain(text);
    typeName("web");
    expect(button("Excluir no cluster").disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(button("Excluir no cluster").disabled).toBe(false);
    // The acknowledgement alone is not enough without the name.
    typeName("other");
    expect(button("Excluir no cluster").disabled).toBe(true);
    view.unmount();
  }
});

it("other kinds with consequences warn without an extra step", async () => {
  for (const [resource, text] of [
    ["persistentvolumeclaims", "apagar os dados"],
    ["secrets", "podem falhar"],
    ["nodes", "remove do cluster"],
  ]) {
    const view = open({ ...reference, resource, group: "" });
    await click("Excluir…");
    expect(screen.getByRole("note").textContent).toContain(text);
    expect(screen.queryByRole("checkbox")).toBeNull();
    typeName("web");
    expect(button("Excluir no cluster").disabled).toBe(false);
    view.unmount();
  }
  // A Deployment has no special warning.
  open();
  await click("Excluir…");
  expect(screen.queryByRole("note")).toBeNull();
});

it("an accepted delete that leaves the object is said to be in progress, with its finalizers", async () => {
  answers = [
    outcome("terminating", {
      message: "Exclusão aceita, mas o objeto ainda existe.",
      details: [{ field: "kubernetes.io/pvc-protection", message: "" }],
    }),
  ];
  open();
  await click("Excluir…");
  typeName("web");
  await click("Excluir no cluster");
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("Exclusão em andamento");
  expect(alert.textContent).toContain("kubernetes.io/pvc-protection");
  expect(alert.textContent).not.toContain("Excluído.");
  expect(button("Excluir…").disabled).toBe(false);
});

it("a recreated, missing or unknown result is shown as such and offers the reload", async () => {
  for (const [state, reload] of [
    ["replaced", true],
    ["gone", true],
    ["unknown", true],
    ["denied", false],
    ["failed", false],
  ] as const) {
    answers = [outcome(state)];
    onReload.mockClear();
    const view = open();
    await click("Excluir…");
    typeName("web");
    await click("Excluir no cluster");
    expect(screen.getByRole("alert").className).toContain("editor__outcome--" + state);
    const offered = screen.queryByRole("button", { name: "Recarregar o recurso" });
    expect(Boolean(offered), state).toBe(reload);
    expect(screen.queryByText(/Atualize a listagem/)).toBeNull();
    // Nothing was deleted by this attempt, so it can be tried again.
    expect(button("Excluir…").disabled).toBe(false);
    view.unmount();
  }
});

it("a refusal from the app is shown, and a double click sends one delete", async () => {
  answers = ["Já há uma escrita em andamento neste recurso. Aguarde o resultado."];
  open();
  await click("Excluir…");
  typeName("web");
  await act(async () => {
    fireEvent.click(button("Excluir no cluster"));
    fireEvent.click(button("Excluir no cluster"));
  });
  expect(sent).toHaveLength(1);
  expect(screen.getByRole("alert").textContent).toContain("em andamento");
  expect(screen.queryByRole("group", { name: "Confirmar exclusão" })).toBeNull();
});

it("locks the form while the request is in flight", async () => {
  let release: (value: ApplyOutcome) => void = () => {};
  invoke.mockImplementation(
    async () => new Promise<ApplyOutcome>((resolve) => (release = resolve)),
  );
  open();
  await click("Excluir…");
  typeName("web");
  await act(async () => {
    fireEvent.click(button("Excluir no cluster"));
  });
  expect(button("Enviando…").disabled).toBe(true);
  expect(button("Cancelar").disabled).toBe(true);
  expect((screen.getByLabelText("Confirmar nome do recurso") as HTMLInputElement).disabled).toBe(
    true,
  );
  await act(async () => release(outcome("deleted")));
  expect(screen.getByRole("alert").textContent).toContain("Excluído");
});

it("works in a development build that mounts every component twice", async () => {
  open(reference, true);
  await click("Excluir…");
  typeName("web");
  await click("Excluir no cluster");
  expect(screen.getByRole("alert").textContent).toContain("Excluído");
});
