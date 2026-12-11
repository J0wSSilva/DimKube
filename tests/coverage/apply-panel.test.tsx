// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import { ResourceEditor } from "../../src/components/ResourceEditor";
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
const EDITED = ORIGINAL + "spec:\n  replicas: 5\n";

const review = (changes: Partial<EditReview> = {}): EditReview => ({
  valid: true,
  changed: true,
  issues: [],
  changes: [
    { path: "spec.replicas", op: "added", before: null, after: "5", masked: false, ignored: false },
    { path: "status.x", op: "added", before: null, after: "1", masked: false, ignored: true },
  ],
  changesTruncated: false,
  sensitive: false,
  ...changes,
});
const outcome = (
  state: ApplyOutcome["state"],
  changes: Partial<ApplyOutcome> = {},
): ApplyOutcome => ({
  state,
  message: "mensagem do servidor",
  details: [],
  resourceVersion: state === "applied" ? "101" : null,
  ...changes,
});

let reviews: EditReview | ((edited: string) => EditReview);
let applies: Array<{ dryRun: boolean; forceConflicts: boolean; edited: string }>;
let answers: Array<ApplyOutcome | string | ((dryRun: boolean) => unknown)>;
let onApplied: Mock<(outcome: ApplyOutcome) => void>;
let onReload: Mock<() => void>;
let onClose: Mock<() => void>;

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  reviews = review();
  applies = [];
  answers = [];
  onApplied = vi.fn();
  onReload = vi.fn();
  onClose = vi.fn();
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command === "review_edit") {
      return typeof reviews === "function" ? reviews(args.edited as string) : reviews;
    }
    if (command === "apply_edit") {
      applies.push({
        dryRun: args.dryRun as boolean,
        forceConflicts: args.forceConflicts as boolean,
        edited: args.edited as string,
      });
      expect(args.reference).toEqual(reference);
      expect(args.original).toBe(ORIGINAL);
      const next = answers.shift();
      const value = typeof next === "function" ? await next(args.dryRun as boolean) : next;
      if (typeof value === "string") throw value;
      return value;
    }
    throw new Error("unexpected " + command);
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const open = (secret = false) =>
  render(
    <ResourceEditor
      reference={reference}
      original={ORIGINAL}
      secret={secret}
      contextLabel="prod-eks"
      onClose={onClose}
      onApplied={onApplied}
      onReload={onReload}
    />,
  );
const field = () => screen.getByLabelText("Editor de YAML") as HTMLTextAreaElement;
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

it("offers the server only for a text that is valid and has changes to send", async () => {
  open();
  expect(screen.queryByLabelText("Aplicação no cluster")).toBeNull();
  reviews = review({
    valid: false,
    changed: false,
    issues: [{ severity: "error", code: "syntax", message: "x", line: 1, column: 1, path: null }],
    changes: [],
  });
  await type("a: [");
  expect(screen.queryByLabelText("Aplicação no cluster")).toBeNull();
  reviews = review({ changed: false, changes: [] });
  await type(ORIGINAL + "# only a comment\n");
  expect(screen.queryByLabelText("Aplicação no cluster")).toBeNull();
  reviews = review();
  await type(EDITED);
  expect(screen.getByLabelText("Aplicação no cluster")).toBeTruthy();
  expect(screen.getByText(/dimkube/)).toBeTruthy();
  expect(button("Aplicar…").disabled).toBe(true);
  expect(screen.getByText(/depois que o servidor aceitar este texto/)).toBeTruthy();
  expect(applies).toEqual([]);
});

