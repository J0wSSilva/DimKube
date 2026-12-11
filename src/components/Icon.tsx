import { ICONS, ICON_GRID, ICON_STROKE, type IconName, type IconSize } from "../lib/icons";
import "./Icon.css";

type Props = {
  name: IconName;
  size?: IconSize;
  /**
   * The accessible name. Without it the icon is decoration (`aria-hidden`), which is the normal
   * case: it stands beside the words of its control, or the control carries its own `aria-label`.
   * Give a `label` only for an icon that stands alone in the text (it then has `role="img"`).
   */
  label?: string;
  className?: string;
};

/**
 * One icon of the set (src/lib/icons.ts). Stroke only, drawn with `currentColor`: it takes the
 * colour of the text around it and follows the theme, with no colour of its own. Not focusable.
 */
export function Icon({ name, size = 16, label, className }: Props) {
  const named = label !== undefined && label !== "";
  return (
    <svg
      className={className ? `icon ${className}` : "icon"}
      data-icon={name}
      width={size}
      height={size}
      viewBox={`0 0 ${ICON_GRID} ${ICON_GRID}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={ICON_STROKE}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      role={named ? "img" : undefined}
      aria-label={named ? label : undefined}
      aria-hidden={named ? undefined : true}
    >
      {ICONS[name].map((shape, index) =>
        shape.kind === "path" ? (
          <path key={index} d={shape.d} />
        ) : shape.kind === "circle" ? (
          <circle
            key={index}
            cx={shape.cx}
            cy={shape.cy}
            r={shape.r}
            fill={shape.dot ? "currentColor" : undefined}
            stroke={shape.dot ? "none" : undefined}
          />
        ) : (
          <rect
            key={index}
            x={shape.x}
            y={shape.y}
            width={shape.width}
            height={shape.height}
            rx={shape.rx}
          />
        ),
      )}
    </svg>
  );
}
