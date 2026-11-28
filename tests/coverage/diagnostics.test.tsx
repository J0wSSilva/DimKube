// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import { DiagnosticsTab, type DiagnosticsRequest } from "../../src/components/DiagnosticsTab";
import { I18nProvider } from "../../src/lib/i18n-context";
import { DEFAULT_PREFERENCES } from "../../src/lib/preferences-contract";
import type {
  ConnectionInfo,
  ConnectivityReport,
  DiagnosticCheck,
  EnvironmentReport,
  ListResourcesRequest,
} from "../../src/types";
import { fakePreferences } from "./preferences-fake";
import { quietSession } from "./session-fake";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const check = (
  id: string,
  status: DiagnosticCheck["status"],
  code: string,
  value: string | null = null,
  scope: DiagnosticCheck["scope"] = null,
): DiagnosticCheck => ({ id, status, code, value, scope });

const skipped = (id: string) => check(id, "skipped", "skipped-previous");

function report(
  connectionId: string,
  overrides: Partial<Record<string, DiagnosticCheck>> = {},
  via: ConnectivityReport["via"] = "direct",
): ConnectivityReport {
  const steps = [
    check("source", "ok", "source-ready"),
    check("authentication", "ok", "auth-direct"),
    check("plugin", "skipped", "not-applicable"),
    check("address", "ok", "server-ok", "cluster.example:6443"),
    check("proxy", "ok", "proxy-none"),
    check("dns", "ok", "dns-ok", "2"),
    check("tcp", "ok", "tcp-ok", "cluster.example:6443", "private"),
    check("api", "ok", "api-ok", "v1.35.2"),
  ].map((step) => overrides[step.id] ?? step);
  const verdict = steps.some((s) => s.status === "fail")
    ? "fail"
    : steps.some((s) => s.status === "warn")
      ? "warn"
      : "ok";
  return { connectionId, via, verdict, steps };
}

const environment = (): EnvironmentReport => ({
  platform: "windows",
  verdict: "fail",
  checks: [
    check("connections", "ok", "connections-loaded", "2"),
    check("connections", "warn", "connections-untrusted", "1"),
    check("kubectl", "warn", "kubectl-missing"),
    check("shells", "ok", "shells-found", "1"),
    check("proxy", "ok", "proxy-none"),
    check("plugin", "fail", "plugin-missing", "aws"),
  ],
});

const dev: ConnectionInfo = {
  id: "c1",
  name: "dev",
  source: "synthetic/a",
  trusted: true,
  current: true,
};
const prod: ConnectionInfo = {
  id: "c2",
  name: "prod",
  source: "synthetic/b",
  trusted: true,
  current: false,
};
const labels = { c1: "Desenvolvimento", c2: "Produção" };

let envReply: () => Promise<unknown>;
let connectionReply: (id: string) => Promise<unknown>;

beforeEach(() => {
  invoke.mockReset();
  envReply = async () => environment();
  connectionReply = async (id) => report(id);
  invoke.mockImplementation(async (command: string, args?: { connectionId?: string }) => {
    if (command === "diagnose_environment") return envReply();
    if (command === "diagnose_connection") return connectionReply(args!.connectionId!);
    if (command.startsWith("session_state_")) return quietSession(command);
    throw Error(`Unexpected command ${command}`);
  });
});
afterEach(cleanup);

const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);

function tab(
  props: {
    connections?: ConnectionInfo[];
    preferred?: string | null;
    request?: DiagnosticsRequest | null;
    language?: "pt-BR" | "en";
  } = {},
) {
  const element = (p: typeof props) => (
    <I18nProvider language={p.language ?? "pt-BR"}>
      <DiagnosticsTab
        connections={p.connections ?? [dev, prod]}
        labels={labels}
        preferred={p.preferred ?? null}
        request={p.request ?? null}
      />
    </I18nProvider>
  );
  const view = render(element(props));
  return { ...view, again: (next: typeof props) => view.rerender(element({ ...props, ...next })) };
}

/** The row of a result whose whole sentence reads `text` (a value sits inside a <code>). */
const rowWith = (text: string) => {
  const rows = [...document.querySelectorAll("li.diagnostics__row")].filter((row) =>
    row.textContent?.includes(text),
  );
  expect(rows, text).toHaveLength(1);
  return rows[0] as HTMLElement;
};

