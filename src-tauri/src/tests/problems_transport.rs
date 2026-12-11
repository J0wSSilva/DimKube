//! Real loopback transport for the problems panel: the object and its Events are read, nothing
//! else is, and an Events failure never hides what the object itself reports.
use super::*;
use crate::problems::{self, Problems};
use resources::ResourceRef;
use serde_json::{Value, json};

const NOT_FOUND: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","message":"synthetic-secret https://private.invalid","code":404}"#;
const FORBIDDEN: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","message":"synthetic-secret https://private.invalid","code":403}"#;

fn leak(text: String) -> &'static str {
    Box::leak(text.into_boxed_str())
}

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

fn reference(connection_id: String, group: &str, resource: &str, uid: &str) -> ResourceRef {
    ResourceRef {
        connection_id,
        group: group.into(),
        version: "v1".into(),
        resource: resource.into(),
        namespace: (resource != "nodes").then(|| "team-a".to_string()),
        name: "web".into(),
        uid: uid.into(),
    }
}

fn crashing_pod() -> String {
    json!({"apiVersion": "v1", "kind": "Pod",
        "metadata": {"name": "web", "namespace": "team-a", "uid": "pod-uid"},
        "spec": {"containers": [{"name": "app"}]},
        "status": {"phase": "Running", "containerStatuses": [{
            "name": "app", "ready": false, "restartCount": 4,
            "state": {"waiting": {"reason": "CrashLoopBackOff", "message": "back-off 40s"}},
            "lastState": {"terminated": {"reason": "OOMKilled", "exitCode": 137}}}]}})
    .to_string()
}

fn event_for(kind: &str, name: &str, uid: &str, reason: &str, count: u64) -> Value {
    json!({"apiVersion": "v1", "kind": "Event",
        "metadata": {"name": format!("{name}.{reason}"), "namespace": "team-a"},
        "involvedObject": {"apiVersion": "v1", "kind": kind, "name": name, "namespace": "team-a", "uid": uid},
        "type": "Warning", "reason": reason, "count": count,
        "lastTimestamp": "2026-10-26T12:00:00Z", "message": "Back-off restarting failed container"})
}

fn events(items: Vec<Value>, token: Option<&str>) -> String {
    json!({"apiVersion": "v1", "kind": "EventList",
        "metadata": token.map_or(json!({}), |t| json!({"continue": t})), "items": items})
    .to_string()
}

async fn load(server: &Server, group: &str, resource: &str, uid: &str) -> Result<Problems, String> {
    let cache = ClientCache::default();
    let id = register(&cache, "problems", config(&server.url(false)));
    problems::load(&cache, reference(id, group, resource, uid)).await
}

fn json_of(problems: &Problems) -> Value {
    serde_json::to_value(problems).unwrap()
}

fn lines(server: &Server) -> Vec<String> {
    server
        .requests
        .lock()
        .unwrap()
        .iter()
        .map(|r| r.lines().next().unwrap_or("").to_string())
        .collect()
}

