use super::*;
use std::sync::atomic::AtomicU64;

/// A fresh folder (with a space in its name) and the preferences file inside it.
fn file() -> (PathBuf, PathBuf) {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "dimkube preferences {}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    (dir.join("preferences.json"), dir)
}

fn key(source: &str, name: &str) -> String {
    serde_json::to_string(&[source, name]).unwrap()
}

fn alias(store: &PreferencesStore, source: &str, name: &str, alias: &str) -> Result<View, String> {
    store.update(Change::Alias {
        key: key(source, name),
        alias: Some(alias.to_string()),
    })
}

fn write(path: &PathBuf, content: impl AsRef<[u8]>) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

fn saved(path: &PathBuf) -> Value {
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

fn names(dir: &PathBuf) -> Vec<String> {
    let mut found: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    found.sort();
    found
}

fn cleanup(dir: PathBuf) {
    let _ = std::fs::remove_dir_all(dir);
}

// --- defaults and the file's shape ---------------------------------------------------------------

#[test]
fn a_missing_file_means_defaults_and_opening_creates_nothing() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    let view = store.view();
    assert_eq!(view.preferences, Preferences::default());
    assert_eq!(view.preferences.language, "pt-BR");
    assert_eq!(view.preferences.theme, "dark");
    assert_eq!(view.schema_version, SCHEMA_VERSION);
    assert_eq!(view.migrated_from, None);
    assert_eq!(view.dropped, 0);
    assert!(view.problem.is_none() && view.backup.is_none());
    assert!(!path.exists() && !dir.exists(), "reading never writes");
    cleanup(dir);
}

#[test]
fn the_file_has_a_version_and_only_the_known_fields() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    store
        .update(Change::Theme {
            value: "dark".into(),
        })
        .unwrap();
    let document = saved(&path);
    let mut keys: Vec<&str> = document
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "aliases",
            "columns",
            "connections",
            "density",
            "forwards",
            "language",
            "legacyAliasesImported",
            "protection",
            "shortcuts",
            "startScreen",
            "theme",
            "version"
        ]
    );
    assert_eq!(document["version"], SCHEMA_VERSION);
    assert_eq!(document["theme"], "dark");
    assert_eq!(
        names(&dir),
        ["preferences.json"],
        "no temporary file is left behind"
    );
    cleanup(dir);
}

#[test]
fn the_view_has_a_fixed_camel_case_shape_with_no_path() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path);
    let shown = serde_json::to_value(store.view()).unwrap();
    let mut keys: Vec<&str> = shown
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "backup",
            "dropped",
            "migratedFrom",
            "preferences",
            "problem",
            "schemaVersion"
        ]
    );
    let mut inner: Vec<&str> = shown["preferences"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    inner.sort_unstable();
    assert_eq!(
        inner,
        [
            "aliases",
            "columns",
            "connections",
            "density",
            "forwards",
            "language",
            "protection",
            "shortcuts",
            "startScreen",
            "theme"
        ]
    );
    assert!(
        !shown.to_string().contains(dir.to_string_lossy().as_ref()),
        "the folder never reaches the screen"
    );
    cleanup(dir);
}

#[test]
fn everything_survives_closing_and_opening_again() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    alias(&store, "~/.kube/config", "prod", "Produção SP").unwrap();
    store
        .update(Change::Columns {
            view: "pods".into(),
            hidden: vec!["restarts".into(), "age".into()],
        })
        .unwrap();
    store
        .update(Change::Language { value: "en".into() })
        .unwrap();
    store
        .update(Change::Theme {
            value: "light".into(),
        })
        .unwrap();
    store
        .update(Change::Shortcut {
            action: "refresh".into(),
            combo: Some("Ctrl+R".into()),
        })
        .unwrap();
    let before = store.view();
    drop(store);
    let again = PreferencesStore::open(path).view();
    assert_eq!(again.preferences, before.preferences);
    assert_eq!(again.preferences.language, "en");
    assert_eq!(again.preferences.theme, "light");
    assert_eq!(
        again.preferences.aliases[&key("~/.kube/config", "prod")],
        "Produção SP"
    );
    assert_eq!(again.preferences.columns["pods"], ["restarts", "age"]);
    assert_eq!(again.preferences.shortcuts["refresh"], "Ctrl+R");
    assert!(again.problem.is_none() && again.migrated_from.is_none() && again.dropped == 0);
    cleanup(dir);
}

#[test]
fn a_store_with_no_data_folder_works_in_memory_only() {
    let store = PreferencesStore::default();
    let view = alias(&store, "a", "b", "Nome").unwrap();
    assert_eq!(view.preferences.aliases.len(), 1);
    assert!(view.problem.is_none());
    assert_eq!(store.view().preferences.aliases.len(), 1);
}

// --- migration -----------------------------------------------------------------------------------

fn step_a(mut body: Map<String, Value>) -> Map<String, Value> {
    body.insert("trail".into(), json!(["a"]));
    body
}
fn step_b(mut body: Map<String, Value>) -> Map<String, Value> {
    body["trail"].as_array_mut().unwrap().push(json!("b"));
    body
}
fn step_c(mut body: Map<String, Value>) -> Map<String, Value> {
    body["trail"].as_array_mut().unwrap().push(json!("c"));
    body
}

#[test]
fn migration_runs_every_step_from_the_files_version_in_order() {
    let steps: [Step; 3] = [step_a, step_b, step_c];
    let (body, from) = migrate_with(json!({"x": 1}), &steps, 3).unwrap();
    assert_eq!(from, 0);
    assert_eq!(body["trail"], json!(["a", "b", "c"]));
    // A file that already is at version 1 skips the first step; at the current one, none.
    let (body, from) = migrate_with(json!({"version": 1, "trail": ["a"]}), &steps, 3).unwrap();
    assert_eq!((from, body["trail"].clone()), (1, json!(["a", "b", "c"])));
    let (body, from) = migrate_with(json!({"version": 3, "keep": true}), &steps, 3).unwrap();
    assert_eq!((from, body.get("trail")), (3, None));
    assert_eq!(body["keep"], true);
    assert!(
        !body.contains_key("version"),
        "the version is taken out of the body"
    );
}

#[test]
fn migration_refuses_what_it_cannot_place() {
    let steps: [Step; 1] = [step_a];
    for bad in [
        json!([]),
        json!(null),
        json!("text"),
        json!(3),
        json!({"version": "1"}),
        json!({"version": 1.5}),
        json!({"version": -1}),
        json!({"version": true}),
        json!({"version": null}),
        json!({"version": 4294967296u64}),
    ] {
        assert_eq!(
            migrate_with(bad.clone(), &steps, 1).unwrap_err(),
            Unusable::Unreadable,
            "{bad}"
        );
    }
    assert_eq!(
        migrate_with(json!({"version": 2}), &steps, 1).unwrap_err(),
        Unusable::Newer(2)
    );
    assert_eq!(
        migrate_with(json!({"version": 4294967295u64}), &steps, 1).unwrap_err(),
        Unusable::Newer(u32::MAX)
    );
}

#[test]
fn a_version_zero_file_is_the_old_flat_alias_map() {
    let (path, dir) = file();
    let old = format!(
        "{{{}: \"Produção\", {}: \"Dev\"}}",
        serde_json::to_string(&key("a/config", "prod")).unwrap(),
        serde_json::to_string(&key("b/config", "dev")).unwrap()
    );
    write(&path, &old);
    let store = PreferencesStore::open(path.clone());
    let view = store.view();
    assert_eq!(view.migrated_from, Some(0));
    assert_eq!(view.dropped, 0);
    assert!(view.problem.is_none());
    assert_eq!(view.preferences.aliases.len(), 2);
    assert_eq!(
        view.preferences.aliases[&key("a/config", "prod")],
        "Produção"
    );
    assert_eq!(view.preferences.language, "pt-BR");
    // Opening only reads: the old file is byte for byte what it was.
    assert_eq!(std::fs::read_to_string(&path).unwrap(), old);
    // The next change saves the current shape, and nothing is pending any more.
    let view = store
        .update(Change::Theme {
            value: "dark".into(),
        })
        .unwrap();
    assert_eq!(view.migrated_from, None);
    let document = saved(&path);
    assert_eq!(document["version"], SCHEMA_VERSION);
    assert_eq!(document["aliases"].as_object().unwrap().len(), 2);
    let reopened = PreferencesStore::open(path).view();
    assert_eq!(reopened.migrated_from, None);
    assert_eq!(reopened.preferences.aliases.len(), 2);
    assert_eq!(reopened.preferences.theme, "dark");
    cleanup(dir);
}

#[test]
fn an_empty_object_and_an_explicit_version_zero_are_old_files_too() {
    let (path, dir) = file();
    write(&path, "{}");
    let view = PreferencesStore::open(path.clone()).view();
    assert_eq!(view.migrated_from, Some(0));
    assert_eq!(view.preferences, Preferences::default());
    write(
        &path,
        format!(
            r#"{{"version": 0, {}: "Nome"}}"#,
            serde_json::to_string(&key("a", "b")).unwrap()
        ),
    );
    let view = PreferencesStore::open(path).view();
    assert_eq!(view.migrated_from, Some(0));
    assert_eq!(view.preferences.aliases.len(), 1);
    cleanup(dir);
}

#[test]
fn old_entries_that_break_a_rule_are_dropped_alone_and_counted() {
    let (path, dir) = file();
    let good = key("a/config", "prod");
    let document = json!({
        good.clone(): "Bom",
        "not a key": "x",
        key("a", "blank"): "   ",
        key("a", "long"): "x".repeat(81),
        key("a", "number"): 5,
        key("a", "control"): "linha\nquebrada",
    });
    write(&path, document.to_string());
    let view = PreferencesStore::open(path).view();
    assert_eq!(view.preferences.aliases.len(), 1);
    assert_eq!(view.preferences.aliases[&good], "Bom");
    assert_eq!(view.dropped, 5);
    assert_eq!(view.migrated_from, Some(0));
    cleanup(dir);
}

