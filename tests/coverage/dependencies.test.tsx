// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DependencyList } from "../../src/components/DependencyList";
import { WANTED_DEPENDENCIES } from "../../src/lib/dependencies";
import type { ConnectionInfo, DependencyInfo } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const list = (changes: Record<string, Partial<DependencyInfo>> = {}): DependencyInfo[] =>
  WANTED_DEPENDENCIES.map((item) => ({
    ...item,
    status: "missing" as const,
    path: null,
    ...changes[item.id],
  }));

const connection = (
  name: string,
  program: string,
): Pick<ConnectionInfo, "name" | "authentication"> => ({
  name,
  authentication: { method: "exec", program, issue: null },
});

let calls: string[];
let answers: Array<DependencyInfo[] | string | unknown>;

beforeEach(() => {
  invoke.mockReset();
  calls = [];
  answers = [list()];
  invoke.mockImplementation(async (command: string) => {
    calls.push(command);
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (typeof next === "string") throw next;
    return next;
  });
});
afterEach(cleanup);

const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
const show = async (connections: Array<Pick<ConnectionInfo, "name" | "authentication">> = []) => {
  const view = render(<DependencyList connections={connections} />);
  await flush();
  return view;
};
const row = (label: string) =>
  screen.getByRole("listitem", { name: new RegExp("^" + label + ":") });

it("looks at the machine once, on its own, and never starts or installs anything", async () => {
  await show();
  expect(calls).toEqual(["terminal_dependencies"]);
  const text = screen.getByRole("region", { name: "Programas externos" }).textContent!;
  expect(text).toContain("não os executa");
  expect(text).toContain("não instala nada");
  expect(text).toContain("reabra o DimKube");
  // No install, update or run button: only the check again.
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "Verificar de novo",
  ]);
});

it("lists the eight programs in order, each with its state as text and what it is for", async () => {
  answers = [
    list({
      kubectl: { status: "found", path: "C:\\Program Files\\Tools\\kubectl.exe" },
      helm: { status: "found", path: "C:\\Program Files\\Helm\\helm.exe" },
      az: { status: "script", path: "C:\\Azure CLI\\wbin\\az.cmd" },
    }),
  ];
  await show();
  const items = screen.getAllByRole("listitem");
  expect(items.map((item) => item.getAttribute("aria-label"))).toEqual([
    "kubectl: Encontrado",
    "Helm: Encontrado",
    "AWS CLI: Não encontrado",
    "Google Cloud CLI: Não encontrado",
    "Azure CLI: Só como script",
    "AWS IAM Authenticator: Não encontrado",
    "GKE auth plugin: Não encontrado",
    "kubelogin (Azure AD): Não encontrado",
  ]);
  expect(within(row("kubectl")).getByText("C:\\Program Files\\Tools\\kubectl.exe")).toBeTruthy();
  expect(row("kubectl").textContent).toContain("console kubectl e terminal em container");
  expect(row("Helm").textContent).toContain("terminal local");
  expect(row("Azure CLI").textContent).toContain("funciona no terminal local");
  expect(within(row("Azure CLI")).getByText("C:\\Azure CLI\\wbin\\az.cmd")).toBeTruthy();
  expect(row("kubelogin \\(Azure AD\\)").textContent).toContain(
    "plugin de credencial do kubeconfig",
  );
  // A missing program has no path to show.
  expect(row("AWS CLI").querySelector("code")).toBeNull();
});

it("a missing plugin that a loaded context needs is an error naming the context, and the summary says so", async () => {
  await show([connection("prod-eks", "aws"), connection("dev-gke", "gke-gcloud-auth-plugin")]);
  const aws = row("AWS CLI");
  expect(aws.className).toContain("dependencies__item--error");
  expect(aws.textContent).toContain("1 contexto carregado: eles não conseguem autenticar");
  expect(within(aws).getByText("prod-eks")).toBeTruthy();
  expect(within(row("GKE auth plugin")).getByText("dev-gke")).toBeTruthy();
  // Not used by anything loaded: only information.
  expect(row("Helm").className).toContain("dependencies__item--info");
  expect(row("Helm").textContent).toContain("Só faz falta se você usar o Helm no terminal local");
  const summary = screen
    .getByRole("region", { name: "Programas externos" })
    .querySelector(".dependencies__summary")!;
  expect(summary.textContent).toBe("2 programas que contextos carregados precisam estão faltando.");
  expect(summary.getAttribute("aria-live")).toBe("polite");
});

