import { useId, useState } from "react";
import type { ResourceRef } from "../types";
import { rich, useI18n, type Said } from "../lib/i18n-context";
import { LiveTerminal } from "./LiveTerminal";
import { ScreenReaderOption } from "./ScreenReaderOption";
import { useWriteBlock } from "../lib/write-guard-context";
import { WriteBlockNote, WriteButton } from "./WriteBlock";

/**
 * A terminal in a Pod of a controller (Deployment, StatefulSet, DaemonSet, ReplicaSet, Job), opened
 * with one button. The screen sends only the controller's identity: the backend reads it again,
 * picks a ready Pod that the owner's UID controls (never one that merely looks like it), and the
 * Pod is checked once more by the exec. With no ready Pod nothing opens and the screen says so.
 * It is not read-only, and the screen says that before anything starts.
 */
export function TargetTerminal({
  reference,
  contextLabel,
}: {
  reference: ResourceRef;
  contextLabel: string;
}) {
  const { t, say } = useI18n();
  const block = useWriteBlock(reference.connectionId);
  const note = useId();
  const [running, setRunning] = useState<number | null>(null);
  const [count, setCount] = useState(0);
  const [picked, setPicked] = useState<{ pod: string; container: string } | null>(null);
  const [refused, setRefused] = useState<Said | null>(null);
  const [screenReader, setScreenReader] = useState(false);

  return (
    <section aria-label={t("quick.workloadTitle")} className="editor__apply">
      <h2>{t("quick.workloadTitle")}</h2>
      <p role="note" className="terminal-panel__warning">
        {rich(t("exec.warning"), {
          lead: <strong>{t("exec.warningLead")}</strong>,
          inside: <strong>{t("exec.warningInside")}</strong>,
          code: <code>kubectl exec</code>,
          notReadonly: <strong>{t("exec.warningNotReadonly")}</strong>,
        })}
      </p>
      <WriteBlockNote block={block} id={note} />
      <ScreenReaderOption checked={screenReader} onChange={setScreenReader} />
      {running === null ? (
        <>
          <p className="terminal-panel__path">{t("quick.workloadHelp")}</p>
          {refused && (
            <p role="alert">
              {t("quick.workloadRefused")} {say(refused)}
            </p>
          )}
          <WriteButton
            block={block}
            noteId={note}
            className="btn btn--primary"
            onClick={() => {
              setRefused(null);
              setPicked(null);
              setRunning(count + 1);
              setCount(count + 1);
            }}
          >
            {t("quick.workloadOpen")}
          </WriteButton>
        </>
      ) : (
        <>
          <div className="editor__actions">
            <p>
              <code>{reference.namespace ?? "cluster"}</code> / <strong>{reference.name}</strong> ·{" "}
              {contextLabel}
            </p>
            {picked && (
              <p>{t("quick.workloadPicked", { pod: picked.pod, container: picked.container })}</p>
            )}
            <button type="button" className="btn" onClick={() => setRunning(null)}>
              {t("exec.close")}
            </button>
          </div>
          <LiveTerminal
            key={running}
            target={{ kind: "workload", reference, container: null, binaryPath: null }}
            // A fixed label: changing it would restart the emulator and, with it, the session.
            label={t("quick.workloadTitle")}
            screenReader={screenReader}
            onOpened={setPicked}
            onEnded={(reason) => {
              // Refused before a Pod was picked (or before it started): there is nothing to show.
              if (picked === null) {
                setRefused(reason);
                setRunning(null);
              }
            }}
          />
        </>
      )}
    </section>
  );
}
