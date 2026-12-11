//! Real loopback transport for the relations of one object. Every link must come from declared
//! data (owner UID, selector, scale target), and nothing outside those requests may be sent.
use super::*;
use crate::relations::{self, Link};
use resources::ResourceRef;
use serde_json::{Value, json};

const NOT_FOUND: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","message":"synthetic-secret https://private.invalid","code":404}"#;

fn leak(text: String) -> &'static str {
    Box::leak(text.into_boxed_str())
}

fn body(value: Value) -> String {
    value.to_string()
}

/// First route whose method and path prefix match answers; anything else is a 404.
fn cluster(routes: Vec<(&str, u16, String)>) -> Server {
    let routes: Vec<(String, u16, &'static str)> = routes
        .into_iter()
        .map(|(path, status, text)| (format!("GET {path}"), status, leak(text)))
        .collect();
    Server::start(false, move |request| {
        routes
            .iter()
            .find(|(prefix, ..)| request.starts_with(prefix.as_str()))
            .map_or((404, NOT_FOUND), |(_, status, text)| (*status, *text))
    })
}

fn resource(name: &str, kind: &str, namespaced: bool) -> Value {
    json!({"name": name, "singularName": "", "namespaced": namespaced, "kind": kind, "verbs": ["get", "list"]})
}

fn discovery(group_version: &str, resources: Vec<Value>) -> String {
    body(
        json!({"kind": "APIResourceList", "apiVersion": "v1", "groupVersion": group_version, "resources": resources}),
    )
}

fn core_discovery() -> String {
    discovery(
        "v1",
        vec![
            resource("pods", "Pod", true),
            resource("secrets", "Secret", true),
            resource("nodes", "Node", false),
            resource("services", "Service", true),
            resource("configmaps", "ConfigMap", true),
            resource("serviceaccounts", "ServiceAccount", true),
            resource("persistentvolumeclaims", "PersistentVolumeClaim", true),
        ],
    )
}

fn apps_discovery() -> String {
    discovery(
        "apps/v1",
        vec![
            resource("deployments", "Deployment", true),
            resource("replicasets", "ReplicaSet", true),
            resource("statefulsets", "StatefulSet", true),
        ],
    )
}

fn object(api_version: &str, kind: &str, name: &str, namespace: Option<&str>, uid: &str) -> Value {
    json!({"apiVersion": api_version, "kind": kind,
        "metadata": {"name": name, "namespace": namespace, "uid": uid}})
}

fn with(mut value: Value, pointer: &str, field: Value) -> Value {
    let (parent, key) = pointer.rsplit_once('/').unwrap();
    value
        .pointer_mut(if parent.is_empty() { "" } else { parent })
        .unwrap()[key] = field;
    value
}

fn list(items: Vec<Value>, continue_token: Option<&str>) -> String {
    body(json!({"kind": "List", "apiVersion": "v1",
        "metadata": {"continue": continue_token}, "items": items}))
}

fn owner(api_version: &str, kind: &str, name: &str, uid: &str, controller: bool) -> Value {
    json!({"apiVersion": api_version, "kind": kind, "name": name, "uid": uid, "controller": controller})
}

fn child(kind: &str, name: &str, uid: &str, owners: Value) -> Value {
    json!({"apiVersion": "v1", "kind": kind,
        "metadata": {"name": name, "namespace": "team-a", "uid": uid, "ownerReferences": owners}})
}

fn reference(
    group: &str,
    version: &str,
    resource: &str,
    namespace: Option<&str>,
    name: &str,
    uid: &str,
) -> ResourceRef {
    ResourceRef {
        connection_id: String::new(),
        group: group.into(),
        version: version.into(),
        resource: resource.into(),
        namespace: namespace.map(str::to_string),
        name: name.into(),
        uid: uid.into(),
    }
}

async fn relations_of(
    server: &Server,
    name: &str,
    mut target: ResourceRef,
) -> Result<Value, String> {
    let cache = ClientCache::default();
    target.connection_id = register(&cache, name, config(&server.url(false)));
    relations::load(&cache, target)
        .await
        .map(|relations| serde_json::to_value(relations).unwrap())
}

fn section<'a>(relations: &'a Value, id: &str) -> &'a Value {
    relations["sections"]
        .as_array()
        .unwrap()
        .iter()
        .find(|section| section["id"] == id)
        .unwrap_or_else(|| panic!("no section {id}: {relations}"))
}

fn requests(server: &Server) -> Vec<String> {
    server.requests.lock().unwrap().clone()
}

fn never_touched_secrets(server: &Server) {
    assert!(
        requests(server).iter().all(|r| !r.contains("/secrets")),
        "{:?}",
        requests(server)
    );
}

fn pod_target() -> ResourceRef {
    reference("", "v1", "pods", Some("team-a"), "web-1", "pod-uid")
}

fn pod(owners: Value) -> String {
    body(with(
        object("v1", "Pod", "web-1", Some("team-a"), "pod-uid"),
        "/metadata/ownerReferences",
        owners,
    ))
}

