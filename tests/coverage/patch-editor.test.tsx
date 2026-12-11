// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import { PatchEditor } from "../../src/components/PatchEditor";
import type { ApplyOutcome, EditReview, ResourceRef } from "../../src/types";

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
const ORIGINAL = "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n";
const PATCH = "spec:\n  replicas: 5\n";

const review = (extra: Partial<EditReview> = {}): EditReview => ({
  valid: true,
  changed: true,
  issues: [],
  changes: [
    {
      path: "spec.replicas",
      op: "changed",
      before: "2",
      after: "5",
      masked: false,
      ignored: false,
    },
  ],
  changesTruncated: false,
  sensitive: false,
  ...extra,
});
const outcome = (
  state: ApplyOutcome["state"],
  extra: Partial<ApplyOutcome> = {},
): ApplyOutcome => ({
  state,
  message: "mensagem do servidor",
  details: [],
  resourceVersion: state === "applied" ? "101" : null,
  ...extra,
});

type Sent = { dryRun: boolean; patch: string; strategy: string; original: string };
let reviews: Array<{ patch: string; strategy: string; original: string }>;
let sends: Sent[];
let reviewAnswer: (patch: string) => unknown;
let answers: Array<ApplyOutcome | string>;
let onApplied: Mock<(outcome: ApplyOutcome) => void>;
let onReload: Mock<() => void>;
let onClose: Mock<() => void>;

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  reviews = [];
  sends = [];
  reviewAnswer = () => review();
  answers = [];
  onApplied = vi.fn();
  onReload = vi.fn();
  onClose = vi.fn();
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command === "review_patch") {
      expect(args.reference).toEqual(reference);
      reviews.push({
        patch: args.patch as string,
        strategy: args.strategy as string,
        original: args.original as string,
      });
      const value = await reviewAnswer(args.patch as string);
      if (typeof value === "string") throw value;
      return value;
    }
    if (command === "apply_patch") {
      expect(args.reference).toEqual(reference);
      sends.push({
        dryRun: args.dryRun as boolean,
        patch: args.patch as string,
        strategy: args.strategy as string,
        original: args.original as string,
      });
      const next = answers.shift();
      if (typeof next === "string") throw next;
      return next;
    }
    throw new Error("unexpected " + command);
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const open = (original = ORIGINAL, secret = false) =>
  render(
    <PatchEditor
      reference={reference}
      original={original}
      secret={secret}
      contextLabel="prod-eks"
      onClose={onClose}
      onApplied={onApplied}
      onReload={onReload}
    />,
  );
const field = () => screen.getByLabelText("Editor de patch") as HTMLTextAreaElement;
const flush = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
const type = async (value: string) => {
  fireEvent.change(field(), { target: { value } });
  await flush();
};
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(button(name));
  });
};
const radio = (name: RegExp) => screen.getByRole("radio", { name }) as HTMLInputElement;

it("starts empty with the merge patch chosen and asks nothing of the backend", async () => {
  open();
  expect(screen.getByText("Escreva o patch com os campos que quer alterar.")).toBeTruthy();
  expect(radio(/Merge patch/).checked).toBe(true);
  expect(radio(/Strategic/).checked).toBe(false);
  expect(button("Limpar patch").disabled).toBe(true);
  expect(screen.queryByLabelText("Aplicação do patch")).toBeNull();
  await flush();
  expect(reviews).toEqual([]);
  expect(screen.getByText(/O texto do patch não é gravado/)).toBeTruthy();
});

it("reviews the patch field by field against the loaded object and offers the server for a valid one", async () => {
  open();
  await type(PATCH);
  expect(reviews).toEqual([{ patch: PATCH, strategy: "merge", original: ORIGINAL }]);
  expect(screen.getByText("Válido, com 1 campo(s) alterado(s).")).toBeTruthy();
  const table = screen.getByLabelText("Campos do patch");
  expect(table.textContent).toContain("spec.replicas");
  expect(table.textContent).toContain("Alterado");
  expect(table.textContent).toContain("25");
  expect(screen.getByLabelText("Aplicação do patch")).toBeTruthy();
  expect(button("Aplicar patch…").disabled).toBe(true);
  expect(sends).toEqual([]);
});

it("changing the type of patch reviews again with it and forgets the dry-run", async () => {
  answers = [outcome("valid"), outcome("valid")];
  open();
  await type(PATCH);
  await click("Validar no servidor (dry-run)");
  expect(button("Aplicar patch…").disabled).toBe(false);
  fireEvent.click(radio(/Strategic/));
  await flush();
  expect(reviews[reviews.length - 1]?.strategy).toBe("strategic");
  expect(button("Aplicar patch…").disabled).toBe(true);
  await click("Validar no servidor (dry-run)");
  expect(sends.map((sent) => sent.strategy)).toEqual(["merge", "strategic"]);
  expect(screen.getByText(/O servidor combina listas por chave/)).toBeTruthy();
});

