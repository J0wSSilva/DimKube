use super::*;
use serde_json::json;

fn target(kind: Kind) -> ResourceRef {
    let gvk = kind.gvk();
    ResourceRef {
        connection_id: "connection".into(),
        group: gvk.group,
        version: gvk.version,
        resource: kind.plural().into(),
        namespace: (!kind.cluster_scoped()).then(|| "team".into()),
        name: "web".into(),
        uid: "uid-1".into(),
    }
}

fn object(kind: Kind, extra: Value) -> Value {
    let gvk = kind.gvk();
    let target = target(kind);
    let mut value = json!({
        "apiVersion": if gvk.group.is_empty() { gvk.version.clone() } else { format!("{}/{}", gvk.group, gvk.version) },
        "kind": gvk.kind,
        "metadata": {"name": "web", "namespace": target.namespace, "uid": "uid-1",
            "resourceVersion": "100", "labels": {"app": "web"}},
    });
    if value["metadata"]["namespace"].is_null() {
        value["metadata"]
            .as_object_mut()
            .unwrap()
            .remove("namespace");
    }
    for (key, item) in extra.as_object().unwrap() {
        value[key] = item.clone();
    }
    value
}

fn yaml(value: &Value) -> String {
    serde_saphyr::to_string(value).unwrap()
}

fn deployment() -> Value {
    object(
        Kind::Deployments,
        json!({"spec": {"replicas": 2, "paused": false, "template": {"spec": {"containers": [
            {"name": "web", "image": "web:1"}]}}}, "status": {"readyReplicas": 2}}),
    )
}

fn prepared(kind: Kind, original: &Value, patch: &Value, strategy: PatchStrategy) -> Prepared {
    prepare(&target(kind), &yaml(original), &yaml(patch), strategy).unwrap()
}

fn merge(patch: Value) -> Prepared {
    prepared(
        Kind::Deployments,
        &deployment(),
        &patch,
        PatchStrategy::Merge,
    )
}

fn codes(prepared: &Prepared, severity: &str) -> Vec<&'static str> {
    prepared
        .review
        .issues
        .iter()
        .filter(|issue| issue.severity == severity)
        .map(|issue| issue.code)
        .collect()
}

fn paths(prepared: &Prepared) -> Vec<(&str, &str)> {
    prepared
        .review
        .changes
        .iter()
        .map(|change| (change.path.as_str(), change.op))
        .collect()
}

#[test]
fn a_patch_lists_what_each_field_does_against_the_loaded_object() {
    let result =
        merge(json!({"spec": {"replicas": 5, "paused": false, "revisionHistoryLimit": 3}}));
    assert!(result.review.valid, "{:?}", result.review);
    assert!(result.review.changed);
    // `paused` already holds false: it is not a change.
    assert_eq!(
        paths(&result),
        [
            ("spec.replicas", "changed"),
            ("spec.revisionHistoryLimit", "added")
        ]
    );
    let replicas = &result.review.changes[0];
    assert_eq!(replicas.before.as_deref(), Some("2"));
    assert_eq!(replicas.after.as_deref(), Some("5"));
    assert!(!replicas.ignored && !replicas.masked);
    let added = &result.review.changes[1];
    assert_eq!(added.before, None);
    assert_eq!(added.after.as_deref(), Some("3"));
}

#[test]
fn a_null_removes_a_field_and_a_null_on_an_absent_one_changes_nothing() {
    let result = merge(json!({"metadata": {"labels": {"app": null, "tier": null}}}));
    assert!(result.review.valid);
    assert_eq!(paths(&result), [("metadata.labels.app", "removed")]);
    assert_eq!(result.review.changes[0].before.as_deref(), Some("\"web\""));
    assert_eq!(result.review.changes[0].after, None);
    let nothing = merge(json!({"spec": {"revisionHistoryLimit": null}}));
    assert!(nothing.review.valid);
    assert!(!nothing.review.changed);
    assert!(nothing.review.changes.is_empty());
}

#[test]
fn a_patch_that_changes_nothing_is_valid_but_has_nothing_to_send() {
    for patch in [
        json!({}),
        json!({"spec": {}}),
        json!({"spec": {"replicas": 2}}),
    ] {
        let result = merge(patch.clone());
        assert!(result.review.valid, "{patch}");
        assert!(!result.review.changed, "{patch}");
        assert!(result.review.changes.is_empty(), "{patch}");
    }
}

