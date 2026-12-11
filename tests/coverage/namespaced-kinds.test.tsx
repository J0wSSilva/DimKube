// @vitest-environment jsdom
// The four namespaced kinds added to the catalog (Leases, LimitRanges, ResourceQuotas, PodTemplates):
// the list, the columns, the detail header and its help text, in both languages, and the identity the
// contract pins. A namespaced identity keeps the namespace of its row; nothing here is cluster-wide.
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
    kind: "leases",
    group: "coordination.k8s.io",
    kindName: "Lease",
    label: "Leases",
    menuGroup: "Cluster",
    status: "node-1_abc",
    detail: "Duração: 15 s; transições: 3; renovada: 2026-11-14T10:00:00Z",
    statusLabel: ["Titular", "Holder"],
    detailLabel: ["Duração, transições e renovação", "Duration, transitions and renewal"],
    statusEn: "node-1_abc",
    detailEn: "Duration: 15 s; transitions: 3; renewed: 2026-11-14T10:00:00Z",
    help: ["grupo coordination.k8s.io", "group coordination.k8s.io"],
  },
  {
    kind: "limitranges",
    group: "",
    kindName: "LimitRange",
    label: "LimitRanges",
    menuGroup: "Configuração",
    status: "2",
    detail:
      "Tipos: Container, PersistentVolumeClaim; campos declarados: default, defaultRequest, max, min",
    statusLabel: ["Limites declarados", "Declared limits"],
    detailLabel: ["Tipos e campos declarados", "Types and declared fields"],
    statusEn: "2",
    detailEn:
      "Types: Container, PersistentVolumeClaim; declared fields: default, defaultRequest, max, min",
    help: ["as quantidades ficam só no YAML", "the quantities stay in the YAML only"],
  },
  {
    kind: "resourcequotas",
    group: "",
    kindName: "ResourceQuota",
    label: "ResourceQuotas",
    menuGroup: "Configuração",
    status: "2",
    detail: "Uso: pods 3/10, requests.cpu 1500m/4; escopos: nenhum",
    statusLabel: ["Recursos limitados", "Limited resources"],
    detailLabel: ["Uso por recurso e escopos", "Usage by resource and scopes"],
    statusEn: "2",
    detailEn: "Usage: pods 3/10, requests.cpu 1500m/4; scopes: none",
    help: ["nunca como zero", "never as zero"],
  },
  {
    kind: "podtemplates",
    group: "",
    kindName: "PodTemplate",
    label: "PodTemplates",
    menuGroup: "Workloads",
    status: "2",
    detail: "Containers de init: 1; volumes: 2; política de reinício: Always",
    statusLabel: ["Quantidade de containers", "Container count"],
    detailLabel: [
      "Containers de init, volumes e política de reinício",
      "Init containers, volumes and restart policy",
    ],
    statusEn: "2",
    detailEn: "Init containers: 1; volumes: 2; restart policy: Always",
    help: ["não saem na listagem", "never leave in the list"],
  },
];

const referenceOf = (c: Case, namespace = "team-a"): ResourceRef => ({
  connectionId: "local",
  group: c.group,
  version: "v1",
  resource: c.kind,
  namespace,
  name: "item",
  uid: "uid-1",
});

