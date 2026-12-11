// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import type { ResourceMetrics, ResourceRef } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const pod: ResourceRef = {
  connectionId: "local",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team",
  name: "web-1",
  uid: "pod-uid",
};
const node: ResourceRef = {
  ...pod,
  resource: "nodes",
  namespace: null,
  name: "node-1",
  uid: "node-uid",
};
const tab = (target: ResourceRef): DetailTab => ({
  id: "detail-1",
  key: "target",
  capturedAt: 0,
  row: {
    reference: target,
    context: "local",
    name: target.name,
    uid: target.uid,
    namespace: target.namespace,
    status: null,
    detail: null,
    ready: null,
    restarts: null,
    ageSeconds: 1,
  },
});
const none = { cpuNano: null, memoryBytes: null };
const q = (cpuNano: number | null, memoryBytes: number | null) => ({ cpuNano, memoryBytes });
const MI = 1024 * 1024;
const podMetrics = (changes: Partial<ResourceMetrics> = {}): ResourceMetrics => ({
  reference: pod,
  state: "available",
  message: null,
  collectedAt: "2026-10-26T12:00:00Z",
  windowSeconds: 15,
  containers: [
    {
      name: "app",
      kind: "container",
      reported: true,
      usage: q(20_000_000, 100 * MI),
      requests: q(100_000_000, 128 * MI),
      limits: q(500_000_000, 256 * MI),
    },
    {
      name: "sidecar",
      kind: "container",
      reported: true,
      usage: q(5_000_000, 30 * MI),
      requests: q(null, null),
      limits: q(null, null),
    },
    {
      name: "init-db",
      kind: "init",
      reported: false,
      usage: none,
      requests: q(1_000_000_000, null),
      limits: none,
    },
  ],
  usage: q(25_000_000, 130 * MI),
  usagePartial: false,
  requests: none,
  limits: none,
  allocatable: none,
  capacity: none,
  ...changes,
});
const missing = (message: string, state: ResourceMetrics["state"]): ResourceMetrics => ({
  ...podMetrics({
    state,
    message,
    collectedAt: null,
    windowSeconds: null,
    containers: [],
    usage: none,
  }),
});

let answer: (target: ResourceRef) => unknown;
beforeEach(() => {
  invoke.mockReset();
  answer = (target) => ({ ...podMetrics(), reference: target });
  invoke.mockImplementation(async (command: string, args?: { reference: ResourceRef }) => {
    if (command === "get_metrics") return answer(args!.reference);
    if (command === "cancel_queries") return;
    throw Error(`Unexpected command ${command}`);
  });
});
afterEach(cleanup);
const callsOf = (command: string) => invoke.mock.calls.filter(([name]) => name === command);
const load = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Carregar métricas" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Carregar métricas" })).toBeTruthy(),
  );
};
const open = (target: ResourceRef) =>
  render(<ResourceDetail tab={tab(target)} contextLabel="dev" onClose={() => {}} />);

