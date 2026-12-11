//! Creating an object over a real loopback transport: what is sent (method, path, query, content
//! type, body) and what each answer becomes. Synthetic API only, never a cluster.
use super::resource_apply_transport::{Reply, Request, WriteServer, reply, status};
use super::*;
use resource_apply::{ApplyOutcome, Writes};
use serde_json::json;

const DEPLOYMENTS: &str = "/apis/apps/v1/namespaces/team-a/deployments";
const CRD_PATH: &str =
    "/apis/apiextensions.k8s.io/v1/customresourcedefinitions/widgets.example.com";
const DISCOVERY_PATH: &str = "/apis/example.com/v1";

fn yaml(value: &Value) -> String {
    serde_saphyr::to_string(value).unwrap()
}

fn deployment() -> Value {
    json!({"apiVersion": "apps/v1", "kind": "Deployment", "metadata": {"name": "web"},
        "spec": {"replicas": 2, "selector": {"matchLabels": {"app": "web"}},
            "template": {"metadata": {"labels": {"app": "web"}},
                "spec": {"containers": [{"name": "web", "image": "web:1"}]}}},
        "status": {"readyReplicas": 9}})
}

/// What the cluster answers to a create: the object as sent, with what the server adds.
fn stored(request: &Request, uid: &str) -> Reply {
    let mut object: Value = serde_json::from_str(&request.body).unwrap();
    object["metadata"]["uid"] = json!(uid);
    object["metadata"]["resourceVersion"] = json!("501");
    object["metadata"]["creationTimestamp"] = json!("2026-10-28T10:00:00Z");
    reply(201, object)
}

fn accepting() -> WriteServer {
    WriteServer::start(|request| stored(request, "uid-new"))
}

fn answering(code: u16, body: String) -> WriteServer {
    WriteServer::start(move |_| reply(code, body.clone()))
}

fn run_with(
    server: &WriteServer,
    namespace: Option<&str>,
    text: &str,
    dry_run: bool,
) -> Result<ApplyOutcome, String> {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "create", config(&server.url()));
        resource_create::create(
            &cache,
            &Writes::default(),
            &id,
            namespace.map(str::to_string),
            text,
            dry_run,
        )
        .await
    })
}

fn outcome(value: &ApplyOutcome) -> Value {
    serde_json::to_value(value).unwrap()
}

fn posts(server: &WriteServer) -> Vec<(String, String, Option<String>)> {
    server.with_method("POST")
}

fn only_posts(server: &WriteServer) {
    let calls = server.calls();
    assert!(
        calls.iter().all(|(method, _)| method == "POST"),
        "a create sends nothing but POST: {calls:?}"
    );
}

#[test]
fn a_dry_run_posts_the_object_with_the_manager_strict_validation_and_the_open_namespace() {
    let server = accepting();
    let result = run_with(&server, Some("team-a"), &yaml(&deployment()), true).unwrap();
    assert_eq!(result.state(), "valid");
    assert!(result.message().contains("dry-run"));
    assert_eq!(result.resource_version(), None);
    let json = outcome(&result);
    assert_eq!(json["created"], Value::Null);
    assert_eq!(
        json["target"],
        json!({"apiVersion": "apps/v1", "kind": "Deployment", "name": "web",
            "namespace": "team-a", "scope": "namespaced"})
    );
    // Only the POST: the catalog type needs no discovery and nothing is read first.
    assert_eq!(server.calls().len(), 1, "{:?}", server.calls());
    let posts = posts(&server);
    let (target, body, content_type) = &posts[0];
    assert!(target.starts_with(&format!("{DEPLOYMENTS}?")), "{target}");
    for expected in [
        "fieldManager=dimkube",
        "dryRun=All",
        "fieldValidation=Strict",
    ] {
        assert!(target.contains(expected), "{target} lacks {expected}");
    }
    assert_eq!(content_type.as_deref(), Some("application/json"));
    let sent: Value = serde_json::from_str(body).unwrap();
    assert_eq!(sent["metadata"]["namespace"], "team-a");
    assert_eq!(sent["metadata"]["name"], "web");
    assert_eq!(sent["spec"]["replicas"], 2);
    assert!(
        sent.get("status").is_none(),
        "status is the cluster's: {sent}"
    );
}