const rowOf = (c: Case, status: string | null = c.status): TableRow => ({
  context: "local",
  reference: referenceOf(c),
  uid: "uid-1",
  name: "item",
  namespace: "team-a",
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
  it("lists each kind once, in its group, as a namespaced kind that the selected namespace filters", () => {
    for (const c of CASES) {
      const entries = RESOURCES.filter((resource) => resource.id === c.kind);
      expect(entries, c.kind).toEqual([{ id: c.kind, label: c.label, group: c.menuGroup }]);
      expect(isClusterScoped(c.kind), c.kind).toBe(false);
      const rows = [rowOf(c)];
      expect(filterRows(rows, c.kind, "team-a", ""), c.kind).toHaveLength(1);
      expect(filterRows(rows, c.kind, "team-b", ""), c.kind).toHaveLength(0);
      expect(filterRows(rows, c.kind, null, "item"), c.kind).toHaveLength(1);
      expect(filterRows(rows, c.kind, null, "other"), c.kind).toHaveLength(0);
    }
    expect(RESOURCES).toHaveLength(44);
    expect(new Set(RESOURCES.map((resource) => resource.id)).size).toBe(44);
  });

  it("has the namespace column and the two summary columns, whatever the actions", () => {
    for (const c of CASES) {
      for (const instances of [false, true]) {
        const columns = tableColumns(c.kind, false, instances);
        expect(
          columns.map((column) => column.id),
          c.kind,
        ).toEqual(
          instances
            ? ["name", "namespace", "context", "status", "detail", "age", "actions"]
            : ["name", "namespace", "context", "status", "detail", "age"],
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
    "%s shows its summary columns, its row and its namespace",
    (_kind, c) => {
      table(c, language, [rowOf(c)]);
      expect(screen.getByRole("columnheader", { name: "Namespace" })).toBeTruthy();
      expect(screen.getByRole("columnheader", { name: c.statusLabel[index] })).toBeTruthy();
      expect(screen.getByRole("columnheader", { name: c.detailLabel[index] })).toBeTruthy();
      const cells = screen.getAllByRole("row")[1].children;
      expect(cells[1].textContent).toBe("team-a");
      expect(cells[3].textContent).toBe((language === "en" ? c.statusEn : c.status) ?? "—");
      expect(
        screen.getByRole("cell", { name: language === "en" ? c.detailEn : c.detail }),
      ).toBeTruthy();
    },
  );

  it.each(CASES.map((c) => [c.kind, c] as const))(
    "%s shows a row without status as unknown, not as a made-up value",
    (_kind, c) => {
      table(c, language, [rowOf(c, null)]);
      expect(screen.getAllByRole("row")[1].children[3].textContent).toBe("—");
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
          rows={[rowOf(c), { ...rowOf(c), reference: null, namespace: null, name: "incomplete" }]}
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
    "%s names its namespace, its header lines and its help, and loads nothing by itself",
    (_kind, c) => {
      invoke.mockReset();
      render(
        inLanguage(
          language,
          <ResourceDetail tab={tabOf(c)} contextLabel="fixture" onClose={() => {}} />,
        ),
      );
      expect(invoke).not.toHaveBeenCalled();
      // A namespaced object is not announced as cluster-scoped.
      expect(
        screen.queryByText(language === "en" ? "Cluster scope" : "Escopo do cluster"),
      ).toBeNull();
      expect(screen.getByText("team-a")).toBeTruthy();
      expect(screen.getByText(c.statusLabel[index]).nextElementSibling?.textContent).toBe(
        (language === "en" ? c.statusEn : c.status) ?? "—",
      );
      expect(screen.getByText(c.detailLabel[index]).nextElementSibling?.textContent).toBe(
        language === "en" ? c.detailEn : c.detail,
      );
      const help = screen.getByText(new RegExp(c.help[index])).textContent ?? "";
      // The help paragraph ends by saying it is read-only, in the language of the screen.
      expect(help).toMatch(language === "en" ? /Read-only.$/ : /Somente leitura.$/);
      expect(help).toMatch(
        language === "en" ? /^Namespaced resource/ : /^Recurso de escopo de namespace/,
      );
    },
  );
});

describe("the detail contract", () => {
  const snapshot = (c: Case, target = referenceOf(c)) => ({
    reference: target,
    kind: c.kindName,
    yaml: `apiVersion: ${c.group ? `${c.group}/` : ""}v1\nkind: ${c.kindName}\nmetadata:\n  name: item\n`,
    metadata: { name: "item", uid: "uid-1", namespace: target.namespace },
    conditions: [],
    events: [
      {
        type: "Warning",
        reason: "BackOff",
        message: "tentando",
        involvedObject: {
          uid: "uid-1",
          name: "item",
          namespace: target.namespace,
          apiVersion: c.group ? `${c.group}/v1` : "v1",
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
        { kind: "ConfigMap" },
        { apiVersion: c.group ? "v1" : "apps/v1" },
        { apiVersion: c.group ? `${c.group}/v1beta1` : "v1beta1" },
        { namespace: "team-b" },
        { namespace: "" },
        { uid: "other" },
        { name: "other" },
      ]) {
        const changed = structuredClone(good);
        Object.assign(changed.events[0].involvedObject, foreign);
        expect(() => parseResourceDetail(changed, target), JSON.stringify(foreign)).toThrow(
          /incompatível/,
        );
      }
      // The object of another namespace, or of another kind, is not this one.
      const moved = structuredClone(good);
      moved.metadata.namespace = "team-b";
      expect(() => parseResourceDetail(moved, target)).toThrow(/incompatível/);
      const other = { ...snapshot(c), kind: "Pod" };
      expect(() => parseResourceDetail(other, target)).toThrow(/incompatível/);
      const elsewhere = referenceOf(c, "team-b");
      expect(() => parseResourceDetail(good, elsewhere)).toThrow(/incompatível/);
    },
  );

  it("never takes the kind of one API group for another", () => {
    const [lease, limitRange] = CASES;
    const wrongGroup = { ...referenceOf(lease), group: "" };
    expect(() => parseResourceDetail(snapshot(lease, wrongGroup), wrongGroup)).toThrow(
      /incompatível/,
    );
    const wrongVersion = { ...referenceOf(limitRange), version: "v1beta1" };
    expect(() => parseResourceDetail(snapshot(limitRange, wrongVersion), wrongVersion)).toThrow(
      /incompatível/,
    );
    // A PodTemplate is not a LimitRange: the plural decides the kind, not the other way round.
    const template = CASES[3];
    const swapped = { ...referenceOf(template), resource: "limitranges" };
    expect(() => parseResourceDetail(snapshot(template, swapped), swapped)).toThrow(/incompatível/);
  });

  it("takes the containers of a template as none, so nothing offers to open one", () => {
    const template = CASES[3];
    const good = { ...snapshot(template), containers: [] };
    expect(parseResourceDetail(good, referenceOf(template))).toBe(good);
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
