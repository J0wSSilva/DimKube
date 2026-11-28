//! What the app remembers about how the user likes to work: language, theme, density, shortcuts, hidden
//! table columns, the names given to environments and the colour and favourite mark of each
//! connection. **Never** a token, a certificate, a Secret
//! value, a log line or a terminal history: every field below is a closed shape with a limit, and
//! nothing outside those shapes is read back or written.
//!
//! The file is versioned (`version`) and migrated one step at a time until it reaches
//! [`SCHEMA_VERSION`]. Version 0 is a document with no `version`: a flat map of aliases, the shape
//! the WebView used to keep in its local storage. The file can be damaged, truncated, edited by
//! hand or written by a newer DimKube, and **none of that stops the app from opening**:
//!
//! - what cannot be read (broken JSON, a file that is not an object, a file over [`MAX_FILE`]) is
//!   replaced by the defaults for the session;
//! - what a newer version wrote is not guessed at: defaults for the session too;
//! - in both cases the original file stays where it is until the first change is saved, and then it
//!   is moved next to it (`preferences.json.corrupt` / `preferences.json.newer`) instead of being
//!   overwritten, so nothing the user typed is lost without a trace;
//! - an entry that breaks a rule (too long, wrong shape) is dropped alone; the rest is kept, and the
//!   view says how many were dropped;
//! - unknown fields are ignored and not written back.
//!
//! Saving writes a temporary file and renames it over the real one. A failed save keeps the change
//! in memory and the view carries a fixed message.
use super::*;
use crate::protection::MAX_PROTECTED;
use crate::saved_forwards::{MAX_SAVED, NewSaved, SavedForward};
use serde::Deserialize;
use serde_json::{Map, json};
use std::collections::BTreeMap;
use std::path::PathBuf;

pub(crate) const SCHEMA_VERSION: u32 = 7;
/// Larger files are not read at all.
pub(crate) const MAX_FILE: u64 = 256 * 1024;
/// What the old local-storage import accepts, in bytes.
pub(crate) const MAX_LEGACY: usize = 64 * 1024;
pub(crate) const MAX_ALIASES: usize = 200;
pub(crate) const MAX_ALIAS_CHARS: usize = 80;
pub(crate) const MAX_ALIAS_KEY: usize = 2048;
pub(crate) const MAX_COLUMN_VIEWS: usize = 64;
pub(crate) const MAX_SHORTCUTS: usize = 64;
pub(crate) const MAX_MARKS: usize = 200;
pub(crate) const MAX_NAME: usize = 63;
pub(crate) const MAX_ACTION: usize = 40;
pub(crate) const MAX_COMBO: usize = 32;

pub(crate) const DEFAULT_LANGUAGE: &str = "pt-BR";
pub(crate) const DEFAULT_THEME: &str = "dark";
pub(crate) const LANGUAGES: [&str; 2] = ["pt-BR", "en"];
/// `brown` and `contrast` (Castanho and Alto contraste) came with version 5.
pub(crate) const THEMES: [&str; 5] = ["system", "light", "dark", "brown", "contrast"];
/// The themes a file older than version 5 cannot hold.
const THEMES_OF_V5: [&str; 2] = ["brown", "contrast"];
pub(crate) const DEFAULT_DENSITY: &str = "compact";
/// How tight the tables are: `compact` is the 30 px row the app had from the start, and
/// `comfortable` the roomier one. The field came with version 6.
pub(crate) const DENSITIES: [&str; 2] = ["comfortable", "compact"];
pub(crate) const DEFAULT_START_SCREEN: &str = "list";
/// The screen shown first: `list` is the resource list the app always opened on, and
/// `health` the Health tab. The field came with version 7.
pub(crate) const START_SCREENS: [&str; 2] = ["list", "health"];
/// The closed palette a connection can be marked with. The id is what is stored; the screen owns the
/// colour (a token per theme) and the name, so no CSS text ever comes from a file.
pub(crate) const CONNECTION_COLORS: [&str; 8] = [
    "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink",
];
/// The columns a table lets the user hide. The name (and the instances button) always stays.
pub(crate) const HIDEABLE_COLUMNS: [&str; 8] = [
    "namespace",
    "context",
    "status",
    "reason",
    "ready",
    "restarts",
    "detail",
    "age",
];

/// What the user marked a connection with: a colour of the palette, a favourite star, or both. A
/// connection with neither has no mark at all.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Mark {
    pub color: Option<String>,
    pub favorite: bool,
}

