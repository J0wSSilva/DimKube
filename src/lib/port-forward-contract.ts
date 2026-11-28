import { findBackendMessage } from "./backend-messages.ts";
import type {
  ForwardInfo,
  ForwardIssue,
  ForwardPlan,
  ForwardState,
  PortChoice,
  ProbeOutcome,
  ForwardSwitch,
  ReconnectPlan,
  ResourceRef,
  SavedForward,
  SavedPlan,
} from "../types";
import { resourceRefKey } from "./resources.ts";

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Most connections one session carries at once; the backend refuses more. */
export const MAX_FORWARD_CONNECTIONS = 32;
const STATES = new Set<ForwardState>(["listening", "searching", "target-lost", "stopped"]);
/** Moves of a followed Service the backend keeps and the screen shows. */
export const MAX_FORWARD_HISTORY = 10;
/** Forwards the user can save; the backend refuses more. */
export const MAX_SAVED_FORWARDS = 50;
const MAX_LABEL_CHARS = 80;
const ADDRESSES = new Set(["127.0.0.1", "::1"]);
const ISSUES = new Set<ForwardIssue>([
  "denied",
  "unauthorized",
  "websocket",
  "refused",
  "limit",
  "timeout",
  "other",
]);

function port(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;
}

function count(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

/** Whether `text` is a port number the user may type: digits only, 1 to 65535. */
export function parsePortText(text: string): number | null {
  if (!/^[0-9]{1,5}$/.test(text)) return null;
  const value = Number(text);
  return port(value) ? value : null;
}

/** Only Pods and Services of a namespace can be forwarded. */
/** The backend's answer to closing a session that is already gone: what closing wanted anyway. */
export function isGoneForward(text: string): boolean {
  return findBackendMessage(text)?.key === "be.portForward.portForwardDesconhecidoJa";
}

export function forwardableReference(reference: ResourceRef): "pod" | "service" | null {
  if (reference.group !== "" || reference.version !== "v1" || reference.namespace === null) {
    return null;
  }
  if (reference.resource === "pods") return "pod";
  if (reference.resource === "services") return "service";
  return null;
}

function parseChoice(value: unknown, kind: "pod" | "service"): PortChoice {
  if (
    !object(value) ||
    !(value.name === null || typeof value.name === "string") ||
    !port(value.port) ||
    typeof value.protocol !== "string" ||
    !value.protocol ||
    !(value.target === null || typeof value.target === "string") ||
    // Endpoint counts exist for Services and only for them.
    (kind === "service" ? !count(value.endpoints) : value.endpoints !== null)
  ) {
    throw new Error("Resposta de portas inválida.");
  }
  return value as PortChoice;
}

/** What a target offers: its ports, the Pod that would take the traffic and any problem. */
export function parsePlan(value: unknown): ForwardPlan {
  const fail = () => new Error("Resposta do plano de port-forward inválida.");
  if (
    !object(value) ||
    (value.kind !== "pod" && value.kind !== "service") ||
    !Array.isArray(value.ports) ||
    value.ports.length > 64 ||
    !(value.pod === null || typeof value.pod === "string") ||
    !(value.problem === null || typeof value.problem === "string")
  ) {
    throw fail();
  }
  const kind = value.kind;
  const ports = value.ports.map((choice) => parseChoice(choice, kind));
  // A target without a problem names the Pod that would take the traffic.
  if (value.problem === null && value.pod === null) throw fail();
  return { kind, ports, pod: value.pod, problem: value.problem };
}

function validSwitch(value: unknown): value is ForwardSwitch {
  return (
    object(value) &&
    count(value.at) &&
    ["fromPod", "fromUid", "toPod", "toUid", "reason"].every(
      (key) => typeof value[key] === "string" && (value[key] as string) !== "",
    ) &&
    // A move is always to another Pod: UIDs are what identify one.
    value.fromUid !== value.toUid
  );
}

/**
 * One port-forward. Counters are whole numbers; an address is one of the two loopback ones; a
 * session that is over says why; a Service session names the Service port and a Pod one does not;
 * no more connections are active than were ever made or than the backend carries.
 */
export function parseForward(value: unknown): ForwardInfo {
  const fail = () => new Error("Resposta de port-forward inválida.");
  if (
    !object(value) ||
    typeof value.id !== "string" ||
    !/^pf-[0-9]{1,12}$/.test(value.id) ||
    !object(value.reference) ||
    (value.kind !== "pod" && value.kind !== "service") ||
    typeof value.pod !== "string" ||
    !value.pod ||
    typeof value.podUid !== "string" ||
    !value.podUid ||
    !port(value.remotePort) ||
    !(value.servicePort === null || port(value.servicePort)) ||
    typeof value.address !== "string" ||
    !ADDRESSES.has(value.address) ||
    !port(value.localPort) ||
    typeof value.state !== "string" ||
    !STATES.has(value.state as ForwardState) ||
    !(value.message === null || typeof value.message === "string") ||
    !(value.issue === null || ISSUES.has(value.issue as ForwardIssue)) ||
    !count(value.active) ||
    value.active > MAX_FORWARD_CONNECTIONS ||
    !count(value.total) ||
    value.active > value.total ||
    !count(value.failed) ||
    !count(value.bytesIn) ||
    !count(value.bytesOut) ||
    (value.kind === "service") !== (value.servicePort !== null) ||
    typeof value.follow !== "boolean" ||
    // Only a Service is followed.
    (value.follow && value.kind !== "service") ||
    !count(value.switches) ||
    !Array.isArray(value.history) ||
    value.history.length > MAX_FORWARD_HISTORY ||
    value.history.length > value.switches ||
    !value.history.every(validSwitch) ||
    // A pinned session never moves: no move, no history.
    (!value.follow && value.switches !== 0)
  ) {
    throw fail();
  }
  const reference = value.reference as ResourceRef;
  if (forwardableReference(reference) !== value.kind) throw fail();
  // A session that is over says why. A problem kind belongs to a live session and comes with
  // its words.
  if (value.state !== "listening" && !value.message) throw fail();
  if (value.issue !== null && (value.state !== "listening" || !value.message)) throw fail();
  // The Pod it works through now is the one the last move went to.
  const history = value.history as ForwardSwitch[];
  if (history.length > 0 && history[history.length - 1].toUid !== value.podUid) throw fail();
  if (value.kind === "pod" && value.pod !== reference.name) throw fail();
  return value as unknown as ForwardInfo;
}

export function parseForwards(value: unknown): ForwardInfo[] {
  if (!Array.isArray(value) || value.length > 64) {
    throw new Error("Resposta da lista de port-forwards inválida.");
  }
  const forwards = value.map(parseForward);
  if (new Set(forwards.map((forward) => forward.id)).size !== forwards.length) {
    throw new Error("Resposta da lista de port-forwards inválida.");
  }
  return forwards;
}

/** What was opened must be what was asked: same target, same port, same address, listening. */
export function parseOpened(
  value: unknown,
  asked: {
    reference: ResourceRef;
    remotePort: number;
    localPort: number;
    address: string;
    follow: boolean;
  },
): ForwardInfo {
  const forward = parseForward(value);
  const expectedPort = forward.kind === "service" ? forward.servicePort : forward.remotePort;
  if (
    resourceRefKey(forward.reference) !== resourceRefKey(asked.reference) ||
    expectedPort !== asked.remotePort ||
    forward.address !== asked.address ||
    forward.follow !== asked.follow ||
    (asked.localPort !== 0 && forward.localPort !== asked.localPort) ||
    forward.state !== "listening"
  ) {
    throw new Error("Resposta de port-forward incompatível com o pedido.");
  }
  return forward;
}

/** A new port-forward is a new session: new id, nothing carried over, and the Pod confirmed. */
export function parseReconnected(
  value: unknown,
  asked: { id: string; podUid: string; localPort: number },
): ForwardInfo {
  const forward = parseForward(value);
  if (
    forward.id === asked.id ||
    forward.state !== "listening" ||
    forward.podUid !== asked.podUid ||
    (asked.localPort !== 0 && forward.localPort !== asked.localPort) ||
    forward.total !== 0 ||
    forward.failed !== 0 ||
    forward.bytesIn !== 0 ||
    forward.bytesOut !== 0 ||
    forward.message !== null ||
    forward.switches !== 0
  ) {
    throw new Error("Resposta de reconexão incompatível com o pedido.");
  }
  return forward;
}

/**
 * What reconnecting would do. It answers the session that was asked about; "same Pod" agrees with
 * the two UIDs; a Service session names the Service port and a Pod one does not.
 */
export function parseReconnectPlan(value: unknown, id: string): ReconnectPlan {
  const fail = () => new Error("Resposta do plano de reconexão inválida.");
  if (
    !object(value) ||
    value.id !== id ||
    (value.kind !== "pod" && value.kind !== "service") ||
    typeof value.pod !== "string" ||
    !value.pod ||
    typeof value.podUid !== "string" ||
    !value.podUid ||
    typeof value.previousPod !== "string" ||
    !value.previousPod ||
    typeof value.previousPodUid !== "string" ||
    !value.previousPodUid ||
    typeof value.samePod !== "boolean" ||
    value.samePod !== (value.podUid === value.previousPodUid) ||
    !port(value.remotePort) ||
    !(value.servicePort === null || port(value.servicePort)) ||
    (value.kind === "service") !== (value.servicePort !== null) ||
    typeof value.address !== "string" ||
    !ADDRESSES.has(value.address) ||
    !port(value.previousLocalPort) ||
    typeof value.previousPortFree !== "boolean"
  ) {
    throw fail();
  }
  return value as unknown as ReconnectPlan;
}

/** A probe answers the session it was made for and says in words what it found. */
export function parseProbe(value: unknown, id: string): ProbeOutcome {
  const fail = () => new Error("Resposta do teste de acesso inválida.");
  if (
    !object(value) ||
    typeof value.ok !== "boolean" ||
    typeof value.message !== "string" ||
    !value.message
  ) {
    throw fail();
  }
  const forward = parseForward(value.forward);
  // A good probe leaves no problem behind; a failed one that left the session alive names it.
  if (forward.id !== id || (value.ok && forward.issue !== null)) throw fail();
  return { ok: value.ok, message: value.message, forward };
}

/** A saved forward as the preferences hold it: a reference, never a UID, a token or a Secret. */
export function validSavedForward(value: unknown): value is SavedForward {
  return (
    object(value) &&
    Object.keys(value).length === 10 &&
    typeof value.id === "string" &&
    /^sf-[0-9]{1,9}$/.test(value.id) &&
    typeof value.label === "string" &&
    value.label.trim() !== "" &&
    Array.from(value.label).length <= MAX_LABEL_CHARS &&
    !/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(value.label) &&
    typeof value.context === "string" &&
    typeof value.namespace === "string" &&
    /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(value.namespace) &&
    (value.kind === "pod" || value.kind === "service") &&
    typeof value.name === "string" &&
    /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(value.name) &&
    value.name.length <= (value.kind === "pod" ? 253 : 63) &&
    (value.kind === "pod" || !value.name.includes(".")) &&
    port(value.remotePort) &&
    // 0 is "any free port".
    Number.isInteger(value.localPort) &&
    (value.localPort as number) >= 0 &&
    (value.localPort as number) <= 65535 &&
    typeof value.address === "string" &&
    ADDRESSES.has(value.address) &&
    typeof value.follow === "boolean" &&
    (!value.follow || value.kind === "service")
  );
}

/** What starting a saved forward would do: it answers the one asked about, loopback only. */
export function parseSavedPlan(value: unknown, id: string): SavedPlan {
  const fail = () => new Error("Resposta do plano do port-forward salvo inválida.");
  if (
    !object(value) ||
    value.id !== id ||
    typeof value.connectionId !== "string" ||
    !value.connectionId ||
    (value.kind !== "pod" && value.kind !== "service") ||
    typeof value.pod !== "string" ||
    !value.pod ||
    typeof value.podUid !== "string" ||
    !value.podUid ||
    !port(value.remotePort) ||
    !(value.servicePort === null || port(value.servicePort)) ||
    (value.kind === "service") !== (value.servicePort !== null) ||
    typeof value.address !== "string" ||
    !ADDRESSES.has(value.address) ||
    !Number.isInteger(value.localPort) ||
    (value.localPort as number) < 0 ||
    (value.localPort as number) > 65535 ||
    typeof value.localPortFree !== "boolean" ||
    typeof value.follow !== "boolean" ||
    (value.follow && value.kind !== "service")
  ) {
    throw fail();
  }
  return value as unknown as SavedPlan;
}

/** A forward started from a saved one is a new session on the Pod the user confirmed. */
export function parseSavedStarted(
  value: unknown,
  asked: { podUid: string; localPort: number },
): ForwardInfo {
  const forward = parseForward(value);
  if (
    forward.state !== "listening" ||
    forward.podUid !== asked.podUid ||
    (asked.localPort !== 0 && forward.localPort !== asked.localPort) ||
    forward.total !== 0 ||
    forward.switches !== 0 ||
    forward.message !== null
  ) {
    throw new Error("Resposta de port-forward incompatível com o pedido.");
  }
  return forward;
}
