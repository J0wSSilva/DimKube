use super::*;

const NOW: i64 = 1_792_584_000; // 2026-10-21T12:00:00Z

#[test]
fn endpointslice_wire_contract_and_slice_local_conditions() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/endpointslice-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Endpointslices);
    assert_eq!(Kind::parse("endpointslices"), Ok(request.kind));
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(request.kind, &request.contexts[0], &serde_json::json!({"items":[{
        "metadata":{"name":"db","namespace":"team-a","uid":"ds-uid","labels":{"kubernetes.io/service-name":"web"}},
        "addressType":"IPv6", "ports":[{"port":8080,"protocol":"TCP"}],
        "endpoints":[{"addresses":["2001:db8::1","2001:db8::2"],"conditions":{"ready":true,"serving":false,"terminating":true}},
            {"addresses":["2001:db8::3"]}]
    }]}), NOW).unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar endpointslices.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn endpointslices_preserve_empty_unknown_and_reported_address_types_without_health_inference() {
    for address_type in ["IPv4", "IPv6", "FQDN", "Future"] {
        let row = endpointslice_row(
            &serde_json::json!({"addressType":address_type,"endpoints":[],"ports":[]}),
            NOW,
        );
        assert_eq!(row.status.as_deref(), Some(address_type));
        assert_eq!(
            row.detail.as_deref(),
            Some(
                "Endpoints: 0; ready: 0 true, 0 false, 0 não informados; serving: 0 true, 0 false, 0 não informados; terminating: 0 true, 0 false, 0 não informados"
            )
        );
        assert!(row.ready.is_none() && row.restarts.is_none());
    }
    for item in [
        serde_json::json!({}),
        serde_json::json!({"addressType":2,"endpoints":{},"metadata":{"labels":{"kubernetes.io/service-name":false}}}),
        serde_json::json!({"addressType":"","endpoints":null}),
    ] {
        let row = endpointslice_row(&item, NOW);
        assert!(row.status.is_none() && row.detail.is_none());
    }
    let row = endpointslice_row(
        &serde_json::json!({"endpoints":[{"conditions":{"ready":false,"serving":true,"terminating":false}}, {"conditions":{"ready":"true","serving":null,"terminating":0}}, {}]}),
        NOW,
    );
    assert_eq!(
        row.detail.as_deref(),
        Some(
            "Endpoints: 3; ready: 0 true, 1 false, 2 não informados; serving: 1 true, 0 false, 2 não informados; terminating: 0 true, 1 false, 2 não informados"
        )
    );
    let rows = rows_from_list(
        Kind::Endpointslices,
        "connection-a",
        &serde_json::json!({"items":[{"metadata":{"name":"slice","namespace":"team"}}]}),
        NOW,
    )
    .unwrap();
    assert!(rows[0].reference.is_none());
}

fn json(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

fn rows(kind: Kind, items: &str) -> Vec<ResourceRow> {
    rows_from_list(
        kind,
        "connection-a",
        &json(&format!(r#"{{"items": {items}}}"#)),
        NOW,
    )
    .unwrap()
}

#[test]
fn only_supported_kinds_are_accepted() {
    assert_eq!(Kind::parse("pods"), Ok(Kind::Pods));
    assert_eq!(Kind::parse("deployments"), Ok(Kind::Deployments));
    assert_eq!(Kind::parse("services"), Ok(Kind::Services));
    assert_eq!(Kind::parse("namespaces"), Ok(Kind::Namespaces));
    assert_eq!(Kind::parse("roles"), Ok(Kind::Roles));
    assert_eq!(Kind::parse("clusterroles"), Ok(Kind::Clusterroles));
    assert_eq!(Kind::parse("rolebindings"), Ok(Kind::Rolebindings));
    assert_eq!(
        Kind::parse("clusterrolebindings"),
        Ok(Kind::Clusterrolebindings)
    );
    assert_eq!(Kind::parse("events"), Ok(Kind::Events));
    assert_eq!(
        Kind::parse("customresourcedefinitions"),
        Ok(Kind::Customresourcedefinitions)
    );
    for bad in [
        "",
        "Pods",
        "widgets",
        "pods ",
        "../pods",
        "ClusterRoleBindings",
        "clusterrolebinding",
        "rolebinding",
        "event",
        "Events",
        "customresourcedefinition",
        "CustomResourceDefinitions",
        "crds",
        "crd",
    ] {
        assert_eq!(Kind::parse(bad).unwrap_err(), INVALID_KIND, "{bad:?}");
    }
}

#[test]
fn gvk_matches_each_kind() {
    let gvk = Kind::Deployments.gvk();
    assert_eq!(
        (gvk.group.as_str(), gvk.version.as_str(), gvk.kind.as_str()),
        ("apps", "v1", "Deployment")
    );
    assert_eq!(Kind::Pods.gvk().group, "");
    assert_eq!(Kind::Namespaces.gvk().kind, "Namespace");
    assert_eq!(Kind::Services.gvk().kind, "Service");
}

#[test]
fn pods_map_phase_reason_ready_restarts_and_age() {
    let mapped = rows(
        Kind::Pods,
        r#"[
              {"metadata": {"uid": "pod-original", "name": "web-1", "namespace": "shop", "creationTimestamp": "2026-10-21T11:20:00Z"},
               "status": {"phase": "Running", "containerStatuses": [
                 {"ready": true, "restartCount": 2, "state": {"waiting": {"reason": "CrashLoopBackOff"}},
                  "lastState": {"terminated": {"reason": "Error"}}},
                 {"ready": false, "restartCount": 1, "state": {"running": {}}}]}},
              {"metadata": {"name": "bare"}, "status": {"phase": "Pending"}}
            ]"#,
    );
    assert_eq!(
        mapped[0],
        ResourceRow {
            reference: Some(ResourceRef {
                connection_id: "connection-a".into(),
                group: "".into(),
                version: "v1".into(),
                resource: "pods".into(),
                namespace: Some("shop".into()),
                name: "web-1".into(),
                uid: "pod-original".into()
            }),
            uid: Some("pod-original".into()),
            name: Some("web-1".into()),
            namespace: Some("shop".into()),
            status: Some("Running".into()),
            detail: Some("CrashLoopBackOff (Error)".into()),
            ready: Some("1/2".into()),
            restarts: Some(3),
            age_seconds: Some(2400),
            labels: Default::default(),
            managed_by: Default::default(),
        }
    );
    assert_eq!(
        mapped[1],
        ResourceRow {
            reference: None,
            uid: None,
            name: Some("bare".into()),
            namespace: None,
            status: Some("Pending".into()),
            detail: None,
            ready: None,
            restarts: None,
            age_seconds: None,
            labels: Default::default(),
            managed_by: Default::default(),
        }
    );
}

#[test]
fn deployment_statuses() {
    let mapped = rows(
        Kind::Deployments,
        r#"[
              {"metadata": {"name": "ok", "namespace": "a"}, "spec": {"replicas": 3},
               "status": {"availableReplicas": 3, "updatedReplicas": 3}},
              {"metadata": {"name": "rolling", "namespace": "a"}, "spec": {"replicas": 3},
               "status": {"availableReplicas": 2, "updatedReplicas": 1}},
              {"metadata": {"name": "broken", "namespace": "a"}, "spec": {"replicas": 3},
               "status": {"availableReplicas": 1, "updatedReplicas": 3}},
              {"metadata": {"name": "nothing-up", "namespace": "a"}, "spec": {"replicas": 2}, "status": {}}
            ]"#,
    );
    let summary: Vec<_> = mapped
        .iter()
        .map(|r| (r.status.as_deref().unwrap(), r.detail.as_deref().unwrap()))
        .collect();
    assert_eq!(
        summary,
        [
            ("Disponível", "3/3 réplicas"),
            ("Progredindo", "2/3 réplicas"),
            ("Degradado", "1/3 réplicas"),
            ("Progredindo", "0/2 réplicas"),
        ]
    );
}

#[test]
fn deployment_without_spec_replicas_counts_as_one() {
    let mapped = rows(
        Kind::Deployments,
        r#"[{"metadata": {"name": "d"}, "status": {"availableReplicas": 1, "updatedReplicas": 1}},
                {"metadata": {"name": "e"}}]"#,
    );
    assert_eq!(mapped[0].status.as_deref(), Some("Disponível"));
    assert_eq!(mapped[0].detail.as_deref(), Some("1/1 réplicas"));
    assert_eq!(mapped[1].status.as_deref(), Some("Progredindo"));
    assert_eq!(mapped[1].detail.as_deref(), Some("0/1 réplicas"));
}

#[test]
fn services_map_type_and_ports() {
    let mapped = rows(
        Kind::Services,
        r#"[
              {"metadata": {"name": "web", "namespace": "a"},
               "spec": {"type": "LoadBalancer", "ports": [
                 {"port": 80, "protocol": "TCP"}, {"port": 53, "protocol": "udp"}, {"port": 8080}, {"name": "no-port"}]}},
              {"metadata": {"name": "headless", "namespace": "a"}, "spec": {"clusterIP": "None"}},
              {"metadata": {"name": "empty-ports"}, "spec": {"ports": []}}
            ]"#,
    );
    assert_eq!(mapped[0].status.as_deref(), Some("LoadBalancer"));
    assert_eq!(
        mapped[0].detail.as_deref(),
        Some("80/TCP, 53/UDP, 8080/TCP")
    );
    assert_eq!(mapped[1].status.as_deref(), Some("ClusterIP"));
    assert_eq!(mapped[1].detail, None);
    assert_eq!(mapped[2].detail, None);
}

#[test]
fn namespaces_map_phase_with_empty_detail() {
    let mapped = rows(
        Kind::Namespaces,
        r#"[{"metadata": {"name": "default", "creationTimestamp": "2026-10-20T12:00:00Z"}, "status": {"phase": "Active"}},
                {"metadata": {"name": "bare"}}]"#,
    );
    assert_eq!(mapped[0].status.as_deref(), Some("Active"));
    assert_eq!(mapped[0].detail, None);
    assert_eq!(mapped[0].age_seconds, Some(86_400));
    assert_eq!(mapped[1].status, None);
}

