// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PortForwardsTab } from "../../src/components/PortForwardsTab";
import type {
  ForwardInfo,
  ForwardIssue,
  ProbeOutcome,
  ReconnectPlan,
  ResourceRef,
} from "../../src/types";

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
const lost = (changes: Partial<ForwardInfo> = {}) =>
  session({
    state: "target-lost",
    message: "O Pod foi recriado: o nome existe, mas é outro Pod (UID diferente).",
    failed: 1,
    ...changes,
  });

const plan = (changes: Partial<ReconnectPlan> = {}): ReconnectPlan => ({
  id: "pf-1",
  kind: "pod",
  pod: "web-1",
  podUid: "uid-new",
  previousPod: "web-1",
  previousPodUid: "uid-1",
  samePod: false,
  remotePort: 8080,
  servicePort: null,
  address: "127.0.0.1",
  previousLocalPort: 51313,
  previousPortFree: true,
  ...changes,
});

let rows: ForwardInfo[];
let planAnswer: ReconnectPlan | string;
let reconnectAnswer: ((request: Record<string, unknown>) => ForwardInfo | string) | null;
let probeAnswer: ProbeOutcome | string | null;
let closeAnswer: string | null;
let calls: Array<[string, Record<string, unknown> | undefined]>;

const countOf = (command: string) => calls.filter(([name]) => name === command).length;
const argsOf = (command: string) => calls.filter(([name]) => name === command).map(([, a]) => a);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  rows = [];
  planAnswer = plan();
  reconnectAnswer = null;
  probeAnswer = null;
  closeAnswer = null;
  calls = [];
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    calls.push([command, args]);
    if (command === "port_forward_list") return rows;
    if (command === "port_forward_close") {
      if (closeAnswer) throw closeAnswer;
      rows = rows.filter((row) => row.id !== (args as { id: string }).id);
      return;
    }
    if (command === "port_forward_reconnect_plan") {
      if (typeof planAnswer === "string") throw planAnswer;
      return planAnswer;
    }
    if (command === "port_forward_reconnect") {
      const request = (args as { request: Record<string, unknown> }).request;
      const answer = reconnectAnswer
        ? reconnectAnswer(request)
        : session({
            id: "pf-2",
            podUid: request.podUid as string,
            localPort: (request.localPort as number) || 40000,
          });
      if (typeof answer === "string") throw answer;
      rows = [...rows.filter((row) => row.id !== request.id), answer];
      return answer;
    }
    if (command === "port_forward_probe") {
      const id = (args as { id: string }).id;
      const answer = probeAnswer ?? {
        ok: true,
        message: "O túnel até o Pod web-1 abriu e a porta 8080 não foi recusada.",
        forward: {
          ...(rows.find((row) => row.id === id) ?? session({ id })),
          issue: null,
          message: null,
        },
      };
      if (typeof answer === "string") throw answer;
      return answer;
    }
    throw new Error("unexpected " + command);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function show(labels: Record<string, string> = { a: "prod-cluster" }) {
  return render(<PortForwardsTab labels={labels} />);
}

async function tick(milliseconds = 2000) {
  await act(async () => {
    vi.advanceTimersByTime(milliseconds);
  });
}

const list = () => screen.getByRole("list", { name: "Port-forwards abertos" });
const button = (name: string | RegExp) => screen.getByRole("button", { name });

it("lists every session of the window with its connection, state and counters, and polls only while shown", async () => {
  rows = [
    session({ active: 2, total: 5, failed: 1, bytesIn: 2048, bytesOut: 512 }),
    lost({ id: "pf-2", localPort: 51314, reference: service, kind: "service", servicePort: 80 }),
  ];
  const { unmount } = show();
  expect((await screen.findByRole("note")).textContent).toContain("Nada é reconectado sozinho");
  await screen.findByRole("list", { name: "Port-forwards abertos" });
  expect(screen.getByRole("status").textContent).toBe(
    "1 ativo(s) · 1 encerrado(s) ou com Pod perdido",
  );
  const items = within(list()).getAllByRole("listitem");
  expect(items).toHaveLength(2);
  expect(items[0].textContent).toContain("Ativo");
  expect(items[0].textContent).toContain("127.0.0.1:51313 → Pod team-a/web-1:8080 · prod-cluster");
  expect(items[0].textContent).toContain("2 ativa(s) · 5 no total · 1 com falha");
  expect(items[0].textContent).toContain("enviado 512 B · recebido 2.0 KiB");
  expect(items[1].textContent).toContain("Pod perdido");
  expect(items[1].textContent).toContain("Service team-a/web:80");

  // One read now, one more per interval, none after it is gone.
  expect(countOf("port_forward_list")).toBe(1);
  await tick();
  await tick();
  expect(countOf("port_forward_list")).toBe(3);
  unmount();
  await tick(10000);
  expect(countOf("port_forward_list")).toBe(3);
});

