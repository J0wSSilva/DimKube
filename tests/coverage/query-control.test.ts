import { expect, it, vi } from "vitest";
import { QueryLane, nextTicket } from "../../src/lib/query-control";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

it("invalidates synchronously even if native cancellation fails and keeps lanes independent", async () => {
  invoke.mockRejectedValue(Error("webview closed"));
  const foreground = new QueryLane("foreground");
  const catalog = new QueryLane("catalog");
  const old = foreground.start();
  const background = catalog.start();
  expect(foreground.current(old)).toBe(true);
  foreground.cancel();
  expect(foreground.current(old)).toBe(false);
  expect(catalog.current(background)).toBe(true);
  const args = invoke.mock.calls[invoke.mock.calls.length - 1]!;
  expect(args[0]).toBe("cancel_queries");
  expect(args[1].ticket.generation).toBeGreaterThan(old.generation);
  const next = foreground.start();
  expect(next.generation).toBeGreaterThan(args[1].ticket.generation);
  expect(foreground.current(next)).toBe(true);
  await Promise.resolve();
});

it("keeps generations increasing through clock rollback and component remounts", () => {
  const first = nextTicket("catalog");
  vi.spyOn(Date, "now").mockReturnValue(1);
  const second = new QueryLane("catalog").start();
  expect(second.generation).toBeGreaterThan(first.generation);
  expect(Number.isSafeInteger(second.generation)).toBe(true);
});
