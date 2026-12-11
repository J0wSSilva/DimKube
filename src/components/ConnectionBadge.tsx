import { MARK_SHAPES, SHAPE_PATHS, STAR_PATH } from "../lib/connection-marks";
import { useT } from "../lib/i18n-context";
import type { ConnectionColor, ConnectionMark } from "../types";
import "./ConnectionBadge.css";

/** The shape of a colour on its own, decoration only (the name is in the text around it). */
export function ConnectionShape({
  color,
  className,
}: {
  color: ConnectionColor;
  className?: string;
}) {
  return (
    <svg
      className={className ? `conn-swatch ${className}` : "conn-swatch"}
      data-color={color}
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
    >
      <path d={SHAPE_PATHS[MARK_SHAPES[color]]} />
    </svg>
  );
}

/**
 * How a connection's mark looks: a star for a favourite and a swatch for the colour. The colour is
 * never the only signal: each one has its own shape, and its name (and "favorite") is text, hidden
 * from the eye only when `showName` is off (a screen reader still gets it).
 */
export function ConnectionBadge({
  mark,
  showName = false,
}: {
  mark: ConnectionMark;
  showName?: boolean;
}) {
  const t = useT();
  if (mark.color === null && !mark.favorite) return null;
  const words = [
    ...(mark.color === null ? [] : [t(`conn.color.${mark.color}` as const)]),
    ...(mark.favorite ? [t("conn.favorite")] : []),
  ].join(", ");
  return (
    <span className="conn-mark">
      {mark.favorite && (
        <svg className="conn-star" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
          <path d={STAR_PATH} />
        </svg>
      )}
      {mark.color !== null && (
        <svg
          className="conn-swatch"
          data-color={mark.color}
          viewBox="0 0 12 12"
          aria-hidden="true"
          focusable="false"
        >
          <path d={SHAPE_PATHS[MARK_SHAPES[mark.color]]} />
        </svg>
      )}
      <span className={showName ? "conn-mark__name" : "sr-only"}>{words}</span>
    </span>
  );
}
