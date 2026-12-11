//! Helm releases, read only and by metadata only.
//!
//! Helm 3 stores each revision of a release as a Secret of type `helm.sh/release.v1` in the
//! release's namespace, labelled `owner=helm`, `name`, `version` and `status`. The Secret's
//! `data.release` (gzip and base64) holds the chart, the computed values and the manifest, and
//! can hold credentials. This module never asks for it: listing and detail use the metadata API
//! (`PartialObjectMetadata`), the rows are built from labels and timestamps only, and what is
//! kept of a response is chosen field by field, so even a server that ignores the metadata
//! request and answers a full object cannot put its payload in front of the app.
//!
//! Nothing here writes. A release record must not be edited or deleted by hand (the next Helm
//! command would find a corrupt release), so the writers refuse it (`BLOCKED`).
use super::*;
use crate::resources::{ResourceRef, ResourceRow, age_seconds};
use kube::core::ApiResource;
use std::cmp::Ordering as Cmp;
use std::collections::HashMap;

/// `type` of the Secret Helm 3 writes for a release revision.
pub(crate) const RELEASE_TYPE: &str = "helm.sh/release.v1";
pub(crate) const OWNER_SELECTOR: &str = "owner=helm";
pub(crate) const TYPE_FIELD: &str = "type=helm.sh/release.v1";
const SECRET_PREFIX: &str = "sh.helm.release.v1.";
/// Longest release name Helm accepts.
const MAX_RELEASE_NAME: usize = 53;
/// Revisions of one release the detail lists (Helm keeps 10 by default).
const MAX_REVISIONS: usize = 200;
const MAX_REVISION_DIGITS: usize = 9;

pub(crate) const BLOCKED: &str = "Releases do Helm são só de leitura aqui: alterar ou excluir o registro de uma release corrompe a release. Nada foi alterado.";

/// The reference of a Helm release row: group `""`, version `v1` and a plural that is not a
/// Kubernetes API (the record is a Secret, but the target is the release).
pub(crate) fn is_release_reference(reference: &ResourceRef) -> bool {
    reference.group.is_empty()
        && reference.version == "v1"
        && reference.resource == Kind::Helmreleases.plural()
}

/// A full object that is a Helm record: a Secret of the release type, or a Secret or ConfigMap
/// (the legacy storage driver) labelled `owner=helm`.
pub(crate) fn is_release_object(object: &Value) -> bool {
    let kind = object.get("kind").and_then(Value::as_str);
    let labelled = || {
        object
            .pointer("/metadata/labels/owner")
            .and_then(Value::as_str)
            == Some("helm")
    };
    (object.get("type").and_then(Value::as_str) == Some(RELEASE_TYPE)
        && matches!(kind, None | Some("Secret")))
        || (matches!(kind, Some("Secret" | "ConfigMap")) && labelled())
}

/// The object with everything that could carry a release's payload removed, for a Secret that
/// turned out to be a release record.
pub(crate) fn without_payload(mut object: Value) -> Value {
    if let Some(map) = object.as_object_mut() {
        map.remove("data");
        map.remove("stringData");
        map.remove("binaryData");
    }
    object
}

fn label<'a>(item: &'a Value, key: &str) -> Option<&'a str> {
    item.pointer("/metadata/labels")?.get(key)?.as_str()
}

fn valid_release_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= MAX_RELEASE_NAME
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'.'))
        && bytes[0].is_ascii_alphanumeric()
        && bytes[bytes.len() - 1].is_ascii_alphanumeric()
}

/// `sh.helm.release.v1.<release>.v<revision>`
fn release_from_secret_name(secret: &str) -> Option<&str> {
    let rest = secret.strip_prefix(SECRET_PREFIX)?;
    let (release, revision) = rest.rsplit_once(".v")?;
    (!revision.is_empty() && revision.bytes().all(|b| b.is_ascii_digit()))
        .then_some(release)
        .filter(|release| valid_release_name(release))
}

fn revision_number(text: &str) -> Option<u64> {
    (!text.is_empty()
        && text.len() <= MAX_REVISION_DIGITS
        && text.bytes().all(|b| b.is_ascii_digit()))
    .then(|| text.parse().ok())
    .flatten()
}

/// A status as Helm writes it (`deployed`, `pending-upgrade`, ...). Anything else is unknown, so a
/// hostile label never reaches the screen.
fn status_text(text: &str) -> Option<&str> {
    (!text.is_empty()
        && text.len() <= 32
        && text.as_bytes()[0].is_ascii_lowercase()
        && text.bytes().all(|b| b.is_ascii_lowercase() || b == b'-'))
    .then_some(text)
}

