//! The guard of a protected or read-only context against a real loopback transport: what the
//! cluster receives (nothing, when it refuses), and that the same call goes through once the context
//! is unlocked. The server answers every request, so a request that arrives is a request
//! the guard let out.
use super::resource_apply_transport::{WriteServer, reply, status};
use super::resource_delete_transport::{object, path, reference, success};
use super::*;
use container_exec::{ExecRequest, open_exec};
use delete_batch::DeleteHub;
use port_forward::{Loopback, OpenRequest, PortForwardHub, open_forward};
use protection::{Identity, Mode};
use pty::{PtyHub, PtyPolicy};
use resource_apply::{ApplyOutcome, Writes, guarded};
use resources::ResourceRef;
use serde_json::json;
use std::sync::atomic::AtomicBool;
use std::time::Instant;
use terminal::Lookup;
use terminal_targets::{ScopedRequest, WorkloadRequest, open_scoped, open_workload};

struct World {
    server: WriteServer,
    cache: ClientCache,
    id: String,
}

fn world() -> World {
    let kind = Kind::Pods;
    let live = object(kind);
    let object_path = path(kind);
    let server = WriteServer::start(move |request| match (request.method(), request.target()) {
        ("GET", target) if target.starts_with(&object_path) => reply(200, &live),
        ("DELETE", target) if target.starts_with(&object_path) => success(),
        _ => reply(404, status(404, "NotFound", "unexpected", json!([]))),
    });
    let cache = ClientCache::default();
    let id = register(&cache, "protection", config(&server.url()));
    World { server, cache, id }
}

impl World {
    fn identity(&self) -> Identity {
        self.cache.connections.identity(&self.id).unwrap()
    }

    fn mark(&self, mode: Option<Mode>) {
        self.cache.connections.protection().replace_modes(
            mode.map(|mode| (self.identity(), mode))
                .into_iter()
                .collect(),
        );
    }

    fn pod(&self) -> ResourceRef {
        ResourceRef {
            connection_id: self.id.clone(),
            ..reference(Kind::Pods)
        }
    }

    fn deployment(&self) -> ResourceRef {
        ResourceRef {
            connection_id: self.id.clone(),
            ..reference(Kind::Deployments)
        }
    }

    fn delete(&self) -> Result<ApplyOutcome, String> {
        tauri::async_runtime::block_on(resource_delete::delete_one(
            &self.cache,
            &Writes::default(),
            self.pod(),
            "web",
        ))
    }

    fn unlock(&self) {
        protection::unlock_connection(&self.cache.connections, &self.id, 5, Instant::now())
            .unwrap();
    }

    fn untouched(&self) {
        assert!(
            self.server.calls().is_empty(),
            "a refused change reached the cluster: {:?}",
            self.server.calls()
        );
    }
}

const READ_ONLY: &str = "somente leitura";
const PROTECTED: &str = "protegido";

#[test]
fn a_context_without_a_mark_writes_as_before() {
    let world = world();
    let outcome = world.delete().unwrap();
    assert_eq!(outcome.state(), "deleted");
    assert!(
        world
            .server
            .calls()
            .iter()
            .any(|(method, _)| method == "DELETE")
    );
}

#[test]
fn a_read_only_context_refuses_a_delete_before_anything_is_sent() {
    let world = world();
    world.mark(Some(Mode::ReadOnly));
    let error = world.delete().unwrap_err();
    assert!(
        error.contains(READ_ONLY) && error.contains("Nada foi enviado"),
        "{error}"
    );
    world.untouched();
}

#[test]
fn a_protected_context_refuses_until_unlocked_and_again_after_locking() {
    let world = world();
    world.mark(Some(Mode::Protected));
    let error = world.delete().unwrap_err();
    assert!(
        error.contains(PROTECTED) && error.contains("Desbloqueie"),
        "{error}"
    );
    world.untouched();

    world.unlock();
    assert_eq!(world.delete().unwrap().state(), "deleted");
    let sent = world.server.calls().len();
    assert!(sent > 0);

    protection::lock_connection(&world.cache.connections, &world.id, Instant::now()).unwrap();
    assert!(world.delete().unwrap_err().contains(PROTECTED));
    assert_eq!(
        world.server.calls().len(),
        sent,
        "a locked context sent a request"
    );
}

