//! The protection of a context, path by path: every path that changes a
//! cluster or opens a command channel, called through its real entry point, is refused in both modes
//! before a single request leaves; and the inventories below fail when a new command, a new write
//! call or a new process launch shows up without having been classified here.
//!
//! The shells and the port-forward have their own proofs in `protection_transport.rs` and
//! `port_forward_transport.rs`; each test name says what it proves.
use super::resource_apply_transport::{WriteServer, reply, status};
use super::*;
use delete_batch::DeleteHub;
use protection::{Identity, Mode};
use resource_apply::{ApplyRequest, Writes};
use resource_patch::PatchStrategy;
use resources::ResourceRef;
use serde_json::json;
use std::collections::BTreeSet;
use std::time::Instant;

const READ_ONLY: &str = "somente leitura";
const PROTECTED: &str = "protegido";

struct Rig {
    server: WriteServer,
    cache: ClientCache,
    id: String,
}

/// A cluster that answers 404 to everything: what matters is whether anything arrives.
fn rig() -> Rig {
    let server =
        WriteServer::start(|_request| reply(404, status(404, "NotFound", "synthetic", json!([]))));
    let cache = ClientCache::default();
    let id = register(&cache, "paths", config(&server.url()));
    Rig { server, cache, id }
}

impl Rig {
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

    fn unlock(&self) {
        protection::unlock_connection(&self.cache.connections, &self.id, 5, Instant::now())
            .unwrap();
    }

    fn target(&self, kind: Kind) -> ResourceRef {
        let gvk = kind.gvk();
        ResourceRef {
            connection_id: self.id.clone(),
            group: gvk.group,
            version: gvk.version,
            resource: kind.plural().into(),
            namespace: Some("team-a".into()),
            name: "web".into(),
            uid: "uid-1".into(),
        }
    }
}

fn live(kind: Kind, replicas: u32) -> Value {
    let gvk = kind.gvk();
    json!({
        "apiVersion": format!("{}/{}", gvk.group, gvk.version),
        "kind": gvk.kind,
        "metadata": {"name": "web", "namespace": "team-a", "uid": "uid-1", "resourceVersion": "100"},
        "spec": {"replicas": replicas},
    })
}

fn yaml(value: &Value) -> String {
    serde_saphyr::to_string(value).unwrap()
}

fn new_deployment() -> Value {
    json!({"apiVersion": "apps/v1", "kind": "Deployment", "metadata": {"name": "fresh"},
        "spec": {"replicas": 1, "selector": {"matchLabels": {"app": "fresh"}},
            "template": {"metadata": {"labels": {"app": "fresh"}},
                "spec": {"containers": [{"name": "app", "image": "app:1"}]}}}})
}

type Call = fn(&Rig) -> Result<(), String>;

fn done<T>(result: Result<T, String>) -> Result<(), String> {
    result.map(|_| ())
}

