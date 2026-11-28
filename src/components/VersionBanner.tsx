import { useId, useState } from "react";
import { displayVersion, supportedRange } from "../lib/version";
import type { AppConfig, ClusterVersion } from "../types";
import { rich, useI18n } from "../lib/i18n-context";
import "./VersionBanner.css";

type Props = {
  version: ClusterVersion;
  /** Source of the supported range, so the banner never hard-codes it. */
  config: Pick<AppConfig, "supportedMin" | "supportedMax">;
};

/**
 * One banner per context whose version is outside the declared range; renders
 * nothing for a context that is inside it.
 */
export function VersionBanner({ version, config }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const detailsId = useId();

  if (version.supported) return null;

  const range = supportedRange(config);
  return (
    <div className="version-banner" role="status">
      <div className="version-banner__row">
        <p>
          {rich(t("vb.outside"), {
            context: <strong>{version.context}:</strong>,
            version: displayVersion(version),
            range,
          })}
        </p>
        <button
          type="button"
          className="version-banner__toggle"
          aria-expanded={open}
          aria-controls={detailsId}
          onClick={() => setOpen((value) => !value)}
        >
          {t("vb.details")}
        </button>
      </div>
      {open && (
        <dl id={detailsId} className="version-banner__details">
          <dt>{t("rd.context")}</dt>
          <dd>{version.context}</dd>
          <dt>gitVersion</dt>
          <dd>{version.gitVersion}</dd>
          <dt>{t("vb.range")}</dt>
          <dd>{range}</dd>
        </dl>
      )}
    </div>
  );
}
