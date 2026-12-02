mod authentication;
mod connections;
mod container_exec;
mod cronjob_job;
mod custom_resources;
mod delete_batch;
mod dependencies;
mod deployment_rollback;
mod diagnostics;
mod gitops;
mod helm;
mod kubectl;
mod kubectl_run;
mod kubectl_store;
mod logs;
mod loopback;
mod metrics;
mod pod_references;
mod port_forward;
mod preferences;
mod problems;
mod process_tree;
mod protection;
mod saved_forwards;
// The primitive is used by the container and local terminals.
#[allow(dead_code)]
mod pty;
mod query_control;
mod relations;
mod resource_apply;
mod resource_create;
mod resource_delete;
mod resource_detail;
mod resource_edit;
mod resource_patch;
mod resource_query;
mod resource_removal;
mod resources;
mod session_state;
mod terminal;
mod terminal_targets;
mod watch;
mod workload_ops;
mod workspace;

#[cfg(test)]
mod transport_tests;

use connections::{ConnectionInfo, Connections};
use kube::api::ListParams;
use kube::config::{Config, KubeConfigOptions, Kubeconfig, KubeconfigError};
use kube::core::DynamicObject;
use kube::{Api, Client};
use resources::{ContextResult, Failure, Kind, ListOutcome, context_result, rows_from_list};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::State;
use tauri_plugin_dialog::DialogExt;

/// Applied to both connect and read. Longer values need an explicit decision:
/// the UI blocks on these calls, so a larger timeout is a longer frozen button.
const KUBE_TIMEOUT: Duration = Duration::from_secs(10);

/// Ceiling for everything one context does in a query: client, discovery, every
/// page and the version. It sits on top of `KUBE_TIMEOUT`, which bounds each
/// request, so a context that answers every request slowly still ends.
const CONTEXT_DEADLINE: Duration = Duration::from_secs(30);

/// Kubernetes minor versions (1.x) this build declares, inclusive (docs/COMPATIBILIDADE.md says what backs them).
/// The only place the range is defined; the UI receives it with the version.
const SUPPORTED_MINOR_MIN: u32 = 34;
const SUPPORTED_MINOR_MAX: u32 = 37;

/// Requested items per page and the ceiling for a progressive continuation chain.
const PAGE_SIZE: u32 = 500;
const MAX_PAGES: usize = 20;

#[tauri::command]
fn ping() -> String {
    "pong".to_string()
}

/// Only context names cross the IPC boundary: no servers, certificates or tokens.
#[derive(Debug, PartialEq, Serialize)]
struct KubeContexts {
    contexts: Vec<String>,
    current: Option<String>,
}

/// A kubeconfig together with the outcome of resolving its current context.
struct Resolved {
    config: Kubeconfig,
    current: Result<String, String>,
}

/// The one place that decides which context is "current": it must be set and
/// must exist in the kubeconfig. Both commands go through here.
fn resolve(config: Kubeconfig) -> Resolved {
    let current = match config.current_context.as_deref().filter(|n| !n.is_empty()) {
        None => Err("O kubeconfig não define um current-context.".to_string()),
        Some(name) if config.contexts.iter().any(|c| c.name == name) => Ok(name.to_string()),
        Some(_) => {
            Err("O current-context do kubeconfig não existe na lista de contextos.".to_string())
        }
    };
    Resolved { config, current }
}

fn load_kubeconfig() -> Result<Resolved, String> {
    Kubeconfig::read()
        .map(resolve)
        .map_err(|e| describe_error(&e))
}

fn extract_contexts(resolved: &Resolved) -> KubeContexts {
    KubeContexts {
        contexts: resolved
            .config
            .contexts
            .iter()
            .map(|c| c.name.clone())
            .collect(),
        current: resolved.current.clone().ok(),
    }
}

/// Library errors can embed file paths or YAML excerpts, so they are never
/// forwarded; each variant maps to a fixed message.
fn describe_error(error: &KubeconfigError) -> String {
    match error {
        KubeconfigError::ReadConfig(source, _) if source.kind() == std::io::ErrorKind::NotFound => {
            "Arquivo kubeconfig não encontrado.".to_string()
        }
        KubeconfigError::ReadConfig(..) => "Não foi possível ler o arquivo kubeconfig.".to_string(),
        KubeconfigError::FindPath => "Não foi possível localizar o kubeconfig.".to_string(),
        KubeconfigError::Parse(_) => "O kubeconfig contém YAML inválido.".to_string(),
        KubeconfigError::KindMismatch | KubeconfigError::ApiVersionMismatch => {
            "Os arquivos do KUBECONFIG têm kind ou apiVersion incompatíveis.".to_string()
        }
        KubeconfigError::LoadCertificateAuthority(_) | KubeconfigError::LoadClientCertificate(_)
        | KubeconfigError::LoadClientKey(_) | KubeconfigError::ParseCertificates(_) => {
            "Falha ao carregar certificados TLS do kubeconfig. Confira a CA, o certificado e a chave configurados.".into()
        }
        KubeconfigError::ParseProxyUrl(_) => "URL de proxy inválida no kubeconfig ou no ambiente.".into(),
        _ => "Falha ao carregar o kubeconfig.".to_string(),
    }
}

