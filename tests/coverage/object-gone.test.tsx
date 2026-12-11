// @vitest-environment jsdom
// An object that is opened in a detail tab and then leaves the cluster (or whose
// name is taken by another UID) stays open with its last content and a notice in words, with the
// time it was noticed; every write control of the tab is off with the reason, and nothing is sent.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import { htmlLang, catalogOf, type Language } from "../../src/lib/i18n";
import { I18nProvider } from "../../src/lib/i18n-context";
import type { ProtectionView } from "../../src/lib/use-protection";
import { WriteGuardProvider } from "../../src/lib/write-guard-context";
import type { ResourceDetailSnapshot, ResourceRef, ResourceRow } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../../src/components/LiveTerminal", () => ({
  LiveTerminal: () => <div data-testid="live-terminal" />,
}));

const reference: ResourceRef = {
  connectionId: "a",
  group: "apps",
  version: "v1",
  resource: "deployments",
  namespace: "team",
  name: "web",
  uid: "dep-uid",
};
const rowOf = (status: string, uid = "dep-uid"): ResourceRow => ({
  reference: { ...reference, uid },
  uid,
  name: "web",
  namespace: "team",
  status,
  detail: "Réplicas: 2",
  ready: null,
  restarts: null,
  ageSeconds: 5,
});
const tab: DetailTab = {
  id: "detail-7",
  key: "k",
  capturedAt: 0,
  row: { ...rowOf("Disponível"), context: "a" },
};
const YAML = "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n  uid: dep-uid\n";
const snapshotOf = (target = reference, yaml = YAML): ResourceDetailSnapshot => ({
  reference: target,
  kind: target.resource === "secrets" ? "Secret" : "Deployment",
  yaml,
  metadata: { name: target.name, uid: target.uid, namespace: target.namespace, labels: {} },
  conditions: [],
  events: [],
  eventsError: null,
  eventsPartial: false,
});
const poll = (seq: number, data: unknown) => ({
  seq,
  phase: "live",
  attempt: 0,
  message: null,
  phaseSince: 1,
  lastSync: 1,
  data,
  closed: false,
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
};

/** The words the backend sends (the fixed sentences the screen recognises by their catalog entry). */
const NOT_FOUND = "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).";
const REPLACED =
  "O recurso foi recriado ou a resposta não corresponde ao destino desta aba. Abra o recurso novamente pela listagem.";
const DENIED = "Acesso negado pelo cluster (HTTP 403).";

const WRITES = [
  "apply_edit",
  "apply_patch",
  "create_resource",
  "delete_resource",
  "delete_batch_start",
  "scale_workload",
  "restart_workload",
  "create_job_from_cronjob",
  "rollback_deployment",
  "terminal_open_container",
  "terminal_open_workload",
  "terminal_open_scoped",
  "port_forward_open",
  "port_forward_reconnect",
  "port_forward_probe",
];
const written = () => invoke.mock.calls.filter(([name]) => WRITES.includes(name as string));

/** The stream of the tab: a test pushes what the cluster said, one answer per poll. */
function stream() {
  const pending: ReturnType<typeof deferred<unknown>>[] = [];
  let seq = 0;
  return {
    pending,
    next: async (data: unknown) => {
      await waitFor(() => expect(pending.length).toBeGreaterThan(seq));
      const answer = pending[seq];
      seq += 1;
      await act(async () => answer.resolve(poll(seq, data)));
    },
    handler: async () => {
      const next = deferred<unknown>();
      pending.push(next);
      return next.promise;
    },
  };
}

let detail: (() => unknown) | undefined;
let live: ReturnType<typeof stream>;
beforeEach(() => {
  invoke.mockReset();
  live = stream();
  detail = () => snapshotOf();
  invoke.mockImplementation(async (command: string) => {
    if (command === "watch_start") return { id: "watch-1", shared: false, consumers: 1 };
    if (command === "watch_poll") return live.handler();
    if (command === "get_resource_detail") {
      const value = detail!();
      if (typeof value === "string") throw value;
      return value;
    }
    if (command === "port_forward_list") return [];
    if (command === "review_edit")
      return {
        valid: true,
        changed: true,
        issues: [],
        changes: [
          {
            path: "spec.replicas",
            op: "added",
            before: null,
            after: "5",
            masked: false,
            ignored: false,
          },
        ],
        changesTruncated: false,
        sensitive: false,
      };
    return undefined;
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T10:00:00"));
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const clock = (iso: string, language: Language = "pt-BR") =>
  new Date(iso).toLocaleTimeString(htmlLang(language));
const text = (language: Language = "pt-BR") => catalogOf(language) as Record<string, string>;

function open(
  options: {
    watch?: boolean;
    language?: Language;
    protection?: Record<string, ProtectionView>;
    target?: ResourceRef;
    onClose?: () => void;
  } = {},
) {
  const { watch = true, language = "pt-BR", protection = {}, target = reference } = options;
  const row = { ...tab.row, reference: target };
  return render(
    <I18nProvider language={language}>
      <WriteGuardProvider protection={protection} labels={{ a: "Produção" }}>
        <ResourceDetail
          tab={{ ...tab, row }}
          contextLabel="dev"
          onClose={options.onClose ?? (() => {})}
          watchEnabled={watch}
        />
      </WriteGuardProvider>
    </I18nProvider>,
  );
}
const loadDetails = async () => {
  fireEvent.click(screen.getByRole("button", { name: /Carregar detalhes|Load details/ }));
  await screen.findByRole("heading", { name: "YAML", hidden: true });
};
const advance = (iso: string) => vi.setSystemTime(new Date(iso));
const notice = () => document.querySelector("[data-object-gone]") as HTMLElement | null;

/** A write control: off for people and for software, still reachable by keyboard, never disabled. */
function expectOff(control: HTMLElement) {
  expect(control.getAttribute("aria-disabled")).toBe("true");
  expect(control.hasAttribute("disabled")).toBe(false);
  const described = (control.getAttribute("aria-describedby") ?? "").split(" ")[0];
  const reason = document.getElementById(described);
  expect(reason?.getAttribute("role")).toBe("note");
  return reason!.textContent!;
}
const writeButtons = () => [
  screen.getByRole("button", { name: "Editar YAML", hidden: true }),
  screen.getByRole("button", { name: "Patch parcial", hidden: true }),
  screen.getByRole("button", { name: "Excluir…", hidden: true }),
];

it("a removal seen by the stream keeps the tab open with its last content, says when, and turns every write off", async () => {
  const closed = vi.fn();
  open({ onClose: closed });
  await live.next({ kind: "snapshot", rows: [rowOf("Progredindo")] });
  await screen.findByText("Progredindo");
  await loadDetails();
  expect(notice()).toBeNull();
  for (const control of writeButtons()) expect(control.hasAttribute("aria-disabled")).toBe(false);

  advance("2026-11-15T10:03:21");
  await live.next({ kind: "delta", upserts: [], removed: ["dep-uid"] });
  const alert = await screen.findByRole("alert");
  expect(alert).toBe(notice());
  expect(alert.getAttribute("data-object-gone")).toBe("removed");
  expect(alert.textContent).toContain("Este objeto foi removido do cluster (UID dep-uid)");
  expect(alert.textContent).toContain(`notada às ${clock("2026-11-15T10:03:21")}`);
  expect(alert.textContent).toContain("ações de escrita estão desligadas");
  // Nothing is erased and nothing closes by itself.
  expect(screen.getByText("Progredindo")).toBeTruthy();
  expect(screen.getByLabelText("YAML do recurso", { selector: "pre" }).textContent).toBe(YAML);
  expect(closed).not.toHaveBeenCalled();
  expect(screen.getByRole("tabpanel")).toBeTruthy();
  // Every write control says why, in words, in a visible note.
  for (const control of writeButtons()) {
    expect(expectOff(control)).toBe(text()["guard.removed"].replace("{name}", "web"));
  }
  expect(document.querySelectorAll("[data-write-blocked='removed']").length).toBeGreaterThan(2);
  // Doing something with them sends nothing.
  for (const control of writeButtons()) {
    fireEvent.click(control);
    fireEvent.keyDown(control, { key: "Enter" });
  }
  expect(screen.queryByRole("group", { name: "Confirmar exclusão", hidden: true })).toBeNull();
  expect(screen.queryByLabelText("YAML", { selector: "textarea" })).toBeNull();
  expect(written()).toEqual([]);
  expect(closed).not.toHaveBeenCalled();
});

it("a later update of the same stream never moves the time or the content", async () => {
  open();
  await live.next({ kind: "snapshot", rows: [rowOf("Progredindo")] });
  await screen.findByText("Progredindo");
  advance("2026-11-15T10:03:21");
  await live.next({ kind: "delta", upserts: [], removed: ["dep-uid"] });
  await screen.findByRole("alert");
  advance("2026-11-15T10:09:00");
  await live.next({ kind: "delta", upserts: [], removed: ["dep-uid"] });
  await live.next({ kind: "snapshot", rows: [] });
  expect(notice()!.textContent).toContain(clock("2026-11-15T10:03:21"));
  expect(notice()!.textContent).not.toContain(clock("2026-11-15T10:09:00"));
  expect(screen.getByText("Progredindo")).toBeTruthy();
});

it("the same name under a new UID after the removal is said to be another object and nothing is applied to it", async () => {
  open();
  await live.next({ kind: "snapshot", rows: [rowOf("Progredindo")] });
  await screen.findByText("Progredindo");
  await loadDetails();
  advance("2026-11-15T10:03:21");
  await live.next({ kind: "delta", upserts: [], removed: ["dep-uid"] });
  await screen.findByRole("alert");
  advance("2026-11-15T10:04:00");
  await live.next({ kind: "delta", upserts: [rowOf("Novo e saudável", "dep-uid-2")], removed: [] });
  await waitFor(() => expect(notice()!.getAttribute("data-object-gone")).toBe("replaced"));
  expect(notice()!.textContent).toContain("é outro objeto, não este");
  expect(notice()!.textContent).toContain("pertence ao UID antigo (dep-uid)");
  expect(notice()!.textContent).toContain(clock("2026-11-15T10:04:00"));
  // The old content stays; the new object's values and UID never reach this tab.
  expect(screen.getByText("Progredindo")).toBeTruthy();
  expect(screen.queryByText("Novo e saudável")).toBeNull();
  expect(screen.getByLabelText("YAML do recurso", { selector: "pre" }).textContent).toBe(YAML);
  for (const control of writeButtons()) {
    expect(expectOff(control)).toBe(text()["guard.replaced"].replace("{name}", "web"));
  }
  // Another change of the new object still does not touch the tab.
  await live.next({ kind: "delta", upserts: [rowOf("Depois", "dep-uid-2")], removed: [] });
  expect(screen.queryByText("Depois")).toBeNull();
  expect(written()).toEqual([]);
});

it("a replacement seen without the removal (a new snapshot) is also another object", async () => {
  open();
  await live.next({ kind: "snapshot", rows: [rowOf("Progredindo")] });
  await screen.findByText("Progredindo");
  await live.next({ kind: "snapshot", rows: [rowOf("Novo", "dep-uid-2")] });
  await waitFor(() => expect(notice()!.getAttribute("data-object-gone")).toBe("replaced"));
  expect(screen.getByText("Progredindo")).toBeTruthy();
  expect(screen.queryByText("Novo")).toBeNull();
});

it("the very object seen again (same UID) takes the notice away and the writes come back", async () => {
  open();
  await live.next({ kind: "snapshot", rows: [rowOf("Progredindo")] });
  await screen.findByText("Progredindo");
  await loadDetails();
  await live.next({ kind: "delta", upserts: [], removed: ["dep-uid"] });
  await screen.findByRole("alert");
  expectOff(writeButtons()[2]);
  await live.next({ kind: "delta", upserts: [rowOf("De volta")], removed: [] });
  await screen.findByText("De volta");
  expect(notice()).toBeNull();
  for (const control of writeButtons()) expect(control.hasAttribute("aria-disabled")).toBe(false);
});

it("reloading an object the cluster no longer has keeps what the tab saw and says so, with no error box", async () => {
  open({ watch: false });
  await loadDetails();
  const before = screen.getByLabelText("YAML do recurso", { selector: "pre" }).textContent;
  detail = () => NOT_FOUND;
  advance("2026-11-15T10:07:45");
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  const alert = await screen.findByRole("alert");
  expect(alert.getAttribute("data-object-gone")).toBe("removed");
  expect(alert.textContent).toContain(`Ao recarregar às ${clock("2026-11-15T10:07:45")}`);
  expect(alert.textContent).toContain("não existe mais");
  // The error of the backend is not shown as a failure of the tab, and the YAML is still there.
  expect(screen.queryByText(/HTTP 404/)).toBeNull();
  expect(screen.getByLabelText("YAML do recurso", { selector: "pre" }).textContent).toBe(before);
  for (const control of writeButtons()) expectOff(control);
  // Reloading again keeps the time of the first notice.
  advance("2026-11-15T10:20:00");
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  await waitFor(() =>
    expect(invoke.mock.calls.filter(([c]) => c === "get_resource_detail")).toHaveLength(3),
  );
  await act(async () => {});
  expect(notice()!.textContent).toContain(clock("2026-11-15T10:07:45"));
  expect(notice()!.textContent).not.toContain(clock("2026-11-15T10:20:00"));
  expect(screen.getByLabelText("YAML do recurso", { selector: "pre" }).textContent).toBe(before);
  // If it comes back as the same object, the notice goes and the writes are free.
  detail = () => snapshotOf();
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  await waitFor(() => expect(notice()).toBeNull());
  for (const control of writeButtons()) expect(control.hasAttribute("aria-disabled")).toBe(false);
  expect(written()).toEqual([]);
});

it("reloading and finding another object under the name says it is another object", async () => {
  open({ watch: false });
  await loadDetails();
  detail = () => REPLACED;
  advance("2026-11-15T10:08:00");
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  const alert = await screen.findByRole("alert");
  expect(alert.getAttribute("data-object-gone")).toBe("replaced");
  expect(alert.textContent).toContain(`Ao recarregar às ${clock("2026-11-15T10:08:00")}`);
  expect(alert.textContent).toContain("é outro objeto");
  expect(alert.textContent).toContain("UID antigo (dep-uid)");
  expect(screen.getByLabelText("YAML do recurso", { selector: "pre" }).textContent).toBe(YAML);
  expect(expectOff(writeButtons()[2])).toBe(text()["guard.replaced"].replace("{name}", "web"));
});

it("a CRD that is gone means its instance is gone", async () => {
  open({ watch: false });
  await loadDetails();
  detail = () =>
    "O CRD widgets.example.com não existe neste cluster: foi removido ou não está instalado.";
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  await waitFor(() => expect(notice()?.getAttribute("data-object-gone")).toBe("removed"));
  expect(screen.getByLabelText("YAML do recurso", { selector: "pre" }).textContent).toBe(YAML);
});

it("a failure that says nothing about the object (denied, network, timeout, invalid) is only an error", async () => {
  open({ watch: false });
  await loadDetails();
  for (const failure of [
    DENIED,
    "Falha de rede ao conectar ao cluster. Confira endereço, DNS, VPN e proxy.",
    "Tempo limite de 15 s excedido.",
    "Referência de recurso inválida.",
    "O recurso solicitado não foi encontrado na API do cluster (HTTP 404). e mais um texto",
  ]) {
    detail = () => failure;
    fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
    await waitFor(() => expect(screen.getAllByRole("alert").length).toBeGreaterThan(0));
    expect(notice()).toBeNull();
    expect(
      screen.getByRole("button", { name: "Excluir…", hidden: true }).hasAttribute("aria-disabled"),
    ).toBe(false);
  }
  // A rejection that is not a text (a contract failure) is not a removal either.
  detail = () => {
    throw new Error("x");
  };
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/\S/));
  expect(notice()).toBeNull();
});

it("a removed object found before anything was loaded still opens the tab with the notice", async () => {
  detail = () => NOT_FOUND;
  open({ watch: false });
  fireEvent.click(screen.getByRole("button", { name: "Carregar detalhes e eventos" }));
  await waitFor(() => expect(notice()?.getAttribute("data-object-gone")).toBe("removed"));
  // Nothing was ever seen: there is no content to keep, and it says to load first, as before.
  expect(screen.queryByLabelText("YAML do recurso", { selector: "pre" })).toBeNull();
  expect(screen.getByRole("tabpanel")).toBeTruthy();
});

it("a context that is already protected still says the object is gone, the reason that cannot be undone by unlocking", async () => {
  open({ protection: { a: { mode: "protected", remainingSeconds: 600 } } });
  await live.next({ kind: "snapshot", rows: [rowOf("Progredindo")] });
  await screen.findByText("Progredindo");
  await loadDetails();
  expect(writeButtons()[2].hasAttribute("aria-disabled")).toBe(false);
  await live.next({ kind: "delta", upserts: [], removed: ["dep-uid"] });
  await screen.findByRole("alert");
  expect(expectOff(writeButtons()[2])).toContain("foi removido do cluster");
});

it("a locked context says it is locked until the object is gone, and then says the object is gone", async () => {
  open({ protection: { a: { mode: "readonly", remainingSeconds: null } } });
  await live.next({ kind: "snapshot", rows: [rowOf("Progredindo")] });
  await screen.findByText("Progredindo");
  await loadDetails();
  expect(expectOff(writeButtons()[2])).toContain("somente leitura");
  await live.next({ kind: "delta", upserts: [], removed: ["dep-uid"] });
  await screen.findByRole("alert");
  expect(expectOff(writeButtons()[2])).toContain("foi removido do cluster");
});

it("the editor that was open keeps the person's text and cannot send once the object is gone", async () => {
  open();
  await live.next({ kind: "snapshot", rows: [rowOf("Progredindo")] });
  await screen.findByText("Progredindo");
  await loadDetails();
  fireEvent.click(screen.getByRole("button", { name: "Editar YAML", hidden: true }));
  const editor = (await screen.findByLabelText(/YAML/, {
    selector: "textarea",
  })) as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: YAML + "# meu rascunho\n" } });
  await live.next({ kind: "delta", upserts: [], removed: ["dep-uid"] });
  await screen.findByRole("alert");
  expect(
    (screen.getByLabelText(/YAML/, { selector: "textarea" }) as HTMLTextAreaElement).value,
  ).toBe(YAML + "# meu rascunho\n");
  const validate = await screen.findByRole("button", {
    name: /Validar no servidor/,
    hidden: true,
  });
  expectOff(validate);
  fireEvent.click(validate);
  expect(written()).toEqual([]);
});

