import type { ResourceDetailSnapshot, ResourceRef } from "../types";
import { optionalMarks } from "./gitops-contract.ts";
import { catalogKind } from "./resource-contract.ts";
import { resourceRefKey } from "./resources.ts";

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Kind of each catalog resource, by plural; only valid for the API the catalog pins. */
const CATALOG_KINDS: Record<string, string> = {
  pods: "Pod",
  deployments: "Deployment",
  statefulsets: "StatefulSet",
  replicasets: "ReplicaSet",
  daemonsets: "DaemonSet",
  jobs: "Job",
  cronjobs: "CronJob",
  nodes: "Node",
  endpointslices: "EndpointSlice",
  ingresses: "Ingress",
  networkpolicies: "NetworkPolicy",
  configmaps: "ConfigMap",
  serviceaccounts: "ServiceAccount",
  secrets: "Secret",
  persistentvolumeclaims: "PersistentVolumeClaim",
  persistentvolumes: "PersistentVolume",
  storageclasses: "StorageClass",
  horizontalpodautoscalers: "HorizontalPodAutoscaler",
  poddisruptionbudgets: "PodDisruptionBudget",
  roles: "Role",
  clusterroles: "ClusterRole",
  rolebindings: "RoleBinding",
  clusterrolebindings: "ClusterRoleBinding",
  services: "Service",
  namespaces: "Namespace",
  events: "Event",
  customresourcedefinitions: "CustomResourceDefinition",
  ingressclasses: "IngressClass",
  priorityclasses: "PriorityClass",
  runtimeclasses: "RuntimeClass",
  csidrivers: "CSIDriver",
  csinodes: "CSINode",
  volumeattachments: "VolumeAttachment",
  volumeattributesclasses: "VolumeAttributesClass",
  leases: "Lease",
  limitranges: "LimitRange",
  resourcequotas: "ResourceQuota",
  podtemplates: "PodTemplate",
  certificatesigningrequests: "CertificateSigningRequest",
  validatingwebhookconfigurations: "ValidatingWebhookConfiguration",
  mutatingwebhookconfigurations: "MutatingWebhookConfiguration",
  validatingadmissionpolicies: "ValidatingAdmissionPolicy",
  validatingadmissionpolicybindings: "ValidatingAdmissionPolicyBinding",
  helmreleases: "HelmRelease",
};

/**
 * The kind the detail of this reference must carry. A catalog reference (its group, version
 * and plural are the pinned ones) has a fixed kind; any other API is a custom resource whose
 * kind is only known from the response, and must be a plain kind name.
 */
function expectedKind(target: ResourceRef, declared: unknown): string | null {
  const kind = catalogKind(target);
  if (kind) return CATALOG_KINDS[kind] ?? null;
  // The core group is never custom: an unpinned core API is not a valid target.
  return target.group !== "" && typeof declared === "string" && /^[A-Za-z0-9]{1,63}$/.test(declared)
    ? declared
    : null;
}

/** Reject detail responses for a different UID, context, namespace or API. */
export function parseResourceDetail(value: unknown, target: ResourceRef): ResourceDetailSnapshot {
  const kind = expectedKind(target, object(value) ? value.kind : undefined);
  if (
    !object(value) ||
    kind === null ||
    // Catalog responses may omit the kind; when present it must be the pinned one.
    (value.kind !== undefined && value.kind !== kind) ||
    !object(value.reference) ||
    resourceRefKey(value.reference as ResourceRef) !== resourceRefKey(target) ||
    typeof value.yaml !== "string" ||
    !value.yaml ||
    !object(value.metadata) ||
    value.metadata.uid !== target.uid ||
    value.metadata.name !== target.name ||
    (value.metadata.namespace ?? null) !== target.namespace ||
    !optionalMarks(value.gitops) ||
    !Array.isArray(value.conditions) ||
    !value.conditions.every(object) ||
    !Array.isArray(value.events) ||
    !value.events.every(
      (event) =>
        object(event) &&
        object(event.involvedObject) &&
        event.involvedObject.uid === target.uid &&
        event.involvedObject.name === target.name &&
        (event.involvedObject.namespace || null) === target.namespace &&
        event.involvedObject.apiVersion ===
          (target.group ? `${target.group}/${target.version}` : target.version) &&
        event.involvedObject.kind === kind,
    ) ||
    !(
      value.containers === undefined ||
      (Array.isArray(value.containers) &&
        value.containers.length <= 64 &&
        value.containers.every(
          (container) =>
            object(container) &&
            typeof container.name === "string" &&
            /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(container.name) &&
            ["container", "init", "ephemeral"].includes(container.kind as string),
        ))
    ) ||
    !(
      value.revisions === undefined ||
      (Array.isArray(value.revisions) &&
        value.revisions.length <= 200 &&
        value.revisions.every(
          (entry) =>
            object(entry) &&
            (entry.revision === null ||
              (Number.isInteger(entry.revision) && (entry.revision as number) >= 0)) &&
            (entry.status === null || typeof entry.status === "string") &&
            (entry.updated === null || typeof entry.updated === "string"),
        ))
    ) ||
    !(value.revisionsError === undefined || typeof value.revisionsError === "string") ||
    !(value.revisionsPartial === undefined || typeof value.revisionsPartial === "boolean") ||
    !(value.eventsError === null || typeof value.eventsError === "string") ||
    typeof value.eventsPartial !== "boolean" ||
    (value.eventsError !== null && (value.events.length > 0 || value.eventsPartial))
  ) {
    throw new Error("Resposta de detalhe incompatível com o destino.");
  }
  return value as ResourceDetailSnapshot;
}