/// Reads `$KUBECONFIG` (falling back to `~/.kube/config`) locally; makes no network calls.
/// `current` is only returned when it resolves to an existing context.
#[tauri::command]
fn list_kube_contexts() -> Result<KubeContexts, String> {
    load_kubeconfig().map(|resolved| extract_contexts(&resolved))
}

/// The pod-specific fields of a table row. Every field is optional so that objects
/// from older API versions, or pods that have not started, degrade to `None`.
#[derive(Debug, PartialEq)]
struct PodRow {
    phase: Option<String>,
    reason: Option<String>,
    ready: Option<String>,
    restarts: Option<u64>,
}

pub(crate) fn str_at(value: &Value, pointer: &str) -> Option<String> {
    value.pointer(pointer)?.as_str().map(str::to_string)
}

/// Reason from `containerStatuses`.
///
/// The current reason comes from the first container with a waiting reason
/// (ImagePullBackOff, CrashLoopBackOff, ...), else from the first with a
/// terminated reason (Completed, Error, OOMKilled, ...). If that same container
/// also has `lastState.terminated.reason`, it is appended: `CrashLoopBackOff (Error)`.
/// With no current reason anywhere, the first container that has a previous
/// termination gives `(OOMKilled)`. `message` is never read.
fn container_reason(statuses: &[Value]) -> Option<String> {
    let first_with = |pointer: &str| statuses.iter().find(|c| str_at(c, pointer).is_some());
    let previous = |c: &Value| str_at(c, "/lastState/terminated/reason");

    let Some(chosen) =
        first_with("/state/waiting/reason").or_else(|| first_with("/state/terminated/reason"))
    else {
        return statuses
            .iter()
            .find_map(previous)
            .map(|prev| format!("({prev})"));
    };
    let current = str_at(chosen, "/state/waiting/reason")
        .or_else(|| str_at(chosen, "/state/terminated/reason"))?;
    Some(match previous(chosen) {
        Some(prev) => format!("{current} ({prev})"),
        None => current,
    })
}

/// The first init container (in list order) that is waiting, or that terminated
/// with anything other than `Completed`, as `Init:<reason>`. A successfully
/// completed init container is not a problem and is skipped. `lastState` is not
/// used here.
fn init_reason(pod: &Value) -> Option<String> {
    let init = pod
        .pointer("/status/initContainerStatuses")
        .and_then(Value::as_array)?;
    init.iter().find_map(|c| {
        str_at(c, "/state/waiting/reason")
            .or_else(|| str_at(c, "/state/terminated/reason").filter(|r| r != "Completed"))
            .map(|r| format!("Init:{r}"))
    })
}

/// Why the pod looks the way it does. A stuck init container explains the pod
/// better than main containers that have not started, so it comes first. Only
/// `reason` fields are read, never `message`.
fn pod_reason(pod: &Value) -> Option<String> {
    init_reason(pod).or_else(|| {
        pod.pointer("/status/containerStatuses")
            .and_then(Value::as_array)
            .and_then(|s| container_reason(s))
    })
}

pub(crate) fn pod_row(pod: &Value) -> PodRow {
    let statuses = pod
        .pointer("/status/containerStatuses")
        .and_then(Value::as_array);
    PodRow {
        phase: str_at(pod, "/status/phase"),
        reason: pod_reason(pod),
        ready: statuses.map(|s| {
            let ready = s
                .iter()
                .filter(|c| c.get("ready").and_then(Value::as_bool) == Some(true))
                .count();
            format!("{ready}/{}", s.len())
        }),
        restarts: statuses.map(|s| {
            s.iter()
                .filter_map(|c| c.get("restartCount").and_then(Value::as_u64))
                .sum()
        }),
    }
}

/// Client errors can embed server URLs, certificate details or response bodies, so
/// they are never forwarded; each variant maps to a fixed message. The only
/// dynamic part is the numeric HTTP status code.
fn describe_client_error(error: &kube::Error) -> String {
    if is_tls_error(error) {
        return "Falha de TLS com o cluster. Confira a CA, a validade do certificado e o nome do servidor no kubeconfig.".into();
    }
    match error {
        kube::Error::Api(status) => match status.code {
            401 => "Autenticação recusada pelo cluster (HTTP 401). Confira suas credenciais ou o login do provedor e use Renovar autenticação.".to_string(),
            403 => "Acesso negado pelo cluster (HTTP 403).".to_string(),
            404 => "O recurso solicitado não foi encontrado na API do cluster (HTTP 404).".to_string(),
            code => format!("O cluster retornou um erro (HTTP {code})."),
        },
        kube::Error::InferConfig(_) => {
            "Não foi possível carregar a configuração do kubeconfig.".to_string()
        }
        kube::Error::Auth(_) => "Falha ao autenticar com as credenciais do kubeconfig.".to_string(),
        kube::Error::Discovery(_) => {
            "O recurso solicitado não foi encontrado na API do cluster.".to_string()
        }
        kube::Error::ProxyProtocolDisabled { .. } | kube::Error::ProxyProtocolUnsupported { .. } => {
            "Protocolo de proxy não suportado. Use um proxy HTTP ou HTTPS no kubeconfig.".into()
        }
        kube::Error::HyperError(_) | kube::Error::Service(_) => {
            "Falha de rede ao conectar ao cluster. Confira endereço, DNS, VPN e proxy.".to_string()
        }
        _ => "Falha ao consultar o cluster.".to_string(),
    }
}