#[test]
fn an_unlock_does_not_open_a_read_only_context() {
    let world = world();
    world.mark(Some(Mode::ReadOnly));
    assert!(
        protection::unlock_connection(&world.cache.connections, &world.id, 60, Instant::now())
            .is_err()
    );
    assert!(world.delete().unwrap_err().contains(READ_ONLY));
    world.untouched();
}

#[test]
fn taking_the_mark_off_writes_again() {
    let world = world();
    world.mark(Some(Mode::ReadOnly));
    assert!(world.delete().is_err());
    world.mark(None);
    assert_eq!(world.delete().unwrap().state(), "deleted");
}

#[test]
fn a_server_side_dry_run_is_a_write_and_is_refused_too() {
    for mode in [Mode::ReadOnly, Mode::Protected] {
        let world = world();
        world.mark(Some(mode));
        let ran = AtomicBool::new(false);
        let reference = world.pod();
        let error = tauri::async_runtime::block_on(guarded(
            &world.cache,
            &Writes::default(),
            &reference,
            true,
            |_client, _sent| {
                ran.store(true, Ordering::SeqCst);
                async { Ok(ApplyOutcome::new("applied", "")) }
            },
        ))
        .unwrap_err();
        assert!(error.contains("Nada foi enviado"), "{mode:?}: {error}");
        assert!(!ran.load(Ordering::SeqCst), "{mode:?}: the operation ran");
        world.untouched();
    }
}

#[test]
fn a_refused_change_leaves_nothing_marked_as_busy() {
    // The guard runs before the one-write-at-a-time check: after unlocking, the same resource writes.
    let world = world();
    world.mark(Some(Mode::Protected));
    let writes = Writes::default();
    let reference = world.pod();
    let call = || {
        tauri::async_runtime::block_on(guarded(
            &world.cache,
            &writes,
            &reference,
            false,
            |_client, _sent| async { Ok(ApplyOutcome::new("applied", "ok")) },
        ))
    };
    assert!(call().is_err());
    world.unlock();
    assert_eq!(call().unwrap().state(), "applied");
}

#[test]
fn a_batch_of_a_protected_context_is_refused_as_a_whole() {
    let world = world();
    world.mark(Some(Mode::Protected));
    let hub = DeleteHub::default();
    let items = vec![world.pod()];
    let names = vec!["web".to_string()];
    let Err(error) = hub.start(
        &world.cache,
        &Writes::default(),
        "main",
        items.clone(),
        &names,
    ) else {
        panic!("the batch should be refused");
    };
    assert!(error.contains(PROTECTED), "{error}");
    world.untouched();

    world.unlock();
    assert!(
        hub.start(&world.cache, &Writes::default(), "main", items, &names)
            .is_ok()
    );
}

#[test]
fn a_shell_in_a_container_is_refused_in_both_modes() {
    for (mode, word) in [(Mode::ReadOnly, READ_ONLY), (Mode::Protected, PROTECTED)] {
        let world = world();
        world.mark(Some(mode));
        let reference = world.pod();
        let error = tauri::async_runtime::block_on(open_exec(
            &world.cache,
            &PtyHub::default(),
            "main",
            &ExecRequest {
                reference: &reference,
                container: "app",
                shell: "sh",
                command: None,
                binary_path: None,
                rows: 24,
                cols: 80,
                temp_root: None,
            },
            PtyPolicy::default(),
        ))
        .unwrap_err();
        assert!(error.contains(word), "{mode:?}: {error}");
        world.untouched();
    }
}

#[test]
fn a_shell_for_a_workload_is_refused_in_both_modes() {
    for (mode, word) in [(Mode::ReadOnly, READ_ONLY), (Mode::Protected, PROTECTED)] {
        let world = world();
        world.mark(Some(mode));
        let reference = world.deployment();
        let error = tauri::async_runtime::block_on(open_workload(
            &world.cache,
            &PtyHub::default(),
            "main",
            &WorkloadRequest {
                reference: &reference,
                container: None,
                binary_path: None,
                rows: 24,
                cols: 80,
                temp_root: None,
            },
            PtyPolicy::default(),
        ))
        .unwrap_err();
        assert!(error.contains(word), "{mode:?}: {error}");
        world.untouched();
    }
}

