import { useDeferredValue, useMemo, useState } from "react";
import type { DiscoveredSources, LogSource, LogViewLine, ResourceRef } from "../types";
import { invokeCommand } from "../lib/ipc";
import { LOG_LABELS, MAX_LOG_SOURCES, formatLogLine } from "../lib/logs-contract";
import { useLogs } from "../lib/use-logs";
import {
  LEVEL_KEYS,
  MAX_LOG_QUERY,
  applyLogFilter,
  buildHistogram,
  buildLogFilter,
  countLevels,
  filterLevels,
  filterWindow,
  formatClock,
  type LevelKey,
  type LogFilterIssue,
  type TimeWindow,
} from "../lib/log-view";
import { LogHistogram } from "./LogHistogram";
import { LogOutput } from "./LogOutput";
import { isKnownBackendText } from "../lib/backend-messages";
import { useI18n, type Said } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";

const SINCE: { label: MessageKey; seconds: number | null }[] = [
  { label: "lp.sinceNone", seconds: null },
  { label: "lp.since5m", seconds: 300 },
  { label: "lp.since15m", seconds: 900 },
  { label: "lp.since1h", seconds: 3600 },
  { label: "lp.since6h", seconds: 21600 },
  { label: "lp.since24h", seconds: 86400 },
];

const ROLE: Record<"container" | "init" | "ephemeral", MessageKey> = {
  container: "lp.roleContainer",
  init: "lp.roleInit",
  ephemeral: "lp.roleEphemeral",
};
/** Same bound as the backend's export: more than the buffers ever hold. */
const MAX_EXPORT_CHARS = 8 * 1024 * 1024;

const key = (uid: string, container: string) => JSON.stringify([uid, container]);

/**
 * Logs of the Pod this tab is bound to, or of the Pods of the workload it is bound to: choose
 * the origins (up to eight containers), read them together, filter, pause the screen and export
 * what is shown. Memory only, bounded, read only; nothing is written to disk but by the export.
 */