// Inspect concrete causes, never library text that can include secrets or URLs.
fn is_tls_error(error: &(dyn std::error::Error + 'static)) -> bool {
    if error.is::<rustls::Error>()
        || matches!(
            error.downcast_ref::<kube::Error>(),
            Some(kube::Error::RustlsTls(_))
        )
    {
        return true;
    }
    // io::Error stores TLS errors internally without always exposing them through source().
    if let Some(inner) = error
        .downcast_ref::<std::io::Error>()
        .and_then(std::io::Error::get_ref)
        && is_tls_error(inner)
    {
        return true;
    }
    error.source().is_some_and(is_tls_error)
}

/// Builds the client for one named context of an already-read kubeconfig. Each
/// context gets its own client with its own timeouts. A context that is not in
/// the kubeconfig is refused, and there is no in-cluster fallback.
/// What a client is for: ordinary reads, long-lived streams, or writes.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Use {
    Reads,
    Stream,
    /// A write is never repeated by the library: a retry after a lost answer could turn a write
    /// that was applied into a conflict reported as "nothing was written".
    Write,
}

#[cfg(test)]
async fn build_client(
    config: Kubeconfig,
    context: &str,
    streaming: bool,
) -> Result<BuiltClient, String> {
    build_client_for(
        config,
        context,
        if streaming { Use::Stream } else { Use::Reads },
    )
    .await
}

async fn build_client_for(
    config: Kubeconfig,
    context: &str,
    usage: Use,
) -> Result<BuiltClient, String> {
    let streaming = usage == Use::Stream;
    if !config.contexts.iter().any(|c| c.name == context) {
        return Err("Contexto não encontrado no kubeconfig.".to_string());
    }
    let options = KubeConfigOptions {
        context: Some(context.to_string()),
        ..Default::default()
    };
    let mut config = Config::from_custom_kubeconfig(config, &options)
        .await
        .map_err(|e| describe_error(&e))?;
    config.connect_timeout = Some(KUBE_TIMEOUT);
    // A stream (watch, logs) is idle by nature: only requests are bounded by the read timeout.
    config.read_timeout = (!streaming).then_some(KUBE_TIMEOUT);
    if usage == Use::Write {
        config.default_retry = false;
    }
    let expires_at = authentication::prepare(&mut config, KUBE_TIMEOUT).await?;
    let client = Client::try_from(config).map_err(|e| describe_client_error(&e))?;
    Ok(BuiltClient { client, expires_at })
}

/// A request that failed or did not finish in time.
#[derive(Debug)]
enum CallError {
    Timeout,
    Kube(kube::Error),
}

impl CallError {
    /// Fixed messages only: the text of the library can carry URLs or response bodies.
    fn into_failure(self) -> Failure {
        match self {
            CallError::Timeout => Failure::message(format!(
                "Tempo limite de {} s excedido.",
                KUBE_TIMEOUT.as_secs()
            )),
            CallError::Kube(error) => {
                let message = describe_client_error(&error);
                if matches!(&error, kube::Error::Api(status) if status.code == 401) {
                    Failure::unauthorized(message)
                } else {
                    Failure::message(message)
                }
            }
        }
    }

    /// Like `into_failure`, but a 403 on a list is "no permission", not a
    /// connection problem: the cluster answered and the context is reachable.
    fn into_failure_for(self, kind: Kind, context: &str) -> Failure {
        match &self {
            CallError::Kube(kube::Error::Api(status)) if status.code == 403 => Failure::denied(
                format!("Sem permissão para listar {} em {}", kind.plural(), context),
            ),
            _ => self.into_failure(),
        }
    }
}

/// Bounds one request with a real timeout. Unlike the client's connect and read
/// timeouts, this also covers a server that answers slowly, byte by byte, or
/// accepts the connection and never replies.
async fn call<T>(
    limit: Duration,
    request: impl Future<Output = Result<T, kube::Error>>,
) -> Result<T, CallError> {
    match tokio::time::timeout(limit, request).await {
        Ok(outcome) => outcome.map_err(CallError::Kube),
        Err(_) => Err(CallError::Timeout),
    }
}

