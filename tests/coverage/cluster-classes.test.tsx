// @vitest-environment jsdom
// The seven cluster-scoped classes of the catalog (IngressClasses, PriorityClasses, RuntimeClasses,
// CSIDrivers, CSINodes, VolumeAttachments, VolumeAttributesClasses): the list, the columns, the
// detail header and its help text, in both languages, and the identity the contract pins.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import { ResourceTable } from "../../src/components/ResourceTable";
import { I18nProvider } from "../../src/lib/i18n-context";
import type { Language } from "../../src/lib/i18n";
import { tableColumns } from "../../src/lib/columns";
import { parseResourceDetail } from "../../src/lib/resource-detail-contract";
import { RESOURCES, filterRows, isClusterScoped, type TableRow } from "../../src/lib/resources";
import type { ResourceKind, ResourceRef } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
afterEach(() => cleanup());

type Case = {
  kind: ResourceKind;
  group: string;
  kindName: string;
  label: string;
  menuGroup: string;
  status: string | null;
  detail: string;
  /** Column headers and header lines, [Portuguese, English]. */
  statusLabel: [string, string];
  detailLabel: [string, string];
  /** What the row reads in English, and the words the help text must carry. */
  statusEn: string | null;
  detailEn: string;
  help: [string, string];
};

const CASES: Case[] = [
  {
    kind: "ingressclasses",
    group: "networking.k8s.io",
    kindName: "IngressClass",
    label: "IngressClasses",
    menuGroup: "Rede",
    status: "Sim",
    detail: "Controlador: k8s.io/ingress-nginx; parâmetros: IngressParameters/external-lb",
    statusLabel: ["Classe padrão", "Default class"],
    detailLabel: ["Controlador e parâmetros", "Controller and parameters"],
    statusEn: "Yes",
    detailEn: "Controller: k8s.io/ingress-nginx; parameters: IngressParameters/external-lb",
    help: ["grupo networking.k8s.io", "group networking.k8s.io"],
  },
  {
    kind: "priorityclasses",
    group: "scheduling.k8s.io",
    kindName: "PriorityClass",
    label: "PriorityClasses",
    menuGroup: "Cluster",
    status: "1000000",
    detail: "Padrão global: Não; preempção: Never",
    statusLabel: ["Valor", "Value"],
    detailLabel: ["Padrão global e preempção", "Global default and preemption"],
    statusEn: "1000000",
    detailEn: "Global default: No; preemption: Never",
    help: ["grupo scheduling.k8s.io", "group scheduling.k8s.io"],
  },
  {
    kind: "runtimeclasses",
    group: "node.k8s.io",
    kindName: "RuntimeClass",
    label: "RuntimeClasses",
    menuGroup: "Cluster",
    status: "runsc",
    detail: "Overhead: declarado; nodeSelector: 1; tolerations: 2",
    statusLabel: ["Handler do runtime", "Runtime handler"],
    detailLabel: [
      "Overhead, seletor de nós e tolerations",
      "Overhead, node selector and tolerations",
    ],
    statusEn: "runsc",
    detailEn: "Overhead: declared; nodeSelector: 1; tolerations: 2",
    help: ["grupo node.k8s.io", "group node.k8s.io"],
  },
  {
    kind: "csidrivers",
    group: "storage.k8s.io",
    kindName: "CSIDriver",
    label: "CSIDrivers",
    menuGroup: "Armazenamento",
    status: "Sim",
    detail:
      "Informações do Pod: Não; capacidade: Sim; fsGroupPolicy: File; modos: Persistent, Ephemeral",
    statusLabel: ["Anexo exigido", "Attach required"],
    detailLabel: [
      "Informações do Pod, capacidade, fsGroup e modos",
      "Pod info, capacity, fsGroup and modes",
    ],
    statusEn: "Yes",
    detailEn:
      "Pod information: No; capacity: Yes; fsGroupPolicy: File; modes: Persistent, Ephemeral",
    help: ["O driver não é contatado", "The driver is not contacted"],
  },
  {
    kind: "csinodes",
    group: "storage.k8s.io",
    kindName: "CSINode",
    label: "CSINodes",
    menuGroup: "Armazenamento",
    status: "2",
    detail: "Drivers: ebs.csi.aws.com, efs.csi.aws.com",
    statusLabel: ["Quantidade de drivers", "Driver count"],
    detailLabel: ["Drivers declarados", "Declared drivers"],
    statusEn: "2",
    detailEn: "Drivers: ebs.csi.aws.com, efs.csi.aws.com",
    help: ["com o mesmo nome do Node", "named after the Node"],
  },
  {
    kind: "volumeattachments",
    group: "storage.k8s.io",
    kindName: "VolumeAttachment",
    label: "VolumeAttachments",
    menuGroup: "Armazenamento",
    status: "Não",
    detail: "Attacher: ebs.csi.aws.com; nó: node-1; volume: pv-1; erro: Sim",
    statusLabel: ["Anexado", "Attached"],
    detailLabel: ["Attacher, nó, volume e erro", "Attacher, node, volume and error"],
    statusEn: "No",
    detailEn: "Attacher: ebs.csi.aws.com; node: node-1; volume: pv-1; error: Yes",
    help: ["não confirma que o volume está montado", "does not confirm that the volume is mounted"],
  },
  {
    kind: "volumeattributesclasses",
    group: "storage.k8s.io",
    kindName: "VolumeAttributesClass",
    label: "VolumeAttributesClasses",
    menuGroup: "Armazenamento",
    status: "ebs.csi.aws.com",
    detail: "Parâmetros declarados: 2",
    statusLabel: ["Driver do CSI", "CSI driver"],
    detailLabel: ["Parâmetros declarados", "Declared parameters"],
    statusEn: "ebs.csi.aws.com",
    detailEn: "Declared parameters: 2",
    help: ["indisponível, não como vazia", "unavailable, not as empty"],
  },
];