/// Every path that sends a write verb to a cluster, by its real entry point.
const WRITE_PATHS: &[(&str, Call)] = &[
    ("apply", |rig| done(apply(rig, false, false))),
    ("apply with force", |rig| done(apply(rig, false, true))),
    ("apply as a server-side dry run", |rig| {
        done(apply(rig, true, false))
    }),
    ("create", |rig| done(create(rig, false))),
    ("create as a server-side dry run", |rig| {
        done(create(rig, true))
    }),
    ("patch", |rig| done(patch(rig, false))),
    ("patch as a server-side dry run", |rig| {
        done(patch(rig, true))
    }),
    ("scale", |rig| {
        done(tauri::async_runtime::block_on(workload_ops::scale(
            &rig.cache,
            &Writes::default(),
            rig.target(Kind::Deployments),
            5,
            2,
            false,
        )))
    }),
    ("restart", |rig| {
        done(tauri::async_runtime::block_on(workload_ops::restart(
            &rig.cache,
            &Writes::default(),
            rig.target(Kind::Deployments),
            1_700_000_000,
        )))
    }),
    ("rollback", |rig| {
        done(tauri::async_runtime::block_on(
            deployment_rollback::rollback(
                &rig.cache,
                &Writes::default(),
                rig.target(Kind::Deployments),
                1,
            ),
        ))
    }),
    ("Job from a CronJob", |rig| {
        done(tauri::async_runtime::block_on(cronjob_job::create(
            &rig.cache,
            &Writes::default(),
            rig.target(Kind::Cronjobs),
            7,
        )))
    }),
    ("delete", |rig| {
        done(tauri::async_runtime::block_on(resource_delete::delete_one(
            &rig.cache,
            &Writes::default(),
            rig.target(Kind::Pods),
            "web",
        )))
    }),
    ("delete of a batch", |rig| {
        let hub = DeleteHub::default();
        let items = vec![rig.target(Kind::Pods)];
        let names = vec!["web".to_string()];
        done(hub.start(&rig.cache, &Writes::default(), "main", items, &names))
    }),
];

fn apply(rig: &Rig, dry_run: bool, force: bool) -> Result<resource_apply::ApplyOutcome, String> {
    tauri::async_runtime::block_on(resource_apply::run(
        &rig.cache,
        &Writes::default(),
        ApplyRequest {
            reference: rig.target(Kind::Deployments),
            original: yaml(&live(Kind::Deployments, 2)),
            edited: yaml(&live(Kind::Deployments, 5)),
            dry_run,
            force,
        },
    ))
}

fn create(rig: &Rig, dry_run: bool) -> Result<resource_apply::ApplyOutcome, String> {
    tauri::async_runtime::block_on(resource_create::create(
        &rig.cache,
        &Writes::default(),
        &rig.id,
        Some("team-a".into()),
        &yaml(&new_deployment()),
        dry_run,
    ))
}

fn patch(rig: &Rig, dry_run: bool) -> Result<resource_apply::ApplyOutcome, String> {
    tauri::async_runtime::block_on(resource_patch::run(
        &rig.cache,
        &Writes::default(),
        rig.target(Kind::Deployments),
        &yaml(&live(Kind::Deployments, 2)),
        &yaml(&json!({"spec": {"replicas": 5}})),
        PatchStrategy::Merge,
        dry_run,
    ))
}

#[test]
fn every_write_path_is_refused_in_both_modes_before_anything_is_sent() {
    for (name, call) in WRITE_PATHS {
        for (mode, word) in [(Mode::ReadOnly, READ_ONLY), (Mode::Protected, PROTECTED)] {
            let rig = rig();
            rig.mark(Some(mode));
            let error = call(&rig).unwrap_err();
            assert!(
                error.contains(word) && error.contains("Nada foi enviado ao cluster"),
                "{name} in {mode:?}: {error}"
            );
            assert!(
                rig.server.calls().is_empty(),
                "{name} in {mode:?} reached the cluster: {:?}",
                rig.server.calls()
            );
        }
    }
}

#[test]
fn the_same_paths_do_reach_the_cluster_when_nothing_blocks_them() {
    // Without this, "nothing was sent" could just mean the call never had a chance to send.
    for (name, call) in WRITE_PATHS {
        let rig = rig();
        let outcome = call(&rig);
        if let Err(error) = &outcome {
            assert!(
                !error.contains(READ_ONLY) && !error.contains(PROTECTED),
                "{name}: {error}"
            );
        }
        assert!(
            reached(&rig),
            "{name} never reached the cluster, so its refusal above proves nothing"
        );
    }
}

