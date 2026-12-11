// @vitest-environment jsdom
// Helm releases, read-only and by metadata only: the catalog entry, the columns,
// the status tones, the identity rule of a row (the row is the release, the reference is the record
// of its latest revision), the detail with its history and no payload, and what is never offered.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import { ResourceTable } from "../../src/components/ResourceTable";
import { translateBackend } from "../../src/lib/backend-messages";
import { batchable } from "../../src/lib/batch-contract";
import { tableColumns } from "../../src/lib/columns";
import { I18nProvider } from "../../src/lib/i18n-context";
import type { Language } from "../../src/lib/i18n";
import { catalogRule, rowMatches } from "../../src/lib/resource-contract";
import { parseResourceDetail } from "../../src/lib/resource-detail-contract";
import { RESOURCES, filterRows, isClusterScoped, type TableRow } from "../../src/lib/resources";
import type { ResourceDetailSnapshot, ResourceRef } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
afterEach(() => cleanup());

const PAYLOAD = "H4sIAAAAAAAAA-synthetic-release-payload";

const reference: ResourceRef = {
  connectionId: "local",
  group: "",
  version: "v1",
  resource: "helmreleases",
  namespace: "team-a",
  name: "sh.helm.release.v1.web.v3",
  uid: "uid-web-3",
};

const rowOf = (over: Partial<TableRow> = {}): TableRow => ({
  context: "local",
  reference,
  uid: "uid-web-3",
  name: "web",
  namespace: "team-a",
  status: "deployed",
  detail: "Revisões guardadas: 3",
  ready: "3",
  restarts: null,
  ageSeconds: 3600,
  ...over,
});

const tabOf = (): DetailTab => ({ id: "detail-1", key: "target", capturedAt: 0, row: rowOf() });

const inLanguage = (language: Language, element: React.ReactElement) => (
  <I18nProvider language={language}>{element}</I18nProvider>
);

const table = (language: Language, rows: TableRow[], onOpen?: (row: TableRow) => void) =>
  render(
    inLanguage(
      language,
      <ResourceTable
        kind="helmreleases"
        rows={rows}
        loading={false}
        fetchedAt={0}
        now={3_600_000}
        onOpen={onOpen}
      />,
    ),
  );

describe("the catalog entry", () => {
  it("lists HelmReleases once, in its own group, as a namespaced kind", () => {
    expect(RESOURCES.filter((resource) => resource.id === "helmreleases")).toEqual([
      { id: "helmreleases", label: "HelmReleases", group: "Helm" },
    ]);
    expect(isClusterScoped("helmreleases")).toBe(false);
    const rows = [rowOf(), rowOf({ namespace: "team-b", name: "db" })];
    expect(filterRows(rows, "helmreleases", "team-a", "")).toHaveLength(1);
    expect(filterRows(rows, "helmreleases", null, "")).toHaveLength(2);
    expect(filterRows(rows, "helmreleases", null, "db")).toHaveLength(1);
  });

  it("has the namespace, the revision and the update time, and declares what each column is", () => {
    const columns = tableColumns("helmreleases", false, false);
    expect(columns.map((column) => [column.id, column.label])).toEqual([
      ["name", "Nome"],
      ["namespace", "Namespace"],
      ["context", "Contexto"],
      ["status", "Status"],
      ["ready", "Revisão"],
      ["detail", "Revisões guardadas"],
      ["age", "Atualizada"],
    ]);
  });

  it("is never offered to a batch delete, not even one at a time", () => {
    expect(batchable(reference)).toBe(false);
    expect(batchable({ ...reference, resource: "secrets" })).toBe(true);
  });
});

