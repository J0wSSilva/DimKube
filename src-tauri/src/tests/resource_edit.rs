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
        json!({"spec": {"replicas": 2, "template": {"spec": {"containers": [
            {"name": "web", "image": "web:1"}, {"name": "side", "image": "side:1"}]}}},
            "status": {"readyReplicas": 2}}),
    )
}

fn review_of(kind: Kind, original: &Value, edited: &str) -> EditReview {
    review(&target(kind), &yaml(original), edited).unwrap()
}

fn codes(review: &EditReview, severity: &str) -> Vec<&'static str> {
    review
        .issues
        .iter()
        .filter(|issue| issue.severity == severity)
        .map(|issue| issue.code)
        .collect()
}

fn paths(review: &EditReview) -> Vec<(String, &'static str)> {
    review
        .changes
        .iter()
        .map(|change| (change.path.clone(), change.op))
        .collect()
}

#[test]
fn an_untouched_document_is_valid_and_has_no_changes() {
    let original = deployment();
    let review = review_of(Kind::Deployments, &original, &yaml(&original));
    assert!(review.valid);
    assert!(!review.changed);
    assert!(review.issues.is_empty());
    assert!(review.changes.is_empty());
    assert!(!review.sensitive);
}

#[test]
fn edits_are_listed_by_path_with_before_and_after() {
    let original = deployment();
    let mut edited = original.clone();
    edited["spec"]["replicas"] = json!(5);
    edited["spec"]["template"]["spec"]["containers"][0]["image"] = json!("web:2");
    edited["metadata"]["labels"]["tier"] = json!("front");
    edited["metadata"]["labels"]
        .as_object_mut()
        .unwrap()
        .remove("app");
    let review = review_of(Kind::Deployments, &original, &yaml(&edited));
    assert!(review.valid, "{:?}", review.issues);
    assert!(review.changed);
    assert_eq!(
        paths(&review),
        vec![
            ("metadata.labels.app".to_string(), "removed"),
            ("metadata.labels.tier".to_string(), "added"),
            ("spec.replicas".to_string(), "changed"),
            (
                "spec.template.spec.containers[name=web].image".to_string(),
                "changed"
            ),
        ]
    );
    let replicas = review
        .changes
        .iter()
        .find(|c| c.path == "spec.replicas")
        .unwrap();
    assert_eq!(replicas.before.as_deref(), Some("2"));
    assert_eq!(replicas.after.as_deref(), Some("5"));
    let image = review.changes.last().unwrap();
    assert_eq!(image.before.as_deref(), Some("\"web:1\""));
    assert_eq!(image.after.as_deref(), Some("\"web:2\""));
    assert!(review.changes.iter().all(|c| !c.masked && !c.ignored));
}

#[test]
fn named_lists_are_compared_by_name_so_an_insertion_does_not_rewrite_the_rest() {
    let original = deployment();
    let mut edited = original.clone();
    let containers = edited["spec"]["template"]["spec"]["containers"]
        .as_array_mut()
        .unwrap();
    containers.insert(0, json!({"name": "init-proxy", "image": "proxy:1"}));
    let review = review_of(Kind::Deployments, &original, &yaml(&edited));
    assert_eq!(
        paths(&review),
        vec![
            (
                "spec.template.spec.containers[name=init-proxy].image".to_string(),
                "added"
            ),
            (
                "spec.template.spec.containers[name=init-proxy].name".to_string(),
                "added"
            ),
        ]
    );
    // Unnamed lists fall back to the index.
    let original = object(
        Kind::Services,
        json!({"spec": {"ports": [{"port": 80}, {"port": 81}]}}),
    );
    let mut edited = original.clone();
    edited["spec"]["ports"][1]["port"] = json!(82);
    let review = review_of(Kind::Services, &original, &yaml(&edited));
    assert_eq!(
        paths(&review),
        vec![("spec.ports[1].port".to_string(), "changed")]
    );
}

