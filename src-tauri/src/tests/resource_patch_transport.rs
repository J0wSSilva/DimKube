//! A partial patch over a real loopback transport: what is sent (method, path, query, content
//! type, body, the precondition) and what each answer becomes. Synthetic API only.
use super::resource_apply_transport::{Reply, Request, WriteServer, reply, status};
use super::*;
use resource_apply::{ApplyOutcome, Writes};
use resource_patch::PatchStrategy;
use resources::ResourceRef;
use serde_json::json;

const DEPLOYMENT_PATH: &str = "/apis/apps/v1/namespaces/team-a/deployments/web";

fn reference(kind: Kind) -> ResourceRef {
    let gvk = kind.gvk();
    ResourceRef {
        connection_id: String::new(),
        group: gvk.group,
        version: gvk.version,
        resource: kind.plural().into(),
        namespace: (!kind.cluster_scoped()).then(|| "team-a".into()),
        name: "web".into(),
        uid: "uid-1".into(),
    }
}

fn object(kind: Kind, extra: Value) -> Value {
    let gvk = kind.gvk();
    let target = reference(kind);
    let mut value = json!({
        "apiVersion": if gvk.group.is_empty() { gvk.version.clone() } else { format!("{}/{}", gvk.group, gvk.version) },
        "kind": gvk.kind,
        "metadata": {"name": "web", "namespace": target.namespace, "uid": "uid-1", "resourceVersion": "100",
            "generation": 3, "managedFields": [{"manager": "kubectl", "operation": "Update"}]},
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

fn deployment() -> Value {
    object(
        Kind::Deployments,
        json!({"spec": {"replicas": 2}, "status": {"readyReplicas": 2}}),
    )
}

fn yaml(value: &Value) -> String {
    serde_saphyr::to_string(value).unwrap()
}

/// The cluster: the live object for a read, `patch` for a write.
fn serve(live: Value, patch: Reply) -> WriteServer {
    WriteServer::start(move |request| {
        if request.method() == "GET" {
            reply(200, &live)
        } else {
            patch.clone()
        }
    })
}

fn patched(original: &Value, replicas: u32) -> Value {
    let mut value = original.clone();
    value["spec"]["replicas"] = json!(replicas);
    value["metadata"]["resourceVersion"] = json!("101");
    value
}

fn run_with(
    server: &WriteServer,
    kind: Kind,
    original: &Value,
    patch: &Value,
    strategy: PatchStrategy,
    dry_run: bool,
) -> Result<ApplyOutcome, String> {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "patch", config(&server.url()));
        resource_patch::run(
            &cache,
            &Writes::default(),
            ResourceRef {
                connection_id: id,
                ..reference(kind)
            },
            &yaml(original),
            &yaml(patch),
            strategy,
            dry_run,
        )
        .await
    })
}

fn outcome(value: &ApplyOutcome) -> Value {
    serde_json::to_value(value).unwrap()
}

fn replicas(count: u32) -> Value {
    json!({"spec": {"replicas": count}})
}

#[test]
fn a_dry_run_merge_patch_sends_only_the_chosen_fields_and_the_version_as_precondition() {
    let original = deployment();
    let server = serve(original.clone(), reply(200, patched(&original, 5)));
    let result = run_with(
        &server,
        Kind::Deployments,
        &original,
        &replicas(5),
        PatchStrategy::Merge,
        true,
    )
    .unwrap();
    assert_eq!(result.state(), "valid");
    assert!(result.message().contains("o patch"), "{}", result.message());
    assert_eq!(result.resource_version(), None);
    let calls = server.calls();
    assert_eq!(calls.len(), 2, "{calls:?}");
    assert_eq!(calls[0], ("GET".to_string(), DEPLOYMENT_PATH.to_string()));
    let patches = server.patches();
    assert_eq!(patches.len(), 1);
    let (target, body, content_type) = &patches[0];
    assert!(
        target.starts_with(&format!("{DEPLOYMENT_PATH}?")),
        "{target}"
    );
    for expected in [
        "fieldManager=dimkube",
        "dryRun=All",
        "fieldValidation=Strict",
    ] {
        assert!(target.contains(expected), "{target} lacks {expected}");
    }
    assert!(
        !target.contains("force"),
        "a plain patch never forces: {target}"
    );
    assert_eq!(
        content_type.as_deref(),
        Some("application/merge-patch+json")
    );
    let sent: Value = serde_json::from_str(body).unwrap();
    assert_eq!(
        sent,
        json!({"spec": {"replicas": 5}, "metadata": {"resourceVersion": "100"}})
    );
}

