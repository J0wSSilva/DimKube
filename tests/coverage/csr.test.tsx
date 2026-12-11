// @vitest-environment jsdom
// CertificateSigningRequests (certificates.k8s.io/v1, cluster scope), read-only: the list,
// the columns, the state pills, the detail header and its help text in both languages, and the
// identity the contract pins. The request and the certificate never come into any of it.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import { ResourceTable } from "../../src/components/ResourceTable";
import { I18nProvider } from "../../src/lib/i18n-context";
import type { Language } from "../../src/lib/i18n";
import { translateBackend } from "../../src/lib/backend-messages";
import { tableColumns } from "../../src/lib/columns";
import { parseResourceDetail } from "../../src/lib/resource-detail-contract";
import { RESOURCES, filterRows, isClusterScoped, type TableRow } from "../../src/lib/resources";
import type { ResourceRef } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
afterEach(() => cleanup());

const DETAIL =
  "Signatário: kubernetes.io/kube-apiserver-client; usuário: jane; grupos: 2; usos: client auth, digital signature; validade pedida: 3600 s";
const DETAIL_EN =
  "Signer: kubernetes.io/kube-apiserver-client; user: jane; groups: 2; usages: client auth, digital signature; requested validity: 3600 s";

const reference: ResourceRef = {
  connectionId: "local",
  group: "certificates.k8s.io",
  version: "v1",
  resource: "certificatesigningrequests",
  namespace: null,
  name: "jane",
  uid: "uid-1",
};

const rowOf = (status: string | null = "Pending", detail = DETAIL): TableRow => ({
  context: "local",
  reference,
  uid: "uid-1",
  name: "jane",
  namespace: null,
  status,
  detail,
  ready: null,
  restarts: null,
  ageSeconds: 60,
});

const tabOf = (status: string | null = "Pending"): DetailTab => ({
  id: "detail-1",
  key: "target",
  capturedAt: 0,
  row: rowOf(status),
});

const inLanguage = (language: Language, element: React.ReactElement) => (
  <I18nProvider language={language}>{element}</I18nProvider>
);

const table = (language: Language, rows: TableRow[]) =>
  render(
    inLanguage(
      language,
      <ResourceTable
        kind="certificatesigningrequests"
        rows={rows}
        loading={false}
        fetchedAt={0}
        now={60_000}
      />,
    ),
  );

describe("the catalog entry", () => {
  it("lists CSRs once, in the Cluster group, as a cluster-scoped kind that ignores the namespace", () => {
    expect(RESOURCES.filter((resource) => resource.id === "certificatesigningrequests")).toEqual([
      { id: "certificatesigningrequests", label: "CSRs", group: "Cluster" },
    ]);
    expect(isClusterScoped("certificatesigningrequests")).toBe(true);
    const rows = [rowOf()];
    expect(filterRows(rows, "certificatesigningrequests", "team-a", "")).toHaveLength(1);
    expect(filterRows(rows, "certificatesigningrequests", null, "jane")).toHaveLength(1);
    expect(filterRows(rows, "certificatesigningrequests", null, "other")).toHaveLength(0);
  });

  it("has no namespace column and the two summary columns, whatever the actions", () => {
    for (const instances of [false, true]) {
      const columns = tableColumns("certificatesigningrequests", false, instances);
      expect(columns.map((column) => column.id)).toEqual(
        instances
          ? ["name", "context", "status", "detail", "age", "actions"]
          : ["name", "context", "status", "detail", "age"],
      );
      expect(columns.find((column) => column.id === "status")?.label).toBe("Estado do pedido");
      expect(columns.find((column) => column.id === "detail")?.label).toBe(
        "Signatário, usuário, grupos, usos e validade pedida",
      );
    }
  });
});

