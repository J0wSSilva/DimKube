//! Runs a validated read-only kubectl command and streams what it prints. The command, its target
//! and its kubeconfig come from `kubectl.rs`: the DimKube writes the trusted connection's snapshot
//! (only the selected context, cluster and user) to a private temporary file, hands the path to
//! `--kubeconfig`, and deletes it when the run ends. No shell is involved and the process starts
//! with a scrubbed environment.
//!
//! Output is read line by line from stdout and stderr into a bounded buffer and delivered by long
//! poll with a sequence number. A command that prints nothing for hours is not killed: the only
//! things that end a run are the process itself, an explicit cancel, the window closing, and the
//! reader disappearing for longer than the lease (nobody is polling any more). Ending a run kills
//! the whole process tree.
use super::*;
use crate::kubectl::{self, Preview};
use crate::process_tree::ProcessTree;
use futures_util::future::{Either, select};
use kube::config::{Context as KubeContext, Kubeconfig, NamedContext};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::AtomicBool;
use std::time::Instant;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::Notify;

/// Runs open at once in the app.
const MAX_RUNS: usize = 8;
const UNKNOWN: &str = "Execução do kubectl desconhecida ou encerrada.";
const LEFT: &str = "A execução foi encerrada porque o console deixou de acompanhá-la.";
const CANCELLED: &str = "Execução cancelada.";
const CHANGED: &str =
    "A conexão foi recarregada ou deixou de ser confiável; a execução foi encerrada.";
const BUSY: &str = "Já existe uma execução em andamento para este destino (conexão e namespace). Cancele-a ou aguarde o término.";
pub(crate) const TEMP_PREFIX: &str = "dimkube-kubectl-";

#[derive(Clone, Copy, Debug)]
pub(crate) struct RunPolicy {
    pub max_lines: usize,
    pub max_bytes: usize,
    /// Longer lines are cut here (and counted).
    pub max_line: usize,
    /// How long nobody may poll before the run is ended. Not an output timeout.
    pub lease: Duration,
    pub check_interval: Duration,
    /// After the process exits, how long its pipes may stay open (a helper that holds them).
    pub drain_grace: Duration,
}

