//! A partial patch of chosen fields of an existing object: a JSON merge patch (RFC 7386) or a
//! strategic merge patch. The review is pure: it reads the patch field by field against the loaded
//! object and sends nothing. Sending reuses the guarded write of `resource_apply`: the live
//! object's identity and version are checked first, the loaded `resourceVersion` goes in the patch
//! as the precondition (a changed object answers 409, never a silent overwrite), and nothing is
//! ever forced. A Secret's values never appear in a review or an error.
use super::*;
use resource_apply::{ApplyOutcome, Attempt, Strategy, Writes, attempt, guarded};
use resource_edit::{
    Change, EditReview, MAX_CHANGES, MAX_ISSUES, MAX_YAML_BYTES, VALUE_LIMIT, failure, identity_of,
    is_base64, issue, key_segment, masked, parse, render, warnings,
};
use resources::ResourceRef;
use serde::Deserialize;
use std::sync::atomic::AtomicBool;

const NOT_READY: &str =
    "Revise o patch antes: há erros ou não há alterações que sejam enviadas ao cluster.";
const ORIGINAL_UNREADABLE: &str = "O YAML carregado não pôde ser lido. Abra o recurso novamente.";
const TOO_LARGE: &str = "O objeto é grande demais para alterar aqui (limite de 1 MiB).";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PatchStrategy {
    Merge,
    Strategic,
}

impl PatchStrategy {
    fn send_as(self) -> Strategy {
        match self {
            PatchStrategy::Merge => Strategy::Merge,
            PatchStrategy::Strategic => Strategy::Strategic,
        }
    }
}

pub(crate) struct Prepared {
    pub(crate) review: EditReview,
    body: Option<Value>,
    /// The `resourceVersion` of the object the patch was reviewed against: the precondition.
    version: Option<String>,
    catalog: Option<Kind>,
}

fn show(value: &Value) -> String {
    match value {
        Value::Object(_) | Value::Array(_) => {
            let text = value.to_string();
            if text.chars().count() > VALUE_LIMIT {
                let cut: String = text.chars().take(VALUE_LIMIT).collect();
                format!("{cut}…")
            } else {
                text
            }
        }
        other => render(other),
    }
}

/// An object key of the patch that starts a strategic merge directive (`$patch`, `$retainKeys`,
/// `$setElementOrder/…`): the review cannot say what these do, so they are not sent from here.
fn has_directive(value: &Value) -> bool {
    match value {
        Value::Object(map) => map
            .iter()
            .any(|(key, child)| key.starts_with('$') || has_directive(child)),
        Value::Array(items) => items.iter().any(has_directive),
        _ => false,
    }
}

fn has_list(value: &Value) -> bool {
    match value {
        Value::Array(_) => true,
        Value::Object(map) => map.values().any(has_list),
        _ => false,
    }
}

