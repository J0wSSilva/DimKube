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
    if (command === "port_forward_list") return [];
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

it("opens the port-forwards of the window in their own tab, reads them only then, and closes it from the tab", async () => {
  await ready();
  expect(screen.queryByRole("tab", { name: "Port-forwards" })).toBeNull();
  // Nothing is read for port-forwards until the tab exists.
  expect(calls("port_forward_list")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Port-forwards" }));
  expect(tab("Port-forwards").getAttribute("aria-selected")).toBe("true");
  const panel = screen.getByRole("tabpanel", { name: "Port-forwards" });
  expect(panel.id).toBe("port-forwards-tab-panel");
  expect(panel.hasAttribute("hidden")).toBe(false);
  await within(panel).findByText("Nenhum port-forward aberto.");
  expect(within(panel).getByRole("region", { name: "Port-forwards da janela" })).toBeTruthy();
  expect(calls("port_forward_list")).toHaveLength(1);

  // Another tab hides it; the button does not open a second one and brings it back.
  fireEvent.click(tab(/^Pods/));
  expect(panel.hasAttribute("hidden")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Port-forwards" }));
  expect(screen.getAllByRole("tab", { name: "Port-forwards" })).toHaveLength(1);
  expect(tab("Port-forwards").getAttribute("aria-selected")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: "Fechar Port-forwards" }));
  expect(screen.queryByRole("tab", { name: "Port-forwards" })).toBeNull();
  expect(tab(/^Pods/).getAttribute("aria-selected")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(tab(/^Pods/)));
});

it("closing the tab from the keyboard, or while another tab is active, leaves the active tab alone", async () => {
  await ready();
  fireEvent.click(screen.getByRole("button", { name: "Port-forwards" }));
  fireEvent.keyDown(tab("Port-forwards"), { key: "Delete" });
  expect(screen.queryByRole("tab", { name: "Port-forwards" })).toBeNull();
  expect(tab(/^Pods/).getAttribute("aria-selected")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: "Port-forwards" }));
  fireEvent.click(tab(/^Pods/));
  fireEvent.click(screen.getByRole("button", { name: "Fechar Port-forwards" }));
  expect(screen.queryByRole("tab", { name: "Port-forwards" })).toBeNull();
  expect(tab(/^Pods/).getAttribute("aria-selected")).toBe("true");
});
