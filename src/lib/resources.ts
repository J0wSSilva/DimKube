import { createTranslate, type Language } from "./i18n.ts";
import {
  applyNameFilter,
  parseListFilter,
  type FilterIssue,
  type ListFilter,
} from "./list-filter.ts";
import type {
  ContextResult,
  CustomTarget,
  ResourceKind,
  ResourceRow,
  ResourceRef,
  ViewKey,
} from "../types";

export const RESOURCES: { id: ResourceKind; label: string; group: string }[] = [
  { id: "pods", label: "Pods", group: "Workloads" },
  { id: "deployments", label: "Deployments", group: "Workloads" },
  { id: "statefulsets", label: "StatefulSets", group: "Workloads" },
  { id: "replicasets", label: "ReplicaSets", group: "Workloads" },
  { id: "daemonsets", label: "DaemonSets", group: "Workloads" },
  { id: "jobs", label: "Jobs", group: "Workloads" },
  { id: "cronjobs", label: "CronJobs", group: "Workloads" },
  { id: "nodes", label: "Nodes", group: "Cluster" },
  { id: "endpointslices", label: "EndpointSlices", group: "Rede" },
  { id: "ingresses", label: "Ingresses", group: "Rede" },
  { id: "networkpolicies", label: "NetworkPolicies", group: "Rede" },
  { id: "configmaps", label: "ConfigMaps", group: "Configuração" },
  { id: "serviceaccounts", label: "ServiceAccounts", group: "Configuração" },
  { id: "secrets", label: "Secrets", group: "Configuração" },
  { id: "persistentvolumeclaims", label: "PVCs", group: "Armazenamento" },
  { id: "persistentvolumes", label: "PVs", group: "Armazenamento" },
  { id: "storageclasses", label: "StorageClasses", group: "Armazenamento" },
  { id: "horizontalpodautoscalers", label: "HPAs", group: "Disponibilidade" },
  { id: "poddisruptionbudgets", label: "PDBs", group: "Disponibilidade" },
  { id: "roles", label: "Roles", group: "RBAC" },
  { id: "clusterroles", label: "ClusterRoles", group: "RBAC" },
  { id: "rolebindings", label: "RoleBindings", group: "RBAC" },
  { id: "clusterrolebindings", label: "ClusterRoleBindings", group: "RBAC" },
  { id: "services", label: "Services", group: "Rede" },
  { id: "namespaces", label: "Namespaces", group: "Cluster" },
  { id: "events", label: "Events", group: "Cluster" },
  { id: "customresourcedefinitions", label: "CRDs", group: "Extensões" },
  { id: "ingressclasses", label: "IngressClasses", group: "Rede" },
  { id: "priorityclasses", label: "PriorityClasses", group: "Cluster" },
  { id: "runtimeclasses", label: "RuntimeClasses", group: "Cluster" },
  { id: "csidrivers", label: "CSIDrivers", group: "Armazenamento" },
  { id: "csinodes", label: "CSINodes", group: "Armazenamento" },
  { id: "volumeattachments", label: "VolumeAttachments", group: "Armazenamento" },
  { id: "volumeattributesclasses", label: "VolumeAttributesClasses", group: "Armazenamento" },
  { id: "leases", label: "Leases", group: "Cluster" },
  { id: "limitranges", label: "LimitRanges", group: "Configuração" },
  { id: "resourcequotas", label: "ResourceQuotas", group: "Configuração" },
  { id: "podtemplates", label: "PodTemplates", group: "Workloads" },
  { id: "certificatesigningrequests", label: "CSRs", group: "Cluster" },
  { id: "validatingwebhookconfigurations", label: "ValidatingWebhooks", group: "Extensões" },
  { id: "mutatingwebhookconfigurations", label: "MutatingWebhooks", group: "Extensões" },
  { id: "validatingadmissionpolicies", label: "AdmissionPolicies", group: "Extensões" },
  { id: "validatingadmissionpolicybindings", label: "AdmissionPolicyBindings", group: "Extensões" },
  { id: "helmreleases", label: "HelmReleases", group: "Helm" },
];

/** Kinds without a namespace: rows and references carry namespace null. */
const CLUSTER_SCOPED: readonly string[] = [
  "namespaces",
  "nodes",
  "persistentvolumes",
  "storageclasses",
  "clusterroles",
  "clusterrolebindings",
  "customresourcedefinitions",
  "ingressclasses",
  "priorityclasses",
  "runtimeclasses",
  "csidrivers",
  "csinodes",
  "volumeattachments",
  "volumeattributesclasses",
  "certificatesigningrequests",
  "validatingwebhookconfigurations",
  "mutatingwebhookconfigurations",
  "validatingadmissionpolicies",
  "validatingadmissionpolicybindings",
];

export function isClusterScoped(kind: string): boolean {
  return CLUSTER_SCOPED.includes(kind);
}

/** Cluster-scoped kinds that the selected namespace neither filters nor labels. */
export function ignoresNamespace(kind: string): boolean {
  return kind !== "namespaces" && isClusterScoped(kind);
}

export function resourceLabel(kind: ResourceKind): string {
  return RESOURCES.find((resource) => resource.id === kind)?.label ?? kind;
}

const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** Group and plural are DNS names; anything else is never sent to the backend. */
export function validCustomTarget(target: CustomTarget): boolean {
  return (
    target.group.length <= 253 &&
    target.group.split(".").every((part) => DNS_LABEL.test(part)) &&
    DNS_LABEL.test(target.plural) &&
    target.plural.length + 1 + target.group.length <= 253
  );
}

