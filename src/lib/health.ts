/**
 * What the contexts report as wrong, read from the lists the app already reads.
 * Pure rules, no React and no IPC, so the Node tests can pin each of them.
 *
 * Two kinds of statement are kept apart on purpose, and never mixed:
 *
 * - **Observed**: a field of a row the cluster answered, with the name of the field it came from and
 *   the value it had. A finding exists only when its rule fires on such a value, and it always carries
 *   that evidence. Nothing is inferred from names, from timing or from other objects.
 * - **Hypothesis**: a possible explanation from a small closed catalog ({@link HYPOTHESES}), reached
 *   only through an observed reason, never alone. It is worded as unconfirmed and says what to check.
 *   It is not a cause and it is not counted.
 *
 * A clean answer says only which kinds were read; a kind the cluster refused, did not answer or cut at
 * the page limit is listed as not (fully) read, never as healthy.
 */
import type { ContextResult, ResourceRow } from "../types";
import type { TableRow } from "./resources.ts";

/** The kinds the health view reads, in the order they are asked and shown. */
export const HEALTH_KINDS = [
  "nodes",
  "pods",
  "deployments",
  "statefulsets",
  "daemonsets",
  "jobs",
] as const;
export type HealthKind = (typeof HEALTH_KINDS)[number];

export type HealthSeverity = "error" | "warning" | "info";
const SEVERITY_RANK: Record<HealthSeverity, number> = { error: 0, warning: 1, info: 2 };

/** The most items one scope lists at once; the rest is counted, never hidden without saying so. */
export const MAX_LISTED_ITEMS = 200;
/** The most namespaces one context lists at once, worst first; the rest is counted the same way. */
export const MAX_LISTED_NAMESPACES = 200;

/** A field of the object (or of its list row) and the value the cluster reported for it. */
export type HealthEvidence = { source: string; value: string };

/** The names of the rules; each has a sentence `health.rule.<id>` in both languages. */
export const HEALTH_RULES = [
  "pod-failed",
  "pod-unknown",
  "pod-pending",
  "pod-waiting-error",
  "pod-container-reason",
  "pod-not-ready",
  "pod-restarted",
  "deployment-degraded",
  "deployment-progressing",
  "replicas-short",
  "job-failed",
  "node-not-ready",
  "node-unknown",
  "node-cordoned",
] as const;
export type HealthRule = (typeof HEALTH_RULES)[number];

/** The closed catalog of unconfirmed explanations; each has `health.hyp.<id>.text` and `.check`. */
export const HYPOTHESES = [
  "crash-loop",
  "image-pull",
  "image-name",
  "config-error",
  "create-error",
  "oom",
  "replicas-short",
  "node-not-ready",
] as const;
export type HypothesisId = (typeof HYPOTHESES)[number];

export type HealthFinding = {
  rule: HealthRule;
  severity: HealthSeverity;
  /** The reported value the sentence is about (a reason, a count), shown inside the sentence. */
  value: string;
  evidence: HealthEvidence[];
  /** Set only when an observed reason has an entry in the catalog. */
  hypothesis: HypothesisId | null;
};

/** One object with at least one finding. */
export type HealthItem = {
  /** Stable for the same object of the same context. */
  id: string;
  context: string;
  kind: HealthKind;
  namespace: string | null;
  name: string;
  /** The worst severity of its findings. */
  severity: HealthSeverity;
  findings: HealthFinding[];
  /** The list row as the cluster answered it; opening the object needs its reference. */
  row: TableRow;
};

const WAITING_ERRORS: Record<string, HypothesisId | null> = {
  CrashLoopBackOff: "crash-loop",
  ImagePullBackOff: "image-pull",
  ErrImagePull: "image-pull",
  InvalidImageName: "image-name",
  CreateContainerConfigError: "config-error",
  CreateContainerError: "create-error",
  RunContainerError: "create-error",
  ErrImageNeverPull: null,
};
/** Reasons of a container that is starting, or that finished its work: neither is a problem. */
const NORMAL_REASONS = new Set(["PodInitializing", "ContainerCreating", "Completed"]);

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

/** `a/b` as two counts, or null for any other text (a missing figure is never read as zero). */
export function parseFraction(value: string | null): { have: number; want: number } | null {
  const match = value === null ? null : /^(\d{1,9})\/(\d{1,9})$/.exec(value);
  return match ? { have: Number(match[1]), want: Number(match[2]) } : null;
}

/** The reason of a Pod row without its `Init:` prefix and without the previous state in brackets. */
export function baseReason(reason: string): string {
  return reason.replace(/^Init:/, "").split(" (")[0];
}

function finding(
  rule: HealthRule,
  severity: HealthSeverity,
  value: string,
  evidence: HealthEvidence[],
  hypothesis: HypothesisId | null = null,
): HealthFinding {
  return { rule, severity, value, evidence, hypothesis };
}

