// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi, beforeEach } from "vitest";
import { useWatch, type WatchScope } from "../../src/lib/use-watch";
import { catalogRule } from "../../src/lib/resource-contract";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
const scope: WatchScope = {
  request: { connectionId: "c", kind: "pods", namespace: null },
  rule: catalogRule("pods", null),
};
const update = {
  seq: 1,
  phase: "live",
  attempt: 0,
  message: null,
  phaseSince: 1,
  lastSync: 1,
  data: { kind: "snapshot", rows: [] },
  closed: false,
};
const deferred = () => {
  let resolve!: (value: unknown) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
beforeEach(() => invoke.mockReset());
it("starts only when enabled, applies polls, captures scope and stops on cleanup", async () => {
  const pending = deferred();
  let polls = 0;
  invoke.mockImplementation(async (command: string) =>
    command === "watch_start"
      ? { id: "watch-1" }
      : command === "watch_poll"
        ? ++polls === 1
          ? update
          : pending.promise
        : undefined,
  );
  const onUpdate = vi.fn();
  const hook = renderHook(({ enabled }) => useWatch(enabled, [scope], onUpdate), {
    initialProps: { enabled: false },
  });
  expect(invoke).not.toHaveBeenCalled();
  hook.rerender({ enabled: true });
  await waitFor(() => expect(hook.result.current.c?.phase).toBe("live"));
  expect(onUpdate).toHaveBeenCalledWith("c", update);
  expect(invoke).toHaveBeenCalledWith("watch_poll", {
    id: "watch-1",
    consumer: "list",
    afterSeq: 1,
    waitMs: 25000,
  });
  hook.rerender({ enabled: false });
  await act(async () => pending.resolve({ ...update, seq: 2 }));
  expect(onUpdate).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("watch_stop", { id: "watch-1", consumer: "list" });
});
it("a start completing after unmount is stopped and never polled", async () => {
  const start = deferred();
  invoke.mockImplementation((command: string) =>
    command === "watch_start" ? start.promise : Promise.resolve(),
  );
  const callback = vi.fn();
  const hook = renderHook(() => useWatch(true, [scope], callback));
  hook.unmount();
  await act(async () => start.resolve({ id: "watch-2" }));
  expect(invoke).toHaveBeenCalledWith("watch_stop", { id: "watch-2", consumer: "list" });
  expect(invoke.mock.calls.some((call) => call[0] === "watch_poll")).toBe(false);
});
it.each(["watch_start", "watch_poll"])(
  "isolates %s failures, preserves last data and suppresses error details",
  async (failure) => {
    invoke.mockImplementation(async (command: string) => {
      if (command === failure) throw Error("private sensitive");
      return { id: "watch-3" };
    });
    const callback = vi.fn();
    const hook = renderHook(() => useWatch(true, [scope], callback));
    await waitFor(() => expect(hook.result.current.c?.phase).toBe("unavailable"));
    expect(hook.result.current.c.message).not.toContain("private");
    expect(callback).not.toHaveBeenCalled();
  },
);
it("terminal answers stop polling; stop rejection is contained", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === "watch_start") return { id: "watch-4" };
    if (command === "watch_stop") throw Error("disconnected");
    return { ...update, phase: "denied", data: null, closed: true };
  });
  const callback = vi.fn();
  const hook = renderHook(() => useWatch(true, [scope], callback));
  await waitFor(() => expect(hook.result.current.c?.phase).toBe("denied"));
  expect(invoke.mock.calls.filter((call) => call[0] === "watch_poll")).toHaveLength(1);
});
it("scope replacement ignores an old failure and stops its stream", async () => {
  const pending = deferred();
  let starts = 0;
  invoke.mockImplementation(async (command: string, args: { id?: string }) =>
    command === "watch_start"
      ? { id: `watch-${++starts}` }
      : command === "watch_poll"
        ? args.id === "watch-1"
          ? pending.promise
          : { ...update, phase: "stopped", data: null, closed: true }
        : undefined,
  );
  const callback = vi.fn();
  const hook = renderHook(({ scopes }) => useWatch(true, scopes, callback), {
    initialProps: { scopes: [scope] },
  });
  await waitFor(() =>
    expect(invoke.mock.calls.some((call) => call[0] === "watch_poll")).toBe(true),
  );
  hook.rerender({ scopes: [{ ...scope, request: { ...scope.request, connectionId: "d" } }] });
  await act(async () => pending.reject("private"));
  await waitFor(() => expect(hook.result.current.d?.phase).toBe("stopped"));
  expect(hook.result.current.c).toBeUndefined();
});
