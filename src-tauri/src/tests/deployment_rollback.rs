use super::*;
use serde_json::json;

fn set(name: &str, revision: Option<&str>, image: &str) -> Value {
    let mut annotations = json!({});
    if let Some(revision) = revision {
        annotations[REVISION] = json!(revision);
    }
    json!({"metadata": {"name": name, "creationTimestamp": "2026-10-01T10:00:00Z", "annotations": annotations},
        "spec": {"template": {"metadata": {"labels": {"app": "web", "pod-template-hash": "abc"}},
            "spec": {"containers": [{"name": "web", "image": image}]}}}})
}

fn deployment(revision: &str) -> Value {
    json!({"metadata": {"annotations": {REVISION: revision}}, "spec": {"revisionHistoryLimit": 5}})
}

#[test]
fn the_history_lists_revisions_newest_first_and_marks_the_current_one() {
    let mut cause = set("web-3", Some("3"), "web:3");
    cause["metadata"]["annotations"][CHANGE_CAUSE] = json!("bump to 3\u{7}");
    let sets = vec![
        set("web-1", Some("1"), "web:1"),
        cause,
        set("web-2", Some("2"), "web:2"),
    ];
    let history = history(&deployment("3"), &sets, false);
    assert_eq!(history.current_revision, Some(3));
    assert_eq!(history.history_limit, Some(5));
    assert!(!history.paused && !history.partial);
    let order: Vec<_> = history
        .revisions
        .iter()
        .map(|r| (r.revision, r.current))
        .collect();
    assert_eq!(order, vec![(3, true), (2, false), (1, false)]);
    assert_eq!(history.revisions[0].replica_set, "web-3");
    assert_eq!(history.revisions[0].images, vec!["web:3"]);
    assert_eq!(
        history.revisions[0].change_cause.as_deref(),
        Some("bump to 3")
    );
    assert_eq!(history.revisions[1].change_cause, None);
    assert_eq!(
        history.revisions[0].created.as_deref(),
        Some("2026-10-01T10:00:00Z")
    );
}

#[test]
fn replica_sets_without_a_valid_revision_are_left_out() {
    let sets = vec![
        set("no-revision", None, "x"),
        set("bad", Some("abc"), "x"),
        set("ok", Some("2"), "web:2"),
    ];
    let history = history(&deployment("2"), &sets, true);
    assert_eq!(history.revisions.len(), 1);
    assert!(history.partial);
    // A deployment without a revision annotation has no current revision.
    let none = super::history(&json!({"spec": {"paused": true}}), &sets, false);
    assert_eq!(none.current_revision, None);
    assert!(none.paused);
    assert!(none.revisions.iter().all(|r| !r.current));
}

#[test]
fn the_history_is_bounded_and_images_come_from_init_and_main_containers() {
    let sets: Vec<Value> = (1..=80)
        .map(|n| set(&format!("web-{n}"), Some(&n.to_string()), "web"))
        .collect();
    let history = history(&deployment("80"), &sets, false);
    assert_eq!(history.revisions.len(), MAX_REVISIONS);
    assert_eq!(history.revisions[0].revision, 80);
    let template = json!({"spec": {"initContainers": [{"image": "init:1"}],
        "containers": [{"image": "a:1"}, {"name": "no-image"}, {"image": "b:2"}]}});
    assert_eq!(images(&template), vec!["init:1", "a:1", "b:2"]);
    assert_eq!(images(&json!({})), Vec::<String>::new());
}

#[test]
fn the_template_loses_the_hash_label_and_nothing_else() {
    let template = template_of(&set("web-1", Some("1"), "web:1")).unwrap();
    assert_eq!(
        template,
        json!({"metadata": {"labels": {"app": "web"}},
            "spec": {"containers": [{"name": "web", "image": "web:1"}]}})
    );
    assert!(template_of(&json!({"spec": {}})).is_none());
    // A template without labels is kept as it is.
    let bare = json!({"spec": {"template": {"spec": {"containers": []}}}});
    assert_eq!(
        template_of(&bare).unwrap(),
        json!({"spec": {"containers": []}})
    );
}

#[test]
fn a_revision_number_is_read_only_from_a_text_integer() {
    assert_eq!(revision_of(&deployment("7")), Some(7));
    for bad in [
        json!({}),
        json!({"metadata": {"annotations": {REVISION: 7}}}),
        json!({"metadata": {"annotations": {REVISION: "x"}}}),
    ] {
        assert_eq!(revision_of(&bad), None);
    }
}
