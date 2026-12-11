import mascot from "../assets/mascot.png";
import face from "../assets/mascot-face.png";

/** At this size or smaller the picture is the face-only badge. */
export const FACE_MAX_SIZE = 48;

/**
 * The brand mascot (a shih tzu with a headset and a bandana). It is decoration: the name next to
 * it, or the message under it, says everything, so it is hidden from assistive technology and
 * never carries information. At 48 px or less it is the face-only variant: the full art has
 * lettering and a bandana that become noise when small.
 */
export function Mascot({ size, className = "" }: { size: number; className?: string }) {
  return (
    <img
      className={`mascot ${className}`.trim()}
      src={size <= FACE_MAX_SIZE ? face : mascot}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      draggable={false}
    />
  );
}
