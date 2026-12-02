//! Generic, read-only browsing of custom resource instances. There is no per-kind code: the
//! target is a group and a plural, validated against the cluster's own CustomResourceDefinition
//! and then confirmed by API discovery (scope, kind, plural and the `list`/`get` verbs).
use super::*;
use crate::resource_query::{Cursor, Cursors, INVALID_CURSOR};
use kube::core::{ApiResource, GroupVersionKind};
use kube::discovery::{self, Scope as ApiScope};
use resources::{ResourceRef, ResourceRow, ServerQuery};
use serde::Deserialize;

const INVALID_TARGET: &str = "Destino de recurso customizado inválido.";
/// Most served versions named in the resolved API; the rest are only implied by the count.
const VERSIONS_SHOWN: usize = 8;

/// A custom resource type as the UI names it: the CRD's group and plural. The version is
/// never chosen by the caller of a listing; it comes from the CRD of each connection.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CustomTarget {
    pub group: String,
    pub plural: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListCustomRequest {
    pub target: CustomTarget,
    pub contexts: Vec<String>,
    pub namespace: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query: Option<ServerQuery>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub cursors: HashMap<String, String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum CustomScope {
    Namespaced,
    Cluster,
}

/// What discovery and the CRD agree on for one connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedApi {
    pub group: String,
    pub version: String,
    pub plural: String,
    pub kind: String,
    pub scope: CustomScope,
    /// Served versions, at most `VERSIONS_SHOWN`; the listed one is `version`.
    pub served_versions: Vec<String>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct CustomContextResult {
    #[serde(flatten)]
    pub result: ContextResult,
    /// Null when the CRD could not be resolved for this connection.
    pub api: Option<ResolvedApi>,
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct ListScope {
    revision: String,
    target: CustomTarget,
    version: String,
    namespace: Option<String>,
    query: ServerQuery,
}

pub(super) type CustomCursors = Cursors<ListScope>;

pub(super) fn dns_label(text: &str, max: usize) -> bool {
    !text.is_empty()
        && text.len() <= max
        && text
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && text.as_bytes()[0].is_ascii_alphanumeric()
        && text.as_bytes()[text.len() - 1].is_ascii_alphanumeric()
}

pub(super) fn dns_subdomain(text: &str) -> bool {
    !text.is_empty() && text.len() <= 253 && text.split('.').all(|part| dns_label(part, 63))
}

/// A custom target needs a non-core group and a plural; the CRD name `plural.group` is the
/// only thing ever fetched to resolve it, so it must also be a valid object name.
pub(super) fn validate_target(target: &CustomTarget) -> Result<(), String> {
    if dns_subdomain(&target.group)
        && dns_label(&target.plural, 63)
        && target.plural.len() + 1 + target.group.len() <= 253
    {
        Ok(())
    } else {
        Err(INVALID_TARGET.into())
    }
}

pub(super) fn crd_name(target: &CustomTarget) -> String {
    format!("{}.{}", target.plural, target.group)
}

/// A version name is a DNS label (`v1`, `v1beta1`, `v2alpha3`).
pub(super) fn valid_version(version: &str) -> bool {
    dns_label(version, 63)
}

fn kind_name(text: &str) -> bool {
    !text.is_empty() && text.len() <= 63 && text.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Chooses the version of a CRD and checks that the CRD is the one the target names. Only the
/// declared group, plural, kind, scope, deletion timestamp, `Established` condition and the
/// version names with their `served`/`storage` flags are read; nothing else leaves the CRD.
/// `requested` must be served; without it the served storage version wins, then the first
/// served one.
pub(super) fn resolve_crd(
    crd: &Value,
    target: &CustomTarget,
    requested: Option<&str>,
) -> Result<ResolvedApi, String> {
    let text = |pointer: &str| crd.pointer(pointer).and_then(Value::as_str);
    if text("/spec/group") != Some(target.group.as_str())
        || text("/spec/names/plural") != Some(target.plural.as_str())
        || text("/metadata/name") != Some(crd_name(target).as_str())
    {
        return Err("O CRD não corresponde ao destino (grupo ou plural divergentes).".into());
    }
    if crd
        .pointer("/metadata/deletionTimestamp")
        .is_some_and(|v| !v.is_null())
    {
        return Err("O CRD está sendo removido; as instâncias não podem ser listadas.".into());
    }
    let scope = match text("/spec/scope") {
        Some("Namespaced") => CustomScope::Namespaced,
        Some("Cluster") => CustomScope::Cluster,
        _ => return Err("Escopo do CRD ausente ou inválido.".into()),
    };
    let kind = text("/spec/names/kind")
        .filter(|kind| kind_name(kind))
        .ok_or("Kind do CRD ausente ou inválido.")?;
    let established = crd
        .pointer("/status/conditions")
        .and_then(Value::as_array)
        .and_then(|conditions| {
            conditions
                .iter()
                .find(|c| c.get("type").and_then(Value::as_str) == Some("Established"))
        })
        .and_then(|c| c.get("status").and_then(Value::as_str));
    if established == Some("False") {
        return Err("O CRD ainda não foi estabelecido pelo cluster.".into());
    }
    // (name, storage) of every served version with a valid name, in declared order.
    let served: Vec<(&str, bool)> = crd
        .pointer("/spec/versions")
        .and_then(Value::as_array)
        .map(|versions| {
            versions
                .iter()
                .filter(|v| v.get("served").and_then(Value::as_bool) == Some(true))
                .filter_map(|v| {
                    let name = v.get("name").and_then(Value::as_str)?;
                    valid_version(name).then_some((
                        name,
                        v.get("storage").and_then(Value::as_bool) == Some(true),
                    ))
                })
                .collect()
        })
        .unwrap_or_default();
    let version = match requested {
        Some(wanted) => served
            .iter()
            .find(|(name, _)| *name == wanted)
            .map(|(name, _)| *name)
            .ok_or("A versão do recurso não é mais servida por este CRD.")?,
        None => served
            .iter()
            .find(|(_, storage)| *storage)
            .or_else(|| served.first())
            .map(|(name, _)| *name)
            .ok_or("O CRD não serve nenhuma versão.")?,
    };
    Ok(ResolvedApi {
        group: target.group.clone(),
        version: version.to_string(),
        plural: target.plural.clone(),
        kind: kind.to_string(),
        scope,
        served_versions: served
            .iter()
            .take(VERSIONS_SHOWN)
            .map(|(name, _)| name.to_string())
            .collect(),
    })
}

/// The CRD, then discovery: the discovered resource must have the CRD's plural and scope and
/// offer `get` and `list`. Absence of the CRD, of the version or of the API is an error of
/// this target and connection only; a 403 on either request is "no permission".
pub(super) async fn resolve_api(
    client: &Client,
    target: &CustomTarget,
    requested: Option<&str>,
    context: &str,
) -> Result<(ResolvedApi, ApiResource), Failure> {
    let name = crd_name(target);
    let crds: Api<DynamicObject> = Api::all_with(
        client.clone(),
        &ApiResource::from_gvk(&Kind::Customresourcedefinitions.gvk()),
    );
    let denied =
        |what: &str| Failure::denied(format!("Sem permissão para ler {what} em {context}"));
    let crd = call(KUBE_TIMEOUT, crds.get(&name))
        .await
        .map_err(|error| match error {
            CallError::Kube(kube::Error::Api(ref status)) if status.code == 404 => {
                Failure::message(format!(
                    "O CRD {name} não existe neste cluster: foi removido ou não está instalado."
                ))
            }
            CallError::Kube(kube::Error::Api(ref status)) if status.code == 403 => {
                denied(&format!("o CRD {name}"))
            }
            error => error.into_failure(),
        })?;
    let crd =
        serde_json::to_value(crd).map_err(|_| Failure::message("Resposta de CRD inválida."))?;
    let api = resolve_crd(&crd, target, requested).map_err(Failure::message)?;
    let gvk = GroupVersionKind::gvk(&api.group, &api.version, &api.kind);
    let (resource, capabilities) = call(KUBE_TIMEOUT, discovery::pinned_kind(client, &gvk))
        .await
        .map_err(|error| match error {
            CallError::Kube(kube::Error::Api(ref status)) if status.code == 403 => {
                denied("a descoberta da API")
            }
            error => error.into_failure(),
        })?;
    let discovered = match capabilities.scope {
        ApiScope::Namespaced => CustomScope::Namespaced,
        ApiScope::Cluster => CustomScope::Cluster,
    };
    if resource.plural != api.plural || discovered != api.scope {
        return Err(Failure::message(
            "A descoberta do cluster diverge do CRD (plural ou escopo). Atualize a consulta.",
        ));
    }
    if !capabilities.supports_operation(discovery::verbs::LIST)
        || !capabilities.supports_operation(discovery::verbs::GET)
    {
        return Err(Failure::message(
            "A API descoberta não oferece listagem e leitura para este recurso.",
        ));
    }
    Ok((api, resource))
}

/// Conditions are operator-defined, so only the near-universal `Ready` is read; otherwise a
/// short `status.phase`. Anything else is "—" in the table (None).
fn state(item: &Value) -> Option<String> {
    let ready = item
        .pointer("/status/conditions")
        .and_then(Value::as_array)
        .and_then(|conditions| {
            conditions
                .iter()
                .find(|c| c.get("type").and_then(Value::as_str) == Some("Ready"))
        })
        .and_then(|c| match c.get("status").and_then(Value::as_str) {
            Some("True") => Some("Pronto"),
            Some("False") => Some("Não pronto"),
            Some("Unknown") => Some("Desconhecido"),
            _ => None,
        });
    ready
        .map(str::to_string)
        .or_else(|| resources::short_label(item, "/status/phase", 63))
}

/// Metadata only: the spec and status of a custom resource are operator-defined and may hold
/// anything, so they stay out of the list IPC (the YAML of the explicit detail has them).
pub(super) fn custom_row(item: &Value, now: i64, api: &ResolvedApi) -> ResourceRow {
    let count = |pointer: &str, absent: &str| match item.pointer(pointer) {
        None | Some(Value::Null) => absent.to_string(),
        Some(Value::Array(items)) => items.len().to_string(),
        Some(Value::Object(items)) => items.len().to_string(),
        _ => "—".into(),
    };
    let generation = item
        .pointer("/metadata/generation")
        .and_then(Value::as_u64)
        .map_or_else(|| "—".to_string(), |n| n.to_string());
    let removing = item
        .pointer("/metadata/deletionTimestamp")
        .is_some_and(|v| !v.is_null());
    let mut row = resources::base(item, now);
    row.status = state(item);
    row.detail = Some(format!(
        "Kind: {}; versão: {}; geração: {generation}; labels: {}; proprietários: {}; finalizers: {}{}",
        api.kind,
        api.version,
        count("/metadata/labels", "0"),
        count("/metadata/ownerReferences", "0"),
        count("/metadata/finalizers", "0"),
        if removing { "; em remoção" } else { "" },
    ));
    if api.scope == CustomScope::Cluster {
        row.namespace = None;
    }
    row
}

pub(super) fn reference(
    connection_id: &str,
    api: &ResolvedApi,
    row: &ResourceRow,
) -> Option<ResourceRef> {
    let nonempty = |value: &Option<String>| value.clone().filter(|s| !s.is_empty());
    if connection_id.is_empty() {
        return None;
    }
    Some(ResourceRef {
        connection_id: connection_id.to_string(),
        group: api.group.clone(),
        version: api.version.clone(),
        resource: api.plural.clone(),
        namespace: match api.scope {
            CustomScope::Cluster => None,
            CustomScope::Namespaced => Some(nonempty(&row.namespace)?),
        },
        name: nonempty(&row.name)?,
        uid: nonempty(&row.uid)?,
    })
}

pub(super) fn rows_from_list(
    connection_id: &str,
    api: &ResolvedApi,
    list: &Value,
    now: i64,
) -> Result<Vec<ResourceRow>, String> {
    list.get("items")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| {
                    let mut row = custom_row(item, now, api);
                    row.reference = reference(connection_id, api, &row);
                    row.managed_by = crate::gitops::marks(item, &api.group, &api.kind);
                    row
                })
                .collect()
        })
        .ok_or_else(|| "Resposta inesperada do cluster: lista de itens ausente.".to_string())
}