describe("the identity of a row", () => {
  const rule = catalogRule("helmreleases", null);
  const row = (name: string, refName: string, extra: Partial<ResourceRef> = {}) => ({
    ...rowOf({ name }),
    reference: { ...reference, name: refName, ...extra },
  });

  it("accepts the record of a revision of the release the row shows", () => {
    expect(rowMatches(row("web", "sh.helm.release.v1.web.v3"), "local", rule)).toBe(true);
    expect(rowMatches(row("my.app", "sh.helm.release.v1.my.app.v12"), "local", rule)).toBe(true);
    // a row whose release could not be told is named after its record
    expect(rowMatches(row("odd-record", "odd-record"), "local", rule)).toBe(true);
  });

  it("refuses a reference that is not a record of that release", () => {
    for (const [name, refName] of [
      ["web", "sh.helm.release.v1.db.v3"],
      ["web", "sh.helm.release.v1.web.v"],
      ["web", "sh.helm.release.v1.web.vx"],
      ["web", "sh.helm.release.v1.web.v3.extra"],
      ["web", "sh.helm.release.v1.web.v1234567890"],
      ["web", "sh.helm.release.v1.webx.v3"],
      ["we", "sh.helm.release.v1.web.v3"],
    ]) {
      expect(rowMatches(row(name, refName), "local", rule), `${name} / ${refName}`).toBe(false);
    }
    // the exception belongs to releases only
    const secrets = catalogRule("secrets", null);
    expect(
      rowMatches(
        {
          ...row("web", "sh.helm.release.v1.web.v3"),
          reference: { ...reference, resource: "secrets" },
        },
        "local",
        secrets,
      ),
    ).toBe(false);
    // and the rest of the identity still has to be exact
    expect(
      rowMatches(row("web", "sh.helm.release.v1.web.v3", { namespace: "other" }), "local", rule),
    ).toBe(false);
    expect(
      rowMatches(row("web", "sh.helm.release.v1.web.v3", { uid: "other" }), "local", rule),
    ).toBe(false);
    expect(
      rowMatches(row("web", "sh.helm.release.v1.web.v3", { group: "helm.sh" }), "local", rule),
    ).toBe(false);
    expect(rowMatches(row("web", "sh.helm.release.v1.web.v3"), "foreign", rule)).toBe(false);
  });

  it("filters by the release name the user typed", () => {
    expect(
      rowMatches(
        row("web", "sh.helm.release.v1.web.v3"),
        "local",
        catalogRule("helmreleases", null, "web"),
      ),
    ).toBe(true);
    expect(
      rowMatches(
        row("web", "sh.helm.release.v1.web.v3"),
        "local",
        catalogRule("helmreleases", null, "db"),
      ),
    ).toBe(false);
  });
});

