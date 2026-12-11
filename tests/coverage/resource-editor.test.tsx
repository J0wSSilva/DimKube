// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResourceEditor } from "../../src/components/ResourceEditor";
import type { EditReview, ResourceRef } from "../../src/types";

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

const clean: EditReview = {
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
    {
      path: "metadata.labels.tier",
      op: "added",
      before: null,
      after: '"front"',
      masked: false,
      ignored: false,
    },
    {
      path: "status.readyReplicas",
      op: "removed",
      before: "1",
      after: null,
      masked: false,
      ignored: true,
    },
  ],
  changesTruncated: false,
  sensitive: false,
};

let reviews: Array<{ original: string; edited: string }>;
let answer: (edited: string) => unknown;

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  reviews = [];
  answer = () => clean;
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command !== "review_edit") throw new Error("unexpected " + command);
    reviews.push({ original: args.original as string, edited: args.edited as string });
    const value = await answer(args.edited as string);
    if (typeof value === "string") throw value;
    return value;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const open = (props: Partial<Parameters<typeof ResourceEditor>[0]> = {}) =>
  render(
    <ResourceEditor
      reference={reference}
      original={ORIGINAL}
      secret={false}
      contextLabel="Local"
      onClose={() => {}}
      onApplied={() => {}}
      onReload={() => {}}
      {...props}
    />,
  );
