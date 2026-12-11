//! Server-side apply over a real loopback transport: what is sent (method, path, query, content
//! type, body) and what each answer becomes. Synthetic API only, never a cluster.
use super::*;
use resource_apply::{ApplyOutcome, ApplyRequest, Writes};
use resources::ResourceRef;
use serde_json::json;

pub(crate) struct Request {
    pub(crate) head: String,
    pub(crate) body: String,
}

impl Request {
    pub(crate) fn method(&self) -> &str {
        self.head.split(' ').next().unwrap_or("")
    }
    pub(crate) fn target(&self) -> &str {
        self.head.split(' ').nth(1).unwrap_or("")
    }
    pub(crate) fn header(&self, name: &str) -> Option<String> {
        self.head.lines().find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.eq_ignore_ascii_case(name)
                .then(|| value.trim().to_string())
        })
    }
}

#[derive(Clone)]
pub(crate) struct Reply {
    pub(crate) status: u16,
    pub(crate) body: String,
    pub(crate) delay_ms: u64,
    /// Close the connection without answering.
    pub(crate) hang_up: bool,
}

pub(crate) fn reply(status: u16, body: impl ToString) -> Reply {
    Reply {
        status,
        body: body.to_string(),
        delay_ms: 0,
        hang_up: false,
    }
}

pub(crate) struct WriteServer {
    address: SocketAddr,
    pub(crate) requests: Arc<Mutex<Vec<Request>>>,
    stop: Arc<AtomicBool>,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl WriteServer {
    pub(crate) fn start(route: impl Fn(&Request) -> Reply + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let route = Arc::new(route);
        let (recorded, stopped) = (requests.clone(), stop.clone());
        let worker = std::thread::spawn(move || {
            let mut handlers = vec![];
            while !stopped.load(Ordering::SeqCst) {
                let stream = match listener.accept() {
                    Ok((stream, _)) => stream,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(error) => panic!("loopback accept: {error}"),
                };
                let (route, recorded) = (route.clone(), recorded.clone());
                handlers.push(std::thread::spawn(move || {
                    let mut stream = stream;
                    stream.set_nonblocking(false).unwrap();
                    stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                    stream.set_write_timeout(Some(Duration::from_secs(3))).unwrap();
                    let Ok(head) = read_headers(&mut stream) else {
                        return;
                    };
                    let length = head
                        .lines()
                        .find_map(|line| {
                            let (key, value) = line.split_once(':')?;
                            key.eq_ignore_ascii_case("content-length")
                                .then(|| value.trim().parse::<usize>().ok())?
                        })
                        .unwrap_or(0);
                    let mut body = vec![0; length];
                    if stream.read_exact(&mut body).is_err() {
                        return;
                    }
                    let request = Request {
                        head,
                        body: String::from_utf8(body).unwrap(),
                    };
                    let answer = route(&request);
                    recorded.lock().unwrap().push(request);
                    if answer.delay_ms > 0 {
                        std::thread::sleep(Duration::from_millis(answer.delay_ms));
                    }
                    if answer.hang_up {
                        return;
                    }
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        answer.status,
                        answer.body.len(),
                        answer.body
                    );
                    let _ = stream.flush();
                    let mut drain = [0; 256];
                    while matches!(stream.read(&mut drain), Ok(n) if n > 0) {}
                }));
            }
            for handler in handlers {
                let _ = handler.join();
            }
        });
        Self {
            address,
            requests,
            stop,
            worker: Some(worker),
        }
    }

    pub(crate) fn url(&self) -> String {
        format!("http://{}", self.address)
    }

    /// Every request so far as `(method, target)`.
    pub(crate) fn calls(&self) -> Vec<(String, String)> {
        self.requests
            .lock()
            .unwrap()
            .iter()
            .map(|r| (r.method().to_string(), r.target().to_string()))
            .collect()
    }

    /// Every request with this method as `(target, body, content type)`.
    pub(crate) fn with_method(&self, method: &str) -> Vec<(String, String, Option<String>)> {
        self.requests
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.method() == method)
            .map(|r| {
                (
                    r.target().to_string(),
                    r.body.clone(),
                    r.header("content-type"),
                )
            })
            .collect()
    }

    pub(crate) fn patches(&self) -> Vec<(String, String, Option<String>)> {
        self.requests
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.method() == "PATCH")
            .map(|r| {
                (
                    r.target().to_string(),
                    r.body.clone(),
                    r.header("content-type"),
                )
            })
            .collect()
    }
}

impl Drop for WriteServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.worker.take().unwrap().join().unwrap();
    }
}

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
            "generation": 3, "creationTimestamp": "2026-01-01T00:00:00Z",
            "managedFields": [{"manager": "kubectl", "operation": "Update"}]},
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

fn edited_replicas(original: &Value, replicas: u32) -> Value {
    let mut edited = original.clone();
    edited["spec"]["replicas"] = json!(replicas);
    edited
}

pub(crate) fn status(code: u16, reason: &str, message: &str, causes: Value) -> String {
    json!({"apiVersion": "v1", "kind": "Status", "status": "Failure", "code": code,
        "reason": reason, "message": message, "details": {"causes": causes}})
    .to_string()
}

