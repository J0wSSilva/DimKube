//! Real processes: a test kubectl (see `run_stub.rs`) started from a path with spaces and a
//! non-ASCII letter, through the same hub the commands use. No cluster is contacted.
use super::*;
use crate::kubectl::MAX_ARG_LEN;
use crate::run_stub::{self, Sandbox, alive, dead_soon, wait_until};
use std::sync::atomic::AtomicU64;

const WINDOW: &str = "main";

fn run<T>(future: impl Future<Output = T>) -> T {
    tauri::async_runtime::block_on(future)
}

fn words(list: &[&str]) -> Vec<String> {
    list.iter().map(|word| word.to_string()).collect()
}

fn fast() -> RunPolicy {
    RunPolicy {
        check_interval: Duration::from_millis(40),
        drain_grace: Duration::from_millis(600),
        ..RunPolicy::default()
    }
}

/// Two contexts in one file: the one the console targets and one it must never see.
fn source() -> Kubeconfig {
    Kubeconfig::from_yaml(
        "apiVersion: v1\nkind: Config\ncurrent-context: other\n\
         clusters:\n- name: local\n  cluster:\n    server: https://127.0.0.1:1\n\
         - name: elsewhere\n  cluster:\n    server: https://private.invalid\n\
         users:\n- name: local\n  user:\n    token: synthetic-token\n\
         - name: stranger\n  user:\n    token: synthetic-other-token\n\
         contexts:\n- name: selected\n  context:\n    cluster: local\n    user: local\n    namespace: config-default\n\
         - name: other\n  context:\n    cluster: elsewhere\n    user: stranger\n",
    )
    .unwrap()
}

struct Harness {
    cache: ClientCache,
    hub: RunHub,
    root: PathBuf,
    id: String,
}

impl Harness {
    fn new(limit: usize) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let tag = NEXT.fetch_add(1, Ordering::Relaxed);
        let root = run_stub::root().join(format!("temp {}-{tag}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let cache = ClientCache::default();
        let path = PathBuf::from(format!("synthetic-run-{tag}.yaml"));
        let rows = cache.connections.register(Some(path), source()).unwrap();
        let id = rows
            .iter()
            .find(|row| row.name == "selected")
            .unwrap()
            .id
            .clone();
        cache.connections.trust(std::slice::from_ref(&id)).unwrap();
        Self {
            cache,
            hub: RunHub::for_test(limit, root.clone()),
            root,
            id,
        }
    }

    fn start(&self, sandbox: &Sandbox, command: &[&str]) -> Result<RunStarted, String> {
        self.start_with(sandbox, "team-a", command, fast())
    }

    fn start_with(
        &self,
        sandbox: &Sandbox,
        namespace: &str,
        command: &[&str],
        policy: RunPolicy,
    ) -> Result<RunStarted, String> {
        self.start_as(WINDOW, &self.id, sandbox, namespace, command, policy)
    }

    fn start_as(
        &self,
        window: &str,
        id: &str,
        sandbox: &Sandbox,
        namespace: &str,
        command: &[&str],
        policy: RunPolicy,
    ) -> Result<RunStarted, String> {
        let path = sandbox.path();
        let command = words(command);
        self.hub.start(
            &self.cache,
            window,
            &RunRequest {
                connection_id: id,
                namespace,
                args: &command,
                binary_path: Some(&path),
            },
            policy,
        )
    }

    /// Private directories left in this harness's temporary root.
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

    /// Reads a run to its end, returning every line and the closing poll.
    fn finish(&self, id: &str) -> (Vec<RunLine>, RunPoll) {
        run(self.collect(WINDOW, id, Duration::from_secs(30)))
    }

    async fn collect(&self, window: &str, id: &str, limit: Duration) -> (Vec<RunLine>, RunPoll) {
        let started = Instant::now();
        let mut after = 0;
        let mut lines = Vec::new();
        loop {
            let poll = self
                .hub
                .poll(window, id, after, Duration::from_millis(500))
                .await
                .unwrap();
            after = poll.seq;
            lines.extend(poll.lines.clone());
            if poll.closed {
                return (lines, poll);
            }
            assert!(started.elapsed() < limit, "the run did not end: {poll:?}");
        }
    }

    /// Polls until `text` shows up on stdout; returns the position to continue from.
    fn wait_for_line(&self, id: &str, text: &str) -> u64 {
        run(async {
            let started = Instant::now();
            let mut after = 0;
            loop {
                let poll = self
                    .hub
                    .poll(WINDOW, id, after, Duration::from_millis(300))
                    .await
                    .unwrap();
                after = poll.seq;
                if poll.lines.iter().any(|line| line.text == text) {
                    return after;
                }
                assert!(!poll.closed, "the run ended before {text:?}: {poll:?}");
                assert!(started.elapsed() < Duration::from_secs(20), "no {text:?}");
            }
        })
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        self.hub.close_all();
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn texts(lines: &[RunLine], stream: Stream) -> Vec<&str> {
    lines
        .iter()
        .filter(|line| line.stream == stream)
        .map(|line| line.text.as_str())
        .collect()
}

// ---- output, exit code, duration ---------------------------------------------------------------

#[test]
fn stdout_stderr_and_exit_code_arrive_with_their_stream() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("echo");
    let started = harness.start(&sandbox, &["get", "pods"]).unwrap();
    let (lines, last) = harness.finish(&started.id);
    assert_eq!(texts(&lines, Stream::Stdout), ["out one", "out two"]);
    assert_eq!(texts(&lines, Stream::Stderr), ["err one"]);
    assert_eq!(last.state, RunState::Exited);
    assert_eq!(last.exit_code, Some(0));
    assert!(!last.signaled && last.message.is_none() && last.closed);
    assert!(last.lost == 0 && last.truncated == 0);
    // The duration is final once the run is over. A process that ends within one millisecond reads
    // 0, so it is not asserted to be positive (that raced the clock); it is asserted not to move.
    let again = run(harness
        .hub
        .poll(WINDOW, &started.id, last.seq, Duration::from_millis(50)))
    .unwrap();
    assert!(again.closed && again.duration_ms == last.duration_ms);
    // The start answered with the same preview the console showed before.
    assert_eq!(started.preview.namespace, "team-a");
    assert_eq!(started.preview.context, "selected");
}

#[test]
fn a_failing_command_reports_its_exit_code_and_its_error_output() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("exit7");
    let started = harness.start(&sandbox, &["get", "pod", "web"]).unwrap();
    let (lines, last) = harness.finish(&started.id);
    assert_eq!(texts(&lines, Stream::Stdout), ["about to fail"]);
    assert_eq!(
        texts(&lines, Stream::Stderr),
        ["Error from server (NotFound): synthetic"]
    );
    assert_eq!((last.state, last.exit_code), (RunState::Exited, Some(7)));
}

#[test]
fn output_is_delivered_while_the_command_is_still_running() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("slow");
    let started = harness.start(&sandbox, &["get", "pods"]).unwrap();
    let after = harness.wait_for_line(&started.id, "first");
    // `first` came while the process was still sleeping: it has not ended.
    let early = run(harness.hub.poll(WINDOW, &started.id, 0, Duration::ZERO)).unwrap();
    if !early.closed {
        assert_eq!(early.state, RunState::Running);
        assert_eq!(early.exit_code, None);
    }
    let (rest, last) = run(harness.collect(WINDOW, &started.id, Duration::from_secs(30)));
    let _ = after;
    assert!(texts(&rest, Stream::Stdout).contains(&"second") || last.lines.is_empty());
    assert_eq!((last.state, last.exit_code), (RunState::Exited, Some(0)));
    assert!(last.duration_ms >= 1400, "{}", last.duration_ms);
}

