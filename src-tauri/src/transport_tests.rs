//! Real loopback transports. No user kubeconfig, DNS dependency or external API.
use super::*;
#[path = "tests/container_exec_transport.rs"]
mod container_exec_transport;
#[path = "tests/cronjob_job_transport.rs"]
mod cronjob_job_transport;
#[path = "tests/custom_resources_transport.rs"]
mod custom_resources_transport;
#[path = "tests/delete_batch_transport.rs"]
mod delete_batch_transport;
#[path = "tests/deployment_rollback_transport.rs"]
mod deployment_rollback_transport;
#[path = "tests/diagnostics_transport.rs"]
mod diagnostics_transport;
#[path = "tests/gitops_transport.rs"]
mod gitops_transport;
#[path = "tests/helm_transport.rs"]
mod helm_transport;
#[path = "tests/kubectl_connection.rs"]
mod kubectl_connection;
#[path = "tests/metrics_transport.rs"]
mod metrics_transport;
#[path = "tests/port_forward_transport.rs"]
mod port_forward_transport;
#[path = "tests/problems_transport.rs"]
mod problems_transport;
#[path = "tests/protection_paths.rs"]
mod protection_paths;
#[path = "tests/protection_transport.rs"]
mod protection_transport;
#[path = "tests/real_cluster_transport.rs"]
mod real_cluster_transport;
#[path = "tests/relations_transport.rs"]
mod relations_transport;
#[path = "tests/resource_apply_transport.rs"]
mod resource_apply_transport;
#[path = "tests/resource_create_transport.rs"]
mod resource_create_transport;
#[path = "tests/resource_delete_transport.rs"]
mod resource_delete_transport;
#[path = "tests/resource_detail_transport.rs"]
mod resource_detail_transport;
#[path = "tests/resource_patch_transport.rs"]
mod resource_patch_transport;
#[path = "tests/terminal_targets_transport.rs"]
mod terminal_targets_transport;
#[path = "tests/watch_transport.rs"]
mod watch_transport;
#[path = "tests/workload_ops_transport.rs"]
mod workload_ops_transport;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

const VERSION: &str = r#"{"major":"1","minor":"34","gitVersion":"v1.34.0"}"#;
const DISCOVERY: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"pods","singularName":"pod","namespaced":true,"kind":"Pod","verbs":["list"]},{"name":"namespaces","singularName":"namespace","namespaced":false,"kind":"Namespace","verbs":["list"]}]}"#;
const PODS: &str = r#"{"kind":"PodList","apiVersion":"v1","metadata":{},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"synthetic-uid"},"status":{"phase":"Running"}}]}"#;
const DENIED: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","message":"synthetic-secret https://private.invalid","code":403}"#;
const UNAUTHORIZED: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Unauthorized","message":"synthetic-secret","code":401}"#;

const FIRST_PAGE: &str = r#"{"kind":"PodList","apiVersion":"v1","metadata":{"continue":"next+/=&opaque"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"first"}}]}"#;
const EMPTY_PAGE: &str =
    r#"{"kind":"PodList","apiVersion":"v1","metadata":{"continue":"next+/=&opaque"},"items":[]}"#;

fn server_request(contexts: Vec<String>) -> resources::ListResourcesRequest {
    resources::ListResourcesRequest {
        kind: Kind::Pods,
        contexts,
        namespace: Some("team-a".into()),
        query: Some(resources::ServerQuery {
            exact_name: "local-pod".into(),
            label_selector: "app=web,tier in (api,worker)".into(),
        }),
        cursors: HashMap::new(),
    }
}

#[test]
fn cancelled_real_queries_never_publish_pages_or_block_the_next_query() {
    for phase in ["discovery", "page", "version"] {
        let (started, ready) = tokio::sync::oneshot::channel();
        let started = Mutex::new(Some(started));
        let (release, released) = std::sync::mpsc::channel();
        let server = Server::start(false, move |request| {
            let matched = match phase {
                "discovery" => {
                    request.starts_with("GET /api/v1?") || request.starts_with("GET /api/v1 ")
                }
                "page" => request.contains("/pods?"),
                _ => request.starts_with("GET /version"),
            };
            if matched && let Some(started) = started.lock().unwrap().take() {
                started.send(()).unwrap();
                released.recv_timeout(Duration::from_secs(3)).unwrap();
            }
            (
                200,
                if request.contains("/pods?") {
                    FIRST_PAGE
                } else if request.starts_with("GET /version") {
                    VERSION
                } else {
                    DISCOVERY
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, phase, config(&server.url(false)));
            let queries = Arc::new(query_control::Queries::default());
            let ticket = |generation| {
                serde_json::from_value(serde_json::json!({
                    "lane": "foreground", "generation": generation,
                }))
                .unwrap()
            };
            let worker = {
                let queries = queries.clone();
                let cache = cache.clone();
                let id = id.clone();
                tauri::async_runtime::spawn(async move {
                    queries
                        .run("main", ticket(1), async {
                            if phase == "version" {
                                get_version_with(&cache, &id).await.map(|_| ())
                            } else {
                                resource_query::list(cache, server_request(vec![id]))
                                    .await
                                    .map(|_| ())
                            }
                        })
                        .await
                })
            };
            tokio::time::timeout(Duration::from_secs(2), ready)
                .await
                .unwrap()
                .unwrap();
            queries.cancel("main", ticket(2)).unwrap();
            let outcome = tokio::time::timeout(Duration::from_secs(1), worker)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(outcome, Err("Consulta cancelada.".into()));
            release.send(()).unwrap();
            let next = queries
                .run(
                    "main",
                    ticket(3),
                    resource_query::list(cache, server_request(vec![id])),
                )
                .await
                .unwrap();
            assert!(next[0].ok);
            // The cancelled page must not allocate page-1 before the next query.
            assert_eq!(next[0].continuation.as_deref(), Some("page-1"));
        });
    }
}

#[test]
fn progressive_namespace_query_sends_selectors_on_every_page_without_cluster_lists() {
    let server = Server::start(false, |request| {
        if request.starts_with("GET /api/v1 ") || request.starts_with("GET /api/v1?") {
            return (200, DISCOVERY);
        }
        if request.starts_with("GET /api/v1/namespaces/team-a/pods?") {
            return (
                200,
                if request.contains("continue=") {
                    PODS
                } else {
                    FIRST_PAGE
                },
            );
        }
        (403, DENIED)
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "progressive", config(&server.url(false)));
        let mut request = server_request(vec![id.clone()]);
        let first = resource_query::list(cache.clone(), request.clone())
            .await
            .unwrap()
            .remove(0);
        assert!(first.ok && first.partial);
        assert_eq!(first.rows.len(), 1);
        let handle = first.continuation.unwrap();
        assert!(!handle.contains("opaque"));
        request.cursors.insert(id.clone(), handle);
        let second = resource_query::list(cache, request)
            .await
            .unwrap()
            .remove(0);
        assert!(second.ok && !second.partial);
        assert!(second.continuation.is_none());
        assert_eq!(second.rows[0].reference.as_ref().unwrap().connection_id, id);
        let recorded = server.requests.lock().unwrap();
        let lists: Vec<_> = recorded
            .iter()
            .filter(|request| request.contains("/pods?"))
            .collect();
        assert_eq!(lists.len(), 2);
        for request in lists {
            assert!(request.starts_with("GET /api/v1/namespaces/team-a/pods?"));
            assert!(request.contains("limit=500"));
            assert!(request.contains("fieldSelector=metadata.name%3Dlocal-pod"));
            assert!(request.contains("labelSelector=app%3Dweb%2Ctier+in+%28api%2Cworker%29"));
        }
        assert!(
            recorded
                .iter()
                .any(|request| request.contains("continue=next%2B%2F%3D%26opaque"))
        );
        assert!(
            !recorded
                .iter()
                .any(|request| request.starts_with("GET /api/v1/pods?")
                    || request.starts_with("GET /api/v1/namespaces?"))
        );
    });
}

#[test]
fn cursors_refuse_other_connections_scopes_filters_and_revisions_before_network_io() {
    let server = Server::start(false, |request| {
        (
            200,
            if request.contains("/pods?") {
                FIRST_PAGE
            } else {
                DISCOVERY
            },
        )
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "scope-a", config(&server.url(false)));
        let other = register(&cache, "scope-b", config(&server.url(false)));
        let request = server_request(vec![id.clone()]);
        let first = resource_query::list(cache.clone(), request.clone())
            .await
            .unwrap()
            .remove(0);
        let handle = first.continuation.unwrap();
        let before = server.requests.lock().unwrap().len();
        let mut variants = Vec::new();
        let mut namespace = request.clone();
        namespace.namespace = Some("team-b".into());
        variants.push(namespace);
        let mut kind = request.clone();
        kind.kind = Kind::Services;
        variants.push(kind);
        let mut labels = request.clone();
        labels.query.as_mut().unwrap().label_selector = "app=other".into();
        variants.push(labels);
        let mut name = request.clone();
        name.query.as_mut().unwrap().exact_name = "other".into();
        variants.push(name);
        let mut cluster = request.clone();
        cluster.namespace = None;
        variants.push(cluster);
        for mut variant in variants {
            variant.cursors.insert(id.clone(), handle.clone());
            let result = resource_query::list(cache.clone(), variant)
                .await
                .unwrap()
                .remove(0);
            assert!(!result.ok && result.rows.is_empty() && result.continuation.is_none());
            assert_eq!(
                result.error.as_deref(),
                Some("Continuação inválida ou expirada. Atualize a consulta.")
            );
        }
        let mut foreign = server_request(vec![other.clone()]);
        foreign.cursors.insert(other, handle.clone());
        assert!(!resource_query::list(cache.clone(), foreign).await.unwrap()[0].ok);
        cache.renew(std::slice::from_ref(&id)).unwrap();
        let mut renewed = request;
        renewed.cursors.insert(id, handle);
        assert!(!resource_query::list(cache, renewed).await.unwrap()[0].ok);
        assert_eq!(server.requests.lock().unwrap().len(), before);
    });
}

#[test]
fn empty_pages_continue_and_the_twentieth_page_is_partial_without_a_cursor() {
    let server = Server::start(false, |request| {
        (
            200,
            if request.contains("/pods?") {
                EMPTY_PAGE
            } else {
                DISCOVERY
            },
        )
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "limit", config(&server.url(false)));
        let mut request = server_request(vec![id.clone()]);
        for page in 1..=MAX_PAGES {
            let result = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(result.ok && result.partial && result.rows.is_empty());
            if page < MAX_PAGES {
                request
                    .cursors
                    .insert(id.clone(), result.continuation.unwrap());
            } else {
                assert!(result.continuation.is_none());
            }
        }
        assert_eq!(
            server
                .requests
                .lock()
                .unwrap()
                .iter()
                .filter(|request| request.contains("/pods?"))
                .count(),
            MAX_PAGES
        );
    });
}

#[test]
fn continuation_errors_are_sanitized_and_leave_other_connections_independent() {
    for (status, body, expected) in [
        (401, UNAUTHORIZED, "HTTP 401"),
        (
            410,
            r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Gone","message":"synthetic-secret","code":410}"#,
            "HTTP 410",
        ),
        (
            400,
            r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"BadRequest","message":"synthetic-secret","code":400}"#,
            "filtros",
        ),
        (403, DENIED, "Sem permissão"),
        (
            500,
            r#"{"kind":"Status","apiVersion":"v1","status":"Failure","message":"synthetic-secret","code":500}"#,
            "HTTP 500",
        ),
    ] {
        let server = Server::start(false, move |request| {
            if !request.contains("/pods?") {
                (200, DISCOVERY)
            } else if request.contains("continue=") {
                (status, body)
            } else {
                (200, FIRST_PAGE)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/pods?") {
                    PODS
                } else {
                    DISCOVERY
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "error", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone()]);
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            request.contexts.push(good.clone());
            request
                .cursors
                .insert(bad.clone(), first.continuation.unwrap());
            let results = resource_query::list(cache, request).await.unwrap();
            assert_eq!(results[0].context, bad);
            assert!(
                !results[0].ok
                    && results[0].rows.is_empty()
                    && !results[0].partial
                    && results[0].continuation.is_none()
            );
            assert_eq!(results[0].denied, status == 403);
            assert!(results[0].error.as_ref().unwrap().contains(expected));
            assert!(
                !results[0]
                    .error
                    .as_ref()
                    .unwrap()
                    .contains("synthetic-secret")
            );
            assert_eq!(results[1].context, good);
            assert!(results[1].ok && results[1].rows.len() == 1);
            assert_eq!(
                server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .filter(|request| request.contains("continue="))
                    .count(),
                if status == 401 { 2 } else { 1 }
            );
        });
    }
}

trait ReadWrite: Read + Write {}
impl<T: Read + Write> ReadWrite for T {}

struct Server {
    address: SocketAddr,
    requests: Arc<Mutex<Vec<String>>>,
    stop: Arc<AtomicBool>,
    worker: Option<std::thread::JoinHandle<()>>,
}

fn read_headers(stream: &mut impl Read) -> std::io::Result<String> {
    let mut bytes = Vec::new();
    let mut byte = [0];
    while !bytes.ends_with(b"\r\n\r\n") {
        stream.read_exact(&mut byte)?;
        bytes.push(byte[0]);
        assert!(bytes.len() < 16384);
    }
    Ok(String::from_utf8(bytes).unwrap())
}

