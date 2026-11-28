//! What the kubectl console may remember on this computer: an optional history of commands and
//! the user's favourites. **Never output**: a history entry holds the context name, the namespace
//! and the words typed, nothing the command printed. Recording is off until the user turns it on,
//! can be skipped per command, expires after 30 days, keeps at most 100 entries and can be deleted
//! one by one or all at once. Commands may contain secrets and the store makes no attempt to mask
//! arbitrary text: not recording is the protection.
//!
//! Favourites are lists of words in which `${name}` is a parameter. Filling a parameter is plain
//! text replacement inside one word, so a value can never become two words, a pipe or a shell
//! construct; the backend validates the final words again when they run.
use super::*;
use crate::kubectl;
use serde::Deserialize;
use std::path::PathBuf;

pub(crate) const MAX_HISTORY: usize = 100;
pub(crate) const MAX_FAVORITES: usize = 50;
pub(crate) const RETENTION: Duration = Duration::from_secs(30 * 24 * 3600);
const MAX_NAME: usize = 60;
const MAX_FILE: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryEntry {
    pub id: String,
    /// Seconds since the Unix epoch.
    pub at: u64,
    pub context: String,
    pub namespace: String,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Favorite {
    pub id: String,
    pub name: String,
    /// Words, some of which may hold `${parameter}`.
    pub args: Vec<String>,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Data {
    history_enabled: bool,
    history: Vec<HistoryEntry>,
    favorites: Vec<Favorite>,
    next: u64,
}

/// What the console shows.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoreView {
    pub history_enabled: bool,
    pub history: Vec<HistoryEntry>,
    pub favorites: Vec<Favorite>,
    /// A fixed text when the saved file could not be read or written.
    pub warning: Option<String>,
}

/// `${name}` parameters of the words, in order of first appearance.
pub(crate) fn parameters(args: &[String]) -> Result<Vec<String>, String> {
    let mut found: Vec<String> = Vec::new();
    for word in args {
        let mut rest = word.as_str();
        while let Some(start) = rest.find("${") {
            let after = &rest[start + 2..];
            let end = after.find('}').ok_or_else(bad_parameter)?;
            let name = &after[..end];
            let mut chars = name.chars();
            let valid = chars.next().is_some_and(|c| c.is_ascii_lowercase())
                && name.len() <= 32
                && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_');
            if !valid {
                return Err(bad_parameter());
            }
            if !found.iter().any(|known| known == name) {
                found.push(name.to_string());
            }
            rest = &after[end + 1..];
        }
    }
    Ok(found)
}

fn bad_parameter() -> String {
    "Parâmetro inválido: use ${nome} com letras minúsculas, números e _ (até 32), começando por letra."
        .to_string()
}

/// The words with every parameter replaced by `value` (checking a favourite, not running it).
fn filled(args: &[String], value: &str) -> Vec<String> {
    let names = parameters(args).unwrap_or_default();
    args.iter()
        .map(|word| {
            names.iter().fold(word.clone(), |word, name| {
                word.replace(&format!("${{{name}}}"), value)
            })
        })
        .collect()
}

fn check_favorite(name: &str, args: &[String]) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_NAME
        || trimmed.chars().any(char::is_control)
    {
        return Err(format!(
            "O nome do favorito deve ter de 1 a {MAX_NAME} caracteres, sem controle."
        ));
    }
    let names = parameters(args)?;
    if names.len() > 8 {
        return Err("Um favorito aceita no máximo 8 parâmetros.".into());
    }
    // A command the console would refuse is not worth saving, whatever the parameters become.
    kubectl::validate_args(&filled(args, "x"))
}

pub(crate) struct KubectlStore {
    path: Option<PathBuf>,
    data: Mutex<Data>,
    warning: Mutex<Option<String>>,
}

pub(crate) fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

impl Default for KubectlStore {
    /// Nothing is persisted (tests, and the moment before the data directory is known).
    fn default() -> Self {
        Self {
            path: None,
            data: Mutex::default(),
            warning: Mutex::default(),
        }
    }
}