#[test]
fn keys_that_are_not_plain_names_are_quoted_in_the_path() {
    let mut original = object(
        Kind::Configmaps,
        json!({"data": {"a.b": "1", "plain": "2"}}),
    );
    original["metadata"]["annotations"] = json!({"example.com/note": "x"});
    let mut edited = original.clone();
    edited["data"]["a.b"] = json!("9");
    edited["metadata"]["annotations"]["example.com/note"] = json!("y");
    let review = review_of(Kind::Configmaps, &original, &yaml(&edited));
    assert_eq!(
        paths(&review),
        vec![
            ("data[\"a.b\"]".to_string(), "changed"),
            (
                "metadata.annotations[\"example.com/note\"]".to_string(),
                "changed"
            ),
        ]
    );
}

#[test]
fn syntax_errors_are_reported_with_a_position_and_block_the_review() {
    let original = deployment();
    for (text, line) in [
        (
            "apiVersion: apps/v1\nkind: Deployment\nmetadata: [unterminated\n",
            3,
        ),
        ("a: b\n  c: d\n", 2),
        ("key: \"open\n", 1),
    ] {
        let review = review_of(Kind::Deployments, &original, text);
        assert!(!review.valid, "{text}");
        assert!(!review.changed);
        assert!(review.changes.is_empty());
        assert_eq!(review.issues.len(), 1, "{text}");
        let issue = &review.issues[0];
        assert_eq!((issue.severity, issue.code), ("error", "syntax"));
        assert!(
            issue.line.is_some_and(|l| l >= 1 && l <= line + 1),
            "{text}: {issue:?}"
        );
        assert!(issue.column.is_some());
        assert!(issue.message.starts_with("YAML inválido"));
    }
}

#[test]
fn empty_non_object_multiple_and_duplicate_documents_are_refused() {
    let original = deployment();
    let cases: [(&str, &str); 8] = [
        ("", "empty"),
        ("  \n\t\n", "empty"),
        ("# only a comment\n", "not-object"),
        ("- a\n- b\n", "not-object"),
        ("just text\n", "not-object"),
        ("null\n", "not-object"),
        ("a: 1\n---\nb: 2\n", "multiple-documents"),
        ("a: 1\na: 2\n", "syntax"),
    ];
    for (text, code) in cases {
        let review = review_of(Kind::Deployments, &original, text);
        assert!(!review.valid, "{text:?}");
        assert_eq!(
            codes(&review, "error").first().copied(),
            Some(code),
            "{text:?}"
        );
        assert!(review.changes.is_empty());
    }
    let review = review_of(Kind::Deployments, &original, "a: 1\n---\nb: 2\n");
    assert!(review.issues[0].message.contains("mais de um documento"));
    // Merge keys are not expanded behind the reviewer's back.
    let review = review_of(
        Kind::Deployments,
        &original,
        "base: &b\n  x: 1\nuse:\n  <<: *b\n",
    );
    assert!(!review.valid);
    // A key that is not text cannot be a field name.
    let review = review_of(Kind::Deployments, &original, "? [a, b]\n: 1\n");
    assert!(!review.valid);
}

#[test]
fn text_that_could_hide_or_reorder_content_is_refused_with_its_position() {
    let original = deployment();
    let base = yaml(&original);
    for (insert, code) in [
        ("\u{0}", "control-character"),
        ("\u{7}", "control-character"),
        ("\u{1b}[31m", "control-character"),
        ("\u{7f}", "control-character"),
        ("\u{85}", "control-character"),
        ("\u{feff}", "control-character"),
        ("\u{202e}", "spoofing-character"),
        ("\u{2066}", "spoofing-character"),
        ("\u{200f}", "spoofing-character"),
        ("\u{61c}", "spoofing-character"),
    ] {
        let text = format!("{base}# note {insert}\n");
        let review = review_of(Kind::Deployments, &original, &text);
        assert!(!review.valid, "{insert:?}");
        let issue = &review.issues[0];
        assert_eq!(issue.code, code, "{insert:?}");
        assert!(issue.line.is_some_and(|l| l > 1));
        assert!(issue.column.is_some());
    }
    // Tab, CRLF and ordinary non-ASCII text are fine.
    let mut edited = original.clone();
    edited["metadata"]["labels"]["owner"] = json!("équipe-é");
    let text = yaml(&edited).replace('\n', "\r\n");
    let review = review_of(Kind::Deployments, &original, &text);
    assert!(review.valid, "{:?}", review.issues);
    assert_eq!(
        paths(&review),
        vec![("metadata.labels.owner".to_string(), "added")]
    );
}

