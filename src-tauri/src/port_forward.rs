//! Port-forward of a Pod, or of a Service through one Pod that serves it. The tunnel is
//! made by the Kubernetes API itself (the `pods/portforward` subresource over WebSocket, through
//! `kube`), not by a `kubectl` process: no shell, no argument to quote, no kubeconfig written to
//! disk, and closing a session is dropping its tasks.
//!
//! What is bound is decided here, never by the screen: only `127.0.0.1` or `::1`, on a port the
//! system confirms is free (on Windows exclusively, so no other program can share it). The target
//! is the Pod found by UID: a Service is resolved to one ready Pod through its EndpointSlices, and
//! every connection checks that Pod's UID again before it is tunnelled, so a Pod recreated under
//! the same name ends the session instead of silently receiving the traffic. A session belongs to
//! the window that opened it and ends with it, with the app, or when its connection is replaced.
//!
//! Managing sessions: a session that lost its Pod or was stopped is never revived by
//! itself. The user asks to reconnect, the target is read again, the Pod that would receive the
//! traffic is shown with its UID and the user confirms that UID; only then a brand new session is
//! made (new id, zeroed counters, nothing inherited), on the previous local port if it is free and
//! on the one the user chose otherwise. What went wrong in a live session carries a typed `issue`
//! so the screen can offer the action that fits, and a deliberate probe retries the access.
use super::*;
use crate::preferences::PreferencesStore;
use crate::saved_forwards::{SavedForward, SavedKind};
use k8s_openapi::api::core::v1::Pod;
use kube::core::ApiResource;
use loopback::bind_loopback;
use resource_apply::clean;
use resources::ResourceRef;
use serde::Deserialize;
use std::net::IpAddr;
use std::sync::atomic::AtomicU32;
use tauri::async_runtime::JoinHandle;
use tokio::net::TcpStream;
use tokio::sync::watch;
use tokio::task::JoinSet;

/// Sessions open at once in the app.
pub(crate) const MAX_SESSIONS: usize = 16;
/// Connections tunnelled at once by one session; one more is closed at once and counted.
pub(crate) const MAX_CONNECTIONS: u32 = 32;
const MAX_PORT_CHOICES: usize = 64;
const UNKNOWN: &str = "Port-forward desconhecido ou já encerrado.";
const NOT_FORWARDABLE: &str = "O port-forward só está disponível para Pods e Services.";
const CHANGED: &str =
    "O port-forward foi encerrado porque a conexão mudou (recarregada, importada ou renovada).";
const WINDOW_GONE: &str = "O port-forward foi encerrado.";
const STILL_SEARCHING: &str =
    "Este port-forward está procurando outro Pod pronto do Service. Tente de novo em instantes.";
const STILL_LISTENING: &str = "Este port-forward ainda está ativo. Encerre-o antes de reconectar.";
/// How long a probe waits for the cluster to refuse the connection it made.
const PROBE_WAIT: Duration = Duration::from_millis(1500);
const NEEDS_WEBSOCKET: &str = "O cluster não aceitou o túnel de port-forward por WebSocket. Ele exige Kubernetes 1.30 ou mais novo e um proxy/VPN que permita WebSocket até o servidor da API.";

/// The only addresses a session may bind. Anything else is refused when the request is read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
pub(crate) enum Loopback {
    #[serde(rename = "127.0.0.1")]
    V4,
    #[serde(rename = "::1")]
    V6,
}

impl Loopback {
    pub(crate) fn text(self) -> &'static str {
        match self {
            Loopback::V4 => "127.0.0.1",
            Loopback::V6 => "::1",
        }
    }

    pub(crate) fn ip(self) -> IpAddr {
        match self {
            Loopback::V4 => IpAddr::V4(std::net::Ipv4Addr::LOCALHOST),
            Loopback::V6 => IpAddr::V6(std::net::Ipv6Addr::LOCALHOST),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ForwardState {
    /// The port is bound and connections are tunnelled.
    Listening,
    /// A followed Service lost its Pod and is looking for another ready one, with a limit of
    /// attempts. The port stays bound; connections made meanwhile are closed at once.
    Searching,
    /// The Pod it was opened for is gone or is another Pod now: nothing is bound any more.
    TargetLost,
    /// Ended: closed, or the connection it depends on was replaced.
    Stopped,
}

impl ForwardState {
    /// Whether the session still holds its local port.
    fn is_live(self) -> bool {
        matches!(self, ForwardState::Listening | ForwardState::Searching)
    }
}

/// What kind of problem a live session last had, so the screen can offer the action that fits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Issue {
    /// The identity may not use `pods/portforward` (HTTP 403).
    Denied,
    /// The cluster did not accept the credentials (HTTP 401).
    Unauthorized,
    /// The tunnel by WebSocket was not accepted (old cluster, proxy or VPN).
    Websocket,
    /// The program in the Pod refused the connection or the cluster cut the port.
    Refused,
    /// More simultaneous connections than the session carries.
    Limit,
    /// The cluster did not answer in time.
    Timeout,
    Other,
}

fn issue_of(failure: &Failure) -> Issue {
    if failure.denied {
        Issue::Denied
    } else if failure.unauthorized {
        Issue::Unauthorized
    } else if failure.message.starts_with(NEEDS_WEBSOCKET) {
        Issue::Websocket
    } else if failure.message.starts_with("Tempo limite") {
        Issue::Timeout
    } else {
        Issue::Other
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PortChoice {
    pub(crate) name: Option<String>,
    pub(crate) port: u16,
    pub(crate) protocol: String,
    /// Pods: the container that declares it. Services: the `targetPort` as declared.
    pub(crate) target: Option<String>,
    /// Services only: how many ready Pods serve this port right now.
    pub(crate) endpoints: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ForwardPlan {
    pub(crate) kind: &'static str,
    pub(crate) ports: Vec<PortChoice>,
    /// The Pod that would receive the traffic (the Pod itself, or the first ready Pod of a Service).
    pub(crate) pod: Option<String>,
    /// Why nothing can be forwarded from this target now, if so.
    pub(crate) problem: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ForwardInfo {
    pub(crate) id: String,
    pub(crate) reference: ResourceRef,
    pub(crate) kind: &'static str,
    pub(crate) pod: String,
    /// The UID of that Pod: the identity the session is bound to.
    pub(crate) pod_uid: String,
    pub(crate) remote_port: u16,
    pub(crate) service_port: Option<u16>,
    pub(crate) address: &'static str,
    pub(crate) local_port: u16,
    pub(crate) state: ForwardState,
    /// The last thing that went wrong, or why the session ended.
    pub(crate) message: Option<String>,
    /// The kind of the last problem of a live session (none once it ended or after a good probe).
    pub(crate) issue: Option<Issue>,
    pub(crate) active: u32,
    pub(crate) total: u64,
    pub(crate) failed: u64,
    pub(crate) bytes_in: u64,
    pub(crate) bytes_out: u64,
    /// A Service that moves to another ready Pod when its Pod is gone. A Pod is never followed.
    pub(crate) follow: bool,
    /// How many times the session moved to another Pod (all of them, not only the kept ones).
    pub(crate) switches: u32,
    /// The latest moves, oldest first: every one says from which Pod to which, when and why.
    pub(crate) history: Vec<Switch>,
}

/// One move of a followed Service from a Pod to another. Nothing moves without leaving this.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Switch {
    /// Unix time in seconds.
    pub(crate) at: u64,
    pub(crate) from_pod: String,
    pub(crate) from_uid: String,
    pub(crate) to_pod: String,
    pub(crate) to_uid: String,
    pub(crate) reason: String,
    #[serde(skip)]
    when: std::time::Instant,
}

/// What reconnecting a session that ended would do, read from the cluster now. Nothing is bound.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReconnectPlan {
    pub(crate) id: String,
    pub(crate) kind: &'static str,
    /// The Pod that would receive the traffic, and its UID: what the user confirms.
    pub(crate) pod: String,
    pub(crate) pod_uid: String,
    pub(crate) previous_pod: String,
    pub(crate) previous_pod_uid: String,
    /// Whether it is the very Pod the session was opened for.
    pub(crate) same_pod: bool,
    pub(crate) remote_port: u16,
    pub(crate) service_port: Option<u16>,
    pub(crate) address: &'static str,
    pub(crate) previous_local_port: u16,
    /// Whether that local port can be taken right now; if not, another has to be chosen.
    pub(crate) previous_port_free: bool,
}

/// What `reconnect` asks for: the session, the Pod UID the user confirmed and the local port
/// (`0` lets the system choose; the previous one is offered by the screen, never assumed).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReconnectRequest {
    pub(crate) id: String,
    pub(crate) pod_uid: String,
    pub(crate) local_port: u16,
}

/// What a deliberate retry of the access found.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProbeOutcome {
    pub(crate) ok: bool,
    pub(crate) message: String,
    pub(crate) forward: ForwardInfo,
}

/// What `open` asks for.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OpenRequest {
    pub(crate) reference: ResourceRef,
    /// The container port of a Pod, or the port a Service declares.
    pub(crate) remote_port: u16,
    /// `0` lets the system choose a free port.
    pub(crate) local_port: u16,
    pub(crate) address: Loopback,
    /// Follow a Service to another ready Pod when its Pod is gone. Only a Service can ask for it.
    #[serde(default)]
    pub(crate) follow: bool,
}

