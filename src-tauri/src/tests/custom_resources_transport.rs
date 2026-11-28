//! Real loopback transport for the generic custom resource listing: the CRD GET, discovery
//! and the list are separate requests, and nothing else may be requested.
use super::*;
use crate::custom_resources::{
    self, CustomContextResult, CustomScope, CustomTarget, ListCustomRequest,
};
use resources::ResourceRef;

const CRD_PATH: &str =
    "GET /apis/apiextensions.k8s.io/v1/customresourcedefinitions/widgets.example.com ";
const DISCOVERY_PATH: &str = "GET /apis/example.com/v1 ";
const NOT_FOUND: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","message":"synthetic-secret https://private.invalid","code":404}"#;
const GONE: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Gone","message":"synthetic-secret","code":410}"#;
const BAD_REQUEST: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"BadRequest","message":"synthetic-secret","code":400}"#;

fn leak(text: String) -> &'static str {
    Box::leak(text.into_boxed_str())
}

fn crd(scope: &str, versions: &str) -> &'static str {
    leak(format!(
        r#"{{"kind":"CustomResourceDefinition","apiVersion":"apiextensions.k8s.io/v1","metadata":{{"name":"widgets.example.com","uid":"crd-1"}},"spec":{{"group":"example.com","scope":"{scope}","names":{{"kind":"Widget","plural":"widgets"}},"conversion":{{"strategy":"Webhook","webhook":{{"clientConfig":{{"url":"https://private.invalid/convert","caBundle":"private-ca"}}}}}},"versions":{versions}}},"status":{{"conditions":[{{"type":"Established","status":"True"}}]}}}}"#
    ))
}

const V1: &str = r#"[{"name":"v1","served":true,"storage":true,"schema":{"openAPIV3Schema":{"description":"private-description"}}}]"#;

fn discovery(namespaced: bool, plural: &str, verbs: &str) -> &'static str {
    leak(format!(
        r#"{{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"example.com/v1","resources":[{{"name":"{plural}","singularName":"widget","namespaced":{namespaced},"kind":"Widget","verbs":{verbs}}},{{"name":"{plural}/status","singularName":"","namespaced":{namespaced},"kind":"Widget","verbs":["get"]}}]}}"#
    ))
}

const ALL_VERBS: &str = r#"["get","list","watch","create","delete"]"#;

fn first_page() -> &'static str {
    r#"{"kind":"WidgetList","apiVersion":"example.com/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"w1","namespace":"team-a","uid":"w1-uid","generation":2,"creationTimestamp":"2026-10-26T11:00:00Z","labels":{"app":"web"}},"spec":{"password":"private-spec"},"status":{"conditions":[{"type":"Ready","status":"True","message":"private-message"}]}}]}"#
}

const LAST_PAGE: &str = r#"{"kind":"WidgetList","apiVersion":"example.com/v1","metadata":{},"items":[{"metadata":{"name":"w2","namespace":"team-a","uid":"w2-uid"}}]}"#;

fn target() -> CustomTarget {
    CustomTarget {
        group: "example.com".into(),
        plural: "widgets".into(),
    }
}

fn request(contexts: Vec<String>, namespace: Option<&str>) -> ListCustomRequest {
    ListCustomRequest {
        target: target(),
        contexts,
        namespace: namespace.map(str::to_string),
        query: Some(resources::ServerQuery {
            exact_name: "w1".into(),
            label_selector: "app=web,tier in (api,worker)".into(),
        }),
        cursors: HashMap::new(),
    }
}

/// A cluster that serves `widgets` with the given scope.
fn cluster(scope: &'static str) -> Server {
    let namespaced = scope == "Namespaced";
    Server::start(false, move |request| {
        if request.starts_with(CRD_PATH) {
            (200, crd(scope, V1))
        } else if request.starts_with(DISCOVERY_PATH) {
            (200, discovery(namespaced, "widgets", ALL_VERBS))
        } else if request.contains("/widgets?") {
            (
                200,
                if request.contains("continue=") {
                    LAST_PAGE
                } else {
                    first_page()
                },
            )
        } else {
            (403, DENIED)
        }
    })
}

