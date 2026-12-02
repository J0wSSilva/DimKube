//! The resource kinds the UI can list, and the pure mapping from the API's JSON
//! to table rows. Nothing here does I/O, so all of it is tested without a cluster.

use crate::gitops;
use crate::{pod_row, str_at};
use kube::core::GroupVersionKind;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[cfg(test)]
const INVALID_KIND: &str = "Recurso inválido: use pods, deployments, statefulsets, replicasets, daemonsets, jobs, cronjobs, nodes, endpointslices, ingresses, networkpolicies, configmaps, serviceaccounts, secrets, persistentvolumeclaims, persistentvolumes, storageclasses, horizontalpodautoscalers, poddisruptionbudgets, roles, clusterroles, rolebindings, clusterrolebindings, services, namespaces, events, customresourcedefinitions, ingressclasses, priorityclasses, runtimeclasses, csidrivers, csinodes, volumeattachments, volumeattributesclasses, leases, limitranges, resourcequotas, podtemplates, certificatesigningrequests, validatingwebhookconfigurations, mutatingwebhookconfigurations, validatingadmissionpolicies, validatingadmissionpolicybindings ou helmreleases.";
const MISSING_ITEMS: &str = "Resposta inesperada do cluster: lista de itens ausente.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Pods,
    Deployments,
    Statefulsets,
    Replicasets,
    Daemonsets,
    Jobs,
    Cronjobs,
    Nodes,
    Endpointslices,
    Ingresses,
    Networkpolicies,
    Configmaps,
    Serviceaccounts,
    Secrets,
    Persistentvolumeclaims,
    Persistentvolumes,
    Storageclasses,
    Horizontalpodautoscalers,
    Poddisruptionbudgets,
    Roles,
    Clusterroles,
    Rolebindings,
    Clusterrolebindings,
    Services,
    Namespaces,
    Events,
    Customresourcedefinitions,
    Ingressclasses,
    Priorityclasses,
    Runtimeclasses,
    Csidrivers,
    Csinodes,
    Volumeattachments,
    Volumeattributesclasses,
    Leases,
    Limitranges,
    Resourcequotas,
    Podtemplates,
    Certificatesigningrequests,
    Validatingwebhookconfigurations,
    Mutatingwebhookconfigurations,
    Validatingadmissionpolicies,
    Validatingadmissionpolicybindings,
    Helmreleases,
}

/// Complete session target. The connection is a registry ID, never a display name.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResourceRef {
    pub connection_id: String,
    pub group: String,
    pub version: String,
    pub resource: String,
    pub namespace: Option<String>,
    pub name: String,
    pub uid: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ListResourcesRequest {
    pub kind: Kind,
    pub contexts: Vec<String>,
    pub namespace: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query: Option<ServerQuery>,
    #[serde(default, skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub cursors: std::collections::HashMap<String, String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServerQuery {
    pub exact_name: String,
    pub label_selector: String,
}

impl Kind {
    /// Only these supported names are accepted; anything else is rejected before any I/O.
    /// Plural name as the UI and the messages use it.
    pub fn plural(self) -> &'static str {
        match self {
            Kind::Pods => "pods",
            Kind::Deployments => "deployments",
            Kind::Statefulsets => "statefulsets",
            Kind::Replicasets => "replicasets",
            Kind::Daemonsets => "daemonsets",
            Kind::Jobs => "jobs",
            Kind::Cronjobs => "cronjobs",
            Kind::Nodes => "nodes",
            Kind::Endpointslices => "endpointslices",
            Kind::Ingresses => "ingresses",
            Kind::Networkpolicies => "networkpolicies",
            Kind::Configmaps => "configmaps",
            Kind::Serviceaccounts => "serviceaccounts",
            Kind::Secrets => "secrets",
            Kind::Persistentvolumeclaims => "persistentvolumeclaims",
            Kind::Persistentvolumes => "persistentvolumes",
            Kind::Storageclasses => "storageclasses",
            Kind::Horizontalpodautoscalers => "horizontalpodautoscalers",
            Kind::Poddisruptionbudgets => "poddisruptionbudgets",
            Kind::Roles => "roles",
            Kind::Clusterroles => "clusterroles",
            Kind::Rolebindings => "rolebindings",
            Kind::Clusterrolebindings => "clusterrolebindings",
            Kind::Services => "services",
            Kind::Namespaces => "namespaces",
            Kind::Events => "events",
            Kind::Customresourcedefinitions => "customresourcedefinitions",
            Kind::Ingressclasses => "ingressclasses",
            Kind::Priorityclasses => "priorityclasses",
            Kind::Runtimeclasses => "runtimeclasses",
            Kind::Csidrivers => "csidrivers",
            Kind::Csinodes => "csinodes",
            Kind::Volumeattachments => "volumeattachments",
            Kind::Volumeattributesclasses => "volumeattributesclasses",
            Kind::Leases => "leases",
            Kind::Limitranges => "limitranges",
            Kind::Resourcequotas => "resourcequotas",
            Kind::Podtemplates => "podtemplates",
            Kind::Certificatesigningrequests => "certificatesigningrequests",
            Kind::Validatingwebhookconfigurations => "validatingwebhookconfigurations",
            Kind::Mutatingwebhookconfigurations => "mutatingwebhookconfigurations",
            Kind::Validatingadmissionpolicies => "validatingadmissionpolicies",
            Kind::Validatingadmissionpolicybindings => "validatingadmissionpolicybindings",
            Kind::Helmreleases => "helmreleases",
        }
    }

    #[cfg(test)]
    pub fn parse(value: &str) -> Result<Kind, String> {
        match value {
            "pods" => Ok(Kind::Pods),
            "deployments" => Ok(Kind::Deployments),
            "statefulsets" => Ok(Kind::Statefulsets),
            "replicasets" => Ok(Kind::Replicasets),
            "daemonsets" => Ok(Kind::Daemonsets),
            "jobs" => Ok(Kind::Jobs),
            "cronjobs" => Ok(Kind::Cronjobs),
            "nodes" => Ok(Kind::Nodes),
            "endpointslices" => Ok(Kind::Endpointslices),
            "ingresses" => Ok(Kind::Ingresses),
            "networkpolicies" => Ok(Kind::Networkpolicies),
            "configmaps" => Ok(Kind::Configmaps),
            "serviceaccounts" => Ok(Kind::Serviceaccounts),
            "secrets" => Ok(Kind::Secrets),
            "persistentvolumeclaims" => Ok(Kind::Persistentvolumeclaims),
            "persistentvolumes" => Ok(Kind::Persistentvolumes),
            "storageclasses" => Ok(Kind::Storageclasses),
            "horizontalpodautoscalers" => Ok(Kind::Horizontalpodautoscalers),
            "poddisruptionbudgets" => Ok(Kind::Poddisruptionbudgets),
            "roles" => Ok(Kind::Roles),
            "clusterroles" => Ok(Kind::Clusterroles),
            "rolebindings" => Ok(Kind::Rolebindings),
            "clusterrolebindings" => Ok(Kind::Clusterrolebindings),
            "services" => Ok(Kind::Services),
            "namespaces" => Ok(Kind::Namespaces),
            "events" => Ok(Kind::Events),
            "customresourcedefinitions" => Ok(Kind::Customresourcedefinitions),
            "ingressclasses" => Ok(Kind::Ingressclasses),
            "priorityclasses" => Ok(Kind::Priorityclasses),
            "runtimeclasses" => Ok(Kind::Runtimeclasses),
            "csidrivers" => Ok(Kind::Csidrivers),
            "csinodes" => Ok(Kind::Csinodes),
            "volumeattachments" => Ok(Kind::Volumeattachments),
            "volumeattributesclasses" => Ok(Kind::Volumeattributesclasses),
            "leases" => Ok(Kind::Leases),
            "limitranges" => Ok(Kind::Limitranges),
            "resourcequotas" => Ok(Kind::Resourcequotas),
            "podtemplates" => Ok(Kind::Podtemplates),
            "certificatesigningrequests" => Ok(Kind::Certificatesigningrequests),
            "validatingwebhookconfigurations" => Ok(Kind::Validatingwebhookconfigurations),
            "mutatingwebhookconfigurations" => Ok(Kind::Mutatingwebhookconfigurations),
            "validatingadmissionpolicies" => Ok(Kind::Validatingadmissionpolicies),
            "validatingadmissionpolicybindings" => Ok(Kind::Validatingadmissionpolicybindings),
            "helmreleases" => Ok(Kind::Helmreleases),
            _ => Err(INVALID_KIND.to_string()),
        }
    }

    pub fn gvk(self) -> GroupVersionKind {
        match self {
            Kind::Pods => GroupVersionKind::gvk("", "v1", "Pod"),
            Kind::Deployments => GroupVersionKind::gvk("apps", "v1", "Deployment"),
            Kind::Statefulsets => GroupVersionKind::gvk("apps", "v1", "StatefulSet"),
            Kind::Replicasets => GroupVersionKind::gvk("apps", "v1", "ReplicaSet"),
            Kind::Daemonsets => GroupVersionKind::gvk("apps", "v1", "DaemonSet"),
            Kind::Jobs => GroupVersionKind::gvk("batch", "v1", "Job"),
            Kind::Cronjobs => GroupVersionKind::gvk("batch", "v1", "CronJob"),
            Kind::Nodes => GroupVersionKind::gvk("", "v1", "Node"),
            Kind::Endpointslices => {
                GroupVersionKind::gvk("discovery.k8s.io", "v1", "EndpointSlice")
            }
            Kind::Ingresses => GroupVersionKind::gvk("networking.k8s.io", "v1", "Ingress"),
            Kind::Networkpolicies => {
                GroupVersionKind::gvk("networking.k8s.io", "v1", "NetworkPolicy")
            }
            Kind::Configmaps => GroupVersionKind::gvk("", "v1", "ConfigMap"),
            Kind::Serviceaccounts => GroupVersionKind::gvk("", "v1", "ServiceAccount"),
            Kind::Secrets => GroupVersionKind::gvk("", "v1", "Secret"),
            Kind::Persistentvolumeclaims => {
                GroupVersionKind::gvk("", "v1", "PersistentVolumeClaim")
            }
            Kind::Persistentvolumes => GroupVersionKind::gvk("", "v1", "PersistentVolume"),
            Kind::Storageclasses => GroupVersionKind::gvk("storage.k8s.io", "v1", "StorageClass"),
            Kind::Horizontalpodautoscalers => {
                GroupVersionKind::gvk("autoscaling", "v2", "HorizontalPodAutoscaler")
            }
            Kind::Poddisruptionbudgets => {
                GroupVersionKind::gvk("policy", "v1", "PodDisruptionBudget")
            }
            Kind::Roles => GroupVersionKind::gvk("rbac.authorization.k8s.io", "v1", "Role"),
            Kind::Clusterroles => {
                GroupVersionKind::gvk("rbac.authorization.k8s.io", "v1", "ClusterRole")
            }
            Kind::Rolebindings => {
                GroupVersionKind::gvk("rbac.authorization.k8s.io", "v1", "RoleBinding")
            }
            Kind::Clusterrolebindings => {
                GroupVersionKind::gvk("rbac.authorization.k8s.io", "v1", "ClusterRoleBinding")
            }
            Kind::Services => GroupVersionKind::gvk("", "v1", "Service"),
            Kind::Namespaces => GroupVersionKind::gvk("", "v1", "Namespace"),
            Kind::Events => GroupVersionKind::gvk("", "v1", "Event"),
            Kind::Customresourcedefinitions => {
                GroupVersionKind::gvk("apiextensions.k8s.io", "v1", "CustomResourceDefinition")
            }
            Kind::Ingressclasses => {
                GroupVersionKind::gvk("networking.k8s.io", "v1", "IngressClass")
            }
            Kind::Priorityclasses => {
                GroupVersionKind::gvk("scheduling.k8s.io", "v1", "PriorityClass")
            }
            Kind::Runtimeclasses => GroupVersionKind::gvk("node.k8s.io", "v1", "RuntimeClass"),
            Kind::Csidrivers => GroupVersionKind::gvk("storage.k8s.io", "v1", "CSIDriver"),
            Kind::Csinodes => GroupVersionKind::gvk("storage.k8s.io", "v1", "CSINode"),
            Kind::Volumeattachments => {
                GroupVersionKind::gvk("storage.k8s.io", "v1", "VolumeAttachment")
            }
            Kind::Volumeattributesclasses => {
                GroupVersionKind::gvk("storage.k8s.io", "v1", "VolumeAttributesClass")
            }
            Kind::Leases => GroupVersionKind::gvk("coordination.k8s.io", "v1", "Lease"),
            Kind::Limitranges => GroupVersionKind::gvk("", "v1", "LimitRange"),
            Kind::Resourcequotas => GroupVersionKind::gvk("", "v1", "ResourceQuota"),
            Kind::Podtemplates => GroupVersionKind::gvk("", "v1", "PodTemplate"),
            Kind::Certificatesigningrequests => {
                GroupVersionKind::gvk("certificates.k8s.io", "v1", "CertificateSigningRequest")
            }
            Kind::Validatingwebhookconfigurations => GroupVersionKind::gvk(
                "admissionregistration.k8s.io",
                "v1",
                "ValidatingWebhookConfiguration",
            ),
            Kind::Mutatingwebhookconfigurations => GroupVersionKind::gvk(
                "admissionregistration.k8s.io",
                "v1",
                "MutatingWebhookConfiguration",
            ),
            Kind::Validatingadmissionpolicies => GroupVersionKind::gvk(
                "admissionregistration.k8s.io",
                "v1",
                "ValidatingAdmissionPolicy",
            ),
            Kind::Validatingadmissionpolicybindings => GroupVersionKind::gvk(
                "admissionregistration.k8s.io",
                "v1",
                "ValidatingAdmissionPolicyBinding",
            ),
            // A release is read from the Secrets that record it, by metadata only (helm.rs).
            Kind::Helmreleases => GroupVersionKind::gvk("", "v1", "Secret"),
        }
    }

    pub fn cluster_scoped(self) -> bool {
        matches!(
            self,
            Kind::Namespaces
                | Kind::Nodes
                | Kind::Persistentvolumes
                | Kind::Storageclasses
                | Kind::Clusterroles
                | Kind::Clusterrolebindings
                | Kind::Customresourcedefinitions
                | Kind::Ingressclasses
                | Kind::Priorityclasses
                | Kind::Runtimeclasses
                | Kind::Csidrivers
                | Kind::Csinodes
                | Kind::Volumeattachments
                | Kind::Volumeattributesclasses
                | Kind::Certificatesigningrequests
                | Kind::Validatingwebhookconfigurations
                | Kind::Mutatingwebhookconfigurations
                | Kind::Validatingadmissionpolicies
                | Kind::Validatingadmissionpolicybindings
        )
    }

    fn row(self, item: &Value, now: i64) -> ResourceRow {
        match self {
            Kind::Pods => pod_resource_row(item, now),
            Kind::Deployments => deployment_row(item, now),
            Kind::Statefulsets | Kind::Replicasets => replica_readiness_row(item, now),
            Kind::Daemonsets => daemonset_readiness_row(item, now),
            Kind::Jobs => job_row(item, now),
            Kind::Cronjobs => cronjob_row(item, now),
            Kind::Nodes => node_row(item, now),
            Kind::Endpointslices => endpointslice_row(item, now),
            Kind::Ingresses => ingress_row(item, now),
            Kind::Networkpolicies => networkpolicy_row(item, now),
            Kind::Configmaps => configmap_row(item, now),
            Kind::Serviceaccounts => serviceaccount_row(item, now),
            // Metadata-only listing cannot report type, immutable or key counts.
            Kind::Secrets => base(item, now),
            Kind::Persistentvolumeclaims => pvc_row(item, now),
            Kind::Persistentvolumes => pv_row(item, now),
            Kind::Storageclasses => storageclass_row(item, now),
            Kind::Horizontalpodautoscalers => hpa_row(item, now),
            Kind::Poddisruptionbudgets => pdb_row(item, now),
            Kind::Roles => role_row(item, now),
            Kind::Clusterroles => clusterrole_row(item, now),
            Kind::Rolebindings => binding_row(item, now),
            Kind::Clusterrolebindings => binding_row(item, now),
            Kind::Services => service_row(item, now),
            Kind::Namespaces => namespace_row(item, now),
            Kind::Events => event_row(item, now),
            Kind::Customresourcedefinitions => crd_row(item, now),
            Kind::Ingressclasses => ingressclass_row(item, now),
            Kind::Priorityclasses => priorityclass_row(item, now),
            Kind::Runtimeclasses => runtimeclass_row(item, now),
            Kind::Csidrivers => csidriver_row(item, now),
            Kind::Csinodes => csinode_row(item, now),
            Kind::Volumeattachments => volumeattachment_row(item, now),
            Kind::Volumeattributesclasses => volumeattributesclass_row(item, now),
            Kind::Leases => lease_row(item, now),
            Kind::Limitranges => limitrange_row(item, now),
            Kind::Resourcequotas => resourcequota_row(item, now),
            Kind::Podtemplates => podtemplate_row(item, now),
            Kind::Certificatesigningrequests => csr_row(item, now),
            Kind::Validatingwebhookconfigurations => webhook_config_row(item, now, false),
            Kind::Mutatingwebhookconfigurations => webhook_config_row(item, now, true),
            Kind::Validatingadmissionpolicies => admission_policy_row(item, now),
            Kind::Validatingadmissionpolicybindings => admission_binding_row(item, now),
            // Releases are grouped by `rows_from_list`; this is never the path of a row.
            Kind::Helmreleases => base(item, now),
        }
    }

    fn reference(self, connection_id: &str, row: &ResourceRow) -> Option<ResourceRef> {
        let nonempty = |value: &Option<String>| value.clone().filter(|s| !s.is_empty());
        if connection_id.is_empty() {
            return None;
        }
        let gvk = self.gvk();
        Some(ResourceRef {
            connection_id: connection_id.to_string(),
            group: gvk.group,
            version: gvk.version,
            resource: self.plural().to_string(),
            namespace: if self.cluster_scoped() {
                None
            } else {
                Some(nonempty(&row.namespace)?)
            },
            name: nonempty(&row.name)?,
            uid: nonempty(&row.uid)?,
        })
    }
}

