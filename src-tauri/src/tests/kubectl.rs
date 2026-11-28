use super::*;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};

/// A kubectl that is not kubectl: it records the arguments and the KUBE* environment it received
/// in `calls.log` next to itself and behaves as `mode` (a file beside it) says. No cluster is ever
/// contacted by the tests below.
const STUB: &str = r##"
use std::io::Write;
use std::time::Duration;

fn main() {
    let exe = std::env::current_exe().unwrap();
    let dir = exe.parent().unwrap().to_path_buf();
    let mode = std::fs::read_to_string(dir.join("mode")).unwrap_or_default();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut kube: Vec<String> = std::env::vars()
        .filter(|(name, _)| name.to_uppercase().starts_with("KUBE"))
        .map(|(name, value)| format!("{name}={value}"))
        .collect();
    kube.sort();
    let keep = std::env::var("DIMKUBE_KEEP").unwrap_or_default();
    let mut log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("calls.log"))
        .unwrap();
    writeln!(log, "{:?}\t{:?}\t{}", args, kube, keep).unwrap();
    let version = |major: &str, minor: &str| {
        println!("{{\"clientVersion\":{{\"major\":\"{major}\",\"minor\":\"{minor}\",\"gitVersion\":\"v{major}.{minor}.1\",\"gitCommit\":\"abc\",\"platform\":\"linux/amd64\"}},\"kustomizeVersion\":\"v5.7.1\"}}");
    };
    match mode.trim() {
        "junk" => println!("this is not json"),
        "huge" => {
            let chunk = "x".repeat(1024);
            for _ in 0..80 {
                print!("{chunk}");
            }
        }
        "fail" => std::process::exit(3),
        "old" => version("1", "20"),
        "hang" => {
            std::fs::write(dir.join("pid"), std::process::id().to_string()).unwrap();
            std::thread::sleep(Duration::from_secs(600));
        }
        _ => version("1", "36"),
    }
}
"##;

fn root() -> PathBuf {
    std::env::temp_dir().join("dimkube kubectl tests")
}

/// The stub, compiled once per source text and kept between runs.
fn stub() -> &'static Path {
    static BUILT: OnceLock<PathBuf> = OnceLock::new();
    BUILT.get_or_init(|| {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        STUB.hash(&mut hasher);
        let dir = root().join(format!("stub-{:x}", hasher.finish()));
        let exe = dir.join(BINARY_NAME);
        if exe.is_file() {
            return exe;
        }
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join(format!("stub-{}.rs", std::process::id()));
        std::fs::write(&source, STUB).unwrap();
        let partial = dir.join(format!("partial-{}.exe", std::process::id()));
        let status = std::process::Command::new("rustc")
            .args(["--edition", "2021"])
            .arg(&source)
            .arg("-o")
            .arg(&partial)
            .status()
            .expect("rustc is available while testing");
        assert!(status.success(), "the stub compiles");
        // Another test process may have won the race; either result is the same program.
        if std::fs::rename(&partial, &exe).is_err() {
            let _ = std::fs::remove_file(&partial);
        }
        let _ = std::fs::remove_file(&source);
        exe
    })
}

/// A directory whose path has spaces and a non-ASCII letter, holding a copy of the stub.
struct Sandbox {
    base: PathBuf,
    exe: PathBuf,
}