impl Mark {
    pub(crate) fn is_empty(&self) -> bool {
        self.color.is_none() && !self.favorite
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preferences {
    pub language: String,
    pub theme: String,
    /// `comfortable` or `compact`: the height of a table row. Not part of a workspace file.
    pub density: String,
    /// `list` or `health`: the screen opened first. Not part of a workspace file.
    pub start_screen: String,
    /// `["source","context"]` (as JSON text) to the name shown instead of the context's.
    pub aliases: BTreeMap<String, String>,
    /// Table (the resource kind, or `custom`) to the ids of the columns it hides.
    pub columns: BTreeMap<String, Vec<String>>,
    /// Action id to key combination.
    pub shortcuts: BTreeMap<String, String>,
    /// `["source","context"]` (as JSON text) to its colour and favourite mark.
    pub connections: BTreeMap<String, Mark>,
    /// `["source","context"]` (as JSON text) to `protected` or `readonly`. A context with no
    /// entry is not protected. Kept apart from the marks on purpose: a workspace import or the reset
    /// of the marks never touches it.
    pub protection: BTreeMap<String, String>,
    /// The port-forwards the user saved: references only, started one by one and never by
    /// themselves. Kept apart from everything a workspace file carries: exporting or importing a
    /// workspace never reads or changes them.
    pub forwards: Vec<SavedForward>,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            language: DEFAULT_LANGUAGE.into(),
            theme: DEFAULT_THEME.into(),
            density: DEFAULT_DENSITY.into(),
            start_screen: DEFAULT_START_SCREEN.into(),
            aliases: BTreeMap::new(),
            columns: BTreeMap::new(),
            shortcuts: BTreeMap::new(),
            connections: BTreeMap::new(),
            protection: BTreeMap::new(),
            forwards: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
struct Saved {
    preferences: Preferences,
    /// The aliases of the old local storage were already brought in (once is enough).
    legacy_imported: bool,
}

/// Why the saved file was not used, or why it could not be saved.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Problem {
    /// `unreadable`, `too-large`, `newer` or `save-failed`.
    pub kind: &'static str,
    pub message: String,
}

/// What the screen shows.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct View {
    pub preferences: Preferences,
    pub schema_version: u32,
    /// The version the file had before it was migrated in memory (saved with the next change).
    pub migrated_from: Option<u32>,
    /// Entries of the file that broke a rule and were left out.
    pub dropped: u32,
    pub problem: Option<Problem>,
    /// File name (not the folder) of the copy kept of a file that was not used.
    pub backup: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ResetScope {
    All,
    Aliases,
    Columns,
    Shortcuts,
    Connections,
    Appearance,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Change {
    /// An empty (or blank) alias removes it.
    Alias {
        key: String,
        alias: Option<String>,
    },
    /// No hidden column removes the entry.
    Columns {
        view: String,
        hidden: Vec<String>,
    },
    Language {
        value: String,
    },
    Theme {
        value: String,
    },
    Density {
        value: String,
    },
    StartScreen {
        value: String,
    },
    Shortcut {
        action: String,
        combo: Option<String>,
    },
    /// `None` takes the colour off.
    ConnectionColor {
        key: String,
        color: Option<String>,
    },
    ConnectionFavorite {
        key: String,
        favorite: bool,
    },
    /// `None` takes the protection off.
    ConnectionProtection {
        key: String,
        mode: Option<String>,
    },
    /// Saves a forward (the backend makes its id). The same target is not saved twice.
    SavedForwardAdd {
        forward: NewSaved,
    },
    SavedForwardRemove {
        id: String,
    },
    Reset {
        scope: ResetScope,
    },
}

// --- validation ---------------------------------------------------------------------------------

pub(crate) fn unsafe_char(c: char) -> bool {
    // Control characters and the ones that reorder text on screen.
    c.is_control()
        || matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

pub(crate) fn valid_alias_key(key: &str) -> bool {
    key.len() <= MAX_ALIAS_KEY
        && matches!(
            serde_json::from_str::<Value>(key),
            Ok(Value::Array(parts)) if parts.len() == 2 && parts.iter().all(Value::is_string)
        )
}

pub(crate) fn valid_alias(alias: &str) -> bool {
    !alias.trim().is_empty()
        && alias.chars().count() <= MAX_ALIAS_CHARS
        && !alias.chars().any(unsafe_char)
}

pub(crate) fn valid_color(color: &str) -> bool {
    CONNECTION_COLORS.contains(&color)
}

pub(crate) fn valid_name(name: &str, limit: usize) -> bool {
    let mut chars = name.chars();
    name.len() <= limit
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

pub(crate) fn valid_combo(combo: &str) -> bool {
    !combo.is_empty()
        && combo.len() <= MAX_COMBO
        && combo
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "+-_[],./;='`\\".contains(c))
}

pub(crate) fn clean_hidden(hidden: &[String]) -> Option<Vec<String>> {
    let mut kept: Vec<String> = Vec::new();
    for id in hidden {
        if !HIDEABLE_COLUMNS.contains(&id.as_str()) {
            return None;
        }
        if !kept.contains(id) {
            kept.push(id.clone());
        }
    }
    Some(kept)
}

// --- reading the file ----------------------------------------------------------------------------

/// Why a document could not become preferences at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Unusable {
    Unreadable,
    TooLarge,
    Newer(u32),
}

pub(crate) type Step = fn(Map<String, Value>) -> Map<String, Value>;

/// Version 0 had no `version`, and its whole body was the map of aliases.
fn v0_to_v1(body: Map<String, Value>) -> Map<String, Value> {
    let mut document = Map::new();
    document.insert("aliases".into(), Value::Object(body));
    document
}

/// Version 2 added the colour and favourite mark of each connection. Version 1 had no such field, so
/// one found in a version 1 file is not a mark: it is dropped like any other unknown field.
fn v1_to_v2(mut body: Map<String, Value>) -> Map<String, Value> {
    body.remove("connections");
    body
}

/// Version 3 added the protection of each connection. A file of version 2 has no such field, so one
/// found there is not a protection: it is dropped, and a file written by this version is never read
/// by an older one (which would drop the protection without saying so).
fn v2_to_v3(mut body: Map<String, Value>) -> Map<String, Value> {
    body.remove("protection");
    body
}

/// Version 4 added the saved port-forwards. A file of version 3 has no such field, so one found there
/// is not a list the user saved: it is dropped, and a file written by this version is never read by
/// an older one (which would drop the saved forwards without saying so).
fn v3_to_v4(mut body: Map<String, Value>) -> Map<String, Value> {
    body.remove("forwards");
    body
}

/// Version 5 added the themes Castanho (`brown`) and Alto contraste (`contrast`). A file of version 4
/// or older cannot hold either, so one found there is not a choice the user made: it is dropped and
/// the default theme applies. A file written by this version is never read by an older one (which would
/// drop the theme without saying so, and write the default back over it).
fn v4_to_v5(mut body: Map<String, Value>) -> Map<String, Value> {
    if matches!(body.get("theme"), Some(Value::String(theme)) if THEMES_OF_V5.contains(&theme.as_str()))
    {
        body.remove("theme");
    }
    body
}

/// Version 6 added the density of the tables (`density`). A file of version 5 or older has no such field,
/// so one found there is not a choice the user made: it is dropped and the default applies. A file written
/// by this version is never read by an older one (which would drop the density without saying so, and
/// write the default back over it).
fn v5_to_v6(mut body: Map<String, Value>) -> Map<String, Value> {
    body.remove("density");
    body
}

/// Version 7 added the screen opened first (`startScreen`). A file of version 6 or older has no
/// such field, so one found there is not a choice the user made: it is dropped and the default applies. A
/// file written by this version is never read by an older one (which would drop the choice without
/// saying so, and write the default back over it).
fn v6_to_v7(mut body: Map<String, Value>) -> Map<String, Value> {
    body.remove("startScreen");
    body
}

const STEPS: [Step; 7] = [
    v0_to_v1, v1_to_v2, v2_to_v3, v3_to_v4, v4_to_v5, v5_to_v6, v6_to_v7,
];

/// Walks `steps` (the step `n` turns version `n` into `n + 1`) until `current`. Returns the migrated
/// document and the version it started from.
pub(crate) fn migrate_with(
    value: Value,
    steps: &[Step],
    current: u32,
) -> Result<(Map<String, Value>, u32), Unusable> {
    let Value::Object(mut body) = value else {
        return Err(Unusable::Unreadable);
    };
    let from = match body.remove("version") {
        None => 0,
        Some(Value::Number(number)) => number
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .ok_or(Unusable::Unreadable)?,
        Some(_) => return Err(Unusable::Unreadable),
    };
    if from > current {
        return Err(Unusable::Newer(from));
    }
    for step in &steps[from as usize..current as usize] {
        body = step(body);
    }
    Ok((body, from))
}

/// One entry of `connections`: `Ok(None)` when it is a valid mark that holds nothing, `Err` when it
/// breaks a rule (key out of shape, colour outside the palette, a star that is not a boolean).
pub(crate) fn mark_from(key: &str, value: &Value) -> Result<Option<Mark>, ()> {
    let Value::Object(entry) = value else {
        return Err(());
    };
    if !valid_alias_key(key) {
        return Err(());
    }
    let color = match entry.get("color") {
        None | Some(Value::Null) => None,
        Some(Value::String(color)) if valid_color(color) => Some(color.clone()),
        Some(_) => return Err(()),
    };
    let favorite = match entry.get("favorite") {
        None => false,
        Some(Value::Bool(favorite)) => *favorite,
        Some(_) => return Err(()),
    };
    let mark = Mark { color, favorite };
    Ok((!mark.is_empty()).then_some(mark))
}

/// Reads every field on its own: a field of the wrong shape falls back to its default and counts as
/// dropped, and so does every entry that breaks a rule or passes a limit.
fn state_from(body: &Map<String, Value>) -> (Saved, u32) {
    let mut dropped = 0u32;
    let mut state = Saved::default();
    let preferences = &mut state.preferences;

    let mut choice = |key: &str, allowed: &[&str], target: &mut String| match body.get(key) {
        None => {}
        Some(Value::String(value)) if allowed.contains(&value.as_str()) => {
            *target = value.clone();
        }
        Some(_) => dropped += 1,
    };
    choice("language", &LANGUAGES, &mut preferences.language);
    choice("theme", &THEMES, &mut preferences.theme);
    choice("density", &DENSITIES, &mut preferences.density);
    choice("startScreen", &START_SCREENS, &mut preferences.start_screen);

    if let Some(value) = body.get("aliases") {
        match value {
            Value::Object(entries) => {
                for (key, alias) in entries {
                    match alias {
                        Value::String(alias)
                            if valid_alias_key(key)
                                && valid_alias(alias)
                                && preferences.aliases.len() < MAX_ALIASES =>
                        {
                            preferences.aliases.insert(key.clone(), alias.clone());
                        }
                        _ => dropped += 1,
                    }
                }
            }
            _ => dropped += 1,
        }
    }
    if let Some(value) = body.get("columns") {
        match value {
            Value::Object(entries) => {
                for (view, hidden) in entries {
                    let cleaned = hidden
                        .as_array()
                        .and_then(|list| {
                            list.iter()
                                .map(|id| id.as_str().map(str::to_string))
                                .collect::<Option<Vec<_>>>()
                        })
                        .and_then(|ids| clean_hidden(&ids));
                    match cleaned {
                        Some(ids)
                            if valid_name(view, MAX_NAME)
                                && preferences.columns.len() < MAX_COLUMN_VIEWS =>
                        {
                            if !ids.is_empty() {
                                preferences.columns.insert(view.clone(), ids);
                            }
                        }
                        _ => dropped += 1,
                    }
                }
            }
            _ => dropped += 1,
        }
    }
    if let Some(value) = body.get("shortcuts") {
        match value {
            Value::Object(entries) => {
                for (action, combo) in entries {
                    match combo {
                        Value::String(combo)
                            if valid_name(action, MAX_ACTION)
                                && valid_combo(combo)
                                && preferences.shortcuts.len() < MAX_SHORTCUTS =>
                        {
                            preferences.shortcuts.insert(action.clone(), combo.clone());
                        }
                        _ => dropped += 1,
                    }
                }
            }
            _ => dropped += 1,
        }
    }
    if let Some(value) = body.get("connections") {
        match value {
            Value::Object(entries) => {
                for (key, mark) in entries {
                    match mark_from(key, mark) {
                        Ok(Some(mark)) if preferences.connections.len() < MAX_MARKS => {
                            preferences.connections.insert(key.clone(), mark);
                        }
                        // A mark with neither colour nor star says nothing: it is not kept, and it
                        // is not an error.
                        Ok(None) => {}
                        _ => dropped += 1,
                    }
                }
            }
            _ => dropped += 1,
        }
    }
    if let Some(value) = body.get("protection") {
        match value {
            Value::Object(entries) => {
                for (key, mode) in entries {
                    match mode {
                        Value::String(mode)
                            if valid_alias_key(key)
                                && crate::protection::valid_mode(mode)
                                && preferences.protection.len() < MAX_PROTECTED =>
                        {
                            preferences.protection.insert(key.clone(), mode.clone());
                        }
                        _ => dropped += 1,
                    }
                }
            }
            _ => dropped += 1,
        }
    }
    if let Some(value) = body.get("forwards") {
        match value {
            Value::Array(entries) => {
                for entry in entries {
                    match crate::saved_forwards::from_value(entry) {
                        Some(saved)
                            if preferences.forwards.len() < MAX_SAVED
                                && !preferences.forwards.iter().any(|known| {
                                    known.id == saved.id || known.same_target(&saved)
                                }) =>
                        {
                            preferences.forwards.push(saved);
                        }
                        _ => dropped += 1,
                    }
                }
            }
            _ => dropped += 1,
        }
    }
    match body.get("legacyAliasesImported") {
        None => {}
        Some(Value::Bool(done)) => state.legacy_imported = *done,
        Some(_) => dropped += 1,
    }
    (state, dropped)
}

fn document(state: &Saved) -> Value {
    json!({
        "version": SCHEMA_VERSION,
        "language": state.preferences.language,
        "theme": state.preferences.theme,
        "density": state.preferences.density,
        "startScreen": state.preferences.start_screen,
        "aliases": state.preferences.aliases,
        "columns": state.preferences.columns,
        "shortcuts": state.preferences.shortcuts,
        "connections": state.preferences.connections,
        "protection": state.preferences.protection,
        "forwards": state.preferences.forwards,
        "legacyAliasesImported": state.legacy_imported,
    })
}

struct Loaded {
    state: Saved,
    migrated_from: Option<u32>,
    dropped: u32,
    unusable: Option<Unusable>,
}

fn load(path: &std::path::Path) -> Loaded {
    let unusable = |reason| Loaded {
        state: Saved::default(),
        migrated_from: None,
        dropped: 0,
        unusable: Some(reason),
    };
    match std::fs::metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Loaded {
                state: Saved::default(),
                migrated_from: None,
                dropped: 0,
                unusable: None,
            };
        }
        Err(_) => return unusable(Unusable::Unreadable),
        Ok(meta) if meta.len() > MAX_FILE => return unusable(Unusable::TooLarge),
        Ok(_) => {}
    }
    let Ok(bytes) = std::fs::read(path) else {
        return unusable(Unusable::Unreadable);
    };
    // Notepad and friends save UTF-8 with a byte order mark.
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else {
        return unusable(Unusable::Unreadable);
    };
    match migrate_with(value, &STEPS, SCHEMA_VERSION) {
        Err(reason) => unusable(reason),
        Ok((body, from)) => {
            let (state, dropped) = state_from(&body);
            Loaded {
                state,
                migrated_from: (from < SCHEMA_VERSION).then_some(from),
                dropped,
                unusable: None,
            }
        }
    }
}

fn message(reason: Unusable) -> (&'static str, String) {
    match reason {
        Unusable::Unreadable => (
            "unreadable",
            "O arquivo de preferências estava ilegível (corrompido, incompleto ou fora do formato) e foi ignorado: valem os padrões, e as marcas de proteção dos contextos também deixam de valer (marque-os de novo em “Proteção de contextos”). Ao salvar a próxima mudança, uma cópia dele é guardada ao lado.".into(),
        ),
        Unusable::TooLarge => (
            "too-large",
            format!(
                "O arquivo de preferências passava do limite de {} KiB e foi ignorado: valem os padrões, e as marcas de proteção dos contextos também deixam de valer (marque-os de novo em “Proteção de contextos”). Ao salvar a próxima mudança, uma cópia dele é guardada ao lado.",
                MAX_FILE / 1024
            ),
        ),
        Unusable::Newer(version) => (
            "newer",
            format!(
                "O arquivo de preferências foi gravado por uma versão mais nova do DimKube (esquema {version}; esta entende até o {SCHEMA_VERSION}): valem os padrões, e as marcas de proteção dos contextos também deixam de valer (marque-os de novo em “Proteção de contextos”). Ao salvar a próxima mudança, uma cópia dele é guardada ao lado."
            ),
        ),
    }
}

// --- the store -----------------------------------------------------------------------------------

struct Inner {
    state: Saved,
    migrated_from: Option<u32>,
    dropped: u32,
    /// Why the file on disk was not used; its copy is made when something is first saved.
    unusable: Option<Unusable>,
    backup: Option<String>,
    save_failed: bool,
}

pub(crate) struct PreferencesStore {
    path: Option<PathBuf>,
    inner: Mutex<Inner>,
    /// Where the protection marks are handed to, after every change.
    sink: Option<crate::protection::Protection>,
}

impl Default for PreferencesStore {
    /// Nothing is persisted (tests, and the case of no data directory).
    fn default() -> Self {
        Self {
            path: None,
            sink: None,
            inner: Mutex::new(Inner::new(Loaded {
                state: Saved::default(),
                migrated_from: None,
                dropped: 0,
                unusable: None,
            })),
        }
    }
}

impl Inner {
    fn new(loaded: Loaded) -> Self {
        Self {
            state: loaded.state,
            migrated_from: loaded.migrated_from,
            dropped: loaded.dropped,
            unusable: loaded.unusable,
            backup: None,
            save_failed: false,
        }
    }