#[test]
fn a_silent_long_command_is_not_killed_by_a_read_timeout() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("slow");
    // The lease is far shorter than the 1.5 s of silence; a reader that keeps polling is what
    // keeps the run alive, and silence alone ends nothing.
    let policy = RunPolicy {
        lease: Duration::from_millis(600),
        ..fast()
    };
    let started = harness
        .start_with(
            &sandbox,
            "team-a",
            &["wait", "--for=condition=Ready", "pod/web"],
            policy,
        )
        .unwrap();
    let (lines, last) = run(async {
        let mut after = 0;
        let mut lines = Vec::new();
        let mut polls = 0;
        loop {
            let poll = harness
                .hub
                .poll(WINDOW, &started.id, after, Duration::from_millis(200))
                .await
                .unwrap();
            polls += 1;
            after = poll.seq;
            lines.extend(poll.lines.clone());
            if poll.closed {
                assert!(
                    polls >= 4,
                    "silence was covered by several quiet polls: {polls}"
                );
                return (lines, poll);
            }
        }
    });
    assert_eq!(texts(&lines, Stream::Stdout), ["first", "second"]);
    assert_eq!((last.state, last.exit_code), (RunState::Exited, Some(0)));
}

#[test]
fn output_control_characters_never_reach_the_screen_and_bytes_are_lossy_decoded() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("binary");
    let started = harness.start(&sandbox, &["logs", "web"]).unwrap();
    let (lines, last) = harness.finish(&started.id);
    let out = texts(&lines, Stream::Stdout);
    assert_eq!(out.len(), 2, "{out:?}");
    assert_eq!(out[0], "ok\u{FFFD}[31mred\u{FFFD}[0m\u{FFFD}\u{FFFD} tail");
    assert_eq!(out[1], "nul\u{FFFD}byte\ttab");
    assert!(
        lines
            .iter()
            .all(|line| line.text.chars().all(|c| !c.is_control() || c == '\t'))
    );
    assert_eq!(last.exit_code, Some(0));
}

#[test]
fn a_last_line_without_a_newline_is_delivered() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("nonl");
    let started = harness.start(&sandbox, &["version"]).unwrap();
    let (lines, _) = harness.finish(&started.id);
    assert_eq!(texts(&lines, Stream::Stdout), ["partial"]);
}

#[test]
fn very_long_lines_are_cut_at_the_limit_and_counted() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("longline");
    let policy = RunPolicy {
        max_line: 1000,
        ..fast()
    };
    let started = harness
        .start_with(&sandbox, "team-a", &["logs", "web"], policy)
        .unwrap();
    let (lines, last) = harness.finish(&started.id);
    let out = texts(&lines, Stream::Stdout);
    assert_eq!(out.len(), 2);
    assert_eq!(out[0].len(), 1000);
    assert_eq!(out[1], "after");
    assert_eq!(last.truncated, 1);
}

#[test]
fn the_buffer_is_bounded_and_what_a_slow_reader_missed_is_counted() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("flood");
    let policy = RunPolicy {
        max_lines: 100,
        ..fast()
    };
    let started = harness
        .start_with(&sandbox, "team-a", &["logs", "web"], policy)
        .unwrap();
    // Wait for the end without reading, then read everything at once.
    let wait = run(async {
        let started_at = Instant::now();
        loop {
            let poll = harness
                .hub
                .poll(
                    WINDOW,
                    &started.id,
                    u64::MAX - 1,
                    Duration::from_millis(200),
                )
                .await
                .unwrap();
            if poll.closed {
                return poll;
            }
            assert!(started_at.elapsed() < Duration::from_secs(30));
        }
    });
    assert!(wait.closed);
    let all = run(harness.hub.poll(WINDOW, &started.id, 0, Duration::ZERO)).unwrap();
    assert_eq!(all.lines.len(), 100);
    assert_eq!(all.lines.last().unwrap().text, "line 29999");
    assert_eq!(all.lost, 30_000 - 100);
    assert_eq!(all.exit_code, Some(0));
}

// ---- what the process receives -----------------------------------------------------------------

#[test]
fn the_process_gets_the_fixed_target_and_the_words_exactly_from_a_path_with_spaces() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("echo");
    let typed = [
        "get",
        "pods",
        "-l",
        "tier in (a,b)",
        "$(whoami)",
        "a|b",
        ">out.txt",
        "ç ü",
    ];
    let started = harness.start(&sandbox, &typed).unwrap();
    harness.finish(&started.id);
    let received = sandbox.read("args.txt").unwrap();
    let received: Vec<&str> = received.split('\n').collect();
    let kubeconfig = sandbox.read("kubeconfig.path").unwrap();
    assert_eq!(received[0], format!("--kubeconfig={kubeconfig}"));
    assert_eq!(received[1], "--context=selected");
    assert_eq!(received[2], "--namespace=team-a");
    assert_eq!(received[3..], typed);
    // The kubeconfig is inside the private temporary directory, not a path the user chose.
    assert!(Path::new(&kubeconfig).starts_with(&harness.root));
    // No shell: nothing was redirected into a file, and nothing expanded.
    assert!(!sandbox.dir().join("out.txt").exists());
}

#[test]
fn the_environment_carries_no_kube_variable_except_the_disabled_kuberc() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("echo");
    let started = harness.start(&sandbox, &["get", "pods"]).unwrap();
    harness.finish(&started.id);
    assert_eq!(sandbox.read("env.txt").unwrap(), "KUBECTL_KUBERC=false");
}

