use super::*;
use std::sync::atomic::AtomicU64;

type Mutation = Box<dyn Fn(&mut Session)>;

/// A fresh folder (with a space in its name) and the session file inside it.
fn file() -> (PathBuf, PathBuf) {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "dimkube session {}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    (dir.join("session.json"), dir)
}

fn key(source: &str, name: &str) -> String {
    serde_json::to_string(&[source, name]).unwrap()
}

fn tab(name: &str, uid: &str) -> SavedTab {
    SavedTab {
        connection: key("C:\\Users\\a b\\.kube\\config", "prod"),
        group: String::new(),
        version: "v1".into(),
        resource: "pods".into(),
        namespace: Some("shop".into()),
        name: name.into(),
        uid: uid.into(),
    }
}

fn session() -> Session {
    Session {
        selected: vec![key("C:\\Users\\a b\\.kube\\config", "prod")],
        namespace: Some("shop".into()),
        kind: "deployments".into(),
        custom: None,
        tools: vec!["preferences".into()],
        tabs: vec![
            tab("api-0", "11111111-1111-1111-1111-111111111111"),
            tab("api-1", "22222222-2222-2222-2222-222222222222"),
        ],
        active: SavedActive::Detail { index: 1 },
    }
}

fn write(path: &PathBuf, content: impl AsRef<[u8]>) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

fn names(dir: &PathBuf) -> Vec<String> {
    let mut found: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    found.sort();
    found
}

fn document_of(session: &Session) -> String {
    json!({ "version": 1, "remember": true, "session": session }).to_string()
}

#[test]
fn no_file_means_an_empty_session_and_no_problem() {
    let (path, _dir) = file();
    let view = SessionStore::open(path.clone()).view();
    assert!(view.remember);
    assert_eq!(view.session, Session::default());
    assert_eq!(view.dropped, 0);
    assert_eq!(view.problem, None);
    assert!(!path.exists(), "opening writes nothing");
}

#[test]
fn what_is_saved_comes_back_in_the_same_order_after_a_restart() {
    let (path, dir) = file();
    let store = SessionStore::open(path.clone());
    store.save(session()).unwrap();
    let again = SessionStore::open(path).view();
    assert_eq!(again.session, session());
    assert_eq!(again.dropped, 0);
    assert_eq!(again.problem, None);
    assert_eq!(
        names(&dir),
        vec!["session.json"],
        "no temporary file is left"
    );
}

#[test]
fn the_file_holds_identities_and_nothing_else() {
    let (path, _dir) = file();
    SessionStore::open(path.clone()).save(session()).unwrap();
    let saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    let keys = |value: &Value| {
        let mut keys: Vec<String> = value.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        keys
    };
    assert_eq!(keys(&saved), ["remember", "session", "version"]);
    assert_eq!(
        keys(&saved["session"]),
        [
            "active",
            "custom",
            "kind",
            "namespace",
            "selected",
            "tabs",
            "tools"
        ]
    );
    assert_eq!(
        keys(&saved["session"]["tabs"][0]),
        [
            "connection",
            "group",
            "name",
            "namespace",
            "resource",
            "uid",
            "version"
        ]
    );
}

#[test]
fn an_entry_that_breaks_a_rule_is_dropped_alone_and_the_focus_follows_its_tab() {
    let (path, _dir) = file();
    let good = |name: &str, uid: &str| serde_json::to_value(tab(name, uid)).unwrap();
    let mut traversal = good("x", "33333333");
    traversal["name"] = "../../etc/passwd".into();
    let mut extra = good("y", "44444444");
    extra["spec"] = json!({ "containers": [] });
    let mut unsafe_uid = good("z", "55555555");
    unsafe_uid["uid"] = "a b".into();
    let document = json!({
        "version": 1,
        "remember": true,
        "session": {
            "selected": [key("s", "a"), "not a key", 7, key("s", "a")],
            "namespace": "Not A Namespace",
            "kind": "pods",
            "custom": { "group": "", "plural": "widgets" },
            "tools": ["preferences", "terminal", "preferences"],
            "tabs": [
                good("first", "11111111"),
                traversal,
                good("second", "22222222"),
                extra,
                unsafe_uid,
                good("second", "22222222"),
                "a string"
            ],
            "active": { "kind": "detail", "index": 2 }
        }
    });
    write(&path, document.to_string());
    let view = SessionStore::open(path).view();
    assert_eq!(view.problem, None);
    assert_eq!(view.session.selected, vec![key("s", "a")]);
    assert_eq!(view.session.namespace, None);
    assert_eq!(view.session.custom, None);
    assert_eq!(view.session.tools, vec!["preferences"]);
    let kept: Vec<&str> = view.session.tabs.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(kept, ["first", "second"]);
    // The tab that had the focus was the third in the file and is the second one now.
    assert_eq!(view.session.active, SavedActive::Detail { index: 1 });
    // 3 selected (not a key, a number, a repeat) + namespace + custom + 2 tools + 5 tabs.
    assert_eq!(view.dropped, 3 + 1 + 1 + 2 + 5);
}

