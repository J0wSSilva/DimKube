//! Creating a new object from a YAML text. The review is pure (no network): it reads the type from
//! `apiVersion` and `kind`, the name from `metadata.name` and resolves the namespace from the YAML
//! and the namespace the user is looking at, so that the confirmation can name the complete
//! target. Sending is a `POST` (it can never replace an object: one that exists is refused), after
//! a dry-run the server accepted for this very text. The client of every write never repeats a
//! request, one write at a time per target, and the outcome is one of the fixed states of
//! `resource_apply`, `unknown` included. A Secret's values never appear in a review or an error.
use super::*;
use custom_resources::{CustomScope, CustomTarget};
use kube::api::PostParams;
use kube::core::{ApiResource, GroupVersionKind, Request};
use resource_apply::{
    ApplyOutcome, Created, FIELD_MANAGER, UNKNOWN, Writes, apply_body, classify, guarded,
};
use resource_edit::{
    Change, EditReview, MAX_CHANGES, MAX_ISSUES, check_types, failure, flatten, issue, masked,
    parse, render, server_managed,
};
use resources::ResourceRef;
use std::sync::atomic::AtomicBool;

const NOT_READY: &str = "Revise o YAML antes: há erros que impedem a criação.";
const UNKNOWN_CREATE: &str = "O resultado é desconhecido: a conexão falhou ou o tempo acabou durante o envio. O recurso pode ter sido criado: confira a lista do tipo no namespace antes de tentar de novo.";

/// Every type of the catalog; the others are custom resources, resolved by their CRD.
const CATALOG: [Kind; 43] = [
    Kind::Pods,
    Kind::Deployments,
    Kind::Statefulsets,
    Kind::Replicasets,
    Kind::Daemonsets,
    Kind::Jobs,
    Kind::Cronjobs,
    Kind::Nodes,
    Kind::Endpointslices,
    Kind::Ingresses,
    Kind::Networkpolicies,
    Kind::Configmaps,
    Kind::Serviceaccounts,
    Kind::Secrets,
    Kind::Persistentvolumeclaims,
    Kind::Persistentvolumes,
    Kind::Storageclasses,
    Kind::Horizontalpodautoscalers,
    Kind::Poddisruptionbudgets,
    Kind::Roles,
    Kind::Clusterroles,
    Kind::Rolebindings,
    Kind::Clusterrolebindings,
    Kind::Services,
    Kind::Namespaces,
    Kind::Events,
    Kind::Customresourcedefinitions,
    Kind::Ingressclasses,
    Kind::Priorityclasses,
    Kind::Runtimeclasses,
    Kind::Csidrivers,
    Kind::Csinodes,
    Kind::Volumeattachments,
    Kind::Volumeattributesclasses,
    Kind::Leases,
    Kind::Limitranges,
    Kind::Resourcequotas,
    Kind::Podtemplates,
    Kind::Certificatesigningrequests,
    Kind::Validatingwebhookconfigurations,
    Kind::Mutatingwebhookconfigurations,
    Kind::Validatingadmissionpolicies,
    Kind::Validatingadmissionpolicybindings,
];

/// What a creation names: the type, the name and the namespace it will be created in.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateTarget {
    pub(crate) api_version: String,
    pub(crate) kind: String,
    pub(crate) name: String,
    pub(crate) namespace: Option<String>,
    /// `namespaced`, `cluster`, or `unknown` (a custom resource: its CRD decides at send time).
    pub(crate) scope: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateReview {
    #[serde(flatten)]
    pub(crate) review: EditReview,
    pub(crate) target: Option<CreateTarget>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Resolution {
    Catalog(Kind),
    Custom,
}

pub(crate) struct Prepared {
    pub(crate) review: CreateReview,
    body: Option<Value>,
    resolution: Option<Resolution>,
    yaml_namespace: Option<String>,
}

fn split_api_version(api_version: &str) -> Option<(String, String)> {
    let (group, version) = api_version.split_once('/').unwrap_or(("", api_version));
    let group_ok = group.is_empty() || custom_resources::dns_subdomain(group);
    (group_ok && custom_resources::valid_version(version))
        .then(|| (group.to_string(), version.to_string()))
}

fn catalog_kind(group: &str, version: &str, kind: &str) -> Option<Kind> {
    CATALOG.into_iter().find(|candidate| {
        let gvk = candidate.gvk();
        gvk.group == group && gvk.version == version && gvk.kind == kind
    })
}

fn unreadable(error: resource_edit::Issue, sensitive: bool) -> Prepared {
    Prepared {
        review: CreateReview {
            review: EditReview {
                valid: false,
                changed: false,
                issues: vec![error],
                changes: vec![],
                changes_truncated: false,
                sensitive,
            },
            target: None,
        },
        body: None,
        resolution: None,
        yaml_namespace: None,
    }
}

fn text_field<'a>(object: &'a Value, pointer: &str) -> Option<&'a str> {
    object.pointer(pointer).and_then(Value::as_str)
}

