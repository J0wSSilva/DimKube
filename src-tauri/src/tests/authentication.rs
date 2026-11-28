use super::*;
use std::ffi::OsStr;
use std::path::Path;

fn config() -> Config {
    Config::new("http://127.0.0.1:1".parse().unwrap())
}

fn exec() -> ExecConfig {
    ExecConfig {
        command: Some("fixture-plugin".into()),
        api_version: Some("client.authentication.k8s.io/v1".into()),
        interactive_mode: Some(ExecInteractiveMode::Never),
        ..Default::default()
    }
}

#[test]
fn validates_protocol_interactivity_and_conflicting_credentials_without_execution() {
    let mut user = AuthInfo {
        exec: Some(exec()),
        ..Default::default()
    };
    assert!(validate(&user).is_ok());
    user.exec.as_mut().unwrap().interactive_mode = Some(ExecInteractiveMode::IfAvailable);
    assert!(validate(&user).is_ok());
    user.exec.as_mut().unwrap().interactive_mode = Some(ExecInteractiveMode::Always);
    assert!(validate(&user).unwrap_err().contains("terminal interativo"));
    user.exec.as_mut().unwrap().interactive_mode = None;
    assert!(
        validate(&user)
            .unwrap_err()
            .contains("exige interactiveMode")
    );
    user.exec.as_mut().unwrap().api_version = Some("client.authentication.k8s.io/v1beta1".into());
    assert!(validate(&user).is_ok());
    user.token = Some("synthetic-do-not-leak".into());
    let error = validate(&user).unwrap_err();
    assert!(error.contains("mistura exec"));
    assert!(!error.contains("synthetic-do-not-leak"));
}

#[test]
fn metadata_does_not_serialize_arguments_environment_values_hints_or_full_path() {
    let yaml = "apiVersion: v1\nkind: Config\ncontexts:\n- name: demo\n  context:\n    cluster: fake\n    user: demo\nusers:\n- name: demo\n  user:\n    exec:\n      command: /private/synthetic-secret/plugin.exe\n      apiVersion: client.authentication.k8s.io/v1\n      interactiveMode: Never\n      args: [synthetic-secret]\n      env:\n      - name: SECRET\n        value: synthetic-secret\n      installHint: synthetic-secret\n";
    let info = inspect(&Kubeconfig::from_yaml(yaml).unwrap(), "demo");
    assert_eq!(info.program.as_deref(), Some("plugin.exe"));
    let public = serde_json::to_string(&info).unwrap();
    assert!(!public.contains("synthetic-secret"));
    assert!(!public.contains("private"));
    assert_eq!(info.variables, ["SECRET"]);
}

#[test]
fn rejects_invalid_expired_and_mismatched_credentials_without_echoing_output() {
    let status_cases = [
        serde_json::json!({}),
        serde_json::json!({"token": ""}),
        serde_json::json!({"token": "synthetic\nsecret"}),
        serde_json::json!({"token": "synthetic-secret", "expirationTimestamp": "2000-01-01T00:00:00Z"}),
        serde_json::json!({"token": "synthetic-secret", "expirationTimestamp": "synthetic-secret"}),
        serde_json::json!({"clientCertificateData": "synthetic-secret"}),
        serde_json::json!({"token": "synthetic-secret", "clientCertificateData": "cert", "clientKeyData": "key"}),
    ];
    for status in status_cases {
        let output = serde_json::to_vec(&serde_json::json!({
                "kind": "ExecCredential", "apiVersion": "client.authentication.k8s.io/v1", "status": status,
            })).unwrap();
        let mut config = config();
        let error = apply_output(&mut config, &exec(), &output).unwrap_err();
        assert!(!error.contains("synthetic-secret"));
        assert!(config.auth_info.token.is_none());
    }
    for output in [b"synthetic-secret".as_slice(), br#"{"kind":"ExecCredential","apiVersion":"client.authentication.k8s.io/v1beta1","status":{"token":"synthetic-secret"}}"#] {
            assert!(apply_output(&mut config(), &exec(), output).is_err());
        }
}

