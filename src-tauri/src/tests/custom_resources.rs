use super::*;
use serde_json::json;

fn target() -> CustomTarget {
    CustomTarget {
        group: "example.com".into(),
        plural: "widgets".into(),
    }
}

fn crd(scope: &str, versions: Value) -> Value {
    json!({
        "metadata": {"name": "widgets.example.com"},
        "spec": {
            "group": "example.com",
            "scope": scope,
            "names": {"kind": "Widget", "plural": "widgets"},
            "versions": versions,
        },
        "status": {"conditions": [{"type": "Established", "status": "True"}]},
    })
}

fn api(scope: CustomScope) -> ResolvedApi {
    ResolvedApi {
        group: "example.com".into(),
        version: "v1".into(),
        plural: "widgets".into(),
        kind: "Widget".into(),
        scope,
        served_versions: vec!["v1".into()],
    }
}

#[test]
fn targets_need_a_non_core_group_and_a_plural_that_compose_a_valid_crd_name() {
    let ok = |group: &str, plural: &str| {
        validate_target(&CustomTarget {
            group: group.into(),
            plural: plural.into(),
        })
        .is_ok()
    };
    assert!(ok("example.com", "widgets"));
    assert!(ok("a.b.c.example.io", "x-y-1"));
    assert!(ok(&format!("{}.com", "a".repeat(60)), "w"));
    for group in [
        "",
        "Example.com",
        "-example.com",
        "example..com",
        "example.com.",
        "ex ample.com",
        "example.com\n",
        "../etc",
        "a/b",
        &"a".repeat(64),
        &format!(
            "{}.{}.{}.{}.com",
            "a".repeat(63),
            "b".repeat(63),
            "c".repeat(63),
            "d".repeat(63)
        ),
    ] {
        assert!(!ok(group, "widgets"), "group {group:?}");
    }
    for plural in [
        "",
        "Widgets",
        "wid.gets",
        "wid/gets",
        "-w",
        "w-",
        "w\0",
        "w s",
        &"w".repeat(64),
    ] {
        assert!(!ok("example.com", plural), "plural {plural:?}");
    }
    // Plural, dot and group together stay within the 253 characters of an object name.
    let group = format!(
        "{}.{}.{}.{}",
        "a".repeat(63),
        "b".repeat(63),
        "c".repeat(63),
        "d".repeat(55)
    );
    assert_eq!(group.len(), 247);
    assert!(ok(&group, "wid"));
    assert!(!ok(&group, "widget"));
    assert_eq!(crd_name(&target()), "widgets.example.com");
}

#[test]
fn version_names_are_dns_labels() {
    for version in ["v1", "v1beta1", "v2alpha3", "1", "v1-x"] {
        assert!(valid_version(version), "{version}");
    }
    for version in ["", "V1", "v1.", "v1/x", "-v1", "v1\n", &"v".repeat(64)] {
        assert!(!valid_version(version), "{version:?}");
    }
}

#[test]
fn resolve_picks_the_served_storage_version_then_the_first_served() {
    let versions = json!([
        {"name": "v1alpha1", "served": true, "storage": false},
        {"name": "v1beta1", "served": true, "storage": true},
        {"name": "v1", "served": true, "storage": false},
    ]);
    let resolved = resolve_crd(&crd("Namespaced", versions), &target(), None).unwrap();
    assert_eq!(resolved.version, "v1beta1");
    assert_eq!(resolved.kind, "Widget");
    assert_eq!(resolved.scope, CustomScope::Namespaced);
    assert_eq!(resolved.served_versions, ["v1alpha1", "v1beta1", "v1"]);

    // The storage version is not served: the first served one wins.
    let versions = json!([
        {"name": "v1", "served": false, "storage": true},
        {"name": "v2", "served": true, "storage": false},
        {"name": "v3", "served": true, "storage": false},
    ]);
    let resolved = resolve_crd(&crd("Cluster", versions), &target(), None).unwrap();
    assert_eq!(resolved.version, "v2");
    assert_eq!(resolved.scope, CustomScope::Cluster);
    assert_eq!(resolved.served_versions, ["v2", "v3"]);
}

