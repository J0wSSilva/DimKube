use super::*;
use serde_json::json;

const G: u128 = 1_000_000_000;

fn pod_ref() -> ResourceRef {
    ResourceRef {
        connection_id: "conn".into(),
        group: String::new(),
        version: "v1".into(),
        resource: "pods".into(),
        namespace: Some("team-a".into()),
        name: "web-1".into(),
        uid: "pod-uid".into(),
    }
}

#[test]
fn quantities_convert_exactly_for_every_suffix() {
    for (text, nano) in [
        ("0", 0),
        ("1", G),
        ("100m", 100_000_000),
        ("0.1", 100_000_000),
        (".5", 500_000_000),
        ("1.5", 1_500_000_000),
        ("250u", 250_000),
        ("3n", 3),
        ("0.5m", 500_000),
        ("1k", 1_000 * G),
        ("2M", 2_000_000 * G),
        ("3G", 3_000_000_000 * G),
        ("4T", 4_000_000_000_000 * G),
        ("5P", 5_000_000_000_000_000 * G),
        ("1E", 1_000_000_000_000_000_000 * G),
        ("1Ki", 1024 * G),
        ("1.5Ki", 1536 * G),
        ("128Mi", 128 * 1024 * 1024 * G),
        ("2Gi", 2 * 1024 * 1024 * 1024 * G),
        ("1Ti", 1024u128.pow(4) * G),
        ("1Pi", 1024u128.pow(5) * G),
        ("1Ei", 1024u128.pow(6) * G),
        ("1e3", 1_000 * G),
        ("12E2", 1_200 * G),
        ("5e-1", 500_000_000),
        ("129e6", 129_000_000 * G),
    ] {
        assert_eq!(parse_nano(text), Some(nano), "{text}");
    }
    // Digits finer than a nano are dropped, never rounded up.
    assert_eq!(parse_nano("0.0000000019"), Some(1));
    assert_eq!(parse_nano("1.5n"), Some(1));
}

#[test]
fn cpu_is_nanocores_and_memory_is_bytes() {
    assert_eq!(cpu_nano("100m"), Some(100_000_000));
    assert_eq!(cpu_nano("2"), Some(2_000_000_000));
    assert_eq!(cpu_nano("1500m"), Some(1_500_000_000));
    assert_eq!(cpu_nano("250000n"), Some(250_000));
    assert_eq!(memory_bytes("128974848"), Some(128_974_848));
    assert_eq!(memory_bytes("129M"), Some(129_000_000));
    assert_eq!(memory_bytes("128Mi"), Some(134_217_728));
    assert_eq!(memory_bytes("1.5Gi"), Some(1_610_612_736));
    assert_eq!(memory_bytes("12e6"), Some(12_000_000));
    // A reported zero is a zero; only a missing or invalid figure is absent.
    assert_eq!(cpu_nano("0"), Some(0));
    assert_eq!(memory_bytes("0"), Some(0));
    assert_eq!(memory_bytes("0Ki"), Some(0));
}

#[test]
fn quantities_that_are_invalid_or_do_not_fit_a_number_are_absent_not_zero() {
    for text in [
        "", " ", "abc", "m", "Mi", "1x", "1 m", " 1", "1 ", "-1", "+1", "1..2", "1.", "..", ".",
        "1.2.3", "1mi", "1KI", "1ki", "1MiB", "1Gi5", "1e", "1e+", "1e99", "1e-99", "1ee3", "１",
        "1é", "1\n", "0x10", "NaN", "inf", "1_000",
    ] {
        assert_eq!(parse_nano(text), None, "{text:?}");
        assert_eq!(cpu_nano(text), None, "{text:?}");
        assert_eq!(memory_bytes(text), None, "{text:?}");
    }
    assert_eq!(parse_nano(&"9".repeat(41)), None);
    assert_eq!(parse_nano(&format!("{}Ei", "9".repeat(24))), None);
    // Beyond what a JSON number carries exactly.
    assert_eq!(
        memory_bytes("9007199254740991"),
        Some(9_007_199_254_740_991)
    );
    assert_eq!(memory_bytes("9007199254740992"), None);
    assert_eq!(memory_bytes("8Ei"), None);
    assert_eq!(cpu_nano("9007199254740991n"), Some(9_007_199_254_740_991));
    assert_eq!(cpu_nano("9007199254740992n"), None);
    assert_eq!(cpu_nano("10000000"), None);
}