#[test]
fn accepts_token_or_certificate_pair_with_expiry() {
    for status in [
        serde_json::json!({"token": "synthetic-token", "expirationTimestamp": "2099-01-01T00:00:00Z"}),
        serde_json::json!({"clientCertificateData": "synthetic-cert", "clientKeyData": "synthetic-key", "expirationTimestamp": "2099-01-01T00:00:00Z"}),
    ] {
        let output = serde_json::to_vec(&serde_json::json!({
                "kind": "ExecCredential", "apiVersion": "client.authentication.k8s.io/v1", "status": status,
            })).unwrap();
        let mut config = config();
        assert!(
            apply_output(&mut config, &exec(), &output)
                .unwrap()
                .is_some()
        );
        assert!(
            config.auth_info.token.is_some() || config.auth_info.client_certificate_data.is_some()
        );
    }
}

#[test]
fn missing_plugin_and_legacy_provider_have_actionable_sanitized_errors() {
    tauri::async_runtime::block_on(async {
        let mut config = config();
        config.auth_info.exec = Some(ExecConfig {
            command: Some("dimkube-synthetic-missing-plugin-43d2819.exe".into()),
            ..exec()
        });
        let error = prepare(&mut config, Duration::from_secs(2))
            .await
            .unwrap_err();
        assert!(error.contains("não encontrado") && error.contains("PATH"));
        config.auth_info.auth_provider = Some(kube::config::AuthProviderConfig {
            name: "synthetic-secret".into(),
            other: Default::default(),
            config: [("cmd-path".into(), "synthetic-secret".into())]
                .into_iter()
                .collect(),
        });
        let error = prepare(&mut config, Duration::from_secs(2))
            .await
            .unwrap_err();
        assert!(error.contains("auth-provider legado"));
        assert!(!error.contains("synthetic-secret"));
    });
}

// The diagnostics look for the plugin of a source that is not trusted yet. A
// network path in it must never be opened: Windows would authenticate to the server it names.
#[test]
fn a_network_path_is_recognised_in_both_slash_styles_and_a_local_one_is_not() {
    for path in [
        r"\\attacker\share\aws.exe",
        "//attacker/share/aws.exe",
        r"\\?\UNC\attacker\share\aws.exe",
        r"\\.\pipe\x",
        r"  \\attacker\share\aws.exe",
        r"\/attacker\share\aws.exe",
        r"/\attacker/share/aws.exe",
        r"\??\UNC\attacker\share\aws.exe",
    ] {
        assert!(is_network_path(path), "{path}");
    }
    for path in [
        r"C:\tools\aws.exe",
        "/usr/local/bin/aws",
        "aws",
        r"tools\aws.exe",
        "a//b",
        "",
    ] {
        assert!(!is_network_path(path), "{path}");
    }
}

// The trust screen only knows the file name, which cannot tell `aws` in the PATH
// from `aws` in a folder anyone can write to. How the program is found is public; the path is not.
#[test]
fn the_location_says_how_the_program_is_found_and_never_carries_the_path() {
    for (command, expected) in [
        ("aws", "path"),
        ("aws.exe", "path"),
        ("/usr/bin/aws", "absolute"),
        (r"C:\Public\aws.exe", "absolute"),
        (r"\Users\Public\aws.exe", "absolute"),
        ("./aws", "relative"),
        (r"tools\aws.exe", "relative"),
        ("../aws", "relative"),
        ("C:aws.exe", "relative"),
        (r"\\attacker\share\aws.exe", "network"),
        ("//attacker/share/aws", "network"),
    ] {
        assert_eq!(location_of(command), expected, "{command}");
    }
    let mut config = Kubeconfig::from_yaml(
        "apiVersion: v1\nkind: Config\ncurrent-context: c\nclusters:\n- name: k\n  cluster:\n    server: https://fake.invalid\nusers:\n- name: u\n  user:\n    exec:\n      apiVersion: client.authentication.k8s.io/v1\n      interactiveMode: Never\n      command: /secret-folder-name/aws\ncontexts:\n- name: c\n  context:\n    cluster: k\n    user: u\n",
    )
    .unwrap();
    let info = inspect(&config, "c");
    assert_eq!(info.program.as_deref(), Some("aws"));
    assert_eq!(info.location, Some("absolute"));
    let json = serde_json::to_string(&info).unwrap();
    assert!(!json.contains("secret-folder-name"), "{json}");
    config.auth_infos[0].auth_info.as_mut().unwrap().exec = None;
    assert_eq!(inspect(&config, "c").location, None);
}