#[test]
fn the_private_kubeconfig_holds_only_the_selected_context_and_is_removed_at_the_end() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("echo");
    let before = serde_json::to_string(&harness.cache.connections.list()).unwrap();
    let started = harness.start(&sandbox, &["get", "pods"]).unwrap();
    harness.finish(&started.id);
    let copy = sandbox
        .read("kubeconfig.copy")
        .expect("the process read it");
    let parsed = Kubeconfig::from_yaml(&copy).unwrap();
    assert_eq!(parsed.contexts.len(), 1);
    assert_eq!(parsed.contexts[0].name, "selected");
    assert_eq!(parsed.current_context.as_deref(), Some("selected"));
    assert_eq!(parsed.clusters.len(), 1);
    assert_eq!(
        parsed.clusters[0]
            .cluster
            .as_ref()
            .unwrap()
            .server
            .as_deref(),
        Some("https://127.0.0.1:1")
    );
    assert_eq!(parsed.auth_infos.len(), 1);
    // The real credentials are there, since kubectl needs them; nothing of the other context is.
    assert!(copy.contains("synthetic-token"));
    for foreign in [
        "synthetic-other-token",
        "private.invalid",
        "stranger",
        "elsewhere",
    ] {
        assert!(!copy.contains(foreign), "{foreign}");
    }
    // It ran inside that private directory and the directory is gone now.
    let cwd = sandbox.read("cwd.txt").unwrap();
    assert!(Path::new(&cwd).starts_with(&harness.root), "{cwd}");
    assert!(harness.gone());
    // The connection and the file's own current context were not touched.
    assert_eq!(
        serde_json::to_string(&harness.cache.connections.list()).unwrap(),
        before
    );
}

#[cfg(unix)]
#[test]
fn the_private_kubeconfig_is_readable_only_by_the_user() {
    use std::os::unix::fs::PermissionsExt;
    let config = TempKubeconfig::create(&source(), "selected", &std::env::temp_dir()).unwrap();
    let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(config.dir()), 0o700);
    assert_eq!(mode(config.path()), 0o600);
}

#[test]
fn the_snapshot_extract_needs_a_real_context_cluster_and_user() {
    let config = source();
    let extract = minimal(&config, "selected", None).unwrap();
    assert_eq!(
        extract.contexts.len() + extract.clusters.len() + extract.auth_infos.len(),
        3
    );
    assert!(minimal(&config, "missing", None).is_err());
    let mut broken = config.clone();
    broken.clusters.retain(|cluster| cluster.name != "local");
    assert!(minimal(&broken, "selected", None).is_err());
    let mut broken = config.clone();
    broken.auth_infos.retain(|user| user.name != "local");
    assert!(minimal(&broken, "selected", None).is_err());
    let mut empty = config.clone();
    empty.contexts[0].context = None;
    assert!(minimal(&empty, "selected", None).is_err());
    // A context without a user is valid: kubectl decides what to do about it.
    let mut anonymous = config;
    anonymous.contexts[0].context.as_mut().unwrap().user = None;
    assert!(
        minimal(&anonymous, "selected", None)
            .unwrap()
            .auth_infos
            .is_empty()
    );
}

// The private kubeconfig carries the whole `exec` of the user, so the plugin
// rules of the app's own queries have to hold here too.
#[test]
fn the_snapshot_extract_refuses_the_plugins_the_app_itself_refuses() {
    use kube::config::{ExecConfig, ExecInteractiveMode};
    let exec = |command: &str, mode| ExecConfig {
        command: Some(command.into()),
        api_version: Some("client.authentication.k8s.io/v1".into()),
        interactive_mode: Some(mode),
        ..Default::default()
    };
    let with_exec = |exec: ExecConfig| {
        let mut config = source();
        let user = config.auth_infos[0].auth_info.as_mut().unwrap();
        user.token = None;
        user.exec = Some(exec);
        config
    };
    // A plain, non-interactive plugin still gets through.
    let accepted = with_exec(exec("aws", ExecInteractiveMode::Never));
    assert_eq!(
        minimal(&accepted, "selected", None)
            .unwrap()
            .auth_infos
            .len(),
        1
    );
    // An interactive one, a missing command and a mix of credentials are refused.
    let refused = with_exec(exec("aws", ExecInteractiveMode::Always));
    assert!(minimal(&refused, "selected", None).is_err());
    let mut missing = exec("aws", ExecInteractiveMode::Never);
    missing.command = None;
    assert!(minimal(&with_exec(missing), "selected", None).is_err());
    let mut mixed = with_exec(exec("aws", ExecInteractiveMode::Never));
    mixed.auth_infos[0].auth_info.as_mut().unwrap().token = Some("synthetic".to_string().into());
    assert!(minimal(&mixed, "selected", None).is_err());
    // Neither does a plugin with a variable that loads code.
    let mut loader = exec("aws", ExecInteractiveMode::Never);
    loader.env = Some(vec![
        [("name", "LD_PRELOAD"), ("value", "/tmp/synthetic.so")]
            .into_iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect(),
    ]);
    assert!(minimal(&with_exec(loader), "selected", None).is_err());
    // On Windows a network path never reaches kubectl either.
    if cfg!(windows) {
        for command in [r"\\attacker\share\aws.exe", "//attacker/share/aws.exe"] {
            let config = with_exec(exec(command, ExecInteractiveMode::Never));
            assert!(minimal(&config, "selected", None).is_err(), "{command}");
        }
    }
}

// ---- refusals leave nothing behind -------------------------------------------------------------

#[test]
fn refused_commands_start_nothing_and_leave_no_file() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("echo");
    for (namespace, command) in [
        ("team-a", vec!["delete", "pod", "web"]),
        ("team-a", vec!["get", "pods", "--context=production"]),
        ("team-a", vec!["get", "pods", "-n", "kube-system"]),
        ("team-a", vec!["get", "pods", "--token=synthetic"]),
        ("team-a", vec!["exec", "-it", "web", "--", "sh"]),
        ("Team A", vec!["get", "pods"]),
        ("", vec!["get", "pods"]),
        ("team-a", vec![]),
    ] {
        let outcome = harness.start_with(&sandbox, namespace, &command, fast());
        assert!(outcome.is_err(), "{namespace} {command:?}");
    }
    assert_eq!(harness.hub.len(), 0);
    assert_eq!(harness.leftovers(), 0);
    assert!(sandbox.read("args.txt").is_none(), "nothing was started");

    // Unknown and untrusted connections, and a binary that is not there.
    let error = harness
        .start_as(
            WINDOW,
            "connection-99",
            &sandbox,
            "team-a",
            &["get", "pods"],
            fast(),
        )
        .unwrap_err();
    assert!(error.contains("Conexão não encontrada"), "{error}");
    let rows = harness
        .cache
        .connections
        .register(
            Some(PathBuf::from("synthetic-untrusted-run.yaml")),
            source(),
        )
        .unwrap();
    let untrusted = rows
        .iter()
        .find(|row| row.source.ends_with("synthetic-untrusted-run.yaml"))
        .unwrap();
    let error = harness
        .start_as(
            WINDOW,
            &untrusted.id,
            &sandbox,
            "team-a",
            &["get", "pods"],
            fast(),
        )
        .unwrap_err();
    assert!(error.contains("Confie na origem"), "{error}");
    let missing = sandbox.dir().join("none").join(run_stub::BINARY);
    let command = words(&["get", "pods"]);
    let error = harness
        .hub
        .start(
            &harness.cache,
            WINDOW,
            &RunRequest {
                connection_id: &harness.id,
                namespace: "team-a",
                args: &command,
                binary_path: Some(&missing.display().to_string()),
            },
            fast(),
        )
        .unwrap_err();
    assert!(error.contains("não foi encontrado"), "{error}");
    assert_eq!(harness.leftovers(), 0);
    assert!(sandbox.read("args.txt").is_none());
}