/// Bounds the whole search of one context. On expiry the context fails with a
/// fixed message and the work is dropped; other contexts are not affected.
async fn within_context_deadline<T>(
    limit: Duration,
    context: &str,
    work: impl Future<Output = Result<T, Failure>>,
) -> Result<T, Failure> {
    match tokio::time::timeout(limit, work).await {
        Ok(outcome) => outcome,
        Err(_) => Err(Failure::message(format!(
            "Tempo esgotado ao consultar {context}"
        ))),
    }
}

struct BuiltClient {
    client: Client,
    expires_at: Option<k8s_openapi::jiff::Timestamp>,
}

impl From<Client> for BuiltClient {
    fn from(client: Client) -> Self {
        Self {
            client,
            expires_at: None,
        }
    }
}

type Slot = Arc<tokio::sync::Mutex<Option<(u64, BuiltClient)>>>;

/// One `Client` per context, created on first use and kept for the life of the
/// app, so the exec credential plugin of a kubeconfig is not run on every query.
/// Revisions isolate replacements; reload/import discard cached slots as well.
#[derive(Clone, Default)]
struct ClientCache {
    connections: Connections,
    slots: Arc<Mutex<HashMap<String, Slot>>>,
    generations: Arc<AtomicU64>,
    continuations: Arc<Mutex<resource_query::Continuations>>,
    custom_continuations: Arc<Mutex<custom_resources::CustomCursors>>,
}

impl ClientCache {
    fn renew(&self, ids: &[String]) -> Result<Vec<ConnectionInfo>, String> {
        let rows = self.connections.renew(ids)?;
        let sources: std::collections::HashSet<_> = rows
            .iter()
            .filter(|row| ids.contains(&row.id))
            .map(|row| row.source.as_str())
            .collect();
        let affected: std::collections::HashSet<_> = rows
            .iter()
            .filter(|row| sources.contains(row.source.as_str()))
            .map(|row| row.id.as_str())
            .collect();
        self.slots
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .retain(|key, _| {
                key.split_once('/')
                    .is_none_or(|(id, _)| !affected.contains(id))
            });
        Ok(rows)
    }

    fn slot(&self, context: &str) -> Slot {
        let mut slots = self.slots.lock().unwrap_or_else(PoisonError::into_inner);
        slots.entry(context.to_string()).or_default().clone()
    }

    /// The cached client with its generation, building it once if absent. The
    /// per-context lock is held while building, so concurrent first queries for
    /// the same context share one client instead of each building their own.
    async fn get_or_build<B, Fut, C>(
        &self,
        context: &str,
        build: B,
    ) -> Result<(u64, Client), String>
    where
        B: FnOnce() -> Fut,
        Fut: Future<Output = Result<C, String>>,
        C: Into<BuiltClient>,
    {
        let slot = self.slot(context);
        let mut cached = slot.lock().await;
        if let Some((generation, client)) = cached.as_ref()
            && client
                .expires_at
                .is_none_or(|expiry| expiry > k8s_openapi::jiff::Timestamp::now())
        {
            return Ok((*generation, client.client.clone()));
        }
        // Expired credentials must never survive a failed renewal.
        *cached = None;
        let built: BuiltClient = build().await?.into();
        let client = built.client.clone();
        let generation = self.generations.fetch_add(1, Ordering::Relaxed);
        *cached = Some((generation, built));
        Ok((generation, client))
    }

    /// Drops the client of the given generation. A client already replaced by a
    /// newer one is left alone, so two requests failing together do not discard a
    /// fresh client.
    async fn invalidate(&self, context: &str, generation: u64) {
        let slot = self.slot(context);
        let mut cached = slot.lock().await;
        if cached
            .as_ref()
            .is_some_and(|(current, _)| *current == generation)
        {
            *cached = None;
        }
    }
}

/// Runs `op` with the cached client of the context. On a 401 the client is
/// dropped and `op` runs once more with a new one; a second 401 is reported as is.
async fn with_client<T, B, BFut, F, Fut, C>(
    cache: &ClientCache,
    context: &str,
    build: B,
    op: F,
) -> Result<T, Failure>
where
    B: Fn() -> BFut,
    BFut: Future<Output = Result<C, String>>,
    C: Into<BuiltClient>,
    F: Fn(Client) -> Fut,
    Fut: Future<Output = Result<T, Failure>>,
{
    let mut retried = false;
    loop {
        let (generation, client) = cache
            .get_or_build(context, &build)
            .await
            .map_err(Failure::message)?;
        match op(client).await {
            Err(failure) if failure.unauthorized && !retried => {
                cache.invalidate(context, generation).await;
                retried = true;
            }
            outcome => return outcome,
        }
    }
}

#[tauri::command]
fn list_connections(cache: State<'_, ClientCache>) -> Result<Vec<ConnectionInfo>, String> {
    if cache.connections.is_empty() {
        cache
            .connections
            .register(None, load_kubeconfig()?.config)?;
    }
    Ok(cache.connections.list())
}

#[tauri::command]
fn trust_connections(
    cache: State<'_, ClientCache>,
    ids: Vec<String>,
) -> Result<Vec<ConnectionInfo>, String> {
    cache.connections.trust(&ids)
}