#[test]
fn a_strategic_patch_uses_its_own_content_type() {
    let original = deployment();
    let server = serve(original.clone(), reply(200, patched(&original, 5)));
    let result = run_with(
        &server,
        Kind::Deployments,
        &original,
        &replicas(5),
        PatchStrategy::Strategic,
        false,
    )
    .unwrap();
    assert_eq!(result.state(), "applied");
    let patches = server.patches();
    assert_eq!(
        patches[0].2.as_deref(),
        Some("application/strategic-merge-patch+json")
    );
    assert!(!patches[0].0.contains("dryRun"), "{}", patches[0].0);
    assert!(patches[0].0.contains("fieldValidation=Strict"));
}

#[test]
fn an_applied_patch_reports_the_new_version() {
    let original = deployment();
    let server = serve(original.clone(), reply(200, patched(&original, 5)));
    let result = run_with(
        &server,
        Kind::Deployments,
        &original,
        &replicas(5),
        PatchStrategy::Merge,
        false,
    )
    .unwrap();
    assert_eq!(result.state(), "applied");
    assert_eq!(result.resource_version(), Some("101"));
}

#[test]
fn a_null_in_a_merge_patch_travels_as_null() {
    let mut original = deployment();
    original["metadata"]["labels"] = json!({"app": "web", "old": "x"});
    let server = serve(original.clone(), reply(200, patched(&original, 2)));
    let patch = json!({"metadata": {"labels": {"old": null}}});
    let result = run_with(
        &server,
        Kind::Deployments,
        &original,
        &patch,
        PatchStrategy::Merge,
        false,
    )
    .unwrap();
    assert_eq!(result.state(), "applied");
    let sent: Value = serde_json::from_str(&server.patches()[0].1).unwrap();
    assert_eq!(sent["metadata"]["labels"], json!({"old": null}));
    assert_eq!(sent["metadata"]["resourceVersion"], "100");
}

#[test]
fn a_live_object_that_moved_on_is_refused_before_any_write() {
    let original = deployment();
    let mut live = original.clone();
    live["metadata"]["resourceVersion"] = json!("200");
    let server = serve(live, reply(200, patched(&original, 5)));
    let result = run_with(
        &server,
        Kind::Deployments,
        &original,
        &replicas(5),
        PatchStrategy::Merge,
        false,
    )
    .unwrap();
    assert_eq!(result.state(), "stale");
    assert!(result.message().contains("Nada foi gravado"));
    assert!(server.patches().is_empty(), "{:?}", server.calls());
}

#[test]
fn a_recreated_object_is_never_patched() {
    let original = deployment();
    for change in [("uid", "uid-2"), ("name", "other")] {
        let mut live = original.clone();
        live["metadata"][change.0] = json!(change.1);
        let server = serve(live, reply(200, patched(&original, 5)));
        let result = run_with(
            &server,
            Kind::Deployments,
            &original,
            &replicas(5),
            PatchStrategy::Merge,
            false,
        )
        .unwrap();
        assert_eq!(result.state(), "replaced", "{change:?}");
        assert!(server.patches().is_empty());
    }
}

