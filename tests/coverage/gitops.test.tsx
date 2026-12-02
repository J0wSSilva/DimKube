// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BatchDelete } from "../../src/components/BatchDelete";
import { PatchEditor } from "../../src/components/PatchEditor";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import { ResourceEditor } from "../../src/components/ResourceEditor";
import { RevisionHistory } from "../../src/components/RevisionHistory";
import { WorkloadPanel } from "../../src/components/WorkloadPanel";
import { GitOpsProvider } from "../../src/lib/gitops-context";
import { I18nProvider } from "../../src/lib/i18n-context";
import type { TableRow } from "../../src/lib/resources";
import type { GitOpsMark, ResourceRef } from "../../src/types";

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
const argo: GitOpsMark = {
  tool: "argocd",
  owner: { name: "loja", namespace: null },
  evidence: "annotation",
  reconcileDisabled: false,
};
const kustomization = (reconcileDisabled = false): GitOpsMark => ({
  tool: "fluxKustomization",
  owner: { name: "apps", namespace: "flux-system" },
  evidence: "label",
  reconcileDisabled,
});
const helmRelease: GitOpsMark = {
  tool: "fluxHelmRelease",
  owner: { name: "base", namespace: "plataforma" },
  evidence: "label",
  reconcileDisabled: false,
};
const ARGO_TEXT =
  "Observado: marcado como gerenciado pela Application loja (Argo CD). " +
  "Hipótese: uma mudança manual pode ser revertida ou divergir do Git.";
const UNREAD = /ainda não leu os metadados deste objeto/;

const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(button(name));
  });
};
const notes = (scope: HTMLElement = document.body) =>
  within(scope).queryAllByRole("note", { name: "Gerenciado por GitOps" });
const noteIn = (group: string) => {
  const found = notes(screen.getByRole("group", { name: group }));
  expect(found).toHaveLength(1);
  return found[0].textContent;
};
const marked = (children: ReactNode, marks: GitOpsMark[] = [argo]) => (
  <GitOpsProvider value={{ marks, unread: false }}>{children}</GitOpsProvider>
);

const applied = {
  state: "applied",
  message: "mensagem",
  details: [],
  resourceVersion: "101",
};
const review = {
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
};
const answers: Record<string, (args: Record<string, unknown>) => unknown> = {};
const sent = (command: string) =>
  invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);

