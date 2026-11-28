use super::*;
use serde_json::json;

const NOW: i64 = 1_792_584_000; // 2026-10-21T12:00:00Z
const PAYLOAD: &str = "H4sIAAAAAAAAA-synthetic-release-payload-with-values";

fn record(namespace: &str, release: &str, revision: u32, status: &str) -> Value {
    json!({
        "metadata": {
            "name": format!("sh.helm.release.v1.{release}.v{revision}"),
            "namespace": namespace,
            "uid": format!("uid-{namespace}-{release}-{revision}"),
            "creationTimestamp": format!("2026-10-21T11:{:02}:00Z", revision.min(59)),
            "labels": {
                "owner": "helm",
                "name": release,
                "version": revision.to_string(),
                "status": status,
                "modifiedAt": "1792000000"
            }
        },
        // A server that ignores the metadata request: nothing of this may ever be read.
        "type": RELEASE_TYPE,
        "data": {"release": PAYLOAD}
    })
}

fn rows_of(items: &[Value]) -> Vec<ResourceRow> {
    rows("ctx", items, NOW)
}

#[test]
fn only_the_latest_revision_of_each_release_is_a_row() {
    let items = [
        record("team-a", "web", 1, "superseded"),
        record("team-a", "web", 3, "deployed"),
        record("team-a", "web", 2, "superseded"),
        record("team-a", "db", 1, "failed"),
    ];
    let listed = rows_of(&items);
    assert_eq!(listed.len(), 2);
    let web = listed
        .iter()
        .find(|r| r.name.as_deref() == Some("web"))
        .unwrap();
    assert_eq!(web.ready.as_deref(), Some("3"));
    assert_eq!(web.status.as_deref(), Some("deployed"));
    assert_eq!(web.detail.as_deref(), Some("Revisões guardadas: 3"));
    assert_eq!(web.namespace.as_deref(), Some("team-a"));
    // The target is the record of the latest revision, so the detail opens that exact object.
    let reference = web.reference.as_ref().unwrap();
    assert_eq!(reference.name, "sh.helm.release.v1.web.v3");
    assert_eq!(reference.uid, "uid-team-a-web-3");
    assert_eq!(reference.resource, "helmreleases");
    assert_eq!(
        (reference.group.as_str(), reference.version.as_str()),
        ("", "v1")
    );
    assert_eq!(reference.namespace.as_deref(), Some("team-a"));
    let db = listed
        .iter()
        .find(|r| r.name.as_deref() == Some("db"))
        .unwrap();
    assert_eq!(db.status.as_deref(), Some("failed"));
    assert_eq!(db.detail.as_deref(), Some("Revisões guardadas: 1"));
}

#[test]
fn the_latest_is_the_highest_revision_not_the_last_listed_nor_the_oldest_timestamp() {
    // 10 is higher than 9 although it sorts before it as text; the record order does not matter.
    let mut items: Vec<Value> = (1..=12)
        .map(|n| {
            record(
                "ns",
                "app",
                n,
                if n == 12 { "deployed" } else { "superseded" },
            )
        })
        .collect();
    for rotation in 0..items.len() {
        items.rotate_left(1);
        let listed = rows_of(&items);
        assert_eq!(listed.len(), 1, "rotation {rotation}");
        assert_eq!(listed[0].ready.as_deref(), Some("12"));
        assert_eq!(listed[0].status.as_deref(), Some("deployed"));
        assert_eq!(listed[0].detail.as_deref(), Some("Revisões guardadas: 12"));
    }
    items.reverse();
    assert_eq!(rows_of(&items)[0].ready.as_deref(), Some("12"));
}

#[test]
fn the_same_release_name_in_two_namespaces_is_two_releases() {
    let listed = rows_of(&[
        record("a", "web", 5, "deployed"),
        record("b", "web", 1, "failed"),
        record("b", "web", 2, "pending-upgrade"),
    ]);
    assert_eq!(listed.len(), 2);
    assert_eq!(listed[0].namespace.as_deref(), Some("a"));
    assert_eq!(listed[0].ready.as_deref(), Some("5"));
    assert_eq!(listed[1].namespace.as_deref(), Some("b"));
    assert_eq!(listed[1].ready.as_deref(), Some("2"));
    assert_eq!(listed[1].status.as_deref(), Some("pending-upgrade"));
}