#[test]
fn an_unlock_opens_a_protected_context_but_never_a_read_only_one() {
    for (name, call) in WRITE_PATHS {
        let rig = rig();
        rig.mark(Some(Mode::Protected));
        assert!(call(&rig).is_err(), "{name}");
        assert!(rig.server.calls().is_empty(), "{name}");
        rig.unlock();
        if let Err(error) = call(&rig) {
            assert!(!error.contains(PROTECTED), "{name}: {error}");
        }
        assert!(reached(&rig), "{name} stayed closed after the unlock");

        let rig = rig_read_only();
        let error = call(&rig).unwrap_err();
        assert!(error.contains(READ_ONLY), "{name}: {error}");
        assert!(rig.server.calls().is_empty(), "{name}");
    }
}

/// A batch deletes in the background: give it a moment to send.
fn reached(rig: &Rig) -> bool {
    crate::run_stub::wait_until(Duration::from_secs(10), || {
        (!rig.server.calls().is_empty()).then_some(())
    })
    .is_some()
}

fn rig_read_only() -> Rig {
    let rig = rig();
    rig.mark(Some(Mode::ReadOnly));
    // An unlock is refused for a read-only context, so the call below stays refused too.
    assert!(
        protection::unlock_connection(&rig.cache.connections, &rig.id, 5, Instant::now()).is_err()
    );
    rig
}

#[test]
fn a_mark_that_is_set_while_a_write_is_being_prepared_still_refuses_it() {
    // The check is made when the write starts, not when the screen was drawn: marking the context
    // after the (stale) screen allowed it is enough to stop the next call.
    let rig = rig();
    let _ = patch(&rig, false);
    let before = rig.server.calls().len();
    assert!(before > 0);
    rig.mark(Some(Mode::ReadOnly));
    let error = patch(&rig, false).unwrap_err();
    assert!(error.contains(READ_ONLY), "{error}");
    assert_eq!(rig.server.calls().len(), before);
}

// --- inventories -----------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Class {
    /// Only reads from a cluster (a `GET`, a list, a watch) or from this computer.
    Reads,
    /// Never contacts a cluster: preferences, files, local review, sessions already open.
    Local,
    /// Sends a write verb: must go through `guarded`.
    Writes,
    /// Opens a shell or a command channel bound to a context.
    Shell,
    /// Opens a tunnel to a Pod.
    Forward,
    /// Runs the kubectl console, which only accepts a closed list of read verbs.
    Console,
}

