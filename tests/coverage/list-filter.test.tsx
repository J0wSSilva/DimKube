// @vitest-environment jsdom
// The search box reads terms, negation and safe regular expressions, says why a
// filter was not applied (and hides nothing then), and the table gets columns by label. The
// synthetic IPC answers the list; the real clicks and the layout are in tests/e2e/list-filter.spec.ts.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../src/App";
import { ColumnMenu } from "../../src/components/ColumnMenu";
import { ResourceTable } from "../../src/components/ResourceTable";
import { I18nProvider } from "../../src/lib/i18n-context";
import type { ConnectionInfo, ContextResult, ListResourcesRequest } from "../../src/types";
import { fakePreferences } from "./preferences-fake";
import { quietSession } from "./session-fake";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

afterEach(() => cleanup());

const connection: ConnectionInfo = {
  id: "local",
  name: "dev",
  source: "synthetic/config",
  trusted: true,
  current: true,
};

type Spec = { name: string; labels?: Record<string, string> };
const SPECS: Spec[] = [
  { name: "web-1", labels: { app: "web", tier: "front", "app.kubernetes.io/name": "web" } },
  { name: "web-2", labels: { app: "web", tier: "front" } },
  { name: "web-10", labels: { app: "web" } },
  { name: "web-canary", labels: { app: "web", track: "canary" } },
  { name: "api-1", labels: { app: "api", tier: "back" } },
  { name: "Worker" },
];

const rowOf = (spec: Spec, index: number, resource = "pods") => ({
  uid: `uid-${index}`,
  name: spec.name,
  namespace: "team",
  status: "Running",
  detail: null,
  ready: "1/1",
  restarts: 0,
  ageSeconds: 10,
  ...(spec.labels ? { labels: spec.labels } : {}),
  reference: {
    connectionId: "local",
    group: "",
    version: "v1",
    resource,
    namespace: "team",
    name: spec.name,
    uid: `uid-${index}`,
  },
});

let preferences: ReturnType<typeof fakePreferences>;
beforeEach(() => {
  invoke.mockReset();
  preferences = fakePreferences();
  invoke.mockImplementation(async (command: string, args?: { request?: ListResourcesRequest }) => {
    const saved = preferences.handle(command, args);
    if (saved) return saved;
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
      return { context: "local", gitVersion: "v1.35.1", major: "1", minor: "35", supported: true };
    if (command === "list_resources")
      return args!.request!.contexts.map((context): ContextResult => ({
        context,
        ok: true,
        rows: args!.request!.kind === "pods" ? SPECS.map((spec, i) => rowOf(spec, i)) : [],
        error: null,
        partial: false,
        denied: false,
        continuation: null,
      }));
    if (command === "cancel_queries") return;
    if (command === "ping") return "pong";
    if (command === "reload_connections") return { connections: [connection], errors: [] };
    if (command.startsWith("session_state_")) return quietSession(command);
    throw Error(`Unexpected command ${command}`);
  });
});

const shown = () =>
  Array.from(document.querySelectorAll("tr.resource-table__row")).map(
    (row) => row.querySelector("td")?.textContent,
  );
const box = () => screen.getByRole("searchbox", { name: "Buscar por nome" }) as HTMLInputElement;
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const loaded = async () => {
  await screen.findByRole("cell", { name: "api-1" });
};