async fn list(cache: &ClientCache, request: ListCustomRequest) -> Vec<CustomContextResult> {
    custom_resources::list(cache.clone(), request)
        .await
        .unwrap()
}

#[test]
fn namespaced_instances_use_the_crd_discovery_and_a_namespace_scoped_bound_continuation() {
    let server = cluster("Namespaced");
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "custom-ns", config(&server.url(false)));
        let mut request = request(vec![id.clone()], Some("team-a"));
        let first = list(&cache, request.clone()).await.remove(0);
        assert!(first.result.ok && first.result.partial);
        let api = first.api.clone().unwrap();
        assert_eq!(
            (api.version.as_str(), api.kind.as_str(), api.scope),
            ("v1", "Widget", CustomScope::Namespaced)
        );
        let row = &first.result.rows[0];
        assert_eq!(row.status.as_deref(), Some("Pronto"));
        let reference = row.reference.as_ref().unwrap();
        assert_eq!(
            (&*reference.group, &*reference.version, &*reference.resource),
            ("example.com", "v1", "widgets")
        );
        assert_eq!(reference.namespace.as_deref(), Some("team-a"));
        assert_eq!(reference.connection_id, id);
        let wire = serde_json::to_string(&first).unwrap();
        for private in [
            "private-next",
            "private-spec",
            "private-message",
            "private-ca",
            "private-description",
            "private.invalid",
        ] {
            assert!(!wire.contains(private), "{private}");
        }
        let handle = first.result.continuation.clone().unwrap();
        assert!(!handle.contains("private"));
        request.cursors.insert(id, handle);
        let second = list(&cache, request).await.remove(0);
        assert!(second.result.ok && !second.result.partial && second.result.continuation.is_none());
        assert_eq!(second.result.rows[0].name.as_deref(), Some("w2"));

        let requests = server.requests.lock().unwrap();
        let lists: Vec<_> = requests
            .iter()
            .filter(|r| r.contains("/widgets?"))
            .collect();
        assert_eq!(lists.len(), 2);
        for list in &lists {
            assert!(list.starts_with("GET /apis/example.com/v1/namespaces/team-a/widgets?"));
            assert!(list.contains("limit=500"));
            assert!(list.contains("fieldSelector=metadata.name%3Dw1"));
            assert!(list.contains("labelSelector=app%3Dweb%2Ctier+in+%28api%2Cworker%29"));
        }
        assert!(lists[1].contains("continue=private-next"));
        // Only the CRD, its group-version discovery and the list: no Secret, Pod, Namespace or
        // cluster-wide list is ever requested.
        assert!(requests.iter().all(|r| r.starts_with(CRD_PATH)
            || r.starts_with(DISCOVERY_PATH)
            || r.starts_with("GET /apis/example.com/v1/namespaces/team-a/widgets?")));
        assert_eq!(
            requests
                .iter()
                .filter(|r| r.starts_with(DISCOVERY_PATH))
                .count(),
            2
        );
    });
}

#[test]
fn without_a_namespace_the_list_is_cluster_wide_and_rows_keep_their_namespace() {
    let server = cluster("Namespaced");
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "custom-all", config(&server.url(false)));
        let result = list(&cache, request(vec![id], None)).await.remove(0);
        assert!(result.result.ok);
        assert_eq!(result.result.rows[0].namespace.as_deref(), Some("team-a"));
        let requests = server.requests.lock().unwrap();
        assert!(
            requests
                .iter()
                .any(|r| r.starts_with("GET /apis/example.com/v1/widgets?"))
        );
        assert!(!requests.iter().any(|r| r.contains("/namespaces/")));
    });
}

#[test]
fn cluster_scoped_crds_ignore_the_selected_namespace_and_drop_item_namespaces() {
    let server = cluster("Cluster");
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "custom-cluster", config(&server.url(false)));
        let result = list(&cache, request(vec![id], Some("team-a")))
            .await
            .remove(0);
        assert!(result.result.ok);
        assert_eq!(result.api.unwrap().scope, CustomScope::Cluster);
        let row = &result.result.rows[0];
        assert_eq!(row.namespace, None);
        assert_eq!(row.reference.as_ref().unwrap().namespace, None);
        let requests = server.requests.lock().unwrap();
        assert!(
            requests
                .iter()
                .any(|r| r.starts_with("GET /apis/example.com/v1/widgets?"))
        );
        assert!(!requests.iter().any(|r| r.contains("/namespaces/")));
    });
}

