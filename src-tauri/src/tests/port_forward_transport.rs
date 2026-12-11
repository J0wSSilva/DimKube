//! Port-forward end to end over loopback: a synthetic Kubernetes API (plain reads plus the
//! `pods/portforward` WebSocket tunnel with the real framing of the `v4.channel.k8s.io` protocol) in
//! front of synthetic TCP servers that play the program inside the Pod. A local program connects to
//! the port the app opened and its bytes make the whole trip and back. No cluster, no external
//! network.
use super::*;
use futures_util::{SinkExt, StreamExt};
use port_forward::{
    ForwardInfo, ForwardState, Loopback, MAX_CONNECTIONS, OpenRequest, PortForwardHub,
    open_forward, plan_forward,
};
use resources::ResourceRef;
use serde_json::json;
use std::net::{SocketAddr, TcpListener as StdListener};
use std::sync::atomic::AtomicUsize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};

const NS: &str = "team-a";
const WINDOW: &str = "main";
const POD_PATH: &str = "/api/v1/namespaces/team-a/pods/";
const SERVICE_PATH: &str = "/api/v1/namespaces/team-a/services/web";
const SLICES_PATH: &str = "/apis/discovery.k8s.io/v1/namespaces/team-a/endpointslices";

#[derive(Default)]
struct ApiState {
    /// Reply by path (without the query): status and body.
    replies: Mutex<HashMap<String, (u16, String)>>,
    /// Where the program of a Pod listens, by Pod and port.
    upstream: Mutex<HashMap<(String, u16), SocketAddr>>,
    /// Answer a tunnel request with this status instead of upgrading it.
    tunnel_status: Mutex<Option<u16>>,
    /// Say this on the error channel of the tunnel instead of connecting.
    remote_error: Mutex<Option<String>>,
    log: Mutex<Vec<String>>,
    heads: Mutex<Vec<String>>,
    tunnels: AtomicUsize,
}

struct PfApi {
    address: SocketAddr,
    state: Arc<ApiState>,
}

impl PfApi {
    fn start() -> Self {
        let std_listener = StdListener::bind("127.0.0.1:0").unwrap();
        std_listener.set_nonblocking(true).unwrap();
        let address = std_listener.local_addr().unwrap();
        let state = Arc::new(ApiState::default());
        let shared = state.clone();
        tauri::async_runtime::spawn(async move {
            let listener = TcpListener::from_std(std_listener).unwrap();
            while let Ok((stream, _)) = listener.accept().await {
                tauri::async_runtime::spawn(handle(stream, shared.clone()));
            }
        });
        Self { address, state }
    }

    fn url(&self) -> String {
        format!("http://{}", self.address)
    }

    fn reply(&self, path: &str, status: u16, body: Value) {
        self.state
            .replies
            .lock()
            .unwrap()
            .insert(path.to_string(), (status, body.to_string()));
    }

    fn forget(&self, path: &str) {
        self.state.replies.lock().unwrap().remove(path);
    }

    fn pod(&self, name: &str, uid: &str, phase: &str) {
        self.reply(
            &format!("{POD_PATH}{name}"),
            200,
            pod_json(name, uid, phase),
        );
    }

    fn serves(&self, pod: &str, port: u16, address: SocketAddr) {
        self.state
            .upstream
            .lock()
            .unwrap()
            .insert((pod.to_string(), port), address);
    }

    fn calls(&self) -> Vec<String> {
        self.state.log.lock().unwrap().clone()
    }

    fn tunnel_calls(&self) -> Vec<String> {
        self.calls()
            .into_iter()
            .filter(|call| call.contains("/portforward"))
            .collect()
    }
}

fn pod_json(name: &str, uid: &str, phase: &str) -> Value {
    json!({"apiVersion": "v1", "kind": "Pod",
        "metadata": {"name": name, "namespace": NS, "uid": uid},
        "spec": {"containers": [{"name": "app", "ports": [
            {"name": "http", "containerPort": 8080, "protocol": "TCP"},
            {"containerPort": 9090, "protocol": "TCP"}]}]},
        "status": {"phase": phase}})
}

fn service_json(kind: &str, ports: Value) -> Value {
    json!({"apiVersion": "v1", "kind": "Service",
        "metadata": {"name": "web", "namespace": NS, "uid": "svc-uid"},
        "spec": {"type": kind, "ports": ports, "selector": {"app": "web"}}})
}

fn endpoint(pod: &str, uid: &str, ready: Option<bool>) -> Value {
    let conditions = ready.map_or(json!({}), |ready| json!({"ready": ready}));
    json!({"addresses": ["10.0.0.1"], "conditions": conditions,
        "targetRef": {"kind": "Pod", "name": pod, "namespace": NS, "uid": uid}})
}

fn slice_list(slices: Vec<(Value, Value)>) -> Value {
    let items: Vec<Value> = slices
        .into_iter()
        .enumerate()
        .map(|(index, (ports, endpoints))| {
            json!({"apiVersion": "discovery.k8s.io/v1", "kind": "EndpointSlice",
                "metadata": {"name": format!("web-{index}"), "namespace": NS, "uid": format!("slice-{index}"),
                    "labels": {"kubernetes.io/service-name": "web"}},
                "addressType": "IPv4", "ports": ports, "endpoints": endpoints})
        })
        .collect();
    json!({"apiVersion": "discovery.k8s.io/v1", "kind": "EndpointSliceList", "metadata": {}, "items": items})
}

fn status_body(code: u16, message: &str) -> String {
    json!({"apiVersion": "v1", "kind": "Status", "status": "Failure", "code": code,
        "reason": "x", "message": message})
    .to_string()
}