#[test]
fn a_list_without_items_is_a_fixed_error_for_every_kind() {
    for kind in [
        Kind::Pods,
        Kind::Deployments,
        Kind::Statefulsets,
        Kind::Replicasets,
        Kind::Daemonsets,
        Kind::Services,
        Kind::Namespaces,
    ] {
        assert_eq!(
            rows_from_list(kind, "connection-a", &json(r#"{"kind": "List"}"#), NOW).unwrap_err(),
            MISSING_ITEMS
        );
        assert!(rows_from_list(kind, "connection-a", &json(r#"{"items": "x"}"#), NOW).is_err());
    }
}

#[test]
fn epoch_parsing_matches_known_dates() {
    assert_eq!(parse_epoch_seconds("1970-01-01T00:00:00Z"), Some(0));
    assert_eq!(
        parse_epoch_seconds("2000-01-01T00:00:00Z"),
        Some(946_684_800)
    );
    assert_eq!(
        parse_epoch_seconds("2024-02-29T00:00:00Z"),
        Some(1_709_164_800)
    );
    assert_eq!(parse_epoch_seconds("2026-10-21T12:00:00Z"), Some(NOW));
    assert_eq!(parse_epoch_seconds("1969-12-31T23:59:59Z"), Some(-1));
}

#[test]
fn malformed_timestamps_are_rejected_without_panic() {
    for bad in [
        "",
        "x",
        "2026-10-21",
        "2026-10-21T12:00:00",
        "2026-10-21 12:00:00Z",
        "2026-13-21T12:00:00Z",
        "2026-10-32T12:00:00Z",
        "2026-10-21T24:00:00Z",
        "+026-10-21T12:00:00Z",
        "2026-10-21T12:00:00+0",
        "２０２６-10-21T12:00:00Z",
    ] {
        assert_eq!(parse_epoch_seconds(bad), None, "{bad:?}");
    }
}

#[test]
fn age_is_never_negative() {
    assert_eq!(age_seconds("2026-10-21T11:59:30Z", NOW), Some(30));
    assert_eq!(age_seconds("2026-10-21T12:00:05Z", NOW), Some(0));
    assert_eq!(age_seconds("nope", NOW), None);
}

#[test]
fn one_failing_context_does_not_erase_the_others() {
    let ok = Ok(ListOutcome {
        rows: vec![ResourceRow {
            reference: None,
            uid: None,
            name: Some("a".into()),
            namespace: None,
            status: None,
            detail: None,
            ready: None,
            restarts: None,
            age_seconds: None,
            labels: Default::default(),
            managed_by: Default::default(),
        }],
        partial: false,
        continuation: None,
    });
    let results = [
        context_result("prod".into(), ok),
        context_result(
            "staging".into(),
            Err(Failure::message(
                "Falha de conexão com o cluster (rede ou TLS).",
            )),
        ),
        context_result(
            "dev".into(),
            Ok(ListOutcome {
                rows: Vec::new(),
                partial: false,
                continuation: None,
            }),
        ),
    ];
    assert_eq!(results.len(), 3);
    assert!(results[0].ok && results[0].rows.len() == 1 && results[0].error.is_none());
    assert!(!results[1].ok && results[1].rows.is_empty());
    assert_eq!(
        results[1].error.as_deref(),
        Some("Falha de conexão com o cluster (rede ou TLS).")
    );
    assert!(results[2].ok && results[2].rows.is_empty());
    let names: Vec<_> = results.iter().map(|r| r.context.as_str()).collect();
    assert_eq!(names, ["prod", "staging", "dev"]);
}

#[test]
fn a_denied_context_is_not_a_connection_failure_and_leaves_the_others_alone() {
    let results = [
        context_result(
            "prod".into(),
            Err(Failure::denied("Sem permissão para listar pods em prod")),
        ),
        context_result(
            "dev".into(),
            Ok(ListOutcome {
                rows: Vec::new(),
                partial: false,
                continuation: None,
            }),
        ),
        context_result(
            "down".into(),
            Err(Failure::message("Tempo limite de 10 s excedido.")),
        ),
    ];
    assert!(!results[0].ok && results[0].denied);
    assert_eq!(
        results[0].error.as_deref(),
        Some("Sem permissão para listar pods em prod")
    );
    assert!(results[1].ok && !results[1].denied);
    assert!(!results[2].ok && !results[2].denied);
}

#[test]
fn a_partial_list_is_flagged_but_still_ok() {
    let result = context_result(
        "prod".into(),
        Ok(ListOutcome {
            rows: Vec::new(),
            partial: true,
            continuation: None,
        }),
    );
    assert!(result.ok && result.partial && result.error.is_none());
    let value = serde_json::to_value(&result).unwrap();
    assert_eq!(value["partial"], true);
    assert_eq!(value["denied"], false);
}

#[test]
fn kind_plural_round_trips_through_parse() {
    for kind in [
        Kind::Pods,
        Kind::Deployments,
        Kind::Statefulsets,
        Kind::Replicasets,
        Kind::Daemonsets,
        Kind::Services,
        Kind::Namespaces,
    ] {
        assert_eq!(Kind::parse(kind.plural()), Ok(kind));
    }
}

#[test]
fn resource_list_wire_contract_matches_the_frontend_fixture() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/resource-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(request.kind, &request.contexts[0], &json(r#"{"items":[{"metadata":{"name":"api","namespace":"team-a","uid":"synthetic-uid"},"status":{"availableReplicas":1,"updatedReplicas":1}}]}"#), NOW).unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar deployments.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn references_have_pinned_gvr_and_cluster_or_namespace_scope() {
    for kind in [
        Kind::Pods,
        Kind::Deployments,
        Kind::Statefulsets,
        Kind::Replicasets,
        Kind::Daemonsets,
        Kind::Services,
        Kind::Namespaces,
    ] {
        let listed = rows(
            kind,
            r#"[{"metadata":{"name":"api","namespace":"team","uid":"uid"}}]"#,
        );
        let target = listed[0].reference.as_ref().unwrap();
        assert_eq!(target.connection_id, "connection-a");
        assert_eq!(
            target.group,
            if matches!(
                kind,
                Kind::Deployments | Kind::Statefulsets | Kind::Replicasets | Kind::Daemonsets
            ) {
                "apps"
            } else {
                ""
            }
        );
        assert_eq!(target.version, "v1");
        assert_eq!(target.resource, kind.plural());
        assert_eq!(
            target.namespace.as_deref(),
            if kind == Kind::Namespaces {
                None
            } else {
                Some("team")
            }
        );
        assert_eq!(listed[0].namespace, target.namespace);
        assert_eq!((&*target.name, &*target.uid), ("api", "uid"));
    }
}

#[test]
fn incomplete_metadata_is_displayable_but_has_no_resource_target() {
    for metadata in [
        r#"{}"#,
        r#"{"name":"api","namespace":"team"}"#,
        r#"{"name":"api","uid":"uid"}"#,
        r#"{"name":"","namespace":"team","uid":"uid"}"#,
    ] {
        let mapped = rows(Kind::Pods, &format!(r#"[{{"metadata":{metadata}}}]"#));
        assert_eq!(mapped.len(), 1);
        assert!(mapped[0].reference.is_none());
    }
    let namespace = rows(
        Kind::Namespaces,
        r#"[{"metadata":{"name":"team","uid":"uid"}}]"#,
    );
    assert!(namespace[0].reference.is_some());
}

#[test]
fn list_request_rejects_unknown_kinds_and_fields() {
    for invalid in [
        r#"{"kind":"widgets","contexts":[],"namespace":null}"#,
        r#"{"kind":"pods","contexts":[],"namespace":null,"server":"https://untrusted.invalid"}"#,
    ] {
        assert!(serde_json::from_str::<ListResourcesRequest>(invalid).is_err());
    }
}

#[test]
fn context_result_serializes_with_the_documented_shape() {
    let value =
        serde_json::to_value(context_result("c".into(), Err(Failure::message("x")))).unwrap();
    assert_eq!(value["context"], "c");
    assert_eq!(value["ok"], false);
    assert_eq!(value["rows"], json("[]"));
    assert_eq!(value["error"], "x");
    let rows =
        serde_json::to_value(rows(Kind::Namespaces, r#"[{"metadata": {"name": "n"}}]"#)).unwrap();
    assert!(rows[0].as_object().unwrap().contains_key("ageSeconds"));
}

#[test]
fn statefulsets_report_readiness_without_claiming_rollout_completion() {
    for (spec, status, expected) in [
        (r#"{}"#, r#"{}"#, "0/1"),
        (r#"{"replicas":0}"#, r#"{}"#, "0/0"),
        (r#"{"replicas":3}"#, r#"{"readyReplicas":2}"#, "2/3"),
        (
            r#"{"replicas":3,"updateStrategy":{"type":"OnDelete"}}"#,
            r#"{"readyReplicas":3,"updatedReplicas":0,"currentRevision":"old","updateRevision":"new"}"#,
            "3/3",
        ),
        (
            r#"{"replicas":3,"updateStrategy":{"rollingUpdate":{"partition":2}}}"#,
            r#"{"readyReplicas":3,"updatedReplicas":1}"#,
            "3/3",
        ),
        (r#"{"replicas":1}"#, r#"{"readyReplicas":2}"#, "2/1"),
    ] {
        let mapped = rows(
            Kind::Statefulsets,
            &format!(r#"[{{"spec":{spec},"status":{status}}}]"#),
        );
        assert_eq!(mapped[0].ready.as_deref(), Some(expected));
        assert!(mapped[0].status.is_none() && mapped[0].detail.is_none());
    }
    let absent = rows(Kind::Statefulsets, "[{}]");
    assert_eq!(absent[0].ready.as_deref(), Some("0/1"));
    assert!(absent[0].reference.is_none());
}

#[test]
fn statefulset_wire_contract_matches_frontend_fixture() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/statefulset-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Statefulsets);
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(request.kind, &request.contexts[0], &json(r#"{"items":[{"metadata":{"name":"db","namespace":"team-a","uid":"sts-uid"},"spec":{"replicas":3},"status":{"readyReplicas":2}}]}"#), NOW).unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar statefulsets.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn replicaset_wire_contract_matches_frontend_fixture() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/replicaset-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Replicasets);
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(request.kind, &request.contexts[0], &json(r#"{"items":[{"metadata":{"name":"db","namespace":"team-a","uid":"rs-uid"},"spec":{"replicas":3},"status":{"readyReplicas":2}}]}"#), NOW).unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar replicasets.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn replicasets_report_ready_not_available_or_fully_labeled_replicas() {
    for (spec, status, expected) in [
        (r#"{}"#, r#"{}"#, "0/1"),
        (r#"{"replicas":0}"#, r#"{}"#, "0/0"),
        (
            r#"{"replicas":3}"#,
            r#"{"replicas":3,"readyReplicas":2,"availableReplicas":1,"fullyLabeledReplicas":3}"#,
            "2/3",
        ),
        (r#"{"replicas":1}"#, r#"{"readyReplicas":2}"#, "2/1"),
        (
            r#"{"replicas":3}"#,
            r#"{"replicas":3,"availableReplicas":3,"fullyLabeledReplicas":3}"#,
            "0/3",
        ),
    ] {
        let mapped = rows(
            Kind::Replicasets,
            &format!(r#"[{{"spec":{spec},"status":{status}}}]"#),
        );
        assert_eq!(mapped[0].ready.as_deref(), Some(expected));
        assert!(mapped[0].status.is_none() && mapped[0].detail.is_none());
    }
    let absent = rows(Kind::Replicasets, "[{}]");
    assert_eq!(absent[0].ready.as_deref(), Some("0/1"));
    assert!(absent[0].reference.is_none());
}

#[test]
fn daemonset_wire_contract_matches_frontend_fixture() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/daemonset-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Daemonsets);
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(request.kind, &request.contexts[0], &json(r#"{"items":[{"metadata":{"name":"db","namespace":"team-a","uid":"ds-uid"},"status":{"desiredNumberScheduled":3,"numberReady":2}}]}"#), NOW).unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar daemonsets.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn daemonsets_use_native_node_readiness_and_preserve_unknown_status() {
    for (status, expected) in [
        (r#"{}"#, None),
        (r#"{"numberReady":2}"#, None),
        (r#"{"desiredNumberScheduled":3}"#, None),
        (
            r#"{"numberReady":0,"desiredNumberScheduled":0}"#,
            Some("0/0"),
        ),
        (
            r#"{"numberReady":2,"desiredNumberScheduled":3,"numberAvailable":1,"updatedNumberScheduled":0,"currentNumberScheduled":3,"numberMisscheduled":5,"readyReplicas":9}"#,
            Some("2/3"),
        ),
        (
            r#"{"numberReady":4,"desiredNumberScheduled":3}"#,
            Some("4/3"),
        ),
        (r#"{"numberReady":-1,"desiredNumberScheduled":3}"#, None),
        (r#"{"numberReady":"2","desiredNumberScheduled":3}"#, None),
    ] {
        let mapped = rows(
            Kind::Daemonsets,
            &format!(r#"[{{"spec":{{"replicas":99}},"status":{status}}}]"#),
        );
        assert_eq!(mapped[0].ready.as_deref(), expected);
        assert!(mapped[0].status.is_none() && mapped[0].detail.is_none());
    }
    assert!(rows(Kind::Daemonsets, "[{}]")[0].ready.is_none());
}

#[test]
fn job_wire_contract_matches_frontend_fixture() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/job-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Jobs);
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(request.kind, &request.contexts[0], &json(r#"{"items":[{"metadata":{"name":"db","namespace":"team-a","uid":"ds-uid"},"spec":{"completions":3},"status":{"succeeded":2,"conditions":[{"type":"Complete","status":"True"}]}}]}"#), NOW).unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar jobs.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn jobs_report_only_true_conditions_and_never_infer_terminal_state_from_counts() {
    for condition in [
        "Complete",
        "Failed",
        "Suspended",
        "FailureTarget",
        "SuccessCriteriaMet",
    ] {
        for (flag, expected) in [
            ("True", Some(condition)),
            ("False", None),
            ("Unknown", None),
            ("true", None),
        ] {
            let item = serde_json::json!({"spec":{"completions":1,"suspend":true},
                "status":{"conditions":[{"type":condition,"status":flag}],
                    "succeeded":10,"failed":10,"ready":10,"active":0}});
            let row = job_row(&item, NOW);
            assert_eq!(row.status.as_deref(), expected);
            assert_eq!(row.detail.as_deref(), Some("10/1 conclusões"));
            assert!(row.ready.is_none() && row.restarts.is_none());
        }
    }
    for conditions in [
        serde_json::json!(null),
        serde_json::json!({}),
        serde_json::json!([]),
        serde_json::json!([null, {}, {"type":"Ready","status":"True"}, {"type":"Complete","status":true}]),
    ] {
        assert!(
            job_row(
                &serde_json::json!({"status":{"conditions":conditions,"succeeded":1,"failed":20}}),
                NOW
            )
            .status
            .is_none()
        );
    }
    // Terminal conditions take precedence over prior suspension/pre-terminal conditions.
    for (terminal, earlier) in [
        ("Complete", "SuccessCriteriaMet"),
        ("Failed", "FailureTarget"),
        ("Complete", "Suspended"),
    ] {
        for reversed in [false, true] {
            let mut conditions = vec![
                serde_json::json!({"type":terminal,"status":"True"}),
                serde_json::json!({"type":earlier,"status":"True"}),
            ];
            if reversed {
                conditions.reverse();
            }
            assert_eq!(
                job_row(
                    &serde_json::json!({"status":{"conditions":conditions}}),
                    NOW
                )
                .status
                .as_deref(),
                Some(terminal)
            );
        }
    }
}

#[test]
fn jobs_preserve_zero_work_queue_and_invalid_or_missing_completion_counts() {
    for (spec, status, expected) in [
        (
            serde_json::json!({"completions":0}),
            serde_json::json!({"succeeded":0}),
            Some("0/0 conclusões"),
        ),
        (
            serde_json::json!({"completions":3,"completionMode":"Indexed"}),
            serde_json::json!({"succeeded":2}),
            Some("2/3 conclusões"),
        ),
        (
            serde_json::json!({"completions":null,"parallelism":8}),
            serde_json::json!({"succeeded":2}),
            Some("2 conclusões; meta não informada"),
        ),
        (
            serde_json::json!({}),
            serde_json::json!({"succeeded":0}),
            Some("0 conclusões; meta não informada"),
        ),
        (
            serde_json::json!({"completions":-1}),
            serde_json::json!({"succeeded":2}),
            Some("2 conclusões; meta não informada"),
        ),
        (
            serde_json::json!({"completions":"3"}),
            serde_json::json!({"succeeded":2}),
            Some("2 conclusões; meta não informada"),
        ),
        (
            serde_json::json!({"completions":3}),
            serde_json::json!({}),
            None,
        ),
        (
            serde_json::json!({}),
            serde_json::json!({"succeeded":-1}),
            None,
        ),
        (
            serde_json::json!({}),
            serde_json::json!({"succeeded":"2"}),
            None,
        ),
        (
            serde_json::json!({}),
            serde_json::json!({"succeeded":2.5}),
            None,
        ),
    ] {
        let row = job_row(&serde_json::json!({"spec":spec,"status":status}), NOW);
        assert_eq!(row.detail.as_deref(), expected);
        assert!(row.status.is_none() && row.ready.is_none());
    }
    assert!(job_row(&serde_json::json!({}), NOW).detail.is_none());
}

#[test]
fn cronjob_wire_contract_matches_frontend_fixture() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/cronjob-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Cronjobs);
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(request.kind, &request.contexts[0], &json(r#"{"items":[{"metadata":{"name":"db","namespace":"team-a","uid":"ds-uid"},"spec":{"suspend":true,"schedule":"*/5 * * * *","timeZone":"Etc/UTC","concurrencyPolicy":"Forbid"},"status":{"active":[{"name":"running-job"}],"lastScheduleTime":"2026-10-21T11:55:00Z","lastSuccessfulTime":"2026-10-21T11:56:00Z"}}]}"#), NOW).unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar cronjobs.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn cronjobs_do_not_infer_job_health_or_readiness_and_preserve_unknown_fields() {
    for (suspend, expected) in [
        (serde_json::json!(true), Some("Suspensos")),
        (serde_json::json!(false), Some("Habilitados")),
        (Value::Null, None),
        (serde_json::json!("false"), None),
        (serde_json::json!(0), None),
    ] {
        let row = cronjob_row(
            &serde_json::json!({
                "spec":{"suspend":suspend},
                "status":{"active":[{"name":"running"}], "succeeded":10,
                    "conditions":[{"type":"Complete","status":"True"}]}
            }),
            NOW,
        );
        assert_eq!(row.status.as_deref(), expected);
        assert_eq!(row.detail.as_deref(), Some("Jobs ativos: 1"));
        assert!(row.ready.is_none() && row.restarts.is_none());
    }
    for value in [
        serde_json::json!({}),
        serde_json::json!({"spec":{"schedule":1,"timeZone":false,"concurrencyPolicy":""},"status":{"active":{},"lastScheduleTime":null,"lastSuccessfulTime":2}}),
    ] {
        let row = cronjob_row(&value, NOW);
        assert!(row.status.is_none() && row.detail.is_none() && row.ready.is_none());
    }
    let row = cronjob_row(
        &serde_json::json!({"spec":{"schedule":"@daily"},"status":{"active":[]}}),
        NOW,
    );
    assert_eq!(
        row.detail.as_deref(),
        Some("Agenda: @daily; Jobs ativos: 0")
    );
    assert_eq!(Kind::parse("cronjobs"), Ok(Kind::Cronjobs));
}

#[test]
fn node_wire_contract_and_cluster_identity() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/node-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Nodes);
    assert_eq!(Kind::parse("nodes"), Ok(Kind::Nodes));
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(request.kind, &request.contexts[0], &serde_json::json!({"items":[{
        "metadata":{"name":"db","namespace":"ignored","uid":"ds-uid"},
        "spec":{"unschedulable":true},
        "status":{"conditions":[{"type":"Ready","status":"True"}],"capacity":{"cpu":"4"},"allocatable":{"cpu":"3500m"}}
    }]}), NOW).unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar nodes.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn node_ready_is_independent_of_cordon_and_pressure_conditions() {
    for (ready, expected) in [
        ("True", Some("Ready")),
        ("False", Some("NotReady")),
        ("Unknown", Some("Unknown")),
        ("invalid", None),
    ] {
        for cordon in [true, false] {
            let row = node_row(
                &serde_json::json!({"spec":{"unschedulable":cordon},"status":{"conditions":[
                {"type":"MemoryPressure","status":"True"},{"type":"Ready","status":ready}]}}),
                NOW,
            );
            assert_eq!(row.status.as_deref(), expected);
            assert!(row.detail.unwrap().contains(if cordon {
                "bloqueado (cordon)"
            } else {
                "habilitado"
            }));
            assert!(row.ready.is_none() && row.restarts.is_none());
        }
    }
    for value in [
        serde_json::json!({}),
        serde_json::json!({"spec":{"unschedulable":"true"},"status":{"conditions":{},"capacity":[],"allocatable":null}}),
        serde_json::json!({"status":{"conditions":[{}, {"type":"Ready","status":true}],"capacity":{"cpu":4,"memory":""}}}),
    ] {
        let row = node_row(&value, NOW);
        assert!(row.status.is_none() && row.detail.is_none());
    }
    let row = node_row(
        &serde_json::json!({"status":{"capacity":{"cpu":"0","memory":"8Gi","example.com/gpu":"2"},"allocatable":{"cpu":"0"}}}),
        NOW,
    );
    assert_eq!(
        row.detail.as_deref(),
        Some(
            "Capacidade cpu: 0; Capacidade example.com/gpu: 2; Capacidade memory: 8Gi; Allocatable cpu: 0"
        )
    );
}

#[test]
fn ingress_wire_contract_and_declared_routing() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/ingress-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Ingresses);
    assert_eq!(Kind::parse("ingresses"), Ok(request.kind));
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(request.kind, &request.contexts[0], &serde_json::json!({"items":[{
        "metadata":{"name":"db","namespace":"team-a","uid":"ds-uid"},
        "spec":{"ingressClassName":"nginx","rules":[{"host":"web.example.test"},{}],"defaultBackend":{"service":{"name":"web","port":{"name":"http"}}}},
        "status":{"loadBalancer":{"ingress":[{"ip":"192.0.2.1"},{"hostname":"lb.example.test"}]}}
    }]}), NOW).unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar ingresses.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn ingress_missing_empty_legacy_class_and_addresses_never_infer_health() {
    for item in [
        serde_json::json!({}),
        serde_json::json!({"spec":{"ingressClassName":""}}),
        serde_json::json!({"metadata":{"annotations":{"kubernetes.io/ingress.class":"legacy"}},"spec":{"ingressClassName":4,"rules":{}},"status":{"loadBalancer":{"ingress":{}}}}),
    ] {
        let row = ingress_row(&item, NOW);
        assert!(
            row.status.is_none()
                && row.detail.is_none()
                && row.ready.is_none()
                && row.restarts.is_none()
        );
    }
    let row = ingress_row(
        &serde_json::json!({"spec":{"rules":[]},"status":{"loadBalancer":{"ingress":[]}}}),
        NOW,
    );
    assert_eq!(
        row.detail.as_deref(),
        Some("Hosts: Nenhum; Endereços reportados: Nenhum")
    );
    let row = ingress_row(
        &serde_json::json!({"spec":{"ingressClassName":"future","rules":[{"host":""},{"host":null},{"host":5},{"host":"*.example.test"}],"defaultBackend":{"service":{"name":"web","port":{"number":8080}}}},"status":{"loadBalancer":{"ingress":[{"ip":"2001:db8::1","hostname":"lb.example.test"},{"ip":"","hostname":false},{}]}}}),
        NOW,
    );
    assert_eq!(row.status.as_deref(), Some("future"));
    assert_eq!(
        row.detail.as_deref(),
        Some(
            "Hosts: Todos os hosts, Todos os hosts, *.example.test; Backend padrão: Service web (porta 8080); Endereços reportados: 2001:db8::1, lb.example.test"
        )
    );
    for (backend, expected) in [
        (
            serde_json::json!({"service":{"name":"web"}}),
            Some("Backend padrão: Service web (porta não informada)"),
        ),
        (
            serde_json::json!({"resource":{"name":"bucket","kind":"StorageBucket","apiGroup":"storage.example.test"}}),
            Some("Backend padrão: recurso storage.example.test/StorageBucket/bucket"),
        ),
        (
            serde_json::json!({"resource":{"name":"bucket"}}),
            Some("Backend padrão: recurso core/tipo não informado/bucket"),
        ),
        (
            serde_json::json!({"resource":{"name":""},"service":{"name":""}}),
            None,
        ),
    ] {
        let row = ingress_row(&serde_json::json!({"spec":{"defaultBackend":backend}}), NOW);
        assert_eq!(row.detail.as_deref(), expected);
    }
    let rows = rows_from_list(
        Kind::Ingresses,
        "connection-a",
        &serde_json::json!({"items":[{"metadata":{"name":"web","namespace":"team"}}]}),
        NOW,
    )
    .unwrap();
    assert!(rows[0].reference.is_none());
}

#[test]
fn networkpolicy_wire_contract_and_declarations() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/networkpolicy-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Networkpolicies);
    assert_eq!(Kind::parse("networkpolicies"), Ok(request.kind));
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(
        request.kind,
        &request.contexts[0],
        &serde_json::json!({"items":[{
            "metadata":{"name":"db","namespace":"team-a","uid":"ds-uid"},
            "spec":{"podSelector":{},"policyTypes":["Ingress","Egress"],"ingress":[],"egress":[{}]}
        }]}),
        NOW,
    )
    .unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied(
                "Sem permissão para listar networkpolicies.",
            )),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn networkpolicy_defaults_empty_rules_and_selectors_never_infer_enforcement() {
    for (spec, expected) in [
        (serde_json::json!({}), Some("Ingress (padrão)")),
        (serde_json::json!({"egress":[]}), Some("Ingress (padrão)")),
        (
            serde_json::json!({"egress":[{}]}),
            Some("Ingress, Egress (padrão)"),
        ),
        (
            serde_json::json!({"policyTypes":["Egress"],"ingress":[{}]}),
            Some("Egress"),
        ),
        (
            serde_json::json!({"policyTypes":null}),
            Some("Ingress (padrão)"),
        ),
        (serde_json::json!({"policyTypes":[]}), None),
        (serde_json::json!({"policyTypes":[1]}), None),
        (serde_json::json!({"policyTypes":false,"egress":{}}), None),
        (serde_json::json!(null), None),
    ] {
        let row = networkpolicy_row(&serde_json::json!({"spec":spec}), NOW);
        assert_eq!(row.status.as_deref(), expected);
        assert!(row.ready.is_none() && row.restarts.is_none());
    }
    let missing = networkpolicy_row(&serde_json::json!({}), NOW);
    assert!(missing.status.is_none() && missing.detail.is_none());
    for selector in [
        serde_json::json!({}),
        serde_json::json!({"matchLabels":{},"matchExpressions":[]}),
    ] {
        let row = networkpolicy_row(
            &serde_json::json!({"spec":{"podSelector":selector,"ingress":[],"egress":[{}]}}),
            NOW,
        );
        assert_eq!(
            row.detail.as_deref(),
            Some("Pods: todos no namespace; Regras Ingress: 0; Regras Egress: 1")
        );
    }
    let selector = serde_json::json!({"matchLabels":{"app":"db"},"matchExpressions":[{"key":"env","operator":"NotIn","values":["dev"]}]});
    let row = networkpolicy_row(
        &serde_json::json!({"spec":{"podSelector":selector,"ingress":null,"egress":false}}),
        NOW,
    );
    assert_eq!(row.detail, Some(format!("Seletor de pods: {selector}")));
    let row = networkpolicy_row(
        &serde_json::json!({"spec":{"podSelector":{"unknown":true}}}),
        NOW,
    );
    assert_eq!(
        row.detail.as_deref(),
        Some("Seletor de pods: {\"unknown\":true}")
    );
    let rows = rows_from_list(
        Kind::Networkpolicies,
        "connection-a",
        &serde_json::json!({"items":[{"metadata":{"name":"db","namespace":"team"}}]}),
        NOW,
    )
    .unwrap();
    assert!(rows[0].reference.is_none());
}

#[test]
fn configmap_wire_contract_and_declarations() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/configmap-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Configmaps);
    assert_eq!(Kind::parse("configmaps"), Ok(request.kind));
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(
        request.kind,
        &request.contexts[0],
        &serde_json::json!({"items":[{
            "metadata":{"name":"db","namespace":"team-a","uid":"ds-uid"},
            "data":{"app":"synthetic-value"},"binaryData":{"file":"AP8="},"immutable":true
        }]}),
        NOW,
    )
    .unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar configmaps.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn configmap_optional_maps_immutability_and_malformed_fields() {
    for (object, status, detail) in [
        (
            serde_json::json!({}),
            Some("Não (padrão)"),
            "data: 0; binaryData: 0",
        ),
        (
            serde_json::json!({"data":null,"binaryData":null,"immutable":null}),
            Some("Não (padrão)"),
            "data: 0; binaryData: 0",
        ),
        (
            serde_json::json!({"data":{},"binaryData":{},"immutable":false}),
            Some("Não"),
            "data: 0; binaryData: 0",
        ),
        (
            serde_json::json!({"data":{"a":"","b":"linha\n日本語"},"binaryData":{"c":"AP8="},"immutable":true}),
            Some("Sim"),
            "data: 2; binaryData: 1",
        ),
        (
            serde_json::json!({"data":[],"binaryData":{"a":12},"immutable":"true"}),
            None,
            "data: —; binaryData: —",
        ),
        (
            serde_json::json!({"data":{"a":false},"binaryData":7}),
            Some("Não (padrão)"),
            "data: —; binaryData: —",
        ),
    ] {
        let row = configmap_row(&object, NOW);
        assert_eq!(row.status.as_deref(), status);
        assert_eq!(row.detail.as_deref(), Some(detail));
        assert!(row.ready.is_none() && row.restarts.is_none() && row.reference.is_none());
        assert!(!serde_json::to_string(&row).unwrap().contains("AP8="));
    }
    assert!(!Kind::Configmaps.cluster_scoped());
    assert_eq!(
        Kind::Configmaps.gvk(),
        GroupVersionKind::gvk("", "v1", "ConfigMap")
    );
}

#[test]
fn secret_contract_is_metadata_only_and_ignores_content() {
    assert_eq!(Kind::parse("secrets").unwrap(), Kind::Secrets);
    assert_eq!(Kind::Secrets.plural(), "secrets");
    assert_eq!(
        Kind::Secrets.gvk(),
        GroupVersionKind::gvk("", "v1", "Secret")
    );
    assert!(!Kind::Secrets.cluster_scoped());
    let rows = rows_from_list(
        Kind::Secrets,
        "local",
        &serde_json::json!({"items":[{
            "metadata":{"name":"synthetic","namespace":"team-a","uid":"uid-1"},
            "type":"Opaque","immutable":true,"data":{"key":"c3ludGhldGlj"},
            "stringData":{"key":"synthetic-value"}
        }]}),
        0,
    )
    .unwrap();
    assert_eq!(rows[0].status, None);
    assert_eq!(rows[0].detail, None);
    assert_eq!(rows[0].reference.as_ref().unwrap().resource, "secrets");
    let ipc = serde_json::to_string(&rows).unwrap();
    for sensitive in ["Opaque", "c3ludGhldGlj", "synthetic-value"] {
        assert!(!ipc.contains(sensitive));
    }
}

/// A row carries `metadata.labels` and nothing else of the object.
#[test]
fn rows_carry_only_valid_metadata_labels_in_key_order() {
    let mapped = rows(
        Kind::Pods,
        r#"[{"metadata":{"name":"web-1","namespace":"shop","uid":"u1",
              "labels":{"tier":"front","app.kubernetes.io/name":"web","bad":7,"nul":null,"":"x"},
              "annotations":{"note":"hostile-annotation"}},
            "status":{"phase":"Running"}},
           {"metadata":{"name":"bare"}}]"#,
    );
    let keys: Vec<_> = mapped[0].labels.keys().map(String::as_str).collect();
    assert_eq!(keys, ["app.kubernetes.io/name", "tier"]);
    assert_eq!(mapped[0].labels["tier"], "front");
    assert!(mapped[1].labels.is_empty());
    let wire = serde_json::to_value(&mapped).unwrap();
    assert_eq!(
        wire[0]["labels"],
        serde_json::json!({"app.kubernetes.io/name": "web", "tier": "front"})
    );
    // Empty labels are not sent at all.
    assert!(wire[1].get("labels").is_none());
    assert!(!wire.to_string().contains("hostile-annotation"));
}

#[test]
fn labels_are_bounded_in_count_key_and_value_length() {
    let many: serde_json::Map<String, Value> = (0..200)
        .map(|n| (format!("k{n:03}"), Value::String("v".into())))
        .collect();
    let mut labels = many.clone();
    labels.insert("a".repeat(318), Value::String("too-long-key".into()));
    labels.insert("zz-long-value".into(), Value::String("v".repeat(64)));
    labels.insert("zz-edge-value".into(), Value::String("é".repeat(63)));
    let kept = labels_of(&serde_json::json!({"metadata": {"labels": labels}}));
    assert_eq!(kept.len(), MAX_ROW_LABELS);
    assert!(kept.keys().all(|key| key.starts_with('k')));
    assert!(!kept.contains_key(&"a".repeat(318)));
    let edge = labels_of(&serde_json::json!({"metadata": {"labels": {
        "zz-long-value": "v".repeat(64), "zz-edge-value": "é".repeat(63), "a".repeat(317): "ok"
    }}}));
    assert_eq!(edge.len(), 2);
    assert!(edge.contains_key("zz-edge-value") && edge.contains_key(&"a".repeat(317)));
    for hostile in [
        serde_json::json!({"metadata": {"labels": "text"}}),
        serde_json::json!({"metadata": {"labels": ["a"]}}),
        serde_json::json!({"metadata": {"labels": null}}),
        serde_json::json!({"metadata": null}),
        serde_json::json!(null),
    ] {
        assert!(labels_of(&hostile).is_empty());
    }
}

#[test]
fn a_secret_row_carries_its_labels_but_never_its_values() {
    let mapped = rows(
        Kind::Secrets,
        r#"[{"metadata":{"name":"synthetic","namespace":"team-a","uid":"uid-1",
              "labels":{"app":"billing"},
              "annotations":{"kubectl.kubernetes.io/last-applied-configuration":"{\"data\":{\"key\":\"leaked-annotation\"}}"}},
             "type":"Opaque","data":{"key":"c3ludGhldGlj"},"stringData":{"key":"synthetic-value"}}]"#,
    );
    assert_eq!(mapped[0].labels["app"], "billing");
    let ipc = serde_json::to_string(&mapped).unwrap();
    for sensitive in [
        "Opaque",
        "c3ludGhldGlj",
        "synthetic-value",
        "leaked-annotation",
    ] {
        assert!(!ipc.contains(sensitive), "{sensitive}");
    }
}

#[test]
fn custom_and_helm_rows_follow_the_same_label_rule() {
    let helm = rows(
        Kind::Helmreleases,
        r#"[{"metadata":{"name":"sh.helm.release.v1.web.v1","namespace":"shop","uid":"h1",
              "labels":{"owner":"helm","name":"web","status":"deployed","version":"1"},
              "creationTimestamp":"2026-01-01T00:00:00Z"},"type":"helm.sh/release.v1"}]"#,
    );
    // Release records are read as metadata; their record labels stay out of the row.
    assert!(helm.iter().all(|row| row.labels.is_empty()));
}

#[test]
fn serviceaccount_wire_contract_and_declarations() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/serviceaccount-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Serviceaccounts);
    assert_eq!(Kind::parse("serviceaccounts"), Ok(request.kind));
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(
        request.kind,
        &request.contexts[0],
        &serde_json::json!({"items":[{
            "metadata":{"name":"db","namespace":"team-a","uid":"ds-uid"},
            "secrets":[{"name":"do-not-resolve"}],"imagePullSecrets":[{"name":"registry"}],"automountServiceAccountToken":true
        }]}),
        NOW,
    )
    .unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied(
                "Sem permissão para listar serviceaccounts.",
            )),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn pvc_wire_contract_and_declarations() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/persistentvolumeclaim-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Persistentvolumeclaims);
    assert_eq!(Kind::parse("persistentvolumeclaims"), Ok(request.kind));
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(
        request.kind,
        &request.contexts[0],
        &serde_json::json!({"items":[{
            "metadata":{"name":"data","namespace":"team-a","uid":"pvc-uid"},
            "spec":{"accessModes":["ReadWriteOnce"],"storageClassName":"fast","volumeName":"pv-1","resources":{"requests":{"storage":"5Gi"}}},
            "status":{"phase":"Bound","capacity":{"storage":"5Gi"}}
        }]}),
        NOW,
    )
    .unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied(
                "Sem permissão para listar persistentvolumeclaims.",
            )),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn pvc_row_reports_declared_fields_and_never_invents_missing_ones() {
    let one = |item: &str| rows(Kind::Persistentvolumeclaims, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"spec":{"accessModes":["ReadWriteMany","ReadOnlyMany","ReadWriteOncePod","Custom"],"storageClassName":"fast","volumeName":"pv-1","resources":{"requests":{"storage":"5Gi"}}},"status":{"phase":"Lost","capacity":{"storage":"10Gi"}}}"#,
    );
    assert_eq!(full.status.as_deref(), Some("Lost"));
    assert_eq!(
        full.detail.as_deref(),
        Some(
            "Solicitado: 5Gi; capacidade: 10Gi; classe: fast; acesso: RWX, ROX, RWOP, Custom; volume: pv-1"
        )
    );
    let pending = one(r#"{"metadata":{"name":"a","namespace":"n","uid":"u"}}"#);
    assert_eq!(pending.status, None);
    assert_eq!(
        pending.detail.as_deref(),
        Some(
            "Solicitado: —; capacidade: não informada; classe: não informada; acesso: não informado; volume: não vinculado"
        )
    );
    let explicit = one(
        r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"spec":{"storageClassName":"","accessModes":[]},"status":{"phase":"Pending"}}"#,
    );
    assert_eq!(explicit.status.as_deref(), Some("Pending"));
    assert!(
        explicit
            .detail
            .unwrap()
            .contains("classe: nenhuma (explícito); acesso: não informado")
    );
    for bad in [
        r#"{"metadata":{"name":"a"},"spec":{"accessModes":"RWO","storageClassName":3,"volumeName":4,"resources":{"requests":{"storage":5}}},"status":{"phase":7,"capacity":{"storage":{}}}}"#,
        r#"{"metadata":{"name":"a"},"spec":{"accessModes":["ReadWriteOnce",1]}}"#,
    ] {
        let row = one(bad);
        let detail = row.detail.unwrap();
        assert_eq!(row.status, None);
        assert!(detail.contains("acesso: —"), "{detail}");
        assert!(!detail.contains("RWO"), "{detail}");
    }
}

#[test]
fn pv_wire_contract_and_cluster_identity() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/persistentvolume-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Persistentvolumes);
    assert_eq!(
        Kind::parse("persistentvolumes"),
        Ok(Kind::Persistentvolumes)
    );
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(request.kind, &request.contexts[0], &serde_json::json!({"items":[{
        "metadata":{"name":"data-volume","namespace":"ignored","uid":"pv-uid"},
        "spec":{"capacity":{"storage":"10Gi"},"accessModes":["ReadWriteOnce"],"storageClassName":"fast","persistentVolumeReclaimPolicy":"Retain","claimRef":{"namespace":"team-a","name":"data"}},
        "status":{"phase":"Bound"}
    }]}), NOW).unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied(
                "Sem permissão para listar persistentvolumes.",
            )),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn pv_row_reports_declared_fields_and_never_exposes_the_volume_source() {
    let one = |item: &str| rows(Kind::Persistentvolumes, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"a","uid":"u"},"spec":{"capacity":{"storage":"10Gi"},"accessModes":["ReadWriteMany","ReadOnlyMany"],"storageClassName":"fast","persistentVolumeReclaimPolicy":"Delete","claimRef":{"namespace":"n","name":"c"},"nfs":{"server":"private-server.invalid","path":"/private"}},"status":{"phase":"Released"}}"#,
    );
    assert_eq!(full.status.as_deref(), Some("Released"));
    assert_eq!(full.namespace, None);
    assert_eq!(
        full.detail.as_deref(),
        Some("Capacidade: 10Gi; classe: fast; acesso: RWX, ROX; recuperação: Delete; claim: n/c")
    );
    assert!(!serde_json::to_string(&full).unwrap().contains("private"));
    let bare = one(r#"{"metadata":{"name":"a","uid":"u"}}"#);
    assert_eq!(bare.status, None);
    assert_eq!(
        bare.detail.as_deref(),
        Some(
            "Capacidade: —; classe: não informada; acesso: não informado; recuperação: não informada; claim: sem claim"
        )
    );
    let explicit = one(
        r#"{"metadata":{"name":"a","uid":"u"},"spec":{"storageClassName":"","claimRef":{"name":"c"}},"status":{"phase":"Available"}}"#,
    );
    assert_eq!(explicit.status.as_deref(), Some("Available"));
    let detail = explicit.detail.unwrap();
    assert!(detail.contains("classe: nenhuma (explícito)") && detail.ends_with("claim: —"));
    let bad = one(
        r#"{"metadata":{"name":"a","uid":"u"},"spec":{"capacity":{"storage":5},"accessModes":"RWO","storageClassName":3,"persistentVolumeReclaimPolicy":1,"claimRef":"x"},"status":{"phase":7}}"#,
    );
    assert_eq!(bad.status, None);
    assert_eq!(
        bad.detail.as_deref(),
        Some("Capacidade: —; classe: —; acesso: —; recuperação: não informada; claim: —")
    );
}

#[test]
fn storageclass_wire_contract_and_cluster_identity() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/storageclass-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Storageclasses);
    assert_eq!(Kind::parse("storageclasses"), Ok(Kind::Storageclasses));
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(request.kind, &request.contexts[0], &serde_json::json!({"items":[{
        "metadata":{"name":"fast","namespace":"ignored","uid":"sc-uid","annotations":{"storageclass.kubernetes.io/is-default-class":"true"}},
        "provisioner":"ebs.csi.aws.com","reclaimPolicy":"Delete","volumeBindingMode":"WaitForFirstConsumer","allowVolumeExpansion":true,
        "parameters":{"secretName":"never-listed"}
    }]}), NOW).unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar storageclasses.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn storageclass_row_reports_default_marker_and_declared_fields_only() {
    let one = |item: &str| rows(Kind::Storageclasses, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"a","uid":"u","annotations":{"storageclass.kubernetes.io/is-default-class":"true"}},"provisioner":"p.example","reclaimPolicy":"Retain","volumeBindingMode":"Immediate","allowVolumeExpansion":false,"parameters":{"csi.storage.k8s.io/provisioner-secret-name":"never-listed"},"mountOptions":["private-opt"]}"#,
    );
    assert_eq!(full.status.as_deref(), Some("Sim"));
    assert_eq!(full.namespace, None);
    assert_eq!(
        full.detail.as_deref(),
        Some("Provisionador: p.example; recuperação: Retain; vínculo: Immediate; expansão: Não")
    );
    let wire = serde_json::to_string(&full).unwrap();
    assert!(!wire.contains("never-listed") && !wire.contains("private-opt"));
    let bare = one(r#"{"metadata":{"name":"a","uid":"u"}}"#);
    assert_eq!(bare.status.as_deref(), Some("Não"));
    assert_eq!(
        bare.detail.as_deref(),
        Some(
            "Provisionador: —; recuperação: não informada; vínculo: não informado; expansão: não informada"
        )
    );
    let status = |annotations: &str| {
        one(&format!(
            r#"{{"metadata":{{"name":"a","uid":"u","annotations":{annotations}}}}}"#
        ))
        .status
    };
    assert_eq!(
        status(r#"{"storageclass.beta.kubernetes.io/is-default-class":"true"}"#).as_deref(),
        Some("Sim")
    );
    assert_eq!(
        status(r#"{"storageclass.kubernetes.io/is-default-class":"false"}"#).as_deref(),
        Some("Não")
    );
    assert_eq!(
        status(r#"{"storageclass.kubernetes.io/is-default-class":"false","storageclass.beta.kubernetes.io/is-default-class":"true"}"#).as_deref(),
        Some("Não")
    );
    assert_eq!(
        status(r#"{"storageclass.kubernetes.io/is-default-class":"yes"}"#),
        None
    );
    assert_eq!(
        status(r#"{"storageclass.kubernetes.io/is-default-class":true}"#),
        None
    );
    let bad = one(
        r#"{"metadata":{"name":"a","uid":"u"},"provisioner":1,"reclaimPolicy":2,"volumeBindingMode":3,"allowVolumeExpansion":"yes"}"#,
    );
    assert_eq!(
        bad.detail.as_deref(),
        Some("Provisionador: —; recuperação: não informada; vínculo: não informado; expansão: —")
    );
}

#[test]
fn hpa_wire_contract_and_declarations() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/horizontalpodautoscaler-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Horizontalpodautoscalers);
    assert_eq!(Kind::parse("horizontalpodautoscalers"), Ok(request.kind));
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(
        request.kind,
        &request.contexts[0],
        &serde_json::json!({"items":[{
            "metadata":{"name":"web","namespace":"team-a","uid":"hpa-uid"},
            "spec":{"scaleTargetRef":{"apiVersion":"apps/v1","kind":"Deployment","name":"web"},"minReplicas":2,"maxReplicas":5,"metrics":[{"type":"Resource","resource":{"name":"cpu","target":{"type":"Utilization","averageUtilization":80}}}]},
            "status":{"currentReplicas":2,"desiredReplicas":3,"conditions":[{"type":"AbleToScale","status":"True"},{"type":"ScalingActive","status":"True"}]}
        }]}),
        NOW,
    )
    .unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied(
                "Sem permissão para listar horizontalpodautoscalers.",
            )),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn hpa_row_reports_declared_scaling_without_resolving_the_target() {
    let one = |item: &str| rows(Kind::Horizontalpodautoscalers, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"spec":{"scaleTargetRef":{"kind":"StatefulSet","name":"db"},"minReplicas":1,"maxReplicas":4,"metrics":[{"type":"Resource"},{"type":"Pods"}]},"status":{"currentReplicas":3,"desiredReplicas":4,"conditions":[{"type":"ScalingActive","status":"False"},{"type":"ScalingLimited","status":"True"}]}}"#,
    );
    assert_eq!(full.status.as_deref(), Some("Inativa"));
    assert_eq!(
        full.detail.as_deref(),
        Some(
            "Alvo: StatefulSet/db; réplicas: 3 atual, 4 desejado; limites: 1–4; métricas declaradas: 2"
        )
    );
    let bare = one(r#"{"metadata":{"name":"a","namespace":"n","uid":"u"}}"#);
    assert_eq!(bare.status, None);
    assert_eq!(
        bare.detail.as_deref(),
        Some(
            "Alvo: —; réplicas: — atual, — desejado; limites: 1 (padrão)–—; métricas declaradas: 0"
        )
    );
    for (state, expected) in [("True", "Ativa"), ("Unknown", "Desconhecida")] {
        let row = one(&format!(
            r#"{{"metadata":{{"name":"a","namespace":"n","uid":"u"}},"status":{{"conditions":[{{"type":"ScalingActive","status":"{state}"}}]}}}}"#
        ));
        assert_eq!(row.status.as_deref(), Some(expected));
    }
    for bad in [
        r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"status":{"conditions":[{"type":"ScalingActive","status":"maybe"}]}}"#,
        r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"status":{"conditions":"x"}}"#,
        r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"status":{"conditions":[{"type":"AbleToScale","status":"True"}]}}"#,
    ] {
        assert_eq!(one(bad).status, None, "{bad}");
    }
    let odd = one(
        r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"spec":{"scaleTargetRef":{"kind":"","name":"x"},"minReplicas":"2","maxReplicas":-1,"metrics":"cpu"},"status":{"currentReplicas":1.5,"desiredReplicas":{}}}"#,
    );
    assert_eq!(
        odd.detail.as_deref(),
        Some("Alvo: —; réplicas: — atual, — desejado; limites: —–—; métricas declaradas: —")
    );
}

#[test]
fn pdb_wire_contract_and_declarations() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/poddisruptionbudget-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Poddisruptionbudgets);
    assert_eq!(Kind::parse("poddisruptionbudgets"), Ok(request.kind));
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(
        request.kind,
        &request.contexts[0],
        &serde_json::json!({"items":[{
            "metadata":{"name":"web","namespace":"team-a","uid":"pdb-uid"},
            "spec":{"minAvailable":"50%","selector":{"matchLabels":{"app":"web"}}},
            "status":{"currentHealthy":3,"desiredHealthy":2,"disruptionsAllowed":1,"expectedPods":4}
        }]}),
        NOW,
    )
    .unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied(
                "Sem permissão para listar poddisruptionbudgets.",
            )),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn pdb_row_reports_declared_thresholds_and_status_without_inferring_health() {
    let one = |item: &str| rows(Kind::Poddisruptionbudgets, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"spec":{"maxUnavailable":1,"selector":{"matchLabels":{"app":"private-selector"}}},"status":{"currentHealthy":2,"desiredHealthy":3,"disruptionsAllowed":0,"expectedPods":3,"conditions":[{"type":"DisruptionAllowed","status":"False"}]}}"#,
    );
    assert_eq!(full.status.as_deref(), Some("0"));
    assert_eq!(
        full.detail.as_deref(),
        Some(
            "Mínimo disponível: —; máximo indisponível: 1; saudáveis: 2 atual, 3 desejado; pods esperados: 3"
        )
    );
    assert!(!format!("{full:?}").contains("private-selector"));
    let bare = one(r#"{"metadata":{"name":"a","namespace":"n","uid":"u"}}"#);
    assert_eq!(bare.status, None);
    assert_eq!(
        bare.detail.as_deref(),
        Some(
            "Mínimo disponível: —; máximo indisponível: —; saudáveis: — atual, — desejado; pods esperados: —"
        )
    );
    for (declared, shown) in [
        (r#"2"#, "2"),
        (r#"0"#, "0"),
        (r#""100%""#, "100%"),
        (r#""0%""#, "0%"),
        (r#""33%""#, "33%"),
        (r#""101%""#, "—"),
        (r#""1000%""#, "—"),
        (r#""%""#, "—"),
        (r#""50""#, "—"),
        (r#""5 0%""#, "—"),
        (r#""-5%""#, "—"),
        (r#""+5%""#, "—"),
        (r#"-1"#, "—"),
        (r#"1.5"#, "—"),
        (r#"true"#, "—"),
        (r#"null"#, "—"),
        (r#"{}"#, "—"),
    ] {
        let row = one(&format!(
            r#"{{"metadata":{{"name":"a","namespace":"n","uid":"u"}},"spec":{{"minAvailable":{declared}}}}}"#
        ));
        assert_eq!(
            row.detail.as_deref(),
            Some(
                format!(
                    "Mínimo disponível: {shown}; máximo indisponível: —; saudáveis: — atual, — desejado; pods esperados: —"
                )
                .as_str()
            ),
            "{declared}"
        );
    }
    let odd = one(
        r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"status":{"currentHealthy":"2","desiredHealthy":-1,"disruptionsAllowed":1.5,"expectedPods":{}}}"#,
    );
    assert_eq!(odd.status, None);
    assert_eq!(
        odd.detail.as_deref(),
        Some(
            "Mínimo disponível: —; máximo indisponível: —; saudáveis: — atual, — desejado; pods esperados: —"
        )
    );
}

#[test]
fn role_wire_contract_and_declarations() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/role-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Roles);
    assert_eq!(Kind::parse("roles"), Ok(request.kind));
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(
        request.kind,
        &request.contexts[0],
        &serde_json::json!({"items":[{
            "metadata":{"name":"pod-reader","namespace":"team-a","uid":"role-uid"},
            "rules":[
                {"apiGroups":[""],"resources":["pods","pods/log"],"verbs":["get","list"]},
                {"apiGroups":[""],"resources":["pods"],"verbs":["watch","get"]}
            ]
        }]}),
        NOW,
    )
    .unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar roles.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn role_row_counts_declared_rules_without_resolving_bindings_or_leaking_rules() {
    let one = |item: &str| rows(Kind::Roles, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"rules":[
            {"apiGroups":[""],"resources":["secrets","pods"],"resourceNames":["private-name"],"verbs":["get","list","get"]},
            {"apiGroups":["apps"],"resources":["pods","deployments"],"verbs":["*","list"]},
            {"apiGroups":[""],"resources":["secrets"],"verbs":[""]}
        ]}"#,
    );
    assert_eq!(full.status.as_deref(), Some("3"));
    assert_eq!(
        full.detail.as_deref(),
        Some("Regras: 3; verbos distintos: 3; recursos distintos: 3")
    );
    let shown = format!("{full:?}");
    assert!(!shown.contains("private-name") && !shown.contains("secrets"));
    for (item, status, detail) in [
        (
            r#"{"metadata":{"name":"a"},"rules":[]}"#,
            Some("0"),
            "Regras: 0; verbos distintos: 0; recursos distintos: 0",
        ),
        (
            r#"{"metadata":{"name":"a"}}"#,
            None,
            "Regras: —; verbos distintos: —; recursos distintos: —",
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":null}"#,
            None,
            "Regras: —; verbos distintos: —; recursos distintos: —",
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":"x"}"#,
            None,
            "Regras: —; verbos distintos: —; recursos distintos: —",
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":{"verbs":["get"]}}"#,
            None,
            "Regras: —; verbos distintos: —; recursos distintos: —",
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[{"verbs":["get"]},"x"]}"#,
            None,
            "Regras: —; verbos distintos: —; recursos distintos: —",
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[{"verbs":["get"]},{}]}"#,
            Some("2"),
            "Regras: 2; verbos distintos: 1; recursos distintos: 0",
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[{"verbs":null,"resources":["pods"]}]}"#,
            Some("1"),
            "Regras: 1; verbos distintos: 0; recursos distintos: 1",
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[{"verbs":"get","resources":["pods"]}]}"#,
            Some("1"),
            "Regras: 1; verbos distintos: —; recursos distintos: 1",
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[{"verbs":["get",1],"resources":{}}]}"#,
            Some("1"),
            "Regras: 1; verbos distintos: —; recursos distintos: —",
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[{"verbs":["get"],"resources":[null]}]}"#,
            Some("1"),
            "Regras: 1; verbos distintos: 1; recursos distintos: —",
        ),
    ] {
        let row = one(item);
        assert_eq!(row.status.as_deref(), status, "{item}");
        assert_eq!(row.detail.as_deref(), Some(detail), "{item}");
    }
}

#[test]
fn clusterrole_wire_contract_and_cluster_identity() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/clusterrole-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Clusterroles);
    assert_eq!(Kind::parse("clusterroles"), Ok(request.kind));
    assert!(request.kind.cluster_scoped());
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(
        request.kind,
        &request.contexts[0],
        &serde_json::json!({"items":[{
            "metadata":{"name":"pod-reader","namespace":"ignored","uid":"cr-uid"},
            "rules":[
                {"apiGroups":[""],"resources":["pods","pods/log"],"verbs":["get","list"]},
                {"apiGroups":[""],"resources":["pods"],"verbs":["watch","get"]},
                {"nonResourceURLs":["/healthz"],"verbs":["get"]}
            ]
        }]}),
        NOW,
    )
    .unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar clusterroles.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn clusterrole_row_counts_rules_urls_and_declared_aggregation_without_leaking() {
    let one = |item: &str| rows(Kind::Clusterroles, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"a","uid":"u"},"aggregationRule":{"clusterRoleSelectors":[{"matchLabels":{"private-selector":"x"}}]},"rules":[
            {"apiGroups":[""],"resources":["secrets","pods"],"resourceNames":["private-name"],"verbs":["get","list","get"]},
            {"nonResourceURLs":["/healthz","/metrics","/healthz",""],"verbs":["*","get"]},
            {"nonResourceURLs":["/api/*"],"verbs":[""]}
        ]}"#,
    );
    assert_eq!(full.status.as_deref(), Some("3"));
    assert_eq!(full.namespace, None);
    assert_eq!(
        full.detail.as_deref(),
        Some(
            "Regras: 3; verbos distintos: 3; recursos distintos: 2; URLs não de recurso distintas: 3; agregação: declarada"
        )
    );
    let shown = format!("{full:?}");
    for private in ["private-name", "private-selector", "/healthz", "secrets"] {
        assert!(!shown.contains(private), "{private}");
    }
    let unknown =
        "Regras: —; verbos distintos: —; recursos distintos: —; URLs não de recurso distintas: —";
    let zero =
        "Regras: 0; verbos distintos: 0; recursos distintos: 0; URLs não de recurso distintas: 0";
    for (item, status, detail) in [
        (
            r#"{"metadata":{"name":"a"},"rules":[]}"#,
            Some("0"),
            format!("{zero}; agregação: não declarada"),
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[],"aggregationRule":null}"#,
            Some("0"),
            format!("{zero}; agregação: não declarada"),
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[],"aggregationRule":{}}"#,
            Some("0"),
            format!("{zero}; agregação: declarada"),
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[],"aggregationRule":"x"}"#,
            Some("0"),
            format!("{zero}; agregação: —"),
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[],"aggregationRule":[]}"#,
            Some("0"),
            format!("{zero}; agregação: —"),
        ),
        (
            r#"{"metadata":{"name":"a"},"aggregationRule":{"clusterRoleSelectors":[]}}"#,
            None,
            format!("{unknown}; agregação: declarada"),
        ),
        (
            r#"{"metadata":{"name":"a"}}"#,
            None,
            format!("{unknown}; agregação: não declarada"),
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":null}"#,
            None,
            format!("{unknown}; agregação: não declarada"),
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":"x"}"#,
            None,
            format!("{unknown}; agregação: não declarada"),
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[{"verbs":["get"]},"x"]}"#,
            None,
            format!("{unknown}; agregação: não declarada"),
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[{"nonResourceURLs":"/x","verbs":["get"]}]}"#,
            Some("1"),
            "Regras: 1; verbos distintos: 1; recursos distintos: 0; URLs não de recurso distintas: —; agregação: não declarada".into(),
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[{"nonResourceURLs":["/x",2],"verbs":["get"]}]}"#,
            Some("1"),
            "Regras: 1; verbos distintos: 1; recursos distintos: 0; URLs não de recurso distintas: —; agregação: não declarada".into(),
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[{"nonResourceURLs":null,"verbs":null}]}"#,
            Some("1"),
            "Regras: 1; verbos distintos: 0; recursos distintos: 0; URLs não de recurso distintas: 0; agregação: não declarada".into(),
        ),
        (
            r#"{"metadata":{"name":"a"},"rules":[{"verbs":"get","resources":["pods"]}]}"#,
            Some("1"),
            "Regras: 1; verbos distintos: —; recursos distintos: 1; URLs não de recurso distintas: 0; agregação: não declarada".into(),
        ),
    ] {
        let row = one(item);
        assert_eq!(row.status.as_deref(), status, "{item}");
        assert_eq!(row.detail.as_deref(), Some(detail.as_str()), "{item}");
    }
}

