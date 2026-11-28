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

it("opens the creation in its own tab, keeps what was typed while other tabs are used and closes it from the tab", async () => {
  await ready();
  expect(screen.queryByRole("tab", { name: "Novo recurso" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Novo recurso" }));
  expect(tab("Novo recurso").getAttribute("aria-selected")).toBe("true");
  const panel = screen.getByRole("tabpanel", { name: "Novo recurso" });
  expect(panel.hasAttribute("hidden")).toBe(false);
  expect(within(panel).getByRole("region", { name: "Novo recurso" })).toBeTruthy();
  // Opening it asks the backend for nothing: no review and no write.
  expect(calls("review_create")).toHaveLength(0);
  expect(calls("create_resource")).toHaveLength(0);
  expect(
    (within(panel).getByLabelText("Contexto do novo recurso") as HTMLSelectElement).value,
  ).toBe("local");
  fireEvent.change(within(panel).getByLabelText("YAML do novo recurso"), {
    target: { value: "kind: ConfigMap" },
  });
  // Another tab hides it without dropping what was typed; the button does not open a second one.
  fireEvent.click(tab(/^Pods/));
  expect(panel.hasAttribute("hidden")).toBe(true);
  expect(panel.id).toBe("create-tab-panel");
  fireEvent.click(screen.getByRole("button", { name: "Novo recurso" }));
  expect(screen.getAllByRole("tab", { name: "Novo recurso" })).toHaveLength(1);
  expect(tab("Novo recurso").getAttribute("aria-selected")).toBe("true");
  expect((within(panel).getByLabelText("YAML do novo recurso") as HTMLTextAreaElement).value).toBe(
    "kind: ConfigMap",
  );
  fireEvent.click(screen.getByRole("button", { name: "Fechar Novo recurso" }));
  expect(screen.queryByRole("tab", { name: "Novo recurso" })).toBeNull();
  expect(tab(/^Pods/).getAttribute("aria-selected")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(tab(/^Pods/)));
});

it("closing the creation from the keyboard or while another tab is active leaves the active tab alone", async () => {
  await ready();
  fireEvent.click(screen.getByRole("button", { name: "Novo recurso" }));
  fireEvent.keyDown(tab("Novo recurso"), { key: "Delete" });
  expect(screen.queryByRole("tab", { name: "Novo recurso" })).toBeNull();
  expect(tab(/^Pods/).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Novo recurso" }));
  fireEvent.click(tab(/^Pods/));
  fireEvent.click(screen.getByRole("button", { name: "Fechar Novo recurso" }));
  expect(screen.queryByRole("tab", { name: "Novo recurso" })).toBeNull();
  expect(tab(/^Pods/).getAttribute("aria-selected")).toBe("true");
});