#[test]
fn a_pod_is_analyzed_from_its_own_object_and_the_events_that_involve_exactly_it() {
    let server = cluster(vec![
        ("/api/v1/namespaces/team-a/pods/web ", 200, crashing_pod()),
        (
            "/api/v1/namespaces/team-a/events?",
            200,
            events(
                vec![
                    event_for("Pod", "web", "pod-uid", "BackOff", 7),
                    // Another object that shares only the name, or only the UID.
                    event_for("Pod", "web", "other-uid", "FailedMount", 1),
                    event_for("Deployment", "web", "pod-uid", "FailedCreate", 1),
                ],
                None,
            ),
        ),
    ]);
    let problems = tauri::async_runtime::block_on(load(&server, "", "pods", "pod-uid")).unwrap();
    let json = json_of(&problems);
    assert_eq!(json["kind"], "Pod");
    let ids: Vec<&str> = json["observations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["id"].as_str().unwrap())
        .collect();
    assert_eq!(
        ids,
        vec![
            "container/app/waiting",
            "container/app/restarts",
            "event/BackOff"
        ]
    );
    let backoff = &json["observations"][2];
    assert_eq!(backoff["evidence"][1]["value"], "7");
    assert_eq!(json["eventsError"], Value::Null);
    assert_eq!(json["eventsPartial"], false);
    let requests = lines(&server);
    assert_eq!(requests.len(), 2);
    assert_eq!(
        requests[0],
        "GET /api/v1/namespaces/team-a/pods/web HTTP/1.1"
    );
    assert!(requests[1].starts_with("GET /api/v1/namespaces/team-a/events?"));
    assert!(requests[1].contains("fieldSelector=involvedObject.uid%3Dpod-uid"));
    assert!(!json.to_string().contains("synthetic-token"));
}

#[test]
fn a_node_reads_cluster_wide_events_and_workloads_use_their_own_api() {
    let node = json!({"apiVersion": "v1", "kind": "Node", "metadata": {"name": "web", "uid": "node-uid"},
        "status": {"conditions": [{"type": "Ready", "status": "False", "reason": "KubeletNotReady"}]}})
    .to_string();
    let mut warning = event_for("Node", "web", "node-uid", "NodeNotReady", 2);
    warning["involvedObject"]["namespace"] = json!("");
    let server = cluster(vec![
        ("/api/v1/nodes/web ", 200, node),
        ("/api/v1/events?", 200, events(vec![warning], None)),
    ]);
    let problems = tauri::async_runtime::block_on(load(&server, "", "nodes", "node-uid")).unwrap();
    let json = json_of(&problems);
    assert_eq!(json["observations"][0]["id"], "node/condition/Ready");
    assert_eq!(json["observations"][1]["id"], "event/NodeNotReady");
    assert_eq!(lines(&server).len(), 2);

    let deployment = json!({"apiVersion": "apps/v1", "kind": "Deployment",
        "metadata": {"name": "web", "namespace": "team-a", "uid": "dep-uid"},
        "spec": {"replicas": 2}, "status": {"readyReplicas": 0}})
    .to_string();
    let server = cluster(vec![
        (
            "/apis/apps/v1/namespaces/team-a/deployments/web ",
            200,
            deployment,
        ),
        (
            "/api/v1/namespaces/team-a/events?",
            200,
            events(vec![], None),
        ),
    ]);
    let problems =
        tauri::async_runtime::block_on(load(&server, "apps", "deployments", "dep-uid")).unwrap();
    assert_eq!(
        json_of(&problems)["observations"][0]["id"],
        "workload/replicas"
    );
}

#[test]
fn a_failing_events_read_keeps_what_the_object_reports_and_says_why_events_are_missing() {
    for (status, body) in [(403, FORBIDDEN), (404, NOT_FOUND)] {
        let server = cluster(vec![
            ("/api/v1/namespaces/team-a/pods/web ", 200, crashing_pod()),
            (
                "/api/v1/namespaces/team-a/events?",
                status,
                body.to_string(),
            ),
        ]);
        let problems =
            tauri::async_runtime::block_on(load(&server, "", "pods", "pod-uid")).unwrap();
        let json = json_of(&problems);
        assert_eq!(
            json["observations"].as_array().unwrap().len(),
            2,
            "{status}"
        );
        let error = json["eventsError"].as_str().unwrap();
        assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
        assert_eq!(json["eventsPartial"], false);
    }
}

#[test]
fn a_cut_events_page_is_flagged_as_partial() {
    let server = cluster(vec![
        ("/api/v1/namespaces/team-a/pods/web ", 200, crashing_pod()),
        (
            "/api/v1/namespaces/team-a/events?",
            200,
            events(
                vec![event_for("Pod", "web", "pod-uid", "BackOff", 1)],
                Some("next-page"),
            ),
        ),
    ]);
    let problems = tauri::async_runtime::block_on(load(&server, "", "pods", "pod-uid")).unwrap();
    assert_eq!(json_of(&problems)["eventsPartial"], true);
    // The continuation is never followed.
    assert_eq!(lines(&server).len(), 2);
}

#[test]
fn a_replaced_or_missing_object_is_a_failure_and_no_events_are_requested() {
    let recreated = cluster(vec![(
        "/api/v1/namespaces/team-a/pods/web ",
        200,
        crashing_pod(),
    )]);
    let error =
        tauri::async_runtime::block_on(load(&recreated, "", "pods", "old-uid")).unwrap_err();
    assert!(!error.is_empty());
    assert_eq!(lines(&recreated).len(), 1);

    let gone = cluster(vec![]);
    assert!(tauri::async_runtime::block_on(load(&gone, "", "pods", "pod-uid")).is_err());
    assert_eq!(lines(&gone).len(), 1);

    let denied = cluster(vec![(
        "/api/v1/namespaces/team-a/pods/web ",
        403,
        FORBIDDEN.to_string(),
    )]);
    let error = tauri::async_runtime::block_on(load(&denied, "", "pods", "pod-uid")).unwrap_err();
    assert!(!error.contains("synthetic-secret"));
}

#[test]
fn a_secret_a_service_or_a_cron_job_is_refused_before_any_request() {
    for (group, resource) in [("", "secrets"), ("", "services"), ("batch", "cronjobs")] {
        let server = cluster(vec![]);
        let result = tauri::async_runtime::block_on(load(&server, group, resource, "uid"));
        assert!(result.is_err(), "{resource}");
        assert!(lines(&server).is_empty(), "{resource}");
    }
}
