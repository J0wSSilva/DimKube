//! Terminals that open already pointed at a target. The screen sends identities
//! only (a connection id, a namespace, a `ResourceRef`, a container name, a shell id); the backend
//! decides everything else:
//!
//! - a context or a namespace: a local shell whose `KUBECONFIG` is a private file with
//!   that one context (and the namespace fixed in it), removed with the session;
//! - a Deployment, StatefulSet, DaemonSet, ReplicaSet or Job: the backend picks a ready Pod among
//!   those the owner's UID controls (never by a similar name), then opens the Pod's exec
//!   through the same checks, which read the Pod again and need the same UID.
//!
//! A terminal is not read-only: the screen says so before anything is started.
use super::*;
use container_exec::{ExecRequest, open_exec};
use kubectl_run::TempKubeconfig;
use pty::{PtyHub, PtyPolicy};
use relations::{Selection, owned_by, selector};
use resources::ResourceRef;
use std::path::PathBuf;
use terminal::Lookup;

const NOT_A_CONTROLLER: &str = "O atalho de terminal por controlador só vale para Deployments, StatefulSets, DaemonSets, ReplicaSets e Jobs.";
const NO_SELECTOR: &str =
    "O seletor do recurso está ausente, vazio ou inválido: nenhum Pod foi procurado.";
const NO_READY_POD: &str = "Nenhum Pod pronto é controlado por este recurso. Nada foi aberto.";
const NO_READY_POD_CUT: &str = "A lista de Pods passou do limite e foi cortada, e nenhum Pod pronto apareceu nela. Nada foi aberto.";
const BAD_NAMESPACE: &str = "Nome de namespace inválido.";

// ---- context and namespace ---------------------------------------------------------------------

pub(crate) struct ScopedRequest<'a> {
    pub(crate) connection_id: &'a str,
    /// Fixed in the private kubeconfig when given.
    pub(crate) namespace: Option<&'a str>,
    /// An id from `terminal_shells`.
    pub(crate) shell: &'a str,
    pub(crate) rows: u16,
    pub(crate) cols: u16,
    /// Where the private kubeconfig goes; the system temporary directory when `None`.
    pub(crate) temp_root: Option<PathBuf>,
}

/// Opens a local shell whose `kubectl` reaches only the selected context. Anything refused here
/// starts nothing and leaves no file.
pub(crate) fn open_scoped(
    cache: &ClientCache,
    hub: &PtyHub,
    window: &str,
    lookup: &Lookup,
    request: &ScopedRequest<'_>,
    policy: PtyPolicy,
) -> Result<String, String> {
    if request
        .namespace
        .is_some_and(|namespace| !custom_resources::dns_label(namespace, 63))
    {
        return Err(BAD_NAMESPACE.into());
    }
    // The connection must be one the person trusted; this is also where the context is named.
    let snapshot = cache.connections.snapshot(request.connection_id)?;
    // The shell holds credentials that can change the cluster: protected and read-only contexts
    // refuse it.
    cache.connections.ensure_writable(request.connection_id)?;
    let mut shell =
        terminal::local_request(lookup, request.shell, None, request.rows, request.cols)?;
    let root = request.temp_root.clone().unwrap_or_else(std::env::temp_dir);
    let config = Arc::new(TempKubeconfig::create_scoped(
        &snapshot.config,
        &snapshot.context,
        request.namespace,
        &root,
    )?);
    // The user's own kubectl variables are gone; the only target left is the private file.
    shell.env_remove = container_exec::scrubbed();
    shell.env.push((
        "KUBECONFIG".into(),
        config.path().to_string_lossy().into_owned(),
    ));
    shell.env.push(("KUBECTL_KUBERC".into(), "false".into()));
    // The kubeconfig is tied to the session: removed when it is closed, when the connection is
    // replaced, and right away if the terminal cannot be opened (the guard is dropped with it).
    hub.open_with(
        window,
        &shell,
        policy,
        Some(Box::new(config)),
        Some((request.connection_id.to_string(), snapshot.cache_key)),
    )
}

// ---- controllers -------------------------------------------------------------------------------