function podFindings(row: ResourceRow): HealthFinding[] {
  const out: HealthFinding[] = [];
  const phase = text(row.status);
  const reason = text(row.detail);
  const phaseEvidence = phase ? [{ source: "status.phase", value: phase }] : [];
  const reasonEvidence = reason
    ? [
        {
          source: "status.containerStatuses[].state, status.initContainerStatuses[].state",
          value: reason,
        },
      ]
    : [];
  if (phase === "Failed") out.push(finding("pod-failed", "error", phase, phaseEvidence));
  else if (phase === "Unknown") out.push(finding("pod-unknown", "warning", phase, phaseEvidence));
  else if (phase === "Pending")
    out.push(finding("pod-pending", "info", phase, [...phaseEvidence, ...reasonEvidence]));
  if (reason) {
    const base = baseReason(reason);
    if (base in WAITING_ERRORS) {
      out.push(
        finding(
          "pod-waiting-error",
          "error",
          reason,
          [...reasonEvidence, ...phaseEvidence],
          WAITING_ERRORS[base],
        ),
      );
    } else if (!NORMAL_REASONS.has(base)) {
      out.push(
        finding(
          "pod-container-reason",
          "warning",
          reason,
          [...reasonEvidence, ...phaseEvidence],
          base === "OOMKilled" ? "oom" : null,
        ),
      );
    }
  }
  const ready = parseFraction(text(row.ready));
  // A Pod that finished (Succeeded) or failed is not "not ready": its phase already says so.
  if (ready && ready.have < ready.want && phase === "Running") {
    out.push(
      finding("pod-not-ready", "warning", `${ready.have}/${ready.want}`, [
        { source: "status.containerStatuses[].ready", value: `${ready.have}/${ready.want}` },
        ...phaseEvidence,
      ]),
    );
  }
  if (typeof row.restarts === "number" && row.restarts > 0) {
    out.push(
      finding("pod-restarted", "info", String(row.restarts), [
        { source: "status.containerStatuses[].restartCount", value: String(row.restarts) },
      ]),
    );
  }
  return out;
}

function workloadFindings(kind: HealthKind, row: ResourceRow): HealthFinding[] {
  const status = text(row.status);
  if (kind === "deployments") {
    const evidence = [
      ...(status
        ? [
            {
              source: "status ← spec.replicas, status.availableReplicas, status.updatedReplicas",
              value: status,
            },
          ]
        : []),
      ...(text(row.detail)
        ? [{ source: "status.availableReplicas / spec.replicas", value: row.detail! }]
        : []),
    ];
    // These are the words the backend writes for the three states of a Deployment's row.
    if (status === "Degradado")
      return [finding("deployment-degraded", "error", status, evidence, "replicas-short")];
    if (status === "Progredindo")
      return [finding("deployment-progressing", "warning", status, evidence, "replicas-short")];
    return [];
  }
  if (kind === "statefulsets" || kind === "daemonsets") {
    const ready = parseFraction(text(row.ready));
    if (ready && ready.have < ready.want) {
      const source =
        kind === "daemonsets"
          ? "status.numberReady / status.desiredNumberScheduled"
          : "status.readyReplicas / spec.replicas";
      return [
        finding(
          "replicas-short",
          "warning",
          `${ready.have}/${ready.want}`,
          [{ source, value: `${ready.have}/${ready.want}` }],
          "replicas-short",
        ),
      ];
    }
    return [];
  }
  if (kind === "jobs") {
    if (status === "Failed" || status === "FailureTarget")
      return [
        finding("job-failed", "error", status, [{ source: "status.conditions", value: status }]),
      ];
    return [];
  }
  return [];
}

function nodeFindings(row: ResourceRow): HealthFinding[] {
  const out: HealthFinding[] = [];
  const status = text(row.status);
  const evidence = status
    ? [{ source: "status.conditions[type=Ready].status", value: status }]
    : [];
  if (status === "NotReady")
    out.push(finding("node-not-ready", "error", status, evidence, "node-not-ready"));
  else if (status === "Unknown") out.push(finding("node-unknown", "warning", status, evidence));
  if ((row.detail ?? "").includes("Agendamento: bloqueado (cordon)")) {
    out.push(
      finding("node-cordoned", "info", "true", [{ source: "spec.unschedulable", value: "true" }]),
    );
  }
  return out;
}

/** What one row says is wrong, by the rules of its kind. A row with nothing to report gives []. */
export function findingsOf(kind: HealthKind, row: ResourceRow): HealthFinding[] {
  const found =
    kind === "pods"
      ? podFindings(row)
      : kind === "nodes"
        ? nodeFindings(row)
        : workloadFindings(kind, row);
  return found.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}

/** The state of one kind of one context, as its answer says (never guessed). */
export type KindOutcome =
  | { state: "waiting" }
  | { state: "read"; objects: number; partial: boolean }
  | { state: "denied" }
  | { state: "failed"; error: string };

export function outcomeOf(result: ContextResult | undefined): KindOutcome {
  if (!result) return { state: "waiting" };
  if (result.denied) return { state: "denied" };
  if (!result.ok) return { state: "failed", error: result.error ?? "" };
  return { state: "read", objects: result.rows.length, partial: result.partial };
}