const run = () => fireEvent.click(screen.getByRole("button", { name: "Diagnosticar" }));

it("lists the dependencies with the status in words, what was found and what to do", async () => {
  tab();
  const list = await screen.findByText("Programa de credenciais");
  const rows = within(list.closest("ul")!).getAllByRole("listitem");
  expect(rows).toHaveLength(6);
  expect(within(rows[0]).getByText("OK")).toBeTruthy();
  expect(rows[0].textContent).toContain("2 contextos carregados.");
  expect(rows[1].textContent).toContain("Aviso");
  expect(rows[1].textContent).toContain("1 contexto ainda não tem a origem confiada.");
  expect(rows[1].textContent).toContain("O que fazer:");
  expect(rows[2].textContent).toContain("kubectl não foi encontrado no PATH.");
  expect(rows[2].textContent).toContain("Só o console kubectl precisa dele");
  expect(rows[3].textContent).toContain("1 shell local encontrado.");
  expect(rows[3].textContent).not.toContain("O que fazer:");
  expect(rows[4].textContent).toContain("Nenhum proxy: a conexão é direta.");
  expect(rows[5].textContent).toContain("Falha");
  expect(rows[5].querySelector("code")?.textContent).toBe("aws");
  expect(rows[5].textContent).toContain("O programa aws não foi encontrado.");
  expect(rows[5].textContent).toContain("PATH do processo do DimKube");
  expect(screen.getByText("Há falhas; veja abaixo o que fazer.")).toBeTruthy();
  expect(screen.getByText("Sistema: Windows.")).toBeTruthy();
  expect(calls("diagnose_environment")).toHaveLength(1);
  expect(calls("diagnose_connection")).toHaveLength(0);
});