#[test]
fn resolve_honors_a_requested_version_only_when_it_is_served() {
    let versions = json!([
        {"name": "v1", "served": true, "storage": true},
        {"name": "v1beta1", "served": true, "storage": false},
        {"name": "v0", "served": false, "storage": false},
    ]);
    let crd = crd("Namespaced", versions);
    assert_eq!(
        resolve_crd(&crd, &target(), Some("v1beta1"))
            .unwrap()
            .version,
        "v1beta1"
    );
    for requested in ["v0", "v2", "", "V1"] {
        assert_eq!(
            resolve_crd(&crd, &target(), Some(requested)).unwrap_err(),
            "A versão do recurso não é mais servida por este CRD.",
            "{requested:?}"
        );
    }
}

#[test]
fn resolve_rejects_crds_without_a_usable_served_version() {
    for versions in [
        json!([]),
        json!(null),
        json!("v1"),
        json!({"name": "v1"}),
        json!([{"name": "v1", "served": false, "storage": true}]),
        json!([{"name": "v1", "served": "true", "storage": true}]),
        json!([{"name": "v1", "storage": true}]),
        json!([{"name": "V1", "served": true}, {"name": 7, "served": true}, "v1", null]),
        json!([{"name": "v1\n", "served": true}]),
    ] {
        assert_eq!(
            resolve_crd(&crd("Namespaced", versions.clone()), &target(), None).unwrap_err(),
            "O CRD não serve nenhuma versão.",
            "{versions}"
        );
    }
}

#[test]
fn resolve_names_at_most_eight_served_versions() {
    let versions: Vec<Value> = (1..=12)
        .map(|n| json!({"name": format!("v{n}"), "served": true, "storage": n == 12}))
        .collect();
    let resolved = resolve_crd(&crd("Namespaced", json!(versions)), &target(), None).unwrap();
    assert_eq!(resolved.version, "v12");
    assert_eq!(resolved.served_versions.len(), VERSIONS_SHOWN);
    assert_eq!(resolved.served_versions[7], "v8");
}

#[test]
fn resolve_refuses_a_crd_that_is_not_the_target() {
    let versions = json!([{"name": "v1", "served": true, "storage": true}]);
    let mismatch = "O CRD não corresponde ao destino (grupo ou plural divergentes).";
    let mut other_group = crd("Namespaced", versions.clone());
    other_group["spec"]["group"] = json!("other.com");
    let mut other_plural = crd("Namespaced", versions.clone());
    other_plural["spec"]["names"]["plural"] = json!("gadgets");
    let mut other_name = crd("Namespaced", versions.clone());
    other_name["metadata"]["name"] = json!("gadgets.example.com");
    let mut no_name = crd("Namespaced", versions.clone());
    no_name["metadata"] = json!({});
    for crd in [
        other_group,
        other_plural,
        other_name,
        no_name,
        json!(null),
        json!([]),
    ] {
        assert_eq!(resolve_crd(&crd, &target(), None).unwrap_err(), mismatch);
    }
}

