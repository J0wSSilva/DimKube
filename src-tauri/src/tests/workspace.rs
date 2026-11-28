use super::*;
use crate::preferences::{DEFAULT_LANGUAGE, DEFAULT_THEME, HIDEABLE_COLUMNS, MAX_ALIAS_CHARS};
use std::path::PathBuf;

const ALL: Sections = Sections {
    appearance: true,
    aliases: true,
    columns: true,
    shortcuts: true,
    connections: true,
};

fn key(source: &str, name: &str) -> String {
    serde_json::to_string(&[source, name]).unwrap()
}

/// A workspace document: the format and version, plus whatever `fields` adds (or overrides).
fn doc(fields: Value) -> Vec<u8> {
    let mut document = json!({ "format": FORMAT, "version": WORKSPACE_VERSION });
    for (name, value) in fields.as_object().unwrap() {
        document[name] = value.clone();
    }
    serde_json::to_vec(&document).unwrap()
}

fn refusal(bytes: &[u8]) -> Refusal {
    parse(bytes).expect_err("the file should have been refused")
}

fn accepted(bytes: &[u8]) -> Parsed {
    parse(bytes).expect("the file should have been accepted")
}

fn prefs() -> Preferences {
    let mut preferences = Preferences {
        language: "en".into(),
        theme: "dark".into(),
        ..Preferences::default()
    };
    preferences.aliases.insert(
        key("C:\\Users\\ana\\.kube\\config", "prod-ç"),
        "Produção ✓".into(),
    );
    preferences
        .aliases
        .insert(key("Kubeconfig padrão", "dev"), "Dev".into());
    preferences
        .columns
        .insert("pods".into(), vec!["age".into(), "restarts".into()]);
    preferences
        .columns
        .insert("deployments".into(), vec!["context".into()]);
    preferences
        .shortcuts
        .insert("open-logs".into(), "Ctrl+Shift+L".into());
    preferences.connections.insert(
        key("C:\\Users\\ana\\.kube\\config", "prod-ç"),
        Mark {
            color: Some("red".into()),
            favorite: true,
        },
    );
    preferences.connections.insert(
        key("Kubeconfig padrão", "dev"),
        Mark {
            color: Some("blue".into()),
            favorite: false,
        },
    );
    preferences
}