#[test]
fn role_detail_is_unchanged_by_clusterrole_fields() {
    let row = rows(
        Kind::Roles,
        r#"[{"metadata":{"name":"a","namespace":"n","uid":"u"},"aggregationRule":{},"rules":[{"nonResourceURLs":["/x"],"verbs":["get"]}]}]"#,
    )
    .remove(0);
    assert_eq!(
        row.detail.as_deref(),
        Some("Regras: 1; verbos distintos: 1; recursos distintos: 0")
    );
}

#[test]
fn rolebinding_wire_contract_and_declarations() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/rolebinding-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Rolebindings);
    assert_eq!(Kind::parse("rolebindings"), Ok(request.kind));
    assert!(!request.kind.cluster_scoped());
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(
        request.kind,
        &request.contexts[0],
        &serde_json::json!({"items":[{
            "metadata":{"name":"read-pods","namespace":"team-a","uid":"rb-uid"},
            "roleRef":{"apiGroup":"rbac.authorization.k8s.io","kind":"Role","name":"pod-reader"},
            "subjects":[
                {"kind":"User","name":"alice"},
                {"kind":"Group","name":"devs"},
                {"kind":"ServiceAccount","name":"app","namespace":"team-a"}
            ]
        }]}),
        NOW,
    )
    .unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar rolebindings.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

