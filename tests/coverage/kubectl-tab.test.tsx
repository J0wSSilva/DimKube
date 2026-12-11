// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../../src/App";
import type { ConnectionInfo, ResourceRow } from "../../src/types";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const connection: ConnectionInfo = {
  id: "local",
  name: "dev",
  source: "synthetic/config",
  trusted: true,
  current: true,
};
const pod: ResourceRow = {
  uid: "u1",
  name: "api",
  namespace: "team",
  status: "Running",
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
    name: "api",
    uid: "u1",
  },
};

beforeEach(() => {
  invoke.mockReset();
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
    if (command === "list_resources")
      return [
        {
          context: "local",
          ok: true,
          rows: [pod],
          error: null,
          partial: false,
          denied: false,
          continuation: null,
        },
      ];
    if (command === "watch_stop" || command === "cancel_queries") return 0;
    if (command === "kubectl_store")
      return { historyEnabled: false, history: [], favorites: [], warning: null };
    return undefined;
  });
});
afterEach(cleanup);

const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);
const tab = (name: string | RegExp) => screen.getByRole("tab", { name });

async function ready() {
  render(<App />);
  await screen.findByRole("cell", { name: "api" });
}

it("opens the console in its own tab, keeps it while other tabs are used and closes it from the tab", async () => {
  await ready();
  expect(screen.queryByRole("tab", { name: "Console kubectl" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Console kubectl" }));
  expect(tab("Console kubectl").getAttribute("aria-selected")).toBe("true");
  const panel = screen.getByRole("tabpanel", { name: "Console kubectl" });
  expect(panel.hasAttribute("hidden")).toBe(false);
  expect(within(panel).getByRole("region", { name: "Console kubectl" })).toBeTruthy();
  // Opening it never asks the backend anything about kubectl.
  expect(calls("locate_kubectl")).toHaveLength(0);
  expect(calls("preview_kubectl")).toHaveLength(0);
  // The connection, namespace and what was typed are the form's own.
  expect((within(panel).getByLabelText("Conexão") as HTMLSelectElement).value).toBe("local");
  fireEvent.change(within(panel).getByLabelText(/Comando \(sem/), {
    target: { value: "get pods" },
  });

  // Another tab hides it without dropping what was typed; the button does not open a second one.
  fireEvent.click(tab(/^Pods/));
  expect(panel.hasAttribute("hidden")).toBe(true);
  expect(panel.id).toBe("kubectl-tab-panel");
  fireEvent.click(screen.getByRole("button", { name: "Console kubectl" }));
  expect(screen.getAllByRole("tab", { name: "Console kubectl" })).toHaveLength(1);
  expect(tab("Console kubectl").getAttribute("aria-selected")).toBe("true");
  expect((within(panel).getByLabelText(/Comando \(sem/) as HTMLInputElement).value).toBe(
    "get pods",
  );

  fireEvent.click(screen.getByRole("button", { name: "Fechar Console kubectl" }));
  expect(screen.queryByRole("tab", { name: "Console kubectl" })).toBeNull();
  expect(tab(/^Pods/).getAttribute("aria-selected")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(tab(/^Pods/)));
});

it("closing the console from the keyboard or while another tab is active leaves the active tab alone", async () => {
  await ready();
  fireEvent.click(screen.getByRole("button", { name: "Console kubectl" }));
  fireEvent.keyDown(tab("Console kubectl"), { key: "Delete" });
  expect(screen.queryByRole("tab", { name: "Console kubectl" })).toBeNull();
  expect(tab(/^Pods/).getAttribute("aria-selected")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: "Console kubectl" }));
  fireEvent.click(tab(/^Pods/));
  fireEvent.click(screen.getByRole("button", { name: "Fechar Console kubectl" }));
  expect(screen.queryByRole("tab", { name: "Console kubectl" })).toBeNull();
  expect(tab(/^Pods/).getAttribute("aria-selected")).toBe("true");
  // A reopened console starts from a clean form.
  fireEvent.click(screen.getByRole("button", { name: "Console kubectl" }));
  expect((screen.getByLabelText(/Comando \(sem/) as HTMLInputElement).value).toBe("");
});