#[test]
fn resolve_refuses_removing_unestablished_and_malformed_crds() {
    let versions = json!([{"name": "v1", "served": true, "storage": true}]);
    let mut removing = crd("Namespaced", versions.clone());
    removing["metadata"]["deletionTimestamp"] = json!("2026-10-26T12:00:00Z");
    assert_eq!(
        resolve_crd(&removing, &target(), None).unwrap_err(),
        "O CRD está sendo removido; as instâncias não podem ser listadas."
    );
    let mut null_deletion = crd("Namespaced", versions.clone());
    null_deletion["metadata"]["deletionTimestamp"] = json!(null);
    assert!(resolve_crd(&null_deletion, &target(), None).is_ok());

    let mut unestablished = crd("Namespaced", versions.clone());
    unestablished["status"]["conditions"][0]["status"] = json!("False");
    assert_eq!(
        resolve_crd(&unestablished, &target(), None).unwrap_err(),
        "O CRD ainda não foi estabelecido pelo cluster."
    );
    // Unknown, absent or malformed conditions do not block: discovery decides.
    for conditions in [
        json!([{"type": "Established", "status": "Unknown"}]),
        json!([]),
        json!(null),
        json!("x"),
        json!([1, {"status": "False"}]),
    ] {
        let mut crd = crd("Namespaced", versions.clone());
        crd["status"]["conditions"] = conditions;
        assert!(resolve_crd(&crd, &target(), None).is_ok());
    }

    for scope in [
        json!("namespaced"),
        json!("Both"),
        json!(""),
        json!(1),
        json!(null),
    ] {
        let mut crd = crd("Namespaced", versions.clone());
        crd["spec"]["scope"] = scope;
        assert_eq!(
            resolve_crd(&crd, &target(), None).unwrap_err(),
            "Escopo do CRD ausente ou inválido."
        );
    }
    let mut no_scope = crd("Namespaced", versions.clone());
    no_scope["spec"].as_object_mut().unwrap().remove("scope");
    assert!(resolve_crd(&no_scope, &target(), None).is_err());

    for kind in [
        json!(""),
        json!("Wid get"),
        json!("Widget\n"),
        json!(3),
        json!(null),
        json!("W".repeat(64)),
    ] {
        let mut crd = crd("Namespaced", versions.clone());
        crd["spec"]["names"]["kind"] = kind;
        assert_eq!(
            resolve_crd(&crd, &target(), None).unwrap_err(),
            "Kind do CRD ausente ou inválido."
        );
    }
}

#[test]
fn rows_carry_name_state_and_metadata_counts_but_never_spec_or_status_values() {
    let item = json!({
        "metadata": {
            "name": "w1", "namespace": "team-a", "uid": "u1", "generation": 4,
            "creationTimestamp": "2026-10-26T11:00:00Z",
            "labels": {"app": "web", "tier": "api"},
            "ownerReferences": [{"uid": "o1"}],
            "finalizers": ["a", "b", "c"],
        },
        "spec": {"password": "private-spec", "replicas": 3},
        "status": {
            "conditions": [{"type": "Ready", "status": "True", "message": "private-message"}],
            "phase": "private-phase",
        },
    });
    let row = custom_row(&item, 1_792_000_000, &api(CustomScope::Namespaced));
    assert_eq!(row.name.as_deref(), Some("w1"));
    assert_eq!(row.namespace.as_deref(), Some("team-a"));
    assert_eq!(row.status.as_deref(), Some("Pronto"));
    assert_eq!(
        row.detail.as_deref(),
        Some("Kind: Widget; versão: v1; geração: 4; labels: 2; proprietários: 1; finalizers: 3")
    );
    let wire = serde_json::to_string(&row).unwrap();
    for private in [
        "private-spec",
        "private-message",
        "private-phase",
        "password",
    ] {
        assert!(!wire.contains(private), "{private}");
    }
}

#[test]
fn state_reads_ready_then_a_short_phase_and_otherwise_nothing() {
    let state_of = |status: Value| state(&json!({"status": status}));
    assert_eq!(
        state_of(json!({"conditions": [{"type": "Ready", "status": "False"}]})).as_deref(),
        Some("Não pronto")
    );
    assert_eq!(
        state_of(json!({"conditions": [{"type": "Ready", "status": "Unknown"}]})).as_deref(),
        Some("Desconhecido")
    );
    // Ready with an unusable status falls back to the phase.
    assert_eq!(
        state_of(json!({"conditions": [{"type": "Ready", "status": true}], "phase": "Active"}))
            .as_deref(),
        Some("Active")
    );
    assert_eq!(
        state_of(json!({"conditions": [{"type": "Other", "status": "True"}], "phase": "Active"}))
            .as_deref(),
        Some("Active")
    );
    for status in [
        json!({}),
        json!(null),
        json!("x"),
        json!({"phase": ""}),
        json!({"phase": 3}),
        json!({"phase": "a\nb"}),
        json!({"phase": "x".repeat(64)}),
        json!({"conditions": "Ready"}),
        json!({"conditions": [1, null, {"type": "Ready"}]}),
    ] {
        assert_eq!(state_of(status.clone()), None, "{status}");
    }
    assert_eq!(state(&json!({})), None);
    assert_eq!(
        state_of(json!({"phase": "x".repeat(63)})).map(|s| s.len()),
        Some(63)
    );
}