/// A Pod is ready to be entered when it is running, not being deleted and reports `Ready`.
fn ready(pod: &Value) -> bool {
    pod.pointer("/metadata/deletionTimestamp").is_none()
        && pod.pointer("/status/phase").and_then(Value::as_str) == Some("Running")
        && pod
            .pointer("/status/conditions")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .any(|condition| {
                condition.get("type").and_then(Value::as_str) == Some("Ready")
                    && condition.get("status").and_then(Value::as_str) == Some("True")
            })
}

/// The container to enter: the one asked for, else the Pod's declared default, else the first. It
/// must be a container of the Pod proper and running.
fn pick_container(pod: &Value, requested: Option<&str>) -> Option<String> {
    let names: Vec<&str> = pod
        .pointer("/spec/containers")
        .and_then(Value::as_array)?
        .iter()
        .filter_map(|container| container.get("name").and_then(Value::as_str))
        .collect();
    let name = match requested {
        Some(name) => names.contains(&name).then_some(name)?,
        None => pod
            .pointer("/metadata/annotations")
            .and_then(|annotations| annotations.get("kubectl.kubernetes.io/default-container"))
            .and_then(Value::as_str)
            .filter(|name| names.contains(name))
            .or_else(|| names.first().copied())?,
    };
    container_exec::check_pod(pod, name)
        .is_ok()
        .then(|| name.to_string())
}

/// The ReplicaSets of a Deployment that still want Pods. `spec.replicas` unset means one.
fn active_set(set: &Value, deployment_uid: &str) -> Option<String> {
    if owned_by(set, deployment_uid) != Some(true) {
        return None;
    }
    let wanted = set
        .pointer("/spec/replicas")
        .and_then(Value::as_u64)
        .unwrap_or(1);
    let uid = set.pointer("/metadata/uid").and_then(Value::as_str)?;
    (wanted > 0 && relations::uid_ok(uid)).then(|| uid.to_string())
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Chosen {
    pub(crate) name: String,
    pub(crate) uid: String,
    pub(crate) container: String,
}

/// A ready Pod among `pods` that one of `owners` (UIDs) controls, with the container to enter. The
/// choice is repeatable: the oldest ready Pod, ties broken by name. A Pod that merely carries the
/// same labels or a similar name is not controlled by the owner and is never chosen.
pub(crate) fn select_pod(
    pods: &[Value],
    owners: &[String],
    container: Option<&str>,
) -> Option<Chosen> {
    let mut found: Vec<(String, Chosen)> = pods
        .iter()
        .filter(|pod| {
            owners
                .iter()
                .any(|owner| owned_by(pod, owner) == Some(true))
        })
        .filter(|pod| ready(pod))
        .filter_map(|pod| {
            let text = |pointer: &str| pod.pointer(pointer).and_then(Value::as_str);
            let name = text("/metadata/name").filter(|name| relations::name_ok(name))?;
            let uid = text("/metadata/uid").filter(|uid| relations::uid_ok(uid))?;
            let container = pick_container(pod, container)?;
            Some((
                text("/metadata/creationTimestamp")
                    .unwrap_or_default()
                    .to_string(),
                Chosen {
                    name: name.to_string(),
                    uid: uid.to_string(),
                    container,
                },
            ))
        })
        .collect();
    found.sort_by(|a, b| (&a.0, &a.1.name).cmp(&(&b.0, &b.1.name)));
    found.into_iter().next().map(|(_, chosen)| chosen)
}

async fn choose(
    client: Client,
    kind: Kind,
    reference: &ResourceRef,
    object: &Value,
    container: Option<&str>,
) -> Result<Chosen, Failure> {
    let labels = match object.pointer("/spec/selector").map(selector) {
        Some(Selection::Labels(labels)) => labels,
        _ => return Err(Failure::message(NO_SELECTOR)),
    };
    let namespace = reference.namespace.as_deref();
    let owners = if kind == Kind::Deployments {
        let (sets, _) =
            relations::list(&client, Kind::Replicasets, namespace, Some(&labels)).await?;
        sets.iter()
            .filter_map(|set| active_set(set, &reference.uid))
            .collect()
    } else {
        vec![reference.uid.clone()]
    };
    if owners.is_empty() {
        return Err(Failure::message(NO_READY_POD));
    }
    let (pods, cut) = relations::list(&client, Kind::Pods, namespace, Some(&labels)).await?;
    select_pod(&pods, &owners, container)
        .ok_or_else(|| Failure::message(if cut { NO_READY_POD_CUT } else { NO_READY_POD }))
}

pub(crate) struct WorkloadRequest<'a> {
    pub(crate) reference: &'a ResourceRef,
    pub(crate) container: Option<&'a str>,
    pub(crate) binary_path: Option<&'a str>,
    pub(crate) rows: u16,
    pub(crate) cols: u16,
    pub(crate) temp_root: Option<PathBuf>,
}