#[test]
fn an_owner_is_followed_by_uid_through_discovery_and_only_that_is_requested() {
    let server = cluster(vec![
        (
            "/api/v1/namespaces/team-a/pods/web-1 ",
            200,
            pod(json!([owner(
                "apps/v1",
                "ReplicaSet",
                "web-abc",
                "rs-uid",
                true
            )])),
        ),
        ("/apis/apps/v1 ", 200, apps_discovery()),
        (
            "/apis/apps/v1/namespaces/team-a/replicasets/web-abc ",
            200,
            body(object(
                "apps/v1",
                "ReplicaSet",
                "web-abc",
                Some("team-a"),
                "rs-uid",
            )),
        ),
    ]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-owner", pod_target())
            .await
            .unwrap();
        let owners = section(&relations, "owners");
        let item = &owners["items"][0];
        assert_eq!(item["state"], "found");
        assert_eq!(item["controller"], true);
        assert_eq!(item["kind"], "ReplicaSet");
        assert_eq!(item["via"], "ownerReferences");
        assert_eq!(item["reference"]["group"], "apps");
        assert_eq!(item["reference"]["resource"], "replicasets");
        assert_eq!(item["reference"]["namespace"], "team-a");
        assert_eq!(item["reference"]["uid"], "rs-uid");
        assert!(
            !item["reference"]["connectionId"]
                .as_str()
                .unwrap()
                .is_empty()
        );
        // A Pod has no dependents search: the section says why, with no request.
        assert!(section(&relations, "owned")["note"].is_string());
        assert_eq!(requests(&server).len(), 3);
        never_touched_secrets(&server);
    });
}

// The name of an owner is written by whoever can create objects in the cluster and
// is appended to the request path unescaped. A name that is not one path segment must never be
// requested: it could read another resource (a Secret) or add query parameters.
#[test]
fn an_owner_whose_name_is_not_one_path_segment_is_never_requested() {
    for hostile in [
        "../secrets/synthetic-secret",
        "web-abc/../../secrets/x",
        "web-abc?watch=true",
        "web-abc#fragment",
        "web%2e%2e",
        "web abc",
        "..",
        ".",
    ] {
        let server = cluster(vec![
            (
                "/api/v1/namespaces/team-a/pods/web-1 ",
                200,
                pod(json!([owner(
                    "apps/v1",
                    "ReplicaSet",
                    hostile,
                    "rs-uid",
                    true
                )])),
            ),
            ("/apis/apps/v1 ", 200, apps_discovery()),
        ]);
        tauri::async_runtime::block_on(async {
            let relations = relations_of(&server, "rel-hostile-owner", pod_target())
                .await
                .unwrap();
            let item = &section(&relations, "owners")["items"][0];
            assert_eq!(item["state"], "unavailable", "{hostile}");
            assert!(item["reference"].is_null(), "{hostile}");
            // Nothing but the target itself was read: no discovery, no request for the owner.
            let sent = requests(&server);
            assert_eq!(sent.len(), 1, "{hostile}: {sent:?}");
            assert!(sent[0].contains("/pods/web-1 "), "{sent:?}");
            never_touched_secrets(&server);
        });
    }
}

#[test]
fn an_owner_name_with_the_characters_of_real_names_is_still_followed() {
    // RBAC-style names carry colons; DNS names carry dots and dashes.
    for good in ["web-abc", "system:controller:web", "a.b-c_d", "x"] {
        assert!(relations::name_ok(good), "{good}");
    }
    for bad in [
        "",
        "..",
        ".",
        "a/b",
        "a?b",
        "a#b",
        "a%2e",
        "a b",
        "a\n",
        &"a".repeat(254),
    ] {
        assert!(!relations::name_ok(bad), "{bad:?}");
    }
}

#[test]
fn owners_that_were_recreated_removed_denied_unknown_or_secret_are_each_reported_alone() {
    let owners = json!([
        owner("apps/v1", "ReplicaSet", "recreated", "old-uid", true),
        owner("apps/v1", "ReplicaSet", "gone", "gone-uid", false),
        owner("apps/v1", "ReplicaSet", "forbidden", "forbidden-uid", false),
        owner("v1", "Secret", "token", "secret-uid", false),
        owner("../v1", "ReplicaSet", "traversal", "path-uid", false),
        owner("example.com/v1", "Widget", "unknown-api", "widget-uid", false),
        owner("v1", "Node", "node-1", "node-uid", false),
        {"kind": "ReplicaSet", "name": "no-uid", "apiVersion": "apps/v1"},
    ]);
    let server = cluster(vec![
        ("/api/v1/namespaces/team-a/pods/web-1 ", 200, pod(owners)),
        ("/apis/apps/v1 ", 200, apps_discovery()),
        ("/api/v1 ", 200, core_discovery()),
        (
            "/apis/apps/v1/namespaces/team-a/replicasets/recreated ",
            200,
            body(object("apps/v1", "ReplicaSet", "recreated", Some("team-a"), "new-uid")),
        ),
        (
            "/apis/apps/v1/namespaces/team-a/replicasets/forbidden ",
            403,
            r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","message":"synthetic-secret","code":403}"#.into(),
        ),
        (
            "/api/v1/nodes/node-1 ",
            200,
            body(object("v1", "Node", "node-1", None, "node-uid")),
        ),
    ]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-owners", pod_target())
            .await
            .unwrap();
        let items = section(&relations, "owners")["items"]
            .as_array()
            .unwrap()
            .clone();
        let states: Vec<_> = items.iter().map(|i| i["state"].as_str().unwrap()).collect();
        assert_eq!(
            states,
            [
                "uid-mismatch",
                "missing",
                "denied",
                "skipped",
                "unavailable",
                "unavailable",
                "found",
                "unavailable"
            ]
        );
        // Only the found owner can be opened; the others never carry a reference.
        for (index, item) in items.iter().enumerate() {
            assert_eq!(item["reference"].is_object(), index == 6, "{item}");
        }
        // A cluster-scoped owner has no namespace.
        assert!(items[6]["namespace"].is_null());
        assert_eq!(items[6]["reference"]["resource"], "nodes");
        assert!(items[6]["reference"]["namespace"].is_null());
        // The name of a recreated owner is kept, never its new UID.
        assert_eq!(items[0]["uid"], "old-uid");
        let wire = relations.to_string();
        assert!(!wire.contains("new-uid") && !wire.contains("synthetic-secret"));
        let sent = requests(&server);
        never_touched_secrets(&server);
        assert!(
            !sent
                .iter()
                .any(|r| r.contains("..") || r.contains("secrets"))
        );
        assert!(!sent.iter().any(|r| r.contains("/replicasets/traversal")));
        // Discovery of a repeated apiVersion/kind is reused: one request for apps/v1.
        assert_eq!(
            sent.iter()
                .filter(|r| r.starts_with("GET /apis/apps/v1 "))
                .count(),
            1
        );
    });
}

