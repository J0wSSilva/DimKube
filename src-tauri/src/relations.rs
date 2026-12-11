//! Relations of one object, on explicit request and read only. A link is only ever drawn from
//! declared data: `ownerReferences` checked by UID, a selector the object declares, or an
//! explicit `scaleTargetRef`, or a name the Pod spec writes (ConfigMap, PVC, ServiceAccount;
//! Secrets are listed by name only). Similar names never create a relation, and Secrets are neither
//! queried nor followed. Every section fails alone: a denied or unavailable one does not hide
//! the others.
use super::*;
use crate::pod_references::{self, Referenced};
use crate::resource_detail::{self, Identity};
use kube::core::{ApiResource, GroupVersionKind};
use kube::discovery::{self, Scope as ApiScope};
use resources::ResourceRef;

const MAX_OWNERS: usize = 8;
const MAX_ITEMS: u32 = 200;
const SECRET_NOT_FOLLOWED: &str = "Secrets não são consultados nem seguidos.";
const IGNORED_REFERENCES: &str = "Referências com nome inválido foram ignoradas.";
const NO_DEPENDENTS: &str = "Dependentes não são procurados para este tipo: o servidor não filtra por proprietário e varrer outros tipos seria amplo demais.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Link {
    Found,
    Missing,
    UidMismatch,
    Denied,
    Unavailable,
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Relation {
    pub kind: String,
    pub name: String,
    pub namespace: Option<String>,
    pub uid: Option<String>,
    pub state: Link,
    /// Where the link comes from: `ownerReferences`, `spec.selector`, `scaleTargetRef`...
    pub via: String,
    pub controller: bool,
    /// Only for a found object whose identity is complete and openable.
    pub reference: Option<ResourceRef>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Section {
    pub id: &'static str,
    pub items: Vec<Relation>,
    /// More objects exist than the section lists.
    pub truncated: bool,
    pub note: Option<String>,
    pub error: Option<String>,
    pub denied: bool,
}

impl Section {
    fn new(id: &'static str) -> Self {
        Self {
            id,
            items: vec![],
            truncated: false,
            note: None,
            error: None,
            denied: false,
        }
    }

    fn note(id: &'static str, note: &str) -> Self {
        Self {
            note: Some(note.into()),
            ..Self::new(id)
        }
    }

    fn failed(id: &'static str, failure: Failure) -> Self {
        Self {
            denied: failure.denied,
            error: Some(failure.message),
            ..Self::new(id)
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Relations {
    reference: ResourceRef,
    sections: Vec<Section>,
}

fn text_ok(text: &str, max: usize) -> bool {
    !text.is_empty() && text.len() <= max && !text.chars().any(char::is_control)
}

/// A name that is safe as one path segment of an API request. The name of an owner comes from the
/// cluster, written by whoever can create objects there, and the client appends it to the path
/// without escaping: `/`, `?`, `#`, `%` or `..` would send the read to another resource or add
/// query parameters.
pub(crate) fn name_ok(name: &str) -> bool {
    text_ok(name, 253)
        && name != "."
        && name != ".."
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b':'))
}

pub(crate) fn uid_ok(uid: &str) -> bool {
    !uid.is_empty()
        && uid.len() <= 128
        && uid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn field<'a>(value: &'a Value, name: &str, max: usize) -> Option<&'a str> {
    value
        .get(name)
        .and_then(Value::as_str)
        .filter(|text| text_ok(text, max))
}

/// What a selector selects. Only the grammar of Kubernetes label selectors is accepted, so
/// nothing a cluster stored can inject another selector term.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Selection {
    /// An empty selector: every object of the namespace.
    All,
    Labels(String),
    Invalid,
}

fn label_key(key: &str) -> bool {
    text_ok(key, 253)
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/'))
}