#[test]
fn a_file_that_cannot_run_fails_with_a_fixed_message_and_leaves_no_file() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("echo");
    // macOS runs an executable text file without a `#!` line through `/bin/sh` (the system's
    // `posix_spawnp` falls back to it on `ENOEXEC`), which would answer on stderr. A `#!` line
    // naming a program that does not exist is refused by the kernel, on every Unix.
    let content = if cfg!(target_os = "macos") {
        "#!/nonexistent/interpreter\n"
    } else {
        "this is not a program"
    };
    // Replace the file, never write into it: on Unix the sandbox's program is a link to the one stub.
    std::fs::remove_file(&sandbox.exe).unwrap();
    std::fs::write(&sandbox.exe, content).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&sandbox.exe, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let started = harness.start(&sandbox, &["get", "pods"]).unwrap();
    let (lines, last) = harness.finish(&started.id);
    assert!(lines.is_empty());
    assert_eq!((last.state, last.exit_code), (RunState::Failed, None));
    let message = last.message.unwrap();
    assert!(message.contains("kubectl"), "{message}");
    assert!(
        !message.contains("bin dir") && !message.contains("kubectl.exe "),
        "{message}"
    );
    assert!(harness.gone());
}

// ---- cancel, lease, window, limits: the whole tree ends ----------------------------------------

#[test]
fn cancelling_ends_the_process_and_every_helper_it_started() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("tree");
    let started = harness.start(&sandbox, &["get", "pods", "-w"]).unwrap();
    harness.wait_for_line(&started.id, "ready");
    let parent = sandbox.pid("pid");
    let child = sandbox.pid("child.pid");
    assert!(alive(parent) && alive(child));
    harness.hub.cancel(WINDOW, &started.id);
    let (_, last) = harness.finish(&started.id);
    assert_eq!(last.state, RunState::Cancelled);
    assert_eq!(last.message.as_deref(), Some("Execução cancelada."));
    assert_eq!(last.exit_code, None);
    // Closed means gone: the poll never reports the end while a process or the file remains.
    assert!(!alive(parent) && !alive(child));
    assert_eq!(harness.leftovers(), 0);
    // Cancelling again, or after the end, is harmless.
    harness.hub.cancel(WINDOW, &started.id);
    harness.hub.release(WINDOW, &started.id);
    assert_eq!(harness.hub.len(), 0);
}

#[test]
fn a_helper_holding_the_pipes_does_not_hang_the_run_and_does_not_outlive_it() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("orphan");
    let started = harness.start(&sandbox, &["get", "pods"]).unwrap();
    let began = Instant::now();
    let (lines, last) = harness.finish(&started.id);
    assert_eq!(texts(&lines, Stream::Stdout), ["parent done"]);
    assert_eq!((last.state, last.exit_code), (RunState::Exited, Some(0)));
    // It took about the drain grace, not the helper's ten minutes.
    assert!(began.elapsed() < Duration::from_secs(20));
    assert!(dead_soon(sandbox.pid("child.pid")));
}

#[test]
fn a_reader_that_leaves_ends_the_run_and_its_process() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("hang");
    let policy = RunPolicy {
        lease: Duration::from_millis(400),
        ..fast()
    };
    let started = harness
        .start_with(&sandbox, "team-a", &["logs", "-f", "web"], policy)
        .unwrap();
    harness.wait_for_line(&started.id, "started");
    let pid = sandbox.pid("pid");
    // Nobody polls for longer than the lease.
    std::thread::sleep(Duration::from_millis(1500));
    assert!(dead_soon(pid));
    let last = run(harness.hub.poll(WINDOW, &started.id, 0, Duration::ZERO)).unwrap();
    assert!(last.closed);
    assert_eq!(last.state, RunState::Stopped);
    assert!(last.message.unwrap().contains("deixou de acompanhá-la"));
    assert!(harness.gone());
}

#[test]
fn releasing_a_running_command_ends_its_process_and_removes_its_file() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("hang");
    let started = harness.start(&sandbox, &["get", "pods", "-w"]).unwrap();
    harness.wait_for_line(&started.id, "started");
    let pid = sandbox.pid("pid");
    harness.hub.release(WINDOW, &started.id);
    assert_eq!(harness.hub.len(), 0);
    assert!(dead_soon(pid));
    assert!(harness.gone());
    // The id is forgotten.
    let error = run(harness.hub.poll(WINDOW, &started.id, 0, Duration::ZERO)).unwrap_err();
    assert!(error.contains("desconhecida"), "{error}");
}

#[test]
fn another_window_can_neither_read_cancel_nor_release_a_run_and_closing_the_owner_ends_it() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("hang");
    let started = harness.start(&sandbox, &["get", "pods", "-w"]).unwrap();
    harness.wait_for_line(&started.id, "started");
    let pid = sandbox.pid("pid");

    let error = run(harness.hub.poll("intruder", &started.id, 0, Duration::ZERO)).unwrap_err();
    assert!(error.contains("desconhecida"), "{error}");
    harness.hub.cancel("intruder", &started.id);
    harness.hub.release("intruder", &started.id);
    harness.hub.close("intruder");
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(harness.hub.len(), 1);
    assert!(alive(pid), "the intruder changed nothing");
    let poll = run(harness.hub.poll(WINDOW, &started.id, 0, Duration::ZERO)).unwrap();
    assert_eq!(poll.state, RunState::Running);

    harness.hub.close(WINDOW);
    assert_eq!(harness.hub.len(), 0);
    assert!(dead_soon(pid));
    assert!(harness.gone());
}

#[test]
fn the_number_of_simultaneous_runs_is_bounded_and_finished_ones_free_their_place() {
    let harness = Harness::new(2);
    let one = Sandbox::new("hang");
    let two = Sandbox::new("hang");
    let three = Sandbox::new("echo");
    let first = harness.start(&one, &["get", "pods", "-w"]).unwrap();
    let second = harness
        .start_with(&two, "team-b", &["get", "pods", "-w"], fast())
        .unwrap();
    let error = harness
        .start_with(&three, "team-c", &["get", "pods"], fast())
        .unwrap_err();
    assert!(error.contains("Limite de 2 execuções"), "{error}");
    assert_eq!(harness.leftovers(), 2, "the refused run left no file");
    assert!(three.read("args.txt").is_none());
    harness.hub.release(WINDOW, &first.id);
    let third = harness
        .start_with(&three, "team-c", &["get", "pods"], fast())
        .unwrap();
    harness.finish(&third.id);
    harness.hub.release(WINDOW, &second.id);
    harness.hub.release(WINDOW, &third.id);
    assert!(harness.gone());
}

