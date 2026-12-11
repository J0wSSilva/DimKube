//! Real loopback transport for CPU and memory. The metrics API may be missing, forbidden,
//! throttled or silent about one object; each is its own state and none becomes a zero.
use super::*;
use crate::metrics::{self, Metrics};
use resources::ResourceRef;
use serde_json::{Value, json};

const NOT_FOUND: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","message":"synthetic-secret https://private.invalid","code":404}"#;
const FORBIDDEN: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","message":"synthetic-secret https://private.invalid","code":403}"#;
const UNAVAILABLE: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"ServiceUnavailable","message":"synthetic-secret https://private.invalid","code":503}"#;
const THROTTLED: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"TooManyRequests","message":"synthetic-secret","code":429}"#;
const UNAUTHORIZED: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Unauthorized","message":"synthetic-secret","code":401}"#;

const METRICS: &str = "/apis/metrics.k8s.io/v1beta1";

fn leak(text: String) -> &'static str {
    Box::leak(text.into_boxed_str())
}

/// First route whose request-line prefix matches answers; anything else is a 404.
fn cluster(routes: Vec<(&str, u16, String)>) -> Server {
    let routes: Vec<(String, u16, &'static str)> = routes
        .into_iter()
        .map(|(prefix, status, text)| (format!("GET {prefix}"), status, leak(text)))
        .collect();
    Server::start(false, move |request| {
        routes
            .iter()
            .find(|(prefix, ..)| request.starts_with(prefix.as_str()))
            .map_or((404, NOT_FOUND), |(_, status, text)| (*status, *text))
    })
}

fn reference(connection_id: String, resource: &str, name: &str, uid: &str) -> ResourceRef {
    ResourceRef {
        connection_id,
        group: String::new(),
        version: "v1".into(),
        resource: resource.into(),
        namespace: (resource == "pods").then(|| "team-a".to_string()),
        name: name.into(),
        uid: uid.into(),
    }
}

fn pod_object() -> String {
    json!({"apiVersion": "v1", "kind": "Pod",
        "metadata": {"name": "web-1", "namespace": "team-a", "uid": "pod-uid"},
        "spec": {"containers": [
            {"name": "app", "resources": {
                "requests": {"cpu": "100m", "memory": "128Mi"},
                "limits": {"cpu": "500m", "memory": "256Mi"}}},
            {"name": "sidecar"}]}})
    .to_string()
}

fn node_object() -> String {
    json!({"apiVersion": "v1", "kind": "Node",
        "metadata": {"name": "node-1", "uid": "node-uid"},
        "status": {"capacity": {"cpu": "4", "memory": "16Gi"},
            "allocatable": {"cpu": "3920m", "memory": "15500Mi"}}})
    .to_string()
}

fn api_resources(names: &[&str]) -> String {
    let resources: Vec<Value> = names
        .iter()
        .map(|n| json!({"name": n, "singularName": "", "namespaced": *n == "pods",
            "kind": if *n == "pods" { "PodMetrics" } else { "NodeMetrics" }, "verbs": ["get", "list"]}))
        .collect();
    json!({"kind": "APIResourceList", "apiVersion": "v1",
        "groupVersion": "metrics.k8s.io/v1beta1", "resources": resources})
    .to_string()
}

fn pod_sample(name: &str, namespace: &str) -> String {
    json!({"apiVersion": "metrics.k8s.io/v1beta1", "kind": "PodMetrics",
        "metadata": {"name": name, "namespace": namespace},
        "timestamp": "2026-10-26T12:00:00Z", "window": "15s",
        "containers": [
            {"name": "app", "usage": {"cpu": "20m", "memory": "100Mi"}},
            {"name": "sidecar", "usage": {"cpu": "5m", "memory": "30Mi"}}]})
    .to_string()
}

fn node_sample(name: &str) -> String {
    json!({"apiVersion": "metrics.k8s.io/v1beta1", "kind": "NodeMetrics",
        "metadata": {"name": name},
        "timestamp": "2026-10-26T12:00:00Z", "window": "20s",
        "usage": {"cpu": "850m", "memory": "6000Mi"}})
    .to_string()
}

async fn load(server: &Server, resource: &str, name: &str, uid: &str) -> Result<Metrics, String> {
    let cache = ClientCache::default();
    let id = register(&cache, "metrics", config(&server.url(false)));
    metrics::load(&cache, reference(id, resource, name, uid)).await
}

fn requests(server: &Server) -> Vec<String> {
    server
        .requests
        .lock()
        .unwrap()
        .iter()
        .map(|r| r.lines().next().unwrap_or("").to_string())
        .collect()
}

fn json_of(metrics: &Metrics) -> Value {
    serde_json::to_value(metrics).unwrap()
}

#[test]
fn a_pod_reads_the_object_the_api_list_and_one_sample_and_nothing_else() {
    let server = cluster(vec![
        ("/api/v1/namespaces/team-a/pods/web-1 ", 200, pod_object()),
        (
            &format!("{METRICS}?"),
            200,
            api_resources(&["nodes", "pods"]),
        ),
        (
            &format!("{METRICS}/namespaces/team-a/pods/web-1 "),
            200,
            pod_sample("web-1", "team-a"),
        ),
    ]);
    let metrics =
        tauri::async_runtime::block_on(load(&server, "pods", "web-1", "pod-uid")).unwrap();
    let json = json_of(&metrics);
    assert_eq!(json["state"], "available");
    assert_eq!(json["usage"]["cpuNano"], 25_000_000);
    assert_eq!(json["usage"]["memoryBytes"], 130 * 1024 * 1024);
    assert_eq!(json["usagePartial"], false);
    assert_eq!(json["windowSeconds"], 15);
    assert_eq!(json["containers"][0]["limits"]["cpuNano"], 500_000_000);
    // The sidecar declares nothing, so the Pod's totals do not exist rather than being partial.
    assert_eq!(json["requests"]["cpuNano"], Value::Null);
    assert_eq!(json["limits"]["memoryBytes"], Value::Null);
    assert_eq!(json["containers"][1]["requests"]["cpuNano"], Value::Null);
    assert_eq!(
        requests(&server),
        vec![
            "GET /api/v1/namespaces/team-a/pods/web-1 HTTP/1.1",
            "GET /apis/metrics.k8s.io/v1beta1? HTTP/1.1",
            "GET /apis/metrics.k8s.io/v1beta1/namespaces/team-a/pods/web-1 HTTP/1.1",
        ]
    );
    let text = json.to_string();
    assert!(!text.contains("synthetic-token"));
}

#[test]
fn a_node_reads_usage_beside_allocatable_and_capacity() {
    let server = cluster(vec![
        ("/api/v1/nodes/node-1 ", 200, node_object()),
        (
            &format!("{METRICS}?"),
            200,
            api_resources(&["nodes", "pods"]),
        ),
        (
            &format!("{METRICS}/nodes/node-1 "),
            200,
            node_sample("node-1"),
        ),
    ]);
    let metrics =
        tauri::async_runtime::block_on(load(&server, "nodes", "node-1", "node-uid")).unwrap();
    let json = json_of(&metrics);
    assert_eq!(json["state"], "available");
    assert_eq!(json["usage"]["cpuNano"], 850_000_000);
    assert_eq!(json["usage"]["memoryBytes"], 6000u64 * 1024 * 1024);
    assert_eq!(json["allocatable"]["cpuNano"], 3_920_000_000u64);
    assert_eq!(json["capacity"]["memoryBytes"], 16u64 * 1024 * 1024 * 1024);
    assert_eq!(json["windowSeconds"], 20);
    assert_eq!(requests(&server).len(), 3);
}

#[test]
fn no_metrics_api_is_its_own_state_with_no_figures_and_no_sample_request() {
    // The group is not served at all.
    let missing = cluster(vec![(
        "/api/v1/namespaces/team-a/pods/web-1 ",
        200,
        pod_object(),
    )]);
    let metrics =
        tauri::async_runtime::block_on(load(&missing, "pods", "web-1", "pod-uid")).unwrap();
    let json = json_of(&metrics);
    assert_eq!(json["state"], "api-missing");
    assert!(json["message"].as_str().unwrap().contains("metrics-server"));
    assert_eq!(json["usage"]["cpuNano"], Value::Null);
    assert_eq!(json["usage"]["memoryBytes"], Value::Null);
    assert_eq!(json["containers"], json!([]));
    assert!(
        !requests(&missing)
            .iter()
            .any(|r| r.contains("/pods/web-1") && r.contains("metrics.k8s.io"))
    );

    // The group exists but offers only the other resource.
    let other = cluster(vec![
        ("/api/v1/namespaces/team-a/pods/web-1 ", 200, pod_object()),
        (&format!("{METRICS}?"), 200, api_resources(&["nodes"])),
    ]);
    let metrics = tauri::async_runtime::block_on(load(&other, "pods", "web-1", "pod-uid")).unwrap();
    assert_eq!(json_of(&metrics)["state"], "api-missing");
    assert_eq!(requests(&other).len(), 2);

    // An empty list of resources is the same.
    let empty = cluster(vec![
        ("/api/v1/nodes/node-1 ", 200, node_object()),
        (&format!("{METRICS}?"), 200, api_resources(&[])),
    ]);
    let metrics =
        tauri::async_runtime::block_on(load(&empty, "nodes", "node-1", "node-uid")).unwrap();
    assert_eq!(json_of(&metrics)["state"], "api-missing");
}

/// The state the API answers with when `status` is returned at the discovery of the API or at
/// the sample, with no figure and no text of the cluster in the answer.
fn refused(status: u16, body: &str, at_sample: bool) -> Value {
    let (list, sample) = (
        format!("{METRICS}?"),
        format!("{METRICS}/namespaces/team-a/pods/web-1 "),
    );
    let mut routes = vec![("/api/v1/namespaces/team-a/pods/web-1 ", 200, pod_object())];
    if at_sample {
        routes.push((&list, 200, api_resources(&["pods"])));
        routes.push((&sample, status, body.to_string()));
    } else {
        routes.push((&list, status, body.to_string()));
    }
    let server = cluster(routes);
    let metrics = tauri::async_runtime::block_on(load(&server, "pods", "web-1", "pod-uid"))
        .unwrap_or_else(|error| panic!("{status} at_sample={at_sample}: {error}"));
    let json = json_of(&metrics);
    assert_eq!(json["usage"]["cpuNano"], Value::Null);
    assert_eq!(json["usage"]["memoryBytes"], Value::Null);
    assert_eq!(json["containers"], json!([]));
    assert_eq!(json["usagePartial"], false);
    let text = json.to_string();
    assert!(!text.contains("synthetic-secret") && !text.contains("private.invalid"));
    json
}

#[test]
fn a_forbidden_api_is_denied_at_the_discovery_and_at_the_sample() {
    for at_sample in [false, true] {
        let json = refused(403, FORBIDDEN, at_sample);
        assert_eq!(json["state"], "denied");
        assert!(json["message"].as_str().unwrap().contains("permissão"));
    }
}

// The client retries 429 and 5xx with backoff until the deadline, so these two take it in full.
#[test]
fn an_unavailable_api_is_reported_as_such_and_not_as_zero() {
    let json = refused(503, UNAVAILABLE, false);
    assert_eq!(json["state"], "unavailable");
    let json = refused(503, UNAVAILABLE, true);
    assert_eq!(json["state"], "unavailable");
}

#[test]
fn a_throttling_api_is_reported_as_unavailable_and_not_as_zero() {
    let json = refused(429, THROTTLED, true);
    assert_eq!(json["state"], "unavailable");
}

#[test]
fn an_object_without_a_sample_yet_is_not_collected_and_differs_from_a_missing_api() {
    let pod = cluster(vec![
        ("/api/v1/namespaces/team-a/pods/web-1 ", 200, pod_object()),
        (
            &format!("{METRICS}?"),
            200,
            api_resources(&["pods", "nodes"]),
        ),
    ]);
    let metrics = tauri::async_runtime::block_on(load(&pod, "pods", "web-1", "pod-uid")).unwrap();
    let json = json_of(&metrics);
    assert_eq!(json["state"], "not-collected");
    assert!(
        json["message"]
            .as_str()
            .unwrap()
            .contains("ainda não coletou")
    );
    assert_eq!(json["usage"]["cpuNano"], Value::Null);
    assert_eq!(json["containers"], json!([]));

    let node = cluster(vec![
        ("/api/v1/nodes/node-1 ", 200, node_object()),
        (
            &format!("{METRICS}?"),
            200,
            api_resources(&["pods", "nodes"]),
        ),
    ]);
    let metrics =
        tauri::async_runtime::block_on(load(&node, "nodes", "node-1", "node-uid")).unwrap();
    assert_eq!(json_of(&metrics)["state"], "not-collected");
}

#[test]
fn a_sample_for_another_object_is_not_used() {
    for (name, namespace) in [("web-2", "team-a"), ("web-1", "team-b"), ("web-1", "")] {
        let server = cluster(vec![
            ("/api/v1/namespaces/team-a/pods/web-1 ", 200, pod_object()),
            (&format!("{METRICS}?"), 200, api_resources(&["pods"])),
            (
                &format!("{METRICS}/namespaces/team-a/pods/web-1 "),
                200,
                pod_sample(name, namespace),
            ),
        ]);
        let metrics =
            tauri::async_runtime::block_on(load(&server, "pods", "web-1", "pod-uid")).unwrap();
        let json = json_of(&metrics);
        assert_eq!(json["state"], "unavailable", "{name}/{namespace}");
        assert_eq!(json["usage"]["cpuNano"], Value::Null);
        assert!(json["message"].as_str().unwrap().contains("outro objeto"));
    }
    let node = cluster(vec![
        ("/api/v1/nodes/node-1 ", 200, node_object()),
        (&format!("{METRICS}?"), 200, api_resources(&["nodes"])),
        (
            &format!("{METRICS}/nodes/node-1 "),
            200,
            node_sample("node-2"),
        ),
    ]);
    let metrics =
        tauri::async_runtime::block_on(load(&node, "nodes", "node-1", "node-uid")).unwrap();
    assert_eq!(json_of(&metrics)["state"], "unavailable");
}

#[test]
fn the_object_is_checked_before_any_metrics_request_and_failures_stay_failures() {
    // Another Pod now has that name: the reference is stale, so nothing is asked of the API.
    let recreated = cluster(vec![(
        "/api/v1/namespaces/team-a/pods/web-1 ",
        200,
        pod_object(),
    )]);
    let error =
        tauri::async_runtime::block_on(load(&recreated, "pods", "web-1", "old-uid")).unwrap_err();
    assert!(!error.is_empty());
    assert_eq!(requests(&recreated).len(), 1);

    // The object is gone.
    let gone = cluster(vec![]);
    assert!(tauri::async_runtime::block_on(load(&gone, "pods", "web-1", "pod-uid")).is_err());
    assert_eq!(requests(&gone).len(), 1);

    // The cluster rejects the credentials at the API: that is not "no metrics".
    let unauthorized = cluster(vec![
        ("/api/v1/namespaces/team-a/pods/web-1 ", 200, pod_object()),
        (&format!("{METRICS}?"), 401, UNAUTHORIZED.to_string()),
    ]);
    let error = tauri::async_runtime::block_on(load(&unauthorized, "pods", "web-1", "pod-uid"))
        .unwrap_err();
    assert!(!error.contains("synthetic-secret"));

    // A body that is not an API list is a failure with a fixed message, not an empty state.
    let garbage = cluster(vec![
        ("/api/v1/namespaces/team-a/pods/web-1 ", 200, pod_object()),
        (
            &format!("{METRICS}?"),
            200,
            "<html>proxy</html>".to_string(),
        ),
    ]);
    let error =
        tauri::async_runtime::block_on(load(&garbage, "pods", "web-1", "pod-uid")).unwrap_err();
    assert!(!error.contains("proxy"));
}

#[test]
fn a_secret_or_a_workload_is_refused_before_any_request() {
    for resource in ["secrets", "services", "deployments"] {
        let server = cluster(vec![]);
        let result = tauri::async_runtime::block_on(load(&server, resource, "web", "uid"));
        assert!(result.is_err(), "{resource}");
        assert!(requests(&server).is_empty(), "{resource}");
    }
}