#[test]
fn a_list_is_one_field_and_the_review_says_who_decides_how_it_merges() {
    let patch = json!({"spec": {"template": {"spec": {"containers": [
        {"name": "web", "image": "web:2"}]}}}});
    let merged = merge(patch.clone());
    assert_eq!(
        paths(&merged),
        [("spec.template.spec.containers", "changed")]
    );
    assert!(
        merged.review.changes[0]
            .before
            .as_deref()
            .unwrap()
            .contains("web:1")
    );
    assert!(
        merged.review.changes[0]
            .after
            .as_deref()
            .unwrap()
            .contains("web:2")
    );
    assert_eq!(codes(&merged, "warning"), ["list-merge"]);
    assert!(
        merged.review.issues[0]
            .message
            .contains("substitui a lista inteira")
    );
    let strategic = prepared(
        Kind::Deployments,
        &deployment(),
        &patch,
        PatchStrategy::Strategic,
    );
    assert!(strategic.review.valid);
    assert_eq!(codes(&strategic, "warning"), ["list-merge"]);
    assert!(strategic.review.issues[0].message.contains("dry-run"));
}

#[test]
fn an_object_over_a_scalar_is_one_change_of_that_field() {
    let result = merge(json!({"spec": {"paused": {"by": "me"}}}));
    assert_eq!(paths(&result), [("spec.paused", "changed")]);
    assert_eq!(result.review.changes[0].before.as_deref(), Some("false"));
}

#[test]
fn the_loaded_version_travels_in_the_patch_as_the_precondition() {
    let result = merge(json!({"spec": {"replicas": 5}}));
    let body = result.body.unwrap();
    assert_eq!(body["metadata"]["resourceVersion"], "100");
    assert_eq!(body["spec"]["replicas"], 5);
    assert_eq!(result.version.as_deref(), Some("100"));
    assert_eq!(result.catalog, Some(Kind::Deployments));
    // The patch had no metadata of its own: it is created for the precondition.
    assert_eq!(body.as_object().unwrap().len(), 2);
    // A patch with metadata keeps its fields next to the precondition.
    let labelled = merge(json!({"metadata": {"labels": {"tier": "front"}}}));
    let body = labelled.body.unwrap();
    assert_eq!(body["metadata"]["labels"]["tier"], "front");
    assert_eq!(body["metadata"]["resourceVersion"], "100");
}

#[test]
fn the_patch_never_names_another_identity_nor_the_precondition() {
    for (patch, expected) in [
        (json!({"kind": "StatefulSet"}), vec!["identity"]),
        (json!({"apiVersion": "apps/v2"}), vec!["identity"]),
        (json!({"metadata": {"name": "other"}}), vec!["identity"]),
        (
            json!({"metadata": {"namespace": "other"}}),
            vec!["identity"],
        ),
        (json!({"metadata": {"uid": "uid-2"}}), vec!["identity"]),
        (
            json!({"metadata": {"resourceVersion": "100"}}),
            vec!["resource-version"],
        ),
        (
            json!({"metadata": {"managedFields": [], "generation": 9}}),
            vec!["server-managed", "server-managed"],
        ),
        (json!({"status": {"readyReplicas": 9}}), vec!["status"]),
        (json!({"metadata": "x"}), vec!["not-map"]),
    ] {
        let result = merge(patch.clone());
        assert_eq!(codes(&result, "error"), expected, "{patch}");
        assert!(!result.review.valid, "{patch}");
        assert!(!result.review.changed, "{patch}");
        assert!(result.body.is_none(), "{patch}");
    }
    // The same identity is accepted.
    let same = merge(json!({"kind": "Deployment", "apiVersion": "apps/v1",
        "metadata": {"name": "web", "namespace": "team", "uid": "uid-1"},
        "spec": {"replicas": 3}}));
    assert!(same.review.valid, "{:?}", same.review);
    assert_eq!(paths(&same), [("spec.replicas", "changed")]);
}

#[test]
fn strategic_directives_are_not_sent_from_here() {
    for patch in [
        json!({"spec": {"template": {"spec": {"containers": [{"name": "web", "$patch": "delete"}]}}}}),
        json!({"spec": {"$retainKeys": ["replicas"], "replicas": 1}}),
        json!({"metadata": {"labels": {"$deleteFromPrimitiveList/x": ["a"]}}}),
    ] {
        for strategy in [PatchStrategy::Merge, PatchStrategy::Strategic] {
            let result = prepared(Kind::Deployments, &deployment(), &patch, strategy);
            assert!(codes(&result, "error").contains(&"directive"), "{patch}");
            assert!(result.body.is_none());
        }
    }
}

