use super::*;

#[test]
fn continuation_store_is_bounded_and_eviction_is_explicit() {
    let mut store = Continuations::default();
    let scope = Scope {
        revision: "connection/1".into(),
        kind: Kind::Pods,
        namespace: Some("team".into()),
        query: ServerQuery::default(),
    };
    let mut first = String::new();
    let mut last = String::new();
    for i in 0..=MAX_CURSORS {
        last = store.insert(Cursor {
            scope: scope.clone(),
            token: format!("token-{i}"),
            pages: 1,
        });
        if i == 0 {
            first = last.clone();
        }
    }
    assert_eq!(store.entries.len(), MAX_CURSORS);
    assert!(store.get(&first, &scope).is_err());
    assert_eq!(
        store.get(&last, &scope).unwrap().token,
        format!("token-{MAX_CURSORS}")
    );
    assert!(store.get("unknown", &scope).is_err());
}

#[test]
fn query_validation_rejects_selector_injection_and_unbounded_inputs_before_io() {
    for name in [
        "a,b",
        "a=other",
        "../pods",
        "a\n",
        "UPPER",
        "-a",
        "a-",
        "a..b",
        &"a".repeat(254),
    ] {
        assert!(
            validate(&ServerQuery {
                exact_name: name.into(),
                ..Default::default()
            })
            .is_err(),
            "accepted {name:?}"
        );
    }
    for name in [
        "",
        "web-1",
        "web.example",
        &"a".repeat(64),
        &"a".repeat(253),
        &format!(
            "{}.{}.{}.{}",
            "a".repeat(63),
            "b".repeat(63),
            "c".repeat(63),
            "d".repeat(61)
        ),
    ] {
        assert!(
            validate(&ServerQuery {
                exact_name: name.into(),
                ..Default::default()
            })
            .is_ok()
        );
    }
    for selector in ["app=web\n", "\0", &"a".repeat(4097)] {
        assert!(
            validate(&ServerQuery {
                label_selector: selector.into(),
                ..Default::default()
            })
            .is_err()
        );
    }
    let request = ListResourcesRequest {
        kind: Kind::Pods,
        contexts: vec![],
        namespace: None,
        query: Some(ServerQuery {
            exact_name: "injected,name".into(),
            ..Default::default()
        }),
        cursors: HashMap::new(),
    };
    assert!(tauri::async_runtime::block_on(list(ClientCache::default(), request)).is_err());
    let foreign = ListResourcesRequest {
        kind: Kind::Pods,
        contexts: vec![],
        namespace: None,
        query: None,
        cursors: HashMap::from([("foreign".into(), "page-1".into())]),
    };
    assert!(tauri::async_runtime::block_on(list(ClientCache::default(), foreign)).is_err());
}