/// Every Tauri command, by what it can do. A command that is not here, or that is here but gone,
/// fails `every_command_is_classified`: adding one is a decision made in this list, in review.
const COMMANDS: &[(&str, Class)] = &[
    ("apply_edit", Class::Writes),
    ("apply_patch", Class::Writes),
    ("cancel_queries", Class::Local),
    ("create_job_from_cronjob", Class::Writes),
    ("create_resource", Class::Writes),
    ("delete_batch_cancel", Class::Local),
    ("delete_batch_poll", Class::Local),
    ("delete_batch_release", Class::Local),
    ("delete_batch_start", Class::Writes),
    ("delete_resource", Class::Writes),
    ("diagnose_connection", Class::Reads),
    ("diagnose_environment", Class::Local),
    ("export_logs", Class::Local),
    ("get_app_config", Class::Local),
    ("get_cluster_version", Class::Reads),
    ("get_metrics", Class::Reads),
    ("get_problems", Class::Reads),
    ("get_resource_detail", Class::Reads),
    ("get_resource_relations", Class::Reads),
    ("import_kubeconfig", Class::Local),
    ("kubectl_cancel", Class::Console),
    ("kubectl_favorite_delete", Class::Local),
    ("kubectl_favorite_save", Class::Local),
    ("kubectl_history_clear", Class::Local),
    ("kubectl_history_delete", Class::Local),
    ("kubectl_history_enable", Class::Local),
    ("kubectl_poll", Class::Console),
    ("kubectl_release", Class::Console),
    ("kubectl_run", Class::Console),
    ("kubectl_store", Class::Local),
    ("list_connections", Class::Local),
    ("list_custom_resources", Class::Reads),
    ("list_kube_contexts", Class::Local),
    ("list_resources", Class::Reads),
    ("locate_kubectl", Class::Local),
    ("logs_poll", Class::Reads),
    ("logs_sources", Class::Reads),
    ("logs_start", Class::Reads),
    ("logs_stop", Class::Local),
    ("ping", Class::Local),
    ("port_forward_close", Class::Local),
    ("port_forward_list", Class::Local),
    ("port_forward_open", Class::Forward),
    ("port_forward_plan", Class::Reads),
    ("port_forward_probe", Class::Forward),
    ("port_forward_reconnect", Class::Forward),
    ("port_forward_saved_plan", Class::Reads),
    ("port_forward_saved_start", Class::Forward),
    ("port_forward_reconnect_plan", Class::Reads),
    ("preferences_get", Class::Local),
    ("preferences_import_legacy", Class::Local),
    ("preferences_update", Class::Local),
    ("preview_kubectl", Class::Local),
    ("protection_lock", Class::Local),
    ("protection_status", Class::Local),
    ("protection_unlock", Class::Local),
    ("reload_connections", Class::Local),
    ("renew_authentication", Class::Local),
    ("restart_workload", Class::Writes),
    ("review_create", Class::Local),
    ("review_edit", Class::Local),
    ("review_patch", Class::Local),
    ("rollback_deployment", Class::Writes),
    ("rollout_history", Class::Reads),
    ("rollout_status", Class::Reads),
    ("scale_workload", Class::Writes),
    ("session_state_get", Class::Local),
    ("session_state_remember", Class::Local),
    ("session_state_save", Class::Local),
    ("terminal_close", Class::Local),
    ("terminal_dependencies", Class::Local),
    ("terminal_open_container", Class::Shell),
    ("terminal_open_local", Class::Local),
    ("terminal_open_scoped", Class::Shell),
    ("terminal_open_workload", Class::Shell),
    ("terminal_poll", Class::Local),
    ("terminal_resize", Class::Local),
    ("terminal_shells", Class::Local),
    ("terminal_write", Class::Local),
    ("trust_connections", Class::Local),
    ("watch_poll", Class::Reads),
    ("watch_refresh", Class::Reads),
    ("watch_start", Class::Reads),
    ("watch_stop", Class::Local),
    ("workload_plan", Class::Reads),
    ("workspace_export", Class::Local),
    ("workspace_import_apply", Class::Local),
    ("workspace_import_cancel", Class::Local),
    ("workspace_import_preview", Class::Local),
];

fn sources() -> Vec<(String, String)> {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut found = Vec::new();
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|ext| ext == "rs") {
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            found.push((name, std::fs::read_to_string(&path).unwrap()));
        }
    }
    found.sort();
    found
}