#[test]
fn a_removed_or_unreadable_crd_fails_only_its_connection_with_a_fixed_message() {
    let healthy = cluster("Namespaced");
    for (status, body, expected, denied) in [
        (404, NOT_FOUND, "não existe neste cluster", false),
        (
            403,
            DENIED,
            "Sem permissão para ler o CRD widgets.example.com",
            true,
        ),
        (
            500,
            r#"{"kind":"Status","apiVersion":"v1","status":"Failure","message":"synthetic-secret","code":500}"#,
            "HTTP 500",
            false,
        ),
    ] {
        let server = Server::start(false, move |request| {
            if request.starts_with(CRD_PATH) {
                (status, body)
            } else {
                (200, "{}")
            }
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "custom-bad", config(&server.url(false)));
            let good = register(&cache, "custom-good", config(&healthy.url(false)));
            let results = list(
                &cache,
                request(vec![bad.clone(), good.clone()], Some("team-a")),
            )
            .await;
            assert_eq!(results[0].result.context, bad);
            assert!(!results[0].result.ok && results[0].api.is_none());
            assert_eq!(results[0].result.denied, denied);
            let message = results[0].result.error.as_deref().unwrap();
            assert!(message.contains(expected), "{message}");
            for private in ["synthetic-secret", "private.invalid"] {
                assert!(!message.contains(private));
            }
            assert!(results[1].result.ok && results[1].api.is_some());
            // The failed connection never reached discovery or the list.
            assert!(
                server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .all(|r| r.starts_with(CRD_PATH))
            );
        });
    }
}

#[test]
fn crds_that_are_removing_unserved_or_for_another_group_are_refused_before_discovery() {
    let removing: &'static str = leak(crd("Namespaced", V1).replacen(
        r#""uid":"crd-1""#,
        r#""uid":"crd-1","deletionTimestamp":"2026-10-26T12:00:00Z""#,
        1,
    ));
    let unserved = crd(
        "Namespaced",
        r#"[{"name":"v1","served":false,"storage":true}]"#,
    );
    let foreign: &'static str = leak(crd("Namespaced", V1).replacen(
        "\"group\":\"example.com\"",
        "\"group\":\"other.com\"",
        1,
    ));
    for (body, expected) in [
        (removing, "está sendo removido"),
        (unserved, "não serve nenhuma versão"),
        (foreign, "não corresponde ao destino"),
    ] {
        let server = Server::start(false, move |request| {
            if request.starts_with(CRD_PATH) {
                (200, body)
            } else {
                (200, "{}")
            }
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "custom-refused", config(&server.url(false)));
            let result = list(&cache, request(vec![id], None)).await.remove(0);
            assert!(!result.result.ok && result.api.is_none());
            assert!(result.result.error.as_deref().unwrap().contains(expected));
            assert_eq!(server.requests.lock().unwrap().len(), 1);
        });
    }
}

#[test]
fn discovery_must_agree_with_the_crd_on_plural_scope_and_verbs() {
    let cases: [(&'static str, bool, &'static str, &'static str, &'static str); 5] = [
        ("Namespaced", false, "widgets", ALL_VERBS, "diverge do CRD"),
        ("Cluster", true, "widgets", ALL_VERBS, "diverge do CRD"),
        ("Namespaced", true, "gadgets", ALL_VERBS, "diverge do CRD"),
        (
            "Namespaced",
            true,
            "widgets",
            r#"["get","watch"]"#,
            "não oferece listagem",
        ),
        (
            "Namespaced",
            true,
            "widgets",
            r#"["list"]"#,
            "não oferece listagem",
        ),
    ];
    for (scope, namespaced, plural, verbs, expected) in cases {
        let server = Server::start(false, move |request| {
            if request.starts_with(CRD_PATH) {
                (200, crd(scope, V1))
            } else if request.starts_with(DISCOVERY_PATH) {
                (200, discovery(namespaced, plural, verbs))
            } else {
                (200, first_page())
            }
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "custom-discovery", config(&server.url(false)));
            let result = list(&cache, request(vec![id], None)).await.remove(0);
            assert!(
                !result.result.ok && result.api.is_none(),
                "{scope} {plural} {verbs}"
            );
            let message = result.result.error.as_deref().unwrap();
            assert!(message.contains(expected), "{message}");
            assert!(
                !server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|r| r.contains("/widgets?"))
            );
        });
    }
}

