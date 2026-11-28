//! Terminals pointed at a target over a real loopback API, a real PTY and a stand-in
//! program: a controller opens a Pod chosen by the owner's UID (never by name or label), a Pod
//! that was recreated or a controller with no ready Pod starts nothing and leaves no file, and a
//! context or namespace shell gets a private kubeconfig with that one context and nothing else.
use super::resource_apply_transport::{WriteServer, reply, status};
use super::*;
use crate::run_stub::{Sandbox, wait_until};
use kubectl_run::TEMP_PREFIX;
use pty::{PtyHub, PtyPolicy};
use resources::ResourceRef;
use serde_json::json;
use std::path::Path;
use terminal::Lookup;
use terminal_targets::{ScopedRequest, WorkloadRequest, open_scoped, open_workload};

const WINDOW: &str = "main";
const SELECTOR: &str = "app=web";

fn policy() -> PtyPolicy {
    PtyPolicy {
        drain_grace: Duration::from_millis(250),
        ..PtyPolicy::default()
    }
}

fn reference(connection: &str, group: &str, resource: &str, name: &str, uid: &str) -> ResourceRef {
    ResourceRef {
        connection_id: connection.into(),
        group: group.into(),
        version: "v1".into(),
        resource: resource.into(),
        namespace: Some("team-a".into()),
        name: name.into(),
        uid: uid.into(),
    }
}

fn owner(kind: &str, uid: &str, controller: bool) -> Value {
    json!({"apiVersion": "v1", "kind": kind, "name": "owner", "uid": uid, "controller": controller})
}

fn pod(name: &str, uid: &str, created: &str, owners: Vec<Value>, ready: bool) -> Value {
    json!({"apiVersion": "v1", "kind": "Pod",
        "metadata": {"name": name, "namespace": "team-a", "uid": uid, "creationTimestamp": created,
            "labels": {"app": "web"}, "ownerReferences": owners},
        "spec": {"containers": [{"name": "app"}, {"name": "side"}]},
        "status": {"phase": if ready { "Running" } else { "Pending" },
            "conditions": [{"type": "Ready", "status": if ready { "True" } else { "False" }}],
            "containerStatuses": [
                {"name": "app", "state": {"running": {}}},
                {"name": "side", "state": {"running": {}}}]}})
}

fn replica_set(uid: &str, owner_uid: &str, replicas: u64) -> Value {
    json!({"apiVersion": "apps/v1", "kind": "ReplicaSet",
        "metadata": {"name": format!("web-{uid}"), "namespace": "team-a", "uid": uid,
            "ownerReferences": [owner("Deployment", owner_uid, true)]},
        "spec": {"replicas": replicas}})
}

fn controller(api_version: &str, kind: &str, name: &str, uid: &str, selector: Value) -> Value {
    json!({"apiVersion": api_version, "kind": kind,
        "metadata": {"name": name, "namespace": "team-a", "uid": uid},
        "spec": {"selector": selector}})
}

fn list(kind: &str, items: Vec<Value>) -> String {
    json!({"apiVersion": "v1", "kind": kind, "metadata": {}, "items": items}).to_string()
}

fn selector() -> Value {
    json!({"matchLabels": {"app": "web"}})
}

/// A cluster that answers GETs by path; `pod_reads` is what reading one Pod by name returns.
struct Cluster {
    owner_path: &'static str,
    owner: Value,
    sets: Vec<Value>,
    pods: Vec<Value>,
    pod_reads: Vec<Value>,
}

fn serve(cluster: Cluster) -> WriteServer {
    WriteServer::start(move |request| {
        let target = request.target().to_string();
        let path = target.split('?').next().unwrap_or("").to_string();
        if request.method() != "GET" {
            return reply(
                405,
                status(405, "MethodNotAllowed", "unexpected", json!([])),
            );
        }
        if path == cluster.owner_path {
            return reply(200, &cluster.owner);
        }
        if path.ends_with("/replicasets") {
            assert!(target.contains(&format!("labelSelector={}", SELECTOR.replace('=', "%3D"))));
            return reply(200, list("ReplicaSetList", cluster.sets.clone()));
        }
        if path == "/api/v1/namespaces/team-a/pods" {
            assert!(target.contains("labelSelector=app%3Dweb"), "{target}");
            return reply(200, list("PodList", cluster.pods.clone()));
        }
        if let Some(name) = path.strip_prefix("/api/v1/namespaces/team-a/pods/")
            && let Some(found) = cluster
                .pod_reads
                .iter()
                .find(|pod| pod.pointer("/metadata/name").and_then(Value::as_str) == Some(name))
        {
            return reply(200, found);
        }
        reply(404, status(404, "NotFound", "unexpected", json!([])))
    })
}

