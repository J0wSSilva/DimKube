// @vitest-environment jsdom
// The list sorts in natural order from its headers, selects rows by dragging (and
// by shift and control clicks and the keyboard), and copies the selected rows as CSV. The pointer
// geometry of a real page is not in jsdom, so `elementFromPoint` answers with the row the test
// names; the real drag, with the real layout, is in tests/e2e/list-selection.spec.ts.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResourceTable, VIRTUALIZE_ABOVE } from "../../src/components/ResourceTable";
import { I18nProvider } from "../../src/lib/i18n-context";
import type { Language } from "../../src/lib/i18n";
import type { TableRow } from "../../src/lib/resources";

afterEach(() => cleanup());

const rowOf = (name: string, index: number, over: Partial<TableRow> = {}): TableRow => ({
  context: "local",
  uid: `uid-${index}`,
  name,
  namespace: "team",
  status: "Running",
  detail: null,
  ready: "1/1",
  restarts: index,
  ageSeconds: 60 * (index + 1),
  reference: {
    connectionId: "local",
    group: "",
    version: "v1",
    resource: "pods",
    namespace: "team",
    name,
    uid: `uid-${index}`,
  },
  ...over,
});

const podsOf = (names: string[]) => names.map((name, index) => rowOf(name, index));

type Extra = {
  kind?: "pods" | "secrets" | "customresourcedefinitions";
  hiddenColumns?: string[];
  onOpen?: (row: TableRow) => void;
  onInstances?: (row: TableRow) => void;
  language?: Language;
};

const element = (rows: TableRow[], extra: Extra = {}) => (
  <I18nProvider language={extra.language ?? "pt-BR"}>
    <ResourceTable
      kind={extra.kind ?? "pods"}
      rows={rows}
      loading={false}
      fetchedAt={0}
      now={0}
      hiddenColumns={extra.hiddenColumns}
      onOpen={extra.onOpen}
      onInstances={extra.onInstances}
    />
  </I18nProvider>
);

const draw = (rows: TableRow[], extra: Extra = {}) => render(element(rows, extra));

const trs = () => Array.from(document.querySelectorAll<HTMLElement>("tr.resource-table__row"));
const shownNames = () => trs().map((row) => row.querySelector("td")?.textContent);
const pickedNames = () =>
  trs()
    .filter((row) => row.hasAttribute("data-selected"))
    .map((row) => row.querySelector("td")?.textContent);
const rowNamed = (name: string) =>
  trs().find((row) => row.querySelector("td")?.textContent === name)!;

let writeText: ReturnType<typeof vi.fn>;
let target: HTMLElement | null;

beforeEach(() => {
  writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  target = null;
  document.elementFromPoint = vi.fn(() => target);
});

/** A press on `name`, the pointer moving to `to`, and the button released there. */
function drag(from: string, to: string, release = true) {
  fireEvent.mouseDown(rowNamed(from), { button: 0 });
  target = rowNamed(to).querySelector("td");
  fireEvent.mouseMove(window, { clientY: 10 });
  if (release) fireEvent.mouseUp(window);
}

