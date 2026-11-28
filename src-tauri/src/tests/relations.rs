use super::*;
use serde_json::json;

fn labels(value: Value) -> Selection {
    selector(&value)
}

#[test]
fn match_labels_become_a_sorted_equality_selector() {
    assert_eq!(
        labels(json!({"matchLabels": {"tier": "api", "app": "web"}})),
        Selection::Labels("app=web,tier=api".into())
    );
    assert_eq!(
        labels(json!({"matchLabels": {"example.com/key": "", "a_b": "v-1.0"}})),
        Selection::Labels("a_b=v-1.0,example.com/key=".into())
    );
}

#[test]
fn match_expressions_use_the_set_based_grammar() {
    assert_eq!(
        labels(json!({
            "matchLabels": {"app": "web"},
            "matchExpressions": [
                {"key": "tier", "operator": "In", "values": ["api", "worker"]},
                {"key": "env", "operator": "NotIn", "values": ["dev"]},
                {"key": "canary", "operator": "Exists"},
                {"key": "legacy", "operator": "DoesNotExist", "values": []},
            ]
        })),
        Selection::Labels("app=web,tier in (api,worker),env notin (dev),canary,!legacy".into())
    );
}

#[test]
fn an_empty_selector_selects_everything_in_the_namespace() {
    for empty in [
        json!({}),
        json!({"matchLabels": {}}),
        json!({"matchExpressions": []}),
        json!({"matchLabels": null, "matchExpressions": null}),
    ] {
        assert_eq!(selector(&empty), Selection::All, "{empty}");
    }
}

#[test]
fn selectors_that_could_inject_terms_or_are_malformed_are_invalid() {
    for invalid in [
        json!(null),
        json!("app=web"),
        json!([]),
        json!({"matchLabel": {"app": "web"}}),
        json!({"matchLabels": "app=web"}),
        json!({"matchLabels": {"app": 1}}),
        json!({"matchLabels": {"app": "a,b"}}),
        json!({"matchLabels": {"app": "a=b"}}),
        json!({"matchLabels": {"app": "x y"}}),
        json!({"matchLabels": {"app": "a\nb"}}),
        json!({"matchLabels": {"a,b": "c"}}),
        json!({"matchLabels": {"a b": "c"}}),
        json!({"matchLabels": {"": "c"}}),
        json!({"matchLabels": {"app": "x".repeat(64)}}),
        json!({"matchExpressions": {}}),
        json!({"matchExpressions": [1]}),
        json!({"matchExpressions": [{"operator": "In", "values": ["a"]}]}),
        json!({"matchExpressions": [{"key": "k", "operator": "In"}]}),
        json!({"matchExpressions": [{"key": "k", "operator": "In", "values": []}]}),
        json!({"matchExpressions": [{"key": "k", "operator": "In", "values": ["a,b"]}]}),
        json!({"matchExpressions": [{"key": "k", "operator": "In", "values": "a"}]}),
        json!({"matchExpressions": [{"key": "k", "operator": "Exists", "values": ["a"]}]}),
        json!({"matchExpressions": [{"key": "k", "operator": "Gt", "values": ["1"]}]}),
        json!({"matchExpressions": [{"key": "k", "operator": "in", "values": ["a"]}]}),
        json!({"matchExpressions": [{"key": "k)", "operator": "Exists"}]}),
    ] {
        assert_eq!(selector(&invalid), Selection::Invalid, "{invalid}");
    }
}

#[test]
fn a_service_selector_is_a_plain_label_map_and_empty_selects_nothing() {
    assert_eq!(service_selector(None), None);
    assert_eq!(service_selector(Some(&json!(null))), None);
    assert_eq!(service_selector(Some(&json!({}))), None);
    assert_eq!(
        service_selector(Some(&json!({"app": "web", "tier": "api"}))),
        Some(Selection::Labels("app=web,tier=api".into()))
    );
    for invalid in [
        json!("app=web"),
        json!(["a"]),
        json!({"app": 1}),
        json!({"app": "a,b"}),
    ] {
        assert_eq!(
            service_selector(Some(&invalid)),
            Some(Selection::Invalid),
            "{invalid}"
        );
    }
}