fn text(value: &Value, pointer: &str) -> Option<String> {
    value.pointer(pointer)?.as_str().map(str::to_string)
}

fn port_number(value: Option<&Value>) -> Option<u16> {
    u16::try_from(value?.as_u64()?)
        .ok()
        .filter(|port| *port > 0)
}

fn protocol(entry: &Value) -> String {
    text(entry, "/protocol").unwrap_or_else(|| "TCP".into())
}

/// Ports the containers of a Pod declare (informational: any port can be forwarded).
pub(crate) fn pod_ports(pod: &Value) -> Vec<PortChoice> {
    let mut choices: Vec<PortChoice> = vec![];
    for container in pod
        .pointer("/spec/containers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let owner = text(container, "/name");
        for entry in container
            .get("ports")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(port) = port_number(entry.get("containerPort")) else {
                continue;
            };
            let protocol = protocol(entry);
            if choices
                .iter()
                .any(|known| known.port == port && known.protocol == protocol)
            {
                continue;
            }
            choices.push(PortChoice {
                name: text(entry, "/name").map(|name| clean(&name)),
                port,
                protocol,
                target: owner.as_deref().map(clean),
                endpoints: None,
            });
        }
    }
    choices.truncate(MAX_PORT_CHOICES);
    choices
}

/// Ports a Service declares, without the endpoint counts.
pub(crate) fn service_ports(service: &Value) -> Vec<PortChoice> {
    service
        .pointer("/spec/ports")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let target = match entry.get("targetPort") {
                Some(Value::Number(number)) => Some(number.to_string()),
                Some(Value::String(name)) => Some(clean(name)),
                _ => None,
            };
            Some(PortChoice {
                name: text(entry, "/name").map(|name| clean(&name)),
                port: port_number(entry.get("port"))?,
                protocol: protocol(entry),
                target,
                endpoints: None,
            })
        })
        .take(MAX_PORT_CHOICES)
        .collect()
}

/// Whether a Pod can receive a tunnel at all: running and not on its way out.
pub(crate) fn check_pod_running(pod: &Value) -> Result<(), String> {
    if pod.pointer("/metadata/deletionTimestamp").is_some() {
        return Err("O Pod está sendo excluído.".into());
    }
    if pod.pointer("/spec/os/name").and_then(Value::as_str) == Some("windows") {
        return Err("Pods Windows não aceitam port-forward.".into());
    }
    let phase = pod
        .pointer("/status/phase")
        .and_then(Value::as_str)
        .unwrap_or("desconhecida");
    if phase != "Running" {
        return Err(format!(
            "O Pod não está em execução (fase {}).",
            clean(phase)
        ));
    }
    Ok(())
}

/// A ready Pod behind a Service port, as the EndpointSlices describe it.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Endpoint {
    pub(crate) pod: String,
    pub(crate) uid: String,
    /// The port in the Pod that the Service port resolved to (a named `targetPort` included).
    pub(crate) port: u16,
}

/// The ready Pods that serve `service_port` of a Service in `namespace`, sorted by name so the
/// choice is the same every time. Not ready, terminating, not backed by a Pod of this namespace, or
/// without the port (by name and TCP) are left out.
pub(crate) fn ready_endpoints(
    slices: &[Value],
    service_port: &PortChoice,
    namespace: &str,
) -> Vec<Endpoint> {
    let wanted = service_port.name.as_deref().unwrap_or("");
    let mut found: Vec<Endpoint> = vec![];
    for slice in slices {
        let port = slice
            .get("ports")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .find(|entry| {
                text(entry, "/name").unwrap_or_default() == wanted && protocol(entry) == "TCP"
            })
            .and_then(|entry| port_number(entry.get("port")));
        let Some(port) = port else { continue };
        for endpoint in slice
            .get("endpoints")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            // An absent `ready` means ready, as the API defines it.
            let ready = endpoint
                .pointer("/conditions/ready")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let terminating = endpoint
                .pointer("/conditions/terminating")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let reference = endpoint.get("targetRef");
            let from_pod = reference.and_then(|r| text(r, "/kind")).as_deref() == Some("Pod");
            let same_namespace = reference
                .and_then(|r| text(r, "/namespace"))
                .is_none_or(|found| found == namespace);
            let (Some(pod), Some(uid)) = (
                reference.and_then(|r| text(r, "/name")),
                reference.and_then(|r| text(r, "/uid")),
            ) else {
                continue;
            };
            if !ready
                || terminating
                || !from_pod
                || !same_namespace
                || !custom_resources::dns_label(&pod, 253)
            {
                continue;
            }
            let endpoint = Endpoint { pod, uid, port };
            if !found.iter().any(|known| known.uid == endpoint.uid) {
                found.push(endpoint);
            }
        }
    }
    found.sort();
    found
}

/// What resolving a target ended with: the Pod (by UID) and the port in it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Resolved {
    kind: &'static str,
    pod: String,
    pod_uid: String,
    remote_port: u16,
    service_port: Option<u16>,
}

async fn fetch_pod(client: Client, namespace: &str, name: &str) -> Result<Value, Failure> {
    let pods: Api<Pod> = Api::namespaced(client, namespace);
    match call(KUBE_TIMEOUT, pods.get(name)).await {
        Ok(pod) => {
            serde_json::to_value(pod).map_err(|_| Failure::message("Resposta de Pod inválida."))
        }
        Err(CallError::Kube(kube::Error::Api(status))) if status.code == 404 => {
            Err(Failure::message("O Pod não existe mais."))
        }
        Err(error) => Err(error.into_failure()),
    }
}

async fn slices_of(
    client: Client,
    namespace: &str,
    service: &str,
) -> Result<(Vec<Value>, bool), Failure> {
    let resource = ApiResource::from_gvk(&Kind::Endpointslices.gvk());
    let api: Api<DynamicObject> = Api::namespaced_with(client, namespace, &resource);
    let list = call(
        KUBE_TIMEOUT,
        api.list(
            &ListParams::default()
                .limit(PAGE_SIZE)
                .labels(&format!("kubernetes.io/service-name={service}")),
        ),
    )
    .await
    .map_err(CallError::into_failure)?;
    let partial = list.metadata.continue_.is_some_and(|next| !next.is_empty());
    let items = list
        .items
        .into_iter()
        .filter_map(|item| serde_json::to_value(item).ok())
        .collect();
    Ok((items, partial))
}

fn namespace_of(reference: &ResourceRef) -> Result<&str, Failure> {
    reference
        .namespace
        .as_deref()
        .ok_or_else(|| Failure::message(NOT_FORWARDABLE))
}

fn service_problem(service: &Value) -> Option<String> {
    if service.pointer("/spec/type").and_then(Value::as_str) == Some("ExternalName") {
        return Some(
            "Service ExternalName aponta para um nome DNS, não para Pods: não há o que encaminhar."
                .into(),
        );
    }
    if service_ports(service).is_empty() {
        return Some("O Service não declara portas.".into());
    }
    None
}