it("says so when there is nothing, and when the list cannot be read", async () => {
  show();
  expect(await screen.findByText("Nenhum port-forward aberto.")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Nenhum port-forward.");
  expect(screen.queryByRole("button", { name: /Remover da lista os/ })).toBeNull();
  invoke.mockImplementation(async () => {
    throw "A lista falhou.";
  });
  await tick();
  expect(
    (await screen.findByText(/Não foi possível atualizar a lista: A lista falhou\./)).closest(
      "[role=alert]",
    ),
  ).toBeTruthy();
});

const ISSUES: Array<[ForwardIssue, string]> = [
  ["denied", "`create` em `pods/portforward`"],
  ["unauthorized", "Renove a autenticação"],
  ["websocket", "Kubernetes 1.30"],
  ["refused", "já está escutando nessa porta"],
  ["limit", "Feche algumas conexões"],
  ["timeout", "não respondeu a tempo"],
  ["other", "tentar de novo"],
];

it.each(ISSUES)(
  "a live session with a %s problem shows it as a problem with the action that fits",
  async (issue, advice) => {
    rows = [session({ issue, message: "Falha no túnel.", failed: 1 })];
    show();
    const item = (await within(await screen.findByRole("list")).findAllByRole("listitem"))[0];
    expect(item.textContent).toContain("Ativo");
    expect(within(item).getByText(/Último erro: Falha no túnel\./)).toBeTruthy();
    expect(item.textContent).toContain(advice);
    expect(item.textContent).toContain("Testar acesso");
    // A problem is not success and the session is not presented as broken: it is live, with an error.
    expect(within(item).queryByRole("button", { name: /Reconectar/ })).toBeNull();
  },
);

it("a healthy live session shows no advice and no error", async () => {
  rows = [session()];
  show();
  const item = (await within(await screen.findByRole("list")).findAllByRole("listitem"))[0];
  expect(item.textContent).not.toContain("Último erro");
  expect(item.querySelector(".port-forward__recovery")).toBeNull();
});

it("a probe says what it found: good news as status, bad news as alert, and failures of the call itself", async () => {
  rows = [session({ issue: "refused", message: "O cluster recusou a porta 8080.", failed: 1 })];
  show();
  await screen.findByRole("list");
  fireEvent.click(button("Testar acesso 127.0.0.1:51313"));
  const good = await screen.findByText(/Teste de acesso: O túnel até o Pod web-1 abriu/);
  expect(good.getAttribute("role")).toBe("status");
  expect(argsOf("port_forward_probe")).toEqual([{ id: "pf-1" }]);

  probeAnswer = {
    ok: false,
    message: "Acesso negado pelo cluster (HTTP 403).",
    forward: session({
      issue: "denied",
      message: "Acesso negado pelo cluster (HTTP 403).",
      failed: 1,
    }),
  };
  fireEvent.click(button("Testar acesso 127.0.0.1:51313"));
  const bad = await screen.findByText(/Teste de acesso: Acesso negado/);
  expect(bad.getAttribute("role")).toBe("alert");

  probeAnswer = "Este port-forward não está ativo: reconecte-o em vez de testar.";
  fireEvent.click(button("Testar acesso 127.0.0.1:51313"));
  const failure = await screen.findByText(/não está ativo: reconecte-o/);
  expect(failure.closest("[role=alert]")).toBeTruthy();
});

it("a probe in flight cannot be sent twice", async () => {
  rows = [session()];
  let release: (value: ProbeOutcome) => void = () => {};
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    calls.push([command, args]);
    if (command === "port_forward_list") return rows;
    return new Promise<ProbeOutcome>((resolve) => {
      release = resolve;
    });
  });
  show();
  await screen.findByRole("list");
  const probe = button("Testar acesso 127.0.0.1:51313");
  fireEvent.click(probe);
  fireEvent.click(probe);
  expect(countOf("port_forward_probe")).toBe(1);
  expect(probe.textContent).toBe("Testando...");
  expect((probe as HTMLButtonElement).disabled).toBe(true);
  await act(async () => {
    release({ ok: true, message: "Abriu.", forward: { ...rows[0], issue: null, message: null } });
  });
  await waitFor(() =>
    expect((button("Testar acesso 127.0.0.1:51313") as HTMLButtonElement).disabled).toBe(false),
  );
});