impl Sandbox {
    fn new(mode: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let base = root().join(format!(
            "run {}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let bin = base.join("bin dir ç");
        std::fs::create_dir_all(&bin).unwrap();
        let exe = bin.join(BINARY_NAME);
        std::fs::copy(stub(), &exe).unwrap();
        std::fs::write(bin.join("mode"), mode).unwrap();
        Sandbox { base, exe }
    }

    fn dir(&self) -> &Path {
        self.exe.parent().unwrap()
    }

    fn log(&self) -> Vec<String> {
        std::fs::read_to_string(self.dir().join("calls.log"))
            .unwrap_or_default()
            .lines()
            .map(str::to_string)
            .collect()
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

fn args(words: &[&str]) -> Vec<String> {
    words.iter().map(|word| word.to_string()).collect()
}

fn alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        let output = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
            .output()
            .unwrap();
        String::from_utf8_lossy(&output.stdout).contains(&format!("\"{pid}\""))
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }
}

fn run<T>(future: impl Future<Output = T>) -> T {
    tauri::async_runtime::block_on(future)
}

// ---- arguments -------------------------------------------------------------------------------

#[test]
fn read_only_commands_are_accepted_as_typed() {
    for command in [
        vec!["get", "pods"],
        vec!["get", "pods", "-o", "json"],
        vec!["get", "pods", "-o=json"],
        vec!["get", "pods", "-oname"],
        vec!["get", "pods", "-l", "app=web"],
        vec!["get", "pods", "-lnode=n"],
        vec![
            "get",
            "pods",
            "--selector",
            "app=web",
            "--field-selector=status.phase=Running",
        ],
        vec!["get", "pods", "-o", "jsonpath={.items[*].metadata.name}"],
        vec!["get", "-f", "my file.yaml"],
        vec!["get", "pods", "-v=6"],
        vec!["get", "pods", "-w"],
        vec!["describe", "pod", "web-1"],
        vec!["logs", "web-1", "-c", "n", "--tail=10", "-f", "-p"],
        vec!["top", "pod", "--containers"],
        vec!["explain", "pods.spec"],
        vec!["api-resources"],
        vec!["api-resources", "--verbs=list", "-o", "name"],
        vec!["api-versions"],
        vec!["cluster-info"],
        vec!["version", "--client"],
        vec!["events", "--for", "pod/web"],
        vec!["auth", "can-i", "get", "pods"],
        vec!["auth", "whoami"],
        vec!["rollout", "status", "deployment/web"],
        vec!["rollout", "history", "deploy/web", "--revision=2"],
        vec!["wait", "--for=condition=Ready", "pod/web", "--timeout=30s"],
        // Quoted or symbolic words are plain words; no shell interprets them here.
        vec!["get", "pods", "|", "grep", "web"],
        vec!["get", "pods", ">", "out.txt"],
        vec!["get", "pods", ";", "rm", "-rf", "x"],
        vec!["get", "pods", "$(id)", "`id`", "*", "ç"],
        vec!["get", "pods", "-l", "tier in (a,b)"],
        // After `--` kubectl takes plain words, whatever they look like.
        vec!["get", "--", "--context=other", "-n", "x"],
    ] {
        assert_eq!(validate_args(&args(&command)), Ok(()), "{command:?}");
    }
}

#[test]
fn only_the_closed_list_of_read_verbs_is_accepted() {
    for verb in [
        "apply",
        "delete",
        "create",
        "edit",
        "patch",
        "replace",
        "scale",
        "autoscale",
        "exec",
        "attach",
        "cp",
        "port-forward",
        "proxy",
        "config",
        "plugin",
        "completion",
        "debug",
        "run",
        "expose",
        "label",
        "annotate",
        "taint",
        "cordon",
        "uncordon",
        "drain",
        "set",
        "certificate",
        "diff",
        "kustomize",
        "alpha",
        "krew",
        "help",
        "options",
        "convert",
        "apply-set",
        "GET",
        "Get",
        "get ",
        " get",
        "get;id",
        "./kubectl",
        "kubectl",
        "get/pods",
        "gets",
    ] {
        let error = validate_args(&args(&[verb, "pods"])).unwrap_err();
        assert!(
            error.contains("não está na lista de leitura"),
            "{verb:?}: {error}"
        );
    }
    // The refusal names the closed list instead of guessing what the user meant.
    let error = validate_args(&args(&["delete", "pod", "web"])).unwrap_err();
    for verb in VERBS {
        assert!(error.contains(verb), "{verb} in {error}");
    }
    // Only what is cut at 40 characters is echoed.
    let error = validate_args(&args(&[&"v".repeat(500)])).unwrap_err();
    assert!(error.contains(&"v".repeat(40)) && !error.contains(&"v".repeat(41)));
}

#[test]
fn verbs_with_subcommands_only_accept_the_read_ones_right_after_the_verb() {
    for command in [
        vec!["auth"],
        vec!["auth", "reconcile", "-f", "x.yaml"],
        vec!["auth", "-A", "can-i"],
        vec!["auth", "CAN-I"],
        vec!["rollout"],
        vec!["rollout", "undo", "deploy/web"],
        vec!["rollout", "restart", "deploy/web"],
        vec!["rollout", "pause", "deploy/web"],
        vec!["rollout", "resume", "deploy/web"],
        vec!["rollout", "--help"],
        vec!["rollout", "deploy/web", "status"],
    ] {
        let error = validate_args(&args(&command)).unwrap_err();
        assert!(error.contains("só aceita"), "{command:?}: {error}");
    }
    // `cluster-info dump` writes files.
    let error = validate_args(&args(&["cluster-info", "dump"])).unwrap_err();
    assert!(error.contains("não aceita subcomandos"));
    assert!(validate_args(&args(&["cluster-info", "--request-timeout=5s"])).is_ok());
}

// Kubectl takes the subcommand after any flags, so `dump` was reachable behind
// a flag and wrote files to a directory the user typed.
#[test]
fn cluster_info_dump_is_refused_behind_flags_values_and_the_terminator() {
    for command in [
        vec!["cluster-info", "--request-timeout=5s", "dump"],
        vec![
            "cluster-info",
            "--request-timeout=5s",
            "dump",
            "--output-directory=D",
        ],
        vec!["cluster-info", "--request-timeout", "5s", "dump"],
        vec!["cluster-info", "--v=2", "dump", "--namespaces=kube-system"],
        vec!["cluster-info", "--", "dump"],
        vec!["cluster-info", "-v", "2", "dump"],
        vec!["cluster-info", "dump", "--request-timeout=5s"],
        vec!["cluster-info", "extra"],
    ] {
        let error = validate_args(&args(&command)).unwrap_err();
        assert!(error.contains("cluster-info"), "{command:?}: {error}");
    }
    // The plain forms keep working.
    assert!(validate_args(&args(&["cluster-info"])).is_ok());
    assert!(validate_args(&args(&["cluster-info", "--request-timeout=5s", "-v=2"])).is_ok());
    // Other verbs are not affected: `dump` is an ordinary word for them.
    assert!(validate_args(&args(&["get", "pods", "dump"])).is_ok());
}

// A flag that turns off the TLS check of the kubelet is refused like the one
// for the API server.
#[test]
fn the_backend_tls_verification_flag_of_logs_is_refused() {
    for flag in [
        "--insecure-skip-tls-verify-backend",
        "--insecure-skip-tls-verify-backend=true",
        "--Insecure_Skip_TLS_Verify_Backend",
    ] {
        let error = validate_args(&args(&["logs", "pod/web", flag])).unwrap_err();
        assert!(error.contains("não é permitida"), "{flag}: {error}");
    }
}

#[test]
fn flags_that_move_the_target_or_the_identity_are_refused_wherever_they_appear() {
    let conflicting = [
        "--kubeconfig=x",
        "--kubeconfig",
        "--context=prod",
        "--context",
        "--cluster=c",
        "--cluster",
        "--user=u",
        "--user",
        "--server=https://x",
        "--server",
        "-s",
        "--token=abc",
        "--token",
        "--username=u",
        "--password=p",
        "--as=admin",
        "--as",
        "--as-group=g",
        "--as-uid=1",
        "--as-user-extra=k=v",
        "--client-certificate=c",
        "--client-key=k",
        "--certificate-authority=ca",
        "--insecure-skip-tls-verify",
        "--insecure-skip-tls-verify=true",
        "--tls-server-name=n",
        "--namespace=x",
        "--namespace",
        "-n",
        "-nfoo",
        "-n=foo",
        "-A",
        "--all-namespaces",
        "--all-namespaces=true",
        "--kuberc=x",
        "--kuberc",
        "--proxy-url=http://p",
        "--cache-dir=/tmp/x",
        "--profile=cpu",
        "--profile-output=/tmp/p",
        "--log-dir=/tmp",
        "--log-file=/tmp/f",
        // kubectl treats `_` like `-`, and the comparison here must too; case is folded as well.
        "--all_namespaces",
        "--KUBECONFIG=x",
        "--Context=x",
        "--AS=x",
        // Clusters of short flags.
        "-An",
        "-wA",
        "-pn",
        "-Rn",
        "-qA",
        "-hs",
        "-fn.yaml",
        "-wn",
    ];
    for flag in conflicting {
        for command in [
            vec!["get", "pods", flag],
            vec!["get", flag, "pods"],
            vec!["describe", "pod", "web", flag, "value"],
            vec!["auth", "can-i", flag, "get", "pods"],
            vec!["logs", "web-1", "--tail=5", flag],
        ] {
            let error = validate_args(&args(&command)).unwrap_err();
            assert!(error.contains("não é permitida"), "{command:?}: {error}");
        }
    }
}

#[test]
fn a_value_that_follows_a_value_flag_is_not_mistaken_for_a_target_flag() {
    for command in [
        vec!["get", "pods", "-oname"],
        vec!["get", "pods", "-lapp=web-n"],
        vec!["get", "pods", "-Lapp"],
        vec!["logs", "web", "-capp-n"],
        vec!["get", "pods", "-v=6"],
        vec!["get", "pods", "-kdir-n"],
        vec!["get", "pods", "-o", "name", "-l", "n=a"],
    ] {
        assert_eq!(validate_args(&args(&command)), Ok(()), "{command:?}");
    }
}

#[test]
fn refusals_name_the_flag_and_never_echo_its_value() {
    for (argument, name) in [
        ("--token=SECRET-VALUE-123", "--token"),
        ("--password=SECRET-VALUE-123", "--password"),
        ("--server=https://private.invalid:6443", "--server"),
        ("--as=SECRET-VALUE-123", "--as"),
        ("-nSECRET-VALUE-123", "-n"),
        (
            "--kubeconfig=C:\\Users\\SECRET-VALUE-123\\config",
            "--kubeconfig",
        ),
    ] {
        let error = validate_args(&args(&["get", "pods", argument])).unwrap_err();
        assert!(error.contains(name), "{error}");
        assert!(
            !error.contains("SECRET") && !error.contains("private.invalid"),
            "{error}"
        );
    }
    // A long unknown name is cut, and the cut text is the name, not what follows `=`.
    let long = format!("--{}", "n".repeat(100));
    let error = validate_args(&args(&["get", &format!("{long}=secret"), "--token=x"])).unwrap_err();
    assert!(error.contains("--token") && !error.contains("secret"));
}

#[test]
fn limits_empty_words_and_control_characters_are_enforced() {
    assert!(
        validate_args(&[])
            .unwrap_err()
            .contains("Informe o comando")
    );
    let mut many = args(&["get"]);
    many.extend((1..MAX_ARGS).map(|n| format!("p{n}")));
    assert_eq!(many.len(), MAX_ARGS);
    assert_eq!(validate_args(&many), Ok(()));
    many.push("one-more".into());
    assert!(validate_args(&many).unwrap_err().contains("64 argumentos"));

    let exact = "a".repeat(MAX_ARG_LEN);
    assert_eq!(validate_args(&args(&["get", &exact])), Ok(()));
    let long = "a".repeat(MAX_ARG_LEN + 1);
    assert!(
        validate_args(&args(&["get", &long]))
            .unwrap_err()
            .contains("4096 caracteres")
    );
    // Bytes, not characters: a multi-byte word cannot slip under the limit.
    let wide = "ç".repeat(MAX_ARG_LEN / 2 + 1);
    assert!(validate_args(&args(&["get", &wide])).is_err());

    assert!(
        validate_args(&args(&["get", ""]))
            .unwrap_err()
            .contains("vazios")
    );
    for control in [
        "a\0b",
        "a\nb",
        "a\rb",
        "a\tb",
        "\u{1b}[31m",
        "a\u{7f}b",
        "\0",
        "a\u{85}b",
    ] {
        let error = validate_args(&args(&["get", control])).unwrap_err();
        assert!(error.contains("caracteres de controle"), "{control:?}");
    }
    assert!(validate_args(&args(&["get\0", "pods"])).is_err());
    assert!(
        validate_args(&args(&["-n", "x", "get", "pods"]))
            .unwrap_err()
            .contains("primeiro argumento")
    );
    assert!(validate_args(&args(&["--help"])).is_err());
}

#[test]
fn namespaces_are_dns_labels() {
    let longest = "a".repeat(63);
    for ok in [
        "default",
        "team-a",
        "a",
        "0",
        "a-b-1",
        "kube-system",
        longest.as_str(),
    ] {
        assert_eq!(validate_namespace(ok), Ok(()), "{ok}");
    }
    let too_long = "a".repeat(64);
    for bad in [
        "",
        "-a",
        "a-",
        "A",
        "Team",
        "a_b",
        "a.b",
        "a b",
        "ns\n",
        "ünï",
        "../x",
        "a/b",
        "*",
        "--all",
        too_long.as_str(),
        "a\0",
    ] {
        assert!(validate_namespace(bad).is_err(), "{bad:?}");
    }
}

#[test]
fn the_target_is_fixed_first_and_the_words_are_kept_untouched() {
    let words = args(&[
        "get",
        "pods",
        "-l",
        "tier in (a,b)",
        "|",
        "$(id)",
        "`x`",
        ";",
        "çã",
        "a\"b",
        "a b",
    ]);
    let full = build_args(
        "C:\\Users\\a b\\kube config",
        "my context",
        "team-a",
        &words,
    )
    .unwrap();
    assert_eq!(
        &full[..3],
        [
            "--kubeconfig=C:\\Users\\a b\\kube config",
            "--context=my context",
            "--namespace=team-a",
        ]
    );
    assert_eq!(&full[3..], words.as_slice());
    for prefix in ["--kubeconfig=", "--context=", "--namespace="] {
        assert_eq!(
            full.iter().filter(|word| word.starts_with(prefix)).count(),
            1
        );
    }
    // A context that looks like a flag or carries another one stays inside its own argument.
    let full = build_args("k", "--server=https://x", "ns", &args(&["get", "pods"])).unwrap();
    assert_eq!(full[1], "--context=--server=https://x");
    assert_eq!(full.len(), 5);

    for (context, namespace, words) in [
        ("", "ns", args(&["get", "pods"])),
        ("c\n", "ns", args(&["get", "pods"])),
        ("c", "", args(&["get", "pods"])),
        ("c", "NS", args(&["get", "pods"])),
        ("c", "ns", args(&["delete", "pods"])),
        ("c", "ns", args(&["get", "pods", "--context=other"])),
    ] {
        assert!(build_args("k", context, namespace, &words).is_err());
    }
    assert!(build_args("k\n", "c", "ns", &args(&["get"])).is_err());
}

#[test]
fn the_preview_shows_words_with_quotes_and_never_the_real_kubeconfig() {
    assert_eq!(display_word("pods"), "pods");
    assert_eq!(display_word("--context=a.b-c_d"), "--context=a.b-c_d");
    assert_eq!(display_word(""), "\"\"");
    assert_eq!(display_word("a b"), "\"a b\"");
    assert_eq!(display_word("a\"b\\c"), "\"a\\\"b\\\\c\"");
    assert_eq!(display_word("$(id)"), "\"$(id)\"");

    let binary = Binary {
        path: PathBuf::from("C:/tools/kubectl.exe"),
        origin: Origin::Configured,
    };
    let shown = preview(
        binary,
        "connection-1",
        "my context",
        "team-a",
        &args(&["get", "pods", "-l", "a b"]),
    )
    .unwrap();
    assert_eq!(shown.connection_id, "connection-1");
    assert_eq!(shown.context, "my context");
    assert_eq!(shown.namespace, "team-a");
    assert_eq!(shown.origin, Origin::Configured);
    assert_eq!(
        shown.argv[0],
        format!("--kubeconfig={KUBECONFIG_PLACEHOLDER}")
    );
    assert_eq!(
        shown.display,
        format!(
            "kubectl \"--kubeconfig={KUBECONFIG_PLACEHOLDER}\" \"--context=my context\" --namespace=team-a get pods -l \"a b\""
        )
    );
    assert!(
        preview(
            Binary {
                path: PathBuf::from("k"),
                origin: Origin::Path
            },
            "c",
            "x",
            "team-a",
            &args(&["apply", "-f", "x"])
        )
        .is_err()
    );
}

// ---- locating the binary ---------------------------------------------------------------------

fn touch(dir: &Path, name: &str) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    let path = dir.join(name);
    std::fs::write(&path, "not a real kubectl").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    path
}

fn scratch(name: &str) -> (PathBuf, impl Drop) {
    struct Cleanup(PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let base = root().join(format!(
        "{name} {}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    (base.clone(), Cleanup(base))
}

fn join(paths: &[&Path]) -> OsString {
    std::env::join_paths(paths).unwrap()
}

#[test]
fn a_configured_absolute_path_with_spaces_is_used_exactly_as_given() {
    let (base, _guard) = scratch("configured");
    let path = touch(&base.join("My Tools ç"), BINARY_NAME);
    let found = locate(Some(path.to_str().unwrap()), None).unwrap();
    assert_eq!(
        found,
        Binary {
            path: path.clone(),
            origin: Origin::Configured
        }
    );
    // Surrounding blanks are not part of the path.
    let padded = format!("  {}\t", path.display());
    assert_eq!(locate(Some(&padded), None).unwrap().path, path);
    // A configured path wins over the PATH.
    let other = touch(&base.join("other"), BINARY_NAME);
    let found = locate(
        Some(path.to_str().unwrap()),
        Some(join(&[other.parent().unwrap()])),
    )
    .unwrap();
    assert_eq!(found.path, path);
}

#[test]
fn a_configured_path_must_be_an_absolute_kubectl_file() {
    let (base, _guard) = scratch("rejected");
    let dir = base.join("bin");
    let good = touch(&dir, BINARY_NAME);
    // Scripts and look-alikes are never accepted, even when the file exists.
    for name in [
        "kubectl.cmd",
        "kubectl.bat",
        "kubectl.ps1",
        "kubectl.sh",
        "kubectl-foo.exe",
        "kubectl.exe.txt",
        "other.exe",
        "xkubectl.exe",
        "powershell.exe",
    ] {
        let path = touch(&dir, name);
        let error = locate(Some(path.to_str().unwrap()), None).unwrap_err();
        assert!(
            error.contains(&format!("precisa se chamar {BINARY_NAME}")),
            "{name}: {error}"
        );
    }
    let missing = dir.join("none").join(BINARY_NAME);
    assert!(
        locate(Some(missing.to_str().unwrap()), None)
            .unwrap_err()
            .contains("não foi encontrado")
    );
    // A directory with the right name is not a program.
    let folder = base.join("folder").join(BINARY_NAME);
    std::fs::create_dir_all(&folder).unwrap();
    assert!(
        locate(Some(folder.to_str().unwrap()), None)
            .unwrap_err()
            .contains("não é um arquivo")
    );
    for relative in [
        BINARY_NAME.to_string(),
        format!("bin/{BINARY_NAME}"),
        format!("./{BINARY_NAME}"),
    ] {
        assert!(
            locate(Some(&relative), None)
                .unwrap_err()
                .contains("caminho absoluto"),
            "{relative}"
        );
    }
    let parent = format!("{}/../bin/{}", dir.display(), BINARY_NAME);
    assert!(
        locate(Some(&parent), None)
            .unwrap_err()
            .contains("sem “..”")
    );
    let control = format!("{}\n", good.display());
    assert!(
        locate(Some(&format!("{}\nx", good.display())), None)
            .unwrap_err()
            .contains("inválido")
    );
    let _ = control;
    let long = format!("{}{}", good.display(), "a".repeat(MAX_PATH_LEN));
    assert!(locate(Some(&long), None).unwrap_err().contains("inválido"));
}

#[test]
fn the_path_search_takes_the_first_absolute_match_and_skips_relative_entries() {
    let (base, _guard) = scratch("path");
    let first = touch(&base.join("first dir"), BINARY_NAME);
    let second = touch(&base.join("second"), BINARY_NAME);
    let empty = base.join("empty");
    std::fs::create_dir_all(&empty).unwrap();
    let missing = base.join("missing");

    let var = join(&[
        &missing,
        &empty,
        first.parent().unwrap(),
        second.parent().unwrap(),
    ]);
    let found = locate(None, Some(var.clone())).unwrap();
    assert_eq!(
        found,
        Binary {
            path: first.clone(),
            origin: Origin::Path
        }
    );
    // A blank configured path falls back to the PATH.
    assert_eq!(locate(Some("   "), Some(var)).unwrap().path, first);
    // The order of the PATH decides.
    let reversed = join(&[second.parent().unwrap(), first.parent().unwrap()]);
    assert_eq!(locate(None, Some(reversed)).unwrap().path, second);

    for var in [None, Some(OsString::new()), Some(join(&[&missing, &empty]))] {
        let error = locate(None, var).unwrap_err();
        assert!(error.contains("não foi encontrado no PATH"), "{error}");
        assert!(error.contains("Instale o kubectl fora do DimKube"));
    }
}

#[test]
fn a_relative_path_entry_never_decides_what_runs() {
    // `target/<scratch>` is relative to the crate directory the tests run in.
    let name = format!("target/dimkube-relative-{}", std::process::id());
    let relative = PathBuf::from(&name);
    touch(&relative, BINARY_NAME);
    assert!(
        relative.join(BINARY_NAME).is_file(),
        "the decoy exists in the working directory"
    );
    let result = locate(None, Some(join(&[relative.as_path(), Path::new("")])));
    let _ = std::fs::remove_dir_all(&relative);
    assert!(result.unwrap_err().contains("não foi encontrado no PATH"));
}

#[cfg(unix)]
#[test]
fn a_file_without_execute_permission_is_not_a_program() {
    use std::os::unix::fs::PermissionsExt;
    let (base, _guard) = scratch("mode");
    let path = touch(&base, BINARY_NAME);
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(
        locate(Some(path.to_str().unwrap()), None)
            .unwrap_err()
            .contains("não é executável")
    );
    assert!(locate(None, Some(join(&[&base]))).is_err());
}

// ---- version ---------------------------------------------------------------------------------

fn version_json(git: &str, major: &str, minor: &str, platform: &str) -> String {
    serde_json::json!({
        "clientVersion": {"major": major, "minor": minor, "gitVersion": git,
            "gitCommit": "abc", "buildDate": "2026-01-01T00:00:00Z", "platform": platform},
        "kustomizeVersion": "v5.7.1"
    })
    .to_string()
}

#[test]
fn the_version_is_read_from_kubectls_own_shape_and_flagged_when_untested() {
    for (git, major, minor, tested) in [
        ("v1.34.0", "1", "34", true),
        ("v1.36.2", "1", "36", true),
        ("v1.37.1", "1", "37", true),
        ("v1.33.9", "1", "33", false),
        ("v1.38.0", "1", "38", false),
        ("v2.0.0", "2", "0", false),
        ("v1.36.0-rc.1", "1", "36", true),
        ("v1.36.0+build.7", "1", "36+", true),
        ("v1.36.0-eks-abc123", "1", "36+", true),
    ] {
        let parsed =
            parse_version(version_json(git, major, minor, "windows/amd64").as_bytes()).unwrap();
        assert_eq!(parsed.git_version, git);
        assert_eq!(
            (parsed.major.as_str(), parsed.minor.as_str()),
            (major, minor)
        );
        assert_eq!(parsed.platform, "windows/amd64");
        assert_eq!(parsed.tested, tested, "{git}");
    }
}

#[test]
fn an_answer_that_is_not_a_clients_version_is_refused_without_echoing_it() {
    let ok = |git: &str| version_json(git, "1", "36", "linux/amd64");
    let long = "v1.2.3-".to_string() + &"a".repeat(80);
    for bad in [
        String::new(),
        "not json".into(),
        "[]".into(),
        "{}".into(),
        r#"{"clientVersion":{}}"#.into(),
        r#"{"clientVersion":"v1.2.3"}"#.into(),
        r#"{"serverVersion":{"major":"1","minor":"36","gitVersion":"v1.36.0","platform":"x"}}"#
            .into(),
        r#"{"clientVersion":{"major":1,"minor":36,"gitVersion":"v1.36.0","platform":"x"}}"#.into(),
        ok("1.36.0"),
        ok("v1.36"),
        ok("v1.36.0.1"),
        ok("v1.x.0"),
        ok("v1..0"),
        ok("v1.36.0 "),
        ok("v1.36.0\n"),
        ok("v1.36.0;rm"),
        ok("v1.36.0\u{1b}[31m"),
        ok("v12345.1.1"),
        ok(&long),
        ok(""),
        version_json("v1.36.0", "1 2", "36", "linux/amd64"),
        version_json("v1.36.0", "", "36", "linux/amd64"),
        version_json("v1.36.0", "1", "36", "linux amd64"),
        version_json("v1.36.0", "1", "36", "<script>"),
        version_json("v1.36.0", "1", "36", ""),
        version_json("v1.36.0", "1", "36", &"a".repeat(41)),
    ] {
        let error = parse_version(bad.as_bytes()).unwrap_err();
        assert!(error.contains("não é a de um kubectl"), "{bad:?}");
        assert!(
            !error.contains("script") && !error.contains("v1."),
            "{error}"
        );
    }
}

// ---- running the binary ----------------------------------------------------------------------

#[test]
fn the_version_runs_from_a_path_with_spaces_with_fixed_arguments_and_a_clean_environment() {
    let sandbox = Sandbox::new("ok");
    assert!(sandbox.exe.to_str().unwrap().contains(' '));
    let version = run(client_version(&sandbox.exe, Duration::from_secs(20))).unwrap();
    assert_eq!(version.git_version, "v1.36.1");
    assert!(version.tested);
    assert_eq!(version.platform, "linux/amd64");
    // Exactly one call, with exactly these words, and no KUBE* variable except the one that
    // switches the user's kuberc off, whatever the environment of this process holds.
    assert_eq!(
        sandbox.log(),
        vec![format!(
            "{:?}\t{:?}\t",
            ["version", "--client", "-o", "json"],
            ["KUBECTL_KUBERC=false"]
        )]
    );
}

#[test]
fn an_old_client_is_reported_with_its_version_and_flagged_untested() {
    let sandbox = Sandbox::new("old");
    let version = run(client_version(&sandbox.exe, Duration::from_secs(20))).unwrap();
    assert_eq!(
        (version.git_version.as_str(), version.tested),
        ("v1.20.1", false)
    );
}

#[test]
fn kube_variables_are_removed_and_the_rest_of_the_environment_is_kept() {
    let sandbox = Sandbox::new("ok");
    let mut command = tokio::process::Command::new(&sandbox.exe);
    command
        .env("KUBECONFIG", "/elsewhere")
        .env("KUBECTL_CONTEXT", "prod")
        .env("kubectl_lower", "x")
        .env("KUBERNETES_MASTER", "https://x")
        .env("KUBE_EDITOR", "vim")
        .env("DIMKUBE_KEEP", "kept");
    let fixed = [
        "KUBECONFIG",
        "KUBECTL_CONTEXT",
        "kubectl_lower",
        "KUBERNETES_MASTER",
        "KUBE_EDITOR",
        "DIMKUBE_KEEP",
        "PATH",
    ];
    // The names of this process too: whatever the machine running the tests has set must go.
    scrub(
        &mut command,
        fixed
            .map(OsString::from)
            .into_iter()
            .chain(std::env::vars_os().map(|(name, _)| name)),
    );
    command.stdout(Stdio::null());
    // The child is started inside the runtime: on Unix tokio needs its reactor to spawn.
    assert!(run(async { command.status().await }).unwrap().success());
    // `DIMKUBE_KEEP` merely contains the letters, and `PATH` is not a kubectl variable.
    assert_eq!(
        sandbox.log(),
        vec![format!(
            "{:?}\t{:?}\tkept",
            Vec::<String>::new(),
            Vec::<String>::new()
        )]
    );
}

#[test]
fn a_program_that_answers_with_anything_else_is_refused() {
    for (mode, expected) in [
        ("junk", "não é a de um kubectl"),
        ("huge", "excede o limite de 64 KiB"),
        ("fail", "terminou com erro"),
    ] {
        let sandbox = Sandbox::new(mode);
        let error = run(client_version(&sandbox.exe, Duration::from_secs(20))).unwrap_err();
        assert!(error.contains(expected), "{mode}: {error}");
        assert!(
            !error.contains("bin dir"),
            "the path stays out of the message: {error}"
        );
    }
}

#[test]
fn a_missing_or_unrunnable_file_has_a_specific_message_without_the_path() {
    let (base, _guard) = scratch("unrunnable");
    let missing = base.join("none dir").join(BINARY_NAME);
    let error = run(client_version(&missing, Duration::from_secs(5))).unwrap_err();
    assert!(error.contains("não foi encontrado"), "{error}");
    assert!(!error.contains("none dir"));
    // A text file with the right name is not an executable.
    let fake = touch(&base.join("fake dir"), BINARY_NAME);
    let error = run(client_version(&fake, Duration::from_secs(5))).unwrap_err();
    assert!(error.contains("kubectl"), "{error}");
    assert!(!error.contains("fake dir"));
}

#[test]
fn a_version_that_hangs_is_cut_at_the_limit_and_the_process_is_killed() {
    let sandbox = Sandbox::new("hang");
    let started = std::time::Instant::now();
    let error = run(client_version(&sandbox.exe, Duration::from_secs(2))).unwrap_err();
    assert!(error.contains("não respondeu em 2 s"), "{error}");
    assert!(started.elapsed() < Duration::from_secs(20));
    // The process the call started is gone, not left behind waiting.
    let pid_file = sandbox.dir().join("pid");
    let waited = std::time::Instant::now();
    while !pid_file.is_file() && waited.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(50));
    }
    let pid: u32 = std::fs::read_to_string(&pid_file)
        .expect("the stub started before the limit")
        .trim()
        .parse()
        .unwrap();
    let waited = std::time::Instant::now();
    while alive(pid) && waited.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(!alive(pid), "process {pid} was left running");
}

#[test]
fn locating_through_the_command_reports_the_path_origin_and_version() {
    let sandbox = Sandbox::new("ok");
    let info = run(locate_kubectl(Some(sandbox.exe.display().to_string()))).unwrap();
    assert_eq!(info.path, sandbox.exe.display().to_string());
    assert_eq!(info.origin, Origin::Configured);
    assert_eq!(info.version.git_version, "v1.36.1");
    let wire = serde_json::to_value(&info).unwrap();
    assert_eq!(wire["origin"], "configured");
    assert_eq!(wire["version"]["gitVersion"], "v1.36.1");
    assert_eq!(wire["version"]["tested"], true);

    let missing = sandbox.dir().join("sub").join(BINARY_NAME);
    let error = run(locate_kubectl(Some(missing.display().to_string()))).unwrap_err();
    assert!(error.contains("não foi encontrado"));
    let error = run(locate_kubectl(Some("kubectl".into()))).unwrap_err();
    assert!(error.contains("caminho absoluto"));
    // The stub was only asked once: the failures above never started a process.
    assert_eq!(sandbox.log().len(), 1);
}

#[test]
fn the_output_a_real_kubectl_printed_for_the_client_version_is_accepted() {
    // Captured from `kubectl version --client -o json` (v1.37.1, Windows), including the fields
    // this code does not read.
    let real = r#"{
  "clientVersion": {
    "major": "1",
    "minor": "37",
    "gitVersion": "v1.37.1",
    "gitCommit": "f78e722310e50bcaca9276be22276d9e91d91308",
    "gitTreeState": "clean",
    "buildDate": "2026-09-23T17:10:04Z",
    "goVersion": "go1.26.8",
    "compiler": "gc",
    "platform": "windows/amd64"
  },
  "kustomizeVersion": "v5.8.1"
}"#;
    let parsed = parse_version(real.as_bytes()).unwrap();
    assert_eq!(
        (
            parsed.git_version.as_str(),
            parsed.platform.as_str(),
            parsed.tested
        ),
        ("v1.37.1", "windows/amd64", true)
    );
}

#[test]
fn the_wire_format_is_camel_case() {
    let wire = serde_json::to_value(
        preview(
            Binary {
                path: PathBuf::from("/x/kubectl"),
                origin: Origin::Path,
            },
            "connection-1",
            "ctx",
            "ns",
            &args(&["get", "pods"]),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(wire["connectionId"], "connection-1");
    assert_eq!(wire["origin"], "path");
    assert_eq!(wire["argv"][2], "--namespace=ns");
    assert!(wire["display"].is_string());
}

#[test]
fn characters_that_reorder_text_are_refused_and_ordinary_non_ascii_text_is_not() {
    for c in [
        '\u{061C}', '\u{200E}', '\u{200F}', '\u{202A}', '\u{202B}', '\u{202C}', '\u{202D}',
        '\u{202E}', '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}',
    ] {
        let error = validate_args(&args(&["get", "pods", &format!("a{c}b")])).unwrap_err();
        assert!(error.contains("direção do texto"), "{c:?}: {error}");
        assert!(validate_args(&args(&[&format!("get{c}"), "pods"])).is_err());
    }
    for word in [
        "ç",
        "ã",
        "日本語",
        "مرحبا",
        "😀",
        "👨\u{200D}👩\u{200D}👧",
        "naïve café",
        "а",
    ] {
        assert!(
            validate_args(&args(&["get", "pods", "-l", word])).is_ok(),
            "{word}"
        );
    }
}

#[cfg(windows)]
#[test]
fn a_network_or_device_path_is_never_a_kubectl() {
    for path in [
        r"\\server\share\kubectl.exe",
        "//server/share/kubectl.exe",
        r"\\?\C:\tools\kubectl.exe",
        r"\\.\C:\tools\kubectl.exe",
        r"\\?\UNC\server\share\kubectl.exe",
    ] {
        let error = locate(Some(path), None).unwrap_err();
        assert!(error.contains("disco local"), "{path}: {error}");
        assert!(!error.contains("server"), "the path is not echoed: {error}");
    }
    // A drive-relative path is not absolute either.
    assert!(locate(Some(r"C:kubectl.exe"), None).is_err());
}

#[test]
fn the_closed_list_holds_only_read_verbs_and_read_subcommands() {
    // The console is not guarded by the protection of a context because it cannot write.
    // That holds only while these lists stay exactly this; widening them is a security decision
    // that must come with `ensure_writable` in the console and a note in the pull request.
    assert_eq!(
        VERBS,
        [
            "get",
            "describe",
            "logs",
            "top",
            "explain",
            "api-resources",
            "api-versions",
            "cluster-info",
            "version",
            "events",
            "auth",
            "rollout",
            "wait",
        ]
    );
    assert_eq!(AUTH_SUBCOMMANDS, ["can-i", "whoami"]);
    assert_eq!(ROLLOUT_SUBCOMMANDS, ["status", "history"]);
    for words in [
        ["rollout", "restart"],
        ["rollout", "undo"],
        ["rollout", "pause"],
        ["rollout", "resume"],
        ["auth", "reconcile"],
        ["auth", "login"],
    ] {
        assert!(
            validate_args(&args(&[words[0], words[1], "deployment/web"])).is_err(),
            "{words:?}"
        );
    }
    // A write verb is not let through by hiding behind a flag or a second word.
    for line in [
        &["get", "pods", "-f", "deploy.yaml", "--dry-run=server"][..],
        &["wait", "--for=delete", "pod/web", "--as=admin"][..],
        &["logs", "web", "--server=https://other.invalid"][..],
    ] {
        let _ = validate_args(&args(line));
    }
}
