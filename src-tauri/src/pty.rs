//! A real pseudo-terminal for interactive programs (ConPTY on Windows, the system PTY on Unix),
//! through `portable-pty`. This is a **primitive**: it starts one program the caller
//! already validated, carries its bytes both ways, resizes, sends Ctrl+C as a keystroke and ends
//! the program with everything it started. It exposes no Tauri command: what may run in a terminal,
//! and for which window, is decided by the code that uses it (container terminal, local shell).
//!
//! Output is raw bytes (escape sequences included) delivered by long poll with a sequence number,
//! like the other streams of the app; it is base64 on the wire. The buffer is bounded: a reader
//! that falls behind loses the oldest chunks and is told how many.
use super::*;
use crate::process_tree::ProcessTree;
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::time::Instant;
use tokio::sync::Notify;

/// Sessions open at once in the app.
const MAX_SESSIONS: usize = 8;
pub(crate) const MAX_ROWS: u16 = 500;
pub(crate) const MAX_COLS: u16 = 1000;
/// The most one write may carry; a paste is split by the caller.
pub(crate) const MAX_WRITE: usize = 64 * 1024;
const MAX_ARGS: usize = 64;
const MAX_ARG_LEN: usize = 4096;
const UNKNOWN: &str = "Terminal desconhecido ou encerrado.";
const LEFT: &str = "O terminal foi encerrado.";
const ABANDONED: &str =
    "O terminal foi encerrado porque a tela deixou de acompanhá-lo (por exemplo, foi recarregada).";
const CHANGED: &str =
    "O terminal foi encerrado porque a conexão mudou (recarregada, importada ou renovada).";

#[derive(Clone, Copy, Debug)]
pub(crate) struct PtyPolicy {
    pub max_bytes: usize,
    pub lease: Duration,
    /// After the program exits, how long its last output may still arrive before the session is
    /// reported as over (ConPTY keeps the output pipe open until the console is closed).
    pub drain_grace: Duration,
}