#[test]
fn a_kind_absent_from_discovery_is_a_not_found_failure_of_that_connection_only() {
    let server = Server::start(false, |request| {
        if request.starts_with(CRD_PATH) {
            (200, crd("Namespaced", V1))
        } else {
            (
                200,
                leak(
                    discovery(true, "widgets", ALL_VERBS)
                        .replace("\"kind\":\"Widget\"", "\"kind\":\"Gizmo\""),
                ),
            )
        }
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "custom-kind-absent", config(&server.url(false)));
        let result = list(&cache, request(vec![id], None)).await.remove(0);
        assert!(!result.result.ok && !result.result.denied && result.api.is_none());
        assert_eq!(
            result.result.error.as_deref(),
            Some("O recurso solicitado não foi encontrado na API do cluster.")
        );
    });
}

#[test]
fn missing_discovery_and_denied_discovery_or_list_are_isolated_failures() {
    for (discovery_status, list_status, expected, denied, has_api) in [
        (404, 200, "HTTP 404", false, false),
        (
            403,
            200,
            "Sem permissão para ler a descoberta da API",
            true,
            false,
        ),
        (200, 403, "Sem permissão para listar widgets", true, true),
        (200, 500, "HTTP 500", false, true),
    ] {
        let server = Server::start(false, move |request| {
            if request.starts_with(CRD_PATH) {
                (200, crd("Namespaced", V1))
            } else if request.starts_with(DISCOVERY_PATH) {
                if discovery_status == 200 {
                    (200, discovery(true, "widgets", ALL_VERBS))
                } else if discovery_status == 404 {
                    (404, NOT_FOUND)
                } else {
                    (403, DENIED)
                }
            } else if list_status == 403 {
                (403, DENIED)
            } else {
                (
                    500,
                    r#"{"kind":"Status","apiVersion":"v1","status":"Failure","message":"synthetic-secret","code":500}"#,
                )
            }
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "custom-errors", config(&server.url(false)));
            let result = list(&cache, request(vec![id], None)).await.remove(0);
            assert!(!result.result.ok && result.result.rows.is_empty());
            assert_eq!(result.result.denied, denied);
            assert_eq!(result.api.is_some(), has_api);
            let message = result.result.error.as_deref().unwrap();
            assert!(message.contains(expected), "{message}");
            for private in ["synthetic-secret", "private.invalid"] {
                assert!(!message.contains(private));
            }
        });
    }
}

#[test]
fn expired_pages_and_rejected_filters_have_fixed_messages_and_keep_other_connections() {
    let healthy = cluster("Namespaced");
    for (status, body, expected) in [(410, GONE, "HTTP 410"), (400, BAD_REQUEST, "filtros")] {
        let server = Server::start(false, move |request| {
            if request.starts_with(CRD_PATH) {
                (200, crd("Namespaced", V1))
            } else if request.starts_with(DISCOVERY_PATH) {
                (200, discovery(true, "widgets", ALL_VERBS))
            } else if request.contains("continue=") {
                (status, body)
            } else {
                (200, first_page())
            }
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "custom-page-bad", config(&server.url(false)));
            let good = register(&cache, "custom-page-good", config(&healthy.url(false)));
            let mut request = request(vec![bad.clone()], None);
            let first = list(&cache, request.clone()).await.remove(0);
            request.contexts.push(good);
            request
                .cursors
                .insert(bad, first.result.continuation.unwrap());
            let results = list(&cache, request).await;
            assert!(!results[0].result.ok && results[0].result.continuation.is_none());
            let message = results[0].result.error.as_deref().unwrap();
            assert!(message.contains(expected) && !message.contains("synthetic-secret"));
            assert!(results[1].result.ok);
        });
    }
}