it("an ended session offers to reconnect and says it will be asked, not done", async () => {
  rows = [lost()];
  show();
  const item = (await within(await screen.findByRole("list")).findAllByRole("listitem"))[0];
  expect(item.textContent).toContain("Pod perdido");
  expect(
    within(item)
      .getByText(/UID diferente/)
      .closest("[role=alert]"),
  ).toBeTruthy();
  expect(item.textContent).toContain("nada foi redirecionado");
  expect(within(item).queryByRole("button", { name: /Testar acesso/ })).toBeNull();
  // Nothing was read from the cluster nor reconnected by itself.
  await tick(6000);
  expect(countOf("port_forward_reconnect_plan")).toBe(0);
  expect(countOf("port_forward_reconnect")).toBe(0);
});

it("reconnecting reads the target, shows the other Pod and its UID, and needs the confirmation of that UID", async () => {
  rows = [lost()];
  show();
  await screen.findByRole("list");
  fireEvent.click(button("Reconectar 127.0.0.1:51313"));
  const box = await screen.findByRole("group", { name: "Reconectar 127.0.0.1:51313" });
  expect(argsOf("port_forward_reconnect_plan")).toEqual([{ id: "pf-1" }]);
  await within(box).findByText(/O tráfego iria para o Pod/);
  expect(box.textContent).toContain("uid-new");
  const other = within(box)
    .getByText(/outro Pod/)
    .closest("[role=alert]");
  expect(other?.textContent).toContain("antes era web-1 (UID uid-1)");
  // The previous port is offered because it is free.
  const port = within(box).getByRole("textbox", {
    name: "Porta local da reconexão",
  }) as HTMLInputElement;
  expect(port.value).toBe("51313");
  // Without the confirmation there is no way to reconnect.
  const confirm = within(box).getByRole("button", {
    name: "Confirmar e reconectar",
  }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.click(confirm);
  expect(countOf("port_forward_reconnect")).toBe(0);
  fireEvent.click(within(box).getByRole("checkbox"));
  expect(confirm.disabled).toBe(false);
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole("group")).toBeNull());
  // Exactly the UID that was shown and the port that was offered.
  expect(argsOf("port_forward_reconnect")).toEqual([
    { request: { id: "pf-1", podUid: "uid-new", localPort: 51313 } },
  ]);
  // The new session replaces the old one in the list, from zero.
  await waitFor(() => expect(within(list()).getAllByRole("listitem")).toHaveLength(1));
  const item = within(list()).getAllByRole("listitem")[0];
  expect(item.textContent).toContain("Ativo");
  expect(item.textContent).toContain("0 ativa(s) · 0 no total · 0 com falha");
  expect(screen.queryByText(/UID diferente/)).toBeNull();
});

it("the very same Pod is said to be the same, and a busy previous port has to be replaced by another", async () => {
  rows = [
    session({
      id: "pf-1",
      state: "stopped",
      message: "O port-forward foi encerrado porque a conexão mudou.",
    }),
  ];
  planAnswer = plan({ samePod: true, podUid: "uid-1", previousPortFree: false });
  show();
  await screen.findByRole("list");
  fireEvent.click(button("Reconectar 127.0.0.1:51313"));
  const box = await screen.findByRole("group");
  await within(box).findByText("É o mesmo Pod de antes (UID igual).");
  expect(within(box).queryByText(/outro Pod/)).toBeNull();
  const busy = within(box)
    .getByText(/não está livre agora/)
    .closest("[role=alert]");
  expect(busy?.textContent).toContain("127.0.0.1:51313");
  // The busy port is not pre-filled: the user picks, or leaves it empty for an automatic one.
  const port = within(box).getByRole("textbox", {
    name: "Porta local da reconexão",
  }) as HTMLInputElement;
  expect(port.value).toBe("");
  fireEvent.click(within(box).getByRole("checkbox"));
  fireEvent.change(port, { target: { value: "9000" } });
  fireEvent.click(within(box).getByRole("button", { name: "Confirmar e reconectar" }));
  await waitFor(() => expect(countOf("port_forward_reconnect")).toBe(1));
  expect(argsOf("port_forward_reconnect")[0]).toEqual({
    request: { id: "pf-1", podUid: "uid-1", localPort: 9000 },
  });
});