type Resolved = Arc<Mutex<HashMap<String, ResolvedApi>>>;

async fn page(
    cache: &ClientCache,
    context: &str,
    request: &ListCustomRequest,
    resolved: &Resolved,
) -> Result<ListOutcome, Failure> {
    let snapshot = cache
        .connections
        .snapshot(context)
        .map_err(Failure::message)?;
    let (api, resource) = with_connection(cache, context, |client| {
        let target = &request.target;
        async move { resolve_api(&client, target, None, context).await }
    })
    .await?;
    resolved
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(context.to_string(), api.clone());
    let scope = ListScope {
        revision: snapshot.cache_key,
        target: request.target.clone(),
        version: api.version.clone(),
        namespace: request
            .namespace
            .clone()
            .filter(|_| api.scope == CustomScope::Namespaced),
        query: request.query.clone().unwrap_or_default(),
    };
    let cursor = request
        .cursors
        .get(context)
        .map(|handle| {
            cache
                .custom_continuations
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get(handle, &scope)
        })
        .transpose()?;
    let pages = cursor.as_ref().map_or(1, |cursor| cursor.pages + 1);
    let (rows, token) = with_connection(cache, context, |client| {
        let (scope, cursor, api, resource) = (&scope, &cursor, &api, &resource);
        async move {
            let list: Api<DynamicObject> = match scope.namespace.as_deref() {
                Some(namespace) => Api::namespaced_with(client, namespace, resource),
                None => Api::all_with(client, resource),
            };
            let mut params = ListParams::default().limit(PAGE_SIZE);
            if !scope.query.exact_name.is_empty() {
                params = params.fields(&format!("metadata.name={}", scope.query.exact_name));
            }
            if !scope.query.label_selector.is_empty() {
                params = params.labels(&scope.query.label_selector);
            }
            if let Some(cursor) = cursor {
                params = params.continue_token(&cursor.token);
            }
            let json = call(KUBE_TIMEOUT, async {
                list.list(&params)
                    .await
                    .and_then(|list| serde_json::to_value(list).map_err(kube::Error::SerdeError))
            })
            .await
            .map_err(|error| match error {
                CallError::Kube(kube::Error::Api(ref status)) if status.code == 410 => {
                    Failure::message(
                        "A paginação expirou no servidor (HTTP 410). Atualize a consulta para reiniciar.",
                    )
                }
                CallError::Kube(kube::Error::Api(ref status))
                    if status.code == 400 || status.code == 422 =>
                {
                    Failure::message(
                        "O servidor rejeitou os filtros da consulta (HTTP 400/422). Confira o nome e o seletor de labels.",
                    )
                }
                CallError::Kube(kube::Error::Api(ref status)) if status.code == 403 => {
                    Failure::denied(format!(
                        "Sem permissão para listar {} em {}",
                        api.plural, context
                    ))
                }
                error => error.into_failure(),
            })?;
            let rows = rows_from_list(context, api, &json, now_epoch()).map_err(Failure::message)?;
            Ok((
                rows,
                json.pointer("/metadata/continue")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            ))
        }
    })
    .await?;
    cache
        .connections
        .ensure_current(context, &scope.revision)
        .map_err(Failure::message)?;
    let decision = next_page(token, pages, MAX_PAGES);
    let partial = decision != NextPage::Done;
    let continuation = match decision {
        NextPage::Fetch(token) => Some(
            cache
                .custom_continuations
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .insert(Cursor {
                    scope,
                    token,
                    pages,
                }),
        ),
        _ => None,
    };
    Ok(ListOutcome {
        rows,
        partial,
        continuation,
    })
}