/// The code of a file without its comments (a comment may name a call without making it).
fn code(text: &str) -> String {
    text.lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The commands a file declares: the `fn` after each `#[tauri::command]`.
fn commands_of(text: &str) -> Vec<String> {
    let lines: Vec<&str> = text.lines().collect();
    let mut found = Vec::new();
    for (index, line) in lines.iter().enumerate() {
        if line.trim() != "#[tauri::command]" {
            continue;
        }
        let declaration = lines[index + 1..]
            .iter()
            .find(|next| next.contains("fn "))
            .expect("a command without a function");
        let name = declaration
            .split("fn ")
            .nth(1)
            .and_then(|rest| rest.split('(').next())
            .unwrap()
            .trim();
        found.push(name.to_string());
    }
    found
}

#[test]
fn every_command_is_classified() {
    let mut declared = BTreeSet::new();
    let mut owner = std::collections::BTreeMap::new();
    for (file, text) in sources() {
        for name in commands_of(&text) {
            owner.insert(name.clone(), file.clone());
            declared.insert(name);
        }
    }
    let classified: BTreeSet<String> = COMMANDS.iter().map(|(name, _)| name.to_string()).collect();
    assert_eq!(
        COMMANDS.len(),
        classified.len(),
        "a command is classified twice"
    );
    let unclassified: Vec<_> = declared.difference(&classified).collect();
    assert!(
        unclassified.is_empty(),
        "new commands must be classified (and, if they write, guarded) in this list: {unclassified:?}"
    );
    let gone: Vec<_> = classified.difference(&declared).collect();
    assert!(gone.is_empty(), "classified but not declared: {gone:?}");

    // What can change a cluster or open a channel to one lives in a file that holds the guard.
    let files: std::collections::BTreeMap<_, _> = sources().into_iter().collect();
    for (name, class) in COMMANDS {
        if matches!(class, Class::Writes | Class::Shell | Class::Forward) {
            let file = &owner[*name];
            let text = code(&files[file]);
            assert!(
                text.contains("guarded(") || text.contains("ensure_writable"),
                "{name} ({class:?}) lives in {file}, which holds no guard"
            );
        }
    }
}

/// Calls that send a write verb or open a channel to a Pod, by the files allowed to hold them.
const WRITE_TOKENS: &[&str] = &[
    "PostParams",
    "DeleteParams",
    "PatchParams",
    "Patch::",
    ".portforward(",
    "AttachParams",
    ".evict(",
    ".delete_collection(",
    "_subresource(",
];

const WRITERS: &[&str] = &[
    "cronjob_job.rs",
    "deployment_rollback.rs",
    "port_forward.rs",
    "resource_apply.rs",
    "resource_create.rs",
    "resource_delete.rs",
    "resource_patch.rs",
    "workload_ops.rs",
];

#[test]
fn only_the_guarded_modules_hold_a_write_call() {
    for (file, text) in sources() {
        let body = code(&text);
        let holds = WRITE_TOKENS.iter().any(|token| body.contains(token));
        if WRITERS.contains(&file.as_str()) {
            assert!(
                body.contains("guarded(") || body.contains("ensure_writable"),
                "{file} writes to a cluster and holds no guard"
            );
        } else {
            assert!(
                !holds,
                "{file} holds a call that changes a cluster or opens a channel to one: classify it in \
                 `WRITERS` (with its guard) after the security review"
            );
        }
    }
}

#[test]
fn only_the_known_modules_start_a_process() {
    // authentication: the credential plugin of a trusted kubeconfig; kubectl: its version (local);
    // kubectl_run: the console, which only takes read verbs (checked in `kubectl.rs`); pty: the
    // terminals, whose callers are guarded above (a local shell without a context has no target).
    let allowed = [
        "authentication.rs",
        "kubectl.rs",
        "kubectl_run.rs",
        "pty.rs",
    ];
    for (file, text) in sources() {
        let body = code(&text);
        let starts = body.contains("Command::new(") || body.contains("CommandBuilder::new(");
        assert_eq!(
            starts,
            allowed.contains(&file.as_str()),
            "{file}: a process may only be started by the reviewed modules; review `{file}` and list it here"
        );
    }
}

#[test]
fn the_kubectl_console_builds_what_it_runs_only_with_the_read_only_validation() {
    // The console runs `job.args`, and those come from `kubectl::build_args`, which validates the
    // closed list of read verbs (pinned in `tests/kubectl.rs`). Nothing else may feed the runner.
    let files: std::collections::BTreeMap<_, _> = sources().into_iter().collect();
    let run = code(&files["kubectl_run.rs"]);
    assert!(run.contains("kubectl::build_args("));
    assert!(run.contains("kubectl::preview_for("));
    assert_eq!(run.matches("Command::new(").count(), 1);
    let build = code(&files["kubectl.rs"]);
    let body = build.split("pub(crate) fn build_args").nth(1).unwrap();
    assert!(
        body.split(
            "
}
"
        )
        .next()
        .unwrap()
        .contains("validate_args(args)?"),
        "build_args must validate the arguments before anything is built"
    );
}