type Row = (String, &'static str, Option<Value>, Option<Value>);

/// What the patch does at every field it names. A merge patch replaces a list as a whole and
/// removes a field named with null; a field that already holds the value is not a change.
fn walk(patch: &Value, original: Option<&Value>, path: &str, rows: &mut Vec<Row>) {
    if let Value::Object(map) = patch {
        let holds_object = original.is_none_or(|o| o.is_null() || o.is_object());
        if holds_object && !map.is_empty() {
            for (key, child) in map {
                let inner = original
                    .and_then(Value::as_object)
                    .and_then(|object| object.get(key));
                walk(child, inner, &format!("{path}{}", key_segment(key)), rows);
            }
            return;
        }
        // An empty object adds nothing to an object that is there.
        if map.is_empty() && original.is_some_and(Value::is_object) {
            return;
        }
    }
    let path = path.trim_start_matches('.').to_string();
    match (patch, original) {
        (Value::Null, Some(before)) if !before.is_null() => {
            rows.push((path, "removed", Some(before.clone()), None));
        }
        (Value::Null, _) => {}
        (_, None | Some(Value::Null)) => rows.push((path, "added", None, Some(patch.clone()))),
        (_, Some(before)) if before == patch => {}
        (_, Some(before)) => {
            rows.push((path, "changed", Some(before.clone()), Some(patch.clone())))
        }
    }
}

const SERVER_FIELDS: [&str; 6] = [
    "managedFields",
    "creationTimestamp",
    "generation",
    "selfLink",
    "deletionTimestamp",
    "deletionGracePeriodSeconds",
];

/// What a patch may not name: the identity of another object, the cluster's own fields and the
/// precondition, which the app sets.
fn check_patch(original: &Value, patch: &Value, issues: &mut Vec<resource_edit::Issue>) {
    for pointer in ["/apiVersion", "/kind"] {
        if let Some(value) = patch.pointer(pointer)
            && original.pointer(pointer) != Some(value)
        {
            let label = &pointer[1..];
            issues.push(failure(
                "identity",
                format!("{label} identifica o recurso aberto e não pode ser alterado."),
                Some(label.to_string()),
            ));
        }
    }
    for key in ["name", "namespace", "uid"] {
        let pointer = format!("/metadata/{key}");
        if let Some(value) = patch.pointer(&pointer)
            && original.pointer(&pointer) != Some(value)
        {
            issues.push(failure(
                "identity",
                format!("metadata.{key} identifica o recurso aberto e não pode ser alterado."),
                Some(format!("metadata.{key}")),
            ));
        }
    }
    if patch.pointer("/metadata/resourceVersion").is_some() {
        issues.push(failure(
            "resource-version",
            "metadata.resourceVersion é a precondição que o app define (a versão carregada): não informe.",
            Some("metadata.resourceVersion".into()),
        ));
    }
    for key in SERVER_FIELDS {
        if patch.pointer(&format!("/metadata/{key}")).is_some() {
            issues.push(failure(
                "server-managed",
                format!("metadata.{key} é controlado pelo cluster e não pode ser alterado."),
                Some(format!("metadata.{key}")),
            ));
        }
    }
    if patch.get("status").is_some() {
        issues.push(failure(
            "status",
            "status é controlado pelo cluster e não pode ser alterado por patch.",
            Some("status".into()),
        ));
    }
    if matches!(patch.get("metadata"), Some(value) if !value.is_object()) {
        issues.push(failure(
            "not-map",
            "metadata precisa ser um mapa de campos.",
            Some("metadata".into()),
        ));
    }
}

/// Maps of text: a value is text, or null to remove the key (a merge patch).
fn check_maps(kind: &str, patch: &Value, issues: &mut Vec<resource_edit::Issue>) {
    let mut maps = vec![
        ("/metadata/labels", "metadata.labels"),
        ("/metadata/annotations", "metadata.annotations"),
    ];
    match kind {
        "Secret" => maps.extend([("/data", "data"), ("/stringData", "stringData")]),
        "ConfigMap" => maps.extend([("/data", "data"), ("/binaryData", "binaryData")]),
        _ => {}
    }
    if kind == "Secret" {
        maps.push(("/binaryData", "binaryData"));
    }
    for (pointer, label) in maps {
        match patch.pointer(pointer) {
            None | Some(Value::Null) => {}
            Some(Value::Object(map)) => {
                for (key, value) in map {
                    let at = format!("{label}{}", key_segment(key));
                    match value {
                        Value::Null => {}
                        Value::String(text) => {
                            let base64 =
                                matches!((kind, label), ("Secret", "data") | (_, "binaryData"));
                            if base64 && !is_base64(text) {
                                issues.push(failure(
                                    "base64",
                                    format!("Os valores de {label} precisam estar em base64."),
                                    Some(at),
                                ));
                            }
                        }
                        _ => issues.push(failure(
                            "not-string",
                            format!("Os valores de {label} precisam ser texto."),
                            Some(at),
                        )),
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
    if kind == "Secret"
        && patch
            .get("stringData")
            .is_some_and(|value| !value.is_null())
    {
        issues.push(issue(
            "warning",
            "string-data",
            "stringData é convertido em data pelo servidor e nunca volta na leitura.",
            Some("stringData".into()),
        ));
    }
}

pub(crate) fn prepare(
    reference: &ResourceRef,
    original: &str,
    patch: &str,
    strategy: PatchStrategy,
) -> Result<Prepared, String> {
    let catalog = resource_detail::validate(reference)?;
    if original.len() > MAX_YAML_BYTES {
        return Err(TOO_LARGE.into());
    }
    let sensitive = catalog == Some(Kind::Secrets);
    let original = parse(original, sensitive).map_err(|_| ORIGINAL_UNREADABLE.to_string())?;
    let (_, kind) = identity_of(reference, catalog, &original)?;
    let sensitive = sensitive || kind == "Secret";
    let version = original
        .pointer("/metadata/resourceVersion")
        .and_then(Value::as_str)
        .filter(|version| !version.is_empty())
        .map(str::to_string)
        .ok_or(ORIGINAL_UNREADABLE)?;
    let unreadable = |error| Prepared {
        review: EditReview {
            valid: false,
            changed: false,
            issues: vec![error],
            changes: vec![],
            changes_truncated: false,
            sensitive,
        },
        body: None,
        version: None,
        catalog,
    };
    let patch = match parse(patch, sensitive) {
        Ok(value) => value,
        Err(error) => return Ok(unreadable(error)),
    };
    let mut issues = vec![];
    if strategy == PatchStrategy::Strategic
        && matches!(catalog, None | Some(Kind::Customresourcedefinitions))
    {
        issues.push(failure(
            "strategic-unsupported",
            "Recursos customizados e CRDs não aceitam strategic merge patch: use merge patch.",
            None,
        ));
    }
    if has_directive(&patch) {
        issues.push(failure(
            "directive",
            "Diretivas de strategic merge (chaves com $) não são aceitas aqui: use o editor de YAML.",
            None,
        ));
    }
    check_patch(&original, &patch, &mut issues);
    check_maps(&kind, &patch, &mut issues);

    let mut rows = vec![];
    walk(&patch, Some(&original), "", &mut rows);
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    let changed = !rows.is_empty();
    let truncated = rows.len() > MAX_CHANGES;
    let changes: Vec<Change> = rows
        .into_iter()
        .take(MAX_CHANGES)
        .map(|(path, op, before, after)| {
            let hide = sensitive && masked(&path);
            Change {
                op,
                before: before.as_ref().map(show).filter(|_| !hide),
                after: after.as_ref().map(show).filter(|_| !hide),
                masked: hide,
                ignored: false,
                path,
            }
        })
        .collect();
    warnings(&kind, &original, &changes, &mut issues);
    if has_list(&patch) {
        issues.push(issue(
            "warning",
            "list-merge",
            match strategy {
                PatchStrategy::Merge => {
                    "Em merge patch, uma lista enviada substitui a lista inteira do servidor."
                }
                PatchStrategy::Strategic => {
                    "Numa lista, o servidor decide se combina por chave ou substitui; confira no dry-run."
                }
            },
            None,
        ));
    }
    issues.truncate(MAX_ISSUES);
    let valid = !issues.iter().any(|issue| issue.severity == "error");
    // The precondition travels in the patch itself.
    let body = valid.then(|| {
        let mut body = patch;
        if let Some(root) = body.as_object_mut() {
            let metadata = root
                .entry("metadata")
                .or_insert_with(|| Value::Object(Default::default()));
            if let Some(metadata) = metadata.as_object_mut() {
                metadata.insert("resourceVersion".into(), Value::String(version.clone()));
            }
        }
        body
    });
    Ok(Prepared {
        review: EditReview {
            valid,
            changed: valid && changed,
            issues,
            changes,
            changes_truncated: truncated,
            sensitive,
        },
        body,
        version: Some(version),
        catalog,
    })
}

#[tauri::command]
pub(crate) async fn review_patch(
    reference: ResourceRef,
    original: String,
    patch: String,
    strategy: PatchStrategy,
) -> Result<EditReview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        prepare(&reference, &original, &patch, strategy).map(|prepared| prepared.review)
    })
    .await
    .map_err(|_| "Não foi possível revisar o patch.".to_string())?
}

pub(crate) async fn run(
    cache: &ClientCache,
    writes: &Writes,
    reference: ResourceRef,
    original: &str,
    patch: &str,
    strategy: PatchStrategy,
    dry_run: bool,
) -> Result<ApplyOutcome, String> {
    let prepared = prepare(&reference, original, patch, strategy)?;
    let (Some(body), Some(version)) = (prepared.body.as_ref(), prepared.version.as_deref()) else {
        return Err(NOT_READY.into());
    };
    if !prepared.review.valid || !prepared.review.changed {
        return Err(NOT_READY.into());
    }
    let secret = prepared.review.sensitive;
    let catalog = prepared.catalog;
    guarded(
        cache,
        writes,
        &reference,
        dry_run,
        |client, sent: Arc<AtomicBool>| {
            let reference = &reference;
            async move {
                attempt(
                    client,
                    &Attempt {
                        target: reference,
                        catalog,
                        body,
                        original: None,
                        edited_version: Some(version),
                        secret,
                        dry_run,
                        force: false,
                        strategy: strategy.send_as(),
                        sent: &sent,
                    },
                )
                .await
            }
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn apply_patch(
    cache: State<'_, ClientCache>,
    writes: State<'_, Writes>,
    reference: ResourceRef,
    original: String,
    patch: String,
    strategy: PatchStrategy,
    dry_run: bool,
) -> Result<ApplyOutcome, String> {
    run(
        cache.inner(),
        writes.inner(),
        reference,
        &original,
        &patch,
        strategy,
        dry_run,
    )
    .await
}

#[cfg(test)]
#[path = "tests/resource_patch.rs"]
mod tests;