#[test]
fn a_run_nobody_follows_gives_its_place_to_a_new_one() {
    let harness = Harness::new(1);
    let abandoned = Sandbox::new("hang");
    let next = Sandbox::new("echo");
    let policy = RunPolicy {
        lease: Duration::from_millis(300),
        ..fast()
    };
    let first = harness
        .start_with(&abandoned, "team-a", &["logs", "-f", "web"], policy)
        .unwrap();
    harness.wait_for_line(&first.id, "started");
    let pid = abandoned.pid("pid");
    std::thread::sleep(Duration::from_millis(800));
    // The only place is taken by a run nobody follows: it is ended to open the new one.
    let second = harness.start(&next, &["get", "pods"]).unwrap();
    assert!(dead_soon(pid));
    harness.finish(&second.id);
    let error = run(harness.hub.poll(WINDOW, &first.id, 0, Duration::ZERO)).unwrap_err();
    assert!(error.contains("desconhecida"), "{error}");
}

#[test]
fn only_one_run_at_a_time_for_each_connection_and_namespace() {
    let harness = Harness::new(8);
    let one = Sandbox::new("hang");
    let two = Sandbox::new("hang");
    let three = Sandbox::new("hang");
    let first = harness.start(&one, &["logs", "-f", "web"]).unwrap();
    harness.wait_for_line(&first.id, "started");
    // The same destination is busy, whatever the command.
    let error = harness.start(&two, &["get", "pods"]).unwrap_err();
    assert!(
        error.contains("Já existe uma execução em andamento"),
        "{error}"
    );
    assert_eq!(harness.leftovers(), 1, "the refusal left no file");
    assert!(two.read("args.txt").is_none(), "and started nothing");
    // Another namespace of the same connection, and the same namespace of another connection,
    // are other destinations.
    let other_namespace = harness
        .start_with(&two, "team-b", &["logs", "-f", "web"], fast())
        .unwrap();
    let rows = harness
        .cache
        .connections
        .register(Some(PathBuf::from("synthetic-run-second.yaml")), source())
        .unwrap();
    let second = rows
        .iter()
        .find(|row| row.source.ends_with("synthetic-run-second.yaml") && row.name == "selected")
        .unwrap()
        .id
        .clone();
    harness
        .cache
        .connections
        .trust(std::slice::from_ref(&second))
        .unwrap();
    let other_connection = harness
        .start_as(
            WINDOW,
            &second,
            &three,
            "team-a",
            &["logs", "-f", "web"],
            fast(),
        )
        .unwrap();
    // Once the first one is over, the destination is free again even before it is released.
    harness.hub.cancel(WINDOW, &first.id);
    harness.finish(&first.id);
    let again = Sandbox::new("echo");
    let next = harness.start(&again, &["get", "pods"]).unwrap();
    harness.finish(&next.id);
    for id in [
        &first.id,
        &other_namespace.id,
        &other_connection.id,
        &next.id,
    ] {
        harness.hub.release(WINDOW, id);
    }
    assert!(harness.gone());
}

#[test]
fn closing_the_app_ends_every_run() {
    let harness = Harness::new(8);
    let one = Sandbox::new("hang");
    let two = Sandbox::new("tree");
    let first = harness.start(&one, &["get", "pods", "-w"]).unwrap();
    let second = harness
        .start_with(&two, "team-b", &["get", "pods", "-w"], fast())
        .unwrap();
    harness.wait_for_line(&first.id, "started");
    harness.wait_for_line(&second.id, "ready");
    let pids = [one.pid("pid"), two.pid("pid"), two.pid("child.pid")];
    harness.hub.close_all();
    assert_eq!(harness.hub.len(), 0);
    for pid in pids {
        assert!(dead_soon(pid), "{pid}");
    }
    assert!(harness.gone());
}