#[test]
fn a_create_writes_without_dry_run_and_reports_what_was_made() {
    let server = accepting();
    let result = run_with(&server, Some("team-a"), &yaml(&deployment()), false).unwrap();
    assert_eq!(result.state(), "applied");
    assert_eq!(result.resource_version(), Some("501"));
    let json = outcome(&result);
    assert_eq!(json["created"], json!({"name": "web", "uid": "uid-new"}));
    assert_eq!(json["target"]["namespace"], "team-a");
    let posts = posts(&server);
    assert_eq!(posts.len(), 1);
    let target = &posts[0].0;
    assert!(!target.contains("dryRun"), "{target}");
    assert!(target.contains("fieldManager=dimkube") && target.contains("fieldValidation=Strict"));
    only_posts(&server);
}

#[test]
fn a_namespace_in_the_yaml_wins_when_no_namespace_is_open() {
    let mut value = deployment();
    value["metadata"]["namespace"] = json!("team-a");
    let server = accepting();
    let result = run_with(&server, None, &yaml(&value), false).unwrap();
    assert_eq!(result.state(), "applied");
    assert!(posts(&server)[0].0.starts_with(&format!("{DEPLOYMENTS}?")));
}

#[test]
fn a_cluster_scoped_type_is_posted_to_the_collection_without_a_namespace() {
    let namespace =
        json!({"apiVersion": "v1", "kind": "Namespace", "metadata": {"name": "team-c"}});
    let server = accepting();
    // The namespace the user is looking at does not become part of a cluster-scoped object.
    let result = run_with(&server, Some("team-a"), &yaml(&namespace), false).unwrap();
    assert_eq!(result.state(), "applied");
    let posts = posts(&server);
    assert!(
        posts[0].0.starts_with("/api/v1/namespaces?"),
        "{}",
        posts[0].0
    );
    let sent: Value = serde_json::from_str(&posts[0].1).unwrap();
    assert!(sent["metadata"].get("namespace").is_none(), "{sent}");
    assert_eq!(outcome(&result)["target"]["scope"], "cluster");
}

#[test]
fn an_object_that_exists_is_refused_and_never_overwritten() {
    for dry_run in [true, false] {
        let server = answering(
            409,
            status(
                409,
                "AlreadyExists",
                "deployments.apps \"web\" already exists",
                json!([]),
            ),
        );
        let result = run_with(&server, Some("team-a"), &yaml(&deployment()), dry_run).unwrap();
        assert_eq!(result.state(), "exists", "dry-run {dry_run}");
        assert!(result.message().contains("Nada foi sobrescrito"));
        assert_eq!(server.calls().len(), 1, "{:?}", server.calls());
        only_posts(&server);
        assert_eq!(outcome(&result)["target"], Value::Null);
    }
}

#[test]
fn every_other_refusal_has_its_own_state_and_none_is_a_success() {
    let causes = json!([{"reason": "FieldValueInvalid", "field": "spec.replicas", "message": "must be >= 0"}]);
    for (code, reason, state, needle) in [
        (403, "Forbidden", "denied", "Sem permissão para criar"),
        (404, "NotFound", "failed", "namespace ou o tipo"),
        (409, "Conflict", "failed", "conflito"),
        (400, "BadRequest", "invalid", "recusou"),
        (422, "Invalid", "invalid", "recusou"),
        (413, "RequestEntityTooLarge", "failed", "413"),
        (415, "UnsupportedMediaType", "failed", "415"),
        (429, "TooManyRequests", "failed", "429"),
    ] {
        for dry_run in [true, false] {
            let server = answering(code, status(code, reason, "synthetic", causes.clone()));
            let result = run_with(&server, Some("team-a"), &yaml(&deployment()), dry_run).unwrap();
            // A 429 on a write is not known to be refused: it is the state of any server error.
            let expected = if code == 429 && !dry_run {
                "failed"
            } else {
                state
            };
            assert_eq!(result.state(), expected, "{code} dry-run {dry_run}");
            assert!(
                result.message().contains(needle),
                "{code}: {}",
                result.message()
            );
            assert_eq!(server.calls().len(), 1, "{code} was repeated");
            if state == "invalid" {
                let details = outcome(&result)["details"].clone();
                assert_eq!(
                    details,
                    json!([{"field": "spec.replicas", "message": "must be >= 0"}])
                );
            }
            if !dry_run && state != "invalid" && code != 403 {
                assert!(result.message().contains("Nada foi gravado"), "{code}");
            }
        }
    }
}

