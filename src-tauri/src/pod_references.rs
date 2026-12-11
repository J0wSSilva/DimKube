//! What a Pod, or the Pod template of a workload, declares it uses: its ServiceAccount, the
//! ConfigMaps, Secrets and PersistentVolumeClaims of its volumes, the ConfigMaps and Secrets of its
//! environment, and its image pull Secrets. Only names written in the spec count:
//! a default ServiceAccount nobody wrote, an ephemeral volume's generated claim and similar names
//! are never inferred. Pure reading of an object already fetched, so nothing here touches the
//! cluster and no Secret is ever named in a request.
use crate::resources::Kind;
use serde_json::Value;
use std::collections::HashSet;

/// Most references listed. Each distinct object costs one read, so the list is short on purpose.
pub(crate) const MAX_REFERENCES: usize = 60;

pub(crate) const VIA_SERVICE_ACCOUNT: &str = "spec.serviceAccountName";
pub(crate) const VIA_PULL_SECRETS: &str = "spec.imagePullSecrets";
pub(crate) const VIA_VOLUMES: &str = "spec.volumes";
pub(crate) const VIA_ENV: &str = "spec.containers.env";
pub(crate) const VIA_ENV_FROM: &str = "spec.containers.envFrom";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Referenced {
    ConfigMap,
    Secret,
    PersistentVolumeClaim,
    ServiceAccount,
}

impl Referenced {
    pub(crate) fn kind(self) -> &'static str {
        match self {
            Self::ConfigMap => "ConfigMap",
            Self::Secret => "Secret",
            Self::PersistentVolumeClaim => "PersistentVolumeClaim",
            Self::ServiceAccount => "ServiceAccount",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct Declared {
    pub kind: Referenced,
    pub name: String,
    pub via: &'static str,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Declarations {
    pub items: Vec<Declared>,
    /// More references are declared than the list holds.
    pub truncated: bool,
    /// References whose name is not a safe object name, dropped without a request.
    pub ignored: usize,
}

/// Where the Pod spec is, for the kinds that have one.
pub(crate) fn spec_pointer(kind: Kind) -> Option<&'static str> {
    match kind {
        Kind::Pods => Some("/spec"),
        Kind::Deployments
        | Kind::Replicasets
        | Kind::Statefulsets
        | Kind::Daemonsets
        | Kind::Jobs => Some("/spec/template/spec"),
        Kind::Cronjobs => Some("/spec/jobTemplate/spec/template/spec"),
        _ => None,
    }
}

struct Collector {
    out: Declarations,
    seen: HashSet<Declared>,
}

impl Collector {
    fn add(&mut self, kind: Referenced, name: Option<&Value>, via: &'static str) {
        let Some(name) = name.and_then(Value::as_str) else {
            return;
        };
        if !crate::relations::name_ok(name) {
            self.out.ignored += 1;
            return;
        }
        let declared = Declared {
            kind,
            name: name.to_string(),
            via,
        };
        if self.seen.contains(&declared) {
            return;
        }
        if self.out.items.len() >= MAX_REFERENCES {
            self.out.truncated = true;
            return;
        }
        self.seen.insert(declared.clone());
        self.out.items.push(declared);
    }
}

fn items(value: Option<&Value>) -> impl Iterator<Item = &Value> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|item| item.is_object())
}

/// The references of one Pod spec, in the order the spec writes them: service account, image pull
/// Secrets, volumes, then the environment of each container.
pub(crate) fn declared(spec: &Value) -> Declarations {
    let mut found = Collector {
        out: Declarations::default(),
        seen: HashSet::new(),
    };
    // `serviceAccount` is the deprecated spelling of the same field.
    found.add(
        Referenced::ServiceAccount,
        spec.get("serviceAccountName")
            .filter(|value| value.is_string())
            .or_else(|| spec.get("serviceAccount")),
        VIA_SERVICE_ACCOUNT,
    );
    for secret in items(spec.get("imagePullSecrets")) {
        found.add(Referenced::Secret, secret.get("name"), VIA_PULL_SECRETS);
    }
    for volume in items(spec.get("volumes")) {
        found.add(
            Referenced::ConfigMap,
            volume.pointer("/configMap/name"),
            VIA_VOLUMES,
        );
        found.add(
            Referenced::Secret,
            volume.pointer("/secret/secretName"),
            VIA_VOLUMES,
        );
        found.add(
            Referenced::PersistentVolumeClaim,
            volume.pointer("/persistentVolumeClaim/claimName"),
            VIA_VOLUMES,
        );
        for source in items(volume.pointer("/projected/sources")) {
            found.add(
                Referenced::ConfigMap,
                source.pointer("/configMap/name"),
                VIA_VOLUMES,
            );
            found.add(
                Referenced::Secret,
                source.pointer("/secret/name"),
                VIA_VOLUMES,
            );
        }
    }
    for list in ["initContainers", "containers", "ephemeralContainers"] {
        for container in items(spec.get(list)) {
            for variable in items(container.get("env")) {
                found.add(
                    Referenced::ConfigMap,
                    variable.pointer("/valueFrom/configMapKeyRef/name"),
                    VIA_ENV,
                );
                found.add(
                    Referenced::Secret,
                    variable.pointer("/valueFrom/secretKeyRef/name"),
                    VIA_ENV,
                );
            }
            for source in items(container.get("envFrom")) {
                found.add(
                    Referenced::ConfigMap,
                    source.pointer("/configMapRef/name"),
                    VIA_ENV_FROM,
                );
                found.add(
                    Referenced::Secret,
                    source.pointer("/secretRef/name"),
                    VIA_ENV_FROM,
                );
            }
        }
    }
    found.out
}

#[cfg(test)]
#[path = "tests/pod_references.rs"]
mod tests;
