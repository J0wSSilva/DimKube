import { aliasKey } from "./connections.ts";
import { validAliasKey } from "./preferences-contract.ts";
import { RESOURCES, validCustomTarget, type TableRow } from "./resources.ts";
import type {
  ConnectionInfo,
  CustomTarget,
  ResourceKind,
  ResourceRef,
  SavedSession,
  SessionActive,
  SessionTab,
  SessionTool,
  SessionView,
} from "../types";

/** The same limits and rules as the backend (`session_state.rs`); an answer beyond them is not trusted. */
export const MAX_TABS = 50;
export const MAX_SELECTED = 64;
/**
 * The tools the file may name, the same list as the backend. "preferences" is kept so that a file
 * written when Preferences were a tab is still valid; the screen no longer writes it nor reopens
 * it, since Preferences are a modal dialog outside the session.
 */
export const SESSION_TOOLS: SessionTool[] = ["port-forwards", "preferences"];
const MAX_NAME = 253;
const MAX_UID = 64;
const MAX_MESSAGE = 1000;
const PROBLEMS = ["unreadable", "too-large", "newer", "save-failed"];
const KIND_NAME = /^[a-z][a-z0-9-]*$/;
const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

export const EMPTY_SESSION: SavedSession = {
  selected: [],
  namespace: null,
  kind: "pods",
  custom: null,
  tools: [],
  tabs: [],
  active: { kind: "list" },
};

const invalid = () => new Error("Resposta de sessão inválida.");

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const found = Object.keys(value);
  return found.length === keys.length && keys.every((key) => key in value);
}

const dnsLabel = (text: string) => DNS_LABEL.test(text);
const groupOk = (text: string) =>
  text === "" || (text.length <= 253 && text.split(".").every(dnsLabel));
const unsafe = (text: string) =>
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩/\\]/.test(text);

/** What the API accepts as the name of an object, which is wider than a DNS name (`system:node`). */
function objectNameOk(text: string): boolean {
  const count = Array.from(text).length;
  return count >= 1 && count <= MAX_NAME && !unsafe(text) && text !== "." && text !== "..";
}

function uidOk(text: string): boolean {
  return text.length >= 1 && text.length <= MAX_UID && /^[A-Za-z0-9-]+$/.test(text);
}

function tabOk(tab: SessionTab): boolean {
  return (
    validAliasKey(tab.connection) &&
    groupOk(tab.group) &&
    dnsLabel(tab.version) &&
    dnsLabel(tab.resource) &&
    (tab.namespace === null || dnsLabel(tab.namespace)) &&
    objectNameOk(tab.name) &&
    uidOk(tab.uid)
  );
}

const unique = (list: string[]) => new Set(list).size === list.length;

/** Every rule the backend checks before it keeps a session, in the same words. */
export function sessionOk(session: SavedSession): boolean {
  if (
    session.selected.length > MAX_SELECTED ||
    !session.selected.every(validAliasKey) ||
    !unique(session.selected) ||
    (session.namespace !== null && !dnsLabel(session.namespace)) ||
    !KIND_NAME.test(session.kind) ||
    session.kind.length > 63 ||
    (session.custom !== null &&
      (session.custom.group === "" || !validCustomTarget(session.custom))) ||
    session.tools.length > SESSION_TOOLS.length ||
    !session.tools.every((tool) => SESSION_TOOLS.includes(tool)) ||
    !unique(session.tools) ||
    session.tabs.length > MAX_TABS ||
    !session.tabs.every(tabOk)
  ) {
    return false;
  }
  const identities = session.tabs.map((tab) => JSON.stringify(tab));
  if (!unique(identities)) return false;
  const { active } = session;
  if (active.kind === "tool") return session.tools.includes(active.name);
  if (active.kind === "detail") return active.index < session.tabs.length;
  return true;
}

function parseTab(value: unknown): SessionTab {
  if (
    !object(value) ||
    !exactKeys(value, ["connection", "group", "version", "resource", "namespace", "name", "uid"]) ||
    typeof value.connection !== "string" ||
    typeof value.group !== "string" ||
    typeof value.version !== "string" ||
    typeof value.resource !== "string" ||
    !(value.namespace === null || typeof value.namespace === "string") ||
    typeof value.name !== "string" ||
    typeof value.uid !== "string"
  ) {
    throw invalid();
  }
  return value as unknown as SessionTab;
}