impl Server {
    fn start(tls: bool, route: impl Fn(&str) -> (u16, &'static str) + Send + 'static) -> Self {
        Self::start_certificate(
            tls.then_some(include_bytes!("../../tests/fixtures/tls/server.pem").as_slice()),
            route,
        )
    }

    fn start_certificate(
        certificate: Option<&'static [u8]>,
        route: impl Fn(&str) -> (u16, &'static str) + Send + 'static,
    ) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let recorded = requests.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let tls_config = certificate.map(|certificate| {
            let provider = rustls::crypto::ring::default_provider();
            let cert = CertificateDer::from_pem_slice(certificate).unwrap();
            let key = PrivateKeyDer::from_pem_slice(include_bytes!(
                "../../tests/fixtures/tls/server-key.pem"
            ))
            .unwrap();
            Arc::new(
                rustls::ServerConfig::builder_with_provider(Arc::new(provider))
                    .with_safe_default_protocol_versions()
                    .unwrap()
                    .with_no_client_auth()
                    .with_single_cert(vec![cert], key)
                    .unwrap(),
            )
        });
        let worker = std::thread::spawn(move || {
            while !stopped.load(Ordering::SeqCst) {
                let (stream, _) = match listener.accept() {
                    Ok(pair) => pair,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(error) => panic!("loopback accept: {error}"),
                };
                // Windows can inherit the listener's nonblocking mode.
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                stream
                    .set_write_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut stream: Box<dyn ReadWrite> = match &tls_config {
                    Some(config) => Box::new(rustls::StreamOwned::new(
                        rustls::ServerConnection::new(config.clone()).unwrap(),
                        stream,
                    )),
                    None => Box::new(stream),
                };
                let Ok(request) = read_headers(&mut stream) else {
                    continue;
                };
                let (status, body) = route(&request);
                recorded.lock().unwrap().push(request);
                let reason = if status == 200 { "OK" } else { "Failure" };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.flush();
                let mut drain = [0; 256];
                while matches!(stream.read(&mut drain), Ok(n) if n > 0) {}
            }
        });
        Self {
            address,
            requests,
            stop,
            worker: Some(worker),
        }
    }

    fn url(&self, tls: bool) -> String {
        format!("{}://{}", if tls { "https" } else { "http" }, self.address)
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.worker.take().unwrap().join().unwrap();
    }
}

fn config(url: &str) -> Kubeconfig {
    Kubeconfig::from_yaml(&format!("apiVersion: v1\nkind: Config\nclusters:\n- name: local\n  cluster:\n    server: {url}\nusers:\n- name: local\n  user:\n    token: synthetic-token\ncontexts:\n- name: selected\n  context:\n    cluster: local\n    user: local\n    namespace: config-default\n")).unwrap()
}

fn register(cache: &ClientCache, name: &str, config: Kubeconfig) -> String {
    let path = PathBuf::from(format!("synthetic-{name}.yaml"));
    let rows = cache.connections.register(Some(path), config).unwrap();
    let id = rows
        .iter()
        .find(|row| row.source.ends_with(&format!("synthetic-{name}.yaml")))
        .unwrap()
        .id
        .clone();
    cache.connections.trust(std::slice::from_ref(&id)).unwrap();
    id
}

fn tls_config(server: &Server) -> Kubeconfig {
    let mut config = config(&server.url(true));
    let cluster = config.clusters[0].cluster.as_mut().unwrap();
    cluster.certificate_authority = Some(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../tests/fixtures/tls/ca.pem")
            .to_string_lossy()
            .into_owned(),
    );
    cluster.tls_server_name = Some("dimkube.test".into());
    config
}

#[test]
fn explicit_context_without_current_context_uses_real_api_and_preserves_config() {
    let server = Server::start(false, |_| (200, VERSION));
    tauri::async_runtime::block_on(async {
        let config = config(&server.url(false));
        assert!(config.current_context.is_none());
        let before = serde_json::to_value(&config).unwrap();
        let cache = ClientCache::default();
        let id = register(&cache, "explicit", config.clone());
        assert!(!cache.connections.list()[0].current);
        assert_eq!(
            get_version_with(&cache, &id).await.unwrap().git_version,
            "v1.34.0"
        );
        assert_eq!(serde_json::to_value(config).unwrap(), before);
        let requests = server.requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert!(
            requests[0]
                .to_ascii_lowercase()
                .contains("authorization: bearer synthetic-token")
        );
    });
}

#[test]
fn trusted_ca_and_tls_server_name_succeed_unknown_ca_and_wrong_name_fail_closed() {
    let server = Server::start(true, |_| (200, VERSION));
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let valid = tls_config(&server);
        assert_ne!(
            valid.clusters[0]
                .cluster
                .as_ref()
                .unwrap()
                .insecure_skip_tls_verify,
            Some(true)
        );
        let id = register(&cache, "tls-ok", valid.clone());
        get_version_with(&cache, &id).await.unwrap();
        for (name, unknown_ca) in [("unknown-ca", true), ("wrong-name", false)] {
            let mut invalid = valid.clone();
            let cluster = invalid.clusters[0].cluster.as_mut().unwrap();
            if unknown_ca {
                cluster.certificate_authority = None;
            } else {
                cluster.tls_server_name = Some("wrong.invalid".into());
            }
            let id = register(&cache, name, invalid);
            let message = get_version_with(&cache, &id).await.unwrap_err();
            assert!(message.starts_with("Falha de TLS"), "{message}");
            assert!(!message.contains("invalid") && !message.contains("synthetic-token"));
        }
        assert_eq!(
            server.requests.lock().unwrap().len(),
            1,
            "failed TLS must send no HTTP credentials"
        );
    });
}

#[test]
fn actual_401_is_retried_once_403_is_not_retried_and_bodies_are_sanitized() {
    for (status, body, expected) in [(401, UNAUTHORIZED, 2), (403, DENIED, 1)] {
        let server = Server::start(false, move |_| (status, body));
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "status", config(&server.url(false)));
            let error = get_version_with(&cache, &id).await.unwrap_err();
            assert!(error.contains(&format!("HTTP {status}")));
            assert!(!error.contains("synthetic") && !error.contains("private.invalid"));
            assert_eq!(server.requests.lock().unwrap().len(), expected);
        });
    }
}

#[test]
fn expired_server_certificate_is_rejected_before_any_http_request() {
    let server = Server::start_certificate(
        Some(include_bytes!("../../tests/fixtures/tls/expired.pem")),
        |_| (200, VERSION),
    );
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "expired-tls", tls_config(&server));
        assert!(
            get_version_with(&cache, &id)
                .await
                .unwrap_err()
                .starts_with("Falha de TLS")
        );
        assert!(server.requests.lock().unwrap().is_empty());
    });
}

#[test]
fn stalled_real_request_times_out_and_404_has_a_distinct_sanitized_message() {
    let server = Server::start(false, |_| {
        std::thread::sleep(Duration::from_millis(150));
        (
            404,
            r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","message":"synthetic-secret","code":404}"#,
        )
    });
    tauri::async_runtime::block_on(async {
        let built = build_client(config(&server.url(false)), "selected", false)
            .await
            .unwrap();
        let error = call(Duration::from_millis(50), built.client.apiserver_version())
            .await
            .unwrap_err();
        assert!(matches!(error, CallError::Timeout));
        let error = call(KUBE_TIMEOUT, built.client.apiserver_version())
            .await
            .unwrap_err()
            .into_failure();
        assert!(error.message.contains("não foi encontrado") && error.message.contains("404"));
        assert!(!error.message.contains("synthetic"));
    });
}

#[test]
fn namespace_rbac_and_connection_failures_do_not_erase_successful_results() {
    let server = Server::start(false, |request| {
        if request.starts_with("GET /api/v1?") || request.starts_with("GET /api/v1 ") {
            (200, DISCOVERY)
        } else if request.starts_with("GET /api/v1/namespaces/team-a/pods?") {
            (200, PODS)
        } else {
            (403, DENIED)
        }
    });
    let forbidden = Server::start(false, |_| (403, DENIED));
    let unauthorized = Server::start(false, |_| (401, UNAUTHORIZED));
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "namespace", config(&server.url(false)));
        let denied = list_resources_with(cache.clone(), "pods".into(), vec![id.clone()], None)
            .await
            .unwrap();
        assert!(denied[0].denied);
        assert!(!denied[0].error.as_ref().unwrap().contains("synthetic"));
        let namespaces = list_resources_with(
            cache.clone(),
            "namespaces".into(),
            vec![id.clone()],
            Some("team-a".into()),
        )
        .await
        .unwrap();
        assert!(namespaces[0].denied);
        let refused = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = refused.local_addr().unwrap();
        drop(refused);
        let down = register(&cache, "refused", config(&format!("http://{address}")));
        let results = list_resources_with(
            cache.clone(),
            "pods".into(),
            vec![id.clone(), down.clone()],
            Some("team-a".into()),
        )
        .await
        .unwrap();
        assert!(results[0].ok);
        assert_eq!(results[0].rows[0].name.as_deref(), Some("local-pod"));
        let reference = results[0].rows[0].reference.as_ref().unwrap();
        assert_eq!(reference.connection_id, id);
        assert_eq!(reference.namespace.as_deref(), Some("team-a"));
        assert_eq!(reference.resource, "pods");
        assert_eq!(reference.uid, "synthetic-uid");
        assert!(!results[1].ok && !results[1].denied);
        assert!(
            results[1]
                .error
                .as_ref()
                .unwrap()
                .starts_with("Falha de rede")
        );
        let reversed = list_resources_with(
            cache.clone(),
            "pods".into(),
            vec![down.clone(), id.clone()],
            Some("team-a".into()),
        )
        .await
        .unwrap();
        assert!(!reversed[0].ok && reversed[1].ok, "{reversed:?}");
        let forbidden_id = register(&cache, "forbidden", config(&forbidden.url(false)));
        let unauthorized_id = register(&cache, "unauthorized", config(&unauthorized.url(false)));
        let mixed = list_resources_with(
            cache,
            "pods".into(),
            vec![id, down, forbidden_id, unauthorized_id],
            Some("team-a".into()),
        )
        .await
        .unwrap();
        assert!(mixed[0].ok && !mixed[1].ok && mixed[2].denied && !mixed[3].ok);
        assert!(!mixed[3].denied);
        assert!(mixed[3].error.as_ref().unwrap().contains("401"));
        assert_eq!(forbidden.requests.lock().unwrap().len(), 1);
        assert_eq!(unauthorized.requests.lock().unwrap().len(), 2);
        assert!(
            !serde_json::to_string(&mixed)
                .unwrap()
                .contains("synthetic-secret")
        );
        assert!(
            !server
                .requests
                .lock()
                .unwrap()
                .iter()
                .any(|r| r.contains("namespaces/config-default"))
        );
    });
}

#[test]
fn invalid_certificate_paths_and_proxy_urls_have_fixed_configuration_diagnostics() {
    tauri::async_runtime::block_on(async {
        let mut config = config("https://127.0.0.1:1");
        config.clusters[0]
            .cluster
            .as_mut()
            .unwrap()
            .certificate_authority = Some("synthetic-private-path/no-ca.pem".into());
        let message = build_client(config, "selected", false).await.err().unwrap();
        assert!(message.starts_with("Falha ao carregar certificados TLS"));
        assert!(!message.contains("synthetic-private-path"));
        let mut config = self::config("http://127.0.0.1:1");
        config.clusters[0].cluster.as_mut().unwrap().proxy_url =
            Some("http://bad proxy/synthetic-password".into());
        let message = build_client(config, "selected", false).await.err().unwrap();
        assert_eq!(
            message,
            "URL de proxy inválida no kubeconfig ou no ambiente."
        );
    });
}

#[test]
fn invalid_namespace_is_rejected_before_io() {
    for name in [
        "",
        "../pods",
        "TEAM",
        "-team",
        "team-",
        "a/b",
        &"a".repeat(64),
    ] {
        assert!(validate_namespace(name).is_err());
    }
    for name in ["a", "team-a", "123", &"a".repeat(63)] {
        assert!(validate_namespace(name).is_ok());
    }
}

#[test]
fn configured_http_proxy_tunnels_tls_and_unavailable_proxy_never_falls_back() {
    let target = Server::start(true, |_| (200, VERSION));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let proxy_address = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let destination = target.address;
    let proxy = std::thread::spawn(move || {
        let started = std::time::Instant::now();
        let mut client = loop {
            match listener.accept() {
                Ok((client, _)) => break client,
                Err(error)
                    if error.kind() == std::io::ErrorKind::WouldBlock
                        && started.elapsed() < Duration::from_secs(5) =>
                {
                    std::thread::sleep(Duration::from_millis(5))
                }
                Err(error) => panic!("proxy accept: {error}"),
            }
        };
        client.set_nonblocking(false).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let headers = read_headers(&mut client).unwrap();
        assert!(headers.starts_with(&format!("CONNECT {destination} ")));
        assert!(
            !headers
                .to_ascii_lowercase()
                .contains("authorization: bearer")
        );
        let mut upstream = TcpStream::connect(destination).unwrap();
        upstream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        client
            .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
            .unwrap();
        let mut client_read = client.try_clone().unwrap();
        let mut upstream_write = upstream.try_clone().unwrap();
        let forward = std::thread::spawn(move || {
            let _ = std::io::copy(&mut client_read, &mut upstream_write);
        });
        let _ = std::io::copy(&mut upstream, &mut client);
        let _ = client.shutdown(std::net::Shutdown::Both);
        forward.join().unwrap();
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let mut config = tls_config(&target);
        config.clusters[0].cluster.as_mut().unwrap().proxy_url =
            Some(format!("http://{proxy_address}"));
        let id = register(&cache, "proxy", config.clone());
        get_version_with(&cache, &id).await.unwrap();
        proxy.join().unwrap();
        config.clusters[0].cluster.as_mut().unwrap().proxy_url =
            Some(format!("http://{proxy_address}"));
        let id = register(&cache, "proxy-down", config.clone());
        assert!(
            get_version_with(&cache, &id)
                .await
                .unwrap_err()
                .starts_with("Falha de rede")
        );
        config.clusters[0].cluster.as_mut().unwrap().proxy_url =
            Some("ftp://synthetic-user:synthetic-password@127.0.0.1:1".into());
        let id = register(&cache, "proxy-unsupported", config);
        let error = get_version_with(&cache, &id).await.unwrap_err();
        assert!(error.starts_with("Protocolo de proxy não suportado"));
        assert!(!error.contains("synthetic"));
        assert_eq!(target.requests.lock().unwrap().len(), 1);
    });
}

