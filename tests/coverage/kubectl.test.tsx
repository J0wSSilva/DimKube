// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KubectlPanel } from "../../src/components/KubectlPanel";
import type { ConnectionInfo, KubectlInfo, KubectlPreview } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const row = (id: string, changes: Partial<ConnectionInfo> = {}): ConnectionInfo => ({
  id,
  name: `ctx-${id}`,
  source: `${id}.yaml`,
  trusted: true,
  current: false,
  error: null,
  ...changes,
});
const connections = [
  row("a"),
  row("b"),
  row("untrusted", { trusted: false }),
  row("broken", { error: "Fonte indisponível." }),
];
const labels = { a: "Dev", b: "Prod" };

const info = (changes: Partial<KubectlInfo> = {}): KubectlInfo => ({
  path: "C:\\Program Files\\kubectl\\kubectl.exe",
  origin: "path",
  version: {
    gitVersion: "v1.37.1",
    major: "1",
    minor: "37",
    platform: "windows/amd64",
    tested: true,
  },
  ...changes,
});

let locate: (binaryPath: string | null) => unknown;
let show: (request: {
  connectionId: string;
  namespace: string;
  args: string[];
  binaryPath: string | null;
}) => unknown;
beforeEach(() => {
  invoke.mockReset();
  locate = () => info();
  show = (request) => {
    const preview: KubectlPreview = {
      path: "C:\\tools\\kubectl.exe",
      origin: request.binaryPath ? "configured" : "path",
      connectionId: request.connectionId,
      context: `ctx-${request.connectionId}`,
      namespace: request.namespace,
      argv: [
        "--kubeconfig=<kubeconfig da conexão>",
        `--context=ctx-${request.connectionId}`,
        `--namespace=${request.namespace}`,
        ...request.args,
      ],
      display: "kubectl ...",
    };
    return preview;
  };
  // A string stands for a rejection: the backend answers refusals with their message.
  const settle = (result: unknown) => {
    if (typeof result === "string") throw result;
    return result;
  };
  invoke.mockImplementation(async (command: string, args: never) => {
    if (command === "locate_kubectl")
      return settle(locate((args as { binaryPath: string | null }).binaryPath));
    if (command === "preview_kubectl") return settle(show(args));
    if (command === "kubectl_store")
      return { historyEnabled: false, history: [], favorites: [], warning: null };
    throw Error(`Unexpected command ${command}`);
  });
});
afterEach(cleanup);

const open = (props: Partial<Parameters<typeof KubectlPanel>[0]> = {}) =>
  render(
    <KubectlPanel
      connections={connections}
      labels={labels}
      preferred="b"
      defaultNamespace="team-a"
      {...props}
    />,
  );
const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("asks nothing until an action, then shows the binary, its origin and version", async () => {
  open();
  expect(screen.getByText(/é possível cancelar a execução/)).toBeTruthy();
  expect(calls("locate_kubectl")).toHaveLength(0);
  expect(calls("preview_kubectl")).toHaveLength(0);
  press("Localizar kubectl");
  const status = await screen.findByRole("status", { name: "Binário do kubectl" });
  expect(calls("locate_kubectl")[0][1]).toEqual({ binaryPath: null });
  expect(status.textContent).toContain("v1.37.1");
  expect(status.textContent).toContain("windows/amd64");
  expect(status.textContent).toContain("C:\\Program Files\\kubectl\\kubectl.exe");
  expect(status.textContent).toContain("PATH do sistema");
  expect(screen.queryByText(/fora da faixa declarada/)).toBeNull();
});

it("a configured path is sent trimmed, an untested version is flagged and a failure is shown as given", async () => {
  locate = (binaryPath) =>
    binaryPath
      ? info({
          origin: "configured",
          version: {
            gitVersion: "v1.20.1",
            major: "1",
            minor: "20",
            platform: "linux/amd64",
            tested: false,
          },
        })
      : "kubectl.exe não foi encontrado no PATH.";
  open();
  type(/Caminho do kubectl/, "  C:\\My Tools\\kubectl.exe ");
  press("Localizar kubectl");
  const status = await screen.findByRole("status", { name: "Binário do kubectl" });
  expect(calls("locate_kubectl")[0][1]).toEqual({ binaryPath: "C:\\My Tools\\kubectl.exe" });
  expect(status.textContent).toContain("caminho configurado");
  expect(screen.getByText(/fora da faixa declarada/).getAttribute("role")).toBe("alert");

  type(/Caminho do kubectl/, "   ");
  press("Localizar kubectl");
  await waitFor(() =>
    expect(screen.queryByRole("status", { name: "Binário do kubectl" })).toBeNull(),
  );
  expect((await screen.findByRole("alert")).textContent).toBe(
    "kubectl.exe não foi encontrado no PATH.",
  );
  expect(calls("locate_kubectl")[1][1]).toEqual({ binaryPath: null });
});

it("a binary answer that is not well-formed is not displayed", async () => {
  locate = () => ({ path: "x", origin: "path" });
  open();
  press("Localizar kubectl");
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Não foi possível consultar o kubectl.",
  );
  expect(screen.queryByRole("status", { name: "Binário do kubectl" })).toBeNull();
});