#[test]
fn row_detail_degrades_to_dashes_and_zero_for_absent_metadata() {
    let row = custom_row(
        &json!({"metadata": {"name": "w"}}),
        0,
        &api(CustomScope::Namespaced),
    );
    assert_eq!(
        row.detail.as_deref(),
        Some("Kind: Widget; versão: v1; geração: —; labels: 0; proprietários: 0; finalizers: 0")
    );
    assert_eq!(row.status, None);
    let row = custom_row(
        &json!({"metadata": {"generation": "4", "labels": "x", "ownerReferences": 3, "finalizers": true, "deletionTimestamp": "2026-10-26T12:00:00Z"}}),
        0,
        &api(CustomScope::Namespaced),
    );
    assert_eq!(
        row.detail.as_deref(),
        Some(
            "Kind: Widget; versão: v1; geração: —; labels: —; proprietários: —; finalizers: —; em remoção"
        )
    );
    let row = custom_row(
        &json!({"metadata": {"deletionTimestamp": null}}),
        0,
        &api(CustomScope::Cluster),
    );
    assert!(!row.detail.unwrap().ends_with("em remoção"));
}

#[test]
fn references_follow_the_resolved_scope_and_need_a_uid() {
    let item = |namespace: Value, uid: Value| json!({"items": [{"metadata": {"name": "w1", "namespace": namespace, "uid": uid}}]});
    let namespaced = api(CustomScope::Namespaced);
    let rows = rows_from_list("conn", &namespaced, &item(json!("team-a"), json!("u1")), 0).unwrap();
    assert_eq!(
        rows[0].reference,
        Some(ResourceRef {
            connection_id: "conn".into(),
            group: "example.com".into(),
            version: "v1".into(),
            resource: "widgets".into(),
            namespace: Some("team-a".into()),
            name: "w1".into(),
            uid: "u1".into(),
        })
    );
    // A namespaced item without namespace, or any item without uid, cannot be opened.
    for (namespace, uid) in [
        (json!(null), json!("u1")),
        (json!(""), json!("u1")),
        (json!("team-a"), json!(null)),
        (json!("team-a"), json!("")),
    ] {
        let rows = rows_from_list("conn", &namespaced, &item(namespace, uid), 0).unwrap();
        assert_eq!(rows[0].reference, None);
    }
    assert_eq!(
        rows_from_list("", &namespaced, &item(json!("team-a"), json!("u1")), 0).unwrap()[0]
            .reference,
        None
    );
    // Cluster scope drops any namespace the item carries.
    let cluster = api(CustomScope::Cluster);
    let rows = rows_from_list("conn", &cluster, &item(json!("ignored"), json!("u1")), 0).unwrap();
    assert_eq!(rows[0].namespace, None);
    assert_eq!(rows[0].reference.as_ref().unwrap().namespace, None);
}