#[test]
fn cursors_refuse_other_targets_namespaces_filters_connections_and_revisions() {
    let server = cluster("Namespaced");
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "custom-cursor-a", config(&server.url(false)));
        let other = register(&cache, "custom-cursor-b", config(&server.url(false)));
        let base = request(vec![id.clone()], Some("team-a"));
        let handle = list(&cache, base.clone())
            .await
            .remove(0)
            .result
            .continuation
            .unwrap();
        let lists = || {
            server
                .requests
                .lock()
                .unwrap()
                .iter()
                .filter(|r| r.contains("/widgets?"))
                .count()
        };
        let before = lists();
        let mut namespace = base.clone();
        namespace.namespace = Some("team-b".into());
        let mut cluster_wide = base.clone();
        cluster_wide.namespace = None;
        let mut labels = base.clone();
        labels.query.as_mut().unwrap().label_selector = "app=other".into();
        let mut name = base.clone();
        name.query.as_mut().unwrap().exact_name = "other".into();
        for mut variant in [namespace, cluster_wide, labels, name] {
            variant.cursors.insert(id.clone(), handle.clone());
            let result = list(&cache, variant).await.remove(0);
            assert!(!result.result.ok && result.result.continuation.is_none());
            assert_eq!(
                result.result.error.as_deref(),
                Some("Continuação inválida ou expirada. Atualize a consulta.")
            );
        }
        let mut foreign = request(vec![other.clone()], Some("team-a"));
        foreign.cursors.insert(other, handle.clone());
        assert!(!list(&cache, foreign).await[0].result.ok);
        // A cursor of the static Pods store is not valid here, and vice versa by construction.
        let mut renewed = base.clone();
        cache.renew(std::slice::from_ref(&id)).unwrap();
        renewed.cursors.insert(id.clone(), handle);
        assert!(!list(&cache, renewed).await[0].result.ok);
        assert_eq!(lists(), before);
        // A cursor whose key is not a requested connection is rejected as a whole.
        let mut stray = base;
        stray
            .cursors
            .insert("not-requested".into(), "page-1".into());
        assert_eq!(
            custom_resources::list(cache, stray).await.unwrap_err(),
            "Continuação inválida ou expirada. Atualize a consulta."
        );
    });
}

#[test]
fn the_crd_changing_between_pages_invalidates_the_cursor_instead_of_mixing_versions() {
    let version = Arc::new(Mutex::new("v1"));
    let served = version.clone();
    let server = Server::start(false, move |request| {
        let current = *served.lock().unwrap();
        if request.starts_with(CRD_PATH) {
            (
                200,
                if current == "v1" {
                    crd("Namespaced", V1)
                } else {
                    crd(
                        "Namespaced",
                        r#"[{"name":"v2","served":true,"storage":true}]"#,
                    )
                },
            )
        } else if request.starts_with("GET /apis/example.com/") && !request.contains("/widgets?") {
            (
                200,
                leak(
                    discovery(true, "widgets", ALL_VERBS)
                        .replace("example.com/v1", &format!("example.com/{current}")),
                ),
            )
        } else {
            (200, first_page())
        }
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "custom-version", config(&server.url(false)));
        let mut request = request(vec![id.clone()], None);
        let first = list(&cache, request.clone()).await.remove(0);
        assert_eq!(first.api.as_ref().unwrap().version, "v1");
        *version.lock().unwrap() = "v2";
        request
            .cursors
            .insert(id, first.result.continuation.unwrap());
        let second = list(&cache, request).await.remove(0);
        assert!(!second.result.ok);
        assert_eq!(second.api.unwrap().version, "v2");
        assert_eq!(
            second.result.error.as_deref(),
            Some("Continuação inválida ou expirada. Atualize a consulta.")
        );
        assert_eq!(
            server
                .requests
                .lock()
                .unwrap()
                .iter()
                .filter(|r| r.contains("/widgets?"))
                .count(),
            1
        );
    });
}