/// One table row. Every field but `status` and `detail` semantics is optional, so
/// objects from older API versions degrade to `None` instead of failing.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceRow {
    /// Incomplete API metadata is displayable, but cannot be selected as a target.
    pub reference: Option<ResourceRef>,
    pub uid: Option<String>,
    pub name: Option<String>,
    pub namespace: Option<String>,
    pub status: Option<String>,
    pub detail: Option<String>,
    pub ready: Option<String>,
    pub restarts: Option<u64>,
    pub age_seconds: Option<i64>,
    /// The object's labels (metadata only, never data or annotations), bounded by
    /// `labels_of`. Empty labels are not sent.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub labels: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub managed_by: Vec<gitops::Mark>,
}

/// Outcome for one context. A failing context carries its own fixed message and
/// never affects the others.
#[derive(Debug, PartialEq, Serialize)]
pub struct ContextResult {
    pub context: String,
    pub ok: bool,
    pub rows: Vec<ResourceRow>,
    pub error: Option<String>,
    /// More rows exist, including when the page ceiling stops continuation.
    pub partial: bool,
    /// The cluster answered but refused the list (HTTP 403). The context is
    /// reachable, so this is not a connection failure.
    pub denied: bool,
    /// Session handle bound to connection revision and query scope; never a Kubernetes token.
    pub continuation: Option<String>,
}

/// What a context returned: its rows, and whether the list was cut short.
#[derive(Debug, PartialEq)]
pub struct ListOutcome {
    pub rows: Vec<ResourceRow>,
    pub partial: bool,
    pub continuation: Option<String>,
}

/// Why one context's query failed. `unauthorized` (HTTP 401) tells the client
/// cache to drop that context's client and try once with a fresh one.
#[derive(Debug, Clone, PartialEq)]
pub struct Failure {
    pub message: String,
    pub unauthorized: bool,
    pub denied: bool,
}

impl Failure {
    pub fn message(message: impl Into<String>) -> Failure {
        Failure {
            message: message.into(),
            unauthorized: false,
            denied: false,
        }
    }

    pub fn unauthorized(message: impl Into<String>) -> Failure {
        Failure {
            unauthorized: true,
            ..Failure::message(message)
        }
    }

    pub fn denied(message: impl Into<String>) -> Failure {
        Failure {
            denied: true,
            ..Failure::message(message)
        }
    }
}

pub fn context_result(context: String, outcome: Result<ListOutcome, Failure>) -> ContextResult {
    match outcome {
        Ok(listed) => ContextResult {
            context,
            ok: true,
            rows: listed.rows,
            error: None,
            partial: listed.partial,
            denied: false,
            continuation: listed.continuation,
        },
        Err(failure) => ContextResult {
            context,
            ok: false,
            rows: Vec::new(),
            error: Some(failure.message),
            partial: false,
            denied: failure.denied,
            continuation: None,
        },
    }
}

