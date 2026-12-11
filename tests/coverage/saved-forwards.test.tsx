// @vitest-environment jsdom
// A followed Service shows every move of Pod, a saved port-forward is a reference
// that never starts by itself and is started only after the user confirms the Pod and its UID, in
// the protection of its context.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ForwardList } from "../../src/components/ForwardList";
import { PortForwardPanel } from "../../src/components/PortForwardPanel";
import { PortForwardsTab } from "../../src/components/PortForwardsTab";
import { I18nProvider } from "../../src/lib/i18n-context";
import { catalogOf, type Language } from "../../src/lib/i18n";
import { SavedForwardsContext, type SavedForwardsApi } from "../../src/lib/saved-forwards-context";
import type { ProtectionView } from "../../src/lib/use-protection";
import { WriteGuardProvider } from "../../src/lib/write-guard-context";
import type {
  ConnectionInfo,
  ForwardInfo,
  ForwardPlan,
  NewSavedForward,
  ResourceRef,
  SavedForward,
  SavedPlan,
} from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const cat = (language: Language = "pt-BR") => catalogOf(language) as Record<string, string>;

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

const connection = (id: string, name: string, source = "~/.kube/config"): ConnectionInfo => ({
  id,
  name,
  source,
  trusted: true,
  current: false,
});
const PROD = connection("a", "prod");
const KEY = JSON.stringify([PROD.source, PROD.name]);

const saved = (changes: Partial<SavedForward> = {}): SavedForward => ({
  id: "sf-1",
  label: "Web da produção",
  context: KEY,
  namespace: "team-a",
  kind: "service",
  name: "web",
  remotePort: 80,
  localPort: 8080,
  address: "127.0.0.1",
  follow: true,
  ...changes,
});

const session = (changes: Partial<ForwardInfo> = {}): ForwardInfo => ({
  id: "pf-1",
  reference: service,
  kind: "service",
  pod: "web-b",
  podUid: "uid-b",
  remotePort: 8080,
  servicePort: 80,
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

const savedPlan = (changes: Partial<SavedPlan> = {}): SavedPlan => ({
  id: "sf-1",
  connectionId: "a",
  kind: "service",
  pod: "web-a",
  podUid: "uid-a",
  remotePort: 8080,
  servicePort: 80,
  address: "127.0.0.1",
  localPort: 8080,
  localPortFree: true,
  follow: true,
  ...changes,
});

let rows: ForwardInfo[];
let plans: Record<string, SavedPlan | string>;
let startAnswer: ((request: Record<string, unknown>) => ForwardInfo | string) | null;
let calls: Array<[string, Record<string, unknown> | undefined]>;
const names = () => calls.map(([command]) => command);

beforeEach(() => {
  rows = [];
  plans = { "sf-1": savedPlan() };
  startAnswer = null;
  calls = [];
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    calls.push([command, args]);
    if (command === "port_forward_list") return rows;
    if (command === "port_forward_saved_plan") {
      const answer = plans[(args as { id: string }).id];
      if (typeof answer === "string") throw answer;
      return answer;
    }
    if (command === "port_forward_saved_start") {
      const request = (args as { request: { id: string; podUid: string; localPort: number } })
        .request;
      const answer = startAnswer
        ? startAnswer(request)
        : session({
            id: "pf-7",
            podUid: request.podUid,
            pod: "web-a",
            follow: true,
            localPort: request.localPort || 51400,
          });
      if (typeof answer === "string") throw answer;
      rows = [...rows, answer];
      return answer;
    }
    if (command === "port_forward_plan") return podPlan;
    if (command === "port_forward_open") {
      const request = (args as { request: Record<string, unknown> }).request;
      const opened = session({
        reference: request.reference as ResourceRef,
        kind: (request.reference as ResourceRef).resource === "services" ? "service" : "pod",
        follow: request.follow as boolean,
        localPort: (request.localPort as number) || 51313,
      });
      rows = [...rows, opened];
      return opened;
    }
    throw new Error("unexpected " + command);
  });
});

afterEach(() => cleanup());

const podPlan: ForwardPlan = {
  kind: "service",
  ports: [{ name: "http", port: 80, protocol: "TCP", target: "8080", endpoints: 2 }],
  pod: "web-a",
  problem: null,
};

type Options = {
  saved?: SavedForward[];
  contexts?: ConnectionInfo[];
  save?: SavedForwardsApi["save"];
  remove?: SavedForwardsApi["remove"];
  protection?: Record<string, ProtectionView>;
  language?: Language;
};

