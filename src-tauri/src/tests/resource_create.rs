use super::*;
use serde_json::json;

fn yaml(value: &Value) -> String {
    serde_saphyr::to_string(value).unwrap()
}

fn deployment() -> Value {
    json!({"apiVersion": "apps/v1", "kind": "Deployment", "metadata": {"name": "web"},
        "spec": {"replicas": 2, "selector": {"matchLabels": {"app": "web"}},
            "template": {"metadata": {"labels": {"app": "web"}},
                "spec": {"containers": [{"name": "web", "image": "web:1"}]}}}})
}

fn review_of(namespace: Option<&str>, value: &Value) -> Prepared {
    prepare(namespace, &yaml(value)).unwrap()
}

fn codes(prepared: &Prepared, severity: &str) -> Vec<&'static str> {
    prepared
        .review
        .review
        .issues
        .iter()
        .filter(|issue| issue.severity == severity)
        .map(|issue| issue.code)
        .collect()
}

fn target(prepared: &Prepared) -> &CreateTarget {
    prepared.review.target.as_ref().unwrap()
}

#[test]
fn the_catalog_lists_every_kind_once() {
    // A new kind breaks this match, and so reminds whoever adds it to list it in `CATALOG`.
    fn position(kind: Kind) -> usize {
        match kind {
            Kind::Pods => 0,
            Kind::Deployments => 1,
            Kind::Statefulsets => 2,
            Kind::Replicasets => 3,
            Kind::Daemonsets => 4,
            Kind::Jobs => 5,
            Kind::Cronjobs => 6,
            Kind::Nodes => 7,
            Kind::Endpointslices => 8,
            Kind::Ingresses => 9,
            Kind::Networkpolicies => 10,
            Kind::Configmaps => 11,
            Kind::Serviceaccounts => 12,
            Kind::Secrets => 13,
            Kind::Persistentvolumeclaims => 14,
            Kind::Persistentvolumes => 15,
            Kind::Storageclasses => 16,
            Kind::Horizontalpodautoscalers => 17,
            Kind::Poddisruptionbudgets => 18,
            Kind::Roles => 19,
            Kind::Clusterroles => 20,
            Kind::Rolebindings => 21,
            Kind::Clusterrolebindings => 22,
            Kind::Services => 23,
            Kind::Namespaces => 24,
            Kind::Events => 25,
            Kind::Customresourcedefinitions => 26,
            Kind::Ingressclasses => 27,
            Kind::Priorityclasses => 28,
            Kind::Runtimeclasses => 29,
            Kind::Csidrivers => 30,
            Kind::Csinodes => 31,
            Kind::Volumeattachments => 32,
            Kind::Volumeattributesclasses => 33,
            Kind::Leases => 34,
            Kind::Limitranges => 35,
            Kind::Resourcequotas => 36,
            Kind::Podtemplates => 37,
            Kind::Certificatesigningrequests => 38,
            Kind::Validatingwebhookconfigurations => 39,
            Kind::Mutatingwebhookconfigurations => 40,
            Kind::Validatingadmissionpolicies => 41,
            Kind::Validatingadmissionpolicybindings => 42,
            // A release is read from its Secrets and never created or edited.
            Kind::Helmreleases => 43,
        }
    }
    let mut seen: Vec<usize> = CATALOG.iter().map(|kind| position(*kind)).collect();
    seen.sort_unstable();
    assert_eq!(seen, (0..CATALOG.len()).collect::<Vec<_>>());
    for kind in CATALOG {
        let gvk = kind.gvk();
        assert_eq!(
            catalog_kind(&gvk.group, &gvk.version, &gvk.kind),
            Some(kind)
        );
    }
    assert!(!CATALOG.contains(&Kind::Helmreleases));
    assert_eq!(catalog_kind("apps", "v1beta1", "Deployment"), None);
}

#[test]
fn a_deployment_takes_the_namespace_the_user_is_looking_at() {
    let prepared = review_of(Some("team-a"), &deployment());
    assert!(prepared.review.review.valid, "{:?}", prepared.review.review);
    assert!(prepared.review.review.changed);
    let named = target(&prepared);
    assert_eq!(named.api_version, "apps/v1");
    assert_eq!(named.kind, "Deployment");
    assert_eq!(named.name, "web");
    assert_eq!(named.namespace.as_deref(), Some("team-a"));
    assert_eq!(named.scope, "namespaced");
    let added = prepared
        .review
        .review
        .changes
        .iter()
        .find(|change| change.path == "metadata.namespace")
        .expect("the namespace the context supplies is listed as a field");
    assert_eq!(added.op, "added");
    assert_eq!(added.after.as_deref(), Some("\"team-a\""));
    assert_eq!(
        prepared.body.as_ref().unwrap()["metadata"]["namespace"],
        "team-a"
    );
    assert!(
        prepared
            .review
            .review
            .changes
            .iter()
            .all(|change| change.op == "added" && change.before.is_none() && !change.masked)
    );
}