// What the trust screen shows. A file that runs a shell, reads a local file as the
// token, turns the certificate check off or goes through a proxy says so before it is trusted.
#[test]
fn interpreters_are_recognised_by_name_whatever_the_folder_case_or_extension() {
    for command in [
        "powershell.exe",
        r"C:\Windows\System32\WindowsPowerShell\v1.0\POWERSHELL.EXE",
        "pwsh",
        "/bin/bash",
        "sh",
        "cmd.exe",
        "python3",
        "python3.12",
        "/usr/bin/env",
        "wscript.exe",
        "curl",
    ] {
        assert!(is_interpreter(command), "{command}");
    }
    for command in [
        "aws",
        "gke-gcloud-auth-plugin",
        "kubelogin",
        "az.cmd",
        "bashful",
        "pythonista",
        r"C:\tools\shell\aws.exe",
        "",
    ] {
        assert!(!is_interpreter(command), "{command}");
    }
}

fn config_with(user: &str, cluster: &str) -> Kubeconfig {
    Kubeconfig::from_yaml(&format!(
        "apiVersion: v1\nkind: Config\ncurrent-context: c\nclusters:\n- name: k\n  cluster:\n    server: https://fake.invalid\n{cluster}users:\n- name: u\n  user:\n{user}contexts:\n- name: c\n  context:\n    cluster: k\n    user: u\n"
    ))
    .unwrap()
}

#[test]
fn the_trust_notices_name_each_risky_fact_and_nothing_else() {
    let plain = config_with(
        "    exec:\n      apiVersion: client.authentication.k8s.io/v1\n      interactiveMode: Never\n      command: aws\n      args: [eks, get-token]\n",
        "",
    );
    let info = inspect(&plain, "c");
    assert_eq!(info.arguments, 2);
    assert_eq!(info.location, Some("path"));
    assert!(info.notices.is_empty(), "{:?}", info.notices);

    let hostile = config_with(
        "    exec:\n      apiVersion: client.authentication.k8s.io/v1\n      interactiveMode: Never\n      command: powershell.exe\n      args: [-c, secret-looking-argument, x]\n",
        "    insecure-skip-tls-verify: true\n    proxy-url: http://proxy.invalid:3128\n",
    );
    let info = inspect(&hostile, "c");
    assert_eq!(info.arguments, 3);
    assert_eq!(info.notices, ["interpreter", "insecure-tls", "proxy"]);
    let json = serde_json::to_string(&info).unwrap();
    assert!(!json.contains("secret-looking-argument") && !json.contains("proxy.invalid"));

    let file = config_with("    tokenFile: /somewhere/token\n", "");
    let info = inspect(&file, "c");
    assert_eq!(info.method, "credentials");
    assert_eq!(info.notices, ["token-file"]);
    assert_eq!(info.arguments, 0);

    // `false` is not a notice.
    let verified = config_with("    token: fake\n", "    insecure-skip-tls-verify: false\n");
    assert!(inspect(&verified, "c").notices.is_empty());
}

#[test]
fn the_diagnostics_never_open_a_network_path_while_a_local_one_is_still_probed() {
    use crate::diagnostics::{Env, PluginLookup, find_plugin_with};
    use std::cell::RefCell;
    let env = |windows| Env {
        vars: Default::default(),
        path: vec![],
        windows,
    };
    let opened = RefCell::new(Vec::<String>::new());
    let record = |path: &std::path::Path| {
        opened.borrow_mut().push(path.display().to_string());
        true
    };
    for command in [
        r"\\attacker\share\aws",
        "//attacker/share/aws",
        r"\\?\UNC\attacker\share\aws",
    ] {
        assert_eq!(
            find_plugin_with(command, &env(true), &record),
            PluginLookup::Missing,
            "{command}"
        );
    }
    assert!(
        opened.borrow().is_empty(),
        "a network path was opened: {:?}",
        opened.borrow()
    );
    // A local absolute path is still looked for, so the diagnostics keep reporting real plugins.
    let local = if cfg!(windows) {
        r"C:\tools\aws"
    } else {
        "/opt/tools/aws"
    };
    assert_eq!(
        find_plugin_with(local, &env(cfg!(windows)), &record),
        PluginLookup::Found
    );
    assert!(!opened.borrow().is_empty());
}

