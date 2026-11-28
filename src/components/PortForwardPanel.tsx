import { useEffect, useId, useRef, useState } from "react";
import { invokeCommand } from "../lib/ipc";
import { forwardableReference, parsePortText } from "../lib/port-forward-contract";
import { resourceRefKey } from "../lib/resources";
import type { ForwardPlan, LoopbackAddress, PortChoice, ResourceRef } from "../types";
import { ForwardList, failureOf, localAddress, useForwardSessions } from "./ForwardList";
import { rich, useI18n, type Said } from "../lib/i18n-context";
import type { Translate } from "../lib/i18n";
import { useWriteBlock } from "../lib/write-guard-context";
import { WriteBlockNote, WriteButton } from "./WriteBlock";
import { useSavedForwards } from "../lib/saved-forwards-context";
import { MAX_SAVED_FORWARDS } from "../lib/port-forward-contract";

export { localAddress };

function choiceLabel(choice: PortChoice, kind: "pod" | "service", t: Translate): string {
  const parts = [String(choice.port)];
  if (choice.name) parts.push(choice.name);
  if (choice.protocol !== "TCP") parts.push(choice.protocol);
  const text = parts.join(" · ");
  if (kind === "service") {
    return t("pf.choiceService", {
      text,
      target: choice.target ?? "?",
      count: choice.endpoints ?? 0,
    });
  }
  return choice.target ? t("pf.choicePod", { text, target: choice.target }) : text;
}

/**
 * Port-forward of the opened Pod or Service to a loopback port of this machine. The address is one
 * of the two loopback ones and nothing else; the backend confirms the local port is free, resolves
 * a Service to one ready Pod and checks that Pod's UID again at every connection. The sessions of
 * this window are listed with their real state, and one that lost its Pod says so and is not
 * redirected. Nothing is read from the cluster until asked.
 */