/// What was opened: the session and the Pod and container the backend picked.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenedWorkload {
    pub(crate) id: String,
    pub(crate) pod: String,
    pub(crate) container: String,
}

/// Reads the controller (its UID must be the opened one), picks a ready Pod it controls and opens
/// the Pod's shell. With no ready Pod nothing starts and no file is made.
pub(crate) async fn open_workload(
    cache: &ClientCache,
    hub: &PtyHub,
    window: &str,
    request: &WorkloadRequest<'_>,
    policy: PtyPolicy,
) -> Result<OpenedWorkload, String> {
    let reference = request.reference;
    let kind = match resource_detail::validate(reference)? {
        Some(
            kind @ (Kind::Deployments
            | Kind::Statefulsets
            | Kind::Daemonsets
            | Kind::Replicasets
            | Kind::Jobs),
        ) if reference.namespace.is_some() => kind,
        _ => return Err(NOT_A_CONTROLLER.into()),
    };
    if request
        .container
        .is_some_and(|name| !custom_resources::dns_label(name, 63))
    {
        return Err("Nome de container inválido.".into());
    }
    cache.connections.snapshot(&reference.connection_id)?;
    cache
        .connections
        .ensure_writable(&reference.connection_id)?;
    let id = reference.connection_id.clone();
    let wanted = request.container;
    let chosen = within_context_deadline(
        CONTEXT_DEADLINE,
        &id,
        with_connection(cache, &id, |client| async move {
            let (object, expected) =
                resource_detail::fetch_object(client.clone(), reference, Some(kind)).await?;
            resource_detail::verify(&object, reference, &expected)?;
            choose(client, kind, reference, &object, wanted).await
        }),
    )
    .await
    .map_err(|failure| failure.message)?;
    let pod = ResourceRef {
        connection_id: reference.connection_id.clone(),
        group: String::new(),
        version: "v1".into(),
        resource: "pods".into(),
        namespace: reference.namespace.clone(),
        name: chosen.name.clone(),
        uid: chosen.uid.clone(),
    };
    let session = open_exec(
        cache,
        hub,
        window,
        &ExecRequest {
            reference: &pod,
            container: &chosen.container,
            shell: "auto",
            command: None,
            binary_path: request.binary_path,
            rows: request.rows,
            cols: request.cols,
            temp_root: request.temp_root.clone(),
        },
        policy,
    )
    .await?;
    Ok(OpenedWorkload {
        id: session,
        pod: chosen.name,
        container: chosen.container,
    })
}

// Each argument is a distinct decision of the screen (which connection, namespace, shell, size).
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) fn terminal_open_scoped(
    cache: State<'_, ClientCache>,
    hub: State<'_, PtyHub>,
    window: tauri::Window,
    connection_id: String,
    namespace: Option<String>,
    shell: String,
    rows: u16,
    cols: u16,
) -> Result<String, String> {
    open_scoped(
        cache.inner(),
        &hub,
        window.label(),
        &Lookup::system(),
        &ScopedRequest {
            connection_id: &connection_id,
            namespace: namespace.as_deref(),
            shell: &shell,
            rows,
            cols,
            temp_root: None,
        },
        PtyPolicy::default(),
    )
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn terminal_open_workload(
    cache: State<'_, ClientCache>,
    hub: State<'_, PtyHub>,
    window: tauri::Window,
    reference: ResourceRef,
    container: Option<String>,
    binary_path: Option<String>,
    rows: u16,
    cols: u16,
) -> Result<OpenedWorkload, String> {
    open_workload(
        cache.inner(),
        &hub,
        window.label(),
        &WorkloadRequest {
            reference: &reference,
            container: container.as_deref(),
            binary_path: binary_path.as_deref(),
            rows,
            cols,
            temp_root: None,
        },
        PtyPolicy::default(),
    )
    .await
}

#[cfg(test)]
#[path = "tests/terminal_targets.rs"]
mod tests;
