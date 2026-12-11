//! Logs of up to eight sources (a container of a Pod each), read-only. Every source is revalidated
//! against the cluster (Pod UID and container) before its stream opens, uses a client without a
//! read timeout (a quiet container is healthy), and keeps its origin on every line. Lines reach
//! the UI through sequenced long polls, like the watches: a consumer that stops reading is
//! detected by its lease, a slow one loses the oldest lines and is told how many, and memory is
//! bounded in lines, bytes and line length. A followed stream that the cluster closes while its
//! container still runs is reopened a few times, with a notice in the output: there is no
//! history of our own, so lines can be missing or repeated across a reconnection.
use super::*;
use crate::{relations, resource_detail};
use futures_util::io::AsyncBufReadExt;
use k8s_openapi::api::core::v1::Pod;
use kube::api::LogParams;
use resources::ResourceRef;
use serde::Deserialize;
use std::collections::{HashMap, VecDeque};
use std::pin::Pin;
use std::time::Instant;
use tokio::sync::Notify;

pub(crate) const DEFAULT_TAIL: u32 = 200;
pub(crate) const MAX_TAIL: u32 = 5000;
/// A week: the API takes seconds, and older logs are rotated away by any kubelet.
pub(crate) const MAX_SINCE_SECONDS: u32 = 7 * 24 * 3600;
/// Log sessions open at once in the app, and sources (streams) in one session.
pub(crate) const MAX_LOG_STREAMS: usize = 6;
pub(crate) const MAX_SOURCES: usize = 8;
/// Pods listed when looking for the sources of a workload.
const MAX_DISCOVERED_PODS: usize = 50;
const PLACEHOLDER_TRUNCATED: &str = " …[linha truncada]";
const UNKNOWN: &str = "Leitura de logs desconhecida ou encerrada.";
const RECONNECTING: &str =
    "Conexão de logs encerrada pelo cluster; reconectando. Linhas podem faltar ou repetir.";

#[derive(Debug, Clone)]
pub(crate) struct LogPolicy {
    pub max_lines: usize,
    pub max_bytes: usize,
    pub max_line_bytes: usize,
    /// A session nobody polls for this long ends by itself.
    pub lease: Duration,
    pub check_interval: Duration,
    /// Reopening a followed stream the cluster closed: how long to wait and how many times in a
    /// row without any data before giving up.
    pub reconnect_delay: Duration,
    pub max_reconnects: u32,
}

