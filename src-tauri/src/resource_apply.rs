//! Server-side apply of an edited object, with a dry-run first. A conflict with another manager is
//! shown and never forced silently; only the fields this app itself wrote before are taken over
//! without asking. When an apply would keep a field that was deleted, the same edit is written as a
//! merge patch, under the same rule. This is the first place the app writes to a cluster: every write goes through here
//! (and, later, the sibling operations), after the review of the edit and a check of the live
//! object's identity and version, and its outcome is always one of a fixed set of states, so that a
//! failure is never shown as a success and an unknown result is never shown as either.
use super::*;
use kube::api::{DynamicObject, Patch, PatchParams, ValidationDirective};
use resource_edit::Prepared;
use resources::ResourceRef;
use std::collections::HashSet;
use std::sync::atomic::AtomicBool;

/// The manager recorded for every field this app writes (`kubectl get --show-managed-fields`).
pub(crate) const FIELD_MANAGER: &str = "dimkube";
const NOT_READY: &str =
    "Revise o YAML antes: há erros ou não há alterações que sejam enviadas ao cluster.";
const FORCE_ONLY_APPLY: &str =
    "A tomada de propriedade só vale para a aplicação, não para o dry-run.";
const BUSY: &str = "Já há uma escrita em andamento neste recurso. Aguarde o resultado.";
const MESSAGE_LIMIT: usize = 300;
pub(crate) const DETAIL_LIMIT: usize = 20;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Detail {
    pub(crate) field: Option<String>,
    pub(crate) message: String,
}

/// What happened. `state` is one of: `valid` (the dry-run was accepted), `applied`, `conflict`
/// (another manager owns a field that was changed), `exists` (a creation found the name taken;
/// nothing was overwritten), `stale` (the object changed since it was opened), `replaced` (it is
/// another object now), `invalid` (the server refused the content), `denied`, `gone`, `failed`
/// (refused; nothing was written) and `unknown` (the request may or may not have been applied).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ApplyOutcome {
    pub(crate) state: &'static str,
    pub(crate) message: String,
    pub(crate) details: Vec<Detail>,
    pub(crate) resource_version: Option<String>,
    /// The object an operation created (a Job from a CronJob), to be followed.
    pub(crate) created: Option<Created>,
    /// What a creation was checked or made for, as the server resolved it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) target: Option<resource_create::CreateTarget>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Created {
    pub(crate) name: String,
    pub(crate) uid: String,
}

#[cfg(test)]
impl ApplyOutcome {
    pub(crate) fn state(&self) -> &'static str {
        self.state
    }
    pub(crate) fn message(&self) -> &str {
        &self.message
    }
    pub(crate) fn resource_version(&self) -> Option<&str> {
        self.resource_version.as_deref()
    }
}

impl ApplyOutcome {
    pub(crate) fn new(state: &'static str, message: impl Into<String>) -> Self {
        Self {
            state,
            message: message.into(),
            details: vec![],
            resource_version: None,
            created: None,
            target: None,
        }
    }
}

/// The resources with a write in flight, so that a second click or window does not race the
/// first one.
#[derive(Default, Clone)]
pub(crate) struct Writes(Arc<Mutex<HashSet<String>>>);

pub(crate) struct WriteGuard<'a> {
    writes: &'a Writes,
    key: String,
}

impl Writes {
    pub(crate) fn begin(&self, connection: &str, uid: &str) -> Option<WriteGuard<'_>> {
        let key = format!("{connection}|{uid}");
        let mut busy = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        busy.insert(key.clone())
            .then(|| WriteGuard { writes: self, key })
    }
}

impl Drop for WriteGuard<'_> {
    fn drop(&mut self) {
        self.writes
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.key);
    }
}

/// Text from the server, bounded and free of control characters.
pub(crate) fn clean(text: &str) -> String {
    let text: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(MESSAGE_LIMIT)
        .collect();
    text.trim().to_string()
}

/// What is sent: the edited object without the fields the cluster owns. The UID and the resource
/// version stay, as preconditions.
pub(crate) fn apply_body(edited: &Value) -> Value {
    let mut body = edited.clone();
    if let Some(root) = body.as_object_mut() {
        root.remove("status");
        if let Some(metadata) = root.get_mut("metadata").and_then(Value::as_object_mut) {
            for key in [
                "managedFields",
                "creationTimestamp",
                "generation",
                "selfLink",
                "deletionTimestamp",
                "deletionGracePeriodSeconds",
            ] {
                metadata.remove(key);
            }
        }
    }
    body
}