fn dir() -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    std::env::temp_dir().join(format!(
        "dimkube workspace {}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ))
}

fn store_in(dir: &std::path::Path) -> PreferencesStore {
    PreferencesStore::open(dir.join("preferences.json"))
}

fn changed(store: &PreferencesStore, change: crate::preferences::Change) {
    store.update(change).unwrap();
}

fn alias_change(key: String, alias: &str) -> crate::preferences::Change {
    crate::preferences::Change::Alias {
        key,
        alias: Some(alias.into()),
    }
}

// --- exporting ------------------------------------------------------------------------------------

#[test]
fn an_export_has_the_format_the_version_and_only_the_chosen_parts() {
    let text = export(&prefs(), Some("Equipe A"), ALL).unwrap();
    let value: Value = serde_json::from_str(&text).unwrap();
    let mut names: Vec<&str> = value
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    names.sort_unstable();
    assert_eq!(
        names,
        [
            "aliases",
            "columns",
            "connections",
            "format",
            "language",
            "name",
            "shortcuts",
            "theme",
            "version"
        ]
    );
    assert_eq!(value["format"], FORMAT);
    assert_eq!(value["version"], WORKSPACE_VERSION);
    assert_eq!(value["name"], "Equipe A");

    for (sections, expected) in [
        (
            Sections {
                appearance: true,
                aliases: false,
                columns: false,
                shortcuts: false,
                connections: false,
            },
            vec!["format", "language", "theme", "version"],
        ),
        (
            Sections {
                appearance: false,
                aliases: true,
                columns: false,
                shortcuts: false,
                connections: false,
            },
            vec!["aliases", "format", "version"],
        ),
        (
            Sections {
                appearance: false,
                aliases: false,
                columns: true,
                shortcuts: true,
                connections: false,
            },
            vec!["columns", "format", "shortcuts", "version"],
        ),
        (
            Sections {
                appearance: false,
                aliases: false,
                columns: false,
                shortcuts: false,
                connections: true,
            },
            vec!["connections", "format", "version"],
        ),
    ] {
        let value: Value =
            serde_json::from_str(&export(&prefs(), None, sections).unwrap()).unwrap();
        let mut names: Vec<&str> = value
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        names.sort_unstable();
        assert_eq!(names, expected);
    }
}

#[test]
fn every_combination_of_parts_comes_back_as_exactly_those_parts() {
    for bits in 1u8..32 {
        let sections = Sections {
            appearance: bits & 1 != 0,
            aliases: bits & 2 != 0,
            columns: bits & 4 != 0,
            shortcuts: bits & 8 != 0,
            connections: bits & 16 != 0,
        };
        let text = export(&prefs(), None, sections).unwrap();
        let parsed = accepted(text.as_bytes());
        assert_eq!(parsed.ignored, 0, "{bits}");
        assert_eq!(parsed.workspace.name, None);
        assert_eq!(parsed.workspace.language.is_some(), sections.appearance);
        assert_eq!(parsed.workspace.theme.is_some(), sections.appearance);
        assert_eq!(parsed.workspace.aliases.is_some(), sections.aliases);
        assert_eq!(parsed.workspace.columns.is_some(), sections.columns);
        assert_eq!(parsed.workspace.shortcuts.is_some(), sections.shortcuts);
        assert_eq!(parsed.workspace.connections.is_some(), sections.connections);
        if sections.connections {
            assert_eq!(parsed.workspace.connections.unwrap(), prefs().connections);
        }
        if sections.aliases {
            assert_eq!(parsed.workspace.aliases.unwrap(), prefs().aliases);
        }
        if sections.columns {
            assert_eq!(parsed.workspace.columns.unwrap(), prefs().columns);
        }
    }
}

#[test]
fn importing_an_export_over_the_same_preferences_changes_nothing() {
    let text = export(&prefs(), Some("Mesmo"), ALL).unwrap();
    let parsed = accepted(text.as_bytes());
    let (next, sections) = plan(&prefs(), &parsed.workspace);
    assert_eq!(next, prefs());
    assert_eq!(changes(&sections), 0);
    assert!(
        sections
            .iter()
            .all(|s| s.skipped == 0 && s.lines.is_empty())
    );
}

#[test]
fn importing_an_export_over_defaults_gives_back_the_exported_preferences() {
    let text = export(&prefs(), None, ALL).unwrap();
    let (next, sections) = plan(
        &Preferences::default(),
        &accepted(text.as_bytes()).workspace,
    );
    assert_eq!(next, prefs());
    let total: u32 = sections.iter().map(|s| s.added + s.changed).sum();
    // the language (the theme of the preferences is the default one already), two aliases, two
    // tables, one shortcut, two marked connections.
    assert_eq!(total, 8);
}

#[test]
fn an_export_needs_a_part_and_a_valid_name() {
    let none = Sections {
        appearance: false,
        aliases: false,
        columns: false,
        shortcuts: false,
        connections: false,
    };
    assert!(
        export(&prefs(), None, none)
            .unwrap_err()
            .contains("ao menos uma parte")
    );

    // The name is trimmed, blank means none, and 60 characters (not bytes) is the limit.
    let value = |name: Option<&str>| -> Value {
        serde_json::from_str(&export(&prefs(), name, ALL).unwrap()).unwrap()
    };
    assert_eq!(value(Some("  Equipe  "))["name"], "Equipe");
    assert!(value(Some("   ")).get("name").is_none());
    assert!(value(Some("")).get("name").is_none());
    let sixty = "ç".repeat(MAX_TITLE_CHARS);
    assert_eq!(value(Some(&sixty))["name"], sixty.as_str());
    for bad in [
        "ç".repeat(MAX_TITLE_CHARS + 1),
        "a\u{0}b".into(),
        "a\nb".into(),
        "a\u{202e}b".into(),
        "a\u{2066}b".into(),
    ] {
        let error = export(&prefs(), Some(&bad), ALL).unwrap_err();
        assert!(error.contains("nome do workspace"), "{error}");
    }
}

#[test]
fn an_export_refuses_preferences_the_reader_would_not_accept() {
    let mut bad = prefs();
    bad.aliases.insert("not an alias key".into(), "x".into());
    let error = export(&bad, None, ALL).unwrap_err();
    assert!(error.contains("Nada foi gravado"), "{error}");
    // Without the aliases the same preferences export fine.
    let without = Sections {
        aliases: false,
        ..ALL
    };
    assert!(export(&bad, None, without).is_ok());
}

#[test]
fn an_export_over_the_size_limit_is_refused_and_one_inside_it_is_not() {
    let mut big = Preferences::default();
    // 200 aliases whose identification is as long as it may be.
    for index in 0..MAX_ALIASES {
        let name = format!("{index:04}{}", "n".repeat(1900));
        big.aliases.insert(key("s", &name), "a".into());
    }
    let error = export(&big, None, ALL).unwrap_err();
    assert!(error.contains("limite de 256 KiB"), "{error}");
    let fewer = Sections {
        aliases: false,
        ..ALL
    };
    assert!(export(&big, None, fewer).is_ok());
}

#[test]
fn an_export_never_carries_anything_but_the_schema() {
    let text = export(&prefs(), Some("x"), ALL).unwrap();
    let value: Value = serde_json::from_str(&text).unwrap();
    for name in value.as_object().unwrap().keys() {
        assert!(
            name == "format" || name == "version" || FIELDS.contains(&name.as_str()),
            "{name}"
        );
        assert!(!forbidden(name), "{name}");
    }
    assert!(!pem(&text));
}

#[test]
fn the_sections_the_screen_sends_have_a_closed_shape() {
    let ok: Sections = serde_json::from_value(
        json!({ "appearance": true, "aliases": false, "columns": true, "shortcuts": false, "connections": true }),
    )
    .unwrap();
    assert!(ok.appearance && !ok.aliases && ok.columns && !ok.shortcuts && ok.connections);
    for bad in [
        json!({ "appearance": true, "aliases": false, "columns": true }),
        json!({ "appearance": true, "aliases": false, "columns": true, "shortcuts": false }),
        json!({ "appearance": true, "aliases": false, "columns": true, "shortcuts": false, "connections": true, "logs": true }),
        json!({ "appearance": "yes", "aliases": false, "columns": true, "shortcuts": false, "connections": false }),
    ] {
        assert!(serde_json::from_value::<Sections>(bad).is_err());
    }
}

// --- files that are not workspaces ------------------------------------------------------------------

#[test]
fn what_is_not_json_is_unreadable() {
    let nested = format!("{}{}", "[".repeat(100_000), "]".repeat(100_000));
    let objects = format!("{}1{}", "{\"a\":".repeat(500), "}".repeat(500));
    for bytes in [
        b"".to_vec(),
        b"   \n ".to_vec(),
        b"not json".to_vec(),
        b"{\"format\":\"dimkube-workspace\",\"version\":1".to_vec(),
        b"{\"format\":\"dimkube-workspace\",\"version\":1}{\"a\":1}".to_vec(),
        vec![0, 159, 146, 150, 0xFF, 0xFE],
        b"\xFF\xFE{\"format\":1}".to_vec(),
        nested.into_bytes(),
        objects.into_bytes(),
    ] {
        assert_eq!(refusal(&bytes), Refusal::Unreadable, "{bytes:?}");
    }
}

#[test]
fn valid_json_that_is_not_a_workspace_is_not_a_workspace() {
    for text in [
        "[]",
        "null",
        "\"dimkube-workspace\"",
        "42",
        "{}",
        "{\"version\":1}",
        "{\"format\":\"other\",\"version\":1}",
        "{\"format\":1,\"version\":1}",
        "{\"format\":\"dimkube-workspace\"}",
        // The preferences file itself is not a workspace.
        "{\"version\":1,\"language\":\"en\",\"theme\":\"dark\",\"aliases\":{},\"columns\":{},\"shortcuts\":{},\"legacyAliasesImported\":false}",
        // A flat map of aliases (preferences version 0) neither.
        "{\"[\\\"a\\\",\\\"b\\\"]\":\"x\"}",
    ] {
        assert_eq!(refusal(text.as_bytes()), Refusal::NotWorkspace, "{text}");
    }
}

#[test]
fn a_missing_or_malformed_version_is_refused_not_guessed() {
    for version in [
        "\"1\"",
        "1.5",
        "-1",
        "0",
        "null",
        "true",
        "[]",
        "{}",
        "18446744073709551615",
        "4294967296",
    ] {
        let text = format!(
            "{{\"format\":\"dimkube-workspace\",\"version\":{version},\"language\":\"en\"}}"
        );
        assert_eq!(refusal(text.as_bytes()), Refusal::NotWorkspace, "{version}");
    }
}

#[test]
fn a_newer_version_is_refused_with_its_number() {
    for version in [WORKSPACE_VERSION + 1, 3, 99, u32::MAX] {
        let bytes = doc(json!({ "version": version, "future": { "anything": true } }));
        let found = refusal(&bytes);
        assert_eq!(found, Refusal::Newer(version));
        assert!(found.message().contains(&format!("esquema {version}")));
        assert!(found.message().contains("Nada foi importado"));
    }
}

#[test]
fn a_file_over_the_limit_is_refused_and_one_exactly_at_it_is_read() {
    let body = doc(json!({ "language": "en" }));
    let mut at_limit = body.clone();
    at_limit.resize(MAX_WORKSPACE as usize, b' ');
    assert_eq!(
        accepted(&at_limit).workspace.language.as_deref(),
        Some("en")
    );

    let mut over = body;
    over.resize(MAX_WORKSPACE as usize + 1, b' ');
    assert_eq!(refusal(&over), Refusal::TooLarge);
    assert_eq!(refusal(&vec![b'a'; 10 * 1024 * 1024]), Refusal::TooLarge);
    assert!(Refusal::TooLarge.message().contains("256 KiB"));
}

#[test]
fn a_byte_order_mark_from_a_text_editor_is_accepted() {
    let mut bytes = b"\xEF\xBB\xBF".to_vec();
    bytes.extend(doc(json!({ "theme": "light" })));
    assert_eq!(accepted(&bytes).workspace.theme.as_deref(), Some("light"));
}

#[test]
fn a_workspace_with_nothing_to_import_is_refused() {
    assert_eq!(refusal(&doc(json!({}))), Refusal::Empty);
    assert_eq!(
        refusal(&doc(json!({ "name": "Só o nome" }))),
        Refusal::Empty
    );
    // A part that is present but empty is still a part.
    let parsed = accepted(&doc(json!({ "aliases": {} })));
    assert_eq!(parsed.workspace.aliases, Some(BTreeMap::new()));
    // A language the app does not know leaves nothing to import either.
    assert_eq!(refusal(&doc(json!({ "language": "fr" }))), Refusal::Empty);
}

// --- fields that must never be there -----------------------------------------------------------------

#[test]
fn a_field_that_looks_like_a_secret_refuses_the_whole_file() {
    for name in [
        "token",
        "accessToken",
        "access_token",
        "Authorization",
        "bearerToken",
        "password",
        "passwd",
        "passphrase",
        "secret",
        "secrets",
        "client-secret",
        "credentials",
        "certificate",
        "certificate-authority-data",
        "client-certificate-data",
        "client-key-data",
        "privateKey",
        "private_key",
        "sshKey",
        "apiKey",
        "api-key",
        "kubeconfig",
        "kubeconfigs",
        "cookie",
        "command",
        "commands",
        "cmd",
        "exec",
        "execute",
        "script",
        "shell",
        "args",
        "env",
        "environment",
        "history",
        "terminalHistory",
        "terminal",
        "transcript",
        "logs",
        "logLines",
        "stdout",
        "stderr",
        "output",
    ] {
        let bytes = doc(json!({ "language": "en", name: "value-that-must-not-be-echoed" }));
        let found = refusal(&bytes);
        assert_eq!(found, Refusal::Forbidden(name.to_string()), "{name}");
        let message = found.message();
        assert!(message.contains("campo proibido"), "{message}");
        assert!(message.contains(name), "{message}");
        assert!(!message.contains("value-that-must-not-be-echoed"));
        assert!(message.contains("Nada foi importado"));
    }
}

#[test]
fn a_forbidden_field_is_found_at_any_depth() {
    for (fields, path) in [
        (
            json!({ "aliases": { "k": { "token": "x" } } }),
            "aliases[…].token",
        ),
        (
            json!({ "columns": { "pods": [ { "password": "x" } ] } }),
            "columns[…][].password",
        ),
        (
            json!({ "shortcuts": { "a": { "deeper": { "secret": 1 } } } }),
            "shortcuts[…].deeper.secret",
        ),
        (json!({ "name": { "exec": ["rm"] } }), "name.exec"),
        (
            json!({ "language": { "a": { "b": { "kubeconfig": "c" } } } }),
            "language.a.b.kubeconfig",
        ),
    ] {
        assert_eq!(
            refusal(&doc(fields)),
            Refusal::Forbidden(path.to_string()),
            "{path}"
        );
    }
}

#[test]
fn a_forbidden_name_is_not_judged_where_the_name_is_the_persons_own_data() {
    // An action called open-logs, a table called pods, an alias that talks about tokens: all data.
    let bytes = doc(json!({
        "aliases": { key("s", "token-env"): "token da produção" },
        "shortcuts": { "open-logs": "Ctrl+L", "terminal-open": "Ctrl+T", "exec-shell": "Ctrl+E" },
        "columns": { "pods": ["age"] },
    }));
    let parsed = accepted(&bytes);
    assert_eq!(parsed.ignored, 0);
    assert_eq!(parsed.workspace.shortcuts.unwrap().len(), 3);
    assert_eq!(parsed.workspace.aliases.unwrap().len(), 1);
}

#[test]
fn a_field_the_schema_does_not_list_refuses_the_file_without_echoing_odd_names() {
    assert_eq!(
        refusal(&doc(json!({ "language": "en", "favorites": [] }))),
        Refusal::Unknown("favorites".into())
    );
    let found = refusal(&doc(json!({ "language": "en", "tabs": ["a"] })));
    assert!(found.message().contains("(tabs)"));
    // A name that is not a plain identifier is never echoed.
    for odd in [
        "<script>",
        "a b",
        "ç",
        "a\u{202e}b",
        "x".repeat(41).as_str(),
    ] {
        let found = refusal(&doc(json!({ "language": "en", odd: 1 })));
        let message = found.message();
        let name = "nome de campo inválido".to_string();
        if forbidden(odd) {
            assert_eq!(found, Refusal::Forbidden(name), "{odd}");
        } else {
            assert_eq!(found, Refusal::Unknown(name), "{odd}");
        }
        assert!(message.contains("(nome de campo inválido)"), "{message}");
        assert!(!message.contains("<script>") && !message.contains('\u{202e}'));
    }
    // Case matters: the schema's names are exact.
    assert_eq!(
        refusal(&doc(json!({ "Language": "en" }))),
        Refusal::Unknown("Language".into())
    );
}

#[test]
fn key_or_certificate_material_anywhere_refuses_the_file() {
    let block = "-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----";
    for fields in [
        json!({ "name": block }),
        json!({ "name": "x -----begin certificate----- y" }),
        json!({ "aliases": { key("s", "c"): block } }),
        json!({ "aliases": { key(block, "c"): "x" } }),
        json!({ "aliases": { block: "x" } }),
        json!({ "columns": { "pods": [block] } }),
        json!({ "shortcuts": { "a": block } }),
        json!({ "language": [ { "x": [block] } ] }),
        json!({ "unlisted": block }),
    ] {
        let found = refusal(&doc(fields.clone()));
        assert_eq!(found, Refusal::Material, "{fields}");
        assert!(!found.message().contains("MIIE"));
    }
}

// --- shape and entries -------------------------------------------------------------------------------

#[test]
fn a_known_field_of_the_wrong_shape_refuses_the_file() {
    for (fields, field) in [
        (json!({ "name": 5 }), "name"),
        (json!({ "name": "" }), "name"),
        (json!({ "name": "   " }), "name"),
        (json!({ "name": "a\nb" }), "name"),
        (json!({ "name": "ç".repeat(61) }), "name"),
        (json!({ "name": "a\u{202e}b" }), "name"),
        (json!({ "aliases": [] }), "aliases"),
        (json!({ "aliases": "x" }), "aliases"),
        (json!({ "aliases": 3 }), "aliases"),
        (json!({ "columns": [1] }), "columns"),
        (json!({ "columns": true }), "columns"),
        (json!({ "shortcuts": ["a"] }), "shortcuts"),
        (json!({ "shortcuts": "ctrl" }), "shortcuts"),
    ] {
        assert_eq!(
            refusal(&doc(fields.clone())),
            Refusal::Shape(field),
            "{fields}"
        );
    }
    // `null` is a value too, not an absent field.
    let bytes = serde_json::to_vec(&json!({
        "format": FORMAT, "version": WORKSPACE_VERSION, "aliases": null
    }))
    .unwrap();
    assert_eq!(refusal(&bytes), Refusal::Shape("aliases"));
}

#[test]
fn an_entry_that_breaks_a_rule_is_left_out_and_counted_and_the_rest_is_kept() {
    let eighty = "ç".repeat(MAX_ALIAS_CHARS);
    let bytes = doc(json!({
        "language": "fr",
        "theme": "pink",
        "aliases": {
            key("s", "ok"): "Bom",
            key("s", "exact"): eighty,
            key("s", "long"): "ç".repeat(MAX_ALIAS_CHARS + 1),
            key("s", "blank"): "   ",
            key("s", "control"): "a\u{7}b",
            key("s", "tab"): "a\tb",
            key("s", "rtl"): "a\u{202e}b",
            key("s", "num"): 5,
            key("s", "null"): null,
            key("s", "obj"): {},
            "not a key": "x",
            "[\"only one\"]": "x",
            "[\"a\",\"b\",\"c\"]": "x",
            "[1,2]": "x",
            "": "x",
        },
        "columns": {
            "pods": ["age"],
            "nodes": ["name"],
            "services": ["actions"],
            "jobs": ["nonsense"],
            "Upper": ["age"],
            "1abc": ["age"],
            "empty": [],
            "text": "age",
            "mixed": ["age", 3],
            "deployments": ["status", "status", "ready"],
        },
        "shortcuts": {
            "open-logs": "Ctrl+L",
            "Bad": "Ctrl+L",
            "no-combo": "",
            "spaces": "Ctrl + L",
            "number": 5,
            "long": "x".repeat(33),
        },
    }));
    let parsed = accepted(&bytes);
    let workspace = parsed.workspace;
    assert_eq!(workspace.language, None);
    assert_eq!(workspace.theme, None);
    let aliases = workspace.aliases.unwrap();
    assert_eq!(
        aliases.keys().cloned().collect::<Vec<_>>(),
        [key("s", "exact"), key("s", "ok")]
    );
    let columns = workspace.columns.unwrap();
    assert_eq!(
        columns.keys().map(String::as_str).collect::<Vec<_>>(),
        ["deployments", "pods"]
    );
    // Repeated ids collapse, order kept.
    assert_eq!(columns["deployments"], ["status", "ready"]);
    let shortcuts = workspace.shortcuts.unwrap();
    assert_eq!(
        shortcuts.keys().map(String::as_str).collect::<Vec<_>>(),
        ["open-logs"]
    );
    // 2 appearance + 13 aliases + 8 tables + 5 shortcuts.
    assert_eq!(parsed.ignored, 28);
    assert!(
        parsed
            .reasons
            .contains(&"1 × idioma desconhecido".to_string())
    );
    assert!(
        parsed
            .reasons
            .contains(&"1 × tema desconhecido".to_string())
    );
    for line in [
        "5 × alias com identificação fora da forma",
        "8 × alias com texto fora das regras",
        "8 × tabela com colunas fora das regras",
        "5 × atalho fora das regras",
    ] {
        assert!(parsed.reasons.contains(&line.to_string()), "{line}");
    }
    assert!(parsed.reasons.iter().all(|r| !r.contains("Ctrl")));
}

#[test]
fn the_ignored_reasons_add_up_to_the_ignored_count_and_never_echo_values() {
    let bytes = doc(json!({
        "aliases": { key("s", "a"): "x".repeat(81), key("s", "b"): 1, "bad": "secret-looking-value" },
        "shortcuts": { "ok": "Ctrl+A", "Bad": "Ctrl+B" },
    }));
    let parsed = accepted(&bytes);
    let sum: u32 = parsed
        .reasons
        .iter()
        .map(|line| line.split(" × ").next().unwrap().parse::<u32>().unwrap())
        .sum();
    assert_eq!(sum, parsed.ignored);
    assert_eq!(parsed.ignored, 4);
    for line in &parsed.reasons {
        assert!(!line.contains("secret-looking-value"), "{line}");
        assert!(!line.contains("Bad"), "{line}");
    }
}

#[test]
fn each_section_keeps_its_limit_and_counts_what_is_beyond() {
    let aliases: serde_json::Map<String, Value> = (0..MAX_ALIASES + 3)
        .map(|n| (key("s", &format!("c{n:04}")), json!("a")))
        .collect();
    let columns: serde_json::Map<String, Value> = (0..MAX_COLUMN_VIEWS + 2)
        .map(|n| (format!("t{n:03}"), json!(["age"])))
        .collect();
    let shortcuts: serde_json::Map<String, Value> = (0..MAX_SHORTCUTS + 1)
        .map(|n| (format!("a{n:03}"), json!("Ctrl+A")))
        .collect();
    let parsed = accepted(&doc(json!({
        "aliases": aliases, "columns": columns, "shortcuts": shortcuts
    })));
    assert_eq!(
        parsed.workspace.aliases.as_ref().unwrap().len(),
        MAX_ALIASES
    );
    assert_eq!(
        parsed.workspace.columns.as_ref().unwrap().len(),
        MAX_COLUMN_VIEWS
    );
    assert_eq!(
        parsed.workspace.shortcuts.as_ref().unwrap().len(),
        MAX_SHORTCUTS
    );
    assert_eq!(parsed.ignored, 3 + 2 + 1);
    // Exactly at the limits nothing is left out.
    let exact: serde_json::Map<String, Value> = (0..MAX_ALIASES)
        .map(|n| (key("s", &format!("c{n:04}")), json!("a")))
        .collect();
    assert_eq!(accepted(&doc(json!({ "aliases": exact }))).ignored, 0);
}

#[test]
fn every_hideable_column_is_accepted_and_the_name_never_is() {
    let all: Vec<&str> = HIDEABLE_COLUMNS.to_vec();
    let parsed = accepted(&doc(json!({ "columns": { "pods": all } })));
    assert_eq!(parsed.ignored, 0);
    assert_eq!(
        parsed.workspace.columns.unwrap()["pods"].len(),
        HIDEABLE_COLUMNS.len()
    );
    for id in ["name", "actions"] {
        let parsed = accepted(&doc(json!({ "columns": { "pods": ["age", id] } })));
        assert_eq!(parsed.ignored, 1, "{id}");
        assert!(parsed.workspace.columns.unwrap().is_empty());
    }
}

// --- the migration chain -----------------------------------------------------------------------------

fn rename_idioma(mut body: Map<String, Value>) -> Map<String, Value> {
    if let Some(value) = body.remove("idioma") {
        body.insert("language".into(), value);
    }
    body
}

fn add_theme(mut body: Map<String, Value>) -> Map<String, Value> {
    body.entry("theme").or_insert(json!("dark"));
    body
}

#[test]
fn an_older_file_walks_the_chain_one_step_at_a_time() {
    let steps: [Step; 3] = [|body| body, rename_idioma, add_theme];
    // Version 1 has "idioma"; the steps 1→2 and 2→3 run, in that order.
    let v1 = doc(json!({ "version": 1, "idioma": "en" }));
    let parsed = parse_with(&v1, &steps, 3).unwrap();
    assert_eq!(parsed.file_version, 1);
    assert_eq!(parsed.migrated_from, Some(1));
    assert_eq!(parsed.workspace.language.as_deref(), Some("en"));
    assert_eq!(parsed.workspace.theme.as_deref(), Some("dark"));

    // Version 2 only runs the last step; "idioma" would not be renamed any more.
    let v2 = doc(json!({ "version": 2, "language": "pt-BR" }));
    let parsed = parse_with(&v2, &steps, 3).unwrap();
    assert_eq!(parsed.migrated_from, Some(2));
    assert_eq!(parsed.workspace.theme.as_deref(), Some("dark"));
    let stale = doc(json!({ "version": 2, "idioma": "en" }));
    assert_eq!(
        parse_with(&stale, &steps, 3).unwrap_err(),
        Refusal::Unknown("idioma".into())
    );

    // The current version needs no step; a newer one is refused.
    let v3 = doc(json!({ "version": 3, "language": "en" }));
    let parsed = parse_with(&v3, &steps, 3).unwrap();
    assert_eq!(parsed.migrated_from, None);
    assert_eq!(parsed.workspace.theme, None);
    let v4 = doc(json!({ "version": 4, "language": "en" }));
    assert_eq!(parse_with(&v4, &steps, 3).unwrap_err(), Refusal::Newer(4));
    // Version 0 never existed for workspaces, whatever the chain.
    let v0 = doc(json!({ "version": 0, "language": "en" }));
    assert_eq!(
        parse_with(&v0, &steps, 3).unwrap_err(),
        Refusal::NotWorkspace
    );
}

#[test]
fn the_published_version_needs_no_migration() {
    let parsed = accepted(&doc(json!({ "language": "en" })));
    assert_eq!(parsed.file_version, WORKSPACE_VERSION);
    assert_eq!(parsed.migrated_from, None);
    assert_eq!(WORKSPACE_VERSION, 2);
}

// --- what importing would change ----------------------------------------------------------------------

fn section<'a>(sections: &'a [SectionPlan], name: &str) -> &'a SectionPlan {
    sections.iter().find(|s| s.section == name).unwrap()
}

