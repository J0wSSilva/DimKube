//! Review of an edited YAML against the object that was loaded. Pure: nothing here talks to the
//! cluster, and nothing leaves this function except the review itself. A Secret's values are never
//! echoed in an issue or in a change.
use super::*;
use resource_detail::Identity;
use resources::ResourceRef;
use serde_saphyr::{DuplicateKeyPolicy, MergeKeyPolicy};

/// Larger objects are not edited here; they stay readable in the detail.
pub(crate) const MAX_YAML_BYTES: usize = 1024 * 1024;
pub(crate) const MAX_CHANGES: usize = 500;
pub(crate) const MAX_ISSUES: usize = 50;
pub(crate) const VALUE_LIMIT: usize = 200;
const TOO_LARGE: &str = "O objeto é grande demais para editar aqui (limite de 1 MiB).";
const ORIGINAL_UNREADABLE: &str = "O YAML carregado não pôde ser lido. Abra o recurso novamente.";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Issue {
    /// `error` blocks applying; `warning` is shown and does not.
    pub(crate) severity: &'static str,
    pub(crate) code: &'static str,
    pub(crate) message: String,
    pub(crate) line: Option<u64>,
    pub(crate) column: Option<u64>,
    pub(crate) path: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Change {
    pub(crate) path: String,
    /// `added`, `removed` or `changed`.
    pub(crate) op: &'static str,
    pub(crate) before: Option<String>,
    pub(crate) after: Option<String>,
    /// The values are not shown (a Secret's data and annotations).
    pub(crate) masked: bool,
    /// The cluster decides these fields (status, managed fields): editing them has no effect.
    pub(crate) ignored: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EditReview {
    /// No error: the text is a document that could be sent.
    pub(crate) valid: bool,
    /// At least one change that would be sent (ignored fields do not count).
    pub(crate) changed: bool,
    pub(crate) issues: Vec<Issue>,
    pub(crate) changes: Vec<Change>,
    pub(crate) changes_truncated: bool,
    /// The object is a Secret: values stay hidden.
    pub(crate) sensitive: bool,
}

pub(crate) fn issue(
    severity: &'static str,
    code: &'static str,
    message: impl Into<String>,
    path: Option<String>,
) -> Issue {
    Issue {
        severity,
        code,
        message: message.into(),
        line: None,
        column: None,
        path,
    }
}

pub(crate) fn failure(
    code: &'static str,
    message: impl Into<String>,
    path: Option<String>,
) -> Issue {
    issue("error", code, message, path)
}

pub(crate) fn position(text: &str, offset: usize) -> (u64, u64) {
    let before = &text[..offset];
    let line = before.matches('\n').count() as u64 + 1;
    let column = before
        .rsplit('\n')
        .next()
        .map_or(0, |last| last.chars().count()) as u64
        + 1;
    (line, column)
}

/// What the text may contain before it is parsed: no control characters but tab and line breaks,
/// and nothing that reorders or hides text.
pub(crate) fn check_text(text: &str) -> Result<(), Issue> {
    if text.trim().is_empty() {
        return Err(failure("empty", "O YAML está vazio.", None));
    }
    if text.len() > MAX_YAML_BYTES {
        return Err(failure("too-large", TOO_LARGE, None));
    }
    let bad = text
        .char_indices()
        .find(|&(_, c)| (c.is_control() && !matches!(c, '\t' | '\n' | '\r')) || c == '\u{FEFF}');
    if let Some((offset, _)) = bad {
        let (line, column) = position(text, offset);
        return Err(Issue {
            line: Some(line),
            column: Some(column),
            ..failure(
                "control-character",
                "O YAML contém um caractere de controle não permitido.",
                None,
            )
        });
    }
    if let Some((offset, _)) = text.char_indices().find(|&(_, c)| {
        let mut one = [0; 4];
        kubectl::has_spoofing(c.encode_utf8(&mut one))
    }) {
        let (line, column) = position(text, offset);
        return Err(Issue {
            line: Some(line),
            column: Some(column),
            ..failure(
                "spoofing-character",
                "O YAML contém um caractere que reordena ou esconde texto.",
                None,
            )
        });
    }
    Ok(())
}

fn options() -> serde_saphyr::Options {
    let mut budget = serde_saphyr::Budget::default();
    #[allow(deprecated)]
    {
        budget.max_events = 300_000;
        budget.max_aliases = 100;
        budget.max_anchors = 100;
        budget.max_depth = 48;
        budget.max_documents = 4;
        budget.max_nodes = 100_000;
        budget.max_total_scalar_bytes = MAX_YAML_BYTES;
    }
    let mut options = serde_saphyr::Options::default();
    #[allow(deprecated)]
    {
        options.budget = Some(budget);
        options.duplicate_keys = DuplicateKeyPolicy::Error;
        options.merge_keys = MergeKeyPolicy::Error;
        // `yes`, `no`, `on` and `off` stay text, as in YAML 1.2: what is parsed is what is sent.
        options.strict_booleans = true;
        // The text of a Secret must never come back in an error.
        options.with_snippet = false;
    }
    options
}

/// A single mapping document. The parser's own text is shown only for objects that are not
/// Secrets, and only its first line.
pub(crate) fn parse(text: &str, sensitive: bool) -> Result<Value, Issue> {
    check_text(text)?;
    // `from_str` would read the first document and ignore the rest: every document is read, so
    // that nothing after a `---` is dropped without a word.
    match serde_saphyr::from_multiple_with_options::<Value>(text, options()) {
        Ok(mut documents) if documents.len() > 1 => {
            documents.clear();
            Err(failure(
                "multiple-documents",
                "Há mais de um documento YAML; envie um objeto por vez.",
                None,
            ))
        }
        Ok(mut documents) => match documents.pop() {
            Some(value @ Value::Object(_)) => Ok(value),
            _ => Err(failure(
                "not-object",
                "O documento precisa ser um objeto Kubernetes (um mapa de campos).",
                None,
            )),
        },
        Err(error) => {
            let (line, column) = error
                .location()
                .map_or((None, None), |at| (Some(at.line()), Some(at.column())));
            let message = if sensitive {
                "YAML inválido.".to_string()
            } else {
                let detail = error.to_string();
                let first = detail.lines().next().unwrap_or("").trim();
                let first: String = first.chars().take(160).collect();
                format!("YAML inválido: {first}")
            };
            Err(Issue {
                line,
                column,
                ..failure("syntax", message, None)
            })
        }
    }
}

pub(crate) fn key_segment(key: &str) -> String {
    let plain = key
        .chars()
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if plain {
        format!(".{key}")
    } else {
        format!("[{}]", Value::String(key.to_string()))
    }
}

/// The `name` of every element, when the array is made of named objects with distinct names: such
/// arrays are compared by name, so inserting a container does not rewrite all the others.
fn names(items: &[Value]) -> Option<Vec<&str>> {
    let names: Option<Vec<&str>> = items
        .iter()
        .map(|item| item.get("name")?.as_str())
        .collect();
    let names = names?;
    let mut seen = std::collections::HashSet::new();
    (!names.is_empty() && names.iter().all(|name| seen.insert(*name))).then_some(names)
}

pub(crate) fn flatten(value: &Value, path: &str, out: &mut Vec<(String, Value)>) {
    match value {
        Value::Object(map) if !map.is_empty() => {
            for (key, child) in map {
                flatten(child, &format!("{path}{}", key_segment(key)), out);
            }
        }
        Value::Array(items) if !items.is_empty() => match names(items) {
            Some(names) => {
                for (name, child) in names.iter().zip(items) {
                    flatten(child, &format!("{path}[name={name}]"), out);
                }
            }
            None => {
                for (index, child) in items.iter().enumerate() {
                    flatten(child, &format!("{path}[{index}]"), out);
                }
            }
        },
        leaf => out.push((path.trim_start_matches('.').to_string(), leaf.clone())),
    }
}

pub(crate) fn render(value: &Value) -> String {
    let text = match value {
        Value::Object(_) => "{}".to_string(),
        Value::Array(_) => "[]".to_string(),
        other => other.to_string(),
    };
    if text.chars().count() > VALUE_LIMIT {
        let cut: String = text.chars().take(VALUE_LIMIT).collect();
        format!("{cut}…")
    } else {
        text
    }
}

/// Fields the cluster fills in or owns: sending them changes nothing.
pub(crate) fn server_managed(path: &str) -> bool {
    const ROOTS: [&str; 6] = [
        "metadata.managedFields",
        "metadata.creationTimestamp",
        "metadata.generation",
        "metadata.selfLink",
        "metadata.deletionTimestamp",
        "metadata.deletionGracePeriodSeconds",
    ];
    path == "status"
        || path.starts_with("status.")
        || path.starts_with("status[")
        || ROOTS.iter().any(|root| {
            path == *root
                || path.starts_with(&format!("{root}."))
                || path.starts_with(&format!("{root}["))
        })
}

/// The values of a Secret that never appear: its data, and annotations that may copy it
/// (`last-applied-configuration`).
pub(crate) fn masked(path: &str) -> bool {
    ["data", "stringData", "binaryData", "metadata.annotations"]
        .iter()
        .any(|root| {
            path == *root
                || path.starts_with(&format!("{root}."))
                || path.starts_with(&format!("{root}["))
        })
}

fn diff(original: &Value, edited: &Value, sensitive: bool) -> (Vec<Change>, bool, bool) {
    let (mut before, mut after) = (vec![], vec![]);
    flatten(original, "", &mut before);
    flatten(edited, "", &mut after);
    let old: std::collections::HashMap<&str, &Value> =
        before.iter().map(|(p, v)| (p.as_str(), v)).collect();
    let new: std::collections::HashMap<&str, &Value> =
        after.iter().map(|(p, v)| (p.as_str(), v)).collect();
    let mut changes = vec![];
    for (path, value) in &before {
        match new.get(path.as_str()) {
            None => changes.push((path.clone(), "removed", Some(value), None)),
            Some(next) if *next != value => {
                changes.push((path.clone(), "changed", Some(value), Some(*next)))
            }
            _ => {}
        }
    }
    for (path, value) in &after {
        if !old.contains_key(path.as_str()) {
            changes.push((path.clone(), "added", None, Some(value)));
        }
    }
    changes.sort_by(|a, b| a.0.cmp(&b.0));
    let changed = changes.iter().any(|(path, ..)| !server_managed(path));
    let truncated = changes.len() > MAX_CHANGES;
    let rows = changes
        .into_iter()
        .take(MAX_CHANGES)
        .map(|(path, op, before, after)| {
            let hide = sensitive && masked(&path);
            Change {
                op,
                before: before.filter(|_| !hide).map(render),
                after: after.filter(|_| !hide).map(render),
                masked: hide,
                ignored: server_managed(&path),
                path,
            }
        })
        .collect();
    (rows, truncated, changed)
}

fn field<'a>(value: &'a Value, pointer: &str) -> Option<&'a Value> {
    value.pointer(pointer)
}