#[test]
fn invalid_targets_namespaces_and_selectors_are_rejected_before_any_io() {
    let server = cluster("Namespaced");
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "custom-invalid", config(&server.url(false)));
        let mut bad_target = request(vec![id.clone()], None);
        bad_target.target.group = "Example.COM".into();
        assert_eq!(
            custom_resources::list(cache.clone(), bad_target)
                .await
                .unwrap_err(),
            "Destino de recurso customizado inválido."
        );
        let mut core_group = request(vec![id.clone()], None);
        core_group.target = CustomTarget {
            group: String::new(),
            plural: "secrets".into(),
        };
        assert!(
            custom_resources::list(cache.clone(), core_group)
                .await
                .is_err()
        );
        let mut namespace = request(vec![id.clone()], Some("Team_A"));
        assert!(
            custom_resources::list(cache.clone(), namespace.clone())
                .await
                .unwrap_err()
                .starts_with("Namespace inválido")
        );
        namespace.namespace = None;
        namespace.query.as_mut().unwrap().exact_name = "a,b".into();
        assert_eq!(
            custom_resources::list(cache.clone(), namespace.clone())
                .await
                .unwrap_err(),
            "Nome exato inválido."
        );
        namespace.query.as_mut().unwrap().exact_name.clear();
        namespace.query.as_mut().unwrap().label_selector = "a\n".into();
        assert_eq!(
            custom_resources::list(cache, namespace).await.unwrap_err(),
            "Seletor de labels inválido."
        );
        assert!(server.requests.lock().unwrap().is_empty());
    });
}

#[test]
fn the_twentieth_page_is_partial_without_a_cursor() {
    let server = Server::start(false, |request| {
        if request.starts_with(CRD_PATH) {
            (200, crd("Namespaced", V1))
        } else if request.starts_with(DISCOVERY_PATH) {
            (200, discovery(true, "widgets", ALL_VERBS))
        } else {
            (200, first_page())
        }
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "custom-limit", config(&server.url(false)));
        let mut request = request(vec![id.clone()], None);
        for page in 1..=MAX_PAGES {
            let result = list(&cache, request.clone()).await.remove(0);
            assert!(result.result.ok && result.result.partial, "page {page}");
            assert_eq!(result.result.continuation.is_some(), page < MAX_PAGES);
            if let Some(handle) = result.result.continuation {
                request.cursors.insert(id.clone(), handle);
            }
        }
    });
}

#[test]
fn duplicate_contexts_are_listed_once() {
    let server = cluster("Namespaced");
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "custom-dup", config(&server.url(false)));
        let results = list(&cache, request(vec![id.clone(), id], None)).await;
        assert_eq!(results.len(), 1);
    });
}

// --- generic detail -------------------------------------------------------------------------

fn widget(namespace: Option<&str>, uid: &str) -> ResourceRef {
    ResourceRef {
        connection_id: String::new(),
        group: "example.com".into(),
        version: "v1".into(),
        resource: "widgets".into(),
        namespace: namespace.map(str::to_string),
        name: "w1".into(),
        uid: uid.into(),
    }
}

fn widget_object(namespace: Option<&str>, uid: &str, kind: &str) -> &'static str {
    leak(
        serde_json::json!({
            "apiVersion": "example.com/v1", "kind": kind,
            "metadata": {"name": "w1", "namespace": namespace, "uid": uid, "labels": {"app": "web"}},
            "spec": {"size": 3, "endpoint": "https://private-spec.invalid"},
            "status": {"conditions": [{"type": "Ready", "status": "True", "reason": "Synced"}]},
        })
        .to_string(),
    )
}

fn widget_events(namespace: Option<&str>) -> &'static str {
    let involved = serde_json::json!({"apiVersion": "example.com/v1", "kind": "Widget", "name": "w1", "uid": "w1-uid", "namespace": namespace});
    let event = serde_json::json!({"apiVersion": "v1", "kind": "Event", "metadata": {"name": "e1", "uid": "e1-uid"}, "involvedObject": involved, "type": "Warning", "reason": "Drift", "message": "desvio", "count": 2});
    let mut items = vec![event.clone()];
    for field in ["uid", "name", "namespace", "apiVersion", "kind"] {
        let mut foreign = event.clone();
        foreign["involvedObject"][field] = serde_json::json!("other");
        items.push(foreign);
    }
    leak(
        serde_json::json!({"apiVersion": "v1", "kind": "EventList", "metadata": {"continue": "private-events"}, "items": items})
            .to_string(),
    )
}

