import { useEffect, useId, useRef, useState } from "react";
import { invokeCommand } from "../lib/ipc";
import { MAX_REPLICAS, parseReplicas, workloadAbilities } from "../lib/workload-contract";
import type {
  ApplyOutcome,
  ResourceRef,
  RolloutState,
  RolloutStatus,
  WorkloadPlan,
} from "../types";
import { GitOpsNotice } from "./GitOpsNotice";
import { OutcomeBox } from "./OutcomeBox";
import { RevisionHistory } from "./RevisionHistory";
import { rich, useI18n, type Said } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";
import { useWriteBlock } from "../lib/write-guard-context";
import { WriteBlockNote, WriteButton } from "./WriteBlock";

const POLL_MS = 2000;
/** Five minutes of follow-up at most; after that the user asks again. */
const MAX_POLLS = 150;

const ROLLOUT_LABELS: Record<RolloutState, MessageKey> = {
  complete: "wl.rolloutComplete",
  progressing: "wl.rolloutProgressing",
  failed: "wl.rolloutFailed",
  paused: "wl.rolloutPaused",
  unknown: "wl.rolloutUnknown",
};

/**
 * Scale and restart of a workload, and the follow-up of its rollout. Each operation names its
 * target in a confirmation; an HPA that targets the workload is shown before a scale and must be
 * acknowledged; the result is shown as exactly what the cluster did (see `OutcomeBox`).
 */
