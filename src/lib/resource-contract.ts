import type {
  ContextResult,
  CustomTarget,
  ListCustomRequest,
  ListResourcesRequest,
  ResourceKind,
  ResourceRef,
  ResolvedApi,
  ResourceRow,
} from "../types";
import { optionalMarks } from "./gitops-contract.ts";
import { isClusterScoped } from "./resources.ts";

const APIS: Record<ResourceKind, readonly [string, string, string]> = {
  pods: ["", "v1", "pods"],
  deployments: ["apps", "v1", "deployments"],
  statefulsets: ["apps", "v1", "statefulsets"],
  replicasets: ["apps", "v1", "replicasets"],
  daemonsets: ["apps", "v1", "daemonsets"],
  jobs: ["batch", "v1", "jobs"],
  cronjobs: ["batch", "v1", "cronjobs"],
  nodes: ["", "v1", "nodes"],
  endpointslices: ["discovery.k8s.io", "v1", "endpointslices"],
  ingresses: ["networking.k8s.io", "v1", "ingresses"],
  networkpolicies: ["networking.k8s.io", "v1", "networkpolicies"],
  configmaps: ["", "v1", "configmaps"],
  serviceaccounts: ["", "v1", "serviceaccounts"],
  secrets: ["", "v1", "secrets"],
  persistentvolumeclaims: ["", "v1", "persistentvolumeclaims"],
  persistentvolumes: ["", "v1", "persistentvolumes"],
  storageclasses: ["storage.k8s.io", "v1", "storageclasses"],
  horizontalpodautoscalers: ["autoscaling", "v2", "horizontalpodautoscalers"],
  poddisruptionbudgets: ["policy", "v1", "poddisruptionbudgets"],
  roles: ["rbac.authorization.k8s.io", "v1", "roles"],
  clusterroles: ["rbac.authorization.k8s.io", "v1", "clusterroles"],
  rolebindings: ["rbac.authorization.k8s.io", "v1", "rolebindings"],
  clusterrolebindings: ["rbac.authorization.k8s.io", "v1", "clusterrolebindings"],
  services: ["", "v1", "services"],
  namespaces: ["", "v1", "namespaces"],
  events: ["", "v1", "events"],
  customresourcedefinitions: ["apiextensions.k8s.io", "v1", "customresourcedefinitions"],
  ingressclasses: ["networking.k8s.io", "v1", "ingressclasses"],
  priorityclasses: ["scheduling.k8s.io", "v1", "priorityclasses"],
  runtimeclasses: ["node.k8s.io", "v1", "runtimeclasses"],
  csidrivers: ["storage.k8s.io", "v1", "csidrivers"],
  csinodes: ["storage.k8s.io", "v1", "csinodes"],
  volumeattachments: ["storage.k8s.io", "v1", "volumeattachments"],
  volumeattributesclasses: ["storage.k8s.io", "v1", "volumeattributesclasses"],
  leases: ["coordination.k8s.io", "v1", "leases"],
  limitranges: ["", "v1", "limitranges"],
  resourcequotas: ["", "v1", "resourcequotas"],
  podtemplates: ["", "v1", "podtemplates"],
  certificatesigningrequests: ["certificates.k8s.io", "v1", "certificatesigningrequests"],
  validatingwebhookconfigurations: [
    "admissionregistration.k8s.io",
    "v1",
    "validatingwebhookconfigurations",
  ],
  mutatingwebhookconfigurations: [
    "admissionregistration.k8s.io",
    "v1",
    "mutatingwebhookconfigurations",
  ],
  validatingadmissionpolicies: [
    "admissionregistration.k8s.io",
    "v1",
    "validatingadmissionpolicies",
  ],
  validatingadmissionpolicybindings: [
    "admissionregistration.k8s.io",
    "v1",
    "validatingadmissionpolicybindings",
  ],
  // Not a Kubernetes API: a release is read from the Secrets that record it.
  helmreleases: ["", "v1", "helmreleases"],
};

