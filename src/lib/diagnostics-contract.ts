import { ptBR, type MessageKey } from "./messages/pt-BR.ts";
import type {
  ConnectivityReport,
  DiagnosticCheck,
  DiagnosticStatus,
  EnvironmentReport,
} from "../types";

/**
 * The two reports of the diagnostics. The backend sends fixed codes, never sentences; the screen
 * turns a code into text in the language in use (`diag.code.*`, `diag.fix.*` in the catalogs). A
 * code the table below does not list, in the wrong step or with the wrong status, makes the whole
 * answer invalid instead of showing something nobody checked.
 */

const STEP_SPEC = {
  source: {
    "source-ready": "ok",
    "source-unknown": "fail",
    "source-unavailable": "fail",
    "source-untrusted": "fail",
  },
  authentication: {
    "auth-exec": "ok",
    "auth-direct": "ok",
    "auth-missing": "warn",
    "auth-legacy": "fail",
    "auth-mixed": "fail",
    "auth-version": "fail",
    "auth-interactive-mode": "fail",
    "auth-interactive": "fail",
    "auth-command": "fail",
    "auth-script": "fail",
    "auth-arguments": "fail",
    "auth-environment": "fail",
    "skipped-previous": "skipped",
  },
  plugin: {
    "plugin-found": "ok",
    "plugin-missing": "fail",
    "plugin-script": "fail",
    "plugin-relative": "warn",
    "not-applicable": "skipped",
    "skipped-previous": "skipped",
  },
  address: {
    "server-ok": "ok",
    "server-http": "warn",
    "server-missing": "fail",
    "server-invalid": "fail",
    "server-scheme": "fail",
    "skipped-previous": "skipped",
  },
  proxy: {
    "proxy-none": "ok",
    "proxy-kubeconfig": "ok",
    "proxy-env": "ok",
    "proxy-invalid": "fail",
    "proxy-scheme": "fail",
    "skipped-previous": "skipped",
  },
  dns: {
    "dns-ok": "ok",
    "dns-literal": "skipped",
    "dns-failed": "fail",
    "dns-timeout": "fail",
    "skipped-previous": "skipped",
  },
  tcp: {
    "tcp-ok": "ok",
    "tcp-refused": "fail",
    "tcp-timeout": "fail",
    "tcp-unreachable": "fail",
    "tcp-failed": "fail",
    "skipped-previous": "skipped",
  },
  api: {
    "api-ok": "ok",
    "api-version": "warn",
    "api-version-unknown": "warn",
    "api-403": "warn",
    "api-401": "fail",
    "api-404": "fail",
    "api-proxy-auth": "fail",
    "api-gateway": "fail",
    "api-http": "fail",
    "api-timeout": "fail",
    "api-tls": "fail",
    "api-network": "fail",
    "api-failed": "fail",
    "api-client": "fail",
    "source-unavailable": "fail",
    "proxy-scheme": "fail",
    "skipped-previous": "skipped",
  },
} as const;

const ENVIRONMENT_SPEC = {
  connections: {
    "connections-loaded": "ok",
    "connections-none": "warn",
    "connections-unavailable": "warn",
    "connections-untrusted": "warn",
  },
  kubectl: { "kubectl-found": "ok", "kubectl-missing": "warn" },
  shells: { "shells-found": "ok", "shells-none": "warn" },
  proxy: {
    "proxy-none": "ok",
    "proxy-env": "ok",
    "proxy-invalid": "fail",
    "proxy-scheme": "fail",
    "proxy-ignored": "warn",
  },
  plugin: {
    "plugin-found": "ok",
    "plugin-missing": "fail",
    "plugin-script": "fail",
    "plugin-relative": "warn",
  },
} as const;