async fn handle(stream: TcpStream, state: Arc<ApiState>) {
    let mut buffer = [0u8; 8192];
    let mut head = String::new();
    for _ in 0..300 {
        let read = stream.peek(&mut buffer).await.unwrap_or(0);
        let text = String::from_utf8_lossy(&buffer[..read]).to_string();
        if let Some(end) = text.find("\r\n\r\n") {
            head = text[..end].to_string();
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    if head.is_empty() {
        return;
    }
    let target = head.split(' ').nth(1).unwrap_or("").to_string();
    let method = head.split(' ').next().unwrap_or("").to_string();
    let lower = head.to_ascii_lowercase();
    state.log.lock().unwrap().push(format!("{method} {target}"));
    let path = target.split('?').next().unwrap_or("").to_string();
    let mut stream = stream;
    if lower.contains("upgrade: websocket") && path.ends_with("/portforward") {
        state.heads.lock().unwrap().push(lower.clone());
        let forced = *state.tunnel_status.lock().unwrap();
        if let Some(code) = forced {
            let mut consumed = vec![0u8; head.len() + 4];
            let _ = stream.read_exact(&mut consumed).await;
            let body = if code == 200 {
                "plain".to_string()
            } else {
                status_body(code, "synthetic refusal")
            };
            let _ = stream
                .write_all(
                    format!(
                        "HTTP/1.1 {code} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .as_bytes(),
                )
                .await;
            return;
        }
        // The handshake callback has this signature by contract.
        #[allow(clippy::result_large_err)]
        let callback = |_: &Request, mut response: Response| -> Result<Response, ErrorResponse> {
            response.headers_mut().insert(
                "Sec-WebSocket-Protocol",
                "v4.channel.k8s.io".parse().unwrap(),
            );
            Ok(response)
        };
        let Ok(socket) = tokio_tungstenite::accept_hdr_async(stream, callback).await else {
            return;
        };
        let pod = path
            .trim_start_matches(POD_PATH)
            .trim_end_matches("/portforward")
            .to_string();
        let port = target
            .split("ports=")
            .nth(1)
            .and_then(|rest| rest.split('&').next())
            .and_then(|value| value.parse::<u16>().ok())
            .unwrap_or(0);
        state.tunnels.fetch_add(1, Ordering::SeqCst);
        kubelet(socket, pod, port, state).await;
        return;
    }
    let mut consumed = vec![0u8; head.len() + 4];
    let _ = stream.read_exact(&mut consumed).await;
    let found = state.replies.lock().unwrap().get(&path).cloned();
    let (code, body) = found.unwrap_or_else(|| (404, status_body(404, "not found")));
    let body = if lower.contains("partialobjectmetadata") && code == 200 {
        let object: Value = serde_json::from_str(&body).unwrap();
        json!({"apiVersion": "meta.k8s.io/v1", "kind": "PartialObjectMetadata",
            "metadata": object["metadata"]})
        .to_string()
    } else {
        body
    };
    let _ = stream
        .write_all(
            format!(
                "HTTP/1.1 {code} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .as_bytes(),
        )
        .await;
    let _ = stream.shutdown().await;
}

/// What the kubelet does for the port of a Pod: say which port each channel is for, dial the
/// program in the Pod and carry the bytes, or say on the error channel why it could not.
async fn kubelet(
    mut socket: WebSocketStream<TcpStream>,
    pod: String,
    port: u16,
    state: Arc<ApiState>,
) {
    let init = |channel: u8| Message::binary(vec![channel, (port & 0xff) as u8, (port >> 8) as u8]);
    if socket.send(init(0)).await.is_err() || socket.send(init(1)).await.is_err() {
        return;
    }
    let fail = |text: String| Message::binary([vec![1u8], text.into_bytes()].concat());
    let refusal = state.remote_error.lock().unwrap().clone();
    if let Some(text) = refusal {
        let _ = socket.send(fail(text)).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        return;
    }
    let target = state.upstream.lock().unwrap().get(&(pod, port)).copied();
    let Some(tcp) = (match target {
        Some(address) => TcpStream::connect(address).await.ok(),
        None => None,
    }) else {
        let _ = socket
            .send(fail(format!(
                "error forwarding port {port} to pod: dial tcp4 127.0.0.1:{port}: connect: connection refused"
            )))
            .await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        return;
    };
    let (mut tcp_read, mut tcp_write) = tcp.into_split();
    let (mut sink, mut stream) = socket.split();
    let to_program = async {
        while let Some(Ok(message)) = stream.next().await {
            match message {
                Message::Binary(bytes) if bytes.len() > 1 && bytes[0] == 0 => {
                    if tcp_write.write_all(&bytes[1..]).await.is_err() {
                        break;
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
        let _ = tcp_write.shutdown().await;
    };
    let from_program = async {
        let mut buffer = vec![0u8; 16 * 1024];
        loop {
            let read = tcp_read.read(&mut buffer).await.unwrap_or(0);
            if read == 0 {
                break;
            }
            let mut frame = vec![0u8];
            frame.extend_from_slice(&buffer[..read]);
            if sink.send(Message::binary(frame)).await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    };
    futures_util::future::join(to_program, from_program).await;
}

/// A program in a Pod: says `banner` when someone connects, then repeats what it receives. Counts
/// the connections it got. `silent` keeps connections open without ever answering.
async fn program(banner: &'static str, silent: bool) -> (SocketAddr, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let seen = Arc::new(AtomicUsize::new(0));
    let counter = seen.clone();
    tauri::async_runtime::spawn(async move {
        while let Ok((mut connection, _)) = listener.accept().await {
            counter.fetch_add(1, Ordering::SeqCst);
            tauri::async_runtime::spawn(async move {
                if silent {
                    let mut sink = [0u8; 64];
                    while matches!(connection.read(&mut sink).await, Ok(n) if n > 0) {}
                    return;
                }
                if !banner.is_empty() && connection.write_all(banner.as_bytes()).await.is_err() {
                    return;
                }
                let mut buffer = vec![0u8; 16 * 1024];
                loop {
                    match connection.read(&mut buffer).await {
                        Ok(0) | Err(_) => break,
                        Ok(read) => {
                            if connection.write_all(&buffer[..read]).await.is_err() {
                                break;
                            }
                        }
                    }
                }
                let _ = connection.shutdown().await;
            });
        }
    });
    (address, seen)
}

struct World {
    api: PfApi,
    cache: ClientCache,
    hub: PortForwardHub,
    connection: String,
}

fn world() -> World {
    let api = PfApi::start();
    api.pod("web", "uid-1", "Running");
    let cache = ClientCache::default();
    let connection = register(&cache, "pf", config(&api.url()));
    World {
        api,
        cache,
        hub: PortForwardHub::default(),
        connection,
    }
}

impl World {
    fn pod_ref(&self, name: &str, uid: &str) -> ResourceRef {
        ResourceRef {
            connection_id: self.connection.clone(),
            group: String::new(),
            version: "v1".into(),
            resource: "pods".into(),
            namespace: Some(NS.into()),
            name: name.into(),
            uid: uid.into(),
        }
    }

    fn service_ref(&self) -> ResourceRef {
        ResourceRef {
            resource: "services".into(),
            ..self.pod_ref("web", "svc-uid")
        }
    }

    fn open_in(
        &self,
        window: &str,
        reference: &ResourceRef,
        remote: u16,
        local: u16,
        address: Loopback,
    ) -> Result<ForwardInfo, String> {
        tauri::async_runtime::block_on(open_forward(
            &self.cache,
            &self.hub,
            window,
            &OpenRequest {
                reference: reference.clone(),
                remote_port: remote,
                local_port: local,
                address,
                follow: false,
            },
        ))
    }

    fn open(
        &self,
        reference: &ResourceRef,
        remote: u16,
        local: u16,
    ) -> Result<ForwardInfo, String> {
        self.open_in(WINDOW, reference, remote, local, Loopback::V4)
    }

    fn info(&self, id: &str) -> ForwardInfo {
        self.hub
            .list(WINDOW)
            .into_iter()
            .find(|info| info.id == id)
            .unwrap()
    }

    fn wait_state(&self, id: &str, wanted: ForwardState) -> ForwardInfo {
        crate::run_stub::wait_until(Duration::from_secs(10), || {
            Some(self.info(id)).filter(|info| info.state == wanted)
        })
        .unwrap_or_else(|| panic!("session never became {wanted:?}: {:?}", self.info(id)))
    }
}

fn free_port() -> u16 {
    StdListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

/// Whether the port can be taken right now (a session that still holds it makes this fail).
fn port_is_free(port: u16) -> bool {
    StdListener::bind(("127.0.0.1", port)).is_ok()
}

fn wait_free(port: u16) -> bool {
    crate::run_stub::wait_until(Duration::from_secs(10), || port_is_free(port).then_some(()))
        .is_some()
}

async fn local(port: u16) -> TcpStream {
    tokio::time::timeout(
        Duration::from_secs(5),
        TcpStream::connect(("127.0.0.1", port)),
    )
    .await
    .expect("connect timed out")
    .expect("local connection refused")
}

async fn read_exactly(connection: &mut TcpStream, length: usize) -> Vec<u8> {
    let mut data = vec![0u8; length];
    tokio::time::timeout(Duration::from_secs(20), connection.read_exact(&mut data))
        .await
        .expect("read timed out")
        .expect("read failed");
    data
}

/// True when the connection is closed by the other side without sending anything more.
async fn closed_by_peer(connection: &mut TcpStream) -> bool {
    let mut byte = [0u8; 1];
    matches!(
        tokio::time::timeout(Duration::from_secs(10), connection.read(&mut byte)).await,
        Ok(Ok(0) | Err(_))
    )
}

fn pattern(length: usize, seed: u8) -> Vec<u8> {
    (0..length)
        .map(|index| (index as u8).wrapping_mul(31).wrapping_add(seed))
        .collect()
}

#[test]
fn pod_forward_carries_real_traffic_both_ways_on_loopback_only() {
    let world = world();
    let (address, seen) = tauri::async_runtime::block_on(program("hello from the pod\n", false));
    world.api.serves("web", 8080, address);
    let info = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    assert_eq!(info.address, "127.0.0.1");
    assert_ne!(info.local_port, 0);
    assert_eq!(info.kind, "pod");
    assert_eq!(info.pod, "web");
    assert_eq!(info.remote_port, 8080);
    assert_eq!(info.state, ForwardState::Listening);
    assert_eq!(info.message, None);
    // Opening resolves the target; the tunnel is only made when someone connects.
    assert!(world.api.tunnel_calls().is_empty());

    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert_eq!(read_exactly(&mut client, 19).await, b"hello from the pod\n");
        // 1 MiB each way, byte for byte, written and read at the same time.
        let payload = pattern(1024 * 1024, 7);
        let (mut reader, mut writer) = client.into_split();
        let sent = payload.clone();
        let writer_task = tauri::async_runtime::spawn(async move {
            writer.write_all(&sent).await.unwrap();
            writer
        });
        let mut echoed = vec![0u8; payload.len()];
        tokio::time::timeout(Duration::from_secs(30), reader.read_exact(&mut echoed))
            .await
            .expect("echo timed out")
            .unwrap();
        assert!(echoed == payload, "the echoed bytes differ from the sent");
        // The client leaves: both halves are dropped and the tunnel is closed behind it.
        drop(writer_task.await.unwrap());
        drop(reader);
    });
    assert_eq!(seen.load(Ordering::SeqCst), 1);

    let tunnels = world.api.tunnel_calls();
    assert_eq!(tunnels.len(), 1);
    assert!(tunnels[0].contains("/api/v1/namespaces/team-a/pods/web/portforward"));
    assert!(tunnels[0].contains("ports=8080"));
    let head = world.api.state.heads.lock().unwrap()[0].clone();
    assert!(head.contains("authorization: bearer synthetic-token"));
    assert!(head.contains("v4.channel.k8s.io"));

    let done = crate::run_stub::wait_until(Duration::from_secs(10), || {
        let now = world.info(&info.id);
        (now.active == 0).then_some(now)
    })
    .unwrap();
    assert_eq!(done.total, 1);
    assert_eq!(done.failed, 0);
    assert_eq!(done.bytes_out, 1024 * 1024);
    assert_eq!(done.bytes_in, 1024 * 1024 + 19);
    assert_eq!(done.state, ForwardState::Listening);
}

#[test]
fn many_connections_at_once_each_get_their_own_tunnel() {
    let world = world();
    let (address, seen) = tauri::async_runtime::block_on(program("", false));
    world.api.serves("web", 8080, address);
    let info = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    tauri::async_runtime::block_on(async {
        let mut tasks = vec![];
        for index in 0..10u8 {
            let port = info.local_port;
            tasks.push(tauri::async_runtime::spawn(async move {
                let mut client = local(port).await;
                let payload = pattern(64 * 1024 + usize::from(index), index);
                client.write_all(&payload).await.unwrap();
                assert!(read_exactly(&mut client, payload.len()).await == payload);
            }));
        }
        for task in tasks {
            task.await.unwrap();
        }
    });
    assert_eq!(seen.load(Ordering::SeqCst), 10);
    assert_eq!(world.api.tunnel_calls().len(), 10);
    let done = crate::run_stub::wait_until(Duration::from_secs(10), || {
        let now = world.info(&info.id);
        (now.active == 0).then_some(now)
    })
    .unwrap();
    assert_eq!((done.total, done.failed), (10, 0));
}

#[test]
fn a_service_is_resolved_to_its_first_ready_pod_and_the_named_target_port() {
    let world = world();
    let (address, seen) = tauri::async_runtime::block_on(program("from a\n", false));
    world.api.serves("pod-a", 8080, address);
    world.api.pod("pod-a", "uid-a", "Running");
    world.api.reply(
        SERVICE_PATH,
        200,
        service_json(
            "ClusterIP",
            json!([{"name": "http", "port": 80, "targetPort": "http-name", "protocol": "TCP"},
                   {"name": "metrics", "port": 9100, "targetPort": 9100, "protocol": "TCP"},
                   {"name": "dns", "port": 53, "protocol": "UDP"}]),
        ),
    );
    world.api.reply(
        SLICES_PATH,
        200,
        slice_list(vec![(
            json!([{"name": "http", "port": 8080, "protocol": "TCP"},
                       {"name": "metrics", "port": 9100, "protocol": "TCP"}]),
            json!([
                endpoint("pod-z", "uid-z", Some(true)),
                endpoint("pod-b", "uid-b", Some(false)),
                endpoint("pod-a", "uid-a", None)
            ]),
        )]),
    );
    let info = world.open(&world.service_ref(), 80, 0).unwrap();
    assert_eq!(info.kind, "service");
    assert_eq!(
        info.pod, "pod-a",
        "sorted by name, the not-ready pod-b skipped"
    );
    assert_eq!(info.service_port, Some(80));
    assert_eq!(
        info.remote_port, 8080,
        "the named targetPort as the slice resolved it"
    );
    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert_eq!(read_exactly(&mut client, 7).await, b"from a\n");
    });
    assert_eq!(seen.load(Ordering::SeqCst), 1);
    let tunnels = world.api.tunnel_calls();
    assert!(
        tunnels[0].contains("/pods/pod-a/portforward"),
        "{tunnels:?}"
    );
    assert!(tunnels[0].contains("ports=8080"));
    // The Service was asked for its slices by the label that ties them to it.
    assert!(
        world
            .api
            .calls()
            .iter()
            .any(|call| call.contains("labelSelector=kubernetes.io%2Fservice-name%3Dweb"))
    );
    // UDP is not tunnelled.
    let udp = world.open(&world.service_ref(), 53, 0).unwrap_err();
    assert!(udp.contains("UDP") && udp.contains("TCP"), "{udp}");
}

#[test]
fn a_service_without_a_usable_endpoint_binds_nothing_and_says_why() {
    let world = world();
    world.api.pod("pod-a", "uid-a", "Running");
    let ports = json!([{"name": "http", "port": 80, "targetPort": 8080, "protocol": "TCP"}]);
    world
        .api
        .reply(SERVICE_PATH, 200, service_json("ClusterIP", ports));
    let tcp = json!([{"name": "http", "port": 8080, "protocol": "TCP"}]);
    let not_a_pod = json!({"addresses": ["10.0.0.9"], "conditions": {"ready": true},
        "targetRef": {"kind": "Node", "name": "node-1", "uid": "n"}});
    let other_namespace = json!({"addresses": ["10.0.0.9"], "conditions": {"ready": true},
        "targetRef": {"kind": "Pod", "name": "pod-a", "namespace": "team-b", "uid": "uid-a"}});
    let no_target = json!({"addresses": ["10.0.0.9"], "conditions": {"ready": true}});
    let terminating = json!({"addresses": ["10.0.0.9"], "conditions": {"ready": true, "terminating": true},
        "targetRef": {"kind": "Pod", "name": "pod-a", "namespace": NS, "uid": "uid-a"}});
    let cases: Vec<(&str, Value)> = vec![
        ("no slices", slice_list(vec![])),
        (
            "not ready",
            slice_list(vec![(
                tcp.clone(),
                json!([endpoint("pod-a", "uid-a", Some(false))]),
            )]),
        ),
        (
            "terminating",
            slice_list(vec![(tcp.clone(), json!([terminating]))]),
        ),
        (
            "not a pod",
            slice_list(vec![(tcp.clone(), json!([not_a_pod]))]),
        ),
        (
            "other namespace",
            slice_list(vec![(tcp.clone(), json!([other_namespace]))]),
        ),
        (
            "no target",
            slice_list(vec![(tcp.clone(), json!([no_target]))]),
        ),
        (
            "other port name",
            slice_list(vec![(
                json!([{"name": "metrics", "port": 8080, "protocol": "TCP"}]),
                json!([endpoint("pod-a", "uid-a", Some(true))]),
            )]),
        ),
        (
            "udp slice port",
            slice_list(vec![(
                json!([{"name": "http", "port": 8080, "protocol": "UDP"}]),
                json!([endpoint("pod-a", "uid-a", Some(true))]),
            )]),
        ),
    ];
    for (label, slices) in cases {
        world.api.reply(SLICES_PATH, 200, slices);
        let port = free_port();
        let error = world.open(&world.service_ref(), 80, port).unwrap_err();
        assert!(
            error.contains("não tem endpoints prontos"),
            "{label}: {error}"
        );
        assert!(port_is_free(port), "{label}: the port stayed bound");
        assert!(world.hub.list(WINDOW).is_empty(), "{label}");
    }
    assert!(world.api.tunnel_calls().is_empty());
}

#[test]
fn service_problems_are_refused_before_anything_is_bound() {
    let world = world();
    world.api.pod("pod-a", "uid-a", "Running");
    let tcp = json!([{"name": "http", "port": 8080, "protocol": "TCP"}]);
    let slices = |uid: &'static str| {
        slice_list(vec![(
            tcp.clone(),
            json!([endpoint("pod-a", uid, Some(true))]),
        )])
    };
    world.api.reply(
        SERVICE_PATH,
        200,
        service_json(
            "ExternalName",
            json!([{"name": "http", "port": 80, "protocol": "TCP"}]),
        ),
    );
    let port = free_port();
    let error = world.open(&world.service_ref(), 80, port).unwrap_err();
    assert!(error.contains("ExternalName"), "{error}");

    world.api.reply(
        SERVICE_PATH,
        200,
        service_json(
            "ClusterIP",
            json!([{"name": "http", "port": 80, "protocol": "TCP"}]),
        ),
    );
    world.api.reply(SLICES_PATH, 200, slices("uid-a"));
    let error = world.open(&world.service_ref(), 81, port).unwrap_err();
    assert!(
        error.contains("não declara a porta 81") && error.contains("80"),
        "{error}"
    );

    // The endpoint names a Pod that was replaced after the slice was written.
    world.api.reply(SLICES_PATH, 200, slices("uid-old"));
    let error = world.open(&world.service_ref(), 80, port).unwrap_err();
    assert!(error.contains("recriado"), "{error}");

    // The Pod of the endpoint is not running.
    world.api.reply(SLICES_PATH, 200, slices("uid-a"));
    world.api.pod("pod-a", "uid-a", "Pending");
    let error = world.open(&world.service_ref(), 80, port).unwrap_err();
    assert!(
        error.contains("não está em execução") && error.contains("Pending"),
        "{error}"
    );

    // The Service itself is not the one that was opened.
    world.api.pod("pod-a", "uid-a", "Running");
    let mut stale = world.service_ref();
    stale.uid = "svc-uid-old".into();
    let error = world.open(&stale, 80, port).unwrap_err();
    assert!(error.contains("recriado"), "{error}");

    assert!(port_is_free(port));
    assert!(world.hub.list(WINDOW).is_empty());
    assert!(world.api.tunnel_calls().is_empty());
}

#[test]
fn a_pod_that_cannot_receive_a_tunnel_is_refused_and_binds_nothing() {
    let world = world();
    let port = free_port();
    let mut deleting = pod_json("web", "uid-1", "Running");
    deleting["metadata"]["deletionTimestamp"] = json!("2026-10-28T10:00:00Z");
    let mut windows = pod_json("web", "uid-1", "Running");
    windows["spec"]["os"] = json!({"name": "windows"});
    let cases: Vec<(&str, u16, Value, &str)> = vec![
        (
            "pending",
            200,
            pod_json("web", "uid-1", "Pending"),
            "fase Pending",
        ),
        (
            "succeeded",
            200,
            pod_json("web", "uid-1", "Succeeded"),
            "fase Succeeded",
        ),
        ("deleting", 200, deleting, "sendo excluído"),
        ("windows", 200, windows, "Windows"),
        (
            "recreated",
            200,
            pod_json("web", "uid-2", "Running"),
            "recriado",
        ),
        ("gone", 404, json!({}), "não foi encontrado"),
    ];
    for (label, code, body, expected) in cases {
        if code == 404 {
            world.api.forget(&format!("{POD_PATH}web"));
        } else {
            world.api.reply(&format!("{POD_PATH}web"), code, body);
        }
        let error = world
            .open(&world.pod_ref("web", "uid-1"), 8080, port)
            .unwrap_err();
        assert!(error.contains(expected), "{label}: {error}");
        assert!(port_is_free(port), "{label}: the port stayed bound");
        assert!(world.hub.list(WINDOW).is_empty(), "{label}");
    }
    assert!(world.api.tunnel_calls().is_empty());
}

#[test]
fn a_busy_port_is_named_and_whoever_holds_it_is_not_disturbed() {
    let world = world();
    let (address, _) = tauri::async_runtime::block_on(program("", false));
    world.api.serves("web", 8080, address);
    let pod = world.pod_ref("web", "uid-1");

    // Another program listens on the loopback port.
    let holder = StdListener::bind("127.0.0.1:0").unwrap();
    let busy = holder.local_addr().unwrap().port();
    let error = world.open(&pod, 8080, busy).unwrap_err();
    assert!(
        error.contains(&format!("127.0.0.1:{busy}")) && error.contains("em uso"),
        "{error}"
    );
    // The other program still gets its connections: nothing was taken from it.
    let _client = std::net::TcpStream::connect(("127.0.0.1", busy)).unwrap();
    assert!(holder.accept().is_ok());
    drop(holder);

    // Another program listens on all addresses of the same port: the port is not free either.
    let wildcard = StdListener::bind("0.0.0.0:0").unwrap();
    let busy_all = wildcard.local_addr().unwrap().port();
    let error = world.open(&pod, 8080, busy_all).unwrap_err();
    assert!(
        error.contains("em uso") || error.contains("reservada"),
        "{error}"
    );
    drop(wildcard);

    // A session of the app holds a port: a second one says so, by name.
    let first = world.open(&pod, 8080, 0).unwrap();
    let error = world.open(&pod, 8080, first.local_port).unwrap_err();
    assert!(
        error.contains("outro port-forward do DimKube") && error.contains("web"),
        "{error}"
    );
    assert_eq!(world.hub.list(WINDOW).len(), 1);

    // After the holder is gone the same port can be asked for.
    let wanted = free_port();
    let reopened = world.open(&pod, 8080, wanted).unwrap();
    assert_eq!(reopened.local_port, wanted);
}

#[test]
fn only_the_two_loopback_addresses_can_be_asked_for() {
    let reference = json!({"connectionId": "c", "group": "", "version": "v1", "resource": "pods",
        "namespace": "team-a", "name": "web", "uid": "uid-1"});
    let request = |address: &str| {
        serde_json::from_value::<OpenRequest>(json!({"reference": reference, "remotePort": 80,
            "localPort": 0, "address": address}))
    };
    assert_eq!(request("127.0.0.1").unwrap().address, Loopback::V4);
    assert_eq!(request("::1").unwrap().address, Loopback::V6);
    for hostile in [
        "0.0.0.0",
        "::",
        "localhost",
        "127.0.0.2",
        "192.168.0.10",
        "10.0.0.1",
        "::ffff:127.0.0.1",
        "[::1]",
        "127.0.0.1:80",
        " 127.0.0.1",
        "",
    ] {
        assert!(request(hostile).is_err(), "{hostile:?} must be refused");
    }
    // Ports and unknown fields are checked by the types as well.
    for (field, value) in [
        ("remotePort", json!(70000)),
        ("localPort", json!(-1)),
        ("remotePort", json!("80")),
    ] {
        let mut body = json!({"reference": reference, "remotePort": 80, "localPort": 0, "address": "127.0.0.1"});
        body[field] = value;
        assert!(
            serde_json::from_value::<OpenRequest>(body).is_err(),
            "{field}"
        );
    }
    let extra = json!({"reference": reference, "remotePort": 80, "localPort": 0, "address": "127.0.0.1", "bind": "0.0.0.0"});
    assert!(serde_json::from_value::<OpenRequest>(extra).is_err());
}

#[test]
fn the_port_is_not_reachable_through_any_other_address_of_the_machine() {
    let world = world();
    let (address, _) = tauri::async_runtime::block_on(program("", false));
    world.api.serves("web", 8080, address);
    let info = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    // Every non-loopback IPv4 address of this machine, found without sending anything.
    let own = std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|socket| socket.connect("192.0.2.1:9").map(|()| socket))
        .and_then(|socket| socket.local_addr())
        .ok()
        .filter(|address| !address.ip().is_loopback() && !address.ip().is_unspecified());
    if let Some(own) = own {
        let attempt = std::net::TcpStream::connect_timeout(
            &SocketAddr::new(own.ip(), info.local_port),
            Duration::from_secs(2),
        );
        assert!(attempt.is_err(), "reachable through {}", own.ip());
    }
    let listening = std::net::TcpStream::connect(("127.0.0.1", info.local_port));
    assert!(listening.is_ok());
}

#[test]
fn an_ipv6_loopback_session_binds_only_the_ipv6_loopback() {
    let world = world();
    if StdListener::bind("[::1]:0").is_err() {
        eprintln!("skipped: this machine has no IPv6 loopback");
        return;
    }
    let (address, _) = tauri::async_runtime::block_on(program("v6\n", false));
    world.api.serves("web", 8080, address);
    let info = world
        .open_in(
            WINDOW,
            &world.pod_ref("web", "uid-1"),
            8080,
            0,
            Loopback::V6,
        )
        .unwrap();
    assert_eq!(info.address, "::1");
    tauri::async_runtime::block_on(async {
        let mut client = TcpStream::connect(("::1", info.local_port)).await.unwrap();
        assert_eq!(read_exactly(&mut client, 3).await, b"v6\n");
    });
    // The IPv4 loopback of the same port number does not reach it.
    assert!(std::net::TcpStream::connect(("127.0.0.1", info.local_port)).is_err());
    let busy = StdListener::bind("[::1]:0").unwrap();
    let error = world
        .open_in(
            WINDOW,
            &world.pod_ref("web", "uid-1"),
            8080,
            busy.local_addr().unwrap().port(),
            Loopback::V6,
        )
        .unwrap_err();
    assert!(error.contains("[::1]") || error.contains("::1:"), "{error}");
}

#[test]
fn sessions_belong_to_their_window() {
    let world = world();
    let (address, _) = tauri::async_runtime::block_on(program("", false));
    world.api.serves("web", 8080, address);
    let pod = world.pod_ref("web", "uid-1");
    let mine = world.open_in("one", &pod, 8080, 0, Loopback::V4).unwrap();
    let theirs = world.open_in("two", &pod, 8080, 0, Loopback::V4).unwrap();
    assert_ne!(mine.id, theirs.id);
    assert_ne!(mine.local_port, theirs.local_port);
    assert_eq!(world.hub.list("one").len(), 1);
    assert_eq!(world.hub.list("two").len(), 1);
    assert!(world.hub.list("three").is_empty());

    // Another window cannot close a session it does not own, by its id or by a similar name.
    for window in ["two", "three", "", "one ", "ONE"] {
        let error = tauri::async_runtime::block_on(world.hub.close(window, &mine.id)).unwrap_err();
        assert!(error.contains("desconhecido"), "{error}");
    }
    assert!(!port_is_free(mine.local_port));
    assert!(tauri::async_runtime::block_on(world.hub.close("one", "pf-999")).is_err());

    // A window that goes away takes only its own sessions and frees their ports.
    world.hub.close_window("one");
    assert!(world.hub.list("one").is_empty());
    assert!(wait_free(mine.local_port));
    assert_eq!(world.hub.list("two").len(), 1);
    assert!(!port_is_free(theirs.local_port));
    tauri::async_runtime::block_on(async {
        assert!(
            TcpStream::connect(("127.0.0.1", theirs.local_port))
                .await
                .is_ok()
        );
    });

    // Closing the app takes the rest.
    world.hub.close_all();
    assert!(world.hub.list("two").is_empty());
    assert!(wait_free(theirs.local_port));
}

#[test]
fn closing_a_session_frees_its_port_at_once_and_stops_the_traffic() {
    let world = world();
    let (address, _) = tauri::async_runtime::block_on(program("hi\n", false));
    world.api.serves("web", 8080, address);
    let info = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert_eq!(read_exactly(&mut client, 3).await, b"hi\n");
        // A connection in flight ends with the session.
        world.hub.close(WINDOW, &info.id).await.unwrap();
        assert!(closed_by_peer(&mut client).await);
    });
    // The port is free the moment `close` returned: no waiting.
    assert!(port_is_free(info.local_port));
    assert!(world.hub.list(WINDOW).is_empty());
    assert!(std::net::TcpStream::connect(("127.0.0.1", info.local_port)).is_err());
    let again = tauri::async_runtime::block_on(world.hub.close(WINDOW, &info.id)).unwrap_err();
    assert!(again.contains("desconhecido"));
    // The same port can be asked for again.
    let reopened = world
        .open(&world.pod_ref("web", "uid-1"), 8080, info.local_port)
        .unwrap();
    assert_eq!(reopened.local_port, info.local_port);
}

#[test]
fn a_replaced_connection_ends_only_its_own_sessions() {
    let world = world();
    let second = PfApi::start();
    second.pod("web", "uid-1", "Running");
    let other = register(&world.cache, "pf-other", config(&second.url()));
    let (address, _) = tauri::async_runtime::block_on(program("", false));
    world.api.serves("web", 8080, address);
    second.serves("web", 8080, address);
    let mine = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    let mut other_ref = world.pod_ref("web", "uid-1");
    other_ref.connection_id = other;
    let kept = world.open(&other_ref, 8080, 0).unwrap();

    world
        .cache
        .renew(std::slice::from_ref(&world.connection))
        .unwrap();
    crate::end_changed_terminals(&world.cache, &pty::PtyHub::default(), &world.hub);
    // Renewing invalidates every context of the same source; both rows share the first source name
    // only when the source is the same, which they are not.
    let ended = world.wait_state(&mine.id, ForwardState::Stopped);
    assert!(ended.message.unwrap().contains("a conexão mudou"));
    assert!(wait_free(mine.local_port));
    assert_eq!(world.info(&kept.id).state, ForwardState::Listening);
    assert!(!port_is_free(kept.local_port));
    // It stays listed, ended, until the user dismisses it.
    tauri::async_runtime::block_on(world.hub.close(WINDOW, &mine.id)).unwrap();
    assert_eq!(world.hub.list(WINDOW).len(), 1);
}

#[test]
fn a_pod_recreated_after_the_session_opened_is_never_given_the_traffic() {
    let world = world();
    let (address, seen) = tauri::async_runtime::block_on(program("old\n", false));
    world.api.serves("web", 8080, address);
    let info = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert_eq!(read_exactly(&mut client, 4).await, b"old\n");
    });
    assert_eq!(seen.load(Ordering::SeqCst), 1);
    let before = world.api.tunnel_calls().len();

    // The Pod is replaced under the same name.
    world.api.pod("web", "uid-2", "Running");
    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert!(closed_by_peer(&mut client).await);
    });
    let lost = world.wait_state(&info.id, ForwardState::TargetLost);
    let message = lost.message.unwrap();
    assert!(
        message.contains("recriado") && message.contains("UID"),
        "{message}"
    );
    assert_eq!(
        world.api.tunnel_calls().len(),
        before,
        "no tunnel to the new Pod"
    );
    assert_eq!(seen.load(Ordering::SeqCst), 1, "nothing reached a program");
    // Nothing is bound any more: the port is free and a new connection is refused.
    assert!(wait_free(info.local_port));
    assert!(std::net::TcpStream::connect(("127.0.0.1", info.local_port)).is_err());

    // A Pod that is simply gone ends a session the same way.
    world.api.pod("web", "uid-1", "Running");
    let second = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    world.api.forget(&format!("{POD_PATH}web"));
    tauri::async_runtime::block_on(async {
        let mut client = local(second.local_port).await;
        assert!(closed_by_peer(&mut client).await);
    });
    let gone = world.wait_state(&second.id, ForwardState::TargetLost);
    assert!(gone.message.unwrap().contains("não existe mais"));
    assert!(wait_free(second.local_port));
}