pub(super) async fn list(
    cache: ClientCache,
    mut request: ListCustomRequest,
) -> Result<Vec<CustomContextResult>, String> {
    validate_target(&request.target)?;
    if let Some(namespace) = &request.namespace {
        validate_namespace(namespace)?;
    }
    resource_query::validate(&request.query.clone().unwrap_or_default())?;
    if request
        .cursors
        .keys()
        .any(|id| !request.contexts.contains(id))
    {
        return Err(INVALID_CURSOR.into());
    }
    let mut seen = std::collections::HashSet::new();
    request.contexts.retain(|id| seen.insert(id.clone()));
    let request = Arc::new(request);
    let resolved: Resolved = Arc::default();
    let results = search_contexts(request.contexts.clone(), CONTEXT_DEADLINE, |context| {
        let (cache, request, resolved) = (cache.clone(), request.clone(), resolved.clone());
        async move { page(&cache, &context, &request, &resolved).await }
    })
    .await;
    let resolved = resolved.lock().unwrap_or_else(PoisonError::into_inner);
    Ok(results
        .into_iter()
        .map(|result| CustomContextResult {
            api: resolved.get(&result.context).cloned(),
            result,
        })
        .collect())
}

/// Lists the instances of one custom resource type in several connections. Read-only: GET of
/// the CRD, discovery and the list; the instances' spec and status never leave the backend.
#[tauri::command]
pub(crate) async fn list_custom_resources(
    cache: State<'_, ClientCache>,
    queries: State<'_, query_control::Queries>,
    window: tauri::Window,
    ticket: query_control::Ticket,
    request: ListCustomRequest,
) -> Result<Vec<CustomContextResult>, String> {
    queries
        .run(window.label(), ticket, list(cache.inner().clone(), request))
        .await
}

#[cfg(test)]
#[path = "tests/custom_resources.rs"]
mod tests;