/// The identity and the precondition of the edited text must be the loaded ones.
fn check_identity(original: &Value, edited: &Value, issues: &mut Vec<Issue>) {
    for (pointer, label) in [
        ("/apiVersion", "apiVersion"),
        ("/kind", "kind"),
        ("/metadata/name", "metadata.name"),
        ("/metadata/namespace", "metadata.namespace"),
        ("/metadata/uid", "metadata.uid"),
        ("/metadata/resourceVersion", "metadata.resourceVersion"),
    ] {
        if field(original, pointer) != field(edited, pointer) {
            let message = match pointer {
                "/metadata/resourceVersion" => {
                    "metadata.resourceVersion identifica a versão carregada e não pode ser alterado."
                        .to_string()
                }
                _ => format!("{label} identifica o recurso aberto e não pode ser alterado."),
            };
            issues.push(failure("identity", message, Some(label.to_string())));
        }
    }
}

fn string_map(edited: &Value, pointer: &str, label: &str, issues: &mut Vec<Issue>) {
    match field(edited, pointer) {
        None | Some(Value::Null) => {}
        Some(Value::Object(map)) => {
            for (key, value) in map {
                if !value.is_string() {
                    issues.push(failure(
                        "not-string",
                        format!("Os valores de {label} precisam ser texto."),
                        Some(format!("{label}{}", key_segment(key))),
                    ));
                }
            }
        }
        Some(_) => issues.push(failure(
            "not-map",
            format!("{label} precisa ser um mapa de texto."),
            Some(label.to_string()),
        )),
    }
}

