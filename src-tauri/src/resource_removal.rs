//! What a server-side apply would leave behind after fields were deleted in the YAML editor. An
//! apply only drops a field when the applier is its sole owner, so a field that somebody else also
//! owns (this app's own creation included) stays on the object without a word. Everything here is
//! pure: it compares the loaded object, the edited one and the server's answer, reads
//! `managedFields` to say who owns what was kept, and builds the patch that does remove it.
use super::*;
use resource_apply::{DETAIL_LIMIT, Detail, FIELD_MANAGER, clean};
use serde_json::Map;

/// One level of the way down to a field.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Step {
    Key(String),
    /// An element of a list, as it was loaded.
    Item {
        value: Value,
        index: usize,
    },
}

/// The topmost deleted field or list element.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Removal {
    pub(crate) steps: Vec<Step>,
}

impl Removal {
    /// Written the way the server writes field paths in a conflict.
    pub(crate) fn path(&self) -> String {
        self.steps
            .iter()
            .map(|step| match step {
                Step::Key(key) => format!(".{key}"),
                Step::Item { value, index } => match name(value) {
                    Some(name) => format!("[name={}]", Value::from(name)),
                    None if value.is_object() || value.is_array() => format!("[{index}]"),
                    None => format!("[={value}]"),
                },
            })
            .collect()
    }
}

fn present<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a Value> {
    map.get(key).filter(|value| !value.is_null())
}

fn name(item: &Value) -> Option<&str> {
    item.get("name").and_then(Value::as_str)
}

fn named<'a>(items: &'a [Value], wanted: &str) -> Option<&'a Value> {
    items.iter().find(|item| name(item) == Some(wanted))
}

/// Whether the edit deletes a field, or drops or rewrites an element of a list: only then can an
/// apply leave something behind. Deliberately generous; the server's answer decides.
pub(crate) fn may_remove(original: &Value, edited: &Value) -> bool {
    match (original, edited) {
        (Value::Object(before), Value::Object(after)) => before.iter().any(|(key, value)| {
            !value.is_null() && present(after, key).is_none_or(|next| may_remove(value, next))
        }),
        (Value::Array(before), Value::Array(after)) => {
            before.iter().any(|item| !after.contains(item))
        }
        _ => false,
    }
}

/// The fields and list elements deleted by the edit. With `result` (what the server says the object
/// would be after the apply), only those that would still be there.
pub(crate) fn removals(original: &Value, edited: &Value, result: Option<&Value>) -> Vec<Removal> {
    let mut found = vec![];
    walk(original, edited, result, &mut vec![], &mut found);
    found
}

fn walk(
    original: &Value,
    edited: &Value,
    result: Option<&Value>,
    steps: &mut Vec<Step>,
    found: &mut Vec<Removal>,
) {
    match (original, edited) {
        (Value::Object(before), Value::Object(after)) => {
            for (key, value) in before.iter().filter(|(_, value)| !value.is_null()) {
                // Missing from the server's answer: nothing was kept under this key.
                let left = match result {
                    Some(result) => match result.get(key).filter(|left| !left.is_null()) {
                        Some(left) => Some(left),
                        None => continue,
                    },
                    None => None,
                };
                steps.push(Step::Key(key.clone()));
                match present(after, key) {
                    Some(next) => walk(value, next, left, steps, found),
                    None => found.push(Removal {
                        steps: steps.clone(),
                    }),
                }
                steps.pop();
            }
        }
        (Value::Array(before), Value::Array(after)) => {
            let left = result.map(|result| result.as_array().map_or(&[][..], Vec::as_slice));
            for (index, item) in before.iter().enumerate() {
                if after.contains(item) {
                    continue;
                }
                steps.push(Step::Item {
                    value: item.clone(),
                    index,
                });
                // Still there exactly as it was: also the case of an element whose key was
                // rewritten (a mount path), which an apply adds beside the old one.
                let untouched = left.is_some_and(|left| left.contains(item));
                let by_name = name(item);
                match by_name.and_then(|wanted| named(after, wanted)) {
                    Some(next) if !untouched => {
                        let same = by_name.and_then(|wanted| named(left?, wanted));
                        if left.is_none() || same.is_some() {
                            walk(item, next, same, steps, found);
                        }
                    }
                    _ => {
                        let kept = left.is_none_or(|left| {
                            untouched || by_name.is_some_and(|wanted| named(left, wanted).is_some())
                        });
                        // Without a name, an element missing from the edit and from the answer
                        // was rewritten or removed by the apply itself.
                        if kept {
                            found.push(Removal {
                                steps: steps.clone(),
                            });
                        }
                    }
                }
                steps.pop();
            }
        }
        _ => {}
    }
}