/// The container terminals and port-forwards of a connection that was replaced, reloaded or removed
/// end with it.
fn end_changed_terminals(
    cache: &ClientCache,
    terminals: &pty::PtyHub,
    forwards: &port_forward::PortForwardHub,
) {
    let current = |id: &str| {
        cache
            .connections
            .snapshot(id)
            .ok()
            .map(|snapshot| snapshot.cache_key)
    };
    terminals.revalidate(current);
    forwards.revalidate(current);
}

#[tauri::command]
fn renew_authentication(
    cache: State<'_, ClientCache>,
    runs: State<'_, kubectl_run::RunHub>,
    terminals: State<'_, pty::PtyHub>,
    forwards: State<'_, port_forward::PortForwardHub>,
    ids: Vec<String>,
) -> Result<Vec<ConnectionInfo>, String> {
    // Revision changes obsolete in-flight work, including pending 401 retries.
    let rows = cache.renew(&ids)?;
    runs.revalidate(&cache.connections);
    end_changed_terminals(&cache, &terminals, &forwards);
    Ok(rows)
}

#[tauri::command]
async fn reload_connections(
    cache: State<'_, ClientCache>,
    runs: State<'_, kubectl_run::RunHub>,
    terminals: State<'_, pty::PtyHub>,
    forwards: State<'_, port_forward::PortForwardHub>,
) -> Result<connections::ReloadResult, String> {
    let connections = cache.connections.clone();
    let result = tauri::async_runtime::spawn_blocking(move || connections.reload()).await;
    runs.revalidate(&cache.connections);
    end_changed_terminals(&cache, &terminals, &forwards);
    cache
        .slots
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clear();
    result.map_err(|_| "Não foi possível recarregar as fontes. Tente novamente.".into())
}

/// Recheck the revision before building, including a retry after 401, and before
/// publishing results. Work already on the network can finish, but is obsolete.
async fn with_connection<T, F, Fut>(cache: &ClientCache, id: &str, op: F) -> Result<T, Failure>
where
    F: Fn(Client) -> Fut,
    Fut: Future<Output = Result<T, Failure>>,
{
    connection_op(cache, id, Use::Reads, op).await
}

/// Like `with_connection`, with a client that never retries a request on its own.
async fn with_write_connection<T, F, Fut>(
    cache: &ClientCache,
    id: &str,
    op: F,
) -> Result<T, Failure>
where
    F: Fn(Client) -> Fut,
    Fut: Future<Output = Result<T, Failure>>,
{
    connection_op(cache, id, Use::Write, op).await
}

/// Like `with_connection`, with a client for long-lived responses: no read timeout, since a quiet
/// watch or log stream is healthy. It is cached and replaced together with the normal client.
async fn with_stream_connection<T, F, Fut>(
    cache: &ClientCache,
    id: &str,
    op: F,
) -> Result<T, Failure>
where
    F: Fn(Client) -> Fut,
    Fut: Future<Output = Result<T, Failure>>,
{
    connection_op(cache, id, Use::Stream, op).await
}

async fn connection_op<T, F, Fut>(
    cache: &ClientCache,
    id: &str,
    usage: Use,
    op: F,
) -> Result<T, Failure>
where
    F: Fn(Client) -> Fut,
    Fut: Future<Output = Result<T, Failure>>,
{
    let snapshot = cache.connections.snapshot(id).map_err(Failure::message)?;
    let slot = match usage {
        Use::Reads => snapshot.cache_key.clone(),
        Use::Stream => format!("{}#stream", snapshot.cache_key),
        Use::Write => format!("{}#write", snapshot.cache_key),
    };
    let outcome = with_client(
        cache,
        &slot,
        || async {
            cache.connections.ensure_current(id, &snapshot.cache_key)?;
            let client =
                build_client_for(snapshot.config.clone(), &snapshot.context, usage).await?;
            cache.connections.ensure_current(id, &snapshot.cache_key)?;
            Ok(client)
        },
        |client| {
            let op = &op;
            let key = &snapshot.cache_key;
            async move {
                cache
                    .connections
                    .ensure_current(id, key)
                    .map_err(Failure::message)?;
                op(client).await
            }
        },
    )
    .await;
    cache
        .connections
        .ensure_current(id, &snapshot.cache_key)
        .map_err(Failure::message)?;
    outcome
}

#[tauri::command]
async fn import_kubeconfig(
    app: tauri::AppHandle,
    cache: State<'_, ClientCache>,
    runs: State<'_, kubectl_run::RunHub>,
    terminals: State<'_, pty::PtyHub>,
    forwards: State<'_, port_forward::PortForwardHub>,
) -> Result<Option<Vec<ConnectionInfo>>, String> {
    let selected =
        tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_file())
            .await
            .map_err(|_| "Não foi possível abrir o seletor de arquivo.".to_string())?;
    let Some(selected) = selected else {
        return Ok(None);
    };
    let path = selected
        .into_path()
        .map_err(|_| "Selecione um arquivo local.".to_string())?;
    let rows = tauri::async_runtime::spawn_blocking({
        let connections = cache.connections.clone();
        move || {
            let (path, config) = connections::read_selected(&path)?;
            connections.register(Some(path), config)
        }
    })
    .await
    .map_err(|_| "Não foi possível importar o kubeconfig.".to_string())??;
    runs.revalidate(&cache.connections);
    end_changed_terminals(&cache, &terminals, &forwards);
    cache
        .slots
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clear();
    Ok(Some(rows))
}