#[test]
fn size_and_complexity_are_bounded() {
    let original = deployment();
    let big = format!("a: \"{}\"\n", "x".repeat(MAX_YAML_BYTES));
    let refused = review_of(Kind::Deployments, &original, &big);
    assert_eq!(refused.issues[0].code, "too-large");
    // An original that is too large is not editable at all.
    let error = review(&target(Kind::Deployments), &big, "a: 1").unwrap_err();
    assert!(error.contains("1 MiB"));
    // Deep nesting.
    let deep = format!("{}1{}", "[".repeat(200), "]".repeat(200));
    let review = review_of(Kind::Deployments, &original, &format!("a: {deep}\n"));
    assert!(!review.valid);
    assert_eq!(review.issues[0].code, "syntax");
    // Alias expansion bombs stop at the budget, quickly.
    let mut bomb = String::from("l0: &l0 [x,x,x,x,x,x,x,x,x,x]\n");
    for level in 1..10 {
        let previous = level - 1;
        bomb.push_str(&format!(
            "l{level}: &l{level} [*l{previous},*l{previous},*l{previous},*l{previous},*l{previous},*l{previous},*l{previous},*l{previous},*l{previous},*l{previous}]\n"
        ));
    }
    let started = std::time::Instant::now();
    let review = review_of(Kind::Deployments, &original, &bomb);
    assert!(!review.valid);
    assert!(started.elapsed() < Duration::from_secs(5));
    // Many documents.
    let review = review_of(Kind::Deployments, &original, &"a: 1\n---\n".repeat(50));
    assert!(!review.valid);
}

#[test]
fn many_changes_are_capped_but_still_count_as_changed() {
    let original = object(Kind::Configmaps, json!({"data": {}}));
    let mut edited = original.clone();
    for index in 0..(MAX_CHANGES + 100) {
        edited["data"][format!("k{index:04}")] = json!("v");
    }
    let review = review_of(Kind::Configmaps, &original, &yaml(&edited));
    assert!(review.valid, "{:?}", review.issues);
    assert!(review.changed);
    assert!(review.changes_truncated);
    assert_eq!(review.changes.len(), MAX_CHANGES);
}

#[test]
fn long_values_are_cut_in_the_listing_on_a_character_boundary() {
    let original = object(Kind::Configmaps, json!({"data": {"note": "a"}}));
    let mut edited = original.clone();
    edited["data"]["note"] = json!("é".repeat(VALUE_LIMIT * 2));
    let review = review_of(Kind::Configmaps, &original, &yaml(&edited));
    let after = review.changes[0].after.as_deref().unwrap();
    assert!(after.ends_with('…'));
    assert_eq!(after.chars().count(), VALUE_LIMIT + 1);
}