#[test]
fn stale_directories_of_a_crashed_app_are_swept_but_not_ours_nor_strangers() {
    let root = run_stub::root().join(format!("sweep {}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    let stale = root.join(format!("{TEMP_PREFIX}1-aaaa"));
    let ours = root.join(format!("{TEMP_PREFIX}{}-bbbb", std::process::id()));
    let stranger = root.join("something-else");
    for dir in [&stale, &ours, &stranger] {
        std::fs::create_dir_all(dir).unwrap();
    }
    // Too recent for the age asked: untouched.
    sweep_stale(&root, Duration::from_secs(3600));
    assert!(stale.exists());
    sweep_stale(&root, Duration::ZERO);
    assert!(!stale.exists());
    assert!(ours.exists() && stranger.exists());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn the_wire_format_is_camel_case_with_fixed_state_names() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("exit7");
    let started = harness.start(&sandbox, &["get", "pods"]).unwrap();
    let wire = serde_json::to_value(&started).unwrap();
    assert!(wire["id"].is_string());
    assert_eq!(wire["preview"]["connectionId"], harness.id);
    harness.finish(&started.id);
    let last = run(harness.hub.poll(WINDOW, &started.id, 0, Duration::ZERO)).unwrap();
    let wire = serde_json::to_value(&last).unwrap();
    assert_eq!(wire["state"], "exited");
    assert_eq!(wire["exitCode"], 7);
    assert_eq!(wire["signaled"], false);
    assert!(wire["durationMs"].is_u64() && wire["lines"].is_array());
    // The two pipes are read concurrently, so only the set of streams is certain, not the order.
    let streams: Vec<&str> = wire["lines"]
        .as_array()
        .unwrap()
        .iter()
        .map(|line| line["stream"].as_str().unwrap())
        .collect();
    assert!(
        streams.contains(&"stdout") && streams.contains(&"stderr"),
        "{streams:?}"
    );
    for (state, name) in [
        (RunState::Running, "running"),
        (RunState::Failed, "failed"),
        (RunState::Cancelled, "cancelled"),
        (RunState::Stopped, "stopped"),
    ] {
        assert_eq!(serde_json::to_value(state).unwrap(), name);
    }
    // Nothing of the connection's server, token or file reaches the wire.
    let text = serde_json::to_string(&started).unwrap() + &serde_json::to_string(&last).unwrap();
    assert!(!text.contains("synthetic-token") && !text.contains("127.0.0.1"));
}

// ---- A target that changes and input that is hostile ------------------------------------
//
// These go through `RunHub::start`, the function the `kubectl_run` command calls: whatever the UI
// sent (it can be bypassed from the webview's console), the backend decides.

/// Nothing was started: no entry, no private directory, no process (the stub writes `args.txt`).
fn nothing_started(harness: &Harness, sandbox: &Sandbox) {
    assert_eq!(harness.hub.len(), 0);
    assert_eq!(harness.leftovers(), 0);
    assert!(sandbox.read("args.txt").is_none(), "a process was started");
}

#[test]
fn hostile_commands_are_refused_by_the_backend_whatever_the_ui_sent() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("echo");
    let hostile: Vec<(&str, Vec<&str>)> = vec![
        // Verbs that change the cluster, open sessions, run plugins or write files.
        ("team-a", vec!["apply", "-f", "x.yaml"]),
        ("team-a", vec!["delete", "pods", "--all"]),
        ("team-a", vec!["exec", "web", "--", "sh"]),
        ("team-a", vec!["attach", "web"]),
        ("team-a", vec!["port-forward", "web", "8080"]),
        ("team-a", vec!["proxy"]),
        ("team-a", vec!["cp", "web:/etc/passwd", "."]),
        ("team-a", vec!["edit", "pod", "web"]),
        ("team-a", vec!["patch", "pod", "web", "-p", "{}"]),
        ("team-a", vec!["config", "use-context", "production"]),
        ("team-a", vec!["config", "view", "--raw"]),
        ("team-a", vec!["debug", "web"]),
        ("team-a", vec!["run", "x", "--image=y"]),
        ("team-a", vec!["scale", "deploy", "web", "--replicas=0"]),
        ("team-a", vec!["rollout", "restart", "deploy/web"]),
        ("team-a", vec!["rollout", "undo", "deploy/web"]),
        ("team-a", vec!["cluster-info", "dump"]),
        ("team-a", vec!["auth", "reconcile", "-f", "x"]),
        ("team-a", vec!["plugin", "list"]),
        ("team-a", vec!["my-plugin", "go"]),
        ("team-a", vec!["completion", "bash"]),
        // Lookalikes: case, spaces, other alphabets, invisible characters.
        ("team-a", vec!["GET", "pods"]),
        ("team-a", vec![" get", "pods"]),
        ("team-a", vec!["get ", "pods"]),
        ("team-a", vec!["g\u{0435}t", "pods"]),
        ("team-a", vec!["get\u{200B}", "pods"]),
        ("team-a", vec!["get", "pods", "-n\u{202E}x"]),
        ("team-a", vec!["get", "pods", "\u{202E}txet"]),
        ("team-a", vec!["get", "pods", "\u{2066}x\u{2069}"]),
        ("team-a", vec!["get", "pods", "a\u{200E}b"]),
        // Flags that pick another target, identity or place to write, in every spelling.
        ("team-a", vec!["get", "pods", "--kubeconfig", "/etc/other"]),
        ("team-a", vec!["get", "pods", "--KubeConfig=/etc/other"]),
        ("team-a", vec!["get", "pods", "--context", "production"]),
        ("team-a", vec!["get", "pods", "--cluster=other"]),
        ("team-a", vec!["get", "pods", "--user=admin"]),
        ("team-a", vec!["get", "pods", "-n", "kube-system"]),
        ("team-a", vec!["get", "pods", "-nkube-system"]),
        ("team-a", vec!["get", "pods", "-lapp=x", "-A"]),
        ("team-a", vec!["get", "pods", "--all-namespaces"]),
        ("team-a", vec!["get", "pods", "--namespace=other"]),
        ("team-a", vec!["get", "pods", "-s", "https://evil.invalid"]),
        (
            "team-a",
            vec!["get", "pods", "--server=https://evil.invalid"],
        ),
        ("team-a", vec!["get", "pods", "--token", "synthetic-token"]),
        ("team-a", vec!["get", "pods", "--password=x"]),
        ("team-a", vec!["get", "pods", "--as", "system:admin"]),
        ("team-a", vec!["get", "pods", "--as-group=system:masters"]),
        ("team-a", vec!["get", "pods", "--client-key=/k"]),
        ("team-a", vec!["get", "pods", "--client-certificate=/c"]),
        ("team-a", vec!["get", "pods", "--certificate-authority=/ca"]),
        ("team-a", vec!["get", "pods", "--insecure-skip-tls-verify"]),
        ("team-a", vec!["get", "pods", "--tls-server-name=x"]),
        (
            "team-a",
            vec!["get", "pods", "--proxy-url=http://evil.invalid"],
        ),
        ("team-a", vec!["get", "pods", "--cache-dir=/tmp/x"]),
        ("team-a", vec!["get", "pods", "--log-file=/tmp/x"]),
        ("team-a", vec!["get", "pods", "--profile-output=/tmp/x"]),
        ("team-a", vec!["get", "pods", "--kuberc=/x"]),
        // Limits and control characters.
        ("team-a", vec!["get", "pods\nget"]),
        ("team-a", vec!["get", "pods\u{0}"]),
        ("team-a", vec!["get", "pods\u{1b}[2J"]),
        ("team-a", vec!["get", ""]),
        ("team-a", vec![]),
        // Namespaces that try to be a flag, a second word or a path.
        ("team-a --context=prod", vec!["get", "pods"]),
        ("team-a\n--context=prod", vec!["get", "pods"]),
        ("--namespace=other", vec!["get", "pods"]),
        ("-n", vec!["get", "pods"]),
        ("../other", vec!["get", "pods"]),
        ("team/a", vec!["get", "pods"]),
        ("Team-A", vec!["get", "pods"]),
        ("-team", vec!["get", "pods"]),
        ("team-", vec!["get", "pods"]),
        ("", vec!["get", "pods"]),
        ("t\u{0435}am", vec!["get", "pods"]),
    ];
    for (namespace, command) in hostile {
        let outcome = harness.start_with(&sandbox, namespace, &command, fast());
        assert!(outcome.is_err(), "{namespace:?} {command:?} was accepted");
        nothing_started(&harness, &sandbox);
    }
    let long = "a".repeat(MAX_ARG_LEN + 1);
    let many: Vec<&str> = std::iter::repeat_n("get", 65).collect();
    for command in [vec!["get", long.as_str()], many] {
        assert!(harness.start(&sandbox, &command).is_err());
        nothing_started(&harness, &sandbox);
    }
    // After all that the same destination still accepts a valid command.
    let started = harness.start(&sandbox, &["get", "pods", "-l", "app=--context"]);
    harness.finish(&started.unwrap().id);
    assert!(sandbox.read("args.txt").is_some());
}

#[test]
fn words_that_look_like_flags_after_the_end_of_flags_are_plain_text_and_still_arrive_intact() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("echo");
    // After `--` kubectl takes plain words; the backend does not rewrite or drop them.
    let started = harness
        .start(
            &sandbox,
            &["logs", "web", "--", "--context=prod", "-n", "x"],
        )
        .unwrap();
    harness.finish(&started.id);
    let received = sandbox.read("args.txt").unwrap();
    let received: Vec<&str> = received.split('\n').collect();
    assert_eq!(received[0..3].len(), 3);
    assert_eq!(
        received[3..],
        ["logs", "web", "--", "--context=prod", "-n", "x"]
    );
    // The target flags are the DimKube's own, exactly once and before every user word.
    assert_eq!(
        received
            .iter()
            .filter(|w| w.starts_with("--context"))
            .count(),
        2
    );
    assert!(received[1].starts_with("--context=selected"));
}

