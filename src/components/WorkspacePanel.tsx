import { useRef, useState } from "react";
import { isHideable } from "../lib/columns";
import { isConnectionColor } from "../lib/connection-marks";
import type { Translate } from "../lib/i18n";
import { rich, useT } from "../lib/i18n-context";
import { invokeCommand } from "../lib/ipc";
import { LANGUAGE_NAMES, tableName } from "../lib/preference-labels";
import { isThemeChoice } from "../lib/theme-choices";
import type { PreferencesApi } from "../lib/use-preferences";
import { cleanWorkspaceName, MAX_WORKSPACE_NAME } from "../lib/workspace-contract";
import type {
  WorkspaceExportSections,
  WorkspaceLine,
  WorkspacePreview,
  WorkspaceSectionId,
  WorkspaceSectionPlan,
} from "../types";

/** What the backend said when an operation failed; null when it said nothing usable. */
type Said = { text: string | null };

const EXPORT_OPTIONS = ["appearance", "columns", "shortcuts", "aliases", "connections"] as const;

const columnList = (ids: string, t: Translate) =>
  ids
    .split(", ")
    .map((id) => (isHideable(id) ? t(`column.${id}` as const) : id))
    .join(", ");

function value(
  section: WorkspaceSectionId,
  line: WorkspaceLine,
  side: string | null,
  t: Translate,
): string {
  if (side === null) return "—";
  if (section === "columns") return columnList(side, t);
  if (section === "connections")
    return side
      .split(", ")
      .map((word) =>
        isConnectionColor(word)
          ? t(`conn.color.${word}` as const)
          : word === "favorite"
            ? t("conn.favorite")
            : word,
      )
      .join(", ");
  if (section === "appearance") {
    if (line.label === "language")
      return LANGUAGE_NAMES[side as keyof typeof LANGUAGE_NAMES] ?? side;
    if (line.label === "theme" && isThemeChoice(side)) return t(`theme.${side}` as const);
  }
  return side;
}

function label(section: WorkspaceSectionId, line: WorkspaceLine, t: Translate): string {
  if (section === "appearance")
    return line.label === "language" ? t("appearance.language") : t("appearance.theme");
  if (section === "columns") return tableName(line.label, t("prefs.customTable"));
  return line.label;
}