it("offers only trusted connections, starts from the preferred one and sends the chosen target", async () => {
  open();
  const select = screen.getByLabelText("Conexão") as HTMLSelectElement;
  expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
    "Dev · a.yaml",
    "Prod · b.yaml",
  ]);
  expect(select.value).toBe("b");
  expect((screen.getByLabelText("Namespace") as HTMLInputElement).value).toBe("team-a");
  expect(
    (screen.getByRole("button", { name: "Mostrar comando" }) as HTMLButtonElement).disabled,
  ).toBe(true);

  type(/Comando \(sem/, `get pods -l "tier in (a,b)" -o name`);
  press("Mostrar comando");
  const region = await screen.findByRole("region", { name: "Comando e destino" });
  expect(calls("preview_kubectl")[0][1]).toEqual({
    connectionId: "b",
    namespace: "team-a",
    args: ["get", "pods", "-l", "tier in (a,b)", "-o", "name"],
    binaryPath: null,
  });
  expect(within(region).getByText("ctx-b")).toBeTruthy();
  const items = within(within(region).getByRole("list", { name: "Argumentos" })).getAllByRole(
    "listitem",
  );
  expect(items.map((item) => item.textContent)).toEqual([
    "--kubeconfig=<kubeconfig da conexão>",
    "--context=ctx-b",
    "--namespace=team-a",
    "get",
    "pods",
    "-l",
    "tier in (a,b)",
    "-o",
    "name",
  ]);
  expect(within(region).getByLabelText("Linha de comando").textContent).toBe("kubectl ...");

  // Another connection and namespace are another session: it starts with an empty line (the
  // words typed above belong to the first destination) and the old preview is gone.
  fireEvent.change(select, { target: { value: "a" } });
  type("Namespace", "kube-system");
  expect((screen.getByLabelText(/Comando \(sem/) as HTMLInputElement).value).toBe("");
  expect(screen.queryByRole("region", { name: "Comando e destino" })).toBeNull();
  type(/Comando \(sem/, "get pods -l app=web");
  press("Mostrar comando");
  await waitFor(() => expect(calls("preview_kubectl")).toHaveLength(2));
  expect(calls("preview_kubectl")[1][1]).toMatchObject({
    connectionId: "a",
    namespace: "kube-system",
  });
  expect((await screen.findByRole("region", { name: "Comando e destino" })).textContent).toContain(
    "kube-system",
  );
  // Back to the first destination: its words are still there.
  fireEvent.change(select, { target: { value: "b" } });
  type("Namespace", "team-a");
  expect((screen.getByLabelText(/Comando \(sem/) as HTMLInputElement).value).toBe(
    `get pods -l "tier in (a,b)" -o name`,
  );
});

it("falls back to the first usable connection when the preferred one is not usable", () => {
  open({ preferred: "untrusted" });
  expect((screen.getByLabelText("Conexão") as HTMLSelectElement).value).toBe("a");
  cleanup();
  open({ preferred: null });
  expect((screen.getByLabelText("Conexão") as HTMLSelectElement).value).toBe("a");
});

it("without a trusted connection there is no form to run anything from", () => {
  open({ connections: [row("untrusted", { trusted: false }), row("broken", { error: "x" })] });
  expect(screen.getByRole("status").textContent).toContain("Nenhuma conexão confiada");
  expect(screen.queryByLabelText("Conexão")).toBeNull();
  expect(screen.queryByRole("button", { name: "Mostrar comando" })).toBeNull();
});

it("the backend's refusal is shown as given and no command is displayed", async () => {
  show = () => "A flag --context não é permitida: o destino é fixado pelo DimKube.";
  open();
  type(/Comando \(sem/, "get pods --context=prod");
  press("Mostrar comando");
  expect((await screen.findByRole("alert")).textContent).toBe(
    "A flag --context não é permitida: o destino é fixado pelo DimKube.",
  );
  expect(screen.queryByRole("region", { name: "Comando e destino" })).toBeNull();
  // The words that were typed reached the backend untouched: nothing was filtered by the form.
  expect(calls("preview_kubectl")[0][1].args).toEqual(["get", "pods", "--context=prod"]);
});

it("an unclosed quote is refused before asking the backend", async () => {
  open();
  type(/Comando \(sem/, 'get pods -l "tier');
  press("Mostrar comando");
  expect((await screen.findByRole("alert")).textContent).toBe("Aspas não fechadas no comando.");
  expect(calls("preview_kubectl")).toHaveLength(0);
});

it("pipes and redirections are reported as plain text, and an old preview does not outlive a refusal", async () => {
  open();
  type(/Comando \(sem/, "get pods | grep web");
  press("Mostrar comando");
  await screen.findByRole("region", { name: "Comando e destino" });
  expect(screen.getByText(/“\|” não é interpretado como shell/)).toBeTruthy();
  expect(calls("preview_kubectl")[0][1].args).toEqual(["get", "pods", "|", "grep", "web"]);

  show = () => "O verbo “delete” não está na lista de leitura do console.";
  type(/Comando \(sem/, "delete pods");
  press("Mostrar comando");
  await screen.findByText(/não está na lista de leitura/);
  expect(screen.queryByRole("region", { name: "Comando e destino" })).toBeNull();
  expect(screen.queryByText(/não é interpretado como shell/)).toBeNull();
});

it("a preview for another target or with changed words is not displayed", async () => {
  const base = show;
  type Request = Parameters<typeof show>[0];
  for (const wrong of [
    (request: Request) => ({
      ...(base(request) as KubectlPreview),
      namespace: "other",
    }),
    (request: Request) => {
      const preview = base(request) as KubectlPreview;
      return { ...preview, argv: [...preview.argv.slice(0, -1), "-ojson"] };
    },
  ]) {
    show = wrong as typeof show;
    const view = open();
    type(/Comando \(sem/, "get pods -oname");
    press("Mostrar comando");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Não foi possível montar o comando.",
    );
    expect(screen.queryByRole("region", { name: "Comando e destino" })).toBeNull();
    view.unmount();
    show = base;
  }
});