/// Reads the target and says what could be forwarded from it. Cluster problems are part of the
/// answer (`problem`); only an unusable reference or connection is an error.
pub(crate) async fn inspect(
    client: Client,
    reference: &ResourceRef,
    kind: Kind,
) -> Result<ForwardPlan, Failure> {
    let namespace = namespace_of(reference)?;
    let (object, expected) =
        resource_detail::fetch_object(client.clone(), reference, Some(kind)).await?;
    resource_detail::verify(&object, reference, &expected)?;
    if kind == Kind::Pods {
        let problem = check_pod_running(&object).err();
        return Ok(ForwardPlan {
            kind: "pod",
            ports: pod_ports(&object),
            pod: Some(reference.name.clone()),
            problem,
        });
    }
    let mut ports = service_ports(&object);
    let mut problem = service_problem(&object);
    let mut pod = None;
    if problem.is_none() {
        let (slices, partial) = slices_of(client, namespace, &reference.name).await?;
        for port in &mut ports {
            let ready = ready_endpoints(&slices, port, namespace);
            port.endpoints = Some(u32::try_from(ready.len()).unwrap_or(u32::MAX));
            if pod.is_none() {
                pod = ready.first().map(|endpoint| endpoint.pod.clone());
            }
        }
        if pod.is_none() {
            problem = Some(no_endpoints(partial));
        }
    }
    Ok(ForwardPlan {
        kind: "service",
        ports,
        pod,
        problem,
    })
}

fn no_endpoints(partial: bool) -> String {
    let mut message = "O Service não tem endpoints prontos: nenhum Pod pronto o atende. Confira o seletor, a prontidão (readiness) dos Pods e as portas.".to_string();
    if partial {
        message.push_str(" A lista de EndpointSlices foi cortada no limite de uma página.");
    }
    message
}

/// Decides the Pod and the port a session will use. A Pod is checked and used as it is; a Service
/// is resolved to its first ready Pod (by name) for the chosen Service port, and that Pod is read
/// and must be the one the EndpointSlice names (same UID) and be running.
pub(crate) async fn resolve(
    client: Client,
    reference: &ResourceRef,
    kind: Kind,
    port: u16,
) -> Result<Resolved, Failure> {
    let namespace = namespace_of(reference)?;
    let (object, expected) =
        resource_detail::fetch_object(client.clone(), reference, Some(kind)).await?;
    resource_detail::verify(&object, reference, &expected)?;
    if kind == Kind::Pods {
        check_pod_running(&object).map_err(Failure::message)?;
        return Ok(Resolved {
            kind: "pod",
            pod: reference.name.clone(),
            pod_uid: reference.uid.clone(),
            remote_port: port,
            service_port: None,
        });
    }
    if let Some(problem) = service_problem(&object) {
        return Err(Failure::message(problem));
    }
    let ports = service_ports(&object);
    let Some(chosen) = ports.iter().find(|candidate| candidate.port == port) else {
        let declared: Vec<String> = ports.iter().map(|p| p.port.to_string()).collect();
        return Err(Failure::message(format!(
            "O Service não declara a porta {port}. Portas declaradas: {}.",
            declared.join(", ")
        )));
    };
    if chosen.protocol != "TCP" {
        return Err(Failure::message(format!(
            "A porta {port} do Service usa {}: o port-forward só encaminha TCP.",
            chosen.protocol
        )));
    }
    let (slices, partial) = slices_of(client.clone(), namespace, &reference.name).await?;
    let endpoint = ready_endpoints(&slices, chosen, namespace)
        .into_iter()
        .next()
        .ok_or_else(|| Failure::message(no_endpoints(partial)))?;
    let pod = fetch_pod(client, namespace, &endpoint.pod).await?;
    if text(&pod, "/metadata/uid").as_deref() != Some(endpoint.uid.as_str()) {
        return Err(Failure::message(
            "O Pod do endpoint foi recriado depois de listado. Tente novamente.",
        ));
    }
    check_pod_running(&pod).map_err(Failure::message)?;
    Ok(Resolved {
        kind: "service",
        pod: endpoint.pod,
        pod_uid: endpoint.uid,
        remote_port: endpoint.port,
        service_port: Some(port),
    })
}

/// How a request for the tunnel failed, in fixed words: library text can carry URLs.
///
/// The cluster can refuse the upgrade in two shapes, depending on the client library: an `Api`
/// status (every 4xx/5xx, since kube 5) or a "protocol switch" error (a response that is not 101,
/// as before). Both mean the same for the user, so they share one mapping by HTTP code.
fn tunnel_failure(error: &kube::Error) -> Failure {
    match error {
        kube::Error::Api(status) if status.code == 401 => {
            Failure::unauthorized(describe_client_error(error))
        }
        kube::Error::Api(status) => refused_tunnel(status.code),
        kube::Error::UpgradeConnection(kube::client::UpgradeConnectionError::ProtocolSwitch(
            code,
        )) => refused_tunnel(code.as_u16()),
        kube::Error::UpgradeConnection(_) => Failure::message(NEEDS_WEBSOCKET),
        other => Failure::message(describe_client_error(other)),
    }
}

/// The words for a tunnel the cluster answered with an HTTP code other than 101.
fn refused_tunnel(code: u16) -> Failure {
    match code {
        403 => Failure::denied(
            "Acesso negado pelo cluster (HTTP 403): a identidade precisa da permissão `create` em `pods/portforward`.",
        ),
        401 => Failure::unauthorized(
            "Autenticação recusada pelo cluster (HTTP 401). Confira suas credenciais ou o login do provedor e use Renovar autenticação.",
        ),
        404 => Failure::message(
            "O cluster respondeu HTTP 404 ao túnel: o Pod não existe mais ou o servidor não oferece port-forward por WebSocket.",
        ),
        code => Failure::message(format!("{NEEDS_WEBSOCKET} (HTTP {code})")),
    }
}

/// Why the Pod a session works through can not be used any more.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Lost {
    Gone,
    Replaced,
    Deleting,
}

impl Lost {
    /// What a session pinned to the Pod says when it ends because of it.
    fn ends(self) -> &'static str {
        match self {
            Lost::Gone => "O Pod não existe mais. O port-forward foi encerrado.",
            Lost::Replaced => {
                "O Pod foi recriado: o nome existe, mas é outro Pod (UID diferente). O port-forward foi encerrado em vez de redirecionar o tráfego. Abra o recurso e crie outro port-forward."
            }
            Lost::Deleting => "O Pod está sendo excluído. O port-forward foi encerrado.",
        }
    }

    /// What the history of a followed Service says about the Pod it moved away from.
    fn reason(self) -> &'static str {
        match self {
            Lost::Gone => "O Pod deixou de existir.",
            Lost::Replaced => "O Pod foi recriado com o mesmo nome (outro UID).",
            Lost::Deleting => "O Pod estava sendo excluído.",
        }
    }
}

/// The Pod a session was opened for is gone or replaced.
enum Remote {
    Lost(Lost),
    Failed(Issue, String),
}

/// How hard a followed Service looks for another Pod, and when it gives up. Every number is a
/// limit: nothing here loops without an end.
#[derive(Debug, Clone, Copy)]
pub(crate) struct FollowPolicy {
    /// Looks for another Pod this many times, then the session ends as `target-lost`.
    attempts: u32,
    /// The wait before the second try; it doubles each time up to `cap`.
    base: Duration,
    cap: Duration,
    /// More than this many moves inside `window` ends the session: the Service is flapping.
    burst: usize,
    window: Duration,
}

impl Default for FollowPolicy {
    fn default() -> Self {
        Self {
            attempts: 5,
            base: Duration::from_millis(500),
            cap: Duration::from_secs(8),
            burst: 5,
            window: Duration::from_secs(60),
        }
    }
}

impl FollowPolicy {
    /// The wait before try number `attempt` (counting from 0; the first try waits for nothing).
    fn wait(&self, attempt: u32) -> Duration {
        if attempt == 0 {
            return Duration::ZERO;
        }
        let factor = 1u32 << (attempt - 1).min(16);
        self.base.saturating_mul(factor).min(self.cap)
    }
}

/// How many moves of a followed Service are kept for the screen.
const MAX_HISTORY: usize = 10;

struct Counters {
    active: AtomicU32,
    total: AtomicU64,
    failed: AtomicU64,
    bytes_in: AtomicU64,
    bytes_out: AtomicU64,
}

struct Live {
    state: ForwardState,
    message: Option<String>,
    issue: Option<Issue>,
}

struct Session {
    id: String,
    reference: ResourceRef,
    connection: String,
    /// The Pod and the port in use. Fixed for a Pod and for a Service that is not followed; a
    /// followed Service changes it, and only through [`Session::switch_to`].
    resolved: Mutex<Resolved>,
    follow: bool,
    policy: FollowPolicy,
    switches: AtomicU32,
    history: Mutex<Vec<Switch>>,
    /// One search for another Pod at a time, however many connections lost the Pod.
    search: tokio::sync::Mutex<()>,
    address: Loopback,
    local_port: u16,
    live: Mutex<Live>,
    counters: Counters,
    stop: watch::Sender<bool>,
    task: Mutex<Option<JoinHandle<()>>>,
}

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn unix_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