/// One revision of a release, from the metadata of its record.
#[derive(Debug, Clone, PartialEq)]
struct Record {
    secret: String,
    uid: String,
    namespace: String,
    release: Option<String>,
    revision: Option<u64>,
    status: Option<String>,
    created: Option<String>,
}

fn record(item: &Value) -> Option<Record> {
    // Only Helm's own records are releases: a server that ignores the selector cannot add others.
    if label(item, "owner") != Some("helm") {
        return None;
    }
    let text = |pointer: &str| {
        item.pointer(pointer)
            .and_then(Value::as_str)
            .filter(|text| {
                !text.is_empty() && text.len() <= 253 && !text.chars().any(char::is_control)
            })
            .map(str::to_string)
    };
    let secret = text("/metadata/name")?;
    let release = label(item, "name")
        .filter(|name| valid_release_name(name))
        .or_else(|| release_from_secret_name(&secret))
        .map(str::to_string);
    Some(Record {
        uid: text("/metadata/uid").unwrap_or_default(),
        namespace: text("/metadata/namespace").unwrap_or_default(),
        revision: label(item, "version").and_then(revision_number),
        status: label(item, "status")
            .and_then(status_text)
            .map(str::to_string),
        created: text("/metadata/creationTimestamp"),
        release,
        secret,
    })
}

/// Latest revision first; a record without a revision number is the oldest, and ties break on
/// the timestamp and the name so the choice never depends on the order of the list.
fn newer(a: &Record, b: &Record) -> Cmp {
    a.revision
        .cmp(&b.revision)
        .then_with(|| a.created.cmp(&b.created))
        .then_with(|| a.secret.cmp(&b.secret))
}

/// One row per release (the highest revision of each, by namespace and release name), from the
/// items of a metadata list. Items that are not Helm records are ignored; an item whose release
/// cannot be told stays visible under its record name and is never merged with another.
pub(crate) fn rows(connection_id: &str, items: &[Value], now: i64) -> Vec<ResourceRow> {
    let mut groups: HashMap<(String, String), (Record, usize)> = HashMap::new();
    for item in items {
        let Some(record) = record(item) else { continue };
        let key = (
            record.namespace.clone(),
            record
                .release
                .clone()
                .unwrap_or_else(|| format!("\0{}", record.secret)),
        );
        match groups.get_mut(&key) {
            Some((latest, count)) => {
                *count += 1;
                if newer(&record, latest) == Cmp::Greater {
                    *latest = record;
                }
            }
            None => {
                groups.insert(key, (record, 1));
            }
        }
    }
    let mut rows: Vec<ResourceRow> = groups
        .into_values()
        .map(|(latest, count)| {
            let reference = (!connection_id.is_empty()
                && !latest.uid.is_empty()
                && !latest.namespace.is_empty())
            .then(|| ResourceRef {
                connection_id: connection_id.to_string(),
                group: String::new(),
                version: "v1".into(),
                resource: Kind::Helmreleases.plural().into(),
                namespace: Some(latest.namespace.clone()),
                name: latest.secret.clone(),
                uid: latest.uid.clone(),
            });
            ResourceRow {
                reference,
                uid: Some(latest.uid).filter(|uid| !uid.is_empty()),
                name: Some(latest.release.unwrap_or_else(|| latest.secret.clone())),
                namespace: Some(latest.namespace).filter(|ns| !ns.is_empty()),
                status: latest.status,
                detail: Some(format!("Revisões guardadas: {count}")),
                ready: Some(
                    latest
                        .revision
                        .map_or_else(|| "—".to_string(), |revision| revision.to_string()),
                ),
                restarts: None,
                age_seconds: latest
                    .created
                    .and_then(|created| age_seconds(&created, now)),
                labels: Default::default(),
                managed_by: Default::default(),
            }
        })
        .collect();
    rows.sort_by(|a, b| {
        a.namespace
            .cmp(&b.namespace)
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.uid.cmp(&b.uid))
    });
    rows
}

/// A Secret API resource for the namespace: the records are Secrets, listed and read as metadata.
fn secrets(client: Client, namespace: &str) -> Api<DynamicObject> {
    let resource = ApiResource::from_gvk(&Kind::Secrets.gvk());
    Api::namespaced_with(client, namespace, &resource)
}

/// One revision of the detail's history.
fn revision_entry(record: &Record) -> Value {
    serde_json::json!({
        "revision": record.revision,
        "status": record.status,
        "updated": record.created,
    })
}

/// What the detail command returns for a release: the metadata of the record the row pointed at
/// (checked against the target) and the history of the release by metadata only.
pub(crate) struct ReleaseDetail {
    pub(crate) yaml: String,
    pub(crate) metadata: Value,
    pub(crate) revisions: Vec<Value>,
    pub(crate) revisions_partial: bool,
    pub(crate) revisions_error: Option<String>,
}

