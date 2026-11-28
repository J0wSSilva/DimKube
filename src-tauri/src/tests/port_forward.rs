//! Pure parts of the port-forward: what a Pod and a Service declare, which endpoints are usable,
//! when a Pod can take a tunnel, and how the local port is bound.
use super::*;
use crate::loopback::{bind_loopback, describe_bind};
use serde_json::json;

fn choice(name: Option<&str>, port: u16) -> PortChoice {
    PortChoice {
        name: name.map(str::to_string),
        port,
        protocol: "TCP".into(),
        target: None,
        endpoints: None,
    }
}

fn endpoint(pod: &str, uid: &str, extra: Value) -> Value {
    let mut value = json!({"addresses": ["10.0.0.1"], "conditions": {"ready": true},
        "targetRef": {"kind": "Pod", "name": pod, "namespace": "team-a", "uid": uid}});
    if let (Some(into), Some(from)) = (value.as_object_mut(), extra.as_object()) {
        into.extend(from.clone());
    }
    value
}

fn slice(ports: Value, endpoints: Vec<Value>) -> Value {
    json!({"ports": ports, "endpoints": endpoints})
}

#[test]
fn a_pod_lists_each_declared_port_once_with_its_container() {
    let pod = json!({"spec": {"containers": [
        {"name": "app", "ports": [{"name": "http", "containerPort": 8080},
            {"containerPort": 8080, "protocol": "TCP"},
            {"containerPort": 8080, "protocol": "UDP"},
            {"containerPort": 0}, {"containerPort": 70000}, {"containerPort": "x"}, {}]},
        {"name": "side", "ports": [{"containerPort": 9090}]},
        {"name": "none"}]}});
    let ports = pod_ports(&pod);
    let shown: Vec<(u16, &str, Option<&str>)> = ports
        .iter()
        .map(|p| (p.port, p.protocol.as_str(), p.target.as_deref()))
        .collect();
    assert_eq!(
        shown,
        vec![
            (8080, "TCP", Some("app")),
            (8080, "UDP", Some("app")),
            (9090, "TCP", Some("side"))
        ]
    );
    assert_eq!(ports[0].name.as_deref(), Some("http"));
    assert!(pod_ports(&json!({})).is_empty());
    assert!(pod_ports(&json!({"spec": {"containers": "x"}})).is_empty());
}

#[test]
fn many_declared_ports_are_cut_and_text_is_cleaned() {
    let many: Vec<Value> = (1..=200u32)
        .map(|port| json!({"containerPort": port}))
        .collect();
    let pod = json!({"spec": {"containers": [{"name": "app", "ports": many}]}});
    assert_eq!(pod_ports(&pod).len(), 64);
    let named = json!({"spec": {"ports": [
        {"name": "a\u{1b}[31mb\nc", "port": 80, "targetPort": "t\u{7}x", "protocol": "TCP"}]}});
    let ports = service_ports(&named);
    assert_eq!(ports[0].name.as_deref(), Some("a [31mb c"));
    assert_eq!(ports[0].target.as_deref(), Some("t x"));
}

#[test]
fn a_service_lists_its_ports_with_the_target_as_declared() {
    let service = json!({"spec": {"ports": [
        {"name": "http", "port": 80, "targetPort": 8080},
        {"port": 53, "protocol": "UDP", "targetPort": "dns"},
        {"port": 0}, {"name": "x"}]}});
    let ports = service_ports(&service);
    assert_eq!(ports.len(), 2);
    assert_eq!(ports[0].target.as_deref(), Some("8080"));
    assert_eq!(
        (ports[1].protocol.as_str(), ports[1].target.as_deref()),
        ("UDP", Some("dns"))
    );
    assert!(service_ports(&json!({})).is_empty());
}