impl Session {
    fn resolved(&self) -> Resolved {
        locked(&self.resolved).clone()
    }

    fn info(&self) -> ForwardInfo {
        let live = locked(&self.live);
        let counters = &self.counters;
        let resolved = self.resolved();
        ForwardInfo {
            id: self.id.clone(),
            reference: self.reference.clone(),
            kind: resolved.kind,
            pod: resolved.pod,
            pod_uid: resolved.pod_uid,
            remote_port: resolved.remote_port,
            service_port: resolved.service_port,
            follow: self.follow,
            switches: self.switches.load(Ordering::Relaxed),
            history: locked(&self.history).clone(),
            address: self.address.text(),
            local_port: self.local_port,
            state: live.state,
            message: live.message.clone(),
            issue: live.issue,
            active: counters.active.load(Ordering::Relaxed),
            total: counters.total.load(Ordering::Relaxed),
            failed: counters.failed.load(Ordering::Relaxed),
            bytes_in: counters.bytes_in.load(Ordering::Relaxed),
            bytes_out: counters.bytes_out.load(Ordering::Relaxed),
        }
    }

    fn state(&self) -> ForwardState {
        locked(&self.live).state
    }

    /// A connection that could not be tunnelled: counted and remembered, the session goes on.
    fn fail(&self, issue: Issue, message: String) {
        self.counters.failed.fetch_add(1, Ordering::Relaxed);
        self.note(issue, message);
    }

    /// Remembers a problem without counting a connection (a probe is not a connection of the user).
    fn note(&self, issue: Issue, message: String) {
        let mut live = locked(&self.live);
        if live.state == ForwardState::Listening {
            live.message = Some(message);
            live.issue = Some(issue);
        }
    }

    /// A probe opened the tunnel and was not refused: the last problem is outdated.
    fn recovered(&self) {
        let mut live = locked(&self.live);
        if live.state == ForwardState::Listening {
            live.message = None;
            live.issue = None;
        }
    }

    /// The Pod is gone or another one: the port is released and nothing is redirected.
    fn lose(&self, message: String) {
        {
            let mut live = locked(&self.live);
            if !live.state.is_live() {
                return;
            }
            live.state = ForwardState::TargetLost;
            live.message = Some(message);
            live.issue = None;
        }
        self.counters.failed.fetch_add(1, Ordering::Relaxed);
        let _ = self.stop.send(true);
    }

    /// A followed Service lost its Pod: the search for another one begins. Only a session that is
    /// serving enters it, and only one search runs at a time.
    fn begin_search(&self, lost: Lost) -> bool {
        let mut live = locked(&self.live);
        if live.state != ForwardState::Listening {
            return live.state == ForwardState::Searching;
        }
        live.state = ForwardState::Searching;
        live.message = Some(format!(
            "{} Procurando outro Pod pronto deste Service.",
            lost.reason()
        ));
        live.issue = None;
        true
    }

    /// The search ended without a move and without losing the target (the context was blocked, or
    /// the identity may not read): the session serves again, with the reason on it.
    fn resume(&self, issue: Issue, message: String) {
        let mut live = locked(&self.live);
        if live.state == ForwardState::Searching {
            live.state = ForwardState::Listening;
            live.message = Some(message);
            live.issue = Some(issue);
        }
    }

    /// Moves a followed Service to `next`, a Pod that was just resolved and read (UID checked) and
    /// that is not the one given up. The move is written down with its reason before the session
    /// serves again. Refused (`false`) when the session is no longer searching, or when it has
    /// already moved too many times in the window: a Service that flaps is not followed forever.
    fn switch_to(&self, next: Resolved, lost: Lost) -> bool {
        let mut live = locked(&self.live);
        if live.state != ForwardState::Searching {
            return false;
        }
        let from = self.resolved();
        let mut history = locked(&self.history);
        let recent = history
            .iter()
            .filter(|switch| switch.when.elapsed() <= self.policy.window)
            .count();
        if recent >= self.policy.burst {
            return false;
        }
        history.push(Switch {
            at: unix_seconds(),
            from_pod: from.pod,
            from_uid: from.pod_uid,
            to_pod: next.pod.clone(),
            to_uid: next.pod_uid.clone(),
            reason: lost.reason().to_string(),
            when: std::time::Instant::now(),
        });
        if history.len() > MAX_HISTORY {
            history.remove(0);
        }
        drop(history);
        self.switches.fetch_add(1, Ordering::Relaxed);
        *locked(&self.resolved) = next;
        live.state = ForwardState::Listening;
        live.message = None;
        live.issue = None;
        true
    }

    /// Waits, unless the session is stopped meanwhile (`false`).
    async fn pause(&self, wait: Duration) -> bool {
        let mut stop = self.stop.subscribe();
        if *stop.borrow() {
            return false;
        }
        tokio::select! {
            () = tokio::time::sleep(wait) => true,
            _ = stop.changed() => false,
        }
    }

    /// Ends the session, keeping the first reason it was given.
    fn end(&self, message: &str) {
        {
            let mut live = locked(&self.live);
            if live.state.is_live() {
                live.state = ForwardState::Stopped;
                live.message = Some(message.to_string());
                live.issue = None;
            }
        }
        let _ = self.stop.send(true);
    }

    /// Ends the session and waits until its port is free again.
    async fn finish(&self, message: &str) {
        self.end(message);
        let task = locked(&self.task).take();
        if let Some(task) = task
            && tokio::time::timeout(Duration::from_secs(5), task)
                .await
                .is_err()
        {
            // Never reached in practice: the loop only waits on the stop signal and on accept.
        }
    }

    /// Ends the session without waiting (windows and the app closing).
    fn abort(&self, message: &str) {
        self.end(message);
        if let Some(task) = locked(&self.task).take() {
            task.abort();
        }
    }
}

struct ActiveGuard(Arc<Session>);

impl Drop for ActiveGuard {
    fn drop(&mut self) {
        self.0.counters.active.fetch_sub(1, Ordering::Relaxed);
    }
}

/// Opens one tunnel to the Pod the session works through now, and says which Pod and port that was.
async fn open_tunnel(
    session: &Session,
    cache: &ClientCache,
) -> Result<(kube::api::Portforwarder, Resolved), Remote> {
    // The mark of the context can change after the forward was opened: every new tunnel (a local
    // connection or a probe) asks again, so a forward opened before the mark stops carrying traffic
    // while the context is protected or read-only, and goes on when it is unlocked.
    if let Err(message) = cache.connections.ensure_writable(&session.connection) {
        return Err(Remote::Failed(Issue::Other, message));
    }
    let namespace = session.reference.namespace.clone().unwrap_or_default();
    let target = session.resolved();
    let (pod, uid, port) = (
        target.pod.clone(),
        target.pod_uid.clone(),
        target.remote_port,
    );
    let outcome = within_context_deadline(
        CONTEXT_DEADLINE,
        "o Pod do port-forward",
        with_stream_connection(cache, &session.connection, |client| {
            let (namespace, pod, uid) = (namespace.clone(), pod.clone(), uid.clone());
            async move {
                let pods: Api<Pod> = Api::namespaced(client, &namespace);
                match call(KUBE_TIMEOUT, pods.get_metadata(&pod)).await {
                    Ok(meta) => {
                        let same = meta.metadata.uid.as_deref() == Some(uid.as_str());
                        if !same {
                            return Ok(Err(Lost::Replaced));
                        }
                        if meta.metadata.deletion_timestamp.is_some() {
                            return Ok(Err(Lost::Deleting));
                        }
                    }
                    Err(CallError::Kube(kube::Error::Api(status))) if status.code == 404 => {
                        return Ok(Err(Lost::Gone));
                    }
                    Err(error) => return Err(error.into_failure()),
                }
                match tokio::time::timeout(KUBE_TIMEOUT, pods.portforward(&pod, &[port])).await {
                    Ok(Ok(forwarder)) => Ok(Ok(forwarder)),
                    Ok(Err(error)) => Err(tunnel_failure(&error)),
                    Err(_) => Err(Failure::message(format!(
                        "Tempo limite de {} s ao abrir o túnel.",
                        KUBE_TIMEOUT.as_secs()
                    ))),
                }
            }
        }),
    )
    .await;
    match outcome {
        Ok(Ok(forwarder)) => Ok((forwarder, target)),
        Ok(Err(lost)) => Err(Remote::Lost(lost)),
        Err(failure) => Err(Remote::Failed(issue_of(&failure), clean(&failure.message))),
    }
}

