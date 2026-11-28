use super::*;
use kube::config::Kubeconfig;
use std::path::PathBuf;

fn id(source: &str, name: &str) -> Identity {
    (source.to_string(), name.to_string())
}

fn marked(entries: &[(&Identity, Mode)]) -> Protection {
    let protection = Protection::default();
    protection.replace_modes(
        entries
            .iter()
            .map(|(identity, mode)| ((*identity).clone(), *mode))
            .collect(),
    );
    protection
}

fn after(now: Instant, seconds: u64) -> Instant {
    now + Duration::from_secs(seconds)
}

#[test]
fn modes_have_fixed_ids_and_nothing_else_is_a_mode() {
    assert_eq!(Mode::parse("protected"), Some(Mode::Protected));
    assert_eq!(Mode::parse("readonly"), Some(Mode::ReadOnly));
    assert_eq!(Mode::Protected.id(), "protected");
    assert_eq!(Mode::ReadOnly.id(), "readonly");
    for text in [
        "",
        "normal",
        "Protected",
        "READONLY",
        "read-only",
        " protected",
        "write",
    ] {
        assert_eq!(Mode::parse(text), None, "{text:?}");
        assert!(!valid_mode(text), "{text:?}");
    }
}

#[test]
fn a_key_stands_for_a_pair_of_strings_and_nothing_else() {
    assert_eq!(
        identity_of(r#"["C:\\Users\\ana\\.kube\\config","prod"]"#),
        Some(id("C:\\Users\\ana\\.kube\\config", "prod"))
    );
    assert_eq!(identity_of(r#"["a","b"]"#), Some(id("a", "b")));
    for key in [
        "",
        "prod",
        "[]",
        r#"["a"]"#,
        r#"["a","b","c"]"#,
        r#"["a",1]"#,
        r#"[1,"b"]"#,
        r#"{"0":"a","1":"b"}"#,
        r#"["a","b""#,
        "null",
    ] {
        assert_eq!(identity_of(key), None, "{key:?}");
    }
}

#[test]
fn a_context_without_a_mark_is_never_blocked() {
    let now = Instant::now();
    let protection = Protection::default();
    assert_eq!(protection.check(&id("a", "dev"), now), Ok(()));
    let status = protection.status(&id("a", "dev"), now);
    assert_eq!((status.mode, status.unlocked_seconds), (None, None));
    let other = marked(&[(&id("a", "prod"), Mode::ReadOnly)]);
    assert_eq!(other.check(&id("a", "dev"), now), Ok(()));
    // The same context name in another kubeconfig is another context.
    assert_eq!(other.check(&id("b", "prod"), now), Ok(()));
}

#[test]
fn a_read_only_context_refuses_always_and_cannot_be_unlocked() {
    let now = Instant::now();
    let prod = id("a", "prod");
    let protection = marked(&[(&prod, Mode::ReadOnly)]);
    let error = protection.check(&prod, now).unwrap_err();
    assert_eq!(error, blocked_read_only("prod"));
    assert!(error.contains("somente leitura") && error.contains("Nada foi enviado"));
    assert_eq!(protection.unlock(&prod, 5, now).unwrap_err(), NOT_PROTECTED);
    // Not even a long time later.
    assert!(protection.check(&prod, after(now, 10 * 3600)).is_err());
}

#[test]
fn a_protected_context_refuses_until_it_is_unlocked_and_after_the_deadline() {
    let now = Instant::now();
    let prod = id("a", "prod");
    let protection = marked(&[(&prod, Mode::Protected)]);
    let error = protection.check(&prod, now).unwrap_err();
    assert_eq!(error, blocked_protected("prod"));
    assert!(error.contains("protegido") && error.contains("Desbloqueie"));

    let status = protection.unlock(&prod, 5, now).unwrap();
    assert_eq!(status.mode, Some(Mode::Protected));
    assert_eq!(status.unlocked_seconds, Some(300));
    assert_eq!(protection.check(&prod, now), Ok(()));
    assert_eq!(protection.check(&prod, after(now, 299)), Ok(()));
    // The deadline is exclusive: at five minutes it is locked again.
    assert_eq!(
        protection.check(&prod, after(now, 300)).unwrap_err(),
        blocked_protected("prod")
    );
    // An expired unlock is gone, not just hidden: it stays locked even if the clock were read
    // earlier again.
    assert!(protection.check(&prod, after(now, 10)).is_err());
    assert_eq!(
        protection.status(&prod, after(now, 10)).unlocked_seconds,
        None
    );
}

#[test]
fn the_time_left_is_rounded_up_so_a_live_unlock_never_reads_zero() {
    let now = Instant::now();
    let prod = id("a", "prod");
    let protection = marked(&[(&prod, Mode::Protected)]);
    protection.unlock(&prod, 15, now).unwrap();
    for (seconds, left) in [(0, 900), (1, 899), (899, 1), (450, 450)] {
        assert_eq!(
            protection
                .status(&prod, after(now, seconds))
                .unlocked_seconds,
            Some(left),
            "{seconds}"
        );
    }
    let almost = now + Duration::from_millis(899_500);
    assert_eq!(protection.status(&prod, almost).unlocked_seconds, Some(1));
}

#[test]
fn only_the_listed_periods_unlock_and_nothing_is_stored_on_a_refusal() {
    let now = Instant::now();
    let prod = id("a", "prod");
    let protection = marked(&[(&prod, Mode::Protected)]);
    for minutes in [
        0,
        1,
        4,
        6,
        10,
        59,
        61,
        120,
        1440,
        u64::MAX,
        u64::MAX / 60 + 1,
    ] {
        assert_eq!(
            protection.unlock(&prod, minutes, now).unwrap_err(),
            BAD_MINUTES,
            "{minutes}"
        );
    }
    assert!(protection.check(&prod, now).is_err());
    for minutes in UNLOCK_MINUTES {
        let status = protection.unlock(&prod, minutes, now).unwrap();
        assert_eq!(status.unlocked_seconds, Some(minutes * 60));
    }
    assert_eq!(UNLOCK_MINUTES, [5, 15, 30, 60]);
}

#[test]
fn a_new_unlock_replaces_the_deadline_and_never_adds_to_it() {
    let now = Instant::now();
    let prod = id("a", "prod");
    let protection = marked(&[(&prod, Mode::Protected)]);
    protection.unlock(&prod, 60, now).unwrap();
    let shorter = protection.unlock(&prod, 5, now).unwrap();
    assert_eq!(shorter.unlocked_seconds, Some(300));
    assert!(protection.check(&prod, after(now, 301)).is_err());
}

#[test]
fn locking_again_is_immediate_and_harmless_when_nothing_was_unlocked() {
    let now = Instant::now();
    let prod = id("a", "prod");
    let protection = marked(&[(&prod, Mode::Protected)]);
    protection.unlock(&prod, 30, now).unwrap();
    assert!(protection.check(&prod, now).is_ok());
    let status = protection.lock(&prod, now);
    assert_eq!(
        (status.mode, status.unlocked_seconds),
        (Some(Mode::Protected), None)
    );
    assert!(protection.check(&prod, now).is_err());
    // Locking what is locked, or what has no mark, changes nothing and does not fail.
    assert_eq!(protection.lock(&prod, now).unlocked_seconds, None);
    assert_eq!(protection.lock(&id("a", "other"), now).mode, None);
}

#[test]
fn an_unlock_is_per_context() {
    let now = Instant::now();
    let (one, two) = (id("a", "one"), id("a", "two"));
    let protection = marked(&[(&one, Mode::Protected), (&two, Mode::Protected)]);
    protection.unlock(&one, 5, now).unwrap();
    assert!(protection.check(&one, now).is_ok());
    assert!(protection.check(&two, now).is_err());
}

#[test]
fn changing_the_marks_drops_every_unlock_that_no_longer_applies() {
    let now = Instant::now();
    let (one, two) = (id("a", "one"), id("a", "two"));
    let protection = marked(&[(&one, Mode::Protected), (&two, Mode::Protected)]);
    protection.unlock(&one, 60, now).unwrap();
    protection.unlock(&two, 60, now).unwrap();

    // An unrelated change of the marks (a third context) keeps the unlocks.
    let three = id("a", "three");
    protection.replace_modes(HashMap::from([
        (one.clone(), Mode::Protected),
        (two.clone(), Mode::Protected),
        (three, Mode::ReadOnly),
    ]));
    assert!(protection.check(&one, now).is_ok() && protection.check(&two, now).is_ok());

    // `one` becomes read-only and `two` loses its mark: both refuse or open, and neither keeps
    // an unlock behind.
    protection.replace_modes(HashMap::from([(one.clone(), Mode::ReadOnly)]));
    assert!(protection.check(&one, now).is_err());
    assert!(protection.check(&two, now).is_ok());
    // Back to protected: it starts locked, as the unlock did not survive.
    protection.replace_modes(HashMap::from([
        (one.clone(), Mode::Protected),
        (two.clone(), Mode::Protected),
    ]));
    assert!(protection.check(&one, now).is_err());
    assert!(protection.check(&two, now).is_err());
}

#[test]
fn removing_every_mark_opens_everything() {
    let now = Instant::now();
    let prod = id("a", "prod");
    let protection = marked(&[(&prod, Mode::ReadOnly)]);
    protection.replace_modes(HashMap::new());
    assert_eq!(protection.check(&prod, now), Ok(()));
}

#[test]
fn an_unlock_needs_a_mark() {
    let now = Instant::now();
    let protection = Protection::default();
    assert_eq!(
        protection.unlock(&id("a", "dev"), 5, now).unwrap_err(),
        NOT_PROTECTED
    );
    assert_eq!(protection.check(&id("a", "dev"), now), Ok(()));
}

#[test]
fn a_clone_shares_the_marks() {
    let now = Instant::now();
    let prod = id("a", "prod");
    let protection = Protection::default();
    let copy = protection.clone();
    copy.replace_modes(HashMap::from([(prod.clone(), Mode::ReadOnly)]));
    assert!(protection.check(&prod, now).is_err());
}

#[test]
fn the_messages_name_the_context_and_say_nothing_was_sent() {
    for text in [blocked_read_only("prod-ç"), blocked_protected("prod-ç")] {
        assert!(text.contains("prod-ç"), "{text}");
        assert!(text.ends_with("Nada foi enviado ao cluster."), "{text}");
    }
}

fn register_two(connections: &Connections) -> (String, String) {
    let config = Kubeconfig::from_yaml("apiVersion: v1\nkind: Config\ncontexts:\n- name: prod\n  context:\n    cluster: demo\n- name: dev\n  context:\n    cluster: demo\n").unwrap();
    let rows = connections
        .register(Some(PathBuf::from("fixture-a")), config)
        .unwrap();
    let find = |name: &str| rows.iter().find(|row| row.name == name).unwrap().id.clone();
    (find("prod"), find("dev"))
}

#[test]
fn the_guard_reads_the_marks_of_a_connection_by_source_and_context() {
    let connections = Connections::default();
    let (prod, dev) = register_two(&connections);
    // Untrusted or not, the identity is known; an id that does not exist has none.
    let identity = connections.identity(&prod).unwrap();
    assert!(identity.0.ends_with("fixture-a") && identity.1 == "prod");
    assert_eq!(connections.identity("missing"), None);
    assert_eq!(connections.identities().len(), 2);

    assert_eq!(connections.ensure_writable(&prod), Ok(()));
    connections
        .protection()
        .replace_modes(HashMap::from([(identity, Mode::ReadOnly)]));
    let error = connections.ensure_writable(&prod).unwrap_err();
    assert!(
        error.contains("prod") && error.contains("somente leitura"),
        "{error}"
    );
    assert_eq!(connections.ensure_writable(&dev), Ok(()));
    assert!(
        connections
            .ensure_writable("missing")
            .unwrap_err()
            .contains("Conexão não encontrada")
    );
}

#[test]
fn the_screen_sees_only_the_marked_connections_with_their_time_left() {
    let connections = Connections::default();
    let (prod, dev) = register_two(&connections);
    let now = Instant::now();
    assert!(statuses(&connections, now).is_empty());

    let identity = connections.identity(&prod).unwrap();
    connections
        .protection()
        .replace_modes(HashMap::from([(identity, Mode::Protected)]));
    let listed = statuses(&connections, now);
    assert_eq!(
        listed,
        vec![ConnectionProtection {
            connection_id: prod.clone(),
            mode: "protected",
            unlocked_seconds: None,
        }]
    );

    let unlocked = unlock_connection(&connections, &prod, 15, now).unwrap();
    assert_eq!(unlocked.unlocked_seconds, Some(900));
    assert_eq!(statuses(&connections, now)[0].unlocked_seconds, Some(900));
    assert_eq!(
        statuses(&connections, after(now, 901))[0].unlocked_seconds,
        None
    );

    let locked = lock_connection(&connections, &prod, now).unwrap();
    assert_eq!((locked.mode, locked.unlocked_seconds), ("protected", None));

    // A connection with no mark can neither be unlocked nor needs to be locked.
    assert_eq!(
        unlock_connection(&connections, &dev, 5, now).unwrap_err(),
        NOT_PROTECTED
    );
    let plain = lock_connection(&connections, &dev, now).unwrap();
    assert_eq!((plain.mode, plain.unlocked_seconds), ("normal", None));
    for missing in [
        unlock_connection(&connections, "missing", 5, now),
        lock_connection(&connections, "missing", now),
    ] {
        assert!(missing.unwrap_err().contains("Conexão não encontrada"));
    }
    assert_eq!(
        unlock_connection(&connections, &prod, 7, now).unwrap_err(),
        BAD_MINUTES
    );
}

#[test]
fn the_status_is_serialized_in_camel_case_with_fixed_words() {
    let shown = serde_json::to_value(ConnectionProtection {
        connection_id: "connection-1".into(),
        mode: "readonly",
        unlocked_seconds: Some(12),
    })
    .unwrap();
    assert_eq!(
        shown,
        serde_json::json!({"connectionId": "connection-1", "mode": "readonly", "unlockedSeconds": 12})
    );
}

#[test]
fn registering_the_same_source_again_keeps_the_mark_of_its_contexts() {
    let connections = Connections::default();
    let (prod, dev) = register_two(&connections);
    let identity = connections.identity(&prod).unwrap();
    connections
        .protection()
        .replace_modes(HashMap::from([(identity.clone(), Mode::ReadOnly)]));
    // The same file read again (a reload) gives the same identities, so the mark still applies.
    let (again, other) = register_two(&connections);
    assert_eq!(connections.identity(&again), Some(identity));
    assert!(connections.ensure_writable(&again).is_err());
    assert_eq!(connections.ensure_writable(&other), Ok(()));
    let _ = dev;
}

#[test]
fn the_same_context_name_in_another_file_is_not_marked() {
    let connections = Connections::default();
    let (prod, _) = register_two(&connections);
    let identity = connections.identity(&prod).unwrap();
    connections
        .protection()
        .replace_modes(HashMap::from([(identity, Mode::ReadOnly)]));
    let config = Kubeconfig::from_yaml(
        "apiVersion: v1\nkind: Config\ncontexts:\n- name: prod\n  context:\n    cluster: demo\n",
    )
    .unwrap();
    let rows = connections
        .register(Some(PathBuf::from("fixture-b")), config)
        .unwrap();
    let elsewhere = rows
        .iter()
        .find(|row| row.source.ends_with("fixture-b"))
        .unwrap();
    assert_eq!(connections.ensure_writable(&elsewhere.id), Ok(()));
    assert!(connections.ensure_writable(&prod).is_err());
}
