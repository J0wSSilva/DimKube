//! Deleting one object, deliberately. The target is named in full (context, namespace, kind, name)
//! and its name is typed back; the live object must still be the one that was opened, and the
//! delete carries a UID precondition, so an object recreated under the same name is never deleted.
//! There is no force delete: the grace period is the object's own and the propagation is the
//! default background one. Finalizers and graceful termination keep an object around after an
//! accepted delete, and the outcome says so instead of saying "deleted".
use super::*;
use kube::api::{DeleteParams, Preconditions, PropagationPolicy};
use resource_apply::{ApplyOutcome, Detail, Writes, classify, clean, guarded};
use resources::ResourceRef;
use std::sync::atomic::AtomicBool;

const MISMATCH: &str = "A confirmação não confere com o nome do recurso.";

/// The delete of one object: identity checked against the live object, then the delete with a UID
/// precondition. Used for one object and, in turn, for each item of a batch.
pub(crate) async fn delete_target(
    client: Client,
    reference: &ResourceRef,
    kind: Option<Kind>,
    sent: &AtomicBool,
) -> Result<ApplyOutcome, Failure> {
    // The record of a Helm release is never deleted by hand, by its release row or as a
    // Secret: the live object is checked below, before anything is sent.
    if helm::is_release_reference(reference) {
        return Ok(ApplyOutcome::new("failed", helm::BLOCKED));
    }
    let (api, expected) = resource_detail::target_api(client, reference, kind).await?;
    let live = match call(KUBE_TIMEOUT, api.get(&reference.name)).await {
        Ok(object) => serde_json::to_value(object)
            .map_err(|_| Failure::message("Resposta de detalhe inválida."))?,
        Err(error) => return classify(error, false, false),
    };
    if helm::is_release_object(&live) {
        return Ok(ApplyOutcome::new("failed", helm::BLOCKED));
    }
    if resource_detail::verify(&live, reference, &expected).is_err() {
        return Ok(ApplyOutcome::new(
            "replaced",
            "O recurso foi recriado ou a resposta não corresponde ao destino. Abra o recurso novamente pela listagem. Nada foi excluído.",
        ));
    }
    let params = DeleteParams {
        // Never zero (force): the object's own grace period applies.
        grace_period_seconds: None,
        propagation_policy: Some(PropagationPolicy::Background),
        preconditions: Some(Preconditions {
            uid: Some(reference.uid.clone()),
            resource_version: None,
        }),
        ..DeleteParams::default()
    };
    sent.store(true, Ordering::SeqCst);
    match call(KUBE_TIMEOUT, api.delete(&reference.name, &params)).await {
        // The delete was accepted but the object is still there (finalizers or a graceful stop)
        // when the answer is the object; a status says it is gone.
        Ok(answer) => {
            let Some(object) = answer.left() else {
                return Ok(ApplyOutcome::new(
                    "deleted",
                    "Excluído: o servidor confirmou a remoção.",
                ));
            };
            let json = serde_json::to_value(object).unwrap_or(Value::Null);
            if json.pointer("/metadata/uid").and_then(Value::as_str) != Some(reference.uid.as_str())
            {
                return Ok(ApplyOutcome::new(
                    "unknown",
                    "A resposta do servidor não corresponde ao recurso alvo. Recarregue o recurso para conferir.",
                ));
            }
            let finalizers = json
                .pointer("/metadata/finalizers")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .take(20)
                        .map(|name| Detail {
                            field: Some(clean(name)),
                            message: String::new(),
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            Ok(ApplyOutcome {
                details: finalizers,
                ..ApplyOutcome::new(
                    "terminating",
                    "Exclusão aceita, mas o objeto ainda existe: finalizers ou encerramento gracioso em andamento. A exclusão só termina quando eles concluírem.",
                )
            })
        }
        // The UID precondition failed: another object lives under this name now.
        Err(CallError::Kube(kube::Error::Api(status))) if status.code == 409 => {
            Ok(ApplyOutcome::new(
                "replaced",
                "O recurso foi recriado depois de aberto (a precondição de UID falhou). Nada foi excluído.",
            ))
        }
        Err(error) => classify(error, true, false),
    }
}

/// Deletes the object `reference` names, after the name was typed back as `confirmation`.
pub(crate) async fn delete_one(
    cache: &ClientCache,
    writes: &Writes,
    reference: ResourceRef,
    confirmation: &str,
) -> Result<ApplyOutcome, String> {
    let kind = resource_detail::validate(&reference)?;
    if helm::is_release_reference(&reference) {
        return Err(helm::BLOCKED.into());
    }
    if confirmation != reference.name {
        return Err(MISMATCH.into());
    }
    guarded(
        cache,
        writes,
        &reference,
        false,
        |client, sent: Arc<AtomicBool>| {
            let reference = &reference;
            async move { delete_target(client, reference, kind, &sent).await }
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn delete_resource(
    cache: State<'_, ClientCache>,
    writes: State<'_, Writes>,
    reference: ResourceRef,
    confirmation: String,
) -> Result<ApplyOutcome, String> {
    delete_one(cache.inner(), writes.inner(), reference, &confirmation).await
}