#[test]
fn importing_adds_and_replaces_and_never_removes() {
    let mut now = prefs();
    now.aliases.insert(key("only", "mine"), "Meu".into());
    now.shortcuts.insert("mine".into(), "Ctrl+M".into());
    let workspace = Workspace {
        language: Some("pt-BR".into()),
        theme: Some("dark".into()),
        aliases: Some(BTreeMap::from([
            (key("Kubeconfig padrão", "dev"), "Dev".to_string()),
            (key("Kubeconfig padrão", "stage"), "Stage".to_string()),
            (
                key("C:\\Users\\ana\\.kube\\config", "prod-ç"),
                "Prod".to_string(),
            ),
        ])),
        columns: Some(BTreeMap::from([
            ("pods".to_string(), vec!["age".to_string()]),
            ("nodes".to_string(), vec!["status".to_string()]),
        ])),
        shortcuts: Some(BTreeMap::new()),
        connections: None,
        name: Some("W".into()),
    };
    let (next, sections) = plan(&now, &workspace);

    let appearance = section(&sections, "appearance");
    assert_eq!((appearance.changed, appearance.unchanged), (1, 1));
    assert_eq!(appearance.lines.len(), 1);
    assert_eq!(appearance.lines[0].label, "language");
    assert_eq!(appearance.lines[0].before.as_deref(), Some("en"));
    assert_eq!(appearance.lines[0].after.as_deref(), Some("pt-BR"));
    assert_eq!(
        (next.language.as_str(), next.theme.as_str()),
        ("pt-BR", "dark")
    );

    let aliases = section(&sections, "aliases");
    assert_eq!(
        (aliases.added, aliases.changed, aliases.unchanged),
        (1, 1, 1)
    );
    assert_eq!(next.aliases.len(), 4);
    assert_eq!(next.aliases[&key("only", "mine")], "Meu");
    assert_eq!(next.aliases[&key("Kubeconfig padrão", "stage")], "Stage");
    assert_eq!(
        next.aliases[&key("C:\\Users\\ana\\.kube\\config", "prod-ç")],
        "Prod"
    );

    let columns = section(&sections, "columns");
    assert_eq!((columns.added, columns.changed), (1, 1));
    assert_eq!(next.columns["pods"], ["age"]);
    assert_eq!(next.columns["deployments"], ["context"]);
    assert_eq!(next.columns["nodes"], ["status"]);
    let line = columns.lines.iter().find(|l| l.label == "pods").unwrap();
    assert_eq!(line.before.as_deref(), Some("age, restarts"));
    assert_eq!(line.after.as_deref(), Some("age"));

    // An empty part is present and changes nothing.
    let shortcuts = section(&sections, "shortcuts");
    assert_eq!(
        (shortcuts.added, shortcuts.changed, shortcuts.unchanged),
        (0, 0, 0)
    );
    assert_eq!(next.shortcuts, now.shortcuts);
}