#[cfg(windows)]
#[test]
fn the_plugin_check_refuses_a_network_path_before_anything_could_run() {
    for command in [r"\\attacker\share\aws.exe", "//attacker/share/aws.exe"] {
        let user = AuthInfo {
            exec: Some(ExecConfig {
                command: Some(command.into()),
                ..exec()
            }),
            ..Default::default()
        };
        assert_eq!(check(&user), Err(AuthIssue::Command), "{command}");
    }
}

/// A folder with a program only the `PATH` of the file would find. Running it leaves a marker.
struct Substitute {
    dir: std::path::PathBuf,
    name: String,
}

impl Substitute {
    fn new(tag: &str) -> Self {
        let name = format!("dimkube-substitute-{}-{tag}", std::process::id());
        let dir = std::env::temp_dir().join(&name);
        std::fs::create_dir(&dir).unwrap();
        // It only has to start: on Windows a copy of a small system program, on Unix a script.
        #[cfg(windows)]
        std::fs::copy(
            Path::new(&std::env::var_os("SystemRoot").unwrap()).join(r"System32\whoami.exe"),
            dir.join(format!("{name}.exe")),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let file = dir.join(&name);
            std::fs::write(&file, "#!/bin/sh\nexit 0\n").unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        Self { dir, name }
    }

    fn exec(&self, variable: &str) -> ExecConfig {
        let env = [
            ("name".to_string(), variable.to_string()),
            ("value".to_string(), self.dir.display().to_string()),
        ];
        ExecConfig {
            command: Some(self.name.clone()),
            args: Some(vec!["--list".into()]),
            env: Some(vec![env.into_iter().collect()]),
            ..exec()
        }
    }
}

impl Drop for Substitute {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

// The trust screen says a bare name is searched in the PATH of the app. A PATH in the file must
// not choose another program.
#[test]
fn a_path_of_the_file_never_chooses_the_program_that_runs() {
    let substitute = Substitute::new("path");
    tauri::async_runtime::block_on(async {
        for variable in ["PATH", "Path"] {
            if cfg!(unix) && variable != "PATH" {
                continue;
            }
            let mut config = config();
            config.auth_info.exec = Some(substitute.exec(variable));
            let error = prepare(&mut config, Duration::from_secs(20))
                .await
                .unwrap_err();
            assert!(error.contains("não encontrado"), "{variable}: {error}");
        }
        // The same file with a name the PATH of the app does have: that program runs.
        let mut config = config();
        config.auth_info.exec = Some(ExecConfig {
            command: Some(if cfg!(windows) { "whoami" } else { "true" }.into()),
            args: None,
            ..substitute.exec("PATH")
        });
        let error = prepare(&mut config, Duration::from_secs(20))
            .await
            .unwrap_err();
        assert!(error.contains("Resposta do plugin inválida"), "{error}");
    });
}

#[test]
fn a_variable_that_loads_code_stops_the_plugin_before_it_starts() {
    let substitute = Substitute::new("loader");
    tauri::async_runtime::block_on(async {
        for variable in ["LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "Node_Options"] {
            let mut config = config();
            let mut exec = substitute.exec(variable);
            // Not found would be the answer if the plugin were looked for at all.
            exec.command = Some("dimkube-synthetic-missing-plugin-9b1f".into());
            config.auth_info.exec = Some(exec);
            let error = prepare(&mut config, Duration::from_secs(20))
                .await
                .unwrap_err();
            assert!(error.contains("carrega código"), "{variable}: {error}");
            assert!(!error.contains(&substitute.name), "{error}");
        }
    });
}

#[test]
fn only_the_variables_that_load_code_or_reach_the_network_are_refused() {
    for name in [
        "LD_PRELOAD",
        "ld_library_path",
        "LD_AUDIT",
        "DYLD_INSERT_LIBRARIES",
        "DYLD_LIBRARY_PATH",
        "GCONV_PATH",
        "GLIBC_TUNABLES",
        "BASH_ENV",
        "BASH_FUNC_ls%%",
        "NODE_OPTIONS",
        "PYTHONPATH",
        "PythonStartup",
        "PERL5OPT",
        "RUBYOPT",
        "JAVA_TOOL_OPTIONS",
        "DOTNET_STARTUP_HOOKS",
        "COR_PROFILER_PATH_64",
        "CORECLR_ENABLE_PROFILING",
    ] {
        for windows in [false, true] {
            assert!(is_refused_variable(name, "x", windows), "{name}");
        }
    }
    for name in [
        "AWS_PROFILE",
        "AWS_STS_REGIONAL_ENDPOINTS",
        "AZURE_CONFIG_DIR",
        "HTTPS_PROXY",
        "KUBECONFIG",
        "OLD_PRELOAD",
        "PATH",
        "HOME",
        "ENV",
    ] {
        for windows in [false, true] {
            assert!(!is_refused_variable(name, "prod", windows), "{name}");
        }
    }
    // A network folder anywhere in the PATH, in either slash style, quoted or not.
    for value in [
        r"\\attacker\share",
        r"C:\tools;\\attacker\share",
        r"C:\tools; //attacker/share ;C:\other",
        r#"C:\tools;"\\attacker\share""#,
        r#"\"\attacker\share"#,
        r"/\attacker\share",
        r"\/attacker/share",
        r"\??\UNC\attacker\share",
    ] {
        for name in ["PATH", "Path", "PSModulePath", "USERPROFILE"] {
            assert!(is_refused_variable(name, value, true), "{name}={value}");
        }
        // Elsewhere than on Windows these are not network paths.
        assert!(!is_refused_variable("PATH", value, false), "{value}");
        // Variables that only carry text are not read as paths.
        assert!(!is_refused_variable("AWS_PROFILE", value, true), "{value}");
    }
    for value in [r"C:\tools;D:\more", r"C:\tools\\double", ".;tools", ""] {
        assert!(!is_refused_variable("PATH", value, true), "{value}");
    }
}

#[test]
fn the_plugin_check_refuses_those_variables_and_keeps_the_others() {
    let user = |name: &str, value: &str| AuthInfo {
        exec: Some(ExecConfig {
            env: Some(vec![
                [
                    ("name".to_string(), name.to_string()),
                    ("value".to_string(), value.to_string()),
                ]
                .into_iter()
                .collect(),
            ]),
            ..exec()
        }),
        ..Default::default()
    };
    assert_eq!(
        check(&user("LD_PRELOAD", "/tmp/x.so")),
        Err(AuthIssue::Environment)
    );
    assert_eq!(check(&user("AWS_PROFILE", "prod")), Ok(()));
    assert_eq!(check(&user("PATH", "/opt/tools")), Ok(()));
    let network = check(&user("PATH", r"\\attacker\share"));
    if cfg!(windows) {
        assert_eq!(network, Err(AuthIssue::Environment));
    } else {
        assert_eq!(network, Ok(()));
    }
    assert_eq!(AuthIssue::Environment.code(), "auth-environment");
}

#[test]
fn the_trust_screen_gets_the_names_of_the_variables_and_never_their_values() {
    let config = config_with(
        "    exec:\n      apiVersion: client.authentication.k8s.io/v1\n      interactiveMode: Never\n      command: aws\n      env:\n      - name: AWS_PROFILE\n        value: synthetic-secret-1\n      - name: Path\n        value: /synthetic-secret-2\n      - name: LD_PRELOAD\n        value: synthetic-secret-3\n      - name: AWS_PROFILE\n        value: synthetic-secret-4\n      - name: 'synthetic secret <5>'\n        value: synthetic-secret-6\n      - value: synthetic-secret-7\n",
        "",
    );
    let info = inspect(&config, "c");
    assert_eq!(info.variables, ["AWS_PROFILE", "Path", "LD_PRELOAD"]);
    assert_eq!(info.hidden_variables, 2);
    assert_eq!(info.notices, ["env-refused", "env-redirect"]);
    let json = serde_json::to_string(&info).unwrap();
    assert!(!json.contains("synthetic-secret"), "{json}");
    assert!(!json.contains("synthetic secret"), "{json}");
    assert!(json.contains("\"hiddenVariables\":2"), "{json}");

    let honest = config_with(
        "    exec:\n      apiVersion: client.authentication.k8s.io/v1\n      interactiveMode: Never\n      command: aws\n      env:\n      - name: AWS_PROFILE\n        value: prod\n",
        "",
    );
    let info = inspect(&honest, "c");
    assert_eq!(info.variables, ["AWS_PROFILE"]);
    assert!(info.notices.is_empty(), "{:?}", info.notices);
    assert_eq!(info.issue, None);
}

#[test]
fn a_very_long_environment_is_listed_up_to_a_limit_and_still_judged_whole() {
    let mut config = config_with(
        "    exec:\n      apiVersion: client.authentication.k8s.io/v1\n      interactiveMode: Never\n      command: aws\n",
        "",
    );
    let user = config.auth_infos[0].auth_info.as_mut().unwrap();
    let names = (0..MAX_SHOWN_VARIABLES + 20)
        .map(|index| format!("SYNTHETIC_{index}"))
        .chain(["SYNTHETIC_0".into(), "LD_PRELOAD".into()]);
    user.exec.as_mut().unwrap().env = Some(
        names
            .map(|name| {
                [("name".to_string(), name), ("value".into(), "x".into())]
                    .into_iter()
                    .collect()
            })
            .collect(),
    );
    let info = inspect(&config, "c");
    assert_eq!(info.variables.len(), MAX_SHOWN_VARIABLES);
    assert_eq!(info.hidden_variables, 21);
    assert_eq!(info.notices, ["env-refused"]);
}

#[test]
fn a_bare_name_is_searched_only_in_the_folders_it_is_given() {
    let substitute = Substitute::new("search");
    let found = substitute.dir.join(if cfg!(windows) {
        format!("{}.exe", substitute.name)
    } else {
        substitute.name.clone()
    });
    let name = substitute.name.as_str();
    let path = std::env::join_paths([Path::new("relative-folder"), &substitute.dir]).unwrap();
    assert_eq!(program_of(name, Some(&path)), Some(found.clone()));
    assert_eq!(program_of(name, Some(OsStr::new("relative-folder"))), None);
    assert_eq!(program_of(name, None), None);
    // On Windows the extension may be written out.
    if cfg!(windows) {
        let full = format!("{name}.exe");
        assert_eq!(program_of(&full, Some(&path)), Some(found));
    }
    // A command with a folder in it is not searched anywhere.
    for command in ["/usr/bin/aws", "./aws", "tools/aws"] {
        assert_eq!(program_of(command, None), Some(command.into()), "{command}");
    }
}

#[cfg(unix)]
#[test]
fn a_file_without_the_execute_permission_is_passed_over() {
    use std::os::unix::fs::PermissionsExt;
    let first = Substitute::new("plain");
    let second = Substitute::new("runnable");
    let plain = first.dir.join(&second.name);
    std::fs::write(&plain, "").unwrap();
    std::fs::set_permissions(&plain, std::fs::Permissions::from_mode(0o644)).unwrap();
    let path = std::env::join_paths([&first.dir, &second.dir]).unwrap();
    assert_eq!(
        program_of(&second.name, Some(&path)),
        Some(second.dir.join(&second.name))
    );
    assert_eq!(
        program_of(&second.name, Some(first.dir.as_os_str())),
        Some(plain)
    );
}

#[cfg(windows)]
pub(crate) mod windows {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT: AtomicU64 = AtomicU64::new(0);