describe.each(["pt-BR", "en"] as const)("the table in %s", (language) => {
  const en = language === "en";
  it("shows its summary columns, its row and no namespace", () => {
    table(language, [rowOf("Approved,Issued")]);
    expect(screen.queryByRole("columnheader", { name: "Namespace" })).toBeNull();
    expect(
      screen.getByRole("columnheader", { name: en ? "Request state" : "Estado do pedido" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("columnheader", {
        name: en
          ? "Signer, user, groups, usages and requested validity"
          : "Signatário, usuário, grupos, usos e validade pedida",
      }),
    ).toBeTruthy();
    expect(screen.getAllByRole("row")[1].children[2].textContent).toBe("Approved,Issued");
    expect(screen.getByRole("cell", { name: en ? DETAIL_EN : DETAIL })).toBeTruthy();
  });

  it("reads a list with every field absent or malformed in the language of the screen", () => {
    const bare =
      "Signatário: não informado; usuário: não informado; grupos: 0; usos: não informado; validade pedida: não informada";
    const bareEn =
      "Signer: not given; user: not given; groups: 0; usages: not given; requested validity: not given";
    const blank = "Signatário: —; usuário: —; grupos: —; usos: nenhum; validade pedida: —";
    const blankEn = "Signer: —; user: —; groups: —; usages: none; requested validity: —";
    table(language, [rowOf("Pending", bare), rowOf("Pending", blank)]);
    expect(screen.getByRole("cell", { name: en ? bareEn : bare })).toBeTruthy();
    expect(screen.getByRole("cell", { name: en ? blankEn : blank })).toBeTruthy();
  });

  it("shows a row without a state as unknown, not as Pending", () => {
    table(language, [rowOf(null)]);
    expect(screen.getAllByRole("row")[1].children[2].textContent).toBe("—");
  });

  it("opens a row only when it has a complete identity", () => {
    const open = vi.fn();
    render(
      inLanguage(
        language,
        <ResourceTable
          kind="certificatesigningrequests"
          rows={[rowOf(), { ...rowOf(), reference: null, name: "incomplete" }]}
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
    expect(open.mock.calls[0][0].reference).toEqual(reference);
    fireEvent.doubleClick(rows[2]);
    fireEvent.keyDown(rows[2], { key: "Enter" });
    expect(open).toHaveBeenCalledTimes(1);
    expect(rows[2].getAttribute("aria-disabled")).toBe("true");
  });
});

describe("the state pill", () => {
  it("tells each decision apart by text and by tone, and keeps anything else neutral", () => {
    for (const [status, tone] of [
      ["Pending", "warn"],
      ["Approved", "ok"],
      ["Approved,Issued", "ok"],
      ["Denied", "error"],
      ["Failed", "error"],
      ["Revoked", "muted"],
    ] as const) {
      const { container, unmount } = table("pt-BR", [rowOf(status)]);
      const pill = container.querySelector(".pill");
      expect(pill?.className, status).toContain(`pill--${tone}`);
      expect(pill?.textContent, status).toBe(status);
      unmount();
    }
  });
});

describe.each(["pt-BR", "en"] as const)("the detail in %s", (language) => {
  const en = language === "en";
  it("names its scope, its header lines and its help, and loads nothing by itself", () => {
    invoke.mockReset();
    render(
      inLanguage(
        language,
        <ResourceDetail tab={tabOf("Denied")} contextLabel="fixture" onClose={() => {}} />,
      ),
    );
    expect(invoke).not.toHaveBeenCalled();
    expect(screen.getByText(en ? "Cluster scope" : "Escopo do cluster")).toBeTruthy();
    expect(
      screen.getByText(en ? "Request state" : "Estado do pedido").nextElementSibling?.textContent,
    ).toBe("Denied");
    expect(
      screen.getByText(
        en
          ? "Signer, user, groups, usages and requested validity"
          : "Signatário, usuário, grupos, usos e validade pedida",
      ).nextElementSibling?.textContent,
    ).toBe(en ? DETAIL_EN : DETAIL);
    const help = screen.getByText(/(grupo|group) certificates\.k8s\.io \(v1\)/).textContent ?? "";
    expect(help).toMatch(en ? /^Cluster-scoped resource/ : /^Recurso de escopo do cluster/);
    expect(help).toMatch(en ? /Read-only\.$/ : /Somente leitura\.$/);
    // What the screen promises about secrecy and about not deciding anything.
    expect(help).toContain("spec.request");
    expect(help).toContain("status.certificate");
    expect(help).toMatch(
      en ? /does not approve, deny or sign anything/ : /não aprova, nega nem assina nada/,
    );
  });

  it("offers no action to approve, deny or sign", () => {
    render(
      inLanguage(
        language,
        <ResourceDetail tab={tabOf()} contextLabel="fixture" onClose={() => {}} />,
      ),
    );
    expect(
      screen.queryByRole("button", { name: /aprovar|approve|negar|deny|assinar|sign|revog/i }),
    ).toBeNull();
  });
});

describe("the backend sentence", () => {
  it("reads in English with every value shown as received", () => {
    expect(translateBackend(DETAIL, "en")).toBe(DETAIL_EN);
    expect(translateBackend(DETAIL, "pt-BR")).toBe(DETAIL);
    // A hostile signer name is a value, never a template: it stays as received.
    const odd = "Signatário: {p1}; usuário: ; grupos: 0; usos: nenhum; validade pedida: 1 s";
    expect(translateBackend(odd, "en")).toContain("{p1}");
  });
});

describe("the detail contract", () => {
  const snapshot = (target = reference) => ({
    reference: target,
    kind: "CertificateSigningRequest",
    yaml: "apiVersion: certificates.k8s.io/v1\nkind: CertificateSigningRequest\nmetadata:\n  name: jane\n",
    metadata: { name: "jane", uid: "uid-1" },
    conditions: [],
    events: [
      {
        type: "Warning",
        reason: "Failed",
        message: "x",
        involvedObject: {
          uid: "uid-1",
          name: "jane",
          apiVersion: "certificates.k8s.io/v1",
          kind: "CertificateSigningRequest",
        },
      },
    ],
    eventsError: null,
    eventsPartial: false,
  });

  it("accepts its own object and refuses any other identity", () => {
    const good = snapshot();
    expect(parseResourceDetail(good, reference)).toBe(good);
    for (const foreign of [
      { kind: "Node" },
      { kind: "Certificate" },
      { apiVersion: "v1" },
      { apiVersion: "certificates.k8s.io/v1beta1" },
      { namespace: "team" },
      { uid: "other" },
      { name: "other" },
    ]) {
      const changed = structuredClone(good);
      Object.assign(changed.events[0].involvedObject, foreign);
      expect(() => parseResourceDetail(changed, reference), JSON.stringify(foreign)).toThrow(
        /incompatível/,
      );
    }
    expect(() => parseResourceDetail({ ...snapshot(), kind: "Pod" }, reference)).toThrow(
      /incompatível/,
    );
    const namespaced = { ...reference, namespace: "team" };
    expect(() => parseResourceDetail(snapshot(namespaced), namespaced)).toThrow(/incompatível/);
    const wrongGroup = { ...reference, group: "cert-manager.io" };
    expect(() => parseResourceDetail(snapshot(wrongGroup), wrongGroup)).toThrow(/incompatível/);
  });
});