#[test]
fn the_namespace_in_the_yaml_is_kept_and_must_agree_with_the_one_open() {
    let mut value = deployment();
    value["metadata"]["namespace"] = json!("team-a");
    for open in [Some("team-a"), None] {
        let prepared = review_of(open, &value);
        assert!(prepared.review.review.valid);
        assert_eq!(target(&prepared).namespace.as_deref(), Some("team-a"));
    }
    let prepared = review_of(Some("team-b"), &value);
    assert!(!prepared.review.review.valid);
    assert_eq!(codes(&prepared, "error"), ["namespace-mismatch"]);
    assert!(prepared.body.is_none());
    assert!(prepared.review.review.issues[0].message.contains("team-a"));
}

#[test]
fn a_namespaced_type_without_any_namespace_is_refused_before_sending() {
    let prepared = review_of(None, &deployment());
    assert_eq!(codes(&prepared, "error"), ["namespace-required"]);
    assert_eq!(target(&prepared).namespace, None);
}

#[test]
fn a_cluster_scoped_type_has_no_namespace_and_the_open_one_is_ignored() {
    let namespace =
        json!({"apiVersion": "v1", "kind": "Namespace", "metadata": {"name": "team-c"}});
    let prepared = review_of(Some("team-a"), &namespace);
    assert!(prepared.review.review.valid, "{:?}", prepared.review.review);
    let named = target(&prepared);
    assert_eq!(named.namespace, None);
    assert_eq!(named.scope, "cluster");
    assert!(
        prepared.body.as_ref().unwrap()["metadata"]
            .get("namespace")
            .is_none()
    );
    let mut with_namespace = namespace.clone();
    with_namespace["metadata"]["namespace"] = json!("team-a");
    let refused = review_of(Some("team-a"), &with_namespace);
    assert_eq!(codes(&refused, "error"), ["namespace-cluster-scoped"]);
}

#[test]
fn a_namespace_object_needs_a_valid_namespace_name() {
    let mut namespace =
        json!({"apiVersion": "v1", "kind": "Namespace", "metadata": {"name": "Team_C"}});
    assert_eq!(codes(&review_of(None, &namespace), "error"), ["name"]);
    namespace["metadata"]["name"] = json!("team-c");
    assert!(review_of(None, &namespace).review.review.valid);
}

#[test]
fn the_name_is_required_and_generate_name_is_refused() {
    let mut value = deployment();
    value["metadata"] = json!({});
    let prepared = review_of(Some("team-a"), &value);
    assert_eq!(codes(&prepared, "error"), ["name"]);
    assert!(prepared.review.target.is_none());
    value["metadata"] = json!({"generateName": "web-"});
    let prepared = review_of(Some("team-a"), &value);
    assert_eq!(codes(&prepared, "error"), ["generate-name"]);
    assert!(prepared.review.target.is_none());
    value["metadata"] = json!({"name": ["web"]});
    assert_eq!(codes(&review_of(Some("team-a"), &value), "error"), ["name"]);
    value["metadata"] = json!({"name": "UPPER case"});
    assert_eq!(codes(&review_of(Some("team-a"), &value), "error"), ["name"]);
}

#[test]
fn the_server_decides_the_uid_and_the_version() {
    let mut value = deployment();
    value["metadata"]["uid"] = json!("uid-1");
    value["metadata"]["resourceVersion"] = json!("12");
    let prepared = review_of(Some("team-a"), &value);
    assert_eq!(codes(&prepared, "error"), ["create-field", "create-field"]);
    assert!(prepared.body.is_none());
}

#[test]
fn the_type_comes_from_api_version_and_kind() {
    let mut value = deployment();
    value.as_object_mut().unwrap().remove("kind");
    value.as_object_mut().unwrap().remove("apiVersion");
    let prepared = review_of(Some("team-a"), &value);
    assert_eq!(codes(&prepared, "error"), ["api-version", "kind"]);
    assert!(prepared.review.target.is_none());
    for (api, kind, code) in [
        ("apps/v1/extra", "Deployment", "api-version"),
        ("Apps/v1", "Deployment", "api-version"),
        ("apps/v1", "Deploy ment", "kind"),
        ("apps/v1", "Déploiement", "kind"),
        ("v1", "ComponentStatus", "unsupported-kind"),
        ("apps/v1", "", "kind"),
    ] {
        let mut value = deployment();
        value["apiVersion"] = json!(api);
        value["kind"] = json!(kind);
        let prepared = review_of(Some("team-a"), &value);
        assert!(
            codes(&prepared, "error").contains(&code),
            "{api} {kind}: {:?}",
            prepared.review.review.issues
        );
        assert!(prepared.body.is_none());
    }
}

