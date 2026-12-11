//! The connectivity report over real loopback sockets: a cluster that answers, answers badly,
//! refuses, sits behind a proxy that is down, or is not trusted. No user kubeconfig and no DNS.
use super::*;
use crate::diagnostics::{Env, Limits, Status, System, diagnose_with};

const FORBIDDEN_TEXT: &[&str] = &["synthetic", "private.invalid", "Bearer"];

fn closed_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.local_addr().unwrap().port()
}

async fn report(cache: &ClientCache, id: &str) -> crate::diagnostics::ConnectivityReport {
    diagnose_with(cache, id, &Env::default(), &System, &Limits::default()).await
}

fn shape(report: &crate::diagnostics::ConnectivityReport) -> Vec<(&'static str, &'static str)> {
    report.steps.iter().map(|s| (s.id, s.code)).collect()
}

fn assert_clean(report: &crate::diagnostics::ConnectivityReport) {
    let json = serde_json::to_string(report).unwrap();
    for word in FORBIDDEN_TEXT {
        assert!(!json.contains(word), "{word} in {json}");
    }
}

fn step<'a>(
    report: &'a crate::diagnostics::ConnectivityReport,
    id: &str,
) -> &'a crate::diagnostics::Check {
    report.steps.iter().find(|s| s.id == id).unwrap()
}

#[test]
fn a_healthy_tls_cluster_passes_every_step_and_the_request_carries_only_the_version_read() {
    let server = Server::start(true, |_| (200, VERSION));
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "diag-ok", tls_config(&server));
        let before = serde_json::to_string(&cache.connections.list()).unwrap();
        let report = report(&cache, &id).await;
        assert_eq!(
            shape(&report),
            [
                ("source", "source-ready"),
                ("authentication", "auth-direct"),
                ("plugin", "not-applicable"),
                ("address", "server-ok"),
                ("proxy", "proxy-none"),
                ("dns", "dns-literal"),
                ("tcp", "tcp-ok"),
                ("api", "api-ok"),
            ]
        );
        assert_eq!(report.verdict, Status::Ok);
        assert_eq!(report.via, "direct");
        assert_eq!(report.connection_id, id);
        assert_eq!(step(&report, "tcp").scope, Some("loopback"));
        assert_eq!(step(&report, "api").value.as_deref(), Some("v1.34.0"));
        assert_eq!(
            step(&report, "address").value.as_deref(),
            Some(server.address.to_string().as_str())
        );
        assert_clean(&report);
        assert_eq!(server.requests.lock().unwrap().len(), 1);
        assert!(server.requests.lock().unwrap()[0].starts_with("GET /version"));
        // Read-only: the connection list is exactly as it was, and a second run reuses the client.
        assert_eq!(
            serde_json::to_string(&cache.connections.list()).unwrap(),
            before
        );
        assert_eq!(self::report(&cache, &id).await.verdict, Status::Ok);
        assert_eq!(server.requests.lock().unwrap().len(), 2);
    });
}

#[test]
fn plain_http_and_an_untested_version_are_warnings_not_failures() {
    let old = r#"{"major":"1","minor":"20","gitVersion":"v1.20.4"}"#;
    let server = Server::start(false, move |_| (200, old));
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "diag-warn", config(&server.url(false)));
        let report = report(&cache, &id).await;
        assert_eq!(step(&report, "address").code, "server-http");
        assert_eq!(step(&report, "address").status, Status::Warn);
        assert_eq!(step(&report, "api").code, "api-version");
        assert_eq!(step(&report, "api").value.as_deref(), Some("v1.20.4"));
        assert_eq!(report.verdict, Status::Warn);
        assert_clean(&report);
    });
}

#[test]
fn every_http_answer_has_its_own_code_and_is_never_retried() {
    for (status, code, level, value) in [
        (401, "api-401", Status::Fail, None),
        (403, "api-403", Status::Warn, None),
        (404, "api-404", Status::Fail, None),
        (407, "api-proxy-auth", Status::Fail, None),
        (500, "api-http", Status::Fail, Some("500")),
        (502, "api-gateway", Status::Fail, Some("502")),
        (503, "api-gateway", Status::Fail, Some("503")),
        (504, "api-gateway", Status::Fail, Some("504")),
    ] {
        let body: &'static str = Box::leak(
            format!(
                r#"{{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Synthetic","message":"synthetic-secret https://private.invalid","code":{status}}}"#
            )
            .into_boxed_str(),
        );
        let server = Server::start(false, move |_| (status, body));
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "diag-status", config(&server.url(false)));
            let report = report(&cache, &id).await;
            let api = step(&report, "api");
            assert_eq!((api.status, api.code), (level, code), "HTTP {status}");
            assert_eq!(api.value.as_deref(), value, "HTTP {status}");
            assert_clean(&report);
            // One request, never retried: a diagnosis shows what happened, it does not mask it.
            assert_eq!(server.requests.lock().unwrap().len(), 1, "HTTP {status}");
        });
    }
}