impl Default for LogPolicy {
    fn default() -> Self {
        Self {
            max_lines: 5000,
            max_bytes: 2 * 1024 * 1024,
            max_line_bytes: 16 * 1024,
            lease: Duration::from_secs(90),
            check_interval: Duration::from_millis(250),
            reconnect_delay: Duration::from_secs(2),
            max_reconnects: 5,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SourceRequest {
    /// The Pod, with the UID the tab learned it with.
    pub reference: ResourceRef,
    pub container: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LogRequest {
    pub sources: Vec<SourceRequest>,
    #[serde(default)]
    pub tail_lines: Option<u32>,
    #[serde(default)]
    pub since_seconds: Option<u32>,
    #[serde(default)]
    pub previous: bool,
    #[serde(default)]
    pub timestamps: bool,
}

/// A validated request: one connection, one to eight distinct containers and the API options.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LogScope {
    pub sources: Vec<(ResourceRef, String)>,
    pub tail_lines: u32,
    pub since_seconds: Option<u32>,
    pub previous: bool,
    pub timestamps: bool,
}

impl LogRequest {
    pub(crate) fn scope(self) -> Result<LogScope, String> {
        if self.sources.is_empty() || self.sources.len() > MAX_SOURCES {
            return Err(format!("Escolha de 1 a {MAX_SOURCES} origens de logs."));
        }
        let mut seen = std::collections::HashSet::new();
        let connection = self.sources[0].reference.connection_id.clone();
        for source in &self.sources {
            if resource_detail::validate(&source.reference)? != Some(Kind::Pods) {
                return Err("Logs só estão disponíveis para Pods.".into());
            }
            if source.reference.connection_id != connection {
                return Err("As origens de uma leitura são de uma só conexão.".into());
            }
            if !custom_resources::dns_label(&source.container, 63) {
                return Err("Nome de container inválido.".into());
            }
            if !seen.insert((source.reference.uid.clone(), source.container.clone())) {
                return Err("Origem de logs repetida.".into());
            }
        }
        let tail_lines = self.tail_lines.unwrap_or(DEFAULT_TAIL);
        if !(1..=MAX_TAIL).contains(&tail_lines) {
            return Err(format!("Use de 1 a {MAX_TAIL} linhas."));
        }
        if self
            .since_seconds
            .is_some_and(|seconds| !(1..=MAX_SINCE_SECONDS).contains(&seconds))
        {
            return Err("O período deve ter de 1 segundo a 7 dias.".into());
        }
        Ok(LogScope {
            sources: self
                .sources
                .into_iter()
                .map(|source| (source.reference, source.container))
                .collect(),
            tail_lines,
            since_seconds: self.since_seconds,
            previous: self.previous,
            timestamps: self.timestamps,
        })
    }
}

impl LogScope {
    pub(crate) fn connection_id(&self) -> &str {
        &self.sources[0].0.connection_id
    }

    /// Previous instances are finished: only the current one is followed.
    fn params(&self, container: &str, resume_seconds: Option<u32>) -> LogParams {
        LogParams {
            container: Some(container.to_string()),
            follow: !self.previous,
            previous: self.previous,
            // A reconnection resumes from where the data stopped, not from the tail.
            tail_lines: resume_seconds.is_none().then(|| i64::from(self.tail_lines)),
            since_seconds: resume_seconds.or(self.since_seconds).map(i64::from),
            timestamps: self.timestamps,
            ..LogParams::default()
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum LogState {
    Connecting,
    Streaming,
    /// The cluster closed the stream: the container ended, restarted, or the logs are over.
    Ended,
    Failed,
    Denied,
    NotFound,
    Stopped,
}

impl LogState {
    fn terminal(self) -> bool {
        !matches!(self, LogState::Connecting | LogState::Streaming)
    }
}

/// Where a line came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceInfo {
    pub index: usize,
    pub namespace: String,
    pub pod: String,
    pub container: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct LogLine {
    /// Index in the session's sources; the origin of the line.
    pub src: usize,
    pub text: String,
    /// A message of the reader itself (a reconnection), never a line of the container.
    pub notice: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct SourceState {
    pub state: LogState,
    /// Fixed text; never the cluster's own message.
    pub message: Option<String>,
    /// Reconnections of this source so far.
    pub reconnects: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LogPoll {
    pub seq: u64,
    /// The session as a whole: streaming while any source streams, ended when all ended.
    pub state: LogState,
    pub message: Option<String>,
    pub sources: Vec<SourceState>,
    pub lines: Vec<LogLine>,
    /// Lines this consumer never saw because it read too slowly (dropped by the buffer).
    pub lost: u64,
    /// Lines cut at the maximum length, since the stream began.
    pub truncated: u64,
    pub closed: bool,
}

struct Inner {
    seq: u64,
    lines: VecDeque<(u64, LogLine)>,
    bytes: usize,
    dropped: VecDeque<u64>,
    truncated: u64,
    sources: Vec<SourceState>,
    state: LogState,
    message: Option<String>,
    closed: bool,
    last_poll: Instant,
}

pub(crate) struct LogFeed {
    inner: Mutex<Inner>,
    notify: Notify,
    policy: LogPolicy,
}

/// The state of the session, from its sources.
fn overall(sources: &[SourceState]) -> (LogState, Option<String>) {
    if sources.iter().any(|s| s.state == LogState::Streaming) {
        return (LogState::Streaming, None);
    }
    if sources.iter().any(|s| s.state == LogState::Connecting) {
        return (LogState::Connecting, None);
    }
    let all = |state: LogState| sources.iter().all(|s| s.state == state);
    let message = if sources.len() == 1 {
        sources[0].message.clone()
    } else {
        let ended = sources
            .iter()
            .filter(|s| s.state == LogState::Ended)
            .count();
        Some(format!(
            "{ended} de {} leituras terminaram normalmente; veja o estado de cada origem.",
            sources.len()
        ))
    };
    if sources.iter().any(|s| s.state == LogState::Ended) {
        (LogState::Ended, message)
    } else if all(LogState::Denied) {
        (LogState::Denied, message)
    } else if all(LogState::NotFound) {
        (LogState::NotFound, message)
    } else if sources.iter().any(|s| s.state == LogState::Stopped) {
        (LogState::Stopped, message)
    } else {
        (LogState::Failed, message)
    }
}

impl LogFeed {
    pub(crate) fn new(policy: LogPolicy, sources: usize) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(Inner {
                seq: 0,
                lines: VecDeque::new(),
                bytes: 0,
                dropped: VecDeque::new(),
                truncated: 0,
                sources: vec![
                    SourceState {
                        state: LogState::Connecting,
                        message: None,
                        reconnects: 0,
                    };
                    sources
                ],
                state: LogState::Connecting,
                message: None,
                closed: false,
                last_poll: Instant::now(),
            }),
            notify: Notify::new(),
            policy,
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// One source changed state; the session follows from all of them.
    fn set(&self, source: usize, state: LogState, message: Option<&str>) {
        let mut inner = self.lock();
        if inner.closed {
            return;
        }
        let reconnects = inner.sources[source].reconnects;
        inner.sources[source] = SourceState {
            state,
            message: message.map(str::to_string),
            reconnects,
        };
        let (state, message) = overall(&inner.sources);
        inner.state = state;
        inner.message = message;
        inner.closed = state.terminal();
        inner.seq += 1;
        self.notify.notify_waiters();
    }

    /// Ends every source that has not ended (the reader left).
    fn stop_all(&self, message: &str) {
        let mut inner = self.lock();
        if inner.closed {
            return;
        }
        for source in &mut inner.sources {
            if !source.state.terminal() {
                source.state = LogState::Stopped;
                source.message = Some(message.to_string());
            }
        }
        inner.state = LogState::Stopped;
        inner.message = Some(message.to_string());
        inner.closed = true;
        inner.seq += 1;
        self.notify.notify_waiters();
    }

    fn note_reconnect(&self, source: usize) {
        self.lock().sources[source].reconnects += 1;
    }

    fn push(&self, line: LogLine, truncated: bool) {
        let mut inner = self.lock();
        if inner.closed {
            return;
        }
        inner.seq += 1;
        let seq = inner.seq;
        inner.bytes += line.text.len();
        inner.lines.push_back((seq, line));
        if truncated {
            inner.truncated += 1;
        }
        while inner.lines.len() > self.policy.max_lines || inner.bytes > self.policy.max_bytes {
            let Some((dropped, line)) = inner.lines.pop_front() else {
                break;
            };
            inner.bytes -= line.text.len();
            inner.dropped.push_back(dropped);
            if inner.dropped.len() > 20_000 {
                inner.dropped.pop_front();
            }
        }
        self.notify.notify_waiters();
    }

    fn expired(&self) -> bool {
        let inner = self.lock();
        inner.closed || inner.last_poll.elapsed() > self.policy.lease
    }

    fn poll_now(inner: &Inner, after: u64) -> LogPoll {
        LogPoll {
            seq: inner.seq,
            state: inner.state,
            message: inner.message.clone(),
            sources: inner.sources.clone(),
            lines: inner
                .lines
                .iter()
                .filter(|(seq, _)| *seq > after)
                .map(|(_, line)| line.clone())
                .collect(),
            lost: inner.dropped.iter().filter(|seq| **seq > after).count() as u64,
            truncated: inner.truncated,
            closed: inner.closed,
        }
    }

    pub(crate) async fn poll(&self, after: u64, wait: Duration) -> LogPoll {
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            let mut notified = std::pin::pin!(self.notify.notified());
            notified.as_mut().enable();
            {
                let mut inner = self.lock();
                inner.last_poll = Instant::now();
                if inner.seq > after || inner.closed {
                    return Self::poll_now(&inner, after);
                }
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() || tokio::time::timeout(remaining, notified).await.is_err() {
                return Self::poll_now(&self.lock(), after);
            }
        }
    }
}

/// Text of a log line: lossy UTF-8, and no control characters other than tab (a terminal escape
/// in a log must never act as one).
pub(crate) fn clean(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes)
        .chars()
        .map(|c| {
            if c.is_control() && c != '\t' {
                '\u{FFFD}'
            } else {
                c
            }
        })
        .collect()
}

type LogReader = Pin<Box<dyn futures_util::io::AsyncBufRead + Send>>;

enum Read {
    Finished,
    Broken,
    Replaced,
}

/// Reads the stream line by line, cutting lines at the maximum length. `produced` tells whether
/// any line arrived.
async fn read(
    feed: &LogFeed,
    source: usize,
    mut reader: LogReader,
    connected: &(dyn Fn() -> bool + Sync),
    produced: &mut bool,
) -> Read {
    let max = feed.policy.max_line_bytes;
    let mut line: Vec<u8> = Vec::new();
    let mut cut = false;
    loop {
        if feed.expired() {
            return Read::Finished;
        }
        if !connected() {
            return Read::Replaced;
        }
        let chunk = match tokio::time::timeout(feed.policy.check_interval, reader.fill_buf()).await
        {
            Err(_) => continue,
            Ok(Err(_)) => return Read::Broken,
            Ok(Ok(chunk)) => chunk,
        };
        if chunk.is_empty() {
            if !line.is_empty() || cut {
                emit(feed, source, &mut line, &mut cut);
                *produced = true;
            }
            return Read::Finished;
        }
        let mut used = 0;
        while used < chunk.len() {
            match chunk[used..].iter().position(|b| *b == b'\n') {
                Some(end) => {
                    append(&mut line, &mut cut, &chunk[used..used + end], max);
                    emit(feed, source, &mut line, &mut cut);
                    *produced = true;
                    used += end + 1;
                }
                None => {
                    append(&mut line, &mut cut, &chunk[used..], max);
                    used = chunk.len();
                }
            }
        }
        let consumed = chunk.len();
        reader.consume_unpin(consumed);
    }
}

fn append(line: &mut Vec<u8>, cut: &mut bool, part: &[u8], max: usize) {
    let room = max.saturating_sub(line.len());
    if part.len() > room {
        *cut = true;
    }
    line.extend_from_slice(&part[..part.len().min(room)]);
}

fn emit(feed: &LogFeed, source: usize, line: &mut Vec<u8>, cut: &mut bool) {
    let mut text = clean(line.strip_suffix(b"\r").unwrap_or(line));
    if *cut {
        text.push_str(PLACEHOLDER_TRUNCATED);
    }
    feed.push(
        LogLine {
            src: source,
            text,
            notice: false,
        },
        *cut,
    );
    line.clear();
    *cut = false;
}

fn container_exists(pod: &serde_json::Value, container: &str) -> bool {
    ["containers", "initContainers", "ephemeralContainers"]
        .iter()
        .any(|field| {
            pod.pointer(&format!("/spec/{field}"))
                .and_then(serde_json::Value::as_array)
                .is_some_and(|list| {
                    list.iter().any(|c| {
                        c.get("name").and_then(serde_json::Value::as_str) == Some(container)
                    })
                })
        })
}

/// Whether the cluster reports the container as running right now.
fn container_running(pod: &serde_json::Value, container: &str) -> bool {
    [
        "containerStatuses",
        "initContainerStatuses",
        "ephemeralContainerStatuses",
    ]
    .iter()
    .any(|field| {
        pod.pointer(&format!("/status/{field}"))
            .and_then(serde_json::Value::as_array)
            .is_some_and(|list| {
                list.iter().any(|status| {
                    status.get("name").and_then(serde_json::Value::as_str) == Some(container)
                        && status.pointer("/state/running").is_some()
                })
            })
    })
}

type Refusal = (LogState, String);

fn refusal(failure: Failure) -> Refusal {
    if failure.message.contains("recriado") {
        (LogState::NotFound, failure.message)
    } else if failure.message.contains("HTTP 404") {
        (LogState::NotFound, "O Pod não existe mais.".to_string())
    } else if failure.denied || failure.message.contains("HTTP 403") {
        (
            LogState::Denied,
            "Sem permissão para ler este Pod.".to_string(),
        )
    } else {
        (LogState::Failed, failure.message)
    }
}

/// The Pod must still be the one the source was learned with, and the container must exist in it.
async fn revalidate(
    cache: &ClientCache,
    reference: &ResourceRef,
    container: &str,
) -> Result<serde_json::Value, Refusal> {
    let pod = with_connection(cache, &reference.connection_id, |client| {
        let reference = reference.clone();
        async move {
            let (object, expected) =
                resource_detail::fetch_object(client, &reference, Some(Kind::Pods)).await?;
            resource_detail::verify(&object, &reference, &expected)?;
            Ok(object)
        }
    })
    .await
    .map_err(refusal)?;
    if container_exists(&pod, container) {
        Ok(pod)
    } else {
        Err((
            LogState::NotFound,
            "O container não existe neste Pod.".to_string(),
        ))
    }
}

async fn open_stream(
    cache: &ClientCache,
    reference: &ResourceRef,
    params: LogParams,
) -> Result<LogReader, Refusal> {
    let namespace = reference.namespace.clone().unwrap_or_default();
    with_stream_connection(cache, &reference.connection_id, |client| {
        let (namespace, name, params) = (namespace.clone(), reference.name.clone(), params.clone());
        async move {
            let pods: Api<Pod> = Api::namespaced(client, &namespace);
            let stream = call(KUBE_TIMEOUT, pods.log_stream(&name, &params))
                .await
                .map_err(|error| match error {
                    CallError::Kube(kube::Error::Api(ref status)) if status.code == 403 => {
                        Failure::denied("Sem permissão para ler os logs deste Pod.")
                    }
                    CallError::Kube(kube::Error::Api(ref status)) if status.code == 404 => {
                        Failure::message("Pod ou container não encontrado.")
                    }
                    CallError::Kube(kube::Error::Api(ref status)) if status.code == 400 => {
                        Failure::message(
                            "O cluster recusou a leitura: o container ainda não iniciou ou não há instância anterior.",
                        )
                    }
                    error => error.into_failure(),
                })?;
            let reader: LogReader = Box::pin(stream);
            Ok(reader)
        }
    })
    .await
    .map_err(|failure| {
        if failure.message.starts_with("Pod ou container não encontrado") {
            (LogState::NotFound, failure.message)
        } else {
            refusal(failure)
        }
    })
}

const ENDED: &str = "O cluster encerrou a leitura (fim dos logs, reinício ou saída do container). Linhas podem faltar ou repetir ao reler.";
const LEFT: &str = "Leitura encerrada.";
const REPLACED_LOGS: &str = "A conexão foi substituída; abra os logs de novo.";
const GAVE_UP: &str = "O cluster continua encerrando a leitura; reconexões esgotadas. Linhas podem faltar ou repetir ao reler.";

fn notice(feed: &LogFeed, source: usize, text: &str) {
    feed.push(
        LogLine {
            src: source,
            text: text.to_string(),
            notice: true,
        },
        false,
    );
}

/// One source: validate, open, read, and reopen a followed stream the cluster closed.
async fn run_source(cache: ClientCache, scope: Arc<LogScope>, index: usize, feed: Arc<LogFeed>) {
    let (reference, container) = (&scope.sources[index].0, scope.sources[index].1.clone());
    let revision = match cache.connections.snapshot(&reference.connection_id) {
        Ok(snapshot) => snapshot.cache_key,
        Err(error) => {
            feed.set(index, LogState::Failed, Some(&error.to_string()));
            return;
        }
    };
    let connected = || {
        cache
            .connections
            .ensure_current(&reference.connection_id, &revision)
            .is_ok()
    };
    let mut resume: Option<u32> = None;
    let mut fruitless = 0u32;
    loop {
        if let Err((state, message)) = revalidate(&cache, reference, &container).await {
            feed.set(index, state, Some(&message));
            return;
        }
        if !connected() {
            feed.set(index, LogState::Failed, Some(REPLACED_LOGS));
            return;
        }
        let reader = match open_stream(&cache, reference, scope.params(&container, resume)).await {
            Ok(reader) => reader,
            Err((state, message)) => {
                feed.set(index, state, Some(&message));
                return;
            }
        };
        feed.set(index, LogState::Streaming, None);
        let began = Instant::now();
        let mut produced = false;
        match read(&feed, index, reader, &connected, &mut produced).await {
            Read::Finished if feed.expired() => {
                feed.set(index, LogState::Stopped, Some(LEFT));
                return;
            }
            Read::Replaced => {
                feed.set(index, LogState::Failed, Some(REPLACED_LOGS));
                return;
            }
            Read::Broken | Read::Finished => {}
        }
        // A previous instance is read once; so is a container that is no longer running.
        if scope.previous {
            feed.set(index, LogState::Ended, Some(ENDED));
            return;
        }
        let running = match revalidate(&cache, reference, &container).await {
            Ok(pod) => container_running(&pod, &container),
            Err((state, message)) => {
                feed.set(index, state, Some(&message));
                return;
            }
        };
        fruitless = if produced { 0 } else { fruitless + 1 };
        if !running {
            feed.set(index, LogState::Ended, Some(ENDED));
            return;
        }
        if fruitless > feed.policy.max_reconnects {
            feed.set(index, LogState::Ended, Some(GAVE_UP));
            return;
        }
        notice(&feed, index, RECONNECTING);
        feed.note_reconnect(index);
        let waited = began
            .elapsed()
            .as_secs()
            .min(u64::from(MAX_SINCE_SECONDS) - 2) as u32;
        resume = Some(waited + 2);
        // Wait without holding a dead session: a consumer that left ends the wait.
        let until = Instant::now() + feed.policy.reconnect_delay;
        while Instant::now() < until {
            if feed.expired() {
                feed.set(index, LogState::Stopped, Some(LEFT));
                return;
            }
            tokio::time::sleep(feed.policy.check_interval.min(feed.policy.reconnect_delay)).await;
        }
    }
}

struct Entry {
    window: String,
    feed: Arc<LogFeed>,
    tasks: Vec<tauri::async_runtime::JoinHandle<()>>,
}

impl Entry {
    fn end(self) {
        self.feed.stop_all(LEFT);
        for task in self.tasks {
            task.abort();
        }
    }
}

/// Open log sessions, bounded in number and owned by their window.
#[derive(Default)]
pub(crate) struct LogHub {
    next: std::sync::atomic::AtomicU64,
    entries: Mutex<HashMap<String, Entry>>,
    limit: Option<usize>,
}

impl LogHub {
    #[cfg(test)]
    pub(crate) fn with_limit(limit: usize) -> Self {
        Self {
            limit: Some(limit),
            ..Self::default()
        }
    }

    fn entries(&self) -> std::sync::MutexGuard<'_, HashMap<String, Entry>> {
        self.entries.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn start(
        &self,
        cache: &ClientCache,
        window: &str,
        scope: LogScope,
        policy: LogPolicy,
    ) -> Result<(String, Vec<SourceInfo>), String> {
        let mut entries = self.entries();
        let finished: Vec<String> = entries
            .iter()
            .filter(|(_, entry)| entry.feed.expired())
            .map(|(id, _)| id.clone())
            .collect();
        for id in finished {
            if let Some(entry) = entries.remove(&id) {
                entry.end();
            }
        }
        let limit = self.limit.unwrap_or(MAX_LOG_STREAMS);
        if entries.len() >= limit {
            return Err(format!(
                "Limite de {limit} leituras de logs simultâneas atingido. Pare uma leitura para abrir outra."
            ));
        }
        let id = format!("logs-{}", self.next.fetch_add(1, Ordering::Relaxed) + 1);
        let sources: Vec<SourceInfo> = scope
            .sources
            .iter()
            .enumerate()
            .map(|(index, (pod, container))| SourceInfo {
                index,
                namespace: pod.namespace.clone().unwrap_or_default(),
                pod: pod.name.clone(),
                container: container.clone(),
            })
            .collect();
        let feed = LogFeed::new(policy, sources.len());
        let scope = Arc::new(scope);
        let tasks = (0..sources.len())
            .map(|index| {
                tauri::async_runtime::spawn(run_source(
                    cache.clone(),
                    scope.clone(),
                    index,
                    feed.clone(),
                ))
            })
            .collect();
        entries.insert(
            id.clone(),
            Entry {
                window: window.to_string(),
                feed,
                tasks,
            },
        );
        Ok((id, sources))
    }

    pub(crate) fn stop(&self, window: &str, id: &str) {
        let mut entries = self.entries();
        if entries.get(id).is_some_and(|entry| entry.window == window)
            && let Some(entry) = entries.remove(id)
        {
            entry.end();
        }
    }

    pub(crate) fn close(&self, window: &str) {
        let mut entries = self.entries();
        let ids: Vec<String> = entries
            .iter()
            .filter(|(_, entry)| entry.window == window)
            .map(|(id, _)| id.clone())
            .collect();
        for id in ids {
            if let Some(entry) = entries.remove(&id) {
                entry.end();
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries().len()
    }

    pub(crate) async fn poll(
        &self,
        window: &str,
        id: &str,
        after: u64,
        wait: Duration,
    ) -> Result<LogPoll, String> {
        let feed = self
            .entries()
            .get(id)
            .filter(|entry| entry.window == window)
            .map(|entry| entry.feed.clone())
            .ok_or_else(|| UNKNOWN.to_string())?;
        Ok(feed.poll(after, wait.min(Duration::from_secs(30))).await)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LogStarted {
    id: String,
    sources: Vec<SourceInfo>,
}

/// Starts reading the logs of up to eight containers. Read-only: GETs of the Pods and their logs.
#[tauri::command]
pub(crate) fn logs_start(
    cache: State<'_, ClientCache>,
    hub: State<'_, LogHub>,
    window: tauri::Window,
    request: LogRequest,
) -> Result<LogStarted, String> {
    let scope = request.scope()?;
    cache
        .connections
        .snapshot(scope.connection_id())
        .map_err(|error| error.to_string())?;
    let (id, sources) = hub.start(cache.inner(), window.label(), scope, LogPolicy::default())?;
    Ok(LogStarted { id, sources })
}

/// Lines after `after_seq`, waiting up to `wait_ms` (at most 30 s) for one.
#[tauri::command]
pub(crate) async fn logs_poll(
    hub: State<'_, LogHub>,
    window: tauri::Window,
    id: String,
    after_seq: u64,
    wait_ms: u64,
) -> Result<LogPoll, String> {
    hub.poll(
        window.label(),
        &id,
        after_seq,
        Duration::from_millis(wait_ms),
    )
    .await
}

#[tauri::command]
pub(crate) fn logs_stop(hub: State<'_, LogHub>, window: tauri::Window, id: String) {
    hub.stop(window.label(), &id);
}

// --- discovery of the sources ---------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct DiscoveredPod {
    pub reference: ResourceRef,
    pub containers: Vec<resource_detail::Container>,
}

#[derive(Debug, Serialize)]
pub(crate) struct DiscoveredSources {
    pub pods: Vec<DiscoveredPod>,
    /// More Pods exist than the list shows.
    pub truncated: bool,
    pub note: Option<String>,
}

fn discovered(target: &ResourceRef, pod: &serde_json::Value) -> Option<DiscoveredPod> {
    let metadata = pod.get("metadata")?;
    let text = |field: &str, max: usize| {
        metadata
            .get(field)?
            .as_str()
            .filter(|t| !t.is_empty() && t.len() <= max && !t.chars().any(char::is_control))
    };
    let name = text("name", 253)?;
    let uid = text("uid", 128)
        .filter(|uid| uid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))?;
    let namespace = text("namespace", 63)?;
    Some(DiscoveredPod {
        reference: ResourceRef {
            connection_id: target.connection_id.clone(),
            group: String::new(),
            version: "v1".into(),
            resource: "pods".into(),
            namespace: Some(namespace.to_string()),
            name: name.to_string(),
            uid: uid.to_string(),
        },
        containers: resource_detail::containers_in_spec(pod),
    })
}

pub(crate) async fn discover(
    cache: &ClientCache,
    target: ResourceRef,
) -> Result<DiscoveredSources, String> {
    let kind = resource_detail::validate(&target)?;
    let allowed = matches!(
        kind,
        Some(
            Kind::Pods
                | Kind::Deployments
                | Kind::Replicasets
                | Kind::Statefulsets
                | Kind::Daemonsets
                | Kind::Jobs
        )
    );
    if !allowed {
        return Err("Este tipo não tem logs para ler.".into());
    }
    let id = target.connection_id.clone();
    let revision = cache
        .connections
        .snapshot(&id)
        .map_err(|e| e.to_string())?
        .cache_key;
    let work = with_connection(cache, &id, |client| {
        let target = target.clone();
        async move {
            let (object, expected) =
                resource_detail::fetch_object(client.clone(), &target, kind).await?;
            resource_detail::verify(&object, &target, &expected)?;
            if kind == Some(Kind::Pods) {
                return Ok(DiscoveredSources {
                    pods: discovered(&target, &object).into_iter().collect(),
                    truncated: false,
                    note: None,
                });
            }
            let namespace = target.namespace.as_deref();
            let selection = object
                .pointer("/spec/selector")
                .map_or(relations::Selection::Invalid, relations::selector);
            let relations::Selection::Labels(labels) = selection else {
                return Ok(DiscoveredSources {
                    pods: vec![],
                    truncated: false,
                    note: Some(
                        "O seletor do workload está ausente, vazio ou é inválido: nenhum Pod foi procurado."
                            .into(),
                    ),
                });
            };
            // The Pods of a Deployment belong to its ReplicaSets, so their UIDs are the owners.
            let owners: Vec<String> = if kind == Some(Kind::Deployments) {
                let (sets, _) =
                    relations::list(&client, Kind::Replicasets, namespace, Some(&labels)).await?;
                sets.iter()
                    .filter(|set| relations::owned_by(set, &target.uid).is_some())
                    .filter_map(|set| {
                        set.pointer("/metadata/uid")
                            .and_then(serde_json::Value::as_str)
                            .map(str::to_string)
                    })
                    .collect()
            } else {
                vec![target.uid.clone()]
            };
            let (items, more) =
                relations::list(&client, Kind::Pods, namespace, Some(&labels)).await?;
            let mut pods: Vec<DiscoveredPod> = items
                .iter()
                .filter(|pod| {
                    owners
                        .iter()
                        .any(|uid| relations::owned_by(pod, uid).is_some())
                })
                .filter_map(|pod| discovered(&target, pod))
                .collect();
            pods.sort_by(|a, b| a.reference.name.cmp(&b.reference.name));
            let truncated = more || pods.len() > MAX_DISCOVERED_PODS;
            pods.truncate(MAX_DISCOVERED_PODS);
            Ok(DiscoveredSources {
                pods,
                truncated,
                note: None,
            })
        }
    });
    let result = within_context_deadline(CONTEXT_DEADLINE, &id, work).await;
    cache.connections.ensure_current(&id, &revision)?;
    result.map_err(|failure| failure.message)
}

/// The Pods (and their containers) whose logs a workload or a Pod offers: a Pod itself, or the
/// Pods that name the workload as owner by UID (through its ReplicaSets for a Deployment).
#[tauri::command]
pub(crate) async fn logs_sources(
    cache: State<'_, ClientCache>,
    queries: State<'_, query_control::Queries>,
    window: tauri::Window,
    ticket: query_control::Ticket,
    reference: ResourceRef,
) -> Result<DiscoveredSources, String> {
    queries
        .run(window.label(), ticket, discover(cache.inner(), reference))
        .await
}

// --- explicit export ------------------------------------------------------------------------

/// The largest export: more than the buffers ever hold.
pub(crate) const MAX_EXPORT_BYTES: usize = 8 * 1024 * 1024;

/// Writes the text the user chose to export. Nothing else ever writes logs to disk.
pub(crate) fn write_export(path: &std::path::Path, content: &str) -> Result<(), String> {
    if content.len() > MAX_EXPORT_BYTES {
        return Err("O conteúdo a exportar é grande demais.".into());
    }
    std::fs::write(path, content).map_err(|_| "Não foi possível gravar o arquivo.".to_string())
}

/// Saves the lines the user is looking at, only after a save dialog the user confirms. Returns
/// the file name (never the full path), or null if the dialog was cancelled.
#[tauri::command]
pub(crate) async fn export_logs(
    app: tauri::AppHandle,
    content: String,
) -> Result<Option<String>, String> {
    if content.len() > MAX_EXPORT_BYTES {
        return Err("O conteúdo a exportar é grande demais.".into());
    }
    let chosen = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("Texto", &["txt", "log"])
            .set_file_name("logs.txt")
            .blocking_save_file()
    })
    .await
    .map_err(|_| "Não foi possível abrir o seletor de arquivo.".to_string())?;
    let Some(chosen) = chosen else {
        return Ok(None);
    };
    let path = chosen
        .into_path()
        .map_err(|_| "Selecione um arquivo local.".to_string())?;
    write_export(&path, &content)?;
    Ok(path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned()))
}

#[cfg(test)]
#[path = "tests/logs.rs"]
mod tests;