fn now_epoch() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0)
}

/// Values the UI needs but must not define itself, so Rust stays the one source.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppConfig {
    timeout_seconds: u64,
    context_deadline_seconds: u64,
    supported_min: u32,
    supported_max: u32,
    page_size: u32,
    max_pages: usize,
    max_streams: usize,
    max_streams_per_connection: usize,
    max_log_streams: usize,
}

fn app_config() -> AppConfig {
    AppConfig {
        timeout_seconds: KUBE_TIMEOUT.as_secs(),
        context_deadline_seconds: CONTEXT_DEADLINE.as_secs(),
        supported_min: SUPPORTED_MINOR_MIN,
        supported_max: SUPPORTED_MINOR_MAX,
        page_size: PAGE_SIZE,
        max_pages: MAX_PAGES,
        max_streams: watch::MAX_STREAMS,
        max_streams_per_connection: watch::MAX_STREAMS_PER_CONNECTION,
        max_log_streams: logs::MAX_LOG_STREAMS,
    }
}

/// Read-only and local: no kubeconfig access and no network.
#[tauri::command]
fn get_app_config() -> AppConfig {
    app_config()
}

/// Server version of one context plus whether it falls in the declared range.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ClusterVersion {
    context: String,
    major: String,
    minor: String,
    git_version: String,
    supported: bool,
}

/// Providers report minors such as "36+"; keep only the digits.
fn parse_minor(minor: &str) -> Option<u32> {
    let digits: String = minor.chars().filter(char::is_ascii_digit).collect();
    digits.parse().ok()
}

fn cluster_version(
    context: &str,
    major: &str,
    minor: &str,
    git_version: &str,
) -> Result<ClusterVersion, String> {
    let number = parse_minor(minor)
        .ok_or_else(|| "Não foi possível interpretar a versão do cluster.".to_string())?;
    Ok(ClusterVersion {
        context: context.to_string(),
        major: major.to_string(),
        minor: minor.to_string(),
        git_version: git_version.to_string(),
        supported: (SUPPORTED_MINOR_MIN..=SUPPORTED_MINOR_MAX).contains(&number),
    })
}

/// Reads `/version` as plain JSON, not the typed `Info`, which requires every
/// field and would turn a slightly different server into a hard failure. Only
/// the three needed strings are read; a missing or non-string one is a handled
/// error, never a panic.
fn cluster_version_from_json(context: &str, info: &Value) -> Result<ClusterVersion, String> {
    let field = |name: &str| info.get(name).and_then(Value::as_str);
    match (field("major"), field("minor"), field("gitVersion")) {
        (Some(major), Some(minor), Some(git_version)) => {
            cluster_version(context, major, minor, git_version)
        }
        _ => Err("A resposta de versão do cluster está incompleta.".to_string()),
    }
}

async fn read_version(client: Client, context: &str) -> Result<ClusterVersion, Failure> {
    // `Request::list` with default params is a plain `GET /version`; it avoids
    // adding the `http` crate just to build the request.
    let request = kube::core::Request::new("/version")
        .list(&ListParams::default())
        .map_err(|_| Failure::message("Falha ao consultar o cluster."))?;
    let info: Value = call(KUBE_TIMEOUT, client.request(request))
        .await
        .map_err(CallError::into_failure)?;
    cluster_version_from_json(context, &info).map_err(Failure::message)
}

async fn get_version_with(cache: &ClientCache, context: &str) -> Result<ClusterVersion, String> {
    // Trust is checked even on a cache hit. A replaced source gets a different key.
    within_context_deadline(
        CONTEXT_DEADLINE,
        context,
        with_connection(cache, context, |client| read_version(client, context)),
    )
    .await
    .map_err(|failure| failure.message)
}

/// Read-only: a single GET on `/version` against the named context.
#[tauri::command]
async fn get_cluster_version(
    cache: State<'_, ClientCache>,
    queries: State<'_, query_control::Queries>,
    window: tauri::Window,
    ticket: query_control::Ticket,
    context: String,
) -> Result<ClusterVersion, String> {
    queries
        .run(
            window.label(),
            ticket,
            get_version_with(cache.inner(), &context),
        )
        .await
}

#[tauri::command]
fn cancel_queries(
    queries: State<'_, query_control::Queries>,
    window: tauri::Window,
    ticket: query_control::Ticket,
) -> Result<(), String> {
    queries.cancel(window.label(), ticket)
}