it("reads the metrics only on the explicit action and shows every figure of a Pod with its dashes", async () => {
  open(pod);
  expect(screen.getByText(/nunca zero/)).toBeTruthy();
  expect(callsOf("get_metrics")).toHaveLength(0);
  await load();
  await screen.findByRole("status", { name: "Estado das métricas" });
  expect(callsOf("get_metrics")).toHaveLength(1);
  expect(callsOf("get_metrics")[0][1].reference).toEqual(pod);
  expect(screen.getByText(/Amostra de 2026-10-26T12:00:00Z · janela de 15 s/)).toBeTruthy();

  const cpu = within(screen.getByRole("table", { name: "CPU por container" }));
  const app = within(cpu.getByText(/^app \(container\)/).closest("tr")!);
  expect(app.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
    "app (container)",
    "20 m",
    "100 m",
    "500 m",
    "20 %",
    "4 %",
  ]);
  // The sidecar declares nothing: dashes, not zero, and no share.
  const sidecar = cpu.getByText(/^sidecar/).closest("tr")!;
  expect(
    within(sidecar)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["sidecar (container)", "5 m", "—", "—", "—", "—"]);
  // The init container has no sample and says so; its declaration is still shown.
  const init = cpu.getByText(/^init-db/).closest("tr")!;
  expect(
    within(init)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["init-db (init) · sem amostra", "—", "1 core", "—", "—", "—"]);
  // The totals of requests and limits do not exist because one container declares none.
  const total = cpu.getByText("Total dos containers").closest("tr")!;
  expect(
    within(total)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["Total dos containers", "25 m", "—", "—", "—", "—"]);
  const memory = within(screen.getByRole("table", { name: "Memória por container" }));
  expect(
    within(memory.getByText(/^app \(container\)/).closest("tr")!)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["app (container)", "100 Mi", "128 Mi", "256 Mi", "78 %", "39 %"]);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("a Pod where a container has no sample warns that the total covers only part of it", async () => {
  answer = (target) => ({ ...podMetrics({ usagePartial: true }), reference: target });
  open(pod);
  await load();
  await screen.findByText(/cobre só parte do Pod/);
  expect(screen.getAllByText("Total dos containers (parcial)")).toHaveLength(2);
});

it("a missing metrics API, a denial, a pending sample and an unavailable API are told apart and show no figures", async () => {
  const states: [ResourceMetrics, string, string][] = [
    [
      missing("A API de métricas (metrics.k8s.io) não existe neste cluster.", "api-missing"),
      "API de métricas ausente",
      "não existe neste cluster",
    ],
    [
      missing("Sem permissão para ler as métricas.", "denied"),
      "Sem permissão",
      "Sem permissão para",
    ],
    [
      missing("O cluster ainda não coletou métricas deste objeto.", "not-collected"),
      "Ainda não coletado",
      "ainda não coletou",
    ],
    [
      missing("A API de métricas não respondeu.", "unavailable"),
      "API de métricas indisponível",
      "não respondeu",
    ],
  ];
  for (const [value, title, text] of states) {
    answer = (target) => ({ ...value, reference: target });
    const view = open(pod);
    await load();
    const banner = await screen.findByRole("alert", { name: "Estado das métricas" });
    expect(banner.textContent).toContain(title);
    expect(banner.textContent).toContain(text);
    expect(banner.getAttribute("data-state")).toBe(value.state);
    // Nothing that looks like a figure: no tables, no "0 m", no "0 B".
    expect(screen.queryByRole("table", { name: "CPU por container" })).toBeNull();
    expect(screen.queryByRole("table", { name: "Memória por container" })).toBeNull();
    const panel = within(screen.getByRole("region", { name: "Métricas de CPU e memória" }));
    expect(panel.queryByText(/(^|\s)0 (m|B|%)/)).toBeNull();
    view.unmount();
  }
});

it("shows a Node with its usage next to allocatable and capacity", async () => {
  answer = (target) => ({
    ...podMetrics({
      reference: target,
      containers: [],
      usage: q(1_000_000_000, 8 * 1024 * MI),
      allocatable: q(4_000_000_000, 16 * 1024 * MI),
      capacity: q(4_000_000_000, 20 * 1024 * MI),
    }),
  });
  open(node);
  expect(screen.getByText(/Allocatable é o que o node oferece/)).toBeTruthy();
  await load();
  const table = within(await screen.findByRole("table", { name: "Métricas do node" }));
  expect(callsOf("get_metrics")[0][1].reference).toEqual(node);
  expect(table.getByText("CPU").closest("tr")!.textContent).toBe("CPU1 core4 cores4 cores25 %");
  expect(table.getByText("Memória").closest("tr")!.textContent).toBe("Memória8 Gi16 Gi20 Gi50 %");
});

it("is offered for Pods and Nodes only", () => {
  const view = open({ ...pod, group: "apps", resource: "deployments", name: "web" });
  expect(screen.queryByRole("button", { name: "Carregar métricas" })).toBeNull();
  view.unmount();
  open({ ...pod, resource: "secrets", name: "token" });
  expect(screen.queryByRole("button", { name: "Carregar métricas" })).toBeNull();
});

it("refused or incompatible answers are shown as a fixed failure, never as figures", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "get_metrics") throw "O recurso foi recriado ou a resposta não corresponde.";
    if (command === "cancel_queries") return;
    throw Error(`Unexpected command ${command}`);
  });
  const view = open(pod);
  await load();
  expect((await screen.findByRole("alert")).textContent).toBe(
    "O recurso foi recriado ou a resposta não corresponde.",
  );
  expect(screen.queryByRole("status", { name: "Estado das métricas" })).toBeNull();
  view.unmount();

  // An answer for another object, or one that contradicts the contract, is not displayed.
  invoke.mockImplementation(async (command: string, args?: { reference: ResourceRef }) => {
    if (command === "get_metrics")
      return { ...podMetrics(), reference: { ...args!.reference, uid: "other" } };
    if (command === "cancel_queries") return;
    throw Error(`Unexpected command ${command}`);
  });
  open(pod);
  await load();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Não foi possível carregar as métricas",
  );
  expect(screen.queryByRole("table", { name: "CPU por container" })).toBeNull();
});
