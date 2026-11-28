//! Workspaces: a file that carries the choices a person made (appearance, hidden columns, shortcuts,
//! environment aliases and the colour and favourite mark of connections) from one computer to another, or to a colleague.
//!
//! A workspace holds **metadata and nothing else**. Its shape is closed, every field has a limit
//! shared with the preferences file, and the reader refuses what it does not know instead of
//! guessing: a field that looks like a credential, a certificate, a Secret, a command, a log or a
//! terminal history (see [`FORBIDDEN`]) refuses the whole file, and so does any field the schema
//! does not list, a block of key material (PEM) anywhere in the file, a version newer than this one
//! reads, a file over [`MAX_WORKSPACE`] or one that is not JSON. Entries inside a known field that
//! break a rule (an alias too long, an unknown column id) are left out and counted, like in the
//! preferences file.
//!
//! **Importing runs nothing.** Nothing in this module starts a process, opens a connection or reaches
//! a cluster, and no command here takes the connection cache: the file is read, checked, shown as a
//! preview of what would change, and only then, after the person confirms that exact preview, merged
//! into the preferences. A preview that no longer matches the preferences (they changed in between)
//! is refused instead of applied. Importing never removes what the person already has: entries of the
//! file are added or replace the entry with the same key, and the appearance is replaced.
//!
//! The file is versioned (`version`, from 1) and walks the same migration chain as the preferences
//! ([`migrate_with`]). Version 2 added the `connections` section (a colour of the closed palette and
//! a favourite flag per connection); a version 1 file is still read, and a missing or zero version is
//! refused rather than guessed at.
use super::*;
use crate::preferences::{
    LANGUAGES, MAX_ACTION, MAX_ALIASES, MAX_COLUMN_VIEWS, MAX_MARKS, MAX_NAME, MAX_SHORTCUTS, Mark,
    Preferences, PreferencesStore, Step, THEMES, Unusable, View, clean_hidden, mark_from,
    migrate_with, unsafe_char, valid_alias, valid_alias_key, valid_combo, valid_name,
};
use serde::Deserialize;
use serde_json::{Map, json};
use std::collections::BTreeMap;

pub(crate) const FORMAT: &str = "dimkube-workspace";
pub(crate) const WORKSPACE_VERSION: u32 = 2;
/// Larger files are not read at all.
pub(crate) const MAX_WORKSPACE: u64 = 256 * 1024;
pub(crate) const MAX_TITLE_CHARS: usize = 60;
/// Lines of a section the preview lists; the rest is only counted.
const MAX_LINES: usize = 100;
const MAX_LABEL_CHARS: usize = 120;
const MAX_FILE_NAME_CHARS: usize = 100;
const MAX_FIELD_NAME_CHARS: usize = 40;
/// Fields whose keys are the person's own data (aliases, table names, action ids), not schema.
const DATA_FIELDS: [&str; 4] = ["aliases", "columns", "shortcuts", "connections"];
const FIELDS: [&str; 7] = [
    "name",
    "language",
    "theme",
    "aliases",
    "columns",
    "shortcuts",
    "connections",
];

/// Parts of a field name (lower case, only letters and digits) that mark it as something a workspace
/// must never carry.
pub(crate) const FORBIDDEN: [&str; 33] = [
    "token",
    "secret",
    "password",
    "passwd",
    "passphrase",
    "credential",
    "certificate",
    "cert",
    "privatekey",
    "clientkey",
    "sshkey",
    "accesskey",
    "apikey",
    "kubeconfig",
    "authorization",
    "authtoken",
    "bearer",
    "cookie",
    "command",
    "cmd",
    "exec",
    "script",
    "shell",
    "args",
    "env",
    "history",
    "terminal",
    "transcript",
    "logs",
    "logline",
    "output",
    "stdout",
    "stderr",
];

// --- why a file is refused --------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Refusal {
    TooLarge,
    Unreadable,
    NotWorkspace,
    Newer(u32),
    /// A field that must never be in a workspace, by its path (`aliases[…].token`).
    Forbidden(String),
    /// A field the schema does not list.
    Unknown(String),
    /// Key or certificate material in any text of the file.
    Material,
    /// A known field of the wrong shape.
    Shape(&'static str),
    /// A workspace with no section to import.
    Empty,
}

