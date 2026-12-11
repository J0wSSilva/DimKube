// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TabBar } from "../../src/components/TabBar";
import { NamespaceMenu } from "../../src/components/NamespaceMenu";
import { ContextMenu } from "../../src/components/ContextMenu";
import { ResourceMenu } from "../../src/components/ResourceMenu";
import { ResourceTable, SKELETON_ROWS } from "../../src/components/ResourceTable";
import { ResourceDetail } from "../../src/components/ResourceDetail";
import { StatusBar } from "../../src/components/StatusBar";
import { StatusPill } from "../../src/components/StatusPill";
import { ReasonText, reasonTone } from "../../src/components/ReasonText";
import { ContextErrorNotice } from "../../src/components/ContextErrorNotice";
import { VersionBanner } from "../../src/components/VersionBanner";
import { formatAge, formatRowAge, formatSeconds } from "../../src/lib/age";
import { displayVersion } from "../../src/lib/version";
import {
  collectRows,
  filterRows,
  namespaceOptions,
  resourceLabel,
  summarizeContexts,
  type TableRow,
} from "../../src/lib/resources";

export const row: TableRow = {
  context: "local",
  uid: "uid",
  name: "api",
  namespace: "team",
  status: "Running",
  detail: "ContainerCreating",
  ready: "1/1",
  restarts: 1,
  ageSeconds: 60,
  reference: {
    connectionId: "local",
    group: "",
    version: "v1",
    resource: "pods",
    namespace: "team",
    name: "api",
    uid: "uid",
  },
};