beforeEach(() => {
  invoke.mockReset();
  for (const key of Object.keys(answers)) delete answers[key];
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) =>
    answers[command]?.(args),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// --- the detail ----------------------------------------------------------------------------------

const row = (managedBy?: GitOpsMark[], target = reference): TableRow => ({
  reference: target,
  uid: target.uid,
  name: target.name,
  namespace: target.namespace,
  status: null,
  detail: null,
  ready: null,
  restarts: null,
  ageSeconds: 1,
  context: "a",
  ...(managedBy ? { managedBy } : {}),
});
const tab = (extra: Partial<DetailTab> = {}): DetailTab => ({
  id: "detail-1",
  key: "k",
  capturedAt: 0,
  row: row(),
  ...extra,
});
const snapshot = (gitops?: GitOpsMark[], target = reference, kind = "Deployment") => ({
  reference: target,
  kind,
  containers: [],
  yaml: "kind: " + kind + "\n",
  metadata: { name: target.name, namespace: target.namespace, uid: target.uid },
  conditions: [],
  events: [],
  eventsError: null,
  eventsPartial: false,
  ...(gitops ? { gitops } : {}),
});
const detail = (value: DetailTab) =>
  render(<ResourceDetail tab={value} contextLabel="prod-eks" onClose={() => {}} />);
const load = () => click("Carregar detalhes e eventos");
const openDelete = async () => {
  await click("Ações");
  await click("Excluir…");
};
const typeName = () =>
  fireEvent.change(screen.getByLabelText("Confirmar nome do recurso"), {
    target: { value: "web" },
  });

it("a listed row warns on the header and before the delete, and the delete still goes", async () => {
  answers.delete_resource = () => ({ ...applied, state: "deleted" });
  detail(tab({ row: row([argo]) }));
  expect(notes()).toHaveLength(1);
  expect(notes()[0].textContent).toBe(ARGO_TEXT);
  await openDelete();
  expect(noteIn("Confirmar exclusão")).toBe(ARGO_TEXT);
  // It informs only: the same button, enabled by the same rule as without a mark.
  expect(button("Excluir no cluster").disabled).toBe(true);
  typeName();
  expect(button("Excluir no cluster").disabled).toBe(false);
  await click("Excluir no cluster");
  expect(sent("delete_resource")).toEqual([{ reference, confirmation: "web" }]);
});

it("an unmarked listed row says nothing at all", async () => {
  detail(tab());
  await openDelete();
  expect(notes()).toHaveLength(0);
});

it("what the detail read wins over the row, and a failed reload keeps it", async () => {
  answers.get_resource_detail = () => snapshot([kustomization()]);
  detail(tab({ row: row([argo]) }));
  await load();
  expect(notes()).toHaveLength(1);
  expect(notes()[0].textContent).toContain("Kustomization flux-system/apps (Flux)");
  expect(notes()[0].textContent).not.toContain("Application");
  answers.get_resource_detail = () => Promise.reject("Falha sintética.");
  await load();
  await openDelete();
  expect(noteIn("Confirmar exclusão")).toContain("Kustomization flux-system/apps");
});

it("a detail without marks clears the warning the row had", async () => {
  answers.get_resource_detail = () => snapshot();
  detail(tab({ row: row([argo]) }));
  await load();
  await openDelete();
  expect(notes()).toHaveLength(0);
});

it.each([
  ["restored from the last session", { restored: true }],
  ["opened from a relation", { unlisted: true }],
])("a tab %s says before a write that the object was not read", async (_, extra) => {
  answers.get_resource_detail = () => snapshot();
  detail(tab(extra));
  // Nothing is claimed on the header, only before a write.
  expect(notes()).toHaveLength(0);
  await openDelete();
  expect(noteIn("Confirmar exclusão")).toMatch(UNREAD);
  typeName();
  expect(button("Excluir no cluster").disabled).toBe(false);
  await load();
  expect(screen.queryByText(UNREAD)).toBeNull();
});

it("hiding a Secret drops what its detail read", async () => {
  const secret: ResourceRef = { ...reference, group: "", resource: "secrets" };
  answers.get_resource_detail = () => snapshot([argo], secret, "Secret");
  detail(tab({ restored: true, row: row(undefined, secret) }));
  await click("Abrir conteúdo do Secret");
  expect(notes()).toHaveLength(1);
  await click("Ocultar conteúdo");
  expect(notes()).toHaveLength(0);
  await openDelete();
  expect(noteIn("Confirmar exclusão")).toMatch(UNREAD);
});

it("shows every mark, and says when Flux does not reconcile the object", () => {
  detail(tab({ row: row([argo, kustomization(true), helmRelease]) }));
  const text = notes()[0].textContent;
  expect(text).toContain("Application loja (Argo CD)");
  expect(text).toContain(
    "Kustomization flux-system/apps (Flux). A reconciliação está desativada neste objeto. " +
      "Hipótese: o Flux não reconcilia este objeto.",
  );
  expect(text).toContain("HelmRelease plataforma/base (Flux)");
});

it("speaks English", () => {
  render(
    <I18nProvider language="en">
      <ResourceDetail tab={tab({ row: row([argo]) })} contextLabel="dev" onClose={() => {}} />
    </I18nProvider>,
  );
  expect(screen.getByRole("note", { name: "Managed by GitOps" }).textContent).toBe(
    "Observed: marked as managed by the Application loja (Argo CD). " +
      "Hypothesis: a manual change may be reverted or may drift from Git.",
  );
});

// --- each write ----------------------------------------------------------------------------------

it("scale and restart warn inside their confirmation and are still sent", async () => {
  answers.workload_plan = () => ({
    kind: "Deployment",
    replicas: 2,
    paused: false,
    scalable: true,
    restartable: true,
    hpas: [],
    hpasError: null,
    hpasPartial: false,
  });
  answers.scale_workload = () => ({ ...applied, state: "refused", resourceVersion: null });
  answers.restart_workload = answers.scale_workload;
  render(marked(<WorkloadPanel reference={reference} contextLabel="dev" onReload={() => {}} />));
  await click("Carregar estado para operar");
  expect(notes()).toHaveLength(0);
  fireEvent.change(screen.getByLabelText("Novo número de réplicas"), { target: { value: "3" } });
  await click("Escalar…");
  expect(noteIn("Confirmar operação")).toBe(ARGO_TEXT);
  await click("Escalar no cluster");
  expect(sent("scale_workload")).toHaveLength(1);
  await click("Reiniciar…");
  expect(noteIn("Confirmar operação")).toBe(ARGO_TEXT);
  await click("Reiniciar no cluster");
  expect(sent("restart_workload")).toHaveLength(1);
});

it("a rollback warns inside its confirmation", async () => {
  answers.rollout_history = () => ({
    paused: false,
    currentRevision: 2,
    revisions: [2, 1].map((revision) => ({
      revision,
      replicaSet: "web-" + revision,
      images: [],
      changeCause: null,
      created: null,
      current: revision === 2,
    })),
    partial: false,
    historyLimit: null,
  });
  render(
    marked(
      <RevisionHistory
        reference={reference}
        contextLabel="dev"
        onReload={() => {}}
        onApplied={() => {}}
      />,
    ),
  );
  await click("Ver histórico de revisões");
  await click("Reverter para a revisão 1");
  expect(noteIn("Confirmar reversão")).toBe(ARGO_TEXT);
  expect(button("Reverter no cluster").disabled).toBe(false);
});

const ORIGINAL = "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n";
const wait = () => act(() => vi.advanceTimersByTimeAsync(400));

it("an edit warns before the confirmation and before taking over a conflict", async () => {
  vi.useFakeTimers();
  answers.review_edit = () => review;
  let state = "valid";
  answers.apply_edit = () => ({ ...applied, state, resourceVersion: null });
  render(
    marked(
      <ResourceEditor
        reference={reference}
        original={ORIGINAL}
        secret={false}
        contextLabel="dev"
        onClose={() => {}}
        onApplied={() => {}}
        onReload={() => {}}
      />,
    ),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Editor de YAML" }), {
    target: { value: ORIGINAL + "spec:\n  replicas: 5\n" },
  });
  await wait();
  await click("Validar no servidor (dry-run)");
  await click("Aplicar…");
  expect(noteIn("Confirmar aplicação")).toBe(ARGO_TEXT);
  await click("Cancelar");
  state = "conflict";
  await click("Validar no servidor (dry-run)");
  expect(notes()).toHaveLength(1);
  expect(notes()[0].parentElement!.className).toBe("editor__takeover");
  fireEvent.click(screen.getByRole("checkbox"));
  expect(button("Aplicar assumindo a propriedade").disabled).toBe(false);
});