function parseActive(value: unknown): SessionActive {
  if (!object(value) || typeof value.kind !== "string") throw invalid();
  if (value.kind === "list" && exactKeys(value, ["kind"])) return { kind: "list" };
  if (
    value.kind === "tool" &&
    exactKeys(value, ["kind", "name"]) &&
    SESSION_TOOLS.includes(value.name as SessionTool)
  ) {
    return { kind: "tool", name: value.name as SessionTool };
  }
  if (
    value.kind === "detail" &&
    exactKeys(value, ["kind", "index"]) &&
    typeof value.index === "number" &&
    Number.isInteger(value.index) &&
    value.index >= 0
  ) {
    return { kind: "detail", index: value.index };
  }
  throw invalid();
}

function parseSession(value: unknown): SavedSession {
  if (
    !object(value) ||
    !exactKeys(value, ["selected", "namespace", "kind", "custom", "tools", "tabs", "active"]) ||
    !Array.isArray(value.selected) ||
    !value.selected.every((key) => typeof key === "string") ||
    !(value.namespace === null || typeof value.namespace === "string") ||
    typeof value.kind !== "string" ||
    !Array.isArray(value.tools) ||
    !Array.isArray(value.tabs)
  ) {
    throw invalid();
  }
  let custom: CustomTarget | null = null;
  if (value.custom !== null) {
    if (
      !object(value.custom) ||
      !exactKeys(value.custom, ["group", "plural"]) ||
      typeof value.custom.group !== "string" ||
      typeof value.custom.plural !== "string"
    ) {
      throw invalid();
    }
    custom = { group: value.custom.group, plural: value.custom.plural };
  }
  const session: SavedSession = {
    selected: value.selected as string[],
    namespace: value.namespace,
    kind: value.kind,
    custom,
    tools: value.tools as SessionTool[],
    tabs: value.tabs.map(parseTab),
    active: parseActive(value.active),
  };
  if (!sessionOk(session)) throw invalid();
  return session;
}

/** What the backend says about the saved session, checked field by field. */
export function parseSessionView(value: unknown): SessionView {
  if (
    !object(value) ||
    !exactKeys(value, ["remember", "session", "dropped", "problem"]) ||
    typeof value.remember !== "boolean" ||
    typeof value.dropped !== "number" ||
    !Number.isInteger(value.dropped) ||
    value.dropped < 0
  ) {
    throw invalid();
  }
  const { problem } = value;
  if (problem !== null) {
    if (
      !object(problem) ||
      !exactKeys(problem, ["kind", "message"]) ||
      typeof problem.kind !== "string" ||
      !PROBLEMS.includes(problem.kind) ||
      typeof problem.message !== "string" ||
      problem.message === "" ||
      problem.message.length > MAX_MESSAGE
    ) {
      throw invalid();
    }
  }
  return {
    remember: value.remember,
    session: parseSession(value.session),
    dropped: value.dropped,
    problem: problem as SessionView["problem"],
  };
}

// --- from the screen to a session ----------------------------------------------------------------

export type SessionInput = {
  connections: ConnectionInfo[];
  /** Connection ids. */
  selectedContexts: string[];
  namespace: string | null;
  kind: ResourceKind;
  custom: CustomTarget | null;
  tools: SessionTool[];
  /** The open object tabs, in order. */
  tabs: { id: string; reference: ResourceRef }[];
  /** `list`, a tool name, or the id of an object tab. */
  activeTab: string;
};

/**
 * The session as the backend keeps it. Connections are named by `[source, name]`, so the ids that
 * restart with every execution never reach the file. Whatever cannot be named (a connection that
 * is gone) or does not pass the rules is left out, never sent to be refused.
 */
