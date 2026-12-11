//! Read-only detail snapshots. Never retarget a tab after resource recreation.
use super::*;
use custom_resources::CustomTarget;
use kube::core::ApiResource;
use resources::ResourceRef;

pub(crate) const INVALID: &str = "Referência de recurso inválida.";
const REPLACED: &str = "O recurso foi recriado ou a resposta não corresponde ao destino desta aba. Abra o recurso novamente pela listagem.";

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Container {
    pub(crate) name: String,
    /// `container`, `init` or `ephemeral`.
    kind: &'static str,
}

/// Names only, bounded and valid as container names; nothing else of the spec is read.
pub(crate) fn containers_of(object: &Value) -> Vec<Container> {
    if object.get("kind").and_then(Value::as_str) != Some("Pod") {
        return vec![];
    }
    containers_in_spec(object)
}

/// The containers of a Pod object taken from a list, whose items carry no `kind`.
pub(crate) fn containers_in_spec(object: &Value) -> Vec<Container> {
    [
        ("containers", "container"),
        ("initContainers", "init"),
        ("ephemeralContainers", "ephemeral"),
    ]
    .into_iter()
    .flat_map(|(field, kind)| {
        object
            .pointer(&format!("/spec/{field}"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(move |container| {
                let name = container.get("name")?.as_str()?;
                custom_resources::dns_label(name, 63).then(|| Container {
                    name: name.to_string(),
                    kind,
                })
            })
    })
    .take(64)
    .collect()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResourceDetail {
    reference: ResourceRef,
    /// Kind of the object as the cluster declares it; the UI matches the events against it.
    kind: String,
    /// The containers of a Pod (empty for any other kind), to choose whose logs to read.
    containers: Vec<Container>,
    yaml: String,
    metadata: Value,
    conditions: Vec<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    gitops: Vec<gitops::Mark>,
    events: Vec<Value>,
    events_error: Option<String>,
    events_partial: bool,
    /// Helm releases only: the revisions of the release, by metadata (revision, status, update time).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    revisions: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revisions_error: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    revisions_partial: bool,
}

/// A catalog kind, or (None) a custom resource that is validated against its own CRD.
pub(crate) fn validate(target: &ResourceRef) -> Result<Option<Kind>, String> {
    let kind = match (
        target.group.as_str(),
        target.version.as_str(),
        target.resource.as_str(),
    ) {
        ("", "v1", "pods") => Some(Kind::Pods),
        ("apps", "v1", "deployments") => Some(Kind::Deployments),
        ("apps", "v1", "statefulsets") => Some(Kind::Statefulsets),
        ("apps", "v1", "replicasets") => Some(Kind::Replicasets),
        ("apps", "v1", "daemonsets") => Some(Kind::Daemonsets),
        ("batch", "v1", "jobs") => Some(Kind::Jobs),
        ("batch", "v1", "cronjobs") => Some(Kind::Cronjobs),
        ("discovery.k8s.io", "v1", "endpointslices") => Some(Kind::Endpointslices),
        ("networking.k8s.io", "v1", "ingresses") => Some(Kind::Ingresses),
        ("networking.k8s.io", "v1", "networkpolicies") => Some(Kind::Networkpolicies),
        ("", "v1", "configmaps") => Some(Kind::Configmaps),
        ("", "v1", "serviceaccounts") => Some(Kind::Serviceaccounts),
        ("", "v1", "secrets") => Some(Kind::Secrets),
        ("", "v1", "helmreleases") => Some(Kind::Helmreleases),
        ("", "v1", "persistentvolumeclaims") => Some(Kind::Persistentvolumeclaims),
        ("", "v1", "persistentvolumes") => Some(Kind::Persistentvolumes),
        ("storage.k8s.io", "v1", "storageclasses") => Some(Kind::Storageclasses),
        ("networking.k8s.io", "v1", "ingressclasses") => Some(Kind::Ingressclasses),
        ("scheduling.k8s.io", "v1", "priorityclasses") => Some(Kind::Priorityclasses),
        ("node.k8s.io", "v1", "runtimeclasses") => Some(Kind::Runtimeclasses),
        ("storage.k8s.io", "v1", "csidrivers") => Some(Kind::Csidrivers),
        ("storage.k8s.io", "v1", "csinodes") => Some(Kind::Csinodes),
        ("storage.k8s.io", "v1", "volumeattachments") => Some(Kind::Volumeattachments),
        ("storage.k8s.io", "v1", "volumeattributesclasses") => Some(Kind::Volumeattributesclasses),
        ("coordination.k8s.io", "v1", "leases") => Some(Kind::Leases),
        ("", "v1", "limitranges") => Some(Kind::Limitranges),
        ("", "v1", "resourcequotas") => Some(Kind::Resourcequotas),
        ("", "v1", "podtemplates") => Some(Kind::Podtemplates),
        ("certificates.k8s.io", "v1", "certificatesigningrequests") => {
            Some(Kind::Certificatesigningrequests)
        }
        ("admissionregistration.k8s.io", "v1", "validatingwebhookconfigurations") => {
            Some(Kind::Validatingwebhookconfigurations)
        }
        ("admissionregistration.k8s.io", "v1", "mutatingwebhookconfigurations") => {
            Some(Kind::Mutatingwebhookconfigurations)
        }
        ("admissionregistration.k8s.io", "v1", "validatingadmissionpolicies") => {
            Some(Kind::Validatingadmissionpolicies)
        }
        ("admissionregistration.k8s.io", "v1", "validatingadmissionpolicybindings") => {
            Some(Kind::Validatingadmissionpolicybindings)
        }
        ("autoscaling", "v2", "horizontalpodautoscalers") => Some(Kind::Horizontalpodautoscalers),
        ("policy", "v1", "poddisruptionbudgets") => Some(Kind::Poddisruptionbudgets),
        ("rbac.authorization.k8s.io", "v1", "roles") => Some(Kind::Roles),
        ("rbac.authorization.k8s.io", "v1", "clusterroles") => Some(Kind::Clusterroles),
        ("rbac.authorization.k8s.io", "v1", "rolebindings") => Some(Kind::Rolebindings),
        ("rbac.authorization.k8s.io", "v1", "clusterrolebindings") => {
            Some(Kind::Clusterrolebindings)
        }
        ("", "v1", "services") => Some(Kind::Services),
        ("", "v1", "namespaces") => Some(Kind::Namespaces),
        ("", "v1", "nodes") => Some(Kind::Nodes),
        ("", "v1", "events") => Some(Kind::Events),
        ("apiextensions.k8s.io", "v1", "customresourcedefinitions") => {
            Some(Kind::Customresourcedefinitions)
        }
        // Any other API is a custom resource, accepted only with a non-core group and DNS
        // names; the CRD decides at read time whether it exists and serves this version.
        _ if !target.group.is_empty()
            && custom_resources::valid_version(&target.version)
            && custom_resources::validate_target(&CustomTarget {
                group: target.group.clone(),
                plural: target.resource.clone(),
            })
            .is_ok() =>
        {
            None
        }
        _ => return Err(INVALID.into()),
    };
    if target.connection_id.is_empty()
        || target.name.is_empty()
        || target.uid.is_empty()
        || target.uid.len() > 128
        || !target
            .uid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(INVALID.into());
    }
    resource_query::validate(&resources::ServerQuery {
        exact_name: target.name.clone(),
        label_selector: String::new(),
    })
    .map_err(|_| INVALID.to_string())?;
    match (&target.namespace, kind) {
        (None, Some(Kind::Namespaces)) => validate_namespace(&target.name)?,
        (
            None,
            Some(
                Kind::Nodes
                | Kind::Persistentvolumes
                | Kind::Storageclasses
                | Kind::Clusterroles
                | Kind::Clusterrolebindings
                | Kind::Customresourcedefinitions
                | Kind::Ingressclasses
                | Kind::Priorityclasses
                | Kind::Runtimeclasses
                | Kind::Csidrivers
                | Kind::Csinodes
                | Kind::Volumeattachments
                | Kind::Volumeattributesclasses
                | Kind::Certificatesigningrequests
                | Kind::Validatingwebhookconfigurations
                | Kind::Mutatingwebhookconfigurations
                | Kind::Validatingadmissionpolicies
                | Kind::Validatingadmissionpolicybindings,
            ),
        ) => {}
        (Some(namespace), Some(kind)) if !kind.cluster_scoped() => validate_namespace(namespace)?,
        // A custom resource's scope is only known from its CRD; it is checked at read time.
        (None, None) => {}
        (Some(namespace), None) => validate_namespace(namespace)?,
        _ => return Err(INVALID.into()),
    }
    Ok(kind)
}

fn api(client: Client, kind: Kind, namespace: Option<&str>) -> Api<DynamicObject> {
    let resource = ApiResource::from_gvk(&kind.gvk());
    match namespace {
        Some(namespace) => Api::namespaced_with(client, namespace, &resource),
        None => Api::all_with(client, &resource),
    }
}

/// The apiVersion and kind an object must declare to be the target.
#[derive(Debug, Clone)]
pub(crate) struct Identity {
    pub(crate) api_version: String,
    pub(crate) kind: String,
}

impl Identity {
    pub(crate) fn of(group: &str, version: &str, kind: &str) -> Self {
        Self {
            api_version: if group.is_empty() {
                version.to_string()
            } else {
                format!("{group}/{version}")
            },
            kind: kind.to_string(),
        }
    }

    pub(crate) fn catalog(kind: Kind) -> Self {
        let gvk = kind.gvk();
        Self::of(&gvk.group, &gvk.version, &gvk.kind)
    }
}

fn matches(value: &Value, target: &ResourceRef, identity: &Identity) -> bool {
    value.get("apiVersion").and_then(Value::as_str) == Some(identity.api_version.as_str())
        && value.get("kind").and_then(Value::as_str) == Some(identity.kind.as_str())
        && value.get("name").and_then(Value::as_str) == Some(target.name.as_str())
        && value.get("uid").and_then(Value::as_str) == Some(target.uid.as_str())
        && value
            .get("namespace")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            == target.namespace.as_deref()
}

/// The API of the target object: the catalog API, or, for a custom resource, the API the CRD and
/// discovery agree on, with the opened version still served and the reference's namespace matching
/// the CRD's scope. The identity is checked by the caller.
pub(crate) async fn target_api(
    client: Client,
    target: &ResourceRef,
    kind: Option<Kind>,
) -> Result<(Api<DynamicObject>, Identity), Failure> {
    match kind {
        Some(kind) => Ok((
            api(client, kind, target.namespace.as_deref()),
            Identity::catalog(kind),
        )),
        None => {
            // The CRD, then discovery, decide that this type still exists, still serves
            // the opened version and has the scope the reference claims.
            let (resolved, resource) = custom_resources::resolve_api(
                &client,
                &CustomTarget {
                    group: target.group.clone(),
                    plural: target.resource.clone(),
                },
                Some(&target.version),
                &target.connection_id,
            )
            .await?;
            let api = match (resolved.scope, target.namespace.as_deref()) {
                (custom_resources::CustomScope::Namespaced, Some(namespace)) => {
                    Api::namespaced_with(client, namespace, &resource)
                }
                (custom_resources::CustomScope::Cluster, None) => Api::all_with(client, &resource),
                _ => return Err(Failure::message(INVALID)),
            };
            Ok((
                api,
                Identity::of(&resolved.group, &resolved.version, &resolved.kind),
            ))
        }
    }
}

/// GET of the target object itself. The identity is checked by the caller.
pub(crate) async fn fetch_object(
    client: Client,
    target: &ResourceRef,
    kind: Option<Kind>,
) -> Result<(Value, Identity), Failure> {
    let (api, expected) = target_api(client, target, kind).await?;
    let object = call(KUBE_TIMEOUT, api.get(&target.name))
        .await
        .map_err(CallError::into_failure)?;
    let json = serde_json::to_value(object)
        .map_err(|_| Failure::message("Resposta de detalhe inválida."))?;
    Ok((json, expected))
}

/// The object must declare the target's apiVersion, kind, name, UID and namespace.
pub(crate) fn verify(
    object: &Value,
    target: &ResourceRef,
    expected: &Identity,
) -> Result<(), Failure> {
    let mut identity = object.get("metadata").cloned().unwrap_or(Value::Null);
    if let Some(identity) = identity.as_object_mut() {
        identity.insert("apiVersion".into(), object["apiVersion"].clone());
        identity.insert("kind".into(), object["kind"].clone());
    }
    if matches(&identity, target, expected) {
        Ok(())
    } else {
        Err(Failure::message(REPLACED))
    }
}

fn snapshot(
    object: Value,
    target: ResourceRef,
    expected: &Identity,
) -> Result<ResourceDetail, Failure> {
    verify(&object, &target, expected)?;
    let yaml = serde_saphyr::to_string(&object)
        .map_err(|_| Failure::message("Não foi possível gerar o YAML do recurso."))?;
    let gitops = gitops::marks(&object, &target.group, &expected.kind);
    Ok(ResourceDetail {
        gitops,
        reference: target,
        kind: expected.kind.clone(),
        containers: containers_of(&object),
        yaml,
        metadata: object["metadata"].clone(),
        conditions: object
            .pointer("/status/conditions")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        events: vec![],
        events_error: None,
        events_partial: false,
        revisions: vec![],
        revisions_error: None,
        revisions_partial: false,
    })
}

/// The Events of the target, found by the UID of the object they involve and kept only when
/// they describe exactly that object. The flag says the list was cut at the page size.
pub(crate) async fn list_events(
    client: Client,
    target: &ResourceRef,
    expected: &Identity,
) -> Result<(Vec<Value>, bool), Failure> {
    let resource = ApiResource::from_gvk(&kube::core::GroupVersionKind::gvk("", "v1", "Event"));
    let events: Api<DynamicObject> = match target.namespace.as_deref() {
        Some(namespace) => Api::namespaced_with(client, namespace, &resource),
        None => Api::all_with(client, &resource),
    };
    let list = call(
        KUBE_TIMEOUT,
        events.list(
            &ListParams::default()
                .limit(PAGE_SIZE)
                .fields(&format!("involvedObject.uid={}", target.uid)),
        ),
    )
    .await
    .map_err(CallError::into_failure)?;
    let partial = list.metadata.continue_.is_some_and(|s| !s.is_empty());
    let events = list
        .items
        .into_iter()
        .filter_map(|event| {
            let event = serde_json::to_value(event).ok()?;
            matches(&event["involvedObject"], target, expected).then_some(event)
        })
        .collect();
    Ok((events, partial))
}

async fn read(
    cache: &ClientCache,
    target: ResourceRef,
    kind: Option<Kind>,
) -> Result<ResourceDetail, Failure> {
    // A Helm release is read by metadata only, never as the Secret that records it.
    if kind == Some(Kind::Helmreleases) {
        return with_connection(cache, &target.connection_id, |client| {
            let target = &target;
            async move {
                let release = helm::detail(client, target).await?;
                Ok(ResourceDetail {
                    reference: target.clone(),
                    kind: "HelmRelease".into(),
                    containers: vec![],
                    yaml: release.yaml,
                    metadata: release.metadata,
                    conditions: vec![],
                    gitops: vec![],
                    events: vec![],
                    events_error: None,
                    events_partial: false,
                    revisions: release.revisions,
                    revisions_error: release.revisions_error,
                    revisions_partial: release.revisions_partial,
                })
            }
        })
        .await;
    }
    // GET failure aborts before Events; an Events RBAC/network failure preserves the detail.
    let (mut detail, expected) = with_connection(cache, &target.connection_id, |client| {
        let target = &target;
        async move {
            let (mut json, expected) = fetch_object(client, target, kind).await?;
            // The record of a Helm release is a Secret: whatever opens it, its payload (the chart
            // values) is dropped here and never reaches the screen.
            if kind == Some(Kind::Secrets) && helm::is_release_object(&json) {
                json = helm::without_payload(json);
            }
            Ok((snapshot(json, target.clone(), &expected)?, expected))
        }
    })
    .await?;
    // Secret content is loaded only by this explicit detail command. Never
    // follow associated resources or fetch event messages for sensitive objects.
    if kind == Some(Kind::Secrets) {
        return Ok(detail);
    }
    let events = with_connection(cache, &target.connection_id, |client| {
        let (target, expected) = (&target, &expected);
        async move { list_events(client, target, expected).await }
    })
    .await;
    match events {
        Ok((events, partial)) => {
            detail.events_partial = partial;
            detail.events = events;
        }
        Err(error) => detail.events_error = Some(error.message),
    }
    Ok(detail)
}

pub(crate) async fn load(
    cache: &ClientCache,
    target: ResourceRef,
) -> Result<ResourceDetail, String> {
    let kind = validate(&target)?;
    // Cover GET plus Events with one deadline and refuse a replaced connection at completion.
    let revision = cache
        .connections
        .snapshot(&target.connection_id)
        .map_err(|e| e.to_string())?
        .cache_key;
    let id = target.connection_id.clone();
    let result = within_context_deadline(CONTEXT_DEADLINE, &id, read(cache, target, kind)).await;
    cache.connections.ensure_current(&id, &revision)?;
    result.map_err(|error| error.message)
}

#[tauri::command]
pub(crate) async fn get_resource_detail(
    cache: State<'_, ClientCache>,
    queries: State<'_, query_control::Queries>,
    window: tauri::Window,
    ticket: query_control::Ticket,
    reference: ResourceRef,
) -> Result<ResourceDetail, String> {
    queries
        .run(window.label(), ticket, load(cache.inner(), reference))
        .await
}

#[cfg(test)]
#[path = "tests/resource_detail.rs"]
mod tests;