#[test]
fn more_than_eight_owners_are_truncated_and_discovery_is_reused() {
    let owners: Vec<Value> = (0..10)
        .map(|n| {
            owner(
                "apps/v1",
                "ReplicaSet",
                &format!("rs-{n}"),
                &format!("uid-{n}"),
                false,
            )
        })
        .collect();
    let mut routes = vec![
        (
            "/api/v1/namespaces/team-a/pods/web-1 ",
            200,
            pod(json!(owners)),
        ),
        ("/apis/apps/v1 ", 200, apps_discovery()),
    ];
    for n in 0..10 {
        routes.push((
            leak(format!(
                "/apis/apps/v1/namespaces/team-a/replicasets/rs-{n} "
            )),
            200,
            body(object(
                "apps/v1",
                "ReplicaSet",
                &format!("rs-{n}"),
                Some("team-a"),
                &format!("uid-{n}"),
            )),
        ));
    }
    let server = cluster(routes);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-many", pod_target())
            .await
            .unwrap();
        let owners = section(&relations, "owners");
        assert_eq!(owners["items"].as_array().unwrap().len(), 8);
        assert_eq!(owners["truncated"], true);
        assert_eq!(
            requests(&server)
                .iter()
                .filter(|r| r.starts_with("GET /apis/apps/v1 "))
                .count(),
            1
        );
    });
}

fn deployment(selector: Value) -> String {
    body(with(
        object("apps/v1", "Deployment", "web", Some("team-a"), "dep-uid"),
        "/spec",
        json!({"selector": selector}),
    ))
}

fn deployment_target() -> ResourceRef {
    reference(
        "apps",
        "v1",
        "deployments",
        Some("team-a"),
        "web",
        "dep-uid",
    )
}

#[test]
fn dependents_are_the_listed_objects_that_name_the_uid_never_look_alikes() {
    let replicasets = list(
        vec![
            child(
                "ReplicaSet",
                "web-abc",
                "rs-1",
                json!([{"uid": "dep-uid", "controller": true}]),
            ),
            // Same labels and a name that starts with the deployment's, but another owner.
            child(
                "ReplicaSet",
                "web-foreign",
                "rs-2",
                json!([{"uid": "someone-else", "controller": true}]),
            ),
            // Same labels, no owner at all.
            child("ReplicaSet", "web-orphan", "rs-3", json!([])),
            {
                let mut unowned = child("ReplicaSet", "web-bare", "rs-4", json!(null));
                unowned["metadata"]
                    .as_object_mut()
                    .unwrap()
                    .remove("ownerReferences");
                unowned
            },
            // Owned but with an unusable identity: dropped, never guessed.
            child("ReplicaSet", "", "rs-5", json!([{"uid": "dep-uid"}])),
        ],
        Some("private-next"),
    );
    let server = cluster(vec![
        (
            "/apis/apps/v1/namespaces/team-a/deployments/web ",
            200,
            deployment(json!({"matchLabels": {"app": "web"}})),
        ),
        (
            "/apis/apps/v1/namespaces/team-a/replicasets?",
            200,
            replicasets,
        ),
    ]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-deploy", deployment_target())
            .await
            .unwrap();
        let owned = section(&relations, "owned");
        let items = owned["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["name"], "web-abc");
        assert_eq!(items[0]["controller"], true);
        assert_eq!(items[0]["via"], "ownerReferences");
        assert_eq!(items[0]["reference"]["group"], "apps");
        assert_eq!(owned["truncated"], true);
        assert!(!relations.to_string().contains("private-next"));
        let list = requests(&server)
            .into_iter()
            .find(|r| r.contains("/replicasets?"))
            .unwrap();
        assert!(list.contains("limit=200") && list.contains("labelSelector=app%3Dweb"));
        never_touched_secrets(&server);
    });
}

#[test]
fn a_selector_that_is_absent_empty_or_invalid_searches_nothing() {
    for selector in [
        json!(null),
        json!({}),
        json!({"matchLabels": {"app": "a,b"}}),
    ] {
        let server = cluster(vec![(
            "/apis/apps/v1/namespaces/team-a/deployments/web ",
            200,
            deployment(selector),
        )]);
        tauri::async_runtime::block_on(async {
            let relations = relations_of(&server, "rel-noselector", deployment_target())
                .await
                .unwrap();
            let owned = section(&relations, "owned");
            assert!(owned["items"].as_array().unwrap().is_empty());
            assert!(
                owned["note"]
                    .as_str()
                    .unwrap()
                    .contains("nenhum ReplicaSet")
            );
            assert_eq!(requests(&server).len(), 1);
        });
    }
}

