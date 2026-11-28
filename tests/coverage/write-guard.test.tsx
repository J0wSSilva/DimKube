// @vitest-environment jsdom
// Every write control of the screen is off, with the reason in words, while its context is
// protected and locked or read-only, and on again the moment it is unlocked. The backend stays the
// boundary: nothing here replaces its tests, and a blocked control must also send nothing.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApplyPanel } from "../../src/components/ApplyPanel";
import { BatchDelete } from "../../src/components/BatchDelete";
import { ContainerTerminal } from "../../src/components/ContainerTerminal";
import { DeletePanel } from "../../src/components/DeletePanel";
import { ForwardList } from "../../src/components/ForwardList";
import { PortForwardPanel } from "../../src/components/PortForwardPanel";
import { RevisionHistory } from "../../src/components/RevisionHistory";
import { TargetTerminal } from "../../src/components/TargetTerminal";
import { WorkloadPanel } from "../../src/components/WorkloadPanel";
import { WriteBlockNote, WriteButton } from "../../src/components/WriteBlock";
import { I18nProvider } from "../../src/lib/i18n-context";
import { catalogOf, type Language } from "../../src/lib/i18n";
import type { TableRow } from "../../src/lib/resources";
import type { ProtectionView } from "../../src/lib/use-protection";
import { writeBlockOf } from "../../src/lib/write-guard";
import { WriteGuardProvider } from "../../src/lib/write-guard-context";
import type {
  ApplyOutcome,
  ContainerInfo,
  EditReview,
  ForwardInfo,
  ReconnectPlan,
  ResourceRef,
  RolloutHistory,
  WorkloadPlan,
} from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
// A terminal that opens is the terminal's own business (its tests mock xterm); here it is a marker.
vi.mock("../../src/components/LiveTerminal", () => ({
  LiveTerminal: () => <div data-testid="live-terminal" />,
}));

const cat = (language: Language = "pt-BR") => catalogOf(language) as Record<string, string>;

const LOCKED: Record<string, ProtectionView> = { a: { mode: "protected", remainingSeconds: null } };
const UNLOCKED: Record<string, ProtectionView> = {
  a: { mode: "protected", remainingSeconds: 300 },
};
const READONLY: Record<string, ProtectionView> = {
  a: { mode: "readonly", remainingSeconds: null },
};
const NORMAL_STATE: Record<string, ProtectionView> = {};
const LABELS = { a: "Produção", b: "Dev" };

function guarded(
  ui: ReactElement,
  protection: Record<string, ProtectionView>,
  language: Language = "pt-BR",
) {
  return (
    <I18nProvider language={language}>
      <WriteGuardProvider protection={protection} labels={LABELS}>
        {ui}
      </WriteGuardProvider>
    </I18nProvider>
  );
}

const reference: ResourceRef = {
  connectionId: "a",
  group: "apps",
  version: "v1",
  resource: "deployments",
  namespace: "team-a",
  name: "web",
  uid: "uid-1",
};
const pod: ResourceRef = { ...reference, group: "", resource: "pods", name: "web-1", uid: "uid-2" };
const cronjob: ResourceRef = {
  ...reference,
  group: "batch",
  resource: "cronjobs",
  name: "nightly",
  uid: "uid-3",
};

const outcome = (state: ApplyOutcome["state"]): ApplyOutcome => ({
  state,
  message: "mensagem",
  details: [],
  resourceVersion: state === "applied" ? "101" : null,
});

/** The commands that write to a cluster or open a channel to one: none may leave a blocked screen. */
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

let answers: Record<string, unknown>;
beforeEach(() => {
  invoke.mockReset();
  answers = {};
  invoke.mockImplementation(async (command: string) => {
    if (command in answers) {
      const value = answers[command];
      if (typeof value === "string" && value.startsWith("!")) throw value.slice(1);
      return value;
    }
    if (command === "port_forward_list") return [];
    if (command === "rollout_status")
      return {
        subject: "rollout",
        state: "complete",
        summary: "Rollout concluído.",
        desired: 1,
        updated: 1,
        ready: 1,
        available: 1,
        conditions: [],
      };
    throw new Error("unexpected " + command);
  });
});
afterEach(cleanup);