describe("presentation boundaries", () => {
  it("formats invalid timestamps, clock skew and every age boundary", () => {
    for (const v of [null, undefined, "", "invalid"]) expect(formatAge(v, 0)).toBe("—");
    expect(formatAge(1000, 0)).toBe("há 0 s");
    for (const [seconds, label] of [
      [0, "há 0 s"],
      [59, "há 59 s"],
      [60, "há 1 min"],
      [3599, "há 59 min"],
      [3600, "há 1 h"],
      [86399, "há 23 h"],
      [86400, "há 1 d"],
    ] as const)
      expect(formatSeconds(seconds)).toBe(label);
    expect(formatRowAge(null, 0, 100)).toBe("—");
    expect(formatRowAge(Infinity, null)).toBe("—");
    expect(formatRowAge(60, null)).toBe("há 1 min");
    expect(formatRowAge(59, 1000, 2000)).toBe("há 1 min");
    expect(formatRowAge(1, 2000, 1000)).toBe("há 1 s");
    expect(displayVersion({ gitVersion: "v1.35.2-eks", major: "1", minor: "35" })).toBe("v1.35.2");
    expect(displayVersion({ gitVersion: "unknown", major: "1", minor: "35" })).toBe("v1.35");
  });
  it("filters only loaded rows, tolerates missing identities and failed contexts", () => {
    const results = {
      local: {
        context: "local",
        ok: true,
        rows: [row, { ...row, name: null }],
        error: null,
        partial: false,
        denied: false,
        continuation: null,
      },
    };
    expect(collectRows(results, ["missing", "local"])).toHaveLength(2);
    expect(filterRows([row], "pods", "other", "")).toEqual([]);
    expect(filterRows([row], "pods", "team", " API ")).toEqual([row]);
    expect(filterRows([row], "namespaces", "api", "")).toEqual([row]);
    expect(filterRows([{ ...row, namespace: null }], "persistentvolumes", "api", "")).toHaveLength(
      1,
    );
    expect(filterRows([{ ...row, namespace: null }], "nodes", "api", "")).toHaveLength(1);
    expect(filterRows([{ ...row, namespace: null }], "storageclasses", "api", "")).toHaveLength(1);
    expect(filterRows([{ ...row, name: null }], "pods", null, "api")).toEqual([]);
    expect(namespaceOptions(results, ["local"])).toEqual(["api"]);
    expect(resourceLabel("pods")).toBe("Pods");
    expect(summarizeContexts([], [])).toBe("Nenhum contexto");
    expect(summarizeContexts(["a"], ["a", "b"])).toBe("1 contexto");
    expect(summarizeContexts(["a", "b"], ["a", "b", "c"])).toBe("2 contextos");
    expect(summarizeContexts(["a"], ["a"])).toBe("Todos os contextos");
  });
  it.each([
    "Running",
    "Succeeded",
    "Disponível",
    "Active",
    "Pending",
    "Progredindo",
    "Terminating",
    "Failed",
    "Degradado",
    "ClusterIP",
    null,
  ])("keeps status %s readable without relying on color", (status) => {
    render(<StatusPill status={status} />);
    expect(screen.getByText(status || "—")).toBeTruthy();
  });
  it.each([
    ["Bound", "ok"],
    ["Pending", "warn"],
    ["Lost", "error"],
    ["Ativa", "ok"],
    ["Inativa", "warn"],
    ["Desconhecida", "muted"],
    ["Available", "ok"],
    ["Released", "warn"],
    ["Recycling", "muted"],
  ])("colors PVC phase %s as %s and keeps the text", (status, tone) => {
    render(<StatusPill status={status} />);
    expect(screen.getByText(status).className).toContain(`pill--${tone}`);
  });
  it.each([
    ["Init:Error", "warn"],
    ["(OOMKilled)", "warn"],
    ["CrashLoopBackOff", "error"],
    ["Pending", "warn"],
    ["Completed", "plain"],
  ])("classifies reason %s", (reason, tone) => {
    expect(reasonTone(reason)).toBe(tone);
    render(<ReasonText reason={reason} />);
    expect(screen.getByText(reason).className).toContain(tone);
  });
  it("shows missing reasons and isolates each failure/partial/denial message", () => {
    render(
      <>
        <ReasonText reason={null} />
        <ContextErrorNotice context="a" message="offline" />
        <ContextErrorNotice context="b" message="next page" kind="partial" />
        <ContextErrorNotice context="c" message="denied" kind="denied" />
      </>,
    );
    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.getAllByRole("alert")).toHaveLength(3);
    expect(screen.getByText("Falha em a:")).toBeTruthy();
    expect(screen.getByText("Lista parcial em b:")).toBeTruthy();
  });
  it.each([
    [0, null, 0],
    [1, null, 1],
    [1, 1, 2],
    [2, 1, 0],
  ])("reports connection counts %s/%s", (total, connected, versionUnknown) => {
    render(
      <StatusBar
        total={total}
        connected={connected}
        fetchedAt={connected === null ? null : 0}
        now={1000}
        deadlineSeconds={connected === null ? null : 30}
        versionUnknown={versionUnknown}
      />,
    );
    expect(screen.getByText("escrita só com confirmação")).toBeTruthy();
    expect(
      screen.getByText(
        total === 0
          ? "Nenhum contexto selecionado"
          : connected === null
            ? "Aguardando consulta"
            : `${connected} de ${total} conectados`,
      ),
    ).toBeTruthy();
  });
  it("exposes version details only for unsupported versions", () => {
    const version = {
      context: "local",
      gitVersion: "v1.33.2",
      major: "1",
      minor: "33",
      supported: false,
    };
    const { rerender } = render(
      <VersionBanner version={version} config={{ supportedMin: 34, supportedMax: 37 }} />,
    );
    expect(screen.queryByText("gitVersion")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ver detalhes" }));
    expect(screen.getByText("gitVersion")).toBeTruthy();
    rerender(
      <VersionBanner
        version={{ ...version, supported: true }}
        config={{ supportedMin: 34, supportedMax: 37 }}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("version banner claims", () => {
  const version = {
    context: "old",
    gitVersion: "v1.33.2",
    major: "1",
    minor: "33",
    supported: false,
  };

  it("says the range is declared and that writes are not blocked, and never calls the screen read-only", () => {
    render(<VersionBanner version={version} config={{ supportedMin: 34, supportedMax: 37 }} />);
    const text = screen.getByRole("status").textContent ?? "";
    expect(text).toContain("fora da faixa declarada (v1.33.2)");
    expect(text).toContain("Faixa declarada 1.34 a 1.37");
    expect(text).toContain("as escritas não são bloqueadas");
    expect(text).not.toMatch(/somente leitura|testada|suportada/i);
    fireEvent.click(screen.getByRole("button", { name: "Ver detalhes" }));
    expect(screen.getByText("Faixa declarada", { selector: "dt" })).toBeTruthy();
  });
});

describe("keyboard and menus", () => {
  it("wraps tab focus, supports endpoints and closes only closable tabs", () => {
    const select = vi.fn(),
      close = vi.fn();
    render(
      <TabBar
        tabs={[
          { id: "a", label: "A" },
          { id: "b", label: "B", closable: true },
        ]}
        activeId="a"
        onSelect={select}
        onClose={close}
      />,
    );
    const a = screen.getByRole("tab", { name: "A" }),
      b = screen.getByRole("tab", { name: "B" });
    for (const [key, target] of [
      ["ArrowLeft", "b"],
      ["ArrowRight", "b"],
      ["Home", "a"],
      ["End", "b"],
    ]) {
      fireEvent.keyDown(a, { key });
      expect(select).toHaveBeenLastCalledWith(target);
    }
    fireEvent.keyDown(b, { key: "ArrowRight" });
    expect(select).toHaveBeenLastCalledWith("a");
    fireEvent.keyDown(a, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
    fireEvent.keyDown(b, { key: "Delete" });
    expect(close).toHaveBeenCalledWith("b");
    fireEvent.keyDown(a, { key: "x" });
    fireEvent.click(b);
    expect(select).toHaveBeenLastCalledWith("b");
    fireEvent.click(screen.getByRole("button", { name: "Fechar B" }));
    expect(close).toHaveBeenCalledTimes(2);
  });
  it("validates explicit namespace boundaries, closes on selection, outside click and Escape", () => {
    const select = vi.fn();
    render(<NamespaceMenu options={["team"]} selected={null} onSelect={select} />);
    const toggle = screen.getByRole("button", { name: "Todos" });
    fireEvent.click(toggle);
    const search = screen.getByRole("searchbox");
    for (const invalid of ["Invalid", "-bad", "a".repeat(64)]) {
      fireEvent.change(search, { target: { value: invalid } });
      expect(screen.queryByText(/^Usar namespace /)).toBeNull();
    }
    fireEvent.change(search, { target: { value: "a".repeat(63) } });
    fireEvent.click(screen.getByText(/^Usar namespace /));
    expect(select).toHaveBeenCalledWith("a".repeat(63));
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "team" }));
    expect(select).toHaveBeenLastCalledWith("team");
    fireEvent.click(toggle);
    fireEvent.click(screen.getAllByRole("button", { name: "Todos" })[1]);
    expect(select).toHaveBeenLastCalledWith(null);
    fireEvent.click(toggle);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    fireEvent.mouseDown(document.body);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });
  it("filters contexts and preserves source order for selection", () => {
    const change = vi.fn();
    const contexts = [
      { id: "a", name: "dev", source: "one", trusted: true, current: true },
      { id: "b", name: "prod", source: "two", trusted: false, current: false },
      { id: "c", name: "broken", source: "three", trusted: true, current: false, error: "offline" },
    ];
    const { rerender } = render(
      <ContextMenu
        contexts={contexts}
        labels={{ a: "Dev", b: "Prod", c: "Broken" }}
        selected={["a"]}
        onChange={change}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "1 contexto" }));
    fireEvent.click(screen.getByRole("button", { name: /Prod/ }));
    expect(change).toHaveBeenLastCalledWith(["a", "b"]);
    fireEvent.click(screen.getByRole("button", { name: /Dev/ }));
    expect(change).toHaveBeenLastCalledWith([]);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "absent" } });
    expect(screen.getByText("Nenhum contexto encontrado.")).toBeTruthy();
    rerender(<ContextMenu contexts={[]} labels={{}} selected={[]} onChange={change} />);
    expect(screen.getByText("Nenhum contexto no kubeconfig.")).toBeTruthy();
  });
  it("groups related resources into independent menus with selection and partial counts", () => {
    const counts = vi.fn(() => ({
        pods: "1+",
        deployments: "0",
        statefulsets: null,
        replicasets: null,
        daemonsets: null,
        jobs: null,
        cronjobs: null,
        nodes: null,
        endpointslices: null,
        ingresses: null,
        networkpolicies: null,
        configmaps: null,
        serviceaccounts: null,
        secrets: null,
        persistentvolumeclaims: null,
        persistentvolumes: null,
        storageclasses: null,
        horizontalpodautoscalers: null,
        poddisruptionbudgets: null,
        roles: null,
        clusterroles: null,
        rolebindings: null,
        clusterrolebindings: null,
        services: null,
        namespaces: null,
        events: null,
        customresourcedefinitions: null,
        ingressclasses: null,
        priorityclasses: null,
        runtimeclasses: null,
        csidrivers: null,
        csinodes: null,
        volumeattachments: null,
        volumeattributesclasses: null,
        leases: null,
        limitranges: null,
        resourcequotas: null,
        podtemplates: null,
        certificatesigningrequests: null,
        validatingwebhookconfigurations: null,
        mutatingwebhookconfigurations: null,
        validatingadmissionpolicies: null,
        validatingadmissionpolicybindings: null,
        helmreleases: null,
      })),
      select = vi.fn();
    render(<ResourceMenu selected="pods" getCounts={counts} onSelect={select} />);
    expect(counts).toHaveBeenCalledTimes(1);
    const navigation = screen.getByRole("navigation", { name: "Recursos Kubernetes" });
    expect(navigation.textContent).not.toContain("em breve");
    expect(within(navigation).getAllByRole("button")).toHaveLength(44);
    for (const [group, labels] of [
      [
        "Workloads",
        [
          "Pods",
          "Deployments",
          "StatefulSets",
          "ReplicaSets",
          "DaemonSets",
          "Jobs",
          "CronJobs",
          "PodTemplates",
        ],
      ],
      [
        "Cluster",
        ["Nodes", "Namespaces", "Events", "PriorityClasses", "RuntimeClasses", "Leases", "CSRs"],
      ],
      ["Rede", ["EndpointSlices", "Ingresses", "NetworkPolicies", "Services", "IngressClasses"]],
      [
        "Configuração",
        ["ConfigMaps", "ServiceAccounts", "Secrets", "LimitRanges", "ResourceQuotas"],
      ],
      [
        "Armazenamento",
        [
          "PVCs",
          "PVs",
          "StorageClasses",
          "CSIDrivers",
          "CSINodes",
          "VolumeAttachments",
          "VolumeAttributesClasses",
        ],
      ],
      ["Disponibilidade", ["HPAs", "PDBs"]],
      ["RBAC", ["Roles", "ClusterRoles", "RoleBindings", "ClusterRoleBindings"]],
      [
        "Extensões",
        [
          "CRDs",
          "ValidatingWebhooks",
          "MutatingWebhooks",
          "AdmissionPolicies",
          "AdmissionPolicyBindings",
        ],
      ],
    ] as const) {
      const menu = within(navigation).getByRole("group", { name: group });
      expect(
        within(menu)
          .getAllByRole("button")
          .map((button) => button.getAttribute("aria-label")),
      ).toEqual(labels);
    }
    expect(screen.getByRole("button", { name: "Pods" }).getAttribute("aria-current")).toBe("page");
    expect(navigation.querySelector("[aria-expanded]")).toBeNull();
    expect(screen.getByRole("button", { name: "ConfigMaps" })).toBeTruthy();
    expect(screen.getByText(/“\+” indica/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Deployments/ }));
    expect(select).toHaveBeenCalledWith("deployments");
  });
});