const REPLACED: &str = "O recurso foi recriado ou a resposta não corresponde ao destino desta aba. Abra o recurso novamente pela listagem.";

pub(crate) async fn detail(client: Client, target: &ResourceRef) -> Result<ReleaseDetail, Failure> {
    let namespace = target
        .namespace
        .as_deref()
        .ok_or_else(|| Failure::message(resource_detail::INVALID))?;
    let api = secrets(client, namespace);
    let object = call(KUBE_TIMEOUT, api.get_metadata(&target.name))
        .await
        .map_err(CallError::into_failure)?;
    let json = serde_json::to_value(object)
        .map_err(|_| Failure::message("Resposta de detalhe inválida."))?;
    // Only `metadata` is taken from the answer: nothing else of it can leave.
    let metadata = json.get("metadata").cloned().unwrap_or(Value::Null);
    let same = |pointer: &str, expected: Option<&str>| {
        metadata
            .pointer(pointer)
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            == expected
    };
    if !same("/name", Some(&target.name))
        || !same("/uid", Some(&target.uid))
        || !same("/namespace", Some(namespace))
        || label(&serde_json::json!({ "metadata": &metadata }), "owner") != Some("helm")
    {
        return Err(Failure::message(REPLACED));
    }
    let document = serde_json::json!({
        "apiVersion": "meta.k8s.io/v1",
        "kind": "PartialObjectMetadata",
        "metadata": metadata,
    });
    let yaml = serde_saphyr::to_string(&document)
        .map_err(|_| Failure::message("Não foi possível gerar o YAML do recurso."))?;
    let release = record(&document)
        .and_then(|record| record.release)
        .or_else(|| release_from_secret_name(&target.name).map(str::to_string));
    let mut result = ReleaseDetail {
        yaml,
        metadata,
        revisions: vec![],
        revisions_partial: false,
        revisions_error: None,
    };
    let Some(release) = release else {
        return Ok(result);
    };
    let params = ListParams::default()
        .limit(PAGE_SIZE)
        .labels(&format!("{OWNER_SELECTOR},name={release}"))
        .fields(TYPE_FIELD);
    match call(KUBE_TIMEOUT, api.list_metadata(&params)).await {
        Ok(list) => {
            result.revisions_partial = list.metadata.continue_.is_some_and(|s| !s.is_empty());
            let mut records: Vec<Record> = list
                .items
                .into_iter()
                .filter_map(|item| serde_json::to_value(item).ok())
                .filter_map(|item| record(&item))
                .filter(|record| record.release.as_deref() == Some(release.as_str()))
                .collect();
            records.sort_by(|a, b| newer(b, a));
            result.revisions_partial |= records.len() > MAX_REVISIONS;
            result.revisions = records
                .iter()
                .take(MAX_REVISIONS)
                .map(revision_entry)
                .collect();
        }
        Err(error) => result.revisions_error = Some(error.into_failure().message),
    }
    Ok(result)
}

/// Every page of the metadata list of Helm records for `scope`, up to the page ceiling. All the
/// pages are needed to tell which revision of a release is the latest. The flag says the ceiling
/// cut the list short.
pub(crate) async fn list_records(
    api: &Api<DynamicObject>,
    query: &resources::ServerQuery,
) -> Result<(Value, bool), CallError> {
    let mut labels = OWNER_SELECTOR.to_string();
    if !query.exact_name.is_empty() {
        labels.push_str(&format!(",name={}", query.exact_name));
    }
    if !query.label_selector.is_empty() {
        labels.push(',');
        labels.push_str(&query.label_selector);
    }
    let mut items: Vec<Value> = Vec::new();
    let mut token: Option<String> = None;
    for page in 1..=MAX_PAGES {
        let mut params = ListParams::default()
            .limit(PAGE_SIZE)
            .labels(&labels)
            .fields(TYPE_FIELD);
        if let Some(token) = &token {
            params = params.continue_token(token);
        }
        let list = call(KUBE_TIMEOUT, api.list_metadata(&params)).await?;
        token = list
            .metadata
            .continue_
            .clone()
            .filter(|token| !token.is_empty());
        items.extend(
            list.items
                .into_iter()
                .filter_map(|item| serde_json::to_value(item).ok()),
        );
        if token.is_none() {
            return Ok((serde_json::json!({ "items": items }), false));
        }
        if page == MAX_PAGES {
            break;
        }
    }
    Ok((serde_json::json!({ "items": items }), true))
}

#[cfg(test)]
#[path = "tests/helm.rs"]
mod tests;
