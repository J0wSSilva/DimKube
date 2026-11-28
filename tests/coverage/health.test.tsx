// @vitest-environment jsdom
// Health as a screen. Each context answers for itself, what was observed is kept
// apart from the hypotheses, the clean answer is not a verdict, and the start screen is a preference
// applied once. Rows are synthetic; nothing here reads a cluster.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../src/App";
import { HealthTab, type HealthContext } from "../../src/components/HealthTab";
import { HEALTH_KINDS, MAX_LISTED_ITEMS, type HealthKind } from "../../src/lib/health";
import { I18nProvider } from "../../src/lib/i18n-context";
import { DEFAULT_PREFERENCES } from "../../src/lib/preferences-contract";
import type { TableRow } from "../../src/lib/resources";
import type {
  ConnectionInfo,
  ContextResult,
  ListResourcesRequest,
  PreferencesView,
  ResourceRow,
} from "../../src/types";
import { fakePreferences } from "./preferences-fake";
import { quietSession } from "./session-fake";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const reference = (context: string, kind: string, namespace: string | null, name: string) => ({
  connectionId: context,
  group: kind === "deployments" ? "apps" : "",
  version: "v1",
  resource: kind,
  namespace,
  name,
  uid: `uid-${context}-${name}`,
});

const row = (
  context: string,
  kind: HealthKind,
  name: string,
  extra: Partial<ResourceRow> = {},
  namespace: string | null = kind === "nodes" ? null : "team",
): ResourceRow => ({
  reference: reference(context, kind, namespace, name),
  uid: `uid-${context}-${name}`,
  name,
  namespace,
  status: null,
  detail: null,
  ready: null,
  restarts: null,
  ageSeconds: 5,
  ...extra,
});

/** What each context holds, by kind; a kind that is missing answers with no rows. */
type World = Record<string, Partial<Record<HealthKind, ResourceRow[]>>>;
type Behaviour = {
  /** `context|kind`: hold the answer until `release` is called. */
  hold: Set<string>;
  failing: Set<string>;
  denied: Set<string>;
  partial: Set<string>;
  world: World;
};

let behaviour: Behaviour;
let requests: { request: ListResourcesRequest; lane: string }[];
let releases: Map<string, () => void>;

const key = (context: string, kind: string) => `${context}|${kind}`;

function answerFor(request: ListResourcesRequest): ContextResult[] {
  return request.contexts.map((context) => {
    const id = key(context, request.kind);
    const refused = behaviour.denied.has(id) || behaviour.denied.has(`${context}|*`);
    const failed = behaviour.failing.has(id) || behaviour.failing.has(`${context}|*`);
    return {
      context,
      ok: !refused && !failed,
      rows: refused || failed ? [] : (behaviour.world[context]?.[request.kind as HealthKind] ?? []),
      error: failed
        ? "connection refused"
        : refused
          ? "Acesso negado pelo cluster (HTTP 403)."
          : null,
      partial: behaviour.partial.has(id),
      denied: refused,
      continuation: null,
    };
  });
}

function installList() {
  behaviour = {
    hold: new Set(),
    failing: new Set(),
    denied: new Set(),
    partial: new Set(),
    world: {},
  };
  requests = [];
  releases = new Map();
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    if (command === "list_resources") {
      const { request, ticket } = args as {
        request: ListResourcesRequest;
        ticket: { lane: string };
      };
      requests.push({ request, lane: ticket.lane });
      const id = key(request.contexts[0], request.kind);
      if (ticket.lane === "health" && behaviour.hold.has(id)) {
        await new Promise<void>((resolve) => releases.set(id, resolve));
      }
      return answerFor(request);
    }
    if (command === "cancel_queries") return;
    throw Error(`Unexpected command ${command}`);
  });
}

const release = (context: string, kind?: HealthKind) => {
  const ids = kind ? [key(context, kind)] : HEALTH_KINDS.map((each) => key(context, each));
  act(() => {
    for (const id of ids) releases.get(id)?.();
  });
};
const healthRequests = () => requests.filter((entry) => entry.lane === "health");

const CONTEXTS: HealthContext[] = [
  { id: "a", label: "Dev", color: "green" },
  { id: "b", label: "Prod", color: "red" },
];