it("an automatic port is asked for with 0, and invalid ports never leave the screen", async () => {
  rows = [lost()];
  planAnswer = plan({ previousPortFree: false });
  show();
  await screen.findByRole("list");
  fireEvent.click(button("Reconectar 127.0.0.1:51313"));
  const box = await screen.findByRole("group");
  await within(box).findByText(/O tráfego iria/);
  fireEvent.click(within(box).getByRole("checkbox"));
  const port = within(box).getByRole("textbox", { name: "Porta local da reconexão" });
  const confirm = within(box).getByRole("button", {
    name: "Confirmar e reconectar",
  }) as HTMLButtonElement;
  for (const bad of ["0", "70000", "80a", "-1", "1e3", " 12 34"]) {
    fireEvent.change(port, { target: { value: bad } });
    expect(confirm.disabled).toBe(true);
    expect(within(box).getByText("Use portas numéricas de 1 a 65535.")).toBeTruthy();
  }
  fireEvent.change(port, { target: { value: "" } });
  expect(confirm.disabled).toBe(false);
  fireEvent.click(confirm);
  await waitFor(() => expect(countOf("port_forward_reconnect")).toBe(1));
  expect(argsOf("port_forward_reconnect")[0]).toEqual({
    request: { id: "pf-1", podUid: "uid-new", localPort: 0 },
  });
});