struct World {
    cache: ClientCache,
    hub: PtyHub,
    connection: String,
    root: PathBuf,
}

fn world(server: &WriteServer) -> World {
    let cache = ClientCache::default();
    let connection = register(&cache, "exec", config(&server.url()));
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let root = crate::run_stub::temp_base().join(format!(
        "dimkube alvo ação {}-{}",
        std::process::id(),
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    ));
    std::fs::create_dir_all(&root).unwrap();
    World {
        cache,
        hub: PtyHub::default(),
        connection,
        root,
    }
}

impl World {
    fn leftovers(&self) -> usize {
        std::fs::read_dir(&self.root)
            .unwrap()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().starts_with(TEMP_PREFIX))
            .count()
    }

    fn gone(&self) -> bool {
        wait_until(Duration::from_secs(10), || {
            (self.leftovers() == 0).then_some(())
        })
        .is_some()
    }

    fn workload(
        &self,
        target: &ResourceRef,
        container: Option<&str>,
        binary: Option<&str>,
    ) -> Result<terminal_targets::OpenedWorkload, String> {
        tauri::async_runtime::block_on(open_workload(
            &self.cache,
            &self.hub,
            WINDOW,
            &WorkloadRequest {
                reference: target,
                container,
                binary_path: binary,
                rows: 24,
                cols: 80,
                temp_root: Some(self.root.clone()),
            },
            policy(),
        ))
    }

    fn scoped(
        &self,
        connection: &str,
        namespace: Option<&str>,
        shell: &str,
        lookup: &Lookup,
    ) -> Result<String, String> {
        open_scoped(
            &self.cache,
            &self.hub,
            WINDOW,
            lookup,
            &ScopedRequest {
                connection_id: connection,
                namespace,
                shell,
                rows: 24,
                cols: 200,
                temp_root: Some(self.root.clone()),
            },
            policy(),
        )
    }
}

impl Drop for World {
    fn drop(&mut self) {
        self.hub.close_all();
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn unbase64(text: &str) -> Vec<u8> {
    let table = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let (mut out, mut bits, mut count) = (Vec::new(), 0u32, 0);
    for byte in text.bytes().filter(|byte| *byte != b'=') {
        bits = (bits << 6) | table.iter().position(|c| *c == byte).unwrap() as u32;
        count += 6;
        if count >= 8 {
            count -= 8;
            out.push((bits >> count) as u8);
            bits &= (1 << count) - 1;
        }
    }
    out
}

/// Reads like the app's emulator: answers the cursor-position request ConPTY makes.
struct Screen<'a> {
    world: &'a World,
    id: String,
    after: u64,
    bytes: Vec<u8>,
}

impl<'a> Screen<'a> {
    fn new(world: &'a World, id: &str) -> Self {
        Self {
            world,
            id: id.into(),
            after: 0,
            bytes: vec![],
        }
    }

    fn wait_for(&mut self, needle: &str, mark: usize) -> bool {
        let started = std::time::Instant::now();
        loop {
            if String::from_utf8_lossy(&self.bytes[mark..]).contains(needle) {
                return true;
            }
            if started.elapsed() > Duration::from_secs(20) {
                return false;
            }
            let Ok(poll) = tauri::async_runtime::block_on(self.world.hub.poll(
                WINDOW,
                &self.id,
                self.after,
                Duration::from_millis(100),
            )) else {
                return false;
            };
            self.after = poll.seq;
            let bytes = unbase64(&poll.data);
            if bytes.windows(4).any(|part| part == b"[6n") {
                let _ = self.world.hub.write(WINDOW, &self.id, "[1;1R");
            }
            self.bytes.extend(bytes);
        }
    }