#[test]
fn a_custom_resource_is_resolved_by_its_crd_later_and_says_so() {
    let value = json!({"apiVersion": "stable.example.com/v1", "kind": "CronTab",
        "metadata": {"name": "nightly"}, "spec": {"cronSpec": "* * * * */5"}});
    let prepared = review_of(Some("team-a"), &value);
    assert!(prepared.review.review.valid);
    assert_eq!(codes(&prepared, "warning"), ["custom-scope"]);
    let named = target(&prepared);
    assert_eq!(named.scope, "unknown");
    assert_eq!(named.namespace.as_deref(), Some("team-a"));
    assert_eq!(prepared.resolution, Some(Resolution::Custom));
    // Without an open namespace a custom resource may still be cluster scoped.
    let prepared = review_of(None, &value);
    assert!(prepared.review.review.valid);
    assert_eq!(target(&prepared).namespace, None);
}

#[test]
fn more_than_one_document_is_refused_as_the_editor_does() {
    let text = format!("{}---\n{}", yaml(&deployment()), yaml(&deployment()));
    let prepared = prepare(Some("team-a"), &text).unwrap();
    assert_eq!(codes(&prepared, "error"), ["multiple-documents"]);
    assert!(prepared.review.review.changes.is_empty());
    assert!(prepared.review.target.is_none());
    assert!(!prepared.review.review.changed);
}

#[test]
fn text_the_parser_must_not_see_is_refused() {
    for (text, code) in [
        ("   \n".to_string(), "empty"),
        (format!("{}\u{0}", yaml(&deployment())), "control-character"),
        (
            format!("{}# \u{202e}", yaml(&deployment())),
            "spoofing-character",
        ),
        ("- a\n- b\n".to_string(), "not-object"),
        ("apiVersion: [".to_string(), "syntax"),
        ("a: 1\na: 2\n".to_string(), "syntax"),
        ("x".repeat(resource_edit::MAX_YAML_BYTES + 1), "too-large"),
    ] {
        let prepared = prepare(Some("team-a"), &text).unwrap();
        assert_eq!(codes(&prepared, "error"), [code], "{code}");
        assert!(!prepared.review.review.valid);
        assert!(prepared.body.is_none());
    }
}

#[test]
fn a_context_namespace_that_is_not_a_name_is_the_callers_error() {
    for bad in ["", "Team", "-a", "a_b", &"a".repeat(64)] {
        assert!(prepare(Some(bad), &yaml(&deployment())).is_err(), "{bad}");
    }
}

#[test]
fn fields_the_cluster_owns_are_listed_as_ignored_and_never_sent() {
    let mut value = deployment();
    value["status"] = json!({"replicas": 3});
    value["metadata"]["managedFields"] = json!([{"manager": "x"}]);
    value["metadata"]["creationTimestamp"] = json!("2026-01-01T00:00:00Z");
    let prepared = review_of(Some("team-a"), &value);
    assert!(prepared.review.review.valid);
    assert!(codes(&prepared, "warning").contains(&"server-managed"));
    let ignored: Vec<&str> = prepared
        .review
        .review
        .changes
        .iter()
        .filter(|change| change.ignored)
        .map(|change| change.path.as_str())
        .collect();
    assert_eq!(
        ignored,
        [
            "metadata.creationTimestamp",
            "metadata.managedFields[0].manager",
            "status.replicas"
        ]
    );
    let body = prepared.body.unwrap();
    assert!(body.get("status").is_none());
    assert!(body["metadata"].get("managedFields").is_none());
    assert!(body["metadata"].get("creationTimestamp").is_none());
    assert_eq!(body["spec"]["replicas"], 2);
}

#[test]
fn field_types_are_checked_like_in_the_editor() {
    let mut value = json!({"apiVersion": "v1", "kind": "ConfigMap",
        "metadata": {"name": "settings", "labels": {"a": 1}}, "data": {"k": 2}});
    let prepared = review_of(Some("team-a"), &value);
    assert_eq!(codes(&prepared, "error"), ["not-string", "not-string"]);
    value["metadata"]["labels"] = json!({"a": "1"});
    value["data"] = json!({"k": "v"});
    assert!(review_of(Some("team-a"), &value).review.review.valid);
}

