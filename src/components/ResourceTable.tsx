import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { MISSING, formatRowAge } from "../lib/age";
import { resourceRowKey, type TableRow } from "../lib/resources";
import {
  labelKeyOf,
  tableColumns,
  visibleColumns,
  withLabelColumns,
  type Column,
} from "../lib/columns";
import { writeClipboard } from "../lib/clipboard";
import {
  buildCsv,
  isSortable,
  labelValue,
  nextSort,
  rangeKeys,
  sortRows,
  type CellEnv,
  type SortState,
} from "../lib/list-table";
import type { ConnectionMark, ResourceKind } from "../types";
import { useI18n } from "../lib/i18n-context";
import { ROW_HEIGHTS } from "../lib/density";
import { useRowHeight } from "../lib/density-context";
import { sortIcon } from "../lib/icons";
import { ConnectionBadge } from "./ConnectionBadge";
import { Icon } from "./Icon";
import { ReasonText } from "./ReasonText";
import { StatusPill } from "./StatusPill";
import "./ResourceTable.css";

/** Kinds whose summary is long enough to wrap; the full text stays in the title. */
const WRAPPED_DETAIL: ResourceKind[] = [
  "persistentvolumeclaims",
  "persistentvolumes",
  "storageclasses",
  "horizontalpodautoscalers",
  "poddisruptionbudgets",
  "roles",
  "clusterroles",
  "rolebindings",
  "clusterrolebindings",
  "events",
  "customresourcedefinitions",
  "ingressclasses",
  "runtimeclasses",
  "csidrivers",
  "csinodes",
  "volumeattachments",
  "leases",
  "limitranges",
  "resourcequotas",
  "podtemplates",
  "certificatesigningrequests",
  "validatingwebhookconfigurations",
  "mutatingwebhookconfigurations",
  "validatingadmissionpolicies",
  "validatingadmissionpolicybindings",
];

/** Placeholder rows: enough to fill a tall window; the box clips what does not fit. */
export const SKELETON_ROWS = 30;

/** Above this many rows only the ones near the viewport are in the DOM. */
export const VIRTUALIZE_ABOVE = 200;
/** Height of a windowed row in the default density; the density in use decides (`useRowHeight`), and the CSS pins the same value (`--row-h`) so the arithmetic is exact. */
export const VIRTUAL_ROW_HEIGHT = ROW_HEIGHTS.compact;
const OVERSCAN = 12;
/** Used while the container has no measurable height yet (first paint, test renderers). */
const FALLBACK_VIEWPORT = 600;
const NO_COLUMNS: readonly string[] = [];
const NO_LABELS: Record<string, string> = {};
const NO_MARKS: Record<string, ConnectionMark> = {};
const NO_KEYS: ReadonlySet<string> = new Set();
/** How long the "copied" line stays after a copy. */
const NOTICE_MS = 4000;
/** Pixels the drag scrolls per tick while the pointer is at the edge of the list, and the edge size. */
const DRAG_SCROLL_STEP = 24;
const DRAG_EDGE = 24;
const DRAG_TICK_MS = 40;

type Props = {
  /** A catalog kind, or "custom" for the instances of a custom resource type. */
  kind: ResourceKind | "custom";
  /** Custom listings only: every resolved API is cluster-scoped, so there is no namespace column. */
  clusterWide?: boolean;
  rows: TableRow[];
  loading: boolean;
  /** Epoch milliseconds when the rows were fetched; ages are measured from it. */
  fetchedAt: number | null;
  now: number;
  contextLabels?: Record<string, string>;
  /** Colour and favourite of the contexts that have one, by connection id. */
  contextMarks?: Record<string, ConnectionMark>;
  onOpen?: (row: TableRow) => void;
  /** CRD rows only: lists the instances of the type the row defines. */
  onInstances?: (row: TableRow) => void;
  /** Ids of the columns the user hid for this table (preferences); the name always stays. */
  hiddenColumns?: readonly string[];
  /** Label keys the user chose to show as columns; kept in memory, per table. */
  labelColumns?: readonly string[];
};

