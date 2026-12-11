//! Loopback transport of the GitOps marks in details and listings.
use super::*;
use crate::custom_resources::{self, CustomTarget, ListCustomRequest};
use resources::{ListResourcesRequest, ResourceRef};
use serde_json::json;

fn leak(value: Value) -> &'static str {
    Box::leak(value.to_string().into_boxed_str())
}

fn deployment(name: &str, uid: &str, tracking: &str) -> Value {
    json!({"apiVersion": "apps/v1", "kind": "Deployment",
        "metadata": {"name": name, "namespace": "team-a", "uid": uid,
            "labels": {"kustomize.toolkit.fluxcd.io/name": "apps",
                "kustomize.toolkit.fluxcd.io/namespace": "flux-system"},
            "annotations": {"argocd.argoproj.io/tracking-id": tracking}}})
}

fn target(id: String, group: &str, resource: &str) -> ResourceRef {
    ResourceRef {
        connection_id: id,
        group: group.into(),
        version: "v1".into(),
        resource: resource.into(),
        namespace: Some("team-a".into()),
        name: "web".into(),
        uid: "uid-1".into(),
    }
}

const NO_EVENTS: &str = r#"{"apiVersion":"v1","kind":"EventList","metadata":{},"items":[]}"#;

fn detail_of(object: &'static str, group: &str, resource: &str) -> (Value, Vec<String>) {
    let server = Server::start(false, move |request| {
        (
            200,
            if request.contains("/events?") {
                NO_EVENTS
            } else {
                object
            },
        )
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "gitops", config(&server.url(false)));
        let detail = resource_detail::load(&cache, target(id, group, resource))
            .await
            .unwrap();
        let requests = server.requests.lock().unwrap().clone();
        (serde_json::to_value(detail).unwrap(), requests)
    })
}

#[test]
fn the_detail_reports_the_marks_of_the_object_it_read_and_asks_nothing_else() {
    let object = leak(deployment(
        "web",
        "uid-1",
        "loja:apps/Deployment:team-a/web",
    ));
    let (detail, requests) = detail_of(object, "apps", "deployments");
    assert_eq!(
        detail["gitops"],
        json!([
            {"tool": "argocd", "owner": {"name": "loja", "namespace": null},
                "evidence": "annotation", "reconcileDisabled": false},
            {"tool": "fluxKustomization", "owner": {"name": "apps", "namespace": "flux-system"},
                "evidence": "label", "reconcileDisabled": false},
        ])
    );
    assert_eq!(requests.len(), 2, "{requests:?}");
    assert!(requests[0].starts_with("GET /apis/apps/v1/namespaces/team-a/deployments/web"));
    assert!(requests[1].starts_with("GET /api/v1/namespaces/team-a/events?"));
}

#[test]
fn the_detail_omits_the_field_when_nothing_marks_the_object() {
    let copied = leak(json!({"apiVersion": "apps/v1", "kind": "ReplicaSet",
        "metadata": {"name": "web", "namespace": "team-a", "uid": "uid-1",
            "labels": {"app.kubernetes.io/instance": "loja"},
            "annotations": {"argocd.argoproj.io/tracking-id": "loja:apps/Deployment:team-a/web"}}}));
    let (detail, _) = detail_of(copied, "apps", "replicasets");
    assert!(detail.get("gitops").is_none(), "{detail}");
}

#[test]
fn a_secret_detail_reports_its_marks_with_a_single_request() {
    let secret = leak(json!({"apiVersion": "v1", "kind": "Secret",
        "metadata": {"name": "web", "namespace": "team-a", "uid": "uid-1",
            "annotations": {"argocd.argoproj.io/tracking-id": "loja:/Secret:team-a/web"}},
        "data": {"synthetic": "c3ludGhldGlj"}}));
    let (detail, requests) = detail_of(secret, "", "secrets");
    assert_eq!(detail["gitops"][0]["owner"]["name"], "loja");
    assert_eq!(requests.len(), 1);
}

const APPS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"apps/v1","resources":[{"name":"deployments","singularName":"deployment","namespaced":true,"kind":"Deployment","verbs":["list"]}]}"#;
const CORE: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"secrets","singularName":"secret","namespaced":true,"kind":"Secret","verbs":["list"]}]}"#;

/// The rows of a listing and the requests it made: the discovery of the API and the list.
fn list(kind: Kind, body: &'static str) -> (Vec<Value>, usize) {
    let server = Server::start(false, move |request| {
        let reply = if request.starts_with("GET /apis/apps/v1 ") {
            APPS
        } else if request.starts_with("GET /api/v1 ") {
            CORE
        } else {
            body
        };
        (200, reply)
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "gitops", config(&server.url(false)));
        let results = resource_query::list(
            cache,
            ListResourcesRequest {
                kind,
                contexts: vec![id],
                namespace: None,
                query: None,
                cursors: HashMap::new(),
            },
        )
        .await
        .unwrap();
        assert!(results[0].ok, "{:?}", results[0].error);
        let rows = serde_json::to_value(&results[0].rows).unwrap();
        let requests = server.requests.lock().unwrap().len();
        (rows.as_array().unwrap().clone(), requests)
    })
}