/// Rows from a `*List` JSON document. `now` is epoch seconds, passed in so the
/// ages are deterministic under test.
pub fn rows_from_list(
    kind: Kind,
    connection_id: &str,
    list: &Value,
    now: i64,
) -> Result<Vec<ResourceRow>, String> {
    list.get("items")
        .and_then(Value::as_array)
        .map(|items| {
            if kind == Kind::Helmreleases {
                return crate::helm::rows(connection_id, items, now);
            }
            let gvk = kind.gvk();
            items
                .iter()
                .map(|item| {
                    let mut row = kind.row(item, now);
                    if kind.cluster_scoped() {
                        row.namespace = None;
                    }
                    row.reference = kind.reference(connection_id, &row);
                    row.managed_by = gitops::marks(item, &gvk.group, &gvk.kind);
                    row
                })
                .collect()
        })
        .ok_or_else(|| MISSING_ITEMS.to_string())
}

pub(crate) fn base(item: &Value, now: i64) -> ResourceRow {
    ResourceRow {
        reference: None,
        uid: str_at(item, "/metadata/uid"),
        name: str_at(item, "/metadata/name"),
        namespace: str_at(item, "/metadata/namespace"),
        status: None,
        detail: None,
        ready: None,
        restarts: None,
        age_seconds: str_at(item, "/metadata/creationTimestamp")
            .and_then(|created| age_seconds(&created, now)),
        labels: labels_of(item),
        managed_by: Vec::new(),
    }
}

/// Most labels a row carries; the rest are dropped (in key order) so one object cannot make a list heavy.
pub(crate) const MAX_ROW_LABELS: usize = 64;
/// Longest label key and value kept. Kubernetes allows 317 (253 + / + 63) and 63; anything longer is not a valid label.
pub(crate) const MAX_LABEL_KEY: usize = 317;
pub(crate) const MAX_LABEL_VALUE: usize = 63;

/// The labels of an object from `metadata.labels` only: string values within the Kubernetes limits,
/// at most `MAX_ROW_LABELS`, in key order. Nothing else of the object (data, stringData, annotations)
/// is read, so a Secret's values can never reach a row through here.
pub(crate) fn labels_of(item: &Value) -> BTreeMap<String, String> {
    item.pointer("/metadata/labels")
        .and_then(Value::as_object)
        .map(|labels| {
            labels
                .iter()
                .filter_map(|(key, value)| {
                    let value = value.as_str()?;
                    (!key.is_empty()
                        && key.chars().count() <= MAX_LABEL_KEY
                        && value.chars().count() <= MAX_LABEL_VALUE)
                        .then(|| (key.clone(), value.to_string()))
                })
                .take(MAX_ROW_LABELS)
                .collect()
        })
        .unwrap_or_default()
}

fn pod_resource_row(pod: &Value, now: i64) -> ResourceRow {
    let row = pod_row(pod);
    ResourceRow {
        status: row.phase,
        detail: row.reason,
        ready: row.ready,
        restarts: row.restarts,
        ..base(pod, now)
    }
}

fn access_modes(modes: Option<&Value>) -> String {
    match modes {
        Some(Value::Array(modes)) if !modes.is_empty() && modes.iter().all(Value::is_string) => {
            modes
                .iter()
                .map(|mode| match mode.as_str().unwrap() {
                    "ReadWriteOnce" => "RWO",
                    "ReadOnlyMany" => "ROX",
                    "ReadWriteMany" => "RWX",
                    "ReadWriteOncePod" => "RWOP",
                    other => other,
                })
                .collect::<Vec<_>>()
                .join(", ")
        }
        None | Some(Value::Null) => "não informado".into(),
        Some(Value::Array(modes)) if modes.is_empty() => "não informado".into(),
        _ => "—".into(),
    }
}

/// Declared claim data only; the bound PV and StorageClass are never resolved.
fn pvc_row(item: &Value, now: i64) -> ResourceRow {
    let text = |pointer: &str| {
        item.pointer(pointer)
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    let access = access_modes(item.pointer("/spec/accessModes"));
    let class = match item.pointer("/spec/storageClassName") {
        None | Some(Value::Null) => "não informada".into(),
        Some(Value::String(name)) if name.is_empty() => "nenhuma (explícito)".into(),
        Some(Value::String(name)) => name.clone(),
        _ => "—".into(),
    };
    let or_dash = |value: Option<String>| value.unwrap_or_else(|| "—".into());
    let requested = text("/spec/resources/requests/storage");
    let capacity = text("/status/capacity/storage");
    let volume = text("/spec/volumeName");
    ResourceRow {
        status: text("/status/phase"),
        detail: Some(format!(
            "Solicitado: {}; capacidade: {}; classe: {}; acesso: {}; volume: {}",
            or_dash(requested),
            capacity.unwrap_or_else(|| "não informada".into()),
            class,
            access,
            volume.unwrap_or_else(|| "não vinculado".into())
        )),
        ..base(item, now)
    }
}

/// Declared scaling data only; the target workload is never resolved and metric
/// values and selectors stay out of list IPC.
fn hpa_row(item: &Value, now: i64) -> ResourceRow {
    let name = |pointer: &str| {
        item.pointer(pointer)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
    };
    let target = match (
        name("/spec/scaleTargetRef/kind"),
        name("/spec/scaleTargetRef/name"),
    ) {
        (Some(kind), Some(name)) => format!("{kind}/{name}"),
        _ => "—".into(),
    };
    let count = |pointer: &str, absent: &str| match item.pointer(pointer) {
        None | Some(Value::Null) => absent.to_string(),
        Some(value) => value.as_u64().map_or_else(|| "—".into(), |n| n.to_string()),
    };
    let metrics = match item.pointer("/spec/metrics") {
        None | Some(Value::Null) => "0".into(),
        Some(Value::Array(metrics)) => metrics.len().to_string(),
        _ => "—".into(),
    };
    let active = item
        .pointer("/status/conditions")
        .and_then(Value::as_array)
        .and_then(|conditions| {
            conditions
                .iter()
                .find(|c| c.get("type").and_then(Value::as_str) == Some("ScalingActive"))
        })
        .and_then(|c| match c.get("status").and_then(Value::as_str) {
            Some("True") => Some("Ativa".to_string()),
            Some("False") => Some("Inativa".to_string()),
            Some("Unknown") => Some("Desconhecida".to_string()),
            _ => None,
        });
    ResourceRow {
        status: active,
        detail: Some(format!(
            "Alvo: {target}; réplicas: {} atual, {} desejado; limites: {}–{}; métricas declaradas: {metrics}",
            count("/status/currentReplicas", "—"),
            count("/status/desiredReplicas", "—"),
            count("/spec/minReplicas", "1 (padrão)"),
            count("/spec/maxReplicas", "—"),
        )),
        ..base(item, now)
    }
}

/// Declared thresholds and the status the controller reports; Pods and workloads
/// are never queried, health is not inferred and the selector stays out of list IPC.
fn pdb_row(item: &Value, now: i64) -> ResourceRow {
    // minAvailable/maxUnavailable are an integer or a percentage string.
    let threshold = |pointer: &str| match item.pointer(pointer) {
        Some(Value::Number(n)) => n.as_u64().map_or_else(|| "—".into(), |n| n.to_string()),
        Some(Value::String(s)) => s
            .strip_suffix('%')
            .filter(|digits| {
                digits.len() <= 3
                    && digits.bytes().all(|b| b.is_ascii_digit())
                    && digits.parse::<u8>().is_ok_and(|n| n <= 100)
            })
            .map_or_else(|| "—".into(), |_| s.clone()),
        _ => "—".into(),
    };
    let count = |pointer: &str| {
        item.pointer(pointer)
            .and_then(Value::as_u64)
            .map(|n| n.to_string())
    };
    let or_missing = |value: Option<String>| value.unwrap_or_else(|| "—".into());
    ResourceRow {
        status: count("/status/disruptionsAllowed"),
        detail: Some(format!(
            "Mínimo disponível: {}; máximo indisponível: {}; saudáveis: {} atual, {} desejado; pods esperados: {}",
            threshold("/spec/minAvailable"),
            threshold("/spec/maxUnavailable"),
            or_missing(count("/status/currentHealthy")),
            or_missing(count("/status/desiredHealthy")),
            or_missing(count("/status/expectedPods")),
        )),
        ..base(item, now)
    }
}

/// Rule counts only: the verbs, resources and resource names of each rule stay in
/// the YAML, wildcards are counted literally and never expanded, and no binding,
/// subject or ServiceAccount is resolved.
fn role_row(item: &Value, now: i64) -> ResourceRow {
    rbac_row(item, now, false)
}

/// Same counts as a Role plus the distinct `nonResourceURLs` and whether an
/// `aggregationRule` is declared. The aggregation selectors are never evaluated and
/// no other ClusterRole is read, so the rules of an aggregated role are shown as the
/// controller stored them.
fn clusterrole_row(item: &Value, now: i64) -> ResourceRow {
    rbac_row(item, now, true)
}

/// Declared `roleRef` (kind/name) and subject counts by kind, shared by RoleBindings and
/// ClusterRoleBindings. Names of subjects stay in the YAML; the referenced
/// Role/ClusterRole, ServiceAccounts and Secrets are never resolved or queried, so the
/// row says nothing about the permissions actually granted.
fn binding_row(item: &Value, now: i64) -> ResourceRow {
    let role_ref = item.get("roleRef").and_then(|role_ref| {
        let text = |field: &str| {
            role_ref
                .get(field)
                .and_then(Value::as_str)
                .filter(|text| !text.is_empty())
        };
        Some(format!("{}/{}", text("kind")?, text("name")?))
    });
    // `None` (shown as "—") unless `subjects` is a list of objects with a string kind.
    let subjects = item
        .get("subjects")
        .and_then(Value::as_array)
        .filter(|subjects| subjects.iter().all(Value::is_object));
    let kinds: Option<Vec<&str>> = subjects.and_then(|subjects| {
        subjects
            .iter()
            .map(|subject| subject.get("kind").and_then(Value::as_str))
            .collect()
    });
    let count = |kind: &str| {
        kinds.as_ref().map_or_else(
            || "—".to_string(),
            |kinds| kinds.iter().filter(|k| **k == kind).count().to_string(),
        )
    };
    let other = kinds.as_ref().map_or_else(
        || "—".to_string(),
        |kinds| {
            kinds
                .iter()
                .filter(|k| !matches!(**k, "User" | "Group" | "ServiceAccount"))
                .count()
                .to_string()
        },
    );
    let total = subjects.map(|subjects| subjects.len().to_string());
    ResourceRow {
        status: total.clone(),
        detail: Some(format!(
            "Referência: {}; subjects: {}; usuários: {}; grupos: {}; ServiceAccounts: {}; outros: {}",
            role_ref.as_deref().unwrap_or("—"),
            total.as_deref().unwrap_or("—"),
            count("User"),
            count("Group"),
            count("ServiceAccount"),
            other,
        )),
        ..base(item, now)
    }
}

fn rbac_row(item: &Value, now: i64, cluster: bool) -> ResourceRow {
    let rules = item
        .get("rules")
        .and_then(Value::as_array)
        .filter(|rules| rules.iter().all(Value::is_object));
    // `None` (shown as "—") when any rule declares the field with the wrong type.
    let distinct = |field: &str| -> Option<usize> {
        let mut seen = std::collections::HashSet::new();
        for rule in rules? {
            match rule.get(field) {
                None | Some(Value::Null) => {}
                Some(Value::Array(entries)) => {
                    for entry in entries {
                        let name = entry.as_str()?;
                        if !name.is_empty() {
                            seen.insert(name);
                        }
                    }
                }
                Some(_) => return None,
            }
        }
        Some(seen.len())
    };
    let show = |value: Option<usize>| value.map_or_else(|| "—".into(), |n| n.to_string());
    let mut detail = format!(
        "Regras: {}; verbos distintos: {}; recursos distintos: {}",
        show(rules.map(Vec::len)),
        show(distinct("verbs")),
        show(distinct("resources")),
    );
    if cluster {
        let aggregation = match item.get("aggregationRule") {
            None | Some(Value::Null) => "não declarada",
            Some(Value::Object(_)) => "declarada",
            Some(_) => "—",
        };
        detail.push_str(&format!(
            "; URLs não de recurso distintas: {}; agregação: {aggregation}",
            show(distinct("nonResourceURLs")),
        ));
    }
    ResourceRow {
        status: rules.map(|rules| rules.len().to_string()),
        detail: Some(detail),
        ..base(item, now)
    }
}

/// Declared class fields only; `parameters`, `mountOptions` and topologies stay
/// out of list IPC, and the provisioner is never contacted or resolved.
fn storageclass_row(item: &Value, now: i64) -> ResourceRow {
    let text = |field: &str| item.get(field).and_then(Value::as_str);
    let marker =
        |key: &str| item.pointer(&format!("/metadata/annotations/{}", key.replace('/', "~1")));
    let default = match (
        marker("storageclass.kubernetes.io/is-default-class"),
        marker("storageclass.beta.kubernetes.io/is-default-class"),
    ) {
        (Some(Value::String(a)), _) | (None, Some(Value::String(a))) if a == "true" => {
            Some("Sim".into())
        }
        (Some(Value::String(a)), _) | (None, Some(Value::String(a))) if a == "false" => {
            Some("Não".into())
        }
        (None, None) => Some("Não".into()),
        _ => None,
    };
    let expansion = match item.get("allowVolumeExpansion") {
        Some(Value::Bool(true)) => "Sim",
        Some(Value::Bool(false)) => "Não",
        None | Some(Value::Null) => "não informada",
        _ => "—",
    };
    ResourceRow {
        status: default,
        detail: Some(format!(
            "Provisionador: {}; recuperação: {}; vínculo: {}; expansão: {}",
            text("provisioner").unwrap_or("—"),
            text("reclaimPolicy").unwrap_or("não informada"),
            text("volumeBindingMode").unwrap_or("não informado"),
            expansion
        )),
        ..base(item, now)
    }
}

/// "Sim" or "Não" for a real boolean; anything else (absent, null, wrong type) is `None`, so the
/// caller decides whether absence is a default or an unknown.
fn flag(value: Option<&Value>) -> Option<&'static str> {
    match value {
        Some(Value::Bool(true)) => Some("Sim"),
        Some(Value::Bool(false)) => Some("Não"),
        _ => None,
    }
}