struct Scenario {
    live: Value,
    patch: Reply,
}

fn serve(scenario: Scenario) -> WriteServer {
    WriteServer::start(move |request| {
        if request.method() == "GET" {
            reply(200, &scenario.live)
        } else {
            scenario.patch.clone()
        }
    })
}

fn run_with(
    server: &WriteServer,
    kind: Kind,
    original: &Value,
    edited: &Value,
    dry_run: bool,
    force: bool,
) -> Result<ApplyOutcome, String> {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "apply", config(&server.url()));
        let writes = Writes::default();
        resource_apply::run(
            &cache,
            &writes,
            ApplyRequest {
                reference: ResourceRef {
                    connection_id: id,
                    ..reference(kind)
                },
                original: yaml(original),
                edited: yaml(edited),
                dry_run,
                force,
            },
        )
        .await
    })
}

fn outcome(value: &ApplyOutcome) -> Value {
    serde_json::to_value(value).unwrap()
}

const DEPLOYMENT_PATH: &str = "/apis/apps/v1/namespaces/team-a/deployments/web";

#[test]
fn a_dry_run_sends_a_server_side_apply_with_the_manager_and_strict_validation_and_nothing_else() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    let applied = edited_replicas(&original, 5);
    let server = serve(Scenario {
        live: original.clone(),
        patch: reply(200, &applied),
    });
    let result = run_with(&server, Kind::Deployments, &original, &edited, true, false).unwrap();
    assert_eq!(result.state(), "valid");
    assert!(result.message().contains("dry-run"));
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
    assert!(!target.contains("force"), "{target}");
    assert_eq!(
        content_type.as_deref(),
        Some("application/apply-patch+yaml")
    );
    let sent: Value = serde_json::from_str(body).unwrap();
    assert_eq!(sent["spec"]["replicas"], 5);
    // The preconditions travel; what the cluster owns does not.
    assert_eq!(sent["metadata"]["uid"], "uid-1");
    assert_eq!(sent["metadata"]["resourceVersion"], "100");
    assert_eq!(sent["metadata"]["name"], "web");
    assert!(sent.get("status").is_none(), "status was sent");
    for owned in ["managedFields", "generation", "creationTimestamp"] {
        assert!(sent["metadata"].get(owned).is_none(), "{owned} was sent");
    }
}

#[test]
fn an_apply_writes_without_dry_run_and_reports_the_new_version() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    let mut answer = edited.clone();
    answer["metadata"]["resourceVersion"] = json!("101");
    let server = serve(Scenario {
        live: original.clone(),
        patch: reply(200, &answer),
    });
    let result = run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap();
    assert_eq!(result.state(), "applied");
    assert_eq!(result.resource_version(), Some("101"));
    let patches = server.patches();
    assert_eq!(patches.len(), 1);
    assert!(patches[0].0.contains("fieldManager=dimkube"));
    assert!(!patches[0].0.contains("dryRun"), "{}", patches[0].0);
    assert!(!patches[0].0.contains("force"), "{}", patches[0].0);
}

#[test]
fn taking_over_fields_is_sent_only_when_asked_and_never_with_a_dry_run() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    let server = serve(Scenario {
        live: original.clone(),
        patch: reply(200, &edited),
    });
    let forced = run_with(&server, Kind::Deployments, &original, &edited, false, true).unwrap();
    assert_eq!(forced.state(), "applied");
    assert!(
        server.patches()[0].0.contains("force=true"),
        "{:?}",
        server.patches()
    );
    // A dry-run cannot take over anything: refused before any request.
    let quiet = serve(Scenario {
        live: original.clone(),
        patch: reply(200, &edited),
    });
    let error = run_with(&quiet, Kind::Deployments, &original, &edited, true, true).unwrap_err();
    assert!(error.contains("dry-run"));
    assert!(quiet.calls().is_empty());
}

#[test]
fn a_field_conflict_is_shown_with_its_fields_and_nothing_is_forced() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    let body = status(
        409,
        "Conflict",
        "Apply failed with 1 conflict: conflict with \"kubectl-client-side-apply\" using apps/v1: .spec.replicas",
        json!([{"reason": "FieldManagerConflict",
            "message": "conflict with \"kubectl-client-side-apply\" using apps/v1",
            "field": ".spec.replicas"}]),
    );
    let server = serve(Scenario {
        live: original.clone(),
        patch: reply(409, body),
    });
    let result = run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap();
    assert_eq!(result.state(), "conflict");
    assert!(result.message().contains("Nada foi gravado"));
    let shown = outcome(&result);
    assert_eq!(shown["details"][0]["field"], ".spec.replicas");
    assert!(
        shown["details"][0]["message"]
            .as_str()
            .unwrap()
            .contains("kubectl-client-side-apply")
    );
    // One attempt, without force: another manager's field is never taken on the app's own.
    assert_eq!(server.patches().len(), 1);
    assert!(!server.patches()[0].0.contains("force"));
    // Without structured causes the lines of the message are kept.
    let plain = status(
        409,
        "Conflict",
        "Apply failed with 2 conflicts: conflicts with \"helm\":\n- .spec.replicas\n- .spec.template",
        json!([]),
    );
    let server = serve(Scenario {
        live: original.clone(),
        patch: reply(409, plain),
    });
    let result = run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap();
    assert_eq!(result.state(), "conflict");
    let shown = outcome(&result);
    assert_eq!(shown["details"][0]["field"], ".spec.replicas");
    assert_eq!(shown["details"][1]["field"], ".spec.template");
}

