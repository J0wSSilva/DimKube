// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import { parseResourceDetail } from "../../src/lib/resource-detail-contract";
import { invokeCommand } from "../../src/lib/ipc";
import type { ResourceDetailSnapshot, ResourceRef } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const reference: ResourceRef = {
  connectionId: "local",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team",
  name: "web",
  uid: "uid-1",
};
const tab: DetailTab = {
  id: "detail-1",
  key: "target",
  capturedAt: 0,
  row: {
    reference,
    context: "local",
    name: "web",
    uid: "uid-1",
    namespace: "team",
    status: "Running",
    detail: null,
    ready: "1/1",
    restarts: 0,
    ageSeconds: 1,
  },
};
function fixture(target = reference): ResourceDetailSnapshot {
  return {
    reference: target,
    yaml: "apiVersion: v1\nkind: Pod\nmetadata:\n  name: web\n",
    metadata: {
      name: target.name,
      uid: target.uid,
      ...(target.namespace ? { namespace: target.namespace } : {}),
      labels: { app: "web" },
      annotations: { note: "<script>bad()</script>" },
    },
    conditions: [
      {
        type: "Ready",
        status: "False",
        reason: "Pending",
        message: "aguardando",
        lastTransitionTime: "2026-10-22T12:00:00Z",
      },
    ],
    events: [
      {
        type: "Warning",
        reason: "BackOff",
        message: "tentando",
        count: 3,
        eventTime: "2026-10-22T12:00:00Z",
        involvedObject: {
          uid: target.uid,
          name: target.name,
          namespace: target.namespace,
          apiVersion: target.group ? `${target.group}/${target.version}` : target.version,
          kind: {
            pods: "Pod",
            deployments: "Deployment",
            statefulsets: "StatefulSet",
            replicasets: "ReplicaSet",
            daemonsets: "DaemonSet",
            jobs: "Job",
            cronjobs: "CronJob",
            nodes: "Node",
            endpointslices: "EndpointSlice",
            ingresses: "Ingress",
            networkpolicies: "NetworkPolicy",
            configmaps: "ConfigMap",
            serviceaccounts: "ServiceAccount",
            secrets: "Secret",
            persistentvolumeclaims: "PersistentVolumeClaim",
            persistentvolumes: "PersistentVolume",
            storageclasses: "StorageClass",
            horizontalpodautoscalers: "HorizontalPodAutoscaler",
            poddisruptionbudgets: "PodDisruptionBudget",
            roles: "Role",
            clusterroles: "ClusterRole",
            rolebindings: "RoleBinding",
            clusterrolebindings: "ClusterRoleBinding",
            services: "Service",
            namespaces: "Namespace",
            events: "Event",
            customresourcedefinitions: "CustomResourceDefinition",
            ingressclasses: "IngressClass",
            priorityclasses: "PriorityClass",
            runtimeclasses: "RuntimeClass",
            csidrivers: "CSIDriver",
            csinodes: "CSINode",
            volumeattachments: "VolumeAttachment",
            volumeattributesclasses: "VolumeAttributesClass",
            leases: "Lease",
            limitranges: "LimitRange",
            resourcequotas: "ResourceQuota",
            podtemplates: "PodTemplate",
            certificatesigningrequests: "CertificateSigningRequest",
            validatingwebhookconfigurations: "ValidatingWebhookConfiguration",
            mutatingwebhookconfigurations: "MutatingWebhookConfiguration",
            validatingadmissionpolicies: "ValidatingAdmissionPolicy",
            validatingadmissionpolicybindings: "ValidatingAdmissionPolicyBinding",
          }[target.resource],
        },
      },
    ],
    eventsError: null,
    eventsPartial: false,
  };
}
beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (command) =>
    command === "get_resource_detail"
      ? fixture()
      : command === "port_forward_list"
        ? []
        : undefined,
  );
});
// The port-forward section of a Pod reads its own list: it is answered like the backend would, so
// the alerts these tests look at are the detail's own.
const answer = (data: unknown) =>
  invoke.mockImplementation(async (command) => (command === "port_forward_list" ? [] : data));
// The sections of a detail are tabs: the test opens the one it looks at.
const openTab = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const yamlTab = () => openTab("YAML");
const actionsTab = () => openTab("Ações");
const eventsTab = () => openTab(/^Eventos/);
const load = () =>
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));