#[test]
fn a_server_error_or_a_lost_connection_on_a_create_is_unknown_never_success_or_failure() {
    for code in [500, 502, 503, 504] {
        let server = answering(code, status(code, "X", "m", json!([])));
        let result = run_with(&server, Some("team-a"), &yaml(&deployment()), false).unwrap();
        assert_eq!(result.state(), "unknown", "{code}");
        assert!(result.message().contains("desconhecido"));
        assert!(
            result.message().contains("lista do tipo"),
            "a creation points at the list, not at an object to reload: {}",
            result.message()
        );
        assert!(!result.message().contains("Recarregue"));
        // The library repeats 429, 503 and 504 by itself; for a write that is switched off, so
        // that a created object whose answer was lost is not reported as "already exists".
        assert_eq!(server.calls().len(), 1, "{code} was repeated");
        let dry = run_with(&server, Some("team-a"), &yaml(&deployment()), true).unwrap();
        assert_eq!(dry.state(), "failed", "dry-run {code}");
    }
    let server = WriteServer::start(|_| Reply {
        status: 0,
        body: String::new(),
        delay_ms: 0,
        hang_up: true,
    });
    let result = run_with(&server, Some("team-a"), &yaml(&deployment()), false).unwrap();
    assert_eq!(result.state(), "unknown");
    let result = run_with(&server, Some("team-a"), &yaml(&deployment()), true).unwrap();
    assert_eq!(result.state(), "failed");
}

#[test]
fn an_expired_login_renews_once_and_then_stops_without_pretending_a_create_happened() {
    let server = answering(
        401,
        status(401, "Unauthorized", "synthetic-secret", json!([])),
    );
    let error = run_with(&server, Some("team-a"), &yaml(&deployment()), false).unwrap_err();
    assert!(error.contains("401"), "{error}");
    assert!(!error.contains("synthetic-secret"));
    assert_eq!(posts(&server).len(), 2, "{:?}", server.calls());
}

#[test]
fn an_answer_for_another_object_or_without_identity_is_not_reported_as_created() {
    let name = |request: &Request| {
        let mut object: Value = serde_json::from_str(&request.body).unwrap();
        object["metadata"]["name"] = json!("other");
        object["metadata"]["uid"] = json!("u");
        reply(201, object)
    };
    let no_uid = |request: &Request| {
        let object: Value = serde_json::from_str(&request.body).unwrap();
        reply(201, object)
    };
    let other_namespace = |request: &Request| {
        let mut object: Value = serde_json::from_str(&request.body).unwrap();
        object["metadata"]["namespace"] = json!("team-b");
        object["metadata"]["uid"] = json!("u");
        reply(201, object)
    };
    let other_kind = |request: &Request| {
        let mut object: Value = serde_json::from_str(&request.body).unwrap();
        object["kind"] = json!("StatefulSet");
        object["metadata"]["uid"] = json!("u");
        reply(201, object)
    };
    type Route = Box<dyn Fn(&Request) -> Reply + Send + Sync>;
    let cases: Vec<(&str, Route)> = vec![
        ("name", Box::new(name)),
        ("uid", Box::new(no_uid)),
        ("namespace", Box::new(other_namespace)),
        ("kind", Box::new(other_kind)),
    ];
    for (label, route) in cases {
        let server = WriteServer::start(route);
        let result = run_with(&server, Some("team-a"), &yaml(&deployment()), false).unwrap();
        assert_eq!(result.state(), "unknown", "{label}");
        assert!(outcome(&result)["created"].is_null(), "{label}");
        assert!(result.message().contains("não corresponde"), "{label}");
    }
    // A dry-run does not store anything, so it needs no UID.
    let server = WriteServer::start(|request| {
        reply(201, serde_json::from_str::<Value>(&request.body).unwrap())
    });
    let result = run_with(&server, Some("team-a"), &yaml(&deployment()), true).unwrap();
    assert_eq!(result.state(), "valid");
}