/**
 * The state of a context in words: `reading` until every kind answered; then `read` (all kinds read in
 * full), `partial` (some not read, or cut at the page limit), `denied` (the cluster refused every list)
 * or `failed` (nothing could be read).
 */
export type ContextState = "reading" | "read" | "partial" | "denied" | "failed";

export type ContextHealth = {
  context: string;
  state: ContextState;
  outcomes: Record<HealthKind, KindOutcome>;
  /** Kinds read in full, cut at the page limit, refused, and failed, in the order of {@link HEALTH_KINDS}. */
  read: HealthKind[];
  limited: HealthKind[];
  denied: HealthKind[];
  failed: HealthKind[];
  objectsRead: number;
  /** Worst first, then by namespace and name. */
  items: HealthItem[];
};

export type HealthAnswers = Partial<Record<HealthKind, ContextResult>>;

const compare = (a: string | null, b: string | null) => (a ?? "").localeCompare(b ?? "", "en");
/** Objects with no namespace (nodes) come after every namespace. */
const compareNamespace = (a: string | null, b: string | null) =>
  (a === null ? 1 : 0) - (b === null ? 1 : 0) || compare(a, b);

export function buildContextHealth(
  context: string,
  answers: HealthAnswers,
  /** Kinds asked again whose new answer has not come yet: the context is reading. */
  pending: ReadonlySet<HealthKind> = new Set(),
): ContextHealth {
  const outcomes = Object.fromEntries(
    HEALTH_KINDS.map((kind) => [
      kind,
      pending.has(kind) ? { state: "waiting" } : outcomeOf(answers[kind]),
    ]),
  ) as Record<HealthKind, KindOutcome>;
  const of = (wanted: (o: KindOutcome) => boolean) =>
    HEALTH_KINDS.filter((kind) => wanted(outcomes[kind]));
  const read = of((o) => o.state === "read" && !o.partial);
  const limited = of((o) => o.state === "read" && o.partial);
  const denied = of((o) => o.state === "denied");
  const failed = of((o) => o.state === "failed");
  const waiting = of((o) => o.state === "waiting");
  const items: HealthItem[] = [];
  let objectsRead = 0;
  for (const kind of HEALTH_KINDS) {
    // An old answer is kept on screen while a new one is awaited, so nothing jumps; it is the same
    // data the last reading had, and the context says it is reading again.
    const result = answers[kind];
    if (!result || !result.ok || result.denied) continue;
    objectsRead += result.rows.length;
    for (const row of result.rows) {
      const findings = findingsOf(kind, row);
      if (findings.length === 0) continue;
      const name = text(row.name) ?? "—";
      items.push({
        id: JSON.stringify([context, kind, row.uid ?? [row.namespace, name]]),
        context,
        kind,
        namespace: row.namespace,
        name,
        severity: findings[0].severity,
        findings,
        row: { ...row, context },
      });
    }
  }
  items.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      compareNamespace(a.namespace, b.namespace) ||
      compare(a.kind, b.kind) ||
      compare(a.name, b.name),
  );
  const state: ContextState =
    waiting.length > 0
      ? "reading"
      : read.length === HEALTH_KINDS.length
        ? "read"
        : read.length + limited.length > 0
          ? "partial"
          : denied.length === HEALTH_KINDS.length
            ? "denied"
            : "failed";
  return { context, state, outcomes, read, limited, denied, failed, objectsRead, items };
}

/** The counts of one namespace (or of the cluster-wide objects, `namespace: null`). */
export type NamespaceHealth = {
  namespace: string | null;
  error: number;
  warning: number;
  info: number;
  /** Objects with a finding. */
  objects: number;
};

/** Namespaces that have at least one finding, worst first; the cluster-wide objects come last. */
export function namespacesOf(items: readonly HealthItem[]): NamespaceHealth[] {
  const by = new Map<string | null, NamespaceHealth>();
  for (const item of items) {
    const entry = by.get(item.namespace) ?? {
      namespace: item.namespace,
      error: 0,
      warning: 0,
      info: 0,
      objects: 0,
    };
    entry[item.severity] += 1;
    entry.objects += 1;
    by.set(item.namespace, entry);
  }
  return [...by.values()].sort(
    (a, b) =>
      (a.namespace === null ? 1 : 0) - (b.namespace === null ? 1 : 0) ||
      b.error - a.error ||
      b.warning - a.warning ||
      b.info - a.info ||
      compare(a.namespace, b.namespace),
  );
}

export function countItems(items: readonly HealthItem[]): Record<HealthSeverity, number> {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const item of items) counts[item.severity] += 1;
  return counts;
}

/** The items of one scope: a namespace of the context, `null` for the cluster-wide objects, or all. */
export function itemsIn(
  items: readonly HealthItem[],
  scope: { namespace: string | null } | null,
): HealthItem[] {
  return scope === null ? [...items] : items.filter((item) => item.namespace === scope.namespace);
}