it("a target that cannot be reconnected says why and offers no confirmation", async () => {
  rows = [lost()];
  planAnswer = "O Pod não existe mais.";
  show();
  await screen.findByRole("list");
  fireEvent.click(button("Reconectar 127.0.0.1:51313"));
  const box = await screen.findByRole("group");
  expect(
    (await within(box).findByText("O Pod não existe mais.")).closest("[role=alert]"),
  ).toBeTruthy();
  expect(within(box).queryByRole("checkbox")).toBeNull();
  expect(
    (within(box).getByRole("button", { name: "Confirmar e reconectar" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);

  // Reading again after the Pod came back shows it, and the old error is gone.
  planAnswer = plan();
  fireEvent.click(within(box).getByRole("button", { name: "Ler o destino de novo" }));
  await within(box).findByText(/O tráfego iria para o Pod/);
  expect(within(box).queryByText("O Pod não existe mais.")).toBeNull();
  expect(countOf("port_forward_reconnect_plan")).toBe(2);
});

it("a refused reconnection is shown, drops the confirmation and can be retried with another port", async () => {
  rows = [lost()];
  reconnectAnswer = (request) =>
    request.localPort === 51313
      ? "A porta 127.0.0.1:51313 já está em uso por outro programa. Escolha outra porta ou deixe o DimKube escolher uma livre."
      : session({
          id: "pf-2",
          podUid: request.podUid as string,
          localPort: request.localPort as number,
        });
  show();
  await screen.findByRole("list");
  fireEvent.click(button("Reconectar 127.0.0.1:51313"));
  const box = await screen.findByRole("group");
  await within(box).findByText(/O tráfego iria/);
  fireEvent.click(within(box).getByRole("checkbox"));
  fireEvent.click(within(box).getByRole("button", { name: "Confirmar e reconectar" }));
  const refused = await within(box).findByText(/já está em uso por outro programa/);
  expect(refused.closest("[role=alert]")).toBeTruthy();
  // The old session is still listed as lost: a failed reconnection is not presented as success.
  expect(within(list()).getAllByRole("listitem")[0].textContent).toContain("Pod perdido");
  // What was confirmed has to be confirmed again.
  expect((within(box).getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
  expect(
    (within(box).getByRole("button", { name: "Confirmar e reconectar" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);

  fireEvent.change(within(box).getByRole("textbox", { name: "Porta local da reconexão" }), {
    target: { value: "51400" },
  });
  fireEvent.click(within(box).getByRole("checkbox"));
  fireEvent.click(within(box).getByRole("button", { name: "Confirmar e reconectar" }));
  await waitFor(() => expect(screen.queryByRole("group")).toBeNull());
  expect(within(list()).getAllByRole("listitem")[0].textContent).toContain("127.0.0.1:51400");
});

it("an answer that is not a fresh session on the confirmed Pod is refused, not shown as success", async () => {
  rows = [lost()];
  for (const wrong of [
    // The old session revived under its own id.
    session({ id: "pf-1", podUid: "uid-new" }),
    // Another Pod than the one confirmed.
    session({ id: "pf-2", podUid: "uid-other" }),
    // Numbers inherited from before.
    session({ id: "pf-2", podUid: "uid-new", total: 4 }),
  ]) {
    reconnectAnswer = () => wrong;
    const view = show();
    await screen.findByRole("list");
    fireEvent.click(button("Reconectar 127.0.0.1:51313"));
    const box = await screen.findByRole("group");
    await within(box).findByText(/O tráfego iria/);
    fireEvent.click(within(box).getByRole("checkbox"));
    fireEvent.click(within(box).getByRole("button", { name: "Confirmar e reconectar" }));
    const message = await within(box).findByText(/incompatível com o pedido/);
    expect(message.closest("[role=alert]")).toBeTruthy();
    view.unmount();
    rows = [lost()];
  }
});

it("cancelling closes the form without reconnecting anything", async () => {
  rows = [lost()];
  show();
  await screen.findByRole("list");
  const toggle = button("Reconectar 127.0.0.1:51313");
  fireEvent.click(toggle);
  const box = await screen.findByRole("group");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(within(box).getByRole("button", { name: "Cancelar" }));
  expect(screen.queryByRole("group")).toBeNull();
  expect(button("Reconectar 127.0.0.1:51313").getAttribute("aria-expanded")).toBe("false");
  // The same button opens and closes the form.
  fireEvent.click(button("Reconectar 127.0.0.1:51313"));
  await screen.findByRole("group");
  fireEvent.click(button("Reconectar 127.0.0.1:51313"));
  expect(screen.queryByRole("group")).toBeNull();
  expect(countOf("port_forward_reconnect")).toBe(0);
});

it("a reconnection cannot be sent twice while it is in flight", async () => {
  rows = [lost()];
  let release: (value: ForwardInfo) => void = () => {};
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    calls.push([command, args]);
    if (command === "port_forward_list") return rows;
    if (command === "port_forward_reconnect_plan") return plan();
    return new Promise<ForwardInfo>((resolve) => {
      release = resolve;
    });
  });
  show();
  await screen.findByRole("list");
  fireEvent.click(button("Reconectar 127.0.0.1:51313"));
  const box = await screen.findByRole("group");
  await within(box).findByText(/O tráfego iria/);
  fireEvent.click(within(box).getByRole("checkbox"));
  const confirm = within(box).getByRole("button", { name: "Confirmar e reconectar" });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(countOf("port_forward_reconnect")).toBe(1);
  expect(confirm.textContent).toBe("Reconectando...");
  await act(async () => {
    release(session({ id: "pf-2", podUid: "uid-new" }));
  });
});

it("ended sessions are removed one by one or all at once, and what is already gone is not an error", async () => {
  rows = [
    session({ id: "pf-1" }),
    lost({ id: "pf-2", localPort: 51314 }),
    session({ id: "pf-3", localPort: 51315, state: "stopped", message: "Encerrado." }),
  ];
  show();
  await screen.findByRole("list");
  fireEvent.click(button("Remover da lista os 2 encerrado(s)"));
  await waitFor(() => expect(rows.map((row) => row.id)).toEqual(["pf-1"]));
  expect(argsOf("port_forward_close")).toEqual([{ id: "pf-2" }, { id: "pf-3" }]);
  await waitFor(() => expect(within(list()).getAllByRole("listitem")).toHaveLength(1));
  expect(screen.queryByRole("button", { name: /Remover da lista os/ })).toBeNull();
  // The live one stays, and is closed with its own button.
  fireEvent.click(button("Encerrar port-forward 127.0.0.1:51313"));
  await screen.findByText("Nenhum port-forward aberto.");
});

it("removing all stops at a real failure and shows it, but skips what no longer exists", async () => {
  rows = [lost({ id: "pf-1" }), lost({ id: "pf-2", localPort: 51314 })];
  closeAnswer = "Port-forward desconhecido ou já encerrado.";
  show();
  await screen.findByRole("list");
  fireEvent.click(button("Remover da lista os 2 encerrado(s)"));
  await waitFor(() => expect(countOf("port_forward_close")).toBe(2));
  expect(screen.queryByText(/desconhecido/)).toBeNull();

  closeAnswer = "A janela não respondeu.";
  fireEvent.click(button("Remover da lista os 2 encerrado(s)"));
  expect((await screen.findByText("A janela não respondeu.")).closest("[role=alert]")).toBeTruthy();
  expect(countOf("port_forward_close")).toBe(3);

  closeAnswer = null;
  fireEvent.click(button("Remover da lista os 2 encerrado(s)"));
  await screen.findByText("Nenhum port-forward aberto.");
});

it("closing one shows a real failure and treats an already ended one as done", async () => {
  rows = [lost()];
  closeAnswer = "A janela não respondeu.";
  show();
  await screen.findByRole("list");
  fireEvent.click(button("Remover da lista 127.0.0.1:51313"));
  expect((await screen.findByText("A janela não respondeu.")).closest("[role=alert]")).toBeTruthy();
  closeAnswer = "Port-forward desconhecido ou já encerrado.";
  fireEvent.click(button("Remover da lista 127.0.0.1:51313"));
  await waitFor(() => expect(screen.queryByText("A janela não respondeu.")).toBeNull());
});