/// Standard base64 with padding, as the API stores `data`.
pub(crate) fn is_base64(text: &str) -> bool {
    let bytes = text.as_bytes();
    if !bytes.len().is_multiple_of(4) {
        return false;
    }
    let padding = bytes.iter().rev().take_while(|&&b| b == b'=').count();
    padding <= 2
        && bytes[..bytes.len() - padding]
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/'))
}

pub(crate) fn check_types(kind: &str, edited: &Value, issues: &mut Vec<Issue>) {
    if !matches!(edited.get("metadata"), Some(Value::Object(_))) {
        issues.push(failure(
            "not-map",
            "metadata precisa ser um mapa de campos.",
            Some("metadata".into()),
        ));
        return;
    }
    string_map(edited, "/metadata/labels", "metadata.labels", issues);
    string_map(
        edited,
        "/metadata/annotations",
        "metadata.annotations",
        issues,
    );
    match kind {
        "Secret" => {
            string_map(edited, "/stringData", "stringData", issues);
            string_map(edited, "/data", "data", issues);
            if let Some(Value::Object(map)) = edited.get("data") {
                for (key, value) in map {
                    if value.as_str().is_some_and(|text| !is_base64(text)) {
                        issues.push(failure(
                            "base64",
                            "Os valores de data precisam estar em base64.",
                            Some(format!("data{}", key_segment(key))),
                        ));
                    }
                }
            }
            if edited.get("stringData").is_some_and(|v| !v.is_null()) {
                issues.push(issue(
                    "warning",
                    "string-data",
                    "stringData é convertido em data pelo servidor e nunca volta na leitura.",
                    Some("stringData".into()),
                ));
            }
        }
        "ConfigMap" => {
            string_map(edited, "/data", "data", issues);
            string_map(edited, "/binaryData", "binaryData", issues);
            if let Some(Value::Object(map)) = edited.get("binaryData") {
                for (key, value) in map {
                    if value.as_str().is_some_and(|text| !is_base64(text)) {
                        issues.push(failure(
                            "base64",
                            "Os valores de binaryData precisam estar em base64.",
                            Some(format!("binaryData{}", key_segment(key))),
                        ));
                    }
                }
            }
        }
        _ => {}
    }
}

