import { useCallback, useEffect, useId, useRef, useState } from "react";
import { invokeCommand } from "../lib/ipc";
import { aliasKey } from "../lib/connections";
import { aliasKeyParts } from "../lib/preferences-contract";
import { MAX_SAVED_FORWARDS, parsePortText } from "../lib/port-forward-contract";
import { useSavedForwards } from "../lib/saved-forwards-context";
import { rich, useI18n, type Said } from "../lib/i18n-context";
import { useBlockOf } from "../lib/write-guard-context";
import type { WriteBlock } from "../lib/write-guard";
import { WriteBlockNote, WriteButton } from "./WriteBlock";
import { failureOf, localAddress } from "./ForwardList";
import type { ForwardInfo, SavedForward, SavedPlan } from "../types";

function targetText(saved: SavedForward): string {
  const place = `${saved.namespace}/${saved.name}`;
  return `${saved.kind === "service" ? "Service" : "Pod"} ${place}:${saved.remotePort}`;
}

/**
 * Starting a saved forward is the user's act, never automatic: the target is read again by name,
 * the Pod that would receive the traffic is shown with its UID, and only a confirmation of that
 * UID starts a session, in the context's own protection like a forward opened by hand.
 */
function StartBox({
  saved,
  block,
  noteId,
  onDone,
  onCancel,
}: {
  saved: SavedForward;
  block: WriteBlock | null;
  noteId: string;
  onDone: (opened: ForwardInfo) => void;
  onCancel: () => void;
}) {
  const { t, say } = useI18n();
  const [plan, setPlan] = useState<SavedPlan | null>(null);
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
      const found = await invokeCommand("port_forward_saved_plan", { id: saved.id });
      if (!mounted.current || mine !== ticket.current) return;
      setPlan(found);
      // The saved port is offered only when it is free; otherwise another is chosen.
      setLocal(found.localPort !== 0 && found.localPortFree ? String(found.localPort) : "");
    } catch (failure) {
      if (mounted.current && mine === ticket.current) {
        setPlan(null);
        setError(failureOf(failure));
      }
    } finally {
      if (mounted.current && mine === ticket.current) setReading(false);
    }
  }, [saved.id]);

  useEffect(() => {
    mounted.current = true;
    void read();
    return () => {
      mounted.current = false;
    };
  }, [read]);

  const localPort = local.trim() === "" ? 0 : parsePortText(local.trim());

  async function start() {
    if (inFlight.current || !plan || !confirmed || localPort === null || block !== null) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const opened = await invokeCommand("port_forward_saved_start", {
        request: { id: saved.id, podUid: plan.podUid, localPort },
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
      aria-label={t("pf.savedStartAria", { name: saved.label })}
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
          <p className="port-forward__recovery">{plan.follow ? t("pf.follows") : t("pf.pinned")}</p>
          {plan.localPort !== 0 && !plan.localPortFree && (
            <p role="alert" className="port-forward__error">
              {t("pf.savedPortBusy", {
                address: localAddress({ address: plan.address, localPort: plan.localPort }),
              })}
            </p>
          )}
          <label>
            {t("pf.localPort")}
            <input
              aria-label={t("pf.savedStartPort")}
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
          onClick={() => void start()}
        >
          {busy ? t("pf.savedStarting") : t("pf.savedConfirmStart")}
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
 * The saved port-forwards: references to a Pod or a Service of a context, kept in the preferences,
 * never started by themselves (not even when the app opens). Each one is started, one at a time,
 * with the review above; a context that is not loaded now cannot start its forwards.
 */
export function SavedForwards({
  labels,
  onStarted,
}: {
  labels: Record<string, string>;
  onStarted: (opened: ForwardInfo) => void;
}) {
  const { t, say } = useI18n();
  const { saved, contexts, remove } = useSavedForwards();
  const blockOf = useBlockOf();
  const noteBase = useId();
  const [starting, setStarting] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string[]>([]);
  const [error, setError] = useState<Said | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function drop(id: string) {
    if (removing.includes(id)) return;
    setRemoving((current) => [...current, id]);
    setError(null);
    const failed = await remove(id);
    if (!mounted.current) return;
    setRemoving((current) => current.filter((item) => item !== id));
    if (failed !== null) setError(failed === "" ? { key: "pf.removeSavedFailed" } : failed);
    if (starting === id) setStarting(null);
  }

  return (
    <section aria-label={t("pf.savedTitle")} className="port-forward__saved">
      <h3>{t("pf.savedTitle")}</h3>
      <p className="port-forward__recovery">{t("pf.savedHelp", { max: MAX_SAVED_FORWARDS })}</p>
      <p>
        {saved.length === 0
          ? t("pf.savedNone")
          : t("pf.savedCount", { count: saved.length, max: MAX_SAVED_FORWARDS })}
      </p>
      {error && (
        <p role="alert" className="port-forward__error">
          {say(error)}
        </p>
      )}
      {saved.length > 0 && (
        <ul aria-label={t("pf.savedList")} className="port-forward__list">
          {saved.map((item) => {
            const row = contexts.find((candidate) => aliasKey(candidate) === item.context);
            const contextName =
              (row ? labels[row.id] : undefined) ??
              row?.name ??
              aliasKeyParts(item.context)?.name ??
              "?";
            const block = blockOf(row?.id);
            const note = `${noteBase}-${item.id}`;
            const address = localAddress({ address: item.address, localPort: item.localPort });
            return (
              <li key={item.id} className="port-forward__item">
                <p>
                  <strong>{item.label}</strong> · {targetText(item)} · {contextName} ·{" "}
                  <code>
                    {item.localPort === 0 ? `${item.address}:${t("pf.automatic")}` : address}
                  </code>
                  {" · "}
                  {item.follow ? t("pf.savedFollows") : t("pf.savedPinned")}
                </p>
                {row === undefined && (
                  <p role="note" className="port-forward__recovery">
                    {t("pf.savedContextMissing")}
                  </p>
                )}
                <WriteBlockNote block={block} id={note} />
                <div className="editor__actions">
                  <WriteButton
                    block={block}
                    noteId={note}
                    className="btn btn--small"
                    disabled={row === undefined}
                    aria-label={t("pf.savedStartAria", { name: item.label })}
                    aria-expanded={starting === item.id}
                    onClick={() => setStarting(starting === item.id ? null : item.id)}
                  >
                    {t("pf.savedStart")}
                  </WriteButton>
                  <button
                    type="button"
                    className="btn btn--small"
                    disabled={removing.includes(item.id)}
                    aria-label={t("pf.savedRemoveAria", { name: item.label })}
                    onClick={() => void drop(item.id)}
                  >
                    {t("pf.savedRemove")}
                  </button>
                </div>
                {starting === item.id && row !== undefined && (
                  <StartBox
                    saved={item}
                    block={block}
                    noteId={note}
                    onCancel={() => setStarting(null)}
                    onDone={(opened) => {
                      setStarting(null);
                      onStarted(opened);
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