impl Default for RunPolicy {
    fn default() -> Self {
        Self {
            max_lines: 10_000,
            max_bytes: 4 * 1024 * 1024,
            max_line: 16 * 1024,
            lease: Duration::from_secs(120),
            check_interval: Duration::from_millis(250),
            drain_grace: Duration::from_secs(2),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum RunState {
    Running,
    /// The process ended by itself; see the exit code.
    Exited,
    /// It could not start or its output could not be read.
    Failed,
    Cancelled,
    /// Ended by the app: the window closed or nobody was following the run.
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Stream {
    Stdout,
    Stderr,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct RunLine {
    pub stream: Stream,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunPoll {
    pub seq: u64,
    pub state: RunState,
    pub exit_code: Option<i32>,
    /// The process was ended by a signal (Unix) instead of exiting.
    pub signaled: bool,
    /// Fixed text; never the process's own output.
    pub message: Option<String>,
    /// Milliseconds since the start; final once the run is over.
    pub duration_ms: u64,
    pub lines: Vec<RunLine>,
    /// Lines this consumer never saw because it read too slowly.
    pub lost: u64,
    /// Lines cut at the maximum length, since the start.
    pub truncated: u64,
    pub closed: bool,
}

struct Inner {
    seq: u64,
    lines: VecDeque<(u64, RunLine)>,
    bytes: usize,
    truncated: u64,
    state: RunState,
    exit_code: Option<i32>,
    signaled: bool,
    message: Option<String>,
    duration: Option<Duration>,
    closed: bool,
    last_poll: Instant,
}

pub(crate) struct RunFeed {
    inner: Mutex<Inner>,
    notify: Notify,
    policy: RunPolicy,
    started: Instant,
}

impl RunFeed {
    fn new(policy: RunPolicy) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(Inner {
                seq: 0,
                lines: VecDeque::new(),
                bytes: 0,
                truncated: 0,
                state: RunState::Running,
                exit_code: None,
                signaled: false,
                message: None,
                duration: None,
                closed: false,
                last_poll: Instant::now(),
            }),
            notify: Notify::new(),
            policy,
            started: Instant::now(),
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn push(&self, stream: Stream, text: String, truncated: bool) {
        let mut inner = self.lock();
        if inner.closed {
            return;
        }
        inner.seq += 1;
        let seq = inner.seq;
        inner.bytes += text.len();
        inner.lines.push_back((seq, RunLine { stream, text }));
        if truncated {
            inner.truncated += 1;
        }
        while inner.lines.len() > self.policy.max_lines || inner.bytes > self.policy.max_bytes {
            let Some((_, line)) = inner.lines.pop_front() else {
                break;
            };
            inner.bytes -= line.text.len();
        }
        self.notify.notify_waiters();
    }

    /// Ends the run with its final state. Only the first ending counts.
    fn finish(
        &self,
        state: RunState,
        exit_code: Option<i32>,
        signaled: bool,
        message: Option<&str>,
    ) {
        let mut inner = self.lock();
        if inner.closed {
            return;
        }
        inner.state = state;
        inner.exit_code = exit_code;
        inner.signaled = signaled;
        inner.message = message.map(str::to_string);
        inner.duration = Some(self.started.elapsed());
        inner.closed = true;
        inner.seq += 1;
        self.notify.notify_waiters();
    }

    fn closed(&self) -> bool {
        self.lock().closed
    }

    /// The reader has been away for longer than the lease.
    fn abandoned(&self) -> bool {
        let inner = self.lock();
        !inner.closed && inner.last_poll.elapsed() > self.policy.lease
    }

    /// Finished runs stay readable for a while; running ones for as long as someone follows them.
    fn expired(&self) -> bool {
        let inner = self.lock();
        let idle = inner.last_poll.elapsed();
        if inner.closed {
            idle > Duration::from_secs(30)
        } else {
            idle > self.policy.lease
        }
    }

    fn poll_now(&self, inner: &Inner, after: u64) -> RunPoll {
        RunPoll {
            seq: inner.seq,
            state: inner.state,
            exit_code: inner.exit_code,
            signaled: inner.signaled,
            message: inner.message.clone(),
            duration_ms: inner
                .duration
                .unwrap_or_else(|| self.started.elapsed())
                .as_millis() as u64,
            lines: inner
                .lines
                .iter()
                .filter(|(seq, _)| *seq > after)
                .map(|(_, line)| line.clone())
                .collect(),
            // Lines take consecutive sequence numbers, so everything below the oldest line still
            // kept was dropped, and the reader missed what lies after its own position.
            lost: inner
                .lines
                .front()
                .map_or(0, |(oldest, _)| (*oldest - 1).saturating_sub(after)),
            truncated: inner.truncated,
            closed: inner.closed,
        }
    }

    pub(crate) async fn poll(&self, after: u64, wait: Duration) -> RunPoll {
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            let mut notified = std::pin::pin!(self.notify.notified());
            notified.as_mut().enable();
            {
                let mut inner = self.lock();
                inner.last_poll = Instant::now();
                if inner.seq > after || inner.closed {
                    return self.poll_now(&inner, after);
                }
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() || tokio::time::timeout(remaining, notified).await.is_err() {
                return self.poll_now(&self.lock(), after);
            }
        }
    }
}

// --- the private kubeconfig --------------------------------------------------------------------

fn invalid_target() -> String {
    "O destino da conexão é inválido.".to_string()
}

/// What kubectl needs to reach the selected context and nothing else: the context, its cluster and
/// its user. The kubeconfig's current context and every other context stay out of the file.
fn minimal(
    config: &Kubeconfig,
    context: &str,
    namespace: Option<&str>,
) -> Result<Kubeconfig, String> {
    let named = config
        .contexts
        .iter()
        .find(|candidate| candidate.name == context)
        .ok_or_else(invalid_target)?;
    let KubeContext { cluster, user, .. } = named.context.as_ref().ok_or_else(invalid_target)?;
    let cluster = config
        .clusters
        .iter()
        .find(|candidate| &candidate.name == cluster)
        .ok_or_else(invalid_target)?;
    let user = match user {
        Some(name) => Some(
            config
                .auth_infos
                .iter()
                .find(|candidate| &candidate.name == name)
                .ok_or_else(invalid_target)?,
        ),
        None => None,
    };
    // Same rules as the queries of the app: kubectl would otherwise run a plugin the app itself
    // refuses (a network path, a script, a mix of credentials), with the whole `exec` of the file.
    if let Some(auth) = user.and_then(|user| user.auth_info.as_ref()) {
        crate::authentication::check(auth).map_err(crate::authentication::AuthIssue::message)?;
    }
    Ok(Kubeconfig {
        clusters: vec![cluster.clone()],
        auth_infos: user.cloned().into_iter().collect(),
        contexts: vec![pinned(named, namespace)],
        current_context: Some(context.to_string()),
        api_version: Some("v1".into()),
        kind: Some("Config".into()),
        ..Kubeconfig::default()
    })
}

/// The context as the file carries it, with the namespace fixed when one is asked for.
fn pinned(named: &NamedContext, namespace: Option<&str>) -> NamedContext {
    let mut named = named.clone();
    if let (Some(namespace), Some(context)) = (namespace, named.context.as_mut()) {
        context.namespace = Some(namespace.to_string());
    }
    named
}

fn unique() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    hasher.write_u32(std::process::id());
    hasher.write_u128(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_nanos()),
    );
    hasher.finish()
}

/// A kubeconfig in a directory only the user can read, removed when the run ends (or the guard is
/// dropped). The directory is also the command's working directory.
pub(crate) struct TempKubeconfig {
    dir: PathBuf,
    file: PathBuf,
    removed: AtomicBool,
}

impl TempKubeconfig {
    pub(crate) fn create(config: &Kubeconfig, context: &str, root: &Path) -> Result<Self, String> {
        Self::create_scoped(config, context, None, root)
    }

    /// Like `create`, with the context's namespace fixed to `namespace` when given.
    pub(crate) fn create_scoped(
        config: &Kubeconfig,
        context: &str,
        namespace: Option<&str>,
        root: &Path,
    ) -> Result<Self, String> {
        let content = serde_json::to_vec(&minimal(config, context, namespace)?)
            .map_err(|_| "Não foi possível preparar o kubeconfig da conexão.".to_string())?;
        let failed = || "Não foi possível criar o kubeconfig temporário da execução.".to_string();
        let mut attempts = 0;
        let dir = loop {
            attempts += 1;
            let dir = root.join(format!(
                "{TEMP_PREFIX}{}-{:016x}",
                std::process::id(),
                unique()
            ));
            #[cfg_attr(not(unix), allow(unused_mut))]
            let mut builder = std::fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            match builder.create(&dir) {
                Ok(()) => break dir,
                Err(_) if attempts < 5 => {}
                Err(_) => return Err(failed()),
            }
        };
        let file = dir.join("config");
        let guard = Self {
            dir,
            file,
            removed: AtomicBool::new(false),
        };
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        use std::io::Write;
        // On error the guard removes the directory when it is dropped.
        options
            .open(&guard.file)
            .and_then(|mut file| file.write_all(&content))
            .map_err(|_| failed())?;
        Ok(guard)
    }

    pub(crate) fn path(&self) -> &Path {
        &self.file
    }

    pub(crate) fn dir(&self) -> &Path {
        &self.dir
    }

    /// Deletes the directory. The process using it may still be closing its handles for a moment,
    /// so a few short retries; safe to repeat.
    pub(crate) fn remove(&self) {
        if self.removed.swap(true, Ordering::AcqRel) {
            return;
        }
        for attempt in 0..40 {
            if std::fs::remove_dir_all(&self.dir).is_ok() || !self.dir.exists() {
                return;
            }
            if attempt < 39 {
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    }
}

impl Drop for TempKubeconfig {
    fn drop(&mut self) {
        self.remove();
    }
}

/// Removes directories a crashed app left behind: ours by name, not this process's, and older
/// than `min_age`.
fn sweep_stale(root: &Path, min_age: Duration) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    let own = format!("{TEMP_PREFIX}{}-", std::process::id());
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with(TEMP_PREFIX) || name.starts_with(&own) {
            continue;
        }
        let old = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age >= min_age);
        if old && entry.path().is_dir() {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

// --- reading the output ------------------------------------------------------------------------

/// Reads a pipe line by line, cutting lines at the maximum length. A last line without a newline is
/// delivered at the end. Control characters never reach the screen (see `logs::clean`).
async fn pump(mut reader: impl AsyncRead + Unpin, stream: Stream, feed: Arc<RunFeed>) {
    let max = feed.policy.max_line;
    let mut chunk = vec![0u8; 8192];
    let mut line: Vec<u8> = Vec::new();
    let mut cut = false;
    let emit = |line: &mut Vec<u8>, cut: &mut bool| {
        if line.last() == Some(&b'\r') {
            line.pop();
        }
        feed.push(stream, logs::clean(line), *cut);
        line.clear();
        *cut = false;
    };
    loop {
        let read = match reader.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(read) => read,
        };
        for part in chunk[..read].split_inclusive(|byte| *byte == b'\n') {
            let (body, complete) = match part.split_last() {
                Some((b'\n', rest)) => (rest, true),
                _ => (part, false),
            };
            let room = max.saturating_sub(line.len());
            if body.len() > room {
                line.extend_from_slice(&body[..room]);
                cut = true;
            } else {
                line.extend_from_slice(body);
            }
            if complete {
                emit(&mut line, &mut cut);
            }
        }
    }
    if !line.is_empty() || cut {
        emit(&mut line, &mut cut);
    }
}

// --- the run -----------------------------------------------------------------------------------

struct Job {
    binary: PathBuf,
    args: Vec<String>,
    config: Arc<TempKubeconfig>,
}

enum Wake {
    Exited(std::io::Result<std::process::ExitStatus>),
    Cancel,
    Tick,
}

async fn next_wake(child: &mut tokio::process::Child, cancel: &Notify, interval: Duration) -> Wake {
    let exit = std::pin::pin!(child.wait());
    let cancelled = std::pin::pin!(cancel.notified());
    let tick = std::pin::pin!(tokio::time::sleep(interval));
    match select(exit, select(cancelled, tick)).await {
        Either::Left((status, _)) => Wake::Exited(status),
        Either::Right((Either::Left(_), _)) => Wake::Cancel,
        Either::Right((Either::Right(_), _)) => Wake::Tick,
    }
}

fn exit_parts(status: &std::process::ExitStatus) -> (Option<i32>, bool) {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        (status.code(), status.signal().is_some())
    }
    #[cfg(not(unix))]
    {
        (status.code(), false)
    }
}

/// Waits for the output tasks to end, up to `grace`; returns whether they did.
async fn drained(readers: &mut [tauri::async_runtime::JoinHandle<()>], grace: Duration) -> bool {
    let all = async {
        for reader in readers.iter_mut() {
            let _ = reader.await;
        }
    };
    tokio::time::timeout(grace, all).await.is_ok()
}

async fn execute(feed: Arc<RunFeed>, tree: Arc<ProcessTree>, cancel: Arc<Notify>, job: Job) {
    let mut command = tokio::process::Command::new(&job.binary);
    command
        .args(&job.args)
        .current_dir(job.config.dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    kubectl::clean_environment(&mut command);
    ProcessTree::configure(&mut command);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            job.config.remove();
            feed.finish(
                RunState::Failed,
                None,
                false,
                Some(&kubectl::spawn_message(&error)),
            );
            return;
        }
    };
    if tree.attach(&child).is_err() {
        let _ = child.start_kill();
        let _ = tokio::time::timeout(Duration::from_secs(5), child.wait()).await;
        job.config.remove();
        feed.finish(
            RunState::Failed,
            None,
            false,
            Some("Não foi possível isolar o processo do kubectl para encerrá-lo com segurança."),
        );
        return;
    }
    let mut readers = Vec::new();
    if let Some(out) = child.stdout.take() {
        readers.push(tauri::async_runtime::spawn(pump(
            out,
            Stream::Stdout,
            feed.clone(),
        )));
    }
    if let Some(err) = child.stderr.take() {
        readers.push(tauri::async_runtime::spawn(pump(
            err,
            Stream::Stderr,
            feed.clone(),
        )));
    }

    let outcome = loop {
        match next_wake(&mut child, &cancel, feed.policy.check_interval).await {
            Wake::Exited(status) => break Ok(status),
            Wake::Cancel => break Err(RunState::Cancelled),
            Wake::Tick if feed.abandoned() => break Err(RunState::Stopped),
            Wake::Tick => {}
        }
    };
    let (state, code, signaled, message) = match outcome {
        Ok(status) => {
            // The process is over. Whatever it left running holding the pipes is ended too.
            if !drained(&mut readers, feed.policy.drain_grace).await {
                tree.kill();
                drained(&mut readers, feed.policy.drain_grace).await;
            }
            match status {
                Ok(status) => {
                    let (code, signaled) = exit_parts(&status);
                    (RunState::Exited, code, signaled, None)
                }
                Err(_) => (
                    RunState::Failed,
                    None,
                    false,
                    Some("Não foi possível aguardar o término do kubectl."),
                ),
            }
        }
        Err(state) => {
            tree.kill();
            let _ = tokio::time::timeout(Duration::from_secs(5), child.wait()).await;
            drained(&mut readers, feed.policy.drain_grace).await;
            let message = if state == RunState::Cancelled {
                CANCELLED
            } else {
                LEFT
            };
            (state, None, false, Some(message))
        }
    };
    for reader in &readers {
        reader.abort();
    }
    // Everything is gone before the run is reported as over.
    tree.finish();
    job.config.remove();
    feed.finish(state, code, signaled, message);
}

// --- the hub -----------------------------------------------------------------------------------

struct Entry {
    window: String,
    /// Connection and namespace: one run at a time for each.
    destination: String,
    /// The connection and the revision of its snapshot the run started with.
    connection_id: String,
    cache_key: String,
    feed: Arc<RunFeed>,
    cancel: Arc<Notify>,
    tree: Arc<ProcessTree>,
    config: Arc<TempKubeconfig>,
    task: tauri::async_runtime::JoinHandle<()>,
}

impl Entry {
    /// Ends the run now: the process tree, the task and the temporary kubeconfig. The entry stays
    /// readable (its last answer says why).
    fn halt(&self, message: &str) {
        self.feed
            .finish(RunState::Stopped, None, false, Some(message));
        self.tree.finish();
        self.task.abort();
        self.config.remove();
    }

    fn end(self) {
        self.halt(LEFT);
    }
}

/// Open runs, bounded in number and owned by their window.
#[derive(Default)]
pub(crate) struct RunHub {
    next: std::sync::atomic::AtomicU64,
    entries: Mutex<HashMap<String, Entry>>,
    limit: Option<usize>,
    /// Where the private kubeconfigs go; the system temporary directory unless a test says so.
    temp_root: Option<PathBuf>,
    swept: AtomicBool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunStarted {
    pub id: String,
    pub preview: Preview,
    /// The command went into the history (it is on, and the user did not opt out).
    pub recorded: bool,
}

/// What the console asked to run; validated again by the backend.
pub(crate) struct RunRequest<'a> {
    pub connection_id: &'a str,
    pub namespace: &'a str,
    pub args: &'a [String],
    pub binary_path: Option<&'a str>,
}

impl RunHub {
    #[cfg(test)]
    pub(crate) fn for_test(limit: usize, temp_root: PathBuf) -> Self {
        Self {
            limit: Some(limit),
            temp_root: Some(temp_root),
            ..Self::default()
        }
    }

    fn temp_root(&self) -> PathBuf {
        self.temp_root.clone().unwrap_or_else(std::env::temp_dir)
    }

    fn entries(&self) -> std::sync::MutexGuard<'_, HashMap<String, Entry>> {
        self.entries.lock().unwrap_or_else(PoisonError::into_inner)
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries().len()
    }

    /// Validates the command against the trusted connection, writes the private kubeconfig and
    /// starts the process. Anything refused here starts nothing and leaves no file.
    pub(crate) fn start(
        &self,
        cache: &ClientCache,
        window: &str,
        request: &RunRequest<'_>,
        policy: RunPolicy,
    ) -> Result<RunStarted, String> {
        let RunRequest {
            connection_id,
            namespace,
            args,
            binary_path,
        } = *request;
        if !self.swept.swap(true, Ordering::AcqRel) {
            sweep_stale(&self.temp_root(), Duration::from_secs(24 * 3600));
        }
        let preview = kubectl::preview_for(cache, connection_id, namespace, args, binary_path)?;
        let snapshot = cache.connections.snapshot(connection_id)?;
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
        let destination = format!("{connection_id}/{namespace}");
        if entries
            .values()
            .any(|entry| entry.destination == destination && !entry.feed.closed())
        {
            return Err(BUSY.to_string());
        }
        let limit = self.limit.unwrap_or(MAX_RUNS);
        if entries.len() >= limit {
            // Runs that are over only wait for their last read; the limit is for running ones.
            let over: Vec<String> = entries
                .iter()
                .filter(|(_, entry)| entry.feed.closed())
                .map(|(id, _)| id.clone())
                .collect();
            for id in over {
                if let Some(entry) = entries.remove(&id) {
                    entry.end();
                }
            }
        }
        if entries.len() >= limit {
            return Err(format!(
                "Limite de {limit} execuções do kubectl simultâneas atingido. Cancele uma execução para abrir outra."
            ));
        }
        let config = Arc::new(TempKubeconfig::create(
            &snapshot.config,
            &snapshot.context,
            &self.temp_root(),
        )?);
        let real = kubectl::build_args(
            &config.path().display().to_string(),
            &snapshot.context,
            namespace,
            args,
        );
        let real = match real {
            Ok(real) => real,
            Err(error) => {
                config.remove();
                return Err(error);
            }
        };
        let id = format!("kubectl-{}", self.next.fetch_add(1, Ordering::Relaxed) + 1);
        let feed = RunFeed::new(policy);
        let tree = Arc::new(ProcessTree::new());
        let cancel = Arc::new(Notify::new());
        let task = tauri::async_runtime::spawn(execute(
            feed.clone(),
            tree.clone(),
            cancel.clone(),
            Job {
                binary: PathBuf::from(&preview.path),
                args: real,
                config: config.clone(),
            },
        ));
        entries.insert(
            id.clone(),
            Entry {
                window: window.to_string(),
                destination,
                connection_id: connection_id.to_string(),
                cache_key: snapshot.cache_key.clone(),
                feed,
                cancel,
                tree,
                config,
                task,
            },
        );
        Ok(RunStarted {
            id,
            preview,
            recorded: false,
        })
    }

    pub(crate) async fn poll(
        &self,
        window: &str,
        id: &str,
        after: u64,
        wait: Duration,
    ) -> Result<RunPoll, String> {
        let feed = self
            .entries()
            .get(id)
            .filter(|entry| entry.window == window)
            .map(|entry| entry.feed.clone())
            .ok_or_else(|| UNKNOWN.to_string())?;
        Ok(feed.poll(after, wait.min(Duration::from_secs(30))).await)
    }

    /// Asks the run to end; the poll reports `cancelled` once the tree is gone.
    pub(crate) fn cancel(&self, window: &str, id: &str) {
        if let Some(entry) = self
            .entries()
            .get(id)
            .filter(|entry| entry.window == window && !entry.feed.closed())
        {
            entry.cancel.notify_one();
        }
    }

    /// Ends a run and forgets it; ends the process tree if it is still running.
    pub(crate) fn release(&self, window: &str, id: &str) {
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

    /// A reload, import or renewal replaced the snapshot a run started with, or the source is no
    /// longer trusted: the credentials it holds are not the connection's any more, so it ends.
    pub(crate) fn revalidate(&self, connections: &Connections) {
        for entry in self.entries().values() {
            if !entry.feed.closed()
                && connections
                    .ensure_current(&entry.connection_id, &entry.cache_key)
                    .is_err()
            {
                entry.halt(CHANGED);
            }
        }
    }

    /// The app is leaving: nothing may stay running.
    pub(crate) fn close_all(&self) {
        let mut entries = self.entries();
        for (_, entry) in entries.drain() {
            entry.end();
        }
    }
}

/// Runs a read-only kubectl command in the context and namespace of a trusted connection.
// Four of the nine parameters are injected by Tauri (state and window), not sent by the UI.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) fn kubectl_run(
    cache: State<'_, ClientCache>,
    hub: State<'_, RunHub>,
    store: State<'_, kubectl_store::KubectlStore>,
    window: tauri::Window,
    connection_id: String,
    namespace: String,
    args: Vec<String>,
    binary_path: Option<String>,
    record: bool,
) -> Result<RunStarted, String> {
    let mut started = hub.start(
        cache.inner(),
        window.label(),
        &RunRequest {
            connection_id: &connection_id,
            namespace: &namespace,
            args: &args,
            binary_path: binary_path.as_deref(),
        },
        RunPolicy::default(),
    )?;
    // Only a command that really started is remembered, and only if the user did not opt out.
    if record {
        started.recorded = store.record(
            &started.preview.context,
            &namespace,
            &args,
            kubectl_store::now_secs(),
        );
    }
    Ok(started)
}

/// Output after `after_seq`, waiting up to `wait_ms` (at most 30 s) for some.
#[tauri::command]
pub(crate) async fn kubectl_poll(
    hub: State<'_, RunHub>,
    window: tauri::Window,
    id: String,
    after_seq: u64,
    wait_ms: u64,
) -> Result<RunPoll, String> {
    hub.poll(
        window.label(),
        &id,
        after_seq,
        Duration::from_millis(wait_ms),
    )
    .await
}

#[tauri::command]
pub(crate) fn kubectl_cancel(hub: State<'_, RunHub>, window: tauri::Window, id: String) {
    hub.cancel(window.label(), &id);
}

#[tauri::command]
pub(crate) fn kubectl_release(hub: State<'_, RunHub>, window: tauri::Window, id: String) {
    hub.release(window.label(), &id);
}

#[cfg(test)]
#[path = "tests/kubectl_run.rs"]
mod tests;