/// Reads the Service again and says which ready Pod would serve its port now.
async fn find_pod(session: &Session, cache: &ClientCache) -> Result<Resolved, Failure> {
    let reference = &session.reference;
    let port = session
        .resolved()
        .service_port
        .ok_or_else(|| Failure::message(NOT_FORWARDABLE))?;
    within_context_deadline(
        CONTEXT_DEADLINE,
        &session.connection,
        with_connection(cache, &session.connection, |client| async move {
            resolve(client, reference, Kind::Services, port).await
        }),
    )
    .await
}

/// What a followed Service does when the Pod it works through is gone: looks for another ready Pod
/// of the same Service (same Service UID, same port, UID of the Pod read back), with a limit of
/// attempts, a wait that doubles between them and an end. `true` means the session moved (or
/// another connection moved it already): try the tunnel again. `false` means this connection is
/// given up, and the session says why: `target-lost` after the last attempt, or serving again with
/// the reason on it when the context was blocked meanwhile or the identity may not read.
async fn follow(session: &Session, cache: &ClientCache, lost: Lost, seen_uid: &str) -> bool {
    let _turn = session.search.lock().await;
    if session.resolved().pod_uid != seen_uid {
        // Another connection moved the session while this one waited its turn.
        return session.state().is_live();
    }
    if !session.begin_search(lost) {
        return false;
    }
    let policy = session.policy;
    let mut last = String::new();
    for attempt in 0..policy.attempts {
        if !session.pause(policy.wait(attempt)).await {
            return false;
        }
        if let Err(message) = cache.connections.ensure_writable(&session.connection) {
            session.resume(Issue::Other, message);
            return false;
        }
        match find_pod(session, cache).await {
            Ok(next) if next.pod_uid != seen_uid => {
                if session.switch_to(next, lost) {
                    return true;
                }
                if session.state() == ForwardState::Searching {
                    session.lose(format!(
                        "O Service trocou de Pod {} vezes em menos de {} s: o port-forward parou de segui-lo. Confira o que o derruba.",
                        policy.burst,
                        policy.window.as_secs()
                    ));
                }
                return false;
            }
            Ok(_) => last = "O Pod que o Service indica é o mesmo que acabou de sair.".into(),
            Err(failure) if failure.denied || failure.unauthorized => {
                session.resume(issue_of(&failure), clean(&failure.message));
                return false;
            }
            Err(failure) => last = clean(&failure.message),
        }
    }
    session.lose(format!(
        "Nenhum Pod pronto do Service apareceu em {} tentativas. O port-forward foi encerrado em vez de ficar procurando. Última resposta: {last}",
        policy.attempts
    ));
    false
}

/// A tunnel for one local connection, moving a followed Service to another Pod once if its Pod is
/// gone. Two Pods lost in a row give the connection up (the next one searches again).
async fn tunnel_for(
    session: &Session,
    cache: &ClientCache,
) -> Option<(kube::api::Portforwarder, Resolved)> {
    for _ in 0..2 {
        match open_tunnel(session, cache).await {
            Ok(tunnel) => return Some(tunnel),
            Err(Remote::Failed(issue, message)) => {
                session.fail(issue, message);
                return None;
            }
            Err(Remote::Lost(lost)) if !session.follow => {
                session.lose(lost.ends().into());
                return None;
            }
            Err(Remote::Lost(lost)) => {
                let seen = session.resolved().pod_uid;
                if !follow(session, cache, lost, &seen).await {
                    // Given up without losing the target: this connection counts as failed.
                    if session.state() == ForwardState::Listening {
                        session.counters.failed.fetch_add(1, Ordering::Relaxed);
                    }
                    return None;
                }
            }
        }
    }
    session.fail(
        Issue::Other,
        "O Pod trocou duas vezes enquanto a conexão abria: tente de novo.".into(),
    );
    None
}

/// One local connection, tunnelled to the Pod until either side ends.
async fn tunnel(session: &Session, cache: &ClientCache, mut local: TcpStream) {
    if session.state() != ForwardState::Listening {
        // Searching for another Pod: nothing is tunnelled, and the connection is closed at once.
        return session.fail(
            Issue::Other,
            "O port-forward está procurando outro Pod pronto do Service: a conexão foi recusada."
                .into(),
        );
    }
    let Some((mut forwarder, target)) = tunnel_for(session, cache).await else {
        return;
    };
    let port = target.remote_port;
    let (Some(mut stream), Some(error)) = (forwarder.take_stream(port), forwarder.take_error(port))
    else {
        forwarder.abort();
        return session.fail(Issue::Other, "O túnel não ofereceu a porta pedida.".into());
    };
    let remote_error = async {
        match error.await {
            Some(message) => message,
            None => std::future::pending().await,
        }
    };
    tokio::select! {
        copied = tokio::io::copy_bidirectional(&mut local, &mut stream) => {
            // A reset by the local program is its own business; the bytes that moved are counted.
            if let Ok((sent, received)) = copied {
                session.counters.bytes_out.fetch_add(sent, Ordering::Relaxed);
                session.counters.bytes_in.fetch_add(received, Ordering::Relaxed);
            }
        }
        message = remote_error => {
            session.fail(Issue::Refused, format!(
                "O cluster recusou ou interrompeu o encaminhamento da porta {port}: {}",
                clean(&message)
            ));
        }
    }
    forwarder.abort();
}

async fn serve(
    session: Arc<Session>,
    cache: ClientCache,
    listener: tokio::net::TcpListener,
    mut stop: watch::Receiver<bool>,
) {
    let mut connections = JoinSet::new();
    while !*stop.borrow() {
        while connections.try_join_next().is_some() {}
        tokio::select! {
            _ = stop.changed() => break,
            accepted = listener.accept() => match accepted {
                Ok((stream, peer)) => {
                    // Bound to loopback, so this holds; it is kept as a second wall.
                    if !peer.ip().is_loopback() {
                        continue;
                    }
                    if session.counters.active.load(Ordering::Relaxed) >= MAX_CONNECTIONS {
                        session.fail(Issue::Limit, format!(
                            "Limite de {MAX_CONNECTIONS} conexões simultâneas neste port-forward: uma conexão foi recusada."
                        ));
                        continue;
                    }
                    session.counters.active.fetch_add(1, Ordering::Relaxed);
                    session.counters.total.fetch_add(1, Ordering::Relaxed);
                    let guard = ActiveGuard(session.clone());
                    let (session, cache) = (session.clone(), cache.clone());
                    connections.spawn(async move {
                        let _guard = guard;
                        tunnel(&session, &cache, stream).await;
                    });
                }
                // Out of descriptors and the like: wait instead of spinning.
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            }
        }
    }
    connections.abort_all();
    // Whoever stopped the loop gave the reason; this only covers a loop that ended on its own.
    session.end("O port-forward foi encerrado.");
}

/// The sessions of every window, bounded in number and owned by the window that opened them.
#[derive(Default)]
pub(crate) struct PortForwardHub {
    next: AtomicU64,
    entries: Mutex<HashMap<String, Entry>>,
    limit: Option<usize>,
    policy: FollowPolicy,
}

struct Entry {
    window: String,
    session: Arc<Session>,
    /// The connection and its revision the session depends on.
    revision: (String, String),
}

impl PortForwardHub {
    #[cfg(test)]
    pub(crate) fn with_limit(limit: usize) -> Self {
        Self {
            limit: Some(limit),
            ..Self::default()
        }
    }

    /// A hub whose followed Services search fast and give up soon (tests do not wait for real time).
    #[cfg(test)]
    pub(crate) fn with_policy(attempts: u32, base_ms: u64, burst: usize, window_ms: u64) -> Self {
        Self {
            policy: FollowPolicy {
                attempts,
                base: Duration::from_millis(base_ms),
                cap: Duration::from_millis(base_ms.saturating_mul(4)),
                burst,
                window: Duration::from_millis(window_ms),
            },
            ..Self::default()
        }
    }