/// A declared boolean as list text: "não informado" when absent, "—" when it has the wrong type.
fn flag_or_unreported(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => "não informado".into(),
        other => flag(other).map_or_else(|| "—".into(), str::to_string),
    }
}

/// Entries of an optional map (or, with `list`, list): "0" when absent, "—" for any other type.
fn declared_count(value: Option<&Value>, list: bool) -> String {
    match value {
        None | Some(Value::Null) => "0".into(),
        Some(Value::Object(map)) if !list => map.len().to_string(),
        Some(Value::Array(items)) if list => items.len().to_string(),
        _ => "—".into(),
    }
}

/// Declared class fields only: the controller and the reference to its parameters object are
/// shown as declared; the parameters object itself is never read, and no controller is contacted.
fn ingressclass_row(item: &Value, now: i64) -> ResourceRow {
    let default =
        item.pointer("/metadata/annotations/ingressclass.kubernetes.io~1is-default-class");
    let status = match default {
        None => Some("Não".to_string()),
        Some(Value::String(value)) if value == "true" => Some("Sim".to_string()),
        Some(Value::String(value)) if value == "false" => Some("Não".to_string()),
        _ => None,
    };
    let controller = item
        .pointer("/spec/controller")
        .and_then(Value::as_str)
        .filter(|controller| !controller.is_empty())
        .unwrap_or("—");
    let parameters = match item.pointer("/spec/parameters") {
        None | Some(Value::Null) => "não declarados".to_string(),
        Some(reference) => {
            let part = |field: &str| {
                reference
                    .get(field)
                    .and_then(Value::as_str)
                    .filter(|text| !text.is_empty())
            };
            match (part("kind"), part("name")) {
                (Some(kind), Some(name)) => format!("{kind}/{name}"),
                _ => "—".to_string(),
            }
        }
    };
    ResourceRow {
        status,
        detail: Some(format!(
            "Controlador: {controller}; parâmetros: {parameters}"
        )),
        ..base(item, now)
    }
}

/// The numeric priority and the declared flags only; the description and every Pod or
/// workload that uses the class stay out of list IPC and are never queried.
fn priorityclass_row(item: &Value, now: i64) -> ResourceRow {
    let default = match item.get("globalDefault") {
        None | Some(Value::Null) => "Não",
        other => flag(other).unwrap_or("—"),
    };
    let preemption = match item.get("preemptionPolicy") {
        None | Some(Value::Null) => "não informada".to_string(),
        Some(Value::String(policy)) if !policy.is_empty() => policy.clone(),
        _ => "—".to_string(),
    };
    ResourceRow {
        status: item
            .get("value")
            .and_then(Value::as_i64)
            .map(|value| value.to_string()),
        detail: Some(format!("Padrão global: {default}; preempção: {preemption}")),
        ..base(item, now)
    }
}

/// The handler name and counts of the scheduling constraints; the overhead quantities, the
/// node selector labels and the tolerations stay in the YAML, and no Pod or Node is queried.
fn runtimeclass_row(item: &Value, now: i64) -> ResourceRow {
    let overhead = match item.pointer("/overhead/podFixed") {
        None | Some(Value::Null) => "não declarado",
        Some(Value::Object(map)) if !map.is_empty() => "declarado",
        Some(Value::Object(_)) => "não declarado",
        _ => "—",
    };
    ResourceRow {
        status: item
            .get("handler")
            .and_then(Value::as_str)
            .filter(|handler| !handler.is_empty())
            .map(str::to_string),
        detail: Some(format!(
            "Overhead: {overhead}; nodeSelector: {}; tolerations: {}",
            declared_count(item.pointer("/scheduling/nodeSelector"), false),
            declared_count(item.pointer("/scheduling/tolerations"), true),
        )),
        ..base(item, now)
    }
}

/// Declared driver capabilities only. The driver is never contacted; the token requests
/// (which name audiences) and the other fields stay in the YAML.
fn csidriver_row(item: &Value, now: i64) -> ResourceRow {
    let spec = |field: &str| item.pointer(&format!("/spec/{field}"));
    let policy = match spec("fsGroupPolicy") {
        None | Some(Value::Null) => "não informada".to_string(),
        Some(Value::String(policy)) if !policy.is_empty() && policy.len() <= 64 => policy.clone(),
        _ => "—".to_string(),
    };
    let modes = match spec("volumeLifecycleModes") {
        None | Some(Value::Null) => "não informados".to_string(),
        Some(Value::Array(modes)) if modes.is_empty() => "não informados".to_string(),
        Some(Value::Array(modes))
            if modes.iter().all(|mode| {
                mode.as_str()
                    .is_some_and(|m| !m.is_empty() && m.len() <= 64)
            }) =>
        {
            modes
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        }
        _ => "—".to_string(),
    };
    ResourceRow {
        status: match spec("attachRequired") {
            None | Some(Value::Null) => Some("não informado".to_string()),
            other => flag(other).map(str::to_string),
        },
        detail: Some(format!(
            "Informações do Pod: {}; capacidade: {}; fsGroupPolicy: {policy}; modos: {modes}",
            flag_or_unreported(spec("podInfoOnMount")),
            flag_or_unreported(spec("storageCapacity")),
        )),
        ..base(item, now)
    }
}

/// How many drivers a node declared, and their names (at most five). The node IDs, topology keys
/// and allocatable counts of each driver stay in the YAML; no driver or node is contacted.
fn csinode_row(item: &Value, now: i64) -> ResourceRow {
    const SHOWN: usize = 5;
    let drivers = match item.pointer("/spec/drivers") {
        None | Some(Value::Null) => Some(Vec::new()),
        Some(Value::Array(drivers)) if drivers.iter().all(Value::is_object) => Some(
            drivers
                .iter()
                .map(|driver| {
                    driver
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|name| !name.is_empty() && name.len() <= 253)
                        .unwrap_or("—")
                })
                .collect::<Vec<_>>(),
        ),
        _ => None,
    };
    let names = match &drivers {
        None => "—".to_string(),
        Some(names) if names.is_empty() => "nenhum driver".to_string(),
        Some(names) => {
            let mut shown = names
                .iter()
                .take(SHOWN)
                .copied()
                .collect::<Vec<_>>()
                .join(", ");
            if names.len() > SHOWN {
                shown.push_str(&format!(", +{}", names.len() - SHOWN));
            }
            shown
        }
    };
    ResourceRow {
        status: drivers.map(|drivers| drivers.len().to_string()),
        detail: Some(format!("Drivers: {names}")),
        ..base(item, now)
    }
}

/// Declared attachment data only. The attach and detach error messages (which can carry
/// infrastructure details) and an inline volume source stay in the YAML; only whether an
/// error is reported is shown, and neither the PV, the Node nor the driver is queried.
fn volumeattachment_row(item: &Value, now: i64) -> ResourceRow {
    let text = |pointer: &str| {
        item.pointer(pointer)
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
    };
    let volume = match (
        text("/spec/source/persistentVolumeName"),
        item.pointer("/spec/source/inlineVolumeSpec"),
    ) {
        (Some(name), _) => name,
        (None, Some(Value::Object(_))) => "inline",
        _ => "—",
    };
    let reported = |field: &str| {
        item.pointer(&format!("/status/{field}"))
            .is_some_and(|error| !error.is_null())
    };
    ResourceRow {
        status: flag(item.pointer("/status/attached")).map(str::to_string),
        detail: Some(format!(
            "Attacher: {}; nó: {}; volume: {volume}; erro: {}",
            text("/spec/attacher").unwrap_or("—"),
            text("/spec/nodeName").unwrap_or("—"),
            if reported("attachError") || reported("detachError") {
                "Sim"
            } else {
                "Não"
            },
        )),
        ..base(item, now)
    }
}