#[test]
fn the_sampling_window_and_timestamp_are_read_defensively() {
    for (text, seconds) in [
        ("30s", 30),
        ("1m0s", 60),
        ("1m30s", 90),
        ("1h", 3600),
        ("15s", 15),
    ] {
        assert_eq!(window_seconds(Some(&json!(text))), Some(seconds), "{text}");
    }
    for bad in [
        "",
        "0s",
        "30",
        "s",
        "5x",
        "-5s",
        "1.5s",
        "99999999999999999999s",
    ] {
        assert_eq!(window_seconds(Some(&json!(bad))), None, "{bad}");
    }
    assert_eq!(window_seconds(Some(&json!(30))), None);
    assert_eq!(window_seconds(None), None);
    assert_eq!(
        timestamp(Some(&json!("2026-10-26T12:00:00Z"))),
        Some("2026-10-26T12:00:00Z".to_string())
    );
    assert_eq!(timestamp(Some(&json!("hoje <b>"))), None);
    assert_eq!(timestamp(Some(&json!("2".repeat(41)))), None);
    assert_eq!(timestamp(Some(&json!(5))), None);
    assert_eq!(timestamp(None), None);
}

fn pod() -> Value {
    json!({
        "metadata": {"name": "web-1", "namespace": "team-a", "uid": "pod-uid"},
        "spec": {
            "containers": [
                {"name": "app", "resources": {
                    "requests": {"cpu": "100m", "memory": "128Mi"},
                    "limits": {"cpu": "500m", "memory": "256Mi"}}},
                {"name": "sidecar", "resources": {
                    "requests": {"cpu": "50m", "memory": "64Mi"},
                    "limits": {"cpu": "250m", "memory": "128Mi"}}}
            ],
            "initContainers": [{"name": "init-db", "resources": {"requests": {"cpu": "1"}}}],
            "ephemeralContainers": [{"name": "debugger"}]
        }
    })
}

fn sample(containers: Value) -> Value {
    json!({
        "metadata": {"name": "web-1", "namespace": "team-a"},
        "timestamp": "2026-10-26T12:00:00Z",
        "window": "15s",
        "containers": containers
    })
}

#[test]
fn a_pod_adds_up_usage_requests_and_limits_per_container() {
    let sample = sample(json!([
        {"name": "app", "usage": {"cpu": "20m", "memory": "100Mi"}},
        {"name": "sidecar", "usage": {"cpu": "5000000n", "memory": "30000Ki"}}
    ]));
    let metrics = pod_metrics(pod_ref(), &pod(), &sample);
    assert_eq!(metrics.state, MetricsState::Available);
    assert_eq!(metrics.message, None);
    assert_eq!(
        metrics.collected_at.as_deref(),
        Some("2026-10-26T12:00:00Z")
    );
    assert_eq!(metrics.window_seconds, Some(15));
    assert!(!metrics.usage_partial);
    assert_eq!(metrics.usage.cpu_nano, Some(25_000_000));
    assert_eq!(
        metrics.usage.memory_bytes,
        Some(100 * 1024 * 1024 + 30_000 * 1024)
    );
    assert_eq!(metrics.requests.cpu_nano, Some(150_000_000));
    assert_eq!(metrics.requests.memory_bytes, Some(192 * 1024 * 1024));
    assert_eq!(metrics.limits.cpu_nano, Some(750_000_000));
    assert_eq!(metrics.limits.memory_bytes, Some(384 * 1024 * 1024));
    let names: Vec<(&str, &str, bool)> = metrics
        .containers
        .iter()
        .map(|c| (c.name.as_str(), c.kind, c.reported))
        .collect();
    assert_eq!(
        names,
        vec![
            ("app", "container", true),
            ("sidecar", "container", true),
            ("init-db", "init", false),
            ("debugger", "ephemeral", false)
        ]
    );
    // Init containers are listed with what they declare but never counted in the sums.
    let init = &metrics.containers[2];
    assert_eq!(init.requests.cpu_nano, Some(G as u64));
    assert_eq!(init.usage, Quantities::default());
    assert_eq!(metrics.containers[0].usage.cpu_nano, Some(20_000_000));
}

#[test]
fn a_missing_request_or_limit_is_absent_never_zero_and_never_a_partial_sum() {
    let mut pod = pod();
    // The sidecar declares no memory request and no CPU limit.
    pod["spec"]["containers"][1]["resources"] = json!({
        "requests": {"cpu": "50m"},
        "limits": {"memory": "128Mi"}
    });
    let metrics = pod_metrics(
        pod_ref(),
        &pod,
        &sample(json!([
            {"name": "app", "usage": {"cpu": "1m", "memory": "1Mi"}},
            {"name": "sidecar", "usage": {"cpu": "1m", "memory": "1Mi"}}
        ])),
    );
    assert_eq!(metrics.requests.cpu_nano, Some(150_000_000));
    assert_eq!(metrics.requests.memory_bytes, None);
    assert_eq!(metrics.limits.cpu_nano, None);
    assert_eq!(metrics.limits.memory_bytes, Some(384 * 1024 * 1024));
    assert_eq!(metrics.containers[1].requests.memory_bytes, None);
    assert_eq!(metrics.containers[1].limits.cpu_nano, None);
    // A value the API cannot read is as absent as one that was not declared.
    pod["spec"]["containers"][0]["resources"]["requests"]["cpu"] = json!("lots");
    let metrics = pod_metrics(pod_ref(), &pod, &sample(json!([])));
    assert_eq!(metrics.requests.cpu_nano, None);
    assert_eq!(metrics.containers[0].requests.cpu_nano, None);
    assert_eq!(
        metrics.containers[0].requests.memory_bytes,
        Some(128 * 1024 * 1024)
    );
}