#[test]
fn a_secret_never_shows_a_value_in_the_review() {
    let value = json!({"apiVersion": "v1", "kind": "Secret",
        "metadata": {"name": "creds", "annotations": {"note": "TOPSECRET-note"}},
        "type": "Opaque",
        "data": {"password": "VE9QU0VDUkVULWRhdGE="},
        "stringData": {"token": "TOPSECRET-string"}});
    let prepared = review_of(Some("team-a"), &value);
    assert!(prepared.review.review.valid);
    assert!(prepared.review.review.sensitive);
    assert!(codes(&prepared, "warning").contains(&"string-data"));
    let shown = serde_json::to_string(&prepared.review).unwrap();
    for secret in ["TOPSECRET", "VE9QU0VDUkVULWRhdGE="] {
        assert!(!shown.contains(secret), "{secret} leaked: {shown}");
    }
    let masked: Vec<&str> = prepared
        .review
        .review
        .changes
        .iter()
        .filter(|change| change.masked)
        .map(|change| change.path.as_str())
        .collect();
    assert_eq!(
        masked,
        [
            "data.password",
            "metadata.annotations.note",
            "stringData.token"
        ]
    );
    assert!(
        prepared
            .review
            .review
            .changes
            .iter()
            .filter(|change| change.masked)
            .all(|change| change.after.is_none() && change.before.is_none())
    );
    // The body that is sent still carries the values: it is what is created.
    assert_eq!(
        prepared.body.unwrap()["stringData"]["token"],
        "TOPSECRET-string"
    );
}

#[test]
fn a_secret_with_bad_data_or_syntax_does_not_echo_the_text() {
    let value = json!({"apiVersion": "v1", "kind": "Secret",
        "metadata": {"name": "creds"}, "data": {"password": "TOPSECRET not base64!"}});
    let prepared = review_of(Some("team-a"), &value);
    assert_eq!(codes(&prepared, "error"), ["base64"]);
    let shown = serde_json::to_string(&prepared.review).unwrap();
    assert!(!shown.contains("TOPSECRET"), "{shown}");

    let broken = "apiVersion: v1\nkind: Secret\nmetadata:\n  name: [TOPSECRET\n";
    let prepared = prepare(Some("team-a"), broken).unwrap();
    assert_eq!(codes(&prepared, "error"), ["syntax"]);
    assert!(prepared.review.review.sensitive);
    let shown = serde_json::to_string(&prepared.review).unwrap();
    assert!(!shown.contains("TOPSECRET"), "{shown}");
    assert_eq!(prepared.review.review.issues[0].message, "YAML inválido.");
}

#[test]
fn a_large_object_lists_the_first_changes_and_says_it_was_cut() {
    let mut data = serde_json::Map::new();
    for index in 0..(MAX_CHANGES + 20) {
        data.insert(format!("key{index:04}"), json!("v"));
    }
    let value = json!({"apiVersion": "v1", "kind": "ConfigMap",
        "metadata": {"name": "big"}, "data": data});
    let prepared = review_of(Some("team-a"), &value);
    assert!(prepared.review.review.valid);
    assert!(prepared.review.review.changes_truncated);
    assert_eq!(prepared.review.review.changes.len(), MAX_CHANGES);
}

#[test]
fn the_review_serializes_the_target_next_to_the_editor_review() {
    let prepared = review_of(Some("team-a"), &deployment());
    let json = serde_json::to_value(&prepared.review).unwrap();
    assert_eq!(json["valid"], true);
    assert_eq!(json["changed"], true);
    assert_eq!(json["sensitive"], false);
    assert!(json["changes"].as_array().is_some_and(|c| !c.is_empty()));
    assert_eq!(
        json["target"],
        json!({"apiVersion": "apps/v1", "kind": "Deployment", "name": "web",
            "namespace": "team-a", "scope": "namespaced"})
    );
    let invalid = prepare(Some("team-a"), "x: [").unwrap();
    assert_eq!(
        serde_json::to_value(&invalid.review).unwrap()["target"],
        Value::Null
    );
}

#[test]
fn the_collection_path_follows_the_group_and_the_scope() {
    let pods = ApiResource::from_gvk_with_plural(&Kind::Pods.gvk(), "pods");
    assert_eq!(
        collection_path(&pods, Some("team-a")),
        "/api/v1/namespaces/team-a/pods"
    );
    let deployments = ApiResource::from_gvk_with_plural(&Kind::Deployments.gvk(), "deployments");
    assert_eq!(
        collection_path(&deployments, Some("team-a")),
        "/apis/apps/v1/namespaces/team-a/deployments"
    );
    let namespaces = ApiResource::from_gvk_with_plural(&Kind::Namespaces.gvk(), "namespaces");
    assert_eq!(collection_path(&namespaces, None), "/api/v1/namespaces");
}