/** The control with exactly this visible text (names with an aria-label are found by their text). */
const control = (text: string, index = 0) => {
  const found = screen.getAllByRole("button").filter((item) => item.textContent === text);
  if (found.length <= index) throw new Error(`no button "${text}" (${found.length} found)`);
  return found[index];
};
const isBlocked = (item: HTMLElement) => item.getAttribute("aria-disabled") === "true";

/** The control is off, still reachable by keyboard, and its description is the reason in words. */
function expectBlocked(
  item: HTMLElement,
  mode: "protected" | "readonly" = "protected",
  name = "Produção",
) {
  expect(isBlocked(item)).toBe(true);
  expect(item.hasAttribute("disabled")).toBe(false);
  const ids = (item.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
  const reasons = ids
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .filter((text) => text.startsWith("Bloqueado"));
  expect(reasons.length).toBeGreaterThan(0);
  expect(reasons[0]).toContain(name);
  expect(reasons[0]).toContain(mode === "protected" ? "está protegido" : "está em somente leitura");
  expect(reasons[0]).toContain("Proteção de contextos");
  item.focus();
  expect(document.activeElement).toBe(item);
}
const expectOpen = (item: HTMLElement) => {
  expect(item.hasAttribute("aria-disabled")).toBe(false);
  expect(item.getAttribute("data-write-blocked")).toBeNull();
};

// --- the parts --------------------------------------------------------------------------------

it("a blocked button ignores click, Enter and Space, and never submits a form", async () => {
  const clicked = vi.fn();
  const submitted = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
  render(
    guarded(
      <form onSubmit={submitted}>
        <WriteBlockNote block={writeBlockOf(LOCKED.a, "Produção")} id="why" />
        <WriteButton
          type="submit"
          block={writeBlockOf(LOCKED.a, "Produção")}
          noteId="why"
          onClick={clicked}
        >
          Enviar
        </WriteButton>
        <input aria-label="campo" />
      </form>,
      LOCKED,
    ),
  );
  const user = userEvent.setup();
  const send = screen.getByRole("button", { name: "Enviar" });
  expectBlocked(send);
  await user.click(send);
  await user.keyboard("{Enter}");
  await user.keyboard(" ");
  // Enter typed in a field would submit the form through its default button: it must not either.
  await user.click(screen.getByLabelText("campo"));
  await user.keyboard("{Enter}");
  expect(clicked).not.toHaveBeenCalled();
  expect(submitted).not.toHaveBeenCalled();
});

it("an unblocked button is an ordinary button and a null block says nothing", async () => {
  const clicked = vi.fn();
  render(
    guarded(
      <>
        <WriteBlockNote block={null} id="why" />
        <WriteButton block={null} onClick={clicked} disabled={false} className="btn">
          Enviar
        </WriteButton>
        <WriteButton block={null} disabled>
          Parado
        </WriteButton>
      </>,
      NORMAL_STATE,
    ),
  );
  expect(document.getElementById("why")).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: "Enviar" }));
  expect(clicked).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Parado" })).toHaveProperty("disabled", true);
});

it("the note says protected or read-only in words, in both languages, never by colour alone", () => {
  const view = render(
    guarded(<WriteBlockNote block={{ mode: "protected", name: "Produção" }} />, LOCKED),
  );
  expect(screen.getByRole("note").textContent).toBe(
    "Bloqueado: o contexto Produção está protegido. Para alterar o cluster ou abrir terminal e port-forward nele, desbloqueie-o em “Proteção de contextos”, na barra lateral.",
  );
  view.rerender(
    guarded(<WriteBlockNote block={{ mode: "readonly", name: "Produção" }} />, READONLY),
  );
  expect(screen.getByRole("note").textContent).toContain("está em somente leitura");
  expect(screen.getByRole("note").getAttribute("data-write-block")).toBe("readonly");
  view.rerender(
    guarded(<WriteBlockNote block={{ mode: "readonly", name: "Production" }} />, READONLY, "en"),
  );
  expect(screen.getByRole("note").textContent).toBe(
    "Blocked: the context Production is read-only. To change the cluster or open a terminal or port-forward in it, change its mark under “Context protection” in the sidebar.",
  );
  view.rerender(guarded(<WriteBlockNote block={null} names={["Produção", "Dev"]} />, READONLY));
  expect(screen.getByRole("note").textContent).toContain("os contextos Produção, Dev");
  view.rerender(guarded(<WriteBlockNote block={null} names={["Produção"]} />, READONLY));
  expect(screen.getByRole("note").textContent).toContain("o contexto Produção está protegido ou");
});