/// Edits the cluster is known to refuse or ignore, said before anything is sent.
pub(crate) fn warnings(kind: &str, original: &Value, changes: &[Change], issues: &mut Vec<Issue>) {
    let active = || changes.iter().filter(|change| !change.ignored);
    let ignored = changes.iter().filter(|change| change.ignored).count();
    if ignored > 0 {
        issues.push(issue(
            "warning",
            "server-managed",
            format!(
                "{ignored} alteração(ões) em campos que o cluster controla (status, managedFields e similares) não têm efeito."
            ),
            None,
        ));
    }
    let touches = |roots: &[&str]| {
        active().any(|change| {
            roots.iter().any(|root| {
                change.path == *root
                    || change.path.starts_with(&format!("{root}."))
                    || change.path.starts_with(&format!("{root}["))
            })
        })
    };
    if matches!(kind, "ConfigMap" | "Secret")
        && original.get("immutable") == Some(&Value::Bool(true))
        && touches(&["data", "binaryData", "stringData", "immutable"])
    {
        issues.push(issue(
            "warning",
            "immutable",
            "Este objeto é imutável: o servidor recusará alterações em data e em immutable.",
            Some("immutable".into()),
        ));
    }
    if kind == "Secret" && touches(&["type"]) {
        issues.push(issue(
            "warning",
            "secret-type",
            "O tipo de um Secret não pode ser alterado depois de criado.",
            Some("type".into()),
        ));
    }
    if kind == "Pod" {
        let allowed = |path: &str| {
            path == "spec.activeDeadlineSeconds"
                || path.starts_with("spec.tolerations")
                || ((path.starts_with("spec.containers[")
                    || path.starts_with("spec.initContainers["))
                    && path.ends_with("].image"))
        };
        if active().any(|change| change.path.starts_with("spec") && !allowed(&change.path)) {
            issues.push(issue(
                "warning",
                "pod-immutable",
                "Um Pod em uso aceita poucas alterações (imagens, tolerâncias e prazo); o servidor recusará os demais campos de spec.",
                Some("spec".into()),
            ));
        }
    }
}