#[test]
fn the_current_version_is_not_reported_as_migrated() {
    let (path, dir) = file();
    write(
        &path,
        json!({"version": SCHEMA_VERSION, "theme": "dark"}).to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert_eq!(view.migrated_from, None);
    assert_eq!(view.preferences.theme, "dark");
    cleanup(dir);
}

// --- a file that cannot be used ------------------------------------------------------------------

fn damaged_files() -> Vec<(&'static str, Vec<u8>)> {
    let valid = json!({"version": 1, "theme": "dark", "aliases": {key("a", "b"): "Nome"}})
        .to_string()
        .into_bytes();
    vec![
        ("empty", Vec::new()),
        ("only whitespace", b"   \n\t ".to_vec()),
        ("garbage", b"\x00\x01\x02not json at all\xff".to_vec()),
        ("text", b"preferences = true".to_vec()),
        ("truncated in the middle", valid[..valid.len() / 2].to_vec()),
        (
            "truncated at the last byte",
            valid[..valid.len() - 1].to_vec(),
        ),
        ("two documents", [valid.clone(), valid.clone()].concat()),
        ("invalid UTF-8", b"{\"theme\": \"d\xc3\x28\"}".to_vec()),
        ("array", b"[1, 2, 3]".to_vec()),
        ("null", b"null".to_vec()),
        ("a string", b"\"dark\"".to_vec()),
        ("a number", b"42".to_vec()),
        ("version as text", br#"{"version": "1"}"#.to_vec()),
        ("version as float", br#"{"version": 1.5}"#.to_vec()),
        ("negative version", br#"{"version": -3}"#.to_vec()),
        ("nesting bomb", "[".repeat(100_000).into_bytes()),
        (
            "object nesting bomb",
            format!("{}1{}", "{\"a\":".repeat(500), "}".repeat(500)).into_bytes(),
        ),
    ]
}

#[test]
fn a_damaged_file_never_stops_the_app_from_opening() {
    for (what, bytes) in damaged_files() {
        let (path, dir) = file();
        write(&path, &bytes);
        let store = PreferencesStore::open(path.clone());
        let view = store.view();
        assert_eq!(view.preferences, Preferences::default(), "{what}");
        let problem = view
            .problem
            .as_ref()
            .unwrap_or_else(|| panic!("{what}: no problem"));
        assert_eq!(problem.kind, "unreadable", "{what}");
        assert!(problem.message.contains("ilegível"), "{what}");
        assert!(problem.message.contains("marcas de proteção"), "{what}");
        assert_eq!(view.migrated_from, None, "{what}");
        // Reading changes nothing on disk.
        assert_eq!(std::fs::read(&path).unwrap(), bytes, "{what}");
        assert_eq!(names(&dir), ["preferences.json"], "{what}");
        cleanup(dir);
    }
}

#[test]
fn saving_after_a_damaged_file_keeps_a_copy_of_it_and_starts_clean() {
    for (what, bytes) in damaged_files() {
        let (path, dir) = file();
        write(&path, &bytes);
        let store = PreferencesStore::open(path.clone());
        let view = store
            .update(Change::Theme {
                value: "dark".into(),
            })
            .unwrap();
        assert!(view.problem.is_none(), "{what}");
        assert_eq!(
            view.backup.as_deref(),
            Some("preferences.json.corrupt"),
            "{what}"
        );
        assert_eq!(
            std::fs::read(dir.join("preferences.json.corrupt")).unwrap(),
            bytes,
            "{what}: the copy is the original"
        );
        let document = saved(&path);
        assert_eq!(document["version"], SCHEMA_VERSION, "{what}");
        assert_eq!(document["theme"], "dark", "{what}");
        assert_eq!(
            names(&dir),
            ["preferences.json", "preferences.json.corrupt"],
            "{what}"
        );
        // A second change neither warns again nor touches the copy.
        let view = store
            .update(Change::Language { value: "en".into() })
            .unwrap();
        assert!(view.problem.is_none(), "{what}");
        assert_eq!(
            view.backup.as_deref(),
            Some("preferences.json.corrupt"),
            "{what}"
        );
        assert_eq!(
            std::fs::read(dir.join("preferences.json.corrupt")).unwrap(),
            bytes
        );
        cleanup(dir);
    }
}

#[test]
fn a_second_damaged_file_replaces_the_older_copy() {
    let (path, dir) = file();
    write(&path, "first damage");
    let store = PreferencesStore::open(path.clone());
    store
        .update(Change::Theme {
            value: "dark".into(),
        })
        .unwrap();
    drop(store);
    write(&path, "{ second damage");
    let store = PreferencesStore::open(path.clone());
    assert_eq!(store.view().problem.unwrap().kind, "unreadable");
    store
        .update(Change::Theme {
            value: "light".into(),
        })
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.join("preferences.json.corrupt")).unwrap(),
        "{ second damage"
    );
    assert_eq!(saved(&path)["theme"], "light");
    cleanup(dir);
}

#[test]
fn a_rejected_change_does_not_touch_a_damaged_file() {
    let (path, dir) = file();
    write(&path, "damaged");
    let store = PreferencesStore::open(path.clone());
    assert!(
        store
            .update(Change::Theme {
                value: "neon".into()
            })
            .is_err()
    );
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "damaged");
    assert_eq!(names(&dir), ["preferences.json"]);
    assert_eq!(store.view().problem.unwrap().kind, "unreadable");
    cleanup(dir);
}

#[test]
fn a_directory_where_the_file_should_be_is_moved_aside_like_any_unusable_file() {
    let (path, dir) = file();
    std::fs::create_dir_all(&path).unwrap();
    let store = PreferencesStore::open(path.clone());
    assert_eq!(store.view().preferences, Preferences::default());
    assert_eq!(store.view().problem.unwrap().kind, "unreadable");
    // It is moved aside whole, like any other file that cannot be used.
    let view = store
        .update(Change::Theme {
            value: "dark".into(),
        })
        .unwrap();
    assert_eq!(view.preferences.theme, "dark");
    assert!(view.problem.is_none());
    assert_eq!(view.backup.as_deref(), Some("preferences.json.corrupt"));
    assert!(dir.join("preferences.json.corrupt").is_dir());
    assert_eq!(saved(&path)["theme"], "dark");
    cleanup(dir);
}

#[test]
fn a_file_over_the_size_limit_is_not_read_and_one_at_the_limit_is() {
    let (path, dir) = file();
    let head = br#"{"version": 1, "theme": "dark"}"#;
    let pad = |size: usize| {
        let mut bytes = head.to_vec();
        bytes.resize(size, b' ');
        bytes
    };
    write(&path, pad(MAX_FILE as usize));
    let view = PreferencesStore::open(path.clone()).view();
    assert!(view.problem.is_none());
    assert_eq!(view.preferences.theme, "dark");

    let bigger = pad(MAX_FILE as usize + 1);
    write(&path, &bigger);
    let store = PreferencesStore::open(path.clone());
    let view = store.view();
    assert_eq!(view.preferences, Preferences::default());
    let problem = view.problem.unwrap();
    assert_eq!(problem.kind, "too-large");
    assert!(problem.message.contains("256 KiB"));
    assert!(problem.message.contains("marcas de proteção"));
    store
        .update(Change::Theme {
            value: "light".into(),
        })
        .unwrap();
    assert_eq!(
        std::fs::read(dir.join("preferences.json.corrupt")).unwrap(),
        bigger
    );
    cleanup(dir);
}

#[test]
fn a_file_from_a_newer_version_is_kept_aside_and_never_guessed_at() {
    let (path, dir) = file();
    let newer = json!({"version": 8, "theme": "dark", "futureField": {"deep": [1, 2]}}).to_string();
    write(&path, &newer);
    let store = PreferencesStore::open(path.clone());
    let view = store.view();
    assert_eq!(
        view.preferences,
        Preferences::default(),
        "defaults, not a partial guess"
    );
    let problem = view.problem.unwrap();
    assert_eq!(problem.kind, "newer");
    assert!(
        problem.message.contains("esquema 8")
            && problem.message.contains(&format!("até o {SCHEMA_VERSION}"))
            && problem.message.contains("marcas de proteção")
    );
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        newer,
        "opening does not touch it"
    );
    let view = store
        .update(Change::Language { value: "en".into() })
        .unwrap();
    assert_eq!(view.backup.as_deref(), Some("preferences.json.newer"));
    assert!(view.problem.is_none());
    assert_eq!(
        std::fs::read_to_string(dir.join("preferences.json.newer")).unwrap(),
        newer
    );
    assert_eq!(saved(&path)["version"], SCHEMA_VERSION);
    assert!(!dir.join("preferences.json.corrupt").exists());
    cleanup(dir);
}

#[test]
fn a_byte_order_mark_from_a_text_editor_is_accepted() {
    let (path, dir) = file();
    let mut bytes = b"\xEF\xBB\xBF".to_vec();
    bytes.extend_from_slice(
        json!({"version": 1, "language": "en"})
            .to_string()
            .as_bytes(),
    );
    write(&path, bytes);
    let view = PreferencesStore::open(path).view();
    assert!(view.problem.is_none());
    assert_eq!(view.preferences.language, "en");
    cleanup(dir);
}

// --- fields, unknown fields and limits ------------------------------------------------------------

#[test]
fn unknown_fields_are_ignored_and_not_written_back() {
    let (path, dir) = file();
    write(
        &path,
        json!({
            "version": 1,
            "theme": "dark",
            "token": "eyJhbGciOi.secret",
            "kubeconfig": "apiVersion: v1",
            "aliases": {key("a", "b"): "Nome"},
            "extra": {"nested": [1, 2, 3]}
        })
        .to_string(),
    );
    let store = PreferencesStore::open(path.clone());
    let view = store.view();
    assert_eq!(view.preferences.theme, "dark");
    assert_eq!(view.dropped, 0, "an unknown field is not an error");
    assert!(view.problem.is_none());
    store
        .update(Change::Language { value: "en".into() })
        .unwrap();
    let text = std::fs::read_to_string(&path).unwrap();
    for gone in [
        "token",
        "secret",
        "kubeconfig",
        "apiVersion",
        "extra",
        "nested",
    ] {
        assert!(!text.contains(gone), "{gone} must not be written back");
    }
    let document = saved(&path);
    assert_eq!(document["aliases"][key("a", "b")], "Nome");
    assert_eq!(document["theme"], "dark");
    cleanup(dir);
}

