//! Scale, restart and rollout follow-up of Deployments, StatefulSets, DaemonSets and ReplicaSets.
//! The writes go through `resource_apply::guarded` (one per resource, no library retries, fixed
//! outcome states); the identity of the workload is checked against the live object before each.
use super::*;
use kube::api::{Patch, PatchParams};
use kube::core::ApiResource;
use resource_apply::{ApplyOutcome, Detail, FIELD_MANAGER, Writes, classify, clean, guarded};
use resources::ResourceRef;
use std::sync::atomic::AtomicBool;

const MAX_REPLICAS: i64 = 10_000;
const UNSUPPORTED: &str = "Esta operação não está disponível para este tipo de recurso.";
const REPLICAS_RANGE: &str = "O número de réplicas precisa estar entre 0 e 10000.";
const RESTARTED_AT: &str = "kubectl.kubernetes.io/restartedAt";

fn scalable(kind: Kind) -> bool {
    matches!(
        kind,
        Kind::Deployments | Kind::Statefulsets | Kind::Replicasets
    )
}

fn restartable(kind: Kind) -> bool {
    matches!(
        kind,
        Kind::Deployments | Kind::Statefulsets | Kind::Daemonsets
    )
}

fn workload(reference: &ResourceRef, allowed: fn(Kind) -> bool) -> Result<Kind, String> {
    resource_detail::validate(reference)?
        .filter(|kind| allowed(*kind))
        .ok_or_else(|| UNSUPPORTED.to_string())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Hpa {
    name: String,
    min: Option<i64>,
    max: Option<i64>,
    current: Option<i64>,
    desired: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkloadPlan {
    kind: String,
    /// `spec.replicas` (absent for a DaemonSet).
    replicas: Option<i64>,
    paused: bool,
    scalable: bool,
    restartable: bool,
    /// The HPAs whose target is this workload; they decide the replicas on their own.
    hpas: Vec<Hpa>,
    /// The HPAs could not be listed (no permission, network): interference is unknown.
    hpas_error: Option<String>,
    hpas_partial: bool,
}

fn number(value: &Value, pointer: &str) -> Option<i64> {
    value.pointer(pointer).and_then(Value::as_i64)
}

/// The HPAs of the namespace that point at this very workload (apiVersion group, kind and name).
async fn find_hpas(
    client: Client,
    reference: &ResourceRef,
    kind: Kind,
) -> Result<(Vec<Hpa>, bool), Failure> {
    let Some(namespace) = reference.namespace.as_deref() else {
        return Ok((vec![], false));
    };
    let resource = ApiResource::from_gvk(&Kind::Horizontalpodautoscalers.gvk());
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
    let gvk = kind.gvk();
    let hpas = list
        .items
        .into_iter()
        .filter_map(|item| serde_json::to_value(item).ok())
        .filter(|item| {
            let target = item.pointer("/spec/scaleTargetRef");
            let group = target
                .and_then(|t| t.get("apiVersion"))
                .and_then(Value::as_str)
                .map(|api_version| api_version.split_once('/').map_or("", |(group, _)| group));
            target.and_then(|t| t.get("kind")).and_then(Value::as_str) == Some(gvk.kind.as_str())
                && target.and_then(|t| t.get("name")).and_then(Value::as_str)
                    == Some(reference.name.as_str())
                && group == Some(gvk.group.as_str())
        })
        .map(|item| Hpa {
            name: clean(
                item.pointer("/metadata/name")
                    .and_then(Value::as_str)
                    .unwrap_or(""),
            ),
            min: number(&item, "/spec/minReplicas"),
            max: number(&item, "/spec/maxReplicas"),
            current: number(&item, "/status/currentReplicas"),
            desired: number(&item, "/status/desiredReplicas"),
        })
        .collect();
    Ok((hpas, partial))
}

pub(crate) async fn plan(
    client: Client,
    reference: &ResourceRef,
    kind: Kind,
) -> Result<WorkloadPlan, Failure> {
    let (object, expected) =
        resource_detail::fetch_object(client.clone(), reference, Some(kind)).await?;
    resource_detail::verify(&object, reference, &expected)?;
    let (hpas, hpas_error, hpas_partial) = match find_hpas(client, reference, kind).await {
        Ok((hpas, partial)) => (hpas, None, partial),
        Err(failure) => (
            vec![],
            Some(if failure.denied || failure.message.contains("403") {
                "Sem permissão para listar HPAs: não é possível saber se um HPA controla as réplicas.".to_string()
            } else {
                "Não foi possível listar HPAs: não é possível saber se um HPA controla as réplicas."
                    .to_string()
            }),
            false,
        ),
    };
    Ok(WorkloadPlan {
        kind: expected.kind,
        replicas: kind
            .ne(&Kind::Daemonsets)
            .then(|| number(&object, "/spec/replicas").unwrap_or(1)),
        paused: object.pointer("/spec/paused") == Some(&Value::Bool(true)),
        scalable: scalable(kind),
        restartable: restartable(kind),
        hpas,
        hpas_error,
        hpas_partial,
    })
}

#[tauri::command]
pub(crate) async fn workload_plan(
    cache: State<'_, ClientCache>,
    reference: ResourceRef,
) -> Result<WorkloadPlan, String> {
    let kind = resource_detail::validate(&reference)?
        .filter(|kind| scalable(*kind) || restartable(*kind))
        .ok_or_else(|| UNSUPPORTED.to_string())?;
    let id = reference.connection_id.clone();
    within_context_deadline(
        CONTEXT_DEADLINE,
        &id,
        with_connection(cache.inner(), &id, |client| {
            let reference = &reference;
            async move { plan(client, reference, kind).await }
        }),
    )
    .await
    .map_err(|failure| failure.message)
}

// ---- Scale ----------------------------------------------------------------------------------

fn replaced() -> ApplyOutcome {
    ApplyOutcome::new(
        "replaced",
        "O recurso foi recriado ou a resposta não corresponde ao destino. Abra o recurso novamente pela listagem. Nada foi gravado.",
    )
}

/// The live object, verified to be the target; or the outcome that says why not.
async fn live(
    api: &Api<DynamicObject>,
    reference: &ResourceRef,
    expected: &resource_detail::Identity,
) -> Result<Result<Value, ApplyOutcome>, Failure> {
    let object = match call(KUBE_TIMEOUT, api.get(&reference.name)).await {
        Ok(object) => serde_json::to_value(object)
            .map_err(|_| Failure::message("Resposta de detalhe inválida."))?,
        Err(error) => return classify(error, false, false).map(Err),
    };
    Ok(
        match resource_detail::verify(&object, reference, expected) {
            Ok(()) => Ok(object),
            Err(_) => Err(replaced()),
        },
    )
}

pub(crate) async fn scale(
    cache: &ClientCache,
    writes: &Writes,
    reference: ResourceRef,
    replicas: i64,
    from: i64,
    confirm_hpa: bool,
) -> Result<ApplyOutcome, String> {
    let kind = workload(&reference, scalable)?;
    if !(0..=MAX_REPLICAS).contains(&replicas) {
        return Err(REPLICAS_RANGE.into());
    }
    if replicas == from {
        return Err(format!(
            "O recurso já está configurado com {replicas} réplica(s)."
        ));
    }
    guarded(cache, writes, &reference, false, |client, sent: Arc<AtomicBool>| {
        let reference = &reference;
        async move {
            let (api, expected) =
                resource_detail::target_api(client.clone(), reference, Some(kind)).await?;
            let object = match live(&api, reference, &expected).await? {
                Ok(object) => object,
                Err(outcome) => return Ok(outcome),
            };
            let current = number(&object, "/spec/replicas").unwrap_or(1);
            if current != from {
                return Ok(ApplyOutcome::new(
                    "stale",
                    format!(
                        "O número de réplicas mudou no cluster (agora {current}, você viu {from}). Recarregue e refaça a operação. Nada foi gravado."
                    ),
                ));
            }
            let (hpas, hpas_error) = match find_hpas(client, reference, kind).await {
                Ok((hpas, _)) => (hpas, None),
                Err(_) => (vec![], Some(())),
            };
            if (!hpas.is_empty() || hpas_error.is_some()) && !confirm_hpa {
                let mut outcome = ApplyOutcome::new(
                    "hpa",
                    if hpas_error.is_some() {
                        "Não foi possível verificar se um HPA controla as réplicas. Confirme para escalar mesmo assim. Nada foi gravado."
                    } else {
                        "Um HPA controla as réplicas deste recurso e pode desfazer a mudança. Confirme para escalar mesmo assim. Nada foi gravado."
                    },
                );
                outcome.details = hpas
                    .iter()
                    .map(|hpa| Detail {
                        field: Some(hpa.name.clone()),
                        message: format!("mín. {} · máx. {}", show(hpa.min), show(hpa.max)),
                    })
                    .collect();
                return Ok(outcome);
            }
            let version = object
                .pointer("/metadata/resourceVersion")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let patch = serde_json::json!({
                "metadata": {"resourceVersion": version},
                "spec": {"replicas": replicas},
            });
            let params = PatchParams::apply(FIELD_MANAGER);
            sent.store(true, Ordering::SeqCst);
            match call(
                KUBE_TIMEOUT,
                api.patch_scale(&reference.name, &params, &Patch::Merge(&patch)),
            )
            .await
            {
                Ok(scale) => {
                    let uid = scale.metadata.uid.as_deref();
                    if uid != Some(reference.uid.as_str()) {
                        return Ok(ApplyOutcome::new(
                            "unknown",
                            "A resposta do servidor não corresponde ao recurso alvo. Recarregue o recurso para conferir.",
                        ));
                    }
                    Ok(ApplyOutcome {
                        resource_version: scale.metadata.resource_version,
                        ..ApplyOutcome::new(
                            "applied",
                            format!(
                                "Escala pedida: de {current} para {replicas} réplica(s). O controlador ainda precisa atuar: acompanhe o rollout."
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

fn show(value: Option<i64>) -> String {
    value.map_or("—".to_string(), |value| value.to_string())
}

#[tauri::command]
pub(crate) async fn scale_workload(
    cache: State<'_, ClientCache>,
    writes: State<'_, Writes>,
    reference: ResourceRef,
    replicas: i64,
    from: i64,
    confirm_hpa: bool,
) -> Result<ApplyOutcome, String> {
    scale(
        cache.inner(),
        writes.inner(),
        reference,
        replicas,
        from,
        confirm_hpa,
    )
    .await
}

// ---- Restart ----------------------------------------------------------------------------------

/// `1970-01-01T00:00:00Z` form of a Unix time (UTC), without a date library.
pub(crate) fn rfc3339(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rest = secs % 86_400;
    // Civil date from days since the epoch (Howard Hinnant's algorithm).
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_part = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_part + 2) / 5 + 1;
    let month = if month_part < 10 {
        month_part + 3
    } else {
        month_part - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

pub(crate) async fn restart(
    cache: &ClientCache,
    writes: &Writes,
    reference: ResourceRef,
    now: u64,
) -> Result<ApplyOutcome, String> {
    let kind = workload(&reference, restartable)?;
    guarded(cache, writes, &reference, false, |client, sent: Arc<AtomicBool>| {
        let reference = &reference;
        async move {
            let (api, expected) = resource_detail::target_api(client, reference, Some(kind)).await?;
            let object = match live(&api, reference, &expected).await? {
                Ok(object) => object,
                Err(outcome) => return Ok(outcome),
            };
            if object.pointer("/spec/paused") == Some(&Value::Bool(true)) {
                return Ok(ApplyOutcome::new(
                    "failed",
                    "O Deployment está pausado: reiniciar não teria efeito até ele ser retomado. Nada foi gravado.",
                ));
            }
            let version = object
                .pointer("/metadata/resourceVersion")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let patch = serde_json::json!({
                "metadata": {"resourceVersion": version},
                "spec": {"template": {"metadata": {"annotations": {RESTARTED_AT: rfc3339(now)}}}},
            });
            let params = PatchParams::apply(FIELD_MANAGER);
            sent.store(true, Ordering::SeqCst);
            match call(
                KUBE_TIMEOUT,
                api.patch(&reference.name, &params, &Patch::Merge(&patch)),
            )
            .await
            {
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
                            "Reinício pedido: o controlador criará novos Pods. Acompanhe o rollout.",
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
pub(crate) async fn restart_workload(
    cache: State<'_, ClientCache>,
    writes: State<'_, Writes>,
    reference: ResourceRef,
) -> Result<ApplyOutcome, String> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs());
    restart(cache.inner(), writes.inner(), reference, now).await
}

// ---- Rollout status ---------------------------------------------------------------------------

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RolloutCondition {
    r#type: String,
    status: String,
    reason: Option<String>,
    message: Option<String>,
}

/// `state` is `complete`, `progressing`, `failed`, `paused` or `unknown`.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RolloutStatus {
    /// `rollout` (a workload) or `job` (a Job: succeeded, active and failed instead of updated,
    /// ready and available).
    subject: &'static str,
    state: &'static str,
    summary: String,
    desired: Option<i64>,
    updated: Option<i64>,
    ready: Option<i64>,
    available: Option<i64>,
    conditions: Vec<RolloutCondition>,
}

fn condition(item: &Value) -> Option<RolloutCondition> {
    let text = |key: &str| item.get(key).and_then(Value::as_str).map(clean);
    Some(RolloutCondition {
        r#type: text("type")?,
        status: text("status")?,
        reason: text("reason"),
        message: text("message"),
    })
}

/// What `kubectl rollout status` decides, from the object alone.
pub(crate) fn rollout(kind: Kind, object: &Value) -> RolloutStatus {
    let n = |pointer: &str| number(object, pointer).unwrap_or(0);
    let conditions: Vec<RolloutCondition> = object
        .pointer("/status/conditions")
        .and_then(Value::as_array)
        .map(|items| items.iter().take(20).filter_map(condition).collect())
        .unwrap_or_default();
    let desired = match kind {
        Kind::Jobs => number(object, "/spec/completions").unwrap_or(1),
        Kind::Daemonsets => n("/status/desiredNumberScheduled"),
        _ => number(object, "/spec/replicas").unwrap_or(1),
    };
    let (updated, ready, available) = match kind {
        // Succeeded, active and failed.
        Kind::Jobs => (
            n("/status/succeeded"),
            n("/status/active"),
            n("/status/failed"),
        ),
        Kind::Daemonsets => (
            n("/status/updatedNumberScheduled"),
            n("/status/numberReady"),
            n("/status/numberAvailable"),
        ),
        Kind::Replicasets => (
            n("/status/replicas"),
            n("/status/readyReplicas"),
            n("/status/availableReplicas"),
        ),
        _ => (
            n("/status/updatedReplicas"),
            n("/status/readyReplicas"),
            n("/status/availableReplicas"),
        ),
    };
    let subject = if kind == Kind::Jobs { "job" } else { "rollout" };
    let make = |state: &'static str, summary: String| RolloutStatus {
        subject,
        state,
        summary,
        desired: Some(desired),
        updated: Some(updated),
        ready: Some(ready),
        available: Some(available),
        conditions: vec![],
    };
    let mut status = (|| {
        if kind == Kind::Jobs {
            let has = |name: &str| {
                conditions
                    .iter()
                    .find(|c| c.r#type == name && c.status == "True")
            };
            if let Some(failed) = has("Failed") {
                return make(
                    "failed",
                    format!(
                        "Falhou: {}",
                        failed
                            .message
                            .as_deref()
                            .or(failed.reason.as_deref())
                            .unwrap_or("o Job não terminou"),
                    ),
                );
            }
            if has("Complete").is_some() || updated >= desired {
                return make(
                    "complete",
                    format!("Concluído: {updated} de {desired} execução(ões) com sucesso."),
                );
            }
            if object.pointer("/spec/suspend") == Some(&Value::Bool(true)) {
                return make("paused", "O Job está suspenso.".into());
            }
            return make(
                "progressing",
                format!(
                    "{updated} de {desired} concluída(s), {ready} ativa(s), {available} falha(s)."
                ),
            );
        }
        if object.pointer("/spec/paused") == Some(&Value::Bool(true)) {
            return make("paused", "O rollout está pausado.".into());
        }
        let failed = conditions.iter().find(|c| {
            (c.r#type == "Progressing" && c.reason.as_deref() == Some("ProgressDeadlineExceeded"))
                || (c.r#type == "ReplicaFailure" && c.status == "True")
        });
        if let Some(failed) = failed {
            return make(
                "failed",
                format!(
                    "Falha: {}",
                    failed
                        .message
                        .as_deref()
                        .or(failed.reason.as_deref())
                        .unwrap_or(&failed.r#type)
                ),
            );
        }
        let generation = number(object, "/metadata/generation");
        let observed = number(object, "/status/observedGeneration");
        if kind != Kind::Replicasets && generation.is_some_and(|g| observed.unwrap_or(0) < g) {
            return make(
                "progressing",
                "Aguardando o controlador observar a mudança.".into(),
            );
        }
        match kind {
            Kind::Deployments => {
                let total = n("/status/replicas");
                if updated < desired {
                    make(
                        "progressing",
                        format!("{updated} de {desired} réplicas atualizadas."),
                    )
                } else if total > updated {
                    make(
                        "progressing",
                        format!(
                            "{} réplica(s) antiga(s) aguardando encerramento.",
                            total - updated
                        ),
                    )
                } else if available < updated {
                    make(
                        "progressing",
                        format!("{available} de {updated} réplicas disponíveis."),
                    )
                } else {
                    make("complete", "Rollout concluído.".into())
                }
            }
            Kind::Statefulsets => {
                if object
                    .pointer("/spec/updateStrategy/type")
                    .and_then(Value::as_str)
                    == Some("OnDelete")
                {
                    make(
                        "unknown",
                        "A estratégia OnDelete só atualiza ao excluir Pods: não há rollout a acompanhar.".into(),
                    )
                } else if ready < desired {
                    make(
                        "progressing",
                        format!("{ready} de {desired} réplicas prontas."),
                    )
                } else if object.pointer("/status/updateRevision")
                    != object.pointer("/status/currentRevision")
                {
                    make(
                        "progressing",
                        "Atualizando as réplicas para a nova revisão.".into(),
                    )
                } else {
                    make("complete", "Rollout concluído.".into())
                }
            }
            Kind::Daemonsets => {
                if updated < desired {
                    make(
                        "progressing",
                        format!("{updated} de {desired} nós atualizados."),
                    )
                } else if available < desired {
                    make(
                        "progressing",
                        format!("{available} de {desired} disponíveis."),
                    )
                } else {
                    make("complete", "Rollout concluído.".into())
                }
            }
            _ => {
                if ready < desired || updated != desired {
                    make(
                        "progressing",
                        format!("{ready} de {desired} réplicas prontas."),
                    )
                } else {
                    make("complete", "Concluído.".into())
                }
            }
        }
    })();
    status.conditions = conditions;
    status
}

#[tauri::command]
pub(crate) async fn rollout_status(
    cache: State<'_, ClientCache>,
    reference: ResourceRef,
) -> Result<RolloutStatus, String> {
    let kind = workload(&reference, |kind| {
        scalable(kind) || restartable(kind) || kind == Kind::Jobs
    })?;
    let id = reference.connection_id.clone();
    within_context_deadline(
        CONTEXT_DEADLINE,
        &id,
        with_connection(cache.inner(), &id, |client| {
            let reference = &reference;
            async move {
                let (object, expected) =
                    resource_detail::fetch_object(client, reference, Some(kind)).await?;
                resource_detail::verify(&object, reference, &expected)?;
                Ok(rollout(kind, &object))
            }
        }),
    )
    .await
    .map_err(|failure| failure.message)
}

#[cfg(test)]
#[path = "tests/workload_ops.rs"]
mod tests;