const referenceOf = (c: Case): ResourceRef => ({
  connectionId: "local",
  group: c.group,
  version: "v1",
  resource: c.kind,
  namespace: null,
  name: "item",
  uid: "uid-1",
});

const rowOf = (c: Case, status: string | null = c.status): TableRow => ({
  context: "local",
  reference: referenceOf(c),
  uid: "uid-1",
  name: "item",
  namespace: null,
  status,
  detail: c.detail,
  ready: null,
  restarts: null,
  ageSeconds: 60,
});

const tabOf = (c: Case, status: string | null = c.status): DetailTab => ({
  id: "detail-1",
  key: "target",
  capturedAt: 0,
  row: rowOf(c, status),
});

const inLanguage = (language: Language, element: React.ReactElement) => (
  <I18nProvider language={language}>{element}</I18nProvider>
);

const table = (c: Case, language: Language, rows: TableRow[]) =>
  render(
    inLanguage(
      language,
      <ResourceTable kind={c.kind} rows={rows} loading={false} fetchedAt={0} now={60_000} />,
    ),
  );

describe("the catalog entries", () => {
  it("lists each class once, in its group, as a cluster-scoped kind that ignores the namespace", () => {
    for (const c of CASES) {
      const entries = RESOURCES.filter((resource) => resource.id === c.kind);
      expect(entries, c.kind).toEqual([{ id: c.kind, label: c.label, group: c.menuGroup }]);
      expect(isClusterScoped(c.kind), c.kind).toBe(true);
      // The selected namespace neither filters nor hides a cluster-scoped row.
      const rows = [rowOf(c)];
      expect(filterRows(rows, c.kind, "team-a", ""), c.kind).toHaveLength(1);
      expect(filterRows(rows, c.kind, null, "item"), c.kind).toHaveLength(1);
      expect(filterRows(rows, c.kind, null, "other"), c.kind).toHaveLength(0);
    }
    expect(RESOURCES).toHaveLength(44);
    expect(new Set(RESOURCES.map((resource) => resource.id)).size).toBe(44);
  });

  it("has no namespace column and the two summary columns, whatever the actions", () => {
    for (const c of CASES) {
      for (const instances of [false, true]) {
        const columns = tableColumns(c.kind, false, instances);
        expect(
          columns.map((column) => column.id),
          c.kind,
        ).toEqual(
          instances
            ? ["name", "context", "status", "detail", "age", "actions"]
            : ["name", "context", "status", "detail", "age"],
        );
        expect(columns.find((column) => column.id === "status")?.label).toBe(c.statusLabel[0]);
        expect(columns.find((column) => column.id === "detail")?.label).toBe(c.detailLabel[0]);
      }
    }
  });
});

describe.each(["pt-BR", "en"] as const)("the table in %s", (language) => {
  const index = language === "en" ? 1 : 0;
  it.each(CASES.map((c) => [c.kind, c] as const))(
    "%s shows its summary columns, its row and no namespace",
    (_kind, c) => {
      table(c, language, [rowOf(c)]);
      expect(screen.queryByRole("columnheader", { name: "Namespace" })).toBeNull();
      expect(screen.getByRole("columnheader", { name: c.statusLabel[index] })).toBeTruthy();
      expect(screen.getByRole("columnheader", { name: c.detailLabel[index] })).toBeTruthy();
      const cells = screen.getAllByRole("row")[1].children;
      expect(cells[2].textContent).toBe((language === "en" ? c.statusEn : c.status) ?? "—");
      expect(
        screen.getByRole("cell", { name: language === "en" ? c.detailEn : c.detail }),
      ).toBeTruthy();
    },
  );

  it.each(CASES.map((c) => [c.kind, c] as const))(
    "%s shows a row without status as unknown, not as a made-up value",
    (_kind, c) => {
      table(c, language, [rowOf(c, null)]);
      expect(screen.getAllByRole("row")[1].children[2].textContent).toBe("—");
    },
  );

  it("opens a row only when it has a complete identity", () => {
    const c = CASES[0];
    const open = vi.fn();
    render(
      inLanguage(
        language,
        <ResourceTable
          kind={c.kind}
          rows={[rowOf(c), { ...rowOf(c), reference: null, name: "incomplete" }]}
          loading={false}
          fetchedAt={0}
          now={0}
          onOpen={open}
        />,
      ),
    );
    const rows = screen.getAllByRole("row");
    fireEvent.doubleClick(rows[1]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0].reference).toEqual(referenceOf(c));
    expect(rows[1].getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.doubleClick(rows[2]);
    fireEvent.keyDown(rows[2], { key: "Enter" });
    expect(open).toHaveBeenCalledTimes(1);
    expect(rows[2].getAttribute("aria-disabled")).toBe("true");
  });
});