#[test]
fn ownership_is_decided_by_uid_and_reports_the_controller_flag() {
    let item = json!({"metadata": {"ownerReferences": [
        {"uid": "other", "controller": true},
        {"uid": "parent", "controller": false},
    ]}});
    assert_eq!(owned_by(&item, "parent"), Some(false));
    assert_eq!(owned_by(&item, "other"), Some(true));
    assert_eq!(owned_by(&item, "stranger"), None);
    let controller =
        json!({"metadata": {"ownerReferences": [{"uid": "parent", "controller": true}]}});
    assert_eq!(owned_by(&controller, "parent"), Some(true));
    // A name that resembles the parent, no owner list or a malformed one never counts.
    for item in [
        json!({"metadata": {"name": "parent"}}),
        json!({"metadata": {"ownerReferences": "parent"}}),
        json!({"metadata": {"ownerReferences": [{"name": "parent"}]}}),
        json!({"metadata": {"ownerReferences": [{"uid": 1}]}}),
        json!({}),
    ] {
        assert_eq!(owned_by(&item, "parent"), None, "{item}");
    }
}

fn target(namespace: Option<&str>) -> ResourceRef {
    ResourceRef {
        connection_id: "conn".into(),
        group: "apps".into(),
        version: "v1".into(),
        resource: "deployments".into(),
        namespace: namespace.map(str::to_string),
        name: "web".into(),
        uid: "dep-uid".into(),
    }
}

#[test]
fn a_listed_object_becomes_an_openable_relation_only_with_a_complete_identity() {
    let pod = |metadata: Value| json!({"metadata": metadata});
    let found = kind_relation(
        &target(Some("team-a")),
        Kind::Pods,
        &pod(json!({"name": "web-1", "namespace": "team-a", "uid": "pod-uid"})),
        "spec.selector",
        false,
    )
    .unwrap();
    assert_eq!(found.kind, "Pod");
    assert_eq!(found.state, Link::Found);
    assert_eq!(found.via, "spec.selector");
    let reference = found.reference.unwrap();
    assert_eq!(
        (&*reference.group, &*reference.version, &*reference.resource),
        ("", "v1", "pods")
    );
    assert_eq!(reference.namespace.as_deref(), Some("team-a"));
    assert_eq!(reference.connection_id, "conn");
    for metadata in [
        json!({"namespace": "team-a", "uid": "pod-uid"}),
        json!({"name": "web-1", "namespace": "team-a"}),
        json!({"name": "web-1", "uid": "pod-uid"}),
        json!({"name": "web-1", "namespace": "team-a", "uid": "uid,x=1"}),
        json!({"name": "web\n1", "namespace": "team-a", "uid": "pod-uid"}),
        json!({"name": "", "namespace": "team-a", "uid": "pod-uid"}),
        json!({"name": "x".repeat(254), "namespace": "team-a", "uid": "pod-uid"}),
    ] {
        assert!(
            kind_relation(
                &target(Some("team-a")),
                Kind::Pods,
                &pod(metadata.clone()),
                "v",
                false
            )
            .is_none(),
            "{metadata}"
        );
    }
    // A cluster-scoped kind carries no namespace.
    let node = kind_relation(
        &target(None),
        Kind::Nodes,
        &json!({"metadata": {"name": "n1", "uid": "node-uid"}}),
        "x",
        false,
    )
    .unwrap();
    assert_eq!(node.namespace, None);
    assert_eq!(node.reference.unwrap().namespace, None);
}

#[test]
fn declared_api_versions_and_kinds_are_bounded_names() {
    for api_version in ["v1", "apps/v1", "example.com/v1beta1", "a.b.c/v2alpha1"] {
        assert!(api_version_ok(api_version), "{api_version}");
    }
    for api_version in [
        "",
        "a/b/c",
        "apps/v1\n",
        "apps v1",
        "../v1",
        "a?b",
        &"a".repeat(318),
    ] {
        assert!(!api_version_ok(api_version), "{api_version:?}");
    }
    for kind in ["Pod", "ReplicaSet", "CronJob"] {
        assert!(kind_ok(kind));
    }
    for kind in ["", "Pod ", "Pod/x", "Po-d", &"K".repeat(64)] {
        assert!(!kind_ok(kind), "{kind:?}");
    }
}