#[test]
fn the_identity_and_the_loaded_version_cannot_be_edited() {
    let original = deployment();
    let cases: [(&str, Value); 8] = [
        ("apiVersion", json!("apps/v2")),
        ("kind", json!("StatefulSet")),
        ("metadata.name", json!("other")),
        ("metadata.namespace", json!("elsewhere")),
        ("metadata.uid", json!("uid-2")),
        ("metadata.resourceVersion", json!("999")),
        ("metadata.uid", Value::Null),
        ("metadata.resourceVersion", Value::Null),
    ];
    for (path, value) in cases {
        let mut edited = original.clone();
        let mut node = &mut edited;
        let parts: Vec<&str> = path.split('.').collect();
        for part in &parts[..parts.len() - 1] {
            node = &mut node[*part];
        }
        let last = parts[parts.len() - 1];
        if value.is_null() {
            node.as_object_mut().unwrap().remove(last);
        } else {
            node[last] = value;
        }
        let review = review_of(Kind::Deployments, &original, &yaml(&edited));
        assert!(!review.valid, "{path}");
        assert_eq!(codes(&review, "error"), vec!["identity"], "{path}");
        assert_eq!(review.issues[0].path.as_deref(), Some(path));
    }
    // Several at once are all reported.
    let mut edited = original.clone();
    edited["metadata"]["name"] = json!("x");
    edited["metadata"]["uid"] = json!("y");
    let review = review_of(Kind::Deployments, &original, &yaml(&edited));
    assert_eq!(codes(&review, "error"), vec!["identity", "identity"]);
    // A namespace added to a cluster-scoped object is an identity change too.
    let node = object(Kind::Nodes, json!({}));
    let mut edited = node.clone();
    edited["metadata"]["namespace"] = json!("team");
    let review = review_of(Kind::Nodes, &node, &yaml(&edited));
    assert!(!review.valid);
}

#[test]
fn the_loaded_yaml_must_be_the_reference() {
    let original = deployment();
    let text = yaml(&original);
    for mutate in [
        |reference: &mut ResourceRef| reference.uid = "uid-other".into(),
        |reference: &mut ResourceRef| reference.name = "other".into(),
        |reference: &mut ResourceRef| reference.namespace = Some("elsewhere".into()),
    ] {
        let mut reference = target(Kind::Deployments);
        mutate(&mut reference);
        assert_eq!(
            review(&reference, &text, &text).unwrap_err(),
            ORIGINAL_UNREADABLE
        );
    }
    // Another kind's object under this reference.
    let other = object(Kind::Statefulsets, json!({}));
    assert!(review(&target(Kind::Deployments), &yaml(&other), &text).is_err());
    // Not YAML at all, or not an object.
    assert!(review(&target(Kind::Deployments), "{{{", &text).is_err());
    assert!(review(&target(Kind::Deployments), "- a", &text).is_err());
    // A malformed reference never reaches the parser.
    let mut bad = target(Kind::Deployments);
    bad.uid = String::new();
    assert!(review(&bad, &text, &text).is_err());
    bad = target(Kind::Deployments);
    bad.group = String::new();
    bad.resource = "unknown".into();
    assert!(review(&bad, &text, &text).is_err());
}

#[test]
fn custom_resources_keep_the_kind_they_were_loaded_with() {
    let reference = ResourceRef {
        connection_id: "connection".into(),
        group: "example.com".into(),
        version: "v1".into(),
        resource: "widgets".into(),
        namespace: Some("team".into()),
        name: "web".into(),
        uid: "uid-1".into(),
    };
    let original = json!({"apiVersion": "example.com/v1", "kind": "Widget",
        "metadata": {"name": "web", "namespace": "team", "uid": "uid-1", "resourceVersion": "7"},
        "spec": {"size": 1}});
    let mut edited = original.clone();
    edited["spec"]["size"] = json!(3);
    let ok = review(&reference, &yaml(&original), &yaml(&edited)).unwrap();
    assert!(ok.valid, "{:?}", ok.issues);
    assert_eq!(paths(&ok), vec![("spec.size".to_string(), "changed")]);
    edited["kind"] = json!("Gadget");
    let moved = review(&reference, &yaml(&original), &yaml(&edited)).unwrap();
    assert_eq!(codes(&moved, "error"), vec!["identity"]);
    // A loaded kind that is not a plain name is not accepted.
    for kind in ["", "Wid get", "Widget/../x", "W\u{0}"] {
        let mut forged = original.clone();
        forged["kind"] = json!(kind);
        assert!(
            review(&reference, &yaml(&forged), &yaml(&forged)).is_err(),
            "{kind:?}"
        );
    }
    // The apiVersion comes from the reference.
    let mut forged = original.clone();
    forged["apiVersion"] = json!("other.io/v1");
    assert!(review(&reference, &yaml(&forged), &yaml(&forged)).is_err());
}

