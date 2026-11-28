// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../src/App";
import { ResourceTable, VIRTUAL_ROW_HEIGHT } from "../../src/components/ResourceTable";
import { DensityContext } from "../../src/lib/density-context";
import { DEFAULT_DENSITY, ROW_HEIGHTS, type Density } from "../../src/lib/density";
import { DEFAULT_PREFERENCES } from "../../src/lib/preferences-contract";
import type { TableRow } from "../../src/lib/resources";
import type { ConnectionInfo, ListResourcesRequest, PreferencesView } from "../../src/types";
import { fakePreferences } from "./preferences-fake";
import { quietSession } from "./session-fake";

// The density of the tables is a preference with two values. It is put on the page
// (`data-density`, which the CSS reads), it is saved by the backend, and the windowed table counts
// its rows with the height of the density in use, so the spacers still add up exactly.

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const connection: ConnectionInfo = {
  id: "local",
  name: "dev",
  source: "synthetic/config",
  trusted: true,
  current: true,
};

let backend: ReturnType<typeof fakePreferences>;

function install(initial?: Partial<PreferencesView>) {
  backend = fakePreferences(initial);
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    const saved = backend.handle(command, args);
    if (saved) return saved;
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
      const request = (args as { request: ListResourcesRequest }).request;
      return request.contexts.map((context) => ({
        context,
        ok: true,
        rows: [],
        error: null,
        partial: false,
        denied: false,
        continuation: null,
      }));
    }
    if (command === "cancel_queries") return;
    if (command.startsWith("session_state_")) return quietSession(command);
    throw Error(`Unexpected command ${command}`);
  });
}

const root = document.documentElement;
const updates = () => invoke.mock.calls.filter((call) => call[0] === "preferences_update");

async function openAppearance() {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Preferências" }));
  return screen.getByRole("group", { name: "Densidade das tabelas" });
}

beforeEach(() => {
  localStorage.clear();
  delete root.dataset.density;
  install();
});

describe("the choice in Preferences", () => {
  it("offers Compacta and Confortável, the default marked and the row height said", async () => {
    const group = await openAppearance();
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((radio) => (radio as HTMLInputElement).value)).toEqual([
      "comfortable",
      "compact",
    ]);
    expect(within(group).getByRole("radio", { name: "Compacta" })).toHaveProperty("checked", true);
    expect(within(group).getByRole("radio", { name: "Confortável" })).toHaveProperty(
      "checked",
      false,
    );
    expect(group.textContent).toContain("Em uso agora: linhas de 30 px.");
    expect(group.textContent).toContain(`${ROW_HEIGHTS.compact} px por linha`);
    expect(group.textContent).toContain(`(${ROW_HEIGHTS.comfortable} px)`);
    await waitFor(() => expect(root.dataset.density).toBe("compact"));
  });

  it("applies a choice to the page at once and asks the backend to keep it", async () => {
    const group = await openAppearance();
    fireEvent.click(within(group).getByRole("radio", { name: "Confortável" }));
    await waitFor(() => expect(root.dataset.density).toBe("comfortable"));
    expect(updates().slice(-1)[0]).toEqual([
      "preferences_update",
      { change: { kind: "density", value: "comfortable" } },
    ]);
    expect(within(group).getByRole("radio", { name: "Confortável" })).toHaveProperty(
      "checked",
      true,
    );
    expect(group.textContent).toContain("Em uso agora: linhas de 38 px.");
    expect(backend.state.preferences.density).toBe("comfortable");
    // And back.
    fireEvent.click(within(group).getByRole("radio", { name: "Compacta" }));
    await waitFor(() => expect(root.dataset.density).toBe("compact"));
    expect(updates().slice(-1)[0]).toEqual([
      "preferences_update",
      { change: { kind: "density", value: "compact" } },
    ]);
  });

  it("starts on what the backend saved, and 'reset' of the appearance gives the default back", async () => {
    install({ preferences: { ...DEFAULT_PREFERENCES, density: "comfortable" } });
    const group = await openAppearance();
    await waitFor(() => expect(root.dataset.density).toBe("comfortable"));
    expect(within(group).getByRole("radio", { name: "Confortável" })).toHaveProperty(
      "checked",
      true,
    );
    await act(async () => {
      backend.handle("preferences_update", { change: { kind: "reset", scope: "appearance" } });
    });
    expect(backend.state.preferences.density).toBe(DEFAULT_DENSITY);
  });

  it("says it all in English when the language is English", async () => {
    install({ preferences: { ...DEFAULT_PREFERENCES, language: "en" } });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Preferences" }));
    const group = screen.getByRole("group", { name: "Table density" });
    expect(within(group).getByRole("radio", { name: "Compact" })).toBeTruthy();
    expect(within(group).getByRole("radio", { name: "Comfortable" })).toBeTruthy();
    expect(group.textContent).toContain("In use now: rows of 30 px.");
  });

  it("keeps the saved choice when the backend refuses the change", async () => {
    const group = await openAppearance();
    const handle = backend.handle;
    backend.handle = (command: string, args?: unknown) => {
      if (command === "preferences_update") throw "Densidade desconhecida.";
      return handle(command, args);
    };
    fireEvent.click(within(group).getByRole("radio", { name: "Confortável" }));
    await waitFor(() => expect(updates().length).toBeGreaterThan(0));
    // What the backend has wins: the page goes back to the density it still keeps.
    await waitFor(() => expect(root.dataset.density).toBe("compact"));
    expect(within(group).getByRole("radio", { name: "Compacta" })).toHaveProperty("checked", true);
  });
});

