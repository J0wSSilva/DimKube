//! The console's target comes from a trusted connection held by the backend, never from what the
//! UI sends: an untrusted or unknown connection, an invalid namespace or a forbidden argument
//! produce no command, and previewing leaves every connection untouched.
use super::*;
use crate::kubectl::{self, Origin};

fn binary(tag: &str) -> (PathBuf, PathBuf) {
    let dir = std::env::temp_dir().join(format!(
        "dimkube kubectl connection {tag} {}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(if cfg!(windows) {
        "kubectl.exe"
    } else {
        "kubectl"
    });
    std::fs::write(&path, "not a real kubectl").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    (dir, path)
}

fn words(list: &[&str]) -> Vec<String> {
    list.iter().map(|word| word.to_string()).collect()
}

fn snapshot_of(cache: &ClientCache) -> String {
    serde_json::to_string(&cache.connections.list()).unwrap()
}

#[test]
fn the_preview_uses_the_context_of_the_trusted_connection_and_changes_nothing() {
    let (dir, path) = binary("preview");
    let cache = ClientCache::default();
    let id = register(&cache, "kubectl-a", config("https://127.0.0.1:1"));
    let before = snapshot_of(&cache);
    let configured = path.display().to_string();
    let preview = kubectl::preview_for(
        &cache,
        &id,
        "team-a",
        &words(&["get", "pods", "-o", "json"]),
        Some(&configured),
    )
    .unwrap();
    assert_eq!(preview.connection_id, id);
    assert_eq!(preview.context, "selected");
    assert_eq!(preview.namespace, "team-a");
    assert_eq!(preview.origin, Origin::Configured);
    assert_eq!(preview.path, configured);
    assert_eq!(
        preview.argv[1..],
        [
            "--context=selected",
            "--namespace=team-a",
            "get",
            "pods",
            "-o",
            "json"
        ]
    );
    // Nothing of the server, the token or the kubeconfig contents reaches the preview.
    let wire = serde_json::to_string(&preview).unwrap();
    assert!(!wire.contains("synthetic-token") && !wire.contains("127.0.0.1"));
    // The connection, its trust and the kubeconfig's current context are as they were.
    assert_eq!(snapshot_of(&cache), before);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn unknown_and_untrusted_connections_produce_no_command() {
    let (dir, path) = binary("unknown");
    let configured = path.display().to_string();
    let cache = ClientCache::default();
    let error = kubectl::preview_for(
        &cache,
        "connection-99",
        "default",
        &words(&["get", "pods"]),
        Some(&configured),
    )
    .unwrap_err();
    assert!(error.contains("Conexão não encontrada"), "{error}");

    let rows = cache
        .connections
        .register(
            Some(PathBuf::from("synthetic-untrusted.yaml")),
            config("https://127.0.0.1:1"),
        )
        .unwrap();
    let error = kubectl::preview_for(
        &cache,
        &rows[0].id,
        "default",
        &words(&["get", "pods"]),
        Some(&configured),
    )
    .unwrap_err();
    assert!(error.contains("Confie na origem do kubeconfig"), "{error}");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn the_backend_refuses_what_the_ui_should_not_have_sent() {
    let (dir, path) = binary("refuses");
    let configured = path.display().to_string();
    let cache = ClientCache::default();
    let id = register(&cache, "kubectl-b", config("https://127.0.0.1:1"));
    let preview = |namespace: &str, list: &[&str], binary: Option<&str>| {
        kubectl::preview_for(&cache, &id, namespace, &words(list), binary)
    };
    for (namespace, list) in [
        ("", &["get", "pods"][..]),
        ("Team A", &["get", "pods"]),
        ("default", &["delete", "pod", "web"]),
        ("default", &["get", "pods", "--context=production"]),
        ("default", &["get", "pods", "--kubeconfig", "other"]),
        ("default", &["get", "pods", "-n", "kube-system"]),
        ("default", &["get", "pods", "-A"]),
        ("default", &["get", "pods", "--server=https://x"]),
        ("default", &["get", "pods", "--token=abc"]),
        ("default", &["get", "pods", "--as=system:admin"]),
        ("default", &["exec", "-it", "web", "--", "sh"]),
        ("default", &["config", "use-context", "production"]),
        ("default", &[]),
    ] {
        assert!(
            preview(namespace, list, Some(&configured)).is_err(),
            "{namespace} {list:?}"
        );
    }
    // The connection is fine; a binary that is not there is what fails.
    let missing = dir.join("none").join(if cfg!(windows) {
        "kubectl.exe"
    } else {
        "kubectl"
    });
    let error = preview(
        "default",
        &["get", "pods"],
        Some(&missing.display().to_string()),
    )
    .unwrap_err();
    assert!(error.contains("não foi encontrado"));
    std::fs::remove_dir_all(dir).unwrap();
}
