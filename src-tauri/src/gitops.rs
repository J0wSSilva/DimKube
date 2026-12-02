use crate::custom_resources::{dns_label, dns_subdomain};
use serde::Serialize;
use serde_json::Value;

/// `app:group/Kind:namespace/name`
const ARGO_TRACKING: &str = "argocd.argoproj.io/tracking-id";
const FLUX_KUSTOMIZE: &str = "kustomize.toolkit.fluxcd.io";
const FLUX_HELM: &str = "helm.toolkit.fluxcd.io";
/// Label or annotation, compared without case.
const FLUX_RECONCILE: &str = "kustomize.toolkit.fluxcd.io/reconcile";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Tool {
    Argocd,
    FluxKustomization,
    FluxHelmRelease,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Evidence {
    Annotation,
    Label,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Owner {
    pub(crate) name: String,
    pub(crate) namespace: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mark {
    pub(crate) tool: Tool,
    pub(crate) owner: Owner,
    pub(crate) evidence: Evidence,
    pub(crate) reconcile_disabled: bool,
}

fn text<'a>(object: &'a Value, field: &str, key: &str) -> Option<&'a str> {
    object.get("metadata")?.get(field)?.get(key)?.as_str()
}

fn owner(namespace: Option<&str>, name: &str) -> Option<Owner> {
    (dns_subdomain(name) && namespace.is_none_or(|namespace| dns_label(namespace, 63))).then(|| {
        Owner {
            name: name.to_string(),
            namespace: namespace.map(str::to_string),
        }
    })
}

/// Counts only when it describes this very object; a cluster-scoped one has no namespace to compare.
fn argo(object: &Value, group: &str, kind: &str) -> Option<Mark> {
    let value = text(object, "annotations", ARGO_TRACKING)?;
    let mut parts = value.splitn(3, ':');
    let (application, type_, target) = (parts.next()?, parts.next()?, parts.next()?);
    let (tracked_group, tracked_kind) = type_.split_once('/')?;
    let (tracked_namespace, tracked_name) = target.split_once('/')?;
    let metadata = object.get("metadata")?;
    let name = metadata.get("name")?.as_str()?;
    let namespace = metadata
        .get("namespace")
        .and_then(Value::as_str)
        .filter(|namespace| !namespace.is_empty());
    if tracked_group != group
        || tracked_kind != kind
        || tracked_name != name
        || tracked_name.contains('/')
        || namespace.is_some_and(|namespace| tracked_namespace != namespace)
    {
        return None;
    }
    // `namespace_name` or just `name`.
    let owner = match application.split_once('_') {
        Some((namespace, name)) => owner(Some(namespace), name)?,
        None => owner(None, application)?,
    };
    Some(Mark {
        tool: Tool::Argocd,
        owner,
        evidence: Evidence::Annotation,
        reconcile_disabled: false,
    })
}

fn flux(object: &Value, group: &str, tool: Tool) -> Option<Mark> {
    let name = text(object, "labels", &format!("{group}/name"))?;
    let namespace = text(object, "labels", &format!("{group}/namespace"))?;
    let reconcile_disabled = tool == Tool::FluxKustomization
        && ["labels", "annotations"].iter().any(|field| {
            text(object, field, FLUX_RECONCILE)
                .is_some_and(|value| value.eq_ignore_ascii_case("disabled"))
        });
    Some(Mark {
        tool,
        owner: owner(Some(namespace), name)?,
        evidence: Evidence::Label,
        reconcile_disabled,
    })
}

/// Group and kind come from the caller: list items carry neither.
pub(crate) fn marks(object: &Value, group: &str, kind: &str) -> Vec<Mark> {
    [
        argo(object, group, kind),
        flux(object, FLUX_KUSTOMIZE, Tool::FluxKustomization),
        flux(object, FLUX_HELM, Tool::FluxHelmRelease),
    ]
    .into_iter()
    .flatten()
    .collect()
}

#[cfg(test)]
#[path = "tests/gitops.rs"]
mod tests;
