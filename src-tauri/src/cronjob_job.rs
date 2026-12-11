//! A Job created from a CronJob on demand (what `kubectl create job --from=cronjob/x` does): the
//! CronJob's `jobTemplate`, owned by the CronJob, marked as manual. It does not touch the schedule,
//! and it works for a suspended CronJob too. The created Job is returned (name and UID) so that
//! its result can be followed.
use super::*;
use kube::api::PostParams;
use kube::core::ApiResource;
use resource_apply::{ApplyOutcome, Created, FIELD_MANAGER, Writes, classify, guarded};
use resources::ResourceRef;
use std::sync::atomic::AtomicBool;

const INSTANTIATE: &str = "cronjob.kubernetes.io/instantiate";
const NOT_A_CRONJOB: &str = "Esta operação só está disponível para CronJobs.";
/// A Job name is at most 63 characters: the CronJob's name is cut to leave room for the suffix.
const NAME_ROOM: usize = 50;

/// `<cronjob>-manual-<5 characters>`: DNS-1123 safe and at most 63 characters.
pub(crate) fn job_name(cronjob: &str, seed: u128) -> String {
    const ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    let prefix: String = cronjob.chars().take(NAME_ROOM).collect();
    let prefix = prefix.trim_end_matches(['-', '.']);
    // Spread the seed (a clock reading) over the five characters.
    let mut mixed = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15_F39C_C060_5CED_C835) >> 17;
    let suffix: String = (0..5)
        .map(|_| {
            let c = ALPHABET[(mixed % ALPHABET.len() as u128) as usize] as char;
            mixed /= ALPHABET.len() as u128;
            c
        })
        .collect();
    format!("{prefix}-manual-{suffix}")
}

/// The Job a CronJob's template describes, owned by the CronJob and marked as manual.
pub(crate) fn job_from(cronjob: &Value, reference: &ResourceRef, name: &str) -> Option<Value> {
    let template = cronjob.pointer("/spec/jobTemplate")?;
    let spec = template
        .get("spec")
        .filter(|spec| spec.is_object())?
        .clone();
    let mut annotations = template
        .pointer("/metadata/annotations")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    annotations.insert(INSTANTIATE.into(), json_str("manual"));
    let mut metadata = serde_json::json!({
        "name": name,
        "namespace": reference.namespace,
        "annotations": annotations,
        "ownerReferences": [{
            "apiVersion": "batch/v1",
            "kind": "CronJob",
            "name": reference.name,
            "uid": reference.uid,
            "controller": true,
            "blockOwnerDeletion": true,
        }],
    });
    if let Some(labels) = template
        .pointer("/metadata/labels")
        .filter(|l| l.is_object())
    {
        metadata["labels"] = labels.clone();
    }
    Some(serde_json::json!({
        "apiVersion": "batch/v1",
        "kind": "Job",
        "metadata": metadata,
        "spec": spec,
    }))
}

fn json_str(text: &str) -> Value {
    Value::String(text.to_string())
}

fn refuse(message: &str) -> ApplyOutcome {
    ApplyOutcome::new("failed", format!("{message} Nada foi gravado."))
}

pub(crate) async fn create(
    cache: &ClientCache,
    writes: &Writes,
    reference: ResourceRef,
    seed: u128,
) -> Result<ApplyOutcome, String> {
    if resource_detail::validate(&reference)? != Some(Kind::Cronjobs) {
        return Err(NOT_A_CRONJOB.into());
    }
    guarded(cache, writes, &reference, false, |client, sent: Arc<AtomicBool>| {
        let reference = &reference;
        async move {
            let (cronjobs, expected) = resource_detail::target_api(
                client.clone(),
                reference,
                Some(Kind::Cronjobs),
            )
            .await?;
            let live = match call(KUBE_TIMEOUT, cronjobs.get(&reference.name)).await {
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
            let name = job_name(&reference.name, seed);
            let Some(job) = job_from(&live, reference, &name) else {
                return Ok(refuse("O CronJob não tem um jobTemplate com spec."));
            };
            let object: DynamicObject = serde_json::from_value(job)
                .map_err(|_| Failure::message("Não foi possível montar o Job."))?;
            let namespace = reference
                .namespace
                .as_deref()
                .ok_or_else(|| Failure::message(resource_detail::INVALID))?;
            let resource = ApiResource::from_gvk(&Kind::Jobs.gvk());
            let jobs: Api<DynamicObject> = Api::namespaced_with(client, namespace, &resource);
            let params = PostParams {
                field_manager: Some(FIELD_MANAGER.to_string()),
                ..PostParams::default()
            };
            sent.store(true, Ordering::SeqCst);
            match call(KUBE_TIMEOUT, jobs.create(&params, &object)).await {
                Ok(created) => {
                    let json = serde_json::to_value(created).unwrap_or(Value::Null);
                    let uid = json
                        .pointer("/metadata/uid")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    let owned = json
                        .pointer("/metadata/ownerReferences")
                        .and_then(Value::as_array)
                        .is_some_and(|owners| {
                            owners.iter().any(|owner| {
                                owner.get("uid").and_then(Value::as_str)
                                    == Some(reference.uid.as_str())
                            })
                        });
                    if json.pointer("/metadata/name").and_then(Value::as_str) != Some(name.as_str())
                        || uid.is_empty()
                        || !owned
                    {
                        return Ok(ApplyOutcome::new(
                            "unknown",
                            "A resposta do servidor não corresponde ao Job pedido. Confira a lista de Jobs do namespace.",
                        ));
                    }
                    Ok(ApplyOutcome {
                        created: Some(Created { name: name.clone(), uid }),
                        resource_version: json
                            .pointer("/metadata/resourceVersion")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        ..ApplyOutcome::new(
                            "applied",
                            format!("Job {name} criado a partir do CronJob. Acompanhe o resultado."),
                        )
                    })
                }
                // The generated name is taken: nothing was created, and a new try picks another.
                Err(CallError::Kube(kube::Error::Api(status))) if status.code == 409 => {
                    Ok(refuse("Já existe um Job com o nome gerado; tente novamente."))
                }
                Err(error) => classify(error, true, false),
            }
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn create_job_from_cronjob(
    cache: State<'_, ClientCache>,
    writes: State<'_, Writes>,
    reference: ResourceRef,
) -> Result<ApplyOutcome, String> {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_nanos());
    let seed = nanos ^ (u128::from(COUNTER.fetch_add(1, Ordering::SeqCst)) << 64);
    create(cache.inner(), writes.inner(), reference, seed).await
}

#[cfg(test)]
#[path = "tests/cronjob_job.rs"]
mod tests;
