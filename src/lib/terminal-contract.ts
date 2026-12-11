import type {
  DependencyInfo,
  OpenedWorkload,
  ResourceRef,
  ShellInfo,
  TerminalPoll,
  TerminalState,
} from "../types";
import { WANTED_DEPENDENCIES } from "./dependencies.ts";
import { decodeBase64 } from "./base64.ts";

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const SHELL_IDS = new Set(["pwsh", "powershell", "cmd", "bash", "zsh", "fish", "sh", "wsl"]);

/** The shells found on this machine: known ids, unique, with at most one default. */
export function parseShells(value: unknown): ShellInfo[] {
  const fail = () => new Error("Resposta de shells inválida.");
  if (!Array.isArray(value)) throw fail();
  const seen = new Set<string>();
  let defaults = 0;
  for (const shell of value) {
    if (
      !object(shell) ||
      typeof shell.id !== "string" ||
      !SHELL_IDS.has(shell.id) ||
      seen.has(shell.id) ||
      typeof shell.label !== "string" ||
      !shell.label ||
      typeof shell.path !== "string" ||
      !shell.path ||
      typeof shell.default !== "boolean"
    ) {
      throw fail();
    }
    seen.add(shell.id);
    if (shell.default) defaults += 1;
  }
  if (defaults > 1 || (value.length > 0 && defaults === 0)) throw fail();
  return value as ShellInfo[];
}

/**
 * The programs outside the app: exactly the fixed list, in its order, each with a known status; a
 * program that is missing has no path and one that was found has an absolute one.
 */
export function parseDependencies(value: unknown): DependencyInfo[] {
  const fail = () => new Error("Resposta de dependências inválida.");
  if (!Array.isArray(value) || value.length !== WANTED_DEPENDENCIES.length) throw fail();
  value.forEach((item, index) => {
    const wanted = WANTED_DEPENDENCIES[index];
    if (
      !object(item) ||
      item.id !== wanted.id ||
      item.label !== wanted.label ||
      item.role !== wanted.role ||
      !["found", "script", "missing"].includes(item.status as string)
    ) {
      throw fail();
    }
    const absolute =
      typeof item.path === "string" &&
      item.path.length > 0 &&
      item.path.length <= 4096 &&
      !/[\u0000-\u001f\u007f]/.test(item.path) &&
      (/^[A-Za-z]:[\\/]/.test(item.path) ||
        item.path.startsWith("/") ||
        item.path.startsWith("\\\\"));
    if (item.status === "missing" ? item.path !== null : !absolute) throw fail();
  });
  return value as DependencyInfo[];
}

const STATES = new Set<TerminalState>(["running", "exited", "stopped"]);

/**
 * One poll of a terminal. The position only moves forward from `after`; the bytes are valid
 * base64; a terminal that is over says why (and a running one never says it is closed).
 */
export function parseTerminalPoll(value: unknown, after: number): TerminalPoll {
  const fail = () => new Error("Resposta do terminal inválida.");
  if (
    !object(value) ||
    !Number.isInteger(value.seq) ||
    (value.seq as number) < after ||
    typeof value.state !== "string" ||
    !STATES.has(value.state as TerminalState) ||
    !(value.exitCode === null || Number.isInteger(value.exitCode)) ||
    !(value.signal === null || typeof value.signal === "string") ||
    !(value.message === null || typeof value.message === "string") ||
    typeof value.data !== "string" ||
    decodeBase64(value.data) === null ||
    !Number.isInteger(value.lost) ||
    (value.lost as number) < 0 ||
    typeof value.closed !== "boolean"
  ) {
    throw fail();
  }
  if (value.state === "running" && (value.closed || value.exitCode !== null)) throw fail();
  // Output after the position asked for needs the position to have moved.
  if (value.data !== "" && (value.seq as number) === after) throw fail();
  return value as TerminalPoll;
}

/** The controllers whose shortcut picks a Pod: `group/version/resource`. */
const CONTROLLERS = new Set([
  "apps/v1/deployments",
  "apps/v1/statefulsets",
  "apps/v1/daemonsets",
  "apps/v1/replicasets",
  "batch/v1/jobs",
]);

/** Whether the shortcut that opens a terminal in a Pod it picks applies to this resource. */
export function controllerReference(reference: ResourceRef): boolean {
  return (
    reference.namespace !== null &&
    CONTROLLERS.has(`${reference.group}/${reference.version}/${reference.resource}`)
  );
}

/** What the backend picked for a controller shortcut: a session and plain names. */
export function parseOpenedWorkload(value: unknown): OpenedWorkload {
  const name = (text: unknown) =>
    typeof text === "string" &&
    text.length > 0 &&
    text.length <= 253 &&
    !/[\s\x00-\x1f]/.test(text);
  if (
    !object(value) ||
    typeof value.id !== "string" ||
    !/^pty-\d+$/.test(value.id) ||
    !name(value.pod) ||
    !name(value.container)
  ) {
    throw new Error("Resposta do terminal inválida.");
  }
  return value as OpenedWorkload;
}