#[test]
fn statefulset_lists_use_apps_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_STS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"apps/v1","resources":[{"name":"statefulsets","singularName":"statefulset","namespaced":true,"kind":"StatefulSet","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"StatefulSetList","apiVersion":"apps/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"sts-1"},"spec":{"replicas":3},"status":{"readyReplicas":2}}]}"#;
    const LAST: &str =
        r#"{"kind":"StatefulSetList","apiVersion":"apps/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/statefulsets?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_STS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Statefulsets;
            request.namespace = namespace.map(str::to_string);
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), Some("2/3"));
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("apps", "v1", "statefulsets")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/apis/apps/v1/namespaces/team-a/statefulsets?"
            } else {
                "/apis/apps/v1/statefulsets?"
            };
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/statefulsets?"))
                .collect();
            assert_eq!(lists.len(), 2);
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn statefulset_missing_api_or_rbac_does_not_break_healthy_contexts_or_pods() {
    const DISCOVERY_STS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"apps/v1","resources":[{"name":"statefulsets","singularName":"statefulset","namespaced":true,"kind":"StatefulSet","verbs":["list"]}]}"#;
    const EMPTY: &str =
        r#"{"kind":"StatefulSetList","apiVersion":"apps/v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/api/v1") {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/statefulsets?") {
                (code, error)
            } else {
                (200, DISCOVERY_STS)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/statefulsets?") {
                    EMPTY
                } else {
                    DISCOVERY_STS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Statefulsets;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn replicaset_lists_use_apps_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"apps/v1","resources":[{"name":"replicasets","singularName":"replicaset","namespaced":true,"kind":"ReplicaSet","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"ReplicaSetList","apiVersion":"apps/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"spec":{"replicas":3},"status":{"readyReplicas":2}}]}"#;
    const LAST: &str =
        r#"{"kind":"ReplicaSetList","apiVersion":"apps/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/replicasets?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Replicasets;
            request.namespace = namespace.map(str::to_string);
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), Some("2/3"));
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("apps", "v1", "replicasets")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/apis/apps/v1/namespaces/team-a/replicasets?"
            } else {
                "/apis/apps/v1/replicasets?"
            };
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/replicasets?"))
                .collect();
            assert_eq!(lists.len(), 2);
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn replicaset_missing_api_or_rbac_does_not_break_healthy_contexts_or_pods() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"apps/v1","resources":[{"name":"replicasets","singularName":"replicaset","namespaced":true,"kind":"ReplicaSet","verbs":["list"]}]}"#;
    const EMPTY: &str =
        r#"{"kind":"ReplicaSetList","apiVersion":"apps/v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/api/v1") {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/replicasets?") {
                (code, error)
            } else {
                (200, DISCOVERY_RS)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/replicasets?") {
                    EMPTY
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Replicasets;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn daemonset_lists_use_apps_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"apps/v1","resources":[{"name":"daemonsets","singularName":"daemonset","namespaced":true,"kind":"DaemonSet","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"DaemonSetList","apiVersion":"apps/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"status":{"desiredNumberScheduled":3,"numberReady":2}}]}"#;
    const LAST: &str =
        r#"{"kind":"DaemonSetList","apiVersion":"apps/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/daemonsets?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Daemonsets;
            request.namespace = namespace.map(str::to_string);
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), Some("2/3"));
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("apps", "v1", "daemonsets")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/apis/apps/v1/namespaces/team-a/daemonsets?"
            } else {
                "/apis/apps/v1/daemonsets?"
            };
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/daemonsets?"))
                .collect();
            assert_eq!(lists.len(), 2);
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn daemonset_missing_api_or_rbac_does_not_break_healthy_contexts_or_pods() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"apps/v1","resources":[{"name":"daemonsets","singularName":"daemonset","namespaced":true,"kind":"DaemonSet","verbs":["list"]}]}"#;
    const EMPTY: &str =
        r#"{"kind":"DaemonSetList","apiVersion":"apps/v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/api/v1") {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/daemonsets?") {
                (code, error)
            } else {
                (200, DISCOVERY_RS)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/daemonsets?") {
                    EMPTY
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Daemonsets;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn job_lists_use_batch_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"batch/v1","resources":[{"name":"jobs","singularName":"job","namespaced":true,"kind":"Job","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"JobList","apiVersion":"batch/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"status":{"succeeded":2}}]}"#;
    const LAST: &str = r#"{"kind":"JobList","apiVersion":"batch/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/jobs?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Jobs;
            request.namespace = namespace.map(str::to_string);
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("batch", "v1", "jobs")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/apis/batch/v1/namespaces/team-a/jobs?"
            } else {
                "/apis/batch/v1/jobs?"
            };
            let lists: Vec<_> = requests.iter().filter(|r| r.contains("/jobs?")).collect();
            assert_eq!(lists.len(), 2);
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn job_missing_api_or_rbac_does_not_break_healthy_contexts_or_pods() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"batch/v1","resources":[{"name":"jobs","singularName":"job","namespaced":true,"kind":"Job","verbs":["list"]}]}"#;
    const EMPTY: &str = r#"{"kind":"JobList","apiVersion":"batch/v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/api/v1") {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/jobs?") {
                (code, error)
            } else {
                (200, DISCOVERY_RS)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/jobs?") {
                    EMPTY
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Jobs;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn cronjob_lists_use_batch_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"batch/v1","resources":[{"name":"cronjobs","singularName":"cronjob","namespaced":true,"kind":"CronJob","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"CronJobList","apiVersion":"batch/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"status":{"succeeded":2}}]}"#;
    const LAST: &str = r#"{"kind":"CronJobList","apiVersion":"batch/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/cronjobs?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Cronjobs;
            request.namespace = namespace.map(str::to_string);
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("batch", "v1", "cronjobs")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/apis/batch/v1/namespaces/team-a/cronjobs?"
            } else {
                "/apis/batch/v1/cronjobs?"
            };
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/cronjobs?"))
                .collect();
            assert_eq!(lists.len(), 2);
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn cronjob_missing_api_or_rbac_does_not_break_healthy_contexts_or_pods() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"batch/v1","resources":[{"name":"cronjobs","singularName":"cronjob","namespaced":true,"kind":"CronJob","verbs":["list"]}]}"#;
    const EMPTY: &str =
        r#"{"kind":"CronJobList","apiVersion":"batch/v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/api/v1") {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/cronjobs?") {
                (code, error)
            } else {
                (200, DISCOVERY_RS)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/cronjobs?") {
                    EMPTY
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Cronjobs;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn node_lists_use_core_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"nodes","singularName":"node","namespaced":false,"kind":"Node","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"NodeList","apiVersion":"v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","uid":"node-1"},"spec":{"unschedulable":true},"status":{"conditions":[{"type":"Ready","status":"True"}],"capacity":{"cpu":"4"},"allocatable":{"cpu":"3500m"}}}]}"#;
    const LAST: &str = r#"{"kind":"NodeList","apiVersion":"v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/nodes?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "node", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Nodes;
            request.namespace = namespace.map(str::to_string);
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("Ready"));
            assert_eq!(
                first.rows[0].detail.as_deref(),
                Some("Agendamento: bloqueado (cordon); Capacidade cpu: 4; Allocatable cpu: 3500m")
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("", "v1", "nodes")
            );
            assert_eq!(reference.namespace.as_deref(), None);
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let path = "/api/v1/nodes?";
            let lists: Vec<_> = requests.iter().filter(|r| r.contains("/nodes?")).collect();
            assert_eq!(lists.len(), 2);
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn node_missing_api_or_rbac_does_not_break_healthy_contexts_or_pods() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"nodes","singularName":"node","namespaced":false,"kind":"Node","verbs":["list"]}]}"#;
    const EMPTY: &str = r#"{"kind":"NodeList","apiVersion":"v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let recovered = Arc::new(AtomicBool::new(false));
        let restored = recovered.clone();
        let server = Server::start(false, move |request| {
            if restored.load(Ordering::SeqCst) {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/nodes?") {
                (code, error)
            } else {
                (200, DISCOVERY_RS)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/nodes?") {
                    EMPTY
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Nodes;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            recovered.store(true, Ordering::SeqCst);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn endpointslice_lists_use_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"discovery.k8s.io/v1","resources":[{"name":"endpointslices","singularName":"endpointslice","namespaced":true,"kind":"EndpointSlice","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"EndpointSliceList","apiVersion":"discovery.k8s.io/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"addressType":"IPv6","endpoints":[{"addresses":["2001:db8::1"],"conditions":{"ready":false,"serving":true,"terminating":true}}]}]}"#;
    const LAST: &str = r#"{"kind":"EndpointSliceList","apiVersion":"discovery.k8s.io/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/endpointslices?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Endpointslices;
            request.namespace = namespace.map(str::to_string);
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("IPv6"));
            assert!(
                first.rows[0]
                    .detail
                    .as_ref()
                    .unwrap()
                    .contains("ready: 0 true, 1 false, 0 não informados")
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("discovery.k8s.io", "v1", "endpointslices")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/apis/discovery.k8s.io/v1/namespaces/team-a/endpointslices?"
            } else {
                "/apis/discovery.k8s.io/v1/endpointslices?"
            };
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/endpointslices?"))
                .collect();
            assert_eq!(lists.len(), 2);
            assert!(
                requests
                    .iter()
                    .any(|r| r.starts_with("GET /apis/discovery.k8s.io/v1 "))
            );
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn endpointslice_missing_api_or_rbac_does_not_break_healthy_contexts_or_pods() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"discovery.k8s.io/v1","resources":[{"name":"endpointslices","singularName":"endpointslice","namespaced":true,"kind":"EndpointSlice","verbs":["list"]}]}"#;
    const EMPTY: &str = r#"{"kind":"EndpointSliceList","apiVersion":"discovery.k8s.io/v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/api/v1") {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/endpointslices?") {
                (code, error)
            } else {
                (200, DISCOVERY_RS)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/endpointslices?") {
                    EMPTY
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Endpointslices;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn ingress_lists_use_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"networking.k8s.io/v1","resources":[{"name":"ingresses","singularName":"ingress","namespaced":true,"kind":"Ingress","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"IngressList","apiVersion":"networking.k8s.io/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"spec":{"ingressClassName":"nginx","rules":[{"host":"web.example.test"}]},"status":{"loadBalancer":{"ingress":[{"ip":"192.0.2.1"}]}}}]}"#;
    const LAST: &str =
        r#"{"kind":"IngressList","apiVersion":"networking.k8s.io/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/ingresses?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Ingresses;
            request.namespace = namespace.map(str::to_string);
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("nginx"));
            assert!(
                first.rows[0]
                    .detail
                    .as_ref()
                    .unwrap()
                    .contains("Endereços reportados: 192.0.2.1")
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("networking.k8s.io", "v1", "ingresses")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/apis/networking.k8s.io/v1/namespaces/team-a/ingresses?"
            } else {
                "/apis/networking.k8s.io/v1/ingresses?"
            };
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/ingresses?"))
                .collect();
            assert_eq!(lists.len(), 2);
            assert!(
                requests
                    .iter()
                    .any(|r| r.starts_with("GET /apis/networking.k8s.io/v1 "))
            );
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn ingress_missing_api_or_rbac_does_not_break_healthy_contexts_or_pods() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"networking.k8s.io/v1","resources":[{"name":"ingresses","singularName":"ingress","namespaced":true,"kind":"Ingress","verbs":["list"]}]}"#;
    const EMPTY: &str =
        r#"{"kind":"IngressList","apiVersion":"networking.k8s.io/v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/api/v1") {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/ingresses?") {
                (code, error)
            } else {
                (200, DISCOVERY_RS)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/ingresses?") {
                    EMPTY
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Ingresses;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn networkpolicy_lists_use_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"networking.k8s.io/v1","resources":[{"name":"networkpolicies","singularName":"networkpolicy","namespaced":true,"kind":"NetworkPolicy","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"NetworkPolicyList","apiVersion":"networking.k8s.io/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"spec":{"podSelector":{},"policyTypes":["Ingress","Egress"],"ingress":[],"egress":[{}]}}]}"#;
    const LAST: &str = r#"{"kind":"NetworkPolicyList","apiVersion":"networking.k8s.io/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/networkpolicies?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Networkpolicies;
            request.namespace = namespace.map(str::to_string);
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("Ingress, Egress"));
            assert!(
                first.rows[0]
                    .detail
                    .as_ref()
                    .unwrap()
                    .contains("Regras Ingress: 0; Regras Egress: 1")
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("networking.k8s.io", "v1", "networkpolicies")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/apis/networking.k8s.io/v1/namespaces/team-a/networkpolicies?"
            } else {
                "/apis/networking.k8s.io/v1/networkpolicies?"
            };
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/networkpolicies?"))
                .collect();
            assert_eq!(lists.len(), 2);
            assert!(
                requests
                    .iter()
                    .any(|r| r.starts_with("GET /apis/networking.k8s.io/v1 "))
            );
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn networkpolicy_missing_api_or_rbac_does_not_break_healthy_contexts_or_pods() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"networking.k8s.io/v1","resources":[{"name":"networkpolicies","singularName":"networkpolicy","namespaced":true,"kind":"NetworkPolicy","verbs":["list"]}]}"#;
    const EMPTY: &str = r#"{"kind":"NetworkPolicyList","apiVersion":"networking.k8s.io/v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/api/v1") {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/networkpolicies?") {
                (code, error)
            } else {
                (200, DISCOVERY_RS)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/networkpolicies?") {
                    EMPTY
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Networkpolicies;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn configmap_lists_use_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"configmaps","singularName":"configmap","namespaced":true,"kind":"ConfigMap","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"ConfigMapList","apiVersion":"v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"data":{"app":"synthetic-config-value"},"binaryData":{"file":"AP8="},"immutable":true}]}"#;
    const LAST: &str = r#"{"kind":"ConfigMapList","apiVersion":"v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/configmaps?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Configmaps;
            request.namespace = namespace.map(str::to_string);
            request.query = Some(resources::ServerQuery {
                exact_name: "local-pod".into(),
                label_selector: "app=web".into(),
            });
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("Sim"));
            assert!(
                first.rows[0]
                    .detail
                    .as_ref()
                    .unwrap()
                    .contains("data: 1; binaryData: 1")
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("", "v1", "configmaps")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            assert!(
                !serde_json::to_string(&first.rows)
                    .unwrap()
                    .contains("synthetic-config-value")
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/api/v1/namespaces/team-a/configmaps?"
            } else {
                "/api/v1/configmaps?"
            };
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/configmaps?"))
                .collect();
            assert_eq!(lists.len(), 2);
            assert!(
                lists
                    .iter()
                    .all(|r| r.contains("fieldSelector=metadata.name%3Dlocal-pod")
                        && r.contains("labelSelector=app%3Dweb"))
            );
            assert!(
                requests
                    .iter()
                    .all(|r| r.starts_with("GET ") && !r.contains("/secrets"))
            );
            assert!(requests.iter().any(|r| r.starts_with("GET /api/v1 ")));
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn configmap_missing_discovery_or_list_denial_is_isolated_from_pods() {
    const DISCOVERY_CM: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"configmaps","singularName":"configmap","namespaced":true,"kind":"ConfigMap","verbs":["list","get"]},{"name":"pods","singularName":"pod","namespaced":true,"kind":"Pod","verbs":["list","get"]}]}"#;
    const EMPTY: &str = r#"{"kind":"ConfigMapList","apiVersion":"v1","metadata":{},"items":[]}"#;
    for code in [0, 403, 404] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/pods?") {
                (200, PODS)
            } else if request.contains("/configmaps?") {
                (code, error)
            } else {
                (200, if code == 0 { DISCOVERY } else { DISCOVERY_CM })
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/configmaps?") {
                    EMPTY
                } else {
                    DISCOVERY_CM
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "bad", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Configmaps;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty());
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
            assert!(
                server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .all(|r| r.starts_with("GET ") && !r.contains("/secrets"))
            );
        });
    }
}