#[test]
fn a_local_shell_bound_to_a_context_is_refused_and_leaves_no_kubeconfig_behind() {
    let root = std::env::temp_dir().join(format!("dimkube-protection-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    for (mode, word) in [(Mode::ReadOnly, READ_ONLY), (Mode::Protected, PROTECTED)] {
        let world = world();
        world.mark(Some(mode));
        let error = open_scoped(
            &world.cache,
            &PtyHub::default(),
            "main",
            &Lookup::system(),
            &ScopedRequest {
                connection_id: &world.id,
                namespace: Some("team-a"),
                shell: "auto",
                rows: 24,
                cols: 80,
                temp_root: Some(root.clone()),
            },
            PtyPolicy::default(),
        )
        .unwrap_err();
        assert!(error.contains(word), "{mode:?}: {error}");
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0, "{mode:?}");
        world.untouched();
    }
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_port_forward_is_refused_in_both_modes_before_any_port_is_reserved() {
    for (mode, word) in [(Mode::ReadOnly, READ_ONLY), (Mode::Protected, PROTECTED)] {
        let world = world();
        world.mark(Some(mode));
        let hub = PortForwardHub::default();
        let request = OpenRequest {
            reference: world.pod(),
            remote_port: 8080,
            local_port: 0,
            address: Loopback::V4,
            follow: false,
        };
        let error =
            tauri::async_runtime::block_on(open_forward(&world.cache, &hub, "main", &request))
                .unwrap_err();
        assert!(error.contains(word), "{mode:?}: {error}");
        assert!(hub.list("main").is_empty());
        world.untouched();
    }
}

#[test]
fn what_only_reads_is_never_refused() {
    // Reading an object is not a change: a read-only context still answers it.
    let world = world();
    world.mark(Some(Mode::ReadOnly));
    let detail = tauri::async_runtime::block_on(resource_detail::load(&world.cache, world.pod()));
    assert!(detail.is_ok(), "{:?}", detail.err());
    assert!(
        world
            .server
            .calls()
            .iter()
            .all(|(method, _)| method == "GET")
    );
}

/// Every module that sends a change to a cluster, opens a shell bound to one, or opens a tunnel
/// calls the guard: this fails if one of those calls is taken out. (The behaviour of each is above;
/// this is the list of files that must keep the call.)
#[test]
fn every_path_that_changes_a_cluster_keeps_its_guard() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap();
    for file in [
        "resource_apply.rs",
        "delete_batch.rs",
        "container_exec.rs",
        "terminal_targets.rs",
        "port_forward.rs",
    ] {
        assert!(read(file).contains("ensure_writable"), "{file}");
    }
    // Everything that writes goes through `guarded` (which holds the guard).
    for file in [
        "workload_ops.rs",
        "deployment_rollback.rs",
        "cronjob_job.rs",
        "resource_create.rs",
        "resource_patch.rs",
        "resource_delete.rs",
    ] {
        assert!(read(file).contains("guarded("), "{file}");
    }
    let apply = read("resource_apply.rs");
    let body = apply
        .split("pub(crate) async fn guarded")
        .nth(1)
        .and_then(|rest| rest.split("pub(crate) async fn run").next())
        .unwrap();
    assert!(
        body.find("ensure_writable").unwrap() < body.find("with_write_connection").unwrap(),
        "the guard must run before the write connection is built"
    );
    // `with_write_connection` is the only way a write client is made, and only `guarded` uses it.
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_none_or(|ext| ext != "rs") {
            continue;
        }
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if matches!(name.as_str(), "resource_apply.rs" | "lib.rs") {
            continue;
        }
        assert!(
            !std::fs::read_to_string(&path)
                .unwrap()
                .contains("with_write_connection"),
            "{name} builds a write client outside `guarded`"
        );
    }
}