// --- the windowed table counts with the density in use ------------------------------------------

function rows(count: number): TableRow[] {
  return Array.from({ length: count }, (_, index) => {
    const name = `pod-${String(index).padStart(5, "0")}`;
    return {
      context: "local",
      uid: `uid-${index}`,
      name,
      namespace: "team",
      status: "Running",
      detail: null,
      ready: "1/1",
      restarts: 0,
      ageSeconds: 60,
      reference: {
        connectionId: "local",
        group: "",
        version: "v1",
        resource: "pods",
        namespace: "team",
        name,
        uid: `uid-${index}`,
      },
    };
  });
}

function draw(count: number, density?: Density) {
  const table = (
    <ResourceTable kind="pods" rows={rows(count)} loading={false} fetchedAt={0} now={0} />
  );
  return render(
    density ? <DensityContext.Provider value={density}>{table}</DensityContext.Provider> : table,
  );
}

const rendered = (container: HTMLElement) =>
  [...container.querySelectorAll("tr.resource-table__row")].map((tr) =>
    Number(tr.getAttribute("aria-rowindex")),
  );

function scrollTo(container: HTMLElement, top: number) {
  const wrap = container.querySelector<HTMLElement>(".resource-table__wrap")!;
  Object.defineProperty(wrap, "scrollTop", { value: top, configurable: true, writable: true });
  act(() => {
    fireEvent.scroll(wrap);
  });
}

describe.each(["compact", "comfortable"] as const)("windowed table, %s rows", (density) => {
  const height = ROW_HEIGHTS[density];

  it("stands in for the rows it does not draw with exactly their height", () => {
    const { container } = draw(5_000, density);
    const shown = rendered(container);
    const spacers = container.querySelectorAll<HTMLElement>(".resource-table__spacer");
    expect(spacers).toHaveLength(1);
    expect(spacers[0].style.height).toBe(`${(5_000 - shown.length) * height}px`);
  });

  it("scrolls to the middle and the pieces add up to the whole list", () => {
    const { container } = draw(5_000, density);
    scrollTo(container, 2_500 * height);
    const shown = rendered(container);
    expect(shown).toContain(2_502);
    expect(shown).not.toContain(2);
    const spacers = [...container.querySelectorAll<HTMLElement>(".resource-table__spacer")];
    expect(spacers).toHaveLength(2);
    const covered =
      shown.length * height +
      spacers.reduce((sum, item) => sum + parseInt(item.style.height, 10), 0);
    expect(covered).toBe(5_000 * height);
  });

  it("reaches the last row by the keyboard and scrolls just enough to show it", () => {
    const { container } = draw(2_000, density);
    const wrap = container.querySelector<HTMLElement>(".resource-table__wrap")!;
    const first = container.querySelector<HTMLElement>("tr.resource-table__row")!;
    first.focus();
    fireEvent.keyDown(first, { key: "End" });
    expect(document.activeElement?.getAttribute("aria-rowindex")).toBe("2001");
    // The last row's top is index * height; the box ends at its bottom edge.
    expect(wrap.scrollTop).toBeGreaterThanOrEqual(1_999 * height - 600);
    expect(wrap.scrollTop).toBeLessThanOrEqual(1_999 * height);
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement?.getAttribute("aria-rowindex")).toBe("2");
  });
});

describe("what the density changes in the window", () => {
  it("taller rows mean fewer rows drawn in the same viewport, and never fewer than the viewport needs", () => {
    const compact = rendered(draw(5_000, "compact").container).length;
    const comfortable = rendered(draw(5_000, "comfortable").container).length;
    expect(comfortable).toBeLessThan(compact);
    // 600 px of fallback viewport, 12 rows of overscan below: the window covers the viewport.
    for (const [count, density] of [
      [compact, "compact"],
      [comfortable, "comfortable"],
    ] as const)
      expect(count * ROW_HEIGHTS[density]).toBeGreaterThanOrEqual(600);
  });

  it("without a provider the table is the compact one, as the constant says", () => {
    expect(VIRTUAL_ROW_HEIGHT).toBe(ROW_HEIGHTS.compact);
    const { container } = draw(5_000);
    const shown = rendered(container).length;
    const spacer = container.querySelector<HTMLElement>(".resource-table__spacer")!;
    expect(spacer.style.height).toBe(`${(5_000 - shown) * VIRTUAL_ROW_HEIGHT}px`);
  });
});