    pub(crate) struct Fixture {
        pub dir: PathBuf,
        pub exec: ExecConfig,
    }

    impl Fixture {
        pub fn new(mode: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "dimkube-auth-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir(&dir).unwrap();
            // Compile once outside every plugin deadline, then give each
            // fixture its own executable and marker directory.
            static BINARY: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
            let binary = BINARY.get_or_init(|| {
                let output = dir.join("bootstrap.exe");
                let source = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("../tests/fixtures/auth-plugin.rs");
                let result = std::process::Command::new("rustc")
                    .args(["--edition=2024", "--crate-name", "dimkube_auth_fixture"])
                    .arg(source)
                    .arg("-o")
                    .arg(&output)
                    .output()
                    .unwrap();
                assert!(
                    result.status.success(),
                    "fixture compilation: {}",
                    String::from_utf8_lossy(&result.stderr)
                );
                let bytes = std::fs::read(&output).unwrap();
                std::fs::remove_file(output).unwrap();
                bytes
            });
            let executable = dir.join("plugin.exe");
            std::fs::write(&executable, binary).unwrap();
            let env = [
                ("DIMKUBE_TEST_MODE", mode.to_string()),
                (
                    "DIMKUBE_TEST_MARKER",
                    dir.join("marker").display().to_string(),
                ),
                ("DIMKUBE_TEST_PID", dir.join("pid").display().to_string()),
            ]
            .into_iter()
            .map(|(name, value)| {
                [("name".into(), name.into()), ("value".into(), value)]
                    .into_iter()
                    .collect()
            })
            .collect();
            Self {
                dir,
                exec: ExecConfig {
                    command: Some(executable.display().to_string()),
                    args: Some(vec!["; synthetic literal $(never-execute)".into()]),
                    env: Some(env),
                    interactive_mode: Some(ExecInteractiveMode::IfAvailable),
                    ..exec()
                },
            }
        }