#[test]
fn secret_lists_negotiate_metadata_only_and_keep_pagination_filters() {
    const DISCOVERY_SECRET: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"secrets","singularName":"secret","namespaced":true,"kind":"Secret","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"PartialObjectMetadataList","apiVersion":"meta.k8s.io/v1","metadata":{"continue":"private-next"},"items":[{"apiVersion":"meta.k8s.io/v1","kind":"PartialObjectMetadata","metadata":{"name":"local-pod","namespace":"team-a","uid":"uid-1","annotations":{"kubectl.kubernetes.io/last-applied-configuration":"synthetic-annotation-value"}},"data":{"key":"synthetic-data-value"},"stringData":{"key":"synthetic-string-value"}}]}"#;
    const LAST: &str = r#"{"kind":"PartialObjectMetadataList","apiVersion":"meta.k8s.io/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/secrets?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_SECRET
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "synthetic", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Secrets;
            request.namespace = namespace.map(str::to_string);
            request.query = Some(resources::ServerQuery {
                exact_name: "local-pod".into(),
                label_selector: "app=web".into(),
            });
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows.len(), 1);
            assert_eq!(
                first.rows[0].reference.as_ref().unwrap().resource,
                "secrets"
            );
            assert_eq!(first.rows[0].status, None);
            assert_eq!(first.rows[0].detail, None);
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let last = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(last.ok && last.rows.is_empty() && !last.partial);
            let requests = server.requests.lock().unwrap();
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/secrets?"))
                .collect();
            assert_eq!(lists.len(), 2);
            for request in lists {
                let accept = request
                    .lines()
                    .find(|line| line.to_ascii_lowercase().starts_with("accept:"))
                    .unwrap();
                assert_eq!(
                    accept.to_ascii_lowercase(),
                    "accept: application/json;as=partialobjectmetadatalist;g=meta.k8s.io;v=v1"
                );
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                        && request.contains("labelSelector=app%3Dweb")
                );
                let path = if namespace.is_some() {
                    "/api/v1/namespaces/team-a/secrets?"
                } else {
                    "/api/v1/secrets?"
                };
                assert!(request.starts_with(&format!("GET {path}")));
            }
            assert!(
                requests
                    .iter()
                    .all(|r| r.starts_with("GET ") && !r.contains("/events"))
            );
        });
    }
}

#[test]
fn secret_list_denial_unsupported_metadata_and_errors_never_fallback_or_echo_body() {
    const DISCOVERY_SECRET: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"secrets","singularName":"secret","namespaced":true,"kind":"Secret","verbs":["list","get"]}]}"#;
    for code in [401, 403, 404, 406, 500] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-sensitive https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/secrets?") {
                (code, error)
            } else {
                (200, DISCOVERY_SECRET)
            }
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "synthetic", config(&server.url(false)));
            let mut request = server_request(vec![id]);
            request.kind = Kind::Secrets;
            let result = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(!result.ok && result.rows.is_empty());
            assert_eq!(result.denied, code == 403);
            let ipc = serde_json::to_string(&result).unwrap();
            assert!(!ipc.contains("synthetic-sensitive") && !ipc.contains("private.invalid"));
            let requests = server.requests.lock().unwrap();
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/secrets?"))
                .collect();
            // Only the established authentication recovery may retry HTTP 401.
            assert_eq!(lists.len(), if code == 401 { 2 } else { 1 });
            assert!(
                lists
                    .iter()
                    .all(|r| r.contains("as=PartialObjectMetadataList"))
            );
        });
    }
}

#[test]
fn serviceaccount_lists_use_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"serviceaccounts","singularName":"serviceaccount","namespaced":true,"kind":"ServiceAccount","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"ServiceAccountList","apiVersion":"v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"secrets":[{"name":"do-not-resolve"}],"imagePullSecrets":[{"name":"registry"}],"automountServiceAccountToken":true}]}"#;
    const LAST: &str =
        r#"{"kind":"ServiceAccountList","apiVersion":"v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/serviceaccounts?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Serviceaccounts;
            request.namespace = namespace.map(str::to_string);
            request.query = Some(resources::ServerQuery {
                exact_name: "local-pod".into(),
                label_selector: "app=web".into(),
            });
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("Sim"));
            assert!(
                first.rows[0]
                    .detail
                    .as_ref()
                    .unwrap()
                    .contains("secrets: 1; imagePullSecrets: 1")
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("", "v1", "serviceaccounts")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            assert!(
                !serde_json::to_string(&first.rows)
                    .unwrap()
                    .contains("do-not-resolve")
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/api/v1/namespaces/team-a/serviceaccounts?"
            } else {
                "/api/v1/serviceaccounts?"
            };
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/serviceaccounts?"))
                .collect();
            assert_eq!(lists.len(), 2);
            assert!(
                lists
                    .iter()
                    .all(|r| r.contains("fieldSelector=metadata.name%3Dlocal-pod")
                        && r.contains("labelSelector=app%3Dweb"))
            );
            assert!(
                requests
                    .iter()
                    .all(|r| r.starts_with("GET ") && !r.contains("/secrets"))
            );
            assert!(requests.iter().any(|r| r.starts_with("GET /api/v1 ")));
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn serviceaccount_missing_discovery_or_list_denial_is_isolated_from_pods() {
    const DISCOVERY_CM: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"serviceaccounts","singularName":"serviceaccount","namespaced":true,"kind":"ServiceAccount","verbs":["list","get"]},{"name":"pods","singularName":"pod","namespaced":true,"kind":"Pod","verbs":["list","get"]}]}"#;
    const EMPTY: &str =
        r#"{"kind":"ServiceAccountList","apiVersion":"v1","metadata":{},"items":[]}"#;
    for code in [0, 403, 404] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/pods?") {
                (200, PODS)
            } else if request.contains("/serviceaccounts?") {
                (code, error)
            } else {
                (200, if code == 0 { DISCOVERY } else { DISCOVERY_CM })
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/serviceaccounts?") {
                    EMPTY
                } else {
                    DISCOVERY_CM
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "bad", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Serviceaccounts;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty());
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
            assert!(
                server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .all(|r| r.starts_with("GET ") && !r.contains("/secrets"))
            );
        });
    }
}

#[test]
fn pvc_lists_use_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"persistentvolumeclaims","singularName":"persistentvolumeclaim","namespaced":true,"kind":"PersistentVolumeClaim","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"PersistentVolumeClaimList","apiVersion":"v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"spec":{"accessModes":["ReadWriteOnce"],"storageClassName":"fast","volumeName":"do-not-resolve","resources":{"requests":{"storage":"5Gi"}}},"status":{"phase":"Bound","capacity":{"storage":"5Gi"}}}]}"#;
    const LAST: &str =
        r#"{"kind":"PersistentVolumeClaimList","apiVersion":"v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/persistentvolumeclaims?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Persistentvolumeclaims;
            request.namespace = namespace.map(str::to_string);
            request.query = Some(resources::ServerQuery {
                exact_name: "local-pod".into(),
                label_selector: "app=web".into(),
            });
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("Bound"));
            assert!(
                first.rows[0]
                    .detail
                    .as_ref()
                    .unwrap()
                    .contains("classe: fast; acesso: RWO; volume: do-not-resolve")
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("", "v1", "persistentvolumeclaims")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/api/v1/namespaces/team-a/persistentvolumeclaims?"
            } else {
                "/api/v1/persistentvolumeclaims?"
            };
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/persistentvolumeclaims?"))
                .collect();
            assert_eq!(lists.len(), 2);
            assert!(
                lists
                    .iter()
                    .all(|r| r.contains("fieldSelector=metadata.name%3Dlocal-pod")
                        && r.contains("labelSelector=app%3Dweb"))
            );
            assert!(requests.iter().all(|r| r.starts_with("GET ")
                && !r.contains("/persistentvolumes")
                && !r.contains("/storage.k8s.io")));
            assert!(requests.iter().any(|r| r.starts_with("GET /api/v1 ")));
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn pvc_missing_discovery_or_list_denial_is_isolated_from_pods() {
    const DISCOVERY_CM: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"persistentvolumeclaims","singularName":"persistentvolumeclaim","namespaced":true,"kind":"PersistentVolumeClaim","verbs":["list","get"]},{"name":"pods","singularName":"pod","namespaced":true,"kind":"Pod","verbs":["list","get"]}]}"#;
    const EMPTY: &str =
        r#"{"kind":"PersistentVolumeClaimList","apiVersion":"v1","metadata":{},"items":[]}"#;
    for code in [0, 403, 404] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/pods?") {
                (200, PODS)
            } else if request.contains("/persistentvolumeclaims?") {
                (code, error)
            } else {
                (200, if code == 0 { DISCOVERY } else { DISCOVERY_CM })
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/persistentvolumeclaims?") {
                    EMPTY
                } else {
                    DISCOVERY_CM
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "bad", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Persistentvolumeclaims;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty());
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
            assert!(
                server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .all(|r| r.starts_with("GET ")
                        && !r.contains("/persistentvolumes")
                        && !r.contains("/storage.k8s.io"))
            );
        });
    }
}

#[test]
fn pv_lists_use_core_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"persistentvolumes","singularName":"persistentvolume","namespaced":false,"kind":"PersistentVolume","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"PersistentVolumeList","apiVersion":"v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","uid":"pv-1"},"spec":{"capacity":{"storage":"10Gi"},"accessModes":["ReadWriteOnce"],"storageClassName":"fast","persistentVolumeReclaimPolicy":"Retain","claimRef":{"namespace":"team-a","name":"data"},"nfs":{"server":"private-server.invalid","path":"/private"}},"status":{"phase":"Bound"}}]}"#;
    const LAST: &str =
        r#"{"kind":"PersistentVolumeList","apiVersion":"v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/persistentvolumes?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sc", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Persistentvolumes;
            request.namespace = namespace.map(str::to_string);
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("Bound"));
            assert_eq!(
                first.rows[0].detail.as_deref(),
                Some(
                    "Capacidade: 10Gi; classe: fast; acesso: RWO; recuperação: Retain; claim: team-a/data"
                )
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("", "v1", "persistentvolumes")
            );
            assert_eq!(reference.namespace.as_deref(), None);
            let wire = serde_json::to_string(&first).unwrap();
            assert!(!wire.contains("private-next") && !wire.contains("private-server"));
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let path = "/api/v1/persistentvolumes?";
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/persistentvolumes?"))
                .collect();
            assert_eq!(lists.len(), 2);
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
            assert!(requests.iter().all(|r| r.starts_with("GET ")
                && !r.contains("/persistentvolumeclaims")
                && !r.contains("/storageclasses")
                && !r.contains("/namespaces/team-a/")));
        });
    }
}