#[test]
fn nothing_of_the_payload_nor_of_a_full_object_leaves_in_a_row() {
    let items = [
        record("ns", "web", 1, "deployed"),
        record("ns", "web", 2, "deployed"),
    ];
    let text = serde_json::to_string(&rows_of(&items)).unwrap();
    for forbidden in [
        PAYLOAD,
        "helm.sh/release.v1",
        "modifiedAt",
        "1792000000",
        "data",
        "labels",
    ] {
        assert!(
            !text.contains(forbidden),
            "{forbidden} reached a row: {text}"
        );
    }
}

#[test]
fn records_that_are_not_helm_owned_are_ignored() {
    let mut other = record("ns", "web", 1, "deployed");
    other["metadata"]["labels"]["owner"] = json!("someone-else");
    let mut unlabelled = record("ns", "web", 2, "deployed");
    unlabelled["metadata"]
        .as_object_mut()
        .unwrap()
        .remove("labels");
    let listed = rows_of(&[
        other,
        unlabelled,
        json!("text"),
        json!(null),
        json!(7),
        json!({}),
    ]);
    assert!(listed.is_empty());
}

#[test]
fn hostile_metadata_never_panics_and_never_shows_a_guess() {
    let mut weird = record("ns", "web", 1, "deployed");
    weird["metadata"]["labels"]["version"] = json!("99999999999999999999999");
    weird["metadata"]["labels"]["status"] = json!("Deployed\u{202e}<b>");
    let mut typed = record("ns", "typed", 1, "deployed");
    typed["metadata"]["labels"]["version"] = json!(3);
    typed["metadata"]["labels"]["status"] = json!(["deployed"]);
    typed["metadata"]["labels"]["name"] = json!({"x": 1});
    let mut empty = record("ns", "empty", 1, "deployed");
    empty["metadata"]["labels"]["version"] = json!("");
    empty["metadata"]["labels"]["status"] = json!("");
    let mut longname = record("ns", "web", 1, "deployed");
    longname["metadata"]["name"] = json!("x".repeat(400));
    let listed = rows_of(&[weird, typed, empty, longname]);
    // "web" (hostile version and status), "typed" and "empty" are rows with the unknowns as "—" / none;
    // the record whose own name is too long is not a record at all.
    let by_name = |name: &str| {
        listed
            .iter()
            .find(|r| r.name.as_deref() == Some(name))
            .unwrap()
    };
    assert_eq!(by_name("web").ready.as_deref(), Some("—"));
    assert_eq!(by_name("web").status, None);
    assert_eq!(by_name("typed").ready.as_deref(), Some("—"));
    assert_eq!(by_name("typed").status, None);
    assert_eq!(by_name("empty").ready.as_deref(), Some("—"));
    assert_eq!(by_name("empty").status, None);
    assert_eq!(listed.len(), 3);
}

#[test]
fn a_release_name_missing_from_the_labels_comes_from_the_record_name_or_stays_alone() {
    let mut unlabelled = record("ns", "web", 4, "deployed");
    unlabelled["metadata"]["labels"]
        .as_object_mut()
        .unwrap()
        .remove("name");
    let mut nameless = record("ns", "ignored", 1, "deployed");
    nameless["metadata"]["labels"]
        .as_object_mut()
        .unwrap()
        .remove("name");
    nameless["metadata"]["name"] = json!("not-a-helm-name");
    let mut twin = nameless.clone();
    twin["metadata"]["name"] = json!("another-odd-name");
    twin["metadata"]["uid"] = json!("uid-twin");
    let listed = rows_of(&[unlabelled, nameless, twin]);
    assert_eq!(listed.len(), 3);
    assert!(
        listed
            .iter()
            .any(|r| r.name.as_deref() == Some("web") && r.ready.as_deref() == Some("4"))
    );
    // Two records whose release is unknown are never merged into one.
    assert!(
        listed
            .iter()
            .any(|r| r.name.as_deref() == Some("not-a-helm-name"))
    );
    assert!(
        listed
            .iter()
            .any(|r| r.name.as_deref() == Some("another-odd-name"))
    );
}

#[test]
fn a_row_without_identity_is_shown_but_cannot_be_opened() {
    let mut no_uid = record("ns", "web", 1, "deployed");
    no_uid["metadata"].as_object_mut().unwrap().remove("uid");
    let mut no_namespace = record("ns", "db", 1, "deployed");
    no_namespace["metadata"]
        .as_object_mut()
        .unwrap()
        .remove("namespace");
    let listed = rows_of(&[no_uid, no_namespace]);
    assert_eq!(listed.len(), 2);
    assert!(listed.iter().all(|row| row.reference.is_none()));
    assert!(
        rows("", &[record("ns", "web", 1, "deployed")], NOW)[0]
            .reference
            .is_none()
    );
}