/// Whether an entry of `fieldsV1` names this list element: by its key fields, its value or its
/// position.
fn names_item(entry: &str, value: &Value, index: usize) -> bool {
    let Some((kind, text)) = entry.split_once(':') else {
        return false;
    };
    match kind {
        "k" => serde_json::from_str::<Map<String, Value>>(text).is_ok_and(|keys| {
            !keys.is_empty()
                && keys
                    .iter()
                    .all(|(key, wanted)| value.get(key) == Some(wanted))
        }),
        "v" => serde_json::from_str::<Value>(text).is_ok_and(|wanted| &wanted == value),
        "i" => text.parse() == Ok(index),
        _ => false,
    }
}

/// Whether the `fieldsV1` tree of a manager holds the field, or anything under it.
fn owns(tree: &Value, steps: &[Step]) -> bool {
    let Some((step, rest)) = steps.split_first() else {
        return true;
    };
    let Some(map) = tree.as_object() else {
        return false;
    };
    // A leaf above the field is owned as a whole (an atomic list or map).
    let under = |child: &Value| {
        rest.is_empty() || child.as_object().is_some_and(Map::is_empty) || owns(child, rest)
    };
    match step {
        Step::Key(key) => map.get(&format!("f:{key}")).is_some_and(under),
        Step::Item { value, index } => map
            .iter()
            .any(|(entry, child)| names_item(entry, value, *index) && under(child)),
    }
}

/// Why the deletions may not be written without asking: one line per field and other manager, or
/// the field alone when nobody can be named. Empty only when every deleted field is recorded as
/// this app's own and nobody else's.
pub(crate) fn held_by_others(live: &Value, removals: &[Removal]) -> Vec<Detail> {
    let entries = live
        .pointer("/metadata/managedFields")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice);
    let mut held = vec![];
    for removal in removals {
        let (mut mine, mut others) = (false, Vec::<String>::new());
        for entry in entries {
            if !entry
                .get("fieldsV1")
                .is_some_and(|tree| owns(tree, &removal.steps))
            {
                continue;
            }
            let text = |key: &str| entry.get(key).and_then(Value::as_str).unwrap_or("");
            if text("manager") == FIELD_MANAGER {
                mine = true;
                continue;
            }
            let other = clean(&format!(
                "conflict with \"{}\" using {}",
                text("manager"),
                text("apiVersion")
            ));
            if !others.contains(&other) {
                others.push(other);
            }
        }
        if mine && others.is_empty() {
            continue;
        }
        if others.is_empty() {
            others.push(String::new());
        }
        let field = clean(&removal.path());
        held.extend(others.into_iter().map(|message| Detail {
            field: Some(field.clone()),
            message,
        }));
    }
    held.truncate(DETAIL_LIMIT);
    held
}

fn difference(original: &Map<String, Value>, edited: &Map<String, Value>) -> Map<String, Value> {
    let mut patch = Map::new();
    for (key, value) in original {
        if !value.is_null() && present(edited, key).is_none() {
            patch.insert(key.clone(), Value::Null);
        }
    }
    for (key, next) in edited.iter().filter(|(_, next)| !next.is_null()) {
        match (original.get(key), next) {
            (Some(before), _) if before == next => {}
            (Some(Value::Object(before)), Value::Object(after)) => {
                let inner = difference(before, after);
                if !inner.is_empty() {
                    patch.insert(key.clone(), Value::Object(inner));
                }
            }
            _ => {
                patch.insert(key.clone(), next.clone());
            }
        }
    }
    patch
}

/// The JSON merge patch that turns the loaded object into the edited one: a deleted key goes as
/// `null`, a changed list goes whole. The UID and the resource version travel as preconditions, so
/// the server refuses it if the object is another one or has changed.
pub(crate) fn merge_patch(original: &Value, edited: &Value) -> Value {
    let empty = Map::new();
    let mut patch = difference(
        original.as_object().unwrap_or(&empty),
        edited.as_object().unwrap_or(&empty),
    );
    let metadata = patch
        .entry("metadata")
        .or_insert_with(|| Value::Object(Map::new()));
    if let Some(metadata) = metadata.as_object_mut() {
        for key in ["uid", "resourceVersion"] {
            if let Some(value) = edited.pointer(&format!("/metadata/{key}")) {
                metadata.insert(key.to_string(), value.clone());
            }
        }
    }
    Value::Object(patch)
}

#[cfg(test)]
#[path = "tests/resource_removal.rs"]
mod tests;
