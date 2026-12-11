//! Protection of a context against changes. A context can be marked `protected`
//! (writes and commands are refused until it is unlocked for a limited time) or `readonly` (they
//! are always refused). The mark is saved with the preferences; **the unlock never is**: it lives in
//! memory only, so closing the app locks everything again.
//!
//! The backend is the boundary, not the screen: [`Connections::ensure_writable`] is called by every
//! path that sends a write verb to a cluster (apply, create, patch, scale, restart, rollback, Job
//! from a CronJob, delete, batch delete), opens a shell in a container, or opens a local shell
//! bound to one context, and by the port-forward. A server-side dry run counts as a write: it uses
//! a write verb. Reads, logs, watches, metrics, the read-only kubectl console and the review of an
//! edit (which never leaves the computer) are not affected.
//!
//! This is a guard against mistakes made through DimKube. It is **not** access control: it does not
//! replace the cluster's RBAC, and a kubectl or a shell outside the app is not touched by it.
use super::*;
use std::time::Instant;

/// How long an unlock can last, in minutes: a closed list, so no screen asks for "forever".
pub(crate) const UNLOCK_MINUTES: [u64; 4] = [5, 15, 30, 60];
/// How many contexts can carry a mark.
pub(crate) const MAX_PROTECTED: usize = 200;

/// `(source of the kubeconfig, context name)`: the same pair the screen builds the key of a context
/// from, but compared as two strings, never as the text of a key.
pub(crate) type Identity = (String, String);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Mode {
    Protected,
    ReadOnly,
}

impl Mode {
    pub(crate) fn id(self) -> &'static str {
        match self {
            Mode::Protected => "protected",
            Mode::ReadOnly => "readonly",
        }
    }

    pub(crate) fn parse(text: &str) -> Option<Mode> {
        match text {
            "protected" => Some(Mode::Protected),
            "readonly" => Some(Mode::ReadOnly),
            _ => None,
        }
    }
}

/// The modes a preference value can hold; anything else is not a mode.
pub(crate) fn valid_mode(text: &str) -> bool {
    Mode::parse(text).is_some()
}

/// The identity a preference key (`["source","context"]` as JSON text) stands for.
pub(crate) fn identity_of(key: &str) -> Option<Identity> {
    match serde_json::from_str::<Value>(key).ok()? {
        Value::Array(parts) if parts.len() == 2 => {
            let mut parts = parts.into_iter();
            match (parts.next()?, parts.next()?) {
                (Value::String(source), Value::String(name)) => Some((source, name)),
                _ => None,
            }
        }
        _ => None,
    }
}

#[derive(Default)]
struct Marks {
    modes: HashMap<Identity, Mode>,
    unlocked: HashMap<Identity, Instant>,
}

/// What is known about one context.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Status {
    pub mode: Option<Mode>,
    /// Whole seconds left of an unlock (rounded up, so a live unlock never reads as `0`).
    pub unlocked_seconds: Option<u64>,
}

#[derive(Clone, Default)]
pub struct Protection(Arc<Mutex<Marks>>);

pub(crate) fn blocked_read_only(name: &str) -> String {
    format!("O contexto {name} está em modo somente leitura. Nada foi enviado ao cluster.")
}

pub(crate) fn blocked_protected(name: &str) -> String {
    format!(
        "O contexto {name} está protegido. Desbloqueie-o por um prazo para alterar o cluster ou abrir terminais nele. Nada foi enviado ao cluster."
    )
}

pub(crate) const NOT_PROTECTED: &str = "Só um contexto protegido pode ser desbloqueado.";
pub(crate) const BAD_MINUTES: &str = "Prazo de desbloqueio inválido.";

impl Protection {
    fn lock_state(&self) -> std::sync::MutexGuard<'_, Marks> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Replaces every mark at once (what the preferences hold). An unlock survives only for a context
    /// that is still `protected`: changing a mark to anything else, then back, starts locked.
    pub(crate) fn replace_modes(&self, modes: HashMap<Identity, Mode>) {
        let mut state = self.lock_state();
        state
            .unlocked
            .retain(|identity, _| modes.get(identity) == Some(&Mode::Protected));
        state.modes = modes;
    }

    pub(crate) fn status(&self, identity: &Identity, now: Instant) -> Status {
        let mut state = self.lock_state();
        let mode = state.modes.get(identity).copied();
        let mut left = None;
        if mode == Some(Mode::Protected) {
            match state.unlocked.get(identity).copied() {
                Some(deadline) if deadline > now => {
                    let remaining = deadline - now;
                    left = Some(remaining.as_secs() + u64::from(remaining.subsec_nanos() > 0));
                }
                Some(_) => {
                    state.unlocked.remove(identity);
                }
                None => {}
            }
        }
        Status {
            mode,
            unlocked_seconds: left,
        }
    }