#[test]
fn custom_resources_and_crds_take_only_a_merge_patch() {
    let custom_ref = ResourceRef {
        connection_id: "connection".into(),
        group: "stable.example.com".into(),
        version: "v1".into(),
        resource: "crontabs".into(),
        namespace: Some("team".into()),
        name: "web".into(),
        uid: "uid-1".into(),
    };
    let original = json!({"apiVersion": "stable.example.com/v1", "kind": "CronTab",
        "metadata": {"name": "web", "namespace": "team", "uid": "uid-1", "resourceVersion": "7"},
        "spec": {"cronSpec": "* * * * */5"}});
    let patch = json!({"spec": {"cronSpec": "0 * * * *"}});
    let merged = prepare(
        &custom_ref,
        &yaml(&original),
        &yaml(&patch),
        PatchStrategy::Merge,
    )
    .unwrap();
    assert!(merged.review.valid, "{:?}", merged.review);
    assert_eq!(merged.catalog, None);
    assert_eq!(merged.body.unwrap()["metadata"]["resourceVersion"], "7");
    let strategic = prepare(
        &custom_ref,
        &yaml(&original),
        &yaml(&patch),
        PatchStrategy::Strategic,
    )
    .unwrap();
    assert_eq!(codes(&strategic, "error"), ["strategic-unsupported"]);
    assert!(strategic.body.is_none());

    let crd = object(
        Kind::Customresourcedefinitions,
        json!({"spec": {"group": "a.example.com"}}),
    );
    let strategic = prepared(
        Kind::Customresourcedefinitions,
        &crd,
        &json!({"spec": {"group": "b.example.com"}}),
        PatchStrategy::Strategic,
    );
    assert_eq!(codes(&strategic, "error"), ["strategic-unsupported"]);
}

#[test]
fn a_secret_patch_never_shows_a_value() {
    let original = object(
        Kind::Secrets,
        json!({"type": "Opaque", "data": {"password": "T0xELVRPUFNFQ1JFVA=="}}),
    );
    let patch = json!({"metadata": {"annotations": {"note": "TOPSECRET-note"}},
        "data": {"password": "TkVXLVRPUFNFQ1JFVA==", "old": null},
        "stringData": {"token": "TOPSECRET-string"}});
    let result = prepared(Kind::Secrets, &original, &patch, PatchStrategy::Strategic);
    assert!(result.review.valid, "{:?}", result.review);
    assert!(result.review.sensitive);
    assert!(codes(&result, "warning").contains(&"string-data"));
    let shown = serde_json::to_string(&result.review).unwrap();
    for secret in ["TOPSECRET", "TkVXLVRPUFNFQ1JFVA", "T0xELVRPUFNFQ1JFVA"] {
        assert!(!shown.contains(secret), "{secret} leaked: {shown}");
    }
    assert!(
        result
            .review
            .changes
            .iter()
            .all(|change| change.masked && change.before.is_none() && change.after.is_none())
    );
    assert_eq!(
        paths(&result),
        [
            ("data.password", "changed"),
            ("metadata.annotations.note", "added"),
            ("stringData.token", "added")
        ]
    );
    // The body that is sent has the values: it is what is stored.
    assert_eq!(
        result.body.unwrap()["stringData"]["token"],
        "TOPSECRET-string"
    );
}

#[test]
fn a_secret_patch_with_bad_data_or_syntax_does_not_echo_the_text() {
    let original = object(Kind::Secrets, json!({"data": {"password": "T0xE"}}));
    let result = prepared(
        Kind::Secrets,
        &original,
        &json!({"data": {"password": "TOPSECRET not base64!"}}),
        PatchStrategy::Merge,
    );
    assert_eq!(codes(&result, "error"), ["base64"]);
    assert!(
        !serde_json::to_string(&result.review)
            .unwrap()
            .contains("TOPSECRET")
    );
    let broken = prepare(
        &target(Kind::Secrets),
        &yaml(&original),
        "data: [TOPSECRET\n",
        PatchStrategy::Merge,
    )
    .unwrap();
    assert_eq!(codes(&broken, "error"), ["syntax"]);
    assert_eq!(broken.review.issues[0].message, "YAML inválido.");
    assert!(
        !serde_json::to_string(&broken.review)
            .unwrap()
            .contains("TOPSECRET")
    );
}

#[test]
fn map_values_are_text_or_null() {
    let original = object(Kind::Configmaps, json!({"data": {"a": "1"}}));
    let bad = prepared(
        Kind::Configmaps,
        &original,
        &json!({"data": {"a": 2, "b": ["x"]}, "metadata": {"labels": "x"}}),
        PatchStrategy::Merge,
    );
    assert_eq!(
        codes(&bad, "error"),
        ["not-map", "not-string", "not-string"]
    );
    let good = prepared(
        Kind::Configmaps,
        &original,
        &json!({"data": {"a": null, "b": "2"}, "binaryData": {"c": "eA=="}}),
        PatchStrategy::Merge,
    );
    assert!(good.review.valid, "{:?}", good.review);
    assert_eq!(
        paths(&good),
        [
            ("binaryData.c", "added"),
            ("data.a", "removed"),
            ("data.b", "added")
        ]
    );
    let not_base64 = prepared(
        Kind::Configmaps,
        &original,
        &json!({"binaryData": {"c": "***"}}),
        PatchStrategy::Merge,
    );
    assert_eq!(codes(&not_base64, "error"), ["base64"]);
}