export function LogPanel({
  contextLabel,
  discovered,
  loading,
  error,
  onLoadSources,
}: {
  reference: ResourceRef;
  contextLabel: string;
  discovered: DiscoveredSources | null;
  loading: boolean;
  error: string | null;
  onLoadSources: () => void;
}) {
  const { t, tb, say } = useI18n();
  const { view, start, stop } = useLogs();
  // What the user chose, valid only for the list of sources it was chosen from.
  const [choice, setChoice] = useState<{ from: DiscoveredSources | null; set: Set<string> } | null>(
    null,
  );
  const [tail, setTail] = useState(200);
  const [since, setSince] = useState<number | null>(null);
  const [previous, setPrevious] = useState(false);
  const [timestamps, setTimestamps] = useState(false);
  const [filter, setFilter] = useState("");
  const [useRegex, setUseRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [invert, setInvert] = useState(false);
  const [hidden, setHidden] = useState<ReadonlySet<LevelKey>>(new Set());
  const [periodMs, setPeriodMs] = useState<number | null>(null);
  const [slice, setSlice] = useState<TimeWindow | null>(null);
  const [aligned, setAligned] = useState(true);
  const [frozen, setFrozen] = useState<{ lines: typeof view.lines; total: number } | null>(null);
  const [exported, setExported] = useState<Said | null>(null);
  const running = view.state === "connecting" || view.state === "streaming";
  const tailValid = Number.isInteger(tail) && tail >= 1 && tail <= 5000;

  const origins = useMemo(
    () =>
      (discovered?.pods ?? []).flatMap((pod) =>
        pod.containers.map((container) => ({ pod, container })),
      ),
    [discovered],
  );
  // Until the user chooses, the first container of each Pod (up to the limit).
  const chosen = useMemo(
    () =>
      choice && choice.from === discovered
        ? choice.set
        : new Set(
            (discovered?.pods ?? [])
              .filter((pod) => pod.containers.length > 0)
              .slice(0, MAX_LOG_SOURCES)
              .map((pod) => key(pod.reference.uid, pod.containers[0].name)),
          ),
    [choice, discovered],
  );
  const selected = origins.filter(({ pod, container }) =>
    chosen.has(key(pod.reference.uid, container.name)),
  );

  const shown = frozen?.lines ?? view.lines;
  // The box is read after the keystroke that changed it, so typing never waits for the lines.
  const query = useDeferredValue(filter);
  const logFilter = useMemo(
    () => buildLogFilter({ query, regex: useRegex, caseSensitive, invert }),
    [query, useRegex, caseSensitive, invert],
  );
  // Text, then level, then the histogram's period or the interval chosen in it: each stage reads
  // the output of the one before, and a line is read for level and time only once.
  const byText = useMemo(
    () => applyLogFilter(shown, view.sources, logFilter),
    [shown, view.sources, logFilter],
  );
  const levelCounts = useMemo(() => countLevels(byText.lines), [byText]);
  const byLevel = useMemo(() => filterLevels(byText.lines, hidden), [byText, hidden]);
  const histogram = useMemo(() => buildHistogram(byLevel, periodMs), [byLevel, periodMs]);
  const window: TimeWindow | null =
    slice ?? (periodMs !== null && histogram ? { from: histogram.from, to: histogram.to } : null);
  const visible = useMemo(() => filterWindow(byLevel, window), [byLevel, window]);
  const bufferedCount = useMemo(() => shown.filter((item) => !item.end).length, [shown]);
  const visibleCount = useMemo(() => visible.filter((item) => !item.end).length, [visible]);
  const searching = filter.trim() !== "" && byText.issue === null;
  const narrowed = searching || hidden.size > 0 || window !== null;
  const sinceFreeze = frozen ? view.total - frozen.total : 0;
  const issue = byText.issue;
  const sourceOf = (item: LogViewLine) => view.sources[item.src];

  /** The words of the marker where an origin's stream stopped. */
  function endText(item: LogViewLine): string {
    const origin = sourceOf(item);
    const name = origin ? `${origin.namespace}/${origin.pod}/${origin.container}` : "origem?";
    const state = item.end?.state ?? "stopped";
    const reason = item.end?.message ? ` · ${tb(item.end.message)}` : "";
    return `${t("lp.endMarker", { origin: name, state: tb(LOG_LABELS[state]) })}${reason}`;
  }
  /** Why the box was not applied, in words; a long expression is shortened like the list's. */
  function issueReason(found: LogFilterIssue, typed: string): string {
    if (found.code === "budget") return t("lp.issueBudget");
    const chars = Array.from(typed);
    const term = chars.length > 40 ? `${chars.slice(0, 40).join("")}…` : typed;
    return t(`filter.issue.${found.code}`, { term: `/${term}/`, position: found.position });
  }
  const lineText = (item: LogViewLine) =>
    item.end ? `── ${endText(item)} ──` : formatLogLine(item, view.sources);

  function toggle(uid: string, container: string, on: boolean) {
    const next = new Set(chosen);
    if (on) next.add(key(uid, container));
    else next.delete(key(uid, container));
    setChoice({ from: discovered, set: next });
  }

  async function exportLines() {
    setExported(null);
    const rows = visible.map(lineText);
    const body = rows.join("\n") + (rows.length > 0 ? "\n" : "");
    // What else narrows the lines is said in the file too, so it never reads as the whole log.
    const narrows: string[] = [];
    if (searching && useRegex) narrows.push(t("lp.exportRegex"));
    if (searching && caseSensitive) narrows.push(t("lp.exportCase"));
    if (searching && invert) narrows.push(t("lp.exportInvert"));
    if (hidden.size > 0)
      narrows.push(
        t("lp.exportLevels", {
          levels: LEVEL_KEYS.filter((key) => !hidden.has(key))
            .map((key) => t(`lp.level.${key}`))
            .join(", "),
        }),
      );
    if (window)
      narrows.push(
        t("lp.exportPeriod", {
          from: formatClock(window.from, true),
          to: formatClock(window.to, true),
        }),
      );
    const content =
      `${t("lp.exportHeader", { context: contextLabel })}\n` +
      `# ${t("lp.exportCount", { count: visibleCount })}${searching ? ` ${t("lp.exportFilter", { filter: filter.trim() })}` : ""}\n` +
      (narrows.length > 0 ? `${t("lp.exportFilters", { filters: narrows.join("; ") })}\n` : "") +
      body;
    if (content.length > MAX_EXPORT_CHARS) {
      setExported({ key: "lp.exportTooBig" });
      return;
    }
    try {
      const name = await invokeCommand("export_logs", { content });
      setExported(name ? { key: "lp.exportedTo", params: { name } } : { key: "lp.exportCanceled" });
    } catch (failure) {
      setExported(
        typeof failure === "string" && isKnownBackendText(failure)
          ? failure
          : { key: "lp.exportFailed" },
      );
    }
  }

  const sourceName = (source: LogSource) => `${source.namespace}/${source.pod}/${source.container}`;

  return (
    <section aria-label={t("lp.label")}>
      <h2>{t("lp.title")}</h2>
      <p>{t("lp.help", { context: contextLabel })}</p>
      <button type="button" className="btn" disabled={loading || running} onClick={onLoadSources}>
        {loading ? t("lp.searching") : t("lp.loadSources")}
      </button>
      {error && <p role="alert">{tb(error)}</p>}
      {discovered?.note && <p>{tb(discovered.note)}</p>}
      {discovered?.truncated && <p role="alert">{t("lp.morePods")}</p>}
      {discovered && origins.length === 0 && !discovered.note && <p>{t("lp.noPods")}</p>}
      {origins.length > 0 && (
        <>
          <fieldset disabled={running}>
            <legend>{t("lp.sources", { count: selected.length, max: MAX_LOG_SOURCES })}</legend>
            {origins.map(({ pod, container }) => {
              const id = key(pod.reference.uid, container.name);
              const on = chosen.has(id);
              return (
                <label key={id} style={{ display: "block" }}>
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={!on && selected.length >= MAX_LOG_SOURCES}
                    onChange={(event) =>
                      toggle(pod.reference.uid, container.name, event.target.checked)
                    }
                  />
                  {pod.reference.namespace}/{pod.reference.name}/{container.name} (
                  {t(ROLE[container.kind])})
                </label>
              );
            })}
          </fieldset>
          <div className="main__filters">
            <label>
              {t("lp.tail")}
              <input
                type="number"
                aria-label={t("lp.tail")}
                min={1}
                max={5000}
                value={tail}
                disabled={running}
                onChange={(event) => setTail(Number(event.target.value))}
              />
            </label>
            <label>
              {t("lp.period")}
              <select
                aria-label={t("lp.period")}
                value={since ?? ""}
                disabled={running}
                onChange={(event) =>
                  setSince(event.target.value === "" ? null : Number(event.target.value))
                }
              >
                {SINCE.map((option) => (
                  <option key={option.label} value={option.seconds ?? ""}>
                    {t(option.label)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={previous}
                disabled={running}
                onChange={(event) => setPrevious(event.target.checked)}
              />
              {t("lp.previous")}
            </label>
            <label>
              <input
                type="checkbox"
                checked={timestamps}
                disabled={running}
                onChange={(event) => setTimestamps(event.target.checked)}
              />
              Timestamps
            </label>
          </div>
          {!tailValid && <p role="alert">{t("lp.tailInvalid")}</p>}
          <button
            type="button"
            className="btn"
            disabled={running || selected.length === 0 || !tailValid}
            onClick={() => {
              setFrozen(null);
              setExported(null);
              setSlice(null);
              void start({
                sources: selected.map(({ pod, container }) => ({
                  reference: pod.reference,
                  container: container.name,
                })),
                tailLines: tail,
                sinceSeconds: since,
                previous,
                timestamps,
              });
            }}
          >
            {t("lp.read")}
          </button>
          <button type="button" className="btn" disabled={!running} onClick={stop}>
            {t("lp.stop")}
          </button>
          <p role="status" aria-label={t("lp.stateLabel")}>
            {tb(LOG_LABELS[view.state])}
            {view.message ? " · " + say(view.message) : ""}
            {view.state !== "idle" && view.state !== "connecting"
              ? ` · ${t("lp.lines", { count: bufferedCount })}`
              : ""}
          </p>
          {view.sources.length > 0 && (
            <table aria-label={t("lp.sourceStates")}>
              <thead>
                <tr>
                  <th>{t("lp.source")}</th>
                  <th>{t("lp.state")}</th>
                  <th>{t("lp.reconnects")}</th>
                </tr>
              </thead>
              <tbody>
                {view.sources.map((source) => {
                  const state = view.sourceStates[source.index];
                  return (
                    <tr key={source.index}>
                      <td>{sourceName(source)}</td>
                      <td>
                        {tb(LOG_LABELS[state?.state ?? "connecting"])}
                        {state?.message ? " · " + tb(state.message) : ""}
                      </td>
                      <td>{state?.reconnects ?? 0}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {view.lost > 0 && <p role="alert">{t("lp.lost", { count: view.lost })}</p>}
          {view.truncated > 0 && <p role="alert">{t("lp.truncated", { count: view.truncated })}</p>}
          <div className="main__filters">
            <label>
              {t("lp.filter")}
              <input
                type="search"
                aria-label={t("lp.filter")}
                value={filter}
                maxLength={MAX_LOG_QUERY}
                aria-invalid={issue !== null}
                aria-describedby={issue ? "lp-filter-issue" : undefined}
                onChange={(event) => setFilter(event.target.value)}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={useRegex}
                onChange={(event) => setUseRegex(event.target.checked)}
              />
              {t("lp.regex")}
            </label>
            <label>
              <input
                type="checkbox"
                checked={caseSensitive}
                onChange={(event) => setCaseSensitive(event.target.checked)}
              />
              {t("lp.caseSensitive")}
            </label>
            <label>
              <input
                type="checkbox"
                checked={invert}
                onChange={(event) => setInvert(event.target.checked)}
              />
              {t("lp.invert")}
            </label>
            <label>
              <input
                type="checkbox"
                checked={aligned}
                onChange={(event) => setAligned(event.target.checked)}
              />
              {t("lp.align")}
            </label>
            <button
              type="button"
              className="btn btn--small"
              onClick={() => setFrozen(frozen ? null : { lines: view.lines, total: view.total })}
              disabled={view.state === "idle" && view.lines.length === 0}
            >
              {frozen ? t("lp.resume") : t("lp.pause")}
            </button>
            <button
              type="button"
              className="btn btn--small"
              disabled={visibleCount === 0}
              onClick={() => void exportLines()}
            >
              {t("lp.export")}
            </button>
          </div>
          {issue && (
            <p id="lp-filter-issue" role="alert">
              {t("lp.filterNotApplied", { reason: issueReason(issue, filter) })}
            </p>
          )}
          <fieldset className="log-levels">
            <legend>{t("lp.levels")}</legend>
            {LEVEL_KEYS.map((key) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={!hidden.has(key)}
                  onChange={(event) => {
                    const next = new Set(hidden);
                    if (event.target.checked) next.delete(key);
                    else next.add(key);
                    setHidden(next);
                  }}
                />
                {t("lp.levelCount", { label: t(`lp.level.${key}`), count: levelCounts[key] })}
              </label>
            ))}
            {hidden.size > 0 && (
              <button type="button" className="btn btn--small" onClick={() => setHidden(new Set())}>
                {t("lp.levelsAll")}
              </button>
            )}
          </fieldset>
          <LogHistogram
            histogram={histogram}
            periodMs={periodMs}
            onPeriod={(value) => {
              setPeriodMs(value);
              setSlice(null);
            }}
            selected={slice}
            onSelect={setSlice}
          />
          <p>
            {t("lp.filterNote")}
            {narrowed
              ? ` · ${t("lp.filtered", { shown: visibleCount, total: bufferedCount })}`
              : ""}
            .{frozen ? ` ${t("lp.paused", { count: sinceFreeze })}` : ""}
          </p>
          <p className="muted">
            {t("lp.levelsNote")}
            {useRegex ? ` ${t("lp.regexNote")}` : ""}
          </p>
          {exported && <p role="status">{say(exported)}</p>}
          <LogOutput
            lines={visible}
            sources={view.sources}
            aligned={aligned}
            follow={!frozen}
            endText={endText}
          />
        </>
      )}
    </section>
  );
}