impl Refusal {
    pub(crate) fn message(&self) -> String {
        match self {
            Self::TooLarge => format!(
                "O arquivo passa do limite de {} KiB e não foi lido. Nada foi importado.",
                MAX_WORKSPACE / 1024
            ),
            Self::Unreadable => "O arquivo não é um JSON legível (corrompido, incompleto, binário ou fora do formato). Nada foi importado.".into(),
            Self::NotWorkspace => format!(
                "O arquivo não é um workspace do DimKube: faltam o formato \"{FORMAT}\" e a versão (a partir de 1). Nada foi importado."
            ),
            Self::Newer(version) => format!(
                "O workspace foi gravado por uma versão mais nova do DimKube (esquema {version}; esta entende até o {WORKSPACE_VERSION}). Nada foi importado."
            ),
            Self::Forbidden(path) => format!(
                "O arquivo tem um campo proibido ({path}): workspaces não carregam tokens, certificados, Secrets, comandos, logs nem histórico de terminal. Nada foi importado."
            ),
            Self::Unknown(path) => format!(
                "O arquivo tem um campo que o esquema {WORKSPACE_VERSION} não conhece ({path}). Nada foi importado."
            ),
            Self::Material => "O arquivo contém material de chave ou certificado (bloco PEM). Nada foi importado.".into(),
            Self::Shape(field) => format!(
                "O campo {field} está em um formato inválido. Nada foi importado."
            ),
            Self::Empty => "O workspace não traz nenhuma parte para importar (aparência, colunas, atalhos, aliases ou cores e favoritos). Nada foi importado.".into(),
        }
    }
}

// --- reading -----------------------------------------------------------------------------------

/// What a workspace file asks for. A field that is `None` was not in the file and stays as it is.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Workspace {
    pub name: Option<String>,
    pub language: Option<String>,
    pub theme: Option<String>,
    pub aliases: Option<BTreeMap<String, String>>,
    pub columns: Option<BTreeMap<String, Vec<String>>>,
    pub shortcuts: Option<BTreeMap<String, String>>,
    pub connections: Option<BTreeMap<String, Mark>>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Parsed {
    pub workspace: Workspace,
    pub file_version: u32,
    pub migrated_from: Option<u32>,
    /// Entries left out because they break a rule, and why (one line per kind of reason).
    pub ignored: u32,
    pub reasons: Vec<String>,
}