describe.each(["pt-BR", "en"] as const)("the detail in %s", (language) => {
  const index = language === "en" ? 1 : 0;
  it.each(CASES.map((c) => [c.kind, c] as const))(
    "%s names its scope, its header lines and its help, and loads nothing by itself",
    (_kind, c) => {
      invoke.mockReset();
      render(
        inLanguage(
          language,
          <ResourceDetail tab={tabOf(c)} contextLabel="fixture" onClose={() => {}} />,
        ),
      );
      expect(invoke).not.toHaveBeenCalled();
      expect(
        screen.getByText(language === "en" ? "Cluster scope" : "Escopo do cluster"),
      ).toBeTruthy();
      expect(screen.getByText(c.statusLabel[index]).nextElementSibling?.textContent).toBe(
        (language === "en" ? c.statusEn : c.status) ?? "—",
      );
      expect(screen.getByText(c.detailLabel[index]).nextElementSibling?.textContent).toBe(
        language === "en" ? c.detailEn : c.detail,
      );
      expect(screen.getByText(new RegExp(c.help[index]))).toBeTruthy();
      // The help paragraph ends by saying it is read-only, in the language of the screen.
      const help = screen.getByText(new RegExp(c.help[index])).textContent ?? "";
      expect(help).toMatch(language === "en" ? /Read-only.$/ : /Somente leitura.$/);
      expect(help).toMatch(
        language === "en" ? /^Cluster-scoped resource/ : /^Recurso de escopo do cluster/,
      );
    },
  );
});

describe("the detail contract", () => {
  const snapshot = (c: Case, target = referenceOf(c)) => ({
    reference: target,
    kind: c.kindName,
    yaml: `apiVersion: ${c.group}/v1\nkind: ${c.kindName}\nmetadata:\n  name: item\n`,
    metadata: { name: "item", uid: "uid-1" },
    conditions: [],
    events: [
      {
        type: "Warning",
        reason: "BackOff",
        message: "tentando",
        involvedObject: {
          uid: "uid-1",
          name: "item",
          apiVersion: `${c.group}/v1`,
          kind: c.kindName,
        },
      },
    ],
    eventsError: null,
    eventsPartial: false,
  });

  it.each(CASES.map((c) => [c.kind, c] as const))(
    "%s accepts its own object and refuses any other identity",
    (_kind, c) => {
      const target = referenceOf(c);
      const good = snapshot(c);
      expect(parseResourceDetail(good, target)).toBe(good);
      for (const foreign of [
        { kind: "Node" },
        { kind: "StorageClass" },
        { apiVersion: "v1" },
        { apiVersion: `${c.group}/v1beta1` },
        { namespace: "team" },
        { uid: "other" },
        { name: "other" },
      ]) {
        const changed = structuredClone(good);
        Object.assign(changed.events[0].involvedObject, foreign);
        expect(() => parseResourceDetail(changed, target), JSON.stringify(foreign)).toThrow(
          /incompatível/,
        );
      }
      // The detail of another kind is not this one.
      const other = { ...snapshot(c), kind: "Pod" };
      expect(() => parseResourceDetail(other, target)).toThrow(/incompatível/);
      // A namespaced identity is not a cluster-scoped one.
      const namespaced = { ...target, namespace: "team" };
      expect(() => parseResourceDetail(snapshot(c, namespaced), namespaced)).toThrow(
        /incompatível/,
      );
    },
  );

  it("never takes the class of one API group for another", () => {
    const [ingress, priority] = CASES;
    const wrongGroup = { ...referenceOf(ingress), group: priority.group };
    expect(() => parseResourceDetail(snapshot(ingress, wrongGroup), wrongGroup)).toThrow(
      /incompatível/,
    );
    const wrongVersion = { ...referenceOf(ingress), version: "v1beta1" };
    expect(() => parseResourceDetail(snapshot(ingress, wrongVersion), wrongVersion)).toThrow(
      /incompatível/,
    );
  });
});

describe("the status pill", () => {
  it("shows the values of these kinds as neutral facts, never as health", () => {
    for (const c of CASES) {
      const { container, unmount } = table(c, "pt-BR", [rowOf(c)]);
      const pill = container.querySelector(".pill");
      expect(pill?.className, c.kind).toContain("pill--muted");
      unmount();
    }
  });
});