#[test]
fn workloads_find_their_pods_by_selector_and_uid_and_cronjobs_find_jobs_by_uid() {
    let pods = list(
        vec![
            child(
                "Pod",
                "web-1",
                "pod-1",
                json!([{"uid": "rs-uid", "controller": true}]),
            ),
            child("Pod", "web-2", "pod-2", json!([{"uid": "other"}])),
        ],
        None,
    );
    let jobs = list(
        vec![
            child(
                "Job",
                "nightly-1",
                "job-1",
                json!([{"uid": "cron-uid", "controller": true}]),
            ),
            child("Job", "nightly-2", "job-2", json!([{"uid": "stranger"}])),
        ],
        None,
    );
    let server = cluster(vec![
        (
            "/apis/apps/v1/namespaces/team-a/replicasets/web-abc ",
            200,
            body(with(
                object("apps/v1", "ReplicaSet", "web-abc", Some("team-a"), "rs-uid"),
                "/spec",
                json!({"selector": {"matchExpressions": [{"key": "app", "operator": "In", "values": ["web"]}]}}),
            )),
        ),
        ("/api/v1/namespaces/team-a/pods?", 200, pods),
        (
            "/apis/batch/v1/namespaces/team-a/cronjobs/nightly ",
            200,
            body(object(
                "batch/v1",
                "CronJob",
                "nightly",
                Some("team-a"),
                "cron-uid",
            )),
        ),
        ("/apis/batch/v1/namespaces/team-a/jobs?", 200, jobs),
    ]);
    tauri::async_runtime::block_on(async {
        let replicaset = reference(
            "apps",
            "v1",
            "replicasets",
            Some("team-a"),
            "web-abc",
            "rs-uid",
        );
        let relations = relations_of(&server, "rel-rs", replicaset).await.unwrap();
        let items = section(&relations, "owned")["items"]
            .as_array()
            .unwrap()
            .clone();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["name"], "web-1");
        assert_eq!(items[0]["reference"]["resource"], "pods");
        let list = requests(&server)
            .into_iter()
            .find(|r| r.contains("/pods?"))
            .unwrap();
        assert!(list.contains("labelSelector=app+in+%28web%29"), "{list}");

        let cronjob = reference(
            "batch",
            "v1",
            "cronjobs",
            Some("team-a"),
            "nightly",
            "cron-uid",
        );
        let relations = relations_of(&server, "rel-cron", cronjob).await.unwrap();
        let items = section(&relations, "owned")["items"]
            .as_array()
            .unwrap()
            .clone();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["name"], "nightly-1");
        let list = requests(&server)
            .into_iter()
            .find(|r| r.contains("/jobs?"))
            .unwrap();
        assert!(!list.contains("labelSelector"));
    });
}

#[test]
fn a_service_selects_pods_by_its_selector_and_owns_endpoint_slices_by_uid() {
    let pods = list(
        vec![
            child("Pod", "web-1", "pod-1", json!([])),
            child("Pod", "web-2", "pod-2", json!([])),
        ],
        None,
    );
    let slices = list(
        vec![
            child(
                "EndpointSlice",
                "web-abcde",
                "slice-1",
                json!([{"uid": "svc-uid", "controller": true}]),
            ),
            child(
                "EndpointSlice",
                "web-other",
                "slice-2",
                json!([{"uid": "another-service"}]),
            ),
        ],
        None,
    );
    let service = |selector: Value| {
        body(with(
            object("v1", "Service", "web", Some("team-a"), "svc-uid"),
            "/spec",
            json!({"selector": selector}),
        ))
    };
    let target = reference("", "v1", "services", Some("team-a"), "web", "svc-uid");
    let server = cluster(vec![
        (
            "/api/v1/namespaces/team-a/services/web ",
            200,
            service(json!({"app": "web", "tier": "api"})),
        ),
        ("/api/v1/namespaces/team-a/pods?", 200, pods),
        (
            "/apis/discovery.k8s.io/v1/namespaces/team-a/endpointslices?",
            200,
            slices,
        ),
    ]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-svc", target.clone())
            .await
            .unwrap();
        let selected = section(&relations, "selected");
        assert_eq!(selected["items"].as_array().unwrap().len(), 2);
        assert_eq!(selected["items"][0]["via"], "spec.selector");
        let owned = section(&relations, "owned");
        assert_eq!(owned["items"].as_array().unwrap().len(), 1);
        assert_eq!(owned["items"][0]["name"], "web-abcde");
        let sent = requests(&server);
        let pods = sent.iter().find(|r| r.contains("/pods?")).unwrap();
        assert!(
            pods.contains("labelSelector=app%3Dweb%2Ctier%3Dapi"),
            "{pods}"
        );
        let slices = sent
            .iter()
            .find(|r| r.contains("/endpointslices?"))
            .unwrap();
        assert!(
            slices.contains("labelSelector=kubernetes.io%2Fservice-name%3Dweb"),
            "{slices}"
        );
    });
    // Without a selector no Pod is selected and none is listed.
    let server = cluster(vec![
        (
            "/api/v1/namespaces/team-a/services/web ",
            200,
            service(json!({})),
        ),
        (
            "/apis/discovery.k8s.io/v1/namespaces/team-a/endpointslices?",
            200,
            list(vec![], None),
        ),
    ]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-svc-bare", target).await.unwrap();
        let selected = section(&relations, "selected");
        assert!(selected["items"].as_array().unwrap().is_empty());
        assert!(
            selected["note"]
                .as_str()
                .unwrap()
                .contains("não declara seletor")
        );
        assert!(!requests(&server).iter().any(|r| r.contains("/pods?")));
    });
}

