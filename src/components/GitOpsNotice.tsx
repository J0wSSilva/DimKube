import { countManaged, ownerText } from "../lib/gitops-contract";
import { useGitOps } from "../lib/gitops-context";
import { rich, useI18n } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";
import type { GitOpsMark, GitOpsTool } from "../types";

const OBSERVED: Record<GitOpsTool, MessageKey> = {
  argocd: "go.argocd",
  fluxKustomization: "go.kustomization",
  fluxHelmRelease: "go.helmRelease",
};

/** Informs only. `beforeWrite` also says when the object was never read. */
export function GitOpsNotice({ beforeWrite = false }: { beforeWrite?: boolean }) {
  const { t } = useI18n();
  const { marks, unread } = useGitOps();
  if (marks.length === 0 && !(beforeWrite && unread)) return null;
  return (
    <div role="note" aria-label={t("go.label")} className="gitops-note">
      {marks.length === 0 ? (
        <p>{t("go.unread")}</p>
      ) : (
        marks.map((mark) => (
          <p key={mark.tool}>
            <strong>{t("go.observed")}</strong>{" "}
            {rich(t(OBSERVED[mark.tool]), { owner: <code>{ownerText(mark)}</code> })}
            {mark.reconcileDisabled ? ` ${t("go.annotatedDisabled")}` : ""}{" "}
            <strong>{t("go.hypothesis")}</strong>{" "}
            {t(mark.reconcileDisabled ? "go.notReconciled" : "go.revert")}
          </p>
        ))
      )}
    </div>
  );
}

/** The same warning for a batch: how many of the chosen objects are marked, as the list read them. */
export function GitOpsBatchNotice({
  chosen,
}: {
  chosen: readonly (readonly GitOpsMark[] | undefined)[];
}) {
  const { t } = useI18n();
  const { managed, disabled } = countManaged(chosen);
  if (managed === 0) return null;
  return (
    <div role="note" aria-label={t("go.label")} className="gitops-note">
      <p>
        <strong>{t("go.observed")}</strong>{" "}
        {t("go.batch", { count: managed, total: chosen.length })}
        {disabled > 0 ? ` ${t("go.batchDisabled", { count: disabled })}` : ""}
        {managed > disabled && (
          <>
            {" "}
            <strong>{t("go.hypothesis")}</strong> {t("go.batchRevert")}
          </>
        )}
      </p>
    </div>
  );
}