#[test]
fn wire_shape_names_states_and_sections_for_the_frontend() {
    let relations = Relations {
        reference: target(Some("team-a")),
        sections: vec![Section {
            items: vec![Relation {
                kind: "ReplicaSet".into(),
                name: "web-abc".into(),
                namespace: Some("team-a".into()),
                uid: Some("rs-uid".into()),
                state: Link::UidMismatch,
                via: "ownerReferences".into(),
                controller: true,
                reference: None,
            }],
            truncated: true,
            note: Some("nota".into()),
            error: None,
            denied: false,
            ..Section::new("owners")
        }],
    };
    let wire = serde_json::to_value(&relations).unwrap();
    assert_eq!(wire["sections"][0]["id"], "owners");
    assert_eq!(wire["sections"][0]["truncated"], true);
    assert_eq!(wire["sections"][0]["items"][0]["state"], "uid-mismatch");
    assert_eq!(wire["sections"][0]["items"][0]["controller"], true);
    assert_eq!(wire["reference"]["resource"], "deployments");
    for (state, text) in [
        (Link::Found, "found"),
        (Link::Missing, "missing"),
        (Link::Denied, "denied"),
        (Link::Unavailable, "unavailable"),
        (Link::Skipped, "skipped"),
    ] {
        assert_eq!(serde_json::to_value(state).unwrap(), text);
    }
}

#[test]
fn relations_wire_contract_matches_the_frontend_fixture() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/relations.json"
    ))
    .unwrap();
    let reference: ResourceRef = serde_json::from_value(fixture["reference"].clone()).unwrap();
    assert_eq!(
        serde_json::to_value(&reference).unwrap(),
        fixture["reference"]
    );
    let relations = Relations {
        reference: reference.clone(),
        sections: vec![
            Section {
                items: vec![Relation {
                    kind: "Namespace".into(),
                    name: "gone".into(),
                    namespace: None,
                    uid: Some("old-uid".into()),
                    state: Link::UidMismatch,
                    via: "ownerReferences".into(),
                    controller: false,
                    reference: None,
                }],
                ..Section::new("owners")
            },
            Section {
                items: vec![Relation {
                    kind: "ReplicaSet".into(),
                    name: "web-abc".into(),
                    namespace: Some("team-a".into()),
                    uid: Some("rs-uid".into()),
                    state: Link::Found,
                    via: "ownerReferences".into(),
                    controller: true,
                    reference: Some(ResourceRef {
                        group: "apps".into(),
                        version: "v1".into(),
                        resource: "replicasets".into(),
                        name: "web-abc".into(),
                        uid: "rs-uid".into(),
                        ..reference.clone()
                    }),
                }],
                truncated: true,
                ..Section::new("owned")
            },
            Section {
                items: vec![
                    Relation {
                        kind: "ConfigMap".into(),
                        name: "web-config".into(),
                        namespace: Some("team-a".into()),
                        uid: Some("cm-uid".into()),
                        state: Link::Found,
                        via: "spec.volumes".into(),
                        controller: false,
                        reference: Some(ResourceRef {
                            group: String::new(),
                            version: "v1".into(),
                            resource: "configmaps".into(),
                            name: "web-config".into(),
                            uid: "cm-uid".into(),
                            ..reference.clone()
                        }),
                    },
                    Relation {
                        kind: "Secret".into(),
                        name: "web-tls".into(),
                        namespace: Some("team-a".into()),
                        uid: None,
                        state: Link::Skipped,
                        via: "spec.volumes".into(),
                        controller: false,
                        reference: None,
                    },
                ],
                ..Section::new("references")
            },
        ],
    };
    assert_eq!(
        serde_json::to_value(&relations).unwrap(),
        fixture["response"]
    );
}