/// The driver and the number of parameters; the parameter names and values stay in the YAML.
fn volumeattributesclass_row(item: &Value, now: i64) -> ResourceRow {
    ResourceRow {
        status: item
            .get("driverName")
            .and_then(Value::as_str)
            .filter(|driver| !driver.is_empty())
            .map(str::to_string),
        detail: Some(format!(
            "Parâmetros declarados: {}",
            match item.get("parameters") {
                None | Some(Value::Null) => "0".to_string(),
                Some(Value::Object(map)) => map.len().to_string(),
                _ => "—".to_string(),
            }
        )),
        ..base(item, now)
    }
}

/// Declared lease fields only: the holder, the duration, the transition count and the last renewal.
/// The holder is a plain identity string; no Pod, Node or controller that holds the lease is queried.
fn lease_row(item: &Value, now: i64) -> ResourceRow {
    let number = |field: &str| match item.pointer(&format!("/spec/{field}")) {
        None | Some(Value::Null) => None,
        Some(Value::Number(n)) => Some(n.as_u64().map_or_else(|| "—".into(), |n| n.to_string())),
        _ => Some("—".to_string()),
    };
    let duration = match number("leaseDurationSeconds") {
        None => "não informada".to_string(),
        Some(value) if value == "—" => value,
        Some(value) => format!("{value} s"),
    };
    let renewed = match item.pointer("/spec/renewTime") {
        None | Some(Value::Null) => "não informada".to_string(),
        Some(Value::String(text)) => validated_time(text).unwrap_or_else(|| "—".to_string()),
        _ => "—".to_string(),
    };
    let status = match item.pointer("/spec/holderIdentity") {
        None | Some(Value::Null) => Some("sem titular".to_string()),
        Some(Value::String(holder)) if holder.is_empty() => Some("sem titular".to_string()),
        Some(Value::String(_)) => short_label(item, "/spec/holderIdentity", 253),
        _ => None,
    };
    ResourceRow {
        status,
        detail: Some(format!(
            "Duração: {duration}; transições: {}; renovada: {renewed}",
            number("leaseTransitions").unwrap_or_else(|| "0".to_string()),
        )),
        ..base(item, now)
    }
}

/// The kinds of object a LimitRange constrains and which fields it declares; the quantities stay
/// in the YAML. No namespace content (Pods, claims) is queried.
fn limitrange_row(item: &Value, now: i64) -> ResourceRow {
    const FIELDS: [&str; 5] = [
        "default",
        "defaultRequest",
        "max",
        "min",
        "maxLimitRequestRatio",
    ];
    const SHOWN: usize = 5;
    let limits = match item.pointer("/spec/limits") {
        None | Some(Value::Null) => Some(Vec::new()),
        Some(Value::Array(limits)) if limits.iter().all(Value::is_object) => {
            Some(limits.iter().collect::<Vec<_>>())
        }
        _ => None,
    };
    let (status, types, fields) = match &limits {
        None => (None, "—".to_string(), "—".to_string()),
        Some(limits) => {
            let mut types: Vec<String> = Vec::new();
            for limit in limits {
                let kind = short_label(limit, "/type", 63).unwrap_or_else(|| "—".to_string());
                if !types.contains(&kind) {
                    types.push(kind);
                }
            }
            let shown = if types.is_empty() {
                "—".to_string()
            } else {
                let mut text = types
                    .iter()
                    .take(SHOWN)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(", ");
                if types.len() > SHOWN {
                    text.push_str(&format!(", +{}", types.len() - SHOWN));
                }
                text
            };
            let declared: Vec<&str> = FIELDS
                .iter()
                .copied()
                .filter(|field| {
                    limits.iter().any(|limit| {
                        limit
                            .get(*field)
                            .is_some_and(|value| value.as_object().is_some_and(|m| !m.is_empty()))
                    })
                })
                .collect();
            let fields = if declared.is_empty() {
                "—".to_string()
            } else {
                declared.join(", ")
            };
            (Some(limits.len().to_string()), shown, fields)
        }
    };
    ResourceRow {
        status,
        detail: Some(format!("Tipos: {types}; campos declarados: {fields}")),
        ..base(item, now)
    }
}

/// The limits of the quota and the usage the server reported, as received: a quantity is shown only
/// when it is a short single-line string. Nothing in the namespace is counted or queried, and
/// the usage is not compared with the limit here.
fn resourcequota_row(item: &Value, now: i64) -> ResourceRow {
    const SHOWN: usize = 4;
    let plain = |text: &str, max: usize| {
        !text.is_empty() && text.chars().count() <= max && !text.chars().any(char::is_control)
    };
    fn quantity<'a>(
        value: Option<&'a Value>,
        plain: &dyn Fn(&str, usize) -> bool,
    ) -> Option<&'a str> {
        match value {
            Some(Value::String(text)) if plain(text, 32) => Some(text.as_str()),
            _ => None,
        }
    }
    let hard = match item.pointer("/spec/hard") {
        None | Some(Value::Null) => Some(Vec::new()),
        Some(Value::Object(map)) => {
            let mut entries = map.iter().collect::<Vec<_>>();
            entries.sort_by(|a, b| a.0.cmp(b.0));
            Some(entries)
        }
        _ => None,
    };
    let (status, usage) = match hard {
        None => (None, "—".to_string()),
        Some(entries) => {
            let used = item.pointer("/status/used");
            let mut shown: Vec<String> = entries
                .iter()
                .take(SHOWN)
                .map(
                    |(name, limit)| match (plain(name, 63), quantity(Some(limit), &plain)) {
                        (true, Some(limit)) => {
                            let current = used.and_then(|used| used.get(name.as_str()));
                            format!(
                                "{name} {}/{limit}",
                                quantity(current, &plain).unwrap_or("—")
                            )
                        }
                        _ => "—".to_string(),
                    },
                )
                .collect();
            if entries.len() > SHOWN {
                shown.push(format!("+{}", entries.len() - SHOWN));
            }
            let usage = if shown.is_empty() {
                "—".to_string()
            } else {
                shown.join(", ")
            };
            (Some(entries.len().to_string()), usage)
        }
    };
    let scopes = match item.pointer("/spec/scopes") {
        None | Some(Value::Null) => "nenhum".to_string(),
        Some(Value::Array(scopes)) if scopes.is_empty() => "nenhum".to_string(),
        Some(Value::Array(scopes))
            if scopes.len() <= 8
                && scopes
                    .iter()
                    .all(|scope| scope.as_str().is_some_and(|text| plain(text, 64))) =>
        {
            scopes
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        }
        _ => "—".to_string(),
    };
    ResourceRow {
        status,
        detail: Some(format!("Uso: {usage}; escopos: {scopes}")),
        ..base(item, now)
    }
}

/// Counts of the template only. The commands, arguments, environment, images, volumes and every
/// other field of the template stay in the YAML of the explicit detail; no workload that refers
/// to the template is queried.
fn podtemplate_row(item: &Value, now: i64) -> ResourceRow {
    let policy = match item.pointer("/template/spec/restartPolicy") {
        None | Some(Value::Null) => "não informada".to_string(),
        Some(Value::String(policy))
            if matches!(policy.as_str(), "Always" | "OnFailure" | "Never") =>
        {
            policy.clone()
        }
        _ => "—".to_string(),
    };
    ResourceRow {
        status: match item.pointer("/template/spec/containers") {
            None | Some(Value::Null) => Some("0".to_string()),
            Some(Value::Array(containers)) => Some(containers.len().to_string()),
            _ => None,
        },
        detail: Some(format!(
            "Containers de init: {}; volumes: {}; política de reinício: {policy}",
            declared_count(item.pointer("/template/spec/initContainers"), true),
            declared_count(item.pointer("/template/spec/volumes"), true),
        )),
        ..base(item, now)
    }
}

/// Most usages a CSR row names; the rest are only counted.
const CSR_USAGES_SHOWN: usize = 4;

/// Declared CertificateSigningRequest fields only. `spec.request` (the PEM-encoded CSR),
/// `status.certificate` (the issued certificate), `spec.uid`, `spec.extra` and the condition
/// messages never reach the list IPC: the group names are only counted, the issued certificate
/// is only reported as present, and they stay in the YAML of the explicit detail. Nothing is
/// approved, denied or signed, and no signer, user or Node is queried.
///
/// The state follows what the API server reports, like `kubectl get csr`: `Denied` wins over
/// `Failed`, which wins over `Approved` (a condition whose status is explicitly `False` does not
/// count); `Approved,Issued` when the certificate is already there; `Pending` with none of them.
fn csr_row(item: &Value, now: i64) -> ResourceRow {
    // A `status` or `conditions` of the wrong type is an unknown state, never a guessed one.
    let conditions = match item.get("status") {
        None | Some(Value::Null) => Some(&[][..]),
        Some(Value::Object(_)) => match item.pointer("/status/conditions") {
            None | Some(Value::Null) => Some(&[][..]),
            Some(Value::Array(conditions)) => Some(conditions.as_slice()),
            _ => None,
        },
        _ => None,
    };
    let status = conditions.map(|conditions| {
        let has = |kind: &str| {
            conditions.iter().any(|condition| {
                condition.get("type").and_then(Value::as_str) == Some(kind)
                    && condition.get("status").and_then(Value::as_str) != Some("False")
            })
        };
        let issued = item
            .pointer("/status/certificate")
            .and_then(Value::as_str)
            .is_some_and(|certificate| !certificate.is_empty());
        match (has("Denied"), has("Failed"), has("Approved")) {
            (true, _, _) => "Denied",
            (false, true, _) => "Failed",
            (false, false, true) if issued => "Approved,Issued",
            (false, false, true) => "Approved",
            _ => "Pending",
        }
        .to_string()
    });
    let label = |pointer: &str, max: usize, absent: &str| match item.pointer(pointer) {
        None | Some(Value::Null) => absent.to_string(),
        _ => short_label(item, pointer, max).unwrap_or_else(|| "—".to_string()),
    };
    let usages = match item.pointer("/spec/usages") {
        None | Some(Value::Null) => "não informado".to_string(),
        Some(Value::Array(usages)) if usages.is_empty() => "nenhum".to_string(),
        Some(Value::Array(usages)) => {
            let names: Option<Vec<&str>> = usages
                .iter()
                .map(|usage| {
                    usage.as_str().filter(|text| {
                        !text.is_empty()
                            && text.chars().count() <= 64
                            && !text.chars().any(char::is_control)
                    })
                })
                .collect();
            match names {
                Some(names) => {
                    let mut shown = names
                        .iter()
                        .take(CSR_USAGES_SHOWN)
                        .copied()
                        .collect::<Vec<_>>()
                        .join(", ");
                    if names.len() > CSR_USAGES_SHOWN {
                        shown.push_str(&format!(", +{}", names.len() - CSR_USAGES_SHOWN));
                    }
                    shown
                }
                None => "—".to_string(),
            }
        }
        _ => "—".to_string(),
    };
    let validity = match item.pointer("/spec/expirationSeconds") {
        None | Some(Value::Null) => "não informada".to_string(),
        Some(Value::Number(seconds)) => seconds
            .as_u64()
            .map_or_else(|| "—".to_string(), |seconds| format!("{seconds} s")),
        _ => "—".to_string(),
    };
    ResourceRow {
        status,
        detail: Some(format!(
            "Signatário: {}; usuário: {}; grupos: {}; usos: {usages}; validade pedida: {validity}",
            label("/spec/signerName", 253, "não informado"),
            label("/spec/username", 253, "não informado"),
            declared_count(item.pointer("/spec/groups"), true),
        )),
        ..base(item, now)
    }
}