#[test]
fn what_the_cluster_says_when_the_program_refuses_is_shown_not_hidden() {
    let world = world();
    // Nothing listens in the Pod on this port: the kubelet answers on the error channel.
    let info = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert!(closed_by_peer(&mut client).await);
    });
    let failed = crate::run_stub::wait_until(Duration::from_secs(10), || {
        let now = world.info(&info.id);
        (now.failed == 1).then_some(now)
    })
    .unwrap();
    assert_eq!(failed.state, ForwardState::Listening, "the session goes on");
    let message = failed.message.unwrap();
    assert!(
        message.contains("8080") && message.contains("connection refused"),
        "{message}"
    );

    // Control characters and long texts from the cluster are cleaned and cut.
    *world.api.state.remote_error.lock().unwrap() =
        Some(format!("bad\u{1b}[31m\nline\r\n{}", "x".repeat(5000)));
    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert!(closed_by_peer(&mut client).await);
    });
    let again = crate::run_stub::wait_until(Duration::from_secs(10), || {
        let now = world.info(&info.id);
        (now.failed == 2).then_some(now)
    })
    .unwrap();
    let message = again.message.unwrap();
    assert!(!message.chars().any(char::is_control), "{message:?}");
    assert!(message.chars().count() < 800, "{}", message.len());
}

