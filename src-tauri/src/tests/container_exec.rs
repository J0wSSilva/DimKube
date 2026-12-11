use super::*;
use serde_json::json;

fn pod(changes: Value) -> Value {
    let mut pod = json!({
        "metadata": {"name": "web", "namespace": "team-a", "uid": "uid-1"},
        "spec": {"containers": [{"name": "app"}, {"name": "side"}], "initContainers": [{"name": "setup"}]},
        "status": {"phase": "Running",
            "containerStatuses": [
                {"name": "app", "state": {"running": {"startedAt": "2026-10-27T10:00:00Z"}}},
                {"name": "side", "state": {"waiting": {"reason": "CrashLoopBackOff\u{7}"}}}],
            "initContainerStatuses": [{"name": "setup", "state": {"terminated": {"reason": "Completed"}}}]},
    });
    for (key, value) in changes.as_object().unwrap() {
        pod[key] = value.clone();
    }
    pod
}

#[test]
fn a_running_container_of_a_running_pod_can_be_entered() {
    assert_eq!(check_pod(&pod(json!({})), "app"), Ok(()));
}

#[test]
fn what_cannot_be_entered_is_said_with_the_reason() {
    let cases: Vec<(Value, &str, &str)> = vec![
        (
            pod(json!({"metadata": {"name": "web", "deletionTimestamp": "2026-10-27T10:00:00Z"}})),
            "app",
            "sendo excluído",
        ),
        (
            pod(json!({"spec": {"os": {"name": "windows"}, "containers": [{"name": "app"}]}})),
            "app",
            "Windows",
        ),
        (
            pod(json!({"status": {"phase": "Pending"}})),
            "app",
            "fase Pending",
        ),
        (
            pod(json!({"status": {"phase": "Succeeded"}})),
            "app",
            "fase Succeeded",
        ),
        (
            pod(json!({"status": {"phase": "Failed"}})),
            "app",
            "fase Failed",
        ),
        (pod(json!({"status": {}})), "app", "fase desconhecida"),
        (pod(json!({})), "ghost", "não existe neste Pod"),
        // An init container that has finished is declared but there is nothing left to enter.
        (
            pod(json!({})),
            "setup",
            "de inicialização não está em execução (terminado: Completed)",
        ),
        (pod(json!({})), "side", "aguardando: CrashLoopBackOff"),
        (
            pod(json!({"status": {"phase": "Running", "containerStatuses": [
                {"name": "app", "state": {"terminated": {"reason": "OOMKilled"}}}]}})),
            "app",
            "terminado: OOMKilled",
        ),
        (
            pod(json!({"status": {"phase": "Running", "containerStatuses": [
                {"name": "app", "state": {}}]}})),
            "app",
            "sem estado",
        ),
        (
            pod(json!({"status": {"phase": "Running", "containerStatuses": []}})),
            "app",
            "ainda não tem estado",
        ),
        (
            pod(json!({"status": {"phase": "Running"}})),
            "app",
            "ainda não tem estado",
        ),
    ];
    for (object, container, expected) in cases {
        let error = check_pod(&object, container).unwrap_err();
        assert!(
            error.contains(expected),
            "{container}: {error} lacks {expected}"
        );
        // The server's text is cleaned of control characters.
        assert!(!error.contains('\u{7}'));
    }
}

#[test]
fn an_ephemeral_container_that_runs_can_be_entered() {
    let object = pod(json!({
        "spec": {"containers": [{"name": "app"}], "ephemeralContainers": [{"name": "debug"}]},
        "status": {"phase": "Running", "containerStatuses": [
            {"name": "app", "state": {"running": {}}}],
            "ephemeralContainerStatuses": [{"name": "debug", "state": {"running": {}}}]},
    }));
    assert_eq!(check_pod(&object, "debug"), Ok(()));
}

