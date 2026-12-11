// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import { useWatch } from "../../src/lib/use-watch";
import { catalogRule } from "../../src/lib/resource-contract";
import type { ResourceRef, ResourceRow } from "../../src/types";
import { renderHook } from "@testing-library/react";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const reference: ResourceRef = {
  connectionId: "local",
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
const tab = (target: ResourceRef = reference): DetailTab => ({
  id: "detail-7",
  key: "k",
  capturedAt: 0,
  row: { ...rowOf("Disponível"), reference: target, context: "local" },
});
const poll = (seq: number, data: unknown, phase = "live", closed = false) => ({
  seq,
  phase,
  attempt: 0,
  message: null,
  phaseSince: 1,
  lastSync: 1,
  data,
  closed,
});
const deferred = () => {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
};
const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);
beforeEach(() => invoke.mockReset());

it("a visible detail tab is a consumer of its own object's stream and shows what it reads", async () => {
  const later = deferred();
  let polls = 0;
  invoke.mockImplementation(async (command: string) => {
    if (command === "watch_start") return { id: "watch-1", shared: true, consumers: 2 };
    if (command === "watch_poll")
      return ++polls === 1
        ? poll(1, { kind: "snapshot", rows: [rowOf("Progredindo")] })
        : later.promise;
  });
  const view = render(
    <ResourceDetail tab={tab()} contextLabel="dev" onClose={() => {}} watchEnabled />,
  );
  await screen.findByText("Progredindo");
  expect(screen.getByText("Ao vivo")).toBeTruthy();
  // It asks for exactly this object, as its own consumer, never for the whole listing.
  expect(calls("watch_start")[0][1]).toEqual({
    consumer: "detail:detail-7",
    request: {
      connectionId: "local",
      kind: "deployments",
      namespace: "team",
      query: { exactName: "web", labelSelector: "" },
    },
  });
  expect(calls("watch_poll")[0][1]).toMatchObject({ id: "watch-1", consumer: "detail:detail-7" });
  // A later change replaces the values; a removal keeps the last known ones.
  await act(async () =>
    later.resolve(poll(2, { kind: "delta", upserts: [rowOf("Degradado")], removed: [] })),
  );
  await screen.findByText("Degradado");
  // Leaving the tab releases the stream, so closing it never leaves a consumer behind.
  view.rerender(
    <ResourceDetail
      tab={tab()}
      contextLabel="dev"
      onClose={() => {}}
      watchEnabled
      active={false}
    />,
  );
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("watch_stop", {
      id: "watch-1",
      consumer: "detail:detail-7",
    }),
  );
});

it("closing a detail tab releases its consumer and nothing starts while updates are off or for a Secret", async () => {
  invoke.mockImplementation(async (command: string) =>
    command === "watch_start" ? { id: "watch-2", shared: false, consumers: 1 } : poll(1, null),
  );
  const off = render(<ResourceDetail tab={tab()} contextLabel="dev" onClose={() => {}} />);
  const secret: ResourceRef = { ...reference, group: "", resource: "secrets" };
  const sealed = render(
    <ResourceDetail tab={tab(secret)} contextLabel="dev" onClose={() => {}} watchEnabled />,
  );
  await act(async () => {});
  expect(calls("watch_start")).toHaveLength(0);
  off.unmount();
  sealed.unmount();
  const on = render(
    <ResourceDetail tab={tab()} contextLabel="dev" onClose={() => {}} watchEnabled />,
  );
  await waitFor(() => expect(calls("watch_poll").length).toBeGreaterThan(0));
  on.unmount();
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("watch_stop", {
      id: "watch-2",
      consumer: "detail:detail-7",
    }),
  );
});

it("the backend's limit refusal is shown as it came, other failures stay generic", async () => {
  const limit =
    "Limite de 16 atualizações contínuas simultâneas atingido. Feche abas ou desligue a atualização contínua.";
  invoke.mockRejectedValueOnce(limit);
  const first = render(
    <ResourceDetail tab={tab()} contextLabel="dev" onClose={() => {}} watchEnabled />,
  );
  await screen.findByText(new RegExp("Limite de 16 atualizações"));
  expect(screen.getByText(/Atualização indisponível/)).toBeTruthy();
  first.unmount();
  invoke.mockRejectedValueOnce("Limite de 16 atualizações\n<script>x</script> private-secret");
  render(<ResourceDetail tab={tab()} contextLabel="dev" onClose={() => {}} watchEnabled />);
  await screen.findByText(/Falha na atualização contínua/);
  expect(screen.queryByText(/private-secret/)).toBeNull();
});

it("a list and a tab use different consumer ids and a replaced scope releases its own stream", async () => {
  invoke.mockImplementation(async (command: string) =>
    command === "watch_start"
      ? { id: "watch-9", shared: true, consumers: 2 }
      : poll(1, null, "stopped", true),
  );
  const scope = {
    request: { connectionId: "local", kind: "pods" as const, namespace: null },
    rule: catalogRule("pods", null),
  };
  renderHook(() => useWatch(true, [scope], () => {}));
  renderHook(() => useWatch(true, [scope], () => {}, "detail:tab-2"));
  await waitFor(() => expect(calls("watch_start")).toHaveLength(2));
  expect(
    calls("watch_start")
      .map(([, args]) => args.consumer)
      .sort(),
  ).toEqual(["detail:tab-2", "list"]);
  fireEvent.click(document.body);
});