/// A conflict answer with one cause per `(manager text, field)`.
fn field_conflict(causes: &[(&str, &str)]) -> Reply {
    let list: Vec<Value> = causes
        .iter()
        .map(|(manager, field)| {
            json!({"reason": "FieldManagerConflict",
                "message": format!("conflict with {manager}"), "field": field})
        })
        .collect();
    reply(
        409,
        status(409, "Conflict", "Apply failed with conflicts", json!(list)),
    )
}

/// Answers the patches in order; the last answer repeats.
fn serve_in_turn(live: Value, answers: Vec<Reply>) -> WriteServer {
    let next = std::sync::atomic::AtomicUsize::new(0);
    WriteServer::start(move |request| {
        if request.method() == "GET" {
            reply(200, &live)
        } else {
            let turn = next.fetch_add(1, Ordering::SeqCst);
            answers[turn.min(answers.len() - 1)].clone()
        }
    })
}

/// How the server names what this app wrote before: a creation, a scale or a partial patch are
/// recorded as updates, and a scale can carry the subresource.
const OWN: [&str; 4] = [
    r#""dimkube" using apps/v1"#,
    r#""dimkube" using apps/v1 at 2026-01-01T00:00:00Z"#,
    r#""dimkube" with subresource "scale" using autoscaling/v1"#,
    r#""dimkube""#,
];

#[test]
fn a_conflict_only_with_the_apps_own_writes_is_applied_without_asking_to_take_over() {
    for manager in OWN {
        for dry_run in [true, false] {
            let original = deployment();
            let edited = edited_replicas(&original, 5);
            let server = serve_in_turn(
                original.clone(),
                vec![
                    field_conflict(&[(manager, ".spec.replicas")]),
                    reply(200, &edited),
                ],
            );
            let result = run_with(
                &server,
                Kind::Deployments,
                &original,
                &edited,
                dry_run,
                false,
            )
            .unwrap();
            let expected = if dry_run { "valid" } else { "applied" };
            assert_eq!(result.state(), expected, "{manager}");
            let patches = server.patches();
            assert_eq!(patches.len(), 2, "{manager}");
            assert!(!patches[0].0.contains("force"), "{}", patches[0].0);
            assert!(patches[1].0.contains("force=true"), "{}", patches[1].0);
            for (target, body, _) in &patches {
                assert!(target.contains("fieldManager=dimkube"), "{target}");
                assert_eq!(target.contains("dryRun=All"), dry_run, "{target}");
                // The retry keeps the version as a precondition: only the conflicts that were
                // judged can be taken.
                let sent: Value = serde_json::from_str(body).unwrap();
                assert_eq!(sent["metadata"]["resourceVersion"], "100");
            }
            assert_eq!(patches[0].1, patches[1].1);
        }
    }
}

#[test]
fn a_conflict_that_involves_anyone_else_is_never_forced() {
    let own = r#""dimkube" using apps/v1"#;
    let others = [
        r#""kubectl-client-side-apply" using apps/v1"#,
        r#""dimkube-agent" using apps/v1"#,
        r#""not-dimkube""#,
        r#""DimKube" using apps/v1"#,
        r#""kube-controller-manager" with subresource "dimkube""#,
        r#""helm" using "dimkube""#,
        r#""dimkube"-clone"#,
    ];
    let mut scenarios: Vec<Vec<(&str, &str)>> = others
        .iter()
        .map(|other| vec![(*other, ".spec.replicas")])
        .collect();
    // Mixed, also when the other manager comes after more causes than the screen lists.
    let mut mixed = vec![(own, ".spec.replicas"); 25];
    mixed.push((others[0], ".spec.paused"));
    scenarios.push(mixed);
    scenarios.push(vec![(others[0], ".spec.paused"), (own, ".spec.replicas")]);
    for causes in scenarios {
        let original = deployment();
        let edited = edited_replicas(&original, 5);
        let server = serve_in_turn(
            original.clone(),
            vec![field_conflict(&causes), reply(200, &edited)],
        );
        let result =
            run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap();
        assert_eq!(result.state(), "conflict", "{causes:?}");
        assert_eq!(server.patches().len(), 1, "{causes:?}");
        assert!(!server.patches()[0].0.contains("force"));
    }
}

#[test]
fn without_structured_field_manager_causes_nothing_is_forced() {
    let message = "Apply failed with 1 conflict: conflict with \"dimkube\" using apps/v1";
    for causes in [
        json!([]),
        json!([{"reason": "FieldValueInvalid",
            "message": "conflict with \"dimkube\" using apps/v1", "field": ".spec.replicas"}]),
    ] {
        let original = deployment();
        let edited = edited_replicas(&original, 5);
        let server = serve_in_turn(
            original.clone(),
            vec![
                reply(409, status(409, "Conflict", message, causes)),
                reply(200, &edited),
            ],
        );
        let result =
            run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap();
        assert_eq!(result.state(), "conflict");
        assert_eq!(server.patches().len(), 1);
    }
}