// --- delete ------------------------------------------------------------------------------------

it("delete: blocked while locked, free the moment it is unlocked, blocked again when it runs out", async () => {
  answers.delete_resource = outcome("deleted");
  const panel = <DeletePanel reference={reference} contextLabel="Produção" onReload={vi.fn()} />;
  const view = render(guarded(panel, LOCKED));
  expectBlocked(control(cat()["dp.open"]));
  fireEvent.click(control(cat()["dp.open"]));
  expect(screen.queryByRole("group", { name: cat()["dp.group"] })).toBeNull();

  view.rerender(guarded(panel, UNLOCKED));
  expect(document.querySelector(".write-block")).toBeNull();
  expectOpen(control(cat()["dp.open"]));
  fireEvent.click(control(cat()["dp.open"]));
  fireEvent.change(screen.getByLabelText(cat()["dp.typeLabel"]), { target: { value: "web" } });
  expectOpen(control(cat()["dp.send"]));

  // The unlock ends with the confirmation open: the send button is off again and sends nothing.
  view.rerender(guarded(panel, LOCKED));
  expectBlocked(control(cat()["dp.send"]));
  await act(async () => {
    fireEvent.click(control(cat()["dp.send"]));
  });
  expect(written()).toEqual([]);

  view.rerender(guarded(panel, UNLOCKED));
  await act(async () => {
    fireEvent.click(control(cat()["dp.send"]));
  });
  expect(written()).toHaveLength(1);
});

it("delete: read-only never unlocks and says so; another context is not affected", () => {
  const view = render(
    guarded(
      <DeletePanel reference={reference} contextLabel="Produção" onReload={vi.fn()} />,
      READONLY,
    ),
  );
  expectBlocked(control(cat()["dp.open"]), "readonly");
  // The same panel for a context that is not marked is free.
  view.rerender(
    guarded(
      <DeletePanel
        reference={{ ...reference, connectionId: "b" }}
        contextLabel="Dev"
        onReload={vi.fn()}
      />,
      READONLY,
    ),
  );
  expectOpen(control(cat()["dp.open"]));
});

// --- scale, restart, job, rollback --------------------------------------------------------------

const plan = (changes: Partial<WorkloadPlan> = {}): WorkloadPlan => ({
  kind: "Deployment",
  replicas: 2,
  paused: false,
  scalable: true,
  restartable: true,
  hpas: [],
  hpasError: null,
  hpasPartial: false,
  ...changes,
});

it("scale and restart: the read of the state is free, the writes are blocked and send nothing", async () => {
  answers.workload_plan = plan();
  answers.scale_workload = outcome("applied");
  answers.restart_workload = outcome("applied");
  const panel = <WorkloadPanel reference={reference} contextLabel="Produção" onReload={vi.fn()} />;
  const view = render(guarded(panel, LOCKED));
  // Reading is not a write: it stays on while the context is blocked.
  expectOpen(control(cat()["wl.loadState"]));
  await act(async () => {
    fireEvent.click(control(cat()["wl.loadState"]));
  });
  fireEvent.change(screen.getByLabelText(cat()["wl.newReplicas"]), { target: { value: "5" } });
  expectBlocked(control(cat()["wl.scale"]));
  expectBlocked(control(cat()["wl.restart"]));
  fireEvent.click(control(cat()["wl.scale"]));
  fireEvent.click(control(cat()["wl.restart"]));
  expect(screen.queryByRole("group", { name: cat()["wl.confirmGroup"] })).toBeNull();

  view.rerender(guarded(panel, UNLOCKED));
  expectOpen(control(cat()["wl.scale"]));
  fireEvent.click(control(cat()["wl.scale"]));
  expectOpen(control(cat()["wl.scaleSend"]));
  view.rerender(guarded(panel, READONLY));
  expectBlocked(control(cat()["wl.scaleSend"]), "readonly");
  await act(async () => {
    fireEvent.click(control(cat()["wl.scaleSend"]));
  });
  expect(written()).toEqual([]);
});

