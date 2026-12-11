//! What the app reopens with: which connections were selected, the namespace, the table that was
//! showing, and the tabs that were open (the identity of each object, in order, and which tab had
//! the focus). Reopening **only puts the screen back**: no tab runs anything, connects to anything
//! or reads an object; a restored object tab waits for the user to ask for its data, like any other.
//!
//! What is written is a closed set of shapes with limits, and **never** a kubeconfig path other than
//! the one that already names a connection in the preferences, a token, a certificate, the content
//! of an object or of a Secret, a log line, a command, a draft or a terminal history. An object is
//! its group, version, resource, namespace, name and UID, nothing else. The file lives apart from
//! the preferences on purpose: a workspace export carries the preferences, and names and UIDs of
//! the cluster must not travel with it.
//!
//! Connections are named by `[source, name]` (the key of an alias), because the id a connection has
//! while the app runs is a counter that starts again with every execution.
//!
//! Like the preferences, the file is versioned, written through a temporary file, and **never stops
//! the app from opening**: an unreadable, oversized or newer file means an empty session (and is
//! moved aside before the first save), and an entry that breaks a rule is dropped alone.
//!
//! The user can turn the memory off (`remember`): the file then keeps nothing but that choice.
use super::*;
use crate::preferences::{self, Unusable, migrate_with, unsafe_char, valid_alias_key, valid_name};
use serde::Deserialize;
use serde_json::{Map, json};
use std::path::PathBuf;