export function snapshotSession(input: SessionInput): SavedSession {
  const keys = new Map(input.connections.map((row) => [row.id, aliasKey(row)]));
  const selected = input.selectedContexts
    .map((id) => keys.get(id))
    .filter((key): key is string => key !== undefined && validAliasKey(key))
    .filter((key, index, all) => all.indexOf(key) === index)
    .slice(0, MAX_SELECTED);

  const saved: { id: string; tab: SessionTab }[] = [];
  for (const { id, reference } of input.tabs) {
    const connection = keys.get(reference.connectionId);
    if (connection === undefined) continue;
    const tab: SessionTab = {
      connection,
      group: reference.group,
      version: reference.version,
      resource: reference.resource,
      namespace: reference.namespace,
      name: reference.name,
      uid: reference.uid,
    };
    if (!tabOk(tab)) continue;
    if (saved.some((other) => JSON.stringify(other.tab) === JSON.stringify(tab))) continue;
    if (saved.length >= MAX_TABS) break;
    saved.push({ id, tab });
  }

  let active: SessionActive = { kind: "list" };
  const position = saved.findIndex((entry) => entry.id === input.activeTab);
  if (position >= 0) active = { kind: "detail", index: position };
  else if (SESSION_TOOLS.includes(input.activeTab as SessionTool)) {
    if (input.tools.includes(input.activeTab as SessionTool))
      active = { kind: "tool", name: input.activeTab as SessionTool };
  }

  const custom = input.custom && validCustomTarget(input.custom) ? input.custom : null;
  return {
    selected,
    namespace: input.namespace !== null && dnsLabel(input.namespace) ? input.namespace : null,
    kind: input.kind,
    custom: custom && custom.group !== "" ? custom : null,
    tools: SESSION_TOOLS.filter((tool) => input.tools.includes(tool)),
    tabs: saved.map((entry) => entry.tab),
    active,
  };
}

// --- from a session to the screen ----------------------------------------------------------------

export type RestoredTab = { row: TableRow };

export type RestorePlan = {
  /** Connection ids of the saved selection that still exist (empty: choose as on a first run). */
  selected: string[];
  namespace: string | null;
  kind: ResourceKind;
  custom: CustomTarget | null;
  tools: SessionTool[];
  tabs: RestoredTab[];
  active: SessionActive;
  /** Things of the saved session that could not come back. */
  skipped: number;
};

/** The row a restored tab starts from: its identity and nothing else, until the user loads it. */
export function restoredRow(reference: ResourceRef): TableRow {
  return {
    reference,
    uid: reference.uid,
    name: reference.name,
    namespace: reference.namespace,
    status: null,
    detail: null,
    ready: null,
    restarts: null,
    ageSeconds: null,
    context: reference.connectionId,
  };
}

/**
 * What to put back, given the connections this run has. Connections are matched by `[source,
 * name]`; a tab whose connection is gone is left out and counted, and the focus follows its tab to
 * the new position or goes to the table. Nothing here talks to a cluster.
 */
export function planRestore(
  view: SessionView | null,
  connections: ConnectionInfo[],
): RestorePlan | null {
  if (view === null || !view.remember) return null;
  const { session } = view;
  const ids = new Map(connections.map((row) => [aliasKey(row), row.id]));
  let skipped = view.dropped;

  const selected: string[] = [];
  for (const key of session.selected) {
    const id = ids.get(key);
    if (id === undefined) skipped += 1;
    else selected.push(id);
  }

  const kindKnown = RESOURCES.some((resource) => resource.id === session.kind);
  if (!kindKnown) skipped += 1;

  const tabs: RestoredTab[] = [];
  const moved = new Map<number, number>();
  session.tabs.forEach((tab, index) => {
    const connectionId = ids.get(tab.connection);
    if (connectionId === undefined) {
      skipped += 1;
      return;
    }
    moved.set(index, tabs.length);
    tabs.push({
      row: restoredRow({
        connectionId,
        group: tab.group,
        version: tab.version,
        resource: tab.resource,
        namespace: tab.namespace,
        name: tab.name,
        uid: tab.uid,
      }),
    });
  });

  let active: SessionActive = { kind: "list" };
  if (session.active.kind === "tool") active = session.active;
  else if (session.active.kind === "detail") {
    const position = moved.get(session.active.index);
    if (position !== undefined) active = { kind: "detail", index: position };
  }

  return {
    selected,
    namespace: session.namespace,
    kind: kindKnown ? (session.kind as ResourceKind) : "pods",
    custom: session.custom,
    tools: session.tools,
    tabs,
    active,
    skipped,
  };
}