describe("resource identity in tables and details", () => {
  it("does not open incomplete identities and keeps HTML payloads as text", () => {
    const open = vi.fn();
    render(
      <ResourceTable
        kind="pods"
        rows={[
          {
            ...row,
            name: "<img src=x onerror=alert(1)>",
            reference: null,
            ready: null,
            restarts: null,
          },
        ]}
        loading={false}
        fetchedAt={null}
        now={0}
        onOpen={open}
      />,
    );
    const tr = screen.getAllByRole("row")[1];
    fireEvent.doubleClick(tr);
    fireEvent.keyDown(tr, { key: "Enter" });
    expect(open).not.toHaveBeenCalled();
    expect(tr.getAttribute("aria-disabled")).toBe("true");
    expect(document.querySelector("img")).toBeNull();
  });
  it("navigates bounded rows by keyboard and opens the exact selected identity", () => {
    const open = vi.fn();
    const second = {
      ...row,
      name: "worker",
      reference: { ...row.reference!, name: "worker", uid: "other" },
    };
    const { unmount } = render(
      <ResourceTable
        kind="pods"
        rows={[row, second]}
        loading={false}
        fetchedAt={0}
        now={1000}
        onOpen={open}
      />,
    );
    const [a, b] = screen.getAllByRole("row").slice(1);
    for (const key of ["ArrowDown", "End"]) {
      fireEvent.keyDown(a, { key });
      expect(document.activeElement).toBe(b);
    }
    for (const key of ["ArrowUp", "Home"]) {
      fireEvent.keyDown(b, { key });
      expect(document.activeElement).toBe(a);
    }
    fireEvent.keyDown(a, { key: " " });
    expect(open).not.toHaveBeenCalled();
    fireEvent.keyDown(a, { key: "Enter" });
    expect(open).toHaveBeenLastCalledWith(row);
    fireEvent.click(b);
    fireEvent.doubleClick(b);
    expect(open).toHaveBeenLastCalledWith(second);
    fireEvent.keyDown(a, { key: "x" });
    unmount();
  });
  it.each(["services", "namespaces"] as const)("renders %s columns and missing values", (kind) => {
    render(
      <ResourceTable
        kind={kind}
        rows={[
          {
            ...row,
            namespace: null,
            name: null,
            detail: null,
            status: null,
            ageSeconds: null,
            reference: null,
          },
        ]}
        loading={false}
        fetchedAt={null}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Detalhe" })).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "Namespace" }) === null).toBe(
      kind === "namespaces",
    );
  });
  it("renders a bounded loading skeleton", () => {
    render(<ResourceTable kind="pods" rows={[row]} loading fetchedAt={null} now={0} />);
    expect(document.querySelectorAll("tbody tr")).toHaveLength(SKELETON_ROWS);
    expect(SKELETON_ROWS).toBeLessThanOrEqual(40);
    expect(screen.queryByText("api")).toBeNull();
  });
  it("closes a detail with Escape or the close button, preserving cluster identity", () => {
    const close = vi.fn();
    const tab = {
      id: "detail",
      key: "key",
      row: {
        ...row,
        status: null,
        detail: null,
        reference: { ...row.reference!, namespace: null },
      },
      capturedAt: 0,
    };
    render(<ResourceDetail tab={tab} contextLabel="Local" onClose={close} />);
    expect(screen.getByText("Escopo do cluster")).toBeTruthy();
    expect(screen.getByText("uid")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("tabpanel"), { key: "x" });
    expect(close).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("tabpanel"), { key: "Escape" });
    fireEvent.click(
      within(screen.getByRole("tabpanel")).getByRole("button", { name: /Fechar detalhes/ }),
    );
    expect(close).toHaveBeenCalledTimes(2);
  });
});