fn causes(status: &kube::core::Status, secret: bool) -> Vec<Detail> {
    status
        .details
        .iter()
        .flat_map(|details| details.causes.iter())
        .take(DETAIL_LIMIT)
        .map(|cause| Detail {
            field: Some(clean(&cause.field)).filter(|field| !field.is_empty()),
            // A Secret's validation text can quote what was sent: only the field is kept.
            message: if secret {
                String::new()
            } else {
                clean(&cause.message)
            },
        })
        .collect()
}

fn lines(message: &str) -> Vec<Detail> {
    message
        .lines()
        .skip(1)
        .map(|line| line.trim().trim_start_matches('-').trim())
        .filter(|line| !line.is_empty())
        .take(DETAIL_LIMIT)
        .map(|line| Detail {
            field: Some(clean(line)),
            message: String::new(),
        })
        .collect()
}

const CONFLICT: &str = "Outro gerenciador controla campos que você alterou. Nada foi gravado.";
const REPLACED: &str = "O recurso foi recriado ou a resposta não corresponde ao destino. Abra o recurso novamente pela listagem. Nada foi gravado.";

pub(crate) const UNKNOWN: &str = "O resultado é desconhecido: a conexão falhou ou o tempo acabou durante o envio. Recarregue o recurso para conferir o que foi gravado.";

/// Whether the server names this app as the manager of a conflict. It writes the name in quotes,
/// followed by nothing, by `using <apiVersion>` (a creation, a scale or a patch) or by
/// `with subresource`.
fn names_this_app(message: &str) -> bool {
    message
        .strip_prefix("conflict with \"")
        .and_then(|rest| rest.strip_prefix(FIELD_MANAGER))
        .and_then(|rest| rest.strip_prefix('"'))
        .is_some_and(|rest| {
            rest.is_empty() || rest.starts_with(" using ") || rest.starts_with(" with subresource ")
        })
}

/// A field conflict in which every cause is this app's own earlier write. The server treats those
/// writes as another manager's, but nobody else's change is at stake. One cause of anyone else, or
/// an answer without causes, is not enough.
fn only_own_conflict(error: &CallError) -> bool {
    let CallError::Kube(kube::Error::Api(status)) = error else {
        return false;
    };
    status.code == 409
        && status.details.as_ref().is_some_and(|details| {
            !details.causes.is_empty()
                && details.causes.iter().all(|cause| {
                    cause.reason == "FieldManagerConflict" && names_this_app(&cause.message)
                })
        })
}

