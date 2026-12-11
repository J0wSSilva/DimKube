// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import type {
  ConnectionInfo,
  ContextResult,
  ListCustomRequest,
  ListResourcesRequest,
  ResolvedApi,
  ResourceRef,
} from "../../src/types";
import { quietSession } from "./session-fake";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const connection: ConnectionInfo = {
  id: "local",
  name: "dev",
  source: "synthetic/config",
  trusted: true,
  current: true,
};
const crdRow = {
  uid: "crd-uid",
  name: "widgets.example.com",
  namespace: null,
  status: "Estabelecido",
  detail: "Grupo: example.com; kind: Widget; escopo: Namespaced; versões: v1 (servida, armazenada)",
  ready: null,
  restarts: null,
  ageSeconds: 10,
  reference: {
    connectionId: "local",
    group: "apiextensions.k8s.io",
    version: "v1",
    resource: "customresourcedefinitions",
    namespace: null,
    name: "widgets.example.com",
    uid: "crd-uid",
  },
};
const api: ResolvedApi = {
  group: "example.com",
  version: "v1",
  plural: "widgets",
  kind: "Widget",
  scope: "Namespaced",
  servedVersions: ["v1"],
};
const instance = (name: string, namespace: string | null, resolved: ResolvedApi = api) => ({
  uid: `${name}-uid`,
  name,
  namespace,
  status: "Pronto",
  detail: "Kind: Widget; versão: v1; geração: 2; labels: 1; proprietários: 0; finalizers: 0",
  ready: null,
  restarts: null,
  ageSeconds: 60,
  reference: {
    connectionId: "local",
    group: resolved.group,
    version: resolved.version,
    resource: resolved.plural,
    namespace,
    name,
    uid: `${name}-uid`,
  },
});
const answered = (partial: Partial<ContextResult> & { api?: ResolvedApi | null }) => ({
  context: "local",
  ok: true,
  rows: [],
  error: null,
  partial: false,
  denied: false,
  continuation: null,
  api,
  ...partial,
});

let custom: (request: ListCustomRequest) => unknown[];
beforeEach(() => {
  invoke.mockReset();
  custom = () => [answered({ rows: [instance("w1", "team-a")] })];
  invoke.mockImplementation(
    async (
      command: string,
      args?: { request?: ListResourcesRequest | ListCustomRequest; reference?: unknown },
    ) => {
      if (command === "list_connections") return [connection];
      if (command === "get_app_config")
        return {
          contextDeadlineSeconds: 30,
          supportedMin: 34,
          supportedMax: 37,
          maxPages: 20,
          pageSize: 500,
        };
      if (command === "get_cluster_version")
        return {
          context: "local",
          gitVersion: "v1.35.1",
          major: "1",
          minor: "35",
          supported: true,
        };
      if (command === "list_resources") {
        const request = args!.request as ListResourcesRequest;
        return request.contexts.map((context) => ({
          context,
          ok: true,
          rows: request.kind === "customresourcedefinitions" ? [crdRow] : [],
          error: null,
          partial: false,
          denied: false,
          continuation: null,
        }));
      }
      if (command === "list_custom_resources") return custom(args!.request as ListCustomRequest);
      if (command === "cancel_queries") return;
      if (command === "protection_status") return [];
      if (command.startsWith("session_state_")) return quietSession(command);
      throw Error(`Unexpected command ${command}`);
    },
  );
});

const customCalls = () =>
  invoke.mock.calls.filter(([command]) => command === "list_custom_resources");

async function openCrds() {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /^CRDs/ }));
  await screen.findByRole("cell", { name: "widgets.example.com" });
}

async function openInstances() {
  await openCrds();
  fireEvent.click(screen.getByRole("button", { name: "Ver instâncias de widgets.example.com" }));
  await screen.findByRole("cell", { name: "w1" });
}