pub(crate) const SCHEMA_VERSION: u32 = 1;
/// Larger files are not read at all.
pub(crate) const MAX_FILE: u64 = 256 * 1024;
pub(crate) const MAX_TABS: usize = 50;
pub(crate) const MAX_SELECTED: usize = 64;
const MAX_NAME: usize = 253;
const MAX_UID: usize = 64;
/// The tabs that can come back: both only show what the app already has. The console, the terminal
/// and the diagnostics run a program or probe the network when they open, and the creation tab holds
/// a draft; none of those returns.
pub(crate) const TOOLS: [&str; 2] = ["port-forwards", "preferences"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SavedTab {
    /// `[source, name]` of the connection, the key of its alias.
    pub connection: String,
    pub group: String,
    pub version: String,
    pub resource: String,
    pub namespace: Option<String>,
    pub name: String,
    pub uid: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SavedCustom {
    pub group: String,
    pub plural: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum SavedActive {
    /// The table.
    List,
    Tool {
        name: String,
    },
    /// The position among the saved tabs.
    Detail {
        index: usize,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Session {
    /// `[source, name]` of each selected connection.
    pub selected: Vec<String>,
    pub namespace: Option<String>,
    /// The id of a table of the catalog.
    pub kind: String,
    /// The instances of a custom type, which replace the table of `kind`.
    pub custom: Option<SavedCustom>,
    pub tools: Vec<String>,
    pub tabs: Vec<SavedTab>,
    pub active: SavedActive,
}

impl Default for Session {
    fn default() -> Self {
        Self {
            selected: Vec::new(),
            namespace: None,
            kind: "pods".into(),
            custom: None,
            tools: Vec::new(),
            tabs: Vec::new(),
            active: SavedActive::List,
        }
    }
}

/// Why the saved file was not used, or why it could not be saved.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Problem {
    /// `unreadable`, `too-large`, `newer` or `save-failed`.
    pub kind: &'static str,
    pub message: String,
}

/// What the screen starts from.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct View {
    /// Whether the app remembers the session at all (on by default).
    pub remember: bool,
    pub session: Session,
    /// Entries of the file that broke a rule and were left out.
    pub dropped: u32,
    pub problem: Option<Problem>,
}

// --- validation ---------------------------------------------------------------------------------

fn dns_label(text: &str) -> bool {
    let bytes = text.as_bytes();
    (1..=63).contains(&bytes.len())
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
        && bytes[0] != b'-'
        && bytes[bytes.len() - 1] != b'-'
}

/// An API group: empty (the core group) or DNS names joined by dots.
fn group_ok(text: &str) -> bool {
    text.is_empty() || (text.len() <= 253 && text.split('.').all(dns_label))
}

/// What the API accepts as the name of an object, which is wider than a DNS name (`system:node`).
fn object_name_ok(text: &str) -> bool {
    let count = text.chars().count();
    (1..=MAX_NAME).contains(&count)
        && !text
            .chars()
            .any(|c| unsafe_char(c) || c == '/' || c == '\\')
        && text != "."
        && text != ".."
}

fn uid_ok(text: &str) -> bool {
    (1..=MAX_UID).contains(&text.len())
        && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn tab_ok(tab: &SavedTab) -> bool {
    valid_alias_key(&tab.connection)
        && group_ok(&tab.group)
        && dns_label(&tab.version)
        && dns_label(&tab.resource)
        && tab.namespace.as_deref().is_none_or(dns_label)
        && object_name_ok(&tab.name)
        && uid_ok(&tab.uid)
}

fn custom_ok(custom: &SavedCustom) -> bool {
    !custom.group.is_empty()
        && group_ok(&custom.group)
        && dns_label(&custom.plural)
        && custom.plural.len() + 1 + custom.group.len() <= 253
}

/// Everything the screen may ask to be remembered, checked as a whole. Nothing is kept of a session
/// that fails any rule.
pub(crate) fn check(session: &Session) -> Result<(), &'static str> {
    const INVALID: &str = "A sessão a guardar tem dados inválidos.";
    if session.selected.len() > MAX_SELECTED
        || !session.selected.iter().all(|key| valid_alias_key(key))
        || !session.namespace.as_deref().is_none_or(dns_label)
        || !valid_name(&session.kind, 63)
        || !session.custom.as_ref().is_none_or(custom_ok)
        || session.tools.len() > TOOLS.len()
        || !session
            .tools
            .iter()
            .all(|tool| TOOLS.contains(&tool.as_str()))
        || session.tabs.len() > MAX_TABS
        || !session.tabs.iter().all(tab_ok)
    {
        return Err(INVALID);
    }
    let unique = |list: &[String]| {
        let mut seen = list.to_vec();
        seen.sort();
        seen.dedup();
        seen.len() == list.len()
    };
    if !unique(&session.selected) || !unique(&session.tools) {
        return Err(INVALID);
    }
    for (index, tab) in session.tabs.iter().enumerate() {
        if session.tabs[..index].iter().any(|other| other == tab) {
            return Err(INVALID);
        }
    }
    match &session.active {
        SavedActive::List => {}
        SavedActive::Tool { name } if session.tools.contains(name) => {}
        SavedActive::Detail { index } if *index < session.tabs.len() => {}
        _ => return Err(INVALID),
    }
    Ok(())
}

// --- reading the file ----------------------------------------------------------------------------

/// Version 0 never existed for the session; an explicit `0` is read as an empty session.
fn v0_to_v1(_: Map<String, Value>) -> Map<String, Value> {
    Map::new()
}

const STEPS: [preferences::Step; 1] = [v0_to_v1];

/// Reads the session field by field: a field of the wrong shape falls back to its default and counts
/// as dropped, and so does every list entry that breaks a rule or a limit.
fn session_from(body: &Value) -> (Session, u32) {
    let mut dropped = 0u32;
    let mut session = Session::default();
    let Value::Object(body) = body else {
        return (session, 1);
    };

    match body.get("selected") {
        None => {}
        Some(Value::Array(keys)) => {
            for key in keys {
                match key {
                    Value::String(key)
                        if valid_alias_key(key)
                            && session.selected.len() < MAX_SELECTED
                            && !session.selected.contains(key) =>
                    {
                        session.selected.push(key.clone());
                    }
                    _ => dropped += 1,
                }
            }
        }
        Some(_) => dropped += 1,
    }
    match body.get("namespace") {
        None | Some(Value::Null) => {}
        Some(Value::String(namespace)) if dns_label(namespace) => {
            session.namespace = Some(namespace.clone());
        }
        Some(_) => dropped += 1,
    }
    match body.get("kind") {
        None => {}
        Some(Value::String(kind)) if valid_name(kind, 63) => session.kind = kind.clone(),
        Some(_) => dropped += 1,
    }
    match body.get("custom") {
        None | Some(Value::Null) => {}
        Some(value) => match serde_json::from_value::<SavedCustom>(value.clone()) {
            Ok(custom) if custom_ok(&custom) => session.custom = Some(custom),
            _ => dropped += 1,
        },
    }
    match body.get("tools") {
        None => {}
        Some(Value::Array(tools)) => {
            for tool in tools {
                match tool {
                    Value::String(tool)
                        if TOOLS.contains(&tool.as_str()) && !session.tools.contains(tool) =>
                    {
                        session.tools.push(tool.clone());
                    }
                    _ => dropped += 1,
                }
            }
        }
        Some(_) => dropped += 1,
    }
    // Position in the file → position among the tabs that were kept.
    let mut moved: HashMap<usize, usize> = HashMap::new();
    match body.get("tabs") {
        None => {}
        Some(Value::Array(tabs)) => {
            for (position, tab) in tabs.iter().enumerate() {
                match serde_json::from_value::<SavedTab>(tab.clone()) {
                    Ok(tab)
                        if tab_ok(&tab)
                            && session.tabs.len() < MAX_TABS
                            && !session.tabs.contains(&tab) =>
                    {
                        moved.insert(position, session.tabs.len());
                        session.tabs.push(tab);
                    }
                    _ => dropped += 1,
                }
            }
        }
        Some(_) => dropped += 1,
    }
    match body.get("active") {
        None => {}
        Some(value) => match serde_json::from_value::<SavedActive>(value.clone()) {
            Ok(SavedActive::List) => {}
            Ok(SavedActive::Tool { name }) if session.tools.contains(&name) => {
                session.active = SavedActive::Tool { name };
            }
            Ok(SavedActive::Detail { index }) if moved.contains_key(&index) => {
                session.active = SavedActive::Detail {
                    index: moved[&index],
                };
            }
            // The tab that had the focus is gone: the table gets it.
            _ => dropped += 1,
        },
    }
    (session, dropped)
}

struct Saved {
    remember: bool,
    session: Session,
}

struct Loaded {
    saved: Saved,
    dropped: u32,
    unusable: Option<Unusable>,
}

impl Loaded {
    fn fresh(unusable: Option<Unusable>) -> Self {
        Self {
            saved: Saved {
                remember: true,
                session: Session::default(),
            },
            dropped: 0,
            unusable,
        }
    }
}

fn load(path: &std::path::Path) -> Loaded {
    match std::fs::metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Loaded::fresh(None),
        Err(_) => return Loaded::fresh(Some(Unusable::Unreadable)),
        Ok(meta) if meta.len() > MAX_FILE => return Loaded::fresh(Some(Unusable::TooLarge)),
        Ok(_) => {}
    }
    let Ok(bytes) = std::fs::read(path) else {
        return Loaded::fresh(Some(Unusable::Unreadable));
    };
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else {
        return Loaded::fresh(Some(Unusable::Unreadable));
    };
    // A document with no version is not something this app ever wrote.
    if value.get("version").is_none() {
        return Loaded::fresh(Some(Unusable::Unreadable));
    }
    let (body, _) = match migrate_with(value, &STEPS, SCHEMA_VERSION) {
        Ok(migrated) => migrated,
        Err(reason) => return Loaded::fresh(Some(reason)),
    };
    let mut dropped = 0;
    let remember = match body.get("remember") {
        None => true,
        Some(Value::Bool(remember)) => *remember,
        Some(_) => {
            dropped += 1;
            true
        }
    };
    let session = match body.get("session") {
        _ if !remember => Session::default(),
        None => Session::default(),
        Some(value) => {
            let (session, more) = session_from(value);
            dropped += more;
            session
        }
    };
    Loaded {
        saved: Saved { remember, session },
        dropped,
        unusable: None,
    }
}

fn message(reason: Unusable) -> (&'static str, String) {
    match reason {
        Unusable::Unreadable => (
            "unreadable",
            "O arquivo da sessão estava ilegível e foi ignorado: o aplicativo abre vazio. Ao salvar a próxima mudança, uma cópia dele é guardada ao lado.".into(),
        ),
        Unusable::TooLarge => (
            "too-large",
            format!(
                "O arquivo da sessão passava do limite de {} KiB e foi ignorado: o aplicativo abre vazio. Ao salvar a próxima mudança, uma cópia dele é guardada ao lado.",
                MAX_FILE / 1024
            ),
        ),
        Unusable::Newer(version) => (
            "newer",
            format!(
                "O arquivo da sessão foi gravado por uma versão mais nova do DimKube (esquema {version}; esta entende até o {SCHEMA_VERSION}): o aplicativo abre vazio. Ao salvar a próxima mudança, uma cópia dele é guardada ao lado."
            ),
        ),
    }
}

fn document(saved: &Saved) -> Value {
    json!({
        "version": SCHEMA_VERSION,
        "remember": saved.remember,
        "session": saved.session,
    })
}

// --- the store -----------------------------------------------------------------------------------

struct Inner {
    saved: Saved,
    dropped: u32,
    /// Why the file on disk was not used; its copy is made when something is first saved.
    unusable: Option<Unusable>,
    save_failed: bool,
}

pub(crate) struct SessionStore {
    path: Option<PathBuf>,
    inner: Mutex<Inner>,
}

impl Inner {
    fn new(loaded: Loaded) -> Self {
        Self {
            saved: loaded.saved,
            dropped: loaded.dropped,
            unusable: loaded.unusable,
            save_failed: false,
        }
    }

    fn view(&self) -> View {
        let problem = if self.save_failed {
            Some(Problem {
                kind: "save-failed",
                message: "Não foi possível guardar a sessão neste computador. As abas voltam ao padrão na próxima abertura.".into(),
            })
        } else {
            self.unusable.map(|reason| {
                let (kind, message) = message(reason);
                Problem { kind, message }
            })
        };
        View {
            remember: self.saved.remember,
            session: self.saved.session.clone(),
            dropped: self.dropped,
            problem,
        }
    }
}

impl Default for SessionStore {
    /// Nothing is persisted (tests, and the case of no data directory).
    fn default() -> Self {
        Self {
            path: None,
            inner: Mutex::new(Inner::new(Loaded::fresh(None))),
        }
    }
}

impl SessionStore {
    /// Opens the store at `path`. Whatever the file holds, this returns a usable store.
    pub(crate) fn open(path: PathBuf) -> Self {
        let loaded = load(&path);
        Self {
            path: Some(path),
            inner: Mutex::new(Inner::new(loaded)),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn view(&self) -> View {
        self.lock().view()
    }

    /// Remembers `session` once it has passed every rule. While the memory is off this keeps and
    /// writes nothing and says so by succeeding.
    pub(crate) fn save(&self, session: Session) -> Result<(), String> {
        check(&session).map_err(str::to_string)?;
        let mut inner = self.lock();
        if !inner.saved.remember {
            return Ok(());
        }
        inner.saved.session = session;
        self.persist_into(&mut inner)
    }

    /// Turns the memory on or off. Off forgets what was saved at once.
    pub(crate) fn set_remember(&self, remember: bool) -> View {
        let mut inner = self.lock();
        inner.saved.remember = remember;
        if !remember {
            inner.saved.session = Session::default();
        }
        let _ = self.persist_into(&mut inner);
        inner.view()
    }

    fn persist_into(&self, inner: &mut Inner) -> Result<(), String> {
        let result = self.persist(inner);
        inner.save_failed = result.is_err();
        result.map_err(|()| "Não foi possível guardar a sessão neste computador.".to_string())
    }

    /// Moves a file that was not used out of the way (once), then writes the whole document through
    /// a temporary file next to the real one (Unix: readable by the user only).
    fn persist(&self, inner: &mut Inner) -> Result<(), ()> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|_| ())?;
        }
        if let Some(reason) = inner.unusable {
            let suffix = if matches!(reason, Unusable::Newer(_)) {
                "newer"
            } else {
                "corrupt"
            };
            let mut name = path
                .file_name()
                .map(|n| n.to_os_string())
                .unwrap_or_default();
            name.push(format!(".{suffix}"));
            let _ = std::fs::rename(path, path.with_file_name(name));
        }
        let bytes = serde_json::to_vec_pretty(&document(&inner.saved)).map_err(|_| ())?;
        let temporary = path.with_extension("tmp");
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        {
            use std::io::Write;
            let mut file = options.open(&temporary).map_err(|_| ())?;
            file.write_all(&bytes).map_err(|_| ())?;
            file.sync_all().map_err(|_| ())?;
        }
        std::fs::rename(&temporary, path).map_err(|_| {
            let _ = std::fs::remove_file(&temporary);
        })?;
        inner.unusable = None;
        inner.dropped = 0;
        Ok(())
    }
}

// --- commands ----------------------------------------------------------------------------------

#[tauri::command]
pub(crate) fn session_state_get(store: State<'_, SessionStore>) -> View {
    store.view()
}

#[tauri::command]
pub(crate) fn session_state_save(
    store: State<'_, SessionStore>,
    session: Session,
) -> Result<(), String> {
    store.save(session)
}

#[tauri::command]
pub(crate) fn session_state_remember(store: State<'_, SessionStore>, remember: bool) -> View {
    store.set_remember(remember)
}

#[cfg(test)]
#[path = "tests/session_state.rs"]
mod tests;