it("applying needs a dry-run of this very text, then a confirmation naming the target", async () => {
  answers = [outcome("valid"), outcome("applied")];
  open();
  await type(EDITED);
  await click("Validar no servidor (dry-run)");
  expect(applies).toEqual([{ dryRun: true, forceConflicts: false, edited: EDITED }]);
  expect(screen.getByText(/Aceito pelo servidor/)).toBeTruthy();
  expect(button("Aplicar…").disabled).toBe(false);
  // Asking to apply writes nothing: the confirmation comes first and names the target.
  await click("Aplicar…");
  expect(applies).toHaveLength(1);
  const confirm = screen.getByRole("group", { name: "Confirmar aplicação" });
  const text = confirm.textContent!;
  for (const part of ["1", "alteração(ões)", "deployments", "web", "prod-eks", "team-a", "uid-1"]) {
    expect(text).toContain(part);
  }
  // Cancelling sends nothing.
  await click("Cancelar");
  expect(screen.queryByRole("group", { name: "Confirmar aplicação" })).toBeNull();
  expect(applies).toHaveLength(1);
  await click("Aplicar…");
  await click("Aplicar no cluster");
  expect(applies).toEqual([
    { dryRun: true, forceConflicts: false, edited: EDITED },
    { dryRun: false, forceConflicts: false, edited: EDITED },
  ]);
  expect(onApplied).toHaveBeenCalledTimes(1);
  expect(onApplied.mock.calls[0][0]).toMatchObject({ state: "applied", resourceVersion: "101" });
});

it("changing the text forgets what the server said about the old one", async () => {
  answers = [outcome("valid")];
  open();
  await type(EDITED);
  await click("Validar no servidor (dry-run)");
  expect(button("Aplicar…").disabled).toBe(false);
  await type(EDITED + "# more\n");
  expect(screen.queryByText(/Aceito pelo servidor/)).toBeNull();
  expect(button("Aplicar…").disabled).toBe(true);
});