it("patching needs a dry-run of this very patch, then a confirmation naming the target and the type of patch", async () => {
  answers = [outcome("valid"), outcome("applied")];
  open();
  await type(PATCH);
  await click("Validar no servidor (dry-run)");
  expect(sends).toEqual([{ dryRun: true, patch: PATCH, strategy: "merge", original: ORIGINAL }]);
  expect(screen.getByText(/Aceito pelo servidor/)).toBeTruthy();
  await click("Aplicar patch…");
  expect(sends).toHaveLength(1);
  const confirm = screen.getByRole("group", { name: "Confirmar patch" });
  for (const part of [
    "1",
    "campo(s)",
    "deployments",
    "web",
    "prod-eks",
    "team-a",
    "uid-1",
    "Merge patch",
  ]) {
    expect(confirm.textContent).toContain(part);
  }
  await click("Cancelar");
  expect(screen.queryByRole("group", { name: "Confirmar patch" })).toBeNull();
  expect(sends).toHaveLength(1);
  await click("Aplicar patch…");
  await click("Aplicar patch no cluster");
  expect(sends[1]).toEqual({ dryRun: false, patch: PATCH, strategy: "merge", original: ORIGINAL });
  expect(onApplied).toHaveBeenCalledTimes(1);
  expect(onApplied.mock.calls[0][0]).toMatchObject({ state: "applied", resourceVersion: "101" });
});

it("a patch that changes nothing is valid but is not offered to the server", async () => {
  reviewAnswer = () => review({ changed: false, changes: [] });
  open();
  await type("spec:\n  replicas: 2\n");
  expect(screen.getByText("Válido, mas o patch não altera nada no objeto carregado.")).toBeTruthy();
  expect(screen.queryByLabelText("Aplicação do patch")).toBeNull();
});

it("a patch with errors names them and never reaches the server", async () => {
  reviewAnswer = () =>
    review({
      valid: false,
      changed: false,
      issues: [
        {
          severity: "error",
          code: "resource-version",
          message: "metadata.resourceVersion é a precondição que o app define.",
          line: null,
          column: null,
          path: "metadata.resourceVersion",
        },
        {
          severity: "warning",
          code: "list-merge",
          message: "Em merge patch, uma lista enviada substitui a lista inteira do servidor.",
          line: null,
          column: null,
          path: null,
        },
      ],
      changes: [],
    });
  open();
  await type("metadata:\n  resourceVersion: '1'\n");
  expect(screen.getByText("1 erro(s): corrija antes de seguir.")).toBeTruthy();
  expect(screen.getByLabelText("Problemas do patch").textContent).toContain("precondição");
  expect(screen.getByLabelText("Problemas do patch").textContent).toContain("substitui a lista");
  expect(field().getAttribute("aria-invalid")).toBe("true");
  expect(screen.queryByLabelText("Aplicação do patch")).toBeNull();
  expect(sends).toEqual([]);
});

it("a conflict never offers to take fields over: a patch is never forced", async () => {
  answers = [
    outcome("valid"),
    outcome("conflict", { message: "Conflito.", details: [{ field: ".spec", message: "x" }] }),
  ];
  open();
  await type(PATCH);
  await click("Validar no servidor (dry-run)");
  await click("Aplicar patch…");
  await click("Aplicar patch no cluster");
  expect(screen.getByRole("alert").textContent).toContain("Conflito");
  expect(screen.queryByText(/Aplicar assumindo a propriedade/)).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(onApplied).not.toHaveBeenCalled();
});

it("an object that changed meanwhile can be loaded again from the result", async () => {
  answers = [outcome("valid"), outcome("stale", { message: "O recurso mudou." })];
  open();
  await type(PATCH);
  await click("Validar no servidor (dry-run)");
  await click("Aplicar patch…");
  await click("Aplicar patch no cluster");
  expect(screen.getByRole("alert").textContent).toContain("O recurso mudou no cluster");
  await click("Recarregar o recurso");
  expect(onReload).toHaveBeenCalledTimes(1);
  expect(onApplied).not.toHaveBeenCalled();
});