#[test]
fn the_retry_over_the_apps_own_fields_happens_once_and_its_answer_is_final() {
    let own = field_conflict(&[(r#""dimkube" using apps/v1"#, ".spec.replicas")]);
    let changed = reply(
        409,
        status(
            409,
            "Conflict",
            "Operation cannot be fulfilled: the object has been modified",
            json!([]),
        ),
    );
    for (second, expected) in [
        (own.clone(), "conflict"),
        (changed, "stale"),
        (
            reply(403, status(403, "Forbidden", "no", json!([]))),
            "denied",
        ),
        (
            reply(500, status(500, "InternalError", "boom", json!([]))),
            "unknown",
        ),
    ] {
        let original = deployment();
        let edited = edited_replicas(&original, 5);
        let server = serve_in_turn(original.clone(), vec![own.clone(), second]);
        let result =
            run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap();
        assert_eq!(result.state(), expected);
        assert_eq!(server.patches().len(), 2, "{expected}");
    }
}

#[test]
fn a_409_that_is_not_a_field_conflict_means_the_object_changed() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    let body = status(
        409,
        "Conflict",
        "Operation cannot be fulfilled on deployments.apps \"web\": the object has been modified",
        json!([]),
    );
    let server = serve(Scenario {
        live: original.clone(),
        patch: reply(409, body),
    });
    let result = run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap();
    assert_eq!(result.state(), "stale");
    assert!(result.message().contains("Recarregue"));
}

#[test]
fn a_live_object_that_moved_on_is_refused_before_any_write() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    // The cluster has a newer version than the one the edit started from.
    let mut live = original.clone();
    live["metadata"]["resourceVersion"] = json!("250");
    let server = serve(Scenario {
        live,
        patch: reply(200, &edited),
    });
    for dry_run in [true, false] {
        let result = run_with(
            &server,
            Kind::Deployments,
            &original,
            &edited,
            dry_run,
            false,
        )
        .unwrap();
        assert_eq!(result.state(), "stale");
        assert!(result.message().contains("Nada foi gravado"));
    }
    assert!(server.patches().is_empty(), "{:?}", server.calls());
}

#[test]
fn a_recreated_object_is_never_written_to() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    for (field, value) in [
        ("uid", json!("uid-2")),
        ("name", json!("other")),
        ("namespace", json!("elsewhere")),
    ] {
        let mut live = original.clone();
        live["metadata"][field] = value;
        let server = serve(Scenario {
            live,
            patch: reply(200, &edited),
        });
        let result =
            run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap();
        assert_eq!(result.state(), "replaced", "{field}");
        assert!(server.patches().is_empty(), "{field}");
    }
    let mut live = original.clone();
    live["kind"] = json!("StatefulSet");
    let server = serve(Scenario {
        live,
        patch: reply(200, &edited),
    });
    assert_eq!(
        run_with(&server, Kind::Deployments, &original, &edited, false, false)
            .unwrap()
            .state(),
        "replaced"
    );
    assert!(server.patches().is_empty());
}

#[test]
fn a_response_for_another_object_is_not_reported_as_applied() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    let mut other = edited.clone();
    other["metadata"]["uid"] = json!("uid-other");
    let server = serve(Scenario {
        live: original.clone(),
        patch: reply(200, &other),
    });
    let result = run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap();
    assert_eq!(result.state(), "unknown");
}

#[test]
fn the_servers_validation_messages_are_listed_and_a_secrets_are_not() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    let invalid = status(
        422,
        "Invalid",
        "Deployment.apps \"web\" is invalid",
        json!([
            {"reason": "FieldValueInvalid", "message": "Invalid value: -1: must be greater than or equal to 0\u{7}", "field": "spec.replicas"},
            {"reason": "FieldValueRequired", "message": "Required value", "field": "spec.selector"}
        ]),
    );
    let server = serve(Scenario {
        live: original.clone(),
        patch: reply(422, invalid),
    });
    let result = run_with(&server, Kind::Deployments, &original, &edited, true, false).unwrap();
    assert_eq!(result.state(), "invalid");
    let shown = outcome(&result);
    assert_eq!(shown["details"][0]["field"], "spec.replicas");
    assert!(
        shown["details"][0]["message"]
            .as_str()
            .unwrap()
            .starts_with("Invalid value: -1")
    );
    assert!(!shown.to_string().contains('\u{7}'));
    // A strict-validation refusal (HTTP 400, unknown field) is invalid too.
    let unknown = status(
        400,
        "BadRequest",
        "strict decoding error: unknown field \"spec.replicass\"",
        json!([{"reason": "FieldValueInvalid", "message": "unknown field \"spec.replicass\"", "field": "spec.replicass"}]),
    );
    let server = serve(Scenario {
        live: original.clone(),
        patch: reply(400, unknown),
    });
    assert_eq!(
        run_with(&server, Kind::Deployments, &original, &edited, true, false)
            .unwrap()
            .state(),
        "invalid"
    );

    // A Secret: the field is named, the server's text (which may quote the value) is dropped.
    let secret = object(
        Kind::Secrets,
        json!({"type": "Opaque", "data": {"password": "c2VjcmV0LXZhbHVl"}}),
    );
    let mut changed = secret.clone();
    changed["data"]["password"] = json!("c2VjcmV0LW5ldw==");
    let leaking = status(
        422,
        "Invalid",
        "Secret \"web\" is invalid: c2VjcmV0LW5ldw==",
        json!([{"reason": "FieldValueInvalid", "message": "Invalid value: \"c2VjcmV0LW5ldw==\"", "field": "data[password]"}]),
    );
    let server = serve(Scenario {
        live: secret.clone(),
        patch: reply(422, leaking),
    });
    let result = run_with(&server, Kind::Secrets, &secret, &changed, true, false).unwrap();
    assert_eq!(result.state(), "invalid");
    let shown = outcome(&result);
    assert_eq!(shown["details"][0]["field"], "data[password]");
    assert_eq!(shown["details"][0]["message"], "");
    assert!(!shown.to_string().contains("c2VjcmV0"));
}