/// Reads the text as the object to create. `context_namespace` is the namespace the user is
/// looking at (None for all namespaces); a malformed one is the caller's error, not an issue of
/// the text.
pub(crate) fn prepare(context_namespace: Option<&str>, text: &str) -> Result<Prepared, String> {
    if let Some(namespace) = context_namespace {
        validate_namespace(namespace)?;
    }
    // Before the text is read nobody knows whether it is a Secret: the parser's own words are kept
    // out of the answer whenever the text mentions one.
    let mentions_secret = text.contains("Secret");
    let edited = match parse(text, mentions_secret) {
        Ok(value) => value,
        Err(error) => return Ok(unreadable(error, mentions_secret)),
    };
    let mut issues = vec![];
    let api_version = text_field(&edited, "/apiVersion").filter(|text| !text.is_empty());
    let kind = text_field(&edited, "/kind").filter(|text| !text.is_empty());
    if api_version.is_none() {
        issues.push(failure(
            "api-version",
            "apiVersion é obrigatório e precisa ser texto.",
            Some("apiVersion".into()),
        ));
    }
    if kind.is_none() {
        issues.push(failure(
            "kind",
            "kind é obrigatório e precisa ser texto.",
            Some("kind".into()),
        ));
    }
    let kind_valid = kind.is_some_and(|kind| {
        kind.len() <= 63 && kind.bytes().all(|byte| byte.is_ascii_alphanumeric())
    });
    if kind.is_some() && !kind_valid {
        issues.push(failure(
            "kind",
            "kind inválido: use só letras e números.",
            Some("kind".into()),
        ));
    }
    let split = api_version.and_then(split_api_version);
    if api_version.is_some() && split.is_none() {
        issues.push(failure(
            "api-version",
            "apiVersion inválido: use grupo/versão ou só a versão.",
            Some("apiVersion".into()),
        ));
    }
    let resolution = match (&split, kind.filter(|_| kind_valid)) {
        (Some((group, version)), Some(kind)) => match catalog_kind(group, version, kind) {
            Some(found) => Some(Resolution::Catalog(found)),
            None if !group.is_empty() => Some(Resolution::Custom),
            None => {
                issues.push(failure(
                    "unsupported-kind",
                    "Este tipo não é suportado para criação aqui (tipos do catálogo e recursos customizados).",
                    Some("kind".into()),
                ));
                None
            }
        },
        _ => None,
    };
    let sensitive = kind == Some("Secret") && api_version == Some("v1");
    check_types(kind.unwrap_or(""), &edited, &mut issues);

    let name = match text_field(&edited, "/metadata/name") {
        Some(name) if !name.is_empty() => {
            let valid = resource_query::validate(&resources::ServerQuery {
                exact_name: name.to_string(),
                label_selector: String::new(),
            })
            .is_ok()
                && (resolution != Some(Resolution::Catalog(Kind::Namespaces))
                    || validate_namespace(name).is_ok());
            if !valid {
                issues.push(failure(
                    "name",
                    "metadata.name inválido para este tipo.",
                    Some("metadata.name".into()),
                ));
            }
            Some(name.to_string())
        }
        _ => {
            let generated = edited.pointer("/metadata/generateName").is_some();
            issues.push(failure(
                if generated { "generate-name" } else { "name" },
                if generated {
                    "generateName não é aceito: o alvo da confirmação precisa do nome completo (metadata.name)."
                } else {
                    "metadata.name é obrigatório."
                },
                Some("metadata.name".into()),
            ));
            None
        }
    };
    for (pointer, label) in [
        ("/metadata/uid", "metadata.uid"),
        ("/metadata/resourceVersion", "metadata.resourceVersion"),
    ] {
        if edited.pointer(pointer).is_some() {
            issues.push(failure(
                "create-field",
                format!("{label} não é aceito ao criar: o servidor o define."),
                Some(label.into()),
            ));
        }
    }

    let yaml_namespace = match edited.pointer("/metadata/namespace") {
        None | Some(Value::Null) => None,
        Some(Value::String(namespace)) if validate_namespace(namespace).is_ok() => {
            Some(namespace.clone())
        }
        Some(_) => {
            issues.push(failure(
                "namespace",
                "metadata.namespace inválido.",
                Some("metadata.namespace".into()),
            ));
            None
        }
    };
    let context = context_namespace.map(str::to_string);
    let mismatch = match (&yaml_namespace, &context) {
        (Some(yaml), Some(context)) if yaml != context => {
            issues.push(failure(
                "namespace-mismatch",
                format!(
                    "O YAML pede o namespace {yaml}, mas o namespace aberto é {context}. Ajuste o YAML ou troque o namespace."
                ),
                Some("metadata.namespace".into()),
            ));
            true
        }
        _ => false,
    };
    let chosen = yaml_namespace.clone().or_else(|| context.clone());
    let (namespace, scope) = match resolution {
        Some(Resolution::Catalog(found)) if found.cluster_scoped() => {
            if yaml_namespace.is_some() {
                issues.push(failure(
                    "namespace-cluster-scoped",
                    "Este tipo não pertence a um namespace: remova metadata.namespace.",
                    Some("metadata.namespace".into()),
                ));
            }
            (None, "cluster")
        }
        Some(Resolution::Catalog(_)) => {
            if chosen.is_none() && !mismatch {
                issues.push(failure(
                    "namespace-required",
                    "Escolha um namespace no menu ou informe metadata.namespace: este tipo pertence a um namespace.",
                    Some("metadata.namespace".into()),
                ));
            }
            (chosen, "namespaced")
        }
        Some(Resolution::Custom) => {
            issues.push(issue(
                "warning",
                "custom-scope",
                "É um recurso customizado: o CRD do cluster confirma o tipo, o escopo e o namespace na validação do servidor.",
                Some("kind".into()),
            ));
            (chosen, "unknown")
        }
        None => (None, "unknown"),
    };

    // What would be stored: the namespace the context supplies is shown as an added field.
    let mut shown = edited.clone();
    if let (Some(namespace), Some(metadata)) = (
        namespace.as_ref(),
        shown.get_mut("metadata").and_then(Value::as_object_mut),
    ) {
        metadata.insert("namespace".into(), Value::String(namespace.clone()));
    }
    let mut leaves = vec![];
    flatten(&shown, "", &mut leaves);
    leaves.sort_by(|a, b| a.0.cmp(&b.0));
    let truncated = leaves.len() > MAX_CHANGES;
    let changes: Vec<Change> = leaves
        .into_iter()
        .take(MAX_CHANGES)
        .map(|(path, value)| {
            let hide = sensitive && masked(&path);
            Change {
                op: "added",
                before: None,
                after: (!hide).then(|| render(&value)),
                masked: hide,
                ignored: server_managed(&path),
                path,
            }
        })
        .collect();
    let ignored = changes.iter().filter(|change| change.ignored).count();
    if ignored > 0 {
        issues.push(issue(
            "warning",
            "server-managed",
            format!(
                "{ignored} campo(s) que o cluster controla (status, managedFields e similares) não são enviados."
            ),
            None,
        ));
    }
    issues.truncate(MAX_ISSUES);
    let valid = !issues.iter().any(|issue| issue.severity == "error");
    let target = match (api_version, kind.filter(|_| kind_valid), name) {
        (Some(api_version), Some(kind), Some(name)) => Some(CreateTarget {
            api_version: api_version.to_string(),
            kind: kind.to_string(),
            name,
            namespace: namespace.clone(),
            scope,
        }),
        _ => None,
    };
    let body = valid.then(|| apply_body(&shown));
    Ok(Prepared {
        review: CreateReview {
            review: EditReview {
                valid,
                changed: valid,
                issues,
                changes,
                changes_truncated: truncated,
                sensitive,
            },
            target,
        },
        body,
        resolution,
        yaml_namespace,
    })
}