/** Stable key of the instances view of a custom target. */
export function customViewKey(target: CustomTarget): ViewKey {
  return `cr:${target.group}/${target.plural}`;
}

/** Inverse of `customViewKey`; null for catalog kinds and malformed keys. */
export function customTargetFromKey(key: ViewKey): CustomTarget | null {
  if (!key.startsWith("cr:")) return null;
  const [group, plural, ...rest] = key.slice(3).split("/");
  const target = { group: group ?? "", plural: plural ?? "" };
  return rest.length === 0 && validCustomTarget(target) ? target : null;
}

/**
 * The custom target a CRD row stands for. A CRD is always named `plural.group`, but the name
 * is only a hint: the backend resolves the target against the CRD itself and refuses a mismatch.
 */
export function crdTarget(row: TableRow): CustomTarget | null {
  const ref = row.reference;
  if (!ref || ref.group !== "apiextensions.k8s.io" || ref.resource !== "customresourcedefinitions")
    return null;
  const dot = ref.name.indexOf(".");
  if (dot <= 0) return null;
  const target = { plural: ref.name.slice(0, dot), group: ref.name.slice(dot + 1) };
  return validCustomTarget(target) ? target : null;
}

/** A table row is a backend row tagged with the context it came from. */
export type TableRow = ResourceRow & { context: string };

/** Used for selection and any future cache of an individual resource. */
export function resourceRefKey(ref: ResourceRef): string {
  return JSON.stringify([
    ref.connectionId,
    ref.group,
    ref.version,
    ref.resource,
    ref.namespace,
    ref.name,
    ref.uid,
  ]);
}

export function resourceRowKey(row: TableRow): string | null {
  return row.reference ? resourceRefKey(row.reference) : null;
}

/** Results of one resource kind, by context name. */
export type ResultsByContext = Record<string, ContextResult | undefined>;

/**
 * "Todos os contextos", "2 contextos", "1 contexto" or "Nenhum contexto" (pt-BR, the default), or
 * the same in English.
 */
export function summarizeContexts(
  selected: string[],
  all: string[],
  language: Language = "pt-BR",
): string {
  const t = createTranslate(language);
  if (selected.length === 0) return t("contexts.none");
  if (all.length > 0 && selected.length === all.length) return t("contexts.all");
  return t("contexts.some", { count: selected.length });
}

/** Rows of the contexts that answered, in the order the contexts were selected. */
export function collectRows(results: ResultsByContext, contexts: string[]): TableRow[] {
  return contexts.flatMap((context) => {
    const result = results[context];
    return result?.ok ? result.rows.map((row) => ({ ...row, context })) : [];
  });
}

/**
 * Namespace filter and name search, both local. The namespace filter applies to
 * the namespaced kinds; for the Namespaces kind it matches the item itself. The search is the
 * list filter (terms, negation, regular expressions); an invalid one filters nothing.
 */
export function filterRows(
  rows: TableRow[],
  kind: ViewKey,
  namespace: string | null,
  search: string | ListFilter,
): TableRow[] {
  return filterRowsChecked(rows, kind, namespace, search).rows;
}

/** Same as `filterRows`, and also says why a search was not applied (invalid or too costly). */
export function filterRowsChecked(
  rows: TableRow[],
  kind: ViewKey,
  namespace: string | null,
  search: string | ListFilter,
): { rows: TableRow[]; issue: FilterIssue | null } {
  // Custom listings mix scopes across connections: a row without namespace is cluster-wide.
  const custom = kind.startsWith("cr:");
  const inNamespace = rows.filter((row) => {
    if (namespace !== null && !ignoresNamespace(kind) && !(custom && row.namespace === null)) {
      const owner = kind === "namespaces" ? row.name : row.namespace;
      if (owner !== namespace) return false;
    }
    return true;
  });
  return applyNameFilter(
    inNamespace,
    typeof search === "string" ? parseListFilter(search) : search,
  );
}

/** Union of the namespace names returned by the selected contexts, sorted. */
export function namespaceOptions(namespaceResults: ResultsByContext, contexts: string[]): string[] {
  const names = collectRows(namespaceResults, contexts).flatMap((row) =>
    row.name ? [row.name] : [],
  );
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/** Count only received rows; unavailable contexts and unfinished pages make it partial. */
export function countLabel(results: ResultsByContext, contexts: string[]): string | null {
  if (!contexts.some((context) => results[context])) return null;
  const total = contexts.reduce(
    (sum, context) => sum + (results[context]?.ok ? results[context]!.rows.length : 0),
    0,
  );
  const incomplete = contexts.some((context) => !results[context]?.ok || results[context]?.partial);
  return incomplete ? `${total}+` : String(total);
}

/** Preserve received pages on failure; avoid duplicate identities on retries. */
export function appendPage(
  previous: ContextResult | undefined,
  page: ContextResult,
): ContextResult {
  if (!previous?.ok) return page;
  if (!page.ok) return previous;
  const rows = [...previous.rows];
  const keys = new Set(
    rows.flatMap((row) => (row.reference ? [resourceRefKey(row.reference)] : [])),
  );
  for (const row of page.rows) {
    const key = row.reference && resourceRefKey(row.reference);
    if (!key || !keys.has(key)) rows.push(row);
    if (key) keys.add(key);
  }
  return { ...page, rows };
}