#[test]
fn policies_and_budgets_select_pods_by_their_declared_selector_only() {
    let pods = list(vec![child("Pod", "web-1", "pod-1", json!([]))], None);
    let policy = |selector: Value| {
        body(with(
            object(
                "networking.k8s.io/v1",
                "NetworkPolicy",
                "deny",
                Some("team-a"),
                "np-uid",
            ),
            "/spec",
            json!({"podSelector": selector}),
        ))
    };
    let target = reference(
        "networking.k8s.io",
        "v1",
        "networkpolicies",
        Some("team-a"),
        "deny",
        "np-uid",
    );
    for (selector, labels, note) in [
        (json!({}), None, Some("Seletor vazio")),
        (
            json!({"matchLabels": {"app": "db"}, "matchExpressions": [{"key": "env", "operator": "NotIn", "values": ["dev"]}]}),
            Some("labelSelector=app%3Ddb%2Cenv+notin+%28dev%29"),
            None,
        ),
        (
            json!({"matchLabels": {"app": "a b"}}),
            None,
            Some("inválido"),
        ),
    ] {
        let server = cluster(vec![
            (
                "/apis/networking.k8s.io/v1/namespaces/team-a/networkpolicies/deny ",
                200,
                policy(selector),
            ),
            ("/api/v1/namespaces/team-a/pods?", 200, pods.clone()),
        ]);
        tauri::async_runtime::block_on(async {
            let relations = relations_of(&server, "rel-np", target.clone())
                .await
                .unwrap();
            let selected = section(&relations, "selected");
            let pod_lists: Vec<_> = requests(&server)
                .into_iter()
                .filter(|r| r.contains("/pods?"))
                .collect();
            match (labels, note) {
                (Some(labels), _) => {
                    assert_eq!(selected["items"].as_array().unwrap().len(), 1);
                    assert!(pod_lists[0].contains(labels), "{}", pod_lists[0]);
                }
                (None, Some(note)) if note == "Seletor vazio" => {
                    assert_eq!(selected["items"].as_array().unwrap().len(), 1);
                    assert!(selected["note"].as_str().unwrap().contains(note));
                    assert!(!pod_lists[0].contains("labelSelector"));
                }
                _ => {
                    assert!(selected["items"].as_array().unwrap().is_empty());
                    assert!(selected["note"].as_str().unwrap().contains("inválido"));
                    assert!(pod_lists.is_empty());
                }
            }
        });
    }
    let budget = body(with(
        object(
            "policy/v1",
            "PodDisruptionBudget",
            "web",
            Some("team-a"),
            "pdb-uid",
        ),
        "/spec",
        json!({"selector": {"matchLabels": {"app": "web"}}}),
    ));
    let server = cluster(vec![
        (
            "/apis/policy/v1/namespaces/team-a/poddisruptionbudgets/web ",
            200,
            budget,
        ),
        ("/api/v1/namespaces/team-a/pods?", 200, pods),
    ]);
    tauri::async_runtime::block_on(async {
        let target = reference(
            "policy",
            "v1",
            "poddisruptionbudgets",
            Some("team-a"),
            "web",
            "pdb-uid",
        );
        let relations = relations_of(&server, "rel-pdb", target).await.unwrap();
        assert_eq!(
            section(&relations, "selected")["items"][0]["via"],
            "spec.selector"
        );
    });
}

#[test]
fn an_hpa_follows_only_its_declared_scale_target() {
    let hpa = |scale_target: Value| {
        body(with(
            object(
                "autoscaling/v2",
                "HorizontalPodAutoscaler",
                "web",
                Some("team-a"),
                "hpa-uid",
            ),
            "/spec",
            json!({"scaleTargetRef": scale_target}),
        ))
    };
    let target = reference(
        "autoscaling",
        "v2",
        "horizontalpodautoscalers",
        Some("team-a"),
        "web",
        "hpa-uid",
    );
    let path = "/apis/autoscaling/v2/namespaces/team-a/horizontalpodautoscalers/web ";
    let declared = json!({"apiVersion": "apps/v1", "kind": "Deployment", "name": "web"});
    let server = cluster(vec![
        (path, 200, hpa(declared.clone())),
        ("/apis/apps/v1 ", 200, apps_discovery()),
        (
            "/apis/apps/v1/namespaces/team-a/deployments/web ",
            200,
            body(object(
                "apps/v1",
                "Deployment",
                "web",
                Some("team-a"),
                "live-uid",
            )),
        ),
    ]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-hpa", target.clone())
            .await
            .unwrap();
        let item = &section(&relations, "target")["items"][0];
        assert_eq!(item["state"], "found");
        assert_eq!(item["via"], "scaleTargetRef");
        // No UID is declared, so the live one is reported.
        assert_eq!(item["uid"], "live-uid");
        assert_eq!(item["reference"]["resource"], "deployments");
    });
    let server = cluster(vec![
        (path, 200, hpa(declared)),
        ("/apis/apps/v1 ", 200, apps_discovery()),
    ]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-hpa-missing", target.clone())
            .await
            .unwrap();
        assert_eq!(
            section(&relations, "target")["items"][0]["state"],
            "missing"
        );
    });
    let server = cluster(vec![(path, 200, hpa(json!({"kind": "Deployment"})))]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-hpa-bare", target).await.unwrap();
        let section = section(&relations, "target");
        assert!(section["items"].as_array().unwrap().is_empty());
        assert!(section["note"].as_str().unwrap().contains("scaleTargetRef"));
    });
}