describe.each(["pt-BR", "en"] as const)("the table in %s", (language) => {
  const en = language === "en";

  it("shows the release, its namespace, status, revision, history and age", () => {
    table(language, [rowOf()]);
    for (const header of en
      ? ["Name", "Namespace", "Status", "Revision", "Stored revisions", "Updated"]
      : ["Nome", "Namespace", "Status", "Revisão", "Revisões guardadas", "Atualizada"]) {
      expect(screen.getByRole("columnheader", { name: header }), header).toBeTruthy();
    }
    const cells = screen.getAllByRole("row")[1].children;
    expect(cells[0].textContent).toBe("web");
    expect(cells[1].textContent).toBe("team-a");
    expect(cells[3].textContent).toBe("deployed");
    expect(cells[4].textContent).toBe("3");
    expect(cells[5].textContent).toBe(en ? "Stored revisions: 3" : "Revisões guardadas: 3");
  });

  it("shows what is unknown as unknown", () => {
    table(language, [rowOf({ status: null, ready: "—", ageSeconds: null })]);
    const cells = screen.getAllByRole("row")[1].children;
    expect(cells[3].textContent).toBe("—");
    expect(cells[4].textContent).toBe("—");
  });

  it("opens a release only when its identity is complete", () => {
    const open = vi.fn();
    table(language, [rowOf(), rowOf({ reference: null, name: "incomplete" })], open);
    const rows = screen.getAllByRole("row");
    fireEvent.doubleClick(rows[1]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0].reference).toEqual(reference);
    fireEvent.doubleClick(rows[2]);
    fireEvent.keyDown(rows[2], { key: "Enter" });
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe("the status pill", () => {
  it("tells each Helm status apart by text and tone, and keeps what is not known neutral", () => {
    for (const [status, tone] of [
      ["deployed", "ok"],
      ["failed", "error"],
      ["pending-install", "warn"],
      ["pending-upgrade", "warn"],
      ["pending-rollback", "warn"],
      ["uninstalling", "warn"],
      ["superseded", "muted"],
      ["uninstalled", "muted"],
      ["unknown", "muted"],
      ["future-status", "muted"],
    ] as const) {
      const { container, unmount } = table("pt-BR", [rowOf({ status })]);
      const pill = container.querySelector(".pill");
      expect(pill?.className, status).toContain(`pill--${tone}`);
      expect(pill?.textContent, status).toBe(status);
      unmount();
    }
  });
});

const revisionsOf = (extra: Partial<ResourceDetailSnapshot> = {}): ResourceDetailSnapshot => ({
  reference,
  kind: "HelmRelease",
  yaml: "apiVersion: meta.k8s.io/v1\nkind: PartialObjectMetadata\nmetadata:\n  name: sh.helm.release.v1.web.v3\n",
  metadata: {
    name: reference.name,
    uid: reference.uid,
    namespace: "team-a",
    labels: { owner: "helm", name: "web", version: "3", status: "deployed" },
  },
  conditions: [],
  events: [],
  eventsError: null,
  eventsPartial: false,
  revisions: [
    { revision: 3, status: "deployed", updated: "2026-10-21T11:03:00Z" },
    { revision: 2, status: "failed", updated: "2026-10-21T11:02:00Z" },
    { revision: 1, status: null, updated: null },
  ],
  ...extra,
});

describe.each(["pt-BR", "en"] as const)("the detail in %s", (language) => {
  const en = language === "en";
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation(async (command) =>
      command === "get_resource_detail" ? revisionsOf() : undefined,
    );
  });
  const open = (snapshot?: ResourceDetailSnapshot) => {
    if (snapshot)
      invoke.mockImplementation(async (command) =>
        command === "get_resource_detail" ? snapshot : undefined,
      );
    render(
      inLanguage(
        language,
        <ResourceDetail tab={tabOf()} contextLabel="Local" onClose={() => {}} />,
      ),
    );
  };

  it("names the release, says what it is and loads nothing by itself", () => {
    open();
    expect(invoke).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("web");
    expect(
      screen.getByText(en ? "Release status" : "Status da release").nextElementSibling?.textContent,
    ).toBe("deployed");
    const help = screen.getByText(/helm\.sh\/release\.v1/).textContent ?? "";
    expect(help).toMatch(
      en
        ? /^Namespaced resource, but not a Kubernetes API/
        : /^Recurso de escopo de namespace, mas não é uma API do Kubernetes/,
    );
    expect(help).toMatch(en ? /never requested from the cluster/ : /nunca é pedido ao cluster/);
    expect(help).toMatch(en ? /ConfigMaps/ : /ConfigMaps/);
  });

  it("offers only the overview and the YAML: no events, no actions, no relations", () => {
    open();
    const sections = screen
      .getAllByRole("navigation")
      .flatMap((nav) => [...nav.querySelectorAll("button")].map((b) => b.textContent));
    expect(sections.filter(Boolean).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole("button", { name: /^(Eventos|Events)/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^(Ações|Actions)$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Carregar relações|Load relations/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /exclu|delete|remov/i })).toBeNull();
  });

  it("loads the history by metadata, newest first, and shows no payload", async () => {
    open();
    fireEvent.click(
      screen.getByRole("button", {
        name: en ? "Load details and events" : "Carregar detalhes e eventos",
      }),
    );
    const history = await screen.findByRole("table", {
      name: en ? "Revisions of the release" : "Revisões da release",
    });
    const rows = [...history.querySelectorAll("tbody tr")].map((row) =>
      [...row.children].map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      [en ? "3 (latest)" : "3 (mais recente)", "deployed", "2026-10-21T11:03:00Z"],
      ["2", "failed", "2026-10-21T11:02:00Z"],
      ["1", "—", "—"],
    ]);
    expect(document.body.textContent).not.toContain(PAYLOAD);
    expect(invoke).toHaveBeenCalledWith("get_resource_detail", expect.anything());
    expect(invoke).not.toHaveBeenCalledWith("get_resource_relations", expect.anything());
  });

  it("shows the YAML read-only, with the reason, and no editor", async () => {
    open();
    fireEvent.click(
      screen.getByRole("button", {
        name: en ? "Load details and events" : "Carregar detalhes e eventos",
      }),
    );
    await screen.findByRole("table", {
      name: en ? "Revisions of the release" : "Revisões da release",
    });
    fireEvent.click(screen.getByRole("button", { name: "YAML" }));
    expect(screen.getByLabelText(en ? "Resource YAML" : "YAML do recurso").textContent).toContain(
      "PartialObjectMetadata",
    );
    expect(
      screen.getByText(en ? /^Helm release, read only/ : /^Release do Helm, só leitura/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Editar YAML|Edit YAML|Patch/i })).toBeNull();
  });

  it("says a history that could not be read or was cut short, and keeps the release", async () => {
    open(
      revisionsOf({
        revisions: undefined,
        revisionsError: "Sem permissão para listar secrets em dev-cluster",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: en ? "Load details and events" : "Carregar detalhes e eventos",
      }),
    );
    const alert = await screen.findByText(
      en ? /^Could not read the history/ : /^Não foi possível ler o histórico/,
    );
    expect(alert.textContent).toContain(
      en
        ? "No permission to list secrets in dev-cluster"
        : "Sem permissão para listar secrets em dev-cluster",
    );
    expect(
      screen.queryByText(
        en
          ? "No revision returned for this release."
          : "Nenhuma revisão retornada para esta release.",
      ),
    ).toBeNull();
    cleanup();
    open(revisionsOf({ revisionsPartial: true }));
    fireEvent.click(
      screen.getByRole("button", {
        name: en ? "Load details and events" : "Carregar detalhes e eventos",
      }),
    );
    await waitFor(() =>
      expect(screen.getByText(en ? /^Partial history/ : /^Histórico parcial/)).toBeTruthy(),
    );
  });

  it("says when no revision came back", async () => {
    open(revisionsOf({ revisions: undefined }));
    fireEvent.click(
      screen.getByRole("button", {
        name: en ? "Load details and events" : "Carregar detalhes e eventos",
      }),
    );
    expect(
      await screen.findByText(
        en
          ? "No revision returned for this release."
          : "Nenhuma revisão retornada para esta release.",
      ),
    ).toBeTruthy();
  });
});