it("a failure and an unknown result are shown as what they are", async () => {
  answers = ["Já há uma escrita em andamento neste recurso. Aguarde o resultado."];
  open();
  await type(PATCH);
  await click("Validar no servidor (dry-run)");
  expect(screen.getByRole("alert").textContent).toContain("Já há uma escrita em andamento");
  answers = [outcome("valid"), outcome("unknown", { message: "O resultado é desconhecido." })];
  await type(PATCH + "# again\n");
  await click("Validar no servidor (dry-run)");
  await click("Aplicar patch…");
  await click("Aplicar patch no cluster");
  expect(screen.getByRole("alert").textContent).toContain("Resultado desconhecido");
  expect(onApplied).not.toHaveBeenCalled();
});

it("a reload under the patch keeps the version it started from until asked", async () => {
  const newer = ORIGINAL + "# newer\n";
  const { rerender } = open();
  await type(PATCH);
  rerender(
    <PatchEditor
      reference={reference}
      original={newer}
      secret={false}
      contextLabel="prod-eks"
      onClose={onClose}
      onApplied={onApplied}
      onReload={onReload}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("a revisão usa a versão do início");
  expect(reviews.every((sent) => sent.original === ORIGINAL)).toBe(true);
  fireEvent.click(button("Usar a versão atual"));
  await flush();
  expect(reviews[reviews.length - 1]?.original).toBe(newer);
  expect(field().value).toBe(PATCH);
  expect(screen.queryByText(/a revisão usa a versão do início/)).toBeNull();
});

it("a Secret's patch says its values are not shown, and masked ones are not", async () => {
  reviewAnswer = () =>
    review({
      sensitive: true,
      changes: [
        {
          path: "data.password",
          op: "changed",
          before: null,
          after: null,
          masked: true,
          ignored: false,
        },
      ],
    });
  open(ORIGINAL, true);
  expect(screen.getByText(/Os valores do Secret não são gravados/)).toBeTruthy();
  await type("data:\n  password: VE9Q\n");
  expect(screen.getAllByText("valor oculto")).toHaveLength(2);
  expect(document.body.textContent).not.toContain('"VE9Q"');
  expect(localStorage.length).toBe(0);
});

it("a review that fails or is not the contract's shape is not trusted", async () => {
  reviewAnswer = () => "Não foi possível revisar o patch.";
  open();
  await type(PATCH);
  expect(
    screen.getByText("Não foi possível revisar o patch.", { selector: "[role=status]" }),
  ).toBeTruthy();
  reviewAnswer = () => review({ valid: false });
  await type(PATCH + "# x\n");
  expect(
    screen.getByText("Não foi possível revisar o patch.", { selector: "[role=status]" }),
  ).toBeTruthy();
  expect(screen.queryByLabelText("Aplicação do patch")).toBeNull();
});

it("a patch over 1 MiB is not even sent to the review", async () => {
  open();
  await type("a".repeat(1024 * 1024 + 1));
  expect(screen.getByText("O patch excede 1 MiB e não pode ser revisado.")).toBeTruthy();
  expect(reviews).toEqual([]);
});

it("closing and clearing are blocked while a request is in flight", async () => {
  let release: (value: unknown) => void = () => {};
  invoke.mockImplementation(async (command: string) => {
    if (command === "review_patch") return review();
    if (command === "apply_patch") {
      return new Promise((resolve) => (release = resolve));
    }
    throw new Error("unexpected " + command);
  });
  open();
  await type(PATCH);
  await act(async () => {
    fireEvent.click(button("Validar no servidor (dry-run)"));
  });
  expect(button("Fechar patch").disabled).toBe(true);
  expect(button("Limpar patch").disabled).toBe(true);
  expect(field().readOnly).toBe(true);
  expect(radio(/Merge patch/).matches(":disabled")).toBe(true);
  await act(async () => {
    release(outcome("valid"));
  });
  expect(button("Fechar patch").disabled).toBe(false);
  fireEvent.click(button("Limpar patch"));
  expect(field().value).toBe("");
  fireEvent.click(button("Fechar patch"));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("an answer that arrives after the editor closed is dropped", async () => {
  let release: (value: unknown) => void = () => {};
  reviewAnswer = () => new Promise((resolve) => (release = resolve));
  const { unmount } = open();
  await type(PATCH);
  unmount();
  await act(async () => {
    release(review());
  });
  expect(localStorage.length).toBe(0);
});

it("works in StrictMode, where the effects mount, unmount and mount again", async () => {
  answers = [outcome("valid"), outcome("applied")];
  render(
    <StrictMode>
      <PatchEditor
        reference={reference}
        original={ORIGINAL}
        secret={false}
        contextLabel="prod-eks"
        onClose={onClose}
        onApplied={onApplied}
        onReload={onReload}
      />
    </StrictMode>,
  );
  await type(PATCH);
  await click("Validar no servidor (dry-run)");
  await click("Aplicar patch…");
  await click("Aplicar patch no cluster");
  expect(onApplied).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Enviando…")).toBeNull();
});
