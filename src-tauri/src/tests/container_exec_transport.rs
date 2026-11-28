//! A terminal in a container over a real loopback API and a real PTY: the Pod is read again and must
//! be the opened one, kubectl (a compiled stand-in program in a path with spaces) gets exactly the
//! arguments, environment and private kubeconfig the backend decided, and what the session held goes
//! away with it.
use super::resource_apply_transport::{WriteServer, reply, status};
use super::*;
use crate::run_stub::{Sandbox, wait_until};
use container_exec::{ExecRequest, open_exec};
use kubectl_run::TEMP_PREFIX;
use pty::{PtyHub, PtyPolicy};
use resources::ResourceRef;
use serde_json::json;
use std::path::Path;

const POD_PATH: &str = "/api/v1/namespaces/team-a/pods/web";
const WINDOW: &str = "main";

fn policy() -> PtyPolicy {
    PtyPolicy {
        drain_grace: Duration::from_millis(250),
        ..PtyPolicy::default()
    }
}

fn target(id: &str) -> ResourceRef {
    ResourceRef {
        connection_id: id.into(),
        group: String::new(),
        version: "v1".into(),
        resource: "pods".into(),
        namespace: Some("team-a".into()),
        name: "web".into(),
        uid: "uid-1".into(),
    }
}

fn pod() -> Value {
    json!({"apiVersion": "v1", "kind": "Pod",
        "metadata": {"name": "web", "namespace": "team-a", "uid": "uid-1"},
        "spec": {"containers": [{"name": "app"}]},
        "status": {"phase": "Running", "containerStatuses": [{"name": "app", "state": {"running": {}}}]}})
}