/// Turns a failed request into a state. Only a 401 is an `Err`: nothing was written, and the
/// connection layer renews the credentials and tries once more.
pub(crate) fn classify(
    error: CallError,
    writing: bool,
    secret: bool,
) -> Result<ApplyOutcome, Failure> {
    let nothing = if writing { " Nada foi gravado." } else { "" };
    match error {
        CallError::Timeout if writing => Ok(ApplyOutcome::new("unknown", UNKNOWN)),
        CallError::Timeout => Ok(ApplyOutcome::new(
            "failed",
            format!("Tempo limite de {} s excedido.", KUBE_TIMEOUT.as_secs()),
        )),
        CallError::Kube(kube::Error::Api(status)) => match status.code {
            401 => Err(Failure::unauthorized(describe_client_error(
                &kube::Error::Api(status),
            ))),
            403 => Ok(ApplyOutcome::new(
                "denied",
                format!("Sem permissão para alterar este recurso (HTTP 403).{nothing}"),
            )),
            404 => Ok(ApplyOutcome::new(
                "gone",
                format!("O recurso não existe mais no cluster.{nothing}"),
            )),
            409 => {
                let conflict = status.message.starts_with("Apply failed")
                    || status.details.as_ref().is_some_and(|details| {
                        details
                            .causes
                            .iter()
                            .any(|cause| cause.reason == "FieldManagerConflict")
                    });
                if conflict {
                    let mut details = causes(&status, false);
                    if details.is_empty() {
                        details = lines(&status.message);
                    }
                    Ok(ApplyOutcome {
                        details,
                        ..ApplyOutcome::new("conflict", CONFLICT)
                    })
                } else {
                    Ok(ApplyOutcome::new(
                        "stale",
                        "O recurso mudou no cluster depois de aberto. Recarregue e refaça a edição. Nada foi gravado.",
                    ))
                }
            }
            400 | 422 => Ok(ApplyOutcome {
                details: causes(&status, secret),
                ..ApplyOutcome::new(
                    "invalid",
                    "O servidor recusou o conteúdo enviado. Nada foi gravado.",
                )
            }),
            code if code >= 500 && writing => Ok(ApplyOutcome::new("unknown", UNKNOWN)),
            code => Ok(ApplyOutcome::new(
                "failed",
                format!("O cluster retornou um erro (HTTP {code}).{nothing}"),
            )),
        },
        // Before the request left (credentials, configuration, TLS handshake): nothing was sent.
        CallError::Kube(
            error @ (kube::Error::InferConfig(_)
            | kube::Error::Auth(_)
            | kube::Error::RustlsTls(_)
            | kube::Error::Discovery(_)),
        ) => Ok(ApplyOutcome::new(
            "failed",
            format!("{}{nothing}", describe_client_error(&error)),
        )),
        // The connection failed somewhere on the way: the server may have applied it.
        CallError::Kube(_) if writing => Ok(ApplyOutcome::new("unknown", UNKNOWN)),
        CallError::Kube(error) => Ok(ApplyOutcome::new("failed", describe_client_error(&error))),
    }
}

/// How the body reaches the object: server-side apply (the whole edited object), or a partial
/// patch of fields (JSON merge patch, or strategic merge patch, which the server merges by key).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Strategy {
    Apply,
    Merge,
    Strategic,
}

impl Strategy {
    fn noun(self) -> &'static str {
        match self {
            Strategy::Apply => "o YAML",
            Strategy::Merge | Strategy::Strategic => "o patch",
        }
    }
}

pub(crate) struct Attempt<'a> {
    pub(crate) target: &'a ResourceRef,
    pub(crate) catalog: Option<Kind>,
    pub(crate) body: &'a Value,
    /// The loaded object, for an edit of the whole object: what was deleted is found against it.
    pub(crate) original: Option<&'a Value>,
    pub(crate) edited_version: Option<&'a str>,
    pub(crate) secret: bool,
    pub(crate) dry_run: bool,
    pub(crate) force: bool,
    pub(crate) strategy: Strategy,
    /// Set the moment before the request is sent: after that, a lost answer is unknown.
    pub(crate) sent: &'a AtomicBool,
}