#[test]
fn a_list_without_items_is_an_error_and_an_empty_list_is_not() {
    let namespaced = api(CustomScope::Namespaced);
    for list in [
        json!({}),
        json!({"items": null}),
        json!({"items": {}}),
        json!([]),
    ] {
        assert_eq!(
            rows_from_list("conn", &namespaced, &list, 0).unwrap_err(),
            "Resposta inesperada do cluster: lista de itens ausente."
        );
    }
    assert!(
        rows_from_list("conn", &namespaced, &json!({"items": []}), 0)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn wire_shape_flattens_the_context_result_next_to_the_resolved_api() {
    let result = CustomContextResult {
        result: context_result(
            "conn".into(),
            Ok(ListOutcome {
                rows: vec![],
                partial: false,
                continuation: None,
            }),
        ),
        api: Some(api(CustomScope::Cluster)),
    };
    let wire = serde_json::to_value(&result).unwrap();
    assert_eq!(wire["context"], "conn");
    assert_eq!(wire["ok"], true);
    assert_eq!(wire["api"]["scope"], "Cluster");
    assert_eq!(wire["api"]["servedVersions"], json!(["v1"]));
    assert_eq!(wire["api"]["plural"], "widgets");
    assert!(wire["rows"].as_array().unwrap().is_empty());
}

#[test]
fn request_schema_rejects_unknown_fields_and_version_selection() {
    let ok = json!({"target": {"group": "example.com", "plural": "widgets"}, "contexts": ["c"], "namespace": null});
    assert!(serde_json::from_value::<ListCustomRequest>(ok.clone()).is_ok());
    for (pointer, extra) in [("", "version"), ("/target", "version"), ("/target", "kind")] {
        let mut request = ok.clone();
        request
            .pointer_mut(if pointer.is_empty() { "" } else { pointer })
            .unwrap()[extra] = json!("v1");
        assert!(
            serde_json::from_value::<ListCustomRequest>(request).is_err(),
            "{pointer}/{extra}"
        );
    }
}

#[test]
fn cursor_stores_are_bounded_and_bound_to_their_scope() {
    let mut store = CustomCursors::default();
    let scope = ListScope {
        revision: "conn/1".into(),
        target: target(),
        version: "v1".into(),
        namespace: Some("team".into()),
        query: ServerQuery::default(),
    };
    let first = store.insert(Cursor {
        scope: scope.clone(),
        token: "t0".into(),
        pages: 1,
    });
    assert_eq!(store.get(&first, &scope).unwrap().token, "t0");
    let mut other_version = scope.clone();
    other_version.version = "v2".into();
    let mut other_target = scope.clone();
    other_target.target.plural = "gadgets".into();
    let mut other_namespace = scope.clone();
    other_namespace.namespace = None;
    for other in [other_version, other_target, other_namespace] {
        assert_eq!(
            store.get(&first, &other).err().unwrap().message,
            INVALID_CURSOR
        );
    }
    for i in 0..crate::resource_query::MAX_CURSORS {
        store.insert(Cursor {
            scope: scope.clone(),
            token: format!("t{i}"),
            pages: 1,
        });
    }
    assert!(store.get(&first, &scope).is_err());
}

#[test]
fn custom_list_wire_contract_matches_the_frontend_fixture() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/custom-resource-list.json"
    ))
    .unwrap();
    let request: ListCustomRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let now = resources::parse_epoch_seconds("2026-10-26T12:00:00Z").unwrap();
    let mut resolved = api(CustomScope::Namespaced);
    resolved.served_versions = vec!["v1".into(), "v1beta1".into()];
    let rows = rows_from_list(
        &request.contexts[0],
        &resolved,
        &json!({"items": [{"metadata": {
            "name": "w1", "namespace": "team-a", "uid": "w1-uid", "generation": 2,
            "creationTimestamp": "2026-10-26T11:00:00Z", "labels": {"app": "web"}
        }, "status": {"conditions": [{"type": "Ready", "status": "True"}]}}]}),
        now,
    )
    .unwrap();
    let results = vec![
        CustomContextResult {
            result: context_result(
                request.contexts[0].clone(),
                Ok(ListOutcome {
                    rows,
                    partial: true,
                    continuation: Some("page-1".into()),
                }),
            ),
            api: Some(resolved),
        },
        CustomContextResult {
            result: context_result(
                request.contexts[1].clone(),
                Err(Failure::denied(
                    "Sem permissão para ler o CRD widgets.example.com em connection-b",
                )),
            ),
            api: None,
        },
    ];
    assert_eq!(serde_json::to_value(&results).unwrap(), fixture["response"]);
}