it("a conflict is shown with its fields and nothing is forced unless chosen with a checkbox", async () => {
  answers = [
    outcome("valid"),
    outcome("conflict", {
      message: "Outro gerenciador controla campos que você alterou. Nada foi gravado.",
      details: [{ field: ".spec.replicas", message: 'conflict with "helm"' }],
    }),
    outcome("applied"),
  ];
  open();
  await type(EDITED);
  await click("Validar no servidor (dry-run)");
  await click("Aplicar…");
  await click("Aplicar no cluster");
  expect(applies[1]).toEqual({ dryRun: false, forceConflicts: false, edited: EDITED });
  expect(onApplied).not.toHaveBeenCalled();
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("Conflito de propriedade de campos");
  expect(within(alert).getByText(".spec.replicas")).toBeTruthy();
  expect(alert.textContent).toContain('conflict with "helm"');
  // Taking over is a separate, deliberate step.
  const takeOver = button("Aplicar assumindo a propriedade");
  expect(takeOver.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  expect(takeOver.disabled).toBe(false);
  await click("Aplicar assumindo a propriedade");
  expect(applies[2]).toEqual({ dryRun: false, forceConflicts: true, edited: EDITED });
  expect(applies.filter((call) => call.forceConflicts)).toHaveLength(1);
  expect(onApplied).toHaveBeenCalledTimes(1);
});

it("a stale, recreated, gone or unknown result offers to reload; a plain failure does not", async () => {
  for (const [state, reload] of [
    ["stale", true],
    ["replaced", true],
    ["gone", true],
    ["unknown", true],
    ["failed", false],
    ["denied", false],
    ["invalid", false],
  ] as const) {
    answers = [outcome("valid"), outcome(state)];
    onReload.mockClear();
    const view = open();
    await type(EDITED);
    await click("Validar no servidor (dry-run)");
    await click("Aplicar…");
    await click("Aplicar no cluster");
    const shown = screen.getByRole("alert");
    expect(shown.className).toContain("editor__outcome--" + state);
    const offered = screen.queryByRole("button", { name: "Recarregar o recurso" });
    expect(Boolean(offered), state).toBe(reload);
    if (offered) {
      fireEvent.click(offered);
      expect(onReload).toHaveBeenCalledTimes(1);
    }
    expect(onApplied).not.toHaveBeenCalled();
    view.unmount();
  }
});

it("an unknown result is never worded as success or as a failure to write", async () => {
  answers = [
    outcome("valid"),
    outcome("unknown", {
      message:
        "O resultado é desconhecido: a conexão falhou ou o tempo acabou durante o envio. Recarregue o recurso para conferir o que foi gravado.",
    }),
  ];
  open();
  await type(EDITED);
  await click("Validar no servidor (dry-run)");
  await click("Aplicar…");
  await click("Aplicar no cluster");
  const text = screen.getByRole("alert").textContent!;
  expect(text).toContain("Resultado desconhecido");
  expect(text).not.toContain("Aplicado.");
  expect(text).not.toContain("Nada foi gravado");
});

it("while a request is in flight everything that could lose it is locked, and a double click sends one", async () => {
  let release: (value: ApplyOutcome) => void = () => {};
  answers = [() => new Promise<ApplyOutcome>((resolve) => (release = resolve))];
  open();
  await type(EDITED);
  await act(async () => {
    fireEvent.click(button("Validar no servidor (dry-run)"));
    fireEvent.click(button("Validar no servidor (dry-run)"));
  });
  expect(applies).toHaveLength(1);
  expect(button("Enviando…").disabled).toBe(true);
  expect(button("Fechar editor").disabled).toBe(true);
  expect(button("Descartar alterações").disabled).toBe(true);
  expect(field().readOnly).toBe(true);
  await act(async () => release(outcome("valid")));
  expect(button("Fechar editor").disabled).toBe(false);
  expect(field().readOnly).toBe(false);
});

it("a refusal from the app is shown as such, and a malformed answer is never taken for a result", async () => {
  answers = ["Já há uma escrita em andamento neste recurso. Aguarde o resultado."];
  open();
  await type(EDITED);
  await click("Validar no servidor (dry-run)");
  expect(screen.getByRole("alert").textContent).toContain("Já há uma escrita em andamento");
  expect(button("Aplicar…").disabled).toBe(true);
  // A dry-run answered as "applied" is a contract violation: not shown as written.
  answers = [outcome("applied")];
  await click("Validar no servidor (dry-run)");
  expect(screen.getByRole("alert").textContent).toBe("Não foi possível concluir a operação.");
  expect(screen.queryByText("Aplicado.")).toBeNull();
  expect(button("Aplicar…").disabled).toBe(true);
  expect(onApplied).not.toHaveBeenCalled();
});

it("an apply answered as only validated is not taken for a write", async () => {
  answers = [outcome("valid"), outcome("valid")];
  open();
  await type(EDITED);
  await click("Validar no servidor (dry-run)");
  await click("Aplicar…");
  await click("Aplicar no cluster");
  expect(screen.getByRole("alert").textContent).toBe("Não foi possível concluir a operação.");
  expect(onApplied).not.toHaveBeenCalled();
});

it("a Secret's outcome shows the fields the server named and no text of its own", async () => {
  reviews = review({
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
  answers = [outcome("invalid", { details: [{ field: "data[password]", message: "" }] })];
  open(true);
  await type(EDITED);
  await click("Validar no servidor (dry-run)");
  const alert = screen.getByRole("alert");
  expect(within(alert).getByText("data[password]")).toBeTruthy();
  expect(alert.textContent).not.toContain("c2VjcmV0");
});

it("an answer that arrives after the editor is gone does not apply anything on screen", async () => {
  let release: (value: ApplyOutcome) => void = () => {};
  answers = [() => new Promise<ApplyOutcome>((resolve) => (release = resolve))];
  const view = open();
  await type(EDITED);
  await act(async () => {
    fireEvent.click(button("Validar no servidor (dry-run)"));
  });
  view.unmount();
  await act(async () => release(outcome("valid")));
  expect(onApplied).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("Aceito pelo servidor");
});

it("nothing is written for the user typing, validating or cancelling: only apply_edit with dryRun false writes", async () => {
  answers = [outcome("valid")];
  open();
  await type(EDITED);
  await click("Validar no servidor (dry-run)");
  await click("Aplicar…");
  await click("Cancelar");
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "apply_edit").every(([, a]) => a.dryRun)).toBe(
    true,
  );
  expect(applies.some((call) => !call.dryRun)).toBe(false);
});

it("works in a development build, which mounts, unmounts and mounts every component again", async () => {
  answers = [outcome("valid")];
  render(
    <StrictMode>
      <ResourceEditor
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
  await type(EDITED);
  await click("Validar no servidor (dry-run)");
  expect(screen.getByText(/Aceito pelo servidor/)).toBeTruthy();
  expect(button("Aplicar…").disabled).toBe(false);
});