const field = () => screen.getByLabelText("Editor de YAML") as HTMLTextAreaElement;
const type = async (value: string) => {
  fireEvent.change(field(), { target: { value } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
};

it("opens with the loaded text, says nothing was sent and does not review an untouched text", async () => {
  open();
  expect(field().value).toBe(ORIGINAL);
  expect(screen.getByText(/Nada é enviado ao cluster/)).toBeTruthy();
  expect(screen.getByText(/O texto editado não é gravado/)).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Sem alterações.");
  expect(field().getAttribute("spellcheck")).toBe("false");
  expect(
    (screen.getByRole("button", { name: "Descartar alterações" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(invoke).not.toHaveBeenCalled();
});

it("reviews after a pause in typing, once, with the loaded and the edited text", async () => {
  open();
  fireEvent.change(field(), { target: { value: ORIGINAL + "x: 1\n" } });
  fireEvent.change(field(), { target: { value: ORIGINAL + "x: 12\n" } });
  fireEvent.change(field(), { target: { value: ORIGINAL + "x: 123\n" } });
  expect(screen.getByRole("status").textContent).toBe("Revisando…");
  expect(invoke).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(reviews).toEqual([{ original: ORIGINAL, edited: ORIGINAL + "x: 123\n" }]);
  expect(invoke).toHaveBeenCalledWith("review_edit", {
    reference,
    original: ORIGINAL,
    edited: ORIGINAL + "x: 123\n",
  });
  expect(screen.getByRole("status").textContent).toBe("Válido, com 2 alteração(ões).");
});

it("lists the changes, marks what has no effect and never shows a hidden value", async () => {
  open();
  await type(ORIGINAL + "spec:\n  replicas: 5\n");
  const table = screen.getByRole("table", { name: "Alterações propostas" });
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows.map((row) => row.textContent)).toEqual([
    "spec.replicasAlterado25",
    'metadata.labels.tierAdicionado—"front"',
    "status.readyReplicasRemovido (sem efeito: o cluster controla este campo)1—",
  ]);
  expect(rows[2].className).toContain("editor__ignored");
});

it("masks the values of a Secret and says they are not saved", async () => {
  answer = () => ({
    valid: true,
    changed: true,
    issues: [],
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
    changesTruncated: false,
    sensitive: true,
  });
  open({ secret: true });
  expect(screen.getByText(/Os valores do Secret não são gravados/)).toBeTruthy();
  await type(ORIGINAL + "data:\n  password: c2VjcmV0\n");
  const table = screen.getByRole("table", { name: "Alterações propostas" });
  expect(within(table).getAllByText("valor oculto")).toHaveLength(2);
  expect(table.textContent).not.toContain("c2VjcmV0");
});

it("shows errors first with their position and moves the cursor there", async () => {
  answer = () => ({
    valid: false,
    changed: false,
    issues: [
      {
        severity: "warning",
        code: "immutable",
        message: "Imutável.",
        line: null,
        column: null,
        path: "immutable",
      },
      {
        severity: "error",
        code: "syntax",
        message: "YAML inválido: bad",
        line: 3,
        column: 4,
        path: null,
      },
    ],
    changes: [],
    changesTruncated: false,
    sensitive: false,
  });
  open();
  await type("a: 1\nb: 2\nc: [\nd: 4\n");
  expect(screen.getByRole("status").textContent).toBe("1 erro(s): corrija antes de seguir.");
  expect(field().getAttribute("aria-invalid")).toBe("true");
  const list = screen.getByRole("list", { name: "Problemas do YAML" });
  const items = within(list).getAllByRole("listitem");
  expect(items[0].textContent).toContain("Erro");
  expect(items[1].textContent).toContain("Aviso");
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.click(within(items[0]).getByRole("button", { name: "Linha 3, coluna 4" }));
  // Line 3, column 4 of the typed text.
  expect(field().selectionStart).toBe("a: 1\nb: 2\n".length + 3);
  expect(document.activeElement).toBe(field());
});

it("a late answer for older text never replaces the answer for the newer text", async () => {
  const gates: Array<(review: EditReview) => void> = [];
  answer = () => new Promise<EditReview>((resolve) => gates.push(resolve));
  open();
  await type(ORIGINAL + "a: 1\n");
  await type(ORIGINAL + "a: 2\n");
  expect(gates).toHaveLength(2);
  await act(async () => gates[1]({ ...clean, changes: [{ ...clean.changes[0], path: "second" }] }));
  await act(async () => gates[0]({ ...clean, changes: [{ ...clean.changes[0], path: "first" }] }));
  expect(screen.queryByText("first")).toBeNull();
  expect(screen.getByText("second")).toBeTruthy();
});

it("a review that fails is shown as such and does not keep an old result", async () => {
  open();
  await type(ORIGINAL + "a: 1\n");
  expect(screen.getByRole("table", { name: "Alterações propostas" })).toBeTruthy();
  answer = () => "O YAML carregado não pôde ser lido. Abra o recurso novamente.";
  await type(ORIGINAL + "a: 2\n");
  expect(screen.getByRole("status").textContent).toBe(
    "O YAML carregado não pôde ser lido. Abra o recurso novamente.",
  );
  expect(screen.queryByRole("table")).toBeNull();
  // A malformed answer is a failure too, never a "valid" review.
  answer = () => ({ ...clean, valid: false });
  await type(ORIGINAL + "a: 3\n");
  expect(screen.getByRole("status").textContent).toBe("Não foi possível revisar o YAML.");
});

it("refuses to review a text over 1 MiB without asking the backend", async () => {
  open();
  await type("a: " + "x".repeat(1024 * 1024) + "\n");
  expect(screen.getByRole("status").textContent).toBe(
    "O YAML excede 1 MiB e não pode ser revisado.",
  );
  expect(invoke).not.toHaveBeenCalled();
});

it("discards the edits, and an untouched text again needs no review", async () => {
  open();
  await type(ORIGINAL + "a: 1\n");
  fireEvent.click(screen.getByRole("button", { name: "Descartar alterações" }));
  expect(field().value).toBe(ORIGINAL);
  expect(screen.getByRole("status").textContent).toBe("Sem alterações.");
  expect(screen.queryByRole("table")).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("notes a cut list of changes", async () => {
  answer = () => ({ ...clean, changesTruncated: true });
  open();
  await type(ORIGINAL + "a: 1\n");
  expect(screen.getByRole("note").textContent).toContain("500");
  expect(screen.getByRole("status").textContent).toBe("Válido, com 2+ alteração(ões).");
});

it("a valid text with only ignored changes says nothing would change", async () => {
  answer = () => ({
    ...clean,
    changed: false,
    changes: [clean.changes[2]],
    issues: [
      {
        severity: "warning",
        code: "server-managed",
        message: "1 alteração sem efeito.",
        line: null,
        column: null,
        path: null,
      },
    ],
  });
  open();
  await type(ORIGINAL + "status: {}\n");
  expect(screen.getByRole("status").textContent).toBe(
    "Válido, mas sem alterações que seriam enviadas.",
  );
});

it("a reload under the edit keeps the starting version and offers to start over", async () => {
  const view = open();
  await type(ORIGINAL + "a: 1\n");
  const reloaded = ORIGINAL + "metadata2: x\n";
  view.rerender(
    <ResourceEditor
      reference={reference}
      original={reloaded}
      secret={false}
      contextLabel="Local"
      onClose={() => {}}
      onApplied={() => {}}
      onReload={() => {}}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("recarregado");
  expect(field().value).toBe(ORIGINAL + "a: 1\n");
  await type(ORIGINAL + "a: 2\n");
  expect(reviews[reviews.length - 1].original).toBe(ORIGINAL);
  fireEvent.click(screen.getByRole("button", { name: "Recomeçar com a versão atual" }));
  expect(field().value).toBe(reloaded);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("closing unmounts the editor and drops an answer still in flight", async () => {
  const onClose = vi.fn();
  let release: (review: EditReview) => void = () => {};
  answer = () => new Promise<EditReview>((resolve) => (release = resolve));
  const view = open({ onClose });
  await type(ORIGINAL + "a: 1\n");
  fireEvent.click(screen.getByRole("button", { name: "Fechar editor" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  view.unmount();
  await act(async () => release(clean));
  expect(document.body.textContent).not.toContain("spec.replicas");
});

it("nothing the user types is written to browser storage", async () => {
  const set = vi.spyOn(Storage.prototype, "setItem");
  open({ secret: true });
  await type(ORIGINAL + "data:\n  password: c2VjcmV0\n");
  expect(invoke).toHaveBeenCalled();
  expect(set).not.toHaveBeenCalled();
  expect(JSON.stringify(Object.entries(localStorage))).not.toContain("c2VjcmV0");
  expect(JSON.stringify(Object.entries(sessionStorage))).not.toContain("c2VjcmV0");
  set.mockRestore();
});