#[test]
fn listed_rows_say_who_manages_them_from_the_listing_alone() {
    // The items of a list carry no apiVersion nor kind: the listed kind identifies them.
    let item = |mut object: Value| {
        let fields = object.as_object_mut().unwrap();
        fields.remove("apiVersion");
        fields.remove("kind");
        object
    };
    let body = leak(
        json!({"apiVersion": "apps/v1", "kind": "DeploymentList", "metadata": {}, "items": [
            item(deployment("web", "uid-1", "loja:apps/Deployment:team-a/web")),
            item(json!({"metadata": {"name": "copied", "namespace": "team-a", "uid": "uid-2",
                "annotations": {"argocd.argoproj.io/tracking-id": "loja:apps/Deployment:team-a/web"}}})),
            item(json!({"metadata": {"name": "plain", "namespace": "team-a", "uid": "uid-3"}})),
        ]}),
    );
    let (rows, requests) = list(Kind::Deployments, body);
    assert_eq!(requests, 2);
    assert_eq!(
        rows[0]["managedBy"]
            .as_array()
            .unwrap()
            .iter()
            .map(|mark| mark["tool"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["argocd", "fluxKustomization"]
    );
    assert!(rows[1].get("managedBy").is_none(), "{}", rows[1]);
    assert!(rows[2].get("managedBy").is_none(), "{}", rows[2]);
}

#[test]
fn a_metadata_only_secret_listing_reports_marks_and_no_annotation_values() {
    let body = leak(
        json!({"apiVersion": "meta.k8s.io/v1", "kind": "PartialObjectMetadataList",
            "metadata": {}, "items": [{"metadata": {"name": "app", "namespace": "team-a",
                "uid": "uid-1", "annotations": {
                    "argocd.argoproj.io/tracking-id": "loja:/Secret:team-a/app",
                    "kubectl.kubernetes.io/last-applied-configuration": "synthetic-sensitive"}}}]}),
    );
    let (rows, requests) = list(Kind::Secrets, body);
    assert_eq!(requests, 2);
    assert_eq!(rows[0]["managedBy"][0]["owner"]["name"], "loja");
    assert!(!rows[0].to_string().contains("synthetic-sensitive"));
}

const CRD: &str = r#"{"kind":"CustomResourceDefinition","apiVersion":"apiextensions.k8s.io/v1","metadata":{"name":"widgets.example.com","uid":"crd-1"},"spec":{"group":"example.com","scope":"Cluster","names":{"kind":"Widget","plural":"widgets"},"versions":[{"name":"v1","served":true,"storage":true}]},"status":{"conditions":[{"type":"Established","status":"True"}]}}"#;
const DISCOVERY: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"example.com/v1","resources":[{"name":"widgets","singularName":"widget","namespaced":false,"kind":"Widget","verbs":["get","list","watch"]}]}"#;
const WIDGETS: &str = r#"{"kind":"WidgetList","apiVersion":"example.com/v1","metadata":{},"items":[{"metadata":{"name":"w1","uid":"w1-uid","annotations":{"argocd.argoproj.io/tracking-id":"loja:example.com/Widget:destino/w1"}}},{"metadata":{"name":"w2","uid":"w2-uid","annotations":{"argocd.argoproj.io/tracking-id":"loja:other.example.com/Widget:destino/w2"}}}]}"#;

#[test]
fn custom_rows_are_checked_against_the_group_and_kind_that_the_cluster_serves() {
    let server = Server::start(false, |request| {
        if request.contains("/customresourcedefinitions/") {
            (200, CRD)
        } else if request.starts_with("GET /apis/example.com/v1 ") {
            (200, DISCOVERY)
        } else {
            (200, WIDGETS)
        }
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "gitops", config(&server.url(false)));
        let results = custom_resources::list(
            cache,
            ListCustomRequest {
                target: CustomTarget {
                    group: "example.com".into(),
                    plural: "widgets".into(),
                },
                contexts: vec![id],
                namespace: None,
                query: None,
                cursors: HashMap::new(),
            },
        )
        .await
        .unwrap();
        let rows = serde_json::to_value(&results[0].result.rows).unwrap();
        assert_eq!(rows[0]["managedBy"][0]["tool"], "argocd");
        assert!(rows[1].get("managedBy").is_none(), "{}", rows[1]);
        assert_eq!(server.requests.lock().unwrap().len(), 3);
    });
}