#[test]
fn pv_missing_api_or_rbac_does_not_break_healthy_contexts_or_pods() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"persistentvolumes","singularName":"persistentvolume","namespaced":false,"kind":"PersistentVolume","verbs":["list"]}]}"#;
    const EMPTY: &str =
        r#"{"kind":"PersistentVolumeList","apiVersion":"v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let recovered = Arc::new(AtomicBool::new(false));
        let restored = recovered.clone();
        let server = Server::start(false, move |request| {
            if restored.load(Ordering::SeqCst) {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/persistentvolumes?") {
                (code, error)
            } else {
                (200, DISCOVERY_RS)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/persistentvolumes?") {
                    EMPTY
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Persistentvolumes;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            recovered.store(true, Ordering::SeqCst);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn storageclass_lists_use_group_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"storage.k8s.io/v1","resources":[{"name":"storageclasses","singularName":"storageclass","namespaced":false,"kind":"StorageClass","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"StorageClassList","apiVersion":"storage.k8s.io/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","uid":"sc-1"},"provisioner":"ebs.csi.aws.com","reclaimPolicy":"Delete","volumeBindingMode":"WaitForFirstConsumer","allowVolumeExpansion":true,"parameters":{"secretName":"private-parameter"}}]}"#;
    const LAST: &str =
        r#"{"kind":"StorageClassList","apiVersion":"storage.k8s.io/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/storageclasses?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sc", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Storageclasses;
            request.namespace = namespace.map(str::to_string);
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("Não"));
            assert_eq!(
                first.rows[0].detail.as_deref(),
                Some(
                    "Provisionador: ebs.csi.aws.com; recuperação: Delete; vínculo: WaitForFirstConsumer; expansão: Sim"
                )
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("storage.k8s.io", "v1", "storageclasses")
            );
            assert_eq!(reference.namespace.as_deref(), None);
            let wire = serde_json::to_string(&first).unwrap();
            assert!(!wire.contains("private-next") && !wire.contains("private-parameter"));
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let path = "/apis/storage.k8s.io/v1/storageclasses?";
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/storageclasses?"))
                .collect();
            assert_eq!(lists.len(), 2);
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
            assert!(requests.iter().all(|r| r.starts_with("GET ")
                && !r.contains("/persistentvolumes")
                && !r.contains("/persistentvolumeclaims")
                && !r.contains("/namespaces/team-a/")));
        });
    }
}

#[test]
fn storageclass_missing_api_or_rbac_does_not_break_healthy_contexts_or_pods() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"storage.k8s.io/v1","resources":[{"name":"storageclasses","singularName":"storageclass","namespaced":false,"kind":"StorageClass","verbs":["list"]}]}"#;
    const EMPTY: &str =
        r#"{"kind":"StorageClassList","apiVersion":"storage.k8s.io/v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let recovered = Arc::new(AtomicBool::new(false));
        let restored = recovered.clone();
        let server = Server::start(false, move |request| {
            if restored.load(Ordering::SeqCst) {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/storageclasses?") {
                (code, error)
            } else {
                (200, DISCOVERY_RS)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/storageclasses?") {
                    EMPTY
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Storageclasses;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            recovered.store(true, Ordering::SeqCst);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn hpa_lists_use_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"autoscaling/v2","resources":[{"name":"horizontalpodautoscalers","singularName":"horizontalpodautoscaler","namespaced":true,"kind":"HorizontalPodAutoscaler","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"HorizontalPodAutoscalerList","apiVersion":"autoscaling/v2","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"spec":{"scaleTargetRef":{"kind":"Deployment","name":"web"},"minReplicas":2,"maxReplicas":5,"metrics":[{"type":"Resource","resource":{"name":"private-metric"}}]},"status":{"currentReplicas":2,"desiredReplicas":3,"conditions":[{"type":"ScalingActive","status":"True"}]}}]}"#;
    const LAST: &str = r#"{"kind":"HorizontalPodAutoscalerList","apiVersion":"autoscaling/v2","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/horizontalpodautoscalers?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Horizontalpodautoscalers;
            request.namespace = namespace.map(str::to_string);
            request.query = Some(resources::ServerQuery {
                exact_name: "local-pod".into(),
                label_selector: "app=web".into(),
            });
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("Ativa"));
            assert!(
                first.rows[0]
                    .detail
                    .as_ref()
                    .unwrap()
                    .contains("Alvo: Deployment/web; réplicas: 2 atual, 3 desejado; limites: 2–5; métricas declaradas: 1")
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("autoscaling", "v2", "horizontalpodautoscalers")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            assert!(
                !serde_json::to_string(&first.rows)
                    .unwrap()
                    .contains("private-metric")
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/apis/autoscaling/v2/namespaces/team-a/horizontalpodautoscalers?"
            } else {
                "/apis/autoscaling/v2/horizontalpodautoscalers?"
            };
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/horizontalpodautoscalers?"))
                .collect();
            assert_eq!(lists.len(), 2);
            assert!(
                lists
                    .iter()
                    .all(|r| r.contains("fieldSelector=metadata.name%3Dlocal-pod")
                        && r.contains("labelSelector=app%3Dweb"))
            );
            assert!(requests.iter().all(|r| r.starts_with("GET ")
                && !r.contains("/deployments")
                && !r.contains("/statefulsets")));
            assert!(
                requests
                    .iter()
                    .any(|r| r.starts_with("GET /apis/autoscaling/v2 "))
            );
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn hpa_missing_discovery_or_list_denial_is_isolated_from_pods() {
    const DISCOVERY_CM: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"autoscaling/v2","resources":[{"name":"horizontalpodautoscalers","singularName":"horizontalpodautoscaler","namespaced":true,"kind":"HorizontalPodAutoscaler","verbs":["list","get"]},{"name":"pods","singularName":"pod","namespaced":true,"kind":"Pod","verbs":["list","get"]}]}"#;
    const EMPTY: &str = r#"{"kind":"HorizontalPodAutoscalerList","apiVersion":"autoscaling/v2","metadata":{},"items":[]}"#;
    for code in [0, 403, 404] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/pods?") {
                (200, PODS)
            } else if request.contains("/horizontalpodautoscalers?") {
                (code, error)
            } else {
                (200, if code == 0 { DISCOVERY } else { DISCOVERY_CM })
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/horizontalpodautoscalers?") {
                    EMPTY
                } else {
                    DISCOVERY_CM
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "bad", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Horizontalpodautoscalers;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty());
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
            assert!(
                server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .all(|r| r.starts_with("GET ")
                        && !r.contains("/deployments")
                        && !r.contains("/statefulsets"))
            );
        });
    }
}

#[test]
fn pdb_lists_use_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"policy/v1","resources":[{"name":"poddisruptionbudgets","singularName":"role","namespaced":true,"kind":"PodDisruptionBudget","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"PodDisruptionBudgetList","apiVersion":"policy/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"spec":{"minAvailable":"50%","maxUnavailable":1,"selector":{"matchLabels":{"private-selector":"x"}}},"status":{"currentHealthy":3,"desiredHealthy":2,"disruptionsAllowed":1,"expectedPods":4}}]}"#;
    const LAST: &str =
        r#"{"kind":"PodDisruptionBudgetList","apiVersion":"policy/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/poddisruptionbudgets?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Poddisruptionbudgets;
            request.namespace = namespace.map(str::to_string);
            request.query = Some(resources::ServerQuery {
                exact_name: "local-pod".into(),
                label_selector: "app=web".into(),
            });
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("1"));
            assert!(
                first.rows[0]
                    .detail
                    .as_ref()
                    .unwrap()
                    .contains("Mínimo disponível: 50%; máximo indisponível: 1; saudáveis: 3 atual, 2 desejado; pods esperados: 4")
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("policy", "v1", "poddisruptionbudgets")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            assert!(
                !serde_json::to_string(&first.rows)
                    .unwrap()
                    .contains("private-selector")
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/apis/policy/v1/namespaces/team-a/poddisruptionbudgets?"
            } else {
                "/apis/policy/v1/poddisruptionbudgets?"
            };
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/poddisruptionbudgets?"))
                .collect();
            assert_eq!(lists.len(), 2);
            assert!(
                lists
                    .iter()
                    .all(|r| r.contains("fieldSelector=metadata.name%3Dlocal-pod")
                        && r.contains("labelSelector=app%3Dweb"))
            );
            assert!(requests.iter().all(|r| r.starts_with("GET ")
                && !r.contains("/pods")
                && !r.contains("/deployments")
                && !r.contains("/statefulsets")));
            assert!(
                requests
                    .iter()
                    .any(|r| r.starts_with("GET /apis/policy/v1 "))
            );
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn pdb_missing_discovery_or_list_denial_is_isolated_from_pods() {
    const DISCOVERY_CM: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"policy/v1","resources":[{"name":"poddisruptionbudgets","singularName":"role","namespaced":true,"kind":"PodDisruptionBudget","verbs":["list","get"]},{"name":"pods","singularName":"pod","namespaced":true,"kind":"Pod","verbs":["list","get"]}]}"#;
    const EMPTY: &str =
        r#"{"kind":"PodDisruptionBudgetList","apiVersion":"policy/v1","metadata":{},"items":[]}"#;
    for code in [0, 403, 404] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/pods?") {
                (200, PODS)
            } else if request.contains("/poddisruptionbudgets?") {
                (code, error)
            } else {
                (200, if code == 0 { DISCOVERY } else { DISCOVERY_CM })
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/poddisruptionbudgets?") {
                    EMPTY
                } else {
                    DISCOVERY_CM
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "bad", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Poddisruptionbudgets;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty());
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
            assert!(
                server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .all(|r| r.starts_with("GET ")
                        && !r.contains("/deployments")
                        && !r.contains("/statefulsets"))
            );
        });
    }
}

#[test]
fn role_lists_use_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"rbac.authorization.k8s.io/v1","resources":[{"name":"roles","singularName":"role","namespaced":true,"kind":"Role","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"RoleList","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"rules":[{"apiGroups":[""],"resources":["secrets","pods"],"resourceNames":["private-selector"],"verbs":["get","list"]},{"apiGroups":[""],"resources":["pods"],"verbs":["watch"]}]}]}"#;
    const LAST: &str = r#"{"kind":"RoleList","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/roles?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Roles;
            request.namespace = namespace.map(str::to_string);
            request.query = Some(resources::ServerQuery {
                exact_name: "local-pod".into(),
                label_selector: "app=web".into(),
            });
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("2"));
            assert!(
                first.rows[0]
                    .detail
                    .as_ref()
                    .unwrap()
                    .contains("Regras: 2; verbos distintos: 3; recursos distintos: 2")
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("rbac.authorization.k8s.io", "v1", "roles")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            assert!(
                !serde_json::to_string(&first.rows)
                    .unwrap()
                    .contains("private-selector")
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/apis/rbac.authorization.k8s.io/v1/namespaces/team-a/roles?"
            } else {
                "/apis/rbac.authorization.k8s.io/v1/roles?"
            };
            let lists: Vec<_> = requests.iter().filter(|r| r.contains("/roles?")).collect();
            assert_eq!(lists.len(), 2);
            assert!(
                lists
                    .iter()
                    .all(|r| r.contains("fieldSelector=metadata.name%3Dlocal-pod")
                        && r.contains("labelSelector=app%3Dweb"))
            );
            assert!(requests.iter().all(|r| r.starts_with("GET ")
                && !r.contains("/pods")
                && !r.contains("/deployments")
                && !r.contains("/statefulsets")));
            assert!(
                requests
                    .iter()
                    .any(|r| r.starts_with("GET /apis/rbac.authorization.k8s.io/v1 "))
            );
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn role_missing_discovery_or_list_denial_is_isolated_from_pods() {
    const DISCOVERY_CM: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"rbac.authorization.k8s.io/v1","resources":[{"name":"roles","singularName":"role","namespaced":true,"kind":"Role","verbs":["list","get"]},{"name":"pods","singularName":"pod","namespaced":true,"kind":"Pod","verbs":["list","get"]}]}"#;
    const EMPTY: &str = r#"{"kind":"RoleList","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{},"items":[]}"#;
    for code in [0, 403, 404] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/pods?") {
                (200, PODS)
            } else if request.contains("/roles?") {
                (code, error)
            } else {
                (200, if code == 0 { DISCOVERY } else { DISCOVERY_CM })
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/roles?") {
                    EMPTY
                } else {
                    DISCOVERY_CM
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "bad", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Roles;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty());
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
            assert!(
                server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .all(|r| r.starts_with("GET ")
                        && !r.contains("/deployments")
                        && !r.contains("/statefulsets"))
            );
        });
    }
}

#[test]
fn rolebinding_lists_use_discovery_scope_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"rbac.authorization.k8s.io/v1","resources":[{"name":"rolebindings","singularName":"rolebinding","namespaced":true,"kind":"RoleBinding","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"RoleBindingList","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"team-a","uid":"rs-1"},"roleRef":{"apiGroup":"rbac.authorization.k8s.io","kind":"ClusterRole","name":"view"},"subjects":[{"kind":"User","name":"private-subject-user"},{"kind":"Group","name":"private-subject-group"},{"kind":"ServiceAccount","name":"private-subject-sa","namespace":"private-sa-ns"}]}]}"#;
    const LAST: &str = r#"{"kind":"RoleBindingList","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/rolebindings?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "sts", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Rolebindings;
            request.namespace = namespace.map(str::to_string);
            request.query = Some(resources::ServerQuery {
                exact_name: "local-pod".into(),
                label_selector: "app=web".into(),
            });
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("3"));
            assert!(
                first.rows[0]
                    .detail
                    .as_ref()
                    .unwrap()
                    .contains("Referência: ClusterRole/view; subjects: 3; usuários: 1; grupos: 1; ServiceAccounts: 1; outros: 0")
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("rbac.authorization.k8s.io", "v1", "rolebindings")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-next")
            );
            assert!(
                !serde_json::to_string(&first)
                    .unwrap()
                    .contains("private-sa-ns")
            );
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            assert!(
                !serde_json::to_string(&first.rows)
                    .unwrap()
                    .contains("private-subject")
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/apis/rbac.authorization.k8s.io/v1/namespaces/team-a/rolebindings?"
            } else {
                "/apis/rbac.authorization.k8s.io/v1/rolebindings?"
            };
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/rolebindings?"))
                .collect();
            assert_eq!(lists.len(), 2);
            assert!(
                lists
                    .iter()
                    .all(|r| r.contains("fieldSelector=metadata.name%3Dlocal-pod")
                        && r.contains("labelSelector=app%3Dweb"))
            );
            assert!(requests.iter().all(|r| r.starts_with("GET ")
                && !r.contains("/pods")
                && !r.contains("/serviceaccounts")
                && !r.contains("/secrets")
                && !r.contains("/clusterroles")
                && !r.contains("/roles")
                && !r.contains("/deployments")
                && !r.contains("/statefulsets")));
            assert!(
                requests
                    .iter()
                    .any(|r| r.starts_with("GET /apis/rbac.authorization.k8s.io/v1 "))
            );
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
        });
    }
}