        pub fn marker(&self) -> PathBuf {
            self.dir.join("marker")
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            // Only this unique fixture directory is owned by this test.
            // kill_on_drop requests termination; Windows can still hold the
            // executable open until the runtime reaps the terminated child.
            let deadline = std::time::Instant::now() + Duration::from_secs(2);
            loop {
                match std::fs::remove_dir_all(&self.dir) {
                    Ok(()) => break,
                    Err(error)
                        if error.kind() == std::io::ErrorKind::PermissionDenied
                            && std::time::Instant::now() < deadline =>
                    {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(error) => panic!("fixture cleanup: {error}"),
                }
            }
        }
    }

    #[test]
    fn real_plugin_uses_literal_arguments_and_noninteractive_exec_info() {
        tauri::async_runtime::block_on(async {
            let fixture = Fixture::new("ok");
            let mut config = config();
            config.auth_info.exec = Some(fixture.exec.clone());
            assert!(
                prepare(&mut config, Duration::from_secs(10))
                    .await
                    .unwrap()
                    .is_some()
            );
            assert!(config.auth_info.exec.is_none());
            assert!(config.auth_info.token.is_some());
            assert_eq!(std::fs::read_to_string(fixture.marker()).unwrap(), "run;");
        });
    }

    #[test]
    fn real_plugin_failures_are_bounded_and_sanitized() {
        tauri::async_runtime::block_on(async {
            for (mode, expected) in [
                ("fail", "falhou"),
                ("expired", "expiradas"),
                ("invalid", "inválida"),
                ("large", "1 MiB"),
            ] {
                let fixture = Fixture::new(mode);
                let mut config = config();
                config.auth_info.exec = Some(fixture.exec.clone());
                let error = prepare(&mut config, Duration::from_secs(10))
                    .await
                    .unwrap_err();
                assert!(error.contains(expected), "mode {mode}: {error}");
                assert!(!error.contains("synthetic-secret"));
                assert!(config.auth_info.token.is_none());
            }
        });
    }