export function ResourceTable({
  kind,
  clusterWide = false,
  rows,
  loading,
  fetchedAt,
  now,
  contextLabels = NO_LABELS,
  contextMarks = NO_MARKS,
  onOpen,
  onInstances,
  hiddenColumns = NO_COLUMNS,
  labelColumns = NO_COLUMNS,
}: Props) {
  const { t, tb, language } = useI18n();
  const rowHeight = useRowHeight();
  // `selected` is the active row (the focus and aria-current); `picked` is every selected row.
  const [selected, setSelected] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(NO_KEYS);
  const anchor = useRef<string | null>(null);
  const [sortState, setSortState] = useState<{ kind: string; sort: SortState }>({
    kind,
    sort: null,
  });
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; count: number } | null>(null);
  const suppressClick = useRef(false);
  const dragCleanup = useRef<(() => void) | null>(null);
  const rowElements = useRef(new Map<string, HTMLTableRowElement>());
  const wrap = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(FALLBACK_VIEWPORT);
  const virtual = !loading && rows.length > VIRTUALIZE_ABOVE;
  const measureViewport = useCallback(() => {
    const height = wrap.current?.clientHeight ?? 0;
    setViewportHeight(height > 0 ? height : FALLBACK_VIEWPORT);
  }, []);
  useLayoutEffect(() => {
    if (!virtual || !wrap.current) return;
    measureViewport();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureViewport);
    observer.observe(wrap.current);
    return () => observer.disconnect();
  }, [virtual, measureViewport]);
  // A windowed row that gets the keyboard focus is rendered by the scroll that brought it in.
  useEffect(() => {
    const key = pendingFocus.current;
    if (key === null) return;
    const element = rowElements.current.get(key);
    if (element) {
      pendingFocus.current = null;
      element.focus();
    }
  });
  // The selection is the object's identity (UID included): when live updates remove it, or replace
  // it with an object of the same name and another UID, nothing stays selected by accident.
  useEffect(() => {
    if (loading || (selected === null && picked.size === 0)) return;
    const present = new Set(rows.flatMap((row) => resourceRowKey(row) ?? []));
    if (selected !== null && !present.has(selected)) setSelected(null);
    if ([...picked].some((key) => !present.has(key)))
      setPicked(new Set([...picked].filter((key) => present.has(key))));
    if (anchor.current !== null && !present.has(anchor.current)) anchor.current = null;
  }, [rows, loading, selected, picked]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  // A drag in progress ends with the table.
  useEffect(() => () => dragCleanup.current?.(), []);
  const showReadiness = kind === "statefulsets" || kind === "replicasets" || kind === "daemonsets";
  const columns = visibleColumns(
    withLabelColumns(tableColumns(kind, clusterWide, Boolean(onInstances)), labelColumns),
    hiddenColumns,
  );
  const sort = sortState.kind === kind ? sortState.sort : null;
  // The age is sorted by seconds and never by its text, so the clock is not part of the key.
  const sortEnv = useMemo<CellEnv>(
    () => ({ tb, contextLabels, language, fetchedAt: null, now: 0 }),
    [tb, contextLabels, language],
  );
  const columnSignature = columns.map((column) => column.id).join(",");
  const ordered = useMemo(
    () => sortRows(rows, sort, columns, sortEnv),
    // `columns` is rebuilt on every render; its ids are what a sort depends on.
    [rows, sort, columnSignature, sortEnv],
  );
  const orderedKeys = useMemo(() => ordered.flatMap((row) => resourceRowKey(row) ?? []), [ordered]);
  const latest = useRef({ orderedKeys, ordered });
  latest.current = { orderedKeys, ordered };
  // Fixed columns plus room for the name; the wrapper scrolls if the window is narrower.
  const minWidth = 180 + columns.reduce((sum, column) => sum + (column.width ?? 0), 0);

  /** One row selected, the others not; it is also where a range starts. */
  function chooseOnly(key: string | null) {
    setSelected(key);
    setPicked(key === null ? NO_KEYS : new Set([key]));
    anchor.current = key;
    setNotice(null);
  }

  /** The range from the anchor to `key`, in the order shown; the anchor stays where it was. */
  function chooseRange(key: string) {
    const from = anchor.current ?? selected ?? key;
    anchor.current = from;
    setSelected(key);
    setPicked(new Set(rangeKeys(latest.current.orderedKeys, from, key)));
    setNotice(null);
  }

  async function copyRows(keys: ReadonlySet<string>) {
    const chosen = latest.current.ordered.filter((row) => {
      const key = resourceRowKey(row);
      return key !== null && keys.has(key);
    });
    if (chosen.length === 0) return;
    const env: CellEnv = { tb, contextLabels, language, fetchedAt, now };
    try {
      await writeClipboard(buildCsv(columns, chosen, env));
      setNotice({ ok: true, count: chosen.length });
    } catch {
      setNotice({ ok: false, count: chosen.length });
    }
  }

  function onRowClick(event: MouseEvent, key: string) {
    if (suppressClick.current) return;
    if (event.shiftKey) chooseRange(key);
    else if (event.ctrlKey || event.metaKey) {
      const next = new Set(picked);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      setPicked(next);
      setSelected(next.has(key) ? key : (Array.from(next).pop() ?? null));
      anchor.current = key;
      setNotice(null);
    } else chooseOnly(key);
  }

  /**
   * Dragging from a row to others selects every row between them, in the order shown, even past
   * the edge of the list: at the edge it scrolls. The drag follows the pointer by the row under it
   * (or the nearest row inside the list), so it works the same with the windowed rows.
   */
  function onRowMouseDown(event: MouseEvent, key: string) {
    if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey) return;
    if ((event.target as Element).closest("button, a, input, select, textarea")) return;
    dragCleanup.current?.();
    const pointer = { x: event.clientX, y: event.clientY };
    let moved = false;
    let last = key;
    const follow = () => {
      const container = wrap.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const top =
        rect.top + (container.querySelector("thead")?.getBoundingClientRect().height ?? 0);
      const y = Math.min(Math.max(pointer.y, top + 1), rect.bottom - 1);
      const target = document
        .elementFromPoint(rect.left + rect.width / 2, y)
        ?.closest<HTMLElement>("tr[data-resource-key]")?.dataset.resourceKey;
      if (!target) return;
      if (target !== key) moved = true;
      if (!moved) return;
      last = target;
      setDragging(true);
      window.getSelection()?.removeAllRanges();
      setSelected(target);
      setPicked(new Set(rangeKeys(latest.current.orderedKeys, key, target)));
      anchor.current = key;
      setNotice(null);
    };
    const onMove = (move: globalThis.MouseEvent) => {
      pointer.x = move.clientX;
      pointer.y = move.clientY;
      follow();
    };
    const timer = setInterval(() => {
      const container = wrap.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const header = container.querySelector("thead")?.getBoundingClientRect().height ?? 0;
      if (pointer.y < rect.top + header + DRAG_EDGE) container.scrollTop -= DRAG_SCROLL_STEP;
      else if (pointer.y > rect.bottom - DRAG_EDGE) container.scrollTop += DRAG_SCROLL_STEP;
      else return;
      follow();
    }, DRAG_TICK_MS);
    const end = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", end);
      clearInterval(timer);
      dragCleanup.current = null;
      setDragging(false);
      if (moved) {
        // The row that started the drag may have left the window by scrolling: the keyboard (a
        // copy, for one) goes on from the row the drag ended on.
        pendingFocus.current = last;
        // The click that follows a drag must not collapse what the drag selected.
        suppressClick.current = true;
        setTimeout(() => (suppressClick.current = false), 0);
      }
    };
    dragCleanup.current = end;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", end);
  }

  function onRowKey(event: KeyboardEvent, key: string, row: TableRow) {
    const command = event.ctrlKey || event.metaKey;
    if (command && event.key.toLowerCase() === "a") {
      event.preventDefault();
      setPicked(new Set(latest.current.orderedKeys));
      setSelected(key);
      anchor.current = latest.current.orderedKeys[0] ?? key;
      setNotice(null);
    } else if (command && event.key.toLowerCase() === "c") {
      // A text the person selected by hand is theirs to copy.
      if (window.getSelection()?.toString()) return;
      event.preventDefault();
      void copyRows(picked.has(key) ? picked : new Set([key]));
    } else if (event.key === "Escape" && picked.size > 1) {
      event.preventDefault();
      chooseOnly(key);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      chooseOnly(key);
      if (event.key === "Enter") onOpen?.(row);
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const keys = latest.current.orderedKeys;
      const index = keys.indexOf(key);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? keys.length - 1
            : Math.max(0, Math.min(keys.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
      if (event.shiftKey) {
        anchor.current = anchor.current ?? key;
        chooseRange(keys[next]);
      } else chooseOnly(keys[next]);
      pendingFocus.current = keys[next];
      if (virtual)
        scrollRowIntoView(ordered.findIndex((item) => resourceRowKey(item) === keys[next]));
      else rowElements.current.get(keys[next])?.focus();
    }
  }

  /** Moves the scroll just enough to bring row `index` of the full list into view. */
  function scrollRowIntoView(index: number) {
    const container = wrap.current;
    if (!container || index < 0) return;
    const header = container.querySelector("thead")?.getBoundingClientRect().height ?? 0;
    const top = index * rowHeight;
    const visible = Math.max(rowHeight, viewportHeight - header);
    let next = container.scrollTop;
    if (top < next) next = top;
    else if (top + rowHeight > next + visible) next = top + rowHeight - visible;
    if (next !== container.scrollTop) container.scrollTop = next;
    setScrollTop(next);
  }

  /** A label column's header is the label key itself; the others are translated. */
  function headerText(column: Column): string {
    return labelKeyOf(column.id) !== null ? column.label : tb(column.label);
  }

  function renderCell(column: Column, row: TableRow, key: string | null, fullName: string | null) {
    const labelKey = labelKeyOf(column.id);
    if (labelKey !== null) {
      const value = labelValue(row, labelKey);
      return (
        <td className="resource-table__mono resource-table__label" title={value ?? undefined}>
          {value ?? MISSING}
        </td>
      );
    }
    switch (column.id) {
      case "name":
        return (
          <td className="resource-table__mono resource-table__link" title={fullName ?? undefined}>
            {row.name ?? MISSING}
          </td>
        );
      case "namespace":
        return (
          <td className="resource-table__mono" title={row.namespace ?? undefined}>
            {row.namespace ?? MISSING}
          </td>
        );
      case "context":
        return (
          <td title={contextLabels[row.context] ?? row.context}>
            {contextLabels[row.context] ?? row.context}
            {contextMarks[row.context] && (
              <>
                {" "}
                <ConnectionBadge mark={contextMarks[row.context]} />
              </>
            )}
          </td>
        );
      case "status":
        return (
          <td>
            <StatusPill status={row.status} />
          </td>
        );
      case "reason":
        return (
          <td>
            <ReasonText reason={row.detail} />
          </td>
        );
      case "ready":
        // Pods keep Ready beside their phase; the workloads with replicas show it as their status.
        return showReadiness ? (
          <td>{row.ready ?? MISSING}</td>
        ) : (
          <td className="resource-table__num">{row.ready ?? MISSING}</td>
        );
      case "restarts":
        return (
          <td className={`resource-table__num${row.restarts ? " resource-table__num--warn" : ""}`}>
            {row.restarts ?? MISSING}
          </td>
        );
      case "detail":
        return (
          <td
            className={`resource-table__mono${kind === "custom" || WRAPPED_DETAIL.includes(kind) ? " resource-table__wrap-text" : ""}`}
            title={row.detail === null ? undefined : tb(row.detail)}
          >
            {row.detail === null ? MISSING : tb(row.detail)}
          </td>
        );
      case "age":
        return <td>{formatRowAge(row.ageSeconds, fetchedAt, now, language)}</td>;
      case "actions":
        return (
          <td>
            {key !== null && (
              <button
                type="button"
                className="btn btn--small"
                aria-label={t("rt.instancesOf", { name: row.name ?? "" })}
                onClick={(event) => {
                  event.stopPropagation();
                  onInstances?.(row);
                }}
                onDoubleClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
              >
                {t("rt.instances")}
              </button>
            )}
          </td>
        );
    }
  }

  const first = virtual ? Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN) : 0;
  const last = virtual
    ? Math.min(ordered.length, Math.ceil((scrollTop + viewportHeight) / rowHeight) + OVERSCAN)
    : ordered.length;
  const shown = virtual ? ordered.slice(first, last) : ordered;
  const selectionText =
    notice === null
      ? t("rt.selected", { count: picked.size })
      : notice.ok
        ? t("rt.copied", { count: notice.count })
        : t("rt.copyFailed");

  function spacer(height: number, id: string) {
    return height > 0 ? (
      <tr aria-hidden="true" className="resource-table__spacer" key={id} style={{ height }}>
        <td colSpan={columns.length} />
      </tr>
    ) : null;
  }

  return (
    <div className="resource-table__area">
      <div
        className={`resource-table__wrap${dragging ? " resource-table__wrap--dragging" : ""}`}
        ref={wrap}
        data-busy={loading ? "" : undefined}
        onScroll={virtual ? (event) => setScrollTop(event.currentTarget.scrollTop) : undefined}
      >
        <table
          className={`resource-table${virtual ? " resource-table--virtual" : ""}`}
          aria-busy={loading}
          aria-rowcount={virtual ? ordered.length + 1 : undefined}
          style={{ minWidth }}
        >
          <caption className="sr-only">{t("rt.caption")}</caption>
          <colgroup>
            {columns.map((column) => (
              <col key={column.id} style={column.width ? { width: column.width } : undefined} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.id}
                  scope="col"
                  aria-sort={
                    sort?.column === column.id
                      ? sort.direction === "asc"
                        ? "ascending"
                        : "descending"
                      : undefined
                  }
                >
                  {isSortable(column.id) ? (
                    <button
                      type="button"
                      className="resource-table__sort"
                      title={t("rt.sortBy", { column: headerText(column) })}
                      onClick={() => setSortState({ kind, sort: nextSort(sort, column.id) })}
                    >
                      {headerText(column)}
                      <span className="resource-table__sort-mark" aria-hidden="true">
                        {sort?.column === column.id && (
                          <Icon name={sortIcon(sort.direction)} size={12} />
                        )}
                      </span>
                    </button>
                  ) : (
                    headerText(column)
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading
              ? Array.from({ length: SKELETON_ROWS }, (_, index) => (
                  <tr key={index} className="resource-table__skeleton" aria-hidden="true">
                    {columns.map((column) => (
                      <td key={column.id}>
                        <span className="skeleton" />
                      </td>
                    ))}
                  </tr>
                ))
              : [
                  virtual ? spacer(first * rowHeight, "top") : null,
                  ...shown.map((row, offset) => {
                    const index = first + offset;
                    const key = resourceRowKey(row);
                    const isSelected = key !== null && picked.has(key);
                    const isActive = key !== null && key === selected;
                    const fullName = row.namespace
                      ? `${row.namespace}/${row.name ?? ""}`
                      : row.name;
                    return (
                      <tr
                        key={key ?? `incomplete-${index}`}
                        ref={(element) => {
                          if (key) {
                            if (element) rowElements.current.set(key, element);
                            else rowElements.current.delete(key);
                          }
                        }}
                        data-resource-key={key ?? undefined}
                        aria-rowindex={virtual ? index + 2 : undefined}
                        className="resource-table__row"
                        data-selected={isSelected || undefined}
                        aria-current={isActive || undefined}
                        aria-disabled={key === null || undefined}
                        tabIndex={key === null ? undefined : 0}
                        onClick={key === null ? undefined : (event) => onRowClick(event, key)}
                        onMouseDown={
                          key === null ? undefined : (event) => onRowMouseDown(event, key)
                        }
                        onDoubleClick={
                          key === null
                            ? undefined
                            : () => {
                                chooseOnly(key);
                                onOpen?.(row);
                              }
                        }
                        onKeyDown={key === null ? undefined : (event) => onRowKey(event, key, row)}
                      >
                        {columns.map((column) => (
                          <Fragment key={column.id}>
                            {renderCell(column, row, key, fullName)}
                          </Fragment>
                        ))}
                      </tr>
                    );
                  }),
                  virtual ? spacer((ordered.length - last) * rowHeight, "bottom") : null,
                ]}
          </tbody>
        </table>
      </div>
      {(picked.size > 1 || notice !== null) && (
        <div className="resource-table__selection" role="group" aria-label={t("rt.selectionBar")}>
          <span role="status" className="resource-table__selection-text">
            {selectionText}
          </span>
          <button type="button" className="btn btn--small" onClick={() => void copyRows(picked)}>
            <Icon name="copy" size={14} />
            {t("rt.copyCsv")}
          </button>
          <button type="button" className="btn btn--small" onClick={() => chooseOnly(null)}>
            {t("rt.clearSelection")}
          </button>
        </div>
      )}
    </div>
  );
}