describe("the search box", () => {
  it("reads negation and several terms", async () => {
    render(<App />);
    await loaded();
    expect(shown()).toHaveLength(SPECS.length);
    type("web !canary");
    expect(shown()).toEqual(["web-1", "web-2", "web-10"]);
    type("!web");
    expect(shown()).toEqual(["api-1", "Worker"]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(box().hasAttribute("aria-invalid")).toBe(false);
  });

  it("reads a /regex/ and its negation", async () => {
    render(<App />);
    await loaded();
    type("/^web-\\d+$/");
    expect(shown()).toEqual(["web-1", "web-2", "web-10"]);
    type("!/^web-\\d+$/");
    expect(shown()).toEqual(["web-canary", "api-1", "Worker"]);
    type("/^(API|worker)/");
    expect(shown()).toEqual(["api-1", "Worker"]);
  });

  it("says why an invalid expression was not applied, hides nothing, and recovers when fixed", async () => {
    render(<App />);
    await loaded();
    type("/web-(/");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Filtro de nome não aplicado");
    expect(alert.textContent).toContain("/web-(/");
    expect(alert.textContent).toContain("caractere");
    expect(alert.textContent).toContain("Nenhuma linha foi escondida");
    expect(shown()).toHaveLength(SPECS.length);
    expect(box().getAttribute("aria-invalid")).toBe("true");
    expect(box().getAttribute("aria-describedby")).toBe(alert.id);
    type("/^web-(1|2)$/");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(box().hasAttribute("aria-invalid")).toBe(false);
    expect(shown()).toEqual(["web-1", "web-2"]);
  });

  it.each([
    ["//", "vazia"],
    ["/web", "barra final"],
    ["/web/i", "depois da barra final"],
    ["/(?=a)/", "não existe aqui"],
    ["/a{500}/", "mais de 100"],
    ["/((a{100}){100}){100}/", "complexa demais"],
    ["a b c d e f g h i", "até 8 termos"],
  ])("explains %s", async (text, fragment) => {
    render(<App />);
    await loaded();
    type(text);
    expect(screen.getByRole("alert").textContent).toContain(fragment);
    expect(shown()).toHaveLength(SPECS.length);
  });

  it("limits the box to 512 characters", async () => {
    render(<App />);
    await loaded();
    expect(box().maxLength).toBe(512);
    type("x".repeat(513));
    expect(screen.getByRole("alert").textContent).toContain("512 caracteres");
  });

  it("answers at once to a catastrophic expression and keeps the screen usable", async () => {
    render(<App />);
    await loaded();
    const started = performance.now();
    type("/(a+)+$/");
    type("/^(a*)*$/ !/(.*x){20}y/");
    expect(performance.now() - started).toBeLessThan(2000);
    expect(screen.queryByRole("alert")).toBeNull();
    type("/(?:web|api)-\\d+/");
    expect(shown()).toEqual(["web-1", "web-2", "web-10", "api-1"]);
  });

  it("shows the empty state, not an error, when a valid filter matches nothing", async () => {
    render(<App />);
    await loaded();
    type("!/./");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(/Nenhum item corresponde aos filtros/)).toBeTruthy();
  });

  it("clears with the filter panel button", async () => {
    render(<App />);
    await loaded();
    type("!web");
    fireEvent.click(screen.getByRole("button", { name: /Filtros/ }));
    fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
    expect(box().value).toBe("");
    expect(shown()).toHaveLength(SPECS.length);
  });
});

describe("label columns in the screen", () => {
  const addLabel = (key: string) => {
    const input = screen.getByLabelText("Chave do rótulo") as HTMLInputElement;
    fireEvent.change(input, { target: { value: key } });
    fireEvent.keyDown(input, { key: "Enter" });
  };
  const cells = (header: string) => {
    const index = Array.from(document.querySelectorAll("thead th")).findIndex(
      (th) => th.textContent?.replace(/[▲▼]/g, "") === header,
    );
    return Array.from(document.querySelectorAll("tr.resource-table__row")).map(
      (row) => row.querySelectorAll("td")[index]?.textContent,
    );
  };

  it("adds a column by key, with the placeholder where a row lacks the label", async () => {
    render(<App />);
    await loaded();
    addLabel("app");
    expect(screen.getByRole("columnheader", { name: /^app/ })).toBeTruthy();
    expect(cells("app")).toEqual(["web", "web", "web", "web", "api", "—"]);
    addLabel("app.kubernetes.io/name");
    expect(cells("app.kubernetes.io/name")).toEqual(["web", "—", "—", "—", "—", "—"]);
    const labels = within(screen.getByRole("group", { name: "Rótulos como colunas" }));
    expect(labels.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "app",
      "app.kubernetes.io/name",
    ]);
    // The remove button draws the close icon of the set (no loose "×"), and keeps its name.
    for (const button of labels.getAllByRole("button", { name: /^Remover/ })) {
      expect(button.querySelector('svg.icon[data-icon="close"][aria-hidden="true"]')).toBeTruthy();
      expect(button.textContent).toBe("");
    }
  });

  it("refuses an invalid key without adding a column, and says so", async () => {
    render(<App />);
    await loaded();
    const before = document.querySelectorAll("thead th").length;
    for (const bad of ["app name", "a=b", "<b>x</b>", "UPPER.example.com/x", "a/b/c", "-x"]) {
      addLabel(bad);
      expect(screen.getByRole("alert").textContent).toContain("Chave de rótulo inválida");
      expect(
        (screen.getByLabelText("Chave do rótulo") as HTMLInputElement).getAttribute("aria-invalid"),
      ).toBe("true");
      expect(document.querySelectorAll("thead th")).toHaveLength(before);
    }
    addLabel("tier");
    expect(screen.queryByText(/Chave de rótulo inválida/)).toBeNull();
    expect(document.querySelectorAll("thead th")).toHaveLength(before + 1);
  });

  it("stops at six columns and ignores a key that is already there", async () => {
    render(<App />);
    await loaded();
    const before = document.querySelectorAll("thead th").length;
    for (const key of ["a1", "a2", "a3", "a4", "a5", "a6"]) addLabel(key);
    expect(document.querySelectorAll("thead th")).toHaveLength(before + 6);
    addLabel("a7");
    expect(screen.getByRole("alert").textContent).toContain("No máximo 6");
    expect(document.querySelectorAll("thead th")).toHaveLength(before + 6);
    addLabel("a1");
    expect(document.querySelectorAll("thead th")).toHaveLength(before + 6);
  });

  it("removes a column and keeps the others", async () => {
    render(<App />);
    await loaded();
    addLabel("app");
    addLabel("tier");
    fireEvent.click(screen.getByRole("button", { name: "Remover a coluna app" }));
    expect(cells("tier")).toEqual(["front", "front", "—", "—", "back", "—"]);
    expect(document.querySelector("thead th button[title='Ordenar por app']")).toBeNull();
  });

  it("offers the keys of the loaded rows, the commonest first, minus the ones already shown", async () => {
    render(<App />);
    await loaded();
    const options = () =>
      Array.from(document.querySelectorAll("datalist option")).map((option) =>
        option.getAttribute("value"),
      );
    expect(options()).toEqual(["app", "tier", "app.kubernetes.io/name", "track"]);
    addLabel("tier");
    expect(options()).toEqual(["app", "app.kubernetes.io/name", "track"]);
  });

  it("sorts by a label header", async () => {
    render(<App />);
    await loaded();
    addLabel("tier");
    fireEvent.click(
      within(screen.getByRole("columnheader", { name: /^tier/ })).getByRole("button"),
    );
    expect(cells("tier")).toEqual(["back", "front", "front", "—", "—", "—"]);
    expect(shown().slice(0, 3)).toEqual(["api-1", "web-1", "web-2"]);
  });

  it("works together with the name filter", async () => {
    render(<App />);
    await loaded();
    addLabel("app");
    type("!web");
    expect(cells("app")).toEqual(["api", "—"]);
  });
});