    fn ask(&mut self, line: &str, needle: &str) -> bool {
        let mark = self.bytes.len();
        self.world
            .hub
            .write(WINDOW, &self.id, &format!("{line}\r"))
            .unwrap();
        self.wait_for(needle, mark)
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes).into_owned()
    }
}

fn recorded_args(kubectl: &Sandbox, world: &World, id: &str) -> Vec<String> {
    let mut after = 0;
    let found = wait_until(Duration::from_secs(20), || {
        if kubectl.recorded()
            && let Some(text) = kubectl.read("args.txt")
        {
            return Some(text);
        }
        let poll = tauri::async_runtime::block_on(world.hub.poll(
            WINDOW,
            id,
            after,
            Duration::from_millis(100),
        ))
        .ok()?;
        after = poll.seq;
        if unbase64(&poll.data).windows(4).any(|part| part == b"[6n") {
            let _ = world.hub.write(WINDOW, id, "[1;1R");
        }
        None
    });
    found
        .expect("kubectl never started")
        .lines()
        .map(str::to_string)
        .collect()
}

fn deployment_cluster(pods: Vec<Value>, pod_reads: Vec<Value>) -> Cluster {
    Cluster {
        owner_path: "/apis/apps/v1/namespaces/team-a/deployments/web",
        owner: controller("apps/v1", "Deployment", "web", "dep-1", selector()),
        sets: vec![
            replica_set("rs-new", "dep-1", 2),
            replica_set("rs-old", "dep-1", 0),
            replica_set("rs-foreign", "dep-other", 1),
        ],
        pods,
        pod_reads,
    }
}

fn of_set(uid: &str) -> Vec<Value> {
    vec![
        json!({"apiVersion": "apps/v1", "kind": "ReplicaSet", "name": "x", "uid": uid, "controller": true}),
    ]
}

// ---- controllers ---------------------------------------------------------------------------------

#[test]
fn a_deployment_opens_the_oldest_ready_pod_its_active_replica_set_controls() {
    let chosen = pod(
        "web-new-a",
        "pod-a",
        "2026-11-01T09:00:00Z",
        of_set("rs-new"),
        true,
    );
    let pods = vec![
        // An old ReplicaSet that wants no Pods, a Pod that only looks like the right one, a Pod
        // with the right labels and no owner, and a Pod that is not ready: none of them can win.
        pod(
            "web-old-1",
            "pod-o",
            "2026-10-01T09:00:00Z",
            of_set("rs-old"),
            true,
        ),
        pod(
            "web-new-zzz",
            "pod-z",
            "2026-10-01T09:00:00Z",
            of_set("rs-foreign"),
            true,
        ),
        pod("web-orphan", "pod-x", "2026-10-01T09:00:00Z", vec![], true),
        pod(
            "web-new-pending",
            "pod-p",
            "2026-10-02T09:00:00Z",
            of_set("rs-new"),
            false,
        ),
        pod(
            "web-new-b",
            "pod-b",
            "2026-11-01T10:00:00Z",
            of_set("rs-new"),
            true,
        ),
        chosen.clone(),
    ];
    let server = serve(deployment_cluster(pods, vec![chosen]));
    let world = world(&server);
    let kubectl = Sandbox::new("echo");
    let target = reference(&world.connection, "apps", "deployments", "web", "dep-1");
    let opened = world
        .workload(&target, None, Some(&kubectl.path()))
        .unwrap();
    assert_eq!(
        (opened.pod.as_str(), opened.container.as_str()),
        ("web-new-a", "app")
    );
    let args = recorded_args(&kubectl, &world, &opened.id);
    assert_eq!(args[2], "--namespace=team-a");
    assert_eq!(
        &args[3..9],
        ["exec", "-i", "-t", "--container=app", "web-new-a", "--"]
    );
    // The owner, its ReplicaSets, its Pods, and the chosen Pod read again before the exec.
    let calls: Vec<String> = server
        .calls()
        .into_iter()
        .map(|(_, target)| target)
        .collect();
    assert_eq!(calls.len(), 4, "{calls:?}");
    assert!(calls[0].starts_with("/apis/apps/v1/namespaces/team-a/deployments/web"));
    assert!(calls[1].starts_with("/apis/apps/v1/namespaces/team-a/replicasets?"));
    assert!(calls[2].starts_with("/api/v1/namespaces/team-a/pods?"));
    assert!(calls[3].starts_with("/api/v1/namespaces/team-a/pods/web-new-a"));
    world.hub.close(WINDOW, &opened.id);
    assert!(world.gone(), "the kubeconfig outlived the session");
}