#[test]
fn a_pod_takes_a_tunnel_only_when_it_is_running_and_not_leaving() {
    let running = json!({"status": {"phase": "Running"}});
    assert!(check_pod_running(&running).is_ok());
    for phase in ["Pending", "Succeeded", "Failed", "Unknown"] {
        let error = check_pod_running(&json!({"status": {"phase": phase}})).unwrap_err();
        assert!(error.contains(phase), "{error}");
    }
    assert!(
        check_pod_running(&json!({}))
            .unwrap_err()
            .contains("desconhecida")
    );
    let leaving = json!({"metadata": {"deletionTimestamp": "2026-10-28T00:00:00Z"}, "status": {"phase": "Running"}});
    assert!(
        check_pod_running(&leaving)
            .unwrap_err()
            .contains("excluído")
    );
    let windows = json!({"spec": {"os": {"name": "windows"}}, "status": {"phase": "Running"}});
    assert!(check_pod_running(&windows).unwrap_err().contains("Windows"));
    let hostile = json!({"status": {"phase": "Run\u{1b}[2Jning\nnow"}});
    assert!(!check_pod_running(&hostile).unwrap_err().contains('\u{1b}'));
}

#[test]
fn endpoints_are_ready_pods_of_the_namespace_sorted_by_name() {
    let tcp = json!([{"name": "http", "port": 8080, "protocol": "TCP"}]);
    let slices = vec![
        slice(
            tcp.clone(),
            vec![
                endpoint("pod-c", "uid-c", json!({})),
                endpoint("pod-a", "uid-a", json!({})),
                endpoint("pod-d", "uid-d", json!({"conditions": {"ready": false}})),
                endpoint("pod-e", "uid-e", json!({"conditions": {}})),
                endpoint(
                    "pod-f",
                    "uid-f",
                    json!({"conditions": {"ready": true, "terminating": true}}),
                ),
                endpoint(
                    "pod-g",
                    "uid-g",
                    json!({"targetRef": {"kind": "Node", "name": "pod-g", "uid": "g"}}),
                ),
                endpoint(
                    "pod-h",
                    "uid-h",
                    json!({"targetRef": {"kind": "Pod", "name": "pod-h", "namespace": "other", "uid": "h"}}),
                ),
                endpoint(
                    "pod-i",
                    "uid-i",
                    json!({"targetRef": {"kind": "Pod", "name": "pod-i"}}),
                ),
                endpoint("Bad_Name", "uid-j", json!({})),
                json!({"addresses": ["10.0.0.2"]}),
            ],
        ),
        // The same Pod again, from a second slice: counted once.
        slice(tcp, vec![endpoint("pod-a", "uid-a", json!({}))]),
    ];
    let found = ready_endpoints(&slices, &choice(Some("http"), 80), "team-a");
    let pods: Vec<&str> = found.iter().map(|e| e.pod.as_str()).collect();
    // `pod-e` has no `ready` condition, which the API defines as ready. `pod-i` names no UID, so
    // there is nothing to bind the session to: left out.
    assert_eq!(pods, vec!["pod-a", "pod-c", "pod-e"]);
    assert!(found.iter().all(|e| e.port == 8080));
}

#[test]
fn the_endpoint_port_follows_the_service_port_name_and_must_be_tcp() {
    let two = slice(
        json!([{"name": "http", "port": 8080, "protocol": "TCP"},
               {"name": "admin", "port": 9000},
               {"name": "dns", "port": 5353, "protocol": "UDP"},
               {"port": 7000}]),
        vec![endpoint("pod-a", "uid-a", json!({}))],
    );
    let slices = [two];
    let port = |name: Option<&str>| {
        ready_endpoints(&slices, &choice(name, 1), "team-a")
            .first()
            .map(|e| e.port)
    };
    assert_eq!(port(Some("http")), Some(8080));
    assert_eq!(port(Some("admin")), Some(9000), "protocol defaults to TCP");
    assert_eq!(port(Some("dns")), None, "UDP is not tunnelled");
    assert_eq!(
        port(None),
        Some(7000),
        "an unnamed Service port matches an unnamed slice port"
    );
    assert_eq!(port(Some("missing")), None);
    assert!(ready_endpoints(&[], &choice(None, 1), "team-a").is_empty());
    let bad_port = slice(
        json!([{"name": "", "port": 0}]),
        vec![endpoint("pod-a", "u", json!({}))],
    );
    assert!(ready_endpoints(&[bad_port], &choice(None, 1), "team-a").is_empty());
}