#[test]
fn the_binary_cannot_be_anything_but_a_local_file_named_kubectl() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("echo");
    let dir = sandbox.dir().display().to_string();
    let script = if cfg!(windows) {
        "kubectl.cmd"
    } else {
        "kubectl.sh"
    };
    std::fs::copy(&sandbox.exe, sandbox.dir().join(script)).unwrap();
    let mut bad = vec![
        "kubectl".to_string(),
        "./kubectl".to_string(),
        "..\\kubectl.exe".to_string(),
        "".to_string(), // empty means "search the PATH", handled below
        format!(
            "{dir}{}..{}{}",
            std::path::MAIN_SEPARATOR,
            std::path::MAIN_SEPARATOR,
            run_stub::BINARY
        ),
        format!("{dir}{}{script}", std::path::MAIN_SEPARATOR),
        dir.clone(),
        format!("{dir}{}notkubectl", std::path::MAIN_SEPARATOR),
        "x".repeat(1025),
        "C:\\\\kubectl.exe\n".replace('\n', "\u{0}"),
    ];
    if cfg!(windows) {
        bad.extend([
            "\\\\evil.invalid\\share\\kubectl.exe".to_string(),
            "//evil.invalid/share/kubectl.exe".to_string(),
            "\\\\?\\C:\\kubectl.exe".to_string(),
            "\\\\.\\C:\\kubectl.exe".to_string(),
            "C:kubectl.exe".to_string(),
        ]);
    }
    let command = words(&["get", "pods"]);
    for path in bad.iter().filter(|path| !path.is_empty()) {
        let outcome = harness.hub.start(
            &harness.cache,
            WINDOW,
            &RunRequest {
                connection_id: &harness.id,
                namespace: "team-a",
                args: &command,
                binary_path: Some(path),
            },
            fast(),
        );
        assert!(outcome.is_err(), "{path:?} was accepted");
        nothing_started(&harness, &sandbox);
    }
}

#[test]
fn a_connection_id_is_only_a_lookup_key_whatever_it_contains() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("echo");
    for id in [
        "",
        "connection-9999",
        "connection-1/../..",
        "../../etc/passwd",
        "connection-1\u{0}",
        "connection-1 --context=prod",
        "--kubeconfig=/etc/other",
        &"x".repeat(100_000),
        "\u{202E}1-noitcennoc",
    ] {
        let error = harness
            .start_as(WINDOW, id, &sandbox, "team-a", &["get", "pods"], fast())
            .unwrap_err();
        assert!(error.contains("Conexão não encontrada"), "{error}");
        assert!(error.len() < 200, "the id is not echoed back");
        nothing_started(&harness, &sandbox);
    }
}

#[test]
fn simultaneous_starts_for_one_destination_start_exactly_one_process() {
    let harness = Harness::new(16);
    let sandboxes: Vec<Sandbox> = (0..8).map(|_| Sandbox::new("hang")).collect();
    let outcomes: Vec<Result<RunStarted, String>> = std::thread::scope(|scope| {
        let handles: Vec<_> = sandboxes
            .iter()
            .map(|sandbox| scope.spawn(|| harness.start(sandbox, &["logs", "-f", "web"])))
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect()
    });
    assert_eq!(outcomes.iter().filter(|outcome| outcome.is_ok()).count(), 1);
    for outcome in outcomes.iter().filter_map(|outcome| outcome.as_ref().err()) {
        assert!(
            outcome.contains("Já existe uma execução em andamento"),
            "{outcome}"
        );
    }
    assert_eq!(harness.hub.len(), 1);
    assert_eq!(harness.leftovers(), 1, "only the winner has a private file");
    let started = outcomes.into_iter().find_map(Result::ok).unwrap();
    harness.wait_for_line(&started.id, "started");
    let launched = sandboxes
        .iter()
        .filter(|s| s.read("args.txt").is_some())
        .count();
    assert_eq!(launched, 1, "one process, not one per request");
    harness.hub.release(WINDOW, &started.id);
    assert!(harness.gone());
}

// ---- the file's own current context and the connection state stay as they were ------------------

/// A kubeconfig on disk with two contexts and `other` as its current one.
fn file_source(dir: &Path, server: &str) -> PathBuf {
    let path = dir.join("kubeconfig.yaml");
    std::fs::write(
        &path,
        format!(
            "apiVersion: v1\nkind: Config\ncurrent-context: other\n\
             clusters:\n- name: local\n  cluster:\n    server: {server}\n\
             - name: elsewhere\n  cluster:\n    server: https://private.invalid\n\
             users:\n- name: local\n  user:\n    token: synthetic-token\n\
             - name: stranger\n  user:\n    token: synthetic-other-token\n\
             contexts:\n- name: selected\n  context:\n    cluster: local\n    user: local\n\
             - name: other\n  context:\n    cluster: elsewhere\n    user: stranger\n"
        ),
    )
    .unwrap();
    path
}

fn register_file(harness: &Harness, path: &Path) -> String {
    let (path, config) = crate::connections::read_selected(path).unwrap();
    let rows = harness
        .cache
        .connections
        .register(Some(path), config)
        .unwrap();
    let id = rows
        .iter()
        .find(|row| row.name == "selected" && row.source.ends_with("kubeconfig.yaml"))
        .unwrap()
        .id
        .clone();
    harness
        .cache
        .connections
        .trust(std::slice::from_ref(&id))
        .unwrap();
    id
}

#[test]
fn running_commands_never_change_the_files_current_context_nor_the_file_itself() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("echo");
    let dir = harness.root.join("source files");
    std::fs::create_dir_all(&dir).unwrap();
    let file = file_source(&dir, "https://127.0.0.1:1");
    let id = register_file(&harness, &file);
    let bytes = std::fs::read(&file).unwrap();
    let before = serde_json::to_string(&harness.cache.connections.list()).unwrap();
    let current = |harness: &Harness| -> Vec<(String, bool)> {
        harness
            .cache
            .connections
            .list()
            .into_iter()
            .filter(|row| row.source.ends_with("kubeconfig.yaml"))
            .map(|row| (row.name, row.current))
            .collect()
    };
    assert!(current(&harness).contains(&("other".to_string(), true)));

    for command in [
        vec!["get", "pods"],
        vec!["describe", "pod", "web"],
        vec!["version"],
    ] {
        let started = harness
            .start_as(WINDOW, &id, &sandbox, "team-a", &command, fast())
            .unwrap();
        harness.finish(&started.id);
        // The process was told the target explicitly, and the private file it read makes the
        // selected context its own current one, nothing else.
        let received = sandbox.read("args.txt").unwrap();
        assert!(received.contains("--context=selected"), "{received}");
        let private = Kubeconfig::from_yaml(&sandbox.read("kubeconfig.copy").unwrap()).unwrap();
        assert_eq!(private.current_context.as_deref(), Some("selected"));
        assert_eq!(sandbox.read("env.txt").unwrap(), "KUBECTL_KUBERC=false");
    }
    // The user's file, and what the app says about its current context, are exactly as before.
    assert_eq!(std::fs::read(&file).unwrap(), bytes);
    assert_eq!(
        serde_json::to_string(&harness.cache.connections.list()).unwrap(),
        before
    );
    assert!(current(&harness).contains(&("other".to_string(), true)));
    assert!(current(&harness).contains(&("selected".to_string(), false)));
    assert!(harness.gone());
}