it("loads only explicitly, renders YAML and actual conditions/events as text, preserves snapshots across navigation", async () => {
  const { rerender } = render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  expect(invoke).not.toHaveBeenCalled();
  load();
  await screen.findByLabelText("YAML do recurso");
  expect(screen.getByRole("table", { name: "Condições do recurso" }).textContent).toContain(
    "False",
  );
  eventsTab();
  expect(screen.getByRole("table", { name: "Eventos do recurso" }).textContent).toContain(
    "BackOff",
  );
  expect(screen.getByLabelText("Metadados do recurso").textContent).toContain(
    "<script>bad()</script>",
  );
  expect(document.querySelector("script")).toBeNull();
  // Hiding may cancel what is still in flight, so what must not repeat is the detail query itself.
  const details = () => invoke.mock.calls.filter(([command]) => command === "get_resource_detail");
  const count = details().length;
  rerender(<ResourceDetail tab={tab} contextLabel="Local" active={false} onClose={vi.fn()} />);
  rerender(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  expect(details()).toHaveLength(count);
  expect(invoke.mock.calls[0][1]).toMatchObject({ reference, ticket: { lane: "detail" } });
});

it.each(["denied", "empty", "partial"])(
  "keeps detail with %s events and no fabricated conditions",
  async (mode) => {
    const data = fixture();
    data.conditions = [];
    data.events = [];
    if (mode === "denied") data.eventsError = "Acesso negado pelo cluster (HTTP 403).";
    if (mode === "partial") data.eventsPartial = true;
    answer(data);
    render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
    load();
    await screen.findByLabelText("YAML do recurso");
    expect(screen.getByText("O recurso não informou condições.")).toBeTruthy();
    eventsTab();
    if (mode === "denied") expect(screen.getByRole("alert").textContent).toContain("HTTP 403");
    else expect(screen.getByText("Nenhum evento retornado para esta referência.")).toBeTruthy();
    if (mode === "partial")
      expect(screen.getByRole("alert").textContent).toContain("Eventos parciais");
  },
);

it.each([
  "Acesso negado pelo cluster (HTTP 403).",
  "O recurso foi recriado.",
  new Error("private-error"),
])("handles errors and allows retry without retaining old YAML (%s)", async (failure) => {
  invoke.mockRejectedValueOnce(failure);
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  load();
  await screen.findByRole("alert");
  expect(screen.queryByText("private-error")).toBeNull();
  expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
  load();
  await screen.findByLabelText("YAML do recurso");
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each([false, true])(
  "cancels in-flight details when hidden and discards late resolution/rejection (reject=%s)",
  async (reject) => {
    let settle!: (value: unknown) => void;
    invoke.mockImplementation((command) =>
      command === "get_resource_detail"
        ? new Promise((resolve, fail) => {
            settle = reject ? fail : resolve;
          })
        : Promise.resolve(),
    );
    const { rerender, unmount } = render(
      <ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />,
    );
    load();
    expect(screen.getByRole("status")).toBeTruthy();
    rerender(<ResourceDetail tab={tab} contextLabel="Local" active={false} onClose={vi.fn()} />);
    await act(async () => {
      settle(reject ? "old-error" : fixture());
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
    expect(invoke.mock.calls.some(([cmd]) => cmd === "cancel_queries")).toBe(true);
    rerender(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
    load();
    unmount();
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "cancel_queries")).toHaveLength(2);
    await act(async () => {
      settle(fixture());
    });
  },
);

it("supports namespace scope, absent condition/event fields, refresh and lastTimestamp", async () => {
  const target = { ...reference, namespace: null, resource: "namespaces" };
  const data = fixture(target);
  data.conditions = [{}];
  data.events[0].lastTimestamp = "2026-10-22T13:00:00Z";
  delete data.events[0].count;
  invoke.mockResolvedValue(data);
  render(
    <ResourceDetail
      tab={{ ...tab, row: { ...tab.row, reference: target } }}
      contextLabel="Local"
      onClose={vi.fn()}
    />,
  );
  load();
  await screen.findByLabelText("YAML do recurso");
  eventsTab();
  expect(screen.getByRole("table", { name: "Eventos do recurso" }).textContent).toContain(
    "13:00:00Z",
  );
  load();
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
});

it("rejects mismatched or malformed IPC snapshots and event references", async () => {
  expect(parseResourceDetail(fixture(), reference).reference).toEqual(reference);
  for (const value of [
    null,
    [],
    {},
    { ...fixture(), reference: { ...reference, uid: "other" } },
    { ...fixture(), yaml: "" },
    { ...fixture(), metadata: null },
    { ...fixture(), metadata: { uid: "other" } },
    { ...fixture(), metadata: { uid: reference.uid, name: "other" } },
    { ...fixture(), metadata: { uid: reference.uid, name: reference.name, namespace: "other" } },
    { ...fixture(), conditions: null },
    { ...fixture(), conditions: [null] },
    { ...fixture(), events: null },
    { ...fixture(), events: [null] },
    { ...fixture(), eventsError: 42 },
    { ...fixture(), eventsPartial: null },
    { ...fixture(), eventsError: "denied" },
  ]) {
    expect(() => parseResourceDetail(value, reference)).toThrow("incompatível");
  }
  for (const field of ["uid", "name", "namespace", "apiVersion", "kind"]) {
    const value = fixture();
    (value.events[0].involvedObject as Record<string, unknown>)[field] = "other";
    expect(() => parseResourceDetail(value, reference)).toThrow();
  }
  invoke.mockResolvedValue({ ...fixture(), reference: { ...reference, connectionId: "foreign" } });
  await expect(
    invokeCommand("get_resource_detail", { reference, ticket: { lane: "detail", generation: 1 } }),
  ).rejects.toThrow("incompatível");
});

it.each(["2/3", null])(
  "StatefulSet table and detail show readiness %s without rollout inference",
  (ready) => {
    const target = { ...reference, group: "apps", resource: "statefulsets" };
    const stsTab = { ...tab, row: { ...tab.row, reference: target, ready, status: null } };
    const { unmount } = render(
      <ResourceDetail tab={stsTab} contextLabel="fixture" onClose={() => {}} />,
    );
    expect(screen.getByText("Réplicas prontas").nextElementSibling?.textContent).toBe(ready ?? "—");
    unmount();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    detail.events[0].involvedObject = {
      ...(detail.events[0].involvedObject as object),
      kind: "Deployment",
    };
    expect(() => parseResourceDetail(detail, target)).toThrow(/incompatível/);
  },
);

it.each(["2/3", null])(
  "ReplicaSet table and detail show readiness %s without rollout inference",
  (ready) => {
    const target = { ...reference, group: "apps", resource: "replicasets" };
    const stsTab = { ...tab, row: { ...tab.row, reference: target, ready, status: null } };
    const { unmount } = render(
      <ResourceDetail tab={stsTab} contextLabel="fixture" onClose={() => {}} />,
    );
    expect(screen.getByText("Réplicas prontas").nextElementSibling?.textContent).toBe(ready ?? "—");
    unmount();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    detail.events[0].involvedObject = {
      ...(detail.events[0].involvedObject as object),
      kind: "Deployment",
    };
    expect(() => parseResourceDetail(detail, target)).toThrow(/incompatível/);
  },
);

it.each(["2/3", null])(
  "DaemonSet table and detail show readiness %s without rollout inference",
  (ready) => {
    const target = { ...reference, group: "apps", resource: "daemonsets" };
    const stsTab = { ...tab, row: { ...tab.row, reference: target, ready, status: null } };
    const { unmount } = render(
      <ResourceDetail tab={stsTab} contextLabel="fixture" onClose={() => {}} />,
    );
    expect(screen.getByText("Nós prontos").nextElementSibling?.textContent).toBe(ready ?? "—");
    unmount();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    detail.events[0].involvedObject = {
      ...(detail.events[0].involvedObject as object),
      kind: "Deployment",
    };
    expect(() => parseResourceDetail(detail, target)).toThrow(/incompatível/);
  },
);

it.each(["Complete", null])(
  "Job detail preserves condition %s and validates batch events",
  (status) => {
    const target = { ...reference, group: "batch", resource: "jobs" };
    render(
      <ResourceDetail
        tab={{
          ...tab,
          row: { ...tab.row, reference: target, ready: null, status, detail: "2/3 conclusões" },
        }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Condição").nextElementSibling?.textContent).toBe(status ?? "—");
    expect(screen.getByText("Conclusões").nextElementSibling?.textContent).toBe("2/3 conclusões");
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    detail.events[0].involvedObject = {
      ...(detail.events[0].involvedObject as object),
      apiVersion: "apps/v1",
    };
    expect(() => parseResourceDetail(detail, target)).toThrow(/incompatível/);
  },
);

it.each(["Suspensos", "Habilitados", null])(
  "CronJob detail preserves condition %s and validates batch events",
  (status) => {
    const target = { ...reference, group: "batch", resource: "cronjobs" };
    render(
      <ResourceDetail
        tab={{
          ...tab,
          row: {
            ...tab.row,
            reference: target,
            ready: null,
            status,
            detail: "Agenda: @daily; Jobs ativos: 1",
          },
        }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Novos disparos").nextElementSibling?.textContent).toBe(status ?? "—");
    expect(screen.getByText("Agendamento e execuções").nextElementSibling?.textContent).toBe(
      "Agenda: @daily; Jobs ativos: 1",
    );
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    detail.events[0].involvedObject = {
      ...(detail.events[0].involvedObject as object),
      apiVersion: "apps/v1",
    };
    expect(() => parseResourceDetail(detail, target)).toThrow(/incompatível/);
  },
);

it.each(["IPv6", null])(
  "EndpointSlice detail preserves address type %s and discovery events",
  (status) => {
    const target = { ...reference, group: "discovery.k8s.io", resource: "endpointslices" };
    render(
      <ResourceDetail
        tab={{
          ...tab,
          row: { ...tab.row, reference: target, status, detail: "Service: web; Endpoints: 2" },
        }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Tipo de endereço").nextElementSibling?.textContent).toBe(
      status ?? "—",
    );
    expect(screen.getByText("Service e endpoints do slice").nextElementSibling?.textContent).toBe(
      "Service: web; Endpoints: 2",
    );
    expect(screen.getByText(/As contagens pertencem somente a este slice/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    detail.events[0].involvedObject = {
      ...(detail.events[0].involvedObject as object),
      apiVersion: "v1",
    };
    expect(() => parseResourceDetail(detail, target)).toThrow(/incompatível/);
  },
);

it("Node detail explains cordon and validates core cluster events", () => {
  const target = { ...reference, group: "", resource: "nodes", namespace: null };
  render(
    <ResourceDetail
      tab={{
        ...tab,
        row: {
          ...tab.row,
          reference: target,
          status: "Ready",
          detail: "Agendamento: bloqueado (cordon)",
        },
      }}
      contextLabel="fixture"
      onClose={() => {}}
    />,
  );
  expect(screen.getByText("Ready", { selector: "dt" }).nextElementSibling?.textContent).toBe(
    "Ready",
  );
  expect(screen.getByText(/cordon bloqueia novos agendamentos/)).toBeTruthy();
  const detail = fixture(target);
  expect(parseResourceDetail(detail, target)).toBe(detail);
  detail.events[0].involvedObject = {
    ...(detail.events[0].involvedObject as object),
    namespace: "team",
  };
  expect(() => parseResourceDetail(detail, target)).toThrow(/incompatível/);
});

it.each(["nginx", null])("Ingress detail preserves class %s and networking events", (status) => {
  const target = { ...reference, group: "networking.k8s.io", resource: "ingresses" };
  render(
    <ResourceDetail
      tab={{
        ...tab,
        row: { ...tab.row, reference: target, status, detail: "Hosts: web.example.test" },
      }}
      contextLabel="fixture"
      onClose={() => {}}
    />,
  );
  expect(screen.getByText("Classe declarada").nextElementSibling?.textContent).toBe(status ?? "—");
  expect(
    screen.getByText("Hosts, backend padrão e endereços").nextElementSibling?.textContent,
  ).toBe("Hosts: web.example.test");
  expect(screen.getByText(/A classe declarada não confirma/)).toBeTruthy();
  const detail = fixture(target);
  expect(parseResourceDetail(detail, target)).toBe(detail);
  for (const foreign of [
    { apiVersion: "extensions/v1beta1" },
    { kind: "Service" },
    { namespace: "other" },
  ]) {
    const changed = structuredClone(detail);
    Object.assign(changed.events[0].involvedObject as object, foreign);
    expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
  }
});

it.each(["Ingress, Egress", null])(
  "NetworkPolicy detail preserves directions %s and networking events",
  (status) => {
    const target = { ...reference, group: "networking.k8s.io", resource: "networkpolicies" };
    render(
      <ResourceDetail
        tab={{
          ...tab,
          row: { ...tab.row, reference: target, status, detail: "Pods: todos no namespace" },
        }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Direções da política").nextElementSibling?.textContent).toBe(
      status ?? "—",
    );
    expect(screen.getByText("Seletor e regras declaradas").nextElementSibling?.textContent).toBe(
      "Pods: todos no namespace",
    );
    expect(screen.getByText(/As políticas são aditivas por direção/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [
      { apiVersion: "extensions/v1beta1" },
      { kind: "Service" },
      { namespace: "other" },
    ]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

it.each(["Sim", "Não", "Não (padrão)", null])(
  "ConfigMap detail preserves directions %s and networking events",
  (status) => {
    const target = { ...reference, group: "", resource: "configmaps" };
    render(
      <ResourceDetail
        tab={{
          ...tab,
          row: { ...tab.row, reference: target, status, detail: "data: 1; binaryData: 1" },
        }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Imutável").nextElementSibling?.textContent).toBe(status ?? "—");
    expect(screen.getByText("Chaves por campo").nextElementSibling?.textContent).toBe(
      "data: 1; binaryData: 1",
    );
    expect(screen.getByText(/data contém texto UTF-8/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [
      { apiVersion: "extensions/v1beta1" },
      { kind: "Service" },
      { namespace: "other" },
    ]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

const secretRef: ResourceRef = { ...reference, resource: "secrets" };
const secretTab: DetailTab = {
  ...tab,
  row: {
    ...tab.row,
    reference: secretRef,
    status: null,
    detail: null,
    ready: null,
    restarts: null,
  },
};
function secretFixture() {
  return {
    ...fixture(secretRef),
    yaml: "apiVersion: v1\nkind: Secret\ndata:\n  synthetic: c3ludGhldGljLW9ubHk=\n",
    conditions: [],
    events: [],
  };
}
const openSecret = () =>
  fireEvent.click(screen.getByRole("button", { name: "Abrir conteúdo do Secret" }));
const revealSecret = () =>
  fireEvent.click(screen.getByRole("button", { name: "Revelar YAML do Secret" }));

it("Secret detail requires explicit fetch and separate reveal, then conceals all snapshot fields", async () => {
  invoke.mockResolvedValue(secretFixture());
  render(<ResourceDetail tab={secretTab} contextLabel="Local" onClose={vi.fn()} />);
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
  expect(screen.queryByLabelText("Metadados do recurso")).toBeNull();
  openSecret();
  await screen.findByRole("button", { name: "Revelar YAML do Secret" });
  expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
  expect(document.body.textContent).not.toContain("c3ludGhldGljLW9ubHk=");
  expect(screen.queryByLabelText("Metadados do recurso")).toBeNull();
  expect(invoke.mock.calls).toHaveLength(1);
  expect(invoke.mock.calls[0]).toEqual([
    "get_resource_detail",
    expect.objectContaining({ reference: secretRef }),
  ]);
  revealSecret();
  expect(screen.getByLabelText("YAML do recurso").textContent).toContain("c3ludGhldGljLW9ubHk=");
  fireEvent.click(screen.getByRole("button", { name: "Ocultar conteúdo" }));
  expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
  expect(screen.queryByRole("button", { name: "Revelar YAML do Secret" })).toBeNull();
  expect(localStorage.length).toBe(0);
  openSecret();
  await screen.findByRole("button", { name: "Revelar YAML do Secret" });
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "get_resource_detail")).toHaveLength(2);
  expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
});

it("Secret discards revealed content when its tab becomes inactive and never reloads implicitly", async () => {
  invoke.mockResolvedValue(secretFixture());
  const { rerender } = render(
    <ResourceDetail tab={secretTab} contextLabel="Local" onClose={vi.fn()} />,
  );
  openSecret();
  await screen.findByRole("button", { name: "Revelar YAML do Secret" });
  revealSecret();
  rerender(
    <ResourceDetail tab={secretTab} contextLabel="Local" active={false} onClose={vi.fn()} />,
  );
  rerender(<ResourceDetail tab={secretTab} contextLabel="Local" onClose={vi.fn()} />);
  expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
  expect(screen.queryByRole("button", { name: "Revelar YAML do Secret" })).toBeNull();
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "get_resource_detail")).toHaveLength(1);
});

it.each([false, true])(
  "Secret cancels and discards late content after tab navigation (reject=%s)",
  async (reject) => {
    let settle!: (value: unknown) => void;
    invoke.mockImplementation((cmd) =>
      cmd === "get_resource_detail"
        ? new Promise((resolve, fail) => {
            settle = reject ? fail : resolve;
          })
        : Promise.resolve(),
    );
    const { rerender } = render(
      <ResourceDetail tab={secretTab} contextLabel="Local" onClose={vi.fn()} />,
    );
    openSecret();
    rerender(
      <ResourceDetail tab={secretTab} contextLabel="Local" active={false} onClose={vi.fn()} />,
    );
    await act(async () => settle(reject ? "late-error" : secretFixture()));
    rerender(<ResourceDetail tab={secretTab} contextLabel="Local" onClose={vi.fn()} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Revelar YAML do Secret" })).toBeNull();
    expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
    expect(invoke.mock.calls.some(([cmd]) => cmd === "cancel_queries")).toBe(true);
  },
);

it.each([
  "Acesso negado pelo cluster (HTTP 403).",
  "O recurso foi recriado.",
  new Error("private-content"),
])("Secret fetch errors retain no content and permit explicit retry (%s)", async (error) => {
  invoke.mockRejectedValueOnce(error).mockResolvedValue(secretFixture());
  render(<ResourceDetail tab={secretTab} contextLabel="Local" onClose={vi.fn()} />);
  openSecret();
  await screen.findByRole("alert");
  expect(document.body.textContent).not.toContain("private-content");
  expect(screen.queryByRole("button", { name: "Revelar YAML do Secret" })).toBeNull();
  openSecret();
  await screen.findByRole("button", { name: "Revelar YAML do Secret" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
});

it("Secret rejects recreated UID and foreign event association before revealing", () => {
  const data = secretFixture();
  expect(parseResourceDetail(data, secretRef)).toBe(data);
  expect(() =>
    parseResourceDetail({ ...data, reference: { ...secretRef, uid: "recreated" } }, secretRef),
  ).toThrow(/incompatível/);
  const associated = fixture(secretRef);
  associated.events[0].involvedObject = {
    ...(associated.events[0].involvedObject as object),
    kind: "Pod",
  };
  expect(() => parseResourceDetail(associated, secretRef)).toThrow(/incompatível/);
});

it.each(["Sim", "Não", "Não informado", null])(
  "ServiceAccount detail preserves directions %s and networking events",
  (status) => {
    const target = { ...reference, group: "", resource: "serviceaccounts" };
    render(
      <ResourceDetail
        tab={{
          ...tab,
          row: { ...tab.row, reference: target, status, detail: "secrets: 1; imagePullSecrets: 1" },
        }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Automount declarado").nextElementSibling?.textContent).toBe(
      status ?? "—",
    );
    expect(screen.getByText("Referências declaradas").nextElementSibling?.textContent).toBe(
      "secrets: 1; imagePullSecrets: 1",
    );
    expect(screen.getByText(/Automount declarado é a preferência/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [
      { apiVersion: "extensions/v1beta1" },
      { kind: "Service" },
      { namespace: "other" },
    ]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

it.each(["Bound", "Pending", "Lost", null])(
  "PVC detail shows phase %s and declared storage without resolving PV or StorageClass",
  (status) => {
    const target = { ...reference, group: "", resource: "persistentvolumeclaims" };
    const summary = "Solicitado: 5Gi; capacidade: 5Gi; classe: fast; acesso: RWO; volume: pv-1";
    render(
      <ResourceDetail
        tab={{ ...tab, row: { ...tab.row, reference: target, status, detail: summary } }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Fase").nextElementSibling?.textContent).toBe(status ?? "—");
    expect(
      screen.getByText("Solicitação, capacidade, classe, acesso e volume").nextElementSibling
        ?.textContent,
    ).toBe(summary);
    expect(screen.getByText(/não confirma montagem, saúde do armazenamento/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [
      { apiVersion: "extensions/v1beta1" },
      { kind: "PersistentVolume" },
      { namespace: "other" },
    ]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

it.each(["Available", "Released", null])(
  "PV detail is cluster-scoped, shows phase %s and rejects namespaced events",
  (status) => {
    const target = { ...reference, group: "", resource: "persistentvolumes", namespace: null };
    const summary =
      "Capacidade: 10Gi; classe: fast; acesso: RWO; recuperação: Retain; claim: team-a/data";
    render(
      <ResourceDetail
        tab={{ ...tab, row: { ...tab.row, reference: target, status, detail: summary } }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Escopo do cluster")).toBeTruthy();
    expect(screen.getByText("Fase").nextElementSibling?.textContent).toBe(status ?? "—");
    expect(
      screen.getByText("Capacidade, classe, acesso, recuperação e claim").nextElementSibling
        ?.textContent,
    ).toBe(summary);
    expect(screen.getByText(/Recurso de escopo do cluster/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [{ namespace: "team" }, { kind: "PersistentVolumeClaim" }]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

it.each(["Sim", "Não", null])(
  "StorageClass detail is cluster-scoped in storage.k8s.io, shows default %s and rejects foreign events",
  (status) => {
    const target = {
      ...reference,
      group: "storage.k8s.io",
      resource: "storageclasses",
      namespace: null,
    };
    const summary =
      "Provisionador: ebs.csi.aws.com; recuperação: Delete; vínculo: WaitForFirstConsumer; expansão: Sim";
    render(
      <ResourceDetail
        tab={{ ...tab, row: { ...tab.row, reference: target, status, detail: summary } }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Escopo do cluster")).toBeTruthy();
    expect(screen.getByText("Classe padrão").nextElementSibling?.textContent).toBe(status ?? "—");
    expect(
      screen.getByText("Provisionador, recuperação, vínculo e expansão").nextElementSibling
        ?.textContent,
    ).toBe(summary);
    expect(screen.getByText(/grupo storage\.k8s\.io/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [
      { namespace: "team" },
      { kind: "PersistentVolume" },
      { apiVersion: "v1" },
    ]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

it.each(["Ativa", "Inativa", null])(
  "HPA detail in autoscaling/v2 shows ScalingActive %s without resolving the target",
  (status) => {
    const target = {
      ...reference,
      group: "autoscaling",
      version: "v2",
      resource: "horizontalpodautoscalers",
    };
    const summary =
      "Alvo: Deployment/web; réplicas: 2 atual, 3 desejado; limites: 2–5; métricas declaradas: 1";
    render(
      <ResourceDetail
        tab={{ ...tab, row: { ...tab.row, reference: target, status, detail: summary } }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Escala ativa").nextElementSibling?.textContent).toBe(status ?? "—");
    expect(
      screen.getByText("Alvo, réplicas, limites e métricas").nextElementSibling?.textContent,
    ).toBe(summary);
    expect(screen.getByText(/condição ScalingActive do HPA/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [
      { apiVersion: "autoscaling/v1" },
      { kind: "Deployment" },
      { namespace: "other" },
    ]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

it.each(["0", "1", null])(
  "PDB detail in policy/v1 shows %s allowed disruptions without inferring health",
  (status) => {
    const target = {
      ...reference,
      group: "policy",
      version: "v1",
      resource: "poddisruptionbudgets",
    };
    const summary =
      "Mínimo disponível: —; máximo indisponível: 1; saudáveis: 2 atual, 3 desejado; pods esperados: 3";
    render(
      <ResourceDetail
        tab={{ ...tab, row: { ...tab.row, reference: target, status, detail: summary } }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Disrupções permitidas").nextElementSibling?.textContent).toBe(
      status ?? "—",
    );
    expect(screen.getByText("Mínimo, máximo e saudáveis").nextElementSibling?.textContent).toBe(
      summary,
    );
    expect(screen.getByText(/status.disruptionsAllowed reportado pelo controlador/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [
      { apiVersion: "policy/v1beta1" },
      { kind: "Deployment" },
      { namespace: "other" },
    ]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

it.each(["0", "2", null])(
  "Role detail in rbac.authorization.k8s.io/v1 shows %s rules without resolving bindings",
  (status) => {
    const target = {
      ...reference,
      group: "rbac.authorization.k8s.io",
      version: "v1",
      resource: "roles",
    };
    const summary = "Regras: 2; verbos distintos: 3; recursos distintos: 2";
    render(
      <ResourceDetail
        tab={{ ...tab, row: { ...tab.row, reference: target, status, detail: summary } }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Regras").nextElementSibling?.textContent).toBe(status ?? "—");
    expect(
      screen.getByText("Regras, verbos e recursos distintos").nextElementSibling?.textContent,
    ).toBe(summary);
    expect(
      screen.getByText(/RoleBindings, subjects e ServiceAccounts não são consultados/),
    ).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [
      { apiVersion: "rbac.authorization.k8s.io/v1beta1" },
      { kind: "ClusterRole" },
      { namespace: "other" },
    ]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

it.each(["0", "2", null])(
  "ClusterRole detail is cluster-scoped in rbac.authorization.k8s.io, shows %s rules and rejects foreign events",
  (status) => {
    const target = {
      ...reference,
      group: "rbac.authorization.k8s.io",
      version: "v1",
      resource: "clusterroles",
      namespace: null,
    };
    const summary =
      "Regras: 2; verbos distintos: 3; recursos distintos: 2; URLs não de recurso distintas: 1; agregação: não declarada";
    render(
      <ResourceDetail
        tab={{ ...tab, row: { ...tab.row, reference: target, status, detail: summary } }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Escopo do cluster")).toBeTruthy();
    expect(screen.getByText("Regras").nextElementSibling?.textContent).toBe(status ?? "—");
    expect(
      screen.getByText("Regras, verbos, recursos, URLs e agregação").nextElementSibling
        ?.textContent,
    ).toBe(summary);
    expect(
      screen.getByText(/RoleBindings, ClusterRoleBindings, subjects e ServiceAccounts não são/),
    ).toBeTruthy();
    expect(screen.getByText(/os selectors não são avaliados/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [
      { apiVersion: "rbac.authorization.k8s.io/v1beta1" },
      { kind: "Role" },
      { namespace: "team-a" },
    ]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

it.each(["0", "3", null])(
  "RoleBinding detail in rbac.authorization.k8s.io/v1 shows %s subjects without resolving the reference",
  (status) => {
    const target = {
      ...reference,
      group: "rbac.authorization.k8s.io",
      version: "v1",
      resource: "rolebindings",
    };
    const summary =
      "Referência: Role/pod-reader; subjects: 3; usuários: 1; grupos: 1; ServiceAccounts: 1; outros: 0";
    render(
      <ResourceDetail
        tab={{ ...tab, row: { ...tab.row, reference: target, status, detail: summary } }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Subjects").nextElementSibling?.textContent).toBe(status ?? "—");
    expect(screen.getByText("Referência e subjects por tipo").nextElementSibling?.textContent).toBe(
      summary,
    );
    expect(screen.getByText(/Referência é o roleRef declarado/)).toBeTruthy();
    expect(screen.getByText(/ficam só no YAML/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [
      { apiVersion: "rbac.authorization.k8s.io/v1beta1" },
      { kind: "ClusterRoleBinding" },
      { namespace: "other" },
    ]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

it.each(["0", "3", null])(
  "ClusterRoleBinding detail is cluster-scoped in rbac.authorization.k8s.io, shows %s subjects without resolving the reference",
  (status) => {
    const target = {
      ...reference,
      group: "rbac.authorization.k8s.io",
      version: "v1",
      resource: "clusterrolebindings",
      namespace: null,
    };
    const summary =
      "Referência: ClusterRole/view; subjects: 3; usuários: 1; grupos: 1; ServiceAccounts: 1; outros: 0";
    render(
      <ResourceDetail
        tab={{ ...tab, row: { ...tab.row, reference: target, status, detail: summary } }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Escopo do cluster")).toBeTruthy();
    expect(screen.getByText("Subjects").nextElementSibling?.textContent).toBe(status ?? "—");
    expect(screen.getByText("Referência e subjects por tipo").nextElementSibling?.textContent).toBe(
      summary,
    );
    expect(screen.getByText(/Referência é o roleRef declarado/)).toBeTruthy();
    expect(screen.getByText(/ficam só no YAML/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [
      { apiVersion: "rbac.authorization.k8s.io/v1beta1" },
      { kind: "RoleBinding" },
      { namespace: "team-a" },
    ]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

it.each(["Warning", "Normal", null])(
  "Event detail is namespaced in core v1, shows type %s and keeps messages out of the summary",
  (status) => {
    const target = { ...reference, group: "", version: "v1", resource: "events" };
    const summary =
      "Motivo: BackOff; objeto: Pod/web-1; ocorrências: 4; última: 2026-10-21T11:59:00Z";
    render(
      <ResourceDetail
        tab={{ ...tab, row: { ...tab.row, reference: target, status, detail: summary } }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.queryByText("Escopo do cluster")).toBeNull();
    expect(screen.getByText("Tipo").nextElementSibling?.textContent).toBe(status ?? "—");
    expect(
      screen.getByText("Motivo, objeto, ocorrências e última").nextElementSibling?.textContent,
    ).toBe(summary);
    expect(screen.getByText(/mensagens podem conter dados sensíveis/)).toBeTruthy();
    expect(screen.getByText(/sem ser resolvido/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [
      { apiVersion: "events.k8s.io/v1" },
      { kind: "Pod" },
      { namespace: "other" },
    ]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

it.each(["Estabelecido", "Não estabelecido", null])(
  "CRD detail is cluster-scoped in apiextensions.k8s.io/v1, shows %s and keeps schema and webhook out of the summary",
  (status) => {
    const target = {
      ...reference,
      group: "apiextensions.k8s.io",
      version: "v1",
      resource: "customresourcedefinitions",
      namespace: null,
    };
    const summary =
      "Grupo: example.com; kind: Widget; escopo: Namespaced; versões: v1 (servida, armazenada)";
    render(
      <ResourceDetail
        tab={{ ...tab, row: { ...tab.row, reference: target, status, detail: summary } }}
        contextLabel="fixture"
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("Escopo do cluster")).toBeTruthy();
    expect(screen.getByText("Estabelecimento").nextElementSibling?.textContent).toBe(status ?? "—");
    expect(screen.getByText("Grupo, kind, escopo e versões").nextElementSibling?.textContent).toBe(
      summary,
    );
    expect(screen.getByText(/configuração do webhook/)).toBeTruthy();
    expect(screen.getByText(/recursos customizados deste tipo não são consultados/)).toBeTruthy();
    const detail = fixture(target);
    expect(parseResourceDetail(detail, target)).toBe(detail);
    for (const foreign of [
      { apiVersion: "apiextensions.k8s.io/v1beta1" },
      { kind: "Pod" },
      { namespace: "team-a" },
    ]) {
      const changed = structuredClone(detail);
      Object.assign(changed.events[0].involvedObject as object, foreign);
      expect(() => parseResourceDetail(changed, target)).toThrow(/incompatível/);
    }
  },
);

it("the YAML can be opened in the editor and closed again without loading anything", async () => {
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  yamlTab();
  expect(screen.queryByRole("button", { name: "Editar YAML" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  await screen.findByLabelText("YAML do recurso");
  fireEvent.click(screen.getByRole("button", { name: "Editar YAML" }));
  const editor = screen.getByLabelText("Editor de YAML") as HTMLTextAreaElement;
  expect(editor.value).toBe("apiVersion: v1\nkind: Pod\nmetadata:\n  name: web\n");
  expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Fechar editor" }));
  expect(screen.getByLabelText("YAML do recurso")).toBeTruthy();
  expect(screen.queryByLabelText("Editor de YAML")).toBeNull();
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "get_resource_detail")).toHaveLength(1);
  expect(invoke.mock.calls.some(([cmd]) => cmd === "review_edit")).toBe(false);
});

it("a Secret in the editor is discarded with the rest of its content when it is hidden or the tab leaves", async () => {
  invoke.mockResolvedValue(secretFixture());
  const { rerender } = render(
    <ResourceDetail tab={secretTab} contextLabel="Local" onClose={vi.fn()} />,
  );
  yamlTab();
  openSecret();
  await screen.findByRole("button", { name: "Revelar YAML do Secret" });
  // Nothing to edit until the content is revealed.
  expect(screen.queryByRole("button", { name: "Editar YAML" })).toBeNull();
  revealSecret();
  fireEvent.click(screen.getByRole("button", { name: "Editar YAML" }));
  expect((screen.getByLabelText("Editor de YAML") as HTMLTextAreaElement).value).toContain(
    "c3ludGhldGljLW9ubHk=",
  );
  expect(screen.getByText(/Os valores do Secret não são gravados/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Ocultar conteúdo" }));
  expect(screen.queryByLabelText("Editor de YAML")).toBeNull();
  expect(document.body.textContent).not.toContain("c3ludGhldGljLW9ubHk=");
  // Reveal again, edit, and leave the tab: the editor and its text are gone.
  openSecret();
  await screen.findByRole("button", { name: "Revelar YAML do Secret" });
  revealSecret();
  fireEvent.click(screen.getByRole("button", { name: "Editar YAML" }));
  rerender(
    <ResourceDetail tab={secretTab} contextLabel="Local" active={false} onClose={vi.fn()} />,
  );
  rerender(<ResourceDetail tab={secretTab} contextLabel="Local" onClose={vi.fn()} />);
  expect(screen.queryByLabelText("Editor de YAML")).toBeNull();
  expect(document.body.textContent).not.toContain("c3ludGhldGljLW9ubHk=");
  // Revealing again starts at the read-only view, not in the editor.
  openSecret();
  await screen.findByRole("button", { name: "Revelar YAML do Secret" });
  revealSecret();
  expect(screen.getByLabelText("YAML do recurso")).toBeTruthy();
  expect(screen.queryByLabelText("Editor de YAML")).toBeNull();
  expect(localStorage.length).toBe(0);
});

it("after an apply the detail is loaded again with a notice, and an out-of-date result reloads without one", async () => {
  const review = {
    valid: true,
    changed: true,
    issues: [],
    changes: [
      { path: "spec.x", op: "added", before: null, after: "1", masked: false, ignored: false },
    ],
    changesTruncated: false,
    sensitive: false,
  };
  const results = [
    { state: "valid", message: "ok", details: [], resourceVersion: null },
    { state: "applied", message: "ok", details: [], resourceVersion: "101" },
  ];
  invoke.mockImplementation(async (command: string) => {
    if (command === "get_resource_detail") return fixture();
    if (command === "review_edit") return review;
    if (command === "apply_edit") return results.shift();
    return undefined;
  });
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  yamlTab();
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  await screen.findByLabelText("YAML do recurso");
  fireEvent.click(screen.getByRole("button", { name: "Editar YAML" }));
  fireEvent.change(screen.getByLabelText("Editor de YAML"), {
    target: { value: "apiVersion: v1\nkind: Pod\nmetadata:\n  name: web\nspec:\n  x: 1\n" },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Validar no servidor (dry-run)" }));
  fireEvent.click(await screen.findByRole("button", { name: "Aplicar…" }));
  fireEvent.click(await screen.findByRole("button", { name: "Aplicar no cluster" }));
  const notice = await screen.findByText(/Alterações aplicadas em/);
  expect(notice.textContent).toContain("versão 101");
  expect(screen.queryByLabelText("Editor de YAML")).toBeNull();
  await screen.findByLabelText("YAML do recurso");
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "get_resource_detail")).toHaveLength(2);
  const applies = invoke.mock.calls.filter(([cmd]) => cmd === "apply_edit");
  expect(applies.map(([, args]) => [args.dryRun, args.forceConflicts])).toEqual([
    [true, false],
    [false, false],
  ]);
});

it("a stale result closes the editor and loads the object again", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "get_resource_detail") return fixture();
    if (command === "review_edit")
      return {
        valid: true,
        changed: true,
        issues: [],
        changes: [
          { path: "spec.x", op: "added", before: null, after: "1", masked: false, ignored: false },
        ],
        changesTruncated: false,
        sensitive: false,
      };
    if (command === "apply_edit")
      return {
        state: "stale",
        message: "O recurso mudou no cluster.",
        details: [],
        resourceVersion: null,
      };
    return undefined;
  });
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  yamlTab();
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  await screen.findByLabelText("YAML do recurso");
  fireEvent.click(screen.getByRole("button", { name: "Editar YAML" }));
  fireEvent.change(screen.getByLabelText("Editor de YAML"), {
    target: { value: "apiVersion: v1\nkind: Pod\nmetadata:\n  name: web\nspec:\n  x: 1\n" },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Validar no servidor (dry-run)" }));
  fireEvent.click(await screen.findByRole("button", { name: "Recarregar o recurso" }));
  await screen.findByLabelText("YAML do recurso");
  expect(screen.queryByLabelText("Editor de YAML")).toBeNull();
  expect(screen.queryByText(/Alterações aplicadas em/)).toBeNull();
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "get_resource_detail")).toHaveLength(2);
});

it("workload operations are offered for workloads only, never for a Pod or a Secret", async () => {
  const deployment: ResourceRef = { ...reference, group: "apps", resource: "deployments" };
  const view = render(
    <ResourceDetail
      tab={{ ...tab, row: { ...tab.row, reference: deployment } }}
      contextLabel="Local"
      onClose={vi.fn()}
    />,
  );
  actionsTab();
  expect(screen.getByRole("region", { name: "Operações do workload" })).toBeTruthy();
  // Nothing is read until asked.
  expect(invoke).not.toHaveBeenCalled();
  view.unmount();
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  actionsTab();
  expect(screen.queryByRole("region", { name: "Operações do workload" })).toBeNull();
  cleanup();
  render(<ResourceDetail tab={secretTab} contextLabel="Local" onClose={vi.fn()} />);
  actionsTab();
  expect(screen.queryByRole("region", { name: "Operações do workload" })).toBeNull();
});

it("a Pod with containers offers a terminal in a container, only after its details are loaded", async () => {
  const withContainers = {
    ...fixture(),
    containers: [
      { name: "app", kind: "container" },
      { name: "init-db", kind: "init" },
    ],
  };
  invoke.mockImplementation(async (command: string) =>
    command === "get_resource_detail" ? withContainers : undefined,
  );
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  actionsTab();
  expect(screen.queryByRole("region", { name: "Terminal no container" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  const panel = await screen.findByRole("region", { name: "Terminal no container" });
  expect(panel.textContent).toContain("não é somente leitura");
  // Nothing is started until asked.
  expect(invoke.mock.calls.some(([cmd]) => String(cmd).startsWith("terminal_"))).toBe(false);
  cleanup();
  // A Pod whose containers are all init containers still offers them (the backend lets one
  // in only while it runs); a kind with no containers offers nothing.
  invoke.mockImplementation(async (command: string) =>
    command === "get_resource_detail"
      ? { ...fixture(), containers: [{ name: "init-db", kind: "init" }] }
      : undefined,
  );
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  actionsTab();
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  const initOnly = await screen.findByRole("region", { name: "Terminal no container" });
  expect(within(initOnly).getByLabelText("Container").textContent).toBe("init-db (inicialização)");
  cleanup();
  invoke.mockImplementation(async (command: string) =>
    command === "get_resource_detail" ? fixture() : undefined,
  );
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  actionsTab();
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  await screen.findByLabelText("YAML do recurso");
  expect(screen.queryByRole("region", { name: "Terminal no container" })).toBeNull();
});

it("the patch editor opens next to the YAML, closes without loading anything and excludes the YAML editor", async () => {
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  yamlTab();
  expect(screen.queryByRole("button", { name: "Patch parcial" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  await screen.findByLabelText("YAML do recurso");
  fireEvent.click(screen.getByRole("button", { name: "Patch parcial" }));
  expect((screen.getByLabelText("Editor de patch") as HTMLTextAreaElement).value).toBe("");
  expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
  expect(screen.queryByLabelText("Editor de YAML")).toBeNull();
  expect(screen.queryByRole("button", { name: "Editar YAML" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Fechar patch" }));
  expect(screen.getByLabelText("YAML do recurso")).toBeTruthy();
  expect(screen.queryByLabelText("Editor de patch")).toBeNull();
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "get_resource_detail")).toHaveLength(1);
  expect(invoke.mock.calls.some(([cmd]) => cmd === "review_patch")).toBe(false);
});

it("after a patch the detail is loaded again with a notice, and an out-of-date result reloads without one", async () => {
  const review = {
    valid: true,
    changed: true,
    issues: [],
    changes: [
      { path: "spec.x", op: "added", before: null, after: "1", masked: false, ignored: false },
    ],
    changesTruncated: false,
    sensitive: false,
  };
  const results = [
    { state: "valid", message: "ok", details: [], resourceVersion: null },
    { state: "applied", message: "ok", details: [], resourceVersion: "101" },
    { state: "valid", message: "ok", details: [], resourceVersion: null },
    { state: "stale", message: "mudou", details: [], resourceVersion: null },
  ];
  invoke.mockImplementation(async (command: string) => {
    if (command === "get_resource_detail") return fixture();
    if (command === "review_patch") return review;
    if (command === "apply_patch") return results.shift();
    return undefined;
  });
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  yamlTab();
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  await screen.findByLabelText("YAML do recurso");
  const patch = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Patch parcial" }));
    fireEvent.change(screen.getByLabelText("Editor de patch"), {
      target: { value: "spec:\n  x: 1\n" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Validar no servidor (dry-run)" }));
  };
  await patch();
  fireEvent.click(await screen.findByRole("button", { name: "Aplicar patch…" }));
  fireEvent.click(await screen.findByRole("button", { name: "Aplicar patch no cluster" }));
  const notice = await screen.findByText(/Patch aplicado em/);
  expect(notice.textContent).toContain("versão 101");
  expect(screen.queryByLabelText("Editor de patch")).toBeNull();
  await screen.findByLabelText("YAML do recurso");
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "get_resource_detail")).toHaveLength(2);
  const sent = invoke.mock.calls.filter(([cmd]) => cmd === "apply_patch");
  expect(sent.map(([, args]) => [args.dryRun, args.strategy])).toEqual([
    [true, "merge"],
    [false, "merge"],
  ]);
  // A result that says the object moved on closes the editor and loads it again.
  await patch();
  fireEvent.click(await screen.findByRole("button", { name: "Aplicar patch…" }));
  fireEvent.click(await screen.findByRole("button", { name: "Aplicar patch no cluster" }));
  fireEvent.click(await screen.findByRole("button", { name: "Recarregar o recurso" }));
  await screen.findByLabelText("YAML do recurso");
  expect(screen.queryByLabelText("Editor de patch")).toBeNull();
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "get_resource_detail")).toHaveLength(3);
});

it("a Secret in the patch editor is discarded with its content when it is hidden or the tab leaves", async () => {
  invoke.mockResolvedValue(secretFixture());
  const { rerender } = render(
    <ResourceDetail tab={secretTab} contextLabel="Local" onClose={vi.fn()} />,
  );
  yamlTab();
  openSecret();
  await screen.findByRole("button", { name: "Revelar YAML do Secret" });
  revealSecret();
  fireEvent.click(screen.getByRole("button", { name: "Patch parcial" }));
  expect(screen.getByText(/Os valores do Secret não são gravados/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Editor de patch"), {
    target: { value: "stringData:\n  token: TOPSECRET-patch\n" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Ocultar conteúdo" }));
  expect(screen.queryByLabelText("Editor de patch")).toBeNull();
  expect(document.body.textContent).not.toContain("TOPSECRET-patch");
  openSecret();
  await screen.findByRole("button", { name: "Revelar YAML do Secret" });
  revealSecret();
  expect(screen.getByLabelText("YAML do recurso")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Patch parcial" }));
  rerender(
    <ResourceDetail tab={secretTab} contextLabel="Local" active={false} onClose={vi.fn()} />,
  );
  rerender(<ResourceDetail tab={secretTab} contextLabel="Local" onClose={vi.fn()} />);
  expect(screen.queryByLabelText("Editor de patch")).toBeNull();
  expect(localStorage.length).toBe(0);
});

// --- the sections of a detail: presentation only, nothing is read by switching ---------

const sections = () => within(screen.getByRole("navigation", { name: "Seções do recurso" }));
const current = () =>
  sections()
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-current") === "true")
    .map((button) => button.textContent);
const panelOf = (name: string | RegExp) =>
  document.getElementById(sections().getByRole("button", { name }).getAttribute("aria-controls")!)!;

it("a detail opens on its overview, with one section current and the others hidden", () => {
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  expect(
    sections()
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Visão geral", "Logs", "YAML", "Eventos", "Ações"]);
  expect(current()).toEqual(["Visão geral"]);
  expect(panelOf("Visão geral").hidden).toBe(false);
  for (const name of ["Logs", "YAML", "Eventos", "Ações"]) expect(panelOf(name).hidden).toBe(true);
  // The header carries the name and the actions to load and close; the facts stay on the overview.
  expect(screen.getByRole("heading", { level: 1, name: "web" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Carregar detalhes e eventos" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /Fechar detalhes/ })).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});

it("switching sections only shows and hides: nothing is asked of the cluster and no state is lost", async () => {
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  load();
  await screen.findByLabelText("YAML do recurso");
  // The port-forward section of a Pod reads its own list once the details are on screen.
  await waitFor(() =>
    expect(invoke.mock.calls.map(([command]) => command)).toContain("port_forward_list"),
  );
  const asked = invoke.mock.calls.length;
  fireEvent.click(sections().getByRole("button", { name: "YAML" }));
  expect(current()).toEqual(["YAML"]);
  expect(panelOf("YAML").hidden).toBe(false);
  expect(panelOf("Visão geral").hidden).toBe(true);
  fireEvent.click(sections().getByRole("button", { name: /^Eventos/ }));
  expect(current()).toEqual(["Eventos1"]);
  expect(screen.getByRole("table", { name: "Eventos do recurso" })).toBeTruthy();
  fireEvent.click(sections().getByRole("button", { name: "Visão geral" }));
  expect(screen.getByRole("table", { name: "Condições do recurso" })).toBeTruthy();
  expect(invoke.mock.calls).toHaveLength(asked);
});

it("the YAML and the events say to load the details first, and the count appears only once they are read", async () => {
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  expect(
    within(panelOf("YAML")).getByText("Carregue os detalhes para ver esta seção."),
  ).toBeTruthy();
  expect(
    within(panelOf(/^Eventos/)).getByText("Carregue os detalhes para ver esta seção."),
  ).toBeTruthy();
  expect(sections().getByRole("button", { name: "Eventos" }).textContent).toBe("Eventos");
  load();
  await screen.findByLabelText("YAML do recurso");
  expect(sections().getByRole("button", { name: /^Eventos/ }).textContent).toBe("Eventos1");
  expect(within(panelOf(/^Eventos/)).queryByText(/Carregue os detalhes/)).toBeNull();
});

it("the overview shows the labels of the object as cards of their own, only after the details are read", async () => {
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  expect(screen.queryByRole("region", { name: "Labels" })).toBeNull();
  load();
  const card = await screen.findByRole("region", { name: "Labels" });
  expect(card.textContent).toContain("app");
  expect(card.textContent).toContain("web");
  const data = fixture();
  data.metadata = { ...data.metadata, labels: {} };
  cleanup();
  invoke.mockImplementation(async () => data);
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  load();
  expect((await screen.findByRole("region", { name: "Labels" })).textContent).toContain(
    "Sem labels.",
  );
});

it("Logs is a section only for what has Pods to read, and Actions always holds the delete", () => {
  render(<ResourceDetail tab={tab} contextLabel="Local" onClose={vi.fn()} />);
  expect(sections().queryByRole("button", { name: "Logs" })).not.toBeNull();
  expect(
    within(panelOf("Ações")).getByRole("region", { name: "Excluir recurso", hidden: true }),
  ).toBeTruthy();
  cleanup();
  const service = { ...reference, resource: "services", name: "svc" };
  render(
    <ResourceDetail
      tab={{ ...tab, row: { ...tab.row, reference: service } }}
      contextLabel="Local"
      onClose={vi.fn()}
    />,
  );
  expect(sections().queryByRole("button", { name: "Logs" })).toBeNull();
  expect(
    sections()
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Visão geral", "YAML", "Eventos", "Ações"]);
});

it("a Secret keeps its reveal and hide controls above the sections, reachable from any of them", async () => {
  invoke.mockResolvedValue(secretFixture());
  render(<ResourceDetail tab={secretTab} contextLabel="Local" onClose={vi.fn()} />);
  openSecret();
  await screen.findByRole("button", { name: "Revelar YAML do Secret" });
  fireEvent.click(sections().getByRole("button", { name: "YAML" }));
  expect(screen.getByRole("button", { name: "Revelar YAML do Secret" })).toBeTruthy();
  revealSecret();
  expect(screen.getByLabelText("YAML do recurso")).toBeTruthy();
  fireEvent.click(sections().getByRole("button", { name: "Ações" }));
  fireEvent.click(screen.getByRole("button", { name: "Ocultar conteúdo" }));
  expect(screen.queryByLabelText("YAML do recurso")).toBeNull();
  expect(document.body.textContent).not.toContain("c3ludGhldGljLW9ubHk=");
});
