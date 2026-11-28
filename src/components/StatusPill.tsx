import { MISSING } from "../lib/age";
import { useI18n } from "../lib/i18n-context";
import "./StatusPill.css";

type Tone = "ok" | "warn" | "error" | "muted";

/**
 * Pod phases, deployment states (Disponível, Progredindo, Degradado), namespace
 * phases (Active, Terminating), CSR decisions (Approved, Approved,Issued, Denied; Pending and Failed are the ones above), PVC and PV phases (Pending, Bound, Lost, Available, Released), HPA scaling (Ativa, Inativa), event types (Warning), CRD establishment (Estabelecido, Não estabelecido, Terminando), custom resource Ready (Pronto, Não pronto) and service types. PDB disruption counts, Role rule counts, service types, Normal events and anything
 * unknown are neutral: they are not good or bad news.
 */
function statusTone(status: string): Tone {
  switch (status) {
    case "Running":
    case "Succeeded":
    case "Disponível":
    case "Active":
    case "Bound":
    case "Available":
    case "Ativa":
    case "Estabelecido":
    case "Pronto":
    case "Approved":
    case "Approved,Issued":
    case "deployed":
      return "ok";
    case "Pending":
    case "Progredindo":
    case "Terminating":
    case "Released":
    case "Inativa":
    case "Warning":
    case "Não estabelecido":
    case "Terminando":
    case "Não pronto":
    case "pending-install":
    case "pending-upgrade":
    case "pending-rollback":
    case "uninstalling":
      return "warn";
    case "Failed":
    case "Lost":
    case "Degradado":
    case "Denied":
    case "failed":
      return "error";
    default:
      return "muted";
  }
}

/** A status as a pill. The text is always shown, so color is never the only cue. */
export function StatusPill({ status }: { status: string | null }) {
  const { tb } = useI18n();
  if (!status) return <span className="muted">{MISSING}</span>;
  return (
    <span className={`pill pill--${statusTone(status)}`}>
      <span className="pill__dot" aria-hidden="true" />
      {tb(status)}
    </span>
  );
}