it("with everything in place the summary says nothing is missing, and a script launcher is only information", async () => {
  answers = [
    list(
      Object.fromEntries(
        WANTED_DEPENDENCIES.map((item) => [
          item.id,
          { status: "found" as const, path: "/usr/local/bin/" + item.id },
        ]),
      ),
    ),
  ];
  await show([connection("prod-eks", "aws")]);
  const region = screen.getByRole("region", { name: "Programas externos" });
  expect(region.querySelector(".dependencies__summary")!.textContent).toBe(
    "Nenhum programa necessário está faltando.",
  );
  expect(row("AWS CLI").textContent).toContain("plugin de credencial de 1 contexto carregado");
  expect(
    region.querySelectorAll(".dependencies__item--error, .dependencies__item--warn"),
  ).toHaveLength(0);
});

it("looks again on request and shows what changed, with the button off while it looks", async () => {
  let release: (value: DependencyInfo[]) => void = () => undefined;
  answers = [list()];
  await show();
  expect(row("Helm").textContent).toContain("Não encontrado");
  invoke.mockImplementation(async (command: string) => {
    calls.push(command);
    return new Promise<DependencyInfo[]>((resolve) => (release = resolve));
  });
  const again = screen.getByRole("button", { name: "Verificar de novo" }) as HTMLButtonElement;
  await act(async () => {
    fireEvent.click(again);
  });
  expect(again.disabled).toBe(true);
  await act(async () => release(list({ helm: { status: "found", path: "/usr/bin/helm" } })));
  await flush();
  expect(again.disabled).toBe(false);
  expect(row("Helm").textContent).toContain("Encontrado");
  expect(calls).toEqual(["terminal_dependencies", "terminal_dependencies"]);
});

it("a failed look is told with the reason from the app, or a fixed sentence, and the list is not kept", async () => {
  answers = ["O PATH não pôde ser lido."];
  await show();
  expect(screen.getByRole("alert").textContent).toBe("O PATH não pôde ser lido.");
  expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  // An answer that is not the fixed list is refused the same way, without echoing it.
  cleanup();
  answers = [[{ id: "rm -rf", label: "x", role: "helm", status: "found", path: "/x" }]];
  await show();
  expect(screen.getByRole("alert").textContent).toContain("Não foi possível procurar os programas");
  expect(screen.getByRole("alert").textContent).not.toContain("rm -rf");
  cleanup();
  answers = [""];
  await show();
  expect(screen.getByRole("alert").textContent).toContain(
    "Não foi possível procurar os programas externos",
  );
  // The next look clears the complaint.
  answers = [list()];
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Verificar de novo" }));
  });
  await flush();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getAllByRole("listitem")).toHaveLength(8);
});

it("an answer that arrives after the screen went away is ignored", async () => {
  let release: (value: DependencyInfo[]) => void = () => undefined;
  invoke.mockImplementation(
    async () => new Promise<DependencyInfo[]>((resolve) => (release = resolve)),
  );
  const view = render(<DependencyList />);
  view.unmount();
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await act(async () => release(list()));
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

it("works in a development build that mounts every component twice, and context names are text, not markup", async () => {
  render(
    <StrictMode>
      <DependencyList connections={[connection("<img src=x onerror=alert(1)>", "aws")]} />
    </StrictMode>,
  );
  await flush();
  expect(screen.getAllByRole("listitem")).toHaveLength(8);
  expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
  expect(document.querySelector("img")).toBeNull();
});
