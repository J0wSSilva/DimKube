// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import { ResourceTable } from "../../src/components/ResourceTable";
import { afterOperation, refreshStreams } from "../../src/lib/live-refresh";
import { ScopeClock, scopeKey } from "../../src/lib/scope-cache";
import type { TableRow } from "../../src/lib/resources";
import type { ConnectionInfo, ResourceRef, ResourceRow } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const connection: ConnectionInfo = {
  id: "local",
  name: "dev",
  source: "synthetic/config",
  trusted: true,
  current: true,
};
const podRow = (name: string, uid: string, status: string): ResourceRow => ({
  uid,
  name,
  namespace: "team",
  status,
  detail: null,
  ready: "1/1",
  restarts: 0,
  ageSeconds: 10,
  reference: {
    connectionId: "local",
    group: "",
    version: "v1",
    resource: "pods",
    namespace: "team",
    name,
    uid,
  },
});
const result = (rows: ResourceRow[]) => ({
  context: "local",
  ok: true,
  rows,
  error: null,
  partial: false,
  denied: false,
  continuation: null,
});
const poll = (seq: number, data: unknown, phase = "live") => ({
  seq,
  phase,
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
const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);

beforeEach(() => invoke.mockReset());

it("a list answered after the stream delivered newer data never overwrites it", async () => {
  const lists = [] as ReturnType<typeof deferred<unknown>>[];
  const polls = [] as ReturnType<typeof deferred<unknown>>[];
  let listCount = 0;
  invoke.mockImplementation(async (command: string) => {
    if (command === "list_connections") return [connection];
    if (command === "get_app_config")
      return {
        contextDeadlineSeconds: 30,
        supportedMin: 34,
        supportedMax: 37,
        maxPages: 20,
        pageSize: 500,
      };
    if (command === "get_cluster_version")
      return { context: "local", gitVersion: "v1.35.1", major: "1", minor: "35", supported: true };
    if (command === "list_resources") {
      if (++listCount === 1) return [result([podRow("api", "u1", "Running")])];
      const held = deferred<unknown>();
      lists.push(held);
      return held.promise;
    }
    if (command === "watch_start") return { id: "watch-1", shared: false, consumers: 1 };
    if (command === "watch_poll") {
      const next = deferred<unknown>();
      polls.push(next);
      return next.promise;
    }
    if (command === "watch_refresh" || command === "watch_stop" || command === "cancel_queries")
      return 0;
    return undefined;
  });
  render(<App />);
  await screen.findByRole("cell", { name: "api" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Atualização contínua" }));
  await waitFor(() => expect(polls).toHaveLength(1));
  await act(async () =>
    polls[0].resolve(
      poll(1, {
        kind: "snapshot",
        rows: [podRow("api", "u1", "Running"), podRow("worker", "u2", "Running")],
      }),
    ),
  );
  await screen.findByRole("cell", { name: "worker" });
  // F5 asks for a list and the streams to list again; the list answer is slow.
  fireEvent.keyDown(window, { key: "F5" });
  await waitFor(() => expect(lists).toHaveLength(1));
  await waitFor(() => expect(calls("watch_refresh")).toHaveLength(1));
  expect(calls("watch_refresh")[0][1]).toEqual({ connectionId: "local" });
  // Meanwhile the stream says the worker failed.
  await waitFor(() => expect(polls).toHaveLength(2));
  await act(async () =>
    polls[1].resolve(
      poll(2, { kind: "delta", upserts: [podRow("worker", "u2", "Failed")], removed: [] }),
    ),
  );
  // The live row is in the table at once, while the list answer is still pending.
  await within(screen.getByRole("table")).findByText("Failed");
  // The old list now answers with what it saw before: it is older than the live data.
  await act(async () => lists[0].resolve([result([podRow("api", "u1", "Running")])]));
  expect(screen.getByRole("cell", { name: "worker" })).toBeTruthy();
  expect(within(screen.getByRole("table")).getByText("Failed")).toBeTruthy();
});

const rowFor = (name: string, uid: string): TableRow => ({
  ...podRow(name, uid, "Running"),
  context: "local",
});

it("the selection follows the object's identity: updates keep it, removal or a new UID clear it", () => {
  const view = (rows: TableRow[]) => (
    <ResourceTable kind="pods" rows={rows} loading={false} fetchedAt={0} now={0} />
  );
  const { rerender } = render(view([rowFor("api", "u1"), rowFor("worker", "u2")]));
  const selected = () =>
    document.querySelector("tr[data-selected]")?.getAttribute("data-resource-key");
  fireEvent.click(screen.getByRole("cell", { name: "worker" }));
  expect(selected()).toContain("u2");
  // An update to another object, or to the selected one, keeps the selection.
  rerender(view([rowFor("api", "u1"), { ...rowFor("worker", "u2"), status: "Failed" }]));
  expect(selected()).toContain("u2");
  rerender(view([rowFor("aaa", "u0"), rowFor("api", "u1"), rowFor("worker", "u2")]));
  expect(selected()).toContain("u2");
  // The same name with a new UID is another object: nothing is selected.
  rerender(view([rowFor("api", "u1"), rowFor("worker", "u3")]));
  expect(selected()).toBeUndefined();
  fireEvent.click(screen.getByRole("cell", { name: "api" }));
  expect(selected()).toContain("u1");
  rerender(view([rowFor("worker", "u3")]));
  expect(selected()).toBeUndefined();
  // While loading, an empty table never decides anything.
  fireEvent.click(screen.getByRole("cell", { name: "worker" }));
  rerender(<ResourceTable kind="pods" rows={[]} loading fetchedAt={0} now={0} />);
  rerender(view([rowFor("worker", "u3")]));
  expect(selected()).toContain("u3");
});

const reference: ResourceRef = {
  connectionId: "local",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team",
  name: "web",
  uid: "old-uid",
};
const tab: DetailTab = {
  id: "detail-3",
  key: "k",
  capturedAt: 0,
  row: { ...podRow("web", "old-uid", "Running"), reference, context: "local" },
};

it("a detail tab is never updated from another UID and says when its object was removed or replaced", async () => {
  const pending = [] as ReturnType<typeof deferred<unknown>>[];
  invoke.mockImplementation(async (command: string) => {
    if (command === "watch_start") return { id: "watch-1", shared: false, consumers: 1 };
    if (command === "watch_poll") {
      const next = deferred<unknown>();
      pending.push(next);
      return next.promise;
    }
    return undefined;
  });
  render(<ResourceDetail tab={tab} contextLabel="dev" onClose={() => {}} watchEnabled />);
  await waitFor(() => expect(pending).toHaveLength(1));
  await act(async () =>
    pending[0].resolve(poll(1, { kind: "snapshot", rows: [podRow("web", "old-uid", "Pending")] })),
  );
  await screen.findByText("Pending");
  expect(screen.queryByRole("alert")).toBeNull();
  // The object is deleted and recreated with the same name: the new one is not this tab's.
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () =>
    pending[1].resolve(
      poll(2, {
        kind: "delta",
        upserts: [podRow("web", "new-uid", "Failed")],
        removed: ["old-uid"],
      }),
    ),
  );
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    expect.stringContaining("outro UID"),
  );
  expect(screen.queryByText("Failed")).toBeNull();
  expect(screen.getByText("Pending")).toBeTruthy();
  // Later changes of the new object never reach this tab either.
  await waitFor(() => expect(pending).toHaveLength(3));
  await act(async () =>
    pending[2].resolve(
      poll(3, { kind: "delta", upserts: [podRow("web", "new-uid", "Running")], removed: [] }),
    ),
  );
  expect(screen.queryByText("Running")).toBeNull();
  expect(screen.getByText(/pertence ao UID antigo/)).toBeTruthy();
});

it("a removed object is reported with its last known values", async () => {
  const pending = [] as ReturnType<typeof deferred<unknown>>[];
  invoke.mockImplementation(async (command: string) => {
    if (command === "watch_start") return { id: "watch-1", shared: false, consumers: 1 };
    if (command === "watch_poll") {
      const next = deferred<unknown>();
      pending.push(next);
      return next.promise;
    }
    return undefined;
  });
  render(<ResourceDetail tab={tab} contextLabel="dev" onClose={() => {}} watchEnabled />);
  await waitFor(() => expect(pending).toHaveLength(1));
  await act(async () =>
    pending[0].resolve(poll(1, { kind: "snapshot", rows: [podRow("web", "old-uid", "Pending")] })),
  );
  await screen.findByText("Pending");
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () =>
    pending[1].resolve(poll(2, { kind: "delta", upserts: [], removed: ["old-uid"] })),
  );
  expect(await screen.findByText(/foi removido do cluster \(UID old-uid\)/)).toBeTruthy();
  expect(screen.getByText("Pending")).toBeTruthy();
});

it("after an operation the connection's in-flight answers are refused and its streams list again", async () => {
  invoke.mockImplementation(async (command: string, args: { connectionId?: string }) => {
    if (command === "watch_refresh") {
      if (args.connectionId === "broken") throw "sem permissão";
      return 1;
    }
    return undefined;
  });
  await refreshStreams(["a", "broken", "b"]);
  expect(calls("watch_refresh").map(([, args]) => args.connectionId)).toEqual(["a", "broken", "b"]);
  const clock = new ScopeClock();
  const none = { exactName: "", labelSelector: "" };
  const key = scopeKey("a", "pods", null, none);
  const inFlight = clock.begin();
  invoke.mockClear();
  await afterOperation(clock, ["a"]);
  expect(clock.acceptList("a", key, inFlight, false)).toBe(false);
  expect(calls("watch_refresh")).toHaveLength(1);
  const fresh = clock.begin();
  expect(clock.acceptList("a", key, fresh, false)).toBe(true);
});