#[tauri::command]
pub(crate) async fn review_create(
    namespace: Option<String>,
    yaml: String,
) -> Result<CreateReview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        prepare(namespace.as_deref(), &yaml).map(|prepared| prepared.review)
    })
    .await
    .map_err(|_| "Não foi possível revisar o YAML.".to_string())?
}

/// `/api/v1/namespaces/<ns>/pods` or `/apis/<group>/<version>/<plural>`.
fn collection_path(resource: &ApiResource, namespace: Option<&str>) -> String {
    let base = if resource.group.is_empty() {
        format!("/api/{}", resource.version)
    } else {
        format!("/apis/{}/{}", resource.group, resource.version)
    };
    match namespace {
        Some(namespace) => format!("{base}/namespaces/{namespace}/{}", resource.plural),
        None => format!("{base}/{}", resource.plural),
    }
}

struct Post<'a> {
    connection_id: &'a str,
    target: &'a CreateTarget,
    resolution: Resolution,
    yaml_namespace: Option<&'a str>,
    body: &'a Value,
    secret: bool,
    dry_run: bool,
    sent: &'a AtomicBool,
}

/// The API a custom resource is created through and the namespace it goes to: the CRD and
/// discovery agree on the type and the scope, and a namespaced type needs a namespace.
async fn custom_api(
    client: &Client,
    request: &Post<'_>,
    group: &str,
    version: &str,
) -> Result<(ApiResource, Option<String>), Failure> {
    let target = request.target;
    let gvk = GroupVersionKind::gvk(group, version, &target.kind);
    let (found, _) = call(KUBE_TIMEOUT, kube::discovery::pinned_kind(client, &gvk))
        .await
        .map_err(|error| match error {
            CallError::Kube(kube::Error::Api(ref status)) if status.code == 404 => {
                Failure::message("O cluster não oferece este tipo (apiVersion e kind).")
            }
            error => error.into_failure(),
        })?;
    let (resolved, resource) = custom_resources::resolve_api(
        client,
        &CustomTarget {
            group: group.to_string(),
            plural: found.plural,
        },
        Some(version),
        request.connection_id,
    )
    .await?;
    if resolved.kind != target.kind {
        return Err(Failure::message(
            "O tipo declarado não corresponde ao CRD do cluster.",
        ));
    }
    match resolved.scope {
        CustomScope::Namespaced => match &target.namespace {
            Some(namespace) => Ok((resource, Some(namespace.clone()))),
            None => Err(Failure::message(
                "Este tipo pertence a um namespace: escolha um no menu ou informe metadata.namespace.",
            )),
        },
        CustomScope::Cluster if request.yaml_namespace.is_some() => Err(Failure::message(
            "Este tipo não pertence a um namespace: remova metadata.namespace.",
        )),
        CustomScope::Cluster => Ok((resource, None)),
    }
}