describe("sorting by a header", () => {
  it("goes ascending in natural order, then descending, then back to the arrival order", () => {
    draw(podsOf(["pod-10", "pod-2", "Pod-1", "pod-3"]));
    expect(shownNames()).toEqual(["pod-10", "pod-2", "Pod-1", "pod-3"]);
    const header = screen.getByRole("columnheader", { name: "Nome" });
    const button = within(header).getByRole("button");
    fireEvent.click(button);
    expect(shownNames()).toEqual(["Pod-1", "pod-2", "pod-3", "pod-10"]);
    expect(header.getAttribute("aria-sort")).toBe("ascending");
    fireEvent.click(button);
    expect(shownNames()).toEqual(["pod-10", "pod-3", "pod-2", "Pod-1"]);
    expect(header.getAttribute("aria-sort")).toBe("descending");
    fireEvent.click(button);
    expect(shownNames()).toEqual(["pod-10", "pod-2", "Pod-1", "pod-3"]);
    expect(header.hasAttribute("aria-sort")).toBe(false);
  });

  it("marks only the sorted header, keeps the header's name, and the actions header is not a button", () => {
    draw(podsOf(["b", "a"]), { kind: "customresourcedefinitions", onInstances: () => undefined });
    const name = screen.getByRole("columnheader", { name: "Nome" });
    fireEvent.click(within(name).getByRole("button"));
    // The direction is an icon of the set (aria-hidden; `aria-sort` says it), not a glyph.
    expect(name.textContent).toBe("Nome");
    expect(name.querySelectorAll("svg.icon")).toHaveLength(1);
    expect(name.querySelector('svg.icon[data-icon="arrow-up"][aria-hidden="true"]')).toBeTruthy();
    expect(name.getAttribute("aria-sort")).toBe("ascending");
    expect(
      document.querySelectorAll("th[aria-sort]"),
      "no other header claims a sort",
    ).toHaveLength(1);
    const actions = screen.getByRole("columnheader", { name: "Ações" });
    expect(within(actions).queryByRole("button")).toBeNull();
    expect(within(name).getByRole("button").getAttribute("title")).toBe("Ordenar por Nome");
  });

  it("sorts the numeric columns as numbers and the age by seconds", () => {
    draw([
      rowOf("a", 0, { restarts: 10, ageSeconds: 7200 }),
      rowOf("b", 1, { restarts: 9, ageSeconds: 59 }),
      rowOf("c", 2, { restarts: 100, ageSeconds: 3600 }),
    ]);
    fireEvent.click(
      within(screen.getByRole("columnheader", { name: "Restarts" })).getByRole("button"),
    );
    expect(shownNames()).toEqual(["b", "a", "c"]);
    fireEvent.click(
      within(screen.getByRole("columnheader", { name: "Criado" })).getByRole("button"),
    );
    expect(shownNames()).toEqual(["b", "c", "a"]);
  });

  it("keeps the selected rows selected by identity when the order changes", () => {
    draw(podsOf(["pod-10", "pod-2", "pod-1"]));
    fireEvent.click(rowNamed("pod-2"));
    fireEvent.click(within(screen.getByRole("columnheader", { name: "Nome" })).getByRole("button"));
    expect(shownNames()).toEqual(["pod-1", "pod-2", "pod-10"]);
    expect(pickedNames()).toEqual(["pod-2"]);
  });

  it("starts over on another kind, and a row without a name goes last", () => {
    const { rerender } = draw([rowOf("b", 0), rowOf("a", 1), rowOf("x", 2, { name: null })]);
    fireEvent.click(within(screen.getByRole("columnheader", { name: "Nome" })).getByRole("button"));
    expect(shownNames()).toEqual(["a", "b", "—"]);
    rerender(element([rowOf("b", 0), rowOf("a", 1)], { kind: "secrets" }));
    expect(shownNames()).toEqual(["b", "a"]);
  });

  it("works in English", () => {
    draw(podsOf(["pod-10", "pod-2"]), { language: "en" });
    const header = screen.getByRole("columnheader", { name: "Name" });
    fireEvent.click(within(header).getByRole("button"));
    expect(shownNames()).toEqual(["pod-2", "pod-10"]);
    expect(within(header).getByRole("button").getAttribute("title")).toBe("Sort by Name");
  });
});

