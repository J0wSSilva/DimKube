// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import type { Relation, RelationSection, RelationsSnapshot, ResourceRef } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const reference: ResourceRef = {
  connectionId: "local",
  group: "apps",
  version: "v1",
  resource: "deployments",
  namespace: "team",
  name: "web",
  uid: "dep-uid",
};
const tab = (target: ResourceRef = reference): DetailTab => ({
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
const replicaSet: ResourceRef = {
  ...reference,
  resource: "replicasets",
  name: "web-abc",
  uid: "rs-uid",
};
const relation = (changes: Partial<Relation> = {}): Relation => ({
  kind: "ReplicaSet",
  name: "web-abc",
  namespace: "team",
  uid: "rs-uid",
  state: "found",
  via: "ownerReferences",
  controller: true,
  reference: replicaSet,
  ...changes,
});
const section = (id: RelationSection["id"], changes: Partial<RelationSection> = {}) => ({
  id,
  items: [],
  truncated: false,
  note: null,
  error: null,
  denied: false,
  ...changes,
});
let answer: (target: ResourceRef) => unknown;
beforeEach(() => {
  invoke.mockReset();
  answer = (target) => ({ reference: target, sections: [section("owners"), section("owned")] });
  invoke.mockImplementation(async (command: string, args?: { reference: ResourceRef }) => {
    if (command === "get_resource_relations") return answer(args!.reference);
    if (command === "cancel_queries") return;
    throw Error(`Unexpected command ${command}`);
  });
});
const callsOf = (command: string) => invoke.mock.calls.filter(([name]) => name === command);
const load = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Carregar relações" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Carregar relações" })).toBeTruthy(),
  );
};

it("loads relations only on the explicit action and lists each section with its states", async () => {
  const onOpenRelation = vi.fn();
  answer = (target) => ({
    reference: target,
    sections: [
      section("owners", {
        items: [
          relation({
            kind: "Namespace",
            name: "gone",
            namespace: null,
            uid: "old",
            state: "uid-mismatch",
            controller: false,
            reference: null,
          }),
          relation({ state: "missing", reference: null, name: "removed", controller: false }),
          relation({ state: "denied", reference: null, name: "hidden", controller: false }),
          relation({ state: "unavailable", reference: null, name: "odd", controller: false }),
          relation({
            state: "skipped",
            reference: null,
            kind: "Secret",
            name: "token",
            controller: false,
          }),
        ],
      }),
      section("owned", { items: [relation()], truncated: true }),
    ],
  });
  render(
    <ResourceDetail
      tab={tab()}
      contextLabel="dev"
      onClose={() => {}}
      onOpenRelation={onOpenRelation}
    />,
  );
  expect(callsOf("get_resource_relations")).toHaveLength(0);
  expect(screen.getByText(/Nomes parecidos nunca ligam objetos/)).toBeTruthy();
  await load();
  await screen.findByRole("group", { name: /Proprietários/ });
  expect(callsOf("get_resource_relations")).toHaveLength(1);
  expect(callsOf("get_resource_relations")[0][1].reference).toEqual(reference);
  const owners = within(screen.getByRole("group", { name: /Proprietários/ }));
  for (const state of [
    "UID diferente (recriado)",
    "Não encontrado",
    "Sem permissão",
    "Indisponível",
    "Não consultado",
  ]) {
    expect(owners.getByText(state)).toBeTruthy();
  }
  // Only a found object has an action; a cluster-scoped one shows Cluster.
  expect(owners.queryByRole("button")).toBeNull();
  expect(owners.getByText("Cluster")).toBeTruthy();
  const owned = within(screen.getByRole("group", { name: /Dependentes/ }));
  expect(owned.getByText("web-abc (controlador)")).toBeTruthy();
  expect(owned.getByText("Lista parcial: há mais objetos do que os exibidos.")).toBeTruthy();
  fireEvent.click(owned.getByRole("button", { name: "Abrir ReplicaSet web-abc" }));
  expect(onOpenRelation).toHaveBeenCalledWith(replicaSet);
});

it("says so when a section has no relations, a note or an error", async () => {
  answer = (target) => ({
    reference: target,
    sections: [
      section("owners"),
      section("selected", { note: "Seletor vazio: seleciona todos os Pods do namespace." }),
      section("target", {
        error: "Sem permissão para listar replicasets neste escopo.",
        denied: true,
      }),
      section("owned", { error: "Falha ao consultar o cluster." }),
    ],
  });
  render(<ResourceDetail tab={tab()} contextLabel="dev" onClose={() => {}} />);
  await load();
  await screen.findByRole("group", { name: /Proprietários/ });
  expect(
    within(screen.getByRole("group", { name: /Proprietários/ })).getByText(
      "Nenhuma relação declarada.",
    ),
  ).toBeTruthy();
  expect(screen.getByText("Seletor vazio: seleciona todos os Pods do namespace.")).toBeTruthy();
  expect(
    screen.getByText("Sem acesso: Sem permissão para listar replicasets neste escopo."),
  ).toBeTruthy();
  expect(screen.getByText("Indisponível: Falha ao consultar o cluster.")).toBeTruthy();
});