function SectionPreview({ plan }: { plan: WorkspaceSectionPlan }) {
  const t = useT();
  const section = t(`workspace.section.${plan.section}` as const);
  const parts = [
    plan.added > 0 && t("workspace.added", { count: plan.added }),
    plan.changed > 0 && t("workspace.changed", { count: plan.changed }),
    plan.unchanged > 0 && t("workspace.unchanged", { count: plan.unchanged }),
    plan.skipped > 0 && t("workspace.skipped", { count: plan.skipped }),
  ].filter(Boolean);
  return (
    <section aria-label={t("workspace.previewOf", { section })}>
      <h4>{section}</h4>
      <p className="muted">{parts.length === 0 ? t("workspace.nothing") : parts.join(" · ")}</p>
      {plan.lines.length > 0 && (
        <ul className="preferences__list">
          {plan.lines.map((line, index) => (
            <li key={`${line.label}-${index}`}>
              <span>
                <strong>{label(plan.section, line, t)}</strong>:{" "}
                {line.before !== null && (
                  <>
                    <span className="muted">{value(plan.section, line, line.before, t)}</span>
                    {" → "}
                  </>
                )}
                {value(plan.section, line, line.after, t)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {plan.moreLines > 0 && (
        <p className="muted">{t("workspace.more", { count: plan.moreLines })}</p>
      )}
    </section>
  );
}

/**
 * Export and import of a workspace: the choices of the preferences, as a file. A workspace carries
 * metadata only, and importing it opens no connection, runs no command and writes nothing to a
 * cluster: the file is checked and previewed, and nothing is applied until the preview is confirmed.
 */
export function WorkspacePanel({ prefs }: { prefs: PreferencesApi }) {
  const t = useT();
  const said = (failure: unknown): Said => ({ text: typeof failure === "string" ? failure : null });
  const [name, setName] = useState("");
  const [parts, setParts] = useState<WorkspaceExportSections>({
    appearance: true,
    aliases: false,
    columns: true,
    shortcuts: true,
    connections: false,
  });
  const [exported, setExported] = useState<string | null>(null);
  const [exportError, setExportError] = useState<Said | null>(null);
  const [preview, setPreview] = useState<WorkspacePreview | null>(null);
  const [importError, setImportError] = useState<Said | null>(null);
  // How many changes the last import applied: the sentence is made when it is shown.
  const [applied, setApplied] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  // One operation at a time, even before the buttons render as disabled.
  const running = useRef(false);

  const none = !Object.values(parts).some(Boolean);

  async function run(work: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const exportWorkspace = () =>
    run(async () => {
      setExported(null);
      setExportError(null);
      try {
        const file = await invokeCommand("workspace_export", {
          name: cleanWorkspaceName(name),
          sections: parts,
        });
        setExported(file);
      } catch (failure) {
        setExportError(said(failure));
      }
    });

  const chooseFile = () =>
    run(async () => {
      setApplied(null);
      setImportError(null);
      try {
        const next = await invokeCommand("workspace_import_preview");
        // Cancelling the file dialog keeps whatever was already being shown.
        if (next !== null) setPreview(next);
      } catch (failure) {
        setPreview(null);
        setImportError(said(failure));
      }
    });

  const apply = () =>
    run(async () => {
      if (!preview) return;
      try {
        await prefs.applyWorkspace(preview.id);
        setApplied(preview.changes);
        setImportError(null);
      } catch (failure) {
        setImportError(said(failure));
      }
      setPreview(null);
    });

  const cancel = () =>
    run(async () => {
      setPreview(null);
      try {
        await invokeCommand("workspace_import_cancel");
      } catch {
        // Nothing was applied either way; the preview is gone from the screen.
      }
    });

  return (
    <>
      <h3>{t("workspace.title")}</h3>
      <p className="muted">{t("workspace.intro")}</p>

      <section aria-label={t("workspace.exportBlock")} className="workspace__block">
        <h4>{t("workspace.export")}</h4>
        <label className="workspace__field">
          {t("workspace.name")}
          <input
            type="text"
            value={name}
            maxLength={MAX_WORKSPACE_NAME}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <fieldset className="workspace__parts">
          <legend>{t("workspace.parts")}</legend>
          {EXPORT_OPTIONS.map((id) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={parts[id]}
                onChange={(event) => setParts({ ...parts, [id]: event.target.checked })}
              />{" "}
              {t(`workspace.option.${id}` as const)}
              {id === "aliases" && (
                <span className="muted"> — {t("workspace.option.aliasesHint")}</span>
              )}
              {id === "connections" && (
                <span className="muted"> — {t("workspace.option.connectionsHint")}</span>
              )}
            </label>
          ))}
        </fieldset>
        <div>
          <button
            type="button"
            className="btn btn--small"
            disabled={busy || none}
            onClick={() => void exportWorkspace()}
          >
            {t("workspace.exportButton")}
          </button>
        </div>
        {exported && (
          <p role="status">{rich(t("workspace.exported"), { file: <code>{exported}</code> })}</p>
        )}
        {exportError && (
          <p role="alert" className="preferences__problem">
            {exportError.text ?? t("workspace.failed")}
          </p>
        )}
      </section>

      <section aria-label={t("workspace.importBlock")} className="workspace__block">
        <h4>{t("workspace.import")}</h4>
        <div>
          <button
            type="button"
            className="btn btn--small"
            disabled={busy}
            onClick={() => void chooseFile()}
          >
            {t("workspace.importButton")}
          </button>
        </div>
        {importError && (
          <p role="alert" className="preferences__problem">
            {importError.text ?? t("workspace.failed")}
          </p>
        )}
        {applied !== null && <p role="status">{t("workspace.applied", { count: applied })}</p>}
        {preview && (
          <section aria-label={t("workspace.previewTitle")} className="workspace__preview">
            <h4>{t("workspace.previewTitle")}</h4>
            <p>
              {rich(t("workspace.file"), { file: <code>{preview.fileName}</code> })}
              {preview.name !== null && (
                <> · {rich(t("workspace.fileName"), { name: <strong>{preview.name}</strong> })}</>
              )}{" "}
              · {t("workspace.fileVersion", { version: preview.fileVersion })}
            </p>
            <p className="muted">
              <strong>{t("workspace.notApplied")}</strong> {t("workspace.mergeNote")}
            </p>
            {preview.migratedFrom !== null && (
              <p role="status">{t("workspace.migrated", { from: preview.migratedFrom })}</p>
            )}
            {preview.ignored > 0 && (
              <div role="status">
                <p>{t("workspace.ignored", { count: preview.ignored })}</p>
                <ul className="preferences__list">
                  {preview.ignoredReasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              </div>
            )}
            {preview.sections.map((plan) => (
              <SectionPreview key={plan.section} plan={plan} />
            ))}
            <p>
              {preview.changes === 0 ? (
                <strong>{t("workspace.noChanges")}</strong>
              ) : (
                <strong>{t("workspace.willApply", { count: preview.changes })}</strong>
              )}
            </p>
            <div className="workspace__actions">
              <button
                type="button"
                className="btn btn--small btn--primary"
                disabled={busy || preview.changes === 0}
                onClick={() => void apply()}
              >
                {t("workspace.apply")}
              </button>{" "}
              <button
                type="button"
                className="btn btn--small"
                disabled={busy}
                onClick={() => void cancel()}
              >
                {t("common.cancel")}
              </button>
            </div>
          </section>
        )}
      </section>
    </>
  );
}