/// Shared by RoleBindings and ClusterRoleBindings: the same declared `roleRef`, subject
/// counts and "—" fallbacks, differing only in the namespace of the row.
fn assert_binding_rows(kind: Kind, namespace: Option<&str>) {
    let one = |item: &str| rows(kind, &format!("[{item}]")).remove(0);
    let full = one(r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},
            "roleRef":{"apiGroup":"rbac.authorization.k8s.io","kind":"ClusterRole","name":"private-role-name"},
            "subjects":[
                {"kind":"User","name":"private-user"},
                {"kind":"User","name":"private-user"},
                {"kind":"Group","name":"private-group"},
                {"kind":"ServiceAccount","name":"private-sa","namespace":"private-ns"},
                {"kind":"Robot","name":"private-other"}
            ]}"#);
    assert_eq!(full.status.as_deref(), Some("5"));
    assert_eq!(full.namespace.as_deref(), namespace);
    assert_eq!(
        full.detail.as_deref(),
        Some(
            "Referência: ClusterRole/private-role-name; subjects: 5; usuários: 2; grupos: 1; ServiceAccounts: 1; outros: 1"
        )
    );
    let shown = format!("{full:?}");
    for private in [
        "private-user",
        "private-group",
        "private-sa",
        "private-ns",
        "private-other",
    ] {
        assert!(!shown.contains(private), "{private}");
    }
    let unknown = "subjects: —; usuários: —; grupos: —; ServiceAccounts: —; outros: —";
    let zero = "subjects: 0; usuários: 0; grupos: 0; ServiceAccounts: 0; outros: 0";
    let kind_unknown = "usuários: —; grupos: —; ServiceAccounts: —; outros: —";
    for (item, status, detail) in [
        (
            r#"{"metadata":{"name":"a"},"roleRef":{"kind":"Role","name":"r"},"subjects":[]}"#,
            Some("0"),
            format!("Referência: Role/r; {zero}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":{"kind":"Role","name":"r"}}"#,
            None,
            format!("Referência: Role/r; {unknown}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":{"kind":"Role","name":"r"},"subjects":null}"#,
            None,
            format!("Referência: Role/r; {unknown}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":{"kind":"Role","name":"r"},"subjects":"x"}"#,
            None,
            format!("Referência: Role/r; {unknown}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":{"kind":"Role","name":"r"},"subjects":{"kind":"User"}}"#,
            None,
            format!("Referência: Role/r; {unknown}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":{"kind":"Role","name":"r"},"subjects":[{"kind":"User"},"x"]}"#,
            None,
            format!("Referência: Role/r; {unknown}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":{"kind":"Role","name":"r"},"subjects":[{"kind":"User"},{"name":"no-kind"}]}"#,
            Some("2"),
            format!("Referência: Role/r; subjects: 2; {kind_unknown}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":{"kind":"Role","name":"r"},"subjects":[{"kind":7}]}"#,
            Some("1"),
            format!("Referência: Role/r; subjects: 1; {kind_unknown}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":{"kind":"Role","name":"r"},"subjects":[{"kind":"user"},{"kind":""}]}"#,
            Some("2"),
            "Referência: Role/r; subjects: 2; usuários: 0; grupos: 0; ServiceAccounts: 0; outros: 2"
                .to_string(),
        ),
        (
            r#"{"metadata":{"name":"a"},"subjects":[]}"#,
            Some("0"),
            format!("Referência: —; {zero}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":null,"subjects":[]}"#,
            Some("0"),
            format!("Referência: —; {zero}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":"Role/r","subjects":[]}"#,
            Some("0"),
            format!("Referência: —; {zero}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":{"kind":"Role"},"subjects":[]}"#,
            Some("0"),
            format!("Referência: —; {zero}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":{"name":"r"},"subjects":[]}"#,
            Some("0"),
            format!("Referência: —; {zero}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":{"kind":"Role","name":""},"subjects":[]}"#,
            Some("0"),
            format!("Referência: —; {zero}"),
        ),
        (
            r#"{"metadata":{"name":"a"},"roleRef":{"kind":3,"name":"r"},"subjects":[]}"#,
            Some("0"),
            format!("Referência: —; {zero}"),
        ),
        (
            r#"{"metadata":{"name":"a"}}"#,
            None,
            format!("Referência: —; {unknown}"),
        ),
    ] {
        let row = one(item);
        assert_eq!(row.status.as_deref(), status, "{item}");
        assert_eq!(row.detail.as_deref(), Some(detail.as_str()), "{item}");
    }
}

#[test]
fn rolebinding_row_declares_role_ref_and_subject_counts_without_leaking_or_resolving() {
    assert_binding_rows(Kind::Rolebindings, Some("n"));
}

#[test]
fn clusterrolebinding_row_declares_role_ref_and_subject_counts_without_leaking_or_resolving() {
    assert_binding_rows(Kind::Clusterrolebindings, None);
}

#[test]
fn clusterrolebinding_wire_contract_and_cluster_identity() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/clusterrolebinding-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Clusterrolebindings);
    assert_eq!(Kind::parse("clusterrolebindings"), Ok(request.kind));
    assert!(request.kind.cluster_scoped());
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(
        request.kind,
        &request.contexts[0],
        &serde_json::json!({"items":[{
            "metadata":{"name":"read-pods","namespace":"ignored","uid":"crb-uid"},
            "roleRef":{"apiGroup":"rbac.authorization.k8s.io","kind":"ClusterRole","name":"pod-reader"},
            "subjects":[
                {"kind":"User","name":"alice"},
                {"kind":"Group","name":"devs"},
                {"kind":"ServiceAccount","name":"app","namespace":"team-a"}
            ]
        }]}),
        NOW,
    )
    .unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied(
                "Sem permissão para listar clusterrolebindings.",
            )),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn clusterrolebinding_fields_do_not_change_other_rbac_rows() {
    let item = r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"roleRef":{"kind":"ClusterRole","name":"r"},"subjects":[{"kind":"User","name":"x"}],"rules":[{"verbs":["get"]}]}"#;
    let role = rows(Kind::Roles, &format!("[{item}]")).remove(0);
    assert_eq!(
        role.detail.as_deref(),
        Some("Regras: 1; verbos distintos: 1; recursos distintos: 0")
    );
    let namespaced = rows(Kind::Rolebindings, &format!("[{item}]")).remove(0);
    let cluster = rows(Kind::Clusterrolebindings, &format!("[{item}]")).remove(0);
    assert_eq!(namespaced.namespace.as_deref(), Some("n"));
    assert_eq!(cluster.namespace, None);
    assert_eq!(namespaced.status, cluster.status);
    assert_eq!(namespaced.detail, cluster.detail);
}

#[test]
fn rolebinding_fields_do_not_change_role_or_clusterrole_rows() {
    let item = r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"roleRef":{"kind":"Role","name":"r"},"subjects":[{"kind":"User","name":"x"}],"rules":[{"verbs":["get"]}]}"#;
    let role = rows(Kind::Roles, &format!("[{item}]")).remove(0);
    assert_eq!(
        role.detail.as_deref(),
        Some("Regras: 1; verbos distintos: 1; recursos distintos: 0")
    );
    let cluster = rows(Kind::Clusterroles, &format!("[{item}]")).remove(0);
    assert_eq!(
        cluster.detail.as_deref(),
        Some(
            "Regras: 1; verbos distintos: 1; recursos distintos: 0; URLs não de recurso distintas: 0; agregação: não declarada"
        )
    );
}

#[test]
fn event_wire_contract_and_namespaced_identity() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/event-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Events);
    assert_eq!(Kind::parse("events"), Ok(request.kind));
    assert!(!request.kind.cluster_scoped());
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(
        request.kind,
        &request.contexts[0],
        &serde_json::json!({"items":[{
            "metadata":{"name":"web-1.17a","namespace":"team-a","uid":"ev-uid"},
            "type":"Warning","reason":"BackOff","message":"private-message","count":4,
            "lastTimestamp":"2026-10-21T11:59:00Z",
            "involvedObject":{"kind":"Pod","name":"web-1","uid":"private-uid"}
        }]}),
        NOW,
    )
    .unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied("Sem permissão para listar events.")),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn event_row_declares_type_reason_object_count_and_last_without_leaking_or_resolving() {
    let one = |item: &str| rows(Kind::Events, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"web-1.17a","namespace":"n","uid":"u","creationTimestamp":"2026-10-21T11:00:00Z"},
            "type":"Warning","reason":"BackOff","message":"private-message token=private-token",
            "note":"private-note","count":7,"lastTimestamp":"2026-10-21T11:59:00Z",
            "eventTime":null,"reportingComponent":"private-component","reportingInstance":"private-instance",
            "source":{"component":"private-source","host":"private-host"},
            "involvedObject":{"kind":"Pod","name":"web-1","namespace":"private-ns","uid":"private-uid","fieldPath":"private-path"},
            "related":{"kind":"Secret","name":"private-related"},
            "series":{"count":99,"lastObservedTime":"2026-10-21T11:58:00.000000Z"}}"#,
    );
    assert_eq!(full.status.as_deref(), Some("Warning"));
    assert_eq!(full.namespace.as_deref(), Some("n"));
    assert_eq!(full.age_seconds, Some(3_600));
    assert_eq!(
        full.detail.as_deref(),
        Some("Motivo: BackOff; objeto: Pod/web-1; ocorrências: 7; última: 2026-10-21T11:59:00Z")
    );
    assert!(full.ready.is_none() && full.restarts.is_none());
    let reference = full.reference.as_ref().unwrap();
    assert_eq!(
        (&*reference.group, &*reference.version, &*reference.resource),
        ("", "v1", "events")
    );
    assert_eq!(reference.namespace.as_deref(), Some("n"));
    let wire = serde_json::to_string(&full).unwrap();
    for private in [
        "private-message",
        "private-token",
        "private-note",
        "private-component",
        "private-instance",
        "private-source",
        "private-host",
        "private-ns",
        "private-uid",
        "private-path",
        "private-related",
    ] {
        assert!(!wire.contains(private), "{private}");
    }

    // Normal is accepted; any other type, or a non-string, has no status.
    let normal = one(r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"type":"Normal"}"#);
    assert_eq!(normal.status.as_deref(), Some("Normal"));
    for bad in [r#""Info""#, r#""warning""#, r#""""#, "2", "null", "[]"] {
        let row = one(&format!(
            r#"{{"metadata":{{"name":"a","namespace":"n","uid":"u"}},"type":{bad}}}"#
        ));
        assert_eq!(row.status, None, "{bad}");
    }

    // Everything absent: still a row, with "—" for each field.
    let empty = one(r#"{}"#);
    assert_eq!(empty.status, None);
    assert_eq!(empty.reference, None);
    assert_eq!(
        empty.detail.as_deref(),
        Some("Motivo: —; objeto: —; ocorrências: —; última: —")
    );
}