fn label_value(value: &str) -> bool {
    value.len() <= 63
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// `matchLabels` / `matchExpressions` of a `LabelSelector`.
pub(crate) fn selector(value: &Value) -> Selection {
    let Some(object) = value.as_object() else {
        return Selection::Invalid;
    };
    if object
        .keys()
        .any(|key| key != "matchLabels" && key != "matchExpressions")
    {
        return Selection::Invalid;
    }
    let mut terms = Vec::new();
    match object.get("matchLabels") {
        None | Some(Value::Null) => {}
        Some(Value::Object(labels)) => {
            let mut pairs: Vec<_> = labels.iter().collect();
            pairs.sort_by(|a, b| a.0.cmp(b.0));
            for (key, value) in pairs {
                match value.as_str() {
                    Some(value) if label_key(key) && label_value(value) => {
                        terms.push(format!("{key}={value}"));
                    }
                    _ => return Selection::Invalid,
                }
            }
        }
        Some(_) => return Selection::Invalid,
    }
    match object.get("matchExpressions") {
        None | Some(Value::Null) => {}
        Some(Value::Array(expressions)) => {
            for expression in expressions {
                let Some(key) = field(expression, "key", 253).filter(|key| label_key(key)) else {
                    return Selection::Invalid;
                };
                let values: Option<Vec<&str>> = match expression.get("values") {
                    None | Some(Value::Null) => Some(vec![]),
                    Some(Value::Array(values)) => values
                        .iter()
                        .map(|v| v.as_str().filter(|v| label_value(v)))
                        .collect(),
                    Some(_) => None,
                };
                let Some(values) = values else {
                    return Selection::Invalid;
                };
                match (
                    expression.get("operator").and_then(Value::as_str),
                    values.len(),
                ) {
                    (Some("In"), n) if n > 0 => {
                        terms.push(format!("{key} in ({})", values.join(",")));
                    }
                    (Some("NotIn"), n) if n > 0 => {
                        terms.push(format!("{key} notin ({})", values.join(",")));
                    }
                    (Some("Exists"), 0) => terms.push(key.to_string()),
                    (Some("DoesNotExist"), 0) => terms.push(format!("!{key}")),
                    _ => return Selection::Invalid,
                }
            }
        }
        Some(_) => return Selection::Invalid,
    }
    if terms.is_empty() {
        Selection::All
    } else {
        Selection::Labels(terms.join(","))
    }
}

/// A Service's `spec.selector` is a plain label map; an empty or absent one selects nothing.
pub(crate) fn service_selector(value: Option<&Value>) -> Option<Selection> {
    match value {
        None | Some(Value::Null) => None,
        Some(Value::Object(labels)) if labels.is_empty() => None,
        Some(Value::Object(labels)) => {
            let mut object = serde_json::Map::new();
            object.insert("matchLabels".into(), Value::Object(labels.clone()));
            Some(selector(&Value::Object(object)))
        }
        Some(_) => Some(Selection::Invalid),
    }
}

fn kind_relation(
    target: &ResourceRef,
    kind: Kind,
    item: &Value,
    via: &str,
    controller: bool,
) -> Option<Relation> {
    let name = field(item.get("metadata")?, "name", 253)?;
    let uid = field(item.get("metadata")?, "uid", 128).filter(|uid| uid_ok(uid))?;
    let namespace = if kind.cluster_scoped() {
        None
    } else {
        Some(field(item.get("metadata")?, "namespace", 63)?.to_string())
    };
    let gvk = kind.gvk();
    Some(Relation {
        kind: gvk.kind.clone(),
        name: name.to_string(),
        namespace: namespace.clone(),
        uid: Some(uid.to_string()),
        state: Link::Found,
        via: via.into(),
        controller,
        reference: Some(ResourceRef {
            connection_id: target.connection_id.clone(),
            group: gvk.group,
            version: gvk.version,
            resource: kind.plural().into(),
            namespace,
            name: name.to_string(),
            uid: uid.to_string(),
        }),
    })
}

/// Whether the item lists the target's UID among its `ownerReferences`, and if as controller.
pub(crate) fn owned_by(item: &Value, uid: &str) -> Option<bool> {
    item.pointer("/metadata/ownerReferences")
        .and_then(Value::as_array)?
        .iter()
        .find(|owner| owner.get("uid").and_then(Value::as_str) == Some(uid))
        .map(|owner| owner.get("controller").and_then(Value::as_bool) == Some(true))
}

fn list_failure(error: CallError, kind: Kind) -> Failure {
    match error {
        CallError::Kube(kube::Error::Api(ref status)) if status.code == 403 => Failure::denied(
            format!("Sem permissão para listar {} neste escopo.", kind.plural()),
        ),
        error => error.into_failure(),
    }
}

/// One bounded list of a catalog kind in the target's namespace. Returns the items and whether
/// the server has more.
pub(crate) async fn list(
    client: &Client,
    kind: Kind,
    namespace: Option<&str>,
    labels: Option<&str>,
) -> Result<(Vec<Value>, bool), Failure> {
    let resource = ApiResource::from_gvk(&kind.gvk());
    let api: Api<DynamicObject> = match namespace {
        Some(namespace) => Api::namespaced_with(client.clone(), namespace, &resource),
        None => Api::all_with(client.clone(), &resource),
    };
    let mut params = ListParams::default().limit(MAX_ITEMS);
    if let Some(labels) = labels {
        params = params.labels(labels);
    }
    let list = call(KUBE_TIMEOUT, api.list(&params))
        .await
        .map_err(|error| list_failure(error, kind))?;
    let truncated = list
        .metadata
        .continue_
        .as_deref()
        .is_some_and(|c| !c.is_empty());
    let items = list
        .items
        .into_iter()
        .filter_map(|item| serde_json::to_value(item).ok())
        .collect();
    Ok((items, truncated))
}

/// Objects of `kind` that name the target in `ownerReferences` (by UID, never by name).
async fn owned(client: &Client, target: &ResourceRef, kind: Kind, labels: Option<&str>) -> Section {
    match list(client, kind, target.namespace.as_deref(), labels).await {
        Ok((items, truncated)) => Section {
            items: items
                .iter()
                .filter_map(|item| {
                    let controller = owned_by(item, &target.uid)?;
                    kind_relation(target, kind, item, "ownerReferences", controller)
                })
                .collect(),
            truncated,
            ..Section::new("owned")
        },
        Err(failure) => Section::failed("owned", failure),
    }
}

/// Pods the declared selector selects. The selector is the relation; nothing else is compared.
async fn selected(
    client: &Client,
    target: &ResourceRef,
    selection: Selection,
    via: &str,
) -> Section {
    let (labels, note) = match selection {
        Selection::Invalid => {
            return Section::note(
                "selected",
                "O seletor declarado é inválido ou usa termos não suportados; nenhum Pod foi procurado.",
            );
        }
        Selection::All => (
            None,
            Some("Seletor vazio: seleciona todos os Pods do namespace.".to_string()),
        ),
        Selection::Labels(labels) => (Some(labels), None),
    };
    match list(
        client,
        Kind::Pods,
        target.namespace.as_deref(),
        labels.as_deref(),
    )
    .await
    {
        Ok((items, truncated)) => Section {
            items: items
                .iter()
                .filter_map(|item| kind_relation(target, Kind::Pods, item, via, false))
                .collect(),
            truncated,
            note,
            ..Section::new("selected")
        },
        Err(failure) => Section::failed("selected", failure),
    }
}

type Discovered = HashMap<(String, String), Result<(ApiResource, ApiScope), Failure>>;

/// Resolves a declared `apiVersion` and `kind` to its API by discovery.
async fn discover<'a>(
    client: &Client,
    cache: &'a mut Discovered,
    api_version: &str,
    kind: &str,
) -> &'a Result<(ApiResource, ApiScope), Failure> {
    let key = (api_version.to_string(), kind.to_string());
    if !cache.contains_key(&key) {
        let (group, version) = api_version.split_once('/').unwrap_or(("", api_version));
        let gvk = GroupVersionKind::gvk(group, version, kind);
        let outcome = call(KUBE_TIMEOUT, discovery::pinned_kind(client, &gvk))
            .await
            .map(|(resource, capabilities)| (resource, capabilities.scope))
            .map_err(|error| match error {
                CallError::Kube(kube::Error::Api(ref status)) if status.code == 403 => {
                    Failure::denied("Sem permissão para descobrir a API.")
                }
                CallError::Kube(kube::Error::Api(ref status)) if status.code == 404 => {
                    Failure::message("API não encontrada no cluster.")
                }
                CallError::Kube(kube::Error::Discovery(_)) => {
                    Failure::message("API não encontrada no cluster.")
                }
                error => error.into_failure(),
            });
        cache.insert(key.clone(), outcome);
    }
    &cache[&key]
}