#[test]
fn status_and_server_managed_fields_are_listed_but_ignored() {
    let mut original = deployment();
    original["metadata"]["generation"] = json!(4);
    original["metadata"]["creationTimestamp"] = json!("2026-01-01T00:00:00Z");
    original["metadata"]["managedFields"] = json!([{"manager": "kubectl", "operation": "Apply"}]);
    let mut edited = original.clone();
    edited["status"]["readyReplicas"] = json!(9);
    edited["metadata"]["generation"] = json!(5);
    edited["metadata"]["creationTimestamp"] = json!("2030-01-01T00:00:00Z");
    edited["metadata"]["managedFields"][0]["manager"] = json!("someone");
    let review = review_of(Kind::Deployments, &original, &yaml(&edited));
    assert!(review.valid, "{:?}", review.issues);
    assert!(!review.changed, "ignored fields alone are not a change");
    assert_eq!(review.changes.len(), 4);
    assert!(review.changes.iter().all(|change| change.ignored));
    assert_eq!(codes(&review, "warning"), vec!["server-managed"]);
    assert!(review.issues[0].message.starts_with("4 "));
    // With a real edit next to them the document is changed and only that edit counts.
    edited["spec"]["replicas"] = json!(3);
    let review = review_of(Kind::Deployments, &original, &yaml(&edited));
    assert!(review.changed);
    assert_eq!(review.changes.iter().filter(|c| !c.ignored).count(), 1);
}

#[test]
fn labels_annotations_and_config_data_must_be_text() {
    let original = object(Kind::Configmaps, json!({"data": {"a": "1"}}));
    let mut edited = original.clone();
    edited["metadata"]["labels"]["replicas"] = json!(3);
    edited["metadata"]["annotations"] = json!({"flag": true});
    edited["data"]["b"] = json!(2);
    let review = review_of(Kind::Configmaps, &original, &yaml(&edited));
    assert!(!review.valid);
    let mut found: Vec<_> = review
        .issues
        .iter()
        .filter(|issue| issue.code == "not-string")
        .map(|issue| issue.path.clone().unwrap())
        .collect();
    found.sort();
    assert_eq!(
        found,
        vec![
            "data.b",
            "metadata.annotations.flag",
            "metadata.labels.replicas"
        ]
    );
    // A list where a map belongs, and metadata that is not a map.
    let mut edited = original.clone();
    edited["data"] = json!(["a"]);
    assert_eq!(
        codes(
            &review_of(Kind::Configmaps, &original, &yaml(&edited)),
            "error"
        ),
        vec!["not-map"]
    );
    let mut edited = original.clone();
    edited["metadata"] = json!("x");
    let review = review_of(Kind::Configmaps, &original, &yaml(&edited));
    assert!(codes(&review, "error").contains(&"not-map"));
    // Binary data must be base64.
    let mut edited = original.clone();
    edited["binaryData"] = json!({"ok": "aGk=", "bad": "not base64!"});
    let review = review_of(Kind::Configmaps, &original, &yaml(&edited));
    assert_eq!(codes(&review, "error"), vec!["base64"]);
    assert_eq!(review.issues[0].path.as_deref(), Some("binaryData.bad"));
}