fn serve(object: Value) -> WriteServer {
    WriteServer::start(move |request| {
        if request.method() == "GET" && request.target().starts_with(POD_PATH) {
            reply(200, &object)
        } else {
            reply(404, status(404, "NotFound", "unexpected", json!([])))
        }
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
    // One directory per test: tests run side by side and each counts only its own files.
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let root = crate::run_stub::temp_base().join(format!(
        "dimkube exec ação {}-{}",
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

    fn open(
        &self,
        reference: &ResourceRef,
        container: &str,
        shell: &str,
        binary: Option<&str>,
    ) -> Result<String, String> {
        self.open_under(reference, container, shell, binary, policy())
    }

    fn open_under(
        &self,
        reference: &ResourceRef,
        container: &str,
        shell: &str,
        binary: Option<&str>,
        policy: PtyPolicy,
    ) -> Result<String, String> {
        tauri::async_runtime::block_on(open_exec(
            &self.cache,
            &self.hub,
            WINDOW,
            &ExecRequest {
                reference,
                container,
                shell,
                command: None,
                binary_path: binary,
                rows: 24,
                cols: 80,
                temp_root: Some(self.root.clone()),
            },
            policy,
        ))
    }

    fn open_command(
        &self,
        reference: &ResourceRef,
        container: &str,
        shell: &str,
        command: Option<&[String]>,
        binary: Option<&str>,
    ) -> Result<String, String> {
        tauri::async_runtime::block_on(open_exec(
            &self.cache,
            &self.hub,
            WINDOW,
            &ExecRequest {
                reference,
                container,
                shell,
                command,
                binary_path: binary,
                rows: 24,
                cols: 80,
                temp_root: Some(self.root.clone()),
            },
            policy(),
        ))
    }

    fn gone(&self) -> bool {
        wait_until(Duration::from_secs(10), || {
            (self.leftovers() == 0).then_some(())
        })
        .is_some()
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

/// A terminal that answers the cursor-position request ConPTY makes before the program may run:
/// the app's emulator does it, here the test does. Returns what the program wrote, once it did.
fn args_of(world: &World, id: &str, kubectl: &Sandbox) -> Vec<String> {
    let mut after = 0;
    let found = wait_until(Duration::from_secs(20), || {
        // Not `args.txt` alone: the stub writes its files one after the other, and the callers read
        // the others (`env.txt`, `cwd.txt`, `kubeconfig.copy`) right after this returns.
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
    lines(&found.expect("kubectl never started"))
}

fn lines(text: &str) -> Vec<String> {
    text.lines().map(str::to_string).collect()
}

#[test]
fn kubectl_gets_the_target_the_backend_decided_and_nothing_else() {
    let server = serve(pod());
    let world = world(&server);
    let kubectl = Sandbox::new("echo");
    let id = world
        .open(
            &target(&world.connection),
            "app",
            "auto",
            Some(&kubectl.path()),
        )
        .unwrap();
    // The stand-in wrote what it received as soon as it started.
    let args = args_of(&world, &id, &kubectl);
    let config = args[0]
        .strip_prefix("--kubeconfig=")
        .expect("the private kubeconfig comes first");
    assert!(Path::new(config).starts_with(&world.root), "{config}");
    assert_eq!(args[1], "--context=selected");
    assert_eq!(args[2], "--namespace=team-a");
    assert_eq!(
        &args[3..9],
        ["exec", "-i", "-t", "--container=app", "web", "--"]
    );
    assert_eq!(args[9], "/bin/sh");
    assert_eq!(args[10], "-c");
    assert!(args[11].contains("command -v bash"));
    assert_eq!(args.len(), 12);
    // The environment: the user's kubectl variables are gone and the kuberc is off.
    let env = kubectl.read("env.txt").unwrap();
    assert_eq!(env.trim(), "KUBECTL_KUBERC=false", "{env}");
    // It runs in the private directory, whose only file is the kubeconfig of the selected context.
    let cwd = kubectl.read("cwd.txt").unwrap();
    assert_eq!(Path::new(cwd.trim()), Path::new(config).parent().unwrap());
    let copy: Value = serde_json::from_str(&kubectl.read("kubeconfig.copy").unwrap()).unwrap();
    assert_eq!(copy["contexts"].as_array().unwrap().len(), 1);
    assert_eq!(copy["clusters"].as_array().unwrap().len(), 1);
    assert_eq!(copy["current-context"], "selected");
    // One read of the Pod, and nothing else reached the cluster.
    let calls = server.calls();
    assert_eq!(calls.len(), 1, "{calls:?}");
    assert!(calls[0].1.starts_with(POD_PATH));
    world.hub.close(WINDOW, &id);
    assert!(world.gone(), "the kubeconfig outlived the session");
}

#[test]
fn each_shell_is_a_fixed_program() {
    let server = serve(pod());
    let world = world(&server);
    for (shell, expected) in [
        ("sh", vec!["/bin/sh"]),
        ("bash", vec!["/bin/bash"]),
        ("ash", vec!["/bin/ash"]),
    ] {
        let kubectl = Sandbox::new("echo");
        let id = world
            .open(
                &target(&world.connection),
                "app",
                shell,
                Some(&kubectl.path()),
            )
            .unwrap();
        let args = args_of(&world, &id, &kubectl);
        assert_eq!(&args[9..], expected, "{shell}");
        world.hub.close(WINDOW, &id);
    }
    assert!(world.gone());
}

#[test]
fn a_pod_that_is_not_the_opened_one_or_cannot_be_entered_starts_nothing_and_leaves_no_file() {
    let kubectl = Sandbox::new("echo");
    let path = kubectl.path();
    let cases: Vec<(Value, &str, &str)> = vec![
        // Recreated under the same name: another UID, name or namespace.
        (
            {
                let mut p = pod();
                p["metadata"]["uid"] = json!("uid-2");
                p
            },
            "app",
            "recriado",
        ),
        (
            {
                let mut p = pod();
                p["metadata"]["name"] = json!("other");
                p
            },
            "app",
            "recriado",
        ),
        (
            {
                let mut p = pod();
                p["metadata"]["namespace"] = json!("elsewhere");
                p
            },
            "app",
            "recriado",
        ),
        (
            {
                let mut p = pod();
                p["status"]["phase"] = json!("Pending");
                p
            },
            "app",
            "fase Pending",
        ),
        (
            {
                let mut p = pod();
                p["metadata"]["deletionTimestamp"] = json!("2026-10-27T10:00:00Z");
                p
            },
            "app",
            "sendo excluído",
        ),
        (pod(), "ghost", "não existe"),
        (
            {
                let mut p = pod();
                p["status"]["containerStatuses"][0]["state"] =
                    json!({"waiting": {"reason": "Error"}});
                p
            },
            "app",
            "aguardando: Error",
        ),
    ];
    for (object, container, expected) in cases {
        let server = serve(object);
        let world = world(&server);
        let error = world
            .open(&target(&world.connection), container, "auto", Some(&path))
            .unwrap_err();
        assert!(
            error.contains(expected),
            "{container}: {error} lacks {expected}"
        );
        assert_eq!(world.leftovers(), 0);
        assert_eq!(world.hub.len(), 0);
    }
    // kubectl never ran.
    assert!(kubectl.read("args.txt").is_none());
}

#[test]
fn the_cluster_refusing_or_not_having_the_pod_is_said_without_leaking_its_text() {
    let kubectl = Sandbox::new("echo");
    for code in [403, 404, 500] {
        let server = WriteServer::start(move |_| {
            reply(
                code,
                status(
                    code,
                    "X",
                    "synthetic-secret https://private.invalid",
                    json!([]),
                ),
            )
        });
        let world = world(&server);
        let error = world
            .open(
                &target(&world.connection),
                "app",
                "auto",
                Some(&kubectl.path()),
            )
            .unwrap_err();
        assert!(
            !error.contains("synthetic-secret") && !error.contains("private.invalid"),
            "{error}"
        );
        assert_eq!(world.leftovers(), 0, "{code}");
    }
    assert!(kubectl.read("args.txt").is_none());
}

#[test]
fn what_is_not_a_valid_request_never_reaches_the_cluster_or_kubectl() {
    let server = serve(pod());
    let world = world(&server);
    let kubectl = Sandbox::new("echo");
    let path = kubectl.path();
    let pod_ref = target(&world.connection);
    let non_pods = [
        ResourceRef {
            group: "apps".into(),
            resource: "deployments".into(),
            ..pod_ref.clone()
        },
        ResourceRef {
            resource: "services".into(),
            ..pod_ref.clone()
        },
        ResourceRef {
            namespace: None,
            ..pod_ref.clone()
        },
    ];
    for reference in &non_pods {
        assert!(world.open(reference, "app", "auto", Some(&path)).is_err());
    }
    for container in [
        "",
        "App",
        "a b",
        "-x",
        "app;id",
        &"a".repeat(64),
        "../app",
        "app\n",
    ] {
        let error = world
            .open(&pod_ref, container, "auto", Some(&path))
            .unwrap_err();
        assert!(
            error.contains("container inválido"),
            "{container:?}: {error}"
        );
    }
    for shell in ["", "zsh", "/bin/sh", "sh -c id", "AUTO"] {
        assert!(
            world
                .open(&pod_ref, "app", shell, Some(&path))
                .unwrap_err()
                .contains("Shell desconhecido"),
            "{shell}"
        );
    }
    let mut bad = pod_ref.clone();
    bad.uid = String::new();
    assert!(world.open(&bad, "app", "auto", Some(&path)).is_err());
    assert!(
        world
            .open(&target("no-such-connection"), "app", "auto", Some(&path))
            .is_err()
    );
    assert!(server.calls().is_empty(), "{:?}", server.calls());
    assert!(kubectl.read("args.txt").is_none());
    assert_eq!(world.leftovers(), 0);
}

#[test]
fn a_missing_kubectl_or_a_full_hub_cleans_up_what_was_prepared() {
    let server = serve(pod());
    let world = world(&server);
    // No kubectl at the path given: refused before the kubeconfig is written.
    let error = world
        .open(
            &target(&world.connection),
            "app",
            "auto",
            Some("C:\\no such dir\\kubectl.exe"),
        )
        .unwrap_err();
    assert!(!error.is_empty());
    assert_eq!(world.leftovers(), 0);
    // A hub that is full refuses the terminal and the private kubeconfig goes with the refusal.
    let kubectl = Sandbox::new("hang");
    let full = PtyHub::with_limit(1);
    let open = |hub: &PtyHub| {
        tauri::async_runtime::block_on(open_exec(
            &world.cache,
            hub,
            WINDOW,
            &ExecRequest {
                reference: &target(&world.connection),
                container: "app",
                shell: "sh",
                command: None,
                binary_path: Some(&kubectl.path()),
                rows: 24,
                cols: 80,
                temp_root: Some(world.root.clone()),
            },
            policy(),
        ))
    };
    let first = open(&full).unwrap();
    assert_eq!(world.leftovers(), 1);
    let error = open(&full).unwrap_err();
    assert!(error.contains("Limite"), "{error}");
    assert_eq!(
        world.leftovers(),
        1,
        "the refused terminal left its kubeconfig"
    );
    full.close(WINDOW, &first);
    assert!(world.gone());
}

#[test]
fn closing_the_session_or_the_window_removes_the_private_kubeconfig() {
    let server = serve(pod());
    let world = world(&server);
    let kubectl = Sandbox::new("hang");
    let first = world
        .open(
            &target(&world.connection),
            "app",
            "sh",
            Some(&kubectl.path()),
        )
        .unwrap();
    let second = world
        .open(
            &target(&world.connection),
            "app",
            "sh",
            Some(&kubectl.path()),
        )
        .unwrap();
    assert_eq!(world.leftovers(), 2);
    world.hub.close(WINDOW, &first);
    assert!(
        wait_until(Duration::from_secs(10), || (world.leftovers() == 1)
            .then_some(()))
        .is_some()
    );
    // Another window cannot close it.
    world.hub.close("other", &second);
    assert_eq!(world.leftovers(), 1);
    world.hub.close_window(WINDOW);
    assert!(world.gone());
    assert_eq!(world.hub.len(), 0);
}

#[test]
fn a_connection_that_was_replaced_ends_its_container_terminals_but_not_the_others() {
    let server = serve(pod());
    let world = world(&server);
    let kubectl = Sandbox::new("hang");
    let revision = world
        .cache
        .connections
        .snapshot(&world.connection)
        .unwrap()
        .cache_key;
    let container = world
        .open(
            &target(&world.connection),
            "app",
            "sh",
            Some(&kubectl.path()),
        )
        .unwrap();
    // A local shell has no connection and is never ended by one.
    let local = world
        .hub
        .open(
            WINDOW,
            &pty::PtyRequest {
                program: Sandbox::new("hang").exe.clone(),
                args: vec![],
                cwd: None,
                env: vec![],
                env_remove: vec![],
                rows: 24,
                cols: 80,
            },
            policy(),
        )
        .unwrap();
    assert_eq!(world.hub.len(), 2);
    // The same revision: nothing happens.
    world
        .hub
        .revalidate(|id| (id == world.connection).then(|| revision.clone()));
    assert_eq!(world.hub.len(), 2);
    // Another revision, or the connection gone: the container terminal ends, its file goes, the local
    // shell stays.
    world
        .hub
        .revalidate(|_| Some("another-revision".to_string()));
    assert_eq!(world.hub.len(), 1);
    assert!(world.gone());
    assert!(world.hub.write(WINDOW, &container, "x").is_err());
    assert!(world.hub.write(WINDOW, &local, "x").is_ok());
    let again = world
        .open(
            &target(&world.connection),
            "app",
            "sh",
            Some(&kubectl.path()),
        )
        .unwrap();
    world.hub.revalidate(|_| None);
    assert!(world.hub.write(WINDOW, &again, "x").is_err());
    assert_eq!(world.hub.len(), 1);
}

#[test]
fn a_container_terminal_of_a_screen_that_went_away_is_ended_with_its_kubeconfig() {
    let server = serve(pod());
    let world = world(&server);
    let kubectl = Sandbox::new("hang");
    let id = world
        .open_under(
            &target(&world.connection),
            "app",
            "sh",
            Some(&kubectl.path()),
            PtyPolicy {
                lease: Duration::from_millis(800),
                ..policy()
            },
        )
        .unwrap();
    let pid = world.hub.pid_of(WINDOW, &id).unwrap();
    assert_eq!(world.leftovers(), 1);
    assert!(crate::run_stub::alive(pid));
    // The webview reloads and never reads this terminal again: kubectl goes and so does the file
    // with the credentials, without anyone closing it or opening another terminal.
    assert!(world.gone(), "the private kubeconfig was removed");
    assert!(
        crate::run_stub::dead_soon(pid),
        "kubectl is not left running"
    );
    let last =
        tauri::async_runtime::block_on(world.hub.poll(WINDOW, &id, 0, Duration::ZERO)).unwrap();
    assert!(last.closed);
    assert_eq!(last.state, pty::PtyState::Stopped);
}

#[test]
fn a_container_terminal_answers_only_to_the_window_that_opened_it() {
    let server = serve(pod());
    let world = world(&server);
    let kubectl = Sandbox::new("hang");
    let id = world
        .open(
            &target(&world.connection),
            "app",
            "sh",
            Some(&kubectl.path()),
        )
        .unwrap();
    let pid = world.hub.pid_of(WINDOW, &id).unwrap();
    for window in ["other", "", "MAIN"] {
        assert!(world.hub.write(window, &id, "echo stolen").is_err());
        assert!(world.hub.resize(window, &id, 10, 10).is_err());
        assert!(
            tauri::async_runtime::block_on(world.hub.poll(window, &id, 0, Duration::ZERO)).is_err()
        );
        assert!(world.hub.pid_of(window, &id).is_none());
        world.hub.close(window, &id);
        world.hub.close_window(window);
    }
    assert_eq!(world.hub.len(), 1);
    assert_eq!(world.leftovers(), 1, "the kubeconfig is still there");
    assert!(crate::run_stub::alive(pid));
    // Its owner is the only one that can use and close it.
    assert!(world.hub.resize(WINDOW, &id, 30, 100).is_ok());
    world.hub.close(WINDOW, &id);
    assert!(world.gone());
    assert!(crate::run_stub::dead_soon(pid));
}

#[test]
fn the_app_exit_ends_every_container_terminal_and_removes_every_kubeconfig() {
    let server = serve(pod());
    let world = world(&server);
    let kubectl = Sandbox::new("hang");
    let ids: Vec<String> = (0..3)
        .map(|_| {
            world
                .open(
                    &target(&world.connection),
                    "app",
                    "sh",
                    Some(&kubectl.path()),
                )
                .unwrap()
        })
        .collect();
    let pids: Vec<u32> = ids
        .iter()
        .map(|id| world.hub.pid_of(WINDOW, id).unwrap())
        .collect();
    assert_eq!(world.leftovers(), 3);
    world.hub.close_all();
    assert_eq!(world.hub.len(), 0);
    assert!(world.gone());
    assert!(pids.iter().all(|pid| crate::run_stub::dead_soon(*pid)));
}

fn words(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| item.to_string()).collect()
}

fn pod_with_init(phase: &str, app: Value, setup: Value) -> Value {
    json!({"apiVersion": "v1", "kind": "Pod",
        "metadata": {"name": "web", "namespace": "team-a", "uid": "uid-1"},
        "spec": {"containers": [{"name": "app"}], "initContainers": [{"name": "setup"}]},
        "status": {"phase": phase,
            "containerStatuses": [{"name": "app", "state": app}],
            "initContainerStatuses": [{"name": "setup", "state": setup}]}})
}

#[test]
fn a_direct_command_reaches_kubectl_as_separate_arguments_after_the_double_dash() {
    let server = serve(pod());
    let world = world(&server);
    // Everything a shell would take as syntax, and text that kubectl itself would take as a flag.
    let command = words(&[
        "/usr/bin/env",
        "--help",
        "a b",
        "x;y",
        "$(id)",
        "`id`",
        "a && b",
        "%PATH%",
        "\"quoted\"",
        "trailing\\",
        "ação",
        "",
        "*",
    ]);
    let kubectl = Sandbox::new("echo");
    let id = world
        .open_command(
            &target(&world.connection),
            "app",
            "direct",
            Some(&command),
            Some(&kubectl.path()),
        )
        .unwrap();
    let args = args_of(&world, &id, &kubectl);
    assert!(args[0].starts_with("--kubeconfig="));
    assert_eq!(args[1], "--context=selected");
    assert_eq!(args[2], "--namespace=team-a");
    assert_eq!(
        &args[3..9],
        ["exec", "-i", "-t", "--container=app", "web", "--"]
    );
    // One argument per word, in order, and nothing added: no shell and no joining.
    assert_eq!(&args[9..], command.as_slice(), "{args:?}");
    // The environment is the same as for a shell.
    assert_eq!(
        kubectl.read("env.txt").unwrap().trim(),
        "KUBECTL_KUBERC=false"
    );
    // The cluster saw one read of the Pod, and nothing of the command.
    let calls = server.calls();
    assert_eq!(calls.len(), 1, "{calls:?}");
    assert!(calls[0].1.starts_with(POD_PATH));
    world.hub.close(WINDOW, &id);
    assert!(world.gone());
}

#[test]
fn a_direct_command_that_is_not_valid_never_reaches_the_cluster_or_kubectl() {
    let server = serve(pod());
    let world = world(&server);
    let kubectl = Sandbox::new("echo");
    let path = kubectl.path();
    let pod_ref = target(&world.connection);
    let only_with_direct = "só vale com a opção de comando direto";
    let cases: Vec<(&str, Option<Vec<String>>, &str)> = vec![
        ("direct", None, "Informe o programa"),
        ("direct", Some(vec![]), "Informe o programa"),
        ("direct", Some(words(&["ls -la"])), "O programa deve ser"),
        (
            "direct",
            Some(words(&["ls", "secret-a\nb"])),
            "caracteres de controle",
        ),
        // A command only goes with the direct option; a shell never takes one.
        ("sh", Some(words(&["ls"])), only_with_direct),
        ("auto", Some(words(&["ls"])), only_with_direct),
        ("", Some(words(&["ls"])), only_with_direct),
        ("DIRECT", Some(words(&["ls"])), only_with_direct),
    ];
    for (shell, command, expected) in cases {
        let error = world
            .open_command(&pod_ref, "app", shell, command.as_deref(), Some(&path))
            .unwrap_err();
        assert!(
            error.contains(expected),
            "{shell}: {error} lacks {expected}"
        );
        // The refusal never echoes the command.
        assert!(!error.contains("secret-a"), "{error}");
    }
    assert!(server.calls().is_empty(), "{:?}", server.calls());
    assert!(kubectl.read("args.txt").is_none());
    assert_eq!(world.leftovers(), 0);
}

#[test]
fn an_init_container_that_runs_is_entered_and_one_that_finished_starts_nothing() {
    let running = pod_with_init(
        "Pending",
        json!({"waiting": {"reason": "PodInitializing"}}),
        json!({"running": {}}),
    );
    let server = serve(running);
    let world = world(&server);
    let kubectl = Sandbox::new("echo");
    let id = world
        .open(
            &target(&world.connection),
            "setup",
            "sh",
            Some(&kubectl.path()),
        )
        .unwrap();
    let args = args_of(&world, &id, &kubectl);
    assert_eq!(
        &args[3..],
        [
            "exec",
            "-i",
            "-t",
            "--container=setup",
            "web",
            "--",
            "/bin/sh"
        ]
    );
    world.hub.close(WINDOW, &id);
    assert!(world.gone());
    // The main container of the same Pod has not started: refused, with no file left.
    let other = Sandbox::new("echo");
    let error = world
        .open(&target(&world.connection), "app", "sh", Some(&other.path()))
        .unwrap_err();
    assert!(error.contains("fase Pending"), "{error}");
    assert!(other.read("args.txt").is_none());
    assert_eq!(world.leftovers(), 0);

    // An init container that already finished: nothing to enter.
    let done = pod_with_init(
        "Running",
        json!({"running": {}}),
        json!({"terminated": {"reason": "Completed"}}),
    );
    let server = serve(done);
    let world = self::world(&server);
    let never = Sandbox::new("echo");
    let error = world
        .open(
            &target(&world.connection),
            "setup",
            "sh",
            Some(&never.path()),
        )
        .unwrap_err();
    assert!(error.contains("terminado: Completed"), "{error}");
    assert!(never.read("args.txt").is_none());
    assert_eq!(world.leftovers(), 0);
}