/// What to do after a page: stop, fetch the next one, or stop early because the
/// page limit was reached while the server still had more.
#[derive(Debug, PartialEq)]
enum NextPage {
    Done,
    Fetch(String),
    Partial,
}

fn next_page(continue_token: Option<String>, pages_fetched: usize, max_pages: usize) -> NextPage {
    match continue_token.filter(|token| !token.is_empty()) {
        None => NextPage::Done,
        Some(_) if pages_fetched >= max_pages => NextPage::Partial,
        Some(token) => NextPage::Fetch(token),
    }
}

/// Ceiling for context listings running at once in the whole app, whatever the window,
/// lane or query. Each query already runs one task per context and a newer query cancels
/// the older one of its lane, so this only bites when many windows or contexts pile up.
/// Waiting for a slot counts against the context's own deadline, so a full house ends in
/// the usual per-context timeout and never in a hang.
pub(crate) const MAX_CONCURRENT_LISTINGS: usize = 16;

fn listing_slots() -> std::sync::Arc<tokio::sync::Semaphore> {
    static SLOTS: std::sync::OnceLock<std::sync::Arc<tokio::sync::Semaphore>> =
        std::sync::OnceLock::new();
    SLOTS
        .get_or_init(|| std::sync::Arc::new(tokio::sync::Semaphore::new(MAX_CONCURRENT_LISTINGS)))
        .clone()
}

/// Runs `search` for every context in parallel, each under its own total deadline,
/// and returns one result per context in the given order. A context that fails or
/// runs out of time only affects its own result.
async fn search_contexts<S, Fut>(
    contexts: Vec<String>,
    limit: Duration,
    search: S,
) -> Vec<ContextResult>
where
    S: Fn(String) -> Fut,
    Fut: Future<Output = Result<ListOutcome, Failure>> + Send + 'static,
{
    search_contexts_within(listing_slots(), contexts, limit, search).await
}

async fn search_contexts_within<S, Fut>(
    slots: std::sync::Arc<tokio::sync::Semaphore>,
    contexts: Vec<String>,
    limit: Duration,
    search: S,
) -> Vec<ContextResult>
where
    S: Fn(String) -> Fut,
    Fut: Future<Output = Result<ListOutcome, Failure>> + Send + 'static,
{
    // JoinSet aborts every child when this query is cancelled/dropped.
    let mut tasks = tokio::task::JoinSet::new();
    let mut results = Vec::with_capacity(contexts.len());
    for (index, context) in contexts.into_iter().enumerate() {
        let work = search(context.clone());
        let slots = slots.clone();
        results.push(context_result(
            context.clone(),
            Err(Failure::message("Falha ao consultar o contexto.")),
        ));
        tasks.spawn(async move {
            let limited = async {
                // The semaphore is never closed; a failed acquire cannot happen.
                let _slot = slots.acquire_owned().await;
                work.await
            };
            (
                index,
                context_result(
                    context.clone(),
                    within_context_deadline(limit, &context, limited).await,
                ),
            )
        });
    }
    while let Some(outcome) = tasks.join_next().await {
        if let Ok((index, result)) = outcome {
            results[index] = result;
        }
    }
    results
}

#[cfg(test)]
#[path = "tests/run_stub.rs"]
mod run_stub;
#[cfg(test)]
#[path = "tests/support.rs"]
mod test_support;
#[cfg(test)]
use test_support::list_resources_with;

/// Lists one resource kind in several contexts at once. Contexts run in parallel,
/// each with its own cached client, and each reports its own result, so a context
/// that is down or slow never hides the others. Read-only: GET only.
#[tauri::command]
async fn list_resources(
    cache: State<'_, ClientCache>,
    queries: State<'_, query_control::Queries>,
    window: tauri::Window,
    ticket: query_control::Ticket,
    request: resources::ListResourcesRequest,
) -> Result<Vec<ContextResult>, String> {
    queries
        .run(
            window.label(),
            ticket,
            resource_query::list(cache.inner().clone(), request),
        )
        .await
}