#[test]
fn a_stateful_set_opens_its_pod_in_the_container_asked_for() {
    let mine = vec![
        json!({"apiVersion": "apps/v1", "kind": "StatefulSet", "name": "db", "uid": "sts-1", "controller": true}),
    ];
    let chosen = pod("db-0", "pod-0", "2026-11-01T09:00:00Z", mine.clone(), true);
    let server = serve(Cluster {
        owner_path: "/apis/apps/v1/namespaces/team-a/statefulsets/db",
        owner: controller("apps/v1", "StatefulSet", "db", "sts-1", selector()),
        sets: vec![],
        pods: vec![
            // Same labels, a similar name, controlled by another StatefulSet.
            pod(
                "db-0-copy",
                "pod-c",
                "2026-10-01T09:00:00Z",
                vec![
                    json!({"apiVersion": "apps/v1", "kind": "StatefulSet", "name": "other", "uid": "sts-2", "controller": true}),
                ],
                true,
            ),
            // Listed as an owner but not as the controller.
            pod(
                "db-9",
                "pod-9",
                "2026-10-01T09:00:00Z",
                vec![
                    json!({"apiVersion": "apps/v1", "kind": "StatefulSet", "name": "db", "uid": "sts-1"}),
                ],
                true,
            ),
            chosen.clone(),
        ],
        pod_reads: vec![chosen],
    });
    let world = world(&server);
    let kubectl = Sandbox::new("echo");
    let target = reference(&world.connection, "apps", "statefulsets", "db", "sts-1");
    let opened = world
        .workload(&target, Some("side"), Some(&kubectl.path()))
        .unwrap();
    assert_eq!(
        (opened.pod.as_str(), opened.container.as_str()),
        ("db-0", "side")
    );
    let args = recorded_args(&kubectl, &world, &opened.id);
    assert_eq!(
        &args[3..9],
        ["exec", "-i", "-t", "--container=side", "db-0", "--"]
    );
    world.hub.close(WINDOW, &opened.id);
    assert!(world.gone());
}

#[test]
fn a_controller_without_a_ready_pod_says_so_and_opens_nothing() {
    for pods in [
        vec![],
        vec![pod(
            "web-new-p",
            "pod-p",
            "2026-11-01T09:00:00Z",
            of_set("rs-new"),
            false,
        )],
        vec![pod(
            "web-lookalike",
            "pod-l",
            "2026-11-01T09:00:00Z",
            of_set("rs-foreign"),
            true,
        )],
        vec![pod(
            "web-orphan",
            "pod-o",
            "2026-11-01T09:00:00Z",
            vec![],
            true,
        )],
    ] {
        let server = serve(deployment_cluster(pods, vec![]));
        let world = world(&server);
        let kubectl = Sandbox::new("echo");
        let target = reference(&world.connection, "apps", "deployments", "web", "dep-1");
        let error = world
            .workload(&target, None, Some(&kubectl.path()))
            .unwrap_err();
        assert!(error.contains("Nenhum Pod pronto"), "{error}");
        assert!(error.contains("Nada foi aberto"), "{error}");
        assert_eq!(world.hub.len(), 0);
        assert_eq!(world.leftovers(), 0);
        assert!(!kubectl.recorded());
    }
}

