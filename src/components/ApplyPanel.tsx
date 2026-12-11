import { invokeCommand } from "../lib/ipc";
import type { ApplyOutcome, EditReview, ResourceRef } from "../types";
import { WriteFlow } from "./WriteFlow";
import { rich, useI18n } from "../lib/i18n-context";

/**
 * Sends an edit to the cluster, deliberately: first a dry-run (the server validates and nothing
 * is stored), then a confirmation that names the target, then the apply. A conflict is shown and
 * stops there: taking over another manager's fields is a separate, explicit choice. Whatever
 * comes back is shown as exactly what it is: checked, applied, refused, or not known.
 */
export function ApplyPanel({
  reference,
  original,
  text,
  review,
  contextLabel,
  onBusy,
  onApplied,
  onReload,
}: {
  reference: ResourceRef;
  original: string;
  text: string;
  review: EditReview;
  contextLabel: string;
  onBusy: (busy: boolean) => void;
  onApplied: (outcome: ApplyOutcome) => void;
  onReload: () => void;
}) {
  const { t } = useI18n();
  const changes = review.changes.filter((change) => !change.ignored).length;
  return (
    <WriteFlow
      connectionId={reference.connectionId}
      labels={{
        section: "ap.section",
        heading: "ap.heading",
        open: "ap.open",
        group: "ap.group",
        confirm: "ap.heading",
      }}
      intro={<>{rich(t("ap.intro"), { manager: <code>dimkube</code> })}</>}
      run={(dryRun, force) =>
        invokeCommand("apply_edit", {
          reference,
          original,
          edited: text,
          dryRun,
          forceConflicts: force,
        })
      }
      describe={() => ({
        title: (
          <>
            {rich(t("ap.title"), {
              count: <strong>{changes}</strong>,
              resource: <code>{reference.resource}</code>,
              name: <strong>{reference.name}</strong>,
            })}
          </>
        ),
        rows: [
          [t("rd.context"), contextLabel],
          [t("rd.namespace"), reference.namespace ?? "cluster"],
          ["UID", <code>{reference.uid}</code>],
        ],
      })}
      inputs={[text, original]}
      canTakeOver
      onBusy={onBusy}
      onApplied={onApplied}
      onReload={onReload}
    />
  );
}