#[test]
fn a_secret_is_sent_whole_but_never_comes_back_in_an_outcome() {
    let secret = object(
        Kind::Secrets,
        json!({"type": "Opaque", "data": {"password": "c2VjcmV0LXZhbHVl", "user": "dXNlcg=="}}),
    );
    let mut changed = secret.clone();
    changed["data"]["user"] = json!("b3RoZXI=");
    let mut answer = changed.clone();
    answer["metadata"]["resourceVersion"] = json!("101");
    let server = serve(Scenario {
        live: secret.clone(),
        patch: reply(200, &answer),
    });
    let result = run_with(&server, Kind::Secrets, &secret, &changed, false, false).unwrap();
    assert_eq!(result.state(), "applied");
    assert!(!serde_json::to_string(&result).unwrap().contains("c2VjcmV0"));
    let (target, body, _) = &server.patches()[0];
    assert!(target.starts_with("/api/v1/namespaces/team-a/secrets/web?"));
    let sent: Value = serde_json::from_str(body).unwrap();
    assert_eq!(sent["data"]["password"], "c2VjcmV0LXZhbHVl");
    assert_eq!(sent["data"]["user"], "b3RoZXI=");
}

#[test]
fn permission_missing_object_and_other_refusals_are_distinct_states() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    let cases = [
        (403, "denied"),
        (404, "gone"),
        (429, "failed"),
        (415, "failed"),
    ];
    for (code, state) in cases {
        let server = serve(Scenario {
            live: original.clone(),
            patch: reply(
                code,
                status(
                    code,
                    "X",
                    "synthetic-secret https://private.invalid",
                    json!([]),
                ),
            ),
        });
        let result =
            run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap();
        assert_eq!(result.state(), state, "{code}");
        assert!(result.message().contains("Nada foi gravado"), "{code}");
        assert_eq!(server.patches().len(), 1, "{code} was repeated");
        let shown = outcome(&result).to_string();
        assert!(
            !shown.contains("synthetic-secret") && !shown.contains("private.invalid"),
            "{shown}"
        );
    }
    // The same codes on the read before the write also stop it, and nothing is written.
    for code in [403, 404, 500] {
        let server = WriteServer::start(move |_| reply(code, status(code, "X", "m", json!([]))));
        let result =
            run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap();
        assert!(
            ["denied", "gone", "failed"].contains(&result.state()),
            "{code}"
        );
        assert!(server.patches().is_empty());
    }
}

#[test]
fn a_server_error_or_a_lost_connection_on_a_write_is_unknown_never_success_or_failure() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    for code in [500, 502, 503, 504] {
        let server = serve(Scenario {
            live: original.clone(),
            patch: reply(code, status(code, "X", "m", json!([]))),
        });
        let result =
            run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap();
        assert_eq!(result.state(), "unknown", "{code}");
        assert!(result.message().contains("desconhecido"));
        // The library's own retry (it repeats 429, 503 and 504) is off for writes: a repeated
        // request after a lost answer could report an applied write as a conflict.
        assert_eq!(server.patches().len(), 1, "{code} was repeated");
        // The same answer to a dry-run is a plain failure: nothing could have been written.
        let result = run_with(&server, Kind::Deployments, &original, &edited, true, false).unwrap();
        assert_eq!(result.state(), "failed", "dry-run {code}");
    }
    let hang_up = Reply {
        status: 0,
        body: String::new(),
        delay_ms: 0,
        hang_up: true,
    };
    let server = serve(Scenario {
        live: original.clone(),
        patch: hang_up,
    });
    let result = run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap();
    assert_eq!(result.state(), "unknown");
    let result = run_with(&server, Kind::Deployments, &original, &edited, true, false).unwrap();
    assert_eq!(result.state(), "failed");
}

#[test]
fn an_expired_login_renews_once_and_then_stops_without_pretending_a_write_happened() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    let server = serve(Scenario {
        live: original.clone(),
        patch: reply(
            401,
            status(401, "Unauthorized", "synthetic-secret", json!([])),
        ),
    });
    let error = run_with(&server, Kind::Deployments, &original, &edited, false, false).unwrap_err();
    assert!(error.contains("401"), "{error}");
    assert!(!error.contains("synthetic-secret"));
    // Two attempts, each a read and a refused write: never reported as unknown or applied.
    assert_eq!(server.patches().len(), 2, "{:?}", server.calls());
}