#[test]
fn a_part_the_file_does_not_have_is_not_in_the_plan_and_stays_as_it_is() {
    let workspace = Workspace {
        theme: Some("light".into()),
        ..Workspace::default()
    };
    let (next, sections) = plan(&prefs(), &workspace);
    assert_eq!(sections.len(), 1);
    assert_eq!(sections[0].section, "appearance");
    assert_eq!(next.language, "en");
    assert_eq!(next.theme, "light");
    assert_eq!(next.aliases, prefs().aliases);
    assert_eq!(next.columns, prefs().columns);
    assert_eq!(next.shortcuts, prefs().shortcuts);
}

#[test]
fn new_entries_stop_at_the_limit_of_each_section_and_the_rest_is_counted() {
    let mut now = Preferences::default();
    for n in 0..MAX_ALIASES - 1 {
        now.aliases
            .insert(key("s", &format!("have{n:04}")), "a".into());
    }
    let incoming: BTreeMap<String, String> = (0..3)
        .map(|n| (key("s", &format!("new{n}")), "b".to_string()))
        .chain([(key("s", "have0000"), "changed".to_string())])
        .collect();
    let workspace = Workspace {
        aliases: Some(incoming),
        ..Workspace::default()
    };
    let (next, sections) = plan(&now, &workspace);
    let aliases = section(&sections, "aliases");
    // Room for one more: one is added, two do not fit, and replacing an existing one always fits.
    assert_eq!((aliases.added, aliases.changed, aliases.skipped), (1, 1, 2));
    assert_eq!(next.aliases.len(), MAX_ALIASES);
    assert_eq!(next.aliases[&key("s", "have0000")], "changed");
}

