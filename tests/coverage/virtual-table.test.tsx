// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ResourceTable,
  VIRTUALIZE_ABOVE,
  VIRTUAL_ROW_HEIGHT,
} from "../../src/components/ResourceTable";
import type { TableRow } from "../../src/lib/resources";

// Above VIRTUALIZE_ABOVE rows only the rows near the viewport are in the DOM; the table
// keeps its structure (row count and row index for assistive technology) and its keyboard.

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

function draw(count: number, onOpen?: (row: TableRow) => void) {
  return render(
    <ResourceTable
      kind="pods"
      rows={rows(count)}
      loading={false}
      fetchedAt={0}
      now={0}
      onOpen={onOpen}
    />,
  );
}

const rendered = (container: HTMLElement) =>
  [...container.querySelectorAll("tr.resource-table__row")].map((tr) =>
    tr.getAttribute("aria-rowindex"),
  );

function scrollTo(container: HTMLElement, top: number) {
  const wrap = container.querySelector<HTMLElement>(".resource-table__wrap")!;
  Object.defineProperty(wrap, "scrollTop", { value: top, configurable: true, writable: true });
  act(() => {
    fireEvent.scroll(wrap);
  });
}

describe("windowed resource table", () => {
  it("renders every row up to the threshold, with no windowing attributes", () => {
    const { container } = draw(VIRTUALIZE_ABOVE);
    expect(container.querySelectorAll("tr.resource-table__row")).toHaveLength(VIRTUALIZE_ABOVE);
    const table = container.querySelector("table")!;
    expect(table.hasAttribute("aria-rowcount")).toBe(false);
    expect(table.classList.contains("resource-table--virtual")).toBe(false);
    expect(container.querySelector("tr[aria-rowindex]")).toBeNull();
    expect(container.querySelector(".resource-table__spacer")).toBeNull();
  });

  it("keeps only the rows near the viewport above the threshold and says how many there are", () => {
    const { container } = draw(5_000);
    const shown = rendered(container);
    expect(shown.length).toBeGreaterThan(10);
    expect(shown.length).toBeLessThan(80);
    expect(shown[0]).toBe("2");
    const table = container.querySelector("table")!;
    expect(table.getAttribute("aria-rowcount")).toBe("5001");
    expect(table.classList.contains("resource-table--virtual")).toBe(true);
    // The rows that are not drawn are stood in for by a spacer of exactly their height.
    const spacers = container.querySelectorAll<HTMLElement>(".resource-table__spacer");
    expect(spacers).toHaveLength(1);
    expect(spacers[0].style.height).toBe(`${(5_000 - shown.length) * VIRTUAL_ROW_HEIGHT}px`);
    expect(spacers[0].getAttribute("aria-hidden")).toBe("true");
  });

  it("draws the rows that scroll into view and drops the ones that left", () => {
    const { container } = draw(5_000);
    scrollTo(container, 2_500 * VIRTUAL_ROW_HEIGHT);
    const shown = rendered(container).map(Number);
    expect(shown).toContain(2_502);
    expect(shown).not.toContain(2);
    expect(shown.length).toBeLessThan(80);
    expect(screen.getByText("pod-02500")).toBeTruthy();
    expect(screen.queryByText("pod-00000")).toBeNull();
    const spacers = container.querySelectorAll<HTMLElement>(".resource-table__spacer");
    expect(spacers).toHaveLength(2);
    const covered =
      shown.length * VIRTUAL_ROW_HEIGHT +
      Number.parseInt(spacers[0].style.height, 10) +
      Number.parseInt(spacers[1].style.height, 10);
    expect(covered).toBe(5_000 * VIRTUAL_ROW_HEIGHT);
  });

  it("at the very end there is no bottom spacer", () => {
    const { container } = draw(1_000);
    scrollTo(container, 1_000 * VIRTUAL_ROW_HEIGHT);
    const shown = rendered(container).map(Number);
    expect(shown[shown.length - 1]).toBe(1_001);
    expect(container.querySelectorAll(".resource-table__spacer")).toHaveLength(1);
  });

  it("moves by the keyboard across rows that are not drawn: End, ArrowUp, Home, ArrowDown", () => {
    const { container } = draw(2_000);
    const first = container.querySelector<HTMLElement>("tr.resource-table__row")!;
    first.focus();
    fireEvent.keyDown(first, { key: "End" });
    expect(document.activeElement?.getAttribute("aria-rowindex")).toBe("2001");
    expect(document.activeElement?.textContent).toContain("pod-01999");
    expect(document.activeElement?.getAttribute("aria-current")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement?.getAttribute("aria-rowindex")).toBe("2000");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement?.getAttribute("aria-rowindex")).toBe("2");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement?.getAttribute("aria-rowindex")).toBe("3");
  });

  it("opens the focused row with Enter wherever it is in the list", () => {
    const opened: string[] = [];
    const { container } = draw(2_000, (row) => opened.push(row.name ?? ""));
    const first = container.querySelector<HTMLElement>("tr.resource-table__row")!;
    fireEvent.keyDown(first, { key: "End" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(opened).toEqual(["pod-01999"]);
  });

  it("falls back to the whole list when the rows shrink below the threshold", () => {
    const { container, rerender } = draw(1_000);
    expect(container.querySelector(".resource-table--virtual")).not.toBeNull();
    rerender(<ResourceTable kind="pods" rows={rows(50)} loading={false} fetchedAt={0} now={0} />);
    expect(container.querySelector(".resource-table--virtual")).toBeNull();
    expect(container.querySelectorAll("tr.resource-table__row")).toHaveLength(50);
  });
});