#[test]
fn a_cluster_that_refuses_the_tunnel_is_named_without_losing_the_session() {
    let world = world();
    let info = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    for (code, expected) in [
        (403, "pods/portforward"),
        (200, "WebSocket"),
        (400, "WebSocket"),
        (500, "WebSocket"),
    ] {
        *world.api.state.tunnel_status.lock().unwrap() = Some(code);
        let wanted = world.info(&info.id).failed + 1;
        tauri::async_runtime::block_on(async {
            let mut client = local(info.local_port).await;
            assert!(closed_by_peer(&mut client).await, "{code}");
        });
        let now = crate::run_stub::wait_until(Duration::from_secs(10), || {
            let now = world.info(&info.id);
            (now.failed == wanted).then_some(now)
        })
        .unwrap_or_else(|| panic!("{code}: {:?}", world.info(&info.id)));
        let message = now.message.unwrap();
        assert!(message.contains(expected), "{code}: {message}");
        assert_eq!(now.state, ForwardState::Listening, "{code}");
    }
}

#[test]
fn limits_of_sessions_and_of_simultaneous_connections_are_enforced() {
    let world = World {
        hub: PortForwardHub::with_limit(2),
        ..world()
    };
    let (address, seen) = tauri::async_runtime::block_on(program("", true));
    world.api.serves("web", 8080, address);
    let pod = world.pod_ref("web", "uid-1");
    let first = world.open(&pod, 8080, 0).unwrap();
    world.open(&pod, 8080, 0).unwrap();
    let port = free_port();
    let error = world.open(&pod, 8080, port).unwrap_err();
    assert!(error.contains("Limite de 2"), "{error}");
    assert!(port_is_free(port));

    // One more connection than the session carries is closed at once and counted.
    let mut held = vec![];
    tauri::async_runtime::block_on(async {
        for _ in 0..MAX_CONNECTIONS {
            held.push(local(first.local_port).await);
        }
        let reached = crate::run_stub::wait_until(Duration::from_secs(20), || {
            (seen.load(Ordering::SeqCst) == MAX_CONNECTIONS as usize).then_some(())
        });
        assert!(
            reached.is_some(),
            "only {} tunnels",
            seen.load(Ordering::SeqCst)
        );
        let mut extra = local(first.local_port).await;
        assert!(closed_by_peer(&mut extra).await);
    });
    let now = world.info(&first.id);
    assert_eq!(now.active, MAX_CONNECTIONS);
    assert_eq!(now.failed, 1);
    assert!(now.message.unwrap().contains("32 conexões"));
    drop(held);
    let idle = crate::run_stub::wait_until(Duration::from_secs(20), || {
        let now = world.info(&first.id);
        (now.active == 0).then_some(now)
    });
    assert!(idle.is_some(), "connections were not released");
}

