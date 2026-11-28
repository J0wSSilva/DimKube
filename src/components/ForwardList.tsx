import { useCallback, useEffect, useId, useRef, useState } from "react";
import { invokeCommand } from "../lib/ipc";
import { isGoneForward, parsePortText } from "../lib/port-forward-contract";
import { rich, useI18n, type Said } from "../lib/i18n-context";
import type { MessageKey } from "../lib/i18n";
import type { WriteBlock } from "../lib/write-guard";
import { useBlockOf } from "../lib/write-guard-context";
import { WriteBlockNote, WriteButton } from "./WriteBlock";
import type {
  ForwardInfo,
  ForwardIssue,
  ForwardState,
  ProbeOutcome,
  ReconnectPlan,
} from "../types";

const POLL_MS = 2000;

const STATE_LABELS: Record<ForwardState, MessageKey> = {
  listening: "pf.stateActive",
  searching: "pf.stateSearching",
  "target-lost": "pf.stateLost",
  stopped: "pf.stateStopped",
};

/** What the user can do about each kind of problem. Nothing here pretends the problem is gone. */
const RECOVERY: Record<ForwardIssue, MessageKey> = {
  denied: "pf.recoverDenied",
  unauthorized: "pf.recoverUnauthorized",
  websocket: "pf.recoverWebsocket",
  refused: "pf.recoverRefused",
  limit: "pf.recoverLimit",
  timeout: "pf.recoverTimeout",
  other: "pf.recoverOther",
};

const ENDED_RECOVERY: Record<Exclude<ForwardState, "listening" | "searching">, MessageKey> = {
  "target-lost": "pf.endedLost",
  stopped: "pf.endedStopped",
};