#[test]
fn the_server_refusing_the_precondition_is_stale_and_nothing_is_retried_or_forced() {
    let original = deployment();
    let conflict = status(
        409,
        "Conflict",
        "Operation cannot be fulfilled on deployments.apps \"web\": the object has been modified",
        json!([]),
    );
    let server = serve(original.clone(), reply(409, conflict));
    let result = run_with(
        &server,
        Kind::Deployments,
        &original,
        &replicas(5),
        PatchStrategy::Merge,
        false,
    )
    .unwrap();
    assert_eq!(result.state(), "stale");
    assert!(result.message().contains("Nada foi gravado"));
    assert_eq!(server.patches().len(), 1);
    assert!(!server.patches()[0].0.contains("force"));
}

#[test]
fn a_response_for_another_object_is_not_reported_as_applied() {
    let original = deployment();
    let mut other = patched(&original, 5);
    other["metadata"]["uid"] = json!("uid-9");
    let server = serve(original.clone(), reply(200, other));
    let result = run_with(
        &server,
        Kind::Deployments,
        &original,
        &replicas(5),
        PatchStrategy::Merge,
        false,
    )
    .unwrap();
    assert_eq!(result.state(), "unknown");
}

#[test]
fn the_servers_refusals_have_their_own_states_and_validation_text_is_listed() {
    let original = deployment();
    let causes = json!([{"reason": "FieldValueInvalid", "field": "spec.replicas", "message": "must be >= 0"}]);
    for (code, reason, state) in [
        (403, "Forbidden", "denied"),
        (404, "NotFound", "gone"),
        (400, "BadRequest", "invalid"),
        (422, "Invalid", "invalid"),
        (413, "RequestEntityTooLarge", "failed"),
        (415, "UnsupportedMediaType", "failed"),
        (429, "TooManyRequests", "failed"),
    ] {
        let server = serve(
            original.clone(),
            reply(code, status(code, reason, "synthetic", causes.clone())),
        );
        let result = run_with(
            &server,
            Kind::Deployments,
            &original,
            &replicas(5),
            PatchStrategy::Merge,
            false,
        )
        .unwrap();
        assert_eq!(result.state(), state, "{code}");
        assert_eq!(server.patches().len(), 1, "{code} was repeated");
        if state == "invalid" {
            assert_eq!(
                outcome(&result)["details"],
                json!([{"field": "spec.replicas", "message": "must be >= 0"}])
            );
        }
    }
}

#[test]
fn a_server_error_or_a_lost_connection_on_a_patch_is_unknown_never_success_or_failure() {
    let original = deployment();
    for code in [500, 502, 503, 504] {
        let server = serve(
            original.clone(),
            reply(code, status(code, "X", "m", json!([]))),
        );
        let result = run_with(
            &server,
            Kind::Deployments,
            &original,
            &replicas(5),
            PatchStrategy::Strategic,
            false,
        )
        .unwrap();
        assert_eq!(result.state(), "unknown", "{code}");
        assert_eq!(server.patches().len(), 1, "{code} was repeated");
        let dry = run_with(
            &server,
            Kind::Deployments,
            &original,
            &replicas(5),
            PatchStrategy::Strategic,
            true,
        )
        .unwrap();
        assert_eq!(dry.state(), "failed", "dry-run {code}");
    }
    let hang_up = Reply {
        status: 0,
        body: String::new(),
        delay_ms: 0,
        hang_up: true,
    };
    let server = serve(original.clone(), hang_up);
    let result = run_with(
        &server,
        Kind::Deployments,
        &original,
        &replicas(5),
        PatchStrategy::Merge,
        false,
    )
    .unwrap();
    assert_eq!(result.state(), "unknown");
}

#[test]
fn an_expired_login_renews_once_and_then_stops_without_pretending_a_patch_happened() {
    let original = deployment();
    let server = serve(
        original.clone(),
        reply(
            401,
            status(401, "Unauthorized", "synthetic-secret", json!([])),
        ),
    );
    let error = run_with(
        &server,
        Kind::Deployments,
        &original,
        &replicas(5),
        PatchStrategy::Merge,
        false,
    )
    .unwrap_err();
    assert!(error.contains("401"), "{error}");
    assert!(!error.contains("synthetic-secret"));
    assert_eq!(server.patches().len(), 2, "{:?}", server.calls());
}