/// `version` or `group/version`, both DNS names, so nothing path-like reaches discovery.
fn api_version_ok(api_version: &str) -> bool {
    match api_version.split_once('/') {
        None => custom_resources::dns_label(api_version, 63),
        Some((group, version)) => {
            custom_resources::dns_subdomain(group) && custom_resources::dns_label(version, 63)
        }
    }
}

fn kind_ok(kind: &str) -> bool {
    text_ok(kind, 63) && kind.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// One declared reference (an owner, or an HPA's scale target) followed to its object. With a
/// UID it must match; without one the live object's UID is reported.
#[allow(clippy::too_many_arguments)]
async fn follow(
    client: &Client,
    cache: &mut Discovered,
    target: &ResourceRef,
    api_version: &str,
    kind: &str,
    name: &str,
    expected_uid: Option<&str>,
    via: &str,
    controller: bool,
) -> Relation {
    let shown = |state: Link| Relation {
        kind: if kind_ok(kind) {
            kind.into()
        } else {
            "—".into()
        },
        name: if text_ok(name, 253) {
            name.into()
        } else {
            "—".into()
        },
        namespace: None,
        uid: expected_uid.map(str::to_string),
        state,
        via: via.into(),
        controller,
        reference: None,
    };
    if !api_version_ok(api_version) || !kind_ok(kind) || !name_ok(name) {
        return shown(Link::Unavailable);
    }
    if kind == "Secret" && !api_version.contains('/') {
        return shown(Link::Skipped);
    }
    let (resource, scope) = match discover(client, cache, api_version, kind).await {
        Ok((resource, scope)) => (resource.clone(), scope.clone()),
        Err(failure) => {
            return shown(if failure.denied {
                Link::Denied
            } else {
                Link::Unavailable
            });
        }
    };
    let namespace = match scope {
        ApiScope::Namespaced => match &target.namespace {
            Some(namespace) => Some(namespace.clone()),
            // A namespaced object cannot be owned by... or be referenced from a cluster scope.
            None => return shown(Link::Unavailable),
        },
        ApiScope::Cluster => None,
    };
    let api: Api<DynamicObject> = match &namespace {
        Some(namespace) => Api::namespaced_with(client.clone(), namespace, &resource),
        None => Api::all_with(client.clone(), &resource),
    };
    let object = match call(KUBE_TIMEOUT, api.get(name)).await {
        Ok(object) => object,
        Err(CallError::Kube(kube::Error::Api(status))) if status.code == 404 => {
            return Relation {
                namespace,
                ..shown(Link::Missing)
            };
        }
        Err(CallError::Kube(kube::Error::Api(status))) if status.code == 403 => {
            return Relation {
                namespace,
                ..shown(Link::Denied)
            };
        }
        Err(_) => {
            return Relation {
                namespace,
                ..shown(Link::Unavailable)
            };
        }
    };
    let live_uid = object.metadata.uid.clone().filter(|uid| uid_ok(uid));
    let Some(live_uid) = live_uid else {
        return Relation {
            namespace,
            ..shown(Link::Unavailable)
        };
    };
    if expected_uid.is_some_and(|uid| uid != live_uid) {
        // The name now belongs to another object: the owner was deleted and recreated.
        return Relation {
            namespace,
            ..shown(Link::UidMismatch)
        };
    }
    Relation {
        kind: kind.into(),
        name: name.into(),
        namespace: namespace.clone(),
        uid: Some(live_uid.clone()),
        state: Link::Found,
        via: via.into(),
        controller,
        reference: Some(ResourceRef {
            connection_id: target.connection_id.clone(),
            group: resource.group.clone(),
            version: resource.version.clone(),
            resource: resource.plural.clone(),
            namespace,
            name: name.into(),
            uid: live_uid,
        }),
    }
}

async fn owners(
    client: &Client,
    cache: &mut Discovered,
    target: &ResourceRef,
    object: &Value,
) -> Section {
    let mut section = Section::new("owners");
    let references = match object.pointer("/metadata/ownerReferences") {
        None | Some(Value::Null) => return section,
        Some(Value::Array(references)) => references,
        Some(_) => {
            section.note = Some("ownerReferences ausente ou inválido.".into());
            return section;
        }
    };
    section.truncated = references.len() > MAX_OWNERS;
    for owner in references.iter().take(MAX_OWNERS) {
        let text = |name: &str| owner.get(name).and_then(Value::as_str).unwrap_or("");
        let uid = Some(text("uid")).filter(|uid| uid_ok(uid));
        let controller = owner.get("controller").and_then(Value::as_bool) == Some(true);
        section.items.push(match uid {
            Some(uid) => {
                follow(
                    client,
                    cache,
                    target,
                    text("apiVersion"),
                    text("kind"),
                    text("name"),
                    Some(uid),
                    "ownerReferences",
                    controller,
                )
                .await
            }
            None => Relation {
                kind: "—".into(),
                name: "—".into(),
                namespace: None,
                uid: None,
                state: Link::Unavailable,
                via: "ownerReferences".into(),
                controller,
                reference: None,
            },
        });
    }
    section
}

/// What the Pod spec of a Pod or workload names: ServiceAccount, ConfigMaps and PVCs are read to
/// say whether they exist (and to be opened); a Secret is listed by the name written in the spec
/// and is never requested.
async fn references(
    client: &Client,
    cache: &mut Discovered,
    target: &ResourceRef,
    spec: &Value,
) -> Section {
    let declared = pod_references::declared(spec);
    let mut section = Section::new("references");
    section.truncated = declared.truncated;
    if declared.ignored > 0 {
        section.note = Some(IGNORED_REFERENCES.into());
    }
    let mut read: HashMap<(Referenced, String), Relation> = HashMap::new();
    for item in declared.items {
        let key = (item.kind, item.name.clone());
        let relation = match read.get(&key) {
            Some(known) => Relation {
                via: item.via.into(),
                ..known.clone()
            },
            None => {
                let relation = match item.kind {
                    Referenced::Secret => Relation {
                        kind: item.kind.kind().into(),
                        name: item.name.clone(),
                        namespace: target.namespace.clone(),
                        uid: None,
                        state: Link::Skipped,
                        via: item.via.into(),
                        controller: false,
                        reference: None,
                    },
                    _ => {
                        follow(
                            client,
                            cache,
                            target,
                            "v1",
                            item.kind.kind(),
                            &item.name,
                            None,
                            item.via,
                            false,
                        )
                        .await
                    }
                };
                read.insert(key, relation.clone());
                relation
            }
        };
        section.items.push(relation);
    }
    section
}

/// The sections of one object. `kind` is None for a custom resource, whose dependents cannot
/// be found (no server-side filter by owner and no known child kinds).
async fn sections(
    client: &Client,
    target: &ResourceRef,
    kind: Option<Kind>,
    object: &Value,
) -> Vec<Section> {
    let mut discovered = Discovered::new();
    let mut sections = vec![owners(client, &mut discovered, target, object).await];
    let spec = |pointer: &str| object.pointer(pointer);
    let workload_pods = |sel: Option<&Value>| match sel {
        Some(sel) => selector(sel),
        None => Selection::Invalid,
    };
    match kind {
        Some(Kind::Deployments) => match workload_pods(spec("/spec/selector")) {
            Selection::Labels(labels) => {
                sections.push(owned(client, target, Kind::Replicasets, Some(&labels)).await)
            }
            _ => sections.push(Section::note(
                "owned",
                "Seletor ausente, vazio ou inválido: nenhum ReplicaSet foi procurado.",
            )),
        },
        Some(Kind::Replicasets | Kind::Statefulsets | Kind::Daemonsets | Kind::Jobs) => {
            match workload_pods(spec("/spec/selector")) {
                Selection::Labels(labels) => {
                    sections.push(owned(client, target, Kind::Pods, Some(&labels)).await);
                }
                _ => sections.push(Section::note(
                    "owned",
                    "Seletor ausente, vazio ou inválido: nenhum Pod foi procurado.",
                )),
            }
        }
        Some(Kind::Cronjobs) => sections.push(owned(client, target, Kind::Jobs, None).await),
        Some(Kind::Services) => {
            match service_selector(spec("/spec/selector")) {
                None => sections.push(Section::note(
                    "selected",
                    "O Service não declara seletor: nenhum Pod é selecionado.",
                )),
                Some(selection) => {
                    sections.push(selected(client, target, selection, "spec.selector").await);
                }
            }
            let label = format!("kubernetes.io/service-name={}", target.name);
            sections.push(owned(client, target, Kind::Endpointslices, Some(&label)).await);
        }
        Some(Kind::Networkpolicies) => {
            let selection = spec("/spec/podSelector").map_or(Selection::Invalid, selector);
            sections.push(selected(client, target, selection, "spec.podSelector").await);
        }
        Some(Kind::Poddisruptionbudgets) => {
            let selection = spec("/spec/selector").map_or(Selection::Invalid, selector);
            sections.push(selected(client, target, selection, "spec.selector").await);
        }
        Some(Kind::Horizontalpodautoscalers) => {
            let reference = spec("/spec/scaleTargetRef");
            let text = |name: &str| {
                reference
                    .and_then(|r| r.get(name))
                    .and_then(Value::as_str)
                    .unwrap_or("")
            };
            let mut section = Section::new("target");
            if text("name").is_empty() {
                section.note = Some("scaleTargetRef ausente ou incompleto.".into());
            } else {
                section.items.push(
                    follow(
                        client,
                        &mut discovered,
                        target,
                        text("apiVersion"),
                        text("kind"),
                        text("name"),
                        None,
                        "scaleTargetRef",
                        false,
                    )
                    .await,
                );
            }
            sections.push(section);
        }
        Some(Kind::Secrets) => {}
        _ => sections.push(Section::note("owned", NO_DEPENDENTS)),
    }
    let spec = kind
        .and_then(pod_references::spec_pointer)
        .and_then(|pointer| object.pointer(pointer));
    if let Some(spec) = spec {
        sections.push(references(client, &mut discovered, target, spec).await);
    }
    sections
}

pub(crate) async fn load(cache: &ClientCache, target: ResourceRef) -> Result<Relations, String> {
    let kind = resource_detail::validate(&target)?;
    if matches!(kind, Some(Kind::Secrets | Kind::Helmreleases)) {
        return Err(SECRET_NOT_FOLLOWED.into());
    }
    let revision = cache
        .connections
        .snapshot(&target.connection_id)
        .map_err(|e| e.to_string())?
        .cache_key;
    let id = target.connection_id.clone();
    let work = with_connection(cache, &id, |client| {
        let target = &target;
        async move {
            let (object, expected): (Value, Identity) =
                resource_detail::fetch_object(client.clone(), target, kind).await?;
            resource_detail::verify(&object, target, &expected)?;
            Ok(Relations {
                reference: target.clone(),
                sections: sections(&client, target, kind, &object).await,
            })
        }
    });
    let result = within_context_deadline(CONTEXT_DEADLINE, &id, work).await;
    cache.connections.ensure_current(&id, &revision)?;
    result.map_err(|failure| failure.message)
}

/// Relations of one object: owners by UID, dependents by `ownerReferences`, objects a declared
/// selector selects and an HPA's declared target. Read-only GETs; only identities leave.
#[tauri::command]
pub(crate) async fn get_resource_relations(
    cache: State<'_, ClientCache>,
    queries: State<'_, query_control::Queries>,
    window: tauri::Window,
    ticket: query_control::Ticket,
    reference: ResourceRef,
) -> Result<Relations, String> {
    queries
        .run(window.label(), ticket, load(cache.inner(), reference))
        .await
}

#[cfg(test)]
#[path = "tests/relations.rs"]
mod tests;