export type StepId = keyof typeof STEP_SPEC;
export type EnvironmentId = keyof typeof ENVIRONMENT_SPEC;
export type StepCode = { [K in StepId]: keyof (typeof STEP_SPEC)[K] }[StepId];
export type EnvironmentCode = {
  [K in EnvironmentId]: keyof (typeof ENVIRONMENT_SPEC)[K];
}[EnvironmentId];
export type CheckCode = StepCode | EnvironmentCode;

export const STEP_IDS = Object.keys(STEP_SPEC) as StepId[];
export const ENVIRONMENT_IDS = Object.keys(ENVIRONMENT_SPEC) as EnvironmentId[];

/** Every code that can reach the screen, once, whichever report it comes in. */
export const ALL_CODES: CheckCode[] = [
  ...new Set([
    ...Object.values(STEP_SPEC).flatMap((codes) => Object.keys(codes)),
    ...Object.values(ENVIRONMENT_SPEC).flatMap((codes) => Object.keys(codes)),
  ]),
] as CheckCode[];

/** The codes that are a problem (a warning or a failure) in at least one place: they carry advice. */
export const PROBLEM_CODES: CheckCode[] = ALL_CODES.filter((code) =>
  [...Object.values(STEP_SPEC), ...Object.values(ENVIRONMENT_SPEC)].some((codes) => {
    const status = (codes as Record<string, DiagnosticStatus>)[code];
    return status === "warn" || status === "fail";
  }),
);

const STATUSES: DiagnosticStatus[] = ["ok", "warn", "fail", "skipped"];
const SCOPES = ["loopback", "private", "public"];
const MAX_VALUE = 300;
const MAX_ENVIRONMENT_CHECKS = 60;

const has = (target: object, key: string) => Object.prototype.hasOwnProperty.call(target, key);

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sameKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => key in value);
}

function worst(checks: DiagnosticCheck[]): DiagnosticStatus {
  if (checks.some((check) => check.status === "fail")) return "fail";
  if (checks.some((check) => check.status === "warn")) return "warn";
  return "ok";
}

function parseCheck(
  value: unknown,
  spec: Record<string, Record<string, DiagnosticStatus>>,
  fail: () => Error,
): DiagnosticCheck {
  if (!object(value) || !sameKeys(value, ["id", "status", "code", "value", "scope"])) throw fail();
  const { id, status, code, value: shown, scope } = value;
  if (typeof id !== "string" || !has(spec, id)) throw fail();
  const codes = spec[id];
  if (typeof code !== "string" || !has(codes, code)) throw fail();
  if (typeof status !== "string" || !STATUSES.includes(status as DiagnosticStatus)) throw fail();
  if (codes[code] !== status) throw fail();
  if (!(
    shown === null ||
    (typeof shown === "string" &&
      shown.length > 0 &&
      [...shown].length <= MAX_VALUE &&
      // eslint-disable-next-line no-control-regex
      !/[\u0000-\u001f\u007f-\u009f]/.test(shown))
  )) {
    throw fail();
  }
  // Only a network step lies somewhere; the environment has no such step, so its scope is null.
  if (!(scope === null || (typeof scope === "string" && SCOPES.includes(scope) && id === "tcp"))) {
    throw fail();
  }
  return value as DiagnosticCheck;
}

/**
 * The connectivity report of one connection: the eight steps in their fixed order, each with a
 * code that belongs to it and the status that code stands for; a verdict that is the worst of the
 * steps; a path that agrees with the proxy step; and no request made after a failure before it.
 */