#[test]
fn a_secret_is_sent_whole_but_never_comes_back_in_an_outcome() {
    let secret = json!({"apiVersion": "v1", "kind": "Secret", "metadata": {"name": "creds"},
        "type": "Opaque", "data": {"password": "VE9QU0VDUkVULWRhdGE="},
        "stringData": {"token": "TOPSECRET-string"}});
    let server = accepting();
    for dry_run in [true, false] {
        let result = run_with(&server, Some("team-a"), &yaml(&secret), dry_run).unwrap();
        let shown = outcome(&result).to_string();
        assert!(!shown.contains("TOPSECRET"), "{shown}");
        assert!(!shown.contains("VE9QU0VDUkVULWRhdGE="), "{shown}");
        assert_eq!(result.state(), if dry_run { "valid" } else { "applied" });
    }
    let sent: Value = serde_json::from_str(&posts(&server)[1].1).unwrap();
    assert_eq!(sent["stringData"]["token"], "TOPSECRET-string");
    assert!(
        posts(&server)[1]
            .0
            .starts_with("/api/v1/namespaces/team-a/secrets?")
    );
    // The server's validation text may quote the value: only the field is kept.
    let causes = json!([{"reason": "FieldValueInvalid", "field": "data[password]",
        "message": "Invalid value: \"TOPSECRET-string\""}]);
    let server = answering(
        422,
        status(422, "Invalid", "TOPSECRET-string is wrong", causes),
    );
    let result = run_with(&server, Some("team-a"), &yaml(&secret), false).unwrap();
    assert_eq!(result.state(), "invalid");
    let shown = outcome(&result).to_string();
    assert!(!shown.contains("TOPSECRET"), "{shown}");
    assert!(shown.contains("data[password]"));
}

#[test]
fn the_servers_validation_text_is_listed_cleaned_and_bounded() {
    let causes: Vec<Value> = (0..30)
        .map(|index| {
            json!({"reason": "FieldValueInvalid", "field": format!("spec.f{index}"),
                "message": format!("bad\u{7} value {}", "x".repeat(400))})
        })
        .collect();
    let server = answering(422, status(422, "Invalid", "m", json!(causes)));
    let result = run_with(&server, Some("team-a"), &yaml(&deployment()), false).unwrap();
    let json = outcome(&result);
    let details = json["details"].as_array().unwrap();
    assert_eq!(details.len(), 20);
    let message = details[0]["message"].as_str().unwrap();
    assert!(message.chars().count() <= 300);
    assert!(message.chars().all(|c| !c.is_control()), "{message:?}");
}

#[test]
fn nothing_is_sent_for_a_text_that_is_not_ready() {
    let server = accepting();
    let mut namespaced_nowhere = deployment();
    namespaced_nowhere["metadata"]["namespace"] = json!("team-b");
    let cases: Vec<(&str, Option<&str>, String)> = vec![
        ("syntax", Some("team-a"), "a: [".to_string()),
        ("empty", Some("team-a"), String::new()),
        ("mismatch", Some("team-a"), yaml(&namespaced_nowhere)),
        ("no namespace", None, yaml(&deployment())),
        (
            "two documents",
            Some("team-a"),
            format!("{0}---\n{0}", yaml(&deployment())),
        ),
        (
            "no name",
            Some("team-a"),
            "apiVersion: apps/v1\nkind: Deployment\nmetadata: {}\n".into(),
        ),
        ("version", Some("team-a"), {
            let mut value = deployment();
            value["metadata"]["resourceVersion"] = json!("1");
            yaml(&value)
        }),
        (
            "unsupported",
            Some("team-a"),
            "apiVersion: v1\nkind: ComponentStatus\nmetadata:\n  name: q\n".into(),
        ),
        ("bad namespace", Some("Team A"), yaml(&deployment())),
    ];
    for (label, namespace, text) in cases {
        for dry_run in [true, false] {
            let error = run_with(&server, namespace, &text, dry_run)
                .expect_err(&format!("{label} must not be sent"));
            assert!(!error.is_empty(), "{label}");
        }
    }
    assert!(server.calls().is_empty(), "{:?}", server.calls());
}