#[test]
fn a_denied_section_does_not_hide_the_others_and_never_leaks_the_cluster_message() {
    let forbidden = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","message":"synthetic-secret https://private.invalid","code":403}"#;
    let target = deployment_target();
    let server = cluster(vec![
        (
            "/apis/apps/v1/namespaces/team-a/deployments/web ",
            200,
            body(with(
                with(
                    object("apps/v1", "Deployment", "web", Some("team-a"), "dep-uid"),
                    "/metadata/ownerReferences",
                    json!([owner("apps/v1", "ReplicaSet", "parent", "parent-uid", true)]),
                ),
                "/spec",
                json!({"selector": {"matchLabels": {"app": "web"}}}),
            )),
        ),
        ("/apis/apps/v1 ", 200, apps_discovery()),
        (
            "/apis/apps/v1/namespaces/team-a/replicasets/parent ",
            200,
            body(object(
                "apps/v1",
                "ReplicaSet",
                "parent",
                Some("team-a"),
                "parent-uid",
            )),
        ),
        (
            "/apis/apps/v1/namespaces/team-a/replicasets?",
            403,
            forbidden.into(),
        ),
    ]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-denied", target).await.unwrap();
        assert_eq!(section(&relations, "owners")["items"][0]["state"], "found");
        let owned = section(&relations, "owned");
        assert_eq!(owned["denied"], true);
        assert_eq!(
            owned["error"],
            "Sem permissão para listar replicasets neste escopo."
        );
        let wire = relations.to_string();
        assert!(!wire.contains("synthetic-secret") && !wire.contains("private.invalid"));
    });
}

#[test]
fn a_recreated_target_or_a_retyped_object_yields_no_relations() {
    for object in [
        object(
            "apps/v1",
            "Deployment",
            "web",
            Some("team-a"),
            "recreated-uid",
        ),
        object("apps/v1", "StatefulSet", "web", Some("team-a"), "dep-uid"),
        object("apps/v1", "Deployment", "web", Some("team-b"), "dep-uid"),
    ] {
        let server = cluster(vec![(
            "/apis/apps/v1/namespaces/team-a/deployments/web ",
            200,
            body(object),
        )]);
        tauri::async_runtime::block_on(async {
            let error = relations_of(&server, "rel-replaced", deployment_target())
                .await
                .unwrap_err();
            assert!(error.contains("recriado"), "{error}");
            assert_eq!(requests(&server).len(), 1);
        });
    }
}

#[test]
fn secrets_and_malformed_references_are_refused_before_any_io() {
    let server = cluster(vec![]);
    tauri::async_runtime::block_on(async {
        let secret = reference("", "v1", "secrets", Some("team-a"), "token", "secret-uid");
        assert_eq!(
            relations_of(&server, "rel-secret", secret)
                .await
                .unwrap_err(),
            "Secrets não são consultados nem seguidos."
        );
        let mut invalid = pod_target();
        invalid.uid = "uid,x=1".into();
        assert!(relations_of(&server, "rel-invalid", invalid).await.is_err());
        let mut invalid = pod_target();
        invalid.group = "Example.COM".into();
        assert!(
            relations_of(&server, "rel-invalid-group", invalid)
                .await
                .is_err()
        );
        assert!(requests(&server).is_empty());
    });
}

fn widget_crd() -> String {
    body(
        json!({"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinition",
        "metadata": {"name": "widgets.example.com", "uid": "crd-uid"},
        "spec": {"group": "example.com", "scope": "Namespaced",
            "names": {"kind": "Widget", "plural": "widgets"},
            "versions": [{"name": "v1", "served": true, "storage": true}]},
        "status": {"conditions": [{"type": "Established", "status": "True"}]}}),
    )
}

#[test]
fn a_custom_resource_has_owners_by_uid_but_no_invented_dependents() {
    let widget = body(with(
        object("example.com/v1", "Widget", "w1", Some("team-a"), "w1-uid"),
        "/metadata/ownerReferences",
        json!([owner("apps/v1", "Deployment", "web", "dep-uid", true)]),
    ));
    let server = cluster(vec![
        (
            "/apis/apiextensions.k8s.io/v1/customresourcedefinitions/widgets.example.com ",
            200,
            widget_crd(),
        ),
        (
            "/apis/example.com/v1 ",
            200,
            discovery("example.com/v1", vec![resource("widgets", "Widget", true)]),
        ),
        (
            "/apis/example.com/v1/namespaces/team-a/widgets/w1 ",
            200,
            widget,
        ),
        ("/apis/apps/v1 ", 200, apps_discovery()),
        (
            "/apis/apps/v1/namespaces/team-a/deployments/web ",
            200,
            body(object(
                "apps/v1",
                "Deployment",
                "web",
                Some("team-a"),
                "dep-uid",
            )),
        ),
    ]);
    tauri::async_runtime::block_on(async {
        let target = reference(
            "example.com",
            "v1",
            "widgets",
            Some("team-a"),
            "w1",
            "w1-uid",
        );
        let relations = relations_of(&server, "rel-custom", target).await.unwrap();
        assert_eq!(section(&relations, "owners")["items"][0]["state"], "found");
        assert_eq!(
            section(&relations, "owners")["items"][0]["reference"]["group"],
            "apps"
        );
        let owned = section(&relations, "owned");
        assert!(owned["items"].as_array().unwrap().is_empty());
        assert!(
            owned["note"]
                .as_str()
                .unwrap()
                .contains("não filtra por proprietário")
        );
        never_touched_secrets(&server);
    });
}