#[test]
fn cluster_scoped_objects_are_applied_without_a_namespace() {
    let node = object(Kind::Nodes, json!({"spec": {"unschedulable": false}}));
    let mut edited = node.clone();
    edited["spec"]["unschedulable"] = json!(true);
    let server = serve(Scenario {
        live: node.clone(),
        patch: reply(200, &edited),
    });
    let result = run_with(&server, Kind::Nodes, &node, &edited, false, false).unwrap();
    assert_eq!(result.state(), "applied");
    assert!(server.patches()[0].0.starts_with("/api/v1/nodes/web?"));
}

#[test]
fn nothing_is_sent_for_a_text_that_is_not_ready() {
    let original = deployment();
    let cases: Vec<(&str, String)> = vec![
        ("unchanged", yaml(&original)),
        ("syntax", "a: [".to_string()),
        ("empty", String::new()),
        ("only ignored", {
            let mut edited = original.clone();
            edited["status"]["readyReplicas"] = json!(9);
            yaml(&edited)
        }),
        ("identity", {
            let mut edited = edited_replicas(&original, 5);
            edited["metadata"]["uid"] = json!("uid-2");
            yaml(&edited)
        }),
        ("version", {
            let mut edited = edited_replicas(&original, 5);
            edited["metadata"]["resourceVersion"] = json!("1");
            yaml(&edited)
        }),
        (
            "bidi",
            format!("{}# \u{202e}\n", yaml(&edited_replicas(&original, 5))),
        ),
    ];
    let server = serve(Scenario {
        live: original.clone(),
        patch: reply(200, &original),
    });
    for (name, text) in cases {
        let result = tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "apply", config(&server.url()));
            resource_apply::run(
                &cache,
                &Writes::default(),
                ApplyRequest {
                    reference: ResourceRef {
                        connection_id: id,
                        ..reference(Kind::Deployments)
                    },
                    original: yaml(&original),
                    edited: text,
                    dry_run: false,
                    force: false,
                },
            )
            .await
        });
        let error = result.unwrap_err();
        assert!(error.contains("Revise o YAML"), "{name}: {error}");
    }
    assert!(server.calls().is_empty(), "{:?}", server.calls());
}

#[test]
fn an_unknown_connection_or_a_malformed_reference_never_reaches_the_network() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    let server = serve(Scenario {
        live: original.clone(),
        patch: reply(200, &edited),
    });
    let result = tauri::async_runtime::block_on(resource_apply::run(
        &ClientCache::default(),
        &Writes::default(),
        ApplyRequest {
            reference: ResourceRef {
                connection_id: "no-such-connection".into(),
                ..reference(Kind::Deployments)
            },
            original: yaml(&original),
            edited: yaml(&edited),
            dry_run: false,
            force: false,
        },
    ));
    assert!(result.is_err());
    let mut bad = reference(Kind::Deployments);
    bad.uid = String::new();
    let result = tauri::async_runtime::block_on(resource_apply::run(
        &ClientCache::default(),
        &Writes::default(),
        ApplyRequest {
            reference: bad,
            original: yaml(&original),
            edited: yaml(&edited),
            dry_run: false,
            force: false,
        },
    ));
    assert!(result.is_err());
    assert!(server.calls().is_empty());
}

#[test]
fn a_second_write_to_the_same_resource_waits_for_the_first_and_others_are_free() {
    let original = deployment();
    let edited = edited_replicas(&original, 5);
    let server = WriteServer::start({
        let (live, edited) = (original.clone(), edited.clone());
        move |request| {
            if request.method() == "GET" {
                reply(200, &live)
            } else {
                Reply {
                    delay_ms: 400,
                    ..reply(200, &edited)
                }
            }
        }
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "apply", config(&server.url()));
        let writes = Writes::default();
        let request = |dry_run| ApplyRequest {
            reference: ResourceRef {
                connection_id: id.clone(),
                ..reference(Kind::Deployments)
            },
            original: yaml(&original),
            edited: yaml(&edited),
            dry_run,
            force: false,
        };
        let (first, second) = futures_util::future::join(
            resource_apply::run(&cache, &writes, request(false)),
            async {
                tokio::time::sleep(Duration::from_millis(100)).await;
                resource_apply::run(&cache, &writes, request(false)).await
            },
        )
        .await;
        assert_eq!(first.unwrap().state(), "applied");
        let busy = second.unwrap_err();
        assert!(busy.contains("em andamento"), "{busy}");
        // Once the first finished, the resource is free again.
        assert_eq!(
            resource_apply::run(&cache, &writes, request(true))
                .await
                .unwrap()
                .state(),
            "valid"
        );
    });
    assert_eq!(server.patches().len(), 2);
}

/// A loaded Deployment with two annotations, recorded for these managers.
fn annotated(owners: &[&str]) -> Value {
    let mut live = deployment();
    live["metadata"]["annotations"] = json!({"keep": "1", "drop": "secret-value"});
    let entries: Vec<Value> = owners
        .iter()
        .map(|manager| {
            json!({"manager": manager, "operation": "Update", "apiVersion": "apps/v1",
                "fieldsType": "FieldsV1",
                "fieldsV1": {"f:metadata": {"f:annotations": {"f:keep": {}, "f:drop": {}}}}})
        })
        .collect();
    live["metadata"]["managedFields"] = json!(entries);
    live
}

