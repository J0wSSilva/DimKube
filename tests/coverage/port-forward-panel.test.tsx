// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PortForwardPanel, localAddress } from "../../src/components/PortForwardPanel";
import type { ForwardInfo, ForwardPlan, ResourceRef } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const pod: ResourceRef = {
  connectionId: "a",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team-a",
  name: "web-1",
  uid: "uid-1",
};
const service: ResourceRef = { ...pod, resource: "services", name: "web", uid: "uid-2" };

const session = (changes: Partial<ForwardInfo> = {}): ForwardInfo => ({
  id: "pf-1",
  reference: pod,
  kind: "pod",
  pod: "web-1",
  podUid: "uid-1",
  remotePort: 8080,
  servicePort: null,
  address: "127.0.0.1",
  localPort: 51313,
  state: "listening",
  message: null,
  issue: null,
  active: 0,
  total: 0,
  failed: 0,
  bytesIn: 0,
  bytesOut: 0,
  follow: false,
  switches: 0,
  history: [],
  ...changes,
});
const serviceSession = (changes: Partial<ForwardInfo> = {}) =>
  session({
    reference: service,
    kind: "service",
    pod: "web-abc",
    servicePort: 80,
    remotePort: 8080,
    ...changes,
  });

const podPlan: ForwardPlan = {
  kind: "pod",
  ports: [
    { name: "http", port: 8080, protocol: "TCP", target: "app", endpoints: null },
    { name: null, port: 9090, protocol: "UDP", target: "app", endpoints: null },
  ],
  pod: "web-1",
  problem: null,
};

let rows: ForwardInfo[];
let plan: ForwardPlan | Error;
let openAnswer: ((request: Record<string, unknown>) => ForwardInfo | Error) | null;
let closeAnswer: Error | null;
let listFails: boolean;
let calls: Array<[string, Record<string, unknown> | undefined]>;

const names = () => calls.map(([command]) => command);
const countOf = (command: string) => names().filter((name) => name === command).length;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  rows = [];
  plan = podPlan;
  openAnswer = null;
  closeAnswer = null;
  listFails = false;
  calls = [];
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    calls.push([command, args]);
    if (command === "port_forward_list") {
      if (listFails) throw "A lista falhou.";
      return rows;
    }
    if (command === "port_forward_plan") {
      if (plan instanceof Error) throw plan.message;
      return plan;
    }
    if (command === "port_forward_open") {
      const request = (args as { request: Record<string, unknown> }).request;
      const answer = openAnswer
        ? openAnswer(request)
        : session({
            reference: request.reference as ResourceRef,
            remotePort: request.remotePort as number,
            localPort: (request.localPort as number) || 51313,
            address: request.address as ForwardInfo["address"],
          });
      if (answer instanceof Error) throw answer.message;
      rows = [...rows, answer];
      return answer;
    }
    if (command === "port_forward_close") {
      if (closeAnswer) throw closeAnswer.message;
      rows = rows.filter((row) => row.id !== (args as { id: string }).id);
      return;
    }
    throw new Error("unexpected " + command);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function show(reference: ResourceRef = pod) {
  return render(<PortForwardPanel reference={reference} contextLabel="prod" />);
}

async function tick(milliseconds = 2000) {
  await act(async () => {
    vi.advanceTimersByTime(milliseconds);
  });
}

const remoteBox = (label = "Porta no Pod") => screen.getByRole("textbox", { name: label });
const localBox = () => screen.getByRole("textbox", { name: "Porta local" });
const openButton = () => screen.getByRole("button", { name: /Abrir port-forward|Abrindo/ });

it("warns before anything is asked and reads nothing from the cluster until it is", async () => {
  show();
  const note = await screen.findByRole("note");
  expect(note.textContent).toContain("127.0.0.1");
  expect(note.textContent).toContain("as suas credenciais");
  expect(note.textContent).toContain("Nada no cluster é alterado");
  expect(note.textContent).toContain("UID");
  expect(note.textContent).toContain("primeira conexão");
  expect(await screen.findByText("Nenhum port-forward aberto.")).toBeTruthy();
  // Only the sessions of this window were read; no plan, no open.
  expect(names()).toEqual(["port_forward_list"]);
});