#[test]
fn rolebinding_missing_discovery_or_list_denial_is_isolated_from_pods() {
    const DISCOVERY_CM: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"rbac.authorization.k8s.io/v1","resources":[{"name":"rolebindings","singularName":"rolebinding","namespaced":true,"kind":"RoleBinding","verbs":["list","get"]},{"name":"pods","singularName":"pod","namespaced":true,"kind":"Pod","verbs":["list","get"]}]}"#;
    const EMPTY: &str = r#"{"kind":"RoleBindingList","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{},"items":[]}"#;
    for code in [0, 403, 404] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let server = Server::start(false, move |request| {
            if request.contains("/pods?") {
                (200, PODS)
            } else if request.contains("/rolebindings?") {
                (code, error)
            } else {
                (200, if code == 0 { DISCOVERY } else { DISCOVERY_CM })
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/rolebindings?") {
                    EMPTY
                } else {
                    DISCOVERY_CM
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "bad", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Rolebindings;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty());
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
            assert!(
                server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .all(|r| r.starts_with("GET ")
                        && !r.contains("/deployments")
                        && !r.contains("/statefulsets"))
            );
        });
    }
}

#[test]
fn clusterrole_lists_are_cluster_scoped_use_discovery_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"rbac.authorization.k8s.io/v1","resources":[{"name":"clusterroles","singularName":"clusterrole","namespaced":false,"kind":"ClusterRole","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"ClusterRoleList","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"ignored","uid":"cr-1"},"aggregationRule":{"clusterRoleSelectors":[{"matchLabels":{"private-selector":"x"}}]},"rules":[{"apiGroups":[""],"resources":["secrets","pods"],"resourceNames":["private-name"],"verbs":["get","list"]},{"nonResourceURLs":["/healthz"],"verbs":["watch"]}]}]}"#;
    const LAST: &str = r#"{"kind":"ClusterRoleList","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/clusterroles?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "cr", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Clusterroles;
            request.namespace = namespace.map(str::to_string);
            request.query = Some(resources::ServerQuery {
                exact_name: "local-pod".into(),
                label_selector: "app=web".into(),
            });
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("2"));
            assert_eq!(
                first.rows[0].detail.as_deref(),
                Some(
                    "Regras: 2; verbos distintos: 3; recursos distintos: 2; URLs não de recurso distintas: 1; agregação: declarada"
                )
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("rbac.authorization.k8s.io", "v1", "clusterroles")
            );
            assert_eq!(reference.namespace.as_deref(), None);
            let wire = serde_json::to_string(&first).unwrap();
            for private in [
                "private-next",
                "private-selector",
                "private-name",
                "/healthz",
            ] {
                assert!(!wire.contains(private), "{private}");
            }
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/clusterroles?"))
                .collect();
            assert_eq!(lists.len(), 2);
            for request in &lists {
                assert!(
                    request.starts_with("GET /apis/rbac.authorization.k8s.io/v1/clusterroles?")
                );
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
            assert!(
                requests
                    .iter()
                    .any(|r| r.starts_with("GET /apis/rbac.authorization.k8s.io/v1 "))
            );
            assert!(requests.iter().all(|r| r.starts_with("GET ")
                && !r.contains("/namespaces/")
                && !r.contains("/secrets")
                && !r.contains("/roles")
                && !r.contains("/rolebindings")
                && !r.contains("/clusterrolebindings")
                && !r.contains("/serviceaccounts")
                && !r.contains("/pods")));
        });
    }
}

#[test]
fn clusterrole_missing_discovery_or_list_denial_is_isolated_from_pods() {
    const DISCOVERY_CR: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"rbac.authorization.k8s.io/v1","resources":[{"name":"clusterroles","singularName":"clusterrole","namespaced":false,"kind":"ClusterRole","verbs":["list","get"]}]}"#;
    const EMPTY: &str = r#"{"kind":"ClusterRoleList","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let recovered = Arc::new(AtomicBool::new(false));
        let restored = recovered.clone();
        let server = Server::start(false, move |request| {
            if restored.load(Ordering::SeqCst) {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/clusterroles?") {
                (code, error)
            } else {
                (200, DISCOVERY_CR)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/clusterroles?") {
                    EMPTY
                } else {
                    DISCOVERY_CR
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Clusterroles;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            recovered.store(true, Ordering::SeqCst);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn clusterrolebinding_lists_are_cluster_scoped_use_discovery_filters_and_bound_continuation() {
    const DISCOVERY_RS: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"rbac.authorization.k8s.io/v1","resources":[{"name":"clusterrolebindings","singularName":"clusterrolebinding","namespaced":false,"kind":"ClusterRoleBinding","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"ClusterRoleBindingList","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod","namespace":"ignored","uid":"crb-1"},"roleRef":{"apiGroup":"rbac.authorization.k8s.io","kind":"ClusterRole","name":"view"},"subjects":[{"kind":"User","name":"private-subject-user"},{"kind":"Group","name":"private-subject-group"},{"kind":"ServiceAccount","name":"private-subject-sa","namespace":"private-sa-ns"}]}]}"#;
    const LAST: &str = r#"{"kind":"ClusterRoleBindingList","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/clusterrolebindings?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_RS
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "crb", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Clusterrolebindings;
            request.namespace = namespace.map(str::to_string);
            request.query = Some(resources::ServerQuery {
                exact_name: "local-pod".into(),
                label_selector: "app=web".into(),
            });
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("3"));
            assert_eq!(
                first.rows[0].detail.as_deref(),
                Some(
                    "Referência: ClusterRole/view; subjects: 3; usuários: 1; grupos: 1; ServiceAccounts: 1; outros: 0"
                )
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("rbac.authorization.k8s.io", "v1", "clusterrolebindings")
            );
            assert_eq!(reference.namespace.as_deref(), None);
            let wire = serde_json::to_string(&first).unwrap();
            for private in [
                "private-next",
                "private-subject",
                "private-sa-ns",
                "ignored",
            ] {
                assert!(!wire.contains(private), "{private}");
            }
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/clusterrolebindings?"))
                .collect();
            assert_eq!(lists.len(), 2);
            for request in &lists {
                assert!(
                    request
                        .starts_with("GET /apis/rbac.authorization.k8s.io/v1/clusterrolebindings?")
                );
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
            assert!(
                requests
                    .iter()
                    .any(|r| r.starts_with("GET /apis/rbac.authorization.k8s.io/v1 "))
            );
            assert!(requests.iter().all(|r| r.starts_with("GET ")
                && !r.contains("/namespaces/")
                && !r.contains("/secrets")
                && !r.contains("/roles")
                && !r.contains("/clusterroles")
                && !r.contains("/rolebindings")
                && !r.contains("/serviceaccounts")
                && !r.contains("/pods")));
        });
    }
}

#[test]
fn clusterrolebinding_missing_discovery_or_list_denial_is_isolated_from_pods() {
    const DISCOVERY_CR: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"rbac.authorization.k8s.io/v1","resources":[{"name":"clusterrolebindings","singularName":"clusterrolebinding","namespaced":false,"kind":"ClusterRoleBinding","verbs":["list","get"]}]}"#;
    const EMPTY: &str = r#"{"kind":"ClusterRoleBindingList","apiVersion":"rbac.authorization.k8s.io/v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let recovered = Arc::new(AtomicBool::new(false));
        let restored = recovered.clone();
        let server = Server::start(false, move |request| {
            if restored.load(Ordering::SeqCst) {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/clusterrolebindings?") {
                (code, error)
            } else {
                (200, DISCOVERY_CR)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/clusterrolebindings?") {
                    EMPTY
                } else {
                    DISCOVERY_CR
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Clusterrolebindings;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            recovered.store(true, Ordering::SeqCst);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn event_lists_use_core_discovery_scope_filters_bound_continuation_and_keep_messages_off_the_wire()
{
    const DISCOVERY_EV: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"events","singularName":"event","namespaced":true,"kind":"Event","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"EventList","apiVersion":"v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"local-pod.17","namespace":"team-a","uid":"ev-1"},"type":"Warning","reason":"BackOff","message":"private-message https://private.invalid token=private-token","count":4,"lastTimestamp":"2026-10-21T11:59:00Z","involvedObject":{"kind":"Pod","name":"web-1","namespace":"private-involved-ns","uid":"private-involved-uid","fieldPath":"spec.containers{private-container}"},"source":{"component":"kubelet","host":"private-host"},"reportingInstance":"private-instance"}]}"#;
    const LAST: &str = r#"{"kind":"EventList","apiVersion":"v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/events?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_EV
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "events", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Events;
            request.namespace = namespace.map(str::to_string);
            request.query = Some(resources::ServerQuery {
                exact_name: "local-pod.17".into(),
                label_selector: "app=web".into(),
            });
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("Warning"));
            assert_eq!(
                first.rows[0].detail.as_deref(),
                Some(
                    "Motivo: BackOff; objeto: Pod/web-1; ocorrências: 4; última: 2026-10-21T11:59:00Z"
                )
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("", "v1", "events")
            );
            assert_eq!(reference.namespace.as_deref(), Some("team-a"));
            let wire = serde_json::to_string(&first).unwrap();
            for private in [
                "private-next",
                "private-message",
                "private.invalid",
                "private-token",
                "private-involved",
                "private-container",
                "private-host",
                "private-instance",
                "kubelet",
            ] {
                assert!(!wire.contains(private), "{private}");
            }
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let path = if namespace.is_some() {
                "/api/v1/namespaces/team-a/events?"
            } else {
                "/api/v1/events?"
            };
            let lists: Vec<_> = requests.iter().filter(|r| r.contains("/events?")).collect();
            assert_eq!(lists.len(), 2);
            for request in &lists {
                assert!(request.starts_with(&format!("GET {path}")));
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dlocal-pod.17")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
            assert!(requests.iter().any(|r| r.starts_with("GET /api/v1 ")));
            // Only discovery and the Events list: the involved object is never resolved.
            assert!(
                requests
                    .iter()
                    .all(|r| r.starts_with("GET /api/v1 ") || r.contains("/events?"))
            );
            assert!(requests.iter().all(|r| r.starts_with("GET ")
                && !r.contains("/pods")
                && !r.contains("/secrets")
                && !r.contains("/nodes")
                && !r.contains("/serviceaccounts")
                && !r.contains("/deployments")
                && !r.contains("/events/")));
        });
    }
}