#[test]
fn the_plan_reads_the_target_and_binds_nothing() {
    let world = world();
    let pod =
        tauri::async_runtime::block_on(plan_forward(&world.cache, &world.pod_ref("web", "uid-1")))
            .unwrap();
    assert_eq!(pod.pod.as_deref(), Some("web"));
    assert_eq!(pod.problem, None);
    let ports: Vec<(u16, Option<&str>)> = pod
        .ports
        .iter()
        .map(|p| (p.port, p.name.as_deref()))
        .collect();
    assert_eq!(ports, vec![(8080, Some("http")), (9090, None)]);
    assert_eq!(pod.ports[0].target.as_deref(), Some("app"));

    world.api.pod("web", "uid-1", "Pending");
    let pending =
        tauri::async_runtime::block_on(plan_forward(&world.cache, &world.pod_ref("web", "uid-1")))
            .unwrap();
    assert!(pending.problem.unwrap().contains("Pending"));

    world.api.reply(
        SERVICE_PATH,
        200,
        service_json(
            "ClusterIP",
            json!([{"name": "http", "port": 80, "targetPort": "http", "protocol": "TCP"},
                   {"name": "admin", "port": 81, "targetPort": 9000, "protocol": "TCP"}]),
        ),
    );
    world.api.reply(
        SLICES_PATH,
        200,
        slice_list(vec![(
            json!([{"name": "http", "port": 8080, "protocol": "TCP"}]),
            json!([
                endpoint("pod-b", "uid-b", Some(true)),
                endpoint("pod-a", "uid-a", Some(true))
            ]),
        )]),
    );
    let service =
        tauri::async_runtime::block_on(plan_forward(&world.cache, &world.service_ref())).unwrap();
    assert_eq!(service.pod.as_deref(), Some("pod-a"));
    assert_eq!(service.problem, None);
    assert_eq!(service.ports[0].endpoints, Some(2));
    assert_eq!(service.ports[0].target.as_deref(), Some("http"));
    assert_eq!(
        service.ports[1].endpoints,
        Some(0),
        "no Pod serves the second port"
    );

    world.api.reply(SLICES_PATH, 200, slice_list(vec![]));
    let empty =
        tauri::async_runtime::block_on(plan_forward(&world.cache, &world.service_ref())).unwrap();
    assert!(empty.problem.unwrap().contains("não tem endpoints prontos"));
    assert_eq!(empty.pod, None);

    assert!(world.api.tunnel_calls().is_empty());
    assert!(world.hub.list(WINDOW).is_empty());
}