it("checks the dependencies again on request, and says so when it cannot", async () => {
  tab();
  await screen.findByText("Programa de credenciais");
  let settle!: (value: unknown) => void;
  envReply = () => new Promise((resolve) => (settle = resolve));
  fireEvent.click(screen.getByRole("button", { name: "Verificar de novo" }));
  const busy = screen.getByRole("button", { name: "Verificando…" }) as HTMLButtonElement;
  expect(busy.disabled).toBe(true);
  await act(async () =>
    settle({
      ...environment(),
      verdict: "ok",
      checks: [
        environment().checks[0],
        environment().checks[3],
        environment().checks[4],
        check("kubectl", "ok", "kubectl-found"),
      ],
    }),
  );
  expect(await screen.findByText("Nada a corrigir neste computador.")).toBeTruthy();
  expect(calls("diagnose_environment")).toHaveLength(2);

  envReply = async () => {
    throw new Error("synthetic backend text must not be shown");
  };
  fireEvent.click(screen.getByRole("button", { name: "Verificar de novo" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Não foi possível verificar as dependências.");
  expect(document.body.textContent).not.toContain("synthetic");
});

it("treats an answer that breaks the contract as a failure, never as a result", async () => {
  envReply = async () => ({
    ...environment(),
    checks: [{ ...environment().checks[0], code: "made-up" }],
  });
  tab();
  expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível verificar");
  connectionReply = async () => ({ steps: [] });
  run();
  await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
  expect(screen.getAllByRole("alert")[1].textContent).toBe(
    "Não foi possível diagnosticar a conexão.",
  );
});

it("diagnoses the chosen connection and shows each step in order", async () => {
  tab({ preferred: "c2" });
  await screen.findByText("Programa de credenciais");
  const select = screen.getByRole("combobox", { name: "Conexão" }) as HTMLSelectElement;
  expect(select.value).toBe("c2");
  expect([...select.options].map((o) => o.textContent)).toEqual(["Desenvolvimento", "Produção"]);
  run();
  expect(
    (screen.getByRole("button", { name: "Diagnosticando…" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(select.disabled).toBe(true);
  await screen.findByText("O caminho até a API do cluster está livre.");
  expect(calls("diagnose_connection")).toEqual([["diagnose_connection", { connectionId: "c2" }]]);
  const rows = screen
    .getAllByRole("listitem")
    .filter((item) => item.classList.contains("diagnostics__row"))
    .slice(6);
  expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual([
    "Origem do kubeconfig",
    "Autenticação",
    "Plugin de credenciais",
    "Endereço do cluster",
    "Proxy",
    "Resolução de nome (DNS)",
    "Conexão TCP",
    "API do cluster (/version)",
  ]);
  expect(rows[7].textContent).toContain("A API respondeu: versão v1.35.2.");
  expect(rows[6].textContent).toContain("Endereço de rede privada.");
  expect(rows[2].textContent).toContain("Não executado");
  expect(screen.getByText("Caminho: direto, sem proxy.")).toBeTruthy();
  expect(rows.some((row) => row.textContent?.includes("O que fazer:"))).toBe(false);
});

it("starts from the first connection when none is preferred, and from a new one after a reload", async () => {
  const view = tab();
  await screen.findByText("Programa de credenciais");
  expect((screen.getByRole("combobox", { name: "Conexão" }) as HTMLSelectElement).value).toBe("c1");
  fireEvent.change(screen.getByRole("combobox", { name: "Conexão" }), { target: { value: "c2" } });
  expect((screen.getByRole("combobox", { name: "Conexão" }) as HTMLSelectElement).value).toBe("c2");
  view.again({ connections: [dev] });
  expect((screen.getByRole("combobox", { name: "Conexão" }) as HTMLSelectElement).value).toBe("c1");
});

it("names the first failure, explains it, and adds the advice for the kind of address", async () => {
  connectionReply = async (id) =>
    report(id, {
      tcp: check("tcp", "fail", "tcp-timeout", "10.1.2.3:6443", "private"),
      api: skipped("api"),
    });
  tab();
  await screen.findByText("Programa de credenciais");
  run();
  expect(
    await screen.findByText(
      "O caminho tem uma falha. Comece pela primeira etapa com falha: Conexão TCP.",
    ),
  ).toBeTruthy();
  const row = rowWith("10.1.2.3:6443 não respondeu a tempo.");
  expect(row.textContent).toContain("Falha");
  expect(row.textContent).toContain(
    "Nada respondeu. Confira a rede, a VPN, o proxy e os firewalls",
  );
  expect(row.textContent).toContain(
    "confira se a VPN está conectada e se ela roteia esse endereço",
  );
  expect(row.textContent).toContain("Endereço de rede privada.");
  expect(row.querySelector("code")?.textContent).toBe("10.1.2.3:6443");
});

it("explains a tunnel that is closed and a proxy in the way", async () => {
  connectionReply = async (id) =>
    report(
      id,
      {
        proxy: check("proxy", "ok", "proxy-kubeconfig", "proxy.example:3128"),
        dns: check("dns", "skipped", "dns-literal", "127.0.0.1:6443"),
        tcp: check("tcp", "fail", "tcp-refused", "127.0.0.1:6443", "loopback"),
        api: skipped("api"),
      },
      "proxy",
    );
  tab();
  await screen.findByText("Programa de credenciais");
  run();
  expect(
    await screen.findByText(/As etapas de DNS e TCP medem o proxy, não o cluster/),
  ).toBeTruthy();
  const row = rowWith("127.0.0.1:6443 recusou a conexão.");
  expect(row.textContent).toContain("se você acessa o cluster por um túnel (SSH, bastion)");
  expect(row.textContent).toContain("O caminho passa por um proxy.");
  expect(row.textContent).toContain("Endereço deste computador.");
});

it("shows the sentence of the app for a client that could not be built, as text", async () => {
  connectionReply = async (id) =>
    report(id, {
      api: check(
        "api",
        "fail",
        "api-client",
        "Falha ao carregar certificados TLS do kubeconfig. Confira a CA.",
      ),
    });
  tab();
  await screen.findByText("Programa de credenciais");
  run();
  const row = (await screen.findByText(/Não foi possível montar o cliente:/)).closest("li")!;
  expect(row.textContent).toContain(
    "Falha ao carregar certificados TLS do kubeconfig. Confira a CA.",
  );
  expect(row.querySelector("code")).toBeNull();
  expect(row.textContent).toContain("Siga o que a mensagem pede");
});

it("warns without failing when the API answers but the version or permission is off", async () => {
  connectionReply = async (id) => report(id, { api: check("api", "warn", "api-403") });
  tab();
  await screen.findByText("Programa de credenciais");
  run();
  expect(await screen.findByText("A API do cluster responde, com avisos.")).toBeTruthy();
  expect(
    screen.getByText("A API respondeu, mas negou a leitura da versão (HTTP 403)."),
  ).toBeTruthy();
});

it("shows a value that is missing as a dash, not as a placeholder", async () => {
  connectionReply = async (id) => report(id, { api: check("api", "ok", "api-ok") });
  tab();
  await screen.findByText("Programa de credenciais");
  run();
  expect(await screen.findByText("A API respondeu: versão", { exact: false })).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/\{value\}|\{count\}/);
  expect(document.body.textContent).toContain("versão —.");
});

it("keeps a result only for the connection it was made for", async () => {
  tab();
  await screen.findByText("Programa de credenciais");
  run();
  // The select is locked while a run is under way.
  expect((screen.getByRole("combobox", { name: "Conexão" }) as HTMLSelectElement).disabled).toBe(
    true,
  );
  await screen.findByText("O caminho até a API do cluster está livre.");
  fireEvent.change(screen.getByRole("combobox", { name: "Conexão" }), { target: { value: "c2" } });
  expect(screen.queryByText("O caminho até a API do cluster está livre.")).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "Conexão" }), { target: { value: "c1" } });
  expect(screen.getByText("O caminho até a API do cluster está livre.")).toBeTruthy();
  expect(calls("diagnose_connection")).toHaveLength(1);
});

it("drops the answer of an older run when a newer one has started", async () => {
  const pending: Record<string, (value: unknown) => void> = {};
  connectionReply = (id) => new Promise((resolve) => (pending[id] = resolve));
  const view = tab({ request: { connectionId: "c1", seq: 1 } });
  await waitFor(() => expect(calls("diagnose_connection")).toHaveLength(1));
  view.again({ request: { connectionId: "c2", seq: 2 } });
  await waitFor(() => expect(calls("diagnose_connection")).toHaveLength(2));
  await act(async () => pending.c1(report("c1", { api: check("api", "fail", "api-401") })));
  expect(screen.queryByText("A API recusou a autenticação (HTTP 401).")).toBeNull();
  expect(screen.getByRole("button", { name: "Diagnosticando…" })).toBeTruthy();
  await act(async () => pending.c2(report("c2")));
  expect(await screen.findByText("O caminho até a API do cluster está livre.")).toBeTruthy();
  // A late failure of the older run does not replace the newer result either.
  await act(async () => undefined);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("drops a late answer after the tab closed, with no warning", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  let settleEnvironment!: (value: unknown) => void;
  let settleConnection!: (value: unknown) => void;
  envReply = () => new Promise((resolve) => (settleEnvironment = resolve));
  connectionReply = () => new Promise((resolve) => (settleConnection = resolve));
  const view = tab({ request: { connectionId: "c1", seq: 1 } });
  await waitFor(() => expect(calls("diagnose_connection")).toHaveLength(1));
  view.unmount();
  await act(async () => {
    settleEnvironment(environment());
    settleConnection(report("c1"));
  });
  expect(errors).not.toHaveBeenCalled();
});

it("runs by itself for a request from a failure notice, once per request, and ignores unknown ones", async () => {
  const view = tab({ request: { connectionId: "c2", seq: 1 } });
  await screen.findByText("O caminho até a API do cluster está livre.");
  expect(calls("diagnose_connection")).toEqual([["diagnose_connection", { connectionId: "c2" }]]);
  expect((screen.getByRole("combobox", { name: "Conexão" }) as HTMLSelectElement).value).toBe("c2");
  view.again({ request: { connectionId: "c2", seq: 1 } });
  view.again({ request: { connectionId: "c2", seq: 1 }, connections: [dev, prod] });
  expect(calls("diagnose_connection")).toHaveLength(1);
  view.again({ request: { connectionId: "c1", seq: 2 } });
  await waitFor(() => expect(calls("diagnose_connection")).toHaveLength(2));
  expect(calls("diagnose_connection")[1][1]).toEqual({ connectionId: "c1" });
  view.again({ request: { connectionId: "gone", seq: 3 } });
  expect(calls("diagnose_connection")).toHaveLength(2);
});

it("says what to do when there is no connection, and offers no button to run", async () => {
  tab({ connections: [] });
  await screen.findByText("Programa de credenciais");
  expect(
    screen.getByText("Nenhuma conexão carregada. Importe um kubeconfig na barra lateral."),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Diagnosticar" })).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
});

it("explains the limits of VPN, proxy, bastion, WSL and the other tools in plain text", async () => {
  tab();
  const section = (
    await screen.findByRole("heading", { name: "Limites: VPN, proxy e bastion" })
  ).closest("section")!;
  const text = section.textContent!;
  for (const part of [
    "não prova que o cluster esteja acessível a partir de outro lugar",
    "VPN: precisa estar conectada antes da consulta",
    "HTTPS_PROXY",
    "SOCKS não é suportado",
    "NO_PROXY não são lidas",
    "não abre túneis nem executa comandos em um bastion",
    "tls-server-name",
    "WSL: o kubeconfig e as ferramentas de dentro do WSL não são lidos",
    "reabra o aplicativo",
    "nunca mostra nem guarda",
  ]) {
    expect(text, part).toContain(part);
  }
});

it("speaks English, with the same structure", async () => {
  connectionReply = async (id) =>
    report(id, {
      dns: check("dns", "fail", "dns-failed", "gone.example:6443"),
      tcp: skipped("tcp"),
      api: skipped("api"),
    });
  tab({ language: "en" });
  expect(
    await screen.findByRole("heading", { name: "Dependency and connectivity diagnostics" }),
  ).toBeTruthy();
  expect(screen.getByText("kubectl was not found on the PATH.")).toBeTruthy();
  expect(screen.getByText("2 contexts loaded.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Diagnose" }));
  expect(
    await screen.findByText(
      "The way has a failure. Start with the first failed step: Name resolution (DNS).",
    ),
  ).toBeTruthy();
  const row = rowWith("The name gone.example:6443 did not resolve.");
  expect(row.textContent).toContain("What to do:");
  expect(row.textContent).toContain("Names of private clusters only resolve with the VPN");
  expect(screen.getAllByText("Skipped, because an earlier step failed.")).toHaveLength(2);
  expect(screen.getByRole("heading", { name: "Limits: VPN, proxy and bastion" })).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/Diagnosticar|Conexão|Falha/);
});

it("never shows what a hostile value would carry beyond the one line it is limited to", async () => {
  connectionReply = async (id) =>
    report(id, { address: check("address", "ok", "server-ok", "<img src=x onerror=alert(1)>:1") });
  tab();
  await screen.findByText("Programa de credenciais");
  run();
  await screen.findByText("O caminho até a API do cluster está livre.");
  expect(document.querySelector("img")).toBeNull();
  expect(screen.getByText("<img src=x onerror=alert(1)>:1")).toBeTruthy();
});

// ---------------------------------------------------------------------------------------------
// In the app: the sidebar button, the failure notice and the keyboard.
// ---------------------------------------------------------------------------------------------

let backend: ReturnType<typeof fakePreferences>;
let listReply: (request: ListResourcesRequest) => unknown[];

function installApp(language: "pt-BR" | "en" = "pt-BR") {
  backend = fakePreferences({ preferences: structuredClone({ ...DEFAULT_PREFERENCES, language }) });
  listReply = (request) =>
    request.contexts.map((context) => ({
      context,
      ok: false,
      rows: [],
      error: "Falha de rede ao conectar ao cluster. Confira endereço, DNS, VPN e proxy.",
      partial: false,
      denied: false,
      continuation: null,
    }));
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    const saved = backend.handle(command, args);
    if (saved) return saved;
    if (command === "list_connections") return [dev];
    if (command === "get_app_config")
      return {
        contextDeadlineSeconds: 30,
        supportedMin: 34,
        supportedMax: 37,
        maxPages: 20,
        pageSize: 500,
      };
    if (command === "get_cluster_version") throw new Error("down");
    if (command === "list_resources")
      return listReply((args as { request: ListResourcesRequest }).request);
    if (command === "cancel_queries") return;
    if (command === "diagnose_environment") return envReply();
    if (command === "diagnose_connection")
      return connectionReply((args as { connectionId: string }).connectionId);
    if (command.startsWith("session_state_")) return quietSession(command);
    throw Error(`Unexpected command ${command}`);
  });
}

it("opens from the sidebar as a closable tab and closes with the keyboard shortcut", async () => {
  installApp();
  render(<App />);
  await screen.findAllByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Diagnóstico" }));
  const tabButton = await screen.findByRole("tab", { name: "Diagnóstico" });
  expect(tabButton.getAttribute("aria-selected")).toBe("true");
  const panel = document.getElementById("diagnostics-tab-panel")!;
  expect(panel.hidden).toBe(false);
  await within(panel).findByText("Programa de credenciais");
  expect(calls("diagnose_environment")).toHaveLength(1);
  expect(calls("diagnose_connection")).toHaveLength(0);
  fireEvent.keyDown(window, { key: "w", code: "KeyW", altKey: true });
  await waitFor(() => expect(screen.queryByRole("tab", { name: "Diagnóstico" })).toBeNull());
  expect(document.getElementById("diagnostics-tab-panel")).toBeNull();
});

it("offers Diagnosticar on a context that failed, opens the tab and runs for that context", async () => {
  installApp();
  render(<App />);
  const notice = (await screen.findAllByRole("alert")).find((el) =>
    el.textContent?.includes("Falha em"),
  )!;
  expect(notice.textContent).toContain("Falha de rede ao conectar ao cluster.");
  fireEvent.click(within(notice).getByRole("button", { name: "Diagnosticar dev" }));
  await screen.findByRole("tab", { name: "Diagnóstico" });
  await screen.findByText("O caminho até a API do cluster está livre.");
  expect(calls("diagnose_connection")).toEqual([["diagnose_connection", { connectionId: "c1" }]]);
});

it("does not offer Diagnosticar for a list the cluster refused (HTTP 403): it is reachable", async () => {
  installApp();
  listReply = (request) =>
    request.contexts.map((context) => ({
      context,
      ok: false,
      rows: [],
      error: "Sem permissão para listar pods em dev",
      partial: false,
      denied: true,
      continuation: null,
    }));
  render(<App />);
  const notice = (await screen.findAllByRole("alert")).find((el) =>
    el.textContent?.includes("Sem permissão"),
  )!;
  expect(within(notice).queryByRole("button")).toBeNull();
});

it("speaks English in the app when the language is English", async () => {
  installApp("en");
  render(<App />);
  const notice = (await screen.findAllByRole("alert")).find((el) =>
    el.textContent?.includes("Failure in"),
  )!;
  fireEvent.click(within(notice).getByRole("button", { name: "Diagnose dev" }));
  await screen.findByRole("tab", { name: "Diagnostics" });
  await screen.findByText("The way to the cluster API is clear.");
});

it("keeps the tab reachable and focusable by keyboard only", async () => {
  installApp();
  render(<App />);
  await screen.findAllByRole("alert");
  const button = screen.getByRole("button", { name: "Diagnóstico" });
  button.focus();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  await screen.findByRole("tab", { name: "Diagnóstico" });
  const panel = document.getElementById("diagnostics-tab-panel")!;
  await within(panel).findByText("Programa de credenciais");
  const focusable = panel.querySelectorAll("button, select, input, a[href]");
  expect(focusable.length).toBeGreaterThanOrEqual(3);
  for (const element of focusable)
    expect((element as HTMLElement).tabIndex).toBeGreaterThanOrEqual(0);
});

// Development builds run every effect, its cleanup and the effect again. The first version dropped
// the answer of the run made in between (found by the end-to-end test against the dev server).
it("survives React's development double run: one request each, and the answer counts", async () => {
  render(
    <StrictMode>
      <I18nProvider language="pt-BR">
        <DiagnosticsTab
          connections={[dev, prod]}
          labels={labels}
          preferred={null}
          request={{ connectionId: "c2", seq: 1 }}
        />
      </I18nProvider>
    </StrictMode>,
  );
  await screen.findByText("O caminho até a API do cluster está livre.");
  await screen.findByText("Programa de credenciais");
  expect(calls("diagnose_environment")).toHaveLength(1);
  expect(calls("diagnose_connection")).toEqual([["diagnose_connection", { connectionId: "c2" }]]);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("announces only the verdicts, not the whole list of results", async () => {
  tab();
  await screen.findByText("Programa de credenciais");
  run();
  await screen.findByText("O caminho até a API do cluster está livre.");
  const live = [...document.querySelectorAll("[aria-live]")];
  expect(live).toHaveLength(2);
  expect(live.map((el) => el.tagName)).toEqual(["P", "P"]);
  for (const region of live) {
    expect(region.querySelector("ul, ol, li")).toBeNull();
    expect(region.textContent!.length).toBeLessThan(120);
  }
  expect(live[0].textContent).toContain("Há falhas; veja abaixo o que fazer.");
  expect(live[1].textContent).toContain("O caminho até a API do cluster está livre.");
});