#[test]
fn a_container_that_the_pod_does_not_have_opens_nothing() {
    let chosen = pod(
        "web-new-a",
        "pod-a",
        "2026-11-01T09:00:00Z",
        of_set("rs-new"),
        true,
    );
    let server = serve(deployment_cluster(vec![chosen.clone()], vec![chosen]));
    let world = world(&server);
    let target = reference(&world.connection, "apps", "deployments", "web", "dep-1");
    let error = world.workload(&target, Some("ghost"), None).unwrap_err();
    assert!(error.contains("Nenhum Pod pronto"), "{error}");
    let error = world.workload(&target, Some("Bad Name"), None).unwrap_err();
    assert!(error.contains("Nome de container inválido"), "{error}");
    assert_eq!(world.hub.len(), 0);
    assert_eq!(world.leftovers(), 0);
}

#[test]
fn a_controller_that_was_replaced_is_not_searched_for_pods() {
    let server = serve(deployment_cluster(vec![], vec![]));
    let world = world(&server);
    // The screen opened `dep-0`; the cluster now has `dep-1` under the same name.
    let target = reference(&world.connection, "apps", "deployments", "web", "dep-0");
    let error = world.workload(&target, None, None).unwrap_err();
    assert!(error.contains("recriado"), "{error}");
    let calls = server.calls();
    assert_eq!(calls.len(), 1, "{calls:?}");
    assert_eq!(world.hub.len(), 0);
    assert_eq!(world.leftovers(), 0);
}

#[test]
fn a_pod_recreated_after_it_was_chosen_is_refused_by_its_uid() {
    let listed = pod(
        "web-new-a",
        "pod-a",
        "2026-11-01T09:00:00Z",
        of_set("rs-new"),
        true,
    );
    // By the time the exec reads the Pod again, the name belongs to a new Pod.
    let recreated = pod(
        "web-new-a",
        "pod-NEW",
        "2026-11-01T09:05:00Z",
        of_set("rs-new"),
        true,
    );
    let server = serve(deployment_cluster(vec![listed], vec![recreated]));
    let world = world(&server);
    let kubectl = Sandbox::new("echo");
    let target = reference(&world.connection, "apps", "deployments", "web", "dep-1");
    let error = world
        .workload(&target, None, Some(&kubectl.path()))
        .unwrap_err();
    assert!(error.contains("recriado"), "{error}");
    assert_eq!(world.hub.len(), 0);
    assert_eq!(world.leftovers(), 0);
    assert!(!kubectl.recorded());
}

#[test]
fn only_controllers_with_a_declared_selector_are_accepted() {
    let server = WriteServer::start(|_| reply(404, status(404, "NotFound", "no", json!([]))));
    let world = world(&server);
    for (group, resource) in [
        ("", "pods"),
        ("batch", "cronjobs"),
        ("", "secrets"),
        ("", "configmaps"),
        ("", "services"),
        ("example.com", "widgets"),
    ] {
        let target = reference(&world.connection, group, resource, "x", "u");
        let error = world.workload(&target, None, None).unwrap_err();
        assert!(
            error.contains("só vale para") || error.contains("inválid") || error.contains("não"),
            "{resource}: {error}"
        );
    }
    let mut cluster_wide = reference(&world.connection, "apps", "deployments", "web", "dep-1");
    cluster_wide.namespace = None;
    assert!(world.workload(&cluster_wide, None, None).is_err());
    assert!(server.calls().is_empty(), "{:?}", server.calls());

    // A selector that is empty or uses a term outside the grammar searches nothing.
    for bad in [json!({}), json!({"matchLabels": {"a b": "c"}}), Value::Null] {
        let mut owner = controller("apps/v1", "Deployment", "web", "dep-1", bad);
        if owner["spec"]["selector"].is_null() {
            owner["spec"] = json!({});
        }
        let server = serve(Cluster {
            owner_path: "/apis/apps/v1/namespaces/team-a/deployments/web",
            owner,
            sets: vec![],
            pods: vec![],
            pod_reads: vec![],
        });
        let world = self::world(&server);
        let target = reference(&world.connection, "apps", "deployments", "web", "dep-1");
        let error = world.workload(&target, None, None).unwrap_err();
        assert!(error.contains("seletor"), "{error}");
        assert_eq!(server.calls().len(), 1, "{:?}", server.calls());
    }
}