impl KubectlStore {
    /// Opens the store at `path`. A missing file is an empty store; a file that cannot be read or
    /// understood is ignored with a fixed warning, and replaced only when something is saved.
    pub(crate) fn open(path: PathBuf, now: u64) -> Self {
        let mut warning = None;
        let data = match std::fs::metadata(&path) {
            Err(_) => Data::default(),
            Ok(meta) if meta.len() > MAX_FILE => {
                warning = Some(unreadable());
                Data::default()
            }
            Ok(_) => match std::fs::read(&path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Data>(&bytes).ok())
            {
                Some(data) => sanitize(data, now),
                None => {
                    warning = Some(unreadable());
                    Data::default()
                }
            },
        };
        Self {
            path: Some(path),
            data: Mutex::new(data),
            warning: Mutex::new(warning),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Data> {
        self.data.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn view_of(&self, data: &Data) -> StoreView {
        StoreView {
            history_enabled: data.history_enabled,
            history: data.history.iter().rev().cloned().collect(),
            favorites: data.favorites.clone(),
            warning: self
                .warning
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone(),
        }
    }

    /// Changes the data and saves it; when saving fails the change stays in memory and the view
    /// carries a warning.
    fn change<T>(
        &self,
        now: u64,
        edit: impl FnOnce(&mut Data) -> Result<T, String>,
    ) -> Result<(T, StoreView), String> {
        let mut data = self.lock();
        expire(&mut data, now);
        let outcome = edit(&mut data)?;
        let saved = self.persist(&data);
        *self.warning.lock().unwrap_or_else(PoisonError::into_inner) = saved.err().map(|()| {
            "Não foi possível salvar o histórico e os favoritos neste computador.".to_string()
        });
        Ok((outcome, self.view_of(&data)))
    }

    pub(crate) fn view(&self, now: u64) -> StoreView {
        let mut data = self.lock();
        expire(&mut data, now);
        self.view_of(&data)
    }

    pub(crate) fn set_history(&self, enabled: bool, now: u64) -> Result<StoreView, String> {
        self.change(now, |data| {
            data.history_enabled = enabled;
            Ok(())
        })
        .map(|(_, view)| view)
    }

    /// Records a command when recording is on. Returns whether it was recorded.
    pub(crate) fn record(&self, context: &str, namespace: &str, args: &[String], now: u64) -> bool {
        if !self.lock().history_enabled {
            // Off by default: nothing is read, kept or written.
            return false;
        }
        let result = self.change(now, |data| {
            let same = data.history.last().is_some_and(|last| {
                last.context == context && last.namespace == namespace && last.args == args
            });
            if same {
                // The same command again only refreshes its time.
                if let Some(last) = data.history.last_mut() {
                    last.at = now;
                }
                return Ok(true);
            }
            data.next += 1;
            data.history.push(HistoryEntry {
                id: format!("h{}", data.next),
                at: now,
                context: context.to_string(),
                namespace: namespace.to_string(),
                args: args.to_vec(),
            });
            let excess = data.history.len().saturating_sub(MAX_HISTORY);
            data.history.drain(..excess);
            Ok(true)
        });
        result.is_ok_and(|(recorded, _)| recorded)
    }

    pub(crate) fn delete_history(&self, id: &str, now: u64) -> Result<StoreView, String> {
        self.change(now, |data| {
            data.history.retain(|entry| entry.id != id);
            Ok(())
        })
        .map(|(_, view)| view)
    }

    pub(crate) fn clear_history(&self, now: u64) -> Result<StoreView, String> {
        self.change(now, |data| {
            data.history.clear();
            Ok(())
        })
        .map(|(_, view)| view)
    }

    pub(crate) fn save_favorite(
        &self,
        name: &str,
        args: &[String],
        now: u64,
    ) -> Result<StoreView, String> {
        check_favorite(name, args)?;
        let name = name.trim().to_string();
        self.change(now, |data| {
            if data
                .favorites
                .iter()
                .any(|favorite| favorite.name.to_lowercase() == name.to_lowercase())
            {
                return Err("Já existe um favorito com esse nome.".to_string());
            }
            if data.favorites.len() >= MAX_FAVORITES {
                return Err(format!(
                    "O limite de {MAX_FAVORITES} favoritos foi atingido."
                ));
            }
            data.next += 1;
            data.favorites.push(Favorite {
                id: format!("f{}", data.next),
                name,
                args: args.to_vec(),
            });
            Ok(())
        })
        .map(|(_, view)| view)
    }

    pub(crate) fn delete_favorite(&self, id: &str, now: u64) -> Result<StoreView, String> {
        self.change(now, |data| {
            data.favorites.retain(|favorite| favorite.id != id);
            Ok(())
        })
        .map(|(_, view)| view)
    }

    /// Writes the file whole through a temporary file next to it (Unix: readable by the user only).
    fn persist(&self, data: &Data) -> Result<(), ()> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let bytes = serde_json::to_vec_pretty(data).map_err(|_| ())?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|_| ())?;
        }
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
        })
    }
}

fn unreadable() -> String {
    "O arquivo salvo do console estava ilegível e foi ignorado.".to_string()
}

/// Drops what is expired and what the console would refuse today (a file can be edited by hand).
fn expire(data: &mut Data, now: u64) {
    let oldest = now.saturating_sub(RETENTION.as_secs());
    data.history.retain(|entry| entry.at >= oldest);
}

fn sanitize(mut data: Data, now: u64) -> Data {
    data.history.retain(|entry| {
        !entry.id.is_empty()
            && entry.context.len() <= 1000
            && !entry.context.chars().any(char::is_control)
            && kubectl::validate_namespace(&entry.namespace).is_ok()
            && kubectl::validate_args(&entry.args).is_ok()
    });
    let excess = data.history.len().saturating_sub(MAX_HISTORY);
    data.history.drain(..excess);
    data.favorites.retain(|favorite| {
        !favorite.id.is_empty() && check_favorite(&favorite.name, &favorite.args).is_ok()
    });
    data.favorites.truncate(MAX_FAVORITES);
    expire(&mut data, now);
    data
}

// --- commands ----------------------------------------------------------------------------------

#[tauri::command]
pub(crate) fn kubectl_store(store: State<'_, KubectlStore>) -> StoreView {
    store.view(now_secs())
}

#[tauri::command]
pub(crate) fn kubectl_history_enable(
    store: State<'_, KubectlStore>,
    enabled: bool,
) -> Result<StoreView, String> {
    store.set_history(enabled, now_secs())
}

#[tauri::command]
pub(crate) fn kubectl_history_delete(
    store: State<'_, KubectlStore>,
    id: String,
) -> Result<StoreView, String> {
    store.delete_history(&id, now_secs())
}

#[tauri::command]
pub(crate) fn kubectl_history_clear(store: State<'_, KubectlStore>) -> Result<StoreView, String> {
    store.clear_history(now_secs())
}

#[tauri::command]
pub(crate) fn kubectl_favorite_save(
    store: State<'_, KubectlStore>,
    name: String,
    args: Vec<String>,
) -> Result<StoreView, String> {
    store.save_favorite(&name, &args, now_secs())
}

#[tauri::command]
pub(crate) fn kubectl_favorite_delete(
    store: State<'_, KubectlStore>,
    id: String,
) -> Result<StoreView, String> {
    store.delete_favorite(&id, now_secs())
}

#[cfg(test)]
#[path = "tests/kubectl_store.rs"]
mod tests;