    fn entries(&self) -> std::sync::MutexGuard<'_, HashMap<String, Entry>> {
        locked(&self.entries)
    }

    pub(crate) fn list(&self, window: &str) -> Vec<ForwardInfo> {
        let mut rows: Vec<(u64, ForwardInfo)> = self
            .entries()
            .iter()
            .filter(|(_, entry)| entry.window == window)
            .map(|(id, entry)| {
                let order = id.trim_start_matches("pf-").parse().unwrap_or(0);
                (order, entry.session.info())
            })
            .collect();
        rows.sort_by_key(|(order, _)| *order);
        rows.into_iter().map(|(_, info)| info).collect()
    }

    /// Ends and forgets one session of this window, once its port is free again.
    pub(crate) async fn close(&self, window: &str, id: &str) -> Result<(), String> {
        let session = {
            let mut entries = self.entries();
            if !entries.get(id).is_some_and(|entry| entry.window == window) {
                return Err(UNKNOWN.into());
            }
            entries.remove(id).map(|entry| entry.session)
        };
        if let Some(session) = session {
            session.finish(WINDOW_GONE).await;
        }
        Ok(())
    }

    /// Ends every session of a window that is gone.
    pub(crate) fn close_window(&self, window: &str) {
        let mut entries = self.entries();
        entries.retain(|_, entry| {
            let mine = entry.window == window;
            if mine {
                entry.session.abort(WINDOW_GONE);
            }
            !mine
        });
    }

    /// Ends the sessions whose connection is gone or was replaced: `current` gives the present
    /// revision of a connection (`None` when it no longer exists). They stay listed, ended, so the
    /// screen can say why.
    pub(crate) fn revalidate(&self, current: impl Fn(&str) -> Option<String>) {
        for entry in self.entries().values() {
            let (id, revision) = &entry.revision;
            if current(id).as_deref() != Some(revision.as_str()) {
                entry.session.end(CHANGED);
            }
        }
    }

    pub(crate) fn close_all(&self) {
        for (_, entry) in self.entries().drain() {
            entry.session.abort(WINDOW_GONE);
        }
    }

    /// One of this window's sessions.
    fn owned(&self, window: &str, id: &str) -> Result<Arc<Session>, String> {
        self.entries()
            .get(id)
            .filter(|entry| entry.window == window)
            .map(|entry| entry.session.clone())
            .ok_or_else(|| UNKNOWN.to_string())
    }

    /// Whether one more session fits and no live session of the app holds `address:port`.
    /// `replacing` is a session about to be replaced by the new one: it counts for neither.
    fn reserve(&self, address: Loopback, port: u16, replacing: Option<&str>) -> Result<(), String> {
        let entries = self.entries();
        let limit = self.limit.unwrap_or(MAX_SESSIONS);
        let others = entries
            .keys()
            .filter(|id| Some(id.as_str()) != replacing)
            .count();
        if others >= limit {
            return Err(format!(
                "Limite de {limit} port-forwards simultâneos atingido. Feche um para abrir outro."
            ));
        }
        if port != 0
            && let Some(entry) = entries.iter().find_map(|(id, entry)| {
                (Some(id.as_str()) != replacing
                    && entry.session.address == address
                    && entry.session.local_port == port
                    && entry.session.state().is_live())
                .then_some(entry)
            })
        {
            return Err(format!(
                "A porta {}:{} já é usada por outro port-forward do DimKube (para {}). Feche-o ou escolha outra porta.",
                address.text(),
                port,
                clean(&entry.session.reference.name)
            ));
        }
        Ok(())
    }
}

fn forwardable(reference: &ResourceRef) -> Result<Kind, String> {
    match resource_detail::validate(reference)? {
        Some(kind @ (Kind::Pods | Kind::Services)) if reference.namespace.is_some() => Ok(kind),
        _ => Err(NOT_FORWARDABLE.into()),
    }
}

/// Reads the target and says what can be forwarded from it. Binds nothing.
pub(crate) async fn plan_forward(
    cache: &ClientCache,
    reference: &ResourceRef,
) -> Result<ForwardPlan, String> {
    let kind = forwardable(reference)?;
    within_context_deadline(
        CONTEXT_DEADLINE,
        &reference.connection_id,
        with_connection(cache, &reference.connection_id, |client| async move {
            inspect(client, reference, kind).await
        }),
    )
    .await
    .map_err(|failure| failure.message)
}

/// Everything a new session needs once its port is bound and its target is resolved.
struct Launch<'a> {
    hub: &'a PortForwardHub,
    cache: &'a ClientCache,
    window: &'a str,
    reference: &'a ResourceRef,
    resolved: Resolved,
    address: Loopback,
    listener: tokio::net::TcpListener,
    revision: String,
    /// A session that ended and is replaced by this one (a reconnection).
    replacing: Option<&'a str>,
    /// A Service moves to another ready Pod when its Pod is gone.
    follow: bool,
}

/// Creates the session, starts serving and registers it. A replaced session leaves the hub in the
/// same step, and is refused if it is no longer there, no longer ended or not this window's.
fn launch(launch: Launch<'_>) -> Result<ForwardInfo, String> {
    let Launch {
        hub,
        cache,
        window,
        reference,
        resolved,
        address,
        listener,
        revision,
        replacing,
        follow,
    } = launch;
    let local_port = listener
        .local_addr()
        .map_err(|_| "Não foi possível ler a porta local aberta.".to_string())?
        .port();
    let (stop, receiver) = watch::channel(false);
    let id = format!("pf-{}", hub.next.fetch_add(1, Ordering::Relaxed) + 1);
    let session = Arc::new(Session {
        id: id.clone(),
        reference: reference.clone(),
        connection: reference.connection_id.clone(),
        resolved: Mutex::new(resolved),
        follow,
        policy: hub.policy,
        switches: AtomicU32::new(0),
        history: Mutex::new(Vec::new()),
        search: tokio::sync::Mutex::new(()),
        address,
        local_port,
        live: Mutex::new(Live {
            state: ForwardState::Listening,
            message: None,
            issue: None,
        }),
        counters: Counters {
            active: AtomicU32::new(0),
            total: AtomicU64::new(0),
            failed: AtomicU64::new(0),
            bytes_in: AtomicU64::new(0),
            bytes_out: AtomicU64::new(0),
        },
        stop,
        task: Mutex::new(None),
    });
    {
        let mut entries = hub.entries();
        if let Some(old) = replacing {
            let replaceable = entries
                .get(old)
                .is_some_and(|entry| entry.window == window && !entry.session.state().is_live());
            if !replaceable {
                return Err(
                    "O port-forward mudou enquanto você revisava (foi removido ou voltou a estar ativo). Atualize a lista e tente de novo."
                        .into(),
                );
            }
        }
        let limit = hub.limit.unwrap_or(MAX_SESSIONS);
        let others = entries
            .keys()
            .filter(|known| Some(known.as_str()) != replacing)
            .count();
        if others >= limit {
            return Err(format!(
                "Limite de {limit} port-forwards simultâneos atingido. Feche um para abrir outro."
            ));
        }
        let handle =
            tauri::async_runtime::spawn(serve(session.clone(), cache.clone(), listener, receiver));
        *locked(&session.task) = Some(handle);
        if let Some(gone) = replacing.and_then(|old| entries.remove(old)) {
            gone.session.abort(WINDOW_GONE);
        }
        entries.insert(
            id,
            Entry {
                window: window.to_string(),
                session: session.clone(),
                revision: (reference.connection_id.clone(), revision.clone()),
            },
        );
    }
    // The connection may have been replaced while the target was resolved.
    if cache
        .connections
        .ensure_current(&reference.connection_id, &revision)
        .is_err()
    {
        session.end(CHANGED);
    }
    Ok(session.info())
}

/// Checks everything, binds the loopback port and starts serving. Anything refused here binds
/// nothing and leaves nothing behind.
pub(crate) async fn open_forward(
    cache: &ClientCache,
    hub: &PortForwardHub,
    window: &str,
    request: &OpenRequest,
) -> Result<ForwardInfo, String> {
    let reference = &request.reference;
    let kind = forwardable(reference)?;
    // Opening the tunnel is a `create` on `pods/portforward`: protected and read-only contexts
    // refuse it, before any port is reserved.
    cache
        .connections
        .ensure_writable(&reference.connection_id)?;
    if request.remote_port == 0 {
        return Err("A porta remota deve estar entre 1 e 65535.".into());
    }
    if request.follow && kind != Kind::Services {
        return Err("Só um Service pode ser seguido: um Pod é sempre o mesmo Pod.".into());
    }
    hub.reserve(request.address, request.local_port, None)?;
    let snapshot = cache
        .connections
        .snapshot(&reference.connection_id)
        .map_err(|error| error.to_string())?;
    // The local port first: it is the quick, local refusal. The listener is dropped if the target
    // turns out to be unusable.
    let listener = bind_loopback(request.address, request.local_port)?;
    let resolved = within_context_deadline(
        CONTEXT_DEADLINE,
        &reference.connection_id,
        with_connection(cache, &reference.connection_id, |client| async move {
            resolve(client, reference, kind, request.remote_port).await
        }),
    )
    .await
    .map_err(|failure| failure.message)?;
    launch(Launch {
        hub,
        cache,
        window,
        reference,
        resolved,
        address: request.address,
        listener,
        revision: snapshot.cache_key.clone(),
        replacing: None,
        follow: request.follow,
    })
}