fn without_drop(live: &Value) -> Value {
    let mut edited = live.clone();
    edited["metadata"]["annotations"]
        .as_object_mut()
        .unwrap()
        .remove("drop");
    edited
}

const MERGE: &str = "application/merge-patch+json";
const APPLY: &str = "application/apply-patch+yaml";

fn content_types(server: &WriteServer) -> Vec<String> {
    server
        .patches()
        .into_iter()
        .map(|(_, _, content_type)| content_type.unwrap_or_default())
        .collect()
}

#[test]
fn a_deletion_the_apply_honors_is_checked_first_and_then_applied_as_usual() {
    let live = annotated(&["dimkube"]);
    let edited = without_drop(&live);
    let server = serve(Scenario {
        live: live.clone(),
        patch: reply(200, &edited),
    });
    let result = run_with(&server, Kind::Deployments, &live, &edited, false, false).unwrap();
    assert_eq!(result.state(), "applied");
    assert_eq!(content_types(&server), [APPLY, APPLY]);
    let patches = server.patches();
    assert!(patches[0].0.contains("dryRun=All"), "{}", patches[0].0);
    assert!(!patches[1].0.contains("dryRun"), "{}", patches[1].0);
    // A dry-run needs no second request: the check was the answer.
    let quiet = serve(Scenario {
        live: live.clone(),
        patch: reply(200, &edited),
    });
    let result = run_with(&quiet, Kind::Deployments, &live, &edited, true, false).unwrap();
    assert_eq!(result.state(), "valid");
    assert_eq!(quiet.patches().len(), 1);
}

#[test]
fn a_kept_field_that_only_this_app_owns_is_removed_by_a_merge_patch() {
    let live = annotated(&["dimkube"]);
    let edited = without_drop(&live);
    let mut written = edited.clone();
    written["metadata"]["resourceVersion"] = json!("101");
    for dry_run in [false, true] {
        // The apply would keep the annotation; the merge patch removes it.
        let server = serve_in_turn(live.clone(), vec![reply(200, &live), reply(200, &written)]);
        let result = run_with(&server, Kind::Deployments, &live, &edited, dry_run, false).unwrap();
        assert_eq!(result.state(), if dry_run { "valid" } else { "applied" });
        if dry_run {
            assert!(result.message().contains("o YAML"), "{}", result.message());
        } else {
            assert_eq!(result.resource_version(), Some("101"));
        }
        assert_eq!(content_types(&server), [APPLY, MERGE]);
        let patches = server.patches();
        let (target, body, _) = &patches[1];
        for expected in ["fieldManager=dimkube", "fieldValidation=Strict"] {
            assert!(target.contains(expected), "{target} lacks {expected}");
        }
        assert!(!target.contains("force"), "{target}");
        assert_eq!(target.contains("dryRun=All"), dry_run, "{target}");
        // Exactly the deletion and the preconditions.
        assert_eq!(
            serde_json::from_str::<Value>(body).unwrap(),
            json!({"metadata": {"annotations": {"drop": null},
                "uid": "uid-1", "resourceVersion": "100"}})
        );
    }
}

#[test]
fn a_deletion_of_a_field_held_by_anyone_else_is_a_conflict_until_taken_over() {
    for owners in [&["kubectl-create"][..], &["dimkube", "helm"], &[]] {
        let live = annotated(owners);
        let edited = without_drop(&live);
        for dry_run in [true, false] {
            let server = serve(Scenario {
                live: live.clone(),
                patch: reply(200, &live),
            });
            let result =
                run_with(&server, Kind::Deployments, &live, &edited, dry_run, false).unwrap();
            assert_eq!(result.state(), "conflict", "{owners:?}");
            assert!(result.message().contains("Nada foi gravado"));
            let shown = outcome(&result);
            assert_eq!(shown["details"][0]["field"], ".metadata.annotations.drop");
            if let Some(other) = owners.iter().find(|owner| **owner != "dimkube") {
                assert_eq!(
                    shown["details"][0]["message"],
                    format!("conflict with \"{other}\" using apps/v1")
                );
            }
            assert!(!shown.to_string().contains("secret-value"));
            // Only the check was sent, and it writes nothing.
            assert_eq!(content_types(&server), [APPLY]);
            assert!(server.patches()[0].0.contains("dryRun=All"));
        }
    }
    let live = annotated(&["kubectl-create"]);
    let edited = without_drop(&live);
    let server = serve_in_turn(live.clone(), vec![reply(200, &live), reply(200, &edited)]);
    let result = run_with(&server, Kind::Deployments, &live, &edited, false, true).unwrap();
    assert_eq!(result.state(), "applied");
    assert_eq!(content_types(&server), [APPLY, MERGE]);
    let patches = server.patches();
    assert!(patches[0].0.contains("force=true") && patches[0].0.contains("dryRun=All"));
    // A merge patch has no `force`: the choice was already made.
    assert!(!patches[1].0.contains("force"), "{}", patches[1].0);
}