#[test]
fn the_loopback_type_has_exactly_the_two_addresses() {
    assert_eq!(Loopback::V4.text(), "127.0.0.1");
    assert_eq!(Loopback::V6.text(), "::1");
    assert!(Loopback::V4.ip().is_loopback() && Loopback::V6.ip().is_loopback());
    assert_eq!(
        serde_json::to_string(&Loopback::V4).unwrap(),
        "\"127.0.0.1\""
    );
}

#[test]
fn bind_errors_are_described_in_fixed_words_without_the_system_text() {
    let make = |kind| std::io::Error::new(kind, "secret library text C:\\Users\\x");
    let in_use = describe_bind(&make(std::io::ErrorKind::AddrInUse), Loopback::V4, 8080);
    assert!(
        in_use.contains("127.0.0.1:8080") && in_use.contains("em uso"),
        "{in_use}"
    );
    let gone = describe_bind(
        &make(std::io::ErrorKind::AddrNotAvailable),
        Loopback::V6,
        80,
    );
    assert!(
        gone.contains("::1") && gone.contains("disponível"),
        "{gone}"
    );
    let denied = describe_bind(
        &make(std::io::ErrorKind::PermissionDenied),
        Loopback::V4,
        80,
    );
    assert!(denied.contains("127.0.0.1:80"), "{denied}");
    if cfg!(windows) {
        assert!(denied.contains("reservada"), "{denied}");
    } else {
        assert!(denied.contains("1024"), "{denied}");
    }
    let other = describe_bind(&make(std::io::ErrorKind::Other), Loopback::V4, 1);
    assert!(other.contains("127.0.0.1:1"));
    for message in [&in_use, &gone, &denied, &other] {
        assert!(
            !message.contains("secret") && !message.contains("Users"),
            "{message}"
        );
    }
}

#[test]
fn binding_takes_a_loopback_port_exclusively() {
    tauri::async_runtime::block_on(async {
        let first = bind_loopback(Loopback::V4, 0).unwrap();
        let address = first.local_addr().unwrap();
        assert!(address.ip().is_loopback() && address.is_ipv4());
        assert_ne!(address.port(), 0);
        // The same address and port cannot be taken twice, nor by a program that listens on all.
        let again = bind_loopback(Loopback::V4, address.port()).unwrap_err();
        assert!(again.contains(&address.port().to_string()), "{again}");
        assert!(std::net::TcpListener::bind(("127.0.0.1", address.port())).is_err());
        // A program that holds the port on all addresses stops a bind on the loopback one.
        let wildcard = std::net::TcpListener::bind(("0.0.0.0", 0)).unwrap();
        let held = wildcard.local_addr().unwrap().port();
        assert!(bind_loopback(Loopback::V4, held).is_err());
        drop(wildcard);
        drop(first);
        // Released with the listener.
        assert!(bind_loopback(Loopback::V4, address.port()).is_ok());
    });
}

// --- following a Service -----------------------------------------------------------------

#[test]
fn the_wait_between_searches_doubles_up_to_a_cap_and_the_first_try_waits_for_nothing() {
    let policy = FollowPolicy::default();
    let waits: Vec<u128> = (0..8)
        .map(|attempt| policy.wait(attempt).as_millis())
        .collect();
    assert_eq!(waits, [0, 500, 1000, 2000, 4000, 8000, 8000, 8000]);
    // Whatever the attempt, the wait is bounded: no overflow, no unbounded sleep.
    assert_eq!(policy.wait(u32::MAX), policy.cap);
    assert_eq!(policy.wait(100), policy.cap);
    // The default limits are finite and small.
    assert!(policy.attempts >= 1 && policy.attempts <= 10);
    assert!(policy.burst >= 1 && policy.burst <= MAX_HISTORY);
}

#[test]
fn only_a_service_can_be_followed_and_an_ended_state_holds_no_port() {
    assert!(ForwardState::Listening.is_live());
    assert!(ForwardState::Searching.is_live());
    assert!(!ForwardState::TargetLost.is_live());
    assert!(!ForwardState::Stopped.is_live());
    let reasons = [Lost::Gone, Lost::Replaced, Lost::Deleting];
    for lost in reasons {
        // A pinned session says it ended; a followed one says why it moved: never the same text.
        assert_ne!(lost.ends(), lost.reason());
        assert!(lost.reason().ends_with('.'));
    }
}