#[test]
fn tls_failures_are_named_and_send_no_http_request() {
    let server = Server::start(true, |_| (200, VERSION));
    let expired = Server::start_certificate(
        Some(include_bytes!("../../../tests/fixtures/tls/expired.pem")),
        |_| (200, VERSION),
    );
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        // The certificate is not signed by a CA the client trusts.
        let mut unknown_ca = config(&server.url(true));
        unknown_ca.clusters[0]
            .cluster
            .as_mut()
            .unwrap()
            .tls_server_name = Some("dimkube.test".into());
        let id = register(&cache, "diag-unknown-ca", unknown_ca);
        let report = report(&cache, &id).await;
        assert_eq!(step(&report, "api").code, "api-tls");
        assert_eq!(
            step(&report, "tcp").code,
            "tcp-ok",
            "the network is fine; the trust is not"
        );
        assert_eq!(report.verdict, Status::Fail);
        // The right CA but the wrong server name.
        let mut wrong_name = tls_config(&server);
        wrong_name.clusters[0]
            .cluster
            .as_mut()
            .unwrap()
            .tls_server_name = Some("other.test".into());
        let id = register(&cache, "diag-wrong-name", wrong_name);
        assert_eq!(
            step(&self::report(&cache, &id).await, "api").code,
            "api-tls"
        );
        // An expired certificate.
        let id = register(&cache, "diag-expired", tls_config(&expired));
        let report = self::report(&cache, &id).await;
        assert_eq!(step(&report, "api").code, "api-tls");
        assert_clean(&report);
        assert!(server.requests.lock().unwrap().is_empty());
        assert!(expired.requests.lock().unwrap().is_empty());
    });
}

#[test]
fn a_closed_port_stops_at_the_connection_and_never_builds_a_client() {
    let port = closed_port();
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(
            &cache,
            "diag-refused",
            config(&format!("http://127.0.0.1:{port}")),
        );
        let report = report(&cache, &id).await;
        assert_eq!(
            shape(&report)[5..],
            [
                ("dns", "dns-literal"),
                ("tcp", "tcp-refused"),
                ("api", "skipped-previous")
            ]
        );
        assert_eq!(step(&report, "tcp").scope, Some("loopback"));
        assert_eq!(report.verdict, Status::Fail);
        assert_clean(&report);
        assert!(
            cache.slots.lock().unwrap().is_empty(),
            "a blocked diagnosis builds no client and runs no plugin"
        );
    });
}

#[test]
fn a_name_that_does_not_resolve_is_reported_before_any_connection() {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(
            &cache,
            "diag-dns",
            config("https://cluster.dimkube-unresolvable.invalid:6443"),
        );
        struct NoNames;
        impl crate::diagnostics::Probe for NoNames {
            async fn resolve(&self, _: &str, _: u16) -> std::io::Result<Vec<std::net::SocketAddr>> {
                Err(std::io::ErrorKind::NotFound.into())
            }
            async fn connect(&self, _: std::net::SocketAddr) -> std::io::Result<()> {
                panic!("nothing to connect to")
            }
        }
        let report =
            diagnose_with(&cache, &id, &Env::default(), &NoNames, &Limits::default()).await;
        assert_eq!(
            shape(&report)[5..],
            [
                ("dns", "dns-failed"),
                ("tcp", "skipped-previous"),
                ("api", "skipped-previous")
            ]
        );
        assert_eq!(
            step(&report, "dns").value.as_deref(),
            Some("cluster.dimkube-unresolvable.invalid:6443")
        );
        assert_eq!(report.verdict, Status::Fail);
    });
}