#[test]
fn event_row_bounds_text_counts_and_timestamps() {
    let detail = |fields: &str| {
        rows(
            Kind::Events,
            &format!(r#"[{{"metadata":{{"name":"a","namespace":"n","uid":"u"}},{fields}}}]"#),
        )
        .remove(0)
        .detail
        .unwrap()
    };
    let reason_128 = "r".repeat(128);
    assert!(
        detail(&format!(r#""reason":"{reason_128}""#))
            .starts_with(&format!("Motivo: {reason_128};"))
    );
    for bad in [
        format!(r#""reason":"{}""#, "r".repeat(129)),
        r#""reason":"""#.to_string(),
        r#""reason":"line1\nline2""#.to_string(),
        r#""reason":"tab\there""#.to_string(),
        r#""reason":"nul\u0000""#.to_string(),
        r#""reason":7"#.to_string(),
        r#""reason":null"#.to_string(),
    ] {
        assert!(detail(&bad).starts_with("Motivo: —;"), "{bad}");
    }

    let object = |kind: &str, name: &str| {
        detail(&format!(
            r#""involvedObject":{{"kind":"{kind}","name":"{name}"}}"#
        ))
    };
    let kind_63 = "K".repeat(63);
    let name_253 = "n".repeat(253);
    assert!(object(&kind_63, &name_253).contains(&format!("objeto: {kind_63}/{name_253};")));
    for (kind, name) in [
        ("K".repeat(64), "n".to_string()),
        ("K".to_string(), "n".repeat(254)),
        (String::new(), "n".to_string()),
        ("K".to_string(), String::new()),
        ("K\\n".to_string(), "n".to_string()),
        ("K".to_string(), "n\\u0007".to_string()),
    ] {
        assert!(
            object(&kind, &name).contains("objeto: —;"),
            "{kind:?}/{name:?}"
        );
    }
    for item in [
        r#""involvedObject":{"kind":"Pod"}"#,
        r#""involvedObject":{"name":"x"}"#,
        r#""involvedObject":{"kind":1,"name":"x"}"#,
        r#""involvedObject":"Pod/x""#,
        r#""involvedObject":null"#,
    ] {
        assert!(detail(item).contains("objeto: —;"), "{item}");
    }

    assert!(detail(r#""count":0"#).contains("ocorrências: 0;"));
    assert!(
        detail(r#""count":18446744073709551615"#).contains("ocorrências: 18446744073709551615;")
    );
    for bad in ["-1", "1.5", r#""3""#, "null", "[]", "18446744073709551616"] {
        assert!(
            detail(&format!(r#""count":{bad}"#)).contains("ocorrências: —;"),
            "{bad}"
        );
    }

    let last = |fields: &str| {
        let text = detail(fields);
        text.rsplit_once("última: ").unwrap().1.to_string()
    };
    assert_eq!(
        last(r#""lastTimestamp":"2026-10-21T11:59:00Z""#),
        "2026-10-21T11:59:00Z"
    );
    // eventTime is MicroTime; it is reduced to seconds when lastTimestamp is absent or invalid.
    for item in [
        r#""eventTime":"2026-10-21T11:59:00.123456Z""#,
        r#""eventTime":"2026-10-21T11:59:00.1Z""#,
        r#""eventTime":"2026-10-21T11:59:00.123456789Z""#,
        r#""lastTimestamp":null,"eventTime":"2026-10-21T11:59:00.000001Z""#,
        r#""lastTimestamp":"invalid","eventTime":"2026-10-21T11:59:00.5Z""#,
        r#""lastTimestamp":"","eventTime":"2026-10-21T11:59:00Z""#,
    ] {
        assert_eq!(last(item), "2026-10-21T11:59:00Z", "{item}");
    }
    // lastTimestamp wins over eventTime when both are valid.
    assert_eq!(
        last(r#""lastTimestamp":"2026-10-21T11:59:00Z","eventTime":"2026-10-21T10:00:00.5Z""#),
        "2026-10-21T11:59:00Z"
    );
    for bad in [
        r#""lastTimestamp":"2026-10-21T11:59:00""#,
        r#""lastTimestamp":"2026-10-21 11:59:00Z""#,
        r#""lastTimestamp":"2026-13-21T11:59:00Z""#,
        r#""lastTimestamp":"2026-10-21T25:59:00Z""#,
        r#""lastTimestamp":"2026-10-21T11:59:00Z.Z""#,
        r#""lastTimestamp":"2026-10-21T11:59:00.Z""#,
        r#""lastTimestamp":"2026-10-21T11:59:00+00:00""#,
        r#""lastTimestamp":20261021"#,
        r#""eventTime":"2026-10-21T11:59:00.1234567890Z""#,
        r#""eventTime":"2026-10-21T11:59:00.12x4Z""#,
        r#""eventTime":"2026-10-21T11:59:00.123""#,
        r#""eventTime":"2026-10-21T11:59:00Z.5Z""#,
        r#""eventTime":"1.2.3""#,
        r#""eventTime":false"#,
    ] {
        assert_eq!(last(bad), "—", "{bad}");
    }
}

#[test]
fn event_fields_do_not_change_other_rows() {
    let item = r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"type":"Warning","reason":"BackOff","count":3,"lastTimestamp":"2026-10-21T11:59:00Z","involvedObject":{"kind":"Pod","name":"x"}}"#;
    for kind in [
        Kind::Namespaces,
        Kind::Nodes,
        Kind::Services,
        Kind::Configmaps,
    ] {
        let row = rows(kind, &format!("[{item}]")).remove(0);
        assert!(
            row.detail.as_deref().is_none_or(|d| !d.contains("Motivo")),
            "{kind:?}"
        );
        assert_ne!(row.status.as_deref(), Some("Warning"), "{kind:?}");
    }
    let namespaced = rows(Kind::Events, &format!("[{item}]")).remove(0);
    assert_eq!(namespaced.namespace.as_deref(), Some("n"));
}

#[test]
fn crd_wire_contract_and_cluster_identity() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/crd-list.json"
    ))
    .unwrap();
    let request: ListResourcesRequest = serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.kind, Kind::Customresourcedefinitions);
    assert_eq!(Kind::parse("customresourcedefinitions"), Ok(request.kind));
    assert!(request.kind.cluster_scoped());
    assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
    let listed = rows_from_list(
        request.kind,
        &request.contexts[0],
        &serde_json::json!({"items":[{
            "metadata":{"name":"widgets.example.com","namespace":"ignored","uid":"crd-uid"},
            "spec":{"group":"example.com","scope":"Namespaced",
                "names":{"kind":"Widget","plural":"widgets"},
                "versions":[
                    {"name":"v1","served":true,"storage":true},
                    {"name":"v1beta1","served":true,"storage":false,"deprecated":true}
                ]},
            "status":{"conditions":[{"type":"Established","status":"True"}]}
        }]}),
        NOW,
    )
    .unwrap();
    let results = vec![
        context_result(
            request.contexts[0].clone(),
            Ok(ListOutcome {
                rows: listed,
                partial: true,
                continuation: None,
            }),
        ),
        context_result(
            request.contexts[1].clone(),
            Err(Failure::denied(
                "Sem permissão para listar customresourcedefinitions.",
            )),
        ),
    ];
    assert_eq!(serde_json::to_value(results).unwrap(), fixture["response"]);
}

#[test]
fn crd_row_declares_group_kind_scope_versions_and_status_without_leaking_or_querying() {
    let one = |item: &str| rows(Kind::Customresourcedefinitions, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"widgets.example.com","namespace":"ignored","uid":"u","creationTimestamp":"2026-10-21T11:00:00Z"},
            "spec":{"group":"example.com","scope":"Cluster",
              "names":{"kind":"Widget","plural":"widgets","singular":"private-singular","shortNames":["private-short"],"categories":["private-category"]},
              "conversion":{"strategy":"Webhook","webhook":{"clientConfig":{"url":"https://private.invalid/convert","caBundle":"private-ca","service":{"name":"private-svc","namespace":"private-ns"}}}},
              "versions":[
                {"name":"v1","served":true,"storage":true,"schema":{"openAPIV3Schema":{"description":"private-description","properties":{"secretRef":{"default":"private-default"}}}},
                  "additionalPrinterColumns":[{"name":"private-column","jsonPath":".private"}]},
                {"name":"v1alpha1","served":false,"storage":false,"deprecated":true,"deprecationWarning":"private-warning"}
              ]},
            "status":{"conditions":[{"type":"NamesAccepted","status":"True","message":"private-message"},{"type":"Established","status":"True"}],
              "storedVersions":["private-stored"],"acceptedNames":{"kind":"private-accepted"}}}"#,
    );
    assert_eq!(full.status.as_deref(), Some("Estabelecido"));
    assert_eq!(full.namespace, None);
    assert_eq!(full.age_seconds, Some(3_600));
    assert_eq!(
        full.detail.as_deref(),
        Some(
            "Grupo: example.com; kind: Widget; escopo: Cluster; versões: v1 (servida, armazenada); v1alpha1 (não servida, obsoleta)"
        )
    );
    assert!(full.ready.is_none() && full.restarts.is_none());
    let reference = full.reference.as_ref().unwrap();
    assert_eq!(
        (&*reference.group, &*reference.version, &*reference.resource),
        ("apiextensions.k8s.io", "v1", "customresourcedefinitions")
    );
    assert_eq!(reference.namespace, None);
    assert_eq!(reference.name, "widgets.example.com");
    let wire = serde_json::to_string(&full).unwrap();
    for private in [
        "private-singular",
        "private-short",
        "private-category",
        "private.invalid",
        "private-ca",
        "private-svc",
        "private-ns",
        "private-description",
        "private-default",
        "private-column",
        "private-warning",
        "private-message",
        "private-stored",
        "private-accepted",
        "ignored",
        "Webhook",
    ] {
        assert!(!wire.contains(private), "{private}");
    }

    // Established=False and Terminating=True are surfaced; absent or Unknown have no status.
    let condition = |conditions: &str| {
        one(&format!(
            r#"{{"metadata":{{"name":"a","uid":"u"}},"status":{{"conditions":{conditions}}}}}"#
        ))
        .status
    };
    assert_eq!(
        condition(r#"[{"type":"Established","status":"False"}]"#).as_deref(),
        Some("Não estabelecido")
    );
    assert_eq!(
        condition(
            r#"[{"type":"Established","status":"True"},{"type":"Terminating","status":"True"}]"#
        )
        .as_deref(),
        Some("Terminando")
    );
    assert_eq!(
        condition(
            r#"[{"type":"Established","status":"True"},{"type":"Terminating","status":"False"}]"#
        )
        .as_deref(),
        Some("Estabelecido")
    );
    for none in [
        r#"[{"type":"Established","status":"Unknown"}]"#,
        r#"[{"type":"Established"}]"#,
        r#"[{"type":"Established","status":true}]"#,
        r#"[{"type":"NamesAccepted","status":"True"}]"#,
        r#"[{"status":"True"}]"#,
        r#"["Established"]"#,
        r#"[]"#,
        r#"{}"#,
        r#""Established""#,
        r#"null"#,
    ] {
        assert_eq!(condition(none), None, "{none}");
    }

    // Everything absent: still a row, with "—" for each field and no selectable reference.
    let empty = one(r#"{}"#);
    assert_eq!(empty.status, None);
    assert_eq!(empty.reference, None);
    assert_eq!(
        empty.detail.as_deref(),
        Some("Grupo: —; kind: —; escopo: —; versões: —")
    );
}

#[test]
fn crd_row_bounds_text_scope_and_versions() {
    let detail = |spec: &str| {
        rows(
            Kind::Customresourcedefinitions,
            &format!(r#"[{{"metadata":{{"name":"a","uid":"u"}},"spec":{spec}}}]"#),
        )
        .remove(0)
        .detail
        .unwrap()
    };
    let group_253 = "g".repeat(253);
    assert!(
        detail(&format!(r#"{{"group":"{group_253}"}}"#))
            .starts_with(&format!("Grupo: {group_253};"))
    );
    let kind_63 = "K".repeat(63);
    assert!(
        detail(&format!(r#"{{"names":{{"kind":"{kind_63}"}}}}"#))
            .contains(&format!("kind: {kind_63};"))
    );
    for (group, kind) in [
        ("g".repeat(254), "K".to_string()),
        (String::new(), "K".to_string()),
        ("g\\n".to_string(), "K".to_string()),
        ("g\\u0000".to_string(), "K".to_string()),
        ("g".to_string(), "K".repeat(64)),
        ("g".to_string(), String::new()),
        ("g".to_string(), "K\\t".to_string()),
    ] {
        let text = detail(&format!(
            r#"{{"group":"{group}","names":{{"kind":"{kind}"}}}}"#
        ));
        assert_eq!(
            text.starts_with("Grupo: —;"),
            group != "g",
            "{group:?}/{kind:?}: {text}"
        );
        assert_eq!(
            text.contains("kind: —;"),
            kind != "K",
            "{group:?}/{kind:?}: {text}"
        );
    }
    for bad in ["7", "null", "[]", "{}"] {
        assert!(
            detail(&format!(r#"{{"group":{bad},"names":{{"kind":{bad}}}}}"#))
                .starts_with("Grupo: —; kind: —;"),
            "{bad}"
        );
    }

    // Only the two declared scopes are accepted; anything else is "—".
    for (scope, shown) in [
        (r#""Namespaced""#, "Namespaced"),
        (r#""Cluster""#, "Cluster"),
        (r#""namespaced""#, "—"),
        (r#""Other""#, "—"),
        (r#""""#, "—"),
        ("1", "—"),
        ("null", "—"),
    ] {
        assert!(
            detail(&format!(r#"{{"scope":{scope}}}"#)).contains(&format!("escopo: {shown};")),
            "{scope}"
        );
    }

    // Version flags: only boolean true/false are honored.
    let versions = |list: &str| {
        detail(&format!(r#"{{"versions":{list}}}"#))
            .rsplit_once("versões: ")
            .unwrap()
            .1
            .to_string()
    };
    assert_eq!(versions(r#"[{"name":"v1"}]"#), "v1");
    assert_eq!(versions(r#"[{"name":"v1","served":true}]"#), "v1 (servida)");
    assert_eq!(
        versions(r#"[{"name":"v1","served":false,"storage":true,"deprecated":false}]"#),
        "v1 (não servida, armazenada)"
    );
    assert_eq!(
        versions(r#"[{"name":"v1","served":"true","storage":1,"deprecated":null}]"#),
        "v1"
    );
    // Invalid or missing names, and non-object entries, degrade to "—" in place.
    assert_eq!(
        versions(
            r#"[{"served":true},{"name":""},{"name":"v1\n"},{"name":7},"v1",null,{"name":"ok"}]"#
        ),
        "—; —; —; —; —; —; ok"
    );
    assert_eq!(
        versions(&format!(r#"[{{"name":"{}"}}]"#, "v".repeat(64))),
        "—"
    );
    assert_eq!(
        versions(&format!(r#"[{{"name":"{}"}}]"#, "v".repeat(63))),
        "v".repeat(63)
    );
    for bad in ["[]", "null", "{}", r#""v1""#, "7"] {
        assert_eq!(versions(bad), "—", "{bad}");
    }
    // Eight versions are named; the rest are only counted.
    let many = |count: usize| {
        let list = (1..=count)
            .map(|n| format!(r#"{{"name":"v{n}"}}"#))
            .collect::<Vec<_>>()
            .join(",");
        versions(&format!("[{list}]"))
    };
    assert_eq!(many(8), "v1; v2; v3; v4; v5; v6; v7; v8");
    assert_eq!(many(9), "v1; v2; v3; v4; v5; v6; v7; v8; +1");
    assert_eq!(many(40), "v1; v2; v3; v4; v5; v6; v7; v8; +32");
}

#[test]
fn crd_fields_do_not_change_other_rows() {
    let item = r#"{"metadata":{"name":"a","uid":"u"},"spec":{"group":"example.com","scope":"Cluster","names":{"kind":"Widget"},"versions":[{"name":"v1","served":true}]},"status":{"conditions":[{"type":"Established","status":"True"}]}}"#;
    for kind in [
        Kind::Namespaces,
        Kind::Nodes,
        Kind::Storageclasses,
        Kind::Clusterroles,
        Kind::Configmaps,
        Kind::Events,
    ] {
        let row = rows(kind, &format!("[{item}]")).remove(0);
        assert!(
            row.detail
                .as_deref()
                .is_none_or(|d| !d.contains("Grupo:") && !d.contains("versões")),
            "{kind:?}"
        );
        assert_ne!(row.status.as_deref(), Some("Estabelecido"), "{kind:?}");
    }
    let event = rows(Kind::Events, &format!("[{item}]")).remove(0);
    assert_eq!(
        event.detail.as_deref(),
        Some("Motivo: —; objeto: —; ocorrências: —; última: —")
    );
}

/// The cluster-scoped classes of the catalog added after the first 27 kinds: plural, API group,
/// kind name and the fixture that Rust and Node share.
const CLUSTER_CLASSES: [(Kind, &str, &str, &str); 12] = [
    (
        Kind::Ingressclasses,
        "ingressclasses",
        "networking.k8s.io",
        "IngressClass",
    ),
    (
        Kind::Priorityclasses,
        "priorityclasses",
        "scheduling.k8s.io",
        "PriorityClass",
    ),
    (
        Kind::Runtimeclasses,
        "runtimeclasses",
        "node.k8s.io",
        "RuntimeClass",
    ),
    (
        Kind::Csidrivers,
        "csidrivers",
        "storage.k8s.io",
        "CSIDriver",
    ),
    (Kind::Csinodes, "csinodes", "storage.k8s.io", "CSINode"),
    (
        Kind::Volumeattachments,
        "volumeattachments",
        "storage.k8s.io",
        "VolumeAttachment",
    ),
    (
        Kind::Volumeattributesclasses,
        "volumeattributesclasses",
        "storage.k8s.io",
        "VolumeAttributesClass",
    ),
    (
        Kind::Certificatesigningrequests,
        "certificatesigningrequests",
        "certificates.k8s.io",
        "CertificateSigningRequest",
    ),
    (
        Kind::Validatingwebhookconfigurations,
        "validatingwebhookconfigurations",
        "admissionregistration.k8s.io",
        "ValidatingWebhookConfiguration",
    ),
    (
        Kind::Mutatingwebhookconfigurations,
        "mutatingwebhookconfigurations",
        "admissionregistration.k8s.io",
        "MutatingWebhookConfiguration",
    ),
    (
        Kind::Validatingadmissionpolicies,
        "validatingadmissionpolicies",
        "admissionregistration.k8s.io",
        "ValidatingAdmissionPolicy",
    ),
    (
        Kind::Validatingadmissionpolicybindings,
        "validatingadmissionpolicybindings",
        "admissionregistration.k8s.io",
        "ValidatingAdmissionPolicyBinding",
    ),
];

fn cluster_class_fixtures() -> Value {
    serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/cluster-class-lists.json"
    ))
    .unwrap()
}

#[test]
fn cluster_class_kinds_pin_their_api_and_are_cluster_scoped() {
    for (kind, plural, group, kind_name) in CLUSTER_CLASSES {
        assert_eq!(Kind::parse(plural), Ok(kind), "{plural}");
        assert_eq!(kind.plural(), plural);
        let gvk = kind.gvk();
        assert_eq!(
            (&*gvk.group, &*gvk.version, &*gvk.kind),
            (group, "v1", kind_name),
            "{plural}"
        );
        assert!(kind.cluster_scoped(), "{plural}");
        // The wire name is the lowercase plural, nothing else is accepted.
        assert_eq!(
            serde_json::to_value(kind).unwrap(),
            serde_json::json!(plural)
        );
        for wrong in [
            plural.to_uppercase(),
            format!("{plural}/x"),
            format!(" {plural}"),
        ] {
            assert!(Kind::parse(&wrong).is_err(), "{wrong:?}");
        }
    }
}

#[test]
fn cluster_class_wire_contract_matches_the_shared_fixture() {
    let fixtures = cluster_class_fixtures();
    for (kind, plural, _, _) in CLUSTER_CLASSES {
        let fixture = &fixtures[plural];
        let request: ListResourcesRequest =
            serde_json::from_value(fixture["request"].clone()).unwrap();
        assert_eq!(request.kind, kind);
        assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
        let listed = rows_from_list(
            request.kind,
            &request.contexts[0],
            &serde_json::json!({ "items": fixture["items"] }),
            NOW,
        )
        .unwrap();
        let results = vec![
            context_result(
                request.contexts[0].clone(),
                Ok(ListOutcome {
                    rows: listed,
                    partial: false,
                    continuation: None,
                }),
            ),
            context_result(
                request.contexts[1].clone(),
                Err(Failure::denied(format!(
                    "Sem permissão para listar {plural}."
                ))),
            ),
        ];
        let wire = serde_json::to_value(results).unwrap();
        assert_eq!(wire, fixture["response"], "{plural}");
        // Whatever the object carries beyond the summary never reaches the screen.
        let text = wire.to_string();
        for private in [
            "private-ns",
            "private-description",
            "private-label",
            "250m",
            "private-audience",
            "i-private",
            "topology.ebs",
            "private-throughput",
            "private-csr-request",
            "private-requester-uid",
            "private-group",
            "private-extra",
            "private-condition-message",
            "private-certificate",
            "private-webhook",
            "private-url",
            "private-ca-bundle",
            "private-svc",
            "private-path",
            "private-selector",
            "private-param-name",
            "private-cel",
            "private-message",
            "private-variable",
            "private-audit",
            "private-object",
            "private-resource",
            "private-condition",
            "ignored",
        ] {
            assert!(!text.contains(private), "{plural} leaked {private}");
        }
    }
}

#[test]
fn cluster_class_rows_ignore_namespaces_and_need_a_complete_identity_to_be_selectable() {
    for (kind, plural, group, _) in CLUSTER_CLASSES {
        let one = |item: &str| rows(kind, &format!("[{item}]")).remove(0);
        // A namespace in the metadata is never trusted: these kinds do not have one.
        let row = one(r#"{"metadata":{"name":"a","namespace":"team-a","uid":"u"}}"#);
        assert_eq!(row.namespace, None, "{plural}");
        let reference = row.reference.as_ref().unwrap();
        assert_eq!(
            (
                &*reference.connection_id,
                &*reference.group,
                &*reference.version,
                &*reference.resource,
                reference.namespace.as_deref(),
                &*reference.name,
                &*reference.uid,
            ),
            ("connection-a", group, "v1", plural, None, "a", "u"),
            "{plural}"
        );
        assert_eq!(row.age_seconds, None);
        // No name, no UID or an empty one: shown, but not an addressable object.
        for item in [
            r#"{"metadata":{"uid":"u"}}"#,
            r#"{"metadata":{"name":"a"}}"#,
            r#"{"metadata":{"name":"","uid":"u"}}"#,
            r#"{"metadata":{"name":"a","uid":""}}"#,
            r#"{}"#,
        ] {
            assert!(one(item).reference.is_none(), "{plural} {item}");
        }
        // The age comes from the creation time only.
        let aged = one(
            r#"{"metadata":{"name":"a","uid":"u","creationTimestamp":"2026-10-21T11:00:00Z"}}"#,
        );
        assert_eq!(aged.age_seconds, Some(3600), "{plural}");
        // A connection without an ID never produces a reference.
        let anonymous = rows_from_list(
            kind,
            "",
            &json(r#"{"items":[{"metadata":{"name":"a","uid":"u"}}]}"#),
            NOW,
        )
        .unwrap();
        assert!(anonymous[0].reference.is_none(), "{plural}");
        // A list without items is an error, not an empty list.
        assert!(rows_from_list(kind, "connection-a", &json(r#"{"kind":"List"}"#), NOW).is_err());
        assert!(rows_from_list(kind, "connection-a", &json(r#"{"items":{}}"#), NOW).is_err());
        assert!(
            rows(kind, "[]").is_empty(),
            "an empty list is an empty answer: {plural}"
        );
    }
}

#[test]
fn cluster_class_rows_survive_hostile_items_without_panicking_or_inventing_data() {
    let hostile = r#"[null,1,"x",true,[],{},{"metadata":null},{"metadata":[]},{"metadata":{"name":3,"uid":4}},{"spec":"x","status":7,"parameters":[],"scheduling":3,"overhead":[]}]"#;
    for (kind, plural, _, _) in CLUSTER_CLASSES {
        let listed = rows(kind, hostile);
        assert_eq!(listed.len(), 10, "{plural}");
        for row in &listed {
            assert!(row.reference.is_none(), "{plural}");
            assert_eq!(row.namespace, None);
            assert_eq!((row.ready.as_ref(), row.restarts), (None, None));
        }
    }
}

#[test]
fn ingressclass_row_reports_the_default_marker_controller_and_parameters_reference() {
    let one = |item: &str| rows(Kind::Ingressclasses, &format!("[{item}]")).remove(0);
    let bare = one(r#"{"metadata":{"name":"a","uid":"u"}}"#);
    assert_eq!(bare.status.as_deref(), Some("Não"));
    assert_eq!(
        bare.detail.as_deref(),
        Some("Controlador: —; parâmetros: não declarados")
    );
    let marked = |annotations: &str| {
        one(&format!(
            r#"{{"metadata":{{"name":"a","uid":"u","annotations":{annotations}}}}}"#
        ))
        .status
    };
    let key = "ingressclass.kubernetes.io/is-default-class";
    assert_eq!(
        marked(&format!(r#"{{"{key}":"true"}}"#)).as_deref(),
        Some("Sim")
    );
    assert_eq!(
        marked(&format!(r#"{{"{key}":"false"}}"#)).as_deref(),
        Some("Não")
    );
    assert_eq!(marked(r#"{"other":"true"}"#).as_deref(), Some("Não"));
    // Only the real annotation counts, and only with the exact text.
    for wrong in [
        format!(r#"{{"{key}":"yes"}}"#),
        format!(r#"{{"{key}":"True"}}"#),
        format!(r#"{{"{key}":""}}"#),
        format!(r#"{{"{key}":true}}"#),
        format!(r#"{{"{key}":null}}"#),
    ] {
        assert_eq!(marked(&wrong), None, "{wrong}");
    }
    // The storage annotation of StorageClass says nothing about an IngressClass.
    assert_eq!(
        marked(r#"{"storageclass.kubernetes.io/is-default-class":"true"}"#).as_deref(),
        Some("Não")
    );
    let described = |spec: &str| {
        one(&format!(
            r#"{{"metadata":{{"name":"a","uid":"u"}},"spec":{spec}}}"#
        ))
        .detail
        .unwrap()
    };
    assert_eq!(
        described(r#"{"controller":"example.com/c","parameters":null}"#),
        "Controlador: example.com/c; parâmetros: não declarados"
    );
    for bad in [
        r#"{"controller":3,"parameters":"x"}"#,
        r#"{"controller":"","parameters":{"kind":"K"}}"#,
        r#"{"parameters":{"name":"n"}}"#,
        r#"{"parameters":{"kind":"","name":"n"}}"#,
        r#"{"parameters":{"kind":1,"name":"n"}}"#,
        r#"{"parameters":[]}"#,
    ] {
        assert_eq!(described(bad), "Controlador: —; parâmetros: —", "{bad}");
    }
}

#[test]
fn priorityclass_row_reports_the_value_and_declared_flags_without_the_description() {
    let one = |item: &str| rows(Kind::Priorityclasses, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"a","uid":"u"},"value":-10,"globalDefault":true,"preemptionPolicy":"PreemptLowerPriority","description":"private-description"}"#,
    );
    assert_eq!(full.status.as_deref(), Some("-10"));
    assert_eq!(
        full.detail.as_deref(),
        Some("Padrão global: Sim; preempção: PreemptLowerPriority")
    );
    assert!(
        !serde_json::to_string(&full)
            .unwrap()
            .contains("private-description")
    );
    // The API omits a false `globalDefault`, so absence is "Não"; the policy is only reported.
    let bare = one(r#"{"metadata":{"name":"a","uid":"u"}}"#);
    assert_eq!(bare.status, None);
    assert_eq!(
        bare.detail.as_deref(),
        Some("Padrão global: Não; preempção: não informada")
    );
    for (value, shown) in [
        ("0", Some("0")),
        ("2000000000", Some("2000000000")),
        ("-2147483648", Some("-2147483648")),
        ("1.5", None),
        (r#""1""#, None),
        ("null", None),
        ("true", None),
        ("18446744073709551615", None),
    ] {
        let row = one(&format!(
            r#"{{"metadata":{{"name":"a","uid":"u"}},"value":{value}}}"#
        ));
        assert_eq!(row.status.as_deref(), shown, "{value}");
    }
    let bad =
        one(r#"{"metadata":{"name":"a","uid":"u"},"globalDefault":"yes","preemptionPolicy":3}"#);
    assert_eq!(
        bad.detail.as_deref(),
        Some("Padrão global: —; preempção: —")
    );
    let empty = one(r#"{"metadata":{"name":"a","uid":"u"},"preemptionPolicy":""}"#);
    assert_eq!(
        empty.detail.as_deref(),
        Some("Padrão global: Não; preempção: —")
    );
}

#[test]
fn runtimeclass_row_reports_the_handler_and_counts_only() {
    let one = |item: &str| rows(Kind::Runtimeclasses, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"a","uid":"u"},"handler":"runsc","overhead":{"podFixed":{"cpu":"250m"}},"scheduling":{"nodeSelector":{"a":"private-label","b":"c"},"tolerations":[{"key":"x"}]}}"#,
    );
    assert_eq!(full.status.as_deref(), Some("runsc"));
    assert_eq!(
        full.detail.as_deref(),
        Some("Overhead: declarado; nodeSelector: 2; tolerations: 1")
    );
    let wire = serde_json::to_string(&full).unwrap();
    assert!(!wire.contains("private-label") && !wire.contains("250m"));
    let bare = one(r#"{"metadata":{"name":"a","uid":"u"}}"#);
    assert_eq!(bare.status, None);
    assert_eq!(
        bare.detail.as_deref(),
        Some("Overhead: não declarado; nodeSelector: 0; tolerations: 0")
    );
    let empty = one(
        r#"{"metadata":{"name":"a","uid":"u"},"handler":"","overhead":{"podFixed":{}},"scheduling":{"nodeSelector":{},"tolerations":[]}}"#,
    );
    assert_eq!(empty.status, None);
    assert_eq!(
        empty.detail.as_deref(),
        Some("Overhead: não declarado; nodeSelector: 0; tolerations: 0")
    );
    // A map where a list belongs (and the other way round) is not counted.
    let bad = one(
        r#"{"metadata":{"name":"a","uid":"u"},"handler":3,"overhead":{"podFixed":"x"},"scheduling":{"nodeSelector":[1],"tolerations":{"a":1}}}"#,
    );
    assert_eq!(bad.status, None);
    assert_eq!(
        bad.detail.as_deref(),
        Some("Overhead: —; nodeSelector: —; tolerations: —")
    );
}

#[test]
fn csidriver_row_reports_declared_capabilities_and_never_the_token_requests() {
    let one = |item: &str| rows(Kind::Csidrivers, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"a","uid":"u"},"spec":{"attachRequired":false,"podInfoOnMount":true,"storageCapacity":false,"fsGroupPolicy":"ReadWriteOnceWithFSType","volumeLifecycleModes":["Ephemeral"],"tokenRequests":[{"audience":"private-audience"}],"seLinuxMount":true}}"#,
    );
    assert_eq!(full.status.as_deref(), Some("Não"));
    assert_eq!(
        full.detail.as_deref(),
        Some(
            "Informações do Pod: Sim; capacidade: Não; fsGroupPolicy: ReadWriteOnceWithFSType; modos: Ephemeral"
        )
    );
    assert!(
        !serde_json::to_string(&full)
            .unwrap()
            .contains("private-audience")
    );
    let bare = one(r#"{"metadata":{"name":"a","uid":"u"}}"#);
    assert_eq!(bare.status.as_deref(), Some("não informado"));
    assert_eq!(
        bare.detail.as_deref(),
        Some(
            "Informações do Pod: não informado; capacidade: não informado; fsGroupPolicy: não informada; modos: não informados"
        )
    );
    let empty = one(r#"{"metadata":{"name":"a","uid":"u"},"spec":{"volumeLifecycleModes":[]}}"#);
    assert!(
        empty
            .detail
            .as_deref()
            .unwrap()
            .ends_with("modos: não informados")
    );
    let bad = one(
        r#"{"metadata":{"name":"a","uid":"u"},"spec":{"attachRequired":"yes","podInfoOnMount":1,"storageCapacity":"x","fsGroupPolicy":5,"volumeLifecycleModes":["Persistent",2]}}"#,
    );
    assert_eq!(bad.status, None);
    assert_eq!(
        bad.detail.as_deref(),
        Some("Informações do Pod: —; capacidade: —; fsGroupPolicy: —; modos: —")
    );
    // Overlong or empty names are not shown; the summary stays bounded.
    let long = "x".repeat(65);
    let huge = one(&format!(
        r#"{{"metadata":{{"name":"a","uid":"u"}},"spec":{{"fsGroupPolicy":"{long}","volumeLifecycleModes":["{long}"]}}}}"#
    ));
    assert!(huge.detail.as_deref().unwrap().len() < 200);
    assert!(
        huge.detail
            .as_deref()
            .unwrap()
            .contains("fsGroupPolicy: —; modos: —")
    );
}

#[test]
fn csinode_row_counts_drivers_and_names_at_most_five_without_node_ids() {
    let one = |item: &str| rows(Kind::Csinodes, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"node-1","uid":"u"},"spec":{"drivers":[{"name":"a.csi","nodeID":"i-private","topologyKeys":["zone"],"allocatable":{"count":3}},{"name":"b.csi","nodeID":"i-private-2"}]}}"#,
    );
    assert_eq!(full.status.as_deref(), Some("2"));
    assert_eq!(full.detail.as_deref(), Some("Drivers: a.csi, b.csi"));
    assert!(!serde_json::to_string(&full).unwrap().contains("i-private"));
    for none in [
        r#"{"metadata":{"name":"n","uid":"u"}}"#,
        r#"{"metadata":{"name":"n","uid":"u"},"spec":{"drivers":null}}"#,
        r#"{"metadata":{"name":"n","uid":"u"},"spec":{"drivers":[]}}"#,
    ] {
        let row = one(none);
        assert_eq!(row.status.as_deref(), Some("0"), "{none}");
        assert_eq!(row.detail.as_deref(), Some("Drivers: nenhum driver"));
    }
    let many = |count: usize| {
        let drivers = (1..=count)
            .map(|n| format!(r#"{{"name":"d{n}.csi"}}"#))
            .collect::<Vec<_>>()
            .join(",");
        one(&format!(
            r#"{{"metadata":{{"name":"n","uid":"u"}},"spec":{{"drivers":[{drivers}]}}}}"#
        ))
    };
    assert_eq!(
        many(5).detail.as_deref(),
        Some("Drivers: d1.csi, d2.csi, d3.csi, d4.csi, d5.csi")
    );
    let six = many(6);
    assert_eq!(six.status.as_deref(), Some("6"));
    assert_eq!(
        six.detail.as_deref(),
        Some("Drivers: d1.csi, d2.csi, d3.csi, d4.csi, d5.csi, +1")
    );
    assert_eq!(many(40).status.as_deref(), Some("40"));
    assert!(many(40).detail.as_deref().unwrap().ends_with(", +35"));
    // A driver without a usable name still counts; its name is unknown.
    let unnamed = one(
        r#"{"metadata":{"name":"n","uid":"u"},"spec":{"drivers":[{},{"name":""},{"name":7},{"name":"ok.csi"}]}}"#,
    );
    assert_eq!(unnamed.status.as_deref(), Some("4"));
    assert_eq!(unnamed.detail.as_deref(), Some("Drivers: —, —, —, ok.csi"));
    for bad in [r#""x""#, "{}", "[1]", r#"[null]"#, r#"["a"]"#, "7"] {
        let row = one(&format!(
            r#"{{"metadata":{{"name":"n","uid":"u"}},"spec":{{"drivers":{bad}}}}}"#
        ));
        assert_eq!(row.status, None, "{bad}");
        assert_eq!(row.detail.as_deref(), Some("Drivers: —"), "{bad}");
    }
}

#[test]
fn volumeattachment_row_reports_state_and_only_whether_an_error_exists() {
    let one = |item: &str| rows(Kind::Volumeattachments, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"a","uid":"u"},"spec":{"attacher":"ebs.csi.aws.com","nodeName":"node-1","source":{"persistentVolumeName":"pv-1"}},"status":{"attached":true}}"#,
    );
    assert_eq!(full.status.as_deref(), Some("Sim"));
    assert_eq!(
        full.detail.as_deref(),
        Some("Attacher: ebs.csi.aws.com; nó: node-1; volume: pv-1; erro: Não")
    );
    for field in ["attachError", "detachError"] {
        let failed = one(&format!(
            r#"{{"metadata":{{"name":"a","uid":"u"}},"spec":{{"attacher":"x","nodeName":"n","source":{{"persistentVolumeName":"pv"}}}},"status":{{"attached":false,"{field}":{{"message":"private-error https://private.invalid","time":"2026-10-21T11:00:00Z"}}}}}}"#
        ));
        assert_eq!(failed.status.as_deref(), Some("Não"), "{field}");
        assert_eq!(
            failed.detail.as_deref(),
            Some("Attacher: x; nó: n; volume: pv; erro: Sim"),
            "{field}"
        );
        let wire = serde_json::to_string(&failed).unwrap();
        assert!(!wire.contains("private-error") && !wire.contains("private.invalid"));
    }
    let inline = one(
        r#"{"metadata":{"name":"a","uid":"u"},"spec":{"attacher":"x","nodeName":"n","source":{"inlineVolumeSpec":{"nfs":{"server":"private-server.invalid","path":"/private"}}}},"status":{"attached":true}}"#,
    );
    assert_eq!(
        inline.detail.as_deref(),
        Some("Attacher: x; nó: n; volume: inline; erro: Não")
    );
    let wire = serde_json::to_string(&inline).unwrap();
    assert!(!wire.contains("private-server") && !wire.contains("/private"));
    // Not processed yet: no status, no claim to know the outcome.
    let pending = one(
        r#"{"metadata":{"name":"a","uid":"u"},"spec":{"attacher":"x","nodeName":"n","source":{"persistentVolumeName":"pv"}}}"#,
    );
    assert_eq!(pending.status, None);
    let bare = one(r#"{"metadata":{"name":"a","uid":"u"}}"#);
    assert_eq!(bare.status, None);
    assert_eq!(
        bare.detail.as_deref(),
        Some("Attacher: —; nó: —; volume: —; erro: Não")
    );
    let bad = one(
        r#"{"metadata":{"name":"a","uid":"u"},"spec":{"attacher":1,"nodeName":[],"source":{"persistentVolumeName":3,"inlineVolumeSpec":"x"}},"status":{"attached":"true"}}"#,
    );
    assert_eq!(bad.status, None);
    assert_eq!(
        bad.detail.as_deref(),
        Some("Attacher: —; nó: —; volume: —; erro: Não")
    );
}

#[test]
fn volumeattributesclass_row_reports_the_driver_and_counts_parameters_only() {
    let one = |item: &str| rows(Kind::Volumeattributesclasses, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"a","uid":"u"},"driverName":"ebs.csi.aws.com","parameters":{"iops":"16000","throughput":"private-throughput","x":"y"}}"#,
    );
    assert_eq!(full.status.as_deref(), Some("ebs.csi.aws.com"));
    assert_eq!(full.detail.as_deref(), Some("Parâmetros declarados: 3"));
    assert!(
        !serde_json::to_string(&full)
            .unwrap()
            .contains("private-throughput")
    );
    for (item, status, detail) in [
        (
            r#"{"metadata":{"name":"a","uid":"u"}}"#,
            None,
            "Parâmetros declarados: 0",
        ),
        (
            r#"{"metadata":{"name":"a","uid":"u"},"driverName":"","parameters":{}}"#,
            None,
            "Parâmetros declarados: 0",
        ),
        (
            r#"{"metadata":{"name":"a","uid":"u"},"driverName":3,"parameters":[1]}"#,
            None,
            "Parâmetros declarados: —",
        ),
        (
            r#"{"metadata":{"name":"a","uid":"u"},"driverName":"d","parameters":"x"}"#,
            Some("d"),
            "Parâmetros declarados: —",
        ),
    ] {
        let row = one(item);
        assert_eq!(row.status.as_deref(), status, "{item}");
        assert_eq!(row.detail.as_deref(), Some(detail), "{item}");
    }
}

#[test]
fn cluster_class_fields_do_not_leak_into_the_rows_of_other_kinds() {
    // One object that carries the fields of every new class.
    let item = r#"{"metadata":{"name":"a","uid":"u","annotations":{"ingressclass.kubernetes.io/is-default-class":"true"}},"spec":{"controller":"c","attachRequired":true,"drivers":[{"name":"d"}],"source":{"persistentVolumeName":"pv"}},"handler":"h","value":5,"driverName":"d","parameters":{"a":"b"},"status":{"attached":true}}"#;
    for kind in [
        Kind::Namespaces,
        Kind::Nodes,
        Kind::Persistentvolumes,
        Kind::Storageclasses,
        Kind::Clusterroles,
        Kind::Configmaps,
        Kind::Events,
        Kind::Secrets,
    ] {
        let row = rows(kind, &format!("[{item}]")).remove(0);
        let detail = row.detail.unwrap_or_default();
        for word in [
            "Controlador",
            "Padrão global",
            "Overhead",
            "Drivers",
            "Attacher",
            "Parâmetros declarados",
            "Informações do Pod",
        ] {
            assert!(!detail.contains(word), "{kind:?} shows {word}");
        }
    }
    let ingress = rows(Kind::Ingressclasses, &format!("[{item}]")).remove(0);
    assert_eq!(ingress.status.as_deref(), Some("Sim"));
    assert_eq!(
        ingress.detail.as_deref(),
        Some("Controlador: c; parâmetros: não declarados")
    );
}

/// The namespaced kinds added to the catalog after the cluster-scoped classes: plural, API group
/// and kind name. The fixture they share with Node is `namespaced-lists.json`.
const NAMESPACED_KINDS: [(Kind, &str, &str, &str); 4] = [
    (Kind::Leases, "leases", "coordination.k8s.io", "Lease"),
    (Kind::Limitranges, "limitranges", "", "LimitRange"),
    (Kind::Resourcequotas, "resourcequotas", "", "ResourceQuota"),
    (Kind::Podtemplates, "podtemplates", "", "PodTemplate"),
];

#[test]
fn namespaced_kinds_pin_their_api_and_are_namespaced() {
    for (kind, plural, group, kind_name) in NAMESPACED_KINDS {
        assert_eq!(Kind::parse(plural), Ok(kind), "{plural}");
        assert_eq!(kind.plural(), plural);
        let gvk = kind.gvk();
        assert_eq!(
            (&*gvk.group, &*gvk.version, &*gvk.kind),
            (group, "v1", kind_name),
            "{plural}"
        );
        assert!(!kind.cluster_scoped(), "{plural}");
        assert_eq!(
            serde_json::to_value(kind).unwrap(),
            serde_json::json!(plural)
        );
        for wrong in [
            plural.to_uppercase(),
            format!("{plural}/x"),
            format!(" {plural}"),
            plural.trim_end_matches('s').to_string(),
        ] {
            assert!(Kind::parse(&wrong).is_err(), "{wrong:?}");
        }
    }
}

#[test]
fn namespaced_wire_contract_matches_the_shared_fixture() {
    let fixtures: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/namespaced-lists.json"
    ))
    .unwrap();
    for (kind, plural, _, _) in NAMESPACED_KINDS {
        let fixture = &fixtures[plural];
        let request: ListResourcesRequest =
            serde_json::from_value(fixture["request"].clone()).unwrap();
        assert_eq!(request.kind, kind);
        assert_eq!(serde_json::to_value(&request).unwrap(), fixture["request"]);
        let listed = rows_from_list(
            request.kind,
            &request.contexts[0],
            &serde_json::json!({ "items": fixture["items"] }),
            NOW,
        )
        .unwrap();
        let results = vec![
            context_result(
                request.contexts[0].clone(),
                Ok(ListOutcome {
                    rows: listed,
                    partial: false,
                    continuation: None,
                }),
            ),
            context_result(
                request.contexts[1].clone(),
                Err(Failure::denied(format!(
                    "Sem permissão para listar {plural}."
                ))),
            ),
        ];
        let wire = serde_json::to_value(results).unwrap();
        assert_eq!(wire, fixture["response"], "{plural}");
        // Whatever the object carries beyond the summary (commands, arguments, environment,
        // images, secret references, quantities, selectors) never reaches the screen.
        let text = wire.to_string();
        assert!(!text.contains("private"), "{plural} leaked: {text}");
        assert!(!text.contains("DB_PASSWORD") && !text.contains("secretKeyRef"));
    }
}

#[test]
fn namespaced_rows_need_a_namespace_a_name_and_a_uid_to_be_selectable() {
    for (kind, plural, group, _) in NAMESPACED_KINDS {
        let one = |item: &str| rows(kind, &format!("[{item}]")).remove(0);
        let row = one(r#"{"metadata":{"name":"a","namespace":"team-a","uid":"u"}}"#);
        assert_eq!(row.namespace.as_deref(), Some("team-a"), "{plural}");
        let reference = row.reference.as_ref().unwrap();
        assert_eq!(
            (
                &*reference.connection_id,
                &*reference.group,
                &*reference.version,
                &*reference.resource,
                reference.namespace.as_deref(),
                &*reference.name,
                &*reference.uid,
            ),
            (
                "connection-a",
                group,
                "v1",
                plural,
                Some("team-a"),
                "a",
                "u"
            ),
            "{plural}"
        );
        // Without a namespace, a name or a UID (or with an empty one) it is shown, not addressable.
        for item in [
            r#"{"metadata":{"name":"a","uid":"u"}}"#,
            r#"{"metadata":{"name":"a","namespace":"","uid":"u"}}"#,
            r#"{"metadata":{"namespace":"team-a","uid":"u"}}"#,
            r#"{"metadata":{"name":"","namespace":"team-a","uid":"u"}}"#,
            r#"{"metadata":{"name":"a","namespace":"team-a"}}"#,
            r#"{"metadata":{"name":"a","namespace":"team-a","uid":""}}"#,
            r#"{}"#,
        ] {
            assert!(one(item).reference.is_none(), "{plural} {item}");
        }
        let aged = one(
            r#"{"metadata":{"name":"a","namespace":"team-a","uid":"u","creationTimestamp":"2026-10-21T11:00:00Z"}}"#,
        );
        assert_eq!(aged.age_seconds, Some(3600), "{plural}");
        let anonymous = rows_from_list(
            kind,
            "",
            &json(r#"{"items":[{"metadata":{"name":"a","namespace":"team-a","uid":"u"}}]}"#),
            NOW,
        )
        .unwrap();
        assert!(anonymous[0].reference.is_none(), "{plural}");
        assert!(rows_from_list(kind, "connection-a", &json(r#"{"kind":"List"}"#), NOW).is_err());
        assert!(rows_from_list(kind, "connection-a", &json(r#"{"items":{}}"#), NOW).is_err());
        assert!(
            rows(kind, "[]").is_empty(),
            "an empty list is an empty answer: {plural}"
        );
    }
}

#[test]
fn namespaced_rows_survive_hostile_items_without_panicking_or_inventing_data() {
    let hostile = r#"[null,1,"x",true,[],{},{"metadata":null},{"metadata":[]},{"metadata":{"name":3,"uid":4}},{"spec":"x","status":7,"template":3,"limits":[]}]"#;
    for (kind, plural, _, _) in NAMESPACED_KINDS {
        let listed = rows(kind, hostile);
        assert_eq!(listed.len(), 10, "{plural}");
        for row in &listed {
            assert!(row.reference.is_none(), "{plural}");
            assert_eq!((row.ready.as_ref(), row.restarts), (None, None));
        }
    }
}

#[test]
fn lease_row_reports_holder_duration_transitions_and_a_validated_renewal() {
    let one = |spec: &str| {
        rows(
            Kind::Leases,
            &format!(r#"[{{"metadata":{{"name":"a","namespace":"n","uid":"u"}},"spec":{spec}}}]"#),
        )
        .remove(0)
    };
    let bare = rows(
        Kind::Leases,
        r#"[{"metadata":{"name":"a","namespace":"n","uid":"u"}}]"#,
    )
    .remove(0);
    assert_eq!(bare.status.as_deref(), Some("sem titular"));
    assert_eq!(
        bare.detail.as_deref(),
        Some("Duração: não informada; transições: 0; renovada: não informada")
    );
    // A released lease has no holder; anything but a short single-line string is not a holder.
    assert_eq!(
        one(r#"{"holderIdentity":""}"#).status.as_deref(),
        Some("sem titular")
    );
    assert_eq!(
        one(r#"{"holderIdentity":null}"#).status.as_deref(),
        Some("sem titular")
    );
    assert_eq!(
        one(r#"{"holderIdentity":"node-1_x"}"#).status.as_deref(),
        Some("node-1_x")
    );
    for bad in [
        "3".to_string(),
        r#"["a"]"#.to_string(),
        r#""a\nb""#.to_string(),
        format!(r#""{}""#, "h".repeat(254)),
    ] {
        assert_eq!(
            one(&format!(r#"{{"holderIdentity":{bad}}}"#)).status,
            None,
            "{bad}"
        );
    }
    assert_eq!(
        one(&format!(r#"{{"holderIdentity":"{}"}}"#, "h".repeat(253))).status,
        Some("h".repeat(253))
    );
    let detail = |spec: &str| one(spec).detail.unwrap();
    for (spec, expected) in [
        (
            r#"{"leaseDurationSeconds":15}"#,
            "Duração: 15 s; transições: 0; renovada: não informada",
        ),
        (
            r#"{"leaseDurationSeconds":0,"leaseTransitions":0}"#,
            "Duração: 0 s; transições: 0; renovada: não informada",
        ),
        (
            r#"{"leaseDurationSeconds":null,"leaseTransitions":null,"renewTime":null}"#,
            "Duração: não informada; transições: 0; renovada: não informada",
        ),
        (
            r#"{"leaseDurationSeconds":"15","leaseTransitions":"3"}"#,
            "Duração: —; transições: —; renovada: não informada",
        ),
        (
            r#"{"leaseDurationSeconds":-1,"leaseTransitions":1.5}"#,
            "Duração: —; transições: —; renovada: não informada",
        ),
        (
            r#"{"leaseDurationSeconds":[15],"leaseTransitions":{}}"#,
            "Duração: —; transições: —; renovada: não informada",
        ),
        (
            r#"{"leaseTransitions":3}"#,
            "Duração: não informada; transições: 3; renovada: não informada",
        ),
        (
            r#"{"renewTime":"2026-11-14T10:00:00Z"}"#,
            "Duração: não informada; transições: 0; renovada: 2026-11-14T10:00:00Z",
        ),
        (
            r#"{"renewTime":"2026-11-14T10:00:00.5Z"}"#,
            "Duração: não informada; transições: 0; renovada: 2026-11-14T10:00:00Z",
        ),
        (
            r#"{"renewTime":"2026-11-14T10:00:00.123456789Z"}"#,
            "Duração: não informada; transições: 0; renovada: 2026-11-14T10:00:00Z",
        ),
    ] {
        assert_eq!(detail(spec), expected, "{spec}");
    }
    // A renewal that is not a real UTC timestamp is not shown, whatever it says.
    for bad in [
        r#""yesterday""#,
        "5",
        "true",
        r#""2026-13-14T10:00:00Z""#,
        r#""2026-11-14T10:00:00.Z""#,
        r#""2026-11-14T10:00:00.1234567890Z""#,
        r#""2026-11-14T10:00:00.12x""#,
        r#""2026-11-14T10:00:00+03:00""#,
        r#""2026-11-14 10:00:00Z""#,
        r#""private\nvalue""#,
    ] {
        assert!(
            detail(&format!(r#"{{"renewTime":{bad}}}"#)).ends_with("renovada: —"),
            "{bad}"
        );
    }
    // The acquire time and the preferred holder of a leader election stay in the YAML.
    let text = detail(r#"{"acquireTime":"private-acquire","preferredHolder":"private-holder"}"#);
    assert!(!text.contains("private"));
    // A spec that is not an object gives a row that says nothing.
    for spec in ["\"x\"", "3", "[]", "null"] {
        assert_eq!(
            detail(spec),
            "Duração: não informada; transições: 0; renovada: não informada",
            "{spec}"
        );
    }
}

#[test]
fn limitrange_row_reports_types_and_declared_fields_without_quantities() {
    let one = |spec: &str| {
        rows(
            Kind::Limitranges,
            &format!(r#"[{{"metadata":{{"name":"a","namespace":"n","uid":"u"}},"spec":{spec}}}]"#),
        )
        .remove(0)
    };
    for spec in [r#"{}"#, r#"{"limits":null}"#, r#"{"limits":[]}"#, "null"] {
        let row = one(spec);
        assert_eq!(row.status.as_deref(), Some("0"), "{spec}");
        assert_eq!(
            row.detail.as_deref(),
            Some("Tipos: —; campos declarados: —"),
            "{spec}"
        );
    }
    let row = one(
        r#"{"limits":[{"type":"Container","default":{"cpu":"private-1"},"max":{"memory":"private-2"}},{"type":"Container","min":{"cpu":"private-3"}},{"type":"Pod","maxLimitRequestRatio":{"cpu":"private-4"}},{"type":"PersistentVolumeClaim","defaultRequest":{"storage":"private-5"}}]}"#,
    );
    assert_eq!(row.status.as_deref(), Some("4"));
    assert_eq!(
        row.detail.as_deref(),
        Some(
            "Tipos: Container, Pod, PersistentVolumeClaim; campos declarados: default, defaultRequest, max, min, maxLimitRequestRatio"
        )
    );
    assert!(!format!("{row:?}").contains("private"));
    // Empty or mistyped constraint maps do not count as declared; a missing or hostile type is "—".
    let row = one(
        r#"{"limits":[{"type":"Container","max":{},"min":"1","default":null,"defaultRequest":[]},{"type":3},{"type":"a\nb"},{},{"type":""}]}"#,
    );
    assert_eq!(row.status.as_deref(), Some("5"));
    assert_eq!(
        row.detail.as_deref(),
        Some("Tipos: Container, —; campos declarados: —")
    );
    // Five types are named; the rest are only counted.
    let types = |count: usize| {
        let list = (1..=count)
            .map(|n| format!(r#"{{"type":"T{n}"}}"#))
            .collect::<Vec<_>>()
            .join(",");
        one(&format!(r#"{{"limits":[{list}]}}"#)).detail.unwrap()
    };
    assert_eq!(types(5), "Tipos: T1, T2, T3, T4, T5; campos declarados: —");
    assert_eq!(
        types(6),
        "Tipos: T1, T2, T3, T4, T5, +1; campos declarados: —"
    );
    assert_eq!(
        types(30),
        "Tipos: T1, T2, T3, T4, T5, +25; campos declarados: —"
    );
    // A list that is not a list of objects says "—", never a number.
    for bad in [
        r#"{"limits":"x"}"#,
        r#"{"limits":{}}"#,
        r#"{"limits":[1]}"#,
        r#"{"limits":[{"type":"Pod"},null]}"#,
    ] {
        let row = one(bad);
        assert_eq!(row.status, None, "{bad}");
        assert_eq!(
            row.detail.as_deref(),
            Some("Tipos: —; campos declarados: —"),
            "{bad}"
        );
    }
}

#[test]
fn resourcequota_row_reports_the_usage_as_reported_without_resolving_anything() {
    let one = |body: &str| {
        rows(
            Kind::Resourcequotas,
            &format!(r#"[{{"metadata":{{"name":"a","namespace":"n","uid":"u"}}{body}}}]"#),
        )
        .remove(0)
    };
    for body in [
        "",
        r#","spec":{}"#,
        r#","spec":{"hard":null}"#,
        r#","spec":null"#,
    ] {
        let row = one(body);
        assert_eq!(row.status.as_deref(), Some("0"), "{body}");
        assert_eq!(
            row.detail.as_deref(),
            Some("Uso: —; escopos: nenhum"),
            "{body}"
        );
    }
    let row = one(
        r#","spec":{"hard":{"requests.cpu":"4","pods":"10"},"scopes":["BestEffort","NotTerminating"]},"status":{"used":{"pods":"3","requests.cpu":"1500m"}}"#,
    );
    assert_eq!(row.status.as_deref(), Some("2"));
    assert_eq!(
        row.detail.as_deref(),
        Some("Uso: pods 3/10, requests.cpu 1500m/4; escopos: BestEffort, NotTerminating")
    );
    // No usage reported yet: the limit is shown, the usage is not invented as zero.
    assert_eq!(
        one(r#","spec":{"hard":{"pods":"10"}}"#).detail.as_deref(),
        Some("Uso: pods —/10; escopos: nenhum")
    );
    for used in [r#""x""#, "null", "[]", r#"{"pods":3}"#, r#"{"pods":""}"#] {
        assert_eq!(
            one(&format!(
                r#","spec":{{"hard":{{"pods":"10"}}}},"status":{{"used":{used}}}"#
            ))
            .detail
            .as_deref(),
            Some("Uso: pods —/10; escopos: nenhum"),
            "{used}"
        );
    }
    // A limit or a name that is not a short single-line text is "—" in place, never forwarded.
    let long = "9".repeat(33);
    for hard in [
        r#"{"pods":10}"#.to_string(),
        r#"{"pods":null}"#.to_string(),
        r#"{"pods":""}"#.to_string(),
        r#"{"pods":"1\n2"}"#.to_string(),
        format!(r#"{{"pods":"{long}"}}"#),
        r#"{"a\nb":"1"}"#.to_string(),
        format!(r#"{{"{}":"1"}}"#, "n".repeat(64)),
    ] {
        let row = one(&format!(r#","spec":{{"hard":{hard}}}"#));
        assert_eq!(row.status.as_deref(), Some("1"), "{hard}");
        assert_eq!(
            row.detail.as_deref(),
            Some("Uso: —; escopos: nenhum"),
            "{hard}"
        );
    }
    assert_eq!(
        one(&format!(
            r#","spec":{{"hard":{{"pods":"{}"}}}}"#,
            "9".repeat(32)
        ))
        .detail
        .unwrap(),
        format!("Uso: pods —/{}; escopos: nenhum", "9".repeat(32))
    );
    // Four resources are named, in name order; the rest are only counted.
    let many = |count: usize| {
        let hard = (1..=count)
            .rev()
            .map(|n| format!(r#""r{n}":"{n}""#))
            .collect::<Vec<_>>()
            .join(",");
        let used = (1..=count)
            .map(|n| format!(r#""r{n}":"0""#))
            .collect::<Vec<_>>()
            .join(",");
        one(&format!(
            r#","spec":{{"hard":{{{hard}}}}},"status":{{"used":{{{used}}}}}"#
        ))
    };
    assert_eq!(
        many(4).detail.as_deref(),
        Some("Uso: r1 0/1, r2 0/2, r3 0/3, r4 0/4; escopos: nenhum")
    );
    let five = many(5);
    assert_eq!(five.status.as_deref(), Some("5"));
    assert_eq!(
        five.detail.as_deref(),
        Some("Uso: r1 0/1, r2 0/2, r3 0/3, r4 0/4, +1; escopos: nenhum")
    );
    assert!(many(40).detail.unwrap().contains(", +36;"));
    // Scopes: a short list of plain names or "—"; the selector stays in the YAML.
    let scopes = |list: &str| {
        one(&format!(r#","spec":{{"hard":{{}},"scopes":{list}}}"#))
            .detail
            .unwrap()
    };
    assert_eq!(scopes("[]"), "Uso: —; escopos: nenhum");
    assert_eq!(scopes("null"), "Uso: —; escopos: nenhum");
    assert_eq!(scopes(r#"["Terminating"]"#), "Uso: —; escopos: Terminating");
    for bad in [
        r#""Terminating""#,
        "[1]",
        r#"[""]"#,
        r#"["a\nb"]"#,
        "{}",
        r#"["1","2","3","4","5","6","7","8","9"]"#,
    ] {
        assert_eq!(scopes(bad), "Uso: —; escopos: —", "{bad}");
    }
    let selector = one(
        r#","spec":{"hard":{"pods":"1"},"scopeSelector":{"matchExpressions":[{"scopeName":"PriorityClass","operator":"In","values":["private-class"]}]}}"#,
    );
    assert!(!format!("{selector:?}").contains("private"));
    // A hard that is not a map has no count.
    for bad in [r#""x""#, "[]", "3"] {
        let row = one(&format!(r#","spec":{{"hard":{bad}}}"#));
        assert_eq!(row.status, None, "{bad}");
        assert_eq!(row.detail.as_deref(), Some("Uso: —; escopos: nenhum"));
    }
}

#[test]
fn podtemplate_row_counts_the_template_and_never_carries_commands_or_environment() {
    let one = |template: &str| {
        rows(
            Kind::Podtemplates,
            &format!(
                r#"[{{"metadata":{{"name":"a","namespace":"n","uid":"u"}},"template":{template}}}]"#
            ),
        )
        .remove(0)
    };
    for template in ["{}", r#"{"spec":{}}"#, "null"] {
        let row = one(template);
        assert_eq!(row.status.as_deref(), Some("0"), "{template}");
        assert_eq!(
            row.detail.as_deref(),
            Some("Containers de init: 0; volumes: 0; política de reinício: não informada"),
            "{template}"
        );
    }
    let secret = r#"{"spec":{"containers":[{"name":"app","image":"private-registry.invalid/app:1","command":["private-command"],"args":["--token=private-arg"],"env":[{"name":"DB_PASSWORD","value":"private-env-value"},{"name":"S","valueFrom":{"secretKeyRef":{"name":"private-secret","key":"k"}}}],"envFrom":[{"secretRef":{"name":"private-envfrom"}}]},{"name":"sidecar"}],"initContainers":[{"name":"init","command":["private-init"]}],"volumes":[{"name":"v","secret":{"secretName":"private-volume"}},{"name":"e","emptyDir":{}}],"restartPolicy":"OnFailure","serviceAccountName":"private-sa","imagePullSecrets":[{"name":"private-pull"}]}}"#;
    let row = one(secret);
    assert_eq!(row.status.as_deref(), Some("2"));
    assert_eq!(
        row.detail.as_deref(),
        Some("Containers de init: 1; volumes: 2; política de reinício: OnFailure")
    );
    let text = format!("{row:?}");
    for private in [
        "private",
        "DB_PASSWORD",
        "secretKeyRef",
        "envFrom",
        "--token",
    ] {
        assert!(!text.contains(private), "leaked {private}");
    }
    for policy in ["Always", "OnFailure", "Never"] {
        assert!(
            one(&format!(r#"{{"spec":{{"restartPolicy":"{policy}"}}}}"#))
                .detail
                .unwrap()
                .ends_with(&format!("política de reinício: {policy}"))
        );
    }
    for bad in ["\"Sometimes\"", "\"always\"", "\"\"", "1", "true", "[]"] {
        assert!(
            one(&format!(r#"{{"spec":{{"restartPolicy":{bad}}}}}"#))
                .detail
                .unwrap()
                .ends_with("política de reinício: —"),
            "{bad}"
        );
    }
    // A count that cannot be trusted is "—", and a container list that is not a list has no count.
    let row = one(r#"{"spec":{"containers":"x","initContainers":{},"volumes":3}}"#);
    assert_eq!(row.status, None);
    assert_eq!(
        row.detail.as_deref(),
        Some("Containers de init: —; volumes: —; política de reinício: não informada")
    );
    // The containers of a Pod-shaped object are not the containers of a template.
    let shaped = rows(
        Kind::Podtemplates,
        r#"[{"metadata":{"name":"a","namespace":"n","uid":"u"},"spec":{"containers":[{"name":"a"}],"restartPolicy":"Never"}}]"#,
    )
    .remove(0);
    assert_eq!(shaped.status.as_deref(), Some("0"));
    assert!(shaped.detail.unwrap().ends_with("não informada"));
}

#[test]
fn the_new_namespaced_fields_do_not_change_other_rows() {
    let item = r#"{"metadata":{"name":"a","namespace":"n","uid":"u"},"spec":{"holderIdentity":"h","leaseDurationSeconds":15,"hard":{"pods":"1"},"limits":[{"type":"Pod"}]},"template":{"spec":{"containers":[{"name":"c"}]}}}"#;
    for kind in [
        Kind::Configmaps,
        Kind::Serviceaccounts,
        Kind::Poddisruptionbudgets,
        Kind::Events,
        Kind::Ingressclasses,
        Kind::Storageclasses,
    ] {
        let row = rows(kind, &format!("[{item}]")).remove(0);
        let text = format!("{row:?}");
        for own in [
            "sem titular",
            "Duração",
            "Uso:",
            "Tipos:",
            "Containers de init",
        ] {
            assert!(!text.contains(own), "{kind:?} shows {own}");
        }
    }
    // And a Lease row is not an Event row: the shared timestamp check keeps both honest.
    let event = rows(
        Kind::Events,
        r#"[{"metadata":{"name":"e","namespace":"n","uid":"u"},"lastTimestamp":"2026-11-14T10:00:00Z","eventTime":"2026-11-14T10:00:00.5Z"}]"#,
    )
    .remove(0);
    assert!(
        event
            .detail
            .unwrap()
            .ends_with("última: 2026-11-14T10:00:00Z")
    );
    let fraction = rows(
        Kind::Events,
        r#"[{"metadata":{"name":"e","namespace":"n","uid":"u"},"eventTime":"2026-11-14T10:00:00.5Z"}]"#,
    )
    .remove(0);
    assert!(
        fraction
            .detail
            .unwrap()
            .ends_with("última: 2026-11-14T10:00:00Z")
    );
}

fn csr(extra: &str) -> ResourceRow {
    rows(
        Kind::Certificatesigningrequests,
        &format!(r#"[{{"metadata":{{"name":"a","uid":"u"}}{extra}}}]"#),
    )
    .remove(0)
}

#[test]
fn csr_state_follows_the_conditions_like_kubectl_and_issued_needs_the_certificate() {
    let state = |status: &str| csr(&format!(r#","status":{status}"#)).status;
    let cond = |kinds: &[(&str, &str)]| {
        let list: Vec<String> = kinds
            .iter()
            .map(|(kind, status)| format!(r#"{{"type":"{kind}","status":"{status}"}}"#))
            .collect();
        format!(r#"{{"conditions":[{}]}}"#, list.join(","))
    };
    // No decision yet: nothing, an empty list or a null all read as Pending.
    assert_eq!(csr("").status.as_deref(), Some("Pending"));
    assert_eq!(csr(r#","status":null"#).status.as_deref(), Some("Pending"));
    assert_eq!(state("{}").as_deref(), Some("Pending"));
    assert_eq!(state(r#"{"conditions":null}"#).as_deref(), Some("Pending"));
    assert_eq!(state(r#"{"conditions":[]}"#).as_deref(), Some("Pending"));
    // Each decision, and the precedence when the server reports several.
    for (kinds, expected) in [
        (vec![("Approved", "True")], "Approved"),
        (vec![("Denied", "True")], "Denied"),
        (vec![("Failed", "True")], "Failed"),
        (vec![("Approved", "True"), ("Failed", "True")], "Failed"),
        (vec![("Approved", "True"), ("Denied", "True")], "Denied"),
        (vec![("Failed", "True"), ("Denied", "True")], "Denied"),
        // A condition that is explicitly false is not a decision.
        (vec![("Approved", "False")], "Pending"),
        (vec![("Denied", "False"), ("Approved", "True")], "Approved"),
        // Unknown condition types are ignored.
        (vec![("Revoked", "True")], "Pending"),
    ] {
        assert_eq!(state(&cond(&kinds)).as_deref(), Some(expected), "{kinds:?}");
    }
    // A condition without a status still counts, as in kubectl; one of the wrong shape is skipped.
    assert_eq!(
        state(r#"{"conditions":[{"type":"Approved"}]}"#).as_deref(),
        Some("Approved")
    );
    assert_eq!(
        state(r#"{"conditions":[{"type":7,"status":"True"},null,"x",[]]}"#).as_deref(),
        Some("Pending")
    );
    // Issued only when approved and the certificate is a non-empty string.
    let approved = r#""conditions":[{"type":"Approved","status":"True"}]"#;
    for (certificate, expected) in [
        (r#","certificate":"private""#, "Approved,Issued"),
        (r#","certificate":"""#, "Approved"),
        (r#","certificate":null"#, "Approved"),
        (r#","certificate":5"#, "Approved"),
        ("", "Approved"),
    ] {
        assert_eq!(
            state(&format!("{{{approved}{certificate}}}")).as_deref(),
            Some(expected),
            "{certificate}"
        );
    }
    for kind in ["Denied", "Failed"] {
        assert_eq!(
            state(&format!(
                r#"{{"conditions":[{{"type":"{kind}","status":"True"}}],"certificate":"private"}}"#
            ))
            .as_deref(),
            Some(kind)
        );
    }
    assert_eq!(
        state(r#"{"certificate":"private"}"#).as_deref(),
        Some("Pending")
    );
    // The wrong shape is an unknown state, never a guessed one.
    for status in [
        "7",
        r#""x""#,
        "[]",
        r#"{"conditions":{}}"#,
        r#"{"conditions":"x"}"#,
    ] {
        assert_eq!(state(status), None, "{status}");
    }
}

#[test]
fn csr_row_summarises_declared_fields_and_never_carries_the_request_or_certificate() {
    let full = csr(
        r#","spec":{"request":"private-csr-request","signerName":"kubernetes.io/kube-apiserver-client","username":"jane","uid":"private-requester-uid","groups":["private-group-a","private-group-b","private-group-c"],"extra":{"k":["private-extra"]},"usages":["digital signature","key encipherment","client auth"],"expirationSeconds":86400},"status":{"certificate":"private-certificate","conditions":[{"type":"Approved","status":"True","reason":"private-reason","message":"private-message","lastUpdateTime":"2026-11-14T10:00:00Z"}]}"#,
    );
    assert_eq!(full.status.as_deref(), Some("Approved,Issued"));
    assert_eq!(
        full.detail.as_deref(),
        Some(
            "Signatário: kubernetes.io/kube-apiserver-client; usuário: jane; grupos: 3; usos: digital signature, key encipherment, client auth; validade pedida: 86400 s"
        )
    );
    let wire = serde_json::to_string(&full).unwrap();
    for private in [
        "private-csr-request",
        "private-requester-uid",
        "private-group",
        "private-extra",
        "private-certificate",
        "private-reason",
        "private-message",
    ] {
        assert!(!wire.contains(private), "leaked {private}");
    }
    // Nothing declared: absence is told apart from a value, and no group is invented.
    let bare = csr("");
    assert_eq!(
        bare.detail.as_deref(),
        Some(
            "Signatário: não informado; usuário: não informado; grupos: 0; usos: não informado; validade pedida: não informada"
        )
    );
    let blank = csr(r#","spec":{"usages":[],"groups":[],"expirationSeconds":null}"#);
    assert_eq!(
        blank.detail.as_deref(),
        Some(
            "Signatário: não informado; usuário: não informado; grupos: 0; usos: nenhum; validade pedida: não informada"
        )
    );
    // More than four usages are cut and counted.
    let many =
        csr(r#","spec":{"usages":["a","b","c","d","e","f"],"signerName":"s","username":"u"}"#);
    assert!(
        many.detail
            .as_deref()
            .unwrap()
            .contains("usos: a, b, c, d, +2;"),
        "{:?}",
        many.detail
    );
}

#[test]
fn csr_row_marks_malformed_fields_instead_of_inventing_values() {
    let long = "x".repeat(254);
    let usage = "y".repeat(65);
    for (spec, expected) in [
        (
            r#"{"signerName":3,"username":[],"groups":"x","usages":"x","expirationSeconds":"1h"}"#
                .to_string(),
            "Signatário: —; usuário: —; grupos: —; usos: —; validade pedida: —".to_string(),
        ),
        (
            format!(
                r#"{{"signerName":"{long}","username":"","usages":[1],"expirationSeconds":-5}}"#
            ),
            "Signatário: —; usuário: —; grupos: 0; usos: —; validade pedida: —".to_string(),
        ),
        (
            r#"{"signerName":"a\nb","username":"c\u0000d","usages":["ok",""],"expirationSeconds":1.5}"#
                .to_string(),
            "Signatário: —; usuário: —; grupos: 0; usos: —; validade pedida: —".to_string(),
        ),
        (
            format!(
                r#"{{"signerName":"s","username":"u","usages":["{usage}"],"expirationSeconds":600}}"#
            ),
            "Signatário: s; usuário: u; grupos: 0; usos: —; validade pedida: 600 s".to_string(),
        ),
        (
            r#"{"signerName":"s","username":"u","groups":{"a":1},"usages":["client auth"]}"#
                .to_string(),
            "Signatário: s; usuário: u; grupos: —; usos: client auth; validade pedida: não informada"
                .to_string(),
        ),
    ] {
        let row = csr(&format!(r#","spec":{spec}"#));
        assert_eq!(row.detail.as_deref(), Some(expected.as_str()), "{spec}");
    }
    // A spec that is not an object is read as no spec at all.
    for spec in ["7", r#""x""#, "[]", "null"] {
        let row = csr(&format!(r#","spec":{spec}"#));
        assert_eq!(
            row.detail.as_deref(),
            Some(
                "Signatário: não informado; usuário: não informado; grupos: 0; usos: não informado; validade pedida: não informada"
            ),
            "{spec}"
        );
    }
}

#[test]
fn csr_fields_do_not_leak_into_the_rows_of_other_kinds() {
    let item = r#"{"metadata":{"name":"a","uid":"u"},"spec":{"signerName":"s","username":"u","groups":["g"],"usages":["client auth"],"expirationSeconds":60},"status":{"conditions":[{"type":"Approved","status":"True"}],"certificate":"c"}}"#;
    for kind in [
        Kind::Namespaces,
        Kind::Nodes,
        Kind::Clusterroles,
        Kind::Configmaps,
        Kind::Events,
        Kind::Secrets,
        Kind::Customresourcedefinitions,
        Kind::Leases,
    ] {
        let row = rows(kind, &format!("[{item}]")).remove(0);
        let detail = row.detail.unwrap_or_default();
        for word in ["Signatário", "validade pedida", "usos:"] {
            assert!(!detail.contains(word), "{kind:?} shows {word}");
        }
        for state in ["Approved", "Approved,Issued", "Pending"] {
            assert_ne!(row.status.as_deref(), Some(state), "{kind:?}");
        }
    }
}

const WEBHOOK_CONFIG: &str = r#"{"metadata":{"name":"a","uid":"u"},"webhooks":[
    {"name":"private-name","clientConfig":{"url":"https://private-url.example.com","caBundle":"private-ca-bundle"},
     "rules":[{"operations":["CREATE","UPDATE"],"resources":["private-resource"]},{"operations":["DELETE"]}],
     "failurePolicy":"Fail","matchPolicy":"Equivalent","sideEffects":"None","timeoutSeconds":5,
     "namespaceSelector":{"matchLabels":{"team":"private-selector"}},"objectSelector":{"matchLabels":{"app":"private-object"}},
     "matchConditions":[{"name":"private-condition","expression":"private-cel"}],"admissionReviewVersions":["v1"]},
    {"clientConfig":{"service":{"name":"private-svc","namespace":"private-ns","path":"/private-path"}},
     "rules":[{"operations":["*"]}],"failurePolicy":"Ignore","matchPolicy":"Equivalent","sideEffects":"NoneOnDryRun","timeoutSeconds":10}
]}"#;

#[test]
fn webhook_config_row_summarises_declared_fields_and_never_carries_client_config_or_selectors() {
    let validating = rows(
        Kind::Validatingwebhookconfigurations,
        &format!("[{WEBHOOK_CONFIG}]"),
    )
    .remove(0);
    assert_eq!(validating.status.as_deref(), Some("2"));
    assert_eq!(
        validating.detail.as_deref(),
        Some(
            "failurePolicy: Fail, Ignore; sideEffects: None, NoneOnDryRun; timeout: 5 s, 10 s; matchPolicy: Equivalent; regras: 3; operações: CREATE, UPDATE, DELETE, +1"
        )
    );
    // The mutating kind adds the reinvocation policy, which these webhooks do not declare.
    let mutating = rows(
        Kind::Mutatingwebhookconfigurations,
        &format!("[{WEBHOOK_CONFIG}]"),
    )
    .remove(0);
    assert_eq!(mutating.status.as_deref(), Some("2"));
    assert_eq!(
        mutating.detail.as_deref(),
        Some(
            "failurePolicy: Fail, Ignore; sideEffects: None, NoneOnDryRun; timeout: 5 s, 10 s; matchPolicy: Equivalent; reinvocationPolicy: não informado; regras: 3; operações: CREATE, UPDATE, DELETE, +1"
        )
    );
    for row in [&validating, &mutating] {
        let wire = serde_json::to_string(row).unwrap();
        for private in [
            "private-name",
            "private-url",
            "private-ca-bundle",
            "private-svc",
            "private-ns",
            "private-path",
            "private-resource",
            "private-selector",
            "private-object",
            "private-condition",
            "private-cel",
            "admissionReviewVersions",
        ] {
            assert!(!wire.contains(private), "leaked {private}");
        }
    }
    let reinvoked = rows(
        Kind::Mutatingwebhookconfigurations,
        r#"[{"metadata":{"name":"a","uid":"u"},"webhooks":[{"reinvocationPolicy":"IfNeeded"},{"reinvocationPolicy":"Never"}]}]"#,
    )
    .remove(0);
    assert!(
        reinvoked
            .detail
            .unwrap()
            .contains("reinvocationPolicy: IfNeeded, Never;")
    );
    // The validating kind does not read the reinvocation policy.
    let plain = rows(
        Kind::Validatingwebhookconfigurations,
        r#"[{"metadata":{"name":"a","uid":"u"},"webhooks":[{"reinvocationPolicy":"IfNeeded"}]}]"#,
    )
    .remove(0);
    assert!(!plain.detail.unwrap().contains("reinvocationPolicy"));
}

#[test]
fn webhook_config_row_tells_no_webhooks_from_absent_fields_and_bounds_the_values_it_names() {
    for kind in [
        Kind::Validatingwebhookconfigurations,
        Kind::Mutatingwebhookconfigurations,
    ] {
        let one = |item: &str| rows(kind, &format!("[{item}]")).remove(0);
        // No webhook at all (absent, null or empty) is a count of zero, not an unknown one.
        for item in [
            r#"{"metadata":{"name":"a","uid":"u"}}"#,
            r#"{"metadata":{"name":"a","uid":"u"},"webhooks":null}"#,
            r#"{"metadata":{"name":"a","uid":"u"},"webhooks":[]}"#,
        ] {
            let row = one(item);
            assert_eq!(row.status.as_deref(), Some("0"), "{kind:?} {item}");
            let detail = row.detail.unwrap();
            assert!(detail.contains("failurePolicy: nenhum;"), "{detail}");
            assert!(detail.contains("regras: 0; operações: nenhum"), "{detail}");
        }
        // A webhook that declares nothing is reported as not informed, never as a default.
        let bare = one(r#"{"metadata":{"name":"a","uid":"u"},"webhooks":[{}]}"#);
        assert_eq!(bare.status.as_deref(), Some("1"));
        let detail = bare.detail.unwrap();
        for field in ["failurePolicy", "sideEffects", "timeout", "matchPolicy"] {
            assert!(
                detail.contains(&format!("{field}: não informado;")),
                "{detail}"
            );
        }
        assert!(detail.ends_with("regras: 0; operações: nenhum"), "{detail}");
        // Only the first values are named; the others are counted, and repeats count once.
        let many = one(r#"{"metadata":{"name":"a","uid":"u"},"webhooks":[
                {"failurePolicy":"A","timeoutSeconds":1},{"failurePolicy":"B","timeoutSeconds":2},
                {"failurePolicy":"C","timeoutSeconds":3},{"failurePolicy":"D","timeoutSeconds":4},
                {"failurePolicy":"A","timeoutSeconds":1},{"failurePolicy":"E","timeoutSeconds":30}]}"#);
        assert_eq!(many.status.as_deref(), Some("6"));
        let detail = many.detail.unwrap();
        assert!(detail.contains("failurePolicy: A, B, C, +2;"), "{detail}");
        assert!(detail.contains("timeout: 1 s, 2 s, 3 s, +2;"), "{detail}");
    }
}

#[test]
fn webhook_config_row_marks_malformed_fields_instead_of_inventing_values() {
    for kind in [
        Kind::Validatingwebhookconfigurations,
        Kind::Mutatingwebhookconfigurations,
    ] {
        let one = |item: &str| rows(kind, &format!("[{item}]")).remove(0);
        // `webhooks` of the wrong type: the count is unknown and every field says so.
        for webhooks in [r#""x""#, "{}", "3", "true"] {
            let row = one(&format!(
                r#"{{"metadata":{{"name":"a","uid":"u"}},"webhooks":{webhooks}}}"#
            ));
            assert_eq!(row.status, None, "{webhooks}");
            let detail = row.detail.unwrap();
            assert!(detail.contains("failurePolicy: —;"), "{detail}");
            assert!(detail.contains("timeout: —;"), "{detail}");
            assert!(detail.ends_with("regras: —; operações: —"), "{detail}");
        }
        // Entries that are not objects are counted, and every field of theirs is unknown.
        let hostile = one(r#"{"metadata":{"name":"a","uid":"u"},"webhooks":[1,"x",null,[],true]}"#);
        assert_eq!(hostile.status.as_deref(), Some("5"));
        let detail = hostile.detail.unwrap();
        assert!(detail.contains("failurePolicy: —;"), "{detail}");
        assert!(detail.contains("timeout: —;"), "{detail}");
        assert!(detail.ends_with("regras: —; operações: —"), "{detail}");
        let long = "x".repeat(64);
        let bad = one(&format!(
            r#"{{"metadata":{{"name":"a","uid":"u"}},"webhooks":[
                {{"failurePolicy":"","sideEffects":3,"matchPolicy":"{long}","timeoutSeconds":-1,"rules":[{{"operations":"CREATE"}}]}},
                {{"failurePolicy":"a\nb","sideEffects":["None"],"timeoutSeconds":1.5,"rules":[{{"operations":[1,"",null,"{long}"]}}]}},
                {{"timeoutSeconds":"10","rules":[]}},{{"timeoutSeconds":true}}]}}"#
        ));
        let detail = bad.detail.unwrap();
        assert!(
            detail.starts_with("failurePolicy: —, não informado;"),
            "{detail}"
        );
        assert!(
            detail.contains("sideEffects: —, não informado;"),
            "{detail}"
        );
        assert!(detail.contains("timeout: —;"), "{detail}");
        assert!(
            detail.contains("matchPolicy: —, não informado;"),
            "{detail}"
        );
        assert!(detail.ends_with("regras: 2; operações: —"), "{detail}");
        // `rules` of the wrong type makes the count unknown, not zero; the other fields stay.
        let rules = one(
            r#"{"metadata":{"name":"a","uid":"u"},"webhooks":[{"failurePolicy":"Fail","rules":"x"}]}"#,
        );
        let detail = rules.detail.unwrap();
        assert!(detail.contains("failurePolicy: Fail;"), "{detail}");
        assert!(detail.contains("regras: —;"), "{detail}");
        // Huge numbers never panic nor overflow; a float is not a count of seconds.
        let huge = one(
            r#"{"metadata":{"name":"a","uid":"u"},"webhooks":[{"timeoutSeconds":18446744073709551615},{"timeoutSeconds":1e30}]}"#,
        );
        assert!(
            huge.detail
                .unwrap()
                .contains("timeout: 18446744073709551615 s")
        );
    }
}

#[test]
fn admission_policy_row_reports_declared_fields_and_never_carries_expressions() {
    let one = |item: &str| rows(Kind::Validatingadmissionpolicies, &format!("[{item}]")).remove(0);
    let full = one(
        r#"{"metadata":{"name":"a","uid":"u"},"spec":{"failurePolicy":"Fail",
            "paramKind":{"apiVersion":"private-api/v1","kind":"ReplicaLimit"},
            "validations":[{"expression":"private-cel","message":"private-message"},{"expression":"true"}],
            "variables":[{"name":"private-variable","expression":"private-cel"}],
            "auditAnnotations":[{"key":"private-audit"}],"matchConditions":[{"name":"private-condition"}],
            "matchConstraints":{"resourceRules":[{"resources":["private-resource"]},{}],
                "namespaceSelector":{"matchLabels":{"team":"private-selector"}}}}}"#,
    );
    assert_eq!(full.status.as_deref(), Some("Fail"));
    assert_eq!(
        full.detail.as_deref(),
        Some("Validações: 2; variáveis: 1; paramKind: ReplicaLimit; regras: 2")
    );
    let wire = serde_json::to_string(&full).unwrap();
    for private in [
        "private-api",
        "private-cel",
        "private-message",
        "private-variable",
        "private-audit",
        "private-condition",
        "private-resource",
        "private-selector",
    ] {
        assert!(!wire.contains(private), "leaked {private}");
    }
    // Nothing declared: no failure policy, zero counts and no parameters kind.
    let bare = one(r#"{"metadata":{"name":"a","uid":"u"}}"#);
    assert_eq!(bare.status, None);
    assert_eq!(
        bare.detail.as_deref(),
        Some("Validações: 0; variáveis: 0; paramKind: não declarado; regras: 0")
    );
    let ignored = one(r#"{"metadata":{"name":"a","uid":"u"},"spec":{"failurePolicy":"Ignore"}}"#);
    assert_eq!(ignored.status.as_deref(), Some("Ignore"));
    // Wrong types are unknown, never zero or a guessed kind.
    let bad = one(
        r#"{"metadata":{"name":"a","uid":"u"},"spec":{"failurePolicy":3,"paramKind":"x","validations":"x","variables":{},"matchConstraints":{"resourceRules":7}}}"#,
    );
    assert_eq!(bad.status, None);
    assert_eq!(
        bad.detail.as_deref(),
        Some("Validações: —; variáveis: —; paramKind: —; regras: —")
    );
    for param_kind in [
        r#"{}"#,
        r#"{"kind":""}"#,
        r#"{"kind":3}"#,
        r#"{"apiVersion":"v1"}"#,
    ] {
        let row = one(&format!(
            r#"{{"metadata":{{"name":"a","uid":"u"}},"spec":{{"paramKind":{param_kind}}}}}"#
        ));
        assert!(
            row.detail.unwrap().contains("paramKind: —;"),
            "{param_kind}"
        );
    }
    let long = "x".repeat(64);
    for policy in [String::new(), long, "a\nb".to_string()] {
        let row = one(&format!(
            r#"{{"metadata":{{"name":"a","uid":"u"}},"spec":{{"failurePolicy":{}}}}}"#,
            serde_json::to_string(&policy).unwrap()
        ));
        assert_eq!(row.status, None, "{policy:?}");
    }
}

#[test]
fn admission_binding_row_reports_actions_policy_name_and_the_presence_of_paramref_only() {
    let one = |item: &str| {
        rows(
            Kind::Validatingadmissionpolicybindings,
            &format!("[{item}]"),
        )
        .remove(0)
    };
    let full = one(
        r#"{"metadata":{"name":"a","uid":"u"},"spec":{"policyName":"replica-limit.example.com",
            "validationActions":["Deny","Audit"],
            "paramRef":{"name":"private-param-name","namespace":"private-param-ns","parameterNotFoundAction":"Deny",
                "selector":{"matchLabels":{"team":"private-param-selector"}}},
            "matchResources":{"namespaceSelector":{"matchLabels":{"team":"private-selector"}},"objectSelector":{}}}}"#,
    );
    assert_eq!(full.status.as_deref(), Some("Deny, Audit"));
    assert_eq!(
        full.detail.as_deref(),
        Some("Política: replica-limit.example.com; paramRef: declarado")
    );
    let wire = serde_json::to_string(&full).unwrap();
    for private in [
        "private-param",
        "private-selector",
        "matchResources",
        "namespaceSelector",
    ] {
        assert!(!wire.contains(private), "leaked {private}");
    }
    let bare = one(r#"{"metadata":{"name":"a","uid":"u"}}"#);
    assert_eq!(bare.status, None);
    assert_eq!(
        bare.detail.as_deref(),
        Some("Política: não informada; paramRef: não declarado")
    );
    let warned = one(
        r#"{"metadata":{"name":"a","uid":"u"},"spec":{"policyName":"p","validationActions":["Warn"],"paramRef":null}}"#,
    );
    assert_eq!(warned.status.as_deref(), Some("Warn"));
    assert_eq!(
        warned.detail.as_deref(),
        Some("Política: p; paramRef: não declarado")
    );
    // An empty paramRef object is still declared; any other type is unknown.
    let empty_ref = one(r#"{"metadata":{"name":"a","uid":"u"},"spec":{"paramRef":{}}}"#);
    assert!(empty_ref.detail.unwrap().ends_with("paramRef: declarado"));
    for param_ref in [r#""x""#, "[]", "3", "true"] {
        let row = one(&format!(
            r#"{{"metadata":{{"name":"a","uid":"u"}},"spec":{{"paramRef":{param_ref}}}}}"#
        ));
        assert!(row.detail.unwrap().ends_with("paramRef: —"), "{param_ref}");
    }
    // The actions are shown only when every one of them is a valid word.
    for actions in [
        "[]",
        r#""Deny""#,
        r#"["Deny",3]"#,
        r#"[""]"#,
        r#"["a\nb"]"#,
        "{}",
        "null",
    ] {
        let row = one(&format!(
            r#"{{"metadata":{{"name":"a","uid":"u"}},"spec":{{"validationActions":{actions}}}}}"#
        ));
        assert_eq!(row.status, None, "{actions}");
    }
    let long = "x".repeat(254);
    for policy in [String::new(), long, "a\nb".to_string()] {
        let row = one(&format!(
            r#"{{"metadata":{{"name":"a","uid":"u"}},"spec":{{"policyName":{}}}}}"#,
            serde_json::to_string(&policy).unwrap()
        ));
        assert!(
            row.detail.unwrap().starts_with("Política: —;"),
            "{policy:?}"
        );
    }
    let numeric = one(r#"{"metadata":{"name":"a","uid":"u"},"spec":{"policyName":3}}"#);
    assert!(numeric.detail.unwrap().starts_with("Política: —;"));
}

#[test]
fn admission_fields_do_not_leak_into_the_rows_of_other_kinds() {
    let item = r#"{"metadata":{"name":"a","uid":"u"},"webhooks":[{"failurePolicy":"Fail"}],
        "spec":{"failurePolicy":"Fail","policyName":"p","validationActions":["Deny"],"paramRef":{}}}"#;
    for kind in [
        Kind::Configmaps,
        Kind::Secrets,
        Kind::Leases,
        Kind::Customresourcedefinitions,
        Kind::Certificatesigningrequests,
        Kind::Ingressclasses,
    ] {
        let row = rows(kind, &format!("[{item}]")).remove(0);
        let wire = serde_json::to_string(&row).unwrap();
        for text in [
            "failurePolicy",
            "Política:",
            "paramRef",
            "Deny",
            "Validações",
        ] {
            assert!(!wire.contains(text), "{kind:?} shows {text}");
        }
    }
}