#[test]
fn event_missing_discovery_or_list_denial_is_isolated_from_pods() {
    const DISCOVERY_EV: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"events","singularName":"event","namespaced":true,"kind":"Event","verbs":["list","get"]}]}"#;
    const EMPTY: &str = r#"{"kind":"EventList","apiVersion":"v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let recovered = Arc::new(AtomicBool::new(false));
        let restored = recovered.clone();
        let server = Server::start(false, move |request| {
            if restored.load(Ordering::SeqCst) {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/events?") {
                (code, error)
            } else {
                (200, DISCOVERY_EV)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/events?") {
                    EMPTY
                } else {
                    DISCOVERY_EV
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Events;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            recovered.store(true, Ordering::SeqCst);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

#[test]
fn crd_lists_are_cluster_scoped_use_discovery_filters_bound_continuation_and_never_query_custom_resources()
 {
    const DISCOVERY_CRD: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"apiextensions.k8s.io/v1","resources":[{"name":"customresourcedefinitions","singularName":"customresourcedefinition","namespaced":false,"kind":"CustomResourceDefinition","verbs":["list","get"]}]}"#;
    const LIST: &str = r#"{"kind":"CustomResourceDefinitionList","apiVersion":"apiextensions.k8s.io/v1","metadata":{"continue":"private-next"},"items":[{"metadata":{"name":"widgets.example.com","namespace":"ignored","uid":"crd-1"},"spec":{"group":"example.com","scope":"Namespaced","names":{"kind":"Widget","plural":"widgets"},"conversion":{"strategy":"Webhook","webhook":{"clientConfig":{"url":"https://private.invalid/convert","caBundle":"private-ca"}}},"versions":[{"name":"v1","served":true,"storage":true,"schema":{"openAPIV3Schema":{"description":"private-description"}}}]},"status":{"conditions":[{"type":"Established","status":"True","message":"private-message"}]}}]}"#;
    const LAST: &str = r#"{"kind":"CustomResourceDefinitionList","apiVersion":"apiextensions.k8s.io/v1","metadata":{},"items":[]}"#;
    for namespace in [Some("team-a"), None] {
        let server = Server::start(false, |request| {
            (
                200,
                if request.contains("/customresourcedefinitions?") {
                    if request.contains("continue=") {
                        LAST
                    } else {
                        LIST
                    }
                } else {
                    DISCOVERY_CRD
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "crds", config(&server.url(false)));
            let mut request = server_request(vec![id.clone()]);
            request.kind = Kind::Customresourcedefinitions;
            request.namespace = namespace.map(str::to_string);
            request.query = Some(resources::ServerQuery {
                exact_name: "widgets.example.com".into(),
                label_selector: "app=web".into(),
            });
            let first = resource_query::list(cache.clone(), request.clone())
                .await
                .unwrap()
                .remove(0);
            assert!(first.ok && first.partial);
            assert_eq!(first.rows[0].ready.as_deref(), None);
            assert_eq!(first.rows[0].status.as_deref(), Some("Estabelecido"));
            assert_eq!(
                first.rows[0].detail.as_deref(),
                Some(
                    "Grupo: example.com; kind: Widget; escopo: Namespaced; versões: v1 (servida, armazenada)"
                )
            );
            let reference = first.rows[0].reference.as_ref().unwrap();
            assert_eq!(
                (&*reference.group, &*reference.version, &*reference.resource),
                ("apiextensions.k8s.io", "v1", "customresourcedefinitions")
            );
            assert_eq!(reference.namespace.as_deref(), None);
            let wire = serde_json::to_string(&first).unwrap();
            for private in [
                "private-next",
                "private.invalid",
                "private-ca",
                "private-description",
                "private-message",
                "Webhook",
                "ignored",
            ] {
                assert!(!wire.contains(private), "{private}");
            }
            request.cursors.insert(id, first.continuation.unwrap());
            let next = resource_query::list(cache, request)
                .await
                .unwrap()
                .remove(0);
            assert!(
                next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty()
            );
            let requests = server.requests.lock().unwrap();
            let lists: Vec<_> = requests
                .iter()
                .filter(|r| r.contains("/customresourcedefinitions?"))
                .collect();
            assert_eq!(lists.len(), 2);
            for request in &lists {
                assert!(
                    request.starts_with(
                        "GET /apis/apiextensions.k8s.io/v1/customresourcedefinitions?"
                    )
                );
                assert!(
                    request.contains("limit=500")
                        && request.contains("fieldSelector=metadata.name%3Dwidgets.example.com")
                );
                assert!(request.contains("labelSelector=app%3Dweb"));
            }
            assert!(lists[1].contains("continue=private-next"));
            assert!(
                requests
                    .iter()
                    .any(|r| r.starts_with("GET /apis/apiextensions.k8s.io/v1 "))
            );
            // Only discovery and the CRD list: custom resources, Secrets and Pods are never queried.
            assert!(
                requests
                    .iter()
                    .all(|r| r.starts_with("GET /apis/apiextensions.k8s.io/v1")
                        && (r.starts_with("GET /apis/apiextensions.k8s.io/v1 ")
                            || r.starts_with(
                                "GET /apis/apiextensions.k8s.io/v1/customresourcedefinitions?"
                            )))
            );
            // The exact-name filter is a query parameter; only the request path is checked.
            assert!(
                requests
                    .iter()
                    .all(|r| !r.split('?').next().unwrap().contains("example.com")
                        && !r.contains("/widgets")
                        && !r.contains("/namespaces/")
                        && !r.contains("/secrets")
                        && !r.contains("/pods"))
            );
        });
    }
}

#[test]
fn crd_missing_discovery_or_list_denial_is_isolated_from_pods() {
    const DISCOVERY_CRD: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"apiextensions.k8s.io/v1","resources":[{"name":"customresourcedefinitions","singularName":"customresourcedefinition","namespaced":false,"kind":"CustomResourceDefinition","verbs":["list","get"]}]}"#;
    const EMPTY: &str = r#"{"kind":"CustomResourceDefinitionList","apiVersion":"apiextensions.k8s.io/v1","metadata":{},"items":[]}"#;
    for (phase, code) in [
        ("discovery", 404),
        ("discovery", 403),
        ("list", 403),
        ("list", 404),
    ] {
        let error: &'static str = Box::leak(serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,"reason":"Denied","message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
        let recovered = Arc::new(AtomicBool::new(false));
        let restored = recovered.clone();
        let server = Server::start(false, move |request| {
            if restored.load(Ordering::SeqCst) {
                return (
                    200,
                    if request.contains("/pods?") {
                        PODS
                    } else {
                        DISCOVERY
                    },
                );
            }
            if phase == "discovery" || request.contains("/customresourcedefinitions?") {
                (code, error)
            } else {
                (200, DISCOVERY_CRD)
            }
        });
        let healthy = Server::start(false, |request| {
            (
                200,
                if request.contains("/customresourcedefinitions?") {
                    EMPTY
                } else {
                    DISCOVERY_CRD
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let bad = register(&cache, "unsupported", config(&server.url(false)));
            let good = register(&cache, "healthy", config(&healthy.url(false)));
            let mut request = server_request(vec![bad.clone(), good]);
            request.kind = Kind::Customresourcedefinitions;
            let result = resource_query::list(cache.clone(), request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty());
            assert_eq!(result[0].denied, code == 403);
            let error = result[0].error.as_ref().unwrap();
            assert!(error.contains(if code == 403 { "Sem permissão" } else { "404" }));
            assert!(!error.contains("synthetic-secret") && !error.contains("private.invalid"));
            assert!(result[1].ok && result[1].rows.is_empty() && !result[1].partial);
            recovered.store(true, Ordering::SeqCst);
            let pods = resource_query::list(cache, server_request(vec![bad]))
                .await
                .unwrap();
            assert!(pods[0].ok && pods[0].rows.len() == 1);
        });
    }
}

/// The cluster-scoped classes added to the catalog after the first 27 kinds: the kind, its API
/// group and the kind name the API reports in discovery and in the list.
const CLUSTER_CLASS_APIS: [(Kind, &str, &str, &str); 12] = [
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

/// Discovery of `group/v1` as the API server answers it, with only the resources named.
fn group_discovery(group: &str, resources: &[(&str, &str)]) -> &'static str {
    let resources: Vec<_> = resources
        .iter()
        .map(|(plural, kind)| {
            serde_json::json!({"name": plural, "singularName": plural.trim_end_matches('s'),
                "namespaced": false, "kind": kind, "verbs": ["list", "get"]})
        })
        .collect();
    Box::leak(
        serde_json::json!({"kind":"APIResourceList","apiVersion":"v1",
            "groupVersion": format!("{group}/v1"), "resources": resources})
        .to_string()
        .into_boxed_str(),
    )
}

#[test]
fn cluster_class_lists_use_group_discovery_cluster_paths_and_bound_continuation() {
    for (kind, plural, group, kind_name) in CLUSTER_CLASS_APIS {
        let discovery = group_discovery(group, &[(plural, kind_name)]);
        let first: &'static str = Box::leak(
            serde_json::json!({"kind": format!("{kind_name}List"), "apiVersion": format!("{group}/v1"),
                "metadata": {"continue": "private-next"},
                "items": [{"metadata": {"name": "local-pod", "namespace": "ignored", "uid": "cc-1"},
                    "description": "private-description",
                    "spec": {"drivers": [{"name": "d.csi", "nodeID": "private-node-id"}],
                        "paramRef": {"name": "private-param-name"},
                        "validations": [{"expression": "private-cel", "message": "private-message"}],
                        "variables": [{"name": "private-variable"}],
                        "auditAnnotations": [{"key": "private-audit"}]},
                    "webhooks": [{"name": "private-webhook",
                        "clientConfig": {"url": "https://private-url.example.com",
                            "caBundle": "private-ca-bundle",
                            "service": {"name": "private-svc", "namespace": "private-svc-ns", "path": "/private-path"}},
                        "namespaceSelector": {"matchLabels": {"team": "private-selector"}},
                        "objectSelector": {"matchLabels": {"app": "private-object"}}}],
                    "parameters": {"secretName": "private-parameter"}}]})
            .to_string()
            .into_boxed_str(),
        );
        let last: &'static str = Box::leak(
            serde_json::json!({"kind": format!("{kind_name}List"), "apiVersion": format!("{group}/v1"),
                "metadata": {}, "items": []})
            .to_string()
            .into_boxed_str(),
        );
        for namespace in [Some("team-a"), None] {
            let list_path = format!("/{plural}?");
            let server = Server::start(false, move |request| {
                (
                    200,
                    if request.contains(&list_path) {
                        if request.contains("continue=") {
                            last
                        } else {
                            first
                        }
                    } else {
                        discovery
                    },
                )
            });
            tauri::async_runtime::block_on(async {
                let cache = ClientCache::default();
                let id = register(&cache, "classes", config(&server.url(false)));
                let mut request = server_request(vec![id.clone()]);
                request.kind = kind;
                request.namespace = namespace.map(str::to_string);
                let page = resource_query::list(cache.clone(), request.clone())
                    .await
                    .unwrap()
                    .remove(0);
                assert!(page.ok && page.partial, "{plural}");
                assert!(!page.denied && page.error.is_none(), "{plural}");
                let row = &page.rows[0];
                assert_eq!(row.namespace, None, "{plural}");
                assert_eq!(row.ready, None);
                let reference = row.reference.as_ref().unwrap();
                assert_eq!(
                    (&*reference.group, &*reference.version, &*reference.resource),
                    (group, "v1", plural)
                );
                assert_eq!(reference.namespace.as_deref(), None, "{plural}");
                let wire = serde_json::to_string(&page).unwrap();
                for private in [
                    "private-next",
                    "private-description",
                    "private-node-id",
                    "private-parameter",
                    "private-csr-request",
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
                    "ignored",
                ] {
                    assert!(!wire.contains(private), "{plural} leaked {private}");
                }
                request.cursors.insert(id, page.continuation.unwrap());
                let next = resource_query::list(cache, request)
                    .await
                    .unwrap()
                    .remove(0);
                assert!(
                    next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty(),
                    "{plural}"
                );
                let requests = server.requests.lock().unwrap();
                let lists: Vec<_> = requests
                    .iter()
                    .filter(|r| r.contains(&format!("/{plural}?")))
                    .collect();
                assert_eq!(lists.len(), 2, "{plural}");
                for list in &lists {
                    assert!(
                        list.starts_with(&format!("GET /apis/{group}/v1/{plural}?")),
                        "{list}"
                    );
                    assert!(
                        list.contains("limit=500")
                            && list.contains("fieldSelector=metadata.name%3Dlocal-pod")
                            && list.contains("labelSelector=app%3Dweb"),
                        "{list}"
                    );
                }
                assert!(lists[1].contains("continue=private-next"));
                // One discovery, the pages and nothing else: no namespaced path, no Secret, no
                // object of another kind, and nothing but reads.
                assert!(
                    requests.iter().all(|r| r.starts_with("GET ")
                        && !r.contains("/namespaces/")
                        && !r.contains("/secrets")
                        && !r.contains("/persistentvolumes")
                        && !r.contains("/nodes")
                        && !r.contains("/pods")),
                    "{plural}"
                );
                assert!(
                    requests
                        .iter()
                        .any(|r| r.starts_with(&format!("GET /apis/{group}/v1 "))
                            || r.starts_with(&format!("GET /apis/{group}/v1?"))),
                    "{plural}: group discovery"
                );
            });
        }
    }
}

#[test]
fn cluster_class_missing_api_or_rbac_is_told_apart_and_does_not_break_other_contexts_or_pods() {
    for (kind, plural, group, kind_name) in CLUSTER_CLASS_APIS {
        let discovery = group_discovery(group, &[(plural, kind_name)]);
        let empty: &'static str = Box::leak(
            serde_json::json!({"kind": format!("{kind_name}List"), "apiVersion": format!("{group}/v1"),
                "metadata": {}, "items": []})
            .to_string()
            .into_boxed_str(),
        );
        for (phase, code) in [
            ("discovery", 404),
            ("discovery", 403),
            ("list", 403),
            ("list", 404),
        ] {
            let error: &'static str = Box::leak(
                serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,
                    "reason":"Denied","message":"synthetic-secret https://private.invalid"})
                .to_string()
                .into_boxed_str(),
            );
            let recovered = Arc::new(AtomicBool::new(false));
            let restored = recovered.clone();
            let server = Server::start(false, move |request| {
                if restored.load(Ordering::SeqCst) {
                    return (
                        200,
                        if request.contains("/pods?") {
                            PODS
                        } else {
                            DISCOVERY
                        },
                    );
                }
                if phase == "discovery" || request.contains(&format!("/{plural}?")) {
                    (code, error)
                } else {
                    (200, discovery)
                }
            });
            let healthy = Server::start(false, move |request| {
                (
                    200,
                    if request.contains(&format!("/{plural}?")) {
                        empty
                    } else {
                        discovery
                    },
                )
            });
            tauri::async_runtime::block_on(async {
                let cache = ClientCache::default();
                let bad = register(&cache, "unsupported", config(&server.url(false)));
                let good = register(&cache, "healthy", config(&healthy.url(false)));
                let mut request = server_request(vec![bad.clone(), good]);
                request.kind = kind;
                let result = resource_query::list(cache.clone(), request).await.unwrap();
                // Denied and unavailable are two different answers, and neither is "empty".
                assert!(!result[0].ok && result[0].rows.is_empty(), "{plural}");
                assert_eq!(result[0].denied, code == 403, "{plural} {phase} {code}");
                let message = result[0].error.as_ref().unwrap();
                assert!(
                    message.contains(if code == 403 { "Sem permissão" } else { "404" }),
                    "{plural}: {message}"
                );
                assert!(
                    !message.contains("synthetic-secret") && !message.contains("private.invalid")
                );
                // The healthy context answered empty: reachable, allowed, with nothing in it.
                assert!(
                    result[1].ok
                        && result[1].rows.is_empty()
                        && !result[1].partial
                        && !result[1].denied
                        && result[1].error.is_none(),
                    "{plural}"
                );
                recovered.store(true, Ordering::SeqCst);
                let pods = resource_query::list(cache, server_request(vec![bad]))
                    .await
                    .unwrap();
                assert!(pods[0].ok && pods[0].rows.len() == 1, "{plural}");
            });
        }
    }
}