it("a patch warns inside its confirmation", async () => {
  vi.useFakeTimers();
  answers.review_patch = () => review;
  answers.apply_patch = () => ({ ...applied, state: "valid", resourceVersion: null });
  render(
    marked(
      <PatchEditor
        reference={reference}
        original={ORIGINAL}
        secret={false}
        contextLabel="dev"
        onClose={() => {}}
        onApplied={() => {}}
        onReload={() => {}}
      />,
    ),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Editor de patch" }), {
    target: { value: "spec:\n  replicas: 5\n" },
  });
  await wait();
  await click("Validar no servidor (dry-run)");
  await click("Aplicar patch…");
  expect(noteIn("Confirmar patch")).toBe(ARGO_TEXT);
});

// --- the batch -----------------------------------------------------------------------------------

const batchRow = (name: string, managedBy?: GitOpsMark[]) =>
  row(managedBy, { ...reference, name, uid: "uid-" + name });

async function reviewBatch(rows: TableRow[], ...names: string[]) {
  render(<BatchDelete rows={rows} contextLabels={{ a: "Dev" }} onFinished={() => {}} />);
  await click("Excluir em lote…");
  for (const name of names)
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar " + name }));
  await click("Revisar exclusão…");
}

it("a batch counts the marked items among the chosen ones and does not block", async () => {
  await reviewBatch(
    [
      batchRow("a", [argo]),
      batchRow("b", [kustomization(true)]),
      batchRow("c"),
      batchRow("d", [argo]),
    ],
    "a",
    "b",
    "c",
  );
  expect(noteIn("Confirmar exclusão em lote")).toBe(
    "Observado: marcados como gerenciados pelo Argo CD ou pelo Flux: 2 de 3. " +
      "Com a reconciliação do Flux desativada: 1. " +
      "Hipótese: um item excluído pode ser recriado ou divergir do Git.",
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Confirmar exclusão em lote" }), {
    target: { value: "excluir 3" },
  });
  expect(button("Excluir 3 recurso(s) no cluster").disabled).toBe(false);
});

it("a batch whose marked items are not reconciled makes no claim of being reverted", async () => {
  await reviewBatch([batchRow("a", [kustomization(true)]), batchRow("b")], "a", "b");
  const text = noteIn("Confirmar exclusão em lote");
  expect(text).toContain("Flux: 1 de 2.");
  expect(text).not.toContain("Hipótese");
});

it("a batch of unmarked items has no warning, even beside marked rows", async () => {
  await reviewBatch([batchRow("a"), batchRow("b", [argo])], "a");
  expect(notes()).toHaveLength(0);
});