#[test]
fn an_unknown_connection_never_reaches_the_network() {
    let server = accepting();
    let result = tauri::async_runtime::block_on(resource_create::create(
        &ClientCache::default(),
        &Writes::default(),
        "no-such-connection",
        Some("team-a".into()),
        &yaml(&deployment()),
        false,
    ));
    assert!(result.is_err());
    assert!(server.calls().is_empty());
}

#[test]
fn a_second_create_of_the_same_target_waits_for_the_first_and_others_are_free() {
    let server = WriteServer::start(|request| Reply {
        delay_ms: 400,
        ..stored(request, "uid-new")
    });
    let mut other = deployment();
    other["metadata"]["name"] = json!("api");
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "create-busy", config(&server.url()));
        let writes = Writes::default();
        let text = yaml(&deployment());
        let (first, second) = futures_util::future::join(
            resource_create::create(&cache, &writes, &id, Some("team-a".into()), &text, false),
            async {
                tokio::time::sleep(Duration::from_millis(100)).await;
                resource_create::create(&cache, &writes, &id, Some("team-a".into()), &text, false)
                    .await
            },
        )
        .await;
        assert_eq!(first.unwrap().state(), "applied");
        assert!(second.unwrap_err().contains("em andamento"));
        // Another name is another target; and once the first finished the target is free again.
        for text in [yaml(&other), text] {
            let again =
                resource_create::create(&cache, &writes, &id, Some("team-a".into()), &text, true)
                    .await
                    .unwrap();
            assert_eq!(again.state(), "valid");
        }
    });
    assert_eq!(posts(&server).len(), 3);
}

// ---- custom resources: the CRD and discovery decide the type, the scope and the plural ----

fn crd(scope: &str) -> String {
    json!({"kind": "CustomResourceDefinition", "apiVersion": "apiextensions.k8s.io/v1",
        "metadata": {"name": "widgets.example.com", "uid": "crd-1"},
        "spec": {"group": "example.com", "scope": scope,
            "names": {"kind": "Widget", "plural": "widgets"},
            "versions": [{"name": "v1", "served": true, "storage": true}]},
        "status": {"conditions": [{"type": "Established", "status": "True"}]}})
    .to_string()
}

fn discovery(scope: &str, kind: &str) -> String {
    let namespaced = scope == "Namespaced";
    json!({"kind": "APIResourceList", "apiVersion": "v1", "groupVersion": "example.com/v1",
        "resources": [{"name": "widgets", "singularName": "widget", "namespaced": namespaced,
            "kind": kind, "verbs": ["get", "list", "watch", "create", "delete"]}]})
    .to_string()
}

fn cluster(scope: &'static str) -> WriteServer {
    WriteServer::start(move |request| {
        let path = request.target().split('?').next().unwrap_or("");
        if request.method() == "GET" && path == DISCOVERY_PATH {
            reply(200, discovery(scope, "Widget"))
        } else if request.method() == "GET" && path == CRD_PATH {
            reply(200, crd(scope))
        } else if request.method() == "POST" {
            stored(request, "uid-widget")
        } else {
            reply(404, status(404, "NotFound", "synthetic", json!([])))
        }
    })
}

fn widget() -> Value {
    json!({"apiVersion": "example.com/v1", "kind": "Widget", "metadata": {"name": "w1"},
        "spec": {"size": 3}})
}

#[test]
fn a_namespaced_custom_resource_is_created_after_the_crd_and_discovery_agree() {
    let server = cluster("Namespaced");
    let result = run_with(&server, Some("team-a"), &yaml(&widget()), false).unwrap();
    assert_eq!(result.state(), "applied");
    let json = outcome(&result);
    assert_eq!(json["created"], json!({"name": "w1", "uid": "uid-widget"}));
    assert_eq!(
        json["target"],
        json!({"apiVersion": "example.com/v1", "kind": "Widget", "name": "w1",
            "namespace": "team-a", "scope": "namespaced"})
    );
    let calls = server.calls();
    let posts = posts(&server);
    assert_eq!(posts.len(), 1, "{calls:?}");
    assert!(
        posts[0]
            .0
            .starts_with("/apis/example.com/v1/namespaces/team-a/widgets?"),
        "{}",
        posts[0].0
    );
    assert_eq!(
        calls.last().unwrap().0,
        "POST",
        "the write comes last: {calls:?}"
    );
    assert!(calls.iter().any(|(_, target)| target == CRD_PATH));
    assert!(calls.iter().any(|(_, target)| target == DISCOVERY_PATH));
    assert!(
        calls
            .iter()
            .all(|(method, _)| method == "GET" || method == "POST")
    );
    let sent: Value = serde_json::from_str(&posts[0].1).unwrap();
    assert_eq!(sent["metadata"]["namespace"], "team-a");
    // The dry-run says the namespace and the scope the server resolved.
    let dry = run_with(&server, Some("team-a"), &yaml(&widget()), true).unwrap();
    assert_eq!(dry.state(), "valid");
    assert_eq!(outcome(&dry)["target"]["scope"], "namespaced");
}

