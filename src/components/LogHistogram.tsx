import { useRef, useState, type KeyboardEvent } from "react";
import { HISTOGRAM_PERIODS, formatClock, type Histogram, type TimeWindow } from "../lib/log-view";
import { useI18n } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";

const PERIOD_LABEL: Record<string, MessageKey> = {
  all: "lp.histAll",
  "60000": "lp.hist1m",
  "300000": "lp.hist5m",
  "900000": "lp.hist15m",
  "3600000": "lp.hist1h",
};

/**
 * Lines over time, in at most 30 bars: the period of the histogram (all the lines, or the last
 * minute to hour before the newest one), one bar per interval and the interval chosen, if any.
 * A bar is a button, so the keyboard reaches it (arrows, Home and End move between bars) and its
 * name has the numbers; the errors are the hatched part of the bar, never only a colour.
 */
export function LogHistogram({
  histogram,
  periodMs,
  onPeriod,
  selected,
  onSelect,
}: {
  histogram: Histogram | null;
  periodMs: number | null;
  onPeriod: (value: number | null) => void;
  selected: TimeWindow | null;
  onSelect: (window: TimeWindow | null) => void;
}) {
  const { t } = useI18n();
  const [focus, setFocus] = useState(0);
  const bars = useRef<(HTMLButtonElement | null)[]>([]);
  const millis = histogram !== null && histogram.width < 1000;
  const clock = (ms: number) => formatClock(ms, millis);

  function move(event: KeyboardEvent, index: number, count: number) {
    const next =
      event.key === "ArrowRight"
        ? Math.min(count - 1, index + 1)
        : event.key === "ArrowLeft"
          ? Math.max(0, index - 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? count - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    setFocus(next);
    bars.current[next]?.focus();
  }

  return (
    <section className="log-hist" aria-label={t("lp.histogram")}>
      <div className="main__filters">
        <label>
          {t("lp.histPeriod")}
          <select
            aria-label={t("lp.histPeriod")}
            value={periodMs === null ? "all" : String(periodMs)}
            onChange={(event) =>
              onPeriod(event.target.value === "all" ? null : Number(event.target.value))
            }
          >
            {HISTOGRAM_PERIODS.map((period) => (
              <option key={String(period)} value={period === null ? "all" : String(period)}>
                {t(PERIOD_LABEL[period === null ? "all" : String(period)])}
              </option>
            ))}
          </select>
        </label>
        {selected && (
          <>
            <span role="status">
              {t("lp.histSelected", { from: clock(selected.from), to: clock(selected.to) })}
            </span>
            <button type="button" className="btn btn--small" onClick={() => onSelect(null)}>
              {t("lp.histClear")}
            </button>
          </>
        )}
      </div>
      {histogram === null ? (
        <p className="muted">{t("lp.histEmpty")}</p>
      ) : (
        <>
          <p className="muted">
            {t("lp.histSummary", {
              count: histogram.inPeriod,
              from: clock(histogram.from),
              to: clock(histogram.to),
              severe: histogram.severe,
            })}
            {histogram.untimed > 0 && ` ${t("lp.histUntimed", { count: histogram.untimed })}`}
            {histogram.outside > 0 && ` ${t("lp.histOutside", { count: histogram.outside })}`}
          </p>
          <div className="log-hist__bars" role="group" aria-label={t("lp.histogram")}>
            {histogram.buckets.map((bucket, index) => {
              const pressed =
                selected !== null &&
                selected.from === bucket.start &&
                selected.to === bucket.end - 1;
              const rest = ((bucket.total - bucket.severe) / histogram.max) * 100;
              const severe = (bucket.severe / histogram.max) * 100;
              return (
                <button
                  key={bucket.start}
                  ref={(node) => {
                    bars.current[index] = node;
                  }}
                  type="button"
                  className="log-hist__bar"
                  aria-pressed={pressed}
                  aria-disabled={bucket.total === 0}
                  tabIndex={index === Math.min(focus, histogram.buckets.length - 1) ? 0 : -1}
                  aria-label={t("lp.histBar", {
                    from: clock(bucket.start),
                    to: clock(bucket.end - 1),
                    count: bucket.total,
                    severe: bucket.severe,
                  })}
                  onFocus={() => setFocus(index)}
                  onKeyDown={(event) => move(event, index, histogram.buckets.length)}
                  onClick={() => {
                    if (bucket.total === 0) return;
                    onSelect(pressed ? null : { from: bucket.start, to: bucket.end - 1 });
                  }}
                >
                  <span className="log-hist__rest" style={{ height: `${rest}%` }} />
                  <span className="log-hist__severe" style={{ height: `${severe}%` }} />
                </button>
              );
            })}
          </div>
          <p className="muted log-hist__axis">
            <span>{clock(histogram.from)}</span>
            <span>{t("lp.histHelp")}</span>
            <span>{clock(histogram.to)}</span>
          </p>
        </>
      )}
    </section>
  );
}
