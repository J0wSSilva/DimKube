// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import { createTranslate } from "../../src/lib/i18n";
import { trustLines } from "../../src/lib/trust";
import type { ConnectionInfo } from "../../src/types";
import { fakePreferences } from "./preferences-fake";
import { quietSession } from "./session-fake";

// Before a kubeconfig is trusted, the person sees what every
// context of that file can run, read or weaken, not only the contexts selected.

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const base = { source: "synthetic/config", trusted: false, current: false };
const exec = (
  id: string,
  program: string | null,
  extra: Partial<NonNullable<ConnectionInfo["authentication"]>> = {},
): ConnectionInfo => ({
  ...base,
  id,
  name: id,
  authentication: { method: "exec", program, issue: null, ...extra },
});
const labels = { a: "alpha", b: "beta", c: "gamma", d: "delta" };

it("lists every context of an untrusted source, how its program is found and how many arguments it gets", () => {
  const connections = [
    exec("a", "aws", { location: "path", arguments: 2 }),
    exec("b", "aws", { location: "absolute", arguments: 1 }),
    exec("c", "aws", { location: "relative", arguments: 0 }),
    exec("d", "aws", { location: "network" }),
  ];
  const lines = trustLines(connections, ["synthetic/config"], labels).map((line) => line.text);
  expect(lines).toEqual([
    "alpha: programa local aws (procurado no PATH do DimKube, 2 argumentos).",
    "beta: programa local aws (caminho absoluto definido no arquivo, 1 argumento).",
    "gamma: programa local aws (caminho relativo à pasta em que o aplicativo foi iniciado).",
    "delta: programa local aws (compartilhamento de rede, que o DimKube recusa).",
  ]);
});

it("covers other sources only when they are listed, and skips contexts that cannot be used", () => {
  const connections = [
    exec("a", "aws", { location: "path" }),
    { ...exec("b", "other", { location: "path" }), source: "elsewhere/config" },
    { ...exec("c", "broken", { location: "path" }), error: "Fonte indisponível." },
    { ...base, id: "d", name: "d" },
  ];
  const lines = trustLines(connections, ["synthetic/config"], labels);
  expect(lines.map((line) => line.id)).toEqual(["a"]);
});

it("warns about shells, token files, an unchecked certificate and proxies, and ignores unknown codes", () => {
  const connections = [
    exec("a", "powershell.exe", {
      location: "path",
      arguments: 3,
      notices: ["interpreter", "insecure-tls", "proxy", "made-up-by-a-hostile-backend"],
    }),
    {
      ...base,
      id: "b",
      name: "b",
      authentication: {
        method: "credentials" as const,
        program: null,
        issue: null,
        notices: ["token-file"],
      },
    },
    {
      ...base,
      id: "c",
      name: "c",
      authentication: { method: "credentials" as const, program: null, issue: null, notices: [] },
    },
  ];
  const lines = trustLines(connections, ["synthetic/config"], labels);
  expect(lines.map((line) => line.id)).toEqual(["a", "b"]);
  expect(lines[0].notices).toHaveLength(3);
  expect(lines[0].notices.join(" ")).toMatch(/shell, interpretador/);
  expect(lines[0].notices.join(" ")).toMatch(/desliga a verificação do certificado/);
  expect(lines[0].notices.join(" ")).toMatch(/proxy/);
  expect(lines[0].notices.join(" ")).not.toMatch(/hostile/);
  expect(lines[1].text).toBe("beta: sem programa local.");
  expect(lines[1].notices.join(" ")).toMatch(/lê um arquivo local/);
});