/// Most distinct values a webhook configuration row names for one field; the rest are counted.
const ADMISSION_VALUES_SHOWN: usize = 3;

/// Adds `value` unless it is already there, keeping the order the webhooks were declared in.
fn push_distinct(values: &mut Vec<String>, value: String) {
    if !values.contains(&value) {
        values.push(value);
    }
}

/// The distinct values of one field: "nenhum" without any webhook, the first few as declared
/// and the others only counted.
fn distinct_summary(values: &[String]) -> String {
    if values.is_empty() {
        return "nenhum".to_string();
    }
    let mut shown = values
        .iter()
        .take(ADMISSION_VALUES_SHOWN)
        .cloned()
        .collect::<Vec<_>>()
        .join(", ");
    if values.len() > ADMISSION_VALUES_SHOWN {
        shown.push_str(&format!(", +{}", values.len() - ADMISSION_VALUES_SHOWN));
    }
    shown
}

/// Declared ValidatingWebhookConfiguration / MutatingWebhookConfiguration fields only: the number
/// of webhooks, then per field the distinct values (failurePolicy, sideEffects, timeout,
/// matchPolicy and, for the mutating kind, reinvocationPolicy) and the rules, counted, with the
/// operations they name. `clientConfig` (the URL, the `service` name, namespace and path, the
/// `caBundle`), the namespace and object selectors, the match conditions, the admission review
/// versions and the webhook names never reach the list IPC; they stay in the YAML of the explicit
/// detail. Nothing is called, resolved or queried: no Service, Pod or namespace of a selector.
///
/// A field absent from a webhook is "não informado" (never a default invented for it); a value of
/// the wrong type, empty, with control characters or too long is "—".
fn webhook_config_row(item: &Value, now: i64, mutating: bool) -> ResourceRow {
    let webhooks = match item.get("webhooks") {
        None | Some(Value::Null) => Some(&[][..]),
        Some(Value::Array(webhooks)) => Some(webhooks.as_slice()),
        _ => None,
    };
    let webhooks_list = webhooks.unwrap_or(&[]);
    let invalid = || vec!["—".to_string()];
    // The distinct texts of a field that holds a short word, in the order the webhooks declare.
    let word = |field: &str| -> Vec<String> {
        if webhooks.is_none() {
            return invalid();
        }
        let mut values = vec![];
        for webhook in webhooks_list {
            if !webhook.is_object() {
                push_distinct(&mut values, "—".to_string());
                continue;
            }
            let value = match webhook.get(field) {
                None | Some(Value::Null) => "não informado".to_string(),
                _ => short_label(webhook, &format!("/{field}"), 63)
                    .unwrap_or_else(|| "—".to_string()),
            };
            push_distinct(&mut values, value);
        }
        values
    };
    let timeouts = if webhooks.is_none() {
        invalid()
    } else {
        let mut values = vec![];
        for webhook in webhooks_list {
            if !webhook.is_object() {
                push_distinct(&mut values, "—".to_string());
                continue;
            }
            let value = match webhook.get("timeoutSeconds") {
                None | Some(Value::Null) => "não informado".to_string(),
                Some(Value::Number(seconds)) => seconds
                    .as_u64()
                    .map_or_else(|| "—".to_string(), |seconds| format!("{seconds} s")),
                _ => "—".to_string(),
            };
            push_distinct(&mut values, value);
        }
        values
    };
    // Rules are only counted; the operations they name are a short closed vocabulary.
    let (rules, operations) = if webhooks.is_none() {
        ("—".to_string(), invalid())
    } else {
        let mut total = Some(0usize);
        let mut operations = vec![];
        for webhook in webhooks_list {
            if !webhook.is_object() {
                total = None;
                push_distinct(&mut operations, "—".to_string());
                continue;
            }
            match webhook.get("rules") {
                None | Some(Value::Null) => {}
                Some(Value::Array(rules)) => {
                    total = total.map(|total| total.saturating_add(rules.len()));
                    for rule in rules {
                        match rule.get("operations") {
                            None | Some(Value::Null) => {}
                            Some(Value::Array(names)) => {
                                for name in names {
                                    let value = name
                                        .as_str()
                                        .filter(|text| {
                                            !text.is_empty()
                                                && text.chars().count() <= 16
                                                && !text.chars().any(char::is_control)
                                        })
                                        .map_or_else(|| "—".to_string(), str::to_string);
                                    push_distinct(&mut operations, value);
                                }
                            }
                            Some(_) => push_distinct(&mut operations, "—".to_string()),
                        }
                    }
                }
                Some(_) => total = None,
            }
        }
        (
            total.map_or_else(|| "—".to_string(), |total| total.to_string()),
            operations,
        )
    };
    let operations = distinct_summary(&operations);
    let failure = distinct_summary(&word("failurePolicy"));
    let side_effects = distinct_summary(&word("sideEffects"));
    let timeout = distinct_summary(&timeouts);
    let match_policy = distinct_summary(&word("matchPolicy"));
    let reinvocation = distinct_summary(&word("reinvocationPolicy"));
    let detail = if mutating {
        format!(
            "failurePolicy: {failure}; sideEffects: {side_effects}; timeout: {timeout}; matchPolicy: {match_policy}; reinvocationPolicy: {reinvocation}; regras: {rules}; operações: {operations}"
        )
    } else {
        format!(
            "failurePolicy: {failure}; sideEffects: {side_effects}; timeout: {timeout}; matchPolicy: {match_policy}; regras: {rules}; operações: {operations}"
        )
    };
    ResourceRow {
        status: webhooks.map(|webhooks| webhooks.len().to_string()),
        detail: Some(detail),
        ..base(item, now)
    }
}

/// Declared ValidatingAdmissionPolicy fields only: the failure policy, the validations and
/// variables counted, the kind of the parameters resource and the rules of `matchConstraints`
/// counted. The CEL expressions, messages, variables, audit annotations, match conditions,
/// `paramKind.apiVersion` and the selectors never reach the list IPC. No parameters resource, no
/// binding and no namespace is queried, and nothing is evaluated.
fn admission_policy_row(item: &Value, now: i64) -> ResourceRow {
    let paramkind = match item.pointer("/spec/paramKind") {
        None | Some(Value::Null) => "não declarado".to_string(),
        Some(_) => short_label(item, "/spec/paramKind/kind", 63).unwrap_or_else(|| "—".to_string()),
    };
    ResourceRow {
        status: short_label(item, "/spec/failurePolicy", 63),
        detail: Some(format!(
            "Validações: {}; variáveis: {}; paramKind: {paramkind}; regras: {}",
            declared_count(item.pointer("/spec/validations"), true),
            declared_count(item.pointer("/spec/variables"), true),
            declared_count(item.pointer("/spec/matchConstraints/resourceRules"), true),
        )),
        ..base(item, now)
    }
}

/// Declared ValidatingAdmissionPolicyBinding fields only: the validation actions (the status),
/// the name of the policy as declared and whether a `paramRef` is there. The parameters
/// reference itself (name, namespace, selector), `matchResources` and its selectors never reach
/// the list IPC, and neither the policy nor any parameters resource is queried.
fn admission_binding_row(item: &Value, now: i64) -> ResourceRow {
    let actions = match item.pointer("/spec/validationActions") {
        Some(Value::Array(actions)) if !actions.is_empty() => actions
            .iter()
            .map(|action| {
                action.as_str().filter(|text| {
                    !text.is_empty()
                        && text.chars().count() <= 16
                        && !text.chars().any(char::is_control)
                })
            })
            .collect::<Option<Vec<_>>>()
            .map(|actions| actions.join(", ")),
        _ => None,
    };
    let policy = match item.pointer("/spec/policyName") {
        None | Some(Value::Null) => "não informada".to_string(),
        _ => short_label(item, "/spec/policyName", 253).unwrap_or_else(|| "—".to_string()),
    };
    let reference = match item.pointer("/spec/paramRef") {
        None | Some(Value::Null) => "não declarado",
        Some(Value::Object(_)) => "declarado",
        _ => "—",
    };
    ResourceRow {
        status: actions,
        detail: Some(format!("Política: {policy}; paramRef: {reference}")),
        ..base(item, now)
    }
}