it("lists the instances of a CRD's type generically, with the scope and version the API resolved", async () => {
  await openInstances();
  expect(customCalls()).toHaveLength(1);
  expect(customCalls()[0][1].request).toMatchObject({
    target: { group: "example.com", plural: "widgets" },
    contexts: ["local"],
    namespace: null,
  });
  expect(screen.getByRole("heading", { name: "Widget · Todos" })).toBeTruthy();
  expect(
    screen.getByText(/Instâncias de widgets\.example\.com · example\.com\/v1 · namespaced/),
  ).toBeTruthy();
  for (const name of ["Nome", "Namespace", "Contexto", "Estado", "Metadados", "Criado"]) {
    expect(screen.getByRole("columnheader", { name })).toBeTruthy();
  }
  expect(screen.getByRole("cell", { name: "team-a" })).toBeTruthy();
  const pill = within(screen.getByRole("table")).getByText("Pronto").closest(".pill");
  expect(pill?.classList.contains("pill--ok")).toBe(true);
  expect(screen.getByRole("tab", { name: /Instâncias widgets · Todos/ })).toBeTruthy();
  // Nothing but the CRD list and the instance list is requested: no Secrets, Pods or Events.
  expect(
    invoke.mock.calls
      .filter(([command]) => command === "list_resources")
      .every(([, args]) => args.request.kind === "customresourcedefinitions"),
  ).toBe(true);
});

const involved = {
  apiVersion: "example.com/v1",
  kind: "Widget",
  name: "w1",
  namespace: "team-a",
  uid: "w1-uid",
};
let detail: (reference: ResourceRef) => unknown;
const snapshot = (reference: ResourceRef, changes: Record<string, unknown> = {}) => ({
  reference,
  kind: "Widget",
  yaml: [
    "apiVersion: example.com/v1",
    "kind: Widget",
    "metadata:",
    "  name: w1",
    "spec:",
    "  size: 3",
    "",
  ].join(String.fromCharCode(10)),
  metadata: { name: "w1", namespace: "team-a", uid: "w1-uid" },
  conditions: [{ type: "Ready", status: "True", reason: "Synced" }],
  events: [
    { type: "Warning", reason: "Drift", message: "desvio", count: 2, involvedObject: involved },
  ],
  eventsError: null,
  eventsPartial: false,
  ...changes,
});

it("opens an instance in a detail tab with its generic YAML, conditions and events", async () => {
  detail = (reference) => snapshot(reference);
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: { reference?: ResourceRef }) =>
    command === "get_resource_detail" ? detail(args!.reference!) : original(command, args),
  );
  await openInstances();
  fireEvent.doubleClick(screen.getByRole("cell", { name: "w1" }));
  expect(screen.getByRole("heading", { name: "w1" })).toBeTruthy();
  expect(screen.getByText(/Recurso customizado do tipo widgets\.example\.com \(v1\)/)).toBeTruthy();
  const terms = Array.from(document.querySelectorAll("dt")).map((term) => term.textContent);
  expect(terms).toContain("Estado");
  expect(terms).toContain("Metadados");
  expect(screen.getByRole("tab", { name: /widgets\/w1 · dev · team-a · w1-uid/ })).toBeTruthy();
  // Nothing is read until the explicit action.
  expect(invoke.mock.calls.some(([command]) => command === "get_resource_detail")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  await screen.findByLabelText("YAML do recurso");
  expect(screen.getByLabelText("YAML do recurso").textContent).toContain("kind: Widget");
  expect(screen.getByRole("table", { name: "Condições do recurso" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Eventos/ }));
  expect(screen.getByRole("table", { name: "Eventos do recurso" })).toBeTruthy();
  const [, args] = invoke.mock.calls.find(([command]) => command === "get_resource_detail")!;
  expect(args.reference).toEqual({
    connectionId: "local",
    group: "example.com",
    version: "v1",
    resource: "widgets",
    namespace: "team-a",
    name: "w1",
    uid: "w1-uid",
  });
  fireEvent.click(screen.getByRole("button", { name: /Fechar detalhes/ }));
  expect(screen.getByRole("cell", { name: "w1" })).toBeTruthy();
});