#[test]
fn a_container_the_api_did_not_report_leaves_usage_partial_or_absent_not_zero() {
    let metrics = pod_metrics(
        pod_ref(),
        &pod(),
        &sample(json!([{"name": "app", "usage": {"cpu": "20m", "memory": "100Mi"}}])),
    );
    assert!(metrics.usage_partial);
    assert_eq!(metrics.usage.cpu_nano, Some(20_000_000));
    assert!(!metrics.containers[1].reported);
    assert_eq!(metrics.containers[1].usage, Quantities::default());

    // No container reported at all: there is no usage figure, and it is not zero.
    for containers in [json!([]), json!(null), json!("x")] {
        let metrics = pod_metrics(pod_ref(), &pod(), &sample(containers));
        assert!(metrics.usage_partial);
        assert_eq!(metrics.usage, Quantities::default());
    }
    let metrics = pod_metrics(pod_ref(), &pod(), &json!({}));
    assert_eq!(metrics.usage, Quantities::default());
    assert_eq!(metrics.collected_at, None);
    assert_eq!(metrics.window_seconds, None);

    // A reported container whose figure is unreadable keeps that figure absent.
    let metrics = pod_metrics(
        pod_ref(),
        &pod(),
        &sample(json!([
            {"name": "app", "usage": {"cpu": "oops", "memory": "100Mi"}},
            {"name": "sidecar", "usage": {"cpu": "5m"}}
        ])),
    );
    assert_eq!(metrics.containers[0].usage.cpu_nano, None);
    assert_eq!(metrics.usage.cpu_nano, None);
    assert_eq!(metrics.containers[1].usage.memory_bytes, None);
    assert_eq!(metrics.usage.memory_bytes, None);
    // A genuine zero is reported as zero.
    let metrics = pod_metrics(
        pod_ref(),
        &pod(),
        &sample(json!([
            {"name": "app", "usage": {"cpu": "0", "memory": "0"}},
            {"name": "sidecar", "usage": {"cpu": "0", "memory": "0"}}
        ])),
    );
    assert_eq!(metrics.usage.cpu_nano, Some(0));
    assert_eq!(metrics.usage.memory_bytes, Some(0));
}

#[test]
fn only_declared_well_named_containers_are_listed_and_a_samples_extra_names_are_ignored() {
    let mut pod = pod();
    pod["spec"]["containers"] = json!([
        {"name": "App"},
        {"name": "ok"},
        {"name": 3},
        {"resources": {}}
    ]);
    let metrics = pod_metrics(
        pod_ref(),
        &pod,
        &sample(json!([
            {"name": "ghost", "usage": {"cpu": "9", "memory": "9Gi"}},
            {"name": "ok", "usage": {"cpu": "1m", "memory": "1Mi"}}
        ])),
    );
    let names: Vec<&str> = metrics.containers.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, vec!["ok", "init-db", "debugger"]);
    assert_eq!(metrics.usage.cpu_nano, Some(1_000_000));

    let mut many = pod_ref();
    many.name = "many".into();
    let mut pod = json!({"spec": {"containers": []}});
    pod["spec"]["containers"] = (0..100)
        .map(|n| json!({"name": format!("c{n}")}))
        .collect::<Vec<_>>()
        .into();
    assert_eq!(
        pod_metrics(many, &pod, &sample(json!([]))).containers.len(),
        64
    );
    // A Pod without containers has nothing to add up.
    let empty = pod_metrics(pod_ref(), &json!({"spec": {}}), &sample(json!([])));
    assert!(empty.containers.is_empty());
    assert_eq!(empty.requests, Quantities::default());
}