#[test]
fn a_group_that_answers_without_the_resource_is_an_unavailable_api_not_an_empty_list() {
    // A cluster that serves the group but not this resource (VolumeAttributesClass before it was
    // served as v1, or an IngressClass-less distribution): discovery answers 200 without it.
    for (kind, plural, group, _) in CLUSTER_CLASS_APIS {
        let other = if group == "storage.k8s.io" {
            ("storageclasses", "StorageClass")
        } else {
            ("somethingelse", "SomethingElse")
        };
        let discovery = group_discovery(group, &[other]);
        let server = Server::start(false, move |_| (200, discovery));
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "missing-resource", config(&server.url(false)));
            let mut request = server_request(vec![id]);
            request.kind = kind;
            let result = resource_query::list(cache, request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty(), "{plural}");
            assert!(!result[0].denied, "{plural}");
            assert!(!result[0].partial && result[0].continuation.is_none());
            let message = result[0].error.as_ref().unwrap();
            assert!(
                message.contains("não foi encontrado na API do cluster"),
                "{plural}: {message}"
            );
            // The list itself is never requested when discovery says the API is not there.
            assert!(
                server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .all(|r| !r.contains(&format!("/{plural}?"))),
                "{plural}"
            );
        });
    }
}

#[test]
fn volumeattributesclasses_are_pinned_to_v1_and_never_fall_back_to_a_beta_version() {
    // Before 1.34 the API was served as v1beta1 only: its group-version `storage.k8s.io/v1` does
    // not list it, so the list is unavailable, and no request is made to the beta version.
    let discovery = group_discovery("storage.k8s.io", &[("storageclasses", "StorageClass")]);
    let server = Server::start(false, move |_| (200, discovery));
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "no-vac", config(&server.url(false)));
        let mut request = server_request(vec![id]);
        request.kind = Kind::Volumeattributesclasses;
        let result = resource_query::list(cache, request).await.unwrap();
        assert!(!result[0].ok && !result[0].denied);
        assert!(
            server
                .requests
                .lock()
                .unwrap()
                .iter()
                .all(|r| !r.contains("v1beta1") && !r.contains("v1alpha1"))
        );
    });
}

/// The namespaced kinds added after the cluster-scoped classes: the kind, its plural, the API
/// group (empty for the core group) and the kind name the API reports.
const NAMESPACED_APIS: [(Kind, &str, &str, &str); 4] = [
    (Kind::Leases, "leases", "coordination.k8s.io", "Lease"),
    (Kind::Limitranges, "limitranges", "", "LimitRange"),
    (Kind::Resourcequotas, "resourcequotas", "", "ResourceQuota"),
    (Kind::Podtemplates, "podtemplates", "", "PodTemplate"),
];

/// Discovery of a namespaced resource, as the API server answers it for `v1` or `group/v1`.
fn namespaced_discovery(group: &str, resources: &[(&str, &str)]) -> &'static str {
    let resources: Vec<_> = resources
        .iter()
        .map(|(plural, kind)| {
            serde_json::json!({"name": plural, "singularName": plural.trim_end_matches('s'),
                "namespaced": true, "kind": kind, "verbs": ["list", "get"]})
        })
        .collect();
    let group_version = if group.is_empty() {
        "v1".to_string()
    } else {
        format!("{group}/v1")
    };
    Box::leak(
        serde_json::json!({"kind":"APIResourceList","apiVersion":"v1",
            "groupVersion": group_version, "resources": resources})
        .to_string()
        .into_boxed_str(),
    )
}

/// The path prefix of the API group: `/api/v1` for the core group, `/apis/<group>/v1` for the rest.
fn api_base(group: &str) -> String {
    if group.is_empty() {
        "/api/v1".to_string()
    } else {
        format!("/apis/{group}/v1")
    }
}

#[test]
fn namespaced_lists_use_discovery_namespace_or_all_paths_and_bound_continuation() {
    for (kind, plural, group, kind_name) in NAMESPACED_APIS {
        let discovery = namespaced_discovery(group, &[(plural, kind_name)]);
        let api_version = if group.is_empty() {
            "v1".to_string()
        } else {
            format!("{group}/v1")
        };
        let first: &'static str = Box::leak(
            serde_json::json!({"kind": format!("{kind_name}List"), "apiVersion": api_version,
                "metadata": {"continue": "private-next"},
                "items": [{"metadata": {"name": "local-pod", "namespace": "team-a", "uid": "ns-1"},
                    "spec": {"holderIdentity": "holder", "hard": {"pods": "1"}, "limits": [{"type": "Pod"}]},
                    "template": {"spec": {"containers": [{"name": "app", "image": "private-image",
                        "command": ["private-command"],
                        "env": [{"name": "TOKEN", "value": "private-env-value"}]}]}}}]})
            .to_string()
            .into_boxed_str(),
        );
        let last: &'static str = Box::leak(
            serde_json::json!({"kind": format!("{kind_name}List"), "apiVersion": api_version,
                "metadata": {}, "items": []})
            .to_string()
            .into_boxed_str(),
        );
        let base = api_base(group);
        for namespace in [Some("team-a"), None] {
            let list_path = format!("/{plural}?");
            let server = Server::start(false, move |request| {
                (
                    200,
                    if request.contains(&list_path) {
                        if request.contains("continue=") {
                            last
                        } else {
                            first
                        }
                    } else {
                        discovery
                    },
                )
            });
            tauri::async_runtime::block_on(async {
                let cache = ClientCache::default();
                let id = register(&cache, "namespaced", config(&server.url(false)));
                let mut request = server_request(vec![id.clone()]);
                request.kind = kind;
                request.namespace = namespace.map(str::to_string);
                let page = resource_query::list(cache.clone(), request.clone())
                    .await
                    .unwrap()
                    .remove(0);
                assert!(page.ok && page.partial, "{plural}");
                assert!(!page.denied && page.error.is_none(), "{plural}");
                let row = &page.rows[0];
                // A namespaced kind keeps the namespace the server reported, in the row and in
                // the reference that opens it.
                assert_eq!(row.namespace.as_deref(), Some("team-a"), "{plural}");
                assert_eq!(row.ready, None);
                let reference = row.reference.as_ref().unwrap();
                assert_eq!(
                    (&*reference.group, &*reference.version, &*reference.resource),
                    (group, "v1", plural)
                );
                assert_eq!(reference.namespace.as_deref(), Some("team-a"), "{plural}");
                // The summary is all that leaves the backend: no command, argument, environment
                // value, image or continuation token.
                let wire = serde_json::to_string(&page).unwrap();
                for private in [
                    "private-next",
                    "private-image",
                    "private-command",
                    "private-env-value",
                    "TOKEN",
                ] {
                    assert!(!wire.contains(private), "{plural} leaked {private}");
                }
                request.cursors.insert(id, page.continuation.unwrap());
                let next = resource_query::list(cache, request)
                    .await
                    .unwrap()
                    .remove(0);
                assert!(
                    next.ok && !next.partial && next.continuation.is_none() && next.rows.is_empty(),
                    "{plural}"
                );
                let requests = server.requests.lock().unwrap();
                let lists: Vec<_> = requests
                    .iter()
                    .filter(|r| r.contains(&format!("/{plural}?")))
                    .collect();
                assert_eq!(lists.len(), 2, "{plural}");
                let expected = match namespace {
                    Some(namespace) => format!("GET {base}/namespaces/{namespace}/{plural}?"),
                    None => format!("GET {base}/{plural}?"),
                };
                for list in &lists {
                    assert!(list.starts_with(&expected), "{list} vs {expected}");
                    assert!(
                        list.contains("limit=500")
                            && list.contains("fieldSelector=metadata.name%3Dlocal-pod")
                            && list.contains("labelSelector=app%3Dweb"),
                        "{list}"
                    );
                }
                assert!(lists[1].contains("continue=private-next"));
                // Group discovery, the pages and nothing else: no Secret, no Pod, no workload that
                // refers to the object, no Node, and nothing but reads.
                assert!(
                    requests.iter().all(|r| r.starts_with("GET ")
                        && !r.contains("/secrets")
                        && !r.contains("/pods")
                        && !r.contains("/nodes")
                        && !r.contains("/deployments")
                        && !r.contains("/persistentvolume")),
                    "{plural}"
                );
                assert!(
                    requests
                        .iter()
                        .any(|r| r.starts_with(&format!("GET {base} "))
                            || r.starts_with(&format!("GET {base}?"))),
                    "{plural}: group discovery"
                );
            });
        }
    }
}

#[test]
fn namespaced_missing_api_or_rbac_is_told_apart_and_does_not_break_other_contexts_or_pods() {
    for (kind, plural, group, kind_name) in NAMESPACED_APIS {
        let discovery = namespaced_discovery(group, &[(plural, kind_name)]);
        let empty: &'static str = Box::leak(
            serde_json::json!({"kind": format!("{kind_name}List"), "apiVersion": "v1",
                "metadata": {}, "items": []})
            .to_string()
            .into_boxed_str(),
        );
        for (phase, code) in [
            ("discovery", 404),
            ("discovery", 403),
            ("list", 403),
            ("list", 404),
        ] {
            let error: &'static str = Box::leak(
                serde_json::json!({"kind":"Status","apiVersion":"v1","status":"Failure","code":code,
                    "reason":"Denied","message":"synthetic-secret https://private.invalid"})
                .to_string()
                .into_boxed_str(),
            );
            let recovered = Arc::new(AtomicBool::new(false));
            let restored = recovered.clone();
            let server = Server::start(false, move |request| {
                if restored.load(Ordering::SeqCst) {
                    return (
                        200,
                        if request.contains("/pods?") {
                            PODS
                        } else {
                            DISCOVERY
                        },
                    );
                }
                if phase == "discovery" || request.contains(&format!("/{plural}?")) {
                    (code, error)
                } else {
                    (200, discovery)
                }
            });
            let healthy = Server::start(false, move |request| {
                (
                    200,
                    if request.contains(&format!("/{plural}?")) {
                        empty
                    } else {
                        discovery
                    },
                )
            });
            tauri::async_runtime::block_on(async {
                let cache = ClientCache::default();
                let bad = register(&cache, "unsupported", config(&server.url(false)));
                let good = register(&cache, "healthy", config(&healthy.url(false)));
                let mut request = server_request(vec![bad.clone(), good]);
                request.kind = kind;
                let result = resource_query::list(cache.clone(), request).await.unwrap();
                // Denied and unavailable are two different answers, and neither is "empty".
                assert!(!result[0].ok && result[0].rows.is_empty(), "{plural}");
                assert_eq!(result[0].denied, code == 403, "{plural} {phase} {code}");
                let message = result[0].error.as_ref().unwrap();
                assert!(
                    message.contains(if code == 403 { "Sem permissão" } else { "404" }),
                    "{plural}: {message}"
                );
                assert!(
                    !message.contains("synthetic-secret") && !message.contains("private.invalid")
                );
                // The healthy context answered empty: reachable, allowed, with nothing in it.
                assert!(
                    result[1].ok
                        && result[1].rows.is_empty()
                        && !result[1].partial
                        && !result[1].denied
                        && result[1].error.is_none(),
                    "{plural}"
                );
                recovered.store(true, Ordering::SeqCst);
                let pods = resource_query::list(cache, server_request(vec![bad]))
                    .await
                    .unwrap();
                assert!(pods[0].ok && pods[0].rows.len() == 1, "{plural}");
            });
        }
    }
}

#[test]
fn a_namespaced_group_that_answers_without_the_resource_is_unavailable_not_empty() {
    // A cluster that serves the group but not this resource: discovery answers 200 without it.
    for (kind, plural, group, _) in NAMESPACED_APIS {
        let discovery = namespaced_discovery(group, &[("somethingelse", "SomethingElse")]);
        let server = Server::start(false, move |_| (200, discovery));
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "missing-resource", config(&server.url(false)));
            let mut request = server_request(vec![id]);
            request.kind = kind;
            let result = resource_query::list(cache, request).await.unwrap();
            assert!(!result[0].ok && result[0].rows.is_empty(), "{plural}");
            assert!(!result[0].denied, "{plural}");
            assert!(!result[0].partial && result[0].continuation.is_none());
            let message = result[0].error.as_ref().unwrap();
            assert!(
                message.contains("não foi encontrado na API do cluster"),
                "{plural}: {message}"
            );
            assert!(
                server
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .all(|r| !r.contains(&format!("/{plural}?"))),
                "{plural}"
            );
        });
    }
}

#[test]
fn a_namespaced_lease_is_pinned_to_coordination_v1_and_never_asks_for_a_beta_version() {
    // `coordination.k8s.io/v1` is the only version asked for; a cluster that does not list Leases
    // there is unavailable, and nothing is requested from another version.
    let discovery = namespaced_discovery("coordination.k8s.io", &[("other", "Other")]);
    let server = Server::start(false, move |_| (200, discovery));
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "no-leases", config(&server.url(false)));
        let mut request = server_request(vec![id]);
        request.kind = Kind::Leases;
        let result = resource_query::list(cache, request).await.unwrap();
        assert!(!result[0].ok && !result[0].denied);
        assert!(
            server
                .requests
                .lock()
                .unwrap()
                .iter()
                .all(|r| !r.contains("v1beta1") && !r.contains("v1alpha"))
        );
    });
}
