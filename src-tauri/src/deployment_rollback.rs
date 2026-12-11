//! Rollback of a Deployment to one of its recorded revisions (what `kubectl rollout undo` does):
//! the Pod template of the chosen ReplicaSet replaces the Deployment's. It restores that template
//! and nothing else: replicas, ConfigMaps, Secrets, data and changes made by other controllers are
//! not undone, and the screen says so.
use super::*;
use kube::api::PostParams;
use kube::core::ApiResource;
use resource_apply::{ApplyOutcome, FIELD_MANAGER, Writes, classify, clean, guarded};
use resources::ResourceRef;
use std::sync::atomic::AtomicBool;

const REVISION: &str = "deployment.kubernetes.io/revision";
const CHANGE_CAUSE: &str = "kubernetes.io/change-cause";
const HASH_LABEL: &str = "pod-template-hash";
const MAX_REVISIONS: usize = 50;
const NOT_A_DEPLOYMENT: &str = "O rollback só está disponível para Deployments.";

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Revision {
    revision: i64,
    replica_set: String,
    images: Vec<String>,
    change_cause: Option<String>,
    created: Option<String>,
    /// The revision the Deployment runs now.
    current: bool,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RolloutHistory {
    paused: bool,
    current_revision: Option<i64>,
    revisions: Vec<Revision>,
    /// The ReplicaSet list was cut at the page size: older revisions may be missing.
    partial: bool,
    /// `spec.revisionHistoryLimit`: how many old ReplicaSets the cluster keeps.
    history_limit: Option<i64>,
}

fn deployment(reference: &ResourceRef) -> Result<(), String> {
    match resource_detail::validate(reference)? {
        Some(Kind::Deployments) => Ok(()),
        _ => Err(NOT_A_DEPLOYMENT.into()),
    }
}

fn revision_of(object: &Value) -> Option<i64> {
    object
        .pointer("/metadata/annotations")
        .and_then(|annotations| annotations.get(REVISION))
        .and_then(Value::as_str)
        .and_then(|text| text.parse().ok())
}

/// The ReplicaSets whose controller is this Deployment (by UID, never by name or labels).
async fn owned_replica_sets(
    client: Client,
    reference: &ResourceRef,
) -> Result<(Vec<Value>, bool), Failure> {
    let namespace = reference
        .namespace
        .as_deref()
        .ok_or_else(|| Failure::message(resource_detail::INVALID))?;
    let resource = ApiResource::from_gvk(&Kind::Replicasets.gvk());
    let api: Api<DynamicObject> = Api::namespaced_with(client, namespace, &resource);
    let list = call(
        KUBE_TIMEOUT,
        api.list(&ListParams::default().limit(PAGE_SIZE)),
    )
    .await
    .map_err(CallError::into_failure)?;
    let partial = list
        .metadata
        .continue_
        .is_some_and(|token| !token.is_empty());
    let owned = list
        .items
        .into_iter()
        .filter_map(|item| serde_json::to_value(item).ok())
        .filter(|item| {
            item.pointer("/metadata/ownerReferences")
                .and_then(Value::as_array)
                .is_some_and(|owners| {
                    owners.iter().any(|owner| {
                        owner.get("uid").and_then(Value::as_str) == Some(reference.uid.as_str())
                            && owner.get("kind").and_then(Value::as_str) == Some("Deployment")
                            && owner.get("controller") == Some(&Value::Bool(true))
                    })
                })
        })
        .collect();
    Ok((owned, partial))
}

fn images(template: &Value) -> Vec<String> {
    ["initContainers", "containers"]
        .iter()
        .flat_map(|key| {
            template
                .pointer(&format!("/spec/{key}"))
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
        })
        .filter_map(|container| container.get("image").and_then(Value::as_str))
        .map(clean)
        .take(20)
        .collect()
}

/// The recorded revisions, newest first.
pub(crate) fn history(deployment: &Value, replica_sets: &[Value], partial: bool) -> RolloutHistory {
    let current_revision = revision_of(deployment);
    let mut revisions: Vec<Revision> = replica_sets
        .iter()
        .filter_map(|set| {
            let revision = revision_of(set)?;
            Some(Revision {
                revision,
                replica_set: clean(set.pointer("/metadata/name")?.as_str()?),
                images: images(set.pointer("/spec/template")?),
                change_cause: set
                    .pointer("/metadata/annotations")
                    .and_then(|annotations| annotations.get(CHANGE_CAUSE))
                    .and_then(Value::as_str)
                    .map(clean)
                    .filter(|cause| !cause.is_empty()),
                created: set
                    .pointer("/metadata/creationTimestamp")
                    .and_then(Value::as_str)
                    .map(clean),
                current: Some(revision) == current_revision,
            })
        })
        .collect();
    revisions.sort_by_key(|revision| std::cmp::Reverse(revision.revision));
    revisions.truncate(MAX_REVISIONS);
    RolloutHistory {
        paused: deployment.pointer("/spec/paused") == Some(&Value::Bool(true)),
        current_revision,
        revisions,
        partial,
        history_limit: deployment
            .pointer("/spec/revisionHistoryLimit")
            .and_then(Value::as_i64),
    }
}

/// The ReplicaSet's template as the Deployment would carry it: without the hash label the
/// ReplicaSet controller adds.
pub(crate) fn template_of(set: &Value) -> Option<Value> {
    let mut template = set.pointer("/spec/template")?.clone();
    if let Some(labels) = template
        .pointer_mut("/metadata/labels")
        .and_then(Value::as_object_mut)
    {
        labels.remove(HASH_LABEL);
    }
    Some(template)
}

#[tauri::command]
pub(crate) async fn rollout_history(
    cache: State<'_, ClientCache>,
    reference: ResourceRef,
) -> Result<RolloutHistory, String> {
    deployment(&reference)?;
    let id = reference.connection_id.clone();
    within_context_deadline(
        CONTEXT_DEADLINE,
        &id,
        with_connection(cache.inner(), &id, |client| {
            let reference = &reference;
            async move {
                let (object, expected) = resource_detail::fetch_object(
                    client.clone(),
                    reference,
                    Some(Kind::Deployments),
                )
                .await?;
                resource_detail::verify(&object, reference, &expected)?;
                let (sets, partial) = owned_replica_sets(client, reference).await?;
                Ok(history(&object, &sets, partial))
            }
        }),
    )
    .await
    .map_err(|failure| failure.message)
}

fn refuse(message: &str) -> ApplyOutcome {
    ApplyOutcome::new("failed", format!("{message} Nada foi gravado."))
}

pub(crate) async fn rollback(
    cache: &ClientCache,
    writes: &Writes,
    reference: ResourceRef,
    revision: i64,
) -> Result<ApplyOutcome, String> {
    deployment(&reference)?;
    guarded(cache, writes, &reference, false, |client, sent: Arc<AtomicBool>| {
        let reference = &reference;
        async move {
            let (api, expected) = resource_detail::target_api(
                client.clone(),
                reference,
                Some(Kind::Deployments),
            )
            .await?;
            let live = match call(KUBE_TIMEOUT, api.get(&reference.name)).await {
                Ok(object) => serde_json::to_value(object)
                    .map_err(|_| Failure::message("Resposta de detalhe inválida."))?,
                Err(error) => return classify(error, false, false),
            };
            if resource_detail::verify(&live, reference, &expected).is_err() {
                return Ok(ApplyOutcome::new(
                    "replaced",
                    "O recurso foi recriado ou a resposta não corresponde ao destino. Abra o recurso novamente pela listagem. Nada foi gravado.",
                ));
            }
            if live.pointer("/spec/paused") == Some(&Value::Bool(true)) {
                return Ok(refuse(
                    "O Deployment está pausado: retome-o antes de reverter.",
                ));
            }
            if revision_of(&live) == Some(revision) {
                return Ok(refuse("Esta já é a revisão em execução."));
            }
            let (sets, _) = owned_replica_sets(client, reference).await?;
            let Some(target) = sets.iter().find(|set| revision_of(set) == Some(revision)) else {
                return Ok(refuse(
                    "A revisão não existe mais (o cluster guarda só as mais recentes).",
                ));
            };
            let Some(template) = template_of(target) else {
                return Ok(refuse("A revisão não tem um template de Pod."));
            };
            let mut live_template = live.pointer("/spec/template").cloned().unwrap_or(Value::Null);
            if let Some(labels) = live_template
                .pointer_mut("/metadata/labels")
                .and_then(Value::as_object_mut)
            {
                labels.remove(HASH_LABEL);
            }
            if live_template == template {
                return Ok(refuse(
                    "Esta revisão tem o mesmo template do Deployment atual.",
                ));
            }
            let mut body = live;
            body["spec"]["template"] = template;
            body.as_object_mut().map(|root| root.remove("status"));
            if let Some(metadata) = body.get_mut("metadata").and_then(Value::as_object_mut) {
                metadata.remove("managedFields");
            }
            let object: DynamicObject = serde_json::from_value(body)
                .map_err(|_| Failure::message("Não foi possível montar o objeto de reversão."))?;
            let params = PostParams {
                field_manager: Some(FIELD_MANAGER.to_string()),
                ..PostParams::default()
            };
            sent.store(true, Ordering::SeqCst);
            match call(KUBE_TIMEOUT, api.replace(&reference.name, &params, &object)).await {
                Ok(object) => {
                    let json = serde_json::to_value(object).unwrap_or(Value::Null);
                    if resource_detail::verify(&json, reference, &expected).is_err() {
                        return Ok(ApplyOutcome::new(
                            "unknown",
                            "A resposta do servidor não corresponde ao recurso alvo. Recarregue o recurso para conferir.",
                        ));
                    }
                    Ok(ApplyOutcome {
                        resource_version: json
                            .pointer("/metadata/resourceVersion")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        ..ApplyOutcome::new(
                            "applied",
                            format!(
                                "Reversão pedida para a revisão {revision}: o template do Pod foi restaurado. Acompanhe o rollout; réplicas, ConfigMaps, Secrets e dados não foram desfeitos."
                            ),
                        )
                    })
                }
                Err(error) => classify(error, true, false),
            }
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn rollback_deployment(
    cache: State<'_, ClientCache>,
    writes: State<'_, Writes>,
    reference: ResourceRef,
    revision: i64,
) -> Result<ApplyOutcome, String> {
    rollback(cache.inner(), writes.inner(), reference, revision).await
}

#[cfg(test)]
#[path = "tests/deployment_rollback.rs"]
mod tests;