it.each(["2/3", null])("StatefulSet columns show readiness %s and namespace", (ready) => {
  render(
    <ResourceTable
      kind="statefulsets"
      rows={[{ ...row, ready }]}
      loading={false}
      fetchedAt={0}
      now={0}
    />,
  );
  expect(screen.getByRole("columnheader", { name: "Réplicas prontas" })).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
  expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Detalhe" })).toBeNull();
  expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(ready ?? "—");
});

it.each(["2/3", null])("ReplicaSet columns show readiness %s and namespace", (ready) => {
  render(
    <ResourceTable
      kind="replicasets"
      rows={[{ ...row, ready }]}
      loading={false}
      fetchedAt={0}
      now={0}
    />,
  );
  expect(screen.getByRole("columnheader", { name: "Réplicas prontas" })).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
  expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Detalhe" })).toBeNull();
  expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(ready ?? "—");
});

it.each(["2/3", null])("DaemonSet columns show readiness %s and namespace", (ready) => {
  render(
    <ResourceTable
      kind="daemonsets"
      rows={[{ ...row, ready }]}
      loading={false}
      fetchedAt={0}
      now={0}
    />,
  );
  expect(screen.getByRole("columnheader", { name: "Nós prontos" })).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
  expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Detalhe" })).toBeNull();
  expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(ready ?? "—");
});