it("a Service is warned about as a Service and nothing else is rendered for other kinds", async () => {
  const { container, rerender } = show(service);
  expect((await screen.findByRole("note")).textContent).toContain("porta do Service");
  expect(screen.getByRole("textbox", { name: "Porta do Service" })).toBeTruthy();
  rerender(
    <PortForwardPanel
      reference={{ ...pod, group: "apps", resource: "deployments" }}
      contextLabel="prod"
    />,
  );
  expect(container.textContent).toBe("");
  rerender(<PortForwardPanel reference={{ ...pod, namespace: null }} contextLabel="prod" />);
  expect(container.textContent).toBe("");
});

it("shows the ports and the Pod of the target, and a port can be picked from them", async () => {
  show();
  await screen.findByText("Nenhum port-forward aberto.");
  fireEvent.click(screen.getByRole("button", { name: "Verificar portas e destino" }));
  const target = await screen.findByLabelText("Destino do port-forward");
  expect(within(target).getByRole("status").textContent).toContain("web-1");
  const ports = within(target).getByRole("list", { name: "Portas do destino" });
  expect(ports.textContent).toContain("8080 · http (container app)");
  expect(ports.textContent).toContain("9090 · UDP");
  // The first declared port is offered at once; another one is one click away.
  expect((remoteBox() as HTMLInputElement).value).toBe("8080");
  fireEvent.click(within(ports).getByRole("button", { name: "Usar 9090" }));
  expect((remoteBox() as HTMLInputElement).value).toBe("9090");
  expect(calls.filter(([command]) => command === "port_forward_plan")).toEqual([
    ["port_forward_plan", { reference: pod }],
  ]);
});

it("says what is wrong with a target and lets any port be typed when none is declared", async () => {
  plan = {
    kind: "pod",
    ports: [],
    pod: "web-1",
    problem: "O Pod não está em execução (fase Pending).",
  };
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Verificar portas e destino" }));
  expect((await screen.findByLabelText("Destino do port-forward")).textContent).toContain(
    "fase Pending",
  );
  expect(screen.getByText(/não declara portas; qualquer porta pode ser digitada/)).toBeTruthy();
  plan = new Error("Acesso negado pelo cluster (HTTP 403).");
  fireEvent.click(screen.getByRole("button", { name: "Verificar portas e destino" }));
  expect((await screen.findByText(/HTTP 403/)).closest("[role=alert]")).toBeTruthy();
  expect(screen.queryByLabelText("Destino do port-forward")).toBeNull();
});