    fn view(&self) -> View {
        let problem = if self.save_failed {
            Some(Problem {
                kind: "save-failed",
                message: "Não foi possível salvar as preferências neste computador. A mudança vale até fechar o aplicativo.".into(),
            })
        } else {
            self.unusable.map(|reason| {
                let (kind, message) = message(reason);
                Problem { kind, message }
            })
        };
        View {
            preferences: self.state.preferences.clone(),
            schema_version: SCHEMA_VERSION,
            migrated_from: self.migrated_from,
            dropped: self.dropped,
            problem,
            backup: self.backup.clone(),
        }
    }
}

impl PreferencesStore {
    /// Opens the store at `path`. Whatever the file holds, this returns a usable store.
    pub(crate) fn open(path: PathBuf) -> Self {
        let loaded = load(&path);
        Self {
            path: Some(path),
            sink: None,
            inner: Mutex::new(Inner::new(loaded)),
        }
    }

    /// Hands the protection marks to `protection` now and after every change from here on.
    pub(crate) fn linked(mut self, protection: crate::protection::Protection) -> Self {
        let modes = modes_of(&self.lock().state.preferences);
        protection.replace_modes(modes);
        self.sink = Some(protection);
        self
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn view(&self) -> View {
        self.lock().view()
    }

    /// Applies a change that has been checked, saves, and returns the view. A rejected change
    /// leaves everything as it was, file included.
    pub(crate) fn update(&self, change: Change) -> Result<View, String> {
        let mut inner = self.lock();
        let mut next = inner.state.clone();
        apply(&mut next, change)?;
        inner.state = next;
        self.save(&mut inner);
        Ok(inner.view())
    }

    /// One saved forward, by id.
    pub(crate) fn saved_forward(&self, id: &str) -> Option<SavedForward> {
        self.lock()
            .state
            .preferences
            .forwards
            .iter()
            .find(|saved| saved.id == id)
            .cloned()
    }

    /// The preferences as they are now (what a workspace export starts from).
    pub(crate) fn current(&self) -> Preferences {
        self.lock().state.preferences.clone()
    }

    /// Replaces the preferences with what `next` makes of the current ones, all under the lock so
    /// nothing changes in between, and saves. `next` refusing leaves everything as it was.
    pub(crate) fn replace_with(
        &self,
        next: impl FnOnce(&Preferences) -> Result<Preferences, String>,
    ) -> Result<View, String> {
        let mut inner = self.lock();
        let preferences = next(&inner.state.preferences)?;
        inner.state.preferences = preferences;
        self.save(&mut inner);
        Ok(inner.view())
    }

    /// The aliases the WebView kept in its local storage, brought in once: what is already set wins,
    /// and what breaks a rule is left out. It never fails; the caller then forgets the old copy.
    pub(crate) fn import_legacy(&self, json: &str) -> View {
        let mut inner = self.lock();
        if inner.state.legacy_imported {
            return inner.view();
        }
        let mut next = inner.state.clone();
        if json.len() <= MAX_LEGACY
            && let Ok(Value::Object(entries)) = serde_json::from_str::<Value>(json)
        {
            for (key, alias) in entries {
                if let Value::String(alias) = alias
                    && valid_alias_key(&key)
                    && valid_alias(&alias)
                    && next.preferences.aliases.len() < MAX_ALIASES
                {
                    next.preferences.aliases.entry(key).or_insert(alias);
                }
            }
        }
        next.legacy_imported = true;
        inner.state = next;
        self.save(&mut inner);
        inner.view()
    }

    fn save(&self, inner: &mut Inner) {
        inner.save_failed = self.persist(inner).is_err();
        // In memory the mark counts even when the file could not be written.
        if let Some(sink) = &self.sink {
            sink.replace_modes(modes_of(&inner.state.preferences));
        }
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
            let backup = path.with_file_name(&name);
            if std::fs::rename(path, &backup).is_ok() {
                inner.backup = Some(name.to_string_lossy().into_owned());
            }
        }
        let bytes = serde_json::to_vec_pretty(&document(&inner.state)).map_err(|_| ())?;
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
        // What was unusable has been moved aside and replaced; nothing is pending migration.
        inner.unusable = None;
        inner.migrated_from = None;
        inner.dropped = 0;
        Ok(())
    }
}

/// Keeps `mark` for `key`, or forgets the key when the mark holds nothing. The limit stops a new
/// connection, never a change to one already marked.
fn store_mark(preferences: &mut Preferences, key: String, mark: Mark) -> Result<(), String> {
    if mark.is_empty() {
        preferences.connections.remove(&key);
        return Ok(());
    }
    if !preferences.connections.contains_key(&key) && preferences.connections.len() >= MAX_MARKS {
        return Err(format!(
            "O limite de {MAX_MARKS} conexões com cor ou favorito foi atingido. Remova alguma antes de marcar outra."
        ));
    }
    preferences.connections.insert(key, mark);
    Ok(())
}

fn apply(state: &mut Saved, change: Change) -> Result<(), String> {
    let preferences = &mut state.preferences;
    match change {
        Change::Alias { key, alias } => {
            if !valid_alias_key(&key) {
                return Err("Identificação de ambiente inválida para o alias.".into());
            }
            match alias {
                Some(alias) if !alias.trim().is_empty() => {
                    if alias.chars().count() > MAX_ALIAS_CHARS {
                        return Err(format!(
                            "O alias deve ter até {MAX_ALIAS_CHARS} caracteres."
                        ));
                    }
                    if alias.chars().any(unsafe_char) {
                        return Err(
                            "O alias não pode ter caracteres de controle nem de direção de texto."
                                .into(),
                        );
                    }
                    if !preferences.aliases.contains_key(&key)
                        && preferences.aliases.len() >= MAX_ALIASES
                    {
                        return Err(format!(
                            "O limite de {MAX_ALIASES} aliases foi atingido. Remova algum antes de criar outro."
                        ));
                    }
                    preferences.aliases.insert(key, alias);
                }
                _ => {
                    preferences.aliases.remove(&key);
                }
            }
        }
        Change::Columns { view, hidden } => {
            if !valid_name(&view, MAX_NAME) {
                return Err("Tabela desconhecida para a escolha de colunas.".into());
            }
            let Some(hidden) = clean_hidden(&hidden) else {
                return Err("Coluna desconhecida ou que não pode ser ocultada.".into());
            };
            if hidden.is_empty() {
                preferences.columns.remove(&view);
            } else {
                if !preferences.columns.contains_key(&view)
                    && preferences.columns.len() >= MAX_COLUMN_VIEWS
                {
                    return Err("Há tabelas demais com colunas personalizadas.".into());
                }
                preferences.columns.insert(view, hidden);
            }
        }
        Change::Language { value } => {
            if !LANGUAGES.contains(&value.as_str()) {
                return Err("Idioma desconhecido.".into());
            }
            preferences.language = value;
        }
        Change::Theme { value } => {
            if !THEMES.contains(&value.as_str()) {
                return Err("Tema desconhecido.".into());
            }
            preferences.theme = value;
        }
        Change::Density { value } => {
            if !DENSITIES.contains(&value.as_str()) {
                return Err("Densidade desconhecida.".into());
            }
            preferences.density = value;
        }
        Change::StartScreen { value } => {
            if !START_SCREENS.contains(&value.as_str()) {
                return Err("Tela inicial desconhecida.".into());
            }
            preferences.start_screen = value;
        }
        Change::Shortcut { action, combo } => {
            if !valid_name(&action, MAX_ACTION) {
                return Err("Ação de atalho inválida.".into());
            }
            match combo {
                None => {
                    preferences.shortcuts.remove(&action);
                }
                Some(combo) => {
                    if !valid_combo(&combo) {
                        return Err("Combinação de teclas inválida.".into());
                    }
                    if !preferences.shortcuts.contains_key(&action)
                        && preferences.shortcuts.len() >= MAX_SHORTCUTS
                    {
                        return Err("Há atalhos demais personalizados.".into());
                    }
                    preferences.shortcuts.insert(action, combo);
                }
            }
        }
        Change::ConnectionColor { key, color } => {
            if !valid_alias_key(&key) {
                return Err("Identificação de conexão inválida para a cor.".into());
            }
            if let Some(color) = &color
                && !valid_color(color)
            {
                return Err("Cor fora da paleta.".into());
            }
            let mut mark = preferences.connections.get(&key).cloned().unwrap_or(Mark {
                color: None,
                favorite: false,
            });
            mark.color = color;
            store_mark(preferences, key, mark)?;
        }
        Change::ConnectionFavorite { key, favorite } => {
            if !valid_alias_key(&key) {
                return Err("Identificação de conexão inválida para o favorito.".into());
            }
            let mut mark = preferences.connections.get(&key).cloned().unwrap_or(Mark {
                color: None,
                favorite: false,
            });
            mark.favorite = favorite;
            store_mark(preferences, key, mark)?;
        }
        Change::ConnectionProtection { key, mode } => {
            if !valid_alias_key(&key) {
                return Err("Identificação de conexão inválida para a proteção.".into());
            }
            match mode {
                None => {
                    preferences.protection.remove(&key);
                }
                Some(mode) if crate::protection::valid_mode(&mode) => {
                    if !preferences.protection.contains_key(&key)
                        && preferences.protection.len() >= MAX_PROTECTED
                    {
                        return Err(format!(
                            "O limite de {MAX_PROTECTED} conexões protegidas foi atingido. Remova alguma antes de proteger outra."
                        ));
                    }
                    preferences.protection.insert(key, mode);
                }
                Some(_) => return Err("Modo de proteção desconhecido.".into()),
            }
        }
        Change::SavedForwardAdd { forward } => {
            forward.check()?;
            if preferences.forwards.len() >= MAX_SAVED {
                return Err(format!(
                    "O limite de {MAX_SAVED} port-forwards salvos foi atingido. Remova algum antes de salvar outro."
                ));
            }
            let id = crate::saved_forwards::next_id(&preferences.forwards);
            let saved = SavedForward::from_new(id, forward);
            if preferences
                .forwards
                .iter()
                .any(|known| known.same_target(&saved))
            {
                return Err("Este port-forward já está salvo.".into());
            }
            preferences.forwards.push(saved);
        }
        Change::SavedForwardRemove { id } => {
            let before = preferences.forwards.len();
            preferences.forwards.retain(|known| known.id != id);
            if preferences.forwards.len() == before {
                return Err("Port-forward salvo desconhecido ou já removido.".into());
            }
        }
        Change::Reset { scope } => {
            let defaults = Preferences::default();
            match scope {
                // The protection is a safety setting with its own control: resetting everything
                // never lifts it. The saved forwards are the user's own list, removed one by one.
                ResetScope::All => {
                    let protection = std::mem::take(&mut preferences.protection);
                    let forwards = std::mem::take(&mut preferences.forwards);
                    *preferences = Preferences {
                        protection,
                        forwards,
                        ..defaults
                    };
                }
                ResetScope::Aliases => preferences.aliases = defaults.aliases,
                ResetScope::Columns => preferences.columns = defaults.columns,
                ResetScope::Shortcuts => preferences.shortcuts = defaults.shortcuts,
                ResetScope::Connections => preferences.connections = defaults.connections,
                ResetScope::Appearance => {
                    preferences.language = defaults.language;
                    preferences.theme = defaults.theme;
                    preferences.density = defaults.density;
                    preferences.start_screen = defaults.start_screen;
                }
            }
        }
    }
    Ok(())
}

/// The protection marks as the backend guard reads them; an entry that is not a mode is not a mark.
fn modes_of(
    preferences: &Preferences,
) -> std::collections::HashMap<crate::protection::Identity, crate::protection::Mode> {
    preferences
        .protection
        .iter()
        .filter_map(|(key, mode)| {
            Some((
                crate::protection::identity_of(key)?,
                crate::protection::Mode::parse(mode)?,
            ))
        })
        .collect()
}

// --- commands ----------------------------------------------------------------------------------

#[tauri::command]
pub(crate) fn preferences_get(store: State<'_, PreferencesStore>) -> View {
    store.view()
}

#[tauri::command]
pub(crate) fn preferences_update(
    store: State<'_, PreferencesStore>,
    change: Change,
) -> Result<View, String> {
    store.update(change)
}

#[tauri::command]
pub(crate) fn preferences_import_legacy(store: State<'_, PreferencesStore>, json: String) -> View {
    store.import_legacy(&json)
}

#[cfg(test)]
#[path = "tests/preferences.rs"]
mod tests;