it.each(["Complete", "Failed", "Suspended", "FailureTarget", "SuccessCriteriaMet", null])(
  "Jobs show reported condition %s and completions",
  (status) => {
    render(
      <ResourceTable
        kind="jobs"
        rows={[{ ...row, status, ready: null, detail: "2/3 conclusões" }]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Condição" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Conclusões" })).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "Ready" })).toBeNull();
    expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(status ?? "—");
    expect(screen.getByRole("cell", { name: "2/3 conclusões" })).toBeTruthy();
  },
);

it.each(["Suspensos", "Habilitados", null])(
  "CronJobs show future starts %s without readiness",
  (status) => {
    render(
      <ResourceTable
        kind="cronjobs"
        rows={[{ ...row, status, ready: null, detail: "Agenda: @daily; Jobs ativos: 1" }]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Novos disparos" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Agendamento e execuções" })).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "Ready" })).toBeNull();
    expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(status ?? "—");
    expect(screen.getByRole("cell", { name: "Agenda: @daily; Jobs ativos: 1" })).toBeTruthy();
  },
);

it.each(["IPv4", "IPv6", "FQDN", null])(
  "EndpointSlices show address type %s with namespace and slice counts",
  (status) => {
    render(
      <ResourceTable
        kind="endpointslices"
        rows={[{ ...row, status, ready: null, detail: "Service: web; Endpoints: 2" }]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Tipo de endereço" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Service e endpoints do slice" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(status ?? "—");
    expect(screen.getByRole("cell", { name: "Service: web; Endpoints: 2" })).toBeTruthy();
  },
);

it.each(["Ready", "NotReady", "Unknown", null])(
  "Nodes show Ready %s with independent cordon and no namespace",
  (status) => {
    render(
      <ResourceTable
        kind="nodes"
        rows={[
          {
            ...row,
            namespace: null,
            status,
            detail: "Agendamento: bloqueado (cordon); Capacidade cpu: 4; Allocatable cpu: 3500m",
          },
        ]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.queryByRole("columnheader", { name: "Namespace" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Ready" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Agendamento e recursos" })).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[2].textContent).toBe(status ?? "—");
    expect(screen.getByRole("cell", { name: /bloqueado.*3500m/ })).toBeTruthy();
  },
);

it.each(["nginx", null])(
  "Ingresses show declared class %s and routing without health",
  (status) => {
    render(
      <ResourceTable
        kind="ingresses"
        rows={[
          {
            ...row,
            status,
            ready: null,
            detail: "Hosts: web.example.test; Endereços reportados: 192.0.2.1",
          },
        ]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Classe declarada" })).toBeTruthy();
    expect(
      screen.getByRole("columnheader", { name: "Hosts, backend padrão e endereços" }),
    ).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(status ?? "—");
    expect(screen.getByRole("cell", { name: /Hosts: web.example.test/ })).toBeTruthy();
  },
);

it.each(["Ingress, Egress", null])(
  "NetworkPolicies show directions %s and routing without health",
  (status) => {
    render(
      <ResourceTable
        kind="networkpolicies"
        rows={[
          {
            ...row,
            status,
            ready: null,
            detail: "Pods: todos no namespace; Regras Ingress: 0; Regras Egress: 1",
          },
        ]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Direções da política" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Seletor e regras declaradas" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(status ?? "—");
    expect(screen.getByRole("cell", { name: /Pods: todos no namespace/ })).toBeTruthy();
  },
);

it.each(["Sim", "Não", "Não (padrão)", null])(
  "ConfigMaps show immutability %s and routing without health",
  (status) => {
    render(
      <ResourceTable
        kind="configmaps"
        rows={[
          {
            ...row,
            status,
            ready: null,
            detail: "data: 1; binaryData: 1",
          },
        ]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Imutável" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Chaves por campo" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(status ?? "—");
    expect(screen.getByRole("cell", { name: /data: 1; binaryData: 1/ })).toBeTruthy();
  },
);

it("Secrets table exposes only metadata columns and never summary or value fields", () => {
  render(
    <ResourceTable
      kind="secrets"
      rows={[
        {
          ...row,
          reference: { ...row.reference!, resource: "secrets" },
          status: null,
          detail: null,
          ready: null,
          restarts: null,
        },
      ]}
      loading={false}
      fetchedAt={0}
      now={0}
    />,
  );
  expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
    "Nome",
    "Namespace",
    "Contexto",
    "Criado",
  ]);
  expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Detalhe" })).toBeNull();
  expect(screen.getAllByRole("row")[1].children).toHaveLength(4);
});

it.each(["Sim", "Não", "Não informado", null])(
  "ServiceAccounts show declared automount %s and references without health",
  (status) => {
    render(
      <ResourceTable
        kind="serviceaccounts"
        rows={[
          {
            ...row,
            status,
            ready: null,
            detail: "secrets: 1; imagePullSecrets: 1",
          },
        ]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Automount declarado" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Referências declaradas" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(status ?? "—");
    expect(screen.getByRole("cell", { name: /secrets: 1; imagePullSecrets: 1/ })).toBeTruthy();
  },
);

it.each(["Bound", "Pending", "Lost", null])(
  "PVCs show phase %s with declared storage details and no health claim",
  (status) => {
    render(
      <ResourceTable
        kind="persistentvolumeclaims"
        rows={[
          {
            ...row,
            status,
            ready: null,
            detail: "Solicitado: 5Gi; capacidade: 5Gi; classe: fast; acesso: RWO; volume: pv-1",
          },
        ]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Fase" })).toBeTruthy();
    expect(
      screen.getByRole("columnheader", {
        name: "Solicitação, capacidade, classe, acesso e volume",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(status ?? "—");
    expect(
      screen.getByRole("cell", { name: /classe: fast; acesso: RWO; volume: pv-1/ }),
    ).toBeTruthy();
  },
);

it.each(["Available", "Bound", "Released", "Failed", null])(
  "PVs show phase %s as cluster-scoped without namespace or health claims",
  (status) => {
    render(
      <ResourceTable
        kind="persistentvolumes"
        rows={[
          {
            ...row,
            namespace: null,
            status,
            detail:
              "Capacidade: 10Gi; classe: fast; acesso: RWO; recuperação: Retain; claim: team-a/data",
          },
        ]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.queryByRole("columnheader", { name: "Namespace" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Fase" })).toBeTruthy();
    expect(
      screen.getByRole("columnheader", { name: "Capacidade, classe, acesso, recuperação e claim" }),
    ).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[2].textContent).toBe(status ?? "—");
    expect(
      screen.getByRole("cell", { name: /recuperação: Retain; claim: team-a\/data/ }),
    ).toBeTruthy();
  },
);

it.each(["Sim", "Não", null])(
  "StorageClasses show default marker %s as cluster-scoped with declared fields only",
  (status) => {
    render(
      <ResourceTable
        kind="storageclasses"
        rows={[
          {
            ...row,
            namespace: null,
            status,
            detail:
              "Provisionador: ebs.csi.aws.com; recuperação: Delete; vínculo: WaitForFirstConsumer; expansão: Sim",
          },
        ]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.queryByRole("columnheader", { name: "Namespace" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Classe padrão" })).toBeTruthy();
    expect(
      screen.getByRole("columnheader", { name: "Provisionador, recuperação, vínculo e expansão" }),
    ).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[2].textContent).toBe(status ?? "—");
    expect(
      screen.getByRole("cell", { name: /ebs\.csi\.aws\.com; recuperação: Delete/ }),
    ).toBeTruthy();
  },
);

it.each(["Ativa", "Inativa", "Desconhecida", null])(
  "HPAs show ScalingActive %s with declared scaling and no health claim",
  (status) => {
    render(
      <ResourceTable
        kind="horizontalpodautoscalers"
        rows={[
          {
            ...row,
            status,
            ready: null,
            detail:
              "Alvo: Deployment/web; réplicas: 2 atual, 3 desejado; limites: 2–5; métricas declaradas: 1",
          },
        ]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Escala ativa" })).toBeTruthy();
    expect(
      screen.getByRole("columnheader", { name: "Alvo, réplicas, limites e métricas" }),
    ).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(status ?? "—");
    expect(
      screen.getByRole("cell", { name: /Alvo: Deployment\/web; réplicas: 2 atual/ }),
    ).toBeTruthy();
  },
);

it.each(["0", "2", null])(
  "PDBs show %s allowed disruptions with declared thresholds and no health claim",
  (status) => {
    render(
      <ResourceTable
        kind="poddisruptionbudgets"
        rows={[
          {
            ...row,
            status,
            ready: null,
            detail:
              "Mínimo disponível: 50%; máximo indisponível: —; saudáveis: 3 atual, 2 desejado; pods esperados: 4",
          },
        ]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Disrupções permitidas" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Mínimo, máximo e saudáveis" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(status ?? "—");
    expect(
      screen.getByRole("cell", { name: /Mínimo disponível: 50%; máximo indisponível: —/ }),
    ).toBeTruthy();
    expect(document.querySelector(".pill--ok, .pill--warn, .pill--error")).toBeNull();
  },
);

it.each(["0", "3", null])(
  "Roles show %s declared rules with distinct counts and no binding claim",
  (status) => {
    render(
      <ResourceTable
        kind="roles"
        rows={[
          {
            ...row,
            status,
            ready: null,
            detail: "Regras: 3; verbos distintos: 4; recursos distintos: 2",
          },
        ]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Regras" })).toBeTruthy();
    expect(
      screen.getByRole("columnheader", { name: "Regras, verbos e recursos distintos" }),
    ).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(status ?? "—");
    expect(
      screen.getByRole("cell", { name: "Regras: 3; verbos distintos: 4; recursos distintos: 2" }),
    ).toBeTruthy();
    expect(document.querySelector(".pill--ok, .pill--warn, .pill--error")).toBeNull();
  },
);

it.each(["0", "3", null])(
  "ClusterRoles show %s declared rules as cluster-scoped without binding or aggregation claims",
  (status) => {
    const summary =
      "Regras: 3; verbos distintos: 4; recursos distintos: 2; URLs não de recurso distintas: 1; agregação: declarada";
    render(
      <ResourceTable
        kind="clusterroles"
        rows={[{ ...row, namespace: null, status, ready: null, detail: summary }]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.queryByRole("columnheader", { name: "Namespace" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Regras" })).toBeTruthy();
    expect(
      screen.getByRole("columnheader", { name: "Regras, verbos, recursos, URLs e agregação" }),
    ).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[2].textContent).toBe(status ?? "—");
    expect(screen.getByRole("cell", { name: summary })).toBeTruthy();
    expect(document.querySelector(".pill--ok, .pill--warn, .pill--error")).toBeNull();
  },
);

it.each(["0", "3", null])(
  "RoleBindings show %s subjects with a declared reference and no resolution claim",
  (status) => {
    const summary =
      "Referência: ClusterRole/view; subjects: 3; usuários: 1; grupos: 1; ServiceAccounts: 1; outros: 0";
    render(
      <ResourceTable
        kind="rolebindings"
        rows={[{ ...row, status, ready: null, detail: summary }]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Subjects" })).toBeTruthy();
    expect(
      screen.getByRole("columnheader", { name: "Referência e subjects por tipo" }),
    ).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(status ?? "—");
    expect(screen.getByRole("cell", { name: summary })).toBeTruthy();
    expect(document.querySelector(".pill--ok, .pill--warn, .pill--error")).toBeNull();
  },
);

it.each(["0", "3", null])(
  "ClusterRoleBindings show %s subjects as cluster-scoped with a declared reference and no resolution claim",
  (status) => {
    const summary =
      "Referência: ClusterRole/view; subjects: 3; usuários: 1; grupos: 1; ServiceAccounts: 1; outros: 0";
    render(
      <ResourceTable
        kind="clusterrolebindings"
        rows={[{ ...row, namespace: null, status, ready: null, detail: summary }]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.queryByRole("columnheader", { name: "Namespace" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Subjects" })).toBeTruthy();
    expect(
      screen.getByRole("columnheader", { name: "Referência e subjects por tipo" }),
    ).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[2].textContent).toBe(status ?? "—");
    expect(screen.getByRole("cell", { name: summary })).toBeTruthy();
    expect(document.querySelector(".pill--ok, .pill--warn, .pill--error")).toBeNull();
  },
);

it.each(["Warning", "Normal", null])(
  "Events show type %s as a namespaced row with reason, declared object and no resolution claim",
  (status) => {
    const summary =
      "Motivo: BackOff; objeto: Pod/web-1; ocorrências: 4; última: 2026-10-21T11:59:00Z";
    render(
      <ResourceTable
        kind="events"
        rows={[{ ...row, namespace: "team-a", status, ready: null, detail: summary }]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Tipo" })).toBeTruthy();
    expect(
      screen.getByRole("columnheader", { name: "Motivo, objeto, ocorrências e última" }),
    ).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull();
    expect(screen.getAllByRole("row")[1].children[3].textContent).toBe(status ?? "—");
    expect(screen.getByRole("cell", { name: summary })).toBeTruthy();
    expect(document.querySelectorAll(".pill--warn").length).toBe(status === "Warning" ? 1 : 0);
    expect(document.querySelector(".pill--ok, .pill--error")).toBeNull();
  },
);

it.each([
  ["Estabelecido", "pill--ok"],
  ["Não estabelecido", "pill--warn"],
  ["Terminando", "pill--warn"],
  [null, null],
])(
  "CRDs show %s as a cluster-scoped row with group, kind, scope and versions and no custom resource claim",
  (status, tone) => {
    const summary =
      "Grupo: example.com; kind: Widget; escopo: Namespaced; versões: v1 (servida, armazenada)";
    render(
      <ResourceTable
        kind="customresourcedefinitions"
        rows={[{ ...row, namespace: null, status, ready: null, detail: summary }]}
        loading={false}
        fetchedAt={0}
        now={0}
      />,
    );
    expect(screen.queryByRole("columnheader", { name: "Namespace" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Estabelecimento" })).toBeTruthy();
    expect(
      screen.getByRole("columnheader", { name: "Grupo, kind, escopo e versões" }),
    ).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull();
    expect(screen.getByRole("cell", { name: summary })).toBeTruthy();
    expect(document.querySelectorAll(".pill").length).toBe(status ? 1 : 0);
    if (tone) expect(document.querySelectorAll(`.${tone}`).length).toBe(1);
    expect(document.querySelector(".pill--error")).toBeNull();
  },
);

it("summarizes the selected contexts in the language asked, Portuguese by default", () => {
  expect(summarizeContexts([], [], "en")).toBe("No contexts");
  expect(summarizeContexts(["a"], ["a", "b"], "en")).toBe("1 context");
  expect(summarizeContexts(["a", "b"], ["a", "b", "c"], "en")).toBe("2 contexts");
  expect(summarizeContexts(["a"], ["a"], "en")).toBe("All contexts");
  expect(summarizeContexts([], [], "pt-BR")).toBe("Nenhum contexto");
});