/// A session that ended can be reconnected; one that is serving cannot. Waits until the port the
/// ended session held is really free.
async fn settle(session: &Session) -> Result<(), String> {
    if session.state().is_live() {
        return Err(STILL_LISTENING.into());
    }
    session.finish(WINDOW_GONE).await;
    Ok(())
}

/// Reads the target of a session again, by name: whatever Pod serves it now, with its current UID.
/// The reference of the result carries the current UID of the Pod or Service.
async fn resolve_current(
    client: Client,
    reference: &ResourceRef,
    kind: Kind,
    port: u16,
) -> Result<(Resolved, ResourceRef), Failure> {
    let (object, expected) =
        resource_detail::fetch_object(client.clone(), reference, Some(kind)).await?;
    let uid = text(&object, "/metadata/uid")
        .ok_or_else(|| Failure::message("O cluster respondeu sem o UID do recurso."))?;
    let current = ResourceRef {
        uid,
        ..reference.clone()
    };
    resource_detail::verify(&object, &current, &expected)?;
    let resolved = resolve(client, &current, kind, port).await?;
    Ok((resolved, current))
}

async fn current_target(
    cache: &ClientCache,
    session: &Session,
) -> Result<(Resolved, ResourceRef), String> {
    let reference = &session.reference;
    let kind = forwardable(reference)?;
    let current = session.resolved();
    let port = current.service_port.unwrap_or(current.remote_port);
    within_context_deadline(
        CONTEXT_DEADLINE,
        &session.connection,
        with_connection(cache, &session.connection, |client| async move {
            resolve_current(client, reference, kind, port).await
        }),
    )
    .await
    .map_err(|failure| failure.message)
}

/// Reads the target of an ended session again and says what reconnecting would do: which Pod would
/// receive the traffic (and its UID), and whether the previous local port can be taken. Binds
/// nothing that stays and changes nothing.
pub(crate) async fn plan_reconnect(
    cache: &ClientCache,
    hub: &PortForwardHub,
    window: &str,
    id: &str,
) -> Result<ReconnectPlan, String> {
    let session = hub.owned(window, id)?;
    settle(&session).await?;
    let (resolved, _) = current_target(cache, &session).await?;
    let previous = session.resolved();
    let free = hub
        .reserve(session.address, session.local_port, Some(id))
        .is_ok()
        && bind_loopback(session.address, session.local_port).is_ok();
    Ok(ReconnectPlan {
        id: session.id.clone(),
        kind: resolved.kind,
        same_pod: resolved.pod_uid == previous.pod_uid,
        pod: resolved.pod,
        pod_uid: resolved.pod_uid,
        previous_pod: previous.pod,
        previous_pod_uid: previous.pod_uid,
        remote_port: resolved.remote_port,
        service_port: resolved.service_port,
        address: session.address.text(),
        previous_local_port: session.local_port,
        previous_port_free: free,
    })
}

/// Reconnects an ended session the user chose. The Pod is resolved again and must be the one whose
/// UID the user confirmed, or nothing happens. The result is a new session: new id, zeroed
/// counters, nothing inherited, on the local port asked for (refused if it is not free). The ended
/// session leaves the list in the same step.
pub(crate) async fn reconnect_forward(
    cache: &ClientCache,
    hub: &PortForwardHub,
    window: &str,
    request: &ReconnectRequest,
) -> Result<ForwardInfo, String> {
    let old = hub.owned(window, &request.id)?;
    cache.connections.ensure_writable(&old.connection)?;
    settle(&old).await?;
    if request.pod_uid.trim().is_empty() {
        return Err("Confirme o UID do Pod que receberá o tráfego antes de reconectar.".into());
    }
    hub.reserve(old.address, request.local_port, Some(&request.id))?;
    let snapshot = cache
        .connections
        .snapshot(&old.connection)
        .map_err(|error| error.to_string())?;
    let listener = bind_loopback(old.address, request.local_port)?;
    let (resolved, reference) = current_target(cache, &old).await?;
    if resolved.pod_uid != request.pod_uid {
        return Err(format!(
            "O Pod que receberia o tráfego mudou desde que você revisou (confirmado {}, agora {}). Verifique o destino de novo antes de reconectar.",
            clean(&request.pod_uid),
            clean(&resolved.pod_uid)
        ));
    }
    launch(Launch {
        hub,
        cache,
        window,
        reference: &reference,
        resolved,
        address: old.address,
        listener,
        revision: snapshot.cache_key.clone(),
        replacing: Some(&request.id),
        follow: old.follow,
    })
}

/// A deliberate retry of the access of a live session: opens one tunnel to the Pod (UID checked
/// first, like every connection), waits a moment for the cluster to refuse the port, and closes it.
/// It connects once to the port of the program in the Pod, which is why it only runs when asked.
/// A tunnel that opens and is not refused clears the last problem; anything else replaces it. A
/// Pod that is gone or replaced ends the session as it would for any connection.
pub(crate) async fn probe_forward(
    cache: &ClientCache,
    hub: &PortForwardHub,
    window: &str,
    id: &str,
) -> Result<ProbeOutcome, String> {
    let session = hub.owned(window, id)?;
    match session.state() {
        ForwardState::Listening => {}
        ForwardState::Searching => return Err(STILL_SEARCHING.into()),
        _ => {
            return Err("Este port-forward não está ativo: reconecte-o em vez de testar.".into());
        }
    }
    let first = open_tunnel(&session, cache).await;
    let opened = match first {
        // A followed Service moves to another Pod here too, as it would for a connection.
        Err(Remote::Lost(lost)) if session.follow => {
            let seen = session.resolved().pod_uid;
            if follow(&session, cache, lost, &seen).await {
                open_tunnel(&session, cache).await
            } else {
                let said = session.info().message;
                Err(Remote::Failed(
                    Issue::Other,
                    said.unwrap_or_else(|| lost.ends().to_string()),
                ))
            }
        }
        other => other,
    };
    let (ok, message) = match opened {
        Err(Remote::Lost(lost)) => {
            let message = lost.ends().to_string();
            session.lose(message.clone());
            (false, message)
        }
        Err(Remote::Failed(issue, message)) => {
            session.note(issue, message.clone());
            (false, message)
        }
        Ok((mut forwarder, target)) => {
            let port = target.remote_port;
            let verdict = match (forwarder.take_stream(port), forwarder.take_error(port)) {
                (Some(stream), Some(error)) => {
                    // The stream stays open while the cluster has its say.
                    let verdict = tokio::time::timeout(PROBE_WAIT, error).await;
                    drop(stream);
                    match verdict {
                        Err(_) => Ok(()),
                        Ok(Some(refusal)) => Err(format!(
                            "O cluster recusou ou interrompeu o encaminhamento da porta {port}: {}",
                            clean(&refusal)
                        )),
                        Ok(None) => {
                            Err("O túnel foi fechado pelo cluster antes de ser confirmado."
                                .to_string())
                        }
                    }
                }
                _ => Err("O túnel não ofereceu a porta pedida.".to_string()),
            };
            forwarder.abort();
            match verdict {
                Ok(()) => {
                    session.recovered();
                    (
                        true,
                        format!(
                            "O túnel até o Pod {} abriu e a porta {port} não foi recusada.",
                            clean(&target.pod)
                        ),
                    )
                }
                Err(message) => {
                    session.note(Issue::Refused, message.clone());
                    (false, message)
                }
            }
        }
    };
    Ok(ProbeOutcome {
        ok,
        message,
        forward: session.info(),
    })
}

#[tauri::command]
pub(crate) async fn port_forward_plan(
    cache: State<'_, ClientCache>,
    reference: ResourceRef,
) -> Result<ForwardPlan, String> {
    plan_forward(cache.inner(), &reference).await
}

#[tauri::command]
pub(crate) async fn port_forward_open(
    cache: State<'_, ClientCache>,
    hub: State<'_, PortForwardHub>,
    window: tauri::Window,
    request: OpenRequest,
) -> Result<ForwardInfo, String> {
    open_forward(cache.inner(), &hub, window.label(), &request).await
}