function app(ui: ReactElement, options: Options = {}) {
  const contexts = options.contexts ?? [PROD];
  const api: SavedForwardsApi = {
    saved: options.saved ?? [],
    contexts,
    keyOf: (id) => {
      const row = contexts.find((candidate) => candidate.id === id);
      return row ? JSON.stringify([row.source, row.name]) : null;
    },
    save: options.save ?? (async () => null),
    remove: options.remove ?? (async () => null),
  };
  return (
    <I18nProvider language={options.language ?? "pt-BR"}>
      <WriteGuardProvider protection={options.protection ?? {}} labels={{ a: "Produção" }}>
        <SavedForwardsContext.Provider value={api}>{ui}</SavedForwardsContext.Provider>
      </WriteGuardProvider>
    </I18nProvider>
  );
}

const tab = (options: Options = {}) =>
  render(app(<PortForwardsTab labels={{ a: "Produção" }} />, options));

it("lists the saved forwards as references and starts none of them by itself", async () => {
  tab({ saved: [saved(), saved({ id: "sf-2", kind: "pod", name: "web-0", follow: false })] });
  const list = await screen.findByRole("list", { name: cat()["pf.savedList"] });
  const items = within(list).getAllByRole("listitem");
  expect(items).toHaveLength(2);
  expect(items[0].textContent).toContain("Web da produção");
  expect(items[0].textContent).toContain("Service team-a/web:80");
  expect(items[0].textContent).toContain("Produção");
  expect(items[0].textContent).toContain("127.0.0.1:8080");
  expect(items[0].textContent).toContain(cat()["pf.savedFollows"]);
  expect(items[1].textContent).toContain(cat()["pf.savedPinned"]);
  expect(screen.getByText("2 de 50 salvos")).toBeTruthy();
  // Showing them reads and starts nothing.
  await act(async () => {});
  expect(names().filter((name) => name.startsWith("port_forward_saved"))).toEqual([]);
  expect(names()).not.toContain("port_forward_open");
});

it("says there is none, in both languages", () => {
  const view = tab();
  expect(screen.getByText(cat()["pf.savedNone"])).toBeTruthy();
  view.unmount();
  render(app(<PortForwardsTab labels={{}} />, { language: "en" }));
  expect(screen.getByText(cat("en")["pf.savedNone"])).toBeTruthy();
});