#[test]
fn the_age_is_that_of_the_latest_revision() {
    let listed = rows_of(&[
        record("ns", "web", 1, "superseded"),
        record("ns", "web", 2, "deployed"),
    ]);
    // revision 2 was created at 11:02:00; the clock is 12:00:00
    assert_eq!(listed[0].age_seconds, Some(58 * 60));
    let mut undated = record("ns", "web", 1, "deployed");
    undated["metadata"]
        .as_object_mut()
        .unwrap()
        .remove("creationTimestamp");
    assert_eq!(rows_of(&[undated])[0].age_seconds, None);
}

#[test]
fn the_records_of_a_release_are_told_from_the_name_and_the_labels() {
    assert_eq!(
        release_from_secret_name("sh.helm.release.v1.web.v3"),
        Some("web")
    );
    assert_eq!(
        release_from_secret_name("sh.helm.release.v1.my.app.v12"),
        Some("my.app")
    );
    for bad in [
        "sh.helm.release.v1.web",
        "sh.helm.release.v1.web.v",
        "sh.helm.release.v1.web.vx",
        "sh.helm.release.v1..v1",
        "sh.helm.release.v2.web.v1",
        "web.v1",
        "",
    ] {
        assert_eq!(release_from_secret_name(bad), None, "{bad}");
    }
    assert!(valid_release_name("a"));
    assert!(valid_release_name(&"a".repeat(53)));
    assert!(!valid_release_name(&"a".repeat(54)));
    for bad in ["", "-a", "a-", "A", "a_b", "a b", "a\n"] {
        assert!(!valid_release_name(bad), "{bad:?}");
    }
    assert_eq!(revision_number("0"), Some(0));
    assert_eq!(revision_number("123456789"), Some(123_456_789));
    for bad in ["", "1234567890", "-1", "1.5", "x", "１"] {
        assert_eq!(revision_number(bad), None, "{bad:?}");
    }
    assert_eq!(status_text("pending-upgrade"), Some("pending-upgrade"));
    for bad in ["", "Deployed", "-x", "a_b", "x y", &"a".repeat(33)] {
        assert_eq!(status_text(bad), None, "{bad:?}");
    }
}

#[test]
fn what_is_a_helm_record_and_what_is_the_payload() {
    assert!(is_release_object(
        &json!({"kind": "Secret", "type": RELEASE_TYPE})
    ));
    assert!(is_release_object(&json!({"type": RELEASE_TYPE})));
    assert!(is_release_object(
        &json!({"kind": "Secret", "type": "Opaque", "metadata": {"labels": {"owner": "helm"}}})
    ));
    // The legacy storage driver records releases in ConfigMaps with the same labels.
    assert!(is_release_object(
        &json!({"kind": "ConfigMap", "metadata": {"labels": {"owner": "helm"}}})
    ));
    for other in [
        json!({"kind": "Secret", "type": "Opaque"}),
        json!({"kind": "Secret", "metadata": {"labels": {"owner": "someone"}}}),
        json!({"kind": "Pod", "metadata": {"labels": {"owner": "helm"}}}),
        json!({"kind": "ConfigMap", "type": RELEASE_TYPE}),
        json!({"kind": "Secret", "type": ["x"], "metadata": {"labels": {"owner": 1}}}),
        json!("Secret"),
        json!(null),
    ] {
        assert!(!is_release_object(&other), "{other}");
    }
    let cleaned = without_payload(json!({
        "kind": "Secret", "type": RELEASE_TYPE, "metadata": {"name": "n"},
        "data": {"release": PAYLOAD}, "stringData": {"release": PAYLOAD}, "binaryData": {"release": PAYLOAD}
    }));
    assert_eq!(
        cleaned,
        json!({"kind": "Secret", "type": RELEASE_TYPE, "metadata": {"name": "n"}})
    );
    assert!(!cleaned.to_string().contains(PAYLOAD));
    assert_eq!(without_payload(json!("text")), json!("text"));
}

#[test]
fn only_the_release_reference_is_a_release() {
    let mut reference = ResourceRef {
        connection_id: "c".into(),
        group: String::new(),
        version: "v1".into(),
        resource: "helmreleases".into(),
        namespace: Some("ns".into()),
        name: "sh.helm.release.v1.web.v1".into(),
        uid: "u".into(),
    };
    assert!(is_release_reference(&reference));
    reference.resource = "secrets".into();
    assert!(!is_release_reference(&reference));
    reference.resource = "helmreleases".into();
    reference.group = "helm.sh".into();
    assert!(!is_release_reference(&reference));
}