/// The kind a loaded object must declare, and the identity its edited text must keep.
pub(crate) fn identity_of(
    reference: &ResourceRef,
    catalog: Option<Kind>,
    original: &Value,
) -> Result<(Identity, String), String> {
    let identity = match catalog {
        Some(kind) => Identity::catalog(kind),
        None => {
            let declared = original
                .get("kind")
                .and_then(Value::as_str)
                .filter(|kind| {
                    !kind.is_empty()
                        && kind.len() <= 63
                        && kind.bytes().all(|b| b.is_ascii_alphanumeric())
                })
                .ok_or(ORIGINAL_UNREADABLE)?;
            Identity::of(&reference.group, &reference.version, declared)
        }
    };
    let kind = identity.kind.clone();
    // The record of a Helm release is never edited by hand: the review, the apply and
    // the patch all start here.
    if crate::helm::is_release_reference(reference) {
        return Err(crate::helm::BLOCKED.into());
    }
    resource_detail::verify(original, reference, &identity)
        .map_err(|_| ORIGINAL_UNREADABLE.to_string())?;
    if crate::helm::is_release_object(original) {
        return Err(crate::helm::BLOCKED.into());
    }
    Ok((identity, kind))
}

/// The review together with what a later step needs: the parsed edited object (when the text
/// could be read) and the kind of the loaded object.
pub(crate) struct Prepared {
    pub(crate) review: EditReview,
    pub(crate) original: Value,
    pub(crate) edited: Option<Value>,
    pub(crate) kind: String,
    pub(crate) catalog: Option<Kind>,
}

/// Reviews `edited` against `original`, the YAML the detail showed for `reference`.
pub(crate) fn prepare(
    reference: &ResourceRef,
    original: &str,
    edited: &str,
) -> Result<Prepared, String> {
    let catalog = resource_detail::validate(reference)?;
    if original.len() > MAX_YAML_BYTES {
        return Err(TOO_LARGE.into());
    }
    let sensitive = catalog == Some(Kind::Secrets);
    let original = parse(original, sensitive).map_err(|_| ORIGINAL_UNREADABLE.to_string())?;
    let (_, kind) = identity_of(reference, catalog, &original)?;
    let sensitive = sensitive || kind == "Secret";
    let edited = match parse(edited, sensitive) {
        Ok(value) => value,
        Err(error) => {
            return Ok(Prepared {
                review: EditReview {
                    valid: false,
                    changed: false,
                    issues: vec![error],
                    changes: vec![],
                    changes_truncated: false,
                    sensitive,
                },
                original,
                edited: None,
                kind,
                catalog,
            });
        }
    };
    let mut issues = vec![];
    check_identity(&original, &edited, &mut issues);
    check_types(&kind, &edited, &mut issues);
    let (changes, changes_truncated, changed) = diff(&original, &edited, sensitive);
    warnings(&kind, &original, &changes, &mut issues);
    issues.truncate(MAX_ISSUES);
    Ok(Prepared {
        review: EditReview {
            valid: !issues.iter().any(|issue| issue.severity == "error"),
            changed,
            issues,
            changes,
            changes_truncated,
            sensitive,
        },
        original,
        edited: Some(edited),
        kind,
        catalog,
    })
}

pub(crate) fn review(
    reference: &ResourceRef,
    original: &str,
    edited: &str,
) -> Result<EditReview, String> {
    prepare(reference, original, edited).map(|prepared| prepared.review)
}

#[tauri::command]
pub(crate) async fn review_edit(
    reference: ResourceRef,
    original: String,
    edited: String,
) -> Result<EditReview, String> {
    tauri::async_runtime::spawn_blocking(move || review(&reference, &original, &edited))
        .await
        .map_err(|_| "Não foi possível revisar o YAML.".to_string())?
}

#[cfg(test)]
#[path = "tests/resource_edit.rs"]
mod tests;