describe("selecting rows", () => {
  const names = ["a", "b", "c", "d", "e"];

  it("a click selects one row; shift extends from the anchor; control adds and removes", () => {
    draw(podsOf(names));
    fireEvent.click(rowNamed("b"));
    expect(pickedNames()).toEqual(["b"]);
    expect(screen.queryByRole("group", { name: "Linhas selecionadas" })).toBeNull();
    fireEvent.click(rowNamed("d"), { shiftKey: true });
    expect(pickedNames()).toEqual(["b", "c", "d"]);
    fireEvent.click(rowNamed("a"), { shiftKey: true });
    expect(pickedNames(), "the anchor stays on b").toEqual(["a", "b"]);
    fireEvent.click(rowNamed("e"), { ctrlKey: true });
    expect(pickedNames()).toEqual(["a", "b", "e"]);
    fireEvent.click(rowNamed("a"), { metaKey: true });
    expect(pickedNames()).toEqual(["b", "e"]);
    expect(screen.getByRole("status").textContent).toBe("2 linhas selecionadas");
  });

  it("exactly one row is the current one, and a plain click collapses a range", () => {
    draw(podsOf(names));
    fireEvent.click(rowNamed("a"));
    fireEvent.click(rowNamed("c"), { shiftKey: true });
    expect(document.querySelectorAll("[aria-current]")).toHaveLength(1);
    expect(rowNamed("c").getAttribute("aria-current")).toBe("true");
    fireEvent.click(rowNamed("e"));
    expect(pickedNames()).toEqual(["e"]);
  });

  it("dragging from one row to another selects every row between them, in either direction", () => {
    draw(podsOf(names));
    drag("b", "d");
    expect(pickedNames()).toEqual(["b", "c", "d"]);
    drag("d", "a");
    expect(pickedNames()).toEqual(["a", "b", "c", "d"]);
    drag("c", "c");
    expect(pickedNames(), "a press that never leaves its row is a click, not a drag").toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  it("follows the pointer while it moves: the range grows and shrinks, and the click after a drag keeps it", () => {
    draw(podsOf(names));
    fireEvent.mouseDown(rowNamed("a"), { button: 0 });
    target = rowNamed("d").querySelector("td");
    fireEvent.mouseMove(window, { clientY: 10 });
    expect(pickedNames()).toEqual(["a", "b", "c", "d"]);
    target = rowNamed("b").querySelector("td");
    fireEvent.mouseMove(window, { clientY: 10 });
    expect(pickedNames()).toEqual(["a", "b"]);
    fireEvent.mouseUp(window);
    fireEvent.click(rowNamed("b"));
    expect(pickedNames(), "the click that ends a drag does not collapse it").toEqual(["a", "b"]);
    fireEvent.click(rowNamed("b"));
    return new Promise<void>((resolve) =>
      setTimeout(() => {
        fireEvent.click(rowNamed("b"));
        expect(pickedNames(), "a later click is a click again").toEqual(["b"]);
        resolve();
      }, 5),
    );
  });

  it("drags in the order shown, not the order received, and the text is not selected while dragging", () => {
    draw(podsOf(["pod-3", "pod-1", "pod-2"]));
    fireEvent.click(within(screen.getByRole("columnheader", { name: "Nome" })).getByRole("button"));
    const removeAllRanges = vi.fn();
    vi.spyOn(window, "getSelection").mockReturnValue({ removeAllRanges } as unknown as Selection);
    drag("pod-1", "pod-2", false);
    expect(pickedNames()).toEqual(["pod-1", "pod-2"]);
    expect(removeAllRanges).toHaveBeenCalled();
    expect(document.querySelector(".resource-table__wrap--dragging")).not.toBeNull();
    fireEvent.mouseUp(window);
    expect(document.querySelector(".resource-table__wrap--dragging")).toBeNull();
  });

  it("the keyboard goes on from the row the drag ended on", () => {
    draw(podsOf(names));
    drag("b", "d");
    expect(document.activeElement).toBe(rowNamed("d"));
  });

  it("does not start a drag on a button, with the right button or with a modifier", () => {
    const onInstances = vi.fn();
    draw(podsOf(names), { kind: "customresourcedefinitions", onInstances });
    target = rowNamed("d").querySelector("td");
    fireEvent.mouseDown(screen.getAllByRole("button", { name: /Ver instâncias de a/ })[0], {
      button: 0,
    });
    fireEvent.mouseMove(window, { clientY: 10 });
    expect(pickedNames()).toEqual([]);
    fireEvent.mouseDown(rowNamed("a"), { button: 2 });
    fireEvent.mouseMove(window, { clientY: 10 });
    expect(pickedNames()).toEqual([]);
    fireEvent.mouseDown(rowNamed("a"), { button: 0, shiftKey: true });
    fireEvent.mouseMove(window, { clientY: 10 });
    expect(pickedNames()).toEqual([]);
    fireEvent.click(screen.getAllByRole("button", { name: /Ver instâncias de a/ })[0]);
    expect(onInstances).toHaveBeenCalledTimes(1);
  });

  it("a pointer over nothing that is a row changes nothing, and unmounting in the middle of a drag is clean", () => {
    const { unmount } = draw(podsOf(names));
    fireEvent.mouseDown(rowNamed("a"), { button: 0 });
    target = document.body;
    fireEvent.mouseMove(window, { clientY: 10 });
    expect(pickedNames()).toEqual([]);
    target = rowNamed("c").querySelector("td");
    fireEvent.mouseMove(window, { clientY: 10 });
    expect(pickedNames()).toEqual(["a", "b", "c"]);
    unmount();
    expect(() => fireEvent.mouseMove(window, { clientY: 10 })).not.toThrow();
    expect(() => fireEvent.mouseUp(window)).not.toThrow();
  });

  it("at the edge of the list the drag scrolls it, and stops when the button is released", () => {
    vi.useFakeTimers();
    try {
      draw(podsOf(names));
      const wrap = document.querySelector<HTMLElement>(".resource-table__wrap")!;
      wrap.scrollTop = 0;
      fireEvent.mouseDown(rowNamed("a"), { button: 0, clientY: 10 });
      fireEvent.mouseMove(window, { clientY: 5000 });
      act(() => void vi.advanceTimersByTime(40 * 3));
      expect(wrap.scrollTop).toBe(24 * 3);
      fireEvent.mouseUp(window);
      act(() => void vi.advanceTimersByTime(400));
      expect(wrap.scrollTop).toBe(24 * 3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the keyboard: shift and the arrows extend, plain arrows move, control A takes all, Escape keeps one", () => {
    const onOpen = vi.fn();
    draw(podsOf(names), { onOpen });
    rowNamed("b").focus();
    fireEvent.keyDown(rowNamed("b"), { key: "ArrowDown", shiftKey: true });
    expect(pickedNames()).toEqual(["b", "c"]);
    fireEvent.keyDown(rowNamed("c"), { key: "ArrowDown", shiftKey: true });
    expect(pickedNames()).toEqual(["b", "c", "d"]);
    fireEvent.keyDown(rowNamed("d"), { key: "ArrowUp", shiftKey: true });
    expect(pickedNames()).toEqual(["b", "c"]);
    fireEvent.keyDown(rowNamed("c"), { key: "End", shiftKey: true });
    expect(pickedNames()).toEqual(["b", "c", "d", "e"]);
    fireEvent.keyDown(rowNamed("e"), { key: "ArrowUp" });
    expect(pickedNames()).toEqual(["d"]);
    fireEvent.keyDown(rowNamed("d"), { key: "a", ctrlKey: true });
    expect(pickedNames()).toEqual(names);
    fireEvent.keyDown(rowNamed("d"), { key: "Escape" });
    expect(pickedNames()).toEqual(["d"]);
    fireEvent.keyDown(rowNamed("d"), { key: "Enter" });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0].name).toBe("d");
  });

  it("drops from the selection the rows a live update removes, and a row replaced under the same name", () => {
    const { rerender } = draw(podsOf(names));
    drag("b", "d");
    expect(pickedNames()).toEqual(["b", "c", "d"]);
    rerender(element(podsOf(names).filter((row) => row.name !== "c")));
    expect(pickedNames()).toEqual(["b", "d"]);
    const replaced = podsOf(names).filter((row) => row.name !== "c");
    replaced[1] = {
      ...replaced[1],
      uid: "other",
      reference: { ...replaced[1].reference!, uid: "other" },
    };
    rerender(element(replaced));
    expect(pickedNames()).toEqual(["d"]);
    rerender(element([]));
    expect(pickedNames()).toEqual([]);
  });

  it("the bar of the selection clears it", () => {
    draw(podsOf(names));
    drag("a", "c");
    const bar = screen.getByRole("group", { name: "Linhas selecionadas" });
    expect(within(bar).getByRole("status").textContent).toBe("3 linhas selecionadas");
    fireEvent.click(within(bar).getByRole("button", { name: "Limpar seleção" }));
    expect(pickedNames()).toEqual([]);
    expect(screen.queryByRole("group", { name: "Linhas selecionadas" })).toBeNull();
  });
});

describe("copying as CSV", () => {
  it("the bar copies the selected rows in the order shown, with the header, as the table shows them", async () => {
    draw([
      rowOf("pod-10", 0, { detail: 'Motivo, "citado"\nem duas linhas' }),
      rowOf("pod-2", 1),
      rowOf("pod-1", 2),
    ]);
    fireEvent.click(within(screen.getByRole("columnheader", { name: "Nome" })).getByRole("button"));
    drag("pod-1", "pod-10");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar como CSV" }));
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toBe(
      [
        "Nome,Namespace,Contexto,Fase,Motivo,Ready,Restarts,Criado",
        "pod-1,team,local,Running,,1/1,2,há 3 min",
        "pod-2,team,local,Running,,1/1,1,há 2 min",
        'pod-10,team,local,Running,"Motivo, ""citado""\nem duas linhas",1/1,0,há 1 min',
      ].join("\r\n"),
    );
    expect(screen.getByRole("status").textContent).toBe("3 linhas copiadas como CSV");
  });

  it("control C on a row copies the selection, or just that row when nothing else is selected", async () => {
    draw(podsOf(["a", "b", "c"]));
    fireEvent.click(rowNamed("a"));
    fireEvent.click(rowNamed("b"), { ctrlKey: true });
    await act(async () => {
      fireEvent.keyDown(rowNamed("b"), { key: "c", ctrlKey: true });
    });
    expect(writeText.mock.calls[0][0].split("\r\n")).toHaveLength(3);
    fireEvent.click(rowNamed("c"));
    await act(async () => {
      fireEvent.keyDown(rowNamed("c"), { key: "C", metaKey: true });
    });
    const second: string = writeText.mock.calls[1][0];
    expect(second.split("\r\n")).toHaveLength(2);
    expect(second).toContain("\r\nc,team");
    expect(screen.getByRole("status").textContent).toBe("1 linha copiada como CSV");
  });

  it("leaves the copy to the browser when the person selected text by hand", async () => {
    draw(podsOf(["a", "b"]));
    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "texto",
      removeAllRanges: () => undefined,
    } as unknown as Selection);
    await act(async () => {
      fireEvent.keyDown(rowNamed("a"), { key: "c", ctrlKey: true });
    });
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies every row of a windowed list on control A, not only the rows that are drawn", async () => {
    const count = VIRTUALIZE_ABOVE + 100;
    draw(podsOf(Array.from({ length: count }, (_, index) => `pod-${index}`)));
    expect(trs().length).toBeLessThan(count);
    fireEvent.keyDown(trs()[0], { key: "a", ctrlKey: true });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar como CSV" }));
    });
    const lines = (writeText.mock.calls[0][0] as string).split("\r\n");
    expect(lines).toHaveLength(count + 1);
    expect(lines[count]).toMatch(/^pod-299,/);
  });

  it("leaves out a hidden column", async () => {
    draw(podsOf(["a", "b"]), { hiddenColumns: ["restarts", "age", "context"] });
    drag("a", "b");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar como CSV" }));
    });
    expect(writeText.mock.calls[0][0].split("\r\n")[0]).toBe("Nome,Namespace,Fase,Motivo,Ready");
  });

  it("never carries a Secret value: the Secret table has no column that could", async () => {
    draw(
      [
        rowOf("db", 0, { status: "TOKEN-NO-STATUS", detail: "TOKEN-NO-DETALHE" }),
        rowOf("api", 1, { status: "TOKEN-NO-STATUS", detail: "TOKEN-NO-DETALHE" }),
      ],
      { kind: "secrets" },
    );
    drag("db", "api");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar como CSV" }));
    });
    const csv = writeText.mock.calls[0][0] as string;
    expect(csv).not.toContain("TOKEN");
    expect(csv.split("\r\n")[0]).toBe("Nome,Namespace,Contexto,Criado");
  });

  it("neutralises a cell a spreadsheet would run", async () => {
    draw([rowOf("a", 0, { detail: '=HYPERLINK("http://x")' }), rowOf("b", 1, { detail: "@cmd" })]);
    drag("a", "b");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar como CSV" }));
    });
    const csv = writeText.mock.calls[0][0] as string;
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(csv).toContain("'@cmd");
  });

  it("falls back to the copy command when the clipboard API refuses, and puts the focus back", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const execCommand = vi.fn(() => true);
    document.execCommand = execCommand;
    draw(podsOf(["a", "b"]));
    drag("a", "b");
    const button = screen.getByRole("button", { name: "Copiar como CSV" });
    button.focus();
    await act(async () => {
      fireEvent.click(button);
    });
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(screen.getByRole("status").textContent).toBe("2 linhas copiadas como CSV");
  });

  it("says so, and claims no copy, when nothing can write to the clipboard", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    document.execCommand = vi.fn(() => false);
    draw(podsOf(["a", "b"]));
    drag("a", "b");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar como CSV" }));
    });
    expect(screen.getByRole("status").textContent).toBe(
      "Não foi possível copiar para a área de transferência. Nada foi alterado.",
    );
    expect(document.querySelector("textarea")).toBeNull();
    expect(pickedNames()).toEqual(["a", "b"]);
  });

  it("works without the clipboard API at all", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    const execCommand = vi.fn(() => true);
    document.execCommand = execCommand;
    draw(podsOf(["a", "b"]));
    drag("a", "b");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copiar como CSV" }));
    });
    expect(execCommand).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toBe("2 linhas copiadas como CSV");
  });

  it("the copied line goes away by itself and with the next selection", async () => {
    vi.useFakeTimers();
    try {
      draw(podsOf(["a", "b", "c"]));
      drag("a", "b");
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Copiar como CSV" }));
      });
      expect(screen.getByRole("status").textContent).toBe("2 linhas copiadas como CSV");
      act(() => void vi.advanceTimersByTime(4100));
      expect(screen.getByRole("status").textContent).toBe("2 linhas selecionadas");
      drag("a", "c");
      expect(screen.getByRole("status").textContent).toBe("3 linhas selecionadas");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads in English: bar, messages and the header of the CSV", async () => {
    draw(podsOf(["a", "b"]), { language: "en" });
    drag("a", "b");
    expect(screen.getByRole("status").textContent).toBe("2 rows selected");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy as CSV" }));
    });
    expect(screen.getByRole("status").textContent).toBe("2 rows copied as CSV");
    expect((writeText.mock.calls[0][0] as string).split("\r\n")[0]).toBe(
      "Name,Namespace,Context,Phase,Reason,Ready,Restarts,Created",
    );
    expect((writeText.mock.calls[0][0] as string).split("\r\n")[1]).toContain("1 min ago");
  });
});