pub(crate) async fn attempt(
    client: Client,
    request: &Attempt<'_>,
) -> Result<ApplyOutcome, Failure> {
    let target = request.target;
    let (api, expected) = resource_detail::target_api(client, target, request.catalog).await?;
    let live = match call(KUBE_TIMEOUT, api.get(&target.name)).await {
        Ok(object) => serde_json::to_value(object)
            .map_err(|_| Failure::message("Resposta de detalhe inválida."))?,
        Err(error) => return classify(error, false, request.secret),
    };
    if helm::is_release_object(&live) {
        return Ok(ApplyOutcome::new("failed", helm::BLOCKED));
    }
    if resource_detail::verify(&live, target, &expected).is_err() {
        return Ok(ApplyOutcome::new("replaced", REPLACED));
    }
    if live
        .pointer("/metadata/resourceVersion")
        .and_then(Value::as_str)
        != request.edited_version
    {
        return Ok(ApplyOutcome::new(
            "stale",
            "O recurso mudou no cluster depois de aberto. Recarregue e refaça a edição. Nada foi gravado.",
        ));
    }
    let apply = request.strategy == Strategy::Apply;
    let params = write_params(request.strategy, request.dry_run, request.force);
    let patch = match request.strategy {
        Strategy::Apply => Patch::Apply(request.body),
        Strategy::Merge => Patch::Merge(request.body),
        Strategy::Strategic => Patch::Strategic(request.body),
    };
    // The one retry over this app's own fields belongs to an apply that was not already forced.
    let take_own = apply && !request.force && request.edited_version.is_some();
    if let Some(original) = request
        .original
        .filter(|original| apply && resource_removal::may_remove(original, request.body))
    {
        // Ask the server what the apply would leave behind, without writing.
        let probe = write_params(Strategy::Apply, true, request.force);
        let answer = send(&api, &target.name, &probe, &patch, take_own).await;
        let kept = match &answer {
            Ok(object) => {
                let json = serde_json::to_value(object).unwrap_or(Value::Null);
                if resource_detail::verify(&json, target, &expected).is_err() {
                    return Ok(ApplyOutcome::new("replaced", REPLACED));
                }
                resource_removal::removals(original, request.body, Some(&json))
            }
            // The kept field can make the applied object invalid (the settings of one strategy
            // beside another strategy): without an object to compare with, every deletion counts.
            Err(CallError::Kube(kube::Error::Api(status))) if status.code == 422 => {
                resource_removal::removals(original, request.body, None)
            }
            Err(_) => vec![],
        };
        if kept.is_empty() {
            match answer {
                Err(error) => return classify(error, false, request.secret),
                Ok(object) if request.dry_run => return answered(Ok(object), request, &expected),
                Ok(_) => {}
            }
        } else {
            // A merge patch never conflicts: whose fields it removes is checked here.
            if !request.force {
                let held = resource_removal::held_by_others(&live, &kept);
                if !held.is_empty() {
                    return Ok(ApplyOutcome {
                        details: held,
                        ..ApplyOutcome::new("conflict", CONFLICT)
                    });
                }
            }
            let body = resource_removal::merge_patch(original, request.body);
            let params = write_params(Strategy::Merge, request.dry_run, false);
            request.sent.store(true, Ordering::SeqCst);
            let answer = send(&api, &target.name, &params, &Patch::Merge(&body), false).await;
            return answered(answer, request, &expected);
        }
    }
    request.sent.store(true, Ordering::SeqCst);
    let answer = send(&api, &target.name, &params, &patch, take_own).await;
    answered(answer, request, &expected)
}

fn write_params(strategy: Strategy, dry_run: bool, force: bool) -> PatchParams {
    let mut params = match strategy {
        Strategy::Apply => PatchParams::apply(FIELD_MANAGER),
        // `force` belongs to server-side apply only: a plain patch never takes fields over.
        Strategy::Merge | Strategy::Strategic => PatchParams {
            field_manager: Some(FIELD_MANAGER.to_string()),
            ..PatchParams::default()
        },
    }
    .validation(ValidationDirective::Strict);
    if dry_run {
        params = params.dry_run();
    }
    if force {
        params = params.force();
    }
    params
}

/// One patch. With `take_own`, it is sent once more taking over the fields when they are all this
/// app's own; the resource version in the body makes the server refuse it if anything changed in
/// between.
async fn send(
    api: &Api<DynamicObject>,
    name: &str,
    params: &PatchParams,
    patch: &Patch<&Value>,
    take_own: bool,
) -> Result<DynamicObject, CallError> {
    let answer = call(KUBE_TIMEOUT, api.patch(name, params, patch)).await;
    if take_own && answer.as_ref().is_err_and(only_own_conflict) {
        let own = params.clone().force();
        return call(KUBE_TIMEOUT, api.patch(name, &own, patch)).await;
    }
    answer
}

/// What the answer to the request meant to write (or to check the write) says.
fn answered(
    answer: Result<DynamicObject, CallError>,
    request: &Attempt<'_>,
    expected: &resource_detail::Identity,
) -> Result<ApplyOutcome, Failure> {
    match answer {
        Ok(object) => {
            let json = serde_json::to_value(object).unwrap_or(Value::Null);
            if resource_detail::verify(&json, request.target, expected).is_err() {
                return Ok(ApplyOutcome::new(
                    "unknown",
                    "A resposta do servidor não corresponde ao recurso alvo. Recarregue o recurso para conferir.",
                ));
            }
            Ok(if request.dry_run {
                ApplyOutcome::new(
                    "valid",
                    format!(
                        "O servidor aceitou {} (dry-run). Nada foi gravado.",
                        request.strategy.noun()
                    ),
                )
            } else {
                ApplyOutcome {
                    resource_version: json
                        .pointer("/metadata/resourceVersion")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    ..ApplyOutcome::new("applied", "Aplicado: o servidor gravou as alterações.")
                }
            })
        }
        Err(error) => classify(error, !request.dry_run, request.secret),
    }
}

