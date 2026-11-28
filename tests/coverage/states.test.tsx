// @vitest-environment jsdom
// The loading skeleton that holds the place of the rows, and the namespace menu
// as a window over a long list. The arithmetic of the window is in tests/virtual-window.test.ts.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NamespaceMenu } from "../../src/components/NamespaceMenu";
import { ResourceTable, SKELETON_ROWS } from "../../src/components/ResourceTable";
import { MENU_WINDOW_ABOVE } from "../../src/lib/virtual-window";

const names = (count: number) =>
  Array.from({ length: count }, (_, index) => `ns-${String(index).padStart(5, "0")}`);

function open(options: string[], selected: string | null = null) {
  const select = vi.fn();
  render(<NamespaceMenu options={options} selected={selected} onSelect={select} />);
  fireEvent.click(screen.getByRole("button", { name: selected ?? "Todos" }));
  return select;
}

const items = () => document.querySelectorAll<HTMLElement>(".menu__list button[data-index]");

describe("loading skeleton", () => {
  it("is hidden from assistive technology, busy, and clips instead of scrolling", () => {
    const { container } = render(
      <ResourceTable kind="pods" rows={[]} loading fetchedAt={null} now={0} />,
    );
    const rows = container.querySelectorAll("tbody tr.resource-table__skeleton");
    expect(rows).toHaveLength(SKELETON_ROWS);
    expect([...rows].every((row) => row.getAttribute("aria-hidden") === "true")).toBe(true);
    expect(container.querySelector("table")?.getAttribute("aria-busy")).toBe("true");
    expect(container.querySelector(".resource-table__wrap")?.hasAttribute("data-busy")).toBe(true);
    // One placeholder per cell, none of them focusable or readable.
    const cells = container.querySelectorAll("tbody td");
    expect(container.querySelectorAll("tbody .skeleton")).toHaveLength(cells.length);
    expect(container.querySelectorAll("tbody button, tbody a, tbody [tabindex]")).toHaveLength(0);
    expect(container.querySelector("tbody")?.textContent).toBe("");
  });

  it("leaves the busy state with the answer", () => {
    const { container, rerender } = render(
      <ResourceTable kind="pods" rows={[]} loading fetchedAt={null} now={0} />,
    );
    rerender(<ResourceTable kind="pods" rows={[]} loading={false} fetchedAt={null} now={0} />);
    expect(container.querySelector("table")?.getAttribute("aria-busy")).toBe("false");
    expect(container.querySelector(".resource-table__wrap")?.hasAttribute("data-busy")).toBe(false);
    expect(container.querySelectorAll(".skeleton")).toHaveLength(0);
  });
});

describe("namespace menu window", () => {
  it("draws every name up to the threshold, as it always did", () => {
    open(names(MENU_WINDOW_ABOVE));
    expect(items()).toHaveLength(0); // no windowed rows
    expect(screen.getAllByRole("button", { name: /^ns-/ })).toHaveLength(MENU_WINDOW_ABOVE);
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("draws a window above the threshold and says how many there are", () => {
    open(names(5000));
    const group = screen.getByRole("group");
    expect(group.getAttribute("aria-label")).toContain("5000");
    expect(items().length).toBeGreaterThan(5);
    expect(items().length).toBeLessThan(60);
    expect(items()[0].textContent).toBe("ns-00000");
    // Spacers stand for the rest, so the scroll box has the height of every row.
    const spacers = [...group.children].filter((child) => child.getAttribute("aria-hidden"));
    expect(spacers).toHaveLength(1);
    expect((spacers[0] as HTMLElement).style.height).toMatch(/px$/);
  });

  it("is one tab stop and moves by the keyboard through all the names", () => {
    open(names(5000));
    const tabStops = () => [...items()].filter((item) => item.tabIndex === 0);
    expect(tabStops()).toHaveLength(1);
    expect(tabStops()[0].textContent).toBe("ns-00000");
    tabStops()[0].focus();
    fireEvent.keyDown(tabStops()[0], { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("ns-00001");
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement?.textContent).toBe("ns-04999");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("ns-04999"); // no wrapping past the end
    fireEvent.keyDown(document.activeElement!, { key: "PageUp" });
    expect(Number(document.activeElement?.getAttribute("data-index"))).toBeLessThan(4999);
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement?.textContent).toBe("ns-00000");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement?.textContent).toBe("ns-00000"); // nor before the start
    expect(tabStops()).toHaveLength(1);
    expect(items().length).toBeLessThan(60);
  });

  it("picks the focused name, and a name far down the list", () => {
    const select = open(names(5000));
    fireEvent.keyDown(items()[0], { key: "End" });
    fireEvent.click(document.activeElement!);
    expect(select).toHaveBeenCalledWith("ns-04999");
  });

  it("starts at the selected name, marked as current", () => {
    open(names(5000), "ns-00010");
    const current = document.querySelector('[aria-current="true"][data-index]');
    expect(current?.textContent).toBe("ns-00010");
    expect(current).toBe(document.querySelector('[tabindex="0"][data-index]'));
  });

  it("falls back to a plain list when the search narrows it, and says so when nothing is left", () => {
    open(names(5000));
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "ns-0012" } });
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.getAllByRole("button", { name: /^ns-0012/ })).toHaveLength(10);
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByText("Nenhum namespace encontrado.")).toBeTruthy();
    fireEvent.change(search, { target: { value: "ns-0" } });
    expect(screen.getByRole("group").getAttribute("aria-label")).toContain("5000");
  });

  it("keeps the active row valid when the list shrinks under it", () => {
    open(names(5000));
    fireEvent.keyDown(items()[0], { key: "End" });
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "ns-04" } }); // 1000 names left, still a window
    const stops = [...items()].filter((item) => item.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(screen.getByRole("group").getAttribute("aria-label")).toContain("1000");
  });
});