#[test]
fn a_focus_on_a_tab_that_was_dropped_falls_back_to_the_table() {
    let (path, _dir) = file();
    let mut bad = serde_json::to_value(tab("x", "1")).unwrap();
    bad["group"] = "Not.DNS".into();
    write(
        &path,
        json!({
            "version": 1,
            "session": { "tabs": [bad], "active": { "kind": "detail", "index": 0 } }
        })
        .to_string(),
    );
    let view = SessionStore::open(path).view();
    assert_eq!(view.session.active, SavedActive::List);
    assert!(view.session.tabs.is_empty());
}

#[test]
fn a_tool_focus_needs_the_tool_to_be_open() {
    let (path, _dir) = file();
    write(
        &path,
        json!({
            "version": 1,
            "session": { "tools": [], "active": { "kind": "tool", "name": "preferences" } }
        })
        .to_string(),
    );
    assert_eq!(
        SessionStore::open(path).view().session.active,
        SavedActive::List
    );
}

#[test]
fn a_file_that_cannot_be_used_opens_empty_and_is_kept_until_the_first_save() {
    for (content, kind, suffix) in [
        (b"{ not json".to_vec(), "unreadable", "corrupt"),
        (b"[1, 2]".to_vec(), "unreadable", "corrupt"),
        (b"{\"selected\": []}".to_vec(), "unreadable", "corrupt"),
        (b"{\"version\": \"1\"}".to_vec(), "unreadable", "corrupt"),
        (b"{\"version\": 2}".to_vec(), "newer", "newer"),
        (vec![b' '; (MAX_FILE + 1) as usize], "too-large", "corrupt"),
    ] {
        let (path, dir) = file();
        write(&path, &content);
        let store = SessionStore::open(path.clone());
        let view = store.view();
        assert_eq!(view.session, Session::default());
        assert_eq!(view.problem.as_ref().map(|p| p.kind), Some(kind));
        assert_eq!(
            std::fs::read(&path).unwrap(),
            content,
            "opening leaves it alone"
        );

        store.save(session()).unwrap();
        let backup = format!("session.json.{suffix}");
        assert_eq!(
            names(&dir),
            vec!["session.json".to_string(), backup.clone()]
        );
        assert_eq!(std::fs::read(dir.join(backup)).unwrap(), content);
        assert_eq!(store.view().problem, None);
        assert_eq!(SessionStore::open(path).view().session, session());
    }
}

#[test]
fn a_byte_order_mark_is_accepted() {
    let (path, _dir) = file();
    let mut bytes = b"\xEF\xBB\xBF".to_vec();
    bytes.extend_from_slice(document_of(&session()).as_bytes());
    write(&path, bytes);
    assert_eq!(SessionStore::open(path).view().session, session());
}

