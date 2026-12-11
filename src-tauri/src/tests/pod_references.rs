use super::*;
use serde_json::json;

fn of(spec: Value) -> Vec<(&'static str, String, &'static str)> {
    declared(&spec)
        .items
        .into_iter()
        .map(|item| (item.kind.kind(), item.name, item.via))
        .collect()
}

#[test]
fn every_declared_source_is_read_once_in_the_order_the_spec_writes_it() {
    let spec = json!({
        "serviceAccountName": "web-sa",
        "imagePullSecrets": [{"name": "registry-pull"}],
        "volumes": [
            {"name": "cfg", "configMap": {"name": "web-config"}},
            {"name": "tls", "secret": {"secretName": "web-tls"}},
            {"name": "data", "persistentVolumeClaim": {"claimName": "web-data"}},
            {"name": "all", "projected": {"sources": [
                {"configMap": {"name": "web-extra"}},
                {"secret": {"name": "web-token"}},
                {"serviceAccountToken": {"path": "t"}}
            ]}},
            {"name": "scratch", "emptyDir": {}}
        ],
        "initContainers": [
            {"name": "init", "envFrom": [{"configMapRef": {"name": "init-config"}}]}
        ],
        "containers": [{
            "name": "app",
            "env": [
                {"name": "A", "value": "literal"},
                {"name": "B", "valueFrom": {"configMapKeyRef": {"name": "web-config", "key": "b"}}},
                {"name": "C", "valueFrom": {"secretKeyRef": {"name": "web-secret", "key": "c"}}},
                {"name": "D", "valueFrom": {"fieldRef": {"fieldPath": "metadata.name"}}}
            ],
            "envFrom": [{"secretRef": {"name": "web-env"}}]
        }]
    });
    assert_eq!(
        of(spec),
        vec![
            ("ServiceAccount", "web-sa".into(), VIA_SERVICE_ACCOUNT),
            ("Secret", "registry-pull".into(), VIA_PULL_SECRETS),
            ("ConfigMap", "web-config".into(), VIA_VOLUMES),
            ("Secret", "web-tls".into(), VIA_VOLUMES),
            ("PersistentVolumeClaim", "web-data".into(), VIA_VOLUMES),
            ("ConfigMap", "web-extra".into(), VIA_VOLUMES),
            ("Secret", "web-token".into(), VIA_VOLUMES),
            ("ConfigMap", "init-config".into(), VIA_ENV_FROM),
            ("ConfigMap", "web-config".into(), VIA_ENV),
            ("Secret", "web-secret".into(), VIA_ENV),
            ("Secret", "web-env".into(), VIA_ENV_FROM),
        ]
    );
}

#[test]
fn only_written_names_count_and_the_same_use_is_not_repeated() {
    // No service account written: the implicit "default" is never invented; an ephemeral volume's
    // generated claim and literal values are not references.
    let spec = json!({
        "volumes": [
            {"name": "e", "ephemeral": {"volumeClaimTemplate": {"spec": {}}}},
            {"name": "a", "configMap": {"name": "same"}},
            {"name": "b", "configMap": {"name": "same"}}
        ],
        "containers": [{"name": "app", "env": [{"name": "X", "value": "v"}]}]
    });
    assert_eq!(of(spec), vec![("ConfigMap", "same".into(), VIA_VOLUMES)]);
    // The same object used two ways is listed once per way.
    let spec = json!({
        "volumes": [{"name": "a", "configMap": {"name": "same"}}],
        "containers": [{"name": "app", "envFrom": [{"configMapRef": {"name": "same"}}]}]
    });
    assert_eq!(
        of(spec),
        vec![
            ("ConfigMap", "same".into(), VIA_VOLUMES),
            ("ConfigMap", "same".into(), VIA_ENV_FROM)
        ]
    );
}

#[test]
fn the_deprecated_service_account_field_is_used_only_without_the_new_one() {
    assert_eq!(
        of(json!({"serviceAccount": "old"})),
        vec![("ServiceAccount", "old".into(), VIA_SERVICE_ACCOUNT)]
    );
    assert_eq!(
        of(json!({"serviceAccount": "old", "serviceAccountName": "new"})),
        vec![("ServiceAccount", "new".into(), VIA_SERVICE_ACCOUNT)]
    );
}

#[test]
fn names_that_could_leave_the_request_path_are_dropped_and_counted() {
    for hostile in [
        "../secrets/token",
        "a/b",
        "a?x=1",
        "a#b",
        "a%2fb",
        "..",
        ".",
        "",
        "a b",
        "a\nb",
    ] {
        let spec = json!({"volumes": [{"name": "v", "configMap": {"name": hostile}}]});
        let found = declared(&spec);
        assert!(found.items.is_empty(), "{hostile:?}");
        assert_eq!(found.ignored, 1, "{hostile:?}");
    }
    let too_long = "a".repeat(254);
    let found = declared(&json!({"serviceAccountName": too_long}));
    assert!(found.items.is_empty());
    assert_eq!(found.ignored, 1);
}

#[test]
fn malformed_shapes_yield_nothing_and_never_fail() {
    for spec in [
        json!(null),
        json!([]),
        json!("spec"),
        json!({"volumes": "x", "containers": 3, "imagePullSecrets": {"name": "a"}}),
        json!({"volumes": [1, null, "a", {"configMap": 4}, {"configMap": {"name": 4}}]}),
        json!({"containers": [{"env": "x", "envFrom": {"a": 1}}, 5, null]}),
        json!({"serviceAccountName": 3, "serviceAccount": ["a"]}),
        json!({"volumes": [{"projected": {"sources": "x"}}, {"projected": 3}]}),
    ] {
        let found = declared(&spec);
        assert!(found.items.is_empty(), "{spec}");
        assert!(!found.truncated, "{spec}");
        assert_eq!(found.ignored, 0, "{spec}");
    }
}

#[test]
fn the_list_is_bounded_and_says_when_more_were_declared() {
    let volumes = |count: usize| -> Value {
        json!({"volumes": (0..count)
            .map(|index| json!({"name": format!("v{index}"), "configMap": {"name": format!("cm-{index}")}}))
            .collect::<Vec<_>>()})
    };
    let exact = declared(&volumes(MAX_REFERENCES));
    assert_eq!(exact.items.len(), MAX_REFERENCES);
    assert!(!exact.truncated);
    let over = declared(&volumes(MAX_REFERENCES + 5));
    assert_eq!(over.items.len(), MAX_REFERENCES);
    assert!(over.truncated);
}

#[test]
fn the_pod_spec_is_found_where_each_kind_keeps_it() {
    assert_eq!(spec_pointer(Kind::Pods), Some("/spec"));
    for kind in [
        Kind::Deployments,
        Kind::Replicasets,
        Kind::Statefulsets,
        Kind::Daemonsets,
        Kind::Jobs,
    ] {
        assert_eq!(spec_pointer(kind), Some("/spec/template/spec"));
    }
    assert_eq!(
        spec_pointer(Kind::Cronjobs),
        Some("/spec/jobTemplate/spec/template/spec")
    );
    for kind in [
        Kind::Services,
        Kind::Configmaps,
        Kind::Secrets,
        Kind::Persistentvolumeclaims,
        Kind::Ingresses,
        Kind::Horizontalpodautoscalers,
    ] {
        assert_eq!(spec_pointer(kind), None);
    }
}