#[test]
fn immutable_objects_and_pods_get_a_warning_before_the_server_refuses() {
    let original = object(
        Kind::Configmaps,
        json!({"immutable": true, "data": {"a": "1"}}),
    );
    let mut edited = original.clone();
    edited["data"]["a"] = json!("2");
    let review = review_of(Kind::Configmaps, &original, &yaml(&edited));
    assert!(review.valid);
    assert_eq!(codes(&review, "warning"), vec!["immutable"]);
    let mut edited = original.clone();
    edited["metadata"]["labels"]["x"] = json!("y");
    assert!(
        codes(
            &review_of(Kind::Configmaps, &original, &yaml(&edited)),
            "warning"
        )
        .is_empty()
    );

    let pod = object(
        Kind::Pods,
        json!({"spec": {"containers": [{"name": "web", "image": "web:1"}], "nodeName": "n1"}}),
    );
    let mut edited = pod.clone();
    edited["spec"]["containers"][0]["image"] = json!("web:2");
    assert!(codes(&review_of(Kind::Pods, &pod, &yaml(&edited)), "warning").is_empty());
    edited["spec"]["nodeName"] = json!("n2");
    let review = review_of(Kind::Pods, &pod, &yaml(&edited));
    assert!(review.valid);
    assert_eq!(codes(&review, "warning"), vec!["pod-immutable"]);
}

// ---- Secrets: values never come back --------------------------------------------------------

const VALUE_A: &str = "c2VjcmV0LXZhbHVlLWE=";
const VALUE_B: &str = "c2VjcmV0LXZhbHVlLWI=";

fn secret() -> Value {
    let mut secret = object(
        Kind::Secrets,
        json!({"type": "Opaque", "data": {"password": VALUE_A, "user": "dXNlcg=="}}),
    );
    secret["metadata"]["annotations"] = json!({
        "kubectl.kubernetes.io/last-applied-configuration": format!("{{\"data\":{{\"password\":\"{VALUE_A}\"}}}}")
    });
    secret
}

#[test]
fn a_secrets_values_are_masked_in_every_change() {
    let original = secret();
    let mut edited = original.clone();
    edited["data"]["password"] = json!(VALUE_B);
    edited["data"]["token"] = json!("dG9rZW4=");
    edited["data"].as_object_mut().unwrap().remove("user");
    edited["metadata"]["annotations"]["kubectl.kubernetes.io/last-applied-configuration"] =
        json!(format!("{{\"data\":{{\"password\":\"{VALUE_B}\"}}}}"));
    edited["metadata"]["labels"]["env"] = json!("prod");
    let review = review_of(Kind::Secrets, &original, &yaml(&edited));
    assert!(review.valid, "{:?}", review.issues);
    assert!(review.sensitive);
    let json = serde_json::to_string(&review).unwrap();
    for leaked in [VALUE_A, VALUE_B, "dG9rZW4=", "dXNlcg==", "c2VjcmV0"] {
        assert!(!json.contains(leaked), "{leaked} in {json}");
    }
    let masked: Vec<_> = review
        .changes
        .iter()
        .filter(|c| c.masked)
        .map(|c| c.path.as_str())
        .collect();
    assert_eq!(
        masked,
        vec![
            "data.password",
            "data.token",
            "data.user",
            "metadata.annotations[\"kubectl.kubernetes.io/last-applied-configuration\"]"
        ]
    );
    assert!(
        review
            .changes
            .iter()
            .filter(|c| c.masked)
            .all(|c| c.before.is_none() && c.after.is_none())
    );
    // What is not secret is still shown.
    let label = review
        .changes
        .iter()
        .find(|c| c.path == "metadata.labels.env")
        .unwrap();
    assert_eq!(label.after.as_deref(), Some("\"prod\""));
    assert!(!label.masked);
}