#[test]
fn the_shells_are_a_closed_list_of_absolute_programs() {
    for (id, first) in [
        ("auto", "/bin/sh"),
        ("sh", "/bin/sh"),
        ("bash", "/bin/bash"),
        ("ash", "/bin/ash"),
    ] {
        let argv = shell_argv(id).unwrap();
        assert_eq!(argv[0], first, "{id}");
    }
    // Automatic: bash if the image has it, sh otherwise, decided in the container.
    let auto = shell_argv("auto").unwrap();
    assert_eq!(auto[1], "-c");
    assert!(auto[2].contains("command -v bash") && auto[2].contains("exec sh -i"));
    assert_eq!(shell_argv("sh").unwrap().len(), 1);
    for bad in [
        "",
        "zsh",
        "/bin/sh",
        "sh -c id",
        "AUTO",
        "bash;id",
        "../bin/sh",
    ] {
        assert!(shell_argv(bad).is_none(), "{bad}");
    }
}

#[test]
fn the_environment_kubectl_reads_is_listed_for_removal() {
    let list = scrubbed();
    assert!(
        list.iter()
            .all(|name| name.to_ascii_uppercase().starts_with("KUBE"))
    );
    assert!(
        list.iter()
            .all(|name| name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
    );
}

fn init_pod(phase: &str, state: Value) -> Value {
    pod(json!({
        "spec": {"containers": [{"name": "app"}], "initContainers": [{"name": "setup"}]},
        "status": {"phase": phase,
            "containerStatuses": [{"name": "app", "state": {"waiting": {"reason": "PodInitializing"}}}],
            "initContainerStatuses": [{"name": "setup", "state": state}]},
    }))
}

#[test]
fn an_init_container_that_runs_can_be_entered_while_the_pod_is_still_pending() {
    // While the init container runs the Pod is Pending: the phase that refuses a main container.
    let running = init_pod(
        "Pending",
        json!({"running": {"startedAt": "2026-10-27T10:00:00Z"}}),
    );
    assert_eq!(check_pod(&running, "setup"), Ok(()));
    // An init container that keeps running beside the others (a restartable one): the Pod is Running.
    let sidecar = init_pod("Running", json!({"running": {}}));
    assert_eq!(check_pod(&sidecar, "setup"), Ok(()));
    // The main container of the same Pending Pod is still refused: it has not started.
    let error = check_pod(&running, "app").unwrap_err();
    assert!(error.contains("fase Pending"), "{error}");
}

#[test]
fn an_init_container_that_is_not_running_is_refused_with_the_reason() {
    let cases = [
        (
            "Pending",
            json!({"waiting": {"reason": "PodInitializing"}}),
            "aguardando: PodInitializing",
        ),
        (
            "Pending",
            json!({"terminated": {"reason": "Error\u{7}"}}),
            "terminado: Error",
        ),
        (
            "Running",
            json!({"terminated": {"reason": "Completed"}}),
            "terminado: Completed",
        ),
        ("Pending", json!({}), "sem estado"),
    ];
    for (phase, state, expected) in cases {
        let error = check_pod(&init_pod(phase, state), "setup").unwrap_err();
        assert!(error.contains(expected), "{error} lacks {expected}");
        assert!(error.contains("de inicialização"), "{error}");
        assert!(
            error.contains("só aceita terminal enquanto roda"),
            "{error}"
        );
        assert!(!error.contains('\u{7}'));
    }
    // No status at all yet.
    let mut object = init_pod("Pending", json!({}));
    object["status"]["initContainerStatuses"] = json!([]);
    let error = check_pod(&object, "setup").unwrap_err();
    assert!(
        error.contains("de inicialização ainda não tem estado"),
        "{error}"
    );
    // A Pending Pod is only enterable through an init container; Succeeded and Failed never.
    for phase in ["Succeeded", "Failed", "Unknown"] {
        let error = check_pod(&init_pod(phase, json!({"running": {}})), "setup").unwrap_err();
        assert!(error.contains(&format!("fase {phase}")), "{error}");
    }
}

#[test]
fn the_status_of_one_list_never_stands_for_a_container_of_another() {
    // A name declared as an init container does not take the state a malformed object lists among
    // the main containers, and the other way round.
    let object = pod(json!({
        "spec": {"containers": [{"name": "app"}], "initContainers": [{"name": "setup"}]},
        "status": {"phase": "Running",
            "containerStatuses": [{"name": "setup", "state": {"running": {}}}],
            "initContainerStatuses": [{"name": "app", "state": {"running": {}}}]},
    }));
    assert!(check_pod(&object, "setup").is_err());
    assert!(check_pod(&object, "app").is_err());
}

fn words(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| item.to_string()).collect()
}