describe("the backend sentences", () => {
  it("read in English with the values as received", () => {
    expect(translateBackend("Revisões guardadas: 3", "en")).toBe("Stored revisions: 3");
    expect(translateBackend("Revisões guardadas: 3", "pt-BR")).toBe("Revisões guardadas: 3");
    const refused =
      "Releases do Helm são só de leitura aqui: alterar ou excluir o registro de uma release corrompe a release. Nada foi alterado.";
    expect(translateBackend(refused, "en")).toBe(
      "Helm releases are read-only here: changing or deleting a release record corrupts the release. Nothing was changed.",
    );
    expect(
      translateBackend("Releases do Helm não têm atualização contínua: use Atualizar.", "en"),
    ).toBe("Helm releases have no live updates: use Refresh.");
    // a hostile value is shown as it came, never read as a template
    expect(translateBackend("Revisões guardadas: {p1}", "en")).toBe("Stored revisions: {p1}");
  });
});

describe("the detail contract", () => {
  it("accepts the release detail with its history", () => {
    const good = revisionsOf();
    expect(parseResourceDetail(good, reference)).toBe(good);
    expect(parseResourceDetail(revisionsOf({ revisions: undefined }), reference)).toBeTruthy();
    expect(
      parseResourceDetail(revisionsOf({ revisionsError: "x", revisions: undefined }), reference),
    ).toBeTruthy();
  });

  it("refuses another kind, another record and a history that is not what the backend sends", () => {
    expect(() => parseResourceDetail({ ...revisionsOf(), kind: "Secret" }, reference)).toThrow(
      /incompatível/,
    );
    expect(() => parseResourceDetail({ ...revisionsOf(), kind: "Pod" }, reference)).toThrow(
      /incompatível/,
    );
    const other = { ...reference, uid: "other" };
    expect(() => parseResourceDetail(revisionsOf(), other)).toThrow(/incompatível/);
    for (const revisions of [
      "x",
      [null],
      [{ revision: "3", status: "deployed", updated: null }],
      [{ revision: -1, status: null, updated: null }],
      [{ revision: 1.5, status: null, updated: null }],
      [{ revision: 1, status: 3, updated: null }],
      [{ revision: 1, status: null, updated: 5 }],
      Array.from({ length: 201 }, () => ({ revision: 1, status: null, updated: null })),
    ]) {
      expect(
        () => parseResourceDetail({ ...revisionsOf(), revisions }, reference),
        JSON.stringify(revisions).slice(0, 40),
      ).toThrow(/incompatível/);
    }
    expect(() => parseResourceDetail({ ...revisionsOf(), revisionsError: 3 }, reference)).toThrow(
      /incompatível/,
    );
    expect(() =>
      parseResourceDetail({ ...revisionsOf(), revisionsPartial: "yes" }, reference),
    ).toThrow(/incompatível/);
  });
});