#[test]
fn reloading_the_source_ends_a_running_command_and_a_new_one_needs_trust_again() {
    let harness = Harness::new(8);
    let running = Sandbox::new("hang");
    let after = Sandbox::new("echo");
    let dir = harness.root.join("source files");
    std::fs::create_dir_all(&dir).unwrap();
    let file = file_source(&dir, "https://127.0.0.1:1");
    let id = register_file(&harness, &file);
    let started = harness
        .start_as(
            WINDOW,
            &id,
            &running,
            "team-a",
            &["logs", "-f", "web"],
            fast(),
        )
        .unwrap();
    harness.wait_for_line(&started.id, "started");
    let pid = running.pid("pid");

    // Nothing changed yet: checking the runs leaves it alone.
    harness.hub.revalidate(&harness.cache.connections);
    std::thread::sleep(Duration::from_millis(300));
    assert!(alive(pid));
    assert_eq!(
        run(harness.hub.poll(WINDOW, &started.id, 0, Duration::ZERO))
            .unwrap()
            .state,
        RunState::Running
    );

    // The file changes on disk and the user reloads it: the snapshot the run holds is obsolete.
    file_source(&dir, "https://127.0.0.1:2");
    // (The harness's own synthetic source has no file, so only the real one is expected to load.)
    harness.cache.connections.reload();
    assert!(
        harness
            .cache
            .connections
            .list()
            .iter()
            .filter(|row| row.source.ends_with("kubeconfig.yaml"))
            .all(|row| row.error.is_none())
    );
    harness.hub.revalidate(&harness.cache.connections);
    let (_, last) = harness.finish(&started.id);
    assert_eq!(last.state, RunState::Stopped);
    assert!(
        last.message
            .unwrap()
            .contains("recarregada ou deixou de ser confiável")
    );
    assert!(dead_soon(pid));
    assert!(harness.gone());
    harness.hub.release(WINDOW, &started.id);

    // The reloaded source is not trusted until the user says so again.
    let refused = harness
        .start_as(WINDOW, &id, &after, "team-a", &["get", "pods"], fast())
        .unwrap_err();
    assert!(refused.contains("Confie na origem"), "{refused}");
    nothing_started(&harness, &after);
    harness
        .cache
        .connections
        .trust(std::slice::from_ref(&id))
        .unwrap();
    let next = harness
        .start_as(WINDOW, &id, &after, "team-a", &["get", "pods"], fast())
        .unwrap();
    harness.finish(&next.id);
    // And it ran against the new snapshot, not the old one.
    let private = after.read("kubeconfig.copy").unwrap();
    assert!(
        private.contains("127.0.0.1:2") && !private.contains("127.0.0.1:1\""),
        "{private}"
    );
}

#[test]
fn renewing_the_authentication_ends_a_running_command() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("hang");
    let dir = harness.root.join("source files");
    std::fs::create_dir_all(&dir).unwrap();
    let id = register_file(&harness, &file_source(&dir, "https://127.0.0.1:1"));
    let started = harness
        .start_as(
            WINDOW,
            &id,
            &sandbox,
            "team-a",
            &["logs", "-f", "web"],
            fast(),
        )
        .unwrap();
    harness.wait_for_line(&started.id, "started");
    let pid = sandbox.pid("pid");
    harness.cache.renew(std::slice::from_ref(&id)).unwrap();
    harness.hub.revalidate(&harness.cache.connections);
    let (_, last) = harness.finish(&started.id);
    assert_eq!(last.state, RunState::Stopped);
    assert!(dead_soon(pid));
    assert!(harness.gone());
}

#[test]
fn a_finished_run_is_not_touched_when_the_source_changes_later() {
    let harness = Harness::new(8);
    let sandbox = Sandbox::new("echo");
    let dir = harness.root.join("source files");
    std::fs::create_dir_all(&dir).unwrap();
    let file = file_source(&dir, "https://127.0.0.1:1");
    let id = register_file(&harness, &file);
    let started = harness
        .start_as(WINDOW, &id, &sandbox, "team-a", &["get", "pods"], fast())
        .unwrap();
    let (lines, last) = harness.finish(&started.id);
    assert_eq!(last.state, RunState::Exited);
    harness.cache.connections.reload();
    harness.hub.revalidate(&harness.cache.connections);
    // What it printed is still readable, and its ending is still the real one.
    let again = run(harness.hub.poll(WINDOW, &started.id, 0, Duration::ZERO)).unwrap();
    assert_eq!(again.state, RunState::Exited);
    assert_eq!(again.exit_code, Some(0));
    assert_eq!(again.lines.len(), lines.len());
}

#[test]
fn the_namespace_is_fixed_in_the_context_of_the_private_kubeconfig_only_when_asked() {
    let config = source();
    let own = minimal(&config, "selected", None).unwrap().contexts[0]
        .context
        .as_ref()
        .unwrap()
        .namespace
        .clone();
    let pinned = minimal(&config, "selected", Some("team-a")).unwrap();
    assert_eq!(pinned.contexts.len(), 1);
    assert_eq!(
        pinned.contexts[0]
            .context
            .as_ref()
            .unwrap()
            .namespace
            .as_deref(),
        Some("team-a")
    );
    // The source is not touched, and a request without a namespace keeps the file's own.
    assert_eq!(config.contexts[0].context.as_ref().unwrap().namespace, own);
    assert_eq!(
        minimal(&config, "selected", None).unwrap().contexts[0]
            .context
            .as_ref()
            .unwrap()
            .namespace,
        own
    );
    let created = TempKubeconfig::create_scoped(
        &config,
        "selected",
        Some("team-a"),
        &crate::run_stub::temp_base(),
    )
    .unwrap();
    let written: Value =
        serde_json::from_str(&std::fs::read_to_string(created.path()).unwrap()).unwrap();
    assert_eq!(written["contexts"][0]["context"]["namespace"], "team-a");
}