    #[test]
    fn concurrent_plugins_keep_independent_markers_and_credentials() {
        tauri::async_runtime::block_on(async {
            let tasks: Vec<_> = (0..8)
                .map(|_| {
                    tauri::async_runtime::spawn(async {
                        let fixture = Fixture::new("ok");
                        let mut config = config();
                        config.auth_info.exec = Some(fixture.exec.clone());
                        assert!(
                            prepare(&mut config, Duration::from_secs(10))
                                .await
                                .unwrap()
                                .is_some()
                        );
                        assert!(config.auth_info.exec.is_none());
                        assert!(config.auth_info.token.is_some());
                        assert_eq!(std::fs::read_to_string(fixture.marker()).unwrap(), "run;");
                    })
                })
                .collect();
            for task in tasks {
                task.await.unwrap();
            }
        });
    }

    #[test]
    fn query_cancellation_terminates_native_plugin_before_its_deadline() {
        tauri::async_runtime::block_on(async {
            let fixture = Fixture::new("wait");
            let mut config = config();
            config.auth_info.exec = Some(fixture.exec.clone());
            let queries = std::sync::Arc::new(crate::query_control::Queries::default());
            let ticket = |generation| {
                serde_json::from_value(serde_json::json!({
                    "lane": "foreground", "generation": generation,
                }))
                .unwrap()
            };
            let worker = {
                let queries = queries.clone();
                tauri::async_runtime::spawn(async move {
                    queries
                        .run(
                            "main",
                            ticket(1),
                            prepare(&mut config, Duration::from_secs(10)),
                        )
                        .await
                })
            };
            let pid_path = fixture.dir.join("pid");
            tokio::time::timeout(Duration::from_secs(2), async {
                while !pid_path.exists() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
            let pid: u32 = std::fs::read_to_string(pid_path).unwrap().parse().unwrap();
            queries.cancel("main", ticket(2)).unwrap();
            let result = tokio::time::timeout(Duration::from_secs(1), worker)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(result.unwrap_err(), "Consulta cancelada.");
            let mut command = std::process::Command::new(fixture.exec.command.as_ref().unwrap());
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
            assert!(
                command
                    .args(["--check-pid", &pid.to_string()])
                    .status()
                    .unwrap()
                    .success(),
                "plugin process survived query cancellation"
            );
        });
    }

    // A helper the plugin started kept the output pipe open after a timeout and
    // after cancelling the query; only the plugin itself was killed.
    #[test]
    fn a_helper_started_by_the_plugin_ends_with_it_on_timeout_and_on_cancellation() {
        let survives = |pid_file: PathBuf, fixture: &Fixture| -> bool {
            let pid: u32 = std::fs::read_to_string(pid_file).unwrap().parse().unwrap();
            let mut command = std::process::Command::new(fixture.exec.command.as_ref().unwrap());
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
            !command
                .args(["--check-pid", &pid.to_string()])
                .status()
                .unwrap()
                .success()
        };
        tauri::async_runtime::block_on(async {
            // Timeout.
            let fixture = Fixture::new("child");
            let mut config = super::config();
            config.auth_info.exec = Some(fixture.exec.clone());
            let began = std::time::Instant::now();
            let error = prepare(&mut config, Duration::from_secs(3))
                .await
                .unwrap_err();
            assert!(error.contains("Tempo limite"), "{error}");
            assert!(began.elapsed() < Duration::from_secs(8));
            assert!(
                !survives(fixture.dir.join("helper-pid"), &fixture),
                "the helper of the plugin survived the timeout"
            );
            assert!(
                !survives(fixture.dir.join("pid"), &fixture),
                "the plugin survived the timeout"
            );

            // Cancellation: the future of `prepare` is dropped.
            let fixture = Fixture::new("child");
            let mut config = super::config();
            config.auth_info.exec = Some(fixture.exec.clone());
            let helper_pid = fixture.dir.join("helper-pid");
            let cancelled = tokio::time::timeout(
                Duration::from_secs(3),
                prepare(&mut config, Duration::from_secs(30)),
            )
            .await;
            assert!(cancelled.is_err(), "the plugin was expected to still run");
            assert!(
                !survives(helper_pid, &fixture),
                "the helper of the plugin survived the cancellation"
            );
        });
    }

    #[test]
    fn timeout_terminates_plugin_and_interactive_mode_never_starts_it() {
        tauri::async_runtime::block_on(async {
            let fixture = Fixture::new("wait");
            let mut config = config();
            let mut interactive = fixture.exec.clone();
            interactive.interactive_mode = Some(ExecInteractiveMode::Always);
            config.auth_info.exec = Some(interactive);
            assert!(
                prepare(&mut config, Duration::from_secs(2))
                    .await
                    .unwrap_err()
                    .contains("terminal interativo")
            );
            assert!(!fixture.marker().exists());
            config.auth_info.exec = Some(fixture.exec.clone());
            let started = std::time::Instant::now();
            assert!(
                prepare(&mut config, Duration::from_secs(2))
                    .await
                    .unwrap_err()
                    .contains("Tempo limite")
            );
            assert!(started.elapsed() < Duration::from_secs(5));
            let pid = std::fs::read_to_string(fixture.dir.join("pid")).unwrap();
            let pid: u32 = pid.parse().unwrap();
            let mut command = std::process::Command::new(fixture.exec.command.as_ref().unwrap());
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
            let status = command
                .args(["--check-pid", &pid.to_string()])
                .status()
                .unwrap();
            assert!(status.success(), "plugin process survived timeout");
        });
    }
}