/// Declared volume data only; the bound claim and StorageClass are never resolved,
/// and the volume source (paths, servers, handles) stays out of list IPC.
fn pv_row(item: &Value, now: i64) -> ResourceRow {
    let text = |pointer: &str| {
        item.pointer(pointer)
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    let claim = match item.pointer("/spec/claimRef") {
        None | Some(Value::Null) => "sem claim".into(),
        Some(reference) => {
            let part = |field: &str| {
                reference
                    .get(field)
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
            };
            match (part("namespace"), part("name")) {
                (Some(namespace), Some(name)) => format!("{namespace}/{name}"),
                _ => "—".into(),
            }
        }
    };
    let class = match item.pointer("/spec/storageClassName") {
        None | Some(Value::Null) => "não informada".into(),
        Some(Value::String(name)) if name.is_empty() => "nenhuma (explícito)".into(),
        Some(Value::String(name)) => name.clone(),
        _ => "—".into(),
    };
    ResourceRow {
        status: text("/status/phase"),
        detail: Some(format!(
            "Capacidade: {}; classe: {}; acesso: {}; recuperação: {}; claim: {}",
            text("/spec/capacity/storage").unwrap_or_else(|| "—".into()),
            class,
            access_modes(item.pointer("/spec/accessModes")),
            text("/spec/persistentVolumeReclaimPolicy").unwrap_or_else(|| "não informada".into()),
            claim
        )),
        ..base(item, now)
    }
}

/// References are counted locally; never resolve Secrets or request tokens.
fn serviceaccount_row(item: &Value, now: i64) -> ResourceRow {
    let count = |field: &str| match item.get(field) {
        None | Some(Value::Null) => "0".into(),
        Some(Value::Array(items))
            if items.iter().all(|v| {
                v.get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.is_empty())
            }) =>
        {
            items.len().to_string()
        }
        _ => "—".into(),
    };
    let status = match item.get("automountServiceAccountToken") {
        Some(Value::Bool(true)) => Some("Sim".into()),
        Some(Value::Bool(false)) => Some("Não".into()),
        None | Some(Value::Null) => Some("Não informado".into()),
        _ => None,
    };
    ResourceRow {
        status,
        detail: Some(format!(
            "secrets: {}; imagePullSecrets: {}",
            count("secrets"),
            count("imagePullSecrets")
        )),
        ..base(item, now)
    }
}

/// Count optional maps without returning their values in list IPC.
fn configmap_row(item: &Value, now: i64) -> ResourceRow {
    let count = |field: &str| match item.get(field) {
        None | Some(Value::Null) => Some(0),
        Some(Value::Object(map)) if map.values().all(Value::is_string) => Some(map.len()),
        _ => None,
    };
    let status = match item.get("immutable") {
        Some(Value::Bool(true)) => Some("Sim".into()),
        Some(Value::Bool(false)) => Some("Não".into()),
        None | Some(Value::Null) => Some("Não (padrão)".into()),
        _ => None,
    };
    let display = |value: Option<usize>| value.map_or_else(|| "—".into(), |n| n.to_string());
    ResourceRow {
        status,
        detail: Some(format!(
            "data: {}; binaryData: {}",
            display(count("data")),
            display(count("binaryData"))
        )),
        ..base(item, now)
    }
}

/// Summarizes declarations only; policy union and CNI enforcement are not evaluated.
fn networkpolicy_row(item: &Value, now: i64) -> ResourceRow {
    let status = item
        .get("spec")
        .and_then(Value::as_object)
        .and_then(|spec| match spec.get("policyTypes") {
            Some(Value::Array(types))
                if !types.is_empty() && types.iter().all(Value::is_string) =>
            {
                Some(
                    types
                        .iter()
                        .map(|t| t.as_str().unwrap())
                        .collect::<Vec<_>>()
                        .join(", "),
                )
            }
            None | Some(Value::Null) => Some(
                if spec
                    .get("egress")
                    .and_then(Value::as_array)
                    .is_some_and(|rules| !rules.is_empty())
                {
                    "Ingress, Egress (padrão)".into()
                } else {
                    "Ingress (padrão)".into()
                },
            ),
            _ => None,
        });
    let mut detail = Vec::new();
    if let Some(selector) = item.pointer("/spec/podSelector").and_then(Value::as_object) {
        let empty = selector.iter().all(|(key, value)| match key.as_str() {
            "matchLabels" => value.as_object().is_some_and(|labels| labels.is_empty()),
            "matchExpressions" => value
                .as_array()
                .is_some_and(|expressions| expressions.is_empty()),
            _ => false,
        });
        detail.push(if empty {
            "Pods: todos no namespace".into()
        } else {
            format!("Seletor de pods: {}", Value::Object(selector.clone()))
        });
    }
    for (field, label) in [("ingress", "Ingress"), ("egress", "Egress")] {
        if let Some(rules) = item
            .get("spec")
            .and_then(|spec| spec.get(field))
            .and_then(Value::as_array)
        {
            detail.push(format!("Regras {label}: {}", rules.len()));
        }
    }
    ResourceRow {
        status,
        detail: (!detail.is_empty()).then(|| detail.join("; ")),
        ..base(item, now)
    }
}

/// Declared routing and reported addresses, never controller health or reachability.
fn ingress_row(item: &Value, now: i64) -> ResourceRow {
    let mut detail = Vec::new();
    if let Some(rules) = item.pointer("/spec/rules").and_then(Value::as_array) {
        let hosts: Vec<_> = rules
            .iter()
            .filter_map(|rule| match rule.get("host") {
                None | Some(Value::Null) => Some("Todos os hosts"),
                Some(Value::String(host)) if host.is_empty() => Some("Todos os hosts"),
                Some(Value::String(host)) => Some(host.as_str()),
                _ => None,
            })
            .collect();
        detail.push(format!(
            "Hosts: {}",
            if hosts.is_empty() {
                "Nenhum".into()
            } else {
                hosts.join(", ")
            }
        ));
    }
    if let Some(backend) = item.pointer("/spec/defaultBackend") {
        if let Some(name) = str_at(backend, "/service/name").filter(|s| !s.is_empty()) {
            let port = str_at(backend, "/service/port/name")
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    backend
                        .pointer("/service/port/number")
                        .and_then(Value::as_u64)
                        .map(|p| p.to_string())
                })
                .unwrap_or_else(|| "não informada".into());
            detail.push(format!("Backend padrão: Service {name} (porta {port})"));
        } else if let Some(name) = str_at(backend, "/resource/name").filter(|s| !s.is_empty()) {
            let kind =
                str_at(backend, "/resource/kind").unwrap_or_else(|| "tipo não informado".into());
            let group = str_at(backend, "/resource/apiGroup")
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "core".into());
            detail.push(format!("Backend padrão: recurso {group}/{kind}/{name}"));
        }
    }
    if let Some(ingresses) = item
        .pointer("/status/loadBalancer/ingress")
        .and_then(Value::as_array)
    {
        let addresses: Vec<_> = ingresses
            .iter()
            .flat_map(|address| {
                ["ip", "hostname"].into_iter().filter_map(move |field| {
                    address
                        .get(field)
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                })
            })
            .collect();
        detail.push(format!(
            "Endereços reportados: {}",
            if addresses.is_empty() {
                "Nenhum".into()
            } else {
                addresses.join(", ")
            }
        ));
    }
    ResourceRow {
        status: str_at(item, "/spec/ingressClassName").filter(|s| !s.is_empty()),
        detail: (!detail.is_empty()).then(|| detail.join("; ")),
        ..base(item, now)
    }
}

/// Slice-local counts of reported conditions, never a Service health assessment.
/// Missing booleans stay distinct from explicit values even where consumers use defaults.
fn endpointslice_row(item: &Value, now: i64) -> ResourceRow {
    let mut detail = Vec::new();
    if let Some(service) = item
        .pointer("/metadata/labels/kubernetes.io~1service-name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        detail.push(format!("Service: {service}"));
    }
    if let Some(endpoints) = item.get("endpoints").and_then(Value::as_array) {
        detail.push(format!("Endpoints: {}", endpoints.len()));
        for condition in ["ready", "serving", "terminating"] {
            let mut yes = 0;
            let mut no = 0;
            let mut unknown = 0;
            for endpoint in endpoints {
                match endpoint
                    .get("conditions")
                    .and_then(|c| c.get(condition))
                    .and_then(Value::as_bool)
                {
                    Some(true) => yes += 1,
                    Some(false) => no += 1,
                    None => unknown += 1,
                }
            }
            detail.push(format!(
                "{condition}: {yes} true, {no} false, {unknown} não informados"
            ));
        }
    }
    ResourceRow {
        status: str_at(item, "/addressType").filter(|s| !s.is_empty()),
        detail: (!detail.is_empty()).then(|| detail.join("; ")),
        ..base(item, now)
    }
}

/// "Disponível" when every desired replica is available, "Progredindo" while
/// replicas are still being updated, "Degradado" otherwise. A missing
/// `spec.replicas` means 1, which is the API default.
fn deployment_row(deployment: &Value, now: i64) -> ResourceRow {
    let count = |pointer: &str| deployment.pointer(pointer).and_then(Value::as_u64);
    let desired = count("/spec/replicas").unwrap_or(1);
    let available = count("/status/availableReplicas").unwrap_or(0);
    let updated = count("/status/updatedReplicas").unwrap_or(0);
    let status = if available == desired {
        "Disponível"
    } else if updated < desired {
        "Progredindo"
    } else {
        "Degradado"
    };
    ResourceRow {
        status: Some(status.to_string()),
        detail: Some(format!("{available}/{desired} réplicas")),
        ..base(deployment, now)
    }
}

/// Readiness only. Does not infer rollout, availability or ownership.
fn replica_readiness_row(item: &Value, now: i64) -> ResourceRow {
    let count = |pointer: &str| item.pointer(pointer).and_then(Value::as_u64);
    let desired = count("/spec/replicas").unwrap_or(1);
    let ready = count("/status/readyReplicas").unwrap_or(0);
    ResourceRow {
        ready: Some(format!("{ready}/{desired}")),
        ..base(item, now)
    }
}

/// Ready nodes / desired nodes. Missing status stays unknown; no rollout inference.
fn daemonset_readiness_row(item: &Value, now: i64) -> ResourceRow {
    let count = |pointer: &str| item.pointer(pointer).and_then(Value::as_u64);
    ResourceRow {
        ready: count("/status/numberReady")
            .zip(count("/status/desiredNumberScheduled"))
            .map(|(ready, desired)| format!("{ready}/{desired}")),
        ..base(item, now)
    }
}

/// Job terminal states come only from True conditions, never from pod counters.
fn job_row(item: &Value, now: i64) -> ResourceRow {
    let conditions = item.pointer("/status/conditions").and_then(Value::as_array);
    let has = |kind: &str| {
        conditions.is_some_and(|values| {
            values.iter().any(|c| {
                c.get("type").and_then(Value::as_str) == Some(kind)
                    && c.get("status").and_then(Value::as_str) == Some("True")
            })
        })
    };
    let status = if has("Failed") {
        Some("Failed")
    } else if has("Complete") {
        Some("Complete")
    } else if has("FailureTarget") {
        Some("FailureTarget")
    } else if has("SuccessCriteriaMet") {
        Some("SuccessCriteriaMet")
    } else if has("Suspended") {
        Some("Suspended")
    } else {
        None
    };
    let count = |pointer: &str| item.pointer(pointer).and_then(Value::as_u64);
    // Null completions is a work queue: do not invent a desired count of one.
    let detail = count("/status/succeeded").map(|succeeded| match count("/spec/completions") {
        Some(desired) => format!("{succeeded}/{desired} conclusões"),
        None => format!("{succeeded} conclusões; meta não informada"),
    });
    ResourceRow {
        status: status.map(str::to_string),
        detail,
        ..base(item, now)
    }
}