#[test]
fn a_custom_target_whose_crd_is_gone_has_no_relations() {
    let server = cluster(vec![]);
    tauri::async_runtime::block_on(async {
        let target = reference(
            "example.com",
            "v1",
            "widgets",
            Some("team-a"),
            "w1",
            "w1-uid",
        );
        let error = relations_of(&server, "rel-crd-gone", target)
            .await
            .unwrap_err();
        assert!(error.contains("não existe neste cluster"), "{error}");
        assert!(!error.contains("synthetic-secret"));
        assert_eq!(requests(&server).len(), 1);
    });
}

#[test]
fn link_states_cover_found_missing_mismatch_denied_unavailable_and_skipped() {
    let all = [
        Link::Found,
        Link::Missing,
        Link::UidMismatch,
        Link::Denied,
        Link::Unavailable,
        Link::Skipped,
    ];
    let names: Vec<String> = all
        .iter()
        .map(|state| {
            serde_json::to_value(state)
                .unwrap()
                .as_str()
                .unwrap()
                .to_string()
        })
        .collect();
    assert_eq!(
        names,
        [
            "found",
            "missing",
            "uid-mismatch",
            "denied",
            "unavailable",
            "skipped"
        ]
    );
}

// References written in the Pod spec.
const FORBIDDEN: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","message":"synthetic-secret","code":403}"#;

fn pod_with_spec(spec: Value) -> String {
    body(with(
        object("v1", "Pod", "web-1", Some("team-a"), "pod-uid"),
        "/spec",
        spec,
    ))
}

fn named(kind: &str, name: &str, uid: &str) -> String {
    body(object("v1", kind, name, Some("team-a"), uid))
}

fn items_of(section: &Value) -> Vec<(&str, &str, &str, &str)> {
    section["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| {
            (
                item["kind"].as_str().unwrap(),
                item["name"].as_str().unwrap(),
                item["state"].as_str().unwrap(),
                item["via"].as_str().unwrap(),
            )
        })
        .collect()
}

#[test]
fn spec_references_are_read_by_name_found_missing_or_denied_and_secrets_are_never_requested() {
    let spec = json!({
        "serviceAccountName": "web-sa",
        "imagePullSecrets": [{"name": "registry-pull"}],
        "volumes": [
            {"name": "cfg", "configMap": {"name": "web-config"}},
            {"name": "tls", "secret": {"secretName": "web-tls"}},
            {"name": "data", "persistentVolumeClaim": {"claimName": "web-data"}},
            {"name": "x", "configMap": {"name": "locked"}}
        ],
        "containers": [{"name": "app",
            "env": [{"name": "A", "valueFrom": {"secretKeyRef": {"name": "web-env", "key": "k"}}}],
            "envFrom": [{"configMapRef": {"name": "web-config"}}]}]
    });
    let server = cluster(vec![
        (
            "/api/v1/namespaces/team-a/pods/web-1 ",
            200,
            pod_with_spec(spec),
        ),
        ("/api/v1 ", 200, core_discovery()),
        (
            "/api/v1/namespaces/team-a/serviceaccounts/web-sa ",
            200,
            named("ServiceAccount", "web-sa", "sa-uid"),
        ),
        (
            "/api/v1/namespaces/team-a/configmaps/web-config ",
            200,
            named("ConfigMap", "web-config", "cm-uid"),
        ),
        (
            "/api/v1/namespaces/team-a/configmaps/locked ",
            403,
            FORBIDDEN.into(),
        ),
    ]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-refs", pod_target())
            .await
            .unwrap();
        let references = section(&relations, "references");
        assert_eq!(
            items_of(references),
            vec![
                (
                    "ServiceAccount",
                    "web-sa",
                    "found",
                    "spec.serviceAccountName"
                ),
                (
                    "Secret",
                    "registry-pull",
                    "skipped",
                    "spec.imagePullSecrets"
                ),
                ("ConfigMap", "web-config", "found", "spec.volumes"),
                ("Secret", "web-tls", "skipped", "spec.volumes"),
                (
                    "PersistentVolumeClaim",
                    "web-data",
                    "missing",
                    "spec.volumes"
                ),
                ("ConfigMap", "locked", "denied", "spec.volumes"),
                ("Secret", "web-env", "skipped", "spec.containers.env"),
                (
                    "ConfigMap",
                    "web-config",
                    "found",
                    "spec.containers.envFrom"
                ),
            ]
        );
        let found = &references["items"][0];
        assert_eq!(found["reference"]["resource"], "serviceaccounts");
        assert_eq!(found["reference"]["group"], "");
        assert_eq!(found["reference"]["namespace"], "team-a");
        assert_eq!(found["reference"]["uid"], "sa-uid");
        assert_eq!(found["controller"], false);
        // A Secret carries only the name written in the spec: no identity, never opened.
        let secret = &references["items"][1];
        assert_eq!(secret["uid"], Value::Null);
        assert_eq!(secret["reference"], Value::Null);
        assert_eq!(secret["namespace"], "team-a");
        // The missing claim names its namespace and has nothing to open.
        let missing = &references["items"][4];
        assert_eq!(missing["namespace"], "team-a");
        assert_eq!(missing["reference"], Value::Null);
        assert_eq!(references["truncated"], false);
        assert_eq!(references["error"], Value::Null);
        never_touched_secrets(&server);
        let sent = requests(&server);
        // web-config is used twice and read once; each kind is discovered once.
        assert_eq!(
            sent.iter()
                .filter(|r| r.contains("/configmaps/web-config "))
                .count(),
            1,
            "{sent:?}"
        );
        assert_eq!(
            sent.iter()
                .filter(|r| r.starts_with("GET /api/v1 "))
                .count(),
            3,
            "{sent:?}"
        );
        // The pod itself, 3 discoveries, then service account, config map, claim and locked map.
        assert_eq!(sent.len(), 8, "{sent:?}");
    });
}