it("opens the port-forward with exactly what was typed and lists it", async () => {
  show();
  await screen.findByText("Nenhum port-forward aberto.");
  fireEvent.change(remoteBox(), { target: { value: " 8080 " } });
  fireEvent.click(openButton());
  const list = await screen.findByRole("list", { name: "Port-forwards abertos" });
  expect(calls.find(([command]) => command === "port_forward_open")?.[1]).toEqual({
    request: {
      reference: pod,
      remotePort: 8080,
      localPort: 0,
      address: "127.0.0.1",
      follow: false,
    },
  });
  expect(list.textContent).toContain("Ativo");
  expect(list.textContent).toContain("127.0.0.1:51313");
  expect(list.textContent).toContain("Pod team-a/web-1:8080");
  expect(list.textContent).toContain("0 ativa(s) · 0 no total · 0 com falha");
  expect(screen.queryByText("Nenhum port-forward aberto.")).toBeNull();

  // A chosen local port and the IPv6 loopback go out as typed; the line shows the bracket form.
  fireEvent.change(localBox(), { target: { value: "9000" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Endereço local" }), {
    target: { value: "::1" },
  });
  fireEvent.click(openButton());
  await screen.findByText("[::1]:9000", { exact: false });
  const sent = calls.filter(([command]) => command === "port_forward_open").map(([, a]) => a);
  expect(sent[1]).toEqual({
    request: { reference: pod, remotePort: 8080, localPort: 9000, address: "::1", follow: false },
  });
});

it("only numeric ports from 1 to 65535 can be sent", async () => {
  show();
  await screen.findByText("Nenhum port-forward aberto.");
  const bad = ["", "0", "65536", "80a", "-1", "1e3", "8 0", "٨٠"];
  for (const value of bad) {
    fireEvent.change(remoteBox(), { target: { value } });
    expect((openButton() as HTMLButtonElement).disabled).toBe(true);
    // The form cannot be submitted around the disabled button either.
    fireEvent.submit(openButton().closest("form") as HTMLFormElement);
  }
  fireEvent.change(remoteBox(), { target: { value: "80" } });
  for (const value of ["0", "65536", "x", "1.5", "-5"]) {
    fireEvent.change(localBox(), { target: { value } });
    expect((openButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("1 a 65535");
    fireEvent.submit(openButton().closest("form") as HTMLFormElement);
  }
  expect(countOf("port_forward_open")).toBe(0);
  fireEvent.change(localBox(), { target: { value: "" } });
  expect((openButton() as HTMLButtonElement).disabled).toBe(false);
});

it("shows why a port could not be opened and keeps nothing it did not get", async () => {
  openAnswer = () =>
    new Error("A porta 127.0.0.1:8080 já está em uso por outro programa. Escolha outra porta.");
  show();
  await screen.findByText("Nenhum port-forward aberto.");
  fireEvent.change(remoteBox(), { target: { value: "8080" } });
  fireEvent.change(localBox(), { target: { value: "8080" } });
  fireEvent.click(openButton());
  const alert = await screen.findByText(/já está em uso por outro programa/);
  expect(alert.closest("[role=alert]")).toBeTruthy();
  expect(screen.getByText("Nenhum port-forward aberto.")).toBeTruthy();
  expect((openButton() as HTMLButtonElement).disabled).toBe(false);
  // The typed ports stay for another try.
  expect((localBox() as HTMLInputElement).value).toBe("8080");
});

it("an answer that is not what was asked is refused, not listed", async () => {
  openAnswer = (request) =>
    session({ remotePort: 9999, localPort: (request.localPort as number) || 51313 });
  show();
  await screen.findByText("Nenhum port-forward aberto.");
  fireEvent.change(remoteBox(), { target: { value: "8080" } });
  fireEvent.click(openButton());
  expect(await screen.findByText(/incompatível com o pedido/)).toBeTruthy();
});

it("a second submit while the first is in flight opens only one", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const implementation = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === "port_forward_open") await gate;
    return implementation(command, args);
  });
  show();
  await screen.findByText("Nenhum port-forward aberto.");
  fireEvent.change(remoteBox(), { target: { value: "8080" } });
  const form = openButton().closest("form") as HTMLFormElement;
  fireEvent.submit(form);
  fireEvent.submit(form);
  await screen.findByRole("button", { name: "Abrindo..." });
  expect((screen.getByRole("button", { name: "Abrindo..." }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  await act(async () => release());
  await screen.findByRole("list", { name: "Port-forwards abertos" });
  expect(countOf("port_forward_open")).toBe(1);
});

it("the list follows the real state: a Pod that was lost is shown as lost, with the reason", async () => {
  rows = [session({ active: 2, total: 5, failed: 1, bytesOut: 2048, bytesIn: 3 * 1024 * 1024 })];
  show();
  const list = await screen.findByRole("list", { name: "Port-forwards abertos" });
  expect(list.textContent).toContain("2 ativa(s) · 5 no total · 1 com falha");
  expect(list.textContent).toContain("enviado 2.0 KiB · recebido 3.0 MiB");
  expect(
    within(list).getByRole("button", { name: "Encerrar port-forward 127.0.0.1:51313" }),
  ).toBeTruthy();

  rows = [
    session({
      state: "target-lost",
      message: "O Pod foi recriado: o nome existe, mas é outro Pod (UID diferente).",
      failed: 2,
    }),
  ];
  await tick();
  const lost = await screen.findByText(/UID diferente/);
  expect(lost.closest("[role=alert]")).toBeTruthy();
  expect(screen.getByText("Pod perdido")).toBeTruthy();
  expect(screen.queryByText("Ativo")).toBeNull();
  // An ended session is removed from the list, never "closed" as if it were running.
  expect(screen.getByRole("button", { name: "Remover da lista 127.0.0.1:51313" }).textContent).toBe(
    "Remover da lista",
  );

  rows = [session({ state: "stopped", message: "A conexão mudou." })];
  await tick();
  expect(await screen.findByText("Encerrado")).toBeTruthy();

  // A listening session that had a failure keeps going and shows its last error as such.
  rows = [session({ message: "O cluster recusou ou interrompeu o encaminhamento da porta 8080." })];
  await tick();
  const status = await screen.findByText(/Último erro: O cluster recusou/);
  expect(status.closest("[role=status]")).toBeTruthy();
  expect(screen.getByText("Ativo")).toBeTruthy();
});

it("the sizes and the Service line are worded as they are", async () => {
  rows = [
    serviceSession({ bytesOut: 12, bytesIn: 5 * 1024 * 1024 * 1024 }),
    session({ id: "pf-2", localPort: 51314, address: "::1" }),
  ];
  show(service);
  const list = await screen.findByRole("list", { name: "Port-forwards abertos" });
  expect(list.textContent).toContain("Service team-a/web:80 → Pod web-abc:8080");
  expect(list.textContent).toContain("enviado 12 B · recebido 5.0 GiB");
  expect(list.textContent).toContain("[::1]:51314");
  expect(localAddress({ address: "127.0.0.1", localPort: 80 })).toBe("127.0.0.1:80");
  expect(localAddress({ address: "::1", localPort: 80 })).toBe("[::1]:80");
});

it("a Service shows the ready Pods behind each port and warns when there are none", async () => {
  plan = {
    kind: "service",
    ports: [
      { name: "http", port: 80, protocol: "TCP", target: "8080", endpoints: 2 },
      { name: "admin", port: 81, protocol: "TCP", target: "admin-port", endpoints: 0 },
    ],
    pod: "web-abc",
    problem: null,
  };
  openAnswer = () => serviceSession();
  show(service);
  fireEvent.click(await screen.findByRole("button", { name: "Verificar portas e destino" }));
  const ports = await screen.findByRole("list", { name: "Portas do destino" });
  expect(ports.textContent).toContain("80 · http → 8080 (2 Pod(s) prontos)");
  expect(ports.textContent).toContain("81 · admin → admin-port (0 Pod(s) prontos)");
  expect(screen.queryByText(/Nenhum Pod pronto atende/)).toBeNull();
  fireEvent.click(within(ports).getByRole("button", { name: "Usar 81" }));
  expect(screen.getByText(/Nenhum Pod pronto atende esta porta/)).toBeTruthy();
  fireEvent.click(within(ports).getByRole("button", { name: "Usar 80" }));
  expect(screen.queryByText(/Nenhum Pod pronto atende/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Abrir port-forward" }));
  expect(await screen.findByText(/Service team-a\/web:80 → Pod web-abc:8080/)).toBeTruthy();
});

it("closing asks the backend, then reads the list again", async () => {
  rows = [session(), session({ id: "pf-2", localPort: 51314 })];
  show();
  const first = await screen.findByRole("button", {
    name: "Encerrar port-forward 127.0.0.1:51313",
  });
  fireEvent.click(first);
  await vi.waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Encerrar port-forward 127.0.0.1:51313" }),
    ).toBeNull(),
  );
  expect(calls.find(([command]) => command === "port_forward_close")?.[1]).toEqual({ id: "pf-1" });
  expect(
    screen.getByRole("button", { name: "Encerrar port-forward 127.0.0.1:51314" }),
  ).toBeTruthy();
});

it("closing something already gone is not an error, and any other failure is shown", async () => {
  rows = [session()];
  show();
  const button = await screen.findByRole("button", { name: /Encerrar port-forward/ });
  closeAnswer = new Error("Port-forward desconhecido ou já encerrado.");
  fireEvent.click(button);
  await vi.waitFor(() => expect(countOf("port_forward_close")).toBe(1));
  expect(screen.queryByText(/desconhecido/)).toBeNull();
  closeAnswer = new Error("Falha inesperada ao encerrar.");
  rows = [session()];
  await tick();
  fireEvent.click(await screen.findByRole("button", { name: /Encerrar port-forward/ }));
  expect(await screen.findByText("Falha inesperada ao encerrar.")).toBeTruthy();
});

it("a failed refresh keeps what was shown and says so, and the next one recovers", async () => {
  rows = [session()];
  show();
  await screen.findByRole("list", { name: "Port-forwards abertos" });
  listFails = true;
  await tick();
  expect(
    await screen.findByText(/Não foi possível atualizar a lista: A lista falhou\./),
  ).toBeTruthy();
  expect(screen.getByRole("list", { name: "Port-forwards abertos" })).toBeTruthy();
  listFails = false;
  await tick();
  await vi.waitFor(() => expect(screen.queryByText(/Não foi possível atualizar/)).toBeNull());
});

it("an older answer never replaces a newer one", async () => {
  const resolvers: Array<(value: ForwardInfo[]) => void> = [];
  invoke.mockImplementation(async (command: string) => {
    calls.push([command, undefined]);
    if (command === "port_forward_list") {
      return new Promise<ForwardInfo[]>((resolve) => resolvers.push(resolve));
    }
    throw new Error("unexpected " + command);
  });
  show();
  await tick();
  await vi.waitFor(() => expect(resolvers.length).toBe(2));
  await act(async () => resolvers[1]([session({ id: "pf-9", localPort: 51999 })]));
  await act(async () => resolvers[0]([]));
  expect(screen.getByRole("list", { name: "Port-forwards abertos" }).textContent).toContain(
    "127.0.0.1:51999",
  );
});

it("polls on a timer, once per interval, and stops when the panel goes away", async () => {
  const { unmount } = render(
    <StrictMode>
      <PortForwardPanel reference={pod} contextLabel="prod" />
    </StrictMode>,
  );
  await screen.findByText("Nenhum port-forward aberto.");
  const initial = countOf("port_forward_list");
  await tick();
  await tick();
  expect(countOf("port_forward_list")).toBe(initial + 2);
  unmount();
  const afterUnmount = countOf("port_forward_list");
  await tick(10000);
  expect(countOf("port_forward_list")).toBe(afterUnmount);
});

it("an answer that arrives after the panel is gone changes nothing", async () => {
  let release: (value: ForwardInfo[]) => void = () => undefined;
  invoke.mockImplementation(async (command: string) => {
    calls.push([command, undefined]);
    return new Promise<ForwardInfo[]>((resolve) => (release = resolve));
  });
  const { unmount } = show();
  unmount();
  await act(async () => release([session()]));
  expect(document.body.textContent).toBe("");
});

it("another target starts from a clean plan", async () => {
  const { rerender } = show();
  fireEvent.click(await screen.findByRole("button", { name: "Verificar portas e destino" }));
  await screen.findByLabelText("Destino do port-forward");
  rerender(
    <PortForwardPanel reference={{ ...pod, name: "web-2", uid: "uid-3" }} contextLabel="prod" />,
  );
  expect(screen.queryByLabelText("Destino do port-forward")).toBeNull();
});

it("a plan that comes back after the target changed is dropped", async () => {
  let release: (value: ForwardPlan) => void = () => undefined;
  const implementation = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === "port_forward_plan") {
      return new Promise<ForwardPlan>((resolve) => (release = resolve));
    }
    return implementation(command, args);
  });
  const { rerender } = show();
  fireEvent.click(await screen.findByRole("button", { name: "Verificar portas e destino" }));
  expect(screen.getByRole("button", { name: "Verificando..." })).toBeTruthy();
  rerender(
    <PortForwardPanel reference={{ ...pod, name: "web-2", uid: "uid-3" }} contextLabel="prod" />,
  );
  await act(async () => release(podPlan));
  expect(screen.queryByLabelText("Destino do port-forward")).toBeNull();
  expect(
    (screen.getByRole("button", { name: "Verificar portas e destino" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
});

it("a malformed plan or list from the backend is an error, not data", async () => {
  plan = { kind: "pod", ports: [{ port: 0 }], pod: "x", problem: null } as unknown as ForwardPlan;
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Verificar portas e destino" }));
  expect(await screen.findByText(/inválida/)).toBeTruthy();
  rows = [session({ address: "0.0.0.0" as never })];
  await tick();
  expect(
    await screen.findByText(
      /Não foi possível atualizar a lista: Resposta de port-forward inválida/,
    ),
  ).toBeTruthy();
  expect(screen.queryByText("0.0.0.0:51313")).toBeNull();
});