#[test]
fn targets_that_are_not_pods_or_services_and_bad_requests_are_refused() {
    let world = world();
    let mut deployment = world.pod_ref("web", "uid-1");
    deployment.group = "apps".into();
    deployment.resource = "deployments".into();
    let mut secret = world.pod_ref("web", "uid-1");
    secret.resource = "secrets".into();
    let mut cluster_wide = world.pod_ref("web", "uid-1");
    cluster_wide.namespace = None;
    let mut custom = world.pod_ref("web", "uid-1");
    custom.group = "example.com".into();
    custom.resource = "widgets".into();
    for reference in [&deployment, &secret, &cluster_wide, &custom] {
        let error = world.open(reference, 80, 0).unwrap_err();
        assert!(
            error.contains("só está disponível para Pods e Services") || error.contains("inválida"),
            "{error}"
        );
        assert!(tauri::async_runtime::block_on(plan_forward(&world.cache, reference)).is_err());
    }
    let pod = world.pod_ref("web", "uid-1");
    assert!(world.open(&pod, 0, 0).unwrap_err().contains("1 e 65535"));
    let mut unknown = pod.clone();
    unknown.connection_id = "no-such-connection".into();
    assert!(world.open(&unknown, 80, 0).is_err());
    let mut bad_uid = pod.clone();
    bad_uid.uid = "uid/../1".into();
    assert!(world.open(&bad_uid, 80, 0).is_err());
    assert!(
        world.api.calls().is_empty(),
        "nothing was asked of the cluster: {:?}",
        world.api.calls()
    );
    assert!(world.hub.list(WINDOW).is_empty());
}