/// A cluster with the `widgets` CRD of the given scope, serving the object and its events.
fn detail_cluster(scope: &'static str, object: &'static str, events: &'static str) -> Server {
    Server::start(false, move |request| {
        if request.starts_with(CRD_PATH) {
            (200, crd(scope, V1))
        } else if request.starts_with(DISCOVERY_PATH) {
            (200, discovery(scope == "Namespaced", "widgets", ALL_VERBS))
        } else if request.contains("/widgets/w1 ") {
            (200, object)
        } else if request.contains("/events?") {
            (200, events)
        } else {
            (403, DENIED)
        }
    })
}

#[test]
fn custom_detail_reads_the_crd_the_object_and_only_events_of_its_full_identity() {
    let server = detail_cluster(
        "Namespaced",
        widget_object(Some("team-a"), "w1-uid", "Widget"),
        widget_events(Some("team-a")),
    );
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "custom-detail", config(&server.url(false)));
        let mut reference = widget(Some("team-a"), "w1-uid");
        reference.connection_id = id;
        let detail = resource_detail::load(&cache, reference.clone())
            .await
            .unwrap();
        let wire = serde_json::to_value(&detail).unwrap();
        assert_eq!(wire["kind"], "Widget");
        assert_eq!(wire["reference"]["resource"], "widgets");
        assert!(wire["yaml"].as_str().unwrap().contains("kind: Widget"));
        // The full object is only sent by this explicit detail, never by the list.
        assert!(
            wire["yaml"]
                .as_str()
                .unwrap()
                .contains("private-spec.invalid")
        );
        assert_eq!(wire["conditions"][0]["reason"], "Synced");
        assert_eq!(wire["events"].as_array().unwrap().len(), 1);
        assert_eq!(wire["events"][0]["reason"], "Drift");
        assert_eq!(wire["eventsPartial"], true);
        assert!(wire["eventsError"].is_null());
        let requests = server.requests.lock().unwrap();
        assert!(requests[0].starts_with(CRD_PATH));
        assert!(requests[1].starts_with(DISCOVERY_PATH));
        assert!(requests[2].starts_with("GET /apis/example.com/v1/namespaces/team-a/widgets/w1 "));
        assert!(requests[3].starts_with("GET /api/v1/namespaces/team-a/events?"));
        assert!(requests[3].contains("fieldSelector=involvedObject.uid%3Dw1-uid"));
        // Exactly CRD, discovery, object and events: no list of widgets, Secret or Pod.
        assert_eq!(requests.len(), 4);
    });
}

#[test]
fn cluster_scoped_custom_detail_has_no_namespace_and_events_are_cluster_wide() {
    let server = detail_cluster(
        "Cluster",
        widget_object(None, "w1-uid", "Widget"),
        widget_events(None),
    );
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "custom-detail-cluster", config(&server.url(false)));
        let mut reference = widget(None, "w1-uid");
        reference.connection_id = id;
        let detail = resource_detail::load(&cache, reference).await.unwrap();
        assert_eq!(
            serde_json::to_value(&detail).unwrap()["events"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let requests = server.requests.lock().unwrap();
        assert!(requests[2].starts_with("GET /apis/example.com/v1/widgets/w1 "));
        assert!(requests[3].starts_with("GET /api/v1/events?"));
    });
}

#[test]
fn a_reference_whose_namespace_contradicts_the_crd_scope_is_refused_before_the_object() {
    for (scope, namespace) in [("Cluster", Some("team-a")), ("Namespaced", None)] {
        let server = detail_cluster(
            scope,
            widget_object(namespace, "w1-uid", "Widget"),
            widget_events(namespace),
        );
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "custom-detail-scope", config(&server.url(false)));
            let mut reference = widget(namespace, "w1-uid");
            reference.connection_id = id;
            assert_eq!(
                resource_detail::load(&cache, reference).await.unwrap_err(),
                "Referência de recurso inválida."
            );
            assert!(
                !server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|r| r.contains("/widgets/w1"))
            );
        });
    }
}