#[test]
fn a_session_that_breaks_a_rule_is_refused_whole_and_nothing_changes() {
    let (path, _dir) = file();
    let store = SessionStore::open(path.clone());
    store.save(session()).unwrap();
    let before = std::fs::read(&path).unwrap();

    let broken: Vec<(&str, Mutation)> = vec![
        (
            "connection key",
            Box::new(|s| s.tabs[0].connection = "prod".into()),
        ),
        ("selected key", Box::new(|s| s.selected.push("prod".into()))),
        (
            "selected twice",
            Box::new(|s| s.selected.push(s.selected[0].clone())),
        ),
        (
            "too many selected",
            Box::new(|s| {
                s.selected = (0..=MAX_SELECTED)
                    .map(|n| key("s", &n.to_string()))
                    .collect();
            }),
        ),
        ("namespace", Box::new(|s| s.namespace = Some("Shop".into()))),
        ("kind", Box::new(|s| s.kind = "Pods; drop".into())),
        (
            "custom without group",
            Box::new(|s| {
                s.custom = Some(SavedCustom {
                    group: String::new(),
                    plural: "widgets".into(),
                });
            }),
        ),
        (
            "custom plural",
            Box::new(|s| {
                s.custom = Some(SavedCustom {
                    group: "a.io".into(),
                    plural: "Widgets".into(),
                });
            }),
        ),
        ("tool", Box::new(|s| s.tools = vec!["terminal".into()])),
        (
            "tool twice",
            Box::new(|s| s.tools = vec!["preferences".into(), "preferences".into()]),
        ),
        ("group", Box::new(|s| s.tabs[0].group = "apps/v1".into())),
        ("version", Box::new(|s| s.tabs[0].version = "V1".into())),
        (
            "resource",
            Box::new(|s| s.tabs[0].resource = "pods/log".into()),
        ),
        (
            "tab namespace",
            Box::new(|s| s.tabs[0].namespace = Some("a/b".into())),
        ),
        ("slash in name", Box::new(|s| s.tabs[0].name = "a/b".into())),
        ("dot name", Box::new(|s| s.tabs[0].name = "..".into())),
        ("empty name", Box::new(|s| s.tabs[0].name = String::new())),
        (
            "control in name",
            Box::new(|s| s.tabs[0].name = "a\nb".into()),
        ),
        (
            "direction in name",
            Box::new(|s| s.tabs[0].name = "a\u{202e}b".into()),
        ),
        ("long name", Box::new(|s| s.tabs[0].name = "a".repeat(254))),
        ("uid", Box::new(|s| s.tabs[0].uid = "x y".into())),
        ("empty uid", Box::new(|s| s.tabs[0].uid = String::new())),
        (
            "duplicate tab",
            Box::new(|s| s.tabs.push(s.tabs[0].clone())),
        ),
        (
            "too many tabs",
            Box::new(|s| {
                s.tabs = (0..=MAX_TABS)
                    .map(|n| tab(&format!("p{n}"), &n.to_string()))
                    .collect();
                s.active = SavedActive::List;
            }),
        ),
        (
            "focus past the tabs",
            Box::new(|s| s.active = SavedActive::Detail { index: 2 }),
        ),
        (
            "focus on a closed tool",
            Box::new(|s| {
                s.active = SavedActive::Tool {
                    name: "port-forwards".into(),
                };
            }),
        ),
    ];
    for (what, change) in broken {
        let mut next = session();
        change(&mut next);
        let error = store.save(next).expect_err(what);
        assert_eq!(error, "A sessão a guardar tem dados inválidos.", "{what}");
        assert_eq!(std::fs::read(&path).unwrap(), before, "{what}");
        assert_eq!(store.view().session, session(), "{what}");
    }
}

#[test]
fn a_name_the_api_accepts_is_accepted() {
    let (path, _dir) = file();
    let store = SessionStore::open(path);
    let mut next = session();
    next.tabs[0].name = "system:controller:deployment-controller".into();
    next.tabs[0].group = "rbac.authorization.k8s.io".into();
    next.tabs[0].resource = "clusterroles".into();
    next.tabs[0].namespace = None;
    next.custom = Some(SavedCustom {
        group: "monitoring.coreos.com".into(),
        plural: "servicemonitors".into(),
    });
    store.save(next.clone()).unwrap();
    assert_eq!(store.view().session, next);
}

#[test]
fn turning_the_memory_off_forgets_at_once_and_keeps_nothing_afterwards() {
    let (path, _dir) = file();
    let store = SessionStore::open(path.clone());
    store.save(session()).unwrap();

    let view = store.set_remember(false);
    assert!(!view.remember);
    assert_eq!(view.session, Session::default());
    let saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(saved["remember"], false);
    assert_eq!(saved["session"]["tabs"], json!([]));
    assert_eq!(saved["session"]["selected"], json!([]));

    // A save while it is off succeeds and keeps nothing.
    store.save(session()).unwrap();
    assert_eq!(store.view().session, Session::default());
    let reopened = SessionStore::open(path.clone()).view();
    assert!(!reopened.remember);
    assert_eq!(reopened.session, Session::default());

    // Turning it on starts from empty and remembers again.
    let on = store.set_remember(true);
    assert!(on.remember);
    store.save(session()).unwrap();
    assert_eq!(SessionStore::open(path).view().session, session());
}

#[test]
fn a_file_with_the_memory_off_ignores_the_session_it_holds() {
    let (path, _dir) = file();
    write(
        &path,
        json!({ "version": 1, "remember": false, "session": session() }).to_string(),
    );
    let view = SessionStore::open(path).view();
    assert!(!view.remember);
    assert_eq!(view.session, Session::default());
}