#[test]
fn syntax_errors_in_a_secret_never_echo_the_text() {
    let original = secret();
    let text = format!("data:\n  password: \"{VALUE_A}\n  other: [{VALUE_B}\n");
    let review = review_of(Kind::Secrets, &original, &text);
    assert!(!review.valid);
    let json = serde_json::to_string(&review).unwrap();
    assert!(!json.contains("c2VjcmV0"), "{json}");
    assert_eq!(review.issues[0].message, "YAML inválido.");
    assert!(review.issues[0].line.is_some());
    // Control characters and size errors carry no text either.
    let review = review_of(
        Kind::Secrets,
        &original,
        &format!("data: {{p: {VALUE_A}\u{0}}}"),
    );
    assert!(!serde_json::to_string(&review).unwrap().contains("c2VjcmV0"));
}

#[test]
fn base64_and_string_data_rules_for_secrets_name_the_key_not_the_value() {
    let original = secret();
    let mut edited = original.clone();
    edited["data"]["broken"] = json!("c2VjcmV0 invalid value");
    edited["data"]["short"] = json!("c2Vj");
    edited["data"]["unpadded"] = json!("c2VjcmV0LQ");
    edited["stringData"] = json!({"plain": "visible-secret-text"});
    let review = review_of(Kind::Secrets, &original, &yaml(&edited));
    assert!(!review.valid);
    let mut bad: Vec<_> = review
        .issues
        .iter()
        .filter(|i| i.code == "base64")
        .map(|i| i.path.clone().unwrap())
        .collect();
    bad.sort();
    assert_eq!(bad, vec!["data.broken", "data.unpadded"]);
    assert_eq!(codes(&review, "warning"), vec!["string-data"]);
    let json = serde_json::to_string(&review).unwrap();
    assert!(!json.contains("visible-secret-text"));
    assert!(!json.contains("invalid value"));
    // The type is immutable.
    let mut edited = original.clone();
    edited["type"] = json!("kubernetes.io/tls");
    let review = review_of(Kind::Secrets, &original, &yaml(&edited));
    assert!(review.valid);
    assert_eq!(codes(&review, "warning"), vec!["secret-type"]);
}

#[test]
fn the_review_has_no_side_effects_and_is_deterministic() {
    let original = deployment();
    let mut edited = original.clone();
    edited["spec"]["replicas"] = json!(7);
    let (a, b) = (yaml(&original), yaml(&edited));
    let first =
        serde_json::to_string(&review(&target(Kind::Deployments), &a, &b).unwrap()).unwrap();
    let second =
        serde_json::to_string(&review(&target(Kind::Deployments), &a, &b).unwrap()).unwrap();
    assert_eq!(first, second);
    // The wire format is camelCase and carries exactly what the UI reads.
    let wire: Value = serde_json::from_str(&first).unwrap();
    let mut keys: Vec<_> = wire.as_object().unwrap().keys().cloned().collect();
    keys.sort();
    assert_eq!(
        keys,
        vec![
            "changed",
            "changes",
            "changesTruncated",
            "issues",
            "sensitive",
            "valid"
        ]
    );
    let mut keys: Vec<_> = wire["changes"][0]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    keys.sort();
    assert_eq!(
        keys,
        vec!["after", "before", "ignored", "masked", "op", "path"]
    );
}

#[test]
fn a_hostile_batch_of_documents_never_panics() {
    let original = deployment();
    let hostile = [
        "&a [*a]",
        "!!binary x",
        "a: !!python/object/apply:os.system [x]",
        "a: *missing",
        "? |\n  multi\n: 1",
        "\"\\ud800\"",
        "a: 1e999",
        "a: .inf",
        "a: 0x",
        "a: 9999999999999999999999999999",
        "{a: 1, a: 2}",
        "---\n---\n",
        "...\n",
        "%YAML 1.1\n---\na: 1\n",
        "a:\n\t- tab",
        &"- ".repeat(10_000),
        &"a: ".repeat(10_000),
    ];
    for text in hostile {
        let review = review_of(Kind::Deployments, &original, text);
        // Whatever it is, either it is refused or it cannot pass for the loaded object.
        assert!(
            !review.valid || review.changed || !review.issues.is_empty(),
            "{text:.30}"
        );
    }
}