describe("the table with label columns", () => {
  const rowFor = (name: string, labels: Record<string, string>) => ({
    ...rowOf({ name, labels }, 0),
    context: "local",
  });
  const tableOf = (
    rows: ReturnType<typeof rowFor>[],
    kind: "pods" | "secrets",
    language: "pt-BR" | "en",
    labelColumns: string[],
  ) =>
    render(
      <I18nProvider language={language}>
        <ResourceTable
          kind={kind}
          rows={rows}
          loading={false}
          fetchedAt={0}
          now={0}
          labelColumns={labelColumns}
        />
      </I18nProvider>,
    );

  it("shows only labels for Secrets: the row has no values, so no cell can have them", () => {
    const secret = { ...rowFor("s", { app: "billing" }), data: { password: "c3VwZXI=" } };
    // Even if a value reached the row object by mistake, only the table's own columns are drawn.
    const { container } = tableOf([secret], "secrets", "pt-BR", ["app"]);
    const texts = Array.from(container.querySelectorAll("td")).map((td) => td.textContent);
    expect(texts).toContain("billing");
    expect(container.textContent).not.toContain("c3VwZXI=");
  });

  it("writes a hostile label value as text, never as markup", () => {
    const hostile = rowFor("h", { app: "<img src=x onerror=alert(1)>" });
    const { container } = tableOf([hostile], "pods", "pt-BR", ["app"]);
    expect(container.querySelector("img")).toBeNull();
    const cell = Array.from(container.querySelectorAll("td")).find((td) =>
      td.textContent?.includes("<img"),
    )!;
    expect(cell.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(cell.getAttribute("title")).toBe("<img src=x onerror=alert(1)>");
  });

  it("does not translate the header of a label column, in English either", () => {
    const { container } = tableOf([rowFor("p", { Fase: "x" })], "pods", "en", ["Fase"]);
    const headers = Array.from(container.querySelectorAll("thead th")).map((th) =>
      th.textContent?.replace(/[▲▼]/g, ""),
    );
    // The pod table's own column "Fase" reads "Phase"; a label that is called "Fase" stays as it is.
    expect(headers).toContain("Phase");
    expect(headers[headers.length - 1]).toBe("Fase");
  });
});

describe("the column menu", () => {
  const columns = [{ id: "name" as const, label: "Nome" }];

  it("has no label section without a handler (the preferences' own use)", () => {
    render(<ColumnMenu columns={columns} hidden={[]} onChange={() => undefined} />);
    expect(screen.queryByLabelText("Chave do rótulo")).toBeNull();
  });

  it("trims the key, ignores an empty one and adds nothing for a repeat", () => {
    const onKeys = vi.fn();
    render(
      <ColumnMenu
        columns={columns}
        hidden={[]}
        onChange={() => undefined}
        labelKeys={["app"]}
        labelSuggestions={["app", "tier"]}
        onLabelKeysChange={onKeys}
      />,
    );
    const input = screen.getByLabelText("Chave do rótulo");
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    expect(onKeys).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "  tier  " } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    expect(onKeys).toHaveBeenCalledWith(["app", "tier"]);
    fireEvent.change(input, { target: { value: "app" } });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    expect(onKeys).toHaveBeenCalledTimes(1);
  });
});