#[tauri::command]
pub(crate) fn port_forward_list(
    hub: State<'_, PortForwardHub>,
    window: tauri::Window,
) -> Vec<ForwardInfo> {
    hub.list(window.label())
}

#[tauri::command]
pub(crate) async fn port_forward_reconnect_plan(
    cache: State<'_, ClientCache>,
    hub: State<'_, PortForwardHub>,
    window: tauri::Window,
    id: String,
) -> Result<ReconnectPlan, String> {
    plan_reconnect(cache.inner(), &hub, window.label(), &id).await
}

#[tauri::command]
pub(crate) async fn port_forward_reconnect(
    cache: State<'_, ClientCache>,
    hub: State<'_, PortForwardHub>,
    window: tauri::Window,
    request: ReconnectRequest,
) -> Result<ForwardInfo, String> {
    reconnect_forward(cache.inner(), &hub, window.label(), &request).await
}

const UNKNOWN_SAVED: &str = "Port-forward salvo desconhecido ou já removido.";
const SAVED_CONTEXT_MISSING: &str = "O contexto deste port-forward salvo não está carregado. Importe o kubeconfig dele de novo ou remova o salvo.";

/// What starting a saved forward would do, read from the cluster now. Nothing is bound.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedPlan {
    pub(crate) id: String,
    /// The connection the saved context is loaded as now (what the screen checks the block of).
    pub(crate) connection_id: String,
    pub(crate) kind: &'static str,
    /// The Pod that would receive the traffic, and its UID: what the user confirms.
    pub(crate) pod: String,
    pub(crate) pod_uid: String,
    pub(crate) remote_port: u16,
    pub(crate) service_port: Option<u16>,
    pub(crate) address: &'static str,
    /// The local port the saved forward asks for (`0`: any free one).
    pub(crate) local_port: u16,
    pub(crate) local_port_free: bool,
    pub(crate) follow: bool,
}

/// What starting a saved forward asks for: which one, the Pod UID the user confirmed and the local
/// port (`0` lets the system choose).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SavedStart {
    pub(crate) id: String,
    pub(crate) pod_uid: String,
    pub(crate) local_port: u16,
}

/// The connection a saved forward belongs to: the one loaded now with the same identity (source of
/// the kubeconfig and context name). Another context never receives it, and none is not guessed.
fn saved_connection(cache: &ClientCache, saved: &SavedForward) -> Result<String, String> {
    let wanted =
        protection::identity_of(&saved.context).ok_or_else(|| SAVED_CONTEXT_MISSING.to_string())?;
    cache
        .connections
        .identities()
        .into_iter()
        .find_map(|(id, identity)| (identity == wanted).then_some(id))
        .ok_or_else(|| SAVED_CONTEXT_MISSING.to_string())
}

fn saved_reference(connection_id: &str, saved: &SavedForward) -> ResourceRef {
    ResourceRef {
        connection_id: connection_id.to_string(),
        group: String::new(),
        version: "v1".into(),
        resource: match saved.kind {
            SavedKind::Pod => "pods",
            SavedKind::Service => "services",
        }
        .into(),
        namespace: Some(saved.namespace.clone()),
        name: saved.name.clone(),
        // A reference needs some UID to be valid; the real one is read from the cluster by name
        // (`resolve_current`) and replaces this one before anything is checked or opened.
        uid: "unresolved".into(),
    }
}

async fn saved_target(
    cache: &ClientCache,
    connection_id: &str,
    saved: &SavedForward,
) -> Result<(Resolved, ResourceRef), String> {
    let reference = saved_reference(connection_id, saved);
    let kind = forwardable(&reference)?;
    let port = saved.remote_port;
    within_context_deadline(
        CONTEXT_DEADLINE,
        connection_id,
        with_connection(cache, connection_id, |client| {
            let reference = reference.clone();
            async move { resolve_current(client, &reference, kind, port).await }
        }),
    )
    .await
    .map_err(|failure| failure.message)
}

/// Reads the target of a saved forward and says which Pod would receive the traffic (and its UID)
/// and whether the local port can be taken. It reads only: nothing is bound that stays, nothing is
/// started, and a blocked context can still be looked at (starting it is what is refused).
pub(crate) async fn plan_saved(
    cache: &ClientCache,
    hub: &PortForwardHub,
    store: &PreferencesStore,
    id: &str,
) -> Result<SavedPlan, String> {
    let saved = store
        .saved_forward(id)
        .ok_or_else(|| UNKNOWN_SAVED.to_string())?;
    let connection_id = saved_connection(cache, &saved)?;
    let (resolved, _) = saved_target(cache, &connection_id, &saved).await?;
    let free = saved.local_port == 0
        || (hub.reserve(saved.address, saved.local_port, None).is_ok()
            && bind_loopback(saved.address, saved.local_port).is_ok());
    Ok(SavedPlan {
        id: saved.id,
        connection_id,
        kind: resolved.kind,
        pod: resolved.pod,
        pod_uid: resolved.pod_uid,
        remote_port: resolved.remote_port,
        service_port: resolved.service_port,
        address: saved.address.text(),
        local_port: saved.local_port,
        local_port_free: free,
        follow: saved.follow,
    })
}

/// Starts a saved forward the user chose and confirmed. It is the same act as opening one by hand:
/// the protection of the context is asked first, before a port is reserved or the cluster is read;
/// the target is read again by name and must be the Pod whose UID the user confirmed; the address
/// is one of the two loopback ones (it cannot be anything else, in the file or here); and the result
/// is a new session of this window. Nothing starts without this call, and nothing calls it but the
/// click of the user.
pub(crate) async fn start_saved(
    cache: &ClientCache,
    hub: &PortForwardHub,
    store: &PreferencesStore,
    window: &str,
    request: &SavedStart,
) -> Result<ForwardInfo, String> {
    let saved = store
        .saved_forward(&request.id)
        .ok_or_else(|| UNKNOWN_SAVED.to_string())?;
    let connection_id = saved_connection(cache, &saved)?;
    cache.connections.ensure_writable(&connection_id)?;
    if request.pod_uid.trim().is_empty() {
        return Err("Confirme o UID do Pod que receberá o tráfego antes de iniciar.".into());
    }
    hub.reserve(saved.address, request.local_port, None)?;
    let snapshot = cache
        .connections
        .snapshot(&connection_id)
        .map_err(|error| error.to_string())?;
    let listener = bind_loopback(saved.address, request.local_port)?;
    let (resolved, reference) = saved_target(cache, &connection_id, &saved).await?;
    if resolved.pod_uid != request.pod_uid {
        return Err(format!(
            "O Pod que receberia o tráfego mudou desde que você revisou (confirmado {}, agora {}). Verifique o destino de novo antes de reconectar.",
            clean(&request.pod_uid),
            clean(&resolved.pod_uid)
        ));
    }
    launch(Launch {
        hub,
        cache,
        window,
        reference: &reference,
        resolved,
        address: saved.address,
        listener,
        revision: snapshot.cache_key.clone(),
        replacing: None,
        follow: saved.follow,
    })
}

#[tauri::command]
pub(crate) async fn port_forward_saved_plan(
    cache: State<'_, ClientCache>,
    hub: State<'_, PortForwardHub>,
    store: State<'_, PreferencesStore>,
    id: String,
) -> Result<SavedPlan, String> {
    plan_saved(cache.inner(), &hub, &store, &id).await
}

#[tauri::command]
pub(crate) async fn port_forward_saved_start(
    cache: State<'_, ClientCache>,
    hub: State<'_, PortForwardHub>,
    store: State<'_, PreferencesStore>,
    window: tauri::Window,
    request: SavedStart,
) -> Result<ForwardInfo, String> {
    start_saved(cache.inner(), &hub, &store, window.label(), &request).await
}

#[tauri::command]
pub(crate) async fn port_forward_probe(
    cache: State<'_, ClientCache>,
    hub: State<'_, PortForwardHub>,
    window: tauri::Window,
    id: String,
) -> Result<ProbeOutcome, String> {
    probe_forward(cache.inner(), &hub, window.label(), &id).await
}

#[tauri::command]
pub(crate) async fn port_forward_close(
    hub: State<'_, PortForwardHub>,
    window: tauri::Window,
    id: String,
) -> Result<(), String> {
    hub.close(window.label(), &id).await
}

#[cfg(test)]
#[path = "tests/port_forward.rs"]
mod tests;