fn normalized(key: &str) -> String {
    key.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn forbidden(key: &str) -> bool {
    let key = normalized(key);
    FORBIDDEN.iter().any(|part| key.contains(part))
}

fn pem(text: &str) -> bool {
    text.to_ascii_lowercase().contains("-----begin")
}

/// A field name safe to show back: the file chose it, so only plain names are echoed.
fn shown(key: &str) -> String {
    let plain = !key.is_empty()
        && key.chars().count() <= MAX_FIELD_NAME_CHARS
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'));
    if plain {
        key.to_string()
    } else {
        "nome de campo inválido".into()
    }
}

fn join(path: &str, key: &str) -> String {
    if path.is_empty() {
        shown(key)
    } else {
        format!("{path}.{}", shown(key))
    }
}

/// Looks at every key and text of the document, whatever its depth. The keys that are the person's
/// own data (the names of the aliases, tables and actions) are not field names, so they are not
/// judged as such; their values still are.
fn scan(value: &Value, path: &str, keys_are_data: bool) -> Option<Refusal> {
    match value {
        Value::Object(map) => scan_object(map, path, keys_are_data),
        Value::Array(items) => items
            .iter()
            .find_map(|item| scan(item, &format!("{path}[]"), false)),
        Value::String(text) => pem(text).then_some(Refusal::Material),
        _ => None,
    }
}

fn scan_object(map: &Map<String, Value>, path: &str, keys_are_data: bool) -> Option<Refusal> {
    for (key, child) in map {
        if pem(key) {
            return Some(Refusal::Material);
        }
        let here = if keys_are_data {
            format!("{path}[…]")
        } else {
            if forbidden(key) {
                return Some(Refusal::Forbidden(join(path, key)));
            }
            join(path, key)
        };
        let child_is_data = path.is_empty() && DATA_FIELDS.contains(&key.as_str());
        if let Some(refusal) = scan(child, &here, child_is_data) {
            return Some(refusal);
        }
    }
    None
}

/// Entries left out, counted by reason.
#[derive(Default)]
struct Ignored(BTreeMap<&'static str, u32>);

impl Ignored {
    fn add(&mut self, reason: &'static str) {
        *self.0.entry(reason).or_insert(0) += 1;
    }

    fn total(&self) -> u32 {
        self.0.values().sum()
    }

    fn lines(&self) -> Vec<String> {
        self.0
            .iter()
            .map(|(reason, count)| format!("{count} × {reason}"))
            .collect()
    }
}

fn valid_title(text: &str) -> bool {
    !text.trim().is_empty()
        && text.chars().count() <= MAX_TITLE_CHARS
        && !text.chars().any(unsafe_char)
}

/// A missing or zero `version` is refused before the chain runs, so step 0 is only the shape of the
/// chain. Step 1 (version 1 to 2) changes nothing: version 2 only added an optional section, and a
/// version 1 file that carries it is read by the same rules.
const STEPS: [Step; 2] = [|body| body, |body| body];

pub(crate) fn parse(bytes: &[u8]) -> Result<Parsed, Refusal> {
    parse_with(bytes, &STEPS, WORKSPACE_VERSION)
}

/// `parse` with the migration chain given, so the chain itself can be exercised.
pub(crate) fn parse_with(bytes: &[u8], steps: &[Step], current: u32) -> Result<Parsed, Refusal> {
    if bytes.len() as u64 > MAX_WORKSPACE {
        return Err(Refusal::TooLarge);
    }
    // Notepad and friends save UTF-8 with a byte order mark.
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else {
        return Err(Refusal::Unreadable);
    };
    let Value::Object(top) = &value else {
        return Err(Refusal::NotWorkspace);
    };
    if top.get("format").and_then(Value::as_str) != Some(FORMAT) {
        return Err(Refusal::NotWorkspace);
    }
    let file_version = match top.get("version") {
        Some(Value::Number(number)) => number
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .filter(|n| *n >= 1)
            .ok_or(Refusal::NotWorkspace)?,
        _ => return Err(Refusal::NotWorkspace),
    };
    let (body, from) = migrate_with(value, steps, current).map_err(|reason| match reason {
        Unusable::Newer(version) => Refusal::Newer(version),
        _ => Refusal::NotWorkspace,
    })?;

    if let Some(refusal) = scan_object(&body, "", false) {
        return Err(refusal);
    }
    for key in body.keys() {
        if key != "format" && !FIELDS.contains(&key.as_str()) {
            return Err(Refusal::Unknown(shown(key)));
        }
    }

    let mut ignored = Ignored::default();
    let workspace = Workspace {
        name: match body.get("name") {
            None => None,
            Some(Value::String(text)) if valid_title(text) => Some(text.trim().to_string()),
            Some(_) => return Err(Refusal::Shape("name")),
        },
        language: choice(&body, "language", &LANGUAGES, &mut ignored),
        theme: choice(&body, "theme", &THEMES, &mut ignored),
        aliases: entries(&body, "aliases", &mut ignored, MAX_ALIASES, alias_entry)?,
        columns: entries(
            &body,
            "columns",
            &mut ignored,
            MAX_COLUMN_VIEWS,
            columns_entry,
        )?,
        shortcuts: entries(
            &body,
            "shortcuts",
            &mut ignored,
            MAX_SHORTCUTS,
            shortcut_entry,
        )?,
        connections: entries(
            &body,
            "connections",
            &mut ignored,
            MAX_MARKS,
            connection_entry,
        )?,
    };
    if workspace.language.is_none()
        && workspace.theme.is_none()
        && workspace.aliases.is_none()
        && workspace.columns.is_none()
        && workspace.shortcuts.is_none()
        && workspace.connections.is_none()
    {
        return Err(Refusal::Empty);
    }
    Ok(Parsed {
        workspace,
        file_version,
        migrated_from: (from < current).then_some(from),
        ignored: ignored.total(),
        reasons: ignored.lines(),
    })
}

fn choice(
    body: &Map<String, Value>,
    key: &str,
    allowed: &[&str],
    ignored: &mut Ignored,
) -> Option<String> {
    match body.get(key) {
        None => None,
        Some(Value::String(value)) if allowed.contains(&value.as_str()) => Some(value.clone()),
        Some(_) => {
            ignored.add(if key == "language" {
                "idioma desconhecido"
            } else {
                "tema desconhecido"
            });
            None
        }
    }
}

type Entry<T> = fn(&str, &Value, &mut Ignored) -> Option<T>;

/// A section is an object of entries; each entry is checked alone and, past `limit`, left out.
fn entries<T>(
    body: &Map<String, Value>,
    key: &'static str,
    ignored: &mut Ignored,
    limit: usize,
    entry: Entry<T>,
) -> Result<Option<BTreeMap<String, T>>, Refusal> {
    let Some(value) = body.get(key) else {
        return Ok(None);
    };
    let Value::Object(map) = value else {
        return Err(Refusal::Shape(key));
    };
    let mut kept = BTreeMap::new();
    for (name, value) in map {
        let Some(parsed) = entry(name, value, ignored) else {
            continue;
        };
        if kept.len() >= limit {
            ignored.add("entradas além do limite da seção");
            continue;
        }
        kept.insert(name.clone(), parsed);
    }
    Ok(Some(kept))
}

fn alias_entry(key: &str, value: &Value, ignored: &mut Ignored) -> Option<String> {
    if !valid_alias_key(key) {
        ignored.add("alias com identificação fora da forma");
        return None;
    }
    match value {
        Value::String(alias) if valid_alias(alias) => Some(alias.clone()),
        _ => {
            ignored.add("alias com texto fora das regras");
            None
        }
    }
}

fn columns_entry(view: &str, value: &Value, ignored: &mut Ignored) -> Option<Vec<String>> {
    let hidden = value.as_array().and_then(|list| {
        list.iter()
            .map(|id| id.as_str().map(str::to_string))
            .collect::<Option<Vec<_>>>()
    });
    match hidden.and_then(|ids| clean_hidden(&ids)) {
        Some(ids) if valid_name(view, MAX_NAME) && !ids.is_empty() => Some(ids),
        _ => {
            ignored.add("tabela com colunas fora das regras");
            None
        }
    }
}

fn shortcut_entry(action: &str, value: &Value, ignored: &mut Ignored) -> Option<String> {
    match value {
        Value::String(combo) if valid_name(action, MAX_ACTION) && valid_combo(combo) => {
            Some(combo.clone())
        }
        _ => {
            ignored.add("atalho fora das regras");
            None
        }
    }
}

/// A mark that holds nothing (no colour, no star) is not an entry: there is nothing to import.
fn connection_entry(key: &str, value: &Value, ignored: &mut Ignored) -> Option<Mark> {
    let known_fields = value.as_object().is_some_and(|entry| {
        entry
            .keys()
            .all(|name| matches!(name.as_str(), "color" | "favorite"))
    });
    match mark_from(key, value) {
        Ok(Some(mark)) if known_fields => Some(mark),
        Ok(None) if known_fields => {
            ignored.add("conexão sem cor nem favorito");
            None
        }
        _ => {
            ignored.add("cor ou favorito fora das regras");
            None
        }
    }
}

// --- what importing would change ---------------------------------------------------------------

/// One thing that changes, as the preview lists it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Line {
    pub label: String,
    pub before: Option<String>,
    pub after: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SectionPlan {
    /// `appearance`, `aliases`, `columns`, `shortcuts` or `connections`.
    pub section: &'static str,
    pub added: u32,
    pub changed: u32,
    pub unchanged: u32,
    /// New entries that do not fit the limit of the section.
    pub skipped: u32,
    pub lines: Vec<Line>,
    /// Changes beyond the lines listed.
    pub more_lines: u32,
}

impl SectionPlan {
    fn new(section: &'static str) -> Self {
        Self {
            section,
            added: 0,
            changed: 0,
            unchanged: 0,
            skipped: 0,
            lines: Vec::new(),
            more_lines: 0,
        }
    }

    fn line(&mut self, label: String, before: Option<String>, after: String) {
        if self.lines.len() < MAX_LINES {
            self.lines.push(Line {
                label,
                before,
                after: Some(after),
            });
        } else {
            self.more_lines += 1;
        }
    }
}

/// The label of an alias: the context's name and where it comes from, without anything that could
/// reorder or hide text on screen.
fn alias_label(key: &str) -> String {
    let parts = serde_json::from_str::<Vec<String>>(key).ok();
    let text = match parts.as_deref() {
        Some([source, name]) => format!("{name} · {source}"),
        _ => key.to_string(),
    };
    text.chars()
        .filter(|c| !unsafe_char(*c))
        .take(MAX_LABEL_CHARS)
        .collect()
}

/// Merges one map section: the entry of the file replaces the one with the same key, nothing the
/// person has is removed, and new entries stop at `limit`.
fn merge<T: Clone + PartialEq>(
    section: &'static str,
    current: &BTreeMap<String, T>,
    incoming: &BTreeMap<String, T>,
    limit: usize,
    label: fn(&str) -> String,
    show: fn(&T) -> String,
) -> (BTreeMap<String, T>, SectionPlan) {
    let mut next = current.clone();
    let mut plan = SectionPlan::new(section);
    for (key, value) in incoming {
        match current.get(key) {
            Some(existing) if existing == value => plan.unchanged += 1,
            Some(existing) => {
                plan.changed += 1;
                plan.line(label(key), Some(show(existing)), show(value));
                next.insert(key.clone(), value.clone());
            }
            None if next.len() >= limit => plan.skipped += 1,
            None => {
                plan.added += 1;
                plan.line(label(key), None, show(value));
                next.insert(key.clone(), value.clone());
            }
        }
    }
    (next, plan)
}

fn same_label(key: &str) -> String {
    key.to_string()
}

/// A mark as the preview words it: the ids of the colour and of the star, which the screen
/// translates (`blue, favorite`).
fn show_mark(mark: &Mark) -> String {
    let mut parts: Vec<&str> = Vec::new();
    if let Some(color) = &mark.color {
        parts.push(color);
    }
    if mark.favorite {
        parts.push("favorite");
    }
    parts.join(", ")
}

/// What importing `workspace` over `current` would give, and the plan to show for it.
pub(crate) fn plan(
    current: &Preferences,
    workspace: &Workspace,
) -> (Preferences, Vec<SectionPlan>) {
    let mut next = current.clone();
    let mut sections = Vec::new();

    if workspace.language.is_some() || workspace.theme.is_some() {
        let mut plan = SectionPlan::new("appearance");
        let mut choose = |label: &str, now: &mut String, wanted: &Option<String>| {
            let Some(wanted) = wanted else {
                return;
            };
            if now == wanted {
                plan.unchanged += 1;
            } else {
                plan.changed += 1;
                plan.line(label.into(), Some(now.clone()), wanted.clone());
                *now = wanted.clone();
            }
        };
        choose("language", &mut next.language, &workspace.language);
        choose("theme", &mut next.theme, &workspace.theme);
        sections.push(plan);
    }
    if let Some(incoming) = &workspace.aliases {
        let (merged, plan) = merge(
            "aliases",
            &current.aliases,
            incoming,
            MAX_ALIASES,
            alias_label,
            String::clone,
        );
        next.aliases = merged;
        sections.push(plan);
    }
    if let Some(incoming) = &workspace.columns {
        let (merged, plan) = merge(
            "columns",
            &current.columns,
            incoming,
            MAX_COLUMN_VIEWS,
            same_label,
            |hidden| hidden.join(", "),
        );
        next.columns = merged;
        sections.push(plan);
    }
    if let Some(incoming) = &workspace.shortcuts {
        let (merged, plan) = merge(
            "shortcuts",
            &current.shortcuts,
            incoming,
            MAX_SHORTCUTS,
            same_label,
            String::clone,
        );
        next.shortcuts = merged;
        sections.push(plan);
    }
    if let Some(incoming) = &workspace.connections {
        let (merged, plan) = merge(
            "connections",
            &current.connections,
            incoming,
            MAX_MARKS,
            alias_label,
            show_mark,
        );
        next.connections = merged;
        sections.push(plan);
    }
    (next, sections)
}

/// What the screen shows before anything is applied.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    pub id: u64,
    pub file_name: String,
    pub name: Option<String>,
    pub file_version: u32,
    pub migrated_from: Option<u32>,
    pub sections: Vec<SectionPlan>,
    pub ignored: u32,
    pub ignored_reasons: Vec<String>,
    /// Entries that would be added or replaced, over every section.
    pub changes: u32,
}

fn changes(sections: &[SectionPlan]) -> u32 {
    sections.iter().map(|s| s.added + s.changed).sum()
}

fn fingerprint(sections: &[SectionPlan]) -> String {
    serde_json::to_string(sections).unwrap_or_default()
}

fn display_name(name: &str) -> String {
    name.chars()
        .filter(|c| !unsafe_char(*c))
        .take(MAX_FILE_NAME_CHARS)
        .collect()
}

struct Pending {
    id: u64,
    workspace: Workspace,
    fingerprint: String,
}

/// The one preview waiting for a decision. Only the app's memory holds it: the file is not read
/// again, and what the screen sends back is its number.
#[derive(Default)]
pub(crate) struct WorkspaceHub {
    pending: Mutex<Option<Pending>>,
    next: AtomicU64,
}

impl WorkspaceHub {
    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Pending>> {
        self.pending.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Checks `bytes` and keeps the preview waiting. Any earlier preview is dropped first, so a
    /// refused file never leaves an older one that could still be applied.
    pub(crate) fn stage(
        &self,
        preferences: &PreferencesStore,
        bytes: &[u8],
        file_name: &str,
    ) -> Result<Preview, String> {
        *self.lock() = None;
        let parsed = parse(bytes).map_err(|refusal| refusal.message())?;
        let (_, sections) = plan(&preferences.current(), &parsed.workspace);
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let preview = Preview {
            id,
            file_name: display_name(file_name),
            name: parsed.workspace.name.clone(),
            file_version: parsed.file_version,
            migrated_from: parsed.migrated_from,
            ignored: parsed.ignored,
            ignored_reasons: parsed.reasons,
            changes: changes(&sections),
            sections: sections.clone(),
        };
        *self.lock() = Some(Pending {
            id,
            workspace: parsed.workspace,
            fingerprint: fingerprint(&sections),
        });
        Ok(preview)
    }

    /// Applies the preview `id` once. It is used up whatever happens: after a refusal the file has
    /// to be opened again.
    pub(crate) fn apply(&self, preferences: &PreferencesStore, id: u64) -> Result<View, String> {
        let pending = {
            let mut slot = self.lock();
            match slot.as_ref() {
                Some(pending) if pending.id == id => slot.take(),
                _ => None,
            }
        };
        let Some(pending) = pending else {
            return Err(
                "Esta pré-visualização não está mais valendo. Abra a importação de novo.".into(),
            );
        };
        preferences.replace_with(|current| {
            let (next, sections) = plan(current, &pending.workspace);
            if fingerprint(&sections) != pending.fingerprint {
                return Err("As preferências mudaram desde a pré-visualização. Abra a importação de novo para conferir.".into());
            }
            if changes(&sections) == 0 {
                return Err("Não há nada a alterar: o workspace já está aplicado.".into());
            }
            Ok(next)
        })
    }

    pub(crate) fn cancel(&self) {
        *self.lock() = None;
    }
}

// --- exporting -----------------------------------------------------------------------------------

/// Which parts of the preferences go into the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Sections {
    pub appearance: bool,
    pub aliases: bool,
    pub columns: bool,
    pub shortcuts: bool,
    pub connections: bool,
}

/// The text of a workspace with the chosen parts of `preferences`. Nothing else can be in it: the
/// document is built field by field, and the result is read back with the same reader an import
/// uses, so a file this writes is always one this accepts.
pub(crate) fn export(
    preferences: &Preferences,
    name: Option<&str>,
    sections: Sections,
) -> Result<String, String> {
    if !(sections.appearance
        || sections.aliases
        || sections.columns
        || sections.shortcuts
        || sections.connections)
    {
        return Err("Escolha ao menos uma parte para exportar.".into());
    }
    let mut document = Map::new();
    document.insert("format".into(), json!(FORMAT));
    document.insert("version".into(), json!(WORKSPACE_VERSION));
    if let Some(name) = name.map(str::trim).filter(|name| !name.is_empty()) {
        if !valid_title(name) {
            return Err(format!(
                "O nome do workspace deve ter até {MAX_TITLE_CHARS} caracteres, sem controle nem direção de texto."
            ));
        }
        document.insert("name".into(), json!(name));
    }
    if sections.appearance {
        document.insert("language".into(), json!(preferences.language));
        document.insert("theme".into(), json!(preferences.theme));
    }
    if sections.aliases {
        document.insert("aliases".into(), json!(preferences.aliases));
    }
    if sections.columns {
        document.insert("columns".into(), json!(preferences.columns));
    }
    if sections.shortcuts {
        document.insert("shortcuts".into(), json!(preferences.shortcuts));
    }
    if sections.connections {
        document.insert("connections".into(), json!(preferences.connections));
    }
    let text = serde_json::to_string_pretty(&Value::Object(document))
        .map_err(|_| "Não foi possível gerar o workspace.".to_string())?;
    if text.len() as u64 > MAX_WORKSPACE {
        return Err(format!(
            "O workspace passaria do limite de {} KiB. Desmarque alguma parte.",
            MAX_WORKSPACE / 1024
        ));
    }
    match parse(text.as_bytes()) {
        Ok(parsed) if parsed.ignored == 0 => Ok(text),
        _ => Err("Alguma preferência não segue as regras do workspace e não foi exportada. Nada foi gravado.".into()),
    }
}

// --- files and commands --------------------------------------------------------------------------

/// Reads at most [`MAX_WORKSPACE`] bytes of a regular file; one byte more and it is refused.
pub(crate) fn read_limited(path: &std::path::Path) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let refuse = |refusal: Refusal| refusal.message();
    let file = std::fs::File::open(path).map_err(|_| refuse(Refusal::Unreadable))?;
    let meta = file.metadata().map_err(|_| refuse(Refusal::Unreadable))?;
    if !meta.is_file() {
        return Err(refuse(Refusal::Unreadable));
    }
    if meta.len() > MAX_WORKSPACE {
        return Err(refuse(Refusal::TooLarge));
    }
    let mut bytes = Vec::new();
    file.take(MAX_WORKSPACE + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| refuse(Refusal::Unreadable))?;
    if bytes.len() as u64 > MAX_WORKSPACE {
        return Err(refuse(Refusal::TooLarge));
    }
    Ok(bytes)
}

