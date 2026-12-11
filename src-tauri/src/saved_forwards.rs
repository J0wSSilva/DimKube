//! Saved port-forwards: the **reference** to a forward the user makes again and
//! again, never the forward itself. What is kept is the context (the same `["source","context"]`
//! text the aliases and the protection use), the namespace, the kind (`pod` or `service`), the
//! name, the port, the loopback address and the local port to ask for, and whether a Service is
//! followed. Never a kubeconfig, a token, a Secret, the content of a Pod or the UID of a Pod: the
//! UID is read from the cluster every time one is started, and shown to the user to confirm.
//!
//! Nothing here opens a tunnel and nothing starts by itself: a saved forward only becomes a session
//! through `port_forward_saved_start`, which asks the same guard as a forward opened by hand.
//! Everything read from the preferences file passes [`from_value`], so a file edited by hand can
//! add a reference but never a bind outside loopback, a wrong shape or an unbounded list.
use super::*;
use crate::port_forward::Loopback;
use crate::preferences::{MAX_ALIAS_CHARS, unsafe_char, valid_alias_key};
use serde::Deserialize;

/// How many forwards can be saved.
pub(crate) const MAX_SAVED: usize = 50;
const MAX_ID_DIGITS: usize = 9;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum SavedKind {
    Pod,
    Service,
}

impl SavedKind {
    fn parse(text: &str) -> Option<Self> {
        match text {
            "pod" => Some(Self::Pod),
            "service" => Some(Self::Service),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedForward {
    /// `sf-<number>`, made by the backend; unique in the list.
    pub id: String,
    /// The name the user gave it, shown in the list.
    pub label: String,
    /// `["source","context"]` as JSON text: the identity of the context, not a connection id.
    pub context: String,
    pub namespace: String,
    pub kind: SavedKind,
    pub name: String,
    /// The container port of a Pod, or the port a Service declares.
    pub remote_port: u16,
    /// `0` lets the system choose a free port.
    pub local_port: u16,
    pub address: Loopback,
    /// Only a Service can be followed: it moves to another ready Pod when its Pod is gone.
    pub follow: bool,
}

/// What the screen sends to save a forward. The id is made by the backend.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct NewSaved {
    pub label: String,
    pub context: String,
    pub namespace: String,
    pub kind: SavedKind,
    pub name: String,
    pub remote_port: u16,
    pub local_port: u16,
    pub address: Loopback,
    pub follow: bool,
}

pub(crate) fn valid_label(label: &str) -> bool {
    !label.trim().is_empty()
        && label.chars().count() <= MAX_ALIAS_CHARS
        && !label.chars().any(unsafe_char)
}

/// Whether the names say a namespace and a Pod or a Service the API could hold.
fn valid_target(namespace: &str, kind: SavedKind, name: &str) -> bool {
    custom_resources::dns_label(namespace, 63)
        && match kind {
            SavedKind::Pod => custom_resources::dns_subdomain(name),
            SavedKind::Service => custom_resources::dns_label(name, 63),
        }
}

fn valid_shape(
    label: &str,
    context: &str,
    target: (&str, SavedKind, &str),
    remote_port: u16,
    follow: bool,
) -> Result<(), String> {
    if !valid_label(label) {
        return Err(format!(
            "O nome do port-forward salvo deve ter de 1 a {MAX_ALIAS_CHARS} caracteres, sem caracteres de controle nem de direção de texto."
        ));
    }
    if !valid_alias_key(context) {
        return Err("Identificação de contexto inválida para o port-forward salvo.".into());
    }
    if !valid_target(target.0, target.1, target.2) {
        return Err("Namespace ou nome inválido para o port-forward salvo.".into());
    }
    if remote_port == 0 {
        return Err("A porta remota deve estar entre 1 e 65535.".into());
    }
    if follow && target.1 != SavedKind::Service {
        return Err("Só um Service pode ser seguido: um Pod é sempre o mesmo Pod.".into());
    }
    Ok(())
}

impl NewSaved {
    pub(crate) fn check(&self) -> Result<(), String> {
        valid_shape(
            &self.label,
            &self.context,
            (&self.namespace, self.kind, &self.name),
            self.remote_port,
            self.follow,
        )
    }
}

impl SavedForward {
    /// Whether two entries are the same forward: label and follow do not make another one.
    pub(crate) fn same_target(&self, other: &SavedForward) -> bool {
        self.context == other.context
            && self.namespace == other.namespace
            && self.kind == other.kind
            && self.name == other.name
            && self.remote_port == other.remote_port
            && self.local_port == other.local_port
            && self.address == other.address
    }

    pub(crate) fn from_new(id: String, new: NewSaved) -> Self {
        Self {
            id,
            label: new.label.trim().to_string(),
            context: new.context,
            namespace: new.namespace,
            kind: new.kind,
            name: new.name,
            remote_port: new.remote_port,
            local_port: new.local_port,
            address: new.address,
            follow: new.follow,
        }
    }
}

/// The next id: one more than the largest number in the list.
pub(crate) fn next_id(saved: &[SavedForward]) -> String {
    let largest = saved
        .iter()
        .filter_map(|item| item.id.strip_prefix("sf-")?.parse::<u64>().ok())
        .max()
        .unwrap_or(0);
    format!("sf-{}", largest + 1)
}

fn valid_id(id: &str) -> bool {
    id.strip_prefix("sf-").is_some_and(|digits| {
        !digits.is_empty()
            && digits.len() <= MAX_ID_DIGITS
            && digits.bytes().all(|byte| byte.is_ascii_digit())
    })
}

fn port_of(value: Option<&Value>, allow_zero: bool) -> Option<u16> {
    let port = u16::try_from(value?.as_u64()?).ok()?;
    (allow_zero || port > 0).then_some(port)
}

/// One entry of the file, or `None` when it breaks a rule (wrong shape, an address that is not one
/// of the two loopback ones, a name the API could not hold, a Pod that is "followed").
pub(crate) fn from_value(value: &Value) -> Option<SavedForward> {
    let entry = value.as_object()?;
    let text = |key: &str| entry.get(key)?.as_str().map(str::to_string);
    let id = text("id").filter(|id| valid_id(id))?;
    let kind = SavedKind::parse(&text("kind")?)?;
    let address = match entry.get("address")?.as_str()? {
        "127.0.0.1" => Loopback::V4,
        "::1" => Loopback::V6,
        _ => return None,
    };
    let saved = SavedForward {
        id,
        label: text("label")?,
        context: text("context")?,
        namespace: text("namespace")?,
        kind,
        name: text("name")?,
        remote_port: port_of(entry.get("remotePort"), false)?,
        local_port: port_of(entry.get("localPort"), true)?,
        address,
        follow: entry.get("follow")?.as_bool()?,
    };
    valid_shape(
        &saved.label,
        &saved.context,
        (&saved.namespace, saved.kind, &saved.name),
        saved.remote_port,
        saved.follow,
    )
    .ok()?;
    Some(saved)
}