it("a CronJob's Job is blocked too", async () => {
  answers.create_job_from_cronjob = outcome("applied");
  const panel = <WorkloadPanel reference={cronjob} contextLabel="Produção" onReload={vi.fn()} />;
  const view = render(guarded(panel, LOCKED));
  expectBlocked(control(cat()["wl.jobOpen"]));
  fireEvent.click(control(cat()["wl.jobOpen"]));
  expect(screen.queryByRole("group", { name: cat()["wl.jobGroup"] })).toBeNull();
  view.rerender(guarded(panel, UNLOCKED));
  fireEvent.click(control(cat()["wl.jobOpen"]));
  expectOpen(control(cat()["wl.jobSend"]));
  view.rerender(guarded(panel, LOCKED));
  expectBlocked(control(cat()["wl.jobSend"]));
  await act(async () => {
    fireEvent.click(control(cat()["wl.jobSend"]));
  });
  expect(written()).toEqual([]);
});

const history = (): RolloutHistory => ({
  paused: false,
  currentRevision: 3,
  revisions: [
    {
      revision: 3,
      replicaSet: "web-3",
      images: ["web:3"],
      changeCause: null,
      created: null,
      current: true,
    },
    {
      revision: 2,
      replicaSet: "web-2",
      images: ["web:2"],
      changeCause: null,
      created: null,
      current: false,
    },
  ],
  partial: false,
  historyLimit: 10,
});

it("rollback: the history can be read, the rollback buttons are blocked", async () => {
  answers.rollout_history = history();
  answers.rollback_deployment = outcome("applied");
  const panel = (
    <RevisionHistory
      reference={reference}
      contextLabel="Produção"
      onReload={vi.fn()}
      onApplied={vi.fn()}
    />
  );
  const view = render(guarded(panel, LOCKED));
  expectOpen(control(cat()["rh.view"]));
  await act(async () => {
    fireEvent.click(control(cat()["rh.view"]));
  });
  const rollback = control(cat()["rh.rollback"]);
  expectBlocked(rollback);
  fireEvent.click(rollback);
  expect(screen.queryByRole("group", { name: cat()["rh.confirmGroup"] })).toBeNull();
  view.rerender(guarded(panel, UNLOCKED));
  fireEvent.click(control(cat()["rh.rollback"]));
  expectOpen(control(cat()["rh.send"]));
  view.rerender(guarded(panel, LOCKED));
  expectBlocked(control(cat()["rh.send"]));
  await act(async () => {
    fireEvent.click(control(cat()["rh.send"]));
  });
  expect(written()).toEqual([]);
});

// --- apply (the YAML), patch and creation share one flow ----------------------------------------

const review: EditReview = {
  valid: true,
  changed: true,
  issues: [],
  changes: [
    { path: "spec.replicas", op: "added", before: null, after: "5", masked: false, ignored: false },
  ],
  changesTruncated: false,
  sensitive: false,
};

it("apply: the dry-run, the confirmation and the apply are all blocked (a dry-run is a write)", async () => {
  answers.apply_edit = outcome("valid");
  const panel = (
    <ApplyPanel
      reference={reference}
      original="a: 1"
      text="a: 2"
      review={review}
      contextLabel="Produção"
      onBusy={vi.fn()}
      onApplied={vi.fn()}
      onReload={vi.fn()}
    />
  );
  const view = render(guarded(panel, LOCKED));
  expectBlocked(control(cat()["wf.validate"]));
  expectBlocked(control(cat()["ap.open"]));
  await act(async () => {
    fireEvent.click(control(cat()["wf.validate"]));
  });
  expect(written()).toEqual([]);

  view.rerender(guarded(panel, UNLOCKED));
  expectOpen(control(cat()["wf.validate"]));
  await act(async () => {
    fireEvent.click(control(cat()["wf.validate"]));
  });
  expect(written()).toHaveLength(1);
  expectOpen(control(cat()["ap.open"]));
  fireEvent.click(control(cat()["ap.open"]));

  view.rerender(guarded(panel, LOCKED));
  expectBlocked(control(cat()["ap.heading"], 0));
  await act(async () => {
    fireEvent.click(control(cat()["ap.heading"], 0));
  });
  expect(written()).toHaveLength(1);
});

// --- terminals ----------------------------------------------------------------------------------