it("the notice and the reasons exist in English, with the time in that language", async () => {
  open({ language: "en" });
  await live.next({ kind: "snapshot", rows: [rowOf("Progredindo")] });
  await screen.findByText(/Progredindo|Progressing/);
  await loadDetails();
  advance("2026-11-15T15:30:05");
  await live.next({ kind: "delta", upserts: [], removed: ["dep-uid"] });
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("This object was removed from the cluster (UID dep-uid)");
  expect(alert.textContent).toContain(`noticed at ${clock("2026-11-15T15:30:05", "en")}`);
  const remove = screen.getByRole("button", { name: "Delete…", hidden: true });
  expect(expectOff(remove)).toBe(text("en")["guard.removed"].replace("{name}", "web"));
  expect(text("en")["guard.removed"]).not.toMatch(/não|objeto/);
});

it("a Secret's removal keeps its last content hidden until it is revealed, and hiding it still erases it", async () => {
  const secret: ResourceRef = { ...reference, group: "", resource: "secrets", name: "token" };
  detail = () => snapshotOf(secret, "kind: Secret\nmetadata:\n  name: token\n");
  open({ watch: false, target: secret });
  fireEvent.click(screen.getByRole("button", { name: "Abrir conteúdo do Secret" }));
  fireEvent.click(await screen.findByRole("button", { name: "Revelar YAML do Secret" }));
  detail = () => NOT_FOUND;
  fireEvent.click(screen.getByRole("button", { name: "Abrir conteúdo do Secret" }));
  await waitFor(() => expect(notice()?.getAttribute("data-object-gone")).toBe("removed"));
  // Opening again hid it (as it always does); the last content is back only on purpose.
  expect(screen.queryByLabelText("YAML do recurso", { selector: "pre" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Revelar YAML do Secret" }));
  expect(screen.getByLabelText("YAML do recurso", { selector: "pre" }).textContent).toContain(
    "name: token",
  );
  fireEvent.click(screen.getByRole("button", { name: "Ocultar conteúdo" }));
  expect(screen.queryByLabelText("YAML do recurso", { selector: "pre" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Abrir conteúdo do Secret" }));
  await act(async () => {});
  expect(screen.queryByRole("button", { name: "Revelar YAML do Secret" })).toBeNull();
  expect(screen.queryByLabelText("YAML do recurso", { selector: "pre" })).toBeNull();
});

it("closing the tab is still the person's choice and works while the object is gone", async () => {
  const closed = vi.fn();
  open({ onClose: closed });
  await live.next({ kind: "snapshot", rows: [rowOf("Progredindo")] });
  await screen.findByText("Progredindo");
  await live.next({ kind: "delta", upserts: [], removed: ["dep-uid"] });
  await screen.findByRole("alert");
  expect(closed).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /^Fechar detalhes/ }));
  expect(closed).toHaveBeenCalledTimes(1);
});