fn create_classify(error: CallError, writing: bool, secret: bool) -> Result<ApplyOutcome, Failure> {
    let nothing = if writing { " Nada foi gravado." } else { "" };
    if let CallError::Kube(kube::Error::Api(status)) = &error {
        match status.code {
            // POST never replaces: the server refuses a name that is taken.
            409 if status.reason == "AlreadyExists"
                || status.message.contains("already exists") =>
            {
                return Ok(ApplyOutcome::new(
                    "exists",
                    "Já existe um recurso com este tipo, nome e namespace. Nada foi sobrescrito.",
                ));
            }
            409 => {
                return Ok(ApplyOutcome::new(
                    "failed",
                    format!("O servidor recusou a criação por conflito (HTTP 409).{nothing}"),
                ));
            }
            403 => {
                return Ok(ApplyOutcome::new(
                    "denied",
                    format!("Sem permissão para criar este recurso (HTTP 403).{nothing}"),
                ));
            }
            404 => {
                return Ok(ApplyOutcome::new(
                    "failed",
                    format!(
                        "O namespace ou o tipo não foi encontrado no cluster (HTTP 404).{nothing}"
                    ),
                ));
            }
            _ => {}
        }
    }
    classify(error, writing, secret)
}

async fn send(client: Client, request: &Post<'_>) -> Result<ApplyOutcome, Failure> {
    let target = request.target;
    let (group, version) = split_api_version(&target.api_version)
        .ok_or_else(|| Failure::message("apiVersion inválido."))?;
    let (resource, namespace) = match request.resolution {
        Resolution::Catalog(kind) => (
            ApiResource::from_gvk_with_plural(&kind.gvk(), kind.plural()),
            target.namespace.clone(),
        ),
        Resolution::Custom => custom_api(&client, request, &group, &version).await?,
    };
    let mut body = request.body.clone();
    if let Some(metadata) = body.get_mut("metadata").and_then(Value::as_object_mut) {
        match &namespace {
            Some(namespace) => {
                metadata.insert("namespace".into(), Value::String(namespace.clone()));
            }
            None => {
                metadata.remove("namespace");
            }
        }
    }
    let resolved = CreateTarget {
        namespace: namespace.clone(),
        scope: if namespace.is_some() {
            "namespaced"
        } else {
            "cluster"
        },
        ..target.clone()
    };
    let params = PostParams {
        dry_run: request.dry_run,
        field_manager: Some(FIELD_MANAGER.to_string()),
    };
    let data = serde_json::to_vec(&body)
        .map_err(|_| Failure::message("Não foi possível montar o recurso."))?;
    let built = Request::new(collection_path(&resource, namespace.as_deref()))
        .create(&params, data)
        .map_err(|_| Failure::message("Não foi possível montar a requisição."))?;
    // The library has no switch for the validation of the fields; unknown and duplicated fields
    // are refused by the server rather than dropped.
    let mut built = built;
    *built.uri_mut() = format!("{}&fieldValidation=Strict", built.uri())
        .parse()
        .map_err(|_| Failure::message("Não foi possível montar a requisição."))?;
    request.sent.store(true, Ordering::SeqCst);
    match call(KUBE_TIMEOUT, client.request::<DynamicObject>(built)).await {
        Ok(object) => {
            let json = serde_json::to_value(object).unwrap_or(Value::Null);
            let uid = text_field(&json, "/metadata/uid").unwrap_or_default();
            let same = text_field(&json, "/apiVersion") == Some(resolved.api_version.as_str())
                && text_field(&json, "/kind") == Some(resolved.kind.as_str())
                && text_field(&json, "/metadata/name") == Some(resolved.name.as_str())
                && text_field(&json, "/metadata/namespace").filter(|text| !text.is_empty())
                    == resolved.namespace.as_deref();
            if !same || (!request.dry_run && uid.is_empty()) {
                return Ok(ApplyOutcome::new(
                    "unknown",
                    "A resposta do servidor não corresponde ao recurso pedido. Confira o namespace e a lista do tipo.",
                ));
            }
            Ok(if request.dry_run {
                ApplyOutcome {
                    target: Some(resolved),
                    ..ApplyOutcome::new(
                        "valid",
                        "O servidor aceitou o YAML (dry-run). Nada foi gravado.",
                    )
                }
            } else {
                ApplyOutcome {
                    resource_version: text_field(&json, "/metadata/resourceVersion")
                        .map(str::to_string),
                    created: Some(Created {
                        name: resolved.name.clone(),
                        uid: uid.to_string(),
                    }),
                    target: Some(resolved),
                    ..ApplyOutcome::new("applied", "Criado: o servidor gravou o recurso.")
                }
            })
        }
        Err(error) => create_classify(error, !request.dry_run, request.secret),
    }
}