    /// `Ok` when a change may be sent to `identity` now.
    pub(crate) fn check(&self, identity: &Identity, now: Instant) -> Result<(), String> {
        let status = self.status(identity, now);
        match status.mode {
            None => Ok(()),
            Some(Mode::ReadOnly) => Err(blocked_read_only(&identity.1)),
            Some(Mode::Protected) if status.unlocked_seconds.is_some() => Ok(()),
            Some(Mode::Protected) => Err(blocked_protected(&identity.1)),
        }
    }

    /// Unlocks a protected context for `minutes` (one of [`UNLOCK_MINUTES`]). A new unlock replaces
    /// the previous deadline; it never adds to it.
    pub(crate) fn unlock(
        &self,
        identity: &Identity,
        minutes: u64,
        now: Instant,
    ) -> Result<Status, String> {
        if !UNLOCK_MINUTES.contains(&minutes) {
            return Err(BAD_MINUTES.into());
        }
        {
            let mut state = self.lock_state();
            if state.modes.get(identity) != Some(&Mode::Protected) {
                return Err(NOT_PROTECTED.into());
            }
            state
                .unlocked
                .insert(identity.clone(), now + Duration::from_secs(minutes * 60));
        }
        Ok(self.status(identity, now))
    }

    /// Locks the context again before the deadline (a no-op when it was not unlocked).
    pub(crate) fn lock(&self, identity: &Identity, now: Instant) -> Status {
        self.lock_state().unlocked.remove(identity);
        self.status(identity, now)
    }
}

impl Connections {
    /// `Ok` when a change (a write verb, a shell, a port-forward) may be sent to the connection now.
    pub(crate) fn ensure_writable(&self, id: &str) -> Result<(), String> {
        let identity = self
            .identity(id)
            .ok_or_else(|| "Conexão não encontrada. Recarregue as conexões.".to_string())?;
        self.protection().check(&identity, Instant::now())
    }
}

/// The protection of one connection, as the screen reads it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnectionProtection {
    pub connection_id: String,
    /// `normal`, `protected` or `readonly`.
    pub mode: &'static str,
    pub unlocked_seconds: Option<u64>,
}

fn describe(connection_id: &str, status: Status) -> ConnectionProtection {
    ConnectionProtection {
        connection_id: connection_id.to_string(),
        mode: status.mode.map_or("normal", Mode::id),
        unlocked_seconds: status.unlocked_seconds,
    }
}

/// Every connection that carries a mark, with the time left of its unlock.
pub(crate) fn statuses(connections: &Connections, now: Instant) -> Vec<ConnectionProtection> {
    connections
        .identities()
        .into_iter()
        .filter_map(|(id, identity)| {
            let status = connections.protection().status(&identity, now);
            status.mode.map(|_| describe(&id, status))
        })
        .collect()
}

fn identity_for(connections: &Connections, id: &str) -> Result<Identity, String> {
    connections
        .identity(id)
        .ok_or_else(|| "Conexão não encontrada. Recarregue as conexões.".to_string())
}

pub(crate) fn unlock_connection(
    connections: &Connections,
    id: &str,
    minutes: u64,
    now: Instant,
) -> Result<ConnectionProtection, String> {
    let identity = identity_for(connections, id)?;
    let status = connections.protection().unlock(&identity, minutes, now)?;
    Ok(describe(id, status))
}

pub(crate) fn lock_connection(
    connections: &Connections,
    id: &str,
    now: Instant,
) -> Result<ConnectionProtection, String> {
    let identity = identity_for(connections, id)?;
    Ok(describe(id, connections.protection().lock(&identity, now)))
}

#[tauri::command]
pub(crate) fn protection_status(cache: State<'_, ClientCache>) -> Vec<ConnectionProtection> {
    statuses(&cache.connections, Instant::now())
}

#[tauri::command]
pub(crate) fn protection_unlock(
    cache: State<'_, ClientCache>,
    connection_id: String,
    minutes: u64,
) -> Result<ConnectionProtection, String> {
    unlock_connection(&cache.connections, &connection_id, minutes, Instant::now())
}

#[tauri::command]
pub(crate) fn protection_lock(
    cache: State<'_, ClientCache>,
    connection_id: String,
) -> Result<ConnectionProtection, String> {
    lock_connection(&cache.connections, &connection_id, Instant::now())
}

#[cfg(test)]
#[path = "tests/protection.rs"]
mod tests;