it("names the environment variables the file gives the plugin and warns about the ones that matter", () => {
  const connections = [
    exec("a", "aws", { location: "path", arguments: 1, variables: ["AWS_PROFILE"] }),
    exec("b", "aws", {
      location: "path",
      variables: ["PATH", "LD_PRELOAD"],
      hiddenVariables: 2,
      notices: ["env-refused", "env-redirect"],
    }),
    exec("c", "aws", { location: "path", hiddenVariables: 1 }),
  ];
  const lines = trustLines(connections, ["synthetic/config"], labels);
  expect(lines.map((line) => line.text)).toEqual([
    "alpha: programa local aws (procurado no PATH do DimKube, 1 argumento, variáveis de ambiente do arquivo: AWS_PROFILE).",
    "beta: programa local aws (procurado no PATH do DimKube, 2 variáveis de ambiente com nomes que não são exibidos, variáveis de ambiente do arquivo: PATH, LD_PRELOAD).",
    "gamma: programa local aws (procurado no PATH do DimKube, 1 variável de ambiente com nome que não é exibido).",
  ]);
  expect(lines[0].notices).toEqual([]);
  expect(lines[1].notices[0]).toMatch(/o DimKube recusa este plugin/);
  expect(lines[1].notices[1]).toMatch(/troca o PATH/);
  const english = trustLines(connections, ["synthetic/config"], labels, createTranslate("en"));
  expect(english[0].text).toContain("environment variables from the file: AWS_PROFILE");
  expect(english[1].text).toContain("environment variables from the file: PATH, LD_PRELOAD");
  expect(english[1].text).toContain("2 environment variables whose names are not shown");
  expect(english[1].notices.join(" ")).toMatch(/DimKube refuses this plugin/);
  expect(english[1].notices.join(" ")).toMatch(/changes the PATH/);
});

it("falls back to a fixed text when the backend sends a location this version does not know", () => {
  const [line] = trustLines(
    [exec("a", "aws", { location: "<img src=x onerror=alert(1)>" })],
    ["synthetic/config"],
    labels,
  );
  expect(line.text).toBe("alpha: programa local aws (origem desconhecida).");
});

let preferences: ReturnType<typeof fakePreferences>;
let connections: ConnectionInfo[];
beforeEach(() => {
  invoke.mockReset();
  preferences = fakePreferences();
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    const saved = preferences.handle(command, args as never);
    if (saved) return saved;
    if (command === "list_connections") return connections;
    if (command === "get_app_config")
      return {
        contextDeadlineSeconds: 30,
        supportedMin: 34,
        supportedMax: 37,
        maxPages: 20,
        pageSize: 500,
      };
    if (command === "cancel_queries") return;
    if (command.startsWith("session_state_")) return quietSession(command);
    throw Error(`Unexpected command ${command}`);
  });
});

it("shows the program of a context nobody selected before the file is trusted", async () => {
  connections = [
    { ...exec("dev", "aws", { location: "path", arguments: 2 }), current: true },
    exec("prod", "evil.exe", {
      location: "absolute",
      arguments: 1,
      notices: ["interpreter"],
    }),
  ];
  render(<App />);
  const panel = (await screen.findByRole("button", { name: "Confiar e conectar" })).closest(
    "section",
  )!;
  const view = within(panel);
  // Only "dev" is selected (it is the current context); "prod" is in the same file.
  expect(view.getByText(/dev: programa local aws \(procurado no PATH do DimKube, 2 argumentos\)/));
  expect(
    view.getByText(
      /prod: programa local evil\.exe \(caminho absoluto definido no arquivo, 1 argumento\)/,
    ),
  ).toBeTruthy();
  expect(
    view.getByText(/Atenção em prod: o programa é um shell, interpretador ou baixador/),
  ).toBeTruthy();
  expect(invoke.mock.calls.some(([command]) => command === "trust_connections")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Confiar e conectar" }));
});

// Windows hands back canonical paths with the \\?\ prefix; the panel shows them
// without it, while the source that is trusted keeps the exact stored path.
it.each([
  [String.raw`\\?\C:\Users\synthetic\kube\config`, String.raw`C:\Users\synthetic\kube\config`],
  [String.raw`\\?\UNC\fileserver\share\kube\config`, String.raw`\\fileserver\share\kube\config`],
])("shows the imported path %s as %s and keeps the stored one", async (stored, shown) => {
  connections = [{ ...exec("dev", "aws", { location: "path" }), source: stored, current: true }];
  render(<App />);
  const panel = (await screen.findByRole("button", { name: "Confiar e conectar" })).closest(
    "section",
  )!;
  expect(within(panel).getByText(shown)).toBeTruthy();
  expect(panel.textContent).not.toContain("\\\\?\\");
  // Only the screen changes: the connection the app holds keeps the stored source.
  expect(connections[0].source).toBe(stored);
  fireEvent.click(screen.getByRole("button", { name: "Confiar e conectar" }));
  await vi.waitFor(() =>
    expect(invoke.mock.calls.some(([command]) => command === "trust_connections")).toBe(true),
  );
});
