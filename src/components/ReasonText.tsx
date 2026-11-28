import { MISSING } from "../lib/age";
import { useI18n } from "../lib/i18n-context";
import "./ReasonText.css";

type Tone = "error" | "warn" | "plain";

const ERROR_REASON = /BackOff|Err[A-Z]|Error|OOMKilled|Failed|Invalid|Evicted/;
const WARN_REASON = /^(ContainerCreating|PodInitializing|Pending|Terminating)$/;

/**
 * Pending and init reasons are warnings; failures are errors. A reason that is
 * only a previous termination, such as "(OOMKilled)", is a warning: the
 * container is running now but was killed before.
 */
export function reasonTone(reason: string): Tone {
  if (reason.startsWith("Init:") || reason.startsWith("(")) return "warn";
  const current = reason.split(" (")[0];
  if (ERROR_REASON.test(current)) return "error";
  if (WARN_REASON.test(current)) return "warn";
  return "plain";
}

export function ReasonText({ reason }: { reason: string | null }) {
  const { tb } = useI18n();
  if (!reason) return <span className="muted">{MISSING}</span>;
  return (
    <span className={`reason reason--${reasonTone(reason)}`} title={tb(reason)}>
      {tb(reason)}
    </span>
  );
}