export function PortForwardPanel({
  reference,
  contextLabel,
}: {
  reference: ResourceRef;
  contextLabel: string;
}) {
  const { t, tb, say } = useI18n();
  const block = useWriteBlock(reference.connectionId);
  const note = useId();
  const kind = forwardableReference(reference);
  const [plan, setPlan] = useState<ForwardPlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<Said | null>(null);
  const [remote, setRemote] = useState("");
  const [local, setLocal] = useState("");
  const [address, setAddress] = useState<LoopbackAddress>("127.0.0.1");
  const [follow, setFollow] = useState(false);
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<{ ok: boolean; text: Said } | null>(null);
  const savedForwards = useSavedForwards();
  const contextKey = savedForwards.keyOf(reference.connectionId);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<Said | null>(null);
  const { forwards, listError, refresh, add } = useForwardSessions();
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const planTicket = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Another target is another plan.
  const targetKey = resourceRefKey(reference);
  useEffect(() => {
    planTicket.current += 1;
    setPlan(null);
    setPlanError(null);
    setPlanning(false);
    setOpenError(null);
    setFollow(false);
    setSaveNote(null);
  }, [targetKey]);

  if (kind === null) return null;

  const remotePort = parsePortText(remote.trim());
  const localPort = local.trim() === "" ? 0 : parsePortText(local.trim());
  const chosen = plan?.ports.find((choice) => choice.port === remotePort) ?? null;
  const noPod = kind === "service" && chosen !== null && (chosen.endpoints ?? 0) === 0;

  async function inspect() {
    const ticket = ++planTicket.current;
    setPlanning(true);
    setPlanError(null);
    try {
      const found = await invokeCommand("port_forward_plan", { reference });
      if (!mounted.current || ticket !== planTicket.current) return;
      setPlan(found);
      if (remote === "" && found.ports.length > 0) setRemote(String(found.ports[0].port));
    } catch (error) {
      if (mounted.current && ticket === planTicket.current) {
        setPlan(null);
        setPlanError(failureOf(error));
      }
    } finally {
      if (mounted.current && ticket === planTicket.current) setPlanning(false);
    }
  }

  async function open() {
    if (inFlight.current || remotePort === null || localPort === null || block !== null) return;
    inFlight.current = true;
    setOpening(true);
    setOpenError(null);
    try {
      const opened = await invokeCommand("port_forward_open", {
        request: {
          reference,
          remotePort,
          localPort,
          address,
          follow: kind === "service" && follow,
        },
      });
      if (mounted.current) {
        add(opened);
        setLocal("");
      }
      void refresh();
    } catch (error) {
      if (mounted.current) setOpenError(failureOf(error));
    } finally {
      inFlight.current = false;
      if (mounted.current) setOpening(false);
    }
  }

  /** Saves the forward as typed: only the reference (never the UID of a Pod), started later by hand. */
  async function save() {
    if (
      saving ||
      remotePort === null ||
      localPort === null ||
      contextKey === null ||
      kind === null
    ) {
      return;
    }
    setSaving(true);
    setSaveNote(null);
    const name = label.trim() === "" ? `${reference.name}:${remotePort}` : label.trim();
    const failed = await savedForwards.save({
      label: name,
      context: contextKey,
      namespace: reference.namespace ?? "",
      kind,
      name: reference.name,
      remotePort,
      localPort,
      address,
      follow: kind === "service" && follow,
    });
    if (mounted.current) {
      setSaving(false);
      setSaveNote(
        failed === null
          ? { ok: true, text: { key: "pf.saveDone" } }
          : { ok: false, text: failed === "" ? { key: "pf.saveFailed" } : failed },
      );
    }
  }

  const remoteInvalid = remote.trim() !== "" && remotePort === null;
  const localInvalid = local.trim() !== "" && localPort === null;

  return (
    <section aria-label={t("pf.title")} className="editor__apply port-forward">
      <h2>{t("pf.title")}</h2>
      <p role="note" className="terminal-panel__warning">
        {rich(t("pf.warning"), {
          lead: <strong>{t("exec.warningLead")}</strong>,
          kind: kind === "pod" ? "Pod" : "Service",
          v4: <strong>127.0.0.1</strong>,
          v6: <strong>::1</strong>,
          creds: <strong>{t("pf.yourCredentials")}</strong>,
        })}
      </p>
      <WriteBlockNote block={block} id={note} />
      <div className="editor__actions">
        <button type="button" className="btn" onClick={() => void inspect()} disabled={planning}>
          {planning ? t("pf.checking") : t("pf.check")}
        </button>
        <span>
          {reference.namespace} / <strong>{reference.name}</strong> · {contextLabel}
        </span>
      </div>
      {planError && (
        <p role="alert" className="port-forward__error">
          {say(planError)}
        </p>
      )}
      {plan && (
        <div aria-label={t("pf.targetLabel")} className="port-forward__plan">
          {plan.problem ? (
            <p role="alert" className="port-forward__error">
              {tb(plan.problem)}
            </p>
          ) : (
            <p role="status">{rich(t("pf.willGo"), { pod: <code>{plan.pod}</code> })}</p>
          )}
          {plan.ports.length > 0 ? (
            <ul aria-label={t("pf.targetPorts")}>
              {plan.ports.map((choice) => (
                <li key={`${choice.port}/${choice.protocol}/${choice.name ?? ""}`}>
                  <button
                    type="button"
                    className="btn btn--small"
                    onClick={() => setRemote(String(choice.port))}
                  >
                    {t("pf.usePort", { port: choice.port })}
                  </button>{" "}
                  {choiceLabel(choice, plan.kind, t)}
                </li>
              ))}
            </ul>
          ) : (
            <p>{plan.kind === "pod" ? t("pf.podNoPorts") : t("pf.serviceNoPorts")}</p>
          )}
        </div>
      )}
      <form
        className="terminal-panel__form"
        onSubmit={(event) => {
          event.preventDefault();
          void open();
        }}
      >
        <label>
          {kind === "pod" ? t("pf.portOnPod") : t("pf.portOfService")}
          <input
            aria-label={kind === "pod" ? t("pf.portOnPod") : t("pf.portOfService")}
            inputMode="numeric"
            autoComplete="off"
            value={remote}
            aria-invalid={remoteInvalid}
            onChange={(event) => setRemote(event.target.value)}
          />
        </label>
        <label>
          {t("pf.localPort")}
          <input
            aria-label={t("pf.localPortShort")}
            inputMode="numeric"
            autoComplete="off"
            value={local}
            placeholder={t("pf.automatic")}
            aria-invalid={localInvalid}
            onChange={(event) => setLocal(event.target.value)}
          />
        </label>
        <label>
          {t("pf.localAddress")}
          <select
            aria-label={t("pf.localAddress")}
            value={address}
            onChange={(event) => setAddress(event.target.value as LoopbackAddress)}
          >
            <option value="127.0.0.1">127.0.0.1 (IPv4)</option>
            <option value="::1">::1 (IPv6)</option>
          </select>
        </label>
        {kind === "service" && (
          <label className="port-forward__follow">
            <input
              type="checkbox"
              checked={follow}
              onChange={(event) => setFollow(event.target.checked)}
            />{" "}
            {t("pf.followOption")}
          </label>
        )}
        <WriteButton
          type="submit"
          block={block}
          noteId={note}
          className="btn btn--primary"
          disabled={opening || remotePort === null || localPort === null}
        >
          {opening ? t("pf.opening") : t("pf.open")}
        </WriteButton>
      </form>
      {kind === "service" && <p className="port-forward__recovery">{t("pf.followHelp")}</p>}
      {contextKey !== null && (
        <div className="editor__actions">
          <label>
            {t("pf.saveName")}
            <input
              aria-label={t("pf.saveName")}
              autoComplete="off"
              maxLength={80}
              value={label}
              placeholder={`${reference.name}:${remote.trim() || "…"}`}
              onChange={(event) => setLabel(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn"
            title={t("pf.saveHelp", { max: MAX_SAVED_FORWARDS })}
            disabled={saving || remotePort === null || localPort === null}
            onClick={() => void save()}
          >
            {saving ? t("pf.saving") : t("pf.save")}
          </button>
        </div>
      )}
      {saveNote && (
        <p
          role={saveNote.ok ? "status" : "alert"}
          className={saveNote.ok ? undefined : "port-forward__error"}
        >
          {say(saveNote.text)}
        </p>
      )}
      {(remoteInvalid || localInvalid) && (
        <p role="alert" className="port-forward__error">
          {t("pf.portsInvalid")}
        </p>
      )}
      {noPod && (
        <p role="note" className="port-forward__error">
          {t("pf.noReady")}
        </p>
      )}
      {openError && (
        <p role="alert" className="port-forward__error">
          {say(openError)}
        </p>
      )}
      <h3>{t("pf.thisWindow")}</h3>
      {listError && (
        <p role="alert" className="port-forward__error">
          {t("pf.listFailed", { error: say(listError) })}
        </p>
      )}
      <ForwardList forwards={forwards} refresh={refresh} onOpened={add} />
    </section>
  );
}