#[test]
fn a_removed_crd_or_unserved_version_between_the_list_and_the_opening_refuses_the_detail() {
    let unserved = crd(
        "Namespaced",
        r#"[{"name":"v2","served":true,"storage":true}]"#,
    );
    let removed_version = crd(
        "Namespaced",
        r#"[{"name":"v1","served":false,"storage":false},{"name":"v2","served":true,"storage":true}]"#,
    );
    for (crd_response, expected) in [
        ((404, NOT_FOUND), "não existe neste cluster"),
        ((403, DENIED), "Sem permissão para ler o CRD"),
        ((200, unserved), "não é mais servida"),
        ((200, removed_version), "não é mais servida"),
    ] {
        let server = Server::start(false, move |request| {
            if request.starts_with(CRD_PATH) {
                crd_response
            } else {
                (200, widget_object(Some("team-a"), "w1-uid", "Widget"))
            }
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "custom-detail-gone", config(&server.url(false)));
            let mut reference = widget(Some("team-a"), "w1-uid");
            reference.connection_id = id;
            let message = resource_detail::load(&cache, reference).await.unwrap_err();
            assert!(message.contains(expected), "{message}");
            for private in ["synthetic-secret", "private.invalid"] {
                assert!(!message.contains(private));
            }
            assert_eq!(server.requests.lock().unwrap().len(), 1);
        });
    }
}

#[test]
fn recreated_or_retyped_custom_objects_are_rejected_before_events() {
    for object in [
        widget_object(Some("team-a"), "recreated-uid", "Widget"),
        widget_object(Some("team-a"), "w1-uid", "Gadget"),
        widget_object(Some("team-b"), "w1-uid", "Widget"),
    ] {
        let server = detail_cluster("Namespaced", object, widget_events(Some("team-a")));
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "custom-detail-replaced", config(&server.url(false)));
            let mut reference = widget(Some("team-a"), "w1-uid");
            reference.connection_id = id;
            assert!(
                resource_detail::load(&cache, reference)
                    .await
                    .unwrap_err()
                    .contains("recriado")
            );
            assert!(
                !server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|r| r.contains("/events?"))
            );
        });
    }
}

#[test]
fn an_events_failure_keeps_the_custom_detail() {
    let server = Server::start(false, |request| {
        if request.starts_with(CRD_PATH) {
            (200, crd("Namespaced", V1))
        } else if request.starts_with(DISCOVERY_PATH) {
            (200, discovery(true, "widgets", ALL_VERBS))
        } else if request.contains("/widgets/w1 ") {
            (200, widget_object(Some("team-a"), "w1-uid", "Widget"))
        } else {
            (403, DENIED)
        }
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "custom-detail-events", config(&server.url(false)));
        let mut reference = widget(Some("team-a"), "w1-uid");
        reference.connection_id = id;
        let detail =
            serde_json::to_value(resource_detail::load(&cache, reference).await.unwrap()).unwrap();
        assert!(detail["yaml"].as_str().unwrap().contains("kind: Widget"));
        assert!(detail["events"].as_array().unwrap().is_empty());
        let error = detail["eventsError"].as_str().unwrap();
        assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
    });
}

#[test]
fn malformed_custom_references_are_rejected_before_any_io() {
    let server = detail_cluster(
        "Namespaced",
        widget_object(Some("team-a"), "w1-uid", "Widget"),
        widget_events(Some("team-a")),
    );
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "custom-detail-invalid", config(&server.url(false)));
        for (field, value) in [
            ("group", "Example.com"),
            ("group", ""),
            ("group", "example..com"),
            ("version", "V1"),
            ("version", ""),
            ("version", "v1/../x"),
            ("resource", "Widgets"),
            ("resource", "wid.gets"),
            ("resource", ""),
            ("namespace", "Team_A"),
            ("name", "a,b"),
            ("uid", "uid,x=1"),
        ] {
            let mut reference = widget(Some("team-a"), "w1-uid");
            reference.connection_id = id.clone();
            match field {
                "group" => reference.group = value.into(),
                "version" => reference.version = value.into(),
                "resource" => reference.resource = value.into(),
                "namespace" => reference.namespace = Some(value.into()),
                "name" => reference.name = value.into(),
                _ => reference.uid = value.into(),
            }
            assert!(
                resource_detail::load(&cache, reference.clone())
                    .await
                    .is_err(),
                "{reference:?}"
            );
        }
        assert!(server.requests.lock().unwrap().is_empty());
    });
}
