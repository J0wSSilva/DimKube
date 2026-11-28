// @vitest-environment jsdom
// The protection of a context, from the section to the hook to the whole screen. The
// backend is the one that blocks; these tests are about what the screen asks for and what it shows.
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import { ContextMenu } from "../../src/components/ContextMenu";
import { ProtectionBadge, ProtectionSection, clock } from "../../src/components/ProtectionSection";
import { I18nProvider } from "../../src/lib/i18n-context";
import { UNLOCK_MINUTES } from "../../src/lib/protection-contract";
import { NORMAL, useProtection, type ProtectionView } from "../../src/lib/use-protection";
import type { ConnectionInfo, ConnectionProtection, ListResourcesRequest } from "../../src/types";
import { fakePreferences } from "./preferences-fake";
import { quietSession } from "./session-fake";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const key = (source: string, name: string) => JSON.stringify([source, name]);
const connection = (id: string, name: string, source: string): ConnectionInfo => ({
  id,
  name,
  source,
  trusted: true,
  current: id === "a",
});
const A = connection("a", "dev", "one/config");
const B = connection("b", "prod", "two/config");
const contexts = [A, B];
const labels = { a: "Dev", b: "Prod" };

afterEach(() => {
  vi.useRealTimers();
});

// --- the section ---------------------------------------------------------------------------------

function section(
  protection: Record<string, ProtectionView>,
  extra: Partial<Parameters<typeof ProtectionSection>[0]> = {},
  language: "pt-BR" | "en" = "pt-BR",
) {
  const handlers = { onMode: vi.fn(), onUnlock: vi.fn(), onLock: vi.fn() };
  const view = render(
    <I18nProvider language={language}>
      <ProtectionSection
        contexts={contexts}
        labels={labels}
        protection={protection}
        error=""
        {...handlers}
        {...extra}
      />
    </I18nProvider>,
  );
  fireEvent.click(view.container.querySelector("summary")!);
  return { ...handlers, view };
}

it("lists every context with its mode, normal when it has none", () => {
  section({ b: { mode: "protected", remainingSeconds: null } });
  expect(screen.getByRole("combobox", { name: "Proteção de Dev" })).toHaveProperty(
    "value",
    "normal",
  );
  expect(screen.getByRole("combobox", { name: "Proteção de Prod" })).toHaveProperty(
    "value",
    "protected",
  );
  const options = within(screen.getByRole("combobox", { name: "Proteção de Dev" })).getAllByRole(
    "option",
  );
  expect(options.map((option) => option.textContent)).toEqual([
    "Normal",
    "Protegido",
    "Somente leitura",
  ]);
});

it("says what the protection is not, in the help text", () => {
  section({});
  const help = screen.getByText(/não substitui as permissões \(RBAC\)/);
  expect(help.textContent).toMatch(/kubectl fora do aplicativo/);
  expect(help.textContent).toMatch(/só até fechar o aplicativo/);
});

it("says what the guard does not reach, apart from the help, and that RBAC is the real control", () => {
  section({});
  const limits = screen.getByText(/O que a trava não alcança/);
  expect(limits.getAttribute("role")).toBe("note");
  for (const part of [
    /kubectl, um shell ou outro cliente fora do DimKube/,
    /shell local sem contexto/,
    /terminais e port-forwards que já estavam abertos/,
    /RBAC do cluster/,
  ]) {
    expect(limits.textContent).toMatch(part);
  }
});

it("asks for a mode, or for none when the context goes back to normal", () => {
  const { onMode } = section({ b: { mode: "protected", remainingSeconds: null } });
  fireEvent.change(screen.getByRole("combobox", { name: "Proteção de Dev" }), {
    target: { value: "readonly" },
  });
  expect(onMode).toHaveBeenLastCalledWith(A, "readonly");
  fireEvent.change(screen.getByRole("combobox", { name: "Proteção de Dev" }), {
    target: { value: "protected" },
  });
  expect(onMode).toHaveBeenLastCalledWith(A, "protected");
  fireEvent.change(screen.getByRole("combobox", { name: "Proteção de Prod" }), {
    target: { value: "normal" },
  });
  expect(onMode).toHaveBeenLastCalledWith(B, null);
});