/** The catalog kind a reference points at, or null when it is any other (custom) API. */
export function catalogKind(
  ref: Pick<ResourceRef, "group" | "version" | "resource">,
): ResourceKind | null {
  const found = (Object.entries(APIS) as [ResourceKind, readonly [string, string, string]][]).find(
    ([, [group, version, resource]]) =>
      group === ref.group && version === ref.version && resource === ref.resource,
  );
  return found ? found[0] : null;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The labels of a row: absent, or a plain object of at most 64 text values. */
const optionalLabels = (value: unknown) =>
  value === undefined ||
  (object(value) &&
    Object.keys(value).length <= 64 &&
    Object.values(value).every((label) => typeof label === "string"));
const nullableString = (value: unknown) => value === null || typeof value === "string";
const nullableNumber = (value: unknown) =>
  value === null || (typeof value === "number" && Number.isFinite(value));

/** What the rows of one listing scope must look like, whatever channel delivers them. */
export type RowRule = {
  group: string;
  version: string;
  resource: string;
  clusterScoped: boolean;
  /** The selected namespace of a namespaced scope; null means all of them. */
  namespace: string | null;
  exactName: string;
};

export function catalogRule(kind: ResourceKind, namespace: string | null, exactName = ""): RowRule {
  const [group, version, resource] = APIS[kind];
  return {
    group,
    version,
    resource,
    clusterScoped: isClusterScoped(kind),
    namespace,
    exactName,
  };
}

export function customRule(api: ResolvedApi, namespace: string | null, exactName = ""): RowRule {
  return {
    group: api.group,
    version: api.version,
    resource: api.plural,
    clusterScoped: api.scope === "Cluster",
    namespace,
    exactName,
  };
}

/**
 * The reference of a row is named like the row, except for a Helm release: the row shows the
 * release, the reference is the record of its latest revision (`sh.helm.release.v1.<release>.v<n>`).
 */
function referenceNameMatches(rule: RowRule, refName: unknown, rowName: unknown): boolean {
  if (refName === rowName) return true;
  if (rule.group !== "" || rule.resource !== "helmreleases") return false;
  return (
    typeof refName === "string" &&
    typeof rowName === "string" &&
    refName.startsWith(`sh.helm.release.v1.${rowName}.v`) &&
    /^[0-9]{1,9}$/.test(refName.slice(`sh.helm.release.v1.${rowName}.v`.length))
  );
}

/** A row of the scope: its shape, its namespace rules and a reference that names exactly it. */
export function rowMatches(value: unknown, context: string, rule: RowRule): value is ResourceRow {
  if (
    !object(value) ||
    !["uid", "name", "namespace", "status", "detail", "ready"].every((k) =>
      nullableString(value[k]),
    ) ||
    (rule.exactName && value.name !== rule.exactName) ||
    !nullableNumber(value.restarts) ||
    !nullableNumber(value.ageSeconds) ||
    !optionalLabels(value.labels) ||
    !optionalMarks(value.managedBy)
  )
    return false;
  if (rule.clusterScoped) {
    if (value.namespace !== null) return false;
  } else if (rule.namespace !== null && value.namespace !== rule.namespace) return false;
  const complete = [value.uid, value.name, ...(rule.clusterScoped ? [] : [value.namespace])].every(
    (v) => typeof v === "string" && v.length > 0,
  );
  const ref = value.reference;
  if (ref === null) return !complete;
  return (
    complete &&
    object(ref) &&
    ref.connectionId === context &&
    ref.group === rule.group &&
    ref.version === rule.version &&
    ref.resource === rule.resource &&
    ref.namespace === value.namespace &&
    referenceNameMatches(rule, ref.name, value.name) &&
    ref.uid === value.uid
  );
}

function row(value: unknown, context: string, request: ListResourcesRequest): value is ResourceRow {
  return rowMatches(
    value,
    context,
    catalogRule(request.kind, request.namespace, request.query?.exactName),
  );
}

type ResultCheck = (result: Record<string, unknown>, context: string) => boolean;

/** Shared envelope checks; `extra` validates what is specific to the kind of listing. */
function parseResults(
  value: unknown,
  contexts: string[],
  extra: ResultCheck,
  rowCheck: (item: unknown, result: Record<string, unknown>, context: string) => boolean,
): ContextResult[] {
  const seen = new Set<string>();
  const valid =
    Array.isArray(value) &&
    value.every((result) => {
      if (
        !object(result) ||
        typeof result.context !== "string" ||
        !contexts.includes(result.context) ||
        seen.has(result.context)
      )
        return false;
      seen.add(result.context);
      return (
        typeof result.ok === "boolean" &&
        typeof result.partial === "boolean" &&
        typeof result.denied === "boolean" &&
        nullableString(result.error) &&
        nullableString(result.continuation) &&
        (result.continuation === null ||
          (result.ok &&
            result.partial &&
            typeof result.continuation === "string" &&
            result.continuation.length > 0)) &&
        Array.isArray(result.rows) &&
        (result.ok
          ? result.error === null && !result.denied
          : typeof result.error === "string" &&
            !result.partial &&
            result.continuation === null &&
            result.rows.length === 0) &&
        extra(result, result.context) &&
        result.rows.every((item) => rowCheck(item, result, result.context as string))
      );
    });
  if (!valid || seen.size !== new Set(contexts).size)
    throw new Error("Resposta de recursos incompatível com a consulta.");
  return value as ContextResult[];
}

/** Reject incompatible IPC data before it enters selection or result caches. */
export function parseResourceResults(
  value: unknown,
  request: ListResourcesRequest,
): ContextResult[] {
  return parseResults(
    value,
    request.contexts,
    (result) => result.api === undefined,
    (item, _result, context) => row(item, context, request),
  );
}

const VERSION = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function resolvedApi(value: unknown, target: CustomTarget): value is ResolvedApi {
  return (
    object(value) &&
    value.group === target.group &&
    value.plural === target.plural &&
    typeof value.version === "string" &&
    VERSION.test(value.version) &&
    typeof value.kind === "string" &&
    /^[A-Za-z0-9]{1,63}$/.test(value.kind) &&
    (value.scope === "Namespaced" || value.scope === "Cluster") &&
    Array.isArray(value.servedVersions) &&
    value.servedVersions.length >= 1 &&
    value.servedVersions.length <= 8 &&
    value.servedVersions.every((name) => typeof name === "string" && VERSION.test(name)) &&
    new Set(value.servedVersions).size === value.servedVersions.length &&
    (value.servedVersions as string[]).includes(value.version) === true
  );
}

function customRow(
  value: unknown,
  context: string,
  api: ResolvedApi,
  request: ListCustomRequest,
): value is ResourceRow {
  return rowMatches(value, context, customRule(api, request.namespace, request.query?.exactName));
}

/**
 * Custom listings carry the API resolved per connection. Rows are checked against it: a
 * cluster-scoped API has no namespaces, a namespaced one honors the requested namespace, and
 * every reference names the resolved group, version and plural of its own connection.
 */
export function parseCustomResults(
  value: unknown,
  request: ListCustomRequest,
): (ContextResult & { api: ResolvedApi | null })[] {
  return parseResults(
    value,
    request.contexts,
    (result) =>
      (result.api === null || resolvedApi(result.api, request.target)) &&
      (!result.ok || result.api !== null) &&
      (result.api !== null || (result.rows as unknown[]).length === 0),
    (item, result, context) => customRow(item, context, result.api as ResolvedApi, request),
  ) as (ContextResult & { api: ResolvedApi | null })[];
}