#[test]
fn a_secret_is_patched_but_never_comes_back_in_an_outcome() {
    let original = object(
        Kind::Secrets,
        json!({"type": "Opaque", "data": {"password": "T0xELVRPUFNFQ1JFVA=="}}),
    );
    let patch = json!({"stringData": {"token": "TOPSECRET-string"}});
    let server = serve(original.clone(), {
        let mut stored = original.clone();
        stored["metadata"]["resourceVersion"] = json!("101");
        reply(200, stored)
    });
    for dry_run in [true, false] {
        let result = run_with(
            &server,
            Kind::Secrets,
            &original,
            &patch,
            PatchStrategy::Strategic,
            dry_run,
        )
        .unwrap();
        let shown = outcome(&result).to_string();
        assert!(
            !shown.contains("TOPSECRET") && !shown.contains("T0xELVRPUFNFQ1JFVA"),
            "{shown}"
        );
    }
    let sent: Value = serde_json::from_str(&server.patches()[1].1).unwrap();
    assert_eq!(sent["stringData"]["token"], "TOPSECRET-string");
    // The server's validation text may quote the value: only the field is kept.
    let causes = json!([{"reason": "FieldValueInvalid", "field": "data[password]",
        "message": "Invalid value: \"TOPSECRET-string\""}]);
    let server = serve(
        original.clone(),
        reply(
            422,
            status(422, "Invalid", "TOPSECRET-string is wrong", causes),
        ),
    );
    let result = run_with(
        &server,
        Kind::Secrets,
        &original,
        &patch,
        PatchStrategy::Merge,
        false,
    )
    .unwrap();
    assert_eq!(result.state(), "invalid");
    let shown = outcome(&result).to_string();
    assert!(!shown.contains("TOPSECRET"), "{shown}");
    assert!(shown.contains("data[password]"));
}

#[test]
fn cluster_scoped_objects_are_patched_without_a_namespace() {
    let node = object(Kind::Nodes, json!({"spec": {"unschedulable": false}}));
    let mut stored = node.clone();
    stored["spec"]["unschedulable"] = json!(true);
    stored["metadata"]["resourceVersion"] = json!("101");
    let server = serve(node.clone(), reply(200, stored));
    let result = run_with(
        &server,
        Kind::Nodes,
        &node,
        &json!({"spec": {"unschedulable": true}}),
        PatchStrategy::Merge,
        false,
    )
    .unwrap();
    assert_eq!(result.state(), "applied");
    assert!(server.patches()[0].0.starts_with("/api/v1/nodes/web?"));
}

#[test]
fn nothing_is_sent_for_a_patch_that_is_not_ready() {
    let original = deployment();
    let server = serve(original.clone(), reply(200, patched(&original, 5)));
    let cases: Vec<(&str, PatchStrategy, String)> = vec![
        ("nothing changes", PatchStrategy::Merge, yaml(&replicas(2))),
        ("empty object", PatchStrategy::Merge, "{}".to_string()),
        ("syntax", PatchStrategy::Merge, "a: [".to_string()),
        ("empty", PatchStrategy::Merge, String::new()),
        (
            "status",
            PatchStrategy::Merge,
            yaml(&json!({"status": {"readyReplicas": 9}})),
        ),
        (
            "identity",
            PatchStrategy::Merge,
            yaml(&json!({"metadata": {"uid": "uid-2"}})),
        ),
        (
            "precondition",
            PatchStrategy::Merge,
            yaml(&json!({"metadata": {"resourceVersion": "1"}})),
        ),
        (
            "directive",
            PatchStrategy::Strategic,
            yaml(&json!({"spec": {"$patch": "replace", "replicas": 1}})),
        ),
        (
            "two documents",
            PatchStrategy::Merge,
            "a: 1\n---\nb: 2\n".to_string(),
        ),
    ];
    for (label, strategy, patch) in cases {
        for dry_run in [true, false] {
            let error = tauri::async_runtime::block_on(async {
                let cache = ClientCache::default();
                let id = register(&cache, "patch-not-ready", config(&server.url()));
                resource_patch::run(
                    &cache,
                    &Writes::default(),
                    ResourceRef {
                        connection_id: id,
                        ..reference(Kind::Deployments)
                    },
                    &yaml(&original),
                    &patch,
                    strategy,
                    dry_run,
                )
                .await
            })
            .expect_err(label);
            assert!(!error.is_empty(), "{label}");
        }
    }
    assert!(server.calls().is_empty(), "{:?}", server.calls());
}