function mount(
  contexts: HealthContext[] = CONTEXTS,
  onOpen: (row: TableRow) => void = vi.fn(),
  language: "pt-BR" | "en" = "pt-BR",
  onOpenList: () => void = vi.fn(),
) {
  const view = render(
    <I18nProvider language={language}>
      <HealthTab contexts={contexts} onOpen={onOpen} onOpenList={onOpenList} />
    </I18nProvider>,
  );
  return {
    ...view,
    again: (next: HealthContext[]) =>
      view.rerender(
        <I18nProvider language={language}>
          <HealthTab contexts={next} onOpen={onOpen} onOpenList={onOpenList} />
        </I18nProvider>,
      ),
  };
}

const section = (name: string) =>
  screen.getByRole("region", { name: new RegExp(`^${name}$`) }) as HTMLElement;
/** The context sections only (the tab itself is a section with its own name). */
const stateOf = (name: string) =>
  within(section(name)).getByText(/^(Consultando…|Lido|Lido em parte|Acesso negado|Falhou)$/);

beforeEach(() => {
  installList();
});

// --- what is asked ---------------------------------------------------------------------------------

describe("what the screen asks", () => {
  it("reads six kinds of each context, one request each, in every namespace, on its own lane", async () => {
    mount();
    await waitFor(() => expect(healthRequests()).toHaveLength(12));
    for (const context of ["a", "b"]) {
      const mine = healthRequests().filter((entry) => entry.request.contexts[0] === context);
      expect(mine.map((entry) => entry.request.kind).sort()).toEqual([...HEALTH_KINDS].sort());
      for (const entry of mine) {
        expect(entry.request.contexts).toEqual([context]);
        expect(entry.request.namespace).toBeNull();
        expect(entry.request.query).toBeUndefined();
        expect(entry.lane).toBe("health");
      }
    }
    // Only list commands: a screen that reads never names anything else of the cluster.
    expect(new Set(invoke.mock.calls.map((call) => call[0]))).toEqual(new Set(["list_resources"]));
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido"));
  });

  it("says there is nothing to read when no context is selected, asks nothing, and leads to the list", () => {
    const toList = vi.fn();
    mount([], vi.fn(), "pt-BR", toList);
    fireEvent.click(screen.getByRole("button", { name: "Ir para a lista de recursos" }));
    expect(toList).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Nenhum contexto selecionado e confiável/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
    expect(
      (screen.getByRole("button", { name: "Atualizar saúde" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("reads again after the second mount React makes in development, instead of waiting for answers its own cancellation ended", async () => {
    behaviour.world = { a: { pods: [row("a", "pods", "api", { status: "Failed" })] } };
    render(
      <StrictMode>
        <I18nProvider language="pt-BR">
          <HealthTab contexts={[CONTEXTS[0]]} onOpen={vi.fn()} onOpenList={vi.fn()} />
        </I18nProvider>
      </StrictMode>,
    );
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido"));
    expect(within(section("Dev")).getByRole("status").textContent).toMatch(/1 objeto/);
    // The first mount was cancelled on the backend and the second asked again, once each.
    expect(healthRequests().length).toBe(12);
  });

  it("ends what it asked when it is closed, on its own lane", async () => {
    behaviour.hold.add("a|pods");
    const view = mount([CONTEXTS[0]]);
    await waitFor(() => expect(releases.has("a|pods")).toBe(true));
    view.unmount();
    await waitFor(() =>
      expect(
        invoke.mock.calls.some(
          (call) =>
            call[0] === "cancel_queries" &&
            (call[1] as { ticket: { lane: string } }).ticket.lane === "health",
        ),
      ).toBe(true),
    );
  });
});

// --- each context by itself ------------------------------------------------------------------------

describe("each context answers for itself", () => {
  it("shows the one that answered while the other is still being read", async () => {
    behaviour.world = { a: { pods: [row("a", "pods", "api", { status: "Failed" })] } };
    for (const kind of HEALTH_KINDS) behaviour.hold.add(key("b", kind));
    mount();
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido"));
    expect(stateOf("Prod").textContent).toBe("Consultando…");
    expect(within(section("Dev")).getByRole("status").textContent).toMatch(
      /1 objeto com problema observado: 1 com erro, 0 com aviso, 0 só com informação/,
    );
    // Prod says what it is waiting for, and says nothing else about itself.
    const prod = section("Prod");
    expect(within(prod).getByText(/Aguardando resposta de: Nodes, Pods/)).toBeTruthy();
    expect(within(prod).queryByText(/Nenhum problema observado/)).toBeNull();
    release("b");
    await waitFor(() => expect(stateOf("Prod").textContent).toBe("Lido"));
  });

  it("a context that fails or is refused is its own state and hides nothing of the others", async () => {
    behaviour.world = { a: { pods: [row("a", "pods", "api", { status: "Failed" })] } };
    behaviour.failing.add("b|*");
    behaviour.denied.add("c|*");
    mount([...CONTEXTS, { id: "c", label: "Stage", color: null }]);
    await waitFor(() => expect(stateOf("Prod").textContent).toBe("Falhou"));
    await waitFor(() => expect(stateOf("Stage").textContent).toBe("Acesso negado"));
    expect(stateOf("Dev").textContent).toBe("Lido");
    expect(within(section("Prod")).getByText(/Não foi possível ler: Nodes, Pods/)).toBeTruthy();
    expect(
      within(section("Stage")).getByText(/O cluster negou a leitura de: Nodes, Pods/),
    ).toBeTruthy();
    // Neither of them claims a clean bill of health.
    for (const name of ["Prod", "Stage"]) {
      expect(within(section(name)).queryByText(/Nenhum problema observado/)).toBeNull();
    }
    expect(within(section("Dev")).getByRole("status").textContent).toMatch(/1 objeto/);
  });

  it("one kind refused or cut leaves the context partly read, naming the kind and keeping the rest", async () => {
    behaviour.world = { a: { pods: [row("a", "pods", "api", { status: "Failed" })] } };
    behaviour.denied.add("a|nodes");
    behaviour.partial.add("a|jobs");
    mount([CONTEXTS[0]]);
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido em parte"));
    const dev = section("Dev");
    expect(within(dev).getByText(/O cluster negou a leitura de: Nodes\./)).toBeTruthy();
    expect(
      within(dev).getByText(/Lido só até o limite de páginas \(pode haver mais\): Jobs\./),
    ).toBeTruthy();
    expect(
      within(dev).getByText(/Lido por completo, em todos os namespaces: Pods, Deployments/),
    ).toBeTruthy();
    expect(within(dev).getByRole("status").textContent).toMatch(/1 objeto/);
  });

  it("a clean answer is not a verdict: it counts what was read and says it proves nothing more", async () => {
    behaviour.world = {
      a: { pods: [row("a", "pods", "api", { status: "Running", ready: "1/1", restarts: 0 })] },
    };
    mount([CONTEXTS[0]]);
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido"));
    const text = within(section("Dev")).getByText(/Nenhum problema observado nos campos lidos/);
    expect(text.textContent).toMatch(/\(1 objetos lidos\)/);
    expect(text.textContent).toMatch(/Isso não prova que o contexto está bem/);
    expect(within(section("Dev")).queryByRole("table", { name: /Namespaces/ })).toBeNull();
  });
});

// --- observed and hypothesis ------------------------------------------------------------------------

describe("observed and hypothesis", () => {
  const crash = row("a", "pods", "api-1", {
    status: "Running",
    detail: "CrashLoopBackOff",
    ready: "0/1",
    restarts: 7,
  });
  const failed = row("a", "pods", "job-pod", { status: "Failed" });

  async function openList(name = "Dev") {
    behaviour.world = { a: { pods: [crash, failed] } };
    mount([CONTEXTS[0]]);
    await waitFor(() => expect(stateOf(name).textContent).toBe("Lido"));
    fireEvent.click(within(section(name)).getByRole("button", { name: /Ver problemas team/ }));
  }

  it("lists the namespaces with findings, with counts by severity, and opens the problem list", async () => {
    await openList();
    const table = within(section("Dev")).getByRole("table", {
      name: "Namespaces com problemas observados em Dev",
    });
    const cells = within(table)
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
    // errors, warnings, information of the one namespace: crash + failed are errors; nothing else.
    expect(cells.slice(0, 3)).toEqual(["2", "0", "0"]);
    const list = within(section("Dev")).getByRole("region", {
      name: "Lista de problemas: team em Dev",
    });
    expect(within(list).getAllByRole("article")).toHaveLength(2);
    const button = within(section("Dev")).getByRole("button", { name: /Ocultar problemas team/ });
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });

  it("shows the observed fields with their source, and the hypothesis apart, marked unconfirmed", async () => {
    await openList();
    const article = within(section("Dev")).getByRole("article", { name: "Pods team/api-1" });
    const observed = within(article).getByRole("list", { name: "Observado no cluster" });
    // What the cluster said, each with the field it came from.
    expect(
      within(observed).getByText("Um container informa o motivo CrashLoopBackOff."),
    ).toBeTruthy();
    expect(within(observed).getAllByRole("table").length).toBeGreaterThanOrEqual(3);
    expect(
      within(observed).getByRole("cell", {
        name: "status.containerStatuses[].state, status.initContainerStatuses[].state",
      }),
    ).toBeTruthy();
    expect(
      within(observed).getAllByRole("cell", { name: "CrashLoopBackOff" }).length,
    ).toBeGreaterThan(0);
    expect(
      within(observed).getByRole("cell", { name: "status.containerStatuses[].restartCount" }),
    ).toBeTruthy();
    // The hypothesis sits in its own block, with its own heading, and says what to check.
    const hypothesis = article.querySelector<HTMLElement>(".health__hypothesis")!;
    expect(hypothesis.getAttribute("data-hypothesis")).toBe("crash-loop");
    expect(
      within(hypothesis).getByRole("heading", { name: "Hipótese (não confirmada)" }),
    ).toBeTruthy();
    expect(hypothesis.textContent).toMatch(/pode estar falhando/);
    expect(hypothesis.textContent).toMatch(/Para conferir:/);
    // And nothing of it is in the observed part: no cause is stated as a fact.
    const facts = Array.from(article.querySelectorAll("li")).map((li) => li.textContent ?? "");
    for (const text of facts) {
      const observedPart = text.split("Hipótese (não confirmada)")[0];
      expect(observedPart).not.toMatch(/pode estar|pode não|Para conferir/);
    }
    // A finding with no catalog entry has no hypothesis block: nothing is made up.
    const plain = within(section("Dev")).getByRole("article", { name: "Pods team/job-pod" });
    expect(plain.querySelector(".health__hypothesis")).toBeNull();
    expect(within(plain).queryByText(/Hipótese/)).toBeNull();
  });

  it("opens the object with its own row, and has no button for a row that cannot be opened", async () => {
    const onOpen = vi.fn();
    const nameless = row("a", "pods", "no-ref", { status: "Failed" });
    nameless.reference = null;
    nameless.uid = null;
    behaviour.world = { a: { pods: [crash, nameless] } };
    mount([CONTEXTS[0]], onOpen);
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido"));
    fireEvent.click(within(section("Dev")).getByRole("button", { name: /Ver problemas team/ }));
    const open = within(section("Dev")).getAllByRole("button", { name: /^Abrir/ });
    expect(open).toHaveLength(1);
    fireEvent.click(open[0]);
    expect(onOpen).toHaveBeenCalledTimes(1);
    const sent = onOpen.mock.calls[0][0] as TableRow;
    expect(sent.context).toBe("a");
    expect(sent.reference?.name).toBe("api-1");
    expect(sent.status).toBe("Running");
  });

  it("toggles one namespace, then all, and a nodeless object has its own line", async () => {
    behaviour.world = {
      a: {
        pods: [crash],
        nodes: [row("a", "nodes", "n1", { status: "NotReady" })],
      },
    };
    mount([CONTEXTS[0]]);
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido"));
    const dev = section("Dev");
    const namespaces = within(dev)
      .getAllByRole("rowheader")
      .map((cell) => cell.textContent);
    expect(namespaces).toEqual(["team", "Sem namespace (nodes)"]);
    fireEvent.click(within(dev).getByRole("button", { name: /Ver problemas Sem namespace/ }));
    expect(within(dev).getAllByRole("article")).toHaveLength(1);
    expect(within(dev).getByRole("article", { name: "Nodes n1" })).toBeTruthy();
    fireEvent.click(within(dev).getByRole("button", { name: "Ver todos os problemas de Dev" }));
    expect(within(dev).getAllByRole("article")).toHaveLength(2);
    fireEvent.click(within(dev).getByRole("button", { name: "Ocultar todos os problemas de Dev" }));
    expect(within(dev).queryAllByRole("article")).toHaveLength(0);
  });

  it("lists at most 200 objects and says how many there are", async () => {
    behaviour.world = {
      a: {
        pods: Array.from({ length: 250 }, (_, index) =>
          row("a", "pods", `p-${String(index).padStart(3, "0")}`, { status: "Failed" }),
        ),
      },
    };
    mount([CONTEXTS[0]]);
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido"));
    fireEvent.click(within(section("Dev")).getByRole("button", { name: /Ver problemas team/ }));
    expect(within(section("Dev")).getAllByRole("article")).toHaveLength(MAX_LISTED_ITEMS);
    expect(
      within(section("Dev")).getByText("Mostrando 200 de 250 objetos, os mais graves primeiro."),
    ).toBeTruthy();
  });

  it("lists at most 200 namespaces, worst first, and says how many there are", async () => {
    behaviour.world = {
      a: {
        pods: Array.from({ length: 250 }, (_, index) =>
          row(
            "a",
            "pods",
            `p-${index}`,
            { status: "Failed" },
            `ns-${String(index).padStart(3, "0")}`,
          ),
        ),
      },
    };
    mount([CONTEXTS[0]]);
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido"));
    const table = within(section("Dev")).getByRole("table", { name: /^Namespaces com problemas/ });
    expect(within(table).getAllByRole("rowheader")).toHaveLength(200);
    expect(
      within(section("Dev")).getByText("Mostrando 200 de 250 namespaces, os mais graves primeiro."),
    ).toBeTruthy();
    // The count above the table is of every object, not of the ones listed.
    expect(within(section("Dev")).getByText(/^250 objetos com problema observado/)).toBeTruthy();
  });

  it("shows a hostile text of the cluster as text and never as markup", async () => {
    const hostile = "<img src=x onerror=alert(1)>";
    behaviour.world = {
      a: { pods: [row("a", "pods", "evil", { status: "Running", detail: hostile, ready: "1/1" })] },
    };
    mount([CONTEXTS[0]]);
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido"));
    fireEvent.click(within(section("Dev")).getByRole("button", { name: /Ver problemas team/ }));
    expect(document.querySelector("img")).toBeNull();
    expect(within(section("Dev")).getAllByText(hostile).length).toBeGreaterThan(0);
  });

  it("speaks English when the language is English", async () => {
    behaviour.world = { a: { pods: [crash] } };
    mount([CONTEXTS[0]], vi.fn(), "en");
    await waitFor(() => expect(within(section("Dev")).getByText("Read")).toBeTruthy());
    fireEvent.click(within(section("Dev")).getByRole("button", { name: /Show problems team/ }));
    const article = within(section("Dev")).getByRole("article", { name: "Pods team/api-1" });
    expect(
      within(article).getByText("A container reports the reason CrashLoopBackOff."),
    ).toBeTruthy();
    expect(within(article).getByRole("heading", { name: "Hypothesis (unconfirmed)" })).toBeTruthy();
    expect(article.textContent).toMatch(/may be failing/);
    expect(screen.getByRole("button", { name: "Refresh health" })).toBeTruthy();
  });
});

// --- reading again ----------------------------------------------------------------------------------

describe("reading again", () => {
  it("keeps what was on screen until the new answer replaces it", async () => {
    behaviour.world = { a: { pods: [row("a", "pods", "api", { status: "Failed" })] } };
    mount([CONTEXTS[0]]);
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido"));
    fireEvent.click(within(section("Dev")).getByRole("button", { name: /Ver problemas team/ }));
    expect(within(section("Dev")).getAllByRole("article")).toHaveLength(1);
    // The next reading is slow, and the pod got better by then.
    behaviour.hold.add("a|pods");
    behaviour.world = {
      a: { pods: [row("a", "pods", "api", { status: "Running", ready: "1/1" })] },
    };
    fireEvent.click(screen.getByRole("button", { name: "Atualizar saúde" }));
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Consultando…"));
    expect(within(section("Dev")).getAllByRole("article")).toHaveLength(1);
    expect(
      (screen.getByRole("button", { name: "Atualizar saúde" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    release("a", "pods");
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido"));
    await waitFor(() => expect(within(section("Dev")).queryByRole("article")).toBeNull());
    expect(
      within(section("Dev")).getByText(/Nenhum problema observado nos campos lidos/),
    ).toBeTruthy();
    expect(healthRequests().filter((entry) => entry.request.kind === "pods")).toHaveLength(2);
  });

  it("reads only the context that joined, and reads it again if it leaves and returns", async () => {
    const view = mount([CONTEXTS[0]]);
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido"));
    expect(healthRequests()).toHaveLength(6);
    view.again(CONTEXTS);
    await waitFor(() => expect(healthRequests()).toHaveLength(12));
    expect(
      healthRequests()
        .slice(6)
        .every((entry) => entry.request.contexts[0] === "b"),
    ).toBe(true);
    await waitFor(() => expect(stateOf("Prod").textContent).toBe("Lido"));
    // Leaving drops its section and what it held; returning reads it again, not a stale copy.
    view.again([CONTEXTS[0]]);
    expect(screen.queryByRole("region", { name: "Prod" })).toBeNull();
    view.again(CONTEXTS);
    await waitFor(() => expect(healthRequests()).toHaveLength(18));
    expect(
      healthRequests()
        .slice(12)
        .every((entry) => entry.request.contexts[0] === "b"),
    ).toBe(true);
  });

  it("a new context joining while another is still being read asks the slow one again, so none is lost", async () => {
    for (const kind of HEALTH_KINDS) behaviour.hold.add(key("a", kind));
    const view = mount([CONTEXTS[0]]);
    await waitFor(() => expect(releases.size).toBe(6));
    behaviour.hold.clear();
    view.again(CONTEXTS);
    // The newer ticket ends the older requests on the backend, so "a" is asked again with "b".
    await waitFor(() => expect(stateOf("Prod").textContent).toBe("Lido"));
    await waitFor(() => expect(stateOf("Dev").textContent).toBe("Lido"));
    expect(healthRequests().filter((entry) => entry.request.contexts[0] === "a")).toHaveLength(12);
    // The answers of the older ticket (released late) change nothing.
    behaviour.world = { a: { pods: [row("a", "pods", "late", { status: "Failed" })] } };
    release("a");
    await act(async () => {});
    expect(stateOf("Dev").textContent).toBe("Lido");
    expect(
      within(section("Dev")).queryByRole("status", { name: "" })?.textContent ?? "",
    ).not.toMatch(/1 objeto/);
  });
});

// --- in the app ---------------------------------------------------------------------------------------

const connection = (id: string, name: string): ConnectionInfo => ({
  id,
  name,
  source: `${name}/config`,
  trusted: true,
  current: id === "a",
});

let backend: ReturnType<typeof fakePreferences>;

function installApp(initial?: Partial<PreferencesView>, loadFails = false) {
  backend = fakePreferences(initial);
  installList();
  const inner = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    if (loadFails && command === "preferences_get") throw new Error("disk");
    const saved = backend.handle(command, args);
    if (saved) return saved;
    if (command === "list_connections") return [connection("a", "dev"), connection("b", "prod")];
    if (command === "get_app_config")
      return {
        contextDeadlineSeconds: 30,
        supportedMin: 34,
        supportedMax: 37,
        maxPages: 20,
        pageSize: 500,
      };
    if (command === "get_cluster_version")
      return { context: "a", gitVersion: "v1.35.1", major: "1", minor: "35", supported: true };
    if (command === "ping") return "pong";
    if (command === "port_forward_list") return [];
    if (command.startsWith("session_state_")) return quietSession(command);
    return inner(command, args);
  });
}

const tabs = () => screen.getAllByRole("tab");
const selectedTab = () => tabs().find((tab) => tab.getAttribute("aria-selected") === "true");

describe("in the app", () => {
  it("opens from the sidebar as a tab of its own and reads the selected context", async () => {
    behaviour = undefined as never;
    installApp();
    behaviour.world = { a: { pods: [row("a", "pods", "api", { status: "Failed" })] } };
    render(<App />);
    await screen.findByRole("cell", { name: "api" }).catch(() => undefined);
    expect(healthRequests()).toHaveLength(0);
    fireEvent.click(await screen.findByRole("button", { name: "Saúde" }));
    expect(selectedTab()?.textContent).toMatch(/^Saúde/);
    const panel = await screen.findByRole("region", { name: "Saúde dos contextos" });
    await waitFor(() => expect(within(panel).getByRole("region", { name: "dev" })).toBeTruthy());
    await waitFor(() => expect(healthRequests()).toHaveLength(6));
    expect(within(panel).queryByRole("region", { name: "prod" })).toBeNull();
    await waitFor(() =>
      expect(within(panel).getByRole("status").textContent).toMatch(/1 objeto com problema/),
    );
    // Closing the tab goes back to the list.
    fireEvent.click(screen.getByRole("button", { name: /Fechar Saúde/ }));
    expect(selectedTab()?.textContent).toMatch(/Pods/);
    expect(screen.queryByRole("region", { name: "Saúde dos contextos" })).toBeNull();
  });

  it("opens the object of a finding in a tab of its own", async () => {
    installApp();
    behaviour.world = { a: { pods: [row("a", "pods", "api-9", { status: "Failed" })] } };
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Saúde" }));
    const dev = await screen.findByRole("region", { name: "dev" });
    fireEvent.click(await within(dev).findByRole("button", { name: /Ver problemas team/ }));
    fireEvent.click(within(dev).getByRole("button", { name: "Abrir Pods team/api-9" }));
    await waitFor(() =>
      expect(tabs().some((tab) => /pods\/api-9/.test(tab.textContent ?? ""))).toBe(true),
    );
    expect(selectedTab()?.textContent).toMatch(/pods\/api-9/);
  });

  it("starts on the list by default: the health tab does not exist and nothing of it is read", async () => {
    installApp();
    render(<App />);
    await waitFor(() => expect(selectedTab()?.textContent).toMatch(/Pods/));
    await act(async () => {});
    expect(tabs().some((tab) => /Saúde/.test(tab.textContent ?? ""))).toBe(false);
    expect(healthRequests()).toHaveLength(0);
  });

  it("starts on Health when the preference says so, once the preferences and the session are in", async () => {
    installApp({ preferences: { ...fakePreferences().view().preferences, startScreen: "health" } });
    render(<App />);
    await waitFor(() => expect(selectedTab()?.textContent).toMatch(/^Saúde/));
    await screen.findByRole("region", { name: "Saúde dos contextos" });
    await waitFor(() => expect(healthRequests().length).toBeGreaterThan(0));
    // The list is still there to go back to, and it is not hidden for good.
    const list = tabs().find((tab) => /Pods/.test(tab.textContent ?? ""))!;
    fireEvent.click(list);
    expect(selectedTab()).toBe(list);
  });

  it("applies the start screen once: leaving Health is not undone by a later change", async () => {
    installApp({ preferences: { ...fakePreferences().view().preferences, startScreen: "health" } });
    render(<App />);
    await waitFor(() => expect(selectedTab()?.textContent).toMatch(/^Saúde/));
    const list = tabs().find((tab) => /Pods/.test(tab.textContent ?? ""))!;
    fireEvent.click(list);
    // Choosing the other start screen in Preferences changes the next run, not this one.
    fireEvent.click(screen.getByRole("button", { name: "Preferências" }));
    const group = await screen.findByRole("group", { name: "Tela inicial" });
    fireEvent.click(within(group).getByRole("radio", { name: "Lista de recursos" }));
    await waitFor(() => expect(backend.state.preferences.startScreen).toBe("list"));
    fireEvent.click(within(group).getByRole("radio", { name: "Saúde" }));
    await waitFor(() => expect(backend.state.preferences.startScreen).toBe("health"));
    // The Preferences dialog hides the page from the tree of roles, so the tabs are read by id.
    expect(list.getAttribute("aria-selected")).toBe("true");
    expect(document.getElementById("health-tab")?.getAttribute("aria-selected")).toBe("false");
  });

  it("falls back to the list when the preferences cannot be read", async () => {
    installApp(undefined, true);
    render(<App />);
    await waitFor(() => expect(selectedTab()?.textContent).toMatch(/Pods/));
    await act(async () => {});
    expect(tabs().some((tab) => /Saúde/.test(tab.textContent ?? ""))).toBe(false);
  });

  it("offers the choice in Preferences with the list as the default and keeps it out of a workspace", async () => {
    installApp();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Preferências" }));
    const group = await screen.findByRole("group", { name: "Tela inicial" });
    const radios = within(group).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map((radio) => radio.value)).toEqual(["list", "health"]);
    expect(within(group).getByRole("radio", { name: "Lista de recursos" })).toHaveProperty(
      "checked",
      true,
    );
    expect(group.textContent).toMatch(/não entra no arquivo de workspace/);
    fireEvent.click(within(group).getByRole("radio", { name: "Saúde" }));
    await waitFor(() =>
      expect(
        invoke.mock.calls.filter((call) => call[0] === "preferences_update").slice(-1)[0],
      ).toEqual(["preferences_update", { change: { kind: "startScreen", value: "health" } }]),
    );
    expect(within(group).getByRole("radio", { name: "Saúde" })).toHaveProperty("checked", true);
    expect(DEFAULT_PREFERENCES.startScreen).toBe("list");
  });
});