#[test]
fn a_reference_with_a_hostile_name_is_dropped_before_any_request() {
    let spec = json!({
        "serviceAccountName": "../../secrets/token",
        "volumes": [
            {"name": "a", "configMap": {"name": "a/b"}},
            {"name": "b", "configMap": {"name": "x?watch=true"}},
            {"name": "c", "persistentVolumeClaim": {"claimName": "ok-claim"}}
        ]
    });
    let server = cluster(vec![
        (
            "/api/v1/namespaces/team-a/pods/web-1 ",
            200,
            pod_with_spec(spec),
        ),
        ("/api/v1 ", 200, core_discovery()),
        (
            "/api/v1/namespaces/team-a/persistentvolumeclaims/ok-claim ",
            200,
            named("PersistentVolumeClaim", "ok-claim", "pvc-uid"),
        ),
    ]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-hostile", pod_target())
            .await
            .unwrap();
        let references = section(&relations, "references");
        assert_eq!(
            items_of(references),
            vec![("PersistentVolumeClaim", "ok-claim", "found", "spec.volumes")]
        );
        assert_eq!(
            references["note"],
            "Referências com nome inválido foram ignoradas."
        );
        let sent = requests(&server);
        assert!(
            sent.iter()
                .all(|r| !r.contains("secrets") && !r.contains("watch")),
            "{sent:?}"
        );
        assert_eq!(sent.len(), 3, "{sent:?}");
    });
}

#[test]
fn a_workload_reads_references_from_its_pod_template_and_a_missing_template_lists_none() {
    let with_template = body(with(
        object("apps/v1", "Deployment", "web", Some("team-a"), "dep-uid"),
        "/spec",
        json!({"selector": {"matchLabels": {"app": "web"}},
            "template": {"spec": {"serviceAccountName": "web-sa"}}}),
    ));
    let server = cluster(vec![
        (
            "/apis/apps/v1/namespaces/team-a/deployments/web ",
            200,
            with_template,
        ),
        (
            "/apis/apps/v1/namespaces/team-a/replicasets?",
            200,
            list(vec![], None),
        ),
        ("/api/v1 ", 200, core_discovery()),
        (
            "/api/v1/namespaces/team-a/serviceaccounts/web-sa ",
            200,
            named("ServiceAccount", "web-sa", "sa-uid"),
        ),
    ]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-template", deployment_target())
            .await
            .unwrap();
        assert_eq!(
            items_of(section(&relations, "references")),
            vec![(
                "ServiceAccount",
                "web-sa",
                "found",
                "spec.serviceAccountName"
            )]
        );
    });
    // No template at all (or a malformed spec): the section is not added, nothing is requested.
    let server = cluster(vec![
        (
            "/apis/apps/v1/namespaces/team-a/deployments/web ",
            200,
            deployment(json!({"matchLabels": {"app": "web"}})),
        ),
        (
            "/apis/apps/v1/namespaces/team-a/replicasets?",
            200,
            list(vec![], None),
        ),
    ]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-no-template", deployment_target())
            .await
            .unwrap();
        let ids: Vec<&str> = relations["sections"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["id"].as_str().unwrap())
            .collect();
        assert!(!ids.contains(&"references"), "{ids:?}");
        assert!(
            requests(&server).iter().all(|r| !r.contains("/api/v1")),
            "{:?}",
            requests(&server)
        );
    });
}

#[test]
fn kinds_without_a_pod_spec_never_get_a_references_section() {
    let server = cluster(vec![
        (
            "/api/v1/namespaces/team-a/services/svc ",
            200,
            body(with(
                object("v1", "Service", "svc", Some("team-a"), "svc-uid"),
                "/spec",
                json!({"selector": {"app": "web"}, "serviceAccountName": "ignored"}),
            )),
        ),
        ("/api/v1/namespaces/team-a/pods?", 200, list(vec![], None)),
        (
            "/apis/discovery.k8s.io/v1/namespaces/team-a/endpointslices?",
            200,
            list(vec![], None),
        ),
    ]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(
            &server,
            "rel-service",
            reference("", "v1", "services", Some("team-a"), "svc", "svc-uid"),
        )
        .await
        .unwrap();
        assert!(
            relations["sections"]
                .as_array()
                .unwrap()
                .iter()
                .all(|s| s["id"] != "references")
        );
    });
}

#[test]
fn more_than_the_limit_of_references_is_truncated_and_reads_only_the_listed_ones() {
    let volumes: Vec<Value> = (0..65)
        .map(|n| json!({"name": format!("v{n}"), "secret": {"secretName": format!("s-{n}")}}))
        .collect();
    let server = cluster(vec![(
        "/api/v1/namespaces/team-a/pods/web-1 ",
        200,
        pod_with_spec(json!({"volumes": volumes})),
    )]);
    tauri::async_runtime::block_on(async {
        let relations = relations_of(&server, "rel-cap", pod_target())
            .await
            .unwrap();
        let references = section(&relations, "references");
        assert_eq!(references["items"].as_array().unwrap().len(), 60);
        assert_eq!(references["truncated"], true);
        // Only Secrets: listed by name, so only the pod itself was requested.
        assert_eq!(requests(&server).len(), 1, "{:?}", requests(&server));
    });
}
