//! What counts as a deletion an apply would keep, who owns it, and the patch that removes it.
use super::*;
use serde_json::json;

fn paths(removals: &[Removal]) -> Vec<String> {
    removals.iter().map(Removal::path).collect()
}

fn found(original: Value, edited: Value, result: Value) -> Vec<String> {
    paths(&removals(&original, &edited, Some(&result)))
}

#[test]
fn only_a_deleted_field_or_a_dropped_or_rewritten_list_element_asks_for_a_closer_look() {
    let original = json!({"data": {"a": "1", "b": "2"}, "spec": {"replicas": 2,
        "list": [{"name": "app", "image": "x:1"}], "empty": null}});
    let same = original.clone();
    assert!(!may_remove(&original, &same));
    // Changing or adding a value, and appending to a list, delete nothing.
    let mut changed = original.clone();
    changed["spec"]["replicas"] = json!(5);
    changed["data"]["c"] = json!("3");
    changed["spec"]["list"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name": "proxy"}));
    assert!(!may_remove(&original, &changed));
    // A `null` that was loaded is nothing to delete.
    let mut without_null = original.clone();
    without_null["spec"]
        .as_object_mut()
        .unwrap()
        .remove("empty");
    assert!(!may_remove(&original, &without_null));

    let mut removed = original.clone();
    removed["data"].as_object_mut().unwrap().remove("b");
    assert!(may_remove(&original, &removed));
    let mut nulled = original.clone();
    nulled["data"]["b"] = Value::Null;
    assert!(may_remove(&original, &nulled));
    let mut dropped = original.clone();
    dropped["spec"]["list"] = json!([]);
    assert!(may_remove(&original, &dropped));
    let mut rewritten = original.clone();
    rewritten["spec"]["list"][0]["image"] = json!("x:2");
    assert!(may_remove(&original, &rewritten));
}

#[test]
fn a_deleted_key_counts_only_while_the_server_still_shows_it() {
    let original = json!({"data": {"a": "1", "b": "2"}});
    let edited = json!({"data": {"a": "1"}});
    assert_eq!(
        found(original.clone(), edited.clone(), original.clone()),
        [".data.b"]
    );
    // The apply removed it by itself.
    assert!(found(original.clone(), edited.clone(), edited.clone()).is_empty());
    assert!(found(original.clone(), edited.clone(), json!({})).is_empty());
    // Without an answer to compare with, every deletion counts.
    assert_eq!(paths(&removals(&original, &edited, None)), [".data.b"]);
    // A whole map is one removal, however many keys the server kept in it.
    assert_eq!(
        found(original.clone(), json!({}), json!({"data": {"b": "2"}})),
        [".data"]
    );
    // `key: null` is the same deletion.
    assert_eq!(
        found(
            original.clone(),
            json!({"data": {"a": "1", "b": null}}),
            original
        ),
        [".data.b"]
    );
}

#[test]
fn a_field_deleted_inside_a_named_element_is_found_by_the_elements_name() {
    let original = json!({"spec": {"containers": [
        {"name": "app", "image": "x:1", "env": [{"name": "A", "value": "1"}, {"name": "B", "value": "2"}],
         "resources": {"limits": {"cpu": "1"}}}]}});
    let mut edited = original.clone();
    let container = &mut edited["spec"]["containers"][0];
    container["image"] = json!("x:2");
    container["env"] = json!([{"name": "A", "value": "1"}]);
    container.as_object_mut().unwrap().remove("resources");
    // The apply changed the image and kept what was deleted.
    let mut kept = original.clone();
    kept["spec"]["containers"][0]["image"] = json!("x:2");
    assert_eq!(
        found(original.clone(), edited.clone(), kept),
        [
            ".spec.containers[name=\"app\"].env[name=\"B\"]",
            ".spec.containers[name=\"app\"].resources",
        ]
    );
    // And nothing when the apply did what was asked.
    assert!(found(original.clone(), edited.clone(), edited.clone()).is_empty());
    // A whole element, kept by the server.
    let two = json!({"list": [{"name": "app"}, {"name": "proxy", "image": "p"}]});
    let one = json!({"list": [{"name": "app"}]});
    assert_eq!(
        found(two.clone(), one.clone(), two.clone()),
        ["".to_string() + ".list[name=\"proxy\"]"]
    );
    // Kept only in part: the name is still there.
    let part = json!({"list": [{"name": "app"}, {"name": "proxy"}]});
    assert_eq!(
        found(two.clone(), one.clone(), part),
        [".list[name=\"proxy\"]"]
    );
    assert!(found(two, one.clone(), one).is_empty());
}

#[test]
fn an_element_whose_key_was_rewritten_is_found_beside_the_new_one() {
    // A volume mount is identified by its path, not by its name: the apply adds the new one and
    // keeps the old one.
    let original = json!({"mounts": [{"name": "v", "mountPath": "/a"}]});
    let edited = json!({"mounts": [{"name": "v", "mountPath": "/b"}]});
    let result =
        json!({"mounts": [{"name": "v", "mountPath": "/b"}, {"name": "v", "mountPath": "/a"}]});
    assert_eq!(
        found(original.clone(), edited.clone(), result),
        [".mounts[name=\"v\"]"]
    );
    assert!(found(original, edited.clone(), edited).is_empty());
    // The same volume mounted twice, one of the two deleted.
    let twice =
        json!({"mounts": [{"name": "v", "mountPath": "/a"}, {"name": "v", "mountPath": "/b"}]});
    let once = json!({"mounts": [{"name": "v", "mountPath": "/a"}]});
    assert_eq!(
        found(twice.clone(), once.clone(), twice.clone()),
        [".mounts[name=\"v\"]"]
    );
    assert!(found(twice, once.clone(), once).is_empty());
}

#[test]
fn values_of_a_set_count_and_a_rewritten_atomic_list_does_not() {
    let original = json!({"metadata": {"finalizers": ["a/one", "a/two"]}});
    let edited = json!({"metadata": {"finalizers": ["a/one"]}});
    assert_eq!(
        found(original.clone(), edited.clone(), original.clone()),
        [".metadata.finalizers[=\"a/two\"]"]
    );
    assert!(found(original, edited.clone(), edited).is_empty());
    // An atomic list is replaced by the apply itself.
    let before = json!({"args": ["-v", "--port=1", {"deep": 1}]});
    let after = json!({"args": ["--port=2"]});
    assert!(found(before, after.clone(), after).is_empty());
}

fn entry(manager: &str, fields: Value) -> Value {
    json!({"manager": manager, "operation": "Update", "apiVersion": "v1",
        "fieldsType": "FieldsV1", "fieldsV1": fields})
}

fn live(entries: Vec<Value>) -> Value {
    json!({"metadata": {"managedFields": entries}})
}

fn key(names: &[&str]) -> Removal {
    Removal {
        steps: names.iter().map(|n| Step::Key(n.to_string())).collect(),
    }
}

fn lines_of(details: &[Detail]) -> Vec<(String, String)> {
    details
        .iter()
        .map(|d| (d.field.clone().unwrap_or_default(), d.message.clone()))
        .collect()
}

#[test]
fn a_deletion_is_free_only_when_this_app_and_nobody_else_is_recorded_for_it() {
    let data = json!({"f:data": {".": {}, "f:b": {}}});
    let removal = [key(&["data", "b"])];
    assert!(held_by_others(&live(vec![entry("dimkube", data.clone())]), &removal).is_empty());
    // Both of the app's records, as after a creation and an edit.
    assert!(
        held_by_others(
            &live(vec![
                entry("dimkube", data.clone()),
                entry("dimkube", data.clone())
            ]),
            &removal
        )
        .is_empty()
    );
    // Somebody else too: named, in the words the server uses.
    let shared = live(vec![
        entry("dimkube", data.clone()),
        entry("kubectl-create", data.clone()),
    ]);
    assert_eq!(
        lines_of(&held_by_others(&shared, &removal)),
        [(
            ".data.b".into(),
            "conflict with \"kubectl-create\" using v1".into()
        )]
    );
    // Look-alike names are somebody else.
    for other in ["dimkube-agent", "DimKube", " dimkube", ""] {
        let held = held_by_others(&live(vec![entry(other, data.clone())]), &removal);
        assert_eq!(held.len(), 1, "{other:?}");
        assert!(!held[0].message.is_empty());
    }
    // Nobody recorded: the field alone, never silently removed.
    for nobody in [
        live(vec![]),
        json!({"metadata": {}}),
        live(vec![entry("dimkube", json!({"f:data": {"f:a": {}}}))]),
        live(vec![entry("dimkube", json!({}))]),
        live(vec![json!({"manager": "dimkube"})]),
    ] {
        assert_eq!(
            lines_of(&held_by_others(&nobody, &removal)),
            [(".data.b".into(), String::new())],
            "{nobody}"
        );
    }
}

#[test]
fn ownership_covers_what_is_under_a_field_and_an_atomic_field_above_it() {
    // Somebody owns one key inside a map that is deleted whole.
    let inside = live(vec![
        entry("dimkube", json!({"f:data": {"f:a": {}}})),
        entry("helm", json!({"f:data": {"f:b": {}}})),
    ]);
    assert_eq!(held_by_others(&inside, &[key(&["data"])]).len(), 1);
    // Somebody owns the parent as a whole.
    let atomic = live(vec![entry("helm", json!({"f:spec": {"f:selector": {}}}))]);
    assert_eq!(
        held_by_others(&atomic, &[key(&["spec", "selector", "app"])])[0].message,
        "conflict with \"helm\" using v1"
    );
    // Owning only the map itself says nothing about its keys.
    let shell = live(vec![
        entry("dimkube", json!({"f:data": {"f:b": {}}})),
        entry("helm", json!({"f:data": {".": {}}})),
    ]);
    assert!(held_by_others(&shell, &[key(&["data", "b"])]).is_empty());
}

#[test]
fn list_elements_are_matched_by_key_value_or_position() {
    let container = Step::Item {
        value: json!({"name": "app", "image": "x"}),
        index: 0,
    };
    let port = Step::Item {
        value: json!({"containerPort": 80, "protocol": "TCP"}),
        index: 1,
    };
    let finalizer = Step::Item {
        value: json!("a/two"),
        index: 1,
    };
    let at = |step: &Step| Removal {
        steps: vec![Step::Key("list".into()), step.clone()],
    };
    for (step, named, other) in [
        (&container, r#"k:{"name":"app"}"#, r#"k:{"name":"proxy"}"#),
        (
            &port,
            r#"k:{"containerPort":80,"protocol":"TCP"}"#,
            r#"k:{"containerPort":80,"protocol":"UDP"}"#,
        ),
        (&finalizer, r#"v:"a/two""#, r#"v:"a/one""#),
        (&finalizer, "i:1", "i:0"),
    ] {
        let owned = |entry_key: &str| {
            let fields = json!({"f:list": {entry_key: {}}});
            held_by_others(&live(vec![entry("dimkube", fields)]), &[at(step)])
        };
        assert!(owned(named).is_empty(), "{named}");
        assert_eq!(owned(other).len(), 1, "{other}");
    }
    // Entries that cannot be read name nothing.
    for broken in ["k:{}", "k:nope", "v:{", "i:x", "z:1", "list"] {
        let fields = json!({"f:list": {broken: {}}});
        let held = held_by_others(&live(vec![entry("dimkube", fields)]), &[at(&container)]);
        assert_eq!(held.len(), 1, "{broken}");
    }
}

#[test]
fn the_lines_shown_are_bounded_and_never_end_up_empty_for_a_held_field() {
    let removals: Vec<Removal> = (0..60).map(|i| key(&["data", &format!("k{i}")])).collect();
    let held = held_by_others(&live(vec![]), &removals);
    assert_eq!(held.len(), DETAIL_LIMIT);
    // One free field before the held one changes nothing.
    let mixed = live(vec![entry("dimkube", json!({"f:data": {"f:mine": {}}}))]);
    let held = held_by_others(&mixed, &[key(&["data", "mine"]), key(&["data", "theirs"])]);
    assert_eq!(lines_of(&held), [(".data.theirs".into(), String::new())]);
    // Names from the cluster are cleaned.
    let odd = live(vec![entry("bad\u{7}name", json!({"f:data": {"f:b": {}}}))]);
    assert!(
        !held_by_others(&odd, &[key(&["data", "b"])])[0]
            .message
            .contains('\u{7}')
    );
}

#[test]
fn the_patch_nulls_what_was_deleted_sends_lists_whole_and_keeps_the_preconditions() {
    let original = json!({"apiVersion": "v1", "kind": "ConfigMap",
        "metadata": {"name": "web", "uid": "u", "resourceVersion": "9", "labels": {"x": "1"}},
        "data": {"keep": "1", "drop": "2", "change": "3"},
        "spec": {"list": [1, 2], "untouched": {"a": 1}, "gone": {"b": 2}, "none": null}});
    let edited = json!({"apiVersion": "v1", "kind": "ConfigMap",
        "metadata": {"name": "web", "uid": "u", "resourceVersion": "9"},
        "data": {"keep": "1", "change": "4", "new": "5"},
        "spec": {"list": [2], "untouched": {"a": 1}, "added": {}}});
    assert_eq!(
        merge_patch(&original, &edited),
        json!({"metadata": {"labels": null, "uid": "u", "resourceVersion": "9"},
            "data": {"drop": null, "change": "4", "new": "5"},
            "spec": {"list": [2], "gone": null, "added": {}}})
    );
    // A map emptied in place keeps the map and deletes its keys.
    let emptied = merge_patch(&json!({"data": {"a": "1"}}), &json!({"data": {}}));
    assert_eq!(emptied["data"], json!({"a": null}));
}