#[test]
fn the_preview_lists_a_hundred_lines_and_counts_the_rest() {
    let incoming: BTreeMap<String, String> = (0..150)
        .map(|n| (key("s", &format!("c{n:03}")), "a".to_string()))
        .collect();
    let workspace = Workspace {
        aliases: Some(incoming),
        ..Workspace::default()
    };
    let (_, sections) = plan(&Preferences::default(), &workspace);
    let aliases = section(&sections, "aliases");
    assert_eq!(aliases.added, 150);
    assert_eq!(aliases.lines.len(), 100);
    assert_eq!(aliases.more_lines, 50);
}

#[test]
fn what_the_preview_shows_of_an_alias_cannot_reorder_or_hide_text() {
    let hostile = key("src\u{202e}\u{0}\u{7}x", "ctx\u{2066}name");
    let workspace = Workspace {
        aliases: Some(BTreeMap::from([(hostile, "ok".to_string())])),
        ..Workspace::default()
    };
    let (_, sections) = plan(&Preferences::default(), &workspace);
    let label = &sections[0].lines[0].label;
    assert_eq!(label, "ctxname · srcx");
    let long = alias_label(&key("s", &"n".repeat(1500)));
    assert_eq!(long.chars().count(), 120);
    // A key that is not the usual pair is shown cleaned too.
    assert_eq!(alias_label("a\u{202e}b"), "ab");
}

// --- the hub: preview, apply, cancel ------------------------------------------------------------------

fn bytes_for(fields: Value) -> Vec<u8> {
    doc(fields)
}

