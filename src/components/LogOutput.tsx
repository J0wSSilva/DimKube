import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LogSource, LogViewLine } from "../types";
import { lineInfo, type LogLevel } from "../lib/log-view";
import { LOG_DEFAULT_VIEWPORT, LOG_ROW_HEIGHT, visibleRange } from "../lib/virtual-window";
import { useI18n } from "../lib/i18n-context";

/** Widest the origin column grows to, in characters; a longer name is cut and kept in the title. */
const MAX_ORIGIN_CHARS = 48;
/** The longest level tag ("DEBUG", "FATAL", "ERROR", "TRACE", "AVISO"). */
const LEVEL_CHARS = 5;

const originName = (source: LogSource | undefined) =>
  source ? `${source.namespace}/${source.pod}/${source.container}` : "origem?";

/**
 * The rows of the log, drawn as a window: only the rows in view and a few around them exist in the
 * page, whatever the number of lines (at most 5 000), so a fast stream never freezes the screen.
 * Each row has its origin, its level as a word (never only a colour) and the message; with
 * `aligned` the origin and the level take fixed columns so the messages start at the same place.
 * The text of the rows is text: nothing in a line is ever read as markup.
 */
export function LogOutput({
  lines,
  sources,
  aligned,
  follow,
  endText,
}: {
  lines: readonly LogViewLine[];
  sources: readonly LogSource[];
  aligned: boolean;
  /** Keep the newest row in view while lines arrive (the screen is not paused). */
  follow: boolean;
  /** The words of an end-of-stream marker, which the screen alone can translate. */
  endText: (line: LogViewLine) => string;
}) {
  const { t } = useI18n();
  const element = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [viewport, setViewport] = useState(LOG_DEFAULT_VIEWPORT);
  const total = lines.length;
  const range = visibleRange(total, top, viewport);

  const originChars = useMemo(
    () =>
      Math.min(
        MAX_ORIGIN_CHARS,
        sources.reduce((widest, source) => Math.max(widest, originName(source).length + 2), 0),
      ),
    [sources],
  );

  // After every change of the lines: follow the end if asked, then read where the view is, so the
  // window always matches what the browser shows.
  useLayoutEffect(() => {
    const box = element.current;
    if (!box) return;
    if (follow) box.scrollTop = box.scrollHeight;
    setTop(box.scrollTop);
    setViewport(box.clientHeight || LOG_DEFAULT_VIEWPORT);
  }, [lines, follow]);

  const rows = [];
  for (let index = range.start; index < range.end; index += 1) {
    const line = lines[index];
    if (line.end) {
      rows.push(
        <div key={index} className="log-row log-row--end" data-kind="end">
          {`── ${endText(line)} ──`}
        </div>,
      );
      continue;
    }
    const level: LogLevel | null = lineInfo(line).level;
    const name = originName(sources[line.src]);
    const showLevel = aligned || level !== null;
    rows.push(
      <div
        key={index}
        className={`log-row log-row--${line.notice ? "notice" : (level ?? "none")}`}
        data-level={level ?? ""}
      >
        <span
          className="log-row__origin"
          title={name}
          style={aligned ? { width: `${originChars}ch` } : undefined}
        >{`[${name}]`}</span>{" "}
        {showLevel && (
          <>
            <span
              className="log-row__level"
              style={aligned ? { width: `${LEVEL_CHARS}ch` } : undefined}
            >
              {level ? t(`lp.tag.${level}`) : ""}
            </span>{" "}
          </>
        )}
        <span className="log-row__text">{line.notice ? `⚠ ${line.text}` : line.text}</span>
      </div>,
    );
  }

  return (
    <div
      ref={element}
      role="log"
      aria-live="off"
      tabIndex={0}
      aria-label={t("lp.output")}
      data-rows={total}
      className={`log-output${aligned ? " log-output--aligned" : ""}`}
      onScroll={(event) => setTop(event.currentTarget.scrollTop)}
    >
      <div
        className="log-output__rows"
        style={{ height: total * LOG_ROW_HEIGHT, paddingTop: range.start * LOG_ROW_HEIGHT }}
      >
        {rows}
      </div>
    </div>
  );
}