/// Suspension only controls future starts, never health or already running Jobs.
fn cronjob_row(item: &Value, now: i64) -> ResourceRow {
    let status = item
        .pointer("/spec/suspend")
        .and_then(Value::as_bool)
        .map(|suspended| {
            if suspended {
                "Suspensos"
            } else {
                "Habilitados"
            }
            .to_string()
        });
    let mut parts = Vec::new();
    for (pointer, label) in [
        ("/spec/schedule", "Agenda"),
        ("/spec/timeZone", "Fuso"),
        ("/spec/concurrencyPolicy", "Concorrência"),
        ("/status/lastScheduleTime", "Último agendamento"),
        ("/status/lastSuccessfulTime", "Último sucesso"),
    ] {
        if let Some(value) = str_at(item, pointer).filter(|value| !value.is_empty()) {
            parts.push(format!("{label}: {value}"));
        }
    }
    if let Some(active) = item.pointer("/status/active").and_then(Value::as_array) {
        parts.push(format!("Jobs ativos: {}", active.len()));
    }
    ResourceRow {
        status,
        detail: (!parts.is_empty()).then(|| parts.join("; ")),
        ..base(item, now)
    }
}

/// Status is the service type (default ClusterIP); detail lists `port/PROTOCOL`.
fn service_row(service: &Value, now: i64) -> ResourceRow {
    let ports: Vec<String> = service
        .pointer("/spec/ports")
        .and_then(Value::as_array)
        .map(|ports| {
            ports
                .iter()
                .filter_map(|p| {
                    let port = p.get("port").and_then(Value::as_u64)?;
                    let protocol = p.get("protocol").and_then(Value::as_str).unwrap_or("TCP");
                    Some(format!("{port}/{}", protocol.to_uppercase()))
                })
                .collect()
        })
        .unwrap_or_default();
    ResourceRow {
        status: Some(str_at(service, "/spec/type").unwrap_or_else(|| "ClusterIP".to_string())),
        detail: (!ports.is_empty()).then(|| ports.join(", ")),
        ..base(service, now)
    }
}

/// Ready is independent of cordon. Quantities remain API strings, never usage.
fn node_row(item: &Value, now: i64) -> ResourceRow {
    let status = item
        .pointer("/status/conditions")
        .and_then(Value::as_array)
        .and_then(|conditions| conditions.iter().find(|c| c["type"] == "Ready"))
        .and_then(|condition| condition["status"].as_str())
        .and_then(|status| match status {
            "True" => Some("Ready"),
            "False" => Some("NotReady"),
            "Unknown" => Some("Unknown"),
            _ => None,
        });
    let mut parts = Vec::new();
    if let Some(unschedulable) = item.pointer("/spec/unschedulable").and_then(Value::as_bool) {
        parts.push(
            if unschedulable {
                "Agendamento: bloqueado (cordon)"
            } else {
                "Agendamento: habilitado"
            }
            .to_string(),
        );
    }
    for (pointer, label) in [
        ("/status/capacity", "Capacidade"),
        ("/status/allocatable", "Allocatable"),
    ] {
        if let Some(values) = item.pointer(pointer).and_then(Value::as_object) {
            for (resource, quantity) in values {
                if let Some(quantity) = quantity.as_str().filter(|s| !s.is_empty()) {
                    parts.push(format!("{label} {resource}: {quantity}"));
                }
            }
        }
    }
    ResourceRow {
        status: status.map(str::to_string),
        detail: (!parts.is_empty()).then(|| parts.join("; ")),
        ..base(item, now)
    }
}

/// Short single-line identifier at `pointer`; empty, over-long or control-character text is
/// invalid (never truncated or forwarded).
pub(crate) fn short_label(item: &Value, pointer: &str, max: usize) -> Option<String> {
    item.pointer(pointer)
        .and_then(Value::as_str)
        .filter(|text| {
            !text.is_empty() && text.chars().count() <= max && !text.chars().any(char::is_control)
        })
        .map(str::to_string)
}

/// Most versions a CRD row names; the rest are only counted.
const CRD_VERSIONS_SHOWN: usize = 8;

/// Declared CustomResourceDefinition fields only: group, kind, scope and the version names
/// with their served/storage/deprecated flags. The OpenAPI schema, descriptions, printer
/// columns, categories and the conversion strategy (a webhook's `clientConfig` URL and
/// `caBundle`) never reach the list IPC; they stay in the YAML of the explicit detail. The
/// custom resources themselves are not queried.
fn crd_row(item: &Value, now: i64) -> ResourceRow {
    let label = |pointer: &str, max: usize| short_label(item, pointer, max);
    let flag = |version: &Value, field: &str| version.get(field).and_then(Value::as_bool);
    let versions = item.pointer("/spec/versions").and_then(Value::as_array);
    let shown = versions.map_or_else(
        || "—".to_string(),
        |versions| {
            let mut names: Vec<String> = versions
                .iter()
                .take(CRD_VERSIONS_SHOWN)
                .map(|version| {
                    let Some(name) = short_label(version, "/name", 63) else {
                        return "—".to_string();
                    };
                    let mut marks = vec![];
                    match flag(version, "served") {
                        Some(true) => marks.push("servida"),
                        Some(false) => marks.push("não servida"),
                        None => {}
                    }
                    if flag(version, "storage") == Some(true) {
                        marks.push("armazenada");
                    }
                    if flag(version, "deprecated") == Some(true) {
                        marks.push("obsoleta");
                    }
                    if marks.is_empty() {
                        name
                    } else {
                        format!("{name} ({})", marks.join(", "))
                    }
                })
                .collect();
            if versions.len() > CRD_VERSIONS_SHOWN {
                names.push(format!("+{}", versions.len() - CRD_VERSIONS_SHOWN));
            }
            if names.is_empty() {
                "—".to_string()
            } else {
                names.join("; ")
            }
        },
    );
    let scope =
        label("/spec/scope", 16).filter(|scope| matches!(scope.as_str(), "Namespaced" | "Cluster"));
    let condition = |kind: &str| {
        item.pointer("/status/conditions")
            .and_then(Value::as_array)
            .and_then(|conditions| {
                conditions
                    .iter()
                    .find(|c| c.get("type").and_then(Value::as_str) == Some(kind))
            })
            .and_then(|c| c.get("status").and_then(Value::as_str))
    };
    let status = if condition("Terminating") == Some("True") {
        Some("Terminando")
    } else {
        match condition("Established") {
            Some("True") => Some("Estabelecido"),
            Some("False") => Some("Não estabelecido"),
            _ => None,
        }
    };
    ResourceRow {
        status: status.map(str::to_string),
        detail: Some(format!(
            "Grupo: {}; kind: {}; escopo: {}; versões: {shown}",
            label("/spec/group", 253).as_deref().unwrap_or("—"),
            label("/spec/names/kind", 63).as_deref().unwrap_or("—"),
            scope.as_deref().unwrap_or("—"),
        )),
        ..base(item, now)
    }
}

/// Declared event fields only. The free-text `message` (it can echo probe output, image
/// references or URLs), `note`, `source`/`reporting*` and the involved object's UID,
/// namespace and `fieldPath` never reach the list IPC; they stay in the YAML of the
/// explicit detail. The involved object is shown as declared (`kind/name`): it is never
/// resolved, so Pods, workloads and Secrets are not queried.
fn event_row(item: &Value, now: i64) -> ResourceRow {
    // Short single-line identifiers only; anything longer or with control characters is
    // treated as invalid instead of being truncated or forwarded.
    let label = |pointer: &str, max: usize| short_label(item, pointer, max);
    let object = match (
        label("/involvedObject/kind", 63),
        label("/involvedObject/name", 253),
    ) {
        (Some(kind), Some(name)) => format!("{kind}/{name}"),
        _ => "—".into(),
    };
    let count = item
        .get("count")
        .and_then(Value::as_u64)
        .map_or_else(|| "—".into(), |count| count.to_string());
    // `lastTimestamp` is second precision; `eventTime` is MicroTime. Both are reduced to
    // a validated `YYYY-MM-DDTHH:MM:SSZ`.
    let last = ["/lastTimestamp", "/eventTime"]
        .iter()
        .find_map(|pointer| validated_time(item.pointer(pointer)?.as_str()?));
    ResourceRow {
        status: item
            .get("type")
            .and_then(Value::as_str)
            .filter(|kind| matches!(*kind, "Normal" | "Warning"))
            .map(str::to_string),
        detail: Some(format!(
            "Motivo: {}; objeto: {object}; ocorrências: {count}; última: {}",
            label("/reason", 128).as_deref().unwrap_or("—"),
            last.as_deref().unwrap_or("—"),
        )),
        ..base(item, now)
    }
}

/// A Kubernetes timestamp reduced to a validated `YYYY-MM-DDTHH:MM:SSZ`: the fraction of a
/// MicroTime is dropped, and anything that is not a real UTC timestamp gives `None`.
fn validated_time(text: &str) -> Option<String> {
    let normalized = match text.split_once('.') {
        None => text.to_string(),
        Some((whole, fraction)) => {
            let digits = fraction.strip_suffix('Z')?;
            if digits.is_empty() || digits.len() > 9 || !digits.bytes().all(|b| b.is_ascii_digit())
            {
                return None;
            }
            format!("{whole}Z")
        }
    };
    parse_epoch_seconds(&normalized).map(|_| normalized)
}

fn namespace_row(namespace: &Value, now: i64) -> ResourceRow {
    ResourceRow {
        status: str_at(namespace, "/status/phase"),
        ..base(namespace, now)
    }
}

/// Seconds since a Kubernetes timestamp (`YYYY-MM-DDTHH:MM:SSZ`). Anything else
/// gives `None`; a timestamp slightly in the future counts as zero.
pub fn age_seconds(created: &str, now: i64) -> Option<i64> {
    parse_epoch_seconds(created).map(|then| (now - then).max(0))
}

/// Strict parser for the UTC format the API server emits. No time crate needed.
pub fn parse_epoch_seconds(timestamp: &str) -> Option<i64> {
    let bytes = timestamp.as_bytes();
    let shape_ok = bytes.len() == 20
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[10] == b'T'
        && bytes[13] == b':'
        && bytes[16] == b':'
        && bytes[19] == b'Z';
    if !shape_ok {
        return None;
    }
    let number = |from: usize, to: usize| -> Option<i64> {
        let digits = timestamp.get(from..to)?;
        if !digits.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        digits.parse().ok()
    };
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    Some(days_from_civil(year, month, day) * 86_400 + hour * 3_600 + minute * 60 + second)
}

/// Days since 1970-01-01 for a proleptic Gregorian date (Howard Hinnant's algorithm).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

#[cfg(test)]
#[path = "tests/resources.rs"]
mod tests;