#[test]
fn a_node_shows_usage_next_to_allocatable_and_capacity() {
    let node = json!({
        "metadata": {"name": "node-1"},
        "status": {
            "capacity": {"cpu": "4", "memory": "16Gi", "pods": "110"},
            "allocatable": {"cpu": "3920m", "memory": "15500Mi"}
        }
    });
    let sample = json!({
        "metadata": {"name": "node-1"},
        "timestamp": "2026-10-26T12:00:00Z",
        "window": "20s",
        "usage": {"cpu": "850m", "memory": "6000Mi"}
    });
    let mut reference = pod_ref();
    reference.resource = "nodes".into();
    reference.namespace = None;
    let metrics = node_metrics(reference, &node, &sample);
    assert_eq!(metrics.state, MetricsState::Available);
    assert_eq!(metrics.message, None);
    assert_eq!(metrics.usage.cpu_nano, Some(850_000_000));
    assert_eq!(metrics.usage.memory_bytes, Some(6000 * 1024 * 1024));
    assert_eq!(metrics.allocatable.cpu_nano, Some(3_920_000_000));
    assert_eq!(metrics.allocatable.memory_bytes, Some(15_500 * 1024 * 1024));
    assert_eq!(metrics.capacity.cpu_nano, Some(4_000_000_000));
    assert_eq!(metrics.capacity.memory_bytes, Some(16 * 1024 * 1024 * 1024));
    assert_eq!(metrics.window_seconds, Some(20));
    assert!(metrics.containers.is_empty());

    // A sample without usage, or a Node without status, leaves the figures absent.
    let bare = node_metrics(pod_ref(), &json!({}), &json!({}));
    assert_eq!(bare.usage, Quantities::default());
    assert_eq!(bare.allocatable, Quantities::default());
    assert_eq!(bare.capacity, Quantities::default());
    assert_eq!(bare.state, MetricsState::Available);
}

#[test]
fn unavailable_states_carry_no_figures_and_a_fixed_message() {
    for state in [
        MetricsState::ApiMissing,
        MetricsState::Denied,
        MetricsState::NotCollected,
        MetricsState::Unavailable,
    ] {
        let metrics = empty(pod_ref(), state, "texto fixo");
        assert_eq!(metrics.message.as_deref(), Some("texto fixo"));
        assert_eq!(metrics.usage, Quantities::default());
        assert_eq!(metrics.requests, Quantities::default());
        assert_eq!(metrics.limits, Quantities::default());
        assert!(metrics.containers.is_empty());
        let json = serde_json::to_value(&metrics).unwrap();
        // Nothing becomes a zero on the wire: absent figures are null.
        assert_eq!(json["usage"], json!({"cpuNano": null, "memoryBytes": null}));
        assert_eq!(json["collectedAt"], Value::Null);
    }
}

#[test]
fn the_wire_shape_is_camel_case_with_kebab_states() {
    let metrics = pod_metrics(
        pod_ref(),
        &pod(),
        &sample(json!([{"name": "app", "usage": {"cpu": "20m", "memory": "100Mi"}}])),
    );
    let json = serde_json::to_value(&metrics).unwrap();
    assert_eq!(json["state"], "available");
    assert_eq!(json["usagePartial"], true);
    assert_eq!(json["usage"]["cpuNano"], 20_000_000);
    assert_eq!(json["containers"][0]["name"], "app");
    assert_eq!(
        json["containers"][0]["requests"]["memoryBytes"],
        134_217_728
    );
    assert_eq!(json["reference"]["name"], "web-1");
    for (state, name) in [
        (MetricsState::ApiMissing, "api-missing"),
        (MetricsState::Denied, "denied"),
        (MetricsState::NotCollected, "not-collected"),
        (MetricsState::Unavailable, "unavailable"),
    ] {
        assert_eq!(serde_json::to_value(state).unwrap(), name);
    }
}

fn api_error(code: u16) -> CallError {
    CallError::Kube(kube::Error::Api(Box::new(
        kube::core::Status::failure("token=fake-secret", "Reason").with_code(code),
    )))
}

#[test]
fn the_answer_of_the_cluster_decides_the_state_and_other_failures_stay_failures() {
    for (code, state) in [
        (403, MetricsState::Denied),
        (404, MetricsState::NotCollected),
        (429, MetricsState::Unavailable),
        (500, MetricsState::Unavailable),
        (503, MetricsState::Unavailable),
        (504, MetricsState::Unavailable),
    ] {
        let (found, message) = refusal(&api_error(code)).unwrap();
        assert_eq!(found, state, "{code}");
        assert!(!message.contains("fake-secret"));
    }
    for code in [400, 401, 405, 409, 410, 422] {
        assert!(refusal(&api_error(code)).is_none(), "{code}");
    }
    // Silence from the metrics API (the client retries 429 and 5xx until the deadline).
    assert_eq!(
        refusal(&CallError::Timeout).unwrap().0,
        MetricsState::Unavailable
    );
}

#[test]
fn only_pods_and_nodes_have_metrics() {
    let mut reference = pod_ref();
    reference.resource = "services".into();
    let cache = ClientCache::default();
    let error = tauri::async_runtime::block_on(load(&cache, reference)).unwrap_err();
    assert_eq!(error, "Métricas só estão disponíveis para Pods e Nodes.");
    let mut reference = pod_ref();
    reference.resource = "secrets".into();
    assert!(tauri::async_runtime::block_on(load(&cache, reference)).is_err());
}