#[test]
fn an_unknown_connection_or_a_malformed_reference_never_reaches_the_network() {
    let original = deployment();
    let server = serve(original.clone(), reply(200, patched(&original, 5)));
    let attempt = |reference: ResourceRef| {
        tauri::async_runtime::block_on(resource_patch::run(
            &ClientCache::default(),
            &Writes::default(),
            reference,
            &yaml(&original),
            &yaml(&replicas(5)),
            PatchStrategy::Merge,
            false,
        ))
    };
    assert!(
        attempt(ResourceRef {
            connection_id: "no-such-connection".into(),
            ..reference(Kind::Deployments)
        })
        .is_err()
    );
    let mut bad = reference(Kind::Deployments);
    bad.uid = String::new();
    assert!(attempt(bad).is_err());
    assert!(server.calls().is_empty());
}

#[test]
fn a_patch_and_an_apply_of_the_same_object_do_not_run_at_the_same_time() {
    let original = deployment();
    let server = WriteServer::start({
        let (live, stored) = (original.clone(), patched(&original, 5));
        move |request| {
            if request.method() == "GET" {
                reply(200, &live)
            } else {
                Reply {
                    delay_ms: 400,
                    ..reply(200, &stored)
                }
            }
        }
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "patch-busy", config(&server.url()));
        let writes = Writes::default();
        let target = || ResourceRef {
            connection_id: id.clone(),
            ..reference(Kind::Deployments)
        };
        let (first, second) = futures_util::future::join(
            resource_patch::run(
                &cache,
                &writes,
                target(),
                &yaml(&original),
                &yaml(&replicas(5)),
                PatchStrategy::Merge,
                false,
            ),
            async {
                tokio::time::sleep(Duration::from_millis(100)).await;
                let mut edited = original.clone();
                edited["spec"]["replicas"] = json!(7);
                resource_apply::run(
                    &cache,
                    &writes,
                    resource_apply::ApplyRequest {
                        reference: target(),
                        original: yaml(&original),
                        edited: yaml(&edited),
                        dry_run: false,
                        force: false,
                    },
                )
                .await
            },
        )
        .await;
        assert_eq!(first.unwrap().state(), "applied");
        assert!(second.unwrap_err().contains("em andamento"));
    });
    assert_eq!(server.patches().len(), 1);
}

// ---- custom resources: a merge patch only, through the API the CRD and discovery agree on ----

fn widget_ref() -> ResourceRef {
    ResourceRef {
        connection_id: String::new(),
        group: "example.com".into(),
        version: "v1".into(),
        resource: "widgets".into(),
        namespace: Some("team-a".into()),
        name: "w1".into(),
        uid: "uid-w".into(),
    }
}

fn widget() -> Value {
    json!({"apiVersion": "example.com/v1", "kind": "Widget",
        "metadata": {"name": "w1", "namespace": "team-a", "uid": "uid-w", "resourceVersion": "7"},
        "spec": {"size": 3}})
}