export function WorkloadPanel({
  reference,
  contextLabel,
  onReload,
}: {
  reference: ResourceRef;
  contextLabel: string;
  onReload: () => void;
}) {
  const { t, tb, say } = useI18n();
  const block = useWriteBlock(reference.connectionId);
  const note = useId();
  const abilities = workloadAbilities(reference.group, reference.resource);
  const [plan, setPlan] = useState<WorkloadPlan | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState<Said | null>(null);
  const [input, setInput] = useState("");
  const [confirm, setConfirm] = useState<"scale" | "restart" | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [working, setWorking] = useState(false);
  const [outcome, setOutcome] = useState<ApplyOutcome | null>(null);
  const [failure, setFailure] = useState<Said | null>(null);
  const [tracking, setTracking] = useState(false);
  // What the follow-up reads: the workload itself, or the Job that a CronJob just created.
  const [followed, setFollowed] = useState<ResourceRef>(reference);
  const [confirmJob, setConfirmJob] = useState(false);
  const [rollout, setRollout] = useState<RolloutStatus | null>(null);
  const [rolloutError, setRolloutError] = useState<Said | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  // Set on every mount: a development build mounts, unmounts and mounts again.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!tracking) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polls = 0;
    const tick = async () => {
      try {
        const status = await invokeCommand("rollout_status", { reference: followed });
        if (cancelled) return;
        setRollout(status);
        setRolloutError(null);
        polls += 1;
        if (status.state !== "progressing") {
          setTracking(false);
          return;
        }
        if (polls >= MAX_POLLS) {
          setTimedOut(true);
          setTracking(false);
          return;
        }
      } catch (error) {
        if (cancelled) return;
        setRolloutError(typeof error === "string" ? error : { key: "wl.rolloutFailedQuery" });
        setTracking(false);
        return;
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [tracking, followed]);

  if (!abilities) return null;

  async function loadPlan() {
    setPlanBusy(true);
    setPlanError(null);
    try {
      const next = await invokeCommand("workload_plan", { reference });
      if (!mounted.current) return;
      setPlan(next);
      setInput(next.replicas === null ? "" : String(next.replicas));
      setConfirm(null);
      setOutcome(null);
      setFailure(null);
    } catch (error) {
      if (!mounted.current) return;
      setPlan(null);
      setPlanError(typeof error === "string" ? error : { key: "wl.planFailed" });
    } finally {
      if (mounted.current) setPlanBusy(false);
    }
  }

  const wanted = parseReplicas(input);
  const interference = plan !== null && (plan.hpas.length > 0 || plan.hpasError !== null);

  async function send(operation: "scale" | "restart") {
    if (inFlight.current || !plan || block !== null) return;
    inFlight.current = true;
    setWorking(true);
    setFailure(null);
    setOutcome(null);
    try {
      const result =
        operation === "scale"
          ? await invokeCommand("scale_workload", {
              reference,
              replicas: wanted ?? -1,
              from: plan.replicas ?? 0,
              confirmHpa: acknowledged,
            })
          : await invokeCommand("restart_workload", { reference });
      if (!mounted.current) return;
      setOutcome(result);
      // A refusal for an HPA keeps the confirmation open so that it can be acknowledged.
      if (result.state !== "hpa") setConfirm(null);
      if (result.state === "applied") {
        setFollowed(reference);
        setRollout(null);
        setTimedOut(false);
        setRolloutError(null);
        setTracking(true);
        setPlan({ ...plan, replicas: operation === "scale" ? wanted : plan.replicas });
      }
    } catch (error) {
      if (!mounted.current) return;
      setFailure(typeof error === "string" ? error : { key: "wf.failed" });
      setConfirm(null);
    } finally {
      inFlight.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  async function createJob() {
    if (inFlight.current || block !== null) return;
    inFlight.current = true;
    setWorking(true);
    setFailure(null);
    setOutcome(null);
    try {
      const result = await invokeCommand("create_job_from_cronjob", { reference });
      if (!mounted.current) return;
      setOutcome(result);
      setConfirmJob(false);
      if (result.state === "applied" && result.created) {
        setFollowed({
          ...reference,
          group: "batch",
          version: "v1",
          resource: "jobs",
          name: result.created.name,
          uid: result.created.uid,
        });
        setRollout(null);
        setTimedOut(false);
        setRolloutError(null);
        setTracking(true);
      }
    } catch (error) {
      if (!mounted.current) return;
      setFailure(typeof error === "string" ? error : { key: "wf.failed" });
      setConfirmJob(false);
    } finally {
      inFlight.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  const where = reference.namespace ?? "cluster";
  const workload = abilities.scale || abilities.restart;
  return (
    <section aria-label={t("wl.label")} className="editor__apply">
      <h2>{t("wl.title")}</h2>
      <p>{rich(t("wl.help"), { manager: <code>dimkube</code> })}</p>
      <WriteBlockNote block={block} id={note} />
      {workload && (
        <div className="editor__actions">
          <button type="button" className="btn" disabled={planBusy || working} onClick={loadPlan}>
            {planBusy ? t("wl.reading") : plan ? t("wl.refreshState") : t("wl.loadState")}
          </button>
        </div>
      )}
      {abilities.job && (
        <>
          <p>{t("wl.jobHelp")}</p>
          <div className="editor__actions">
            <WriteButton
              block={block}
              noteId={note}
              className="btn"
              disabled={working || confirmJob}
              onClick={() => setConfirmJob(true)}
            >
              {t("wl.jobOpen")}
            </WriteButton>
          </div>
          {confirmJob && (
            <div role="group" aria-label={t("wl.jobGroup")} className="editor__confirm">
              <p>{rich(t("wl.jobTitle"), { name: <strong>{reference.name}</strong> })}</p>
              <dl>
                <dt>{t("rd.context")}</dt>
                <dd>{contextLabel}</dd>
                <dt>{t("rd.namespace")}</dt>
                <dd>{reference.namespace ?? "cluster"}</dd>
                <dt>UID</dt>
                <dd>
                  <code>{reference.uid}</code>
                </dd>
              </dl>
              <div className="editor__actions">
                <WriteButton
                  block={block}
                  noteId={note}
                  className="btn btn--primary"
                  disabled={working}
                  onClick={createJob}
                >
                  {working ? t("wf.sending") : t("wl.jobSend")}
                </WriteButton>
                <button
                  type="button"
                  className="btn"
                  disabled={working}
                  onClick={() => setConfirmJob(false)}
                >
                  {t("common.cancel")}
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {planError && <p role="alert">{say(planError)}</p>}
      {workload && plan && (
        <>
          <dl className="editor__facts" aria-label={t("wl.stateLabel")}>
            <dt>{t("rd.colType")}</dt>
            <dd>{plan.kind}</dd>
            {plan.replicas !== null && (
              <>
                <dt>{t("wl.replicasConfigured")}</dt>
                <dd>{plan.replicas}</dd>
              </>
            )}
            {plan.paused && (
              <>
                <dt>Rollout</dt>
                <dd>{t("wl.pausedNote")}</dd>
              </>
            )}
          </dl>
          {plan.hpas.length > 0 && (
            <div role="note" className="editor__outcome editor__outcome--hpa">
              <strong>{t("wl.hpaLead")}</strong> {t("wl.hpaText")}
              <ul aria-label={t("wl.hpas")}>
                {plan.hpas.map((hpa) => (
                  <li key={hpa.name}>
                    <code>{hpa.name}</code> —{" "}
                    {t("wl.hpaLine", {
                      min: hpa.min ?? "—",
                      max: hpa.max ?? "—",
                      current: hpa.current ?? "—",
                      desired: hpa.desired ?? "—",
                    })}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {plan.hpasPartial && <p role="note">{t("wl.hpasCut")}</p>}
          {plan.hpasError && (
            <p role="note" className="editor__issue editor__issue--warning">
              {tb(plan.hpasError)}
            </p>
          )}
          {plan.scalable && (
            <div className="editor__actions">
              <label>
                {t("wl.newReplicas")}{" "}
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label={t("wl.newReplicas")}
                  value={input}
                  disabled={working}
                  onChange={(event) => {
                    setInput(event.target.value);
                    setConfirm(null);
                  }}
                />
              </label>
              <WriteButton
                block={block}
                noteId={note}
                className="btn"
                disabled={working || wanted === null || wanted === plan.replicas}
                onClick={() => {
                  setAcknowledged(false);
                  setConfirm("scale");
                }}
              >
                {t("wl.scale")}
              </WriteButton>
            </div>
          )}
          {plan.scalable && input !== "" && wanted === null && (
            <p role="note">{t("wl.replicasInvalid", { max: MAX_REPLICAS })}</p>
          )}
          {plan.restartable && (
            <div className="editor__actions">
              <WriteButton
                block={block}
                noteId={note}
                className="btn"
                disabled={working || plan.paused}
                onClick={() => setConfirm("restart")}
              >
                {t("wl.restart")}
              </WriteButton>
            </div>
          )}
          {confirm && (
            <div role="group" aria-label={t("wl.confirmGroup")} className="editor__confirm">
              <p>
                {confirm === "scale" ? (
                  <>
                    {rich(t("wl.scaleTitle"), {
                      resource: <code>{reference.resource}</code>,
                      name: <strong>{reference.name}</strong>,
                      from: <strong>{plan.replicas}</strong>,
                      to: <strong>{wanted}</strong>,
                    })}
                  </>
                ) : (
                  <>
                    {rich(t("wl.restartTitle"), {
                      resource: <code>{reference.resource}</code>,
                      name: <strong>{reference.name}</strong>,
                    })}
                  </>
                )}
              </p>
              <dl>
                <dt>{t("rd.context")}</dt>
                <dd>{contextLabel}</dd>
                <dt>{t("rd.namespace")}</dt>
                <dd>{where}</dd>
                <dt>UID</dt>
                <dd>
                  <code>{reference.uid}</code>
                </dd>
              </dl>
              <GitOpsNotice beforeWrite />
              {confirm === "scale" && (interference || outcome?.state === "hpa") && (
                <label className="editor__check">
                  <input
                    type="checkbox"
                    checked={acknowledged}
                    onChange={(event) => setAcknowledged(event.target.checked)}
                  />
                  {t("wl.hpaAck")}
                </label>
              )}
              <div className="editor__actions">
                <WriteButton
                  block={block}
                  noteId={note}
                  className="btn btn--primary"
                  disabled={
                    working ||
                    (confirm === "scale" &&
                      (interference || outcome?.state === "hpa") &&
                      !acknowledged)
                  }
                  onClick={() => send(confirm)}
                >
                  {working
                    ? t("wf.sending")
                    : confirm === "scale"
                      ? t("wl.scaleSend")
                      : t("wl.restartSend")}
                </WriteButton>
                <button
                  type="button"
                  className="btn"
                  disabled={working}
                  onClick={() => setConfirm(null)}
                >
                  {t("common.cancel")}
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {failure && <p role="alert">{say(failure)}</p>}
      {outcome && <OutcomeBox outcome={outcome} onReload={onReload} />}
      {reference.resource === "deployments" && (
        <RevisionHistory
          reference={reference}
          contextLabel={contextLabel}
          onReload={onReload}
          onApplied={() => {
            setFollowed(reference);
            setRollout(null);
            setTimedOut(false);
            setRolloutError(null);
            setTracking(true);
          }}
        />
      )}
      {(rollout || tracking || rolloutError) && (
        <section aria-label={t("wl.followLabel")} className="editor__rollout">
          <h3>
            {rollout?.subject === "job" || followed.resource === "jobs"
              ? t("wl.jobResult")
              : "Rollout"}
          </h3>
          {tracking && !rollout && <p role="status">{t("wl.querying")}</p>}
          {rollout && (
            <div
              role="status"
              className={"editor__outcome editor__outcome--rollout-" + rollout.state}
            >
              <strong>{t(ROLLOUT_LABELS[rollout.state])}.</strong> {tb(rollout.summary)}
              {rollout.subject === "job" ? (
                <div>
                  {rich(t("wl.jobLine"), {
                    name: <code>{followed.name}</code>,
                    desired: rollout.desired ?? "—",
                    updated: rollout.updated ?? "—",
                    ready: rollout.ready ?? "—",
                    available: rollout.available ?? "—",
                  })}
                </div>
              ) : (
                <div>
                  {t("wl.rolloutLine", {
                    desired: rollout.desired ?? "—",
                    updated: rollout.updated ?? "—",
                    ready: rollout.ready ?? "—",
                    available: rollout.available ?? "—",
                  })}
                </div>
              )}
              {rollout.conditions.length > 0 && (
                <ul aria-label={t("wl.conditions")}>
                  {rollout.conditions.map((condition) => (
                    <li key={condition.type}>
                      <code>{condition.type}</code>: {condition.status}
                      {condition.reason ? ` (${condition.reason})` : ""}
                      {condition.message ? ` — ${condition.message}` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {rolloutError && <p role="alert">{say(rolloutError)}</p>}
          {timedOut && <p role="note">{t("wl.timedOut")}</p>}
          <div className="editor__actions">
            {tracking ? (
              <button type="button" className="btn btn--small" onClick={() => setTracking(false)}>
                {t("wl.stopFollow")}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn--small"
                onClick={() => {
                  setTimedOut(false);
                  setTracking(true);
                }}
              >
                {t("wl.follow")}
              </button>
            )}
          </div>
        </section>
      )}
    </section>
  );
}
