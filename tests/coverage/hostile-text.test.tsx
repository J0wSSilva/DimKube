// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ResourceDetail, type DetailTab } from "../../src/components/ResourceDetail";
import type { LogPoll, ResourceRef } from "../../src/types";

// Text that comes from the cluster is data. The log reader is the one screen that
// repeats arbitrary program output line by line for as long as the person keeps it open, so the
// regression is pinned here with the markup and the terminal sequences a hostile container
// would print. Other screens have the same case in their own files (kubectl-run, diagnostics,
// resource-detail, components).

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const reference: ResourceRef = {
  connectionId: "local",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "team",
  name: "web-1",
  uid: "pod-uid",
};
const tab: DetailTab = {
  id: "detail-1",
  key: "k",
  capturedAt: 0,
  row: {
    reference,
    context: "local",
    name: "web-1",
    uid: "pod-uid",
    namespace: "team",
    status: "Running",
    detail: null,
    ready: "1/1",
    restarts: 0,
    ageSeconds: 1,
  },
};

let release: (poll: LogPoll) => void;
beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => {
    if (command === "logs_sources")
      return {
        pods: [{ reference, containers: [{ name: "app", kind: "container" }] }],
        truncated: false,
        note: null,
      };
    if (command === "logs_start")
      return {
        id: "logs-1",
        sources: [{ index: 0, namespace: "team", pod: "web-1", container: "app" }],
      };
    if (command === "logs_poll") return new Promise<LogPoll>((resolve) => (release = resolve));
    return undefined;
  });
});

const hostile = [
  '<img src=x onerror="window.__owned=1">',
  "<script>window.__owned=1</script>",
  '<a href="javascript:window.__owned=1">link</a>',
  "&lt;b&gt;already escaped&lt;/b&gt;",
  "\u001b]52;c;c2VjcmV0\u0007 clipboard sequence",
  "\u001b[2J\u001b[Hscreen clear",
];

it("shows log lines that look like markup or terminal sequences as plain text, and builds no element from them", async () => {
  const writeText = vi.fn();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  render(<ResourceDetail tab={tab} contextLabel="dev" onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Logs" }));
  fireEvent.click(screen.getByRole("button", { name: "Carregar origens" }));
  await screen.findByRole("group", { name: /Origens/ });
  fireEvent.click(screen.getByRole("button", { name: "Ler logs" }));
  await waitFor(() => expect(release).toBeTypeOf("function"));
  await act(async () =>
    release({
      seq: 1,
      state: "streaming",
      message: null,
      sources: [{ state: "streaming", message: null, reconnects: 0 }],
      lines: hostile.map((text) => ({ src: 0, text, notice: false })),
      lost: 0,
      truncated: 0,
      closed: false,
    }),
  );
  const log = screen.getByRole("log");
  for (const text of hostile.slice(0, 4)) expect(log.textContent).toContain(text);
  // No element was made out of the text, whatever the line said.
  expect(log.querySelector("img, script, a, b, iframe, svg")).toBeNull();
  expect(document.querySelector("img, script")).toBeNull();
  expect((window as unknown as { __owned?: number }).__owned).toBeUndefined();
  // The backend already strips terminal controls from log text (logs.rs); if one got through, the
  // screen is a plain text node, not a terminal: nothing answers it and nothing is copied.
  expect(writeText).not.toHaveBeenCalled();
  expect(log.textContent).toContain("clipboard sequence");
  expect(log.textContent).toContain("screen clear");
});