export function parseConnectivityReport(value: unknown, connectionId: string): ConnectivityReport {
  const fail = () => new Error("Resposta do diagnóstico inválida.");
  if (!object(value) || !sameKeys(value, ["connectionId", "via", "verdict", "steps"])) throw fail();
  if (value.connectionId !== connectionId) throw fail();
  if (value.via !== "direct" && value.via !== "proxy" && value.via !== "unknown") throw fail();
  if (!Array.isArray(value.steps) || value.steps.length !== STEP_IDS.length) throw fail();
  const steps = value.steps.map((step, index) => {
    const check = parseCheck(step, STEP_SPEC, fail);
    if (check.id !== STEP_IDS[index]) throw fail();
    return check;
  });
  if (value.verdict !== worst(steps)) throw fail();
  const proxy = steps[STEP_IDS.indexOf("proxy")];
  const proxied = proxy.code === "proxy-kubeconfig" || proxy.code === "proxy-env";
  if (value.via === "proxy" && !proxied) throw fail();
  if (value.via === "direct" && proxy.code !== "proxy-none") throw fail();
  // A step is skipped because something before it failed; the API is never asked after a failure.
  const apiIndex = STEP_IDS.indexOf("api");
  const earlier = steps.slice(0, apiIndex);
  if (earlier.some((step) => step.status === "fail") && steps[apiIndex].status !== "skipped") {
    throw fail();
  }
  if (steps[0].status === "fail" && steps.slice(1).some((step) => step.status !== "skipped")) {
    throw fail();
  }
  return value as ConnectivityReport;
}

/** The report of the dependencies on this computer: a list of checks with a verdict. */
export function parseEnvironmentReport(value: unknown): EnvironmentReport {
  const fail = () => new Error("Resposta da verificação de dependências inválida.");
  if (!object(value) || !sameKeys(value, ["platform", "verdict", "checks"])) throw fail();
  if (value.platform !== "windows" && value.platform !== "macos" && value.platform !== "linux") {
    throw fail();
  }
  if (
    !Array.isArray(value.checks) ||
    value.checks.length === 0 ||
    value.checks.length > MAX_ENVIRONMENT_CHECKS
  ) {
    throw fail();
  }
  const checks = value.checks.map((check) => parseCheck(check, ENVIRONMENT_SPEC, fail));
  // The four fixed rows are always there; programs come after them, one per name.
  for (const id of ["connections", "kubectl", "shells", "proxy"] as const) {
    if (!checks.some((check) => check.id === id)) throw fail();
  }
  if (value.verdict !== worst(checks)) throw fail();
  return value as EnvironmentReport;
}

export type Via = ConnectivityReport["via"];

/**
 * Extra advice that depends on more than the code: where the address lies, and whether the way
 * goes through a proxy. Each is a catalog key; none repeats what the code's own advice says.
 */
export function hintsFor(check: DiagnosticCheck, via: Via): HintKey[] {
  const hints: HintKey[] = [];
  const scope = check.scope;
  if (check.id === "tcp") {
    const silent = check.code === "tcp-timeout" || check.code === "tcp-unreachable";
    if (silent && scope === "private") hints.push("diag.hint.vpn");
    if (silent && scope === "public") hints.push("diag.hint.firewall");
    if (check.code === "tcp-refused" && scope === "loopback") hints.push("diag.hint.tunnel");
  }
  if (check.id === "dns" && (check.code === "dns-failed" || check.code === "dns-timeout")) {
    hints.push("diag.hint.dnsVpn");
  }
  const proxyFailure =
    (check.id === "tcp" && check.status === "fail") ||
    (check.id === "api" &&
      ["api-proxy-auth", "api-gateway", "api-network", "api-tls"].includes(check.code));
  if (via === "proxy" && proxyFailure) hints.push("diag.hint.proxy");
  return hints;
}

export type HintKey =
  | "diag.hint.vpn"
  | "diag.hint.firewall"
  | "diag.hint.tunnel"
  | "diag.hint.dnsVpn"
  | "diag.hint.proxy";

/** The first step that failed, which is where to start. */
export function firstProblem(report: ConnectivityReport): DiagnosticCheck | null {
  return report.steps.find((step) => step.status === "fail") ?? null;
}

export type FixKey = Extract<MessageKey, `diag.fix.${string}`>;

/** The catalog key of the advice for a code, if the code has any. */
export function fixKey(code: string): FixKey | null {
  const key = `diag.fix.${code}`;
  return Object.prototype.hasOwnProperty.call(ptBR, key) ? (key as FixKey) : null;
}