it("refuses a detail of another kind, UID or event identity and shows backend refusals", async () => {
  const original = invoke.getMockImplementation()!;
  let next: (reference: ResourceRef) => unknown = (reference) => snapshot(reference);
  invoke.mockImplementation(async (command: string, args?: { reference?: ResourceRef }) =>
    command === "get_resource_detail" ? next(args!.reference!) : original(command, args),
  );
  await openInstances();
  fireEvent.doubleClick(screen.getByRole("cell", { name: "w1" }));
  const load = () =>
    fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  const incompatible = [
    (reference: ResourceRef) => snapshot(reference, { kind: "Gadget" }),
    (reference: ResourceRef) => snapshot(reference, { kind: undefined }),
    (reference: ResourceRef) => snapshot(reference, { kind: "Wid get" }),
    (reference: ResourceRef) =>
      snapshot(reference, { metadata: { name: "w1", namespace: "team-a", uid: "recreated" } }),
    (reference: ResourceRef) =>
      snapshot(reference, {
        events: [{ involvedObject: { ...involved, kind: "Pod" }, reason: "x" }],
      }),
    (reference: ResourceRef) =>
      snapshot(reference, {
        events: [{ involvedObject: { ...involved, apiVersion: "v1" }, reason: "x" }],
      }),
    (reference: ResourceRef) => snapshot(reference, { reference: { ...reference, version: "v2" } }),
  ];
  for (const make of incompatible) {
    next = make;
    load();
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      expect.stringContaining("Não foi possível carregar os detalhes"),
    );
    expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
  }
  next = () =>
    Promise.reject(
      "O CRD widgets.example.com não existe neste cluster: foi removido ou não está instalado.",
    );
  load();
  // A CRD that is gone means its instance is gone: the tab says so (a removal) instead of
  // showing the backend's sentence as a failure of the read.
  await waitFor(() =>
    expect(document.querySelector("[data-object-gone]")?.getAttribute("data-object-gone")).toBe(
      "removed",
    ),
  );
  next = () => Promise.reject("A versão do recurso não é mais servida por este CRD.");
  load();
  await screen.findByText(/não é mais servida/);
  expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
});

it("treats a cluster-scoped API as cluster-wide even with a namespace selected", async () => {
  const cluster: ResolvedApi = { ...api, scope: "Cluster" };
  custom = () => [answered({ api: cluster, rows: [instance("c1", null, cluster)] })];
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Todos" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Buscar namespace" }), {
    target: { value: "team" },
  });
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: /^CRDs/ }));
  await screen.findByRole("cell", { name: "widgets.example.com" });
  fireEvent.click(screen.getByRole("button", { name: "Ver instâncias de widgets.example.com" }));
  await screen.findByRole("cell", { name: "c1" });
  expect(screen.getByRole("heading", { name: "Widget · Cluster" })).toBeTruthy();
  expect(screen.queryByRole("columnheader", { name: "Namespace" })).toBeNull();
  expect(screen.getByText(/escopo de cluster/)).toBeTruthy();
});

it("sends the selected namespace for a namespaced API and filters nothing out", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Todos" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Buscar namespace" }), {
    target: { value: "team-a" },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Usar namespace team-a" }));
  fireEvent.click(screen.getByRole("button", { name: /^CRDs/ }));
  await screen.findByRole("cell", { name: "widgets.example.com" });
  fireEvent.click(screen.getByRole("button", { name: "Ver instâncias de widgets.example.com" }));
  await screen.findByRole("cell", { name: "w1" });
  expect(customCalls().slice(-1)[0][1].request.namespace).toBe("team-a");
  expect(screen.getByRole("heading", { name: "Widget · team-a" })).toBeTruthy();
});