it("offers only the listed periods and asks for the one chosen (15 minutes by default)", () => {
  const { onUnlock } = section({ b: { mode: "protected", remainingSeconds: null } });
  const periods = screen.getByRole("combobox", { name: "Prazo do desbloqueio de Prod" });
  expect(
    within(periods)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(UNLOCK_MINUTES.map((minutes) => `${minutes} min`));
  expect(periods).toHaveProperty("value", "15");
  fireEvent.click(screen.getByRole("button", { name: "Desbloquear Prod" }));
  expect(onUnlock).toHaveBeenLastCalledWith(B, 15);
  fireEvent.change(periods, { target: { value: "5" } });
  fireEvent.click(screen.getByRole("button", { name: "Desbloquear Prod" }));
  expect(onUnlock).toHaveBeenLastCalledWith(B, 5);
  fireEvent.change(periods, { target: { value: "60" } });
  fireEvent.click(screen.getByRole("button", { name: "Desbloquear Prod" }));
  expect(onUnlock).toHaveBeenLastCalledWith(B, 60);
  // Nothing to unlock on a context that is not protected.
  expect(screen.queryByRole("button", { name: "Desbloquear Dev" })).toBeNull();
});

it("shows the time left of an unlock and locks again on request", () => {
  const { onLock } = section({ b: { mode: "protected", remainingSeconds: 605 } });
  expect(screen.getByRole("status").textContent).toBe("Desbloqueado por mais 10:05");
  expect(screen.queryByRole("button", { name: "Desbloquear Prod" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Bloquear Prod de novo" }));
  expect(onLock).toHaveBeenCalledWith(B);
});

it("never offers an unlock for a read-only context and says nothing is sent", () => {
  section({ b: { mode: "readonly", remainingSeconds: null } });
  expect(screen.queryByRole("button", { name: /Desbloquear/ })).toBeNull();
  expect(screen.getByText("Nada que altere o cluster é enviado a ele.")).toBeTruthy();
});

it("shows an error as an alert and an empty list as a sentence", () => {
  section({}, { error: "Prazo de desbloqueio inválido." });
  expect(screen.getByRole("alert").textContent).toBe("Prazo de desbloqueio inválido.");
  section({}, { contexts: [] });
  expect(screen.getAllByText("Nenhum contexto carregado.").length).toBeGreaterThan(0);
});

it("speaks English", () => {
  section({ b: { mode: "protected", remainingSeconds: 61 } }, {}, "en");
  expect(screen.getByRole("combobox", { name: "Protection of Prod" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Unlocked for 1:01 more");
  expect(screen.getByRole("button", { name: "Lock Prod again" })).toBeTruthy();
  expect(
    within(screen.getByRole("combobox", { name: "Protection of Dev" }))
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Normal", "Protected", "Read-only"]);
});

it("formats the time as minutes and seconds, never negative", () => {
  expect(clock(0)).toBe("0:00");
  expect(clock(9)).toBe("0:09");
  expect(clock(60)).toBe("1:00");
  expect(clock(3600)).toBe("60:00");
  expect(clock(61.9)).toBe("1:01");
  expect(clock(-5)).toBe("0:00");
});

// --- the badge -----------------------------------------------------------------------------------

it("shows a badge with words for each state, and nothing for a normal context", () => {
  const badge = (view: ProtectionView | undefined) => {
    const { container, unmount } = render(
      <I18nProvider language="pt-BR">
        <ProtectionBadge view={view} />
      </I18nProvider>,
    );
    const text = container.textContent;
    const element = container.querySelector(".protection-badge");
    const data = element && {
      mode: element.getAttribute("data-mode"),
      unlocked: element.getAttribute("data-unlocked"),
    };
    unmount();
    return { text, data };
  };
  expect(badge(undefined)).toEqual({ text: "", data: null });
  expect(badge(NORMAL)).toEqual({ text: "", data: null });
  expect(badge({ mode: "protected", remainingSeconds: null })).toEqual({
    text: "Protegido",
    data: { mode: "protected", unlocked: "false" },
  });
  expect(badge({ mode: "protected", remainingSeconds: 30 })).toEqual({
    text: "Protegido, desbloqueado",
    data: { mode: "protected", unlocked: "true" },
  });
  expect(badge({ mode: "readonly", remainingSeconds: null })).toEqual({
    text: "Somente leitura",
    data: { mode: "readonly", unlocked: "false" },
  });
});

it("marks the context in the menu of contexts", () => {
  render(
    <I18nProvider language="pt-BR">
      <ContextMenu
        contexts={contexts}
        labels={labels}
        protection={{ b: { mode: "readonly", remainingSeconds: null } }}
        selected={[]}
        onChange={vi.fn()}
      />
    </I18nProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /Nenhum contexto/ }));
  const prod = screen.getByRole("button", { name: /Prod/ });
  expect(within(prod).getByText("Somente leitura")).toBeTruthy();
  expect(
    within(screen.getByRole("button", { name: /Dev/ })).queryByText("Somente leitura"),
  ).toBeNull();
});

// --- the hook ------------------------------------------------------------------------------------

const status = (
  connectionId: string,
  mode: ConnectionProtection["mode"],
  unlockedSeconds: number | null = null,
): ConnectionProtection => ({ connectionId, mode, unlockedSeconds });

it("reads the protection once and again when the key changes", async () => {
  invoke.mockReset();
  invoke.mockResolvedValue([status("b", "readonly")]);
  const { result, rerender } = renderHook(({ marks }) => useProtection(marks), {
    initialProps: { marks: "one" },
  });
  await waitFor(() =>
    expect(result.current.byId).toEqual({ b: { mode: "readonly", remainingSeconds: null } }),
  );
  expect(invoke).toHaveBeenCalledTimes(1);
  invoke.mockResolvedValue([]);
  rerender({ marks: "two" });
  await waitFor(() => expect(result.current.byId).toEqual({}));
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(result.current.error).toBeNull();
});

it("counts the unlock down on the screen and asks the backend once when it runs out", async () => {
  vi.useFakeTimers();
  invoke.mockReset();
  invoke.mockResolvedValue([status("b", "protected", 3)]);
  const { result } = renderHook(() => useProtection("k"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(result.current.byId.b).toEqual({ mode: "protected", remainingSeconds: 3 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(result.current.byId.b.remainingSeconds).toBe(2);
  invoke.mockResolvedValue([status("b", "protected")]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  // The screen reads locked at once, and the backend was asked to confirm.
  expect(result.current.byId.b).toEqual({ mode: "protected", remainingSeconds: null });
  const asked = invoke.mock.calls.filter(([command]) => command === "protection_status").length;
  expect(asked).toBe(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(invoke.mock.calls.filter(([command]) => command === "protection_status").length).toBe(2);
});

it("unlocks and locks through the backend and keeps the others as they were", async () => {
  invoke.mockReset();
  invoke.mockImplementation(
    async (command: string, args?: { connectionId: string; minutes?: number }) => {
      if (command === "protection_status") {
        return [status("a", "readonly"), status("b", "protected")];
      }
      if (command === "protection_unlock")
        return status(args!.connectionId, "protected", args!.minutes! * 60);
      if (command === "protection_lock") return status(args!.connectionId, "protected");
      throw Error(command);
    },
  );
  const { result } = renderHook(() => useProtection("k"));
  await waitFor(() => expect(Object.keys(result.current.byId)).toEqual(["a", "b"]));
  let ok = false;
  await act(async () => {
    ok = await result.current.unlock("b", 30);
  });
  expect(ok).toBe(true);
  expect(invoke).toHaveBeenCalledWith("protection_unlock", { connectionId: "b", minutes: 30 });
  expect(result.current.byId.b.remainingSeconds).toBe(1800);
  expect(result.current.byId.a).toEqual({ mode: "readonly", remainingSeconds: null });
  await act(async () => {
    ok = await result.current.lock("b");
  });
  expect(ok).toBe(true);
  expect(invoke).toHaveBeenCalledWith("protection_lock", { connectionId: "b" });
  expect(result.current.byId.b.remainingSeconds).toBeNull();
});

it("tells a failed change from a failed read, and shows the backend sentence when it sent one", async () => {
  invoke.mockReset();
  invoke.mockRejectedValue(Error("down"));
  const { result } = renderHook(() => useProtection("k"));
  await waitFor(() => expect(result.current.error).toEqual({ kind: "read", said: null }));
  invoke.mockRejectedValue("Só um contexto protegido pode ser desbloqueado.");
  let ok = true;
  await act(async () => {
    ok = await result.current.unlock("a", 5);
  });
  expect(ok).toBe(false);
  expect(result.current.error).toEqual({
    kind: "change",
    said: "Só um contexto protegido pode ser desbloqueado.",
  });
  invoke.mockRejectedValue(Error("down"));
  await act(async () => {
    ok = await result.current.lock("a");
  });
  expect(ok).toBe(false);
  expect(result.current.error).toEqual({ kind: "change", said: null });
  invoke.mockResolvedValue([]);
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.error).toBeNull();
});

it("ignores an answer that arrives after a newer one", async () => {
  invoke.mockReset();
  let first!: (value: ConnectionProtection[]) => void;
  invoke.mockImplementationOnce(() => new Promise((resolve) => (first = resolve)));
  const { result, rerender } = renderHook(({ marks }) => useProtection(marks), {
    initialProps: { marks: "one" },
  });
  invoke.mockResolvedValueOnce([status("b", "readonly")]);
  rerender({ marks: "two" });
  await waitFor(() => expect(result.current.byId.b?.mode).toBe("readonly"));
  await act(async () => {
    first([status("a", "protected")]);
  });
  expect(Object.keys(result.current.byId)).toEqual(["b"]);
});

// --- the whole screen ----------------------------------------------------------------------------

let backend: ReturnType<typeof fakePreferences>;
const row = {
  uid: "uid",
  name: "api",
  namespace: "team",
  status: "Running",
  detail: null,
  ready: "1/1",
  restarts: 0,
  ageSeconds: 10,
  reference: {
    connectionId: "a",
    group: "",
    version: "v1",
    resource: "pods",
    namespace: "team",
    name: "api",
    uid: "uid",
  },
};

beforeEach(() => {
  invoke.mockReset();
  backend = fakePreferences();
  invoke.mockImplementation(async (command: string, args?: { request?: ListResourcesRequest }) => {
    const saved = backend.handle(command, args);
    if (saved !== undefined) return saved;
    if (command === "list_connections") return contexts;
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
    if (command === "list_resources")
      return args!.request!.contexts.map((context) => ({
        context,
        ok: true,
        rows: args!.request!.kind === "pods" ? [row] : [],
        error: null,
        partial: false,
        denied: false,
        continuation: null,
      }));
    if (command === "cancel_queries") return;
    if (command === "ping") return "pong";
    if (command.startsWith("session_state_")) return quietSession(command);
    throw Error(`Unexpected command ${command}`);
  });
});

const calls = (command: string) =>
  invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);

async function openSection() {
  render(<App />);
  const summary = await screen.findByText("Proteção de contextos");
  fireEvent.click(summary);
  const details = summary.closest("details")!;
  // The connections arrive after the first paint: wait for the first row, not just the section.
  await within(details).findByRole("combobox", { name: "Proteção de dev" });
  return details;
}

it("saves the mode under the identity of the context and asks the backend for the result", async () => {
  const details = await openSection();
  const before = calls("protection_status").length;
  fireEvent.change(within(details).getByRole("combobox", { name: "Proteção de dev" }), {
    target: { value: "protected" },
  });
  await waitFor(() =>
    expect(calls("preferences_update")).toContainEqual({
      change: { kind: "connectionProtection", key: key("one/config", "dev"), mode: "protected" },
    }),
  );
  await waitFor(() => expect(calls("protection_status").length).toBeGreaterThan(before));
  expect(backend.state.preferences.protection).toEqual({ [key("one/config", "dev")]: "protected" });
});

it("takes the mark off with none, not with a word", async () => {
  backend.state.preferences.protection[key("one/config", "dev")] = "readonly";
  backend.guard.ids = { [key("one/config", "dev")]: "a" };
  const details = await openSection();
  await waitFor(() =>
    expect(within(details).getByRole("combobox", { name: "Proteção de dev" })).toHaveProperty(
      "value",
      "readonly",
    ),
  );
  fireEvent.change(within(details).getByRole("combobox", { name: "Proteção de dev" }), {
    target: { value: "normal" },
  });
  await waitFor(() =>
    expect(calls("preferences_update")).toContainEqual({
      change: { kind: "connectionProtection", key: key("one/config", "dev"), mode: null },
    }),
  );
  expect(backend.state.preferences.protection).toEqual({});
});

it("unlocks a protected context through the backend and counts the time on the screen", async () => {
  backend.state.preferences.protection[key("two/config", "prod")] = "protected";
  backend.guard.ids = { [key("two/config", "prod")]: "b" };
  const details = await openSection();
  const unlock = await within(details).findByRole("button", { name: "Desbloquear prod" });
  fireEvent.change(
    within(details).getByRole("combobox", { name: "Prazo do desbloqueio de prod" }),
    {
      target: { value: "30" },
    },
  );
  fireEvent.click(unlock);
  await waitFor(() =>
    expect(calls("protection_unlock")).toEqual([{ connectionId: "b", minutes: 30 }]),
  );
  const shown = await within(details).findByRole("status");
  expect(shown.textContent).toMatch(/^Desbloqueado por mais (29:5\d|30:00)$/);
  fireEvent.click(within(details).getByRole("button", { name: "Bloquear prod de novo" }));
  await waitFor(() => expect(calls("protection_lock")).toEqual([{ connectionId: "b" }]));
  await within(details).findByRole("button", { name: "Desbloquear prod" });
});

it("badges the contexts in the favourites and in the menu from what the backend reports", async () => {
  backend.state.preferences.connections[key("two/config", "prod")] = {
    color: null,
    favorite: true,
  };
  backend.state.preferences.protection[key("two/config", "prod")] = "readonly";
  backend.guard.ids = { [key("two/config", "prod")]: "b" };
  render(<App />);
  const favorites = await screen.findByRole("region", { name: "Conexões favoritas" });
  await within(favorites).findByText("Somente leitura");
});

it("shows the sentence of the backend when an unlock is refused", async () => {
  backend.state.preferences.protection[key("two/config", "prod")] = "protected";
  backend.guard.ids = { [key("two/config", "prod")]: "b" };
  const details = await openSection();
  const unlock = await within(details).findByRole("button", { name: "Desbloquear prod" });
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    if (command === "protection_unlock") throw "Prazo de desbloqueio inválido.";
    return original(command, args);
  });
  fireEvent.click(unlock);
  expect((await within(details).findByRole("alert")).textContent).toBe(
    "Prazo de desbloqueio inválido.",
  );
});

it("says the block may not be shown when the protection cannot be read", async () => {
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    if (command === "protection_status") throw Error("down");
    return original(command, args);
  });
  const details = await openSection();
  expect((await within(details).findByRole("alert")).textContent).toMatch(
    /Não foi possível ler a proteção dos contextos/,
  );
});

it("says the change did not happen when the mode cannot be saved", async () => {
  const details = await openSection();
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    if (command === "preferences_update") throw "O limite de 200 conexões protegidas foi atingido.";
    return original(command, args);
  });
  fireEvent.change(within(details).getByRole("combobox", { name: "Proteção de dev" }), {
    target: { value: "readonly" },
  });
  expect((await within(details).findByRole("alert")).textContent).toBe(
    "Não foi possível alterar a proteção. Nada mudou.",
  );
});