/// Saves the workspace only after a save dialog the person confirms. Returns the file name (never
/// the folder), or null if the dialog was cancelled.
#[tauri::command]
pub(crate) async fn workspace_export(
    app: tauri::AppHandle,
    preferences: State<'_, PreferencesStore>,
    name: Option<String>,
    sections: Sections,
) -> Result<Option<String>, String> {
    // Built before the dialog: a refusal shows up without asking where to save.
    let text = export(&preferences.current(), name.as_deref(), sections)?;
    let chosen = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("Workspace do DimKube", &["json"])
            .set_file_name("dimkube-workspace.json")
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
    std::fs::write(&path, text).map_err(|_| "Não foi possível gravar o arquivo.".to_string())?;
    Ok(path
        .file_name()
        .map(|name| display_name(&name.to_string_lossy())))
}

/// Lets the person pick a workspace file, checks it and shows what it would change. **Nothing is
/// applied, run or connected here**; the answer is null if the dialog was cancelled.
#[tauri::command]
pub(crate) async fn workspace_import_preview(
    app: tauri::AppHandle,
    preferences: State<'_, PreferencesStore>,
    hub: State<'_, WorkspaceHub>,
) -> Result<Option<Preview>, String> {
    let chosen = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("Workspace do DimKube", &["json"])
            .blocking_pick_file()
    })
    .await
    .map_err(|_| "Não foi possível abrir o seletor de arquivo.".to_string())?;
    let Some(chosen) = chosen else {
        return Ok(None);
    };
    let path = chosen
        .into_path()
        .map_err(|_| "Selecione um arquivo local.".to_string())?;
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let read = tauri::async_runtime::spawn_blocking(move || read_limited(&path))
        .await
        .map_err(|_| "Não foi possível ler o arquivo.".to_string())?;
    match read {
        Ok(bytes) => hub.stage(&preferences, &bytes, &file_name).map(Some),
        Err(message) => {
            hub.cancel();
            Err(message)
        }
    }
}

#[tauri::command]
pub(crate) fn workspace_import_apply(
    preferences: State<'_, PreferencesStore>,
    hub: State<'_, WorkspaceHub>,
    id: u64,
) -> Result<View, String> {
    hub.apply(&preferences, id)
}

#[tauri::command]
pub(crate) fn workspace_import_cancel(hub: State<'_, WorkspaceHub>) {
    hub.cancel();
}

#[cfg(test)]
#[path = "tests/workspace.rs"]
mod tests;