it("shows backend refusals and never an incompatible response", async () => {
  render(<ResourceDetail tab={tab()} contextLabel="dev" onClose={() => {}} />);
  answer = () =>
    Promise.reject("O recurso foi recriado ou a resposta não corresponde ao destino desta aba.");
  await load();
  await screen.findByText(/foi recriado/);
  const foreign: ResourceRef = { ...reference, uid: "other" };
  const incompatible: RelationsSnapshot[] = [
    { reference: foreign, sections: [section("owners")] } as RelationsSnapshot,
    { reference, sections: [] } as unknown as RelationsSnapshot,
    {
      reference,
      sections: [section("owners", { items: [relation({ namespace: "other" })] })],
    } as RelationsSnapshot,
  ];
  for (const response of incompatible) {
    answer = () => response;
    await load();
    await screen.findByText(/Não foi possível carregar as relações/);
    expect(screen.queryByRole("group")).toBeNull();
  }
});

it("never offers relations for a Secret", () => {
  const secret: ResourceRef = { ...reference, group: "", resource: "secrets", name: "token" };
  render(<ResourceDetail tab={tab(secret)} contextLabel="dev" onClose={() => {}} />);
  expect(screen.queryByRole("button", { name: "Carregar relações" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Relações do recurso" })).toBeNull();
});

it("blocks the other explicit action while one runs and ignores a response after the tab leaves", async () => {
  let finish!: (value: unknown) => void;
  invoke.mockImplementation((command: string, args?: { reference: ResourceRef }) => {
    if (command === "get_resource_relations")
      return new Promise((resolve) => {
        finish = (value) => resolve(value ?? answer(args!.reference));
      });
    return Promise.resolve();
  });
  const view = render(<ResourceDetail tab={tab()} contextLabel="dev" onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Carregar relações" }));
  expect(screen.getByRole("button", { name: "Carregando relações…" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByRole("button", { name: "Carregar detalhes e eventos" })).toHaveProperty(
    "disabled",
    true,
  );
  // Leaving the tab cancels the query and drops the late answer.
  view.rerender(
    <ResourceDetail tab={tab()} contextLabel="dev" onClose={() => {}} active={false} />,
  );
  expect(callsOf("cancel_queries").length).toBeGreaterThan(0);
  await act(async () => finish(answer(reference)));
  expect(screen.queryByRole("group")).toBeNull();
});

// The references the Pod spec names.
const configMap: ResourceRef = {
  ...reference,
  group: "",
  resource: "configmaps",
  name: "web-config",
};
const reading = (changes: Partial<Relation>): Relation =>
  relation({
    kind: "ConfigMap",
    name: "web-config",
    uid: "cm-uid",
    via: "spec.volumes",
    controller: false,
    reference: { ...configMap, uid: "cm-uid" },
    ...changes,
  });

it("lists the references a spec names, opens the ones that exist and never a Secret", async () => {
  const onOpenRelation = vi.fn();
  answer = (target) => ({
    reference: target,
    sections: [
      section("owners"),
      section("references", {
        items: [
          reading({}),
          reading({
            kind: "PersistentVolumeClaim",
            name: "web-data",
            uid: null,
            state: "missing",
            reference: null,
          }),
          reading({
            kind: "Secret",
            name: "web-tls",
            uid: null,
            state: "skipped",
            via: "spec.containers.envFrom",
            reference: null,
          }),
          reading({
            kind: "ServiceAccount",
            name: "web-sa",
            uid: null,
            state: "denied",
            via: "spec.serviceAccountName",
            reference: null,
          }),
        ],
        truncated: true,
        note: "Referências com nome inválido foram ignoradas.",
      }),
    ],
  });
  render(
    <ResourceDetail
      tab={tab()}
      contextLabel="dev"
      onClose={() => {}}
      onOpenRelation={onOpenRelation}
    />,
  );
  await load();
  const references = within(await screen.findByRole("group", { name: /Referências/ }));
  expect(references.getByText("Referências com nome inválido foram ignoradas.")).toBeTruthy();
  expect(references.getByText("Lista parcial: há mais objetos do que os exibidos.")).toBeTruthy();
  const table = within(references.getByRole("table"));
  for (const text of [
    "web-config",
    "web-data",
    "web-tls",
    "web-sa",
    "Não encontrado",
    "Não consultado",
    "Sem permissão",
    "spec.containers.envFrom",
    "spec.serviceAccountName",
  ])
    expect(table.getByText(text)).toBeTruthy();
  // Only the object that was found has an action; the Secret never does.
  const buttons = references.getAllByRole("button");
  expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
    "Abrir ConfigMap web-config",
  ]);
  expect(references.queryByRole("button", { name: /Secret/ })).toBeNull();
  fireEvent.click(buttons[0]);
  expect(onOpenRelation).toHaveBeenCalledWith({ ...configMap, uid: "cm-uid" });
});

it("rejects a response that names a Secret as found or that hides a reference in another section", async () => {
  render(<ResourceDetail tab={tab()} contextLabel="dev" onClose={() => {}} />);
  const secret = reading({ kind: "Secret", name: "web-tls", state: "found" });
  const hidden = reading({});
  for (const sections of [
    [section("references", { items: [secret] })],
    [section("owned", { items: [hidden] })],
  ]) {
    answer = (target) => ({ reference: target, sections: [section("owners"), ...sections] });
    await load();
    await screen.findByText(/Não foi possível carregar as relações/);
    expect(screen.queryByRole("group")).toBeNull();
  }
});