fn validate_namespace(namespace: &str) -> Result<(), String> {
    if namespace.is_empty()
        || namespace.len() > 63
        || !namespace
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        || !namespace.as_bytes()[0].is_ascii_alphanumeric()
        || !namespace.as_bytes()[namespace.len() - 1].is_ascii_alphanumeric()
    {
        return Err("Namespace inválido. Use até 63 letras minúsculas, números ou hífens, começando e terminando com letra ou número.".into());
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(ClientCache::default())
        .manage(query_control::Queries::default())
        .manage(watch::Hub::default())
        .manage(logs::LogHub::default())
        .manage(kubectl_run::RunHub::default())
        .manage(pty::PtyHub::default())
        .manage(port_forward::PortForwardHub::default())
        .manage(resource_apply::Writes::default())
        .manage(delete_batch::DeleteHub::default())
        .setup(|app| {
            use tauri::Manager;
            // The console's history and favourites live in the app data directory; without one
            // they only live in memory.
            let store = match app.path().app_data_dir() {
                Ok(dir) => kubectl_store::KubectlStore::open(
                    dir.join("kubectl-console.json"),
                    kubectl_store::now_secs(),
                ),
                Err(_) => kubectl_store::KubectlStore::default(),
            };
            app.manage(store);
            // Preferences never stop the app from opening: a missing or damaged file means defaults.
            let preferences = match app.path().app_data_dir() {
                Ok(dir) => preferences::PreferencesStore::open(dir.join("preferences.json")),
                Err(_) => preferences::PreferencesStore::default(),
            };
            // The marks of protected contexts reach the guard before the first command can run.
            let preferences =
                preferences.linked(app.state::<ClientCache>().connections.protection().clone());
            app.manage(preferences);
            // The session (tabs and selection) never stops the app from opening either.
            let session = match app.path().app_data_dir() {
                Ok(dir) => session_state::SessionStore::open(dir.join("session.json")),
                Err(_) => session_state::SessionStore::default(),
            };
            app.manage(session);
            app.manage(workspace::WorkspaceHub::default());
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                use tauri::Manager;
                window
                    .state::<query_control::Queries>()
                    .close(window.label());
                window.state::<watch::Hub>().close(window.label());
                window.state::<logs::LogHub>().close(window.label());
                window.state::<kubectl_run::RunHub>().close(window.label());
                window.state::<pty::PtyHub>().close_window(window.label());
                window
                    .state::<port_forward::PortForwardHub>()
                    .close_window(window.label());
                window
                    .state::<delete_batch::DeleteHub>()
                    .close_window(window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            ping,
            list_kube_contexts,
            list_connections,
            trust_connections,
            renew_authentication,
            diagnostics::diagnose_environment,
            diagnostics::diagnose_connection,
            import_kubeconfig,
            reload_connections,
            list_resources,
            custom_resources::list_custom_resources,
            resource_detail::get_resource_detail,
            resource_edit::review_edit,
            resource_apply::apply_edit,
            resource_create::review_create,
            resource_create::create_resource,
            resource_patch::review_patch,
            resource_patch::apply_patch,
            workload_ops::workload_plan,
            workload_ops::scale_workload,
            workload_ops::restart_workload,
            workload_ops::rollout_status,
            deployment_rollback::rollout_history,
            deployment_rollback::rollback_deployment,
            cronjob_job::create_job_from_cronjob,
            resource_delete::delete_resource,
            delete_batch::delete_batch_start,
            delete_batch::delete_batch_poll,
            delete_batch::delete_batch_cancel,
            delete_batch::delete_batch_release,
            terminal::terminal_shells,
            dependencies::terminal_dependencies,
            terminal::terminal_open_local,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_poll,
            terminal::terminal_close,
            container_exec::terminal_open_container,
            terminal_targets::terminal_open_scoped,
            terminal_targets::terminal_open_workload,
            port_forward::port_forward_plan,
            port_forward::port_forward_saved_plan,
            port_forward::port_forward_saved_start,
            port_forward::port_forward_open,
            port_forward::port_forward_list,
            port_forward::port_forward_reconnect_plan,
            port_forward::port_forward_reconnect,
            port_forward::port_forward_probe,
            port_forward::port_forward_close,
            relations::get_resource_relations,
            watch::watch_start,
            watch::watch_poll,
            watch::watch_stop,
            watch::watch_refresh,
            logs::logs_start,
            logs::logs_poll,
            logs::logs_stop,
            logs::logs_sources,
            logs::export_logs,
            metrics::get_metrics,
            problems::get_problems,
            kubectl::locate_kubectl,
            kubectl::preview_kubectl,
            kubectl_run::kubectl_run,
            kubectl_run::kubectl_poll,
            kubectl_run::kubectl_cancel,
            kubectl_run::kubectl_release,
            kubectl_store::kubectl_store,
            kubectl_store::kubectl_history_enable,
            kubectl_store::kubectl_history_delete,
            kubectl_store::kubectl_history_clear,
            kubectl_store::kubectl_favorite_save,
            kubectl_store::kubectl_favorite_delete,
            preferences::preferences_get,
            preferences::preferences_update,
            preferences::preferences_import_legacy,
            protection::protection_status,
            protection::protection_unlock,
            protection::protection_lock,
            session_state::session_state_get,
            session_state::session_state_save,
            session_state::session_state_remember,
            workspace::workspace_export,
            workspace::workspace_import_preview,
            workspace::workspace_import_apply,
            workspace::workspace_import_cancel,
            cancel_queries,
            get_cluster_version,
            get_app_config
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // Nothing the console started may outlive the app.
            if matches!(event, tauri::RunEvent::Exit) {
                use tauri::Manager;
                app.state::<kubectl_run::RunHub>().close_all();
                app.state::<pty::PtyHub>().close_all();
                app.state::<port_forward::PortForwardHub>().close_all();
            }
        });
}

#[cfg(test)]
#[path = "tests/lib.rs"]
mod tests;