#[test]
fn a_direct_command_is_the_program_and_its_arguments_unchanged() {
    for command in [
        words(&["ls"]),
        words(&["/usr/bin/ls", "-la", "/var/log"]),
        words(&["python3.12", "-c", "import os; print(os.getcwd())"]),
        // Nothing is interpreted: these are plain arguments.
        words(&[
            "echo", "a;b", "&&", "$(id)", "`id`", "*", ">", "x", "|", "y", "%PATH%", "~",
        ]),
        words(&[
            "echo",
            "",
            "  spaced  ",
            "ação",
            r"\\server\share",
            "\"quoted\"",
            "'single'",
        ]),
        words(&["sh", "-c", "exit 3"]),
        words(&["my-tool_1.0+build"]),
    ] {
        assert_eq!(direct_argv(&command).unwrap(), command);
    }
}

#[test]
fn what_is_not_a_valid_direct_command_is_refused_before_anything_starts() {
    let long_word = "x".repeat(1025);
    let too_long_program = "p".repeat(256);
    let many: Vec<String> = std::iter::once("ls".to_string())
        .chain((0..32).map(|n| n.to_string()))
        .collect();
    let big: Vec<String> = std::iter::once("ls".to_string())
        .chain((0..9).map(|_| "y".repeat(1000)))
        .collect();
    let cases: Vec<(Vec<String>, &str)> = vec![
        (vec![], "Informe o programa"),
        (words(&[""]), "O programa deve ser"),
        (words(&["ls -la"]), "O programa deve ser"),
        (words(&["ls;id"]), "O programa deve ser"),
        (words(&["-rf"]), "O programa deve ser"),
        (words(&["--help"]), "O programa deve ser"),
        (words(&["./run"]), "O programa deve ser"),
        (words(&["bin/run"]), "O programa deve ser"),
        (words(&["/bin/../etc/passwd"]), "O programa deve ser"),
        (words(&["$(id)"]), "O programa deve ser"),
        (words(&["ação"]), "O programa deve ser"),
        (words(&["ls\n"]), "O programa deve ser"),
        (words(&[&too_long_program]), "O programa deve ser"),
        (words(&["ls", "a\nb"]), "caracteres de controle"),
        (words(&["ls", "a\u{0}b"]), "caracteres de controle"),
        (words(&["ls", "a\tb"]), "caracteres de controle"),
        (words(&["ls", "a\u{1b}[31m"]), "caracteres de controle"),
        (words(&["ls", "a\u{202e}b"]), "caracteres de controle"),
        (words(&["ls", "a\u{2066}b"]), "caracteres de controle"),
        (words(&["ls", &long_word]), "passa de 1024 bytes"),
        (many, "palavras demais"),
        (big, "passa de 8192 bytes"),
    ];
    for (command, expected) in cases {
        let error = direct_argv(&command).unwrap_err();
        assert!(
            error.contains(expected),
            "{command:?}: {error} lacks {expected}"
        );
    }
    // The edges: 32 words and a 1024-byte word are accepted.
    let edge: Vec<String> = std::iter::once("ls".to_string())
        .chain((0..31).map(|_| "z".to_string()))
        .collect();
    assert_eq!(direct_argv(&edge).unwrap().len(), 32);
    assert!(direct_argv(&words(&["ls", &"x".repeat(1024)])).is_ok());
}

#[test]
fn the_direct_option_is_not_one_of_the_shells() {
    assert!(shell_argv(DIRECT).is_none());
}

#[test]
fn the_screen_and_the_backend_agree_on_which_commands_are_valid() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/exec-command.json"
    ))
    .unwrap();
    let cases = fixture["cases"].as_array().unwrap();
    assert!(cases.len() >= 20);
    for case in cases {
        let command: Vec<String> = case["words"]
            .as_array()
            .unwrap()
            .iter()
            .map(|word| word.as_str().unwrap().to_string())
            .collect();
        assert_eq!(
            direct_argv(&command).is_ok(),
            case["valid"].as_bool().unwrap(),
            "{}",
            case["name"]
        );
    }
}