it("starts one only after the Pod and its UID are shown and confirmed, with the confirmed UID", async () => {
  tab({ saved: [saved()] });
  fireEvent.click(await screen.findByRole("button", { name: /Iniciar o port-forward salvo/ }));
  const group = await screen.findByRole("group", { name: /Iniciar o port-forward salvo/ });
  await within(group).findByText("uid-a");
  expect(group.textContent).toContain("web-a");
  expect(group.textContent).toContain("porta 8080");
  expect(group.textContent).toContain(cat()["pf.follows"]);
  const start = within(group).getByRole("button", { name: cat()["pf.savedConfirmStart"] });
  // Nothing was started by showing it, and the start waits for the confirmation.
  expect((start as HTMLButtonElement).disabled).toBe(true);
  expect(names()).not.toContain("port_forward_saved_start");
  // The port saved is offered, because it is free.
  expect(
    (within(group).getByRole("textbox", { name: cat()["pf.savedStartPort"] }) as HTMLInputElement)
      .value,
  ).toBe("8080");
  fireEvent.click(within(group).getByRole("checkbox"));
  expect((start as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(start);
  await waitFor(() => expect(names()).toContain("port_forward_saved_start"));
  expect(calls.find(([command]) => command === "port_forward_saved_start")?.[1]).toEqual({
    request: { id: "sf-1", podUid: "uid-a", localPort: 8080 },
  });
  // The new session shows in the list, followed, and the review closes.
  const open = await screen.findByRole("list", { name: cat()["pf.listLabel"] });
  expect(open.textContent).toContain("Ativo");
  await waitFor(() =>
    expect(screen.queryByRole("group", { name: /Iniciar o port-forward/ })).toBeNull(),
  );
});

it("offers another port when the saved one is busy and asks for the confirmation again after a refusal", async () => {
  plans["sf-1"] = savedPlan({ localPortFree: false });
  startAnswer = () =>
    "O Pod que receberia o tráfego mudou desde que você revisou (confirmado uid-a, agora uid-z). Verifique o destino de novo antes de reconectar.";
  tab({ saved: [saved()] });
  fireEvent.click(await screen.findByRole("button", { name: /Iniciar o port-forward salvo/ }));
  const group = await screen.findByRole("group", { name: /Iniciar o port-forward salvo/ });
  await within(group).findByText("uid-a");
  expect(group.textContent).toContain("127.0.0.1:8080");
  expect(group.textContent).toContain("não está livre");
  const port = within(group).getByRole("textbox", { name: cat()["pf.savedStartPort"] });
  expect((port as HTMLInputElement).value).toBe("");
  fireEvent.click(within(group).getByRole("checkbox"));
  fireEvent.click(within(group).getByRole("button", { name: cat()["pf.savedConfirmStart"] }));
  await within(group).findByText(/mudou desde que você revisou/);
  // What was reviewed may no longer be true: the confirmation is asked again.
  expect((within(group).getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
  expect(
    (
      within(group).getByRole("button", {
        name: cat()["pf.savedConfirmStart"],
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(calls.find(([command]) => command === "port_forward_saved_start")?.[1]).toEqual({
    request: { id: "sf-1", podUid: "uid-a", localPort: 0 },
  });
  // A port that is not a port never leaves the screen.
  fireEvent.change(port, { target: { value: "70000" } });
  expect(within(group).getByText(cat()["pf.portsInvalid"])).toBeTruthy();
});

it("shows why a saved forward cannot be read and starts nothing", async () => {
  plans["sf-1"] = "O Service não tem endpoints prontos: nenhum Pod pronto o atende.";
  tab({ saved: [saved()] });
  fireEvent.click(await screen.findByRole("button", { name: /Iniciar o port-forward salvo/ }));
  const group = await screen.findByRole("group", { name: /Iniciar o port-forward salvo/ });
  await within(group).findByText(/não tem endpoints prontos/);
  expect(
    (
      within(group).getByRole("button", {
        name: cat()["pf.savedConfirmStart"],
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(names()).not.toContain("port_forward_saved_start");
  // It can be read again, or dropped.
  fireEvent.click(
    within(group).getByRole("button", {
      name: cat()["pf.savedConfirmStart"].length ? cat()["pf.readAgain"] : "",
    }),
  );
  await waitFor(() =>
    expect(names().filter((n) => n === "port_forward_saved_plan")).toHaveLength(2),
  );
  fireEvent.click(within(group).getByRole("button", { name: cat()["common.cancel"] }));
  expect(screen.queryByRole("group", { name: /Iniciar o port-forward/ })).toBeNull();
});

it("a saved forward of a protected context cannot be started and says why, in words", async () => {
  const locked: Record<string, ProtectionView> = {
    a: { mode: "protected", remainingSeconds: null },
  };
  const view = tab({ saved: [saved()], protection: locked });
  const start = await screen.findByRole("button", { name: /Iniciar o port-forward salvo/ });
  expect(start.getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText(/está protegido/)).toBeTruthy();
  fireEvent.click(start);
  expect(screen.queryByRole("group", { name: /Iniciar o port-forward/ })).toBeNull();
  expect(names().filter((name) => name.startsWith("port_forward_saved"))).toEqual([]);
  // Unlocked, the same button works.
  view.rerender(
    app(<PortForwardsTab labels={{ a: "Produção" }} />, {
      saved: [saved()],
      protection: { a: { mode: "protected", remainingSeconds: 300 } },
    }),
  );
  const open = screen.getByRole("button", { name: /Iniciar o port-forward salvo/ });
  expect(open.getAttribute("aria-disabled")).toBeNull();
  // Read-only never starts.
  view.rerender(
    app(<PortForwardsTab labels={{ a: "Produção" }} />, {
      saved: [saved()],
      protection: { a: { mode: "readonly", remainingSeconds: null } },
    }),
  );
  expect(
    screen
      .getByRole("button", { name: /Iniciar o port-forward salvo/ })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  expect(screen.getByText(/somente leitura/)).toBeTruthy();
});

it("a saved forward whose context is not loaded cannot start and says so; another context is never used", async () => {
  tab({ saved: [saved()], contexts: [connection("b", "prod", "~/outro/config")] });
  const start = await screen.findByRole("button", { name: /Iniciar o port-forward salvo/ });
  expect((start as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(cat()["pf.savedContextMissing"])).toBeTruthy();
  fireEvent.click(start);
  expect(names().filter((name) => name.startsWith("port_forward_saved"))).toEqual([]);
});

it("removes a saved forward and shows what the backend said when it cannot", async () => {
  const remove = vi.fn(async (id: string) =>
    id === "sf-2" ? "Port-forward salvo desconhecido ou já removido." : null,
  );
  tab({ saved: [saved(), saved({ id: "sf-2", label: "API", name: "api" })], remove });
  fireEvent.click(
    await screen.findByRole("button", { name: "Remover Web da produção dos salvos" }),
  );
  await waitFor(() => expect(remove).toHaveBeenCalledWith("sf-1"));
  fireEvent.click(screen.getByRole("button", { name: "Remover API dos salvos" }));
  await screen.findByText(/desconhecido ou já removido/);
});

it("saves the forward as typed: a reference, the context key, and the Service followed only when asked", async () => {
  const save = vi.fn(async (_forward: NewSavedForward) => null);
  render(app(<PortForwardPanel reference={service} contextLabel="Produção" />, { save }));
  await screen.findByRole("heading", { name: cat()["pf.title"] });
  fireEvent.change(screen.getByRole("textbox", { name: "Porta do Service" }), {
    target: { value: "80" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Porta local" }), {
    target: { value: "8080" },
  });
  fireEvent.click(screen.getByRole("button", { name: cat()["pf.save"] }));
  await screen.findByText(cat()["pf.saveDone"]);
  expect(save).toHaveBeenLastCalledWith({
    label: "web:80",
    context: KEY,
    namespace: "team-a",
    kind: "service",
    name: "web",
    remotePort: 80,
    localPort: 8080,
    address: "127.0.0.1",
    follow: false,
  });
  // Following is the user's choice, and so is the name.
  fireEvent.click(screen.getByRole("checkbox", { name: cat()["pf.followOption"] }));
  fireEvent.change(screen.getByRole("textbox", { name: cat()["pf.saveName"] }), {
    target: { value: "Minha web" },
  });
  fireEvent.click(screen.getByRole("button", { name: cat()["pf.save"] }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ label: "Minha web", follow: true }),
  );
  // Saving opens nothing.
  expect(names()).not.toContain("port_forward_open");
});

it("says what the backend said when the forward cannot be saved, and never saves bad ports", async () => {
  const save = vi.fn(async () => "Este port-forward já está salvo.");
  render(app(<PortForwardPanel reference={service} contextLabel="Produção" />, { save }));
  fireEvent.change(screen.getByRole("textbox", { name: "Porta do Service" }), {
    target: { value: "80" },
  });
  fireEvent.click(screen.getByRole("button", { name: cat()["pf.save"] }));
  await screen.findByText("Este port-forward já está salvo.");
  fireEvent.change(screen.getByRole("textbox", { name: "Porta do Service" }), {
    target: { value: "0" },
  });
  expect(
    (screen.getByRole("button", { name: cat()["pf.save"] }) as HTMLButtonElement).disabled,
  ).toBe(true);
  // No sentence from the backend: a fixed one.
  const silent = vi.fn(async () => "");
  render(app(<PortForwardPanel reference={pod} contextLabel="Produção" />, { save: silent }));
});

it("offers no saving when the context is not one the app has loaded", () => {
  render(app(<PortForwardPanel reference={service} contextLabel="Produção" />, { contexts: [] }));
  expect(screen.queryByRole("button", { name: cat()["pf.save"] })).toBeNull();
});

it("a Service can be followed and a Pod never can; the choice goes with the request", async () => {
  const view = render(app(<PortForwardPanel reference={pod} contextLabel="Produção" />));
  expect(screen.queryByRole("checkbox", { name: cat()["pf.followOption"] })).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "Porta no Pod" }), {
    target: { value: "8080" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Abrir port-forward/ }));
  await waitFor(() => expect(names()).toContain("port_forward_open"));
  expect(
    (
      calls.find(([command]) => command === "port_forward_open")?.[1] as {
        request: { follow: boolean };
      }
    ).request.follow,
  ).toBe(false);
  view.unmount();
  calls = [];
  render(app(<PortForwardPanel reference={service} contextLabel="Produção" />));
  const follow = screen.getByRole("checkbox", { name: cat()["pf.followOption"] });
  expect((follow as HTMLInputElement).checked).toBe(false);
  expect(screen.getByText(cat()["pf.followHelp"])).toBeTruthy();
  fireEvent.click(follow);
  fireEvent.change(screen.getByRole("textbox", { name: "Porta do Service" }), {
    target: { value: "80" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Abrir port-forward/ }));
  await waitFor(() => expect(names()).toContain("port_forward_open"));
  expect(calls.find(([command]) => command === "port_forward_open")?.[1]).toEqual({
    request: {
      reference: service,
      remotePort: 80,
      localPort: 0,
      address: "127.0.0.1",
      follow: true,
    },
  });
});

const move = (changes = {}) => ({
  at: 1_800_000_000,
  fromPod: "web-a",
  fromUid: "uid-a",
  toPod: "web-b",
  toUid: "uid-b",
  reason: "O Pod deixou de existir.",
  ...changes,
});

function list(forwards: ForwardInfo[], language: Language = "pt-BR") {
  return render(
    <I18nProvider language={language}>
      <ForwardList forwards={forwards} refresh={async () => {}} onOpened={() => {}} />
    </I18nProvider>,
  );
}

it("shows every move of a followed Service: from which Pod to which, when and why", () => {
  list([
    session({
      follow: true,
      switches: 2,
      podUid: "uid-c",
      pod: "web-c",
      history: [
        move(),
        move({
          at: 1_800_000_100,
          fromPod: "web-b",
          fromUid: "uid-b",
          toPod: "web-c",
          toUid: "uid-c",
          reason: "O Pod foi recriado com o mesmo nome (outro UID).",
        }),
      ],
    }),
  ]);
  const item = screen.getAllByRole("listitem")[0];
  expect(item.textContent).toContain("2 trocas de Pod");
  expect(item.textContent).toContain(cat()["pf.follows"]);
  const moves = within(screen.getByRole("list", { name: cat()["pf.switchesList"] })).getAllByRole(
    "listitem",
  );
  expect(moves).toHaveLength(2);
  expect(moves[0].textContent).toContain("de web-a (UID uid-a) para web-b (UID uid-b)");
  expect(moves[0].textContent).toContain("Motivo: O Pod deixou de existir.");
  expect(moves[1].textContent).toContain("web-c (UID uid-c)");
  expect(moves[1].textContent).toContain("recriado com o mesmo nome");
  // Older moves than the ones kept are said, not hidden.
  cleanup();
  list([session({ follow: true, switches: 14, history: [move()] })]);
  expect(screen.getByText("Mostrando as 1 mais recentes de 14.")).toBeTruthy();
});

it("says when a followed Service has not moved and that a pinned one never does", () => {
  list([session({ follow: true })]);
  expect(screen.getByText(cat()["pf.switchesNone"])).toBeTruthy();
  cleanup();
  list([session({ follow: false })]);
  expect(screen.getByText(cat()["pf.pinned"])).toBeTruthy();
  expect(screen.queryByRole("list", { name: cat()["pf.switchesList"] })).toBeNull();
  cleanup();
  // A Pod has nothing to move.
  list([
    session({ kind: "pod", reference: pod, servicePort: null, pod: "web-1", podUid: "uid-1" }),
  ]);
  expect(screen.queryByText(cat()["pf.pinned"])).toBeNull();
  expect(screen.queryByText(cat()["pf.switchesNone"])).toBeNull();
});

it("a session that looks for another Pod says so, cannot be tested and has no reconnect", () => {
  list([
    session({
      follow: true,
      state: "searching",
      message: "O Pod deixou de existir. Procurando outro Pod pronto deste Service.",
    }),
  ]);
  const item = screen.getByRole("listitem");
  expect(item.textContent).toContain(cat()["pf.stateSearching"]);
  expect(item.textContent).toContain("Procurando outro Pod pronto deste Service");
  expect(item.textContent).toContain(cat()["pf.recoverSearching"]);
  expect(
    (screen.getByRole("button", { name: /Testar acesso/ }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(screen.queryByRole("button", { name: /Reconectar/ })).toBeNull();
  // It can be closed, like any live session.
  expect(screen.getByRole("button", { name: /Encerrar port-forward/ })).toBeTruthy();
});

it("reads the moves in English", () => {
  list([session({ follow: true, switches: 1, history: [move()] })], "en");
  const item = screen.getAllByRole("listitem")[0];
  expect(item.textContent).toContain("1 Pod move");
  expect(item.textContent).toContain("from web-a (UID uid-a) to web-b (UID uid-b)");
  expect(item.textContent).toContain("Reason: The Pod no longer exists.");
});