#[test]
fn two_sessions_that_ask_for_any_port_get_different_ones() {
    let world = world();
    let pod = world.pod_ref("web", "uid-1");
    let a = world.open(&pod, 8080, 0).unwrap();
    let b = world.open(&pod, 8080, 0).unwrap();
    assert_ne!(a.local_port, b.local_port);
    assert_ne!(a.id, b.id);
    let ids: Vec<String> = world.hub.list(WINDOW).into_iter().map(|i| i.id).collect();
    assert_eq!(ids, vec![a.id, b.id]);
}

#[path = "port_forward_sessions.rs"]
mod sessions;

#[path = "port_forward_follow.rs"]
mod follow;

// --- the mark of a context after the forward was opened ----------------------------------

fn mark(world: &World, mode: Option<crate::protection::Mode>) {
    let identity = world.cache.connections.identity(&world.connection).unwrap();
    world
        .cache
        .connections
        .protection()
        .replace_modes(mode.map(|mode| (identity, mode)).into_iter().collect());
}

#[test]
fn a_forward_opened_before_the_mark_carries_nothing_while_the_context_is_marked() {
    use crate::protection::Mode;
    let world = world();
    let (address, _seen) = tauri::async_runtime::block_on(program("hello\n", false));
    world.api.serves("web", 8080, address);
    let info = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();

    for (mode, word) in [
        (Mode::ReadOnly, "somente leitura"),
        (Mode::Protected, "protegido"),
    ] {
        mark(&world, Some(mode));
        let before = world.api.tunnel_calls().len();
        tauri::async_runtime::block_on(async {
            let mut client = local(info.local_port).await;
            assert!(
                closed_by_peer(&mut client).await,
                "{mode:?}: traffic went through"
            );
        });
        // No tunnel was asked of the cluster, and the forward says why instead of going quiet.
        assert_eq!(world.api.tunnel_calls().len(), before, "{mode:?}");
        let now = crate::run_stub::wait_until(Duration::from_secs(10), || {
            Some(world.info(&info.id)).filter(|now| now.failed >= 1 && now.message.is_some())
        })
        .unwrap();
        assert_eq!(now.state, ForwardState::Listening, "{mode:?}");
        assert!(now.message.unwrap().contains(word), "{mode:?}");
    }

    // A probe is a tunnel too: refused, with the same sentence, and nothing sent.
    let before = world.api.tunnel_calls().len();
    let probe = tauri::async_runtime::block_on(port_forward::probe_forward(
        &world.cache,
        &world.hub,
        WINDOW,
        &info.id,
    ))
    .unwrap();
    assert!(!probe.ok && probe.message.contains("protegido"));
    assert_eq!(world.api.tunnel_calls().len(), before);

    // Unlocked, the same forward carries traffic again.
    mark(&world, Some(Mode::Protected));
    crate::protection::unlock_connection(
        &world.cache.connections,
        &world.connection,
        5,
        std::time::Instant::now(),
    )
    .unwrap();
    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert_eq!(read_exactly(&mut client, 6).await, b"hello\n");
    });
    assert_eq!(world.api.tunnel_calls().len(), before + 1);
    // And with the mark off, too.
    mark(&world, None);
    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert_eq!(read_exactly(&mut client, 6).await, b"hello\n");
    });
}