pub(crate) struct ApplyRequest {
    pub(crate) reference: ResourceRef,
    pub(crate) original: String,
    pub(crate) edited: String,
    pub(crate) dry_run: bool,
    /// Take over the fields another manager owns: only after the conflict was shown and chosen.
    pub(crate) force: bool,
}

/// Runs one write: the connection must exist, only one write per resource at a time, with a client
/// that never repeats a request and a deadline. `op` receives the flag it must set the moment
/// before the request leaves: after that, an answer that is lost (the connection replaced, the
/// deadline passed) means the write may have been applied.
pub(crate) async fn guarded<F, Fut>(
    cache: &ClientCache,
    writes: &Writes,
    reference: &ResourceRef,
    dry_run: bool,
    op: F,
) -> Result<ApplyOutcome, String>
where
    F: Fn(Client, Arc<AtomicBool>) -> Fut,
    Fut: Future<Output = Result<ApplyOutcome, Failure>>,
{
    cache
        .connections
        .snapshot(&reference.connection_id)
        .map_err(|error| error.to_string())?;
    // A protected or read-only context refuses every write verb, a dry run included.
    cache
        .connections
        .ensure_writable(&reference.connection_id)?;
    let _guard = writes
        .begin(&reference.connection_id, &reference.uid)
        .ok_or_else(|| BUSY.to_string())?;
    let sent = Arc::new(AtomicBool::new(false));
    let work = with_write_connection(cache, &reference.connection_id, |client| {
        op(client, sent.clone())
    });
    let outcome = tokio::time::timeout(CONTEXT_DEADLINE, work).await;
    let lost = || {
        if !dry_run && sent.load(Ordering::SeqCst) {
            Ok(ApplyOutcome::new("unknown", UNKNOWN))
        } else {
            Err("Não foi possível concluir a operação.".to_string())
        }
    };
    match outcome {
        Ok(Ok(outcome)) => Ok(outcome),
        Ok(Err(failure)) => {
            if sent.load(Ordering::SeqCst) && !failure.unauthorized {
                lost()
            } else {
                Err(failure.message)
            }
        }
        Err(_) => lost(),
    }
}

/// The whole flow: review, then `guarded`: live identity and version, then the server-side apply.
pub(crate) async fn run(
    cache: &ClientCache,
    writes: &Writes,
    request: ApplyRequest,
) -> Result<ApplyOutcome, String> {
    let ApplyRequest {
        reference,
        original,
        edited,
        dry_run,
        force,
    } = request;
    if force && dry_run {
        return Err(FORCE_ONLY_APPLY.into());
    }
    let Prepared {
        review,
        original,
        edited,
        kind,
        catalog,
    } = resource_edit::prepare(&reference, &original, &edited)?;
    let edited = match edited {
        Some(edited) if review.valid && review.changed => edited,
        _ => return Err(NOT_READY.into()),
    };
    let body = apply_body(&edited);
    let loaded = apply_body(&original);
    let edited_version = edited
        .pointer("/metadata/resourceVersion")
        .and_then(Value::as_str);
    let secret = review.sensitive || kind == "Secret";
    guarded(cache, writes, &reference, dry_run, |client, sent| {
        let (reference, body, loaded) = (&reference, &body, &loaded);
        async move {
            let request = Attempt {
                target: reference,
                catalog,
                body,
                original: Some(loaded),
                edited_version,
                secret,
                dry_run,
                force,
                strategy: Strategy::Apply,
                sent: &sent,
            };
            attempt(client, &request).await
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn apply_edit(
    cache: State<'_, ClientCache>,
    writes: State<'_, Writes>,
    reference: ResourceRef,
    original: String,
    edited: String,
    dry_run: bool,
    force_conflicts: bool,
) -> Result<ApplyOutcome, String> {
    run(
        cache.inner(),
        writes.inner(),
        ApplyRequest {
            reference,
            original,
            edited,
            dry_run,
            force: force_conflicts,
        },
    )
    .await
}

#[cfg(test)]
#[path = "tests/resource_apply.rs"]
mod tests;