#[test]
fn a_connection_that_cannot_be_used_yet_is_a_result_with_every_step_present() {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        // Registered but never trusted.
        let rows = cache
            .connections
            .register(
                Some(PathBuf::from("synthetic-untrusted.yaml")),
                config("http://127.0.0.1:1"),
            )
            .unwrap();
        let report = report(&cache, &rows[0].id).await;
        assert_eq!(step(&report, "source").code, "source-untrusted");
        assert_eq!(report.steps.len(), 8);
        assert!(
            report.steps[1..]
                .iter()
                .all(|s| s.status == Status::Skipped)
        );
        assert_eq!(report.verdict, Status::Fail);
        assert_eq!(report.via, "unknown");
        // An id nobody holds.
        let report = self::report(&cache, "connection-999").await;
        assert_eq!(step(&report, "source").code, "source-unknown");
        // A source whose file is gone after a reload.
        let id = register(&cache, "diag-gone", config("http://127.0.0.1:1"));
        let _ = cache.connections.reload();
        let report = self::report(&cache, &id).await;
        assert_eq!(step(&report, "source").code, "source-unavailable");
        assert_eq!(report.steps.len(), 8);
        assert_clean(&report);
    });
}

#[test]
fn a_missing_plugin_is_reported_without_starting_anything_and_the_network_is_still_measured() {
    let server = Server::start(false, |_| (200, VERSION));
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let mut config = config(&server.url(false));
        config.auth_infos[0].auth_info = Some(kube::config::AuthInfo {
            exec: Some(kube::config::ExecConfig {
                command: Some("dimkube-synthetic-missing-plugin".into()),
                api_version: Some("client.authentication.k8s.io/v1".into()),
                interactive_mode: Some(kube::config::ExecInteractiveMode::Never),
                args: Some(vec!["synthetic-argument".into()]),
                ..Default::default()
            }),
            ..Default::default()
        });
        let id = register(&cache, "diag-plugin", config);
        let report = report(&cache, &id).await;
        assert_eq!(step(&report, "authentication").code, "auth-exec");
        assert_eq!(
            (step(&report, "plugin").status, step(&report, "plugin").code),
            (Status::Fail, "plugin-missing")
        );
        assert_eq!(
            step(&report, "plugin").value.as_deref(),
            Some("dimkube-synthetic-missing-plugin")
        );
        assert_eq!(step(&report, "tcp").code, "tcp-ok");
        assert_eq!(step(&report, "api").code, "skipped-previous");
        assert!(server.requests.lock().unwrap().is_empty());
        assert!(!serde_json::to_string(&report).unwrap().contains("argument"));
    });
}

#[test]
fn a_configuration_the_client_refuses_is_reported_with_its_fixed_message() {
    let server = Server::start(true, |_| (200, VERSION));
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let mut config = tls_config(&server);
        config.clusters[0]
            .cluster
            .as_mut()
            .unwrap()
            .certificate_authority = Some("synthetic-missing-ca.pem".into());
        let id = register(&cache, "diag-client", config);
        let report = report(&cache, &id).await;
        let api = step(&report, "api");
        assert_eq!((api.status, api.code), (Status::Fail, "api-client"));
        let message = api.value.as_deref().unwrap();
        assert!(message.contains("certificados TLS"), "{message}");
        assert_clean(&report);
        assert!(server.requests.lock().unwrap().is_empty());
    });
}

#[test]
fn a_proxy_that_is_down_is_the_target_and_the_cluster_is_never_contacted() {
    let cluster = Server::start(false, |_| (200, VERSION));
    let proxy_port = closed_port();
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let mut config = config(&cluster.url(false));
        config.clusters[0].cluster.as_mut().unwrap().proxy_url = Some(format!(
            "http://synthetic-user:synthetic-secret@127.0.0.1:{proxy_port}/p"
        ));
        let id = register(&cache, "diag-proxy-down", config);
        let report = report(&cache, &id).await;
        assert_eq!(report.via, "proxy");
        assert_eq!(step(&report, "proxy").code, "proxy-kubeconfig");
        let shown = format!("127.0.0.1:{proxy_port}");
        assert_eq!(
            step(&report, "proxy").value.as_deref(),
            Some(shown.as_str())
        );
        assert_eq!(
            (
                step(&report, "tcp").code,
                step(&report, "tcp").value.as_deref()
            ),
            ("tcp-refused", Some(shown.as_str()))
        );
        assert_eq!(step(&report, "api").code, "skipped-previous");
        assert_clean(&report);
        assert!(cluster.requests.lock().unwrap().is_empty());

        // The same through the environment, which a diagnosis can be given instead of the real one.
        let id = register(&cache, "diag-env-proxy", self::config(&cluster.url(false)));
        let env = Env {
            vars: [(
                "HTTPS_PROXY".to_string(),
                format!("http://127.0.0.1:{proxy_port}"),
            )]
            .into(),
            ..Env::default()
        };
        let report = diagnose_with(&cache, &id, &env, &System, &Limits::default()).await;
        assert_eq!(step(&report, "proxy").code, "proxy-env");
        assert_eq!(step(&report, "tcp").code, "tcp-refused");
        assert!(cluster.requests.lock().unwrap().is_empty());
    });
}