impl Default for PtyPolicy {
    fn default() -> Self {
        Self {
            max_bytes: 1024 * 1024,
            lease: Duration::from_secs(120),
            drain_grace: Duration::from_millis(300),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum PtyState {
    Running,
    Exited,
    /// Ended by the app: closed, or nobody was following it.
    Stopped,
}

/// What to start. The caller validated what it means; this checks its shape.
#[derive(Debug, Clone)]
pub(crate) struct PtyRequest {
    /// Absolute path of the program, used as given (spaces and accents are fine).
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
    /// Added to the inherited environment.
    pub env: Vec<(String, String)>,
    /// Removed from the inherited environment (by exact name).
    pub env_remove: Vec<String>,
    pub rows: u16,
    pub cols: u16,
}

impl PtyRequest {
    fn validate(&self) -> Result<(), String> {
        let text = |value: &str, longest: usize| value.len() <= longest && !value.contains('\0');
        let program = self.program.to_string_lossy();
        if !self.program.is_absolute()
            || !text(&program, 1024)
            || program.chars().any(char::is_control)
        {
            return Err("O programa do terminal precisa de um caminho absoluto válido.".into());
        }
        if self.args.len() > MAX_ARGS || self.args.iter().any(|arg| !text(arg, MAX_ARG_LEN)) {
            return Err("Argumentos do terminal fora dos limites.".into());
        }
        if self
            .cwd
            .as_ref()
            .is_some_and(|dir| !dir.is_absolute() || !dir.is_dir())
        {
            return Err(
                "O diretório inicial do terminal precisa ser um diretório absoluto existente."
                    .into(),
            );
        }
        let name = |name: &str| {
            !name.is_empty()
                && name.len() <= 128
                && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                && !name.starts_with(|c: char| c.is_ascii_digit())
        };
        if self.env.len() > 64
            || self
                .env
                .iter()
                .any(|(key, value)| !name(key) || !text(value, 8192))
            || self.env_remove.iter().any(|key| !name(key))
        {
            return Err("Variáveis de ambiente do terminal inválidas.".into());
        }
        size(self.rows, self.cols).map(|_| ())
    }
}

fn size(rows: u16, cols: u16) -> Result<PtySize, String> {
    if !(1..=MAX_ROWS).contains(&rows) || !(1..=MAX_COLS).contains(&cols) {
        return Err(format!(
            "O tamanho do terminal deve ter de 1 a {MAX_ROWS} linhas e de 1 a {MAX_COLS} colunas."
        ));
    }
    Ok(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })
}

const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 with padding: the bytes of a terminal are not text.
pub(crate) fn base64(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        out.push(char::from(BASE64[(n >> 18) as usize & 63]));
        out.push(char::from(BASE64[(n >> 12) as usize & 63]));
        out.push(if chunk.len() > 1 {
            char::from(BASE64[(n >> 6) as usize & 63])
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            char::from(BASE64[n as usize & 63])
        } else {
            '='
        });
    }
    out
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PtyPoll {
    pub seq: u64,
    pub state: PtyState,
    pub exit_code: Option<u32>,
    /// The program was ended by this signal (Unix).
    pub signal: Option<String>,
    /// Fixed text; never the program's own output.
    pub message: Option<String>,
    /// The bytes after the reader's position, base64.
    pub data: String,
    /// Chunks of output this reader never saw because it read too slowly.
    pub lost: u64,
    pub closed: bool,
}

struct Inner {
    seq: u64,
    chunks: VecDeque<(u64, Vec<u8>)>,
    bytes: usize,
    state: PtyState,
    exit_code: Option<u32>,
    signal: Option<String>,
    message: Option<String>,
    closed: bool,
    last_poll: Instant,
}

pub(crate) struct PtyFeed {
    inner: Mutex<Inner>,
    notify: Notify,
    policy: PtyPolicy,
}

impl PtyFeed {
    fn new(policy: PtyPolicy) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(Inner {
                seq: 0,
                chunks: VecDeque::new(),
                bytes: 0,
                state: PtyState::Running,
                exit_code: None,
                signal: None,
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

    fn push(&self, bytes: Vec<u8>) {
        let mut inner = self.lock();
        if inner.closed {
            return;
        }
        inner.seq += 1;
        let seq = inner.seq;
        inner.bytes += bytes.len();
        inner.chunks.push_back((seq, bytes));
        // The newest chunk always stays, however large the limit makes it look.
        while inner.bytes > self.policy.max_bytes && inner.chunks.len() > 1 {
            if let Some((_, old)) = inner.chunks.pop_front() {
                inner.bytes -= old.len();
            }
        }
        self.notify.notify_waiters();
    }

    fn finish(
        &self,
        state: PtyState,
        exit_code: Option<u32>,
        signal: Option<String>,
        message: Option<&str>,
    ) {
        let mut inner = self.lock();
        if inner.closed {
            return;
        }
        inner.state = state;
        inner.exit_code = exit_code;
        inner.signal = signal;
        inner.message = message.map(str::to_string);
        inner.closed = true;
        inner.seq += 1;
        self.notify.notify_waiters();
    }

    pub(crate) fn closed(&self) -> bool {
        self.lock().closed
    }

    fn abandoned(&self) -> bool {
        let inner = self.lock();
        !inner.closed && inner.last_poll.elapsed() > self.policy.lease
    }

    fn poll_now(inner: &Inner, after: u64) -> PtyPoll {
        let mut data = Vec::new();
        for (seq, chunk) in &inner.chunks {
            if *seq > after {
                data.extend_from_slice(chunk);
            }
        }
        PtyPoll {
            seq: inner.seq,
            state: inner.state,
            exit_code: inner.exit_code,
            signal: inner.signal.clone(),
            message: inner.message.clone(),
            data: base64(&data),
            // Chunks take consecutive numbers: everything below the oldest one kept was dropped.
            lost: inner
                .chunks
                .front()
                .map_or(0, |(oldest, _)| (*oldest - 1).saturating_sub(after)),
            closed: inner.closed,
        }
    }

    pub(crate) async fn poll(&self, after: u64, wait: Duration) -> PtyPoll {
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

/// One program in one pseudo-terminal.
pub(crate) struct PtySession {
    feed: Arc<PtyFeed>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    tree: Arc<ProcessTree>,
    /// Set when the thread that reads the output has ended (after `close`).
    reader_done: Arc<AtomicBool>,
    pid: Option<u32>,
    /// Whatever must live exactly as long as the program (a private kubeconfig it reads): dropped
    /// when the session is closed.
    guard: Mutex<Option<Box<dyn std::any::Any + Send + Sync>>>,
}

/// A process started with Ctrl+C disabled (for instance from a launcher that used a new process
/// group) passes that setting on to its children, and a terminal whose Ctrl+C does nothing is
/// useless. Restoring the normal handling in this process, before the child is created, makes the
/// child start with it.
#[cfg(windows)]
fn restore_ctrl_c() {
    // SAFETY: with a null handler and `FALSE`, this only re-enables Ctrl+C processing for the
    // calling process.
    unsafe {
        windows_sys::Win32::System::Console::SetConsoleCtrlHandler(None, 0);
    }
}

#[cfg(not(windows))]
fn restore_ctrl_c() {}

fn failed_to_start() -> String {
    "Não foi possível iniciar o terminal. Confira o programa e suas dependências.".to_string()
}

impl PtySession {
    pub(crate) fn open(request: &PtyRequest, policy: PtyPolicy) -> Result<Arc<Self>, String> {
        request.validate()?;
        restore_ctrl_c();
        let pair = native_pty_system()
            .openpty(size(request.rows, request.cols)?)
            .map_err(|_| failed_to_start())?;
        let mut command = CommandBuilder::new(&request.program);
        command.args(&request.args);
        if let Some(dir) = &request.cwd {
            command.cwd(dir);
        }
        for name in &request.env_remove {
            command.env_remove(name);
        }
        for (key, value) in &request.env {
            command.env(key, value);
        }
        let mut child = pair
            .slave
            .spawn_command(command)
            .map_err(|_| failed_to_start())?;
        // Only the child keeps the slave side: when it is gone the output ends (Unix).
        drop(pair.slave);
        let killer = child.clone_killer();
        let pid = child.process_id();
        let tree = Arc::new(ProcessTree::new());
        #[cfg(windows)]
        let attached = child
            .as_raw_handle()
            .map_or(Err(()), |handle| tree.attach_running(handle));
        #[cfg(unix)]
        let attached = pid.map_or(Err(()), |pid| tree.attach_leader(pid));
        if attached.is_err() {
            let mut killer = killer;
            let _ = killer.kill();
            return Err(
                "Não foi possível isolar o processo do terminal para encerrá-lo com segurança."
                    .into(),
            );
        }
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|_| failed_to_start());
        let writer = pair.master.take_writer().map_err(|_| failed_to_start());
        let (mut reader, writer) = match (reader, writer) {
            (Ok(reader), Ok(writer)) => (reader, writer),
            _ => {
                tree.finish();
                return Err(failed_to_start());
            }
        };
        let feed = PtyFeed::new(policy);
        let reader_done = Arc::new(AtomicBool::new(false));
        {
            let feed = feed.clone();
            let done = reader_done.clone();
            std::thread::spawn(move || {
                let mut buffer = vec![0u8; 8192];
                loop {
                    match reader.read(&mut buffer) {
                        Ok(0) | Err(_) => break,
                        Ok(read) => feed.push(buffer[..read].to_vec()),
                    }
                }
                done.store(true, Ordering::Release);
            });
        }
        {
            let feed = feed.clone();
            std::thread::spawn(move || {
                let status = child.wait();
                // The last output of the program may still be on its way.
                std::thread::sleep(feed.policy.drain_grace);
                match status {
                    Ok(status) => feed.finish(
                        PtyState::Exited,
                        Some(status.exit_code()),
                        status.signal().map(str::to_string),
                        None,
                    ),
                    Err(_) => feed.finish(
                        PtyState::Exited,
                        None,
                        None,
                        Some("Não foi possível aguardar o término do programa."),
                    ),
                }
            });
        }
        let session = Arc::new(Self {
            feed,
            master: Mutex::new(Some(pair.master)),
            writer: Mutex::new(Some(writer)),
            killer: Mutex::new(killer),
            tree,
            reader_done,
            pid,
            guard: Mutex::new(None),
        });
        Self::reap_when_abandoned(&session);
        Ok(session)
    }

    /// A screen that reloads (or dies) forgets its terminal ids, and the program would live on
    /// until some other open needed its place. This thread watches the session without keeping it
    /// alive: once nobody has polled for longer than the lease it ends the program, the processes
    /// it started and what it was holding (a private kubeconfig). It leaves as soon as the session
    /// is over or gone, however that came about; a program that ended by itself is cleaned up too.
    fn reap_when_abandoned(session: &Arc<Self>) {
        let watched = Arc::downgrade(session);
        let every = (session.feed.policy.lease / 4)
            .clamp(Duration::from_millis(10), Duration::from_secs(1));
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(every);
                let Some(session) = watched.upgrade() else {
                    return;
                };
                if session.feed.closed() {
                    // The program ended by itself: what it left behind goes too (repeating is harmless).
                    session.close(LEFT);
                    return;
                }
                if session.feed.abandoned() {
                    session.close(ABANDONED);
                    return;
                }
            }
        });
    }

    /// Ties `guard` to the life of the session: it is dropped when the session is closed.
    pub(crate) fn hold(&self, guard: Box<dyn std::any::Any + Send + Sync>) {
        let mut held = self.guard.lock().unwrap_or_else(PoisonError::into_inner);
        // A session already over (the watcher may have been quicker) keeps nothing.
        *held = (!self.feed.closed()).then_some(guard);
    }

    pub(crate) fn feed(&self) -> &Arc<PtyFeed> {
        &self.feed
    }

    pub(crate) fn pid(&self) -> Option<u32> {
        self.pid
    }

    pub(crate) fn reader_done(&self) -> bool {
        self.reader_done.load(Ordering::Acquire)
    }

    /// Sends keystrokes. Ctrl+C is the single byte 0x03: the terminal turns it into an interrupt of
    /// the foreground program, exactly as a real keyboard would.
    pub(crate) fn write(&self, text: &str) -> Result<(), String> {
        if text.len() > MAX_WRITE {
            return Err(format!(
                "Cada envio ao terminal tem no máximo {MAX_WRITE} bytes."
            ));
        }
        if self.feed.closed() {
            return Err("O terminal já foi encerrado.".into());
        }
        let mut writer = self.writer.lock().unwrap_or_else(PoisonError::into_inner);
        let writer = writer
            .as_mut()
            .ok_or_else(|| "O terminal já foi encerrado.".to_string())?;
        writer
            .write_all(text.as_bytes())
            .and_then(|()| writer.flush())
            .map_err(|_| "Não foi possível enviar ao terminal.".to_string())
    }

    pub(crate) fn resize(&self, rows: u16, cols: u16) -> Result<(), String> {
        let wanted = size(rows, cols)?;
        let master = self.master.lock().unwrap_or_else(PoisonError::into_inner);
        let master = master
            .as_ref()
            .ok_or_else(|| "O terminal já foi encerrado.".to_string())?;
        master
            .resize(wanted)
            .map_err(|_| "Não foi possível redimensionar o terminal.".to_string())
    }

    /// Ends the program and everything it started, then closes the terminal. Safe to repeat.
    pub(crate) fn close(&self, message: &str) {
        self.feed
            .finish(PtyState::Stopped, None, None, Some(message));
        self.tree.finish();
        let _ = self
            .killer
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .kill();
        // Closing the master ends the console (ConPTY) or hangs up the terminal (Unix), which is
        // what lets the reading thread end.
        self.writer
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        self.master
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        // The program is gone: what it was reading can go too.
        self.guard
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
    }
}

impl Drop for PtySession {
    fn drop(&mut self) {
        self.close(LEFT);
    }
}

struct Entry {
    window: String,
    session: Arc<PtySession>,
    /// The connection and its revision a container terminal depends on, if any.
    connection: Option<(String, String)>,
}

/// Open terminals, bounded in number and owned by their window.
#[derive(Default)]
pub(crate) struct PtyHub {
    next: std::sync::atomic::AtomicU64,
    entries: Mutex<HashMap<String, Entry>>,
    limit: Option<usize>,
}

impl PtyHub {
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

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries().len()
    }

    pub(crate) fn open(
        &self,
        window: &str,
        request: &PtyRequest,
        policy: PtyPolicy,
    ) -> Result<String, String> {
        self.open_with(window, request, policy, None, None)
    }

    /// Like `open`, tying `guard` to the session and recording the connection (id and revision) it
    /// runs against, so that a replaced connection can end it. A refused open drops the guard.
    pub(crate) fn open_with(
        &self,
        window: &str,
        request: &PtyRequest,
        policy: PtyPolicy,
        guard: Option<Box<dyn std::any::Any + Send + Sync>>,
        connection: Option<(String, String)>,
    ) -> Result<String, String> {
        let mut entries = self.entries();
        // A session nobody follows, or one that is over and was never released, gives its place.
        let stale: Vec<String> = entries
            .iter()
            .filter(|(_, entry)| entry.session.feed.abandoned() || entry.session.feed.closed())
            .map(|(id, _)| id.clone())
            .collect();
        for id in stale {
            if let Some(entry) = entries.remove(&id) {
                entry.session.close(LEFT);
            }
        }
        let limit = self.limit.unwrap_or(MAX_SESSIONS);
        if entries.len() >= limit {
            return Err(format!(
                "Limite de {limit} terminais simultâneos atingido. Feche um terminal para abrir outro."
            ));
        }
        let session = PtySession::open(request, policy)?;
        if let Some(guard) = guard {
            session.hold(guard);
        }
        let id = format!("pty-{}", self.next.fetch_add(1, Ordering::Relaxed) + 1);
        entries.insert(
            id.clone(),
            Entry {
                window: window.to_string(),
                session,
                connection,
            },
        );
        Ok(id)
    }

    fn session(&self, window: &str, id: &str) -> Result<Arc<PtySession>, String> {
        self.entries()
            .get(id)
            .filter(|entry| entry.window == window)
            .map(|entry| entry.session.clone())
            .ok_or_else(|| UNKNOWN.to_string())
    }

    /// The process id of the program of a terminal this window owns (tests look at the real process).
    #[cfg(test)]
    pub(crate) fn pid_of(&self, window: &str, id: &str) -> Option<u32> {
        self.session(window, id)
            .ok()
            .and_then(|session| session.pid())
    }

    pub(crate) fn write(&self, window: &str, id: &str, text: &str) -> Result<(), String> {
        self.session(window, id)?.write(text)
    }

    pub(crate) fn resize(
        &self,
        window: &str,
        id: &str,
        rows: u16,
        cols: u16,
    ) -> Result<(), String> {
        self.session(window, id)?.resize(rows, cols)
    }

    pub(crate) async fn poll(
        &self,
        window: &str,
        id: &str,
        after: u64,
        wait: Duration,
    ) -> Result<PtyPoll, String> {
        let session = self.session(window, id)?;
        Ok(session
            .feed
            .poll(after, wait.min(Duration::from_secs(30)))
            .await)
    }

    /// Closes one terminal of this window.
    pub(crate) fn close(&self, window: &str, id: &str) {
        let mut entries = self.entries();
        if entries.get(id).is_some_and(|entry| entry.window == window)
            && let Some(entry) = entries.remove(id)
        {
            entry.session.close(LEFT);
        }
    }

    /// Closes every terminal of a window that is gone.
    pub(crate) fn close_window(&self, window: &str) {
        let mut entries = self.entries();
        let ids: Vec<String> = entries
            .iter()
            .filter(|(_, entry)| entry.window == window)
            .map(|(id, _)| id.clone())
            .collect();
        for id in ids {
            if let Some(entry) = entries.remove(&id) {
                entry.session.close(LEFT);
            }
        }
    }

    /// Ends every container terminal whose connection is gone or was replaced: `current` gives the
    /// present revision of a connection (`None` when it no longer exists).
    pub(crate) fn revalidate(&self, current: impl Fn(&str) -> Option<String>) {
        let mut entries = self.entries();
        let stale: Vec<String> = entries
            .iter()
            .filter(|(_, entry)| {
                entry
                    .connection
                    .as_ref()
                    .is_some_and(|(id, revision)| current(id).as_deref() != Some(revision.as_str()))
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in stale {
            if let Some(entry) = entries.remove(&id) {
                entry.session.close(CHANGED);
            }
        }
    }

    pub(crate) fn close_all(&self) {
        for (_, entry) in self.entries().drain() {
            entry.session.close(LEFT);
        }
    }
}

#[cfg(test)]
#[path = "tests/pty.rs"]
mod tests;