const containers: ContainerInfo[] = [
  { name: "app", kind: "container" },
  { name: "init-db", kind: "init" },
];

it("a shell in a container: every way to open one is blocked, form and Enter included", async () => {
  const panel = (
    <ContainerTerminal reference={pod} containers={containers} contextLabel="Produção" />
  );
  const view = render(guarded(panel, LOCKED));
  expectBlocked(control(cat()["quick.podOpen"].replace("{container}", "app")));
  expectBlocked(control(cat()["exec.open"]));
  const user = userEvent.setup();
  await user.click(control(cat()["exec.open"]));
  await user.click(control(cat()["quick.podOpen"].replace("{container}", "app")));
  await user.type(screen.getByLabelText(cat()["exec.kubectlPathShort"]), "{Enter}");
  expect(screen.queryByTestId("live-terminal")).toBeNull();

  view.rerender(guarded(panel, UNLOCKED));
  expectOpen(control(cat()["exec.open"]));
  await user.click(control(cat()["exec.open"]));
  expect(screen.getByTestId("live-terminal")).toBeTruthy();
});

it("a shell in a workload's Pod is blocked", () => {
  const panel = <TargetTerminal reference={reference} contextLabel="Produção" />;
  const view = render(guarded(panel, READONLY));
  expectBlocked(control(cat()["quick.workloadOpen"]), "readonly");
  fireEvent.click(control(cat()["quick.workloadOpen"]));
  expect(screen.queryByTestId("live-terminal")).toBeNull();
  view.rerender(guarded(panel, NORMAL_STATE));
  expectOpen(control(cat()["quick.workloadOpen"]));
  fireEvent.click(control(cat()["quick.workloadOpen"]));
  expect(screen.getByTestId("live-terminal")).toBeTruthy();
});

// --- port-forward -------------------------------------------------------------------------------

it("port-forward: the check of the target is a read and stays; opening is blocked, Enter included", async () => {
  answers.port_forward_open = "!nunca";
  const panel = <PortForwardPanel reference={pod} contextLabel="Produção" />;
  const view = render(guarded(panel, LOCKED));
  expectOpen(control(cat()["pf.check"]));
  const open = control(cat()["pf.open"]);
  expectBlocked(open);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(cat()["pf.portOnPod"]), "8080{Enter}");
  await user.click(open);
  expect(written()).toEqual([]);
  view.rerender(guarded(panel, UNLOCKED));
  expectOpen(control(cat()["pf.open"]));
});