#[test]
fn a_proxy_that_accepts_and_drops_the_connection_is_a_network_failure_of_the_cluster_step() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let proxy = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let accepted = std::thread::spawn(move || {
        let started = std::time::Instant::now();
        while started.elapsed() < Duration::from_secs(8) {
            match listener.accept() {
                Ok((stream, _)) => {
                    drop(stream);
                    return true;
                }
                Err(_) => std::thread::sleep(Duration::from_millis(5)),
            }
        }
        false
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let mut config = config("https://cluster.dimkube-behind-proxy.test:6443");
        config.clusters[0].cluster.as_mut().unwrap().proxy_url = Some(format!("http://{proxy}"));
        let id = register(&cache, "diag-proxy-drop", config);
        let report = report(&cache, &id).await;
        assert_eq!(report.via, "proxy");
        assert_eq!(
            report.steps.iter().find(|s| s.id == "dns").unwrap().code,
            "dns-literal"
        );
        assert_eq!(
            step(&report, "tcp").code,
            "tcp-ok",
            "the proxy itself answers"
        );
        let api = step(&report, "api");
        assert_eq!(api.status, Status::Fail);
        assert!(
            ["api-network", "api-failed", "api-gateway", "api-http"].contains(&api.code),
            "{}",
            api.code
        );
        assert_clean(&report);
    });
    assert!(
        accepted.join().unwrap(),
        "the proxy, not the cluster name, was reached"
    );
}

#[test]
fn a_proxy_the_client_cannot_speak_to_stops_the_diagnosis_with_its_own_code() {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let mut config = config("https://cluster.example:6443");
        config.clusters[0].cluster.as_mut().unwrap().proxy_url =
            Some("socks5://synthetic-user:synthetic-secret@127.0.0.1:1".into());
        let id = register(&cache, "diag-socks", config);
        let report = report(&cache, &id).await;
        assert_eq!(step(&report, "proxy").code, "proxy-scheme");
        assert_eq!(step(&report, "proxy").value, None);
        assert_eq!(step(&report, "dns").code, "skipped-previous");
        assert_eq!(report.via, "unknown");
        assert_clean(&report);
    });
}

fn contract(name: &str) -> serde_json::Value {
    let text = match name {
        "source-untrusted" => {
            include_str!("../../../tests/fixtures/contracts/diagnostics-source-untrusted.json")
        }
        "dns-failed" => {
            include_str!("../../../tests/fixtures/contracts/diagnostics-dns-failed.json")
        }
        other => panic!("no fixture {other}"),
    };
    serde_json::from_str(text).unwrap()
}

/// The screen parses the same files (tests/diagnostics-contract.test.ts), so a change of shape on
/// either side fails a test on that side.
#[test]
fn the_reports_are_exactly_what_the_screen_contract_parses() {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let rows = cache
            .connections
            .register(
                Some(PathBuf::from("synthetic-contract.yaml")),
                config("https://cluster.example:6443"),
            )
            .unwrap();
        let untrusted = report(&cache, &rows[0].id).await;
        let mut expected = contract("source-untrusted");
        expected["connectionId"] = rows[0].id.clone().into();
        assert_eq!(serde_json::to_value(&untrusted).unwrap(), expected);

        cache
            .connections
            .trust(std::slice::from_ref(&rows[0].id))
            .unwrap();
        struct NoNames;
        impl crate::diagnostics::Probe for NoNames {
            async fn resolve(&self, _: &str, _: u16) -> std::io::Result<Vec<std::net::SocketAddr>> {
                Err(std::io::ErrorKind::NotFound.into())
            }
            async fn connect(&self, _: std::net::SocketAddr) -> std::io::Result<()> {
                unreachable!()
            }
        }
        let failed = diagnose_with(
            &cache,
            &rows[0].id,
            &Env::default(),
            &NoNames,
            &Limits::default(),
        )
        .await;
        let mut expected = contract("dns-failed");
        expected["connectionId"] = rows[0].id.clone().into();
        assert_eq!(serde_json::to_value(&failed).unwrap(), expected);
    });
}