#[test]
fn a_field_of_the_wrong_shape_falls_back_to_its_default_and_the_rest_is_kept() {
    let (path, dir) = file();
    write(
        &path,
        json!({
            "version": 1,
            "language": 7,
            "theme": "dark",
            "aliases": ["not", "a", "map"],
            "columns": {"pods": ["restarts"]},
            "shortcuts": "none",
            "legacyAliasesImported": "yes"
        })
        .to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert!(view.problem.is_none());
    assert_eq!(view.preferences.language, "pt-BR");
    assert_eq!(view.preferences.theme, "dark");
    assert!(view.preferences.aliases.is_empty());
    assert_eq!(view.preferences.columns["pods"], ["restarts"]);
    assert!(view.preferences.shortcuts.is_empty());
    assert_eq!(view.dropped, 4);
    cleanup(dir);
}

#[test]
fn values_outside_the_closed_sets_are_dropped() {
    let (path, dir) = file();
    write(
        &path,
        json!({
            "version": 1,
            "language": "klingon",
            "theme": "neon",
            "columns": {
                "pods": ["restarts", "name"],
                "nodes": ["age", "age", "context"],
                "Bad Name": ["age"],
                "services": ["age", 7],
                "jobs": "age",
                "secrets": [],
            },
            "shortcuts": {
                "refresh": "F5",
                "Open Tab": "Ctrl+T",
                "bad-combo": "Ctrl+Shift+Alt+Super+Hyper+Meta+Really+Long",
                "empty": "",
                "ctrl": "Ctrl+\u{202e}T",
                "number": 5
            }
        })
        .to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert_eq!(view.preferences.language, "pt-BR");
    assert_eq!(view.preferences.theme, "dark");
    // "name" cannot be hidden, so the whole entry of pods goes; a repeated id is kept once; an
    // empty list is the default and is not stored.
    assert_eq!(
        view.preferences.columns.keys().collect::<Vec<_>>(),
        ["nodes"]
    );
    assert_eq!(view.preferences.columns["nodes"], ["age", "context"]);
    assert_eq!(
        view.preferences.shortcuts.keys().collect::<Vec<_>>(),
        ["refresh"]
    );
    assert_eq!(view.dropped, 2 + 4 + 5);
    cleanup(dir);
}

#[test]
fn alias_limits_in_a_file_are_enforced_entry_by_entry() {
    let (path, dir) = file();
    let at_limit = "ç".repeat(MAX_ALIAS_CHARS);
    let mut entries = Map::new();
    entries.insert(key("a", "limit"), json!(at_limit));
    entries.insert(key("a", "over"), json!("ç".repeat(MAX_ALIAS_CHARS + 1)));
    entries.insert(key("a", "bidi"), json!("abc\u{202e}def"));
    entries.insert(key("a", "isolate"), json!("abc\u{2066}def"));
    entries.insert(key("a", "mark"), json!("abc\u{200f}"));
    entries.insert(key("a", "tab"), json!("a\tb"));
    entries.insert(key("a", "nul"), json!("a\u{0}b"));
    entries.insert(key("a", "del"), json!("a\u{7f}b"));
    entries.insert(key("a", "space inside"), json!(" dentro de espaço "));
    entries.insert(key("a", "emoji"), json!("🚀 produção"));
    entries.insert("[\"only one\"]".into(), json!("x"));
    entries.insert("[\"a\",\"b\",\"c\"]".into(), json!("x"));
    entries.insert("[\"a\",1]".into(), json!("x"));
    entries.insert("{\"a\":\"b\"}".into(), json!("x"));
    entries.insert(
        format!("[\"{}\",\"x\"]", "s".repeat(MAX_ALIAS_KEY)),
        json!("x"),
    );
    write(&path, json!({"version": 1, "aliases": entries}).to_string());
    let view = PreferencesStore::open(path).view();
    let kept: Vec<&String> = view.preferences.aliases.values().collect();
    assert_eq!(view.preferences.aliases.len(), 3, "{kept:?}");
    assert_eq!(view.preferences.aliases[&key("a", "limit")], at_limit);
    assert_eq!(
        view.preferences.aliases[&key("a", "space inside")],
        " dentro de espaço "
    );
    assert_eq!(view.preferences.aliases[&key("a", "emoji")], "🚀 produção");
    assert_eq!(view.dropped, 12);
    cleanup(dir);
}

#[test]
fn more_entries_than_the_limits_allow_keep_the_first_and_count_the_rest() {
    let (path, dir) = file();
    let mut aliases = Map::new();
    for index in 0..MAX_ALIASES + 25 {
        aliases.insert(
            key("a", &format!("ctx-{index:04}")),
            json!(format!("Nome {index}")),
        );
    }
    let mut columns = Map::new();
    for index in 0..MAX_COLUMN_VIEWS + 5 {
        columns.insert(format!("view-{index:03}"), json!(["age"]));
    }
    let mut shortcuts = Map::new();
    for index in 0..MAX_SHORTCUTS + 3 {
        shortcuts.insert(format!("action-{index:03}"), json!("F5"));
    }
    write(
        &path,
        json!({"version": 1, "aliases": aliases, "columns": columns, "shortcuts": shortcuts})
            .to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert_eq!(view.preferences.aliases.len(), MAX_ALIASES);
    assert_eq!(view.preferences.columns.len(), MAX_COLUMN_VIEWS);
    assert_eq!(view.preferences.shortcuts.len(), MAX_SHORTCUTS);
    assert_eq!(view.dropped, 25 + 5 + 3);
    assert!(view.problem.is_none());
    cleanup(dir);
}

// --- changes ------------------------------------------------------------------------------------

#[test]
fn an_alias_is_set_replaced_and_removed() {
    let store = PreferencesStore::default();
    let id = key("~/.kube/config", "prod");
    assert_eq!(
        alias(&store, "~/.kube/config", "prod", "Um")
            .unwrap()
            .preferences
            .aliases[&id],
        "Um"
    );
    assert_eq!(
        alias(&store, "~/.kube/config", "prod", "Dois")
            .unwrap()
            .preferences
            .aliases[&id],
        "Dois"
    );
    // Blank and absent mean "remove" (clearing the input restores the original name).
    for removal in [Some("   ".to_string()), Some(String::new()), None] {
        alias(&store, "~/.kube/config", "prod", "Três").unwrap();
        let view = store
            .update(Change::Alias {
                key: id.clone(),
                alias: removal.clone(),
            })
            .unwrap();
        assert!(view.preferences.aliases.is_empty(), "{removal:?}");
    }
    // Removing what is not there is not an error.
    assert!(
        store
            .update(Change::Alias {
                key: id,
                alias: None
            })
            .is_ok()
    );
}

#[test]
fn an_alias_keeps_the_spaces_typed_so_typing_a_phrase_works() {
    let store = PreferencesStore::default();
    let id = key("a", "b");
    for typed in ["P", "Pr", "Pr ", "Pr o", "Pr od "] {
        let view = store
            .update(Change::Alias {
                key: id.clone(),
                alias: Some(typed.into()),
            })
            .unwrap();
        assert_eq!(view.preferences.aliases[&id], typed);
    }
}

#[test]
fn a_bad_alias_change_is_refused_and_leaves_everything_as_it_was() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    alias(&store, "a", "b", "Ok").unwrap();
    let before_view = store.view();
    let before_file = std::fs::read(&path).unwrap();
    let bad = [
        ("not a key", "x"),
        ("[\"one\"]", "x"),
        ("[\"a\",\"b\",\"c\"]", "x"),
        ("[1,2]", "x"),
        ("", "x"),
    ];
    for (id, name) in bad {
        let error = store
            .update(Change::Alias {
                key: id.into(),
                alias: Some(name.into()),
            })
            .unwrap_err();
        assert!(error.contains("inválida"), "{id}: {error}");
    }
    let too_long = "x".repeat(MAX_ALIAS_CHARS + 1);
    for (text, expect) in [
        (too_long.as_str(), "até 80"),
        ("a\nb", "controle"),
        ("a\u{202e}b", "direção"),
        ("a\u{0}b", "controle"),
    ] {
        let error = alias(&store, "a", "b", text).unwrap_err();
        assert!(error.contains(expect), "{text:?}: {error}");
    }
    assert_eq!(store.view(), before_view);
    assert_eq!(std::fs::read(&path).unwrap(), before_file);
    cleanup(dir);
}

#[test]
fn the_alias_limit_stops_new_ones_but_not_changes_or_removals() {
    let store = PreferencesStore::default();
    for index in 0..MAX_ALIASES {
        alias(&store, "a", &format!("ctx-{index}"), "Nome").unwrap();
    }
    let error = alias(&store, "a", "one-more", "Nome").unwrap_err();
    assert!(error.contains("200"), "{error}");
    assert_eq!(store.view().preferences.aliases.len(), MAX_ALIASES);
    alias(&store, "a", "ctx-3", "Outro").unwrap();
    store
        .update(Change::Alias {
            key: key("a", "ctx-4"),
            alias: None,
        })
        .unwrap();
    alias(&store, "a", "one-more", "Agora cabe").unwrap();
    assert_eq!(store.view().preferences.aliases.len(), MAX_ALIASES);
}

#[test]
fn columns_are_stored_as_the_hidden_ones_without_repeats() {
    let store = PreferencesStore::default();
    let hide = |view: &str, ids: &[&str]| {
        store.update(Change::Columns {
            view: view.into(),
            hidden: ids.iter().map(|id| id.to_string()).collect(),
        })
    };
    let view = hide("pods", &["restarts", "age", "restarts"]).unwrap();
    assert_eq!(view.preferences.columns["pods"], ["restarts", "age"]);
    assert!(hide("custom", &["namespace"]).is_ok());
    // No hidden column is the default, and the default is not stored.
    let view = hide("pods", &[]).unwrap();
    assert!(!view.preferences.columns.contains_key("pods"));
    for id in HIDEABLE_COLUMNS {
        assert!(hide("nodes", &[id]).is_ok(), "{id}");
    }
}

#[test]
fn columns_that_cannot_be_hidden_or_do_not_exist_are_refused() {
    let store = PreferencesStore::default();
    for ids in [
        &["name"][..],
        &["actions"],
        &["nope"],
        &["age", "Age"],
        &[""],
        &["restarts", "name"],
    ] {
        let error = store
            .update(Change::Columns {
                view: "pods".into(),
                hidden: ids.iter().map(|id| id.to_string()).collect(),
            })
            .unwrap_err();
        assert!(error.contains("Coluna"), "{ids:?}: {error}");
    }
    for view in ["", "Pods", "1pods", "po ds", "pods/../x", &"p".repeat(64)] {
        let error = store
            .update(Change::Columns {
                view: view.into(),
                hidden: vec!["age".into()],
            })
            .unwrap_err();
        assert!(error.contains("Tabela"), "{view:?}: {error}");
    }
    assert!(store.view().preferences.columns.is_empty());
    for index in 0..MAX_COLUMN_VIEWS {
        store
            .update(Change::Columns {
                view: format!("view-{index}"),
                hidden: vec!["age".into()],
            })
            .unwrap();
    }
    assert!(
        store
            .update(Change::Columns {
                view: "one-more".into(),
                hidden: vec!["age".into()]
            })
            .is_err()
    );
    // Changing a table that already has an entry is not "one more".
    assert!(
        store
            .update(Change::Columns {
                view: "view-0".into(),
                hidden: vec!["context".into()]
            })
            .is_ok()
    );
}

#[test]
fn language_and_theme_accept_only_their_closed_sets() {
    let store = PreferencesStore::default();
    for language in LANGUAGES {
        assert_eq!(
            store
                .update(Change::Language {
                    value: language.into()
                })
                .unwrap()
                .preferences
                .language,
            language
        );
    }
    for theme in THEMES {
        assert_eq!(
            store
                .update(Change::Theme {
                    value: theme.into()
                })
                .unwrap()
                .preferences
                .theme,
            theme
        );
    }
    for bad in ["", "pt-br", "PT-BR", "es", "pt-BR ", "en\n"] {
        assert!(
            store
                .update(Change::Language { value: bad.into() })
                .is_err(),
            "{bad:?}"
        );
    }
    for bad in [
        "",
        "Dark",
        "neon",
        " dark",
        "dark\0",
        "Brown",
        "CONTRAST",
        "high-contrast",
        "alto-contraste",
        "brown\n",
    ] {
        assert!(
            store.update(Change::Theme { value: bad.into() }).is_err(),
            "{bad:?}"
        );
    }
    assert_eq!(store.view().preferences.language, "en");
    // The last theme of the closed set stays after the refused ones.
    assert_eq!(store.view().preferences.theme, "contrast");
}

#[test]
fn shortcuts_are_checked_and_limited() {
    let store = PreferencesStore::default();
    let set = |action: &str, combo: Option<&str>| {
        store.update(Change::Shortcut {
            action: action.into(),
            combo: combo.map(str::to_string),
        })
    };
    for combo in [
        "F5",
        "Ctrl+R",
        "Ctrl+Shift+/",
        "Alt+[",
        "Ctrl+`",
        "Ctrl+\\",
        "Shift+Enter",
        "Ctrl+,",
    ] {
        assert!(set("refresh", Some(combo)).is_ok(), "{combo}");
    }
    for combo in [
        "",
        " ",
        "Ctrl R",
        "Ctrl+\u{202e}",
        "Ctrl+\n",
        "é",
        &"C".repeat(33),
        "Ctrl+<",
    ] {
        assert!(set("refresh", Some(combo)).is_err(), "{combo:?}");
    }
    for action in [
        "",
        "Refresh",
        "re fresh",
        "1refresh",
        &"a".repeat(41),
        "re_fresh",
    ] {
        assert!(set(action, Some("F5")).is_err(), "{action:?}");
    }
    assert_eq!(store.view().preferences.shortcuts["refresh"], "Ctrl+,");
    assert!(
        set("refresh", None)
            .unwrap()
            .preferences
            .shortcuts
            .is_empty()
    );
    for index in 0..MAX_SHORTCUTS {
        set(&format!("action-{index}"), Some("F5")).unwrap();
    }
    assert!(set("one-more", Some("F6")).is_err());
    assert!(set("action-0", Some("F6")).is_ok());
}

#[test]
fn restoring_defaults_resets_only_what_was_asked() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    let populate = || {
        alias(&store, "a", "b", "Nome").unwrap();
        store
            .update(Change::Columns {
                view: "pods".into(),
                hidden: vec!["age".into()],
            })
            .unwrap();
        store
            .update(Change::Language { value: "en".into() })
            .unwrap();
        store
            .update(Change::Theme {
                value: "light".into(),
            })
            .unwrap();
        store
            .update(Change::Shortcut {
                action: "refresh".into(),
                combo: Some("F6".into()),
            })
            .unwrap();
    };
    let reset = |scope| store.update(Change::Reset { scope }).unwrap().preferences;

    populate();
    let after = reset(ResetScope::Aliases);
    assert!(after.aliases.is_empty() && !after.columns.is_empty() && !after.shortcuts.is_empty());
    assert_eq!(
        (after.language.as_str(), after.theme.as_str()),
        ("en", "light")
    );
    populate();
    let after = reset(ResetScope::Columns);
    assert!(after.columns.is_empty() && !after.aliases.is_empty() && !after.shortcuts.is_empty());
    populate();
    let after = reset(ResetScope::Shortcuts);
    assert!(after.shortcuts.is_empty() && !after.aliases.is_empty() && !after.columns.is_empty());
    populate();
    let after = reset(ResetScope::Appearance);
    assert_eq!(
        (after.language.as_str(), after.theme.as_str()),
        ("pt-BR", "dark")
    );
    assert!(!after.aliases.is_empty() && !after.columns.is_empty() && !after.shortcuts.is_empty());
    populate();
    assert_eq!(reset(ResetScope::All), Preferences::default());
    // The reset is what is on disk, too.
    let document = saved(&path);
    assert_eq!(document["language"], "pt-BR");
    assert!(document["aliases"].as_object().unwrap().is_empty());
    assert!(document["columns"].as_object().unwrap().is_empty());
    cleanup(dir);
}

#[test]
fn restoring_defaults_also_clears_a_damaged_file_for_good() {
    let (path, dir) = file();
    write(&path, "{ broken");
    let store = PreferencesStore::open(path.clone());
    let view = store
        .update(Change::Reset {
            scope: ResetScope::All,
        })
        .unwrap();
    assert!(view.problem.is_none());
    assert_eq!(view.backup.as_deref(), Some("preferences.json.corrupt"));
    assert_eq!(saved(&path)["version"], SCHEMA_VERSION);
    assert!(PreferencesStore::open(path).view().problem.is_none());
    cleanup(dir);
}

#[test]
fn a_change_comes_only_in_its_known_shapes() {
    let ok = |text: &str| serde_json::from_str::<Change>(text);
    assert_eq!(
        ok(r#"{"kind":"theme","value":"dark"}"#).unwrap(),
        Change::Theme {
            value: "dark".into()
        }
    );
    assert_eq!(
        ok(r#"{"kind":"alias","key":"[\"a\",\"b\"]","alias":null}"#).unwrap(),
        Change::Alias {
            key: "[\"a\",\"b\"]".into(),
            alias: None
        }
    );
    assert_eq!(
        ok(r#"{"kind":"reset","scope":"appearance"}"#).unwrap(),
        Change::Reset {
            scope: ResetScope::Appearance
        }
    );
    for bad in [
        r#"{"kind":"theme","value":"dark","extra":1}"#,
        r#"{"kind":"theme"}"#,
        r#"{"kind":"theme","value":5}"#,
        r#"{"kind":"unknown"}"#,
        r#"{"value":"dark"}"#,
        r#"{"kind":"reset","scope":"everything"}"#,
        r#"{"kind":"columns","view":"pods","hidden":"age"}"#,
        r#"{"kind":"columns","view":"pods","hidden":[1]}"#,
        "null",
    ] {
        assert!(ok(bad).is_err(), "{bad}");
    }
}

// --- the old local storage ----------------------------------------------------------------------

#[test]
fn the_old_local_storage_aliases_come_in_once_and_what_is_set_wins() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    alias(&store, "a", "already", "Já definido").unwrap();
    let legacy = json!({
        key("a", "already"): "Do navegador",
        key("a", "new"): "Novo",
        "not a key": "x",
        key("a", "blank"): "  ",
        key("a", "long"): "x".repeat(81),
        key("a", "number"): 4,
    })
    .to_string();
    let view = store.import_legacy(&legacy);
    assert_eq!(view.preferences.aliases.len(), 2);
    assert_eq!(
        view.preferences.aliases[&key("a", "already")],
        "Já definido"
    );
    assert_eq!(view.preferences.aliases[&key("a", "new")], "Novo");
    assert_eq!(saved(&path)["legacyAliasesImported"], true);
    // A second call does nothing, even with other content, and so does a call after reopening.
    let second = json!({key("a", "late"): "Tarde"}).to_string();
    assert_eq!(store.import_legacy(&second).preferences.aliases.len(), 2);
    drop(store);
    let store = PreferencesStore::open(path);
    assert_eq!(store.import_legacy(&second).preferences.aliases.len(), 2);
    cleanup(dir);
}

#[test]
fn an_unusable_local_storage_value_is_dropped_without_error_and_still_counts_as_done() {
    let too_big = format!("{{\"{}\": \"x\"}}", "k".repeat(MAX_LEGACY));
    let nested = "[".repeat(10_000);
    for text in [
        "",
        "{",
        "null",
        "[]",
        "42",
        "\"text\"",
        too_big.as_str(),
        nested.as_str(),
    ] {
        let (path, dir) = file();
        let store = PreferencesStore::open(path.clone());
        let view = store.import_legacy(text);
        assert!(view.preferences.aliases.is_empty(), "{:.20}", text);
        assert!(view.problem.is_none());
        assert_eq!(saved(&path)["legacyAliasesImported"], true);
        cleanup(dir);
    }
}

#[test]
fn the_legacy_import_respects_the_alias_limit() {
    let store = PreferencesStore::default();
    let mut entries = Map::new();
    for index in 0..MAX_ALIASES + 40 {
        entries.insert(key("a", &format!("c{index:04}")), json!("Nome"));
    }
    let view = store.import_legacy(&Value::Object(entries).to_string());
    assert_eq!(view.preferences.aliases.len(), MAX_ALIASES);
}

#[test]
fn resetting_everything_does_not_make_the_old_storage_importable_again() {
    let store = PreferencesStore::default();
    store.import_legacy("{}");
    store
        .update(Change::Reset {
            scope: ResetScope::All,
        })
        .unwrap();
    let again = json!({key("a", "b"): "Volta"}).to_string();
    assert!(store.import_legacy(&again).preferences.aliases.is_empty());
}

// --- saving -------------------------------------------------------------------------------------

#[test]
fn a_failed_save_keeps_the_change_in_memory_and_says_so() {
    let (path, dir) = file();
    // The folder cannot be created because a file is in the way.
    std::fs::create_dir_all(&dir).unwrap();
    let blocked = dir.join("not a folder");
    std::fs::write(&blocked, "file").unwrap();
    let store = PreferencesStore::open(blocked.join("preferences.json"));
    let view = alias(&store, "a", "b", "Nome").unwrap();
    assert_eq!(view.preferences.aliases.len(), 1);
    let problem = view.problem.unwrap();
    assert_eq!(problem.kind, "save-failed");
    assert!(problem.message.contains("até fechar"));
    assert_eq!(store.view().preferences.aliases.len(), 1);
    assert!(!path.exists());
    cleanup(dir);
}

#[test]
fn a_save_that_works_again_clears_the_warning() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    // Block the folder, fail, then unblock it.
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::create_dir_all(&path).unwrap();
    let view = store
        .update(Change::Theme {
            value: "dark".into(),
        })
        .unwrap();
    assert_eq!(view.problem.unwrap().kind, "save-failed");
    std::fs::remove_dir_all(&path).unwrap();
    let view = store
        .update(Change::Language { value: "en".into() })
        .unwrap();
    assert!(view.problem.is_none());
    let document = saved(&path);
    assert_eq!(
        (document["theme"].as_str(), document["language"].as_str()),
        (Some("dark"), Some("en"))
    );
    cleanup(dir);
}

#[test]
fn the_file_is_never_half_written_by_a_leftover_temporary_file() {
    let (path, dir) = file();
    write(&path, json!({"version": 1, "theme": "dark"}).to_string());
    // A crash can leave the temporary file behind; it is neither read nor trusted.
    write(&dir.join("preferences.tmp"), "{ half a documen");
    let store = PreferencesStore::open(path.clone());
    assert_eq!(store.view().preferences.theme, "dark");
    assert!(store.view().problem.is_none());
    store
        .update(Change::Language { value: "en".into() })
        .unwrap();
    assert_eq!(names(&dir), ["preferences.json"]);
    assert_eq!(saved(&path)["language"], "en");
    cleanup(dir);
}

#[test]
fn changes_from_many_threads_are_all_kept_and_the_file_stays_whole() {
    let (path, dir) = file();
    let store = std::sync::Arc::new(PreferencesStore::open(path.clone()));
    let handles: Vec<_> = (0..8)
        .map(|worker| {
            let store = store.clone();
            std::thread::spawn(move || {
                for index in 0..10 {
                    store
                        .update(Change::Alias {
                            key: key("a", &format!("w{worker}-{index}")),
                            alias: Some(format!("Nome {worker}-{index}")),
                        })
                        .unwrap();
                }
            })
        })
        .collect();
    for handle in handles {
        handle.join().unwrap();
    }
    assert_eq!(store.view().preferences.aliases.len(), 80);
    assert_eq!(saved(&path)["aliases"].as_object().unwrap().len(), 80);
    assert_eq!(
        PreferencesStore::open(path)
            .view()
            .preferences
            .aliases
            .len(),
        80
    );
    cleanup(dir);
}

#[test]
fn nothing_but_the_known_fields_can_reach_the_file() {
    // Whatever a change carries, the file holds the closed set of fields and nothing else.
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    alias(&store, "~/.kube/config", "prod", "token=abc").unwrap();
    store
        .update(Change::Shortcut {
            action: "refresh".into(),
            combo: Some("F5".into()),
        })
        .unwrap();
    let document = saved(&path);
    let allowed = [
        "aliases",
        "columns",
        "connections",
        "density",
        "forwards",
        "language",
        "legacyAliasesImported",
        "protection",
        "shortcuts",
        "startScreen",
        "theme",
        "version",
    ];
    assert!(
        document
            .as_object()
            .unwrap()
            .keys()
            .all(|k| allowed.contains(&k.as_str()))
    );
    cleanup(dir);
}

#[test]
fn serdes_positional_form_of_a_change_is_validated_like_any_other() {
    // serde also reads `["theme","neon"]` as a tagged change; the values are checked all the same.
    let positional: Change = serde_json::from_str(r#"["theme","neon"]"#).unwrap();
    let store = PreferencesStore::default();
    assert!(store.update(positional).is_err());
    assert_eq!(store.view().preferences, Preferences::default());
}

// --- The colour and favourite mark of each connection --------------------------------------

fn mark(color: Option<&str>, favorite: bool) -> Mark {
    Mark {
        color: color.map(str::to_string),
        favorite,
    }
}

fn color(
    store: &PreferencesStore,
    source: &str,
    name: &str,
    color: Option<&str>,
) -> Result<View, String> {
    store.update(Change::ConnectionColor {
        key: key(source, name),
        color: color.map(str::to_string),
    })
}

fn favorite(
    store: &PreferencesStore,
    source: &str,
    name: &str,
    favorite: bool,
) -> Result<View, String> {
    store.update(Change::ConnectionFavorite {
        key: key(source, name),
        favorite,
    })
}

#[test]
fn the_palette_is_a_closed_list_of_eight_distinct_ids() {
    assert_eq!(CONNECTION_COLORS.len(), 8);
    let mut sorted = CONNECTION_COLORS.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    assert_eq!(sorted.len(), 8);
    for id in CONNECTION_COLORS {
        assert!(valid_color(id));
        assert!(valid_name(id, 16), "{id} is a plain lower case id");
    }
    for bad in [
        "",
        "Red",
        "RED",
        " red",
        "red ",
        "#ff0000",
        "rgb(1,2,3)",
        "red;x",
        "url(x)",
        "grey",
        "vermelho",
    ] {
        assert!(!valid_color(bad), "{bad:?}");
    }
}

#[test]
fn a_version_one_file_is_migrated_to_the_current_version_without_losing_anything() {
    let (path, dir) = file();
    let old = json!({
        "version": 1,
        "language": "en",
        "theme": "dark",
        "aliases": {key("a/config", "prod"): "Produção"},
        "columns": {"pods": ["age"]},
        "shortcuts": {"open-logs": "Ctrl+L"},
        "legacyAliasesImported": true,
    })
    .to_string();
    write(&path, &old);
    let store = PreferencesStore::open(path.clone());
    let view = store.view();
    assert_eq!(view.schema_version, SCHEMA_VERSION);
    assert_eq!(view.migrated_from, Some(1));
    assert_eq!(view.dropped, 0);
    assert!(view.problem.is_none() && view.backup.is_none());
    let p = &view.preferences;
    assert_eq!((p.language.as_str(), p.theme.as_str()), ("en", "dark"));
    assert_eq!(p.aliases[&key("a/config", "prod")], "Produção");
    assert_eq!(p.columns["pods"], ["age"]);
    assert_eq!(p.shortcuts["open-logs"], "Ctrl+L");
    assert!(p.connections.is_empty());
    // Opening only reads: the version 1 file is byte for byte what it was.
    assert_eq!(std::fs::read_to_string(&path).unwrap(), old);
    // The next change saves the current version, with the old fields intact and the new one filled.
    let view = favorite(&store, "a/config", "prod", true).unwrap();
    assert_eq!(view.migrated_from, None);
    let document = saved(&path);
    assert_eq!(document["version"], SCHEMA_VERSION);
    assert_eq!(document["aliases"][key("a/config", "prod")], "Produção");
    assert_eq!(document["legacyAliasesImported"], true);
    assert_eq!(
        document["connections"],
        json!({key("a/config", "prod"): {"color": null, "favorite": true}})
    );
    let reopened = PreferencesStore::open(path).view();
    assert_eq!(reopened.migrated_from, None);
    assert_eq!(
        reopened.preferences.connections[&key("a/config", "prod")],
        mark(None, true)
    );
    cleanup(dir);
}

#[test]
fn a_version_zero_file_walks_every_step_to_the_current_shape() {
    let (path, dir) = file();
    write(
        &path,
        json!({key("a/config", "prod"): "Produção"}).to_string(),
    );
    let store = PreferencesStore::open(path.clone());
    let view = store.view();
    assert_eq!(view.migrated_from, Some(0));
    assert_eq!(view.preferences.aliases.len(), 1);
    assert!(view.preferences.connections.is_empty());
    color(&store, "a/config", "prod", Some("red")).unwrap();
    let document = saved(&path);
    assert_eq!(document["version"], SCHEMA_VERSION);
    assert_eq!(document["aliases"].as_object().unwrap().len(), 1);
    assert_eq!(document["connections"].as_object().unwrap().len(), 1);
    cleanup(dir);
}

#[test]
fn a_connections_field_in_a_version_one_file_is_not_a_mark() {
    // Version 1 never had the field, so whatever sits there is unknown and ignored, not counted.
    let (path, dir) = file();
    write(
        &path,
        json!({
            "version": 1,
            "theme": "dark",
            "connections": {key("a", "b"): {"color": "red", "favorite": true}},
        })
        .to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert!(view.preferences.connections.is_empty());
    assert_eq!(view.dropped, 0);
    assert_eq!(view.preferences.theme, "dark");
    cleanup(dir);
}

#[test]
fn a_colour_and_a_star_are_set_replaced_and_taken_off_independently() {
    let store = PreferencesStore::default();
    assert!(store.view().preferences.connections.is_empty());

    let view = color(&store, "a/config", "prod", Some("red")).unwrap();
    assert_eq!(
        view.preferences.connections[&key("a/config", "prod")],
        mark(Some("red"), false)
    );
    let view = favorite(&store, "a/config", "prod", true).unwrap();
    assert_eq!(
        view.preferences.connections[&key("a/config", "prod")],
        mark(Some("red"), true)
    );
    // Replacing the colour keeps the star; taking the star off keeps the colour.
    let view = color(&store, "a/config", "prod", Some("blue")).unwrap();
    assert_eq!(
        view.preferences.connections[&key("a/config", "prod")],
        mark(Some("blue"), true)
    );
    let view = favorite(&store, "a/config", "prod", false).unwrap();
    assert_eq!(
        view.preferences.connections[&key("a/config", "prod")],
        mark(Some("blue"), false)
    );
    // Another connection, and the same context name from another file, are separate marks.
    favorite(&store, "b/config", "prod", true).unwrap();
    assert_eq!(store.view().preferences.connections.len(), 2);
    // A mark with neither disappears instead of being kept empty.
    let view = color(&store, "a/config", "prod", None).unwrap();
    assert!(
        !view
            .preferences
            .connections
            .contains_key(&key("a/config", "prod"))
    );
    assert_eq!(view.preferences.connections.len(), 1);
    // Taking off what is not there is not an error.
    let view = favorite(&store, "nowhere", "none", false).unwrap();
    assert_eq!(view.preferences.connections.len(), 1);
    let view = color(&store, "nowhere", "none", None).unwrap();
    assert_eq!(view.preferences.connections.len(), 1);
}

#[test]
fn every_palette_colour_is_accepted() {
    let store = PreferencesStore::default();
    for id in CONNECTION_COLORS {
        color(&store, "a", "ctx", Some(id)).unwrap();
        assert_eq!(
            store.view().preferences.connections[&key("a", "ctx")]
                .color
                .as_deref(),
            Some(id)
        );
    }
}

#[test]
fn marks_survive_closing_and_opening_again_and_are_written_in_a_closed_shape() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    let kubeconfig = "C:\\Users\\ana\\.kube\\config";
    color(&store, kubeconfig, "prod-ç", Some("orange")).unwrap();
    favorite(&store, kubeconfig, "prod-ç", true).unwrap();
    favorite(&store, "Kubeconfig padrão", "dev", true).unwrap();
    drop(store);
    let document = saved(&path);
    let connections = document["connections"].as_object().unwrap();
    assert_eq!(connections.len(), 2);
    for entry in connections.values() {
        let mut fields: Vec<&str> = entry
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        fields.sort_unstable();
        assert_eq!(fields, ["color", "favorite"]);
    }
    let reopened = PreferencesStore::open(path).view();
    assert_eq!(reopened.dropped, 0);
    assert_eq!(
        reopened.preferences.connections[&key(kubeconfig, "prod-ç")],
        mark(Some("orange"), true)
    );
    assert_eq!(
        reopened.preferences.connections[&key("Kubeconfig padrão", "dev")],
        mark(None, true)
    );
    cleanup(dir);
}

#[test]
fn a_colour_outside_the_palette_or_a_bad_key_is_refused_and_changes_nothing() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    color(&store, "a", "ctx", Some("green")).unwrap();
    let before = std::fs::read(&path).unwrap();
    let state = store.view();
    for bad in [
        "",
        "Red",
        "#ff0000",
        "rgb(255 0 0)",
        "red; background: url(http://x)",
        "var(--accent)",
        "javascript:alert(1)",
        "\u{202e}red",
        "red\n",
        "vermelho",
    ] {
        let error = color(&store, "a", "ctx", Some(bad)).unwrap_err();
        assert!(error.contains("paleta"), "{bad:?}: {error}");
        assert_eq!(store.view(), state, "{bad:?}");
    }
    for bad_key in [
        "",
        "not json",
        "[]",
        "[\"only\"]",
        "[\"a\",\"b\",\"c\"]",
        "[1,2]",
        "{\"a\":\"b\"}",
        "\"x\"",
    ] {
        assert!(
            store
                .update(Change::ConnectionColor {
                    key: bad_key.into(),
                    color: Some("red".into())
                })
                .is_err(),
            "{bad_key:?}"
        );
        assert!(
            store
                .update(Change::ConnectionFavorite {
                    key: bad_key.into(),
                    favorite: true
                })
                .is_err(),
            "{bad_key:?}"
        );
    }
    let too_long = serde_json::to_string(&["x".repeat(MAX_ALIAS_KEY), "y".into()]).unwrap();
    assert!(
        store
            .update(Change::ConnectionFavorite {
                key: too_long,
                favorite: true
            })
            .is_err()
    );
    assert_eq!(store.view(), state);
    assert_eq!(
        std::fs::read(&path).unwrap(),
        before,
        "the file was not touched"
    );
    cleanup(dir);
}

#[test]
fn the_limit_stops_new_marks_but_not_changes_or_removals() {
    let store = PreferencesStore::default();
    for n in 0..MAX_MARKS {
        favorite(&store, "a", &format!("ctx-{n}"), true).unwrap();
    }
    assert_eq!(store.view().preferences.connections.len(), MAX_MARKS);
    let error = favorite(&store, "a", "one-more", true).unwrap_err();
    assert!(error.contains(&MAX_MARKS.to_string()), "{error}");
    assert!(color(&store, "a", "one-more", Some("red")).is_err());
    assert_eq!(store.view().preferences.connections.len(), MAX_MARKS);
    // A connection that already has a mark can still change, and a removal frees room.
    color(&store, "a", "ctx-0", Some("pink")).unwrap();
    favorite(&store, "a", "ctx-1", true).unwrap();
    assert_eq!(store.view().preferences.connections.len(), MAX_MARKS);
    favorite(&store, "a", "ctx-2", false).unwrap();
    assert_eq!(store.view().preferences.connections.len(), MAX_MARKS - 1);
    favorite(&store, "a", "one-more", true).unwrap();
    assert_eq!(store.view().preferences.connections.len(), MAX_MARKS);
}

#[test]
fn marks_in_a_file_that_break_a_rule_are_dropped_alone_and_counted() {
    let (path, dir) = file();
    let good = key("a", "good");
    write(
        &path,
        json!({
            "version": 2,
            "connections": {
                good.clone(): {"color": "teal", "favorite": true},
                key("a", "only-star"): {"favorite": true},
                key("a", "only-colour"): {"color": "purple"},
                key("a", "bad-colour"): {"color": "#ff0000", "favorite": true},
                key("a", "css"): {"color": "red; x: y"},
                key("a", "bad-star"): {"color": "red", "favorite": "yes"},
                key("a", "number-colour"): {"color": 3},
                key("a", "not-an-object"): "red",
                key("a", "list"): ["red"],
                "not a key": {"color": "red"},
                "[\"one\"]": {"color": "red"},
            },
        })
        .to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert_eq!(view.dropped, 8);
    let marks = &view.preferences.connections;
    assert_eq!(marks.len(), 3);
    assert_eq!(marks[&good], mark(Some("teal"), true));
    assert_eq!(marks[&key("a", "only-star")], mark(None, true));
    assert_eq!(marks[&key("a", "only-colour")], mark(Some("purple"), false));
    cleanup(dir);
}

#[test]
fn an_empty_mark_in_a_file_is_not_kept_and_is_not_an_error() {
    let (path, dir) = file();
    write(
        &path,
        json!({
            "version": 2,
            "connections": {
                key("a", "none"): {},
                key("a", "nulls"): {"color": null, "favorite": false},
            },
        })
        .to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert!(view.preferences.connections.is_empty());
    assert_eq!(view.dropped, 0);
    cleanup(dir);
}

#[test]
fn a_connections_field_of_the_wrong_shape_falls_back_to_none_and_the_rest_is_kept() {
    for wrong in [json!([]), json!("red"), json!(7), json!(null), json!(true)] {
        let (path, dir) = file();
        write(
            &path,
            json!({"version": 2, "theme": "dark", "connections": wrong}).to_string(),
        );
        let view = PreferencesStore::open(path).view();
        assert!(view.preferences.connections.is_empty(), "{wrong}");
        assert_eq!(view.dropped, 1, "{wrong}");
        assert_eq!(view.preferences.theme, "dark");
        cleanup(dir);
    }
}

#[test]
fn more_marks_in_a_file_than_the_limit_keep_the_first_and_count_the_rest() {
    let (path, dir) = file();
    let entries: Map<String, Value> = (0..MAX_MARKS + 5)
        .map(|n| (key("a", &format!("ctx-{n:04}")), json!({"favorite": true})))
        .collect();
    write(
        &path,
        json!({"version": 2, "connections": entries}).to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert_eq!(view.preferences.connections.len(), MAX_MARKS);
    assert_eq!(view.dropped, 5);
    cleanup(dir);
}

#[test]
fn restoring_defaults_clears_the_marks_only_when_asked() {
    let store = PreferencesStore::default();
    alias(&store, "a", "prod", "Produção").unwrap();
    color(&store, "a", "prod", Some("red")).unwrap();
    favorite(&store, "a", "prod", true).unwrap();
    for scope in [
        ResetScope::Aliases,
        ResetScope::Columns,
        ResetScope::Shortcuts,
        ResetScope::Appearance,
    ] {
        store.update(Change::Reset { scope }).unwrap();
        assert_eq!(store.view().preferences.connections.len(), 1, "{scope:?}");
    }
    let view = store
        .update(Change::Reset {
            scope: ResetScope::Connections,
        })
        .unwrap();
    assert!(view.preferences.connections.is_empty());
    assert!(
        view.preferences.aliases.is_empty(),
        "the alias went with Aliases above"
    );
    favorite(&store, "a", "prod", true).unwrap();
    let view = store
        .update(Change::Reset {
            scope: ResetScope::All,
        })
        .unwrap();
    assert_eq!(view.preferences, Preferences::default());
}

#[test]
fn the_changes_for_marks_come_only_in_their_known_shapes() {
    let ok = |text: &str| serde_json::from_str::<Change>(text);
    assert_eq!(
        ok(r#"{"kind":"connectionColor","key":"[\"a\",\"b\"]","color":"red"}"#).unwrap(),
        Change::ConnectionColor {
            key: "[\"a\",\"b\"]".into(),
            color: Some("red".into())
        }
    );
    assert_eq!(
        ok(r#"{"kind":"connectionColor","key":"[\"a\",\"b\"]","color":null}"#).unwrap(),
        Change::ConnectionColor {
            key: "[\"a\",\"b\"]".into(),
            color: None
        }
    );
    assert_eq!(
        ok(r#"{"kind":"connectionFavorite","key":"[\"a\",\"b\"]","favorite":true}"#).unwrap(),
        Change::ConnectionFavorite {
            key: "[\"a\",\"b\"]".into(),
            favorite: true
        }
    );
    assert_eq!(
        ok(r#"{"kind":"reset","scope":"connections"}"#).unwrap(),
        Change::Reset {
            scope: ResetScope::Connections
        }
    );
    for bad in [
        r#"{"kind":"connectionColor","key":"[\"a\",\"b\"]","color":"red","extra":1}"#,
        r#"{"kind":"connectionColor","color":"red"}"#,
        r#"{"kind":"connectionColor","key":"[\"a\",\"b\"]","color":5}"#,
        r#"{"kind":"connectionFavorite","key":"[\"a\",\"b\"]"}"#,
        r#"{"kind":"connectionFavorite","key":"[\"a\",\"b\"]","favorite":"yes"}"#,
        r#"{"kind":"connectionFavorite","key":"[\"a\",\"b\"]","favorite":1}"#,
        r#"{"kind":"connectionMark","key":"[\"a\",\"b\"]"}"#,
    ] {
        assert!(ok(bad).is_err(), "{bad}");
    }
}

#[test]
fn the_view_carries_the_marks_in_camel_case_and_nothing_else() {
    let store = PreferencesStore::default();
    color(&store, "a", "ctx", Some("pink")).unwrap();
    let shown = serde_json::to_value(store.view()).unwrap();
    assert_eq!(
        shown["preferences"]["connections"],
        json!({key("a", "ctx"): {"color": "pink", "favorite": false}})
    );
    assert_eq!(shown["schemaVersion"], SCHEMA_VERSION);
}

#[test]
fn a_failed_save_keeps_the_mark_in_memory_and_says_so() {
    let (path, dir) = file();
    // A directory where the temporary file should go makes the save fail.
    std::fs::create_dir_all(path.with_extension("tmp")).unwrap();
    let store = PreferencesStore::open(path);
    let view = favorite(&store, "a", "ctx", true).unwrap();
    assert_eq!(view.problem.as_ref().map(|p| p.kind), Some("save-failed"));
    assert!(view.preferences.connections[&key("a", "ctx")].favorite);
    cleanup(dir);
}

// --- protection of a context ------------------------------------------------------------

fn protect(
    store: &PreferencesStore,
    source: &str,
    name: &str,
    mode: Option<&str>,
) -> Result<View, String> {
    store.update(Change::ConnectionProtection {
        key: key(source, name),
        mode: mode.map(str::to_string),
    })
}

#[test]
fn a_protection_is_saved_with_a_fixed_word_and_read_back() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    protect(&store, "a/config", "prod", Some("protected")).unwrap();
    protect(&store, "a/config", "audit", Some("readonly")).unwrap();
    let document = saved(&path);
    assert_eq!(
        document["protection"],
        json!({key("a/config", "prod"): "protected", key("a/config", "audit"): "readonly"})
    );
    assert_eq!(document["version"], SCHEMA_VERSION);
    let reopened = PreferencesStore::open(path).view();
    assert_eq!(reopened.dropped, 0);
    assert_eq!(reopened.preferences.protection.len(), 2);
    assert_eq!(
        reopened.preferences.protection[&key("a/config", "audit")],
        "readonly"
    );
    cleanup(dir);
}

#[test]
fn only_the_two_modes_and_a_valid_key_are_accepted_and_a_refusal_changes_nothing() {
    let store = PreferencesStore::default();
    protect(&store, "a", "prod", Some("protected")).unwrap();
    let before = store.view();
    for mode in ["normal", "", "Protected", "read-only", "write", "readonly "] {
        assert!(
            protect(&store, "a", "prod", Some(mode)).is_err(),
            "{mode:?}"
        );
    }
    for key in [
        "",
        "prod",
        "[]",
        "[\"a\"]",
        "[\"a\",\"b\",\"c\"]",
        "{\"a\":\"b\"}",
        "[1,2]",
    ] {
        let result = store.update(Change::ConnectionProtection {
            key: key.to_string(),
            mode: Some("readonly".into()),
        });
        assert!(result.is_err(), "{key:?}");
    }
    assert_eq!(store.view(), before);
}

#[test]
fn taking_a_protection_off_removes_it_and_a_second_removal_is_harmless() {
    let store = PreferencesStore::default();
    protect(&store, "a", "prod", Some("readonly")).unwrap();
    assert!(
        protect(&store, "a", "prod", None)
            .unwrap()
            .preferences
            .protection
            .is_empty()
    );
    assert!(protect(&store, "a", "prod", None).is_ok());
    // A mode can change straight to the other one.
    protect(&store, "a", "prod", Some("protected")).unwrap();
    let view = protect(&store, "a", "prod", Some("readonly")).unwrap();
    assert_eq!(view.preferences.protection.len(), 1);
    assert_eq!(view.preferences.protection[&key("a", "prod")], "readonly");
}

#[test]
fn the_number_of_protected_contexts_is_limited_and_changing_one_still_works_at_the_limit() {
    let store = PreferencesStore::default();
    for index in 0..crate::protection::MAX_PROTECTED {
        protect(&store, "a", &format!("ctx-{index}"), Some("protected")).unwrap();
    }
    let error = protect(&store, "a", "one-more", Some("protected")).unwrap_err();
    assert!(error.contains("limite"), "{error}");
    assert_eq!(
        store.view().preferences.protection.len(),
        crate::protection::MAX_PROTECTED
    );
    protect(&store, "a", "ctx-0", Some("readonly")).unwrap();
    protect(&store, "a", "ctx-1", None).unwrap();
    protect(&store, "a", "one-more", Some("protected")).unwrap();
}

#[test]
fn a_damaged_protection_entry_is_dropped_alone_and_counted() {
    let (path, dir) = file();
    write(
        &path,
        json!({
            "version": SCHEMA_VERSION,
            "protection": {
                key("a", "ok"): "protected",
                key("a", "also-ok"): "readonly",
                key("a", "bad-mode"): "normal",
                key("a", "number"): 1,
                "not a key": "readonly",
            },
        })
        .to_string(),
    );
    let view = PreferencesStore::open(path.clone()).view();
    assert_eq!(view.dropped, 3);
    assert_eq!(view.preferences.protection.len(), 2);
    // A protection of the wrong shape is dropped as a whole and counted once.
    write(
        &path,
        json!({"version": SCHEMA_VERSION, "protection": ["a"]}).to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert_eq!((view.dropped, view.preferences.protection.len()), (1, 0));
    cleanup(dir);
}

#[test]
fn a_version_two_file_has_no_protection_and_the_next_save_is_the_current_version() {
    let (path, dir) = file();
    let old = json!({
        "version": 2,
        "language": "en",
        // Version 2 never had the field: what sits there is unknown, not a protection.
        "protection": {key("a", "prod"): "readonly"},
        "aliases": {key("a", "prod"): "Produção"},
    })
    .to_string();
    write(&path, &old);
    let store = PreferencesStore::open(path.clone());
    let view = store.view();
    assert_eq!(view.migrated_from, Some(2));
    assert!(view.preferences.protection.is_empty());
    assert_eq!(view.dropped, 0);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), old);
    protect(&store, "a", "dev", Some("protected")).unwrap();
    let document = saved(&path);
    assert_eq!(document["version"], SCHEMA_VERSION);
    assert_eq!(
        document["protection"],
        json!({key("a", "dev"): "protected"})
    );
    assert_eq!(document["aliases"][key("a", "prod")], "Produção");
    cleanup(dir);
}

#[test]
fn a_file_of_a_newer_version_is_not_read_so_an_old_build_never_drops_a_protection() {
    let (path, dir) = file();
    write(
        &path,
        json!({"version": SCHEMA_VERSION + 1, "protection": {key("a", "p"): "readonly"}})
            .to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert_eq!(view.problem.as_ref().map(|p| p.kind), Some("newer"));
    cleanup(dir);
}

#[test]
fn resetting_the_marks_or_everything_never_lifts_a_protection() {
    let store = PreferencesStore::default();
    color(&store, "a", "prod", Some("red")).unwrap();
    protect(&store, "a", "prod", Some("readonly")).unwrap();
    store
        .update(Change::Alias {
            key: key("a", "prod"),
            alias: Some("Produção".into()),
        })
        .unwrap();
    for scope in [
        ResetScope::Connections,
        ResetScope::Aliases,
        ResetScope::Columns,
        ResetScope::Shortcuts,
        ResetScope::Appearance,
        ResetScope::All,
    ] {
        let view = store.update(Change::Reset { scope }).unwrap();
        assert_eq!(
            view.preferences.protection[&key("a", "prod")],
            "readonly",
            "{scope:?}"
        );
    }
    let view = store.view();
    assert!(view.preferences.connections.is_empty() && view.preferences.aliases.is_empty());
}

#[test]
fn the_backend_guard_follows_every_change_and_the_file_that_was_read() {
    let (path, dir) = file();
    let guard = crate::protection::Protection::default();
    let prod = (String::from("a/config"), String::from("prod"));
    let now = std::time::Instant::now();

    let store = PreferencesStore::open(path.clone()).linked(guard.clone());
    assert!(guard.check(&prod, now).is_ok());
    protect(&store, "a/config", "prod", Some("readonly")).unwrap();
    assert!(guard.check(&prod, now).is_err());
    protect(&store, "a/config", "prod", Some("protected")).unwrap();
    assert!(guard.check(&prod, now).is_err());
    guard.unlock(&prod, 5, now).unwrap();
    assert!(guard.check(&prod, now).is_ok());
    // An unrelated preference keeps the unlock; taking the mark off opens the context.
    store
        .update(Change::Theme {
            value: "light".into(),
        })
        .unwrap();
    assert!(guard.check(&prod, now).is_ok());
    protect(&store, "a/config", "prod", None).unwrap();
    assert!(guard.check(&prod, now).is_ok());
    protect(&store, "a/config", "prod", Some("protected")).unwrap();
    assert!(
        guard.check(&prod, now).is_err(),
        "the unlock did not survive"
    );

    // A new run reads the file: the context starts locked, and nothing of the unlock was saved.
    guard.unlock(&prod, 60, now).unwrap();
    let fresh = crate::protection::Protection::default();
    let _reopened = PreferencesStore::open(path.clone()).linked(fresh.clone());
    assert!(fresh.check(&prod, now).is_err());
    assert!(!std::fs::read_to_string(&path).unwrap().contains("unlock"));
    cleanup(dir);
}

#[test]
fn the_guard_holds_even_when_the_file_cannot_be_written() {
    let (path, dir) = file();
    // A directory where the temporary file should go: every save fails.
    std::fs::create_dir_all(path.with_extension("tmp")).unwrap();
    let guard = crate::protection::Protection::default();
    let store = PreferencesStore::open(path).linked(guard.clone());
    let view = protect(&store, "a", "prod", Some("readonly")).unwrap();
    assert_eq!(view.problem.as_ref().map(|p| p.kind), Some("save-failed"));
    let prod = (String::from("a"), String::from("prod"));
    assert!(guard.check(&prod, std::time::Instant::now()).is_err());
    cleanup(dir);
}

#[test]
fn a_store_that_was_never_linked_still_works() {
    let store = PreferencesStore::default();
    assert!(protect(&store, "a", "prod", Some("readonly")).is_ok());
}

#[test]
fn an_unusable_file_takes_the_marks_off_for_the_session_and_the_notice_says_so() {
    // The marks live in the preferences file, so a file that cannot be read gives
    // the defaults, and with them no protection. That is a known limit (a guard that cannot be read
    // cannot be guessed at), so it is pinned here and the notice tells the person to mark again.
    let (path, dir) = file();
    let prod = (String::from("a/config"), String::from("prod"));
    let now = std::time::Instant::now();
    let store = PreferencesStore::open(path.clone());
    protect(&store, "a/config", "prod", Some("readonly")).unwrap();
    let saved = crate::protection::Protection::default();
    let _ = PreferencesStore::open(path.clone()).linked(saved.clone());
    assert!(saved.check(&prod, now).is_err(), "the mark was saved");

    write(&path, b"{ not json");
    let broken = crate::protection::Protection::default();
    let store = PreferencesStore::open(path.clone()).linked(broken.clone());
    assert!(broken.check(&prod, now).is_ok(), "defaults carry no mark");
    let problem = store.view().problem.unwrap();
    assert_eq!(problem.kind, "unreadable");
    assert!(
        problem.message.contains("marcas de proteção")
            && problem.message.contains("marque-os de novo"),
        "{}",
        problem.message
    );
    cleanup(dir);
}

// --- saved port-forwards -------------------------------------------------------

fn new_forward(source: &str, context: &str, name: &str, port: u16) -> NewSaved {
    NewSaved {
        label: format!("{name} local"),
        context: key(source, context),
        namespace: "team-a".into(),
        kind: crate::saved_forwards::SavedKind::Service,
        name: name.into(),
        remote_port: port,
        local_port: 0,
        address: crate::port_forward::Loopback::V4,
        follow: true,
    }
}

fn save_forward(store: &PreferencesStore, forward: NewSaved) -> Result<View, String> {
    store.update(Change::SavedForwardAdd { forward })
}

fn forged(entry: Value) -> Value {
    json!({"version": SCHEMA_VERSION, "forwards": [entry]})
}

fn good_entry() -> Value {
    json!({
        "id": "sf-1", "label": "Web", "context": key("a", "dev"), "namespace": "team-a",
        "kind": "service", "name": "web", "remotePort": 80, "localPort": 8080,
        "address": "127.0.0.1", "follow": true
    })
}

#[test]
fn a_saved_forward_keeps_only_a_reference_and_survives_closing_and_opening() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    let view = save_forward(&store, new_forward("a", "dev", "web", 80)).unwrap();
    assert_eq!(view.preferences.forwards.len(), 1);
    let entry = &view.preferences.forwards[0];
    assert_eq!(entry.id, "sf-1");
    assert_eq!(entry.label, "web local");
    assert_eq!(entry.local_port, 0);
    // The file holds exactly the reference: no kubeconfig, token, Secret, Pod UID or content.
    let document = saved(&path);
    assert_eq!(document["version"], SCHEMA_VERSION);
    let mut fields: Vec<&str> = document["forwards"][0]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    fields.sort_unstable();
    assert_eq!(
        fields,
        [
            "address",
            "context",
            "follow",
            "id",
            "kind",
            "label",
            "localPort",
            "name",
            "namespace",
            "remotePort"
        ]
    );
    let reopened = PreferencesStore::open(path).view();
    assert_eq!(reopened.preferences.forwards, view.preferences.forwards);
    assert_eq!(reopened.dropped, 0);
    cleanup(dir);
}

#[test]
fn saving_refuses_what_a_forward_cannot_be() {
    let store = PreferencesStore::default();
    let mut cases: Vec<(&str, NewSaved)> = vec![];
    let mut bad = |name: &'static str, edit: &dyn Fn(&mut NewSaved)| {
        let mut forward = new_forward("a", "dev", "web", 80);
        edit(&mut forward);
        cases.push((name, forward));
    };
    bad("empty label", &|f| f.label = "   ".into());
    bad("long label", &|f| f.label = "x".repeat(81));
    bad("control in label", &|f| f.label = "a\u{0007}b".into());
    bad("bidi in label", &|f| f.label = "a\u{202e}b".into());
    bad("context not a key", &|f| f.context = "dev".into());
    bad("context of three", &|f| {
        f.context = "[\"a\",\"b\",\"c\"]".into()
    });
    bad("namespace upper", &|f| f.namespace = "Team".into());
    bad("namespace slash", &|f| f.namespace = "a/b".into());
    bad("namespace empty", &|f| f.namespace = String::new());
    bad("service with dot", &|f| f.name = "a.b".into());
    bad("service long", &|f| f.name = "a".repeat(64));
    bad("zero remote port", &|f| f.remote_port = 0);
    bad("pod followed", &|f| {
        f.kind = crate::saved_forwards::SavedKind::Pod
    });
    for (name, forward) in cases {
        let before = store.view().preferences.forwards.clone();
        assert!(save_forward(&store, forward).is_err(), "{name} was saved");
        assert_eq!(store.view().preferences.forwards, before, "{name}");
    }
    // A Pod may have a dotted name, and is never followed.
    let mut pod = new_forward("a", "dev", "web-0.v1", 8080);
    pod.kind = crate::saved_forwards::SavedKind::Pod;
    pod.follow = false;
    save_forward(&store, pod).unwrap();
}

#[test]
fn the_same_target_is_not_saved_twice_and_the_list_has_a_limit() {
    let store = PreferencesStore::default();
    save_forward(&store, new_forward("a", "dev", "web", 80)).unwrap();
    let mut again = new_forward("a", "dev", "web", 80);
    again.label = "Another name".into();
    again.follow = false;
    assert!(
        save_forward(&store, again)
            .unwrap_err()
            .contains("já está salvo")
    );
    // Another port, address or local port is another forward.
    save_forward(&store, new_forward("a", "dev", "web", 81)).unwrap();
    let mut local = new_forward("a", "dev", "web", 80);
    local.local_port = 9000;
    save_forward(&store, local).unwrap();
    let mut v6 = new_forward("a", "dev", "web", 80);
    v6.address = crate::port_forward::Loopback::V6;
    save_forward(&store, v6).unwrap();
    for index in store.view().preferences.forwards.len()..MAX_SAVED {
        save_forward(&store, new_forward("a", "dev", &format!("svc-{index}"), 80)).unwrap();
    }
    let error = save_forward(&store, new_forward("a", "dev", "one-more", 80)).unwrap_err();
    assert!(error.contains(&MAX_SAVED.to_string()));
    assert_eq!(store.view().preferences.forwards.len(), MAX_SAVED);
}

#[test]
fn ids_are_made_by_the_backend_never_reused_in_a_row_and_removing_is_exact() {
    let store = PreferencesStore::default();
    save_forward(&store, new_forward("a", "dev", "one", 80)).unwrap();
    save_forward(&store, new_forward("a", "dev", "two", 80)).unwrap();
    store
        .update(Change::SavedForwardRemove { id: "sf-1".into() })
        .unwrap();
    let view = save_forward(&store, new_forward("a", "dev", "three", 80)).unwrap();
    let ids: Vec<&str> = view
        .preferences
        .forwards
        .iter()
        .map(|saved| saved.id.as_str())
        .collect();
    assert_eq!(ids, ["sf-2", "sf-3"]);
    assert!(
        store
            .update(Change::SavedForwardRemove { id: "sf-1".into() })
            .is_err()
    );
    assert!(
        store
            .update(Change::SavedForwardRemove { id: "sf-9".into() })
            .is_err()
    );
    assert_eq!(store.view().preferences.forwards.len(), 2);
}

#[test]
fn a_forged_file_cannot_bind_outside_loopback_or_carry_a_wrong_shape() {
    let cases: Vec<(&str, Value)> = {
        let mut list = vec![];
        let mut edit = |name: &'static str, field: &str, value: Value| {
            let mut entry = good_entry();
            entry[field] = value;
            list.push((name, entry));
        };
        edit("all interfaces", "address", json!("0.0.0.0"));
        edit("all interfaces v6", "address", json!("::"));
        edit("a lan address", "address", json!("192.168.0.10"));
        edit("a name", "address", json!("localhost"));
        edit("address not text", "address", json!(4));
        edit("kind", "kind", json!("deployment"));
        edit("zero remote port", "remotePort", json!(0));
        edit("huge remote port", "remotePort", json!(70000));
        edit("negative local port", "localPort", json!(-1));
        edit("local port as text", "localPort", json!("80"));
        edit("id", "id", json!("../x"));
        edit("id empty number", "id", json!("sf-"));
        edit("id too long", "id", json!("sf-1234567890"));
        edit("context", "context", json!("not a key"));
        edit("namespace", "namespace", json!("A/B"));
        edit("label", "label", json!("a\nb"));
        edit("follow not bool", "follow", json!("yes"));
        edit("pod followed", "kind", json!("pod"));
        list
    };
    for (name, entry) in cases {
        let (path, dir) = file();
        write(&path, forged(entry).to_string());
        let view = PreferencesStore::open(path).view();
        assert!(view.preferences.forwards.is_empty(), "{name} was kept");
        assert_eq!(view.dropped, 1, "{name}");
        assert!(
            view.problem.is_none(),
            "{name}: the rest of the file is still used"
        );
        cleanup(dir);
    }
    // And a missing field.
    let mut entry = good_entry();
    entry.as_object_mut().unwrap().remove("address");
    let (path, dir) = file();
    write(&path, forged(entry).to_string());
    assert!(
        PreferencesStore::open(path)
            .view()
            .preferences
            .forwards
            .is_empty()
    );
    cleanup(dir);
    // The good one is kept, with the unknown field ignored and not written back.
    let mut entry = good_entry();
    entry["extra"] = json!({"token": "secret"});
    let (path, dir) = file();
    write(&path, forged(entry).to_string());
    let store = PreferencesStore::open(path.clone());
    assert_eq!(store.view().preferences.forwards.len(), 1);
    assert_eq!(store.view().dropped, 0);
    save_forward(&store, new_forward("a", "dev", "other", 80)).unwrap();
    assert!(!std::fs::read_to_string(&path).unwrap().contains("secret"));
    cleanup(dir);
}

#[test]
fn a_forged_list_is_cut_at_the_limit_and_duplicates_are_dropped() {
    let mut entries = vec![];
    for index in 0..(MAX_SAVED + 5) {
        let mut entry = good_entry();
        entry["id"] = json!(format!("sf-{}", index + 1));
        entry["name"] = json!(format!("svc-{index}"));
        entries.push(entry);
    }
    // A repeated id and a repeated target.
    let mut same_id = good_entry();
    same_id["name"] = json!("other-name");
    entries.push(same_id);
    let mut same_target = good_entry();
    same_target["id"] = json!("sf-900");
    same_target["name"] = json!("svc-0");
    entries.push(same_target);
    let (path, dir) = file();
    write(
        &path,
        json!({"version": SCHEMA_VERSION, "forwards": entries}).to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert_eq!(view.preferences.forwards.len(), MAX_SAVED);
    assert_eq!(view.dropped, 5 + 2);
    cleanup(dir);
    // Not a list at all.
    let (path, dir) = file();
    write(
        &path,
        json!({"version": SCHEMA_VERSION, "forwards": {"a": 1}}).to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert!(view.preferences.forwards.is_empty());
    assert_eq!(view.dropped, 1);
    cleanup(dir);
}

#[test]
fn a_version_three_file_has_no_saved_forwards_and_the_next_save_is_the_current_version() {
    let (path, dir) = file();
    let old = json!({
        "version": 3,
        "language": "en",
        "protection": {key("a", "prod"): "readonly"},
        // Version 3 never had the field: what sits there is unknown, not a saved forward.
        "forwards": [good_entry()],
    })
    .to_string();
    write(&path, &old);
    let store = PreferencesStore::open(path.clone());
    let view = store.view();
    assert_eq!(view.migrated_from, Some(3));
    assert!(view.preferences.forwards.is_empty());
    assert_eq!(view.dropped, 0);
    assert_eq!(view.schema_version, SCHEMA_VERSION);
    // The protection of the old file is kept as it was.
    assert_eq!(view.preferences.protection.len(), 1);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), old);
    save_forward(&store, new_forward("a", "dev", "web", 80)).unwrap();
    let document = saved(&path);
    assert_eq!(document["version"], SCHEMA_VERSION);
    assert_eq!(document["forwards"].as_array().unwrap().len(), 1);
    assert_eq!(
        document["protection"],
        json!({key("a", "prod"): "readonly"})
    );
    cleanup(dir);
}

#[test]
fn a_file_of_a_newer_version_is_not_read_so_an_old_build_never_drops_a_saved_forward() {
    let (path, dir) = file();
    write(
        &path,
        json!({"version": SCHEMA_VERSION + 1, "forwards": [good_entry()]}).to_string(),
    );
    let store = PreferencesStore::open(path.clone());
    let view = store.view();
    assert_eq!(view.problem.as_ref().map(|p| p.kind), Some("newer"));
    assert!(view.preferences.forwards.is_empty());
    // The newer file is moved aside whole, not overwritten, when something is saved.
    save_forward(&store, new_forward("a", "dev", "web", 80)).unwrap();
    assert!(names(&dir).contains(&"preferences.json.newer".to_string()));
    cleanup(dir);
}

#[test]
fn resetting_everything_keeps_the_saved_forwards_and_the_protection() {
    let store = PreferencesStore::default();
    save_forward(&store, new_forward("a", "dev", "web", 80)).unwrap();
    protect(&store, "a", "prod", Some("protected")).unwrap();
    store
        .update(Change::Theme {
            value: "light".into(),
        })
        .unwrap();
    let view = store
        .update(Change::Reset {
            scope: ResetScope::All,
        })
        .unwrap();
    assert_eq!(view.preferences.theme, "dark");
    assert_eq!(view.preferences.forwards.len(), 1);
    assert_eq!(view.preferences.protection.len(), 1);
    for scope in [
        ResetScope::Aliases,
        ResetScope::Columns,
        ResetScope::Shortcuts,
        ResetScope::Connections,
        ResetScope::Appearance,
    ] {
        let view = store.update(Change::Reset { scope }).unwrap();
        assert_eq!(view.preferences.forwards.len(), 1, "{scope:?}");
    }
}

#[test]
fn a_failed_save_keeps_the_saved_forward_in_memory_and_says_so() {
    let (path, dir) = file();
    // A directory where the temporary file should go makes the save fail.
    std::fs::create_dir_all(path.with_extension("tmp")).unwrap();
    let store = PreferencesStore::open(path);
    let view = save_forward(&store, new_forward("a", "dev", "web", 80)).unwrap();
    assert_eq!(view.problem.as_ref().map(|p| p.kind), Some("save-failed"));
    assert_eq!(store.view().preferences.forwards.len(), 1);
    assert!(store.saved_forward("sf-1").is_some());
    assert!(store.saved_forward("sf-2").is_none());
    cleanup(dir);
}

// --- the themes Castanho and Alto contraste ------------------------------------

#[test]
fn the_closed_set_of_themes_has_the_five_choices_and_dark_stays_the_default() {
    assert_eq!(THEMES, ["system", "light", "dark", "brown", "contrast"]);
    assert_eq!(DEFAULT_THEME, "dark");
}

#[test]
fn the_new_themes_are_saved_read_back_and_reset_with_the_appearance() {
    for theme in ["brown", "contrast"] {
        let (path, dir) = file();
        let store = PreferencesStore::open(path.clone());
        let view = store
            .update(Change::Theme {
                value: theme.into(),
            })
            .unwrap();
        assert_eq!(view.preferences.theme, theme);
        let document = saved(&path);
        assert_eq!(document["theme"], theme);
        assert_eq!(document["version"], SCHEMA_VERSION);
        let reopened = PreferencesStore::open(path.clone()).view();
        assert_eq!(reopened.preferences.theme, theme, "{theme}");
        assert_eq!(reopened.dropped, 0);
        assert!(reopened.problem.is_none());
        assert_eq!(reopened.migrated_from, None);
        let after = store
            .update(Change::Reset {
                scope: ResetScope::Appearance,
            })
            .unwrap();
        assert_eq!(after.preferences.theme, DEFAULT_THEME, "{theme}");
        cleanup(dir);
    }
}

#[test]
fn a_file_older_than_version_five_cannot_hold_a_new_theme_so_the_default_applies() {
    for version in [1, 2, 3, 4] {
        for theme in ["brown", "contrast"] {
            let (path, dir) = file();
            let old = json!({"version": version, "language": "en", "theme": theme}).to_string();
            write(&path, &old);
            let store = PreferencesStore::open(path.clone());
            let view = store.view();
            assert_eq!(view.migrated_from, Some(version), "v{version} {theme}");
            assert_eq!(view.preferences.theme, DEFAULT_THEME, "v{version} {theme}");
            // The rest of the old file is read as always, and nothing is reported as damage.
            assert_eq!(view.preferences.language, "en");
            assert_eq!(view.dropped, 0);
            assert!(view.problem.is_none());
            // Nothing is written until the user changes something.
            assert_eq!(std::fs::read_to_string(&path).unwrap(), old);
            store
                .update(Change::Language {
                    value: "pt-BR".into(),
                })
                .unwrap();
            let document = saved(&path);
            assert_eq!(document["version"], SCHEMA_VERSION);
            assert_eq!(document["theme"], DEFAULT_THEME);
            cleanup(dir);
        }
    }
}

#[test]
fn an_old_file_keeps_the_theme_it_could_hold() {
    for version in [1, 2, 3, 4] {
        for theme in ["system", "light", "dark"] {
            let (path, dir) = file();
            write(
                &path,
                json!({"version": version, "theme": theme}).to_string(),
            );
            let view = PreferencesStore::open(path).view();
            assert_eq!(view.preferences.theme, theme, "v{version}");
            assert_eq!(view.migrated_from, Some(version));
            cleanup(dir);
        }
    }
}

#[test]
fn a_current_file_with_a_forged_theme_drops_only_that_field() {
    for forged in [
        json!("Brown"),
        json!("high-contrast"),
        json!(""),
        json!(5),
        json!(["contrast"]),
        json!(null),
    ] {
        let (path, dir) = file();
        write(
            &path,
            json!({"version": SCHEMA_VERSION, "language": "en", "theme": forged}).to_string(),
        );
        let view = PreferencesStore::open(path).view();
        assert_eq!(view.preferences.theme, DEFAULT_THEME, "{forged}");
        assert_eq!(view.preferences.language, "en", "{forged}");
        assert_eq!(view.dropped, 1, "{forged}");
        assert!(view.problem.is_none(), "{forged}");
        cleanup(dir);
    }
}

#[test]
fn a_file_of_a_newer_version_is_not_read_so_an_old_build_never_loses_the_new_theme() {
    let (path, dir) = file();
    write(
        &path,
        json!({"version": SCHEMA_VERSION + 1, "theme": "contrast"}).to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert_eq!(view.problem.as_ref().map(|p| p.kind), Some("newer"));
    assert_eq!(view.preferences.theme, DEFAULT_THEME);
    // What the previous build (version 5, which knows the themes) does with a file this build wrote: it
    // refuses it whole.
    let steps: [Step; 5] = [|b| b, |b| b, |b| b, |b| b, |b| b];
    let written = json!({"version": SCHEMA_VERSION, "theme": "brown"});
    assert!(matches!(
        migrate_with(written, &steps, SCHEMA_VERSION - 1),
        Err(Unusable::Newer(version)) if version == SCHEMA_VERSION
    ));
    cleanup(dir);
}

// --- the density of the tables ----------------------------------------------------

#[test]
fn the_closed_set_of_densities_has_two_choices_and_compact_stays_the_default() {
    assert_eq!(DENSITIES, ["comfortable", "compact"]);
    assert_eq!(DEFAULT_DENSITY, "compact");
    assert_eq!(Preferences::default().density, "compact");
    // The density came with version 6; the schema has moved on since (it is 7 now).
    assert!(std::hint::black_box(SCHEMA_VERSION) >= 6);
}

#[test]
fn the_density_is_saved_read_back_and_reset_with_the_appearance() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    let view = store
        .update(Change::Density {
            value: "comfortable".into(),
        })
        .unwrap();
    assert_eq!(view.preferences.density, "comfortable");
    let document = saved(&path);
    assert_eq!(document["density"], "comfortable");
    assert_eq!(document["version"], SCHEMA_VERSION);
    let reopened = PreferencesStore::open(path.clone()).view();
    assert_eq!(reopened.preferences.density, "comfortable");
    assert_eq!(reopened.dropped, 0);
    assert!(reopened.problem.is_none());
    assert_eq!(reopened.migrated_from, None);
    // Changing another thing keeps it, and "reset all" and "reset appearance" give the default back.
    store
        .update(Change::Theme {
            value: "light".into(),
        })
        .unwrap();
    assert_eq!(store.view().preferences.density, "comfortable");
    let after = store
        .update(Change::Reset {
            scope: ResetScope::Appearance,
        })
        .unwrap();
    assert_eq!(after.preferences.density, DEFAULT_DENSITY);
    assert_eq!(after.preferences.theme, DEFAULT_THEME);
    store
        .update(Change::Density {
            value: "comfortable".into(),
        })
        .unwrap();
    let all = store
        .update(Change::Reset {
            scope: ResetScope::All,
        })
        .unwrap();
    assert_eq!(all.preferences.density, DEFAULT_DENSITY);
    // The other resets leave it alone.
    store
        .update(Change::Density {
            value: "comfortable".into(),
        })
        .unwrap();
    for scope in [
        ResetScope::Aliases,
        ResetScope::Columns,
        ResetScope::Shortcuts,
        ResetScope::Connections,
    ] {
        let view = store.update(Change::Reset { scope }).unwrap();
        assert_eq!(view.preferences.density, "comfortable");
    }
    cleanup(dir);
}

#[test]
fn an_unknown_density_is_refused_and_changes_nothing() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    for forged in [
        "",
        "Compact",
        "dense",
        "compact ",
        "comfortable\n",
        "confortavel",
        "cozy",
    ] {
        let error = store
            .update(Change::Density {
                value: forged.into(),
            })
            .unwrap_err();
        assert!(error.contains("Densidade desconhecida"), "{forged:?}");
    }
    assert_eq!(store.view().preferences.density, DEFAULT_DENSITY);
    assert!(!path.exists(), "a refused change writes nothing");
    cleanup(dir);
}

#[test]
fn a_file_older_than_version_six_cannot_hold_a_density_so_the_default_applies() {
    for version in [1, 2, 3, 4, 5] {
        for density in ["comfortable", "compact"] {
            let (path, dir) = file();
            let old = json!({"version": version, "language": "en", "density": density}).to_string();
            write(&path, &old);
            let store = PreferencesStore::open(path.clone());
            let view = store.view();
            assert_eq!(view.migrated_from, Some(version), "v{version} {density}");
            assert_eq!(
                view.preferences.density, DEFAULT_DENSITY,
                "v{version} {density}"
            );
            // The rest of the old file is read as always, and nothing is reported as damage.
            assert_eq!(view.preferences.language, "en");
            assert_eq!(view.dropped, 0);
            assert!(view.problem.is_none());
            // Nothing is written until the user changes something.
            assert_eq!(std::fs::read_to_string(&path).unwrap(), old);
            store
                .update(Change::Language {
                    value: "pt-BR".into(),
                })
                .unwrap();
            let document = saved(&path);
            assert_eq!(document["version"], SCHEMA_VERSION);
            assert_eq!(document["density"], DEFAULT_DENSITY);
            cleanup(dir);
        }
    }
}

#[test]
fn a_current_file_with_a_forged_density_drops_only_that_field() {
    for forged in [
        json!("Comfortable"),
        json!("tight"),
        json!(""),
        json!(30),
        json!(["compact"]),
        json!(null),
    ] {
        let (path, dir) = file();
        write(
            &path,
            json!({"version": SCHEMA_VERSION, "language": "en", "theme": "light", "density": forged})
                .to_string(),
        );
        let view = PreferencesStore::open(path).view();
        assert_eq!(view.preferences.density, DEFAULT_DENSITY, "{forged}");
        assert_eq!(view.preferences.language, "en", "{forged}");
        assert_eq!(view.preferences.theme, "light", "{forged}");
        assert_eq!(view.dropped, 1, "{forged}");
        assert!(view.problem.is_none(), "{forged}");
        cleanup(dir);
    }
}

#[test]
fn a_file_of_a_newer_version_is_not_read_so_an_old_build_never_loses_the_density() {
    let (path, dir) = file();
    write(
        &path,
        json!({"version": SCHEMA_VERSION + 1, "density": "comfortable"}).to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert_eq!(view.problem.as_ref().map(|p| p.kind), Some("newer"));
    assert_eq!(view.preferences.density, DEFAULT_DENSITY);
    // What the previous build (version 5) does with a file this build wrote: it refuses it whole.
    let steps: [Step; 5] = [|b| b, |b| b, |b| b, |b| b, |b| b];
    let written = json!({"version": SCHEMA_VERSION, "density": "comfortable"});
    assert!(matches!(
        migrate_with(written, &steps, SCHEMA_VERSION - 1),
        Err(Unusable::Newer(version)) if version == SCHEMA_VERSION
    ));
    cleanup(dir);
}

#[test]
fn a_workspace_file_neither_carries_nor_changes_the_density() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    store
        .update(Change::Density {
            value: "comfortable".into(),
        })
        .unwrap();
    let source = std::fs::read_to_string("src/workspace.rs").unwrap();
    assert!(
        !source.contains("density"),
        "the workspace format is unchanged (version 2): density stays on this machine"
    );
    assert_eq!(store.view().preferences.density, "comfortable");
    cleanup(dir);
}

// --- the screen opened first ------------------------------------------------------

#[test]
fn the_closed_set_of_start_screens_has_two_choices_and_the_list_stays_the_default() {
    assert_eq!(START_SCREENS, ["list", "health"]);
    assert_eq!(DEFAULT_START_SCREEN, "list");
    assert_eq!(Preferences::default().start_screen, "list");
    assert_eq!(SCHEMA_VERSION, 7);
}

#[test]
fn the_start_screen_is_saved_read_back_and_reset_with_the_appearance() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    let view = store
        .update(Change::StartScreen {
            value: "health".into(),
        })
        .unwrap();
    assert_eq!(view.preferences.start_screen, "health");
    let document = saved(&path);
    assert_eq!(document["startScreen"], "health");
    assert_eq!(document["version"], SCHEMA_VERSION);
    let reopened = PreferencesStore::open(path.clone()).view();
    assert_eq!(reopened.preferences.start_screen, "health");
    assert_eq!(reopened.dropped, 0);
    assert!(reopened.problem.is_none());
    assert_eq!(reopened.migrated_from, None);
    // Changing another thing keeps it; "reset appearance" and "reset all" give the default back.
    store
        .update(Change::Density {
            value: "comfortable".into(),
        })
        .unwrap();
    assert_eq!(store.view().preferences.start_screen, "health");
    let after = store
        .update(Change::Reset {
            scope: ResetScope::Appearance,
        })
        .unwrap();
    assert_eq!(after.preferences.start_screen, DEFAULT_START_SCREEN);
    store
        .update(Change::StartScreen {
            value: "health".into(),
        })
        .unwrap();
    let all = store
        .update(Change::Reset {
            scope: ResetScope::All,
        })
        .unwrap();
    assert_eq!(all.preferences.start_screen, DEFAULT_START_SCREEN);
    // The other resets leave it alone.
    store
        .update(Change::StartScreen {
            value: "health".into(),
        })
        .unwrap();
    for scope in [
        ResetScope::Aliases,
        ResetScope::Columns,
        ResetScope::Shortcuts,
        ResetScope::Connections,
    ] {
        let view = store.update(Change::Reset { scope }).unwrap();
        assert_eq!(view.preferences.start_screen, "health");
    }
    cleanup(dir);
}

#[test]
fn an_unknown_start_screen_is_refused_and_changes_nothing() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    for forged in [
        "",
        "List",
        "Health",
        "health ",
        "list\n",
        "saude",
        "home",
        "preferences",
    ] {
        let error = store
            .update(Change::StartScreen {
                value: forged.into(),
            })
            .unwrap_err();
        assert!(error.contains("Tela inicial desconhecida"), "{forged:?}");
    }
    assert_eq!(store.view().preferences.start_screen, DEFAULT_START_SCREEN);
    assert!(!path.exists(), "a refused change writes nothing");
    cleanup(dir);
}

#[test]
fn a_file_older_than_version_seven_cannot_hold_a_start_screen_so_the_default_applies() {
    for version in [1, 2, 3, 4, 5, 6] {
        for screen in ["list", "health"] {
            let (path, dir) = file();
            let old =
                json!({"version": version, "language": "en", "startScreen": screen}).to_string();
            write(&path, &old);
            let store = PreferencesStore::open(path.clone());
            let view = store.view();
            assert_eq!(view.migrated_from, Some(version), "v{version} {screen}");
            assert_eq!(
                view.preferences.start_screen, DEFAULT_START_SCREEN,
                "v{version} {screen}"
            );
            // The rest of the old file is read as always, and nothing is reported as damage.
            assert_eq!(view.preferences.language, "en");
            assert_eq!(view.dropped, 0);
            assert!(view.problem.is_none());
            // Nothing is written until the user changes something.
            assert_eq!(std::fs::read_to_string(&path).unwrap(), old);
            store
                .update(Change::Language {
                    value: "pt-BR".into(),
                })
                .unwrap();
            let document = saved(&path);
            assert_eq!(document["version"], SCHEMA_VERSION);
            assert_eq!(document["startScreen"], DEFAULT_START_SCREEN);
            cleanup(dir);
        }
    }
}

#[test]
fn a_current_file_with_a_forged_start_screen_drops_only_that_field() {
    for forged in [
        json!("Health"),
        json!("home"),
        json!(""),
        json!(1),
        json!(["health"]),
        json!(null),
    ] {
        let (path, dir) = file();
        write(
            &path,
            json!({"version": SCHEMA_VERSION, "language": "en", "theme": "light", "density": "comfortable", "startScreen": forged})
                .to_string(),
        );
        let view = PreferencesStore::open(path).view();
        assert_eq!(
            view.preferences.start_screen, DEFAULT_START_SCREEN,
            "{forged}"
        );
        assert_eq!(view.preferences.language, "en", "{forged}");
        assert_eq!(view.preferences.theme, "light", "{forged}");
        assert_eq!(view.preferences.density, "comfortable", "{forged}");
        assert_eq!(view.dropped, 1, "{forged}");
        assert!(view.problem.is_none(), "{forged}");
        cleanup(dir);
    }
}

#[test]
fn a_file_of_a_newer_version_is_not_read_so_an_old_build_never_loses_the_start_screen() {
    let (path, dir) = file();
    write(
        &path,
        json!({"version": SCHEMA_VERSION + 1, "startScreen": "health"}).to_string(),
    );
    let view = PreferencesStore::open(path).view();
    assert_eq!(view.problem.as_ref().map(|p| p.kind), Some("newer"));
    assert_eq!(view.preferences.start_screen, DEFAULT_START_SCREEN);
    // What the previous build (version 6) does with a file this build wrote: it refuses it whole,
    // so it never drops the choice and writes the default back over it.
    let steps: [Step; 6] = [|b| b, |b| b, |b| b, |b| b, |b| b, |b| b];
    let written = json!({"version": SCHEMA_VERSION, "startScreen": "health"});
    assert!(matches!(
        migrate_with(written, &steps, SCHEMA_VERSION - 1),
        Err(Unusable::Newer(version)) if version == SCHEMA_VERSION
    ));
    cleanup(dir);
}

#[test]
fn a_workspace_file_neither_carries_nor_changes_the_start_screen() {
    let (path, dir) = file();
    let store = PreferencesStore::open(path.clone());
    store
        .update(Change::StartScreen {
            value: "health".into(),
        })
        .unwrap();
    let source = std::fs::read_to_string("src/workspace.rs").unwrap();
    assert!(
        !source.contains("start_screen") && !source.contains("startScreen"),
        "the workspace format is unchanged (version 2): the start screen stays on this machine"
    );
    assert_eq!(store.view().preferences.start_screen, "health");
    cleanup(dir);
}