#[test]
fn a_wrong_remember_value_is_dropped_and_the_memory_stays_on() {
    let (path, _dir) = file();
    write(&path, json!({ "version": 1, "remember": "no" }).to_string());
    let view = SessionStore::open(path).view();
    assert!(view.remember);
    assert_eq!(view.dropped, 1);
}

#[test]
fn a_save_that_fails_says_so_and_keeps_the_screen_working() {
    let (path, dir) = file();
    // The "folder" the file would live in is a file.
    write(&dir.join("blocked"), b"x");
    let store = SessionStore::open(dir.join("blocked").join("session.json"));
    let error = store.save(session()).expect_err("no folder to write in");
    assert_eq!(error, "Não foi possível guardar a sessão neste computador.");
    assert_eq!(
        store.view().problem.as_ref().map(|p| p.kind),
        Some("save-failed")
    );
    // The next save, once it can be written, clears the problem.
    let ok = SessionStore::open(path);
    ok.save(session()).unwrap();
    assert_eq!(ok.view().problem, None);
}

#[test]
fn without_a_data_folder_the_session_lives_in_memory() {
    let store = SessionStore::default();
    store.save(session()).unwrap();
    assert_eq!(store.view().session, session());
    assert_eq!(store.view().problem, None);
}

#[test]
fn many_hostile_documents_never_panic_and_never_exceed_the_limits() {
    let (path, _dir) = file();
    let huge_tabs: Vec<Value> = (0..400)
        .map(|n| serde_json::to_value(tab(&format!("p{n}"), &n.to_string())).unwrap())
        .collect();
    let huge_selected: Vec<Value> = (0..400).map(|n| key("s", &n.to_string()).into()).collect();
    for document in [
        json!({ "version": 1, "session": null }),
        json!({ "version": 1, "session": [] }),
        json!({ "version": 1, "session": { "tabs": {}, "selected": 3, "tools": "x", "active": 5 } }),
        json!({ "version": 1, "session": { "tabs": huge_tabs, "selected": huge_selected } }),
        json!({ "version": 1, "session": { "active": { "kind": "detail", "index": -1 } } }),
        json!({ "version": 1, "session": { "active": { "kind": "detail", "index": 1.5 } } }),
        json!({ "version": 1, "session": { "active": { "kind": "list", "extra": 1 } } }),
        json!({ "version": 0 }),
    ] {
        write(&path, document.to_string());
        let view = SessionStore::open(path.clone()).view();
        assert!(view.session.tabs.len() <= MAX_TABS);
        assert!(view.session.selected.len() <= MAX_SELECTED);
        assert_eq!(
            check(&view.session),
            Ok(()),
            "what is read always passes the rules"
        );
    }
}

#[test]
fn the_module_never_touches_connections_or_the_network_and_workspaces_never_see_it() {
    let source = include_str!("../session_state.rs");
    let production = source.split("#[cfg(test)]").next().unwrap();
    for forbidden in [
        "connections::",
        "Connections>",
        "kube::",
        "reqwest",
        "Client",
        "Command::new",
        "snapshot(",
    ] {
        assert!(
            !production.contains(forbidden),
            "session_state.rs must not use {forbidden}"
        );
    }
    let workspace = include_str!("../workspace.rs");
    assert!(
        !workspace.contains("session_state") && !workspace.contains("SessionStore"),
        "a workspace export must not carry the session"
    );
}

/// The cases the frontend checks too (`tests/session-contract.test.ts`): one list of rules, read by
/// both sides, so the screen never builds a session the backend refuses or the other way round.
#[test]
fn the_shared_rule_cases_give_the_same_answer_as_the_frontend_expects() {
    let cases: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/session-cases.json"
    ))
    .unwrap();
    let build = |case: &Value| -> Session {
        let mut value = cases["base"].clone();
        if let Some(set) = case.get("set") {
            for (field, new) in set.as_object().unwrap() {
                value[field] = new.clone();
            }
        }
        if let Some(tab) = case.get("tab") {
            for (field, new) in tab.as_object().unwrap() {
                value["tabs"][0][field] = new.clone();
            }
        }
        serde_json::from_value(value).unwrap()
    };
    let valid = cases["valid"].as_array().unwrap();
    let invalid = cases["invalid"].as_array().unwrap();
    assert!(
        valid.len() >= 6 && invalid.len() >= 25,
        "the list was not emptied"
    );
    for case in valid {
        assert_eq!(check(&build(case)), Ok(()), "{}", case["name"]);
    }
    for case in invalid {
        assert!(check(&build(case)).is_err(), "{}", case["name"]);
    }
}