const session = (changes: Partial<ForwardInfo> = {}): ForwardInfo => ({
  id: "pf-1",
  reference: pod,
  kind: "pod",
  pod: "web-1",
  podUid: "uid-2",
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

it("a listening forward cannot be probed while blocked, but can still be closed", async () => {
  answers.port_forward_close = null;
  const panel = (
    <ForwardList forwards={[session()]} refresh={async () => undefined} onOpened={vi.fn()} />
  );
  const view = render(guarded(panel, LOCKED));
  expectBlocked(control(cat()["pf.probe"]));
  fireEvent.click(control(cat()["pf.probe"]));
  expect(written()).toEqual([]);
  // Closing a session of this window is not a write to the cluster.
  expectOpen(control(cat()["pf.close"]));
  view.rerender(guarded(panel, UNLOCKED));
  expectOpen(control(cat()["pf.probe"]));
});

it("an ended forward cannot be reconnected while blocked, nor confirmed if it gets blocked midway", async () => {
  const plan: ReconnectPlan = {
    id: "pf-1",
    kind: "pod",
    pod: "web-1",
    podUid: "uid-2",
    previousPod: "web-1",
    previousPodUid: "uid-2",
    samePod: true,
    remotePort: 8080,
    servicePort: null,
    address: "127.0.0.1",
    previousLocalPort: 51313,
    previousPortFree: true,
  };
  answers.port_forward_reconnect_plan = plan;
  answers.port_forward_reconnect = session();
  const panel = (
    <ForwardList
      forwards={[session({ state: "stopped" })]}
      refresh={async () => undefined}
      onOpened={vi.fn()}
    />
  );
  const view = render(guarded(panel, LOCKED));
  expectBlocked(control(cat()["pf.reconnect"]));
  fireEvent.click(control(cat()["pf.reconnect"]));
  expect(screen.queryByRole("group", { name: /Reconectar/ })).toBeNull();
  expect(invoke.mock.calls.filter(([name]) => name === "port_forward_reconnect_plan")).toEqual([]);

  view.rerender(guarded(panel, UNLOCKED));
  await act(async () => {
    fireEvent.click(control(cat()["pf.reconnect"]));
  });
  await screen.findByRole("checkbox");
  fireEvent.click(screen.getByRole("checkbox"));
  expectOpen(control(cat()["pf.confirmReconnect"]));
  view.rerender(guarded(panel, LOCKED));
  expectBlocked(control(cat()["pf.confirmReconnect"]));
  await act(async () => {
    fireEvent.click(control(cat()["pf.confirmReconnect"]));
  });
  expect(written()).toEqual([]);
});

// --- batch delete -------------------------------------------------------------------------------

const row = (name: string, connectionId: string, context: string): TableRow => {
  const ref: ResourceRef = {
    connectionId,
    group: "",
    version: "v1",
    resource: "configmaps",
    namespace: "team-a",
    name,
    uid: "uid-" + name,
  };
  return {
    reference: ref,
    uid: ref.uid,
    name,
    namespace: ref.namespace,
    status: null,
    detail: null,
    ready: null,
    restarts: null,
    ageSeconds: 1,
    context,
  };
};

it("batch delete: blocked when every context of the list is, and per context when they are mixed", async () => {
  const rows = [row("one", "a", "prod"), row("two", "b", "dev")];
  const panel = <BatchDelete rows={rows} contextLabels={LABELS} onFinished={vi.fn()} />;
  const view = render(guarded(panel, LOCKED));
  // A free context is in the list: the batch can be opened, and the blocked one is marked in words.
  expectOpen(control(cat()["bd.open"]));
  fireEvent.click(control(cat()["bd.open"]));
  const chooser = screen.getByLabelText(cat()["bd.contextLabel"]);
  expect(within(chooser).getByRole("option", { name: "Produção (bloqueado)" })).toBeTruthy();
  expect(within(chooser).getByRole("option", { name: "Dev" })).toBeTruthy();
  // The first context is the blocked one: the review is off, with the reason beside it.
  fireEvent.click(screen.getByLabelText(/one/));
  expectBlocked(control(cat()["bd.review"]));
  fireEvent.click(control(cat()["bd.review"]));
  expect(screen.queryByRole("group", { name: cat()["bd.confirmGroup"] })).toBeNull();
  // Choosing the free context frees the button.
  fireEvent.change(chooser, { target: { value: "b" } });
  fireEvent.click(screen.getByLabelText(/two/));
  expectOpen(control(cat()["bd.review"]));

  // The block follows the unlock: with both free, nothing is blocked any more.
  view.rerender(guarded(panel, { a: UNLOCKED.a }));
  expectOpen(control(cat()["bd.review"]));
});

it("batch delete: with one blocked context the opening button is off with the reason", () => {
  const panel = (
    <BatchDelete rows={[row("one", "a", "prod")]} contextLabels={LABELS} onFinished={vi.fn()} />
  );
  const view = render(guarded(panel, LOCKED));
  expectBlocked(control(cat()["bd.open"]));
  fireEvent.click(control(cat()["bd.open"]));
  expect(screen.queryByRole("region", { name: cat()["bd.label"] })).toBeNull();
  view.rerender(guarded(panel, UNLOCKED));
  expectOpen(control(cat()["bd.open"]));
  view.rerender(guarded(panel, READONLY));
  expectBlocked(control(cat()["bd.open"]), "readonly");
});

it("batch delete: two blocked contexts are named together", () => {
  const panel = (
    <BatchDelete
      rows={[row("one", "a", "prod"), row("two", "b", "dev")]}
      contextLabels={LABELS}
      onFinished={vi.fn()}
    />
  );
  render(
    guarded(panel, {
      a: LOCKED.a,
      b: { mode: "readonly", remainingSeconds: null },
    }),
  );
  const button = control(cat()["bd.open"]);
  expect(isBlocked(button)).toBe(true);
  const reason = document.getElementById(button.getAttribute("aria-describedby")!)!;
  expect(reason.textContent).toContain("os contextos Produção, Dev");
});