fn widget_cluster(replies: fn(&Request) -> Option<Reply>) -> WriteServer {
    WriteServer::start(move |request| {
        let path = request.target().split('?').next().unwrap_or("");
        if let Some(answer) = replies(request) {
            return answer;
        }
        match (request.method(), path) {
            ("GET", "/apis/example.com/v1") => reply(
                200,
                json!({"kind": "APIResourceList", "apiVersion": "v1", "groupVersion": "example.com/v1",
                    "resources": [{"name": "widgets", "singularName": "widget", "namespaced": true,
                        "kind": "Widget", "verbs": ["get", "list", "patch", "create"]}]}),
            ),
            (
                "GET",
                "/apis/apiextensions.k8s.io/v1/customresourcedefinitions/widgets.example.com",
            ) => reply(
                200,
                json!({"kind": "CustomResourceDefinition", "apiVersion": "apiextensions.k8s.io/v1",
                    "metadata": {"name": "widgets.example.com", "uid": "crd-1"},
                    "spec": {"group": "example.com", "scope": "Namespaced",
                        "names": {"kind": "Widget", "plural": "widgets"},
                        "versions": [{"name": "v1", "served": true, "storage": true}]},
                    "status": {"conditions": [{"type": "Established", "status": "True"}]}}),
            ),
            ("GET", "/apis/example.com/v1/namespaces/team-a/widgets/w1") => reply(200, widget()),
            ("PATCH", "/apis/example.com/v1/namespaces/team-a/widgets/w1") => {
                let mut stored = widget();
                stored["spec"]["size"] = json!(5);
                stored["metadata"]["resourceVersion"] = json!("8");
                reply(200, stored)
            }
            _ => reply(404, status(404, "NotFound", "synthetic", json!([]))),
        }
    })
}

fn run_widget(
    server: &WriteServer,
    patch: &Value,
    strategy: PatchStrategy,
    dry_run: bool,
) -> Result<ApplyOutcome, String> {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "patch-widget", config(&server.url()));
        resource_patch::run(
            &cache,
            &Writes::default(),
            ResourceRef {
                connection_id: id,
                ..widget_ref()
            },
            &yaml(&widget()),
            &yaml(patch),
            strategy,
            dry_run,
        )
        .await
    })
}

#[test]
fn a_custom_resource_takes_a_merge_patch_with_the_version_as_precondition() {
    let server = widget_cluster(|_| None);
    let patch = json!({"spec": {"size": 5}});
    let result = run_widget(&server, &patch, PatchStrategy::Merge, false).unwrap();
    assert_eq!(result.state(), "applied");
    assert_eq!(result.resource_version(), Some("8"));
    let patches = server.patches();
    assert_eq!(patches.len(), 1);
    assert_eq!(
        patches[0].2.as_deref(),
        Some("application/merge-patch+json")
    );
    assert!(patches[0].0.contains("fieldValidation=Strict"));
    let sent: Value = serde_json::from_str(&patches[0].1).unwrap();
    assert_eq!(
        sent,
        json!({"spec": {"size": 5}, "metadata": {"resourceVersion": "7"}})
    );
    let calls = server.calls();
    assert_eq!(calls.last().unwrap().0, "PATCH", "{calls:?}");
}

#[test]
fn a_custom_resource_never_gets_a_strategic_patch() {
    let server = widget_cluster(|_| None);
    let error = run_widget(
        &server,
        &json!({"spec": {"size": 5}}),
        PatchStrategy::Strategic,
        false,
    )
    .unwrap_err();
    assert!(!error.is_empty());
    assert!(server.calls().is_empty(), "{:?}", server.calls());
}

#[test]
fn a_custom_resource_whose_crd_is_gone_is_not_patched() {
    let server = widget_cluster(|request| {
        let path = request.target().split('?').next().unwrap_or("");
        path.ends_with("widgets.example.com")
            .then(|| reply(404, status(404, "NotFound", "synthetic-secret", json!([]))))
    });
    let error = run_widget(
        &server,
        &json!({"spec": {"size": 5}}),
        PatchStrategy::Merge,
        false,
    )
    .unwrap_err();
    assert!(!error.contains("synthetic-secret"), "{error}");
    assert!(server.patches().is_empty());
}
