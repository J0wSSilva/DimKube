use super::*;
use crate::run_stub;
use std::sync::atomic::AtomicU64;

const NOW: u64 = 1_800_000_000;
const DAY: u64 = 24 * 3600;

fn words(list: &[&str]) -> Vec<String> {
    list.iter().map(|word| word.to_string()).collect()
}

/// A file path in a fresh directory with a space in its name.
fn file() -> (PathBuf, PathBuf) {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let dir = run_stub::root().join(format!(
        "store {}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    (dir.join("kubectl-console.json"), dir)
}

fn record(store: &KubectlStore, args: &[&str], at: u64) -> bool {
    store.record("selected", "team-a", &words(args), at)
}

#[test]
fn nothing_is_recorded_or_written_until_the_history_is_turned_on() {
    let (path, dir) = file();
    let store = KubectlStore::open(path.clone(), NOW);
    assert!(!store.view(NOW).history_enabled);
    assert!(!record(&store, &["get", "pods"], NOW));
    assert!(store.view(NOW).history.is_empty());
    assert!(
        !path.exists() && !dir.exists(),
        "no file is created while it is off"
    );
    let view = store.set_history(true, NOW).unwrap();
    assert!(view.history_enabled && view.warning.is_none());
    assert!(path.exists());
    assert!(record(&store, &["get", "pods"], NOW));
    assert_eq!(store.view(NOW).history.len(), 1);
    // Turning it off stops the recording and keeps what was there until it is deleted.
    store.set_history(false, NOW).unwrap();
    assert!(!record(&store, &["get", "nodes"], NOW));
    assert_eq!(store.view(NOW).history.len(), 1);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn an_entry_holds_the_target_and_the_words_and_nothing_else() {
    let (path, dir) = file();
    let store = KubectlStore::open(path.clone(), NOW);
    store.set_history(true, NOW).unwrap();
    assert!(record(&store, &["logs", "web", "--tail=5"], NOW));
    let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    let entry = saved["history"][0].as_object().unwrap();
    let mut keys: Vec<&str> = entry.keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["args", "at", "context", "id", "namespace"]);
    assert_eq!(
        entry["args"],
        serde_json::json!(["logs", "web", "--tail=5"])
    );
    assert_eq!(entry["context"], "selected");
    assert_eq!(entry["namespace"], "team-a");
    let mut top: Vec<&str> = saved
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    top.sort_unstable();
    assert_eq!(top, ["favorites", "history", "historyEnabled", "next"]);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn entries_come_newest_first_repeats_refresh_and_the_oldest_leave_at_the_limit() {
    let store = KubectlStore::default();
    store.set_history(true, NOW).unwrap();
    record(&store, &["get", "pods"], NOW);
    record(&store, &["get", "nodes"], NOW + 1);
    // The same command right after itself is one entry with a fresh time.
    record(&store, &["get", "nodes"], NOW + 2);
    let view = store.view(NOW + 2);
    assert_eq!(view.history.len(), 2);
    assert_eq!(view.history[0].args, words(&["get", "nodes"]));
    assert_eq!(view.history[0].at, NOW + 2);
    // Another target or namespace is another entry.
    store.record("other", "team-a", &words(&["get", "nodes"]), NOW + 3);
    store.record("other", "team-b", &words(&["get", "nodes"]), NOW + 4);
    assert_eq!(store.view(NOW + 4).history.len(), 4);
    for number in 0..150 {
        record(
            &store,
            &["get", "pods", &format!("p{number}")],
            NOW + 10 + number,
        );
    }
    let view = store.view(NOW + 200);
    assert_eq!(view.history.len(), MAX_HISTORY);
    assert_eq!(view.history[0].args.last().unwrap(), "p149");
    assert_eq!(view.history.last().unwrap().args.last().unwrap(), "p50");
    let mut ids: Vec<&str> = view.history.iter().map(|entry| entry.id.as_str()).collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), MAX_HISTORY, "ids are unique");
}

#[test]
fn entries_expire_after_thirty_days() {
    let (path, dir) = file();
    let store = KubectlStore::open(path.clone(), NOW);
    store.set_history(true, NOW).unwrap();
    record(&store, &["get", "pods"], NOW);
    record(&store, &["get", "nodes"], NOW + 20 * DAY);
    assert_eq!(store.view(NOW + 29 * DAY).history.len(), 2);
    let later = store.view(NOW + 31 * DAY);
    assert_eq!(later.history.len(), 1);
    assert_eq!(later.history[0].args, words(&["get", "nodes"]));
    // What expired is also gone from a store opened later from the same file.
    store.delete_history("none", NOW + 31 * DAY).unwrap();
    let reopened = KubectlStore::open(path, NOW + 31 * DAY);
    assert_eq!(reopened.view(NOW + 31 * DAY).history.len(), 1);
    let gone = KubectlStore::open(file().0, NOW);
    assert!(gone.view(NOW).history.is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn one_entry_or_all_of_them_can_be_deleted() {
    let (path, dir) = file();
    let store = KubectlStore::open(path.clone(), NOW);
    store.set_history(true, NOW).unwrap();
    for name in ["pods", "nodes", "services"] {
        record(&store, &["get", name], NOW);
    }
    let view = store.view(NOW);
    let middle = view.history[1].id.clone();
    let view = store.delete_history(&middle, NOW).unwrap();
    assert_eq!(view.history.len(), 2);
    assert!(view.history.iter().all(|entry| entry.id != middle));
    // An id that is not there changes nothing.
    assert_eq!(store.delete_history("h999", NOW).unwrap().history.len(), 2);
    let view = store.clear_history(NOW).unwrap();
    assert!(view.history.is_empty());
    assert!(
        view.history_enabled,
        "clearing does not turn the history off"
    );
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(!text.contains("services") && !text.contains("nodes") && !text.contains("pods"));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn the_saved_file_is_restored_and_a_damaged_one_is_ignored_with_a_fixed_warning() {
    let (path, dir) = file();
    let store = KubectlStore::open(path.clone(), NOW);
    store.set_history(true, NOW).unwrap();
    record(&store, &["get", "pods"], NOW);
    store
        .save_favorite(
            "Pods of an app",
            &words(&["get", "pods", "-l", "app=${app}"]),
            NOW,
        )
        .unwrap();
    let reopened = KubectlStore::open(path.clone(), NOW);
    let view = reopened.view(NOW);
    assert!(view.history_enabled && view.warning.is_none());
    assert_eq!(view.history.len(), 1);
    assert_eq!(view.favorites.len(), 1);
    // New ids do not repeat the old ones.
    record(&reopened, &["get", "nodes"], NOW + 1);
    let ids: Vec<String> = reopened
        .view(NOW + 1)
        .history
        .iter()
        .map(|e| e.id.clone())
        .collect();
    assert_ne!(ids[0], ids[1]);

    for damaged in [&b"not json"[..], b"42", b"{\"history\": 3}", b"\xff\xfe"] {
        std::fs::write(&path, damaged).unwrap();
        let store = KubectlStore::open(path.clone(), NOW);
        let view = store.view(NOW);
        assert_eq!(
            view.warning.as_deref(),
            Some("O arquivo salvo do console estava ilegível e foi ignorado.")
        );
        assert!(view.history.is_empty() && view.favorites.is_empty() && !view.history_enabled);
        // The damaged file is only replaced when something is saved, and then the warning goes.
        assert_eq!(std::fs::read(&path).unwrap(), damaged);
        let view = store.set_history(true, NOW).unwrap();
        assert!(view.warning.is_none() && view.history_enabled);
    }
    std::fs::write(&path, vec![b' '; (MAX_FILE + 1) as usize]).unwrap();
    assert!(KubectlStore::open(path, NOW).view(NOW).warning.is_some());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn what_the_console_would_refuse_is_dropped_from_a_file_edited_by_hand() {
    let (path, dir) = file();
    std::fs::create_dir_all(&dir).unwrap();
    let entry = |id: &str, namespace: &str, args: serde_json::Value, at: u64| serde_json::json!({"id": id, "at": at, "context": "selected", "namespace": namespace, "args": args});
    let file = serde_json::json!({
        "historyEnabled": true,
        "history": [
            entry("h1", "team-a", serde_json::json!(["get", "pods"]), NOW),
            entry("h2", "team-a", serde_json::json!(["delete", "pod", "web"]), NOW),
            entry("h3", "team-a", serde_json::json!(["get", "pods", "--token=synthetic"]), NOW),
            entry("h4", "Bad Namespace", serde_json::json!(["get", "pods"]), NOW),
            entry("h5", "team-a", serde_json::json!(["get", "pods"]), NOW - 40 * DAY),
            entry("", "team-a", serde_json::json!(["get", "pods"]), NOW),
            entry("h7", "team-a", serde_json::json!([]), NOW),
        ],
        "favorites": [
            {"id": "f1", "name": "Pods", "args": ["get", "pods"]},
            {"id": "f2", "name": "Apagar", "args": ["delete", "pod", "${name}"]},
            {"id": "f3", "name": "", "args": ["get", "pods"]},
        ],
        "next": 7
    });
    std::fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
    let view = KubectlStore::open(path, NOW).view(NOW);
    assert_eq!(
        view.history
            .iter()
            .map(|e| e.id.as_str())
            .collect::<Vec<_>>(),
        ["h1"]
    );
    assert_eq!(
        view.favorites
            .iter()
            .map(|f| f.id.as_str())
            .collect::<Vec<_>>(),
        ["f1"]
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_file_that_cannot_be_written_keeps_the_change_in_memory_and_warns() {
    let (path, dir) = file();
    std::fs::create_dir_all(&path).unwrap(); // a directory where the file should be
    let store = KubectlStore::open(path, NOW);
    assert!(
        store.view(NOW).warning.is_some(),
        "a directory is not a readable file"
    );
    let view = store.set_history(true, NOW).unwrap();
    assert!(view.history_enabled);
    assert_eq!(
        view.warning.as_deref(),
        Some("Não foi possível salvar o histórico e os favoritos neste computador.")
    );
    assert!(record(&store, &["get", "pods"], NOW));
    assert_eq!(store.view(NOW).history.len(), 1);
    std::fs::remove_dir_all(dir).unwrap();
}

#[cfg(unix)]
#[test]
fn the_saved_file_is_readable_only_by_the_user() {
    use std::os::unix::fs::PermissionsExt;
    let (path, dir) = file();
    let store = KubectlStore::open(path.clone(), NOW);
    store.set_history(true, NOW).unwrap();
    assert_eq!(
        std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    std::fs::remove_dir_all(dir).unwrap();
}

// ---- favourites --------------------------------------------------------------------------------

#[test]
fn parameters_are_found_in_order_without_repeats_and_other_braces_are_left_alone() {
    let found = |list: &[&str]| parameters(&words(list));
    assert_eq!(found(&["get", "pods"]).unwrap(), Vec::<String>::new());
    assert_eq!(
        found(&[
            "logs",
            "${pod}",
            "-c",
            "${container}",
            "--since=${since}",
            "x${pod}y"
        ])
        .unwrap(),
        ["pod", "container", "since"]
    );
    // jsonpath and go templates use braces too: they are not parameters.
    assert!(
        found(&["get", "pods", "-o", "jsonpath={.items[*].metadata.name}"])
            .unwrap()
            .is_empty()
    );
    assert!(
        found(&["get", "pods", "-o", "go-template={{.metadata.name}}"])
            .unwrap()
            .is_empty()
    );
    for bad in [
        "${}",
        "${Pod}",
        "${1pod}",
        "${po-d}",
        "${pod",
        "${",
        &format!("${{{}}}", "a".repeat(33)),
    ] {
        assert!(found(&["get", bad]).is_err(), "{bad}");
    }
    assert_eq!(
        found(&["get", &format!("${{{}}}", "a".repeat(32))])
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn a_favourite_must_be_a_command_the_console_would_run() {
    let store = KubectlStore::default();
    let save = |name: &str, list: &[&str]| store.save_favorite(name, &words(list), NOW);
    assert!(save("Pods", &["get", "pods"]).is_ok());
    assert!(save("Logs", &["logs", "${pod}", "--tail=${lines}"]).is_ok());
    for (name, list) in [
        ("Delete", vec!["delete", "pod", "${pod}"]),
        ("Exec", vec!["exec", "-it", "${pod}", "--", "sh"]),
        ("Other namespace", vec!["get", "pods", "-n", "${ns}"]),
        ("Target by parameter", vec!["get", "pods", "--context=${c}"]),
        ("Empty", vec![]),
        ("Bad parameter", vec!["get", "${Pod}"]),
        ("Control", vec!["get", "pods\n"]),
    ] {
        assert!(save(name, &list).is_err(), "{name}");
    }
    // Names: one to sixty characters, no control characters, unique ignoring case.
    assert!(save("", &["get", "pods"]).is_err());
    assert!(save("   ", &["get", "pods"]).is_err());
    assert!(save(&"n".repeat(61), &["get", "pods"]).is_err());
    assert!(save("bad\u{7}name", &["get", "pods"]).is_err());
    assert!(save(&"é".repeat(60), &["get", "pods"]).is_ok());
    let error = save("pods", &["get", "nodes"]).unwrap_err();
    assert!(error.contains("Já existe"), "{error}");
    let many: Vec<String> = (0..9).map(|n| format!("--l{n}=${{p{n}}}")).collect();
    assert!(save("Many", &many.iter().map(String::as_str).collect::<Vec<_>>()).is_err());
}

#[test]
fn favourites_are_bounded_and_can_be_deleted() {
    let store = KubectlStore::default();
    for number in 0..MAX_FAVORITES {
        store
            .save_favorite(&format!("fav {number}"), &words(&["get", "pods"]), NOW)
            .unwrap();
    }
    let error = store
        .save_favorite("one too many", &words(&["get", "pods"]), NOW)
        .unwrap_err();
    assert!(error.contains("limite de 50"), "{error}");
    let view = store.view(NOW);
    let id = view.favorites[3].id.clone();
    let view = store.delete_favorite(&id, NOW).unwrap();
    assert_eq!(view.favorites.len(), MAX_FAVORITES - 1);
    assert!(view.favorites.iter().all(|favorite| favorite.id != id));
    assert!(
        store
            .save_favorite("fits again", &words(&["get", "pods"]), NOW)
            .is_ok()
    );
    assert_eq!(
        store.delete_favorite("f999", NOW).unwrap().favorites.len(),
        MAX_FAVORITES
    );
}

#[test]
fn the_wire_format_is_camel_case() {
    let store = KubectlStore::default();
    store.set_history(true, NOW).unwrap();
    record(&store, &["get", "pods"], NOW);
    store
        .save_favorite("Pods", &words(&["get", "pods"]), NOW)
        .unwrap();
    let wire = serde_json::to_value(store.view(NOW)).unwrap();
    assert_eq!(wire["historyEnabled"], true);
    assert_eq!(wire["history"][0]["namespace"], "team-a");
    assert_eq!(
        wire["history"][0]["args"],
        serde_json::json!(["get", "pods"])
    );
    assert_eq!(wire["favorites"][0]["name"], "Pods");
    assert!(wire["warning"].is_null());
}