pub(crate) async fn create(
    cache: &ClientCache,
    writes: &Writes,
    connection_id: &str,
    namespace: Option<String>,
    yaml: &str,
    dry_run: bool,
) -> Result<ApplyOutcome, String> {
    let prepared = prepare(namespace.as_deref(), yaml)?;
    let (Some(target), Some(body), Some(resolution)) = (
        prepared.review.target.as_ref(),
        prepared.body.as_ref(),
        prepared.resolution,
    ) else {
        return Err(NOT_READY.into());
    };
    if !prepared.review.review.valid {
        return Err(NOT_READY.into());
    }
    // The write lock is per target: connection, type, namespace and name.
    let key = ResourceRef {
        connection_id: connection_id.to_string(),
        group: String::new(),
        version: String::new(),
        resource: String::new(),
        namespace: target.namespace.clone(),
        name: target.name.clone(),
        uid: format!(
            "create|{}|{}|{}|{}",
            target.api_version,
            target.kind,
            target.namespace.as_deref().unwrap_or(""),
            target.name
        ),
    };
    let secret = prepared.review.review.sensitive;
    let yaml_namespace = prepared.yaml_namespace.as_deref();
    guarded(
        cache,
        writes,
        &key,
        dry_run,
        |client, sent: Arc<AtomicBool>| async move {
            let request = Post {
                connection_id,
                target,
                resolution,
                yaml_namespace,
                body,
                secret,
                dry_run,
                sent: &sent,
            };
            send(client, &request).await
        },
    )
    .await
    // There is no object on screen to load again: the check is the list of the type.
    .map(|outcome| {
        if outcome.state == "unknown" && outcome.message == UNKNOWN {
            ApplyOutcome {
                message: UNKNOWN_CREATE.into(),
                ..outcome
            }
        } else {
            outcome
        }
    })
}

#[tauri::command]
pub(crate) async fn create_resource(
    cache: State<'_, ClientCache>,
    writes: State<'_, Writes>,
    connection_id: String,
    namespace: Option<String>,
    yaml: String,
    dry_run: bool,
) -> Result<ApplyOutcome, String> {
    create(
        cache.inner(),
        writes.inner(),
        &connection_id,
        namespace,
        &yaml,
        dry_run,
    )
    .await
}

#[cfg(test)]
#[path = "tests/resource_create.rs"]
mod tests;