#[test]
fn a_cluster_scoped_custom_resource_ignores_the_open_namespace_and_refuses_one_in_the_yaml() {
    let server = cluster("Cluster");
    let result = run_with(&server, Some("team-a"), &yaml(&widget()), false).unwrap();
    assert_eq!(result.state(), "applied");
    let posts = posts(&server);
    assert!(
        posts[0].0.starts_with("/apis/example.com/v1/widgets?"),
        "{}",
        posts[0].0
    );
    let sent: Value = serde_json::from_str(&posts[0].1).unwrap();
    assert!(sent["metadata"].get("namespace").is_none(), "{sent}");
    assert_eq!(outcome(&result)["target"]["scope"], "cluster");

    let mut with_namespace = widget();
    with_namespace["metadata"]["namespace"] = json!("team-a");
    let server = cluster("Cluster");
    let error = run_with(&server, Some("team-a"), &yaml(&with_namespace), false).unwrap_err();
    assert!(error.contains("não pertence a um namespace"), "{error}");
    assert!(self::posts(&server).is_empty());
}

#[test]
fn a_namespaced_custom_resource_needs_a_namespace_before_anything_is_written() {
    let server = cluster("Namespaced");
    let error = run_with(&server, None, &yaml(&widget()), false).unwrap_err();
    assert!(error.contains("escolha um no menu"), "{error}");
    assert!(posts(&server).is_empty());
}

#[test]
fn a_custom_kind_the_cluster_does_not_have_or_that_differs_from_the_crd_is_refused() {
    // The cluster does not serve the group at all.
    let server =
        WriteServer::start(|_| reply(404, status(404, "NotFound", "synthetic-secret", json!([]))));
    let error = run_with(&server, Some("team-a"), &yaml(&widget()), false).unwrap_err();
    assert!(!error.contains("synthetic-secret"), "{error}");
    assert!(posts(&server).is_empty());
    // Discovery serves another kind under the same group and version.
    let server = WriteServer::start(|request| {
        let path = request.target().split('?').next().unwrap_or("");
        if path == DISCOVERY_PATH {
            reply(200, discovery("Namespaced", "Gadget"))
        } else {
            reply(404, status(404, "NotFound", "synthetic", json!([])))
        }
    });
    let error = run_with(&server, Some("team-a"), &yaml(&widget()), false).unwrap_err();
    assert!(!error.is_empty());
    assert!(posts(&server).is_empty());
    // The CRD declares another kind than the one in the YAML.
    let mut gadget = widget();
    gadget["kind"] = json!("Gadget");
    let server = cluster("Namespaced");
    assert!(run_with(&server, Some("team-a"), &yaml(&gadget), false).is_err());
    assert!(posts(&server).is_empty());
}

#[test]
fn a_custom_resource_that_exists_is_refused_like_any_other() {
    let server = WriteServer::start(|request| {
        let path = request.target().split('?').next().unwrap_or("");
        if request.method() == "GET" && path == DISCOVERY_PATH {
            reply(200, discovery("Namespaced", "Widget"))
        } else if request.method() == "GET" && path == CRD_PATH {
            reply(200, crd("Namespaced"))
        } else {
            reply(
                409,
                status(
                    409,
                    "AlreadyExists",
                    "widgets.example.com \"w1\" already exists",
                    json!([]),
                ),
            )
        }
    });
    let result = run_with(&server, Some("team-a"), &yaml(&widget()), false).unwrap();
    assert_eq!(result.state(), "exists");
    assert_eq!(posts(&server).len(), 1);
}