// ---- context and namespace -----------------------------------------------------------------------

/// A shell that is the interactive stand-in program, found by the lookup as PowerShell 7.
struct StubShell {
    _sandbox: Sandbox,
    lookup: Lookup,
}

fn stub_shell() -> StubShell {
    let sandbox = Sandbox::new("tty");
    std::fs::copy(&sandbox.exe, sandbox.dir().join("pwsh.exe")).unwrap();
    let lookup = Lookup {
        windows: true,
        path: vec![sandbox.dir().to_path_buf()],
        ..Lookup::default()
    };
    StubShell {
        _sandbox: sandbox,
        lookup,
    }
}

fn value_of(screen: &mut Screen<'_>, name: &str) -> String {
    let marker = format!("{name}=");
    assert!(
        screen.ask(&format!("env {name}"), &marker),
        "{}",
        screen.text()
    );
    let text = screen.text();
    let start = text.rfind(&marker).unwrap() + marker.len();
    text[start..]
        .lines()
        .next()
        .unwrap_or_default()
        .trim()
        .to_string()
}

#[test]
fn a_context_shell_points_kubectl_at_a_private_file_with_only_that_context() {
    let server = serve(deployment_cluster(vec![], vec![]));
    let world = world(&server);
    let shell = stub_shell();
    for namespace in [None, Some("team-a")] {
        let id = world
            .scoped(&world.connection, namespace, "pwsh", &shell.lookup)
            .unwrap();
        let mut screen = Screen::new(&world, &id);
        assert!(screen.wait_for("READY", 0), "{}", screen.text());
        let path = value_of(&mut screen, "KUBECONFIG");
        assert!(Path::new(&path).starts_with(&world.root), "{path}");
        assert_eq!(value_of(&mut screen, "KUBECTL_KUBERC"), "false");
        // The file holds the one context, its cluster and its user, with the namespace fixed.
        let content: Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(content["contexts"].as_array().unwrap().len(), 1);
        assert_eq!(content["clusters"].as_array().unwrap().len(), 1);
        assert_eq!(content["current-context"], "selected");
        assert_eq!(
            content["contexts"][0]["context"]["namespace"],
            // Without a namespace the context keeps the one its own kubeconfig declares.
            json!(namespace.unwrap_or("config-default"))
        );
        assert_eq!(world.leftovers(), 1);
        // Closing the terminal removes the file.
        world.hub.close(WINDOW, &id);
        assert!(world.gone(), "the kubeconfig outlived the session");
        assert!(!Path::new(&path).exists());
    }
    // The shell is a program the screen cannot supply: the cluster was never contacted.
    assert!(server.calls().is_empty());
}

#[test]
fn a_context_shell_that_cannot_open_leaves_nothing_behind() {
    let server = serve(deployment_cluster(vec![], vec![]));
    let world = world(&server);
    let shell = stub_shell();
    let cases: Vec<(&str, Option<&str>, &str, &str)> = vec![
        ("no-such-connection", None, "pwsh", "Conexão não encontrada"),
        ("", None, "pwsh", "Conexão não encontrada"),
    ];
    for (connection, namespace, id, expected) in cases {
        let error = world
            .scoped(connection, namespace, id, &shell.lookup)
            .unwrap_err();
        assert!(error.contains(expected), "{connection}: {error}");
    }
    let connection = world.connection.clone();
    for namespace in [
        "Team_A",
        "-a",
        "a-",
        "a b",
        "",
        &"a".repeat(64),
        "a/b",
        "a;b",
    ] {
        let error = world
            .scoped(&connection, Some(namespace), "pwsh", &shell.lookup)
            .unwrap_err();
        assert!(
            error.contains("namespace inválido"),
            "{namespace:?}: {error}"
        );
    }
    for id in ["nope", "../pwsh", "C:\\Windows\\cmd.exe", "bash"] {
        let error = world
            .scoped(&connection, None, id, &shell.lookup)
            .unwrap_err();
        assert!(error.contains("não está disponível"), "{id}: {error}");
    }
    assert_eq!(world.hub.len(), 0);
    assert_eq!(world.leftovers(), 0);
}