#[test]
fn nothing_changes_until_the_preview_is_applied() {
    let folder = dir();
    let store = store_in(&folder);
    let hub = WorkspaceHub::default();
    let before = store.view();
    let preview = hub
        .stage(
            &store,
            &bytes_for(json!({
                "name": "Equipe",
                "language": "en",
                "aliases": { key("s", "a"): "A" }
            })),
            "equipe.json",
        )
        .unwrap();
    assert_eq!(preview.file_name, "equipe.json");
    assert_eq!(preview.name.as_deref(), Some("Equipe"));
    assert_eq!(preview.file_version, WORKSPACE_VERSION);
    assert_eq!(preview.migrated_from, None);
    assert_eq!(preview.changes, 2);
    assert_eq!(preview.ignored, 0);
    assert_eq!(store.view(), before);
    assert!(
        !folder.join("preferences.json").exists(),
        "a preview writes nothing"
    );

    let view = hub.apply(&store, preview.id).unwrap();
    assert_eq!(view.preferences.language, "en");
    assert_eq!(view.preferences.aliases[&key("s", "a")], "A");
    assert_eq!(store.view(), view);
    // It was saved, as the schema of the preferences and nothing else.
    let saved: Value =
        serde_json::from_slice(&std::fs::read(folder.join("preferences.json")).unwrap()).unwrap();
    assert_eq!(saved["language"], "en");
    assert_eq!(saved["aliases"][key("s", "a")], "A");
    assert!(saved.get("name").is_none() && saved.get("format").is_none());
    let reopened = store_in(&folder);
    assert_eq!(reopened.view().preferences, view.preferences);
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn an_import_leaves_everything_else_in_the_preferences_alone() {
    let folder = dir();
    let store = store_in(&folder);
    changed(&store, alias_change(key("s", "mine"), "Meu"));
    changed(
        &store,
        crate::preferences::Change::Shortcut {
            action: "open-logs".into(),
            combo: Some("Ctrl+L".into()),
        },
    );
    let hub = WorkspaceHub::default();
    let preview = hub
        .stage(
            &store,
            &bytes_for(json!({ "columns": { "pods": ["age"] } })),
            "w.json",
        )
        .unwrap();
    let view = hub.apply(&store, preview.id).unwrap();
    assert_eq!(view.preferences.columns["pods"], ["age"]);
    assert_eq!(view.preferences.aliases[&key("s", "mine")], "Meu");
    assert_eq!(view.preferences.shortcuts["open-logs"], "Ctrl+L");
    assert_eq!(view.preferences.language, DEFAULT_LANGUAGE);
    assert_eq!(view.preferences.theme, DEFAULT_THEME);
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn a_preview_can_be_applied_once() {
    let store = PreferencesStore::default();
    let hub = WorkspaceHub::default();
    let preview = hub
        .stage(&store, &bytes_for(json!({ "theme": "light" })), "w.json")
        .unwrap();
    hub.apply(&store, preview.id).unwrap();
    let again = hub.apply(&store, preview.id).unwrap_err();
    assert!(again.contains("não está mais valendo"), "{again}");
    assert_eq!(store.view().preferences.theme, "light");
}

#[test]
fn only_the_newest_preview_can_be_applied() {
    let store = PreferencesStore::default();
    let hub = WorkspaceHub::default();
    let first = hub
        .stage(&store, &bytes_for(json!({ "theme": "system" })), "a.json")
        .unwrap();
    let second = hub
        .stage(&store, &bytes_for(json!({ "theme": "light" })), "b.json")
        .unwrap();
    assert_ne!(first.id, second.id);
    assert!(hub.apply(&store, first.id).is_err());
    assert_eq!(store.view().preferences.theme, DEFAULT_THEME);
    // A wrong number does not use up the waiting preview.
    assert!(hub.apply(&store, second.id + 100).is_err());
    assert!(hub.apply(&store, 0).is_err());
    hub.apply(&store, second.id).unwrap();
    assert_eq!(store.view().preferences.theme, "light");
}

#[test]
fn a_refused_file_drops_the_older_preview() {
    let store = PreferencesStore::default();
    let hub = WorkspaceHub::default();
    let valid = hub
        .stage(&store, &bytes_for(json!({ "theme": "light" })), "a.json")
        .unwrap();
    let error = hub.stage(&store, b"not json", "b.json").unwrap_err();
    assert!(error.contains("Nada foi importado"), "{error}");
    assert!(hub.apply(&store, valid.id).is_err());
    assert_eq!(store.view().preferences.theme, DEFAULT_THEME);
}

#[test]
fn cancelling_drops_the_preview() {
    let store = PreferencesStore::default();
    let hub = WorkspaceHub::default();
    let preview = hub
        .stage(&store, &bytes_for(json!({ "theme": "light" })), "a.json")
        .unwrap();
    hub.cancel();
    hub.cancel();
    assert!(hub.apply(&store, preview.id).is_err());
    assert_eq!(store.view().preferences.theme, DEFAULT_THEME);
}

#[test]
fn a_preview_that_no_longer_matches_is_refused_and_applies_nothing() {
    let folder = dir();
    let store = store_in(&folder);
    let hub = WorkspaceHub::default();
    let preview = hub
        .stage(
            &store,
            &bytes_for(json!({ "aliases": { key("s", "a"): "Do arquivo" }, "theme": "light" })),
            "w.json",
        )
        .unwrap();
    // The person changes the same alias in the meantime.
    changed(&store, alias_change(key("s", "a"), "Digitado"));
    let before = store.view();
    let error = hub.apply(&store, preview.id).unwrap_err();
    assert!(
        error.contains("mudaram desde a pré-visualização"),
        "{error}"
    );
    assert_eq!(store.view(), before);
    assert_eq!(store.view().preferences.theme, DEFAULT_THEME);
    // The preview is used up: the file has to be opened again, and then it matches.
    assert!(hub.apply(&store, preview.id).is_err());
    let preview = hub
        .stage(
            &store,
            &bytes_for(json!({ "aliases": { key("s", "a"): "Do arquivo" }, "theme": "light" })),
            "w.json",
        )
        .unwrap();
    hub.apply(&store, preview.id).unwrap();
    assert_eq!(
        store.view().preferences.aliases[&key("s", "a")],
        "Do arquivo"
    );
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn a_workspace_that_changes_nothing_cannot_be_applied() {
    let store = PreferencesStore::default();
    let hub = WorkspaceHub::default();
    let preview = hub
        .stage(
            &store,
            &bytes_for(json!({ "theme": DEFAULT_THEME })),
            "w.json",
        )
        .unwrap();
    assert_eq!(preview.changes, 0);
    let error = hub.apply(&store, preview.id).unwrap_err();
    assert!(error.contains("nada a alterar"), "{error}");
}

#[test]
fn ignored_entries_are_reported_in_the_preview_and_not_applied() {
    let store = PreferencesStore::default();
    let hub = WorkspaceHub::default();
    let preview = hub
        .stage(
            &store,
            &bytes_for(json!({
                "aliases": { key("s", "a"): "ok", "bad key": "x", key("s", "b"): "x".repeat(81) }
            })),
            "w.json",
        )
        .unwrap();
    assert_eq!(preview.ignored, 2);
    assert_eq!(preview.ignored_reasons.len(), 2);
    assert_eq!(preview.changes, 1);
    let view = hub.apply(&store, preview.id).unwrap();
    assert_eq!(view.preferences.aliases.len(), 1);
}

#[test]
fn a_refusal_changes_nothing_and_never_leaves_a_file_behind() {
    let folder = dir();
    let store = store_in(&folder);
    changed(&store, alias_change(key("s", "mine"), "Meu"));
    let before = store.view();
    let on_disk = std::fs::read(folder.join("preferences.json")).unwrap();
    let hub = WorkspaceHub::default();
    for bytes in [
        bytes_for(json!({ "theme": "light", "token": "x" })),
        bytes_for(json!({ "theme": "light", "version": 9 })),
        bytes_for(json!({ "theme": "light", "extra": 1 })),
        bytes_for(json!({ "name": "-----BEGIN CERTIFICATE-----", "theme": "light" })),
        b"{".to_vec(),
        vec![b' '; MAX_WORKSPACE as usize + 1],
    ] {
        assert!(hub.stage(&store, &bytes, "w.json").is_err());
    }
    assert_eq!(store.view(), before);
    assert_eq!(
        std::fs::read(folder.join("preferences.json")).unwrap(),
        on_disk
    );
    let mut names: Vec<String> = std::fs::read_dir(&folder)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, ["preferences.json"]);
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn the_file_name_in_the_preview_is_cleaned_and_short() {
    let store = PreferencesStore::default();
    let hub = WorkspaceHub::default();
    let name = format!("a\u{202e}b\u{0}{}.json", "n".repeat(300));
    let preview = hub
        .stage(&store, &bytes_for(json!({ "theme": "light" })), &name)
        .unwrap();
    assert_eq!(preview.file_name.chars().count(), 100);
    assert!(preview.file_name.starts_with("abnnn"));
}

#[test]
fn two_applications_of_the_same_preview_result_in_exactly_one() {
    let store = std::sync::Arc::new(PreferencesStore::default());
    let hub = std::sync::Arc::new(WorkspaceHub::default());
    for round in 0..20 {
        let theme = if round % 2 == 0 { "system" } else { "light" };
        let preview = hub
            .stage(&store, &bytes_for(json!({ "theme": theme })), "w.json")
            .unwrap();
        let wins: usize = (0..8)
            .map(|_| {
                let (store, hub) = (store.clone(), hub.clone());
                std::thread::spawn(move || hub.apply(&store, preview.id).is_ok())
            })
            .collect::<Vec<_>>()
            .into_iter()
            .map(|handle| usize::from(handle.join().unwrap()))
            .sum();
        assert_eq!(wins, 1, "round {round}");
        assert_eq!(store.view().preferences.theme, theme);
    }
}

#[test]
fn a_failed_save_keeps_the_import_in_memory_and_says_so() {
    // The folder of the preferences file is a file, so nothing can be written.
    let folder = dir();
    std::fs::create_dir_all(&folder).unwrap();
    let blocker = folder.join("blocker");
    std::fs::write(&blocker, b"x").unwrap();
    let store = PreferencesStore::open(blocker.join("preferences.json"));
    let hub = WorkspaceHub::default();
    let preview = hub
        .stage(&store, &bytes_for(json!({ "theme": "light" })), "w.json")
        .unwrap();
    let view = hub.apply(&store, preview.id).unwrap();
    assert_eq!(view.preferences.theme, "light");
    assert_eq!(view.problem.as_ref().unwrap().kind, "save-failed");
    let _ = std::fs::remove_dir_all(folder);
}

// --- reading the file ----------------------------------------------------------------------------------

#[test]
fn a_file_is_read_up_to_the_limit_and_no_further() {
    let folder = dir();
    std::fs::create_dir_all(&folder).unwrap();
    let path = folder.join("w.json");

    let mut at_limit = doc(json!({ "theme": "dark" }));
    at_limit.resize(MAX_WORKSPACE as usize, b' ');
    std::fs::write(&path, &at_limit).unwrap();
    assert_eq!(read_limited(&path).unwrap(), at_limit);

    at_limit.push(b' ');
    std::fs::write(&path, &at_limit).unwrap();
    let error = read_limited(&path).unwrap_err();
    assert!(error.contains("limite de 256 KiB"), "{error}");

    std::fs::write(&path, b"").unwrap();
    assert_eq!(read_limited(&path).unwrap(), Vec::<u8>::new());

    assert!(
        read_limited(&folder.join("missing.json"))
            .unwrap_err()
            .contains("legível")
    );
    // A folder is not a workspace file.
    assert!(read_limited(&folder).unwrap_err().contains("legível"));
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn a_workspace_written_to_disk_and_read_back_is_the_same() {
    let folder = dir();
    std::fs::create_dir_all(&folder).unwrap();
    let path = folder.join("com espaço.json");
    let text = export(&prefs(), Some("Roundtrip ✓"), ALL).unwrap();
    std::fs::write(&path, &text).unwrap();
    let parsed = accepted(&read_limited(&path).unwrap());
    assert_eq!(parsed.workspace.name.as_deref(), Some("Roundtrip ✓"));
    assert_eq!(parsed.workspace.aliases.unwrap(), prefs().aliases);
    let _ = std::fs::remove_dir_all(folder);
}

// --- importing runs nothing ----------------------------------------------------------------------------

#[test]
fn the_module_cannot_reach_a_process_a_network_or_a_cluster() {
    // The commands take the preferences, the hub and the dialog, never the connection cache.
    let source = include_str!("../workspace.rs");
    let code: String = source
        .split("#[cfg(test)]")
        .next()
        .unwrap()
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    for banned in [
        "std::process",
        "Command::new",
        "tokio::process",
        "tokio::net",
        "std::net",
        "TcpStream",
        "UdpSocket",
        "kube::",
        "reqwest",
        "hyper",
        "ClientCache",
        "Connections",
        "PtyHub",
        "RunHub",
        "PortForwardHub",
        "spawn(",
        "libloading",
        "open::",
        "shell",
    ] {
        // `shell` is allowed only as a word in the forbidden-field list.
        let hits = code.matches(banned).count();
        let allowed = usize::from(banned == "shell");
        assert!(hits <= allowed, "{banned}: {hits}");
    }
}

#[test]
fn a_command_in_a_value_is_just_text_that_is_never_run() {
    // Shortcuts are key combinations; a command in one does not pass the rule, and in an alias it is
    // an ordinary text kept as it is.
    let parsed = accepted(&doc(json!({
        "shortcuts": { "run": "rm -rf /", "also": "$(whoami)", "ok": "Ctrl+K" },
        "aliases": { key("s", "c"): "$(whoami); rm -rf /" },
    })));
    assert_eq!(parsed.ignored, 2);
    assert_eq!(parsed.workspace.shortcuts.unwrap().len(), 1);
    assert_eq!(
        parsed.workspace.aliases.unwrap().values().next().unwrap(),
        "$(whoami); rm -rf /"
    );
}

// --- Colours and favourites of connections --------------------------------------------------

fn marked(color: Option<&str>, favorite: bool) -> Mark {
    Mark {
        color: color.map(str::to_string),
        favorite,
    }
}

#[test]
fn the_connections_section_is_exported_only_when_asked_and_carries_only_a_colour_and_a_star() {
    let without = Sections {
        connections: false,
        ..ALL
    };
    let text = export(&prefs(), None, without).unwrap();
    assert!(!text.contains("connections"));
    assert!(accepted(text.as_bytes()).workspace.connections.is_none());

    let only = Sections {
        appearance: false,
        aliases: false,
        columns: false,
        shortcuts: false,
        connections: true,
    };
    let text = export(&prefs(), None, only).unwrap();
    let value: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(value["version"], 2);
    let connections = value["connections"].as_object().unwrap();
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
    assert_eq!(
        value["connections"][key("Kubeconfig padrão", "dev")],
        json!({ "color": "blue", "favorite": false })
    );
    // Nothing else of the preferences came along.
    assert!(value.get("aliases").is_none() && value.get("shortcuts").is_none());
}

#[test]
fn an_export_with_marks_carries_no_credential_and_reads_back_whole() {
    let text = export(&prefs(), Some("Equipe"), ALL).unwrap();
    let lower = text.to_ascii_lowercase();
    for banned in [
        "token",
        "secret",
        "password",
        "certificate",
        "privatekey",
        "-----begin",
        "client-key",
        "bearer",
    ] {
        assert!(!lower.contains(banned), "{banned}");
    }
    let parsed = accepted(text.as_bytes());
    assert_eq!(parsed.ignored, 0);
    assert_eq!(parsed.workspace.connections.unwrap(), prefs().connections);
}

#[test]
fn a_version_one_workspace_without_connections_is_still_read() {
    let parsed = accepted(&doc(json!({
        "version": 1,
        "language": "en",
        "aliases": { key("s", "c"): "Nome" },
    })));
    assert_eq!(parsed.file_version, 1);
    assert_eq!(parsed.migrated_from, Some(1));
    assert_eq!(parsed.workspace.language.as_deref(), Some("en"));
    assert!(parsed.workspace.connections.is_none());
    assert_eq!(parsed.ignored, 0);
}

#[test]
fn a_workspace_with_only_connections_is_not_empty() {
    let parsed = accepted(&doc(json!({
        "connections": { key("s", "c"): { "color": "green", "favorite": true } },
    })));
    assert_eq!(
        parsed.workspace.connections.unwrap()[&key("s", "c")],
        marked(Some("green"), true)
    );
    // An empty section is still a section.
    let parsed = accepted(&doc(json!({ "connections": {} })));
    assert!(parsed.workspace.connections.unwrap().is_empty());
}

#[test]
fn marks_that_break_a_rule_are_left_out_and_counted_and_the_rest_stays() {
    let parsed = accepted(&doc(json!({
        "connections": {
            key("s", "good"): { "color": "pink", "favorite": true },
            key("s", "star"): { "favorite": true },
            key("s", "bad-colour"): { "color": "#ff0000" },
            key("s", "css"): { "color": "red; background: url(x)" },
            key("s", "bad-star"): { "color": "red", "favorite": 1 },
            key("s", "extra-field"): { "color": "red", "label": "x" },
            key("s", "empty"): {},
            key("s", "string"): "red",
            "not a key": { "color": "red" },
        },
    })));
    let marks = parsed.workspace.connections.unwrap();
    assert_eq!(marks.len(), 2);
    assert_eq!(marks[&key("s", "good")], marked(Some("pink"), true));
    assert_eq!(marks[&key("s", "star")], marked(None, true));
    assert_eq!(parsed.ignored, 7);
    assert!(parsed.reasons.iter().any(|r| r.contains("fora das regras")));
    assert!(
        parsed
            .reasons
            .iter()
            .any(|r| r.contains("sem cor nem favorito"))
    );
}

#[test]
fn marks_past_the_limit_are_left_out_and_counted() {
    let entries: Map<String, Value> = (0..MAX_MARKS + 3)
        .map(|n| (key("s", &format!("c-{n:04}")), json!({ "favorite": true })))
        .collect();
    let parsed = accepted(&doc(json!({ "connections": entries })));
    assert_eq!(parsed.workspace.connections.unwrap().len(), MAX_MARKS);
    assert_eq!(parsed.ignored, 3);
}

#[test]
fn the_connections_section_must_be_an_object() {
    for wrong in [json!([]), json!("red"), json!(1), json!(null)] {
        assert_eq!(
            refusal(&doc(json!({ "connections": wrong }))),
            Refusal::Shape("connections"),
            "{wrong}"
        );
    }
}

#[test]
fn a_credential_field_inside_a_mark_refuses_the_whole_file() {
    for field in [
        "token",
        "password",
        "kubeconfig",
        "clientCertificate",
        "command",
    ] {
        let bytes = doc(json!({
            "language": "en",
            "connections": { key("s", "c"): { "color": "red", field: "x" } },
        }));
        assert!(matches!(refusal(&bytes), Refusal::Forbidden(_)), "{field}");
    }
    // Key material in a colour is refused as material, not read as an unknown colour.
    let bytes = doc(json!({
        "connections": { key("s", "c"): { "color": "-----BEGIN PRIVATE KEY-----" } },
    }));
    assert_eq!(refusal(&bytes), Refusal::Material);
    // A forbidden word in a connection name is the person's own data, not a field name.
    let parsed = accepted(&doc(json!({
        "connections": { key("C:\\tokens\\config", "secret-prod"): { "color": "red" } },
    })));
    assert_eq!(parsed.workspace.connections.unwrap().len(), 1);
}

#[test]
fn importing_marks_adds_replaces_and_never_removes_and_the_preview_words_them() {
    let mut now = Preferences::default();
    now.connections
        .insert(key("s", "same"), marked(Some("red"), true));
    now.connections
        .insert(key("s", "changes"), marked(Some("red"), false));
    now.connections.insert(key("s", "mine"), marked(None, true));
    let workspace = Workspace {
        connections: Some(BTreeMap::from([
            (key("s", "same"), marked(Some("red"), true)),
            (key("s", "changes"), marked(Some("blue"), true)),
            (key("s", "new"), marked(None, true)),
        ])),
        ..Workspace::default()
    };
    let (next, sections) = plan(&now, &workspace);
    assert_eq!(next.connections.len(), 4, "nothing was removed");
    assert_eq!(next.connections[&key("s", "mine")], marked(None, true));
    assert_eq!(
        next.connections[&key("s", "changes")],
        marked(Some("blue"), true)
    );
    let plan = section(&sections, "connections");
    assert_eq!((plan.added, plan.changed, plan.unchanged), (1, 1, 1));
    let changes = plan
        .lines
        .iter()
        .find(|line| line.label.starts_with("changes"))
        .unwrap();
    assert_eq!(changes.before.as_deref(), Some("red"));
    assert_eq!(changes.after.as_deref(), Some("blue, favorite"));
    let added = plan
        .lines
        .iter()
        .find(|line| line.label.starts_with("new"))
        .unwrap();
    assert_eq!(added.before, None);
    assert_eq!(added.after.as_deref(), Some("favorite"));
}

#[test]
fn the_marks_that_do_not_fit_the_limit_are_skipped_not_applied() {
    let mut now = Preferences::default();
    for n in 0..MAX_MARKS {
        now.connections
            .insert(key("s", &format!("c-{n}")), marked(None, true));
    }
    let workspace = Workspace {
        connections: Some(BTreeMap::from([
            (key("s", "c-0"), marked(Some("teal"), true)),
            (key("s", "overflow"), marked(Some("teal"), true)),
        ])),
        ..Workspace::default()
    };
    let (next, sections) = plan(&now, &workspace);
    assert_eq!(next.connections.len(), MAX_MARKS);
    assert!(!next.connections.contains_key(&key("s", "overflow")));
    let plan = section(&sections, "connections");
    assert_eq!((plan.changed, plan.skipped), (1, 1));
}

#[test]
fn applying_a_preview_with_marks_reaches_the_preferences_file() {
    let folder = dir();
    let store = store_in(&folder);
    let hub = WorkspaceHub::default();
    let preview = hub
        .stage(
            &store,
            &bytes_for(json!({
                "connections": {
                    key("s", "prod"): { "color": "red", "favorite": true },
                },
            })),
            "equipe.json",
        )
        .unwrap();
    assert_eq!(preview.changes, 1);
    assert_eq!(preview.sections[0].section, "connections");
    assert!(store.view().preferences.connections.is_empty());
    let view = hub.apply(&store, preview.id).unwrap();
    assert_eq!(
        view.preferences.connections[&key("s", "prod")],
        marked(Some("red"), true)
    );
    let reopened = store_in(&folder).view();
    assert_eq!(
        reopened.preferences.connections[&key("s", "prod")],
        marked(Some("red"), true)
    );
    let _ = std::fs::remove_dir_all(folder);
}

#[test]
fn a_preview_with_marks_is_refused_when_the_marks_changed_in_between() {
    let folder = dir();
    let store = store_in(&folder);
    let hub = WorkspaceHub::default();
    let preview = hub
        .stage(
            &store,
            &bytes_for(json!({
                "connections": { key("s", "prod"): { "color": "red" } },
            })),
            "equipe.json",
        )
        .unwrap();
    // Someone marks the same connection before the preview is confirmed.
    changed(
        &store,
        crate::preferences::Change::ConnectionColor {
            key: key("s", "prod"),
            color: Some("blue".into()),
        },
    );
    let error = hub.apply(&store, preview.id).unwrap_err();
    assert!(error.contains("mudaram"), "{error}");
    assert_eq!(
        store.view().preferences.connections[&key("s", "prod")],
        marked(Some("blue"), false)
    );
    let _ = std::fs::remove_dir_all(folder);
}

// --- the protection of a context stays out of a shared file -------------------------------

#[test]
fn an_export_never_carries_the_protection_of_a_context() {
    let mut preferences = prefs();
    preferences
        .protection
        .insert(key("a/config", "prod"), "readonly".into());
    let text = export(&preferences, Some("Equipe"), ALL).unwrap();
    assert!(!text.contains("protection"), "{text}");
    assert!(!text.contains("readonly"), "{text}");
    let parsed: Value = serde_json::from_str(&text).unwrap();
    assert!(parsed.get("protection").is_none());
}

#[test]
fn a_file_that_names_a_protection_changes_nothing_of_it() {
    let folder = dir();
    let store = store_in(&folder);
    let prod = key("a/config", "prod");
    changed(
        &store,
        crate::preferences::Change::ConnectionProtection {
            key: prod.clone(),
            mode: Some("readonly".into()),
        },
    );
    let hub = WorkspaceHub::default();
    // A file cannot lift a protection nor add one: the reader refuses a file that names the field,
    // whole, and nothing is imported.
    for protection in [
        json!({ prod.clone(): "normal", key("a/config", "dev"): "readonly" }),
        json!({}),
    ] {
        let Err(error) = hub.stage(
            &store,
            &bytes_for(json!({
                "protection": protection,
                "aliases": { prod.clone(): "Produção" },
            })),
            "w.json",
        ) else {
            panic!("a file with a protection should be refused");
        };
        assert!(error.to_string().contains("protection"), "{error}");
    }
    let view = store.view();
    assert!(view.preferences.aliases.is_empty());
    assert_eq!(view.preferences.protection.len(), 1);
    assert_eq!(view.preferences.protection[&prod], "readonly");
    // And a file that replaces the marks of the same context keeps the protection too.
    let preview = hub
        .stage(
            &store,
            &bytes_for(json!({
                "connections": { prod.clone(): { "color": "red", "favorite": true } },
            })),
            "w.json",
        )
        .unwrap();
    let view = hub.apply(&store, preview.id).unwrap();
    assert_eq!(
        view.preferences.connections[&prod].color.as_deref(),
        Some("red")
    );
    assert_eq!(view.preferences.protection[&prod], "readonly");
    let _ = std::fs::remove_dir_all(folder);
}

// --- the saved port-forwards stay out of a shared file --------------------------

fn saved_forward() -> crate::saved_forwards::SavedForward {
    crate::saved_forwards::SavedForward {
        id: "sf-1".into(),
        label: "Web".into(),
        context: key("a/config", "prod"),
        namespace: "team-a".into(),
        kind: crate::saved_forwards::SavedKind::Service,
        name: "web".into(),
        remote_port: 80,
        local_port: 8080,
        address: crate::port_forward::Loopback::V4,
        follow: true,
    }
}

#[test]
fn an_export_never_carries_a_saved_port_forward() {
    let mut preferences = prefs();
    preferences.forwards.push(saved_forward());
    let text = export(&preferences, Some("Equipe"), ALL).unwrap();
    assert!(!text.contains("forwards"), "{text}");
    assert!(!text.contains("team-a"), "{text}");
    assert!(!text.contains("8080"), "{text}");
    let parsed: Value = serde_json::from_str(&text).unwrap();
    assert!(parsed.get("forwards").is_none());
}

#[test]
fn importing_a_workspace_keeps_the_saved_forwards_and_a_file_that_names_them_is_refused() {
    let folder = dir();
    let store = store_in(&folder);
    changed(
        &store,
        crate::preferences::Change::SavedForwardAdd {
            forward: crate::saved_forwards::NewSaved {
                label: "Web".into(),
                context: key("a/config", "prod"),
                namespace: "team-a".into(),
                kind: crate::saved_forwards::SavedKind::Service,
                name: "web".into(),
                remote_port: 80,
                local_port: 0,
                address: crate::port_forward::Loopback::V4,
                follow: false,
            },
        },
    );
    let hub = WorkspaceHub::default();
    // A file cannot add, replace or empty the list: the reader refuses a file that names it, whole.
    for forwards in [
        json!([{ "id": "sf-9", "address": "0.0.0.0" }]),
        json!([]),
        json!({}),
    ] {
        let Err(error) = hub.stage(
            &store,
            &bytes_for(
                json!({ "forwards": forwards, "aliases": { key("a/config", "prod"): "P" } }),
            ),
            "w.json",
        ) else {
            panic!("a file with saved forwards should be refused");
        };
        assert!(error.to_string().contains("forwards"), "{error}");
    }
    assert!(store.view().preferences.aliases.is_empty());
    // A good import of everything else leaves the list as it was.
    let preview = hub
        .stage(
            &store,
            &bytes_for(json!({ "aliases": { key("a/config", "prod"): "Produção" } })),
            "w.json",
        )
        .unwrap();
    let before = store.view().preferences.forwards;
    let view = hub.apply(&store, preview.id).unwrap();
    assert_eq!(view.preferences.forwards, before);
    assert_eq!(view.preferences.forwards.len(), 1);
    let _ = std::fs::remove_dir_all(folder);
}

// The new themes travel in a workspace file like the old ones, and a name
// outside the closed set is ignored and counted, never applied.
#[test]
fn the_new_themes_are_read_from_a_workspace_and_a_made_up_one_is_ignored() {
    for theme in ["brown", "contrast"] {
        let parsed = accepted(&doc(json!({ "theme": theme })));
        assert_eq!(parsed.workspace.theme.as_deref(), Some(theme));
    }
    for forged in ["Brown", "high-contrast", "alto-contraste", "brown\n", ""] {
        // Nothing else to import, so the document is refused as empty rather than applied.
        assert_eq!(
            refusal(&doc(json!({ "theme": forged }))),
            Refusal::Empty,
            "{forged:?}"
        );
    }
}