it("goes back to the CRDs, and choosing CRDs in the menu also leaves the instances", async () => {
  await openInstances();
  fireEvent.click(screen.getByRole("button", { name: "Voltar para CRDs" }));
  expect(screen.getByRole("heading", { name: "CRDs · Cluster" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "widgets.example.com" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Ver instâncias de widgets.example.com" }));
  await screen.findByRole("cell", { name: "w1" });
  // The instances are cached per view: coming back needs no new request.
  expect(customCalls()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: /^CRDs/ }));
  expect(screen.getByRole("heading", { name: "CRDs · Cluster" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Voltar para CRDs" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Pods/ }));
  await screen.findByRole("heading", { name: "Pods · Todos" });
  expect(screen.queryByRole("cell", { name: "w1" })).toBeNull();
});

it("shows a removed CRD or a refused list as that connection's notice and keeps the CRD list", async () => {
  custom = () => [
    answered({
      ok: false,
      api: null,
      error:
        "O CRD widgets.example.com não existe neste cluster: foi removido ou não está instalado.",
    }),
  ];
  await openCrds();
  fireEvent.click(screen.getByRole("button", { name: "Ver instâncias de widgets.example.com" }));
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    expect.stringContaining("não existe neste cluster"),
  );
  expect(screen.queryByRole("cell", { name: "w1" })).toBeNull();
  expect(screen.getByRole("heading", { name: "widgets · Todos" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Voltar para CRDs" }));
  expect(screen.getByRole("cell", { name: "widgets.example.com" })).toBeTruthy();

  custom = () => [
    answered({ ok: false, denied: true, error: "Sem permissão para listar widgets em local" }),
  ];
  fireEvent.click(screen.getByRole("button", { name: "Ver instâncias de widgets.example.com" }));
  // The result for the view is cached; refreshing asks again and shows the denial.
  fireEvent.keyDown(window, { key: "F5" });
  await waitFor(() => expect(customCalls()).toHaveLength(2));
  expect(await screen.findByText(/Sem permissão para listar widgets/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Widget · Todos" })).toBeTruthy();
});

it("loads the next page of instances with its cursor and keeps earlier pages on failure", async () => {
  custom = (request) =>
    request.cursors
      ? [answered({ rows: [instance("w2", "team-a")] })]
      : [answered({ rows: [instance("w1", "team-a")], partial: true, continuation: "page-1" })];
  await openInstances();
  fireEvent.click(screen.getByRole("button", { name: /Carregar próxima página/ }));
  await screen.findByRole("cell", { name: "w2" });
  expect(customCalls().slice(-1)[0][1].request.cursors).toEqual({ local: "page-1" });
  expect(screen.getByRole("cell", { name: "w1" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Carregar próxima página/ })).toBeNull();
});

it("a failed next page keeps the loaded instances and offers the same cursor again", async () => {
  custom = () => [
    answered({ rows: [instance("w1", "team-a")], partial: true, continuation: "page-1" }),
  ];
  await openInstances();
  custom = () => [
    answered({
      ok: false,
      error: "A paginação expirou no servidor (HTTP 410). Atualize a consulta para reiniciar.",
    }),
  ];
  fireEvent.click(screen.getByRole("button", { name: /Carregar próxima página/ }));
  await screen.findByText(/Páginas anteriores preservadas/);
  expect(screen.getByRole("cell", { name: "w1" })).toBeTruthy();
});

it("applies the server name and label filters to the instances", async () => {
  await openInstances();
  // The server query and the filters of the loaded rows are behind the "Filtros" button.
  fireEvent.click(screen.getByRole("button", { name: "Filtros" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Nome exato no servidor" }), {
    target: { value: "w1" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Labels no servidor" }), {
    target: { value: "app=web" },
  });
  fireEvent.submit(screen.getByRole("form", { name: "Consulta no servidor" }));
  await waitFor(() => expect(customCalls()).toHaveLength(2));
  expect(customCalls()[1][1].request).toMatchObject({
    target: { group: "example.com", plural: "widgets" },
    query: { exactName: "w1", labelSelector: "app=web" },
  });
});

it("rejects an incompatible custom response instead of showing it", async () => {
  custom = () => [answered({ rows: [instance("w1", "team-a", { ...api, version: "v9" })] })];
  await openCrds();
  fireEvent.click(screen.getByRole("button", { name: "Ver instâncias de widgets.example.com" }));
  await screen.findByText(/Resposta de recursos incompatível com a consulta/);
  expect(screen.queryByRole("cell", { name: "w1" })).toBeNull();
});

it("never offers instances for a CRD row without a usable name or reference", async () => {
  const names = ["widgets", "Widgets.example.com"];
  for (const name of names) {
    invoke.mockClear();
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command: string, args?: { request?: ListResourcesRequest }) =>
      command === "list_resources" && args!.request!.kind === "customresourcedefinitions"
        ? [
            {
              context: "local",
              ok: true,
              rows: [{ ...crdRow, name, reference: { ...crdRow.reference, name } }],
              error: null,
              partial: false,
              denied: false,
              continuation: null,
            },
          ]
        : original(command, args),
    );
    const view = render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /^CRDs/ }));
    const cell = await screen.findByRole("cell", { name });
    fireEvent.click(within(cell.closest("tr")!).getByRole("button", { name: /Ver instâncias/ }));
    await act(async () => {});
    expect(customCalls()).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Voltar para CRDs" })).toBeNull();
    view.unmount();
    invoke.mockImplementation(original);
  }
});