/** What a failure says: the backend's sentence, the contract's, or a fixed fallback. */
export function failureOf(error: unknown): Said {
  return typeof error === "string"
    ? error
    : error instanceof Error
      ? error.message
      : { key: "pf.failed" };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GiB`;
}

/** The address as a program types it: an IPv6 literal goes in brackets. */
export function localAddress(forward: Pick<ForwardInfo, "address" | "localPort">): string {
  const host = forward.address === "::1" ? "[::1]" : forward.address;
  return `${host}:${forward.localPort}`;
}

function targetText(forward: ForwardInfo): string {
  const reference = forward.reference;
  const place = `${reference.namespace ?? ""}/${reference.name}`;
  return forward.kind === "service"
    ? `Service ${place}:${forward.servicePort} → Pod ${forward.pod}:${forward.remotePort}`
    : `Pod ${place}:${forward.remotePort}`;
}

/** A move of a followed Service, one line: when, from which Pod to which, and why. */
function SwitchHistory({ forward }: { forward: ForwardInfo }) {
  const { t, tb } = useI18n();
  if (!forward.follow) return <p className="port-forward__recovery">{t("pf.pinned")}</p>;
  const shown = forward.history;
  return (
    <div className="port-forward__switches">
      <p>
        <strong>{t("pf.switchesTitle", { count: forward.switches })}</strong> {t("pf.follows")}
      </p>
      {shown.length === 0 ? (
        <p>{t("pf.switchesNone")}</p>
      ) : (
        <>
          {forward.switches > shown.length && (
            <p>{t("pf.switchesOlder", { shown: shown.length, count: forward.switches })}</p>
          )}
          <ol aria-label={t("pf.switchesList")}>
            {shown.map((move, index) => (
              <li key={`${move.at}-${index}`}>
                {t("pf.switchLine", {
                  time: new Date(move.at * 1000).toLocaleTimeString(),
                  from: `${move.fromPod} (UID ${move.fromUid})`,
                  to: `${move.toPod} (UID ${move.toUid})`,
                  reason: tb(move.reason),
                })}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

/**
 * The port-forwards of this window, polled while the component is mounted. An older answer never
 * replaces a newer one, nor lands after the component is gone.
 */
export function useForwardSessions() {
  const [forwards, setForwards] = useState<ForwardInfo[]>([]);
  const [listError, setListError] = useState<Said | null>(null);
  const mounted = useRef(true);
  const ticket = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++ticket.current;
    try {
      const rows = await invokeCommand("port_forward_list");
      if (mounted.current && mine === ticket.current) {
        setForwards(rows);
        setListError(null);
      }
    } catch (error) {
      if (mounted.current && mine === ticket.current) setListError(failureOf(error));
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => {
      mounted.current = false;
      window.clearInterval(timer);
    };
  }, [refresh]);

  /** A session just made: shown at once, replacing any older row with the same id. */
  const add = useCallback((opened: ForwardInfo) => {
    if (mounted.current) {
      setForwards((current) => [...current.filter((item) => item.id !== opened.id), opened]);
    }
  }, []);

  return { forwards, listError, refresh, add };
}

/**
 * Reconnecting is the user's act, never automatic: the target is read again, the Pod that would
 * receive the traffic is shown with its UID (and whether it is another Pod than before), and only
 * a confirmation of that UID makes a new session. The previous local port is offered only when it
 * is free; otherwise another is chosen.
 */
function ReconnectBox({
  forward,
  onDone,
  onCancel,
  block,
  noteId,
}: {
  forward: ForwardInfo;
  onDone: (opened: ForwardInfo) => void;
  onCancel: () => void;
  block: WriteBlock | null;
  noteId: string;
}) {
  const { t, say } = useI18n();
  const [plan, setPlan] = useState<ReconnectPlan | null>(null);
  const [reading, setReading] = useState(true);
  const [error, setError] = useState<Said | null>(null);
  const [local, setLocal] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const ticket = useRef(0);
  const inFlight = useRef(false);

  const read = useCallback(async () => {
    const mine = ++ticket.current;
    setReading(true);
    setError(null);
    setConfirmed(false);
    try {
      const found = await invokeCommand("port_forward_reconnect_plan", { id: forward.id });
      if (!mounted.current || mine !== ticket.current) return;
      setPlan(found);
      setLocal(found.previousPortFree ? String(found.previousLocalPort) : "");
    } catch (failure) {
      if (mounted.current && mine === ticket.current) {
        setPlan(null);
        setError(failureOf(failure));
      }
    } finally {
      if (mounted.current && mine === ticket.current) setReading(false);
    }
  }, [forward.id]);

  useEffect(() => {
    mounted.current = true;
    void read();
    return () => {
      mounted.current = false;
    };
  }, [read]);

  const localPort = local.trim() === "" ? 0 : parsePortText(local.trim());

  async function reconnect() {
    if (inFlight.current || !plan || !confirmed || localPort === null || block !== null) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const opened = await invokeCommand("port_forward_reconnect", {
        request: { id: forward.id, podUid: plan.podUid, localPort },
      });
      if (mounted.current) onDone(opened);
    } catch (failure) {
      if (mounted.current) {
        setError(failureOf(failure));
        // What was reviewed may no longer be true: confirm again after reading again.
        setConfirmed(false);
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <div
      role="group"
      aria-label={t("pf.reconnectAria", { address: localAddress(forward) })}
      className="port-forward__reconnect"
    >
      {reading && <p role="status">{t("pf.readingTarget")}</p>}
      {plan && (
        <>
          <p>
            {rich(t("pf.wouldGo"), {
              pod: <code>{plan.pod}</code>,
              uid: <code>{plan.podUid}</code>,
              port: plan.remotePort,
              service:
                plan.servicePort !== null
                  ? ` (${t("pf.servicePort", { port: plan.servicePort })})`
                  : "",
            })}
          </p>
          {plan.samePod ? (
            <p role="status">{t("pf.samePod")}</p>
          ) : (
            <p role="alert" className="port-forward__error">
              {rich(t("pf.otherPod"), {
                other: <strong>{t("pf.otherPodWord")}</strong>,
                previous: <code>{plan.previousPod}</code>,
                uid: <code>{plan.previousPodUid}</code>,
              })}
            </p>
          )}
          {!plan.previousPortFree && (
            <p role="alert" className="port-forward__error">
              {t("pf.portBusy", {
                address: localAddress({ address: plan.address, localPort: plan.previousLocalPort }),
              })}
            </p>
          )}
          <label>
            {t("pf.localPort")}
            <input
              aria-label={t("pf.reconnectPort")}
              inputMode="numeric"
              autoComplete="off"
              value={local}
              placeholder={t("pf.automatic")}
              aria-invalid={localPort === null}
              onChange={(event) => setLocal(event.target.value)}
            />
          </label>
          {localPort === null && (
            <p role="alert" className="port-forward__error">
              {t("pf.portsInvalid")}
            </p>
          )}
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />{" "}
            {t("pf.confirmTraffic", { pod: plan.pod, uid: plan.podUid })}
          </label>
        </>
      )}
      {error && (
        <p role="alert" className="port-forward__error">
          {say(error)}
        </p>
      )}
      <div className="editor__actions">
        <WriteButton
          block={block}
          noteId={noteId}
          className="btn btn--primary btn--small"
          disabled={!plan || !confirmed || localPort === null || busy}
          onClick={() => void reconnect()}
        >
          {busy ? t("pf.reconnecting") : t("pf.confirmReconnect")}
        </WriteButton>
        <button
          type="button"
          className="btn btn--small"
          disabled={reading || busy}
          onClick={() => void read()}
        >
          {t("pf.readAgain")}
        </button>
        <button type="button" className="btn btn--small" disabled={busy} onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

/**
 * The sessions with their real state and what can be done with each: close, retry the access of a
 * live one, reconnect one that ended. A problem is shown as a problem with the action that fits it.
 */
export function ForwardList({
  forwards,
  refresh,
  onOpened,
  labels,
}: {
  forwards: ForwardInfo[];
  refresh: () => Promise<void>;
  onOpened: (opened: ForwardInfo) => void;
  /** Connection id → name shown for it. */
  labels?: Record<string, string>;
}) {
  const { t, tb, say } = useI18n();
  const blockOf = useBlockOf();
  const noteBase = useId();
  const [closing, setClosing] = useState<string[]>([]);
  const [probing, setProbing] = useState<string[]>([]);
  const [probed, setProbed] = useState<Record<string, ProbeOutcome>>({});
  const [reconnecting, setReconnecting] = useState<string | null>(null);
  const [actionError, setActionError] = useState<Said | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function close(id: string) {
    if (closing.includes(id)) return;
    setClosing((current) => [...current, id]);
    setActionError(null);
    try {
      await invokeCommand("port_forward_close", { id });
    } catch (error) {
      // "Unknown or already ended" is what closing wanted; anything else is shown.
      const text = failureOf(error);
      if (mounted.current && !(typeof text === "string" && isGoneForward(text))) {
        setActionError(text);
      }
    } finally {
      if (mounted.current) setClosing((current) => current.filter((item) => item !== id));
      await refresh();
    }
  }

  async function probe(id: string, blocked: WriteBlock | null) {
    if (probing.includes(id) || blocked !== null) return;
    setProbing((current) => [...current, id]);
    setActionError(null);
    try {
      const outcome = await invokeCommand("port_forward_probe", { id });
      if (mounted.current) setProbed((current) => ({ ...current, [id]: outcome }));
    } catch (error) {
      if (mounted.current) setActionError(failureOf(error));
    } finally {
      if (mounted.current) setProbing((current) => current.filter((item) => item !== id));
      await refresh();
    }
  }

  if (forwards.length === 0) return <p>{t("pf.none")}</p>;
  return (
    <>
      {actionError && (
        <p role="alert" className="port-forward__error">
          {say(actionError)}
        </p>
      )}
      <ul aria-label={t("pf.listLabel")} className="port-forward__list">
        {forwards.map((forward) => {
          const address = localAddress(forward);
          const live = forward.state === "listening" || forward.state === "searching";
          const searching = forward.state === "searching";
          const result = live ? probed[forward.id] : undefined;
          const label = labels?.[forward.reference.connectionId];
          const block = blockOf(forward.reference.connectionId);
          const note = `${noteBase}-${forward.id}`;
          return (
            <li
              key={forward.id}
              className={`port-forward__item port-forward__item--${forward.state}`}
            >
              <p>
                <strong>{t(STATE_LABELS[forward.state])}</strong> · <code>{address}</code> →{" "}
                {targetText(forward)}
                {label ? ` · ${label}` : ""}
              </p>
              <p>
                {t("pf.stats", {
                  active: forward.active,
                  total: forward.total,
                  failed: forward.failed,
                  out: formatBytes(forward.bytesOut),
                  in: formatBytes(forward.bytesIn),
                })}
              </p>
              {forward.kind === "service" && <SwitchHistory forward={forward} />}
              {forward.message && (
                <p role={live ? "status" : "alert"} className="port-forward__error">
                  {live && !searching ? `${t("pf.lastError")} ` : ""}
                  {tb(forward.message)}
                </p>
              )}
              {searching && <p className="port-forward__recovery">{t("pf.recoverSearching")}</p>}
              {live && forward.issue && (
                <p className="port-forward__recovery">{t(RECOVERY[forward.issue])}</p>
              )}
              {!live && (
                <p className="port-forward__recovery">
                  {t(ENDED_RECOVERY[forward.state as keyof typeof ENDED_RECOVERY])}
                </p>
              )}
              {result && (
                <p role={result.ok ? "status" : "alert"} className="port-forward__probe">
                  {t("pf.probeResult", { message: tb(result.message) })}
                </p>
              )}
              <WriteBlockNote block={block} id={note} />
              <div className="editor__actions">
                {live && (
                  <WriteButton
                    block={block}
                    noteId={note}
                    className="btn btn--small"
                    disabled={probing.includes(forward.id) || searching}
                    title={t("pf.probeTitle")}
                    aria-label={t("pf.probeAria", { address })}
                    onClick={() => void probe(forward.id, block)}
                  >
                    {probing.includes(forward.id) ? t("pf.testing") : t("pf.probe")}
                  </WriteButton>
                )}
                {!live && (
                  <WriteButton
                    block={block}
                    noteId={note}
                    className="btn btn--small"
                    aria-label={t("pf.reconnectAria", { address })}
                    aria-expanded={reconnecting === forward.id}
                    onClick={() => setReconnecting(reconnecting === forward.id ? null : forward.id)}
                  >
                    {t("pf.reconnect")}
                  </WriteButton>
                )}
                <button
                  type="button"
                  className="btn btn--small"
                  disabled={closing.includes(forward.id)}
                  aria-label={t(live ? "pf.closeAria" : "pf.removeAria", { address })}
                  onClick={() => void close(forward.id)}
                >
                  {live ? t("pf.close") : t("pf.remove")}
                </button>
              </div>
              {!live && reconnecting === forward.id && (
                <ReconnectBox
                  forward={forward}
                  block={block}
                  noteId={note}
                  onCancel={() => setReconnecting(null)}
                  onDone={(opened) => {
                    setReconnecting(null);
                    onOpened(opened);
                    void refresh();
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