#[test]
fn a_conflict_on_a_changed_field_stops_before_the_deletion_is_looked_at() {
    let live = annotated(&["dimkube"]);
    let mut edited = without_drop(&live);
    edited["spec"]["replicas"] = json!(5);
    let theirs = field_conflict(&[(r#""helm" using apps/v1"#, ".spec.replicas")]);
    for dry_run in [true, false] {
        let server = serve_in_turn(live.clone(), vec![theirs.clone()]);
        let result = run_with(&server, Kind::Deployments, &live, &edited, dry_run, false).unwrap();
        assert_eq!(result.state(), "conflict");
        assert_eq!(outcome(&result)["details"][0]["field"], ".spec.replicas");
        assert_eq!(content_types(&server), [APPLY]);
    }
    // Only this app's: the check takes it over and the edit goes on.
    let own = field_conflict(&[(OWN[0], ".spec.replicas")]);
    let server = serve_in_turn(
        live.clone(),
        vec![own, reply(200, &live), reply(200, &edited)],
    );
    let result = run_with(&server, Kind::Deployments, &live, &edited, false, false).unwrap();
    assert_eq!(result.state(), "applied");
    assert_eq!(content_types(&server), [APPLY, APPLY, MERGE]);
    let patches = server.patches();
    assert!(patches[1].0.contains("force=true") && patches[1].0.contains("dryRun=All"));
    let body: Value = serde_json::from_str(&patches[2].1).unwrap();
    assert_eq!(body["spec"], json!({"replicas": 5}));
}

#[test]
fn an_apply_made_invalid_by_a_kept_field_is_written_as_a_merge_patch() {
    let invalid = || {
        reply(
            422,
            status(
                422,
                "Invalid",
                "invalid",
                json!([{"field": "spec", "message": "no"}]),
            ),
        )
    };
    let live = annotated(&["dimkube"]);
    let edited = without_drop(&live);
    let server = serve_in_turn(live.clone(), vec![invalid(), reply(200, &edited)]);
    let result = run_with(&server, Kind::Deployments, &live, &edited, false, false).unwrap();
    assert_eq!(result.state(), "applied");
    assert_eq!(content_types(&server), [APPLY, MERGE]);
    // Invalid either way: the answer is about the object that was asked for.
    let server = serve_in_turn(live.clone(), vec![invalid()]);
    let result = run_with(&server, Kind::Deployments, &live, &edited, false, false).unwrap();
    assert_eq!(result.state(), "invalid");
    assert_eq!(content_types(&server), [APPLY, MERGE]);
    // Somebody else's field is still asked about first.
    let theirs = annotated(&["helm"]);
    let server = serve_in_turn(theirs.clone(), vec![invalid()]);
    let result = run_with(
        &server,
        Kind::Deployments,
        &theirs,
        &without_drop(&theirs),
        false,
        false,
    )
    .unwrap();
    assert_eq!(result.state(), "conflict");
    assert_eq!(content_types(&server), [APPLY]);
    // A list element rewritten, nothing deleted: invalid is invalid.
    let mut listed = deployment();
    listed["spec"]["ports"] = json!([{"name": "http", "containerPort": 80}]);
    let mut rewritten = listed.clone();
    rewritten["spec"]["ports"][0]["containerPort"] = json!(81);
    let server = serve_in_turn(listed.clone(), vec![invalid()]);
    let result = run_with(
        &server,
        Kind::Deployments,
        &listed,
        &rewritten,
        false,
        false,
    )
    .unwrap();
    assert_eq!(result.state(), "invalid");
    assert_eq!(content_types(&server), [APPLY]);
}

#[test]
fn a_failed_check_never_leaves_an_unknown_write_and_never_writes() {
    let live = annotated(&["dimkube"]);
    let edited = without_drop(&live);
    let hang_up = Reply {
        status: 0,
        body: String::new(),
        delay_ms: 0,
        hang_up: true,
    };
    let refused = |code: u16| reply(code, status(code, "X", "m", json!([])));
    let mut foreign = live.clone();
    foreign["metadata"]["uid"] = json!("uid-2");
    for (answer, state) in [
        (refused(403), "denied"),
        (refused(404), "gone"),
        (refused(409), "stale"),
        (refused(500), "failed"),
        (hang_up.clone(), "failed"),
        (reply(200, &foreign), "replaced"),
    ] {
        let server = serve_in_turn(live.clone(), vec![answer]);
        let result = run_with(&server, Kind::Deployments, &live, &edited, false, false).unwrap();
        assert_eq!(result.state(), state);
        assert_eq!(server.patches().len(), 1, "{state}");
        assert!(server.patches()[0].0.contains("dryRun=All"));
    }
    // The merge patch is the write: from there on, a lost answer is unknown.
    for (answer, state) in [
        (hang_up, "unknown"),
        (refused(503), "unknown"),
        (refused(409), "stale"),
        (refused(403), "denied"),
        (reply(200, &foreign), "unknown"),
    ] {
        let server = serve_in_turn(live.clone(), vec![reply(200, &live), answer]);
        let result = run_with(&server, Kind::Deployments, &live, &edited, false, false).unwrap();
        assert_eq!(result.state(), state);
        assert_eq!(server.patches().len(), 2, "{state} was repeated");
    }
}