#[test]
fn the_known_refusals_of_the_cluster_are_warned_before_sending() {
    let original = object(
        Kind::Configmaps,
        json!({"immutable": true, "data": {"a": "1"}}),
    );
    let result = prepared(
        Kind::Configmaps,
        &original,
        &json!({"data": {"a": "2"}}),
        PatchStrategy::Merge,
    );
    assert!(result.review.valid);
    assert_eq!(codes(&result, "warning"), ["immutable"]);
    let pod = object(
        Kind::Pods,
        json!({"spec": {"nodeName": "n1", "containers": []}}),
    );
    let result = prepared(
        Kind::Pods,
        &pod,
        &json!({"spec": {"nodeName": "n2"}}),
        PatchStrategy::Merge,
    );
    assert_eq!(codes(&result, "warning"), ["pod-immutable"]);
}

#[test]
fn text_the_parser_must_not_see_is_refused_as_an_issue() {
    for (text, code) in [
        ("  \n".to_string(), "empty"),
        ("spec: 1\u{0}".to_string(), "control-character"),
        ("spec: \u{202e}".to_string(), "spoofing-character"),
        ("- a\n".to_string(), "not-object"),
        ("spec: [".to_string(), "syntax"),
        ("a: 1\n---\nb: 2\n".to_string(), "multiple-documents"),
        ("x".repeat(resource_edit::MAX_YAML_BYTES + 1), "too-large"),
    ] {
        let result = prepare(
            &target(Kind::Deployments),
            &yaml(&deployment()),
            &text,
            PatchStrategy::Merge,
        )
        .unwrap();
        assert_eq!(codes(&result, "error"), [code]);
        assert!(!result.review.valid && !result.review.changed);
        assert!(result.body.is_none() && result.version.is_none());
    }
}

#[test]
fn the_loaded_object_must_be_the_target_and_carry_a_version() {
    let patch = yaml(&json!({"spec": {"replicas": 5}}));
    let mut no_version = deployment();
    no_version["metadata"]
        .as_object_mut()
        .unwrap()
        .remove("resourceVersion");
    assert!(
        prepare(
            &target(Kind::Deployments),
            &yaml(&no_version),
            &patch,
            PatchStrategy::Merge
        )
        .is_err()
    );
    let mut other = deployment();
    other["metadata"]["uid"] = json!("uid-2");
    assert!(
        prepare(
            &target(Kind::Deployments),
            &yaml(&other),
            &patch,
            PatchStrategy::Merge
        )
        .is_err()
    );
    assert!(
        prepare(
            &target(Kind::Deployments),
            "not: [",
            &patch,
            PatchStrategy::Merge
        )
        .is_err()
    );
    assert!(
        prepare(
            &target(Kind::Deployments),
            &"x".repeat(resource_edit::MAX_YAML_BYTES + 1),
            &patch,
            PatchStrategy::Merge
        )
        .is_err()
    );
    let mut bad_reference = target(Kind::Deployments);
    bad_reference.uid.clear();
    assert!(
        prepare(
            &bad_reference,
            &yaml(&deployment()),
            &patch,
            PatchStrategy::Merge
        )
        .is_err()
    );
}

#[test]
fn a_long_value_and_many_fields_are_bounded() {
    let long = "x".repeat(VALUE_LIMIT * 2);
    let result = merge(json!({"metadata": {"annotations": {"a": long}}}));
    let after = result.review.changes[0].after.as_deref().unwrap();
    assert!(after.ends_with('…'));
    assert!(after.chars().count() <= VALUE_LIMIT + 1);
    let mut labels = serde_json::Map::new();
    for index in 0..(MAX_CHANGES + 5) {
        labels.insert(format!("k{index:04}"), json!("v"));
    }
    let many = merge(json!({"metadata": {"labels": labels}}));
    assert!(many.review.valid);
    assert!(many.review.changes_truncated);
    assert_eq!(many.review.changes.len(), MAX_CHANGES);
}

#[test]
fn the_strategy_arrives_as_a_word_and_nothing_else() {
    assert_eq!(
        serde_json::from_str::<PatchStrategy>("\"merge\"").unwrap(),
        PatchStrategy::Merge
    );
    assert_eq!(
        serde_json::from_str::<PatchStrategy>("\"strategic\"").unwrap(),
        PatchStrategy::Strategic
    );
    for bad in ["\"json\"", "\"Merge\"", "\"apply\"", "1", "null"] {
        assert!(serde_json::from_str::<PatchStrategy>(bad).is_err(), "{bad}");
    }
    assert_eq!(PatchStrategy::Merge.send_as(), Strategy::Merge);
    assert_eq!(PatchStrategy::Strategic.send_as(), Strategy::Strategic);
}
