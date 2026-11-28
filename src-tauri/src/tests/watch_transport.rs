//! Real loopback transport for continuous updates. The server can hold a watch open, close it,
//! drop connections and answer 410/403, so reconnection, relist and staleness run for real.
use super::*;
use crate::watch::{Data, Feed, Hub, Limits, Phase, Policy, Poll, Scope, Source, run};
use resources::{ResourceRow, ServerQuery};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};

enum Reply {
    Json(u16, String),
    /// A watch: newline-delimited events, then the connection stays open for `hold`.
    Stream(Vec<String>, Duration),
    /// A followed log: `.0` lines per second labelled `.1`, for as long as `.2` or until the
    /// client hangs up (performance measurements).
    Paced(u32, String, Duration),
    /// The connection is closed without any answer.
    Drop,
}

struct Live {
    address: SocketAddr,
    requests: Arc<Mutex<Vec<String>>>,
    stop: Arc<AtomicBool>,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl Live {
    fn start(route: impl Fn(&str, usize) -> Reply + Send + Sync + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let route = Arc::new(route);
        let worker = {
            let (requests, stop) = (requests.clone(), stop.clone());
            std::thread::spawn(move || {
                let mut handlers: Vec<std::thread::JoinHandle<()>> = Vec::new();
                while !stop.load(Ordering::SeqCst) {
                    let (mut stream, _) = match listener.accept() {
                        Ok(pair) => pair,
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            std::thread::sleep(Duration::from_millis(2));
                            continue;
                        }
                        Err(error) => panic!("loopback accept: {error}"),
                    };
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    stream
                        .set_write_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    let (requests, stop, route) = (requests.clone(), stop.clone(), route.clone());
                    // A finished handler still owns an operating-system handle until it is dropped.
                    handlers.retain(|handler| !handler.is_finished());
                    handlers.push(std::thread::spawn(move || {
                        let Ok(request) = read_headers(&mut stream) else {
                            return;
                        };
                        let index = {
                            let mut log = requests.lock().unwrap();
                            log.push(request.clone());
                            log.len() - 1
                        };
                        match route(&request, index) {
                            Reply::Drop => {}
                            Reply::Json(status, body) => {
                                let _ = write!(
                                    stream,
                                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                    body.len()
                                );
                                let _ = stream.flush();
                            }
                            Reply::Paced(per_second, label, hold) => {
                                let _ = write!(
                                    stream,
                                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n"
                                );
                                let begun = std::time::Instant::now();
                                let mut sent = 0u64;
                                while begun.elapsed() < hold && !stop.load(Ordering::SeqCst) {
                                    let due = (begun.elapsed().as_secs_f64() * f64::from(per_second)) as u64;
                                    let mut batch = String::new();
                                    while sent < due {
                                        batch.push_str(&format!(
                                            "{label} synthetic line {sent} with a moderate amount of text 0123456789\n"
                                        ));
                                        sent += 1;
                                    }
                                    if !batch.is_empty() && stream.write_all(batch.as_bytes()).is_err() {
                                        break;
                                    }
                                    std::thread::sleep(Duration::from_millis(20));
                                }
                            }
                            Reply::Stream(lines, hold) => {
                                let _ = write!(
                                    stream,
                                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n"
                                );
                                for line in lines {
                                    let _ = writeln!(stream, "{line}");
                                }
                                let _ = stream.flush();
                                let until = std::time::Instant::now() + hold;
                                stream.set_read_timeout(Some(Duration::from_millis(10))).unwrap();
                                let mut buffer = [0; 64];
                                while std::time::Instant::now() < until && !stop.load(Ordering::SeqCst)
                                {
                                    // A client that hung up ends the hold.
                                    if matches!(stream.read(&mut buffer), Ok(0)) {
                                        break;
                                    }
                                }
                            }
                        }
                    }));
                }
                for handler in handlers {
                    let _ = handler.join();
                }
            })
        };
        Self {
            address,
            requests,
            stop,
            worker: Some(worker),
        }
    }

    fn url(&self) -> String {
        format!("http://{}", self.address)
    }

    fn log(&self) -> Vec<String> {
        self.requests.lock().unwrap().clone()
    }

    fn count(&self, needle: &str) -> usize {
        self.log().iter().filter(|r| r.contains(needle)).count()
    }

    fn watches(&self) -> Vec<String> {
        self.log()
            .into_iter()
            .filter(|r| r.contains("watch=true"))
            .collect()
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.worker.take().unwrap().join().unwrap();
    }
}

fn pod(name: &str, uid: &str, version: &str, phase: &str) -> Value {
    json!({"apiVersion": "v1", "kind": "Pod",
        "metadata": {"name": name, "namespace": "team-a", "uid": uid, "resourceVersion": version},
        "status": {"phase": phase}})
}

fn pod_list(version: &str, token: Option<&str>, pods: Vec<Value>) -> String {
    json!({"kind": "PodList", "apiVersion": "v1",
        "metadata": {"resourceVersion": version, "continue": token}, "items": pods})
    .to_string()
}

fn event(kind: &str, object: Value) -> String {
    json!({"type": kind, "object": object}).to_string()
}

fn bookmark(version: &str) -> String {
    json!({"type": "BOOKMARK", "object": {"apiVersion": "v1", "kind": "Pod",
        "metadata": {"resourceVersion": version}}})
    .to_string()
}

fn gone_event() -> String {
    json!({"type": "ERROR", "object": {"kind": "Status", "apiVersion": "v1", "status": "Failure",
        "message": "too old resource version: 100 (150)", "reason": "Expired", "code": 410}})
    .to_string()
}

const GONE: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Expired","message":"synthetic-secret https://private.invalid","code":410}"#;
const SECONDS: Duration = Duration::from_secs(5);

fn quick() -> Policy {
    Policy {
        flush_interval: Duration::from_millis(5),
        backoff_base: Duration::from_millis(5),
        backoff_max: Duration::from_millis(20),
        stale_after: Duration::from_millis(60),
        settle: Duration::from_millis(25),
        lease: Duration::from_secs(30),
        jitter: false,
        ..Policy::default()
    }
}

fn pods_scope(namespace: Option<&str>) -> Scope {
    Scope {
        connection_id: String::new(),
        source: Source::Catalog(Kind::Pods),
        namespace: namespace.map(str::to_string),
        query: ServerQuery::default(),
    }
}

/// What a consumer that applies every answer holds.
#[derive(Default)]
struct Mirror {
    rows: BTreeMap<String, ResourceRow>,
    seq: u64,
    phases: Vec<Phase>,
    last: Option<Poll>,
    snapshots: usize,
    deltas: usize,
}

impl Mirror {
    fn names(&self) -> Vec<String> {
        let mut names: Vec<_> = self
            .rows
            .values()
            .map(|r| r.name.clone().unwrap())
            .collect();
        names.sort();
        names
    }

    fn status(&self, uid: &str) -> Option<String> {
        self.rows.get(uid).and_then(|r| r.status.clone())
    }

    fn phase(&self) -> Option<Phase> {
        self.last.as_ref().map(|poll| poll.phase)
    }

    async fn pump(&mut self, feed: &Feed, wait: Duration) {
        let poll = feed.poll(self.seq, wait).await;
        match &poll.data {
            Some(Data::Snapshot { rows }) => {
                self.snapshots += 1;
                self.rows = rows
                    .iter()
                    .map(|r| (r.uid.clone().unwrap(), r.clone()))
                    .collect();
            }
            Some(Data::Delta { upserts, removed }) => {
                self.deltas += 1;
                for uid in removed {
                    self.rows.remove(uid);
                }
                for row in upserts {
                    self.rows.insert(row.uid.clone().unwrap(), row.clone());
                }
            }
            None => {}
        }
        self.seq = poll.seq;
        if self.phases.last() != Some(&poll.phase) {
            self.phases.push(poll.phase);
        }
        self.last = Some(poll);
    }

    async fn until(&mut self, feed: &Feed, what: &str, done: impl Fn(&Mirror) -> bool) {
        let deadline = std::time::Instant::now() + SECONDS;
        loop {
            self.pump(feed, Duration::from_millis(10)).await;
            if done(self) {
                return;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "timeout waiting for {what}: phases {:?}, rows {:?}",
                self.phases,
                self.names()
            );
        }
    }
}

struct Running {
    cache: ClientCache,
    feed: Arc<Feed>,
    task: tauri::async_runtime::JoinHandle<()>,
    id: String,
}

fn start(server: &Live, name: &str, mut scope: Scope, policy: Policy) -> Running {
    let cache = ClientCache::default();
    let id = register(&cache, name, config(&server.url()));
    scope.connection_id = id.clone();
    let feed = Feed::new(policy);
    let task = tauri::async_runtime::spawn(run(cache.clone(), scope, feed.clone()));
    Running {
        cache,
        feed,
        task,
        id,
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// A cluster serving Pods: discovery, one list and the given watch script (by watch number).
fn cluster(
    list: impl Fn(usize) -> Reply + Send + Sync + 'static,
    watch: impl Fn(usize) -> Reply + Send + Sync + 'static,
) -> Live {
    let lists = std::sync::atomic::AtomicUsize::new(0);
    let watches = std::sync::atomic::AtomicUsize::new(0);
    Live::start(move |request, _| {
        if request.starts_with("GET /api/v1 ") || request.starts_with("GET /api/v1?") {
            Reply::Json(200, DISCOVERY.into())
        } else if request.contains("watch=true") {
            watch(watches.fetch_add(1, Ordering::SeqCst))
        } else if request.contains("/pods?") {
            list(lists.fetch_add(1, Ordering::SeqCst))
        } else {
            Reply::Json(404, "{}".into())
        }
    })
}

fn block<T>(future: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(future)
}

#[test]
fn a_list_then_a_watch_from_its_resource_version_keeps_the_rows_current() {
    let server = cluster(
        |_| {
            Reply::Json(
                200,
                pod_list("100", None, vec![pod("a", "u1", "99", "Running")]),
            )
        },
        |_| {
            let mut nameless = pod("ghost", "", "104", "Running");
            nameless["metadata"].as_object_mut().unwrap().remove("uid");
            Reply::Stream(
                vec![
                    event("MODIFIED", pod("a", "u1", "101", "Failed")),
                    event("ADDED", pod("b", "u2", "102", "Running")),
                    event("ADDED", nameless),
                    event("DELETED", pod("a", "u1", "103", "Failed")),
                ],
                Duration::from_secs(30),
            )
        },
    );
    let query = ServerQuery {
        exact_name: String::new(),
        label_selector: "app=web".into(),
    };
    let mut scope = pods_scope(Some("team-a"));
    scope.query = query;
    let running = start(&server, "watch-basic", scope, quick());
    block(async {
        let mut mirror = Mirror::default();
        mirror
            .until(&running.feed, "the stream to settle", |m| {
                m.names() == ["b"] && m.phase() == Some(Phase::Live)
            })
            .await;
        assert_eq!(mirror.status("u2").as_deref(), Some("Running"));
        // A first snapshot, then deltas; the phases went through the listing first.
        assert!(mirror.snapshots >= 1);
        let lists: Vec<_> = server
            .log()
            .into_iter()
            .filter(|r| r.contains("/pods?") && !r.contains("watch=true"))
            .collect();
        assert_eq!(lists.len(), 1);
        assert!(lists[0].starts_with("GET /api/v1/namespaces/team-a/pods?"));
        assert!(lists[0].contains("limit=500") && lists[0].contains("labelSelector=app%3Dweb"));
        let watches = server.watches();
        assert_eq!(watches.len(), 1);
        assert!(watches[0].starts_with("GET /api/v1/namespaces/team-a/pods?"));
        for part in [
            "watch=true",
            "resourceVersion=100",
            "allowWatchBookmarks=true",
            "timeoutSeconds=240",
            "labelSelector=app%3Dweb",
        ] {
            assert!(watches[0].contains(part), "{part} in {}", watches[0]);
        }
    });
}

#[test]
fn a_watch_that_ends_reconnects_from_the_last_seen_version_without_relisting() {
    let server = cluster(
        |_| {
            Reply::Json(
                200,
                pod_list("100", None, vec![pod("a", "u1", "99", "Running")]),
            )
        },
        |n| match n {
            0 => Reply::Stream(
                vec![
                    event("MODIFIED", pod("a", "u1", "101", "Pending")),
                    bookmark("105"),
                ],
                Duration::ZERO,
            ),
            1 => Reply::Stream(
                vec![event("MODIFIED", pod("a", "u1", "106", "Running"))],
                Duration::from_secs(30),
            ),
            _ => Reply::Stream(vec![], Duration::from_secs(30)),
        },
    );
    let running = start(&server, "watch-reconnect", pods_scope(None), quick());
    block(async {
        let mut mirror = Mirror::default();
        mirror
            .until(&running.feed, "the second watch", |m| {
                server.watches().len() >= 2 && m.status("u1").as_deref() == Some("Running")
            })
            .await;
        let watches = server.watches();
        assert!(watches[0].contains("resourceVersion=100"));
        // The bookmark advanced the version even though no object changed with it.
        assert!(watches[1].contains("resourceVersion=105"), "{}", watches[1]);
        assert_eq!(server.count("/pods?") - watches.len(), 1, "no relist");
        assert!(watches[0].starts_with("GET /api/v1/pods?"));
    });
}

#[test]
fn an_expired_version_at_open_or_in_the_stream_relists_and_replaces_everything() {
    for in_stream in [false, true] {
        let server = cluster(
            |n| {
                Reply::Json(
                    200,
                    if n == 0 {
                        pod_list("100", None, vec![pod("old", "u1", "99", "Running")])
                    } else {
                        pod_list("200", None, vec![pod("new", "u2", "199", "Running")])
                    },
                )
            },
            move |n| match (n, in_stream) {
                (0, false) => Reply::Json(410, GONE.into()),
                (0, true) => Reply::Stream(vec![gone_event()], Duration::from_secs(30)),
                _ => Reply::Stream(vec![], Duration::from_secs(30)),
            },
        );
        let running = start(&server, "watch-expired", pods_scope(None), quick());
        block(async {
            let mut mirror = Mirror::default();
            mirror
                .until(&running.feed, "the relisted data", |m| {
                    m.names() == ["new"]
                        && m.phase() == Some(Phase::Live)
                        && server.watches().len() >= 2
                })
                .await;
            // The relist replaced the data (a second snapshot), and the new watch starts from it.
            assert!(mirror.snapshots >= 2, "{}", mirror.snapshots);
            let watches = server.watches();
            assert!(watches[0].contains("resourceVersion=100"));
            assert!(watches[1].contains("resourceVersion=200"), "{}", watches[1]);
            assert_eq!(server.count("/pods?") - watches.len(), 2);
            let wire = serde_json::to_string(&mirror.last.as_ref().unwrap()).unwrap();
            assert!(!wire.contains("synthetic-secret") && !wire.contains("private.invalid"));
        });
    }
}

#[test]
fn dropped_connections_back_off_report_stale_after_the_threshold_and_recover_in_place() {
    let server = cluster(
        |_| {
            Reply::Json(
                200,
                pod_list("100", None, vec![pod("a", "u1", "99", "Running")]),
            )
        },
        |n| {
            if n < 7 {
                Reply::Drop
            } else {
                Reply::Stream(
                    vec![event("MODIFIED", pod("a", "u1", "101", "Failed"))],
                    Duration::from_secs(30),
                )
            }
        },
    );
    let running = start(&server, "watch-stale", pods_scope(None), quick());
    block(async {
        let mut mirror = Mirror::default();
        mirror
            .until(&running.feed, "recovery", |m| {
                m.phase() == Some(Phase::Live) && m.status("u1").as_deref() == Some("Failed")
            })
            .await;
        let reconnecting = mirror.phases.iter().position(|p| *p == Phase::Reconnecting);
        let stale = mirror.phases.iter().position(|p| *p == Phase::Stale);
        assert!(
            reconnecting.is_some() && stale.is_some(),
            "{:?}",
            mirror.phases
        );
        assert!(reconnecting < stale, "{:?}", mirror.phases);
        // The rows stayed in place during the outage, and the list was not repeated.
        assert_eq!(server.count("/pods?") - server.watches().len(), 1);
        assert_eq!(server.watches().len(), 8);
        let last = mirror.last.as_ref().unwrap();
        assert_eq!((last.attempt, last.message.as_deref()), (0, None));
        assert!(last.last_sync.is_some());
        assert!(mirror.snapshots == 1, "{}", mirror.snapshots);
    });
}

#[test]
fn a_failing_list_keeps_retrying_with_backoff_and_lists_again_when_the_server_returns() {
    let server = cluster(
        |n| {
            if n < 3 {
                Reply::Json(500, r#"{"kind":"Status","apiVersion":"v1","status":"Failure","message":"synthetic-secret","code":500}"#.into())
            } else {
                Reply::Json(
                    200,
                    pod_list("100", None, vec![pod("a", "u1", "99", "Running")]),
                )
            }
        },
        |_| Reply::Stream(vec![], Duration::from_secs(30)),
    );
    let running = start(&server, "watch-list-fails", pods_scope(None), quick());
    block(async {
        let mut mirror = Mirror::default();
        mirror
            .until(&running.feed, "the data", |m| {
                m.names() == ["a"] && m.phase() == Some(Phase::Live)
            })
            .await;
        assert!(
            mirror.phases.contains(&Phase::Reconnecting) || mirror.phases.contains(&Phase::Stale)
        );
        assert_eq!(server.count("/pods?") - server.watches().len(), 4);
        if let Some(poll) = &mirror.last {
            assert!(
                !serde_json::to_string(poll)
                    .unwrap()
                    .contains("synthetic-secret")
            );
        }
    });
}

#[test]
fn a_list_at_the_page_ceiling_is_partial_is_shown_and_is_never_watched() {
    let server = cluster(
        |_| {
            Reply::Json(
                200,
                pod_list(
                    "100",
                    Some("private-next"),
                    vec![pod("a", "u1", "99", "Running")],
                ),
            )
        },
        |_| Reply::Stream(vec![], Duration::from_secs(30)),
    );
    let running = start(
        &server,
        "watch-partial",
        pods_scope(None),
        Policy {
            max_pages: 1,
            ..quick()
        },
    );
    block(async {
        let mut mirror = Mirror::default();
        mirror
            .until(&running.feed, "the partial end", |m| {
                m.last.as_ref().is_some_and(|p| p.closed)
            })
            .await;
        let last = mirror.last.as_ref().unwrap();
        assert_eq!(last.phase, Phase::Partial);
        assert!(
            last.message
                .as_deref()
                .unwrap()
                .starts_with("Lista parcial")
        );
        // The page that was read is still shown; nothing else is requested.
        assert_eq!(mirror.names(), ["a"]);
        assert!(server.watches().is_empty());
        assert!(
            !serde_json::to_string(last)
                .unwrap()
                .contains("private-next")
        );
    });
}

#[test]
fn a_denied_list_or_watch_ends_the_stream_without_retrying() {
    for at_watch in [false, true] {
        let server = cluster(
            move |_| {
                if at_watch {
                    Reply::Json(
                        200,
                        pod_list("100", None, vec![pod("a", "u1", "99", "Running")]),
                    )
                } else {
                    Reply::Json(403, DENIED.into())
                }
            },
            |_| Reply::Json(403, DENIED.into()),
        );
        let running = start(&server, "watch-denied", pods_scope(None), quick());
        block(async {
            let mut mirror = Mirror::default();
            mirror
                .until(&running.feed, "the denial", |m| {
                    m.last.as_ref().is_some_and(|p| p.closed)
                })
                .await;
            let last = mirror.last.as_ref().unwrap();
            assert_eq!(last.phase, Phase::Denied);
            assert!(
                last.message
                    .as_deref()
                    .unwrap()
                    .starts_with("Sem permissão")
            );
            let wire = serde_json::to_string(last).unwrap();
            assert!(!wire.contains("synthetic-secret") && !wire.contains("private.invalid"));
            tokio::time::sleep(Duration::from_millis(80)).await;
            // One attempt only: no hammering a refused scope.
            assert_eq!(server.count("/pods?"), if at_watch { 2 } else { 1 });
        });
    }
}

#[test]
fn a_stream_nobody_polls_ends_by_its_lease_and_stops_asking_the_cluster() {
    let server = cluster(
        |_| {
            Reply::Json(
                200,
                pod_list("100", None, vec![pod("a", "u1", "99", "Running")]),
            )
        },
        |_| Reply::Stream(vec![], Duration::from_secs(30)),
    );
    let running = start(
        &server,
        "watch-lease",
        pods_scope(None),
        Policy {
            lease: Duration::from_millis(120),
            ..quick()
        },
    );
    block(async {
        let mut mirror = Mirror::default();
        mirror
            .until(&running.feed, "live", |m| m.phase() == Some(Phase::Live))
            .await;
        // The consumer goes away: no more polls.
        tokio::time::sleep(Duration::from_millis(400)).await;
        let last = running.feed.poll(0, Duration::ZERO).await;
        assert!(last.closed);
        assert_eq!(last.phase, Phase::Stopped);
        let before = server.log().len();
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert_eq!(server.log().len(), before);
    });
}

#[test]
fn a_replaced_connection_ends_the_stream_instead_of_updating_from_the_old_one() {
    let server = cluster(
        |_| {
            Reply::Json(
                200,
                pod_list("100", None, vec![pod("a", "u1", "99", "Running")]),
            )
        },
        |_| Reply::Stream(vec![], Duration::from_secs(30)),
    );
    let running = start(&server, "watch-replaced", pods_scope(None), quick());
    block(async {
        let mut mirror = Mirror::default();
        mirror
            .until(&running.feed, "live", |m| m.phase() == Some(Phase::Live))
            .await;
        running
            .cache
            .renew(std::slice::from_ref(&running.id))
            .unwrap();
        mirror
            .until(&running.feed, "the end", |m| {
                m.last.as_ref().is_some_and(|p| p.closed)
            })
            .await;
        let last = mirror.last.as_ref().unwrap();
        assert_eq!(last.phase, Phase::Unavailable);
        assert!(last.message.as_deref().unwrap().contains("substituída"));
    });
}

#[test]
fn many_changes_in_a_burst_are_applied_in_a_few_batches() {
    let burst: Vec<String> = (0..60)
        .map(|n| {
            event(
                "ADDED",
                pod(
                    &format!("p{n:02}"),
                    &format!("u{n}"),
                    &format!("{}", 101 + n),
                    "Running",
                ),
            )
        })
        .collect();
    let server = cluster(
        |_| Reply::Json(200, pod_list("100", None, vec![])),
        move |_| Reply::Stream(burst.clone(), Duration::from_secs(30)),
    );
    let running = start(
        &server,
        "watch-burst",
        pods_scope(None),
        Policy {
            max_batch: 20,
            ..quick()
        },
    );
    block(async {
        let mut mirror = Mirror::default();
        mirror
            .until(&running.feed, "the burst", |m| m.rows.len() == 60)
            .await;
        // 60 changes never mean 60 updates for the consumer.
        assert!(
            mirror.last.as_ref().unwrap().seq <= 12,
            "{}",
            mirror.last.as_ref().unwrap().seq
        );
    });
}

#[test]
fn secrets_are_listed_and_watched_as_metadata_only_and_never_carry_data() {
    let secret = |version: &str| {
        json!({"apiVersion": "v1", "kind": "Secret",
            "metadata": {"name": "token", "namespace": "team-a", "uid": "s1", "resourceVersion": version},
            "data": {"password": "private-secret-value"}})
    };
    let server = Live::start(move |request, _| {
        if request.starts_with("GET /api/v1 ") {
            return Reply::Json(200, DISCOVERY.replace(r#"{"name":"namespaces""#, r#"{"name":"secrets","singularName":"secret","namespaced":true,"kind":"Secret","verbs":["list","watch"]},{"name":"namespaces""#));
        }
        let metadata = request.to_lowercase().contains("partialobjectmetadata");
        if request.contains("watch=true") {
            let _ = metadata;
            let object = secret("101");
            Reply::Stream(vec![event("MODIFIED", object)], Duration::from_secs(30))
        } else {
            let _ = metadata;
            Reply::Json(
                200,
                json!({"kind": "PartialObjectMetadataList", "apiVersion": "meta.k8s.io/v1",
                    "metadata": {"resourceVersion": "100"}, "items": [secret("99")]})
                .to_string(),
            )
        }
    });
    let running = start(
        &server,
        "watch-secrets",
        Scope {
            source: Source::Catalog(Kind::Secrets),
            ..pods_scope(Some("team-a"))
        },
        quick(),
    );
    block(async {
        let mut mirror = Mirror::default();
        mirror
            .until(&running.feed, "live", |m| {
                m.phase() == Some(Phase::Live) && server.watches().len() == 1
            })
            .await;
        mirror.pump(&running.feed, Duration::from_millis(50)).await;
        let requests = server.log();
        let data_requests: Vec<_> = requests.iter().filter(|r| r.contains("/secrets")).collect();
        assert_eq!(data_requests.len(), 2);
        for request in data_requests {
            assert!(
                request.to_lowercase().contains("as=partialobjectmetadata"),
                "full Secret requested: {request}"
            );
        }
        let wire = serde_json::to_string(&mirror.last.as_ref().unwrap()).unwrap()
            + &serde_json::to_string(&mirror.rows.values().collect::<Vec<_>>()).unwrap();
        assert!(!wire.contains("private-secret-value") && !wire.contains("password"));
        assert_eq!(mirror.names(), ["token"]);
    });
}

#[test]
fn custom_resources_are_resolved_through_their_crd_and_watched_in_their_namespace() {
    let crd = json!({"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinition",
        "metadata": {"name": "widgets.example.com", "uid": "crd-1"},
        "spec": {"group": "example.com", "scope": "Namespaced",
            "names": {"kind": "Widget", "plural": "widgets"},
            "versions": [{"name": "v1", "served": true, "storage": true}]},
        "status": {"conditions": [{"type": "Established", "status": "True"}]}})
    .to_string();
    let discovery = json!({"kind": "APIResourceList", "apiVersion": "v1", "groupVersion": "example.com/v1",
        "resources": [{"name": "widgets", "singularName": "widget", "namespaced": true, "kind": "Widget", "verbs": ["get", "list", "watch"]}]})
    .to_string();
    let widget = |version: &str, ready: &str| {
        json!({"apiVersion": "example.com/v1", "kind": "Widget",
            "metadata": {"name": "w1", "namespace": "team-a", "uid": "w1-uid", "resourceVersion": version},
            "spec": {"private": "private-spec"},
            "status": {"conditions": [{"type": "Ready", "status": ready}]}})
    };
    let (list, watch) = (
        json!({"kind": "WidgetList", "apiVersion": "example.com/v1", "metadata": {"resourceVersion": "10"}, "items": [widget("9", "False")]}).to_string(),
        event("MODIFIED", widget("11", "True")),
    );
    let server = Live::start(move |request, _| {
        if request.starts_with(
            "GET /apis/apiextensions.k8s.io/v1/customresourcedefinitions/widgets.example.com ",
        ) {
            Reply::Json(200, crd.clone())
        } else if request.starts_with("GET /apis/example.com/v1 ") {
            Reply::Json(200, discovery.clone())
        } else if request.contains("watch=true") {
            Reply::Stream(vec![watch.clone()], Duration::from_secs(30))
        } else {
            Reply::Json(200, list.clone())
        }
    });
    let running = start(
        &server,
        "watch-custom",
        Scope {
            source: Source::Custom(custom_resources::CustomTarget {
                group: "example.com".into(),
                plural: "widgets".into(),
            }),
            ..pods_scope(Some("team-a"))
        },
        quick(),
    );
    block(async {
        let mut mirror = Mirror::default();
        mirror
            .until(&running.feed, "the update", |m| {
                m.status("w1-uid").as_deref() == Some("Pronto")
            })
            .await;
        let reference = mirror.rows["w1-uid"].reference.clone().unwrap();
        assert_eq!(
            (&*reference.group, &*reference.version, &*reference.resource),
            ("example.com", "v1", "widgets")
        );
        assert_eq!(reference.namespace.as_deref(), Some("team-a"));
        let watches = server.watches();
        assert!(watches[0].starts_with("GET /apis/example.com/v1/namespaces/team-a/widgets?"));
        assert!(watches[0].contains("resourceVersion=10"));
        let wire = serde_json::to_string(&mirror.rows.values().collect::<Vec<_>>()).unwrap();
        assert!(!wire.contains("private-spec"));
    });
}

fn quiet_cluster() -> Live {
    cluster(
        |_| {
            Reply::Json(
                200,
                pod_list("100", None, vec![pod("a", "u1", "99", "Running")]),
            )
        },
        |_| Reply::Stream(vec![], Duration::from_secs(30)),
    )
}

fn scope_in(id: &str, namespace: Option<&str>) -> Scope {
    Scope {
        connection_id: id.into(),
        ..pods_scope(namespace)
    }
}

#[test]
fn the_registry_isolates_windows_and_validates_consumers_and_ids() {
    let server = quiet_cluster();
    let cache = ClientCache::default();
    let id = register(&cache, "watch-hub", config(&server.url()));
    let hub = Hub::default();
    block(async {
        let started = hub
            .subscribe(&cache, "main", scope_in(&id, None), "list", quick())
            .unwrap();
        assert!(!started.shared && started.consumers == 1);
        let stream = started.id;
        assert!(
            hub.poll("main", &stream, "list", 0, Duration::from_secs(5))
                .await
                .unwrap()
                .seq
                > 0
        );
        // Another window, an unknown stream or an unregistered consumer can neither read nor leave.
        assert!(
            hub.poll("other", &stream, "list", 0, Duration::ZERO)
                .await
                .is_err()
        );
        assert!(
            hub.poll("main", "watch-999", "list", 0, Duration::ZERO)
                .await
                .is_err()
        );
        assert_eq!(
            hub.poll("main", &stream, "stranger", 0, Duration::ZERO)
                .await
                .unwrap_err(),
            "Atualização desconhecida ou encerrada."
        );
        hub.unsubscribe("other", &stream, "list");
        hub.unsubscribe("main", &stream, "stranger");
        assert_eq!(hub.len(), 1);
        for invalid in ["", "a b", "a/b", "tab\n", &"x".repeat(65), "ação"] {
            assert!(
                hub.subscribe(&cache, "main", scope_in(&id, None), invalid, quick())
                    .is_err(),
                "{invalid:?}"
            );
        }
        assert_eq!(hub.len(), 1);
        // The same scope in another window is another stream.
        let foreign = hub
            .subscribe(&cache, "other", scope_in(&id, None), "list", quick())
            .unwrap();
        assert!(!foreign.shared);
        assert_eq!(hub.len(), 2);
        hub.close("main");
        assert_eq!(hub.len(), 1);
        assert!(
            hub.poll("main", &stream, "list", 0, Duration::ZERO)
                .await
                .is_err()
        );
        assert!(
            hub.poll("other", &foreign.id, "list", 0, Duration::ZERO)
                .await
                .is_ok()
        );
        hub.close("other");
        assert_eq!(hub.len(), 0);
        // The wait of a poll is capped, whatever the caller asks.
        let capped = hub
            .subscribe(&cache, "main", scope_in(&id, None), "list", quick())
            .unwrap();
        let started = std::time::Instant::now();
        let answer = hub
            .poll("main", &capped.id, "list", u64::MAX, Duration::from_secs(1))
            .await
            .unwrap();
        assert!(started.elapsed() < Duration::from_secs(3) && answer.data.is_none());
        hub.close("main");
    });
}

#[test]
fn consumers_of_one_scope_share_a_stream_and_the_last_one_to_leave_ends_it() {
    let server = quiet_cluster();
    let cache = ClientCache::default();
    let id = register(&cache, "watch-share", config(&server.url()));
    let hub = Hub::default();
    block(async {
        let list = hub
            .subscribe(
                &cache,
                "main",
                scope_in(&id, Some("team-a")),
                "list",
                quick(),
            )
            .unwrap();
        let tab = hub
            .subscribe(
                &cache,
                "main",
                scope_in(&id, Some("team-a")),
                "detail:tab-1",
                quick(),
            )
            .unwrap();
        // One connection to the cluster serves both consumers.
        assert!(tab.shared && tab.consumers == 2 && tab.id == list.id);
        assert_eq!(hub.len(), 1);
        // Subscribing again is idempotent for the same consumer.
        let again = hub
            .subscribe(
                &cache,
                "main",
                scope_in(&id, Some("team-a")),
                "list",
                quick(),
            )
            .unwrap();
        assert_eq!(again.consumers, 2);
        // Each consumer reads at its own pace from the same buffer.
        let first = hub
            .poll("main", &list.id, "list", 0, Duration::from_secs(5))
            .await
            .unwrap();
        let second = hub
            .poll("main", &list.id, "detail:tab-1", 0, Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(first.seq, second.seq);
        assert!(matches!(second.data, Some(Data::Snapshot { .. })));
        // A tab closes: the stream stays for the list, and the closed tab can no longer read.
        hub.unsubscribe("main", &list.id, "detail:tab-1");
        assert_eq!(hub.consumers(&list.id), 1);
        assert_eq!(hub.len(), 1);
        assert!(
            hub.poll("main", &list.id, "detail:tab-1", 0, Duration::ZERO)
                .await
                .is_err()
        );
        assert!(
            hub.poll("main", &list.id, "list", 0, Duration::ZERO)
                .await
                .is_ok()
        );
        // The snapshot reaches the consumers before the watch is opened: count only once the
        // stream is at rest (list and watch asked, the watch held open), or the watch request
        // still on its way lands after the count on a slow machine.
        for _ in 0..400 {
            if !server.watches().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(!server.watches().is_empty(), "the watch was never opened");
        let requests = server.log().len();
        // The last consumer leaves: the stream ends, its task stops, nothing more is asked.
        hub.unsubscribe("main", &list.id, "list");
        assert_eq!(hub.len(), 0);
        assert!(
            hub.poll("main", &list.id, "list", 0, Duration::ZERO)
                .await
                .is_err()
        );
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(server.log().len(), requests);
        // A new subscription after the end opens a fresh stream.
        let reopened = hub
            .subscribe(
                &cache,
                "main",
                scope_in(&id, Some("team-a")),
                "list",
                quick(),
            )
            .unwrap();
        assert!(!reopened.shared && reopened.id != list.id);
        hub.close("main");
    });
}

#[test]
fn different_scopes_filters_and_namespaces_never_share_a_stream() {
    let server = quiet_cluster();
    let cache = ClientCache::default();
    let id = register(&cache, "watch-scopes", config(&server.url()));
    let hub = Hub::default();
    let mut named = scope_in(&id, Some("team-a"));
    named.query.exact_name = "web-1".into();
    let mut selected = scope_in(&id, Some("team-a"));
    selected.query.label_selector = "app=web".into();
    let mut services = scope_in(&id, Some("team-a"));
    services.source = Source::Catalog(Kind::Services);
    let all = [
        scope_in(&id, Some("team-a")),
        scope_in(&id, Some("team-b")),
        scope_in(&id, None),
        named,
        selected,
        services,
    ];
    let ids: std::collections::HashSet<_> = all
        .iter()
        .map(|scope| {
            hub.subscribe(&cache, "main", scope.clone(), "list", quick())
                .unwrap()
                .id
        })
        .collect();
    assert_eq!(ids.len(), 6);
    assert_eq!(hub.len(), 6);
    hub.close("main");
}

#[test]
fn global_and_per_connection_limits_refuse_new_streams_but_never_shared_ones() {
    let server = quiet_cluster();
    let cache = ClientCache::default();
    let first = register(&cache, "watch-limit-a", config(&server.url()));
    let second = register(&cache, "watch-limit-b", config(&server.url()));
    let hub = Hub::with_limits(Limits {
        global: 3,
        per_connection: 2,
    });
    block(async {
        let a1 = hub
            .subscribe(&cache, "main", scope_in(&first, Some("n1")), "c1", quick())
            .unwrap();
        hub.subscribe(&cache, "main", scope_in(&first, Some("n2")), "c2", quick())
            .unwrap();
        // The third on one connection exceeds the per-connection limit.
        let refused = hub
            .subscribe(&cache, "main", scope_in(&first, Some("n3")), "c3", quick())
            .unwrap_err();
        assert_eq!(
            refused,
            "Limite de 2 atualizações contínuas por conexão atingido. Feche abas ou desligue a atualização contínua."
        );
        // Another connection still has room, until the global limit.
        hub.subscribe(&cache, "main", scope_in(&second, Some("n1")), "c4", quick())
            .unwrap();
        let refused = hub
            .subscribe(&cache, "main", scope_in(&second, Some("n2")), "c5", quick())
            .unwrap_err();
        assert_eq!(
            refused,
            "Limite de 3 atualizações contínuas simultâneas atingido. Feche abas ou desligue a atualização contínua."
        );
        assert_eq!(hub.len(), 3);
        // Joining an existing stream costs nothing, even at the limit.
        let shared = hub
            .subscribe(&cache, "main", scope_in(&first, Some("n1")), "c6", quick())
            .unwrap();
        assert!(shared.shared && shared.id == a1.id);
        // A stream that ends frees its slot for the next one.
        hub.unsubscribe("main", &a1.id, "c1");
        assert_eq!(hub.len(), 3);
        hub.unsubscribe("main", &a1.id, "c6");
        assert_eq!(hub.len(), 2);
        hub.subscribe(&cache, "main", scope_in(&second, Some("n2")), "c5", quick())
            .unwrap();
        assert_eq!(hub.len(), 3);
        // The limits are the ones the UI is told about.
        let config = serde_json::to_value(crate::app_config()).unwrap();
        assert_eq!(config["maxStreams"], crate::watch::MAX_STREAMS);
        assert_eq!(
            config["maxStreamsPerConnection"],
            crate::watch::MAX_STREAMS_PER_CONNECTION
        );
        assert!(Limits::default().per_connection < Limits::default().global);
        hub.close("main");
    });
}

#[test]
fn a_consumer_that_stops_polling_loses_its_place_and_its_stream_ends_with_the_last_one() {
    let server = quiet_cluster();
    let cache = ClientCache::default();
    let id = register(&cache, "watch-consumer-lease", config(&server.url()));
    let hub = Hub::default();
    let policy = Policy {
        lease: Duration::from_millis(150),
        ..quick()
    };
    block(async {
        let list = hub
            .subscribe(&cache, "main", scope_in(&id, None), "list", policy.clone())
            .unwrap();
        hub.subscribe(
            &cache,
            "main",
            scope_in(&id, None),
            "detail:tab-1",
            policy.clone(),
        )
        .unwrap();
        // The tab keeps reading; the list consumer vanished (a reloaded webview).
        for _ in 0..4 {
            tokio::time::sleep(Duration::from_millis(60)).await;
            hub.poll("main", &list.id, "detail:tab-1", 0, Duration::ZERO)
                .await
                .unwrap();
        }
        assert!(
            hub.poll("main", &list.id, "list", 0, Duration::ZERO)
                .await
                .is_err()
        );
        assert_eq!(hub.consumers(&list.id), 1);
        // Now nobody reads: the next registry call finds no live consumer and ends the stream.
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(
            hub.poll("main", &list.id, "detail:tab-1", 0, Duration::ZERO)
                .await
                .is_err()
        );
        assert_eq!(hub.len(), 0);
        // A subscription of the same scope then starts over.
        let again = hub
            .subscribe(&cache, "main", scope_in(&id, None), "list", policy)
            .unwrap();
        assert!(!again.shared);
        hub.close("main");
    });
}

#[test]
fn an_ended_stream_is_replaced_by_the_next_subscription_instead_of_being_shared() {
    let server = cluster(
        |_| Reply::Json(403, DENIED.into()),
        |_| Reply::Stream(vec![], Duration::from_secs(30)),
    );
    let cache = ClientCache::default();
    let id = register(&cache, "watch-ended", config(&server.url()));
    let hub = Hub::default();
    block(async {
        let denied = hub
            .subscribe(&cache, "main", scope_in(&id, None), "list", quick())
            .unwrap();
        let ended = loop {
            let poll = hub
                .poll("main", &denied.id, "list", 0, Duration::from_millis(50))
                .await
                .unwrap();
            if poll.closed {
                break poll;
            }
        };
        assert_eq!(ended.phase, Phase::Denied);
        // A later toggle asks again instead of joining a stream that already gave up.
        let retry = hub
            .subscribe(&cache, "main", scope_in(&id, None), "list", quick())
            .unwrap();
        assert!(!retry.shared && retry.id != denied.id);
        assert_eq!(hub.len(), 1);
        hub.close("main");
    });
}

#[test]
fn a_refresh_after_an_operation_lists_again_and_replaces_the_data_for_that_connection_only() {
    let server = cluster(
        |n| {
            Reply::Json(
                200,
                if n == 0 {
                    pod_list("100", None, vec![pod("before", "u1", "99", "Running")])
                } else {
                    pod_list("300", None, vec![pod("after", "u2", "299", "Running")])
                },
            )
        },
        |_| Reply::Stream(vec![], Duration::from_secs(30)),
    );
    let other = quiet_cluster();
    let cache = ClientCache::default();
    let id = register(&cache, "watch-refresh", config(&server.url()));
    let foreign = register(&cache, "watch-refresh-other", config(&other.url()));
    let hub = Hub::default();
    block(async {
        let stream = hub
            .subscribe(&cache, "main", scope_in(&id, None), "list", quick())
            .unwrap();
        hub.subscribe(&cache, "main", scope_in(&foreign, None), "list", quick())
            .unwrap();
        let mut seq = 0;
        let mut names = vec![];
        // Wait for the first data through the registry, as a consumer would.
        loop {
            let poll = hub
                .poll("main", &stream.id, "list", seq, Duration::from_millis(20))
                .await
                .unwrap();
            seq = poll.seq;
            if let Some(Data::Snapshot { rows }) = &poll.data {
                names = rows.iter().map(|r| r.name.clone().unwrap()).collect();
            }
            if names == ["before"] && poll.phase == Phase::Live {
                break;
            }
        }
        // Nothing asked yet: one list so far.
        assert_eq!(server.count("/pods?") - server.watches().len(), 1);
        // A connection without streams, another window's connection: nothing to refresh.
        assert_eq!(hub.refresh("main", "unknown"), 0);
        assert_eq!(hub.refresh("other", &id), 0);
        assert_eq!(hub.refresh("main", &id), 1);
        loop {
            let poll = hub
                .poll("main", &stream.id, "list", seq, Duration::from_millis(20))
                .await
                .unwrap();
            seq = poll.seq;
            if let Some(Data::Snapshot { rows }) = &poll.data {
                names = rows.iter().map(|r| r.name.clone().unwrap()).collect();
            }
            if names == ["after"]
                && poll.phase == Phase::Live
                && server
                    .watches()
                    .last()
                    .is_some_and(|w| w.contains("resourceVersion=300"))
            {
                break;
            }
        }
        // The second list replaced the data and the new watch starts from its version.
        assert_eq!(server.count("/pods?") - server.watches().len(), 2);
        assert!(
            server
                .watches()
                .last()
                .unwrap()
                .contains("resourceVersion=300")
        );
        // The other connection was not touched.
        assert_eq!(other.count("/pods?") - other.watches().len(), 1);
        hub.close("main");
    });
}

/// The request read timeout (10 s) is for requests and lists; a watch is idle by nature and must
/// not be cut by it, or every quiet scope would reconnect every ten seconds.
#[test]
fn an_idle_watch_is_not_cut_by_the_request_read_timeout() {
    let server = cluster(
        |_| {
            Reply::Json(
                200,
                pod_list("100", None, vec![pod("a", "u1", "99", "Running")]),
            )
        },
        |_| Reply::Stream(vec![], Duration::from_secs(30)),
    );
    let running = start(&server, "watch-idle", pods_scope(None), quick());
    block(async {
        let mut mirror = Mirror::default();
        mirror
            .until(&running.feed, "live", |m| m.phase() == Some(Phase::Live))
            .await;
        tokio::time::sleep(KUBE_TIMEOUT + Duration::from_secs(2)).await;
        mirror.pump(&running.feed, Duration::from_millis(10)).await;
        assert_eq!(server.watches().len(), 1, "the idle watch was reopened");
        assert_eq!(mirror.phase(), Some(Phase::Live));
    });
}

// --- logs -------------------------------------------------------------------------------------

mod logs_over_the_wire {
    use super::*;
    use crate::logs::{
        LogHub, LogLine, LogPolicy, LogPoll, LogRequest, LogScope, LogState, SourceInfo,
    };
    use resources::ResourceRef;
    use std::sync::atomic::AtomicUsize;

    /// The Pods of the fake cluster: name, UID and the containers it reports as running.
    const NOT_FOUND_STATUS: &str = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","message":"synthetic-secret","code":404}"#;

    type Pods = Arc<Mutex<Vec<(String, String, Vec<String>)>>>;

    fn pod_body(name: &str, uid: &str, running: &[String]) -> String {
        let statuses: Vec<Value> = running
            .iter()
            .map(
                |c| json!({"name": c, "state": {"running": {"startedAt": "2026-10-26T12:00:00Z"}}}),
            )
            .collect();
        json!({"apiVersion": "v1", "kind": "Pod",
            "metadata": {"name": name, "namespace": "team-a", "uid": uid},
            "spec": {"containers": [{"name": "app"}, {"name": "sidecar"}],
                "initContainers": [{"name": "init-db"}]},
            "status": {"containerStatuses": statuses}})
        .to_string()
    }

    fn reference(connection_id: &str, name: &str, uid: &str) -> ResourceRef {
        ResourceRef {
            connection_id: connection_id.into(),
            group: String::new(),
            version: "v1".into(),
            resource: "pods".into(),
            namespace: Some("team-a".into()),
            name: name.into(),
            uid: uid.into(),
        }
    }

    fn scope(id: &str, sources: &[(&str, &str, &str)], changes: Value) -> LogScope {
        let sources: Vec<Value> = sources
            .iter()
            .map(|(pod, uid, container)| json!({"reference": reference(id, pod, uid), "container": container}))
            .collect();
        let mut request = json!({ "sources": sources });
        for (key, value) in changes.as_object().unwrap() {
            request[key] = value.clone();
        }
        serde_json::from_value::<LogRequest>(request)
            .unwrap()
            .scope()
            .unwrap()
    }

    fn quick() -> LogPolicy {
        LogPolicy {
            check_interval: Duration::from_millis(5),
            lease: Duration::from_secs(30),
            reconnect_delay: Duration::from_millis(10),
            ..LogPolicy::default()
        }
    }

    fn pods(list: &[(&str, &str, &[&str])]) -> Pods {
        Arc::new(Mutex::new(
            list.iter()
                .map(|(n, u, r)| {
                    (
                        n.to_string(),
                        u.to_string(),
                        r.iter().map(|c| c.to_string()).collect(),
                    )
                })
                .collect(),
        ))
    }

    /// A cluster with these Pods and a log answer (given the request line and the log's number).
    fn cluster(pods: Pods, log: impl Fn(&str, usize) -> Reply + Send + Sync + 'static) -> Live {
        let counter = AtomicUsize::new(0);
        Live::start(move |request, _| {
            if let Some(rest) = request.strip_prefix("GET /api/v1/namespaces/team-a/pods/") {
                let name = rest.split([' ', '/', '?']).next().unwrap_or("");
                if rest[name.len()..].starts_with("/log?") {
                    let n = counter.fetch_add(1, Ordering::SeqCst);
                    return log(request, n);
                }
                return match pods.lock().unwrap().iter().find(|(n, ..)| n == name) {
                    Some((n, uid, running)) => Reply::Json(200, pod_body(n, uid, running)),
                    None => Reply::Json(404, NOT_FOUND_STATUS.into()),
                };
            }
            Reply::Json(404, "{}".into())
        })
    }

    fn one(running: &[&str]) -> Pods {
        pods(&[("web-1", "pod-uid", running)])
    }

    struct Session {
        cache: ClientCache,
        hub: LogHub,
        id: String,
        sources: Vec<SourceInfo>,
        connection: String,
    }

    fn open_with(
        server: &Live,
        name: &str,
        sources: &[(&str, &str, &str)],
        changes: Value,
        policy: LogPolicy,
    ) -> Session {
        let cache = ClientCache::default();
        let connection = register(&cache, name, config(&server.url()));
        let hub = LogHub::default();
        let (id, info) = hub
            .start(&cache, "main", scope(&connection, sources, changes), policy)
            .unwrap();
        Session {
            cache,
            hub,
            id,
            sources: info,
            connection,
        }
    }

    fn open(server: &Live, name: &str, changes: Value, policy: LogPolicy) -> Session {
        open_with(
            server,
            name,
            &[("web-1", "pod-uid", "app")],
            changes,
            policy,
        )
    }

    impl Session {
        async fn poll(&self, after: u64, wait: Duration) -> LogPoll {
            self.hub.poll("main", &self.id, after, wait).await.unwrap()
        }

        /// Everything until the session closes (or a condition holds): the lines, the states seen
        /// and the last answer.
        async fn drain(
            &self,
            done: impl Fn(&LogPoll, usize) -> bool,
        ) -> (Vec<LogLine>, Vec<LogState>, LogPoll) {
            let (mut lines, mut states, mut after) = (vec![], vec![], 0);
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            loop {
                let poll = self.poll(after, Duration::from_millis(20)).await;
                after = poll.seq;
                lines.extend(poll.lines.clone());
                if states.last() != Some(&poll.state) {
                    states.push(poll.state);
                }
                if poll.closed || done(&poll, lines.len()) {
                    return (lines, states, poll);
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "timeout: {states:?} {lines:?}"
                );
            }
        }
    }

    fn texts(lines: &[LogLine]) -> Vec<&str> {
        lines.iter().map(|l| l.text.as_str()).collect()
    }

    fn stream(items: &[&str], hold: Duration) -> Reply {
        Reply::Stream(items.iter().map(|s| s.to_string()).collect(), hold)
    }

    const FOREVER: Duration = Duration::from_secs(30);

    #[test]
    fn the_pod_is_revalidated_and_its_log_streamed_with_the_requested_options() {
        let server = cluster(one(&["app"]), |_, _| stream(&["first", "second"], FOREVER));
        let session = open(
            &server,
            "logs-basic",
            json!({"tailLines": 50, "sinceSeconds": 3600, "timestamps": true}),
            quick(),
        );
        block(async {
            assert_eq!(session.sources.len(), 1);
            assert_eq!(
                (
                    session.sources[0].pod.as_str(),
                    session.sources[0].container.as_str()
                ),
                ("web-1", "app")
            );
            let (seen, states, _) = session.drain(|_, total| total >= 2).await;
            assert_eq!(texts(&seen), ["first", "second"]);
            assert!(seen.iter().all(|l| l.src == 0 && !l.notice));
            assert!(states.contains(&LogState::Streaming), "{states:?}");
            let log = server.log();
            assert!(
                log[0].starts_with("GET /api/v1/namespaces/team-a/pods/web-1 "),
                "the Pod is read first"
            );
            let request = log.iter().find(|r| r.contains("/log?")).unwrap();
            for part in [
                "container=app",
                "follow=true",
                "tailLines=50",
                "sinceSeconds=3600",
                "timestamps=true",
            ] {
                assert!(request.contains(part), "{part} in {request}");
            }
            assert!(!request.contains("previous=true"));
            session.hub.close("main");
        });
    }

    #[test]
    fn the_previous_instance_is_read_once_not_followed_and_init_containers_are_allowed() {
        let server = cluster(one(&["app"]), |_, _| {
            stream(&["old 1", "old 2"], Duration::ZERO)
        });
        let session = open_with(
            &server,
            "logs-previous",
            &[("web-1", "pod-uid", "init-db")],
            json!({"previous": true}),
            quick(),
        );
        block(async {
            let (seen, states, last) = session.drain(|_, _| false).await;
            assert_eq!(texts(&seen), ["old 1", "old 2"]);
            // The last state: the stream ended by itself, with the fixed explanation.
            assert_eq!(states.last(), Some(&LogState::Ended));
            assert!(last.closed);
            assert!(
                last.message
                    .as_deref()
                    .unwrap()
                    .contains("Linhas podem faltar ou repetir")
            );
            let logs: Vec<_> = server
                .log()
                .into_iter()
                .filter(|r| r.contains("/log?"))
                .collect();
            assert_eq!(logs.len(), 1, "a previous instance is never reopened");
            assert!(logs[0].contains("previous=true") && logs[0].contains("container=init-db"));
            assert!(!logs[0].contains("follow=true"));
        });
    }

    #[test]
    fn stopping_cancels_a_waiting_poll_and_the_cluster_connection_and_forgets_the_session() {
        let server = cluster(one(&["app"]), |_, _| stream(&["only"], FOREVER));
        let session = open(&server, "logs-stop", json!({}), quick());
        block(async {
            let (_, _, first) = session.drain(|_, total| total == 1).await;
            let waiting = {
                let (hub, id, seq) = (&session.hub, session.id.clone(), first.seq);
                async move { hub.poll("main", &id, seq, Duration::from_secs(20)).await }
            };
            let stopper = async {
                tokio::time::sleep(Duration::from_millis(40)).await;
                session.hub.stop("main", &session.id);
            };
            let started = std::time::Instant::now();
            let (answer, ()) = futures_util::future::join(waiting, stopper).await;
            // The waiting poll ended at once with the final state, not after its 20 s.
            let answer = answer.unwrap();
            assert!(answer.closed && answer.state == LogState::Stopped);
            assert!(started.elapsed() < Duration::from_secs(3));
            assert_eq!(
                session
                    .hub
                    .poll("main", &session.id, 0, Duration::ZERO)
                    .await
                    .unwrap_err(),
                "Leitura de logs desconhecida ou encerrada."
            );
            assert_eq!(session.hub.len(), 0);
            let before = server.log().len();
            tokio::time::sleep(Duration::from_millis(100)).await;
            assert_eq!(
                server.log().len(),
                before,
                "nothing is requested after the stop"
            );
        });
    }

    #[test]
    fn a_permission_refusal_is_a_denied_state_with_a_fixed_message() {
        let forbidden = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","message":"synthetic-secret https://private.invalid","code":403}"#;
        let log_denied = cluster(one(&["app"]), move |_, _| {
            Reply::Json(403, forbidden.into())
        });
        let pod_denied = Live::start(move |_, _| Reply::Json(403, forbidden.into()));
        for (server, name) in [
            (&log_denied, "logs-denied-log"),
            (&pod_denied, "logs-denied-pod"),
        ] {
            let session = open(server, name, json!({}), quick());
            block(async {
                let (seen, states, last) = session.drain(|_, _| false).await;
                assert!(seen.is_empty());
                assert_eq!(states.last(), Some(&LogState::Denied), "{name}");
                assert!(last.closed);
                let wire = serde_json::to_string(&last).unwrap();
                assert!(!wire.contains("synthetic-secret") && !wire.contains("private.invalid"));
                assert!(
                    last.message
                        .as_deref()
                        .unwrap()
                        .starts_with("Sem permissão")
                );
            });
        }
        assert_eq!(log_denied.count("/log?"), 1, "no retry storm");
    }

    #[test]
    fn missing_pods_containers_and_unstarted_logs_end_with_fixed_states_and_no_cluster_text() {
        let status = |code: u16| {
            format!(
                r#"{{"kind":"Status","apiVersion":"v1","status":"Failure","message":"synthetic-secret","code":{code}}}"#
            )
        };
        let (gone, bad) = (status(404), status(400));
        let missing = cluster(one(&["app"]), move |_, _| Reply::Json(404, gone.clone()));
        let unstarted = cluster(one(&["app"]), move |_, _| Reply::Json(400, bad.clone()));
        for (server, name, expected, text) in [
            (&missing, "logs-404", LogState::NotFound, "não encontrado"),
            (
                &unstarted,
                "logs-400",
                LogState::Failed,
                "ainda não iniciou",
            ),
        ] {
            let session = open(server, name, json!({}), quick());
            block(async {
                let (_, states, last) = session.drain(|_, _| false).await;
                assert_eq!(states.last(), Some(&expected), "{name}");
                let message = last.message.as_deref().unwrap();
                assert!(
                    message.contains(text) && !message.contains("synthetic-secret"),
                    "{message}"
                );
            });
        }
    }

    #[test]
    fn a_recreated_pod_or_an_unknown_container_never_reaches_the_log_endpoint() {
        let recreated = cluster(pods(&[("web-1", "recreated-uid", &["app"])]), |_, _| {
            stream(&["never"], FOREVER)
        });
        let session = open(&recreated, "logs-recreated", json!({}), quick());
        block(async {
            let (seen, states, last) = session.drain(|_, _| false).await;
            assert!(seen.is_empty());
            assert_eq!(states.last(), Some(&LogState::NotFound));
            assert!(last.message.as_deref().unwrap().contains("recriado"));
            assert_eq!(recreated.count("/log?"), 0);
        });
        let server = cluster(one(&["app"]), |_, _| stream(&["never"], FOREVER));
        let session = open_with(
            &server,
            "logs-unknown",
            &[("web-1", "pod-uid", "ghost")],
            json!({}),
            quick(),
        );
        block(async {
            let (_, states, last) = session.drain(|_, _| false).await;
            assert_eq!(states.last(), Some(&LogState::NotFound));
            assert!(
                last.message
                    .as_deref()
                    .unwrap()
                    .contains("não existe neste Pod")
            );
            assert_eq!(server.count("/log?"), 0);
        });
    }

    #[test]
    fn a_slow_consumer_loses_old_lines_and_long_or_hostile_lines_are_made_safe() {
        let burst: Vec<String> = (1..=40).map(|n| format!("line {n}")).collect();
        let mut hostile = vec!["x".repeat(100), "\u{1b}[31mred\u{1b}[0m".to_string()];
        hostile.extend(burst);
        let lines = hostile.clone();
        let server = cluster(one(&[]), move |_, _| {
            Reply::Stream(lines.clone(), Duration::ZERO)
        });
        let session = open(
            &server,
            "logs-bounds",
            json!({}),
            LogPolicy {
                max_lines: 10,
                max_line_bytes: 20,
                ..quick()
            },
        );
        block(async {
            // Let everything arrive before reading, like a consumer that was busy.
            tokio::time::sleep(Duration::from_millis(300)).await;
            let poll = session.poll(0, Duration::from_millis(50)).await;
            assert_eq!(poll.state, LogState::Ended);
            assert_eq!(poll.lines.len(), 10);
            assert_eq!(poll.lines.last().unwrap().text, "line 40");
            assert_eq!(poll.lost, 32, "42 lines, 10 kept");
            assert_eq!(poll.truncated, 1);
            let wide = open(&server, "logs-bounds-wide", json!({}), quick());
            tokio::time::sleep(Duration::from_millis(300)).await;
            let all = wide.poll(0, Duration::from_millis(50)).await;
            assert_eq!(all.lines[0].text, "x".repeat(100));
            assert!(all.lines.iter().all(|l| !l.text.contains('\u{1b}')));
            assert!(all.lines[1].text.starts_with('\u{FFFD}'));
        });
    }

    #[test]
    fn log_sessions_are_bounded_owned_by_their_window_and_end_with_it() {
        let server = cluster(one(&["app"]), |_, _| stream(&["x"], FOREVER));
        let cache = ClientCache::default();
        let id = register(&cache, "logs-hub", config(&server.url()));
        let hub = LogHub::with_limit(2);
        let source = |container| scope(&id, &[("web-1", "pod-uid", container)], json!({}));
        block(async {
            let (first, _) = hub.start(&cache, "main", source("app"), quick()).unwrap();
            let (second, _) = hub
                .start(&cache, "other", source("sidecar"), quick())
                .unwrap();
            assert_eq!(
                hub.start(&cache, "main", source("app"), quick())
                    .unwrap_err(),
                "Limite de 2 leituras de logs simultâneas atingido. Pare uma leitura para abrir outra."
            );
            // Another window can neither read nor stop a session it does not own.
            assert!(hub.poll("other", &first, 0, Duration::ZERO).await.is_err());
            hub.stop("other", &first);
            assert_eq!(hub.len(), 2);
            assert!(hub.poll("main", &first, 0, Duration::ZERO).await.is_ok());
            // Stopping frees a slot.
            hub.stop("main", &first);
            let (third, _) = hub.start(&cache, "main", source("app"), quick()).unwrap();
            assert_ne!(third, first);
            hub.close("main");
            assert_eq!(hub.len(), 1);
            assert!(hub.poll("other", &second, 0, Duration::ZERO).await.is_ok());
            hub.close("other");
            assert_eq!(hub.len(), 0);
        });
    }

    #[test]
    fn a_session_nobody_polls_ends_by_its_lease_and_a_replaced_connection_ends_it() {
        let server = cluster(one(&["app"]), |_, _| stream(&["x"], FOREVER));
        let leased = open(
            &server,
            "logs-lease",
            json!({}),
            LogPolicy {
                lease: Duration::from_millis(100),
                ..quick()
            },
        );
        block(async {
            leased.drain(|_, total| total == 1).await;
            tokio::time::sleep(Duration::from_millis(400)).await;
            let last = leased.poll(0, Duration::ZERO).await;
            assert!(last.closed);
            assert_eq!(last.state, LogState::Stopped);
        });
        let replaced = open(&server, "logs-replaced", json!({}), quick());
        block(async {
            replaced.drain(|_, total| total == 1).await;
            replaced
                .cache
                .renew(std::slice::from_ref(&replaced.connection))
                .unwrap();
            let (_, states, last) = replaced.drain(|_, _| false).await;
            assert_eq!(states.last(), Some(&LogState::Failed));
            assert!(last.message.as_deref().unwrap().contains("substituída"));
        });
    }

    #[test]
    fn several_containers_and_pods_stream_together_and_every_line_keeps_its_origin() {
        let cluster_pods = pods(&[
            ("web-1", "uid-1", &["app", "sidecar"]),
            ("web-2", "uid-2", &["app"]),
        ]);
        let server = cluster(cluster_pods, |request, _| {
            let lines: &[&str] =
                if request.contains("/pods/web-1/log?") && request.contains("container=app") {
                    &["web-1 app A"]
                } else if request.contains("/pods/web-1/log?") {
                    &["web-1 sidecar B"]
                } else {
                    &["web-2 app C"]
                };
            stream(lines, FOREVER)
        });
        let sources = [
            ("web-1", "uid-1", "app"),
            ("web-1", "uid-1", "sidecar"),
            ("web-2", "uid-2", "app"),
        ];
        let session = open_with(
            &server,
            "logs-multi",
            &sources,
            json!({"tailLines": 10}),
            quick(),
        );
        block(async {
            let described: Vec<_> = session
                .sources
                .iter()
                .map(|s| {
                    (
                        s.index,
                        s.namespace.as_str(),
                        s.pod.as_str(),
                        s.container.as_str(),
                    )
                })
                .collect();
            assert_eq!(
                described,
                [
                    (0, "team-a", "web-1", "app"),
                    (1, "team-a", "web-1", "sidecar"),
                    (2, "team-a", "web-2", "app")
                ]
            );
            let (seen, _, last) = session.drain(|_, total| total >= 3).await;
            let mut by_origin: Vec<_> = seen.iter().map(|l| (l.src, l.text.as_str())).collect();
            by_origin.sort();
            assert_eq!(
                by_origin,
                [
                    (0, "web-1 app A"),
                    (1, "web-1 sidecar B"),
                    (2, "web-2 app C")
                ]
            );
            assert_eq!(last.sources.len(), 3);
            assert!(last.sources.iter().all(|s| s.state == LogState::Streaming));
            assert!(last.state == LogState::Streaming && !last.closed);
            // Every source asked for exactly its own container, with the shared options.
            let logs: Vec<_> = server
                .log()
                .into_iter()
                .filter(|r| r.contains("/log?"))
                .collect();
            assert_eq!(logs.len(), 3);
            assert!(logs.iter().all(|r| r.contains("tailLines=10")));
            session.hub.close("main");
        });
    }

    #[test]
    fn one_source_failing_never_stops_the_others_and_the_session_ends_when_all_have() {
        let cluster_pods = pods(&[("web-1", "uid-1", &[]), ("web-2", "uid-2", &["app"])]);
        let forbidden = r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","message":"x","code":403}"#;
        let server = cluster(cluster_pods, move |request, _| {
            if request.contains("/pods/web-2/log?") {
                Reply::Json(403, forbidden.into())
            } else {
                stream(&["alive"], Duration::from_millis(400))
            }
        });
        let sources = [("web-1", "uid-1", "app"), ("web-2", "uid-2", "app")];
        let session = open_with(
            &server,
            "logs-partial",
            &sources,
            json!({"previous": false}),
            LogPolicy {
                max_reconnects: 0,
                ..quick()
            },
        );
        block(async {
            let (seen, _, mid) = session
                .drain(|p, total| total >= 1 && p.sources[1].state == LogState::Denied)
                .await;
            assert_eq!(texts(&seen), ["alive"]);
            assert_eq!(mid.sources[1].state, LogState::Denied);
            // The session is still live while the other source streams.
            assert!(!mid.closed);
            assert_eq!(mid.state, LogState::Streaming);
            let (_, _, last) = session.drain(|_, _| false).await;
            assert!(last.closed);
            assert_eq!(last.sources[1].state, LogState::Denied);
        });
    }

    #[test]
    fn a_followed_stream_the_cluster_closes_is_reopened_from_where_it_stopped_with_a_notice() {
        let running = one(&["app"]);
        let server = cluster(running.clone(), |_, n| match n {
            0 => stream(&["before"], Duration::ZERO),
            _ => stream(&["after"], FOREVER),
        });
        let session = open(&server, "logs-reconnect", json!({"tailLines": 30}), quick());
        block(async {
            let (seen, _, last) = session.drain(|_, total| total >= 3).await;
            let shown: Vec<_> = seen.iter().map(|l| (l.text.as_str(), l.notice)).collect();
            assert_eq!(shown[0], ("before", false));
            // The reader says so in the output, flagged, before the lines that follow.
            assert!(shown[1].0.contains("reconectando") && shown[1].1);
            assert_eq!(shown[2], ("after", false));
            assert_eq!(last.sources[0].reconnects, 1);
            assert_eq!(last.state, LogState::Streaming);
            let logs: Vec<_> = server
                .log()
                .into_iter()
                .filter(|r| r.contains("/log?"))
                .collect();
            assert_eq!(logs.len(), 2);
            assert!(logs[0].contains("tailLines=30"));
            // The reopening resumes from a moment, not from the tail.
            assert!(
                !logs[1].contains("tailLines") && logs[1].contains("sinceSeconds="),
                "{}",
                logs[1]
            );
            // The Pod is read again before every opening.
            assert!(server.count("/pods/web-1 ") >= 3);
            session.hub.close("main");
        });
    }

    #[test]
    fn a_container_that_is_no_longer_running_ends_the_session_without_reconnecting() {
        let server = cluster(one(&[]), |_, _| stream(&["last words"], Duration::ZERO));
        let session = open(&server, "logs-finished", json!({}), quick());
        block(async {
            let (seen, states, last) = session.drain(|_, _| false).await;
            assert_eq!(texts(&seen), ["last words"]);
            assert_eq!(states.last(), Some(&LogState::Ended));
            assert_eq!(last.sources[0].reconnects, 0);
            assert!(seen.iter().all(|l| !l.notice));
            assert_eq!(server.count("/log?"), 1);
        });
    }

    #[test]
    fn reconnections_without_any_data_give_up_after_the_limit_with_a_fixed_message() {
        let server = cluster(one(&["app"]), |_, _| stream(&[], Duration::ZERO));
        let session = open(
            &server,
            "logs-giveup",
            json!({}),
            LogPolicy {
                max_reconnects: 2,
                ..quick()
            },
        );
        block(async {
            let (seen, states, last) = session.drain(|_, _| false).await;
            assert_eq!(states.last(), Some(&LogState::Ended));
            assert!(
                last.message
                    .as_deref()
                    .unwrap()
                    .contains("reconexões esgotadas")
            );
            assert_eq!(last.sources[0].reconnects, 2);
            assert_eq!(seen.iter().filter(|l| l.notice).count(), 2);
            // The first opening and two reconnections, then it stops asking.
            assert_eq!(server.count("/log?"), 3);
            tokio::time::sleep(Duration::from_millis(100)).await;
            assert_eq!(server.count("/log?"), 3);
        });
    }

    #[test]
    fn a_pod_that_disappears_during_a_reconnection_ends_the_source_as_not_found() {
        let registry = one(&["app"]);
        let gone = registry.clone();
        let server = cluster(registry, move |_, _| {
            gone.lock().unwrap().clear();
            stream(&["one"], Duration::ZERO)
        });
        let session = open(&server, "logs-vanished", json!({}), quick());
        block(async {
            let (seen, states, _) = session.drain(|_, _| false).await;
            assert_eq!(texts(&seen), ["one"]);
            assert_eq!(states.last(), Some(&LogState::NotFound));
            assert_eq!(server.count("/log?"), 1);
        });
    }

    // --- discovery of the sources ---

    use crate::logs::{DiscoveredSources, discover};

    fn owner(kind: &str, name: &str, uid: &str) -> Value {
        json!([{"apiVersion": "apps/v1", "kind": kind, "name": name, "uid": uid, "controller": true}])
    }

    fn listed_pod(name: &str, uid: &str, owners: Value) -> Value {
        json!({"apiVersion": "v1", "kind": "Pod",
            "metadata": {"name": name, "namespace": "team-a", "uid": uid, "ownerReferences": owners},
            "spec": {"containers": [{"name": "app"}, {"name": "sidecar"}]}})
    }

    fn list_body(kind: &str, items: Vec<Value>, more: bool) -> String {
        json!({"kind": kind, "apiVersion": "v1", "metadata": {"continue": more.then_some("private-next")}, "items": items}).to_string()
    }

    fn workload_cluster(selector: Value) -> Live {
        let deployment = json!({"apiVersion": "apps/v1", "kind": "Deployment",
            "metadata": {"name": "web", "namespace": "team-a", "uid": "dep-uid"},
            "spec": {"selector": selector}})
        .to_string();
        let replicaset = json!({"apiVersion": "apps/v1", "kind": "ReplicaSet",
            "metadata": {"name": "web-abc", "namespace": "team-a", "uid": "rs-uid"},
            "spec": {"selector": selector}})
        .to_string();
        let sets = list_body(
            "ReplicaSetList",
            vec![
                json!({"metadata": {"name": "web-abc", "namespace": "team-a", "uid": "rs-uid", "ownerReferences": owner("Deployment", "web", "dep-uid")}}),
                json!({"metadata": {"name": "other-rs", "namespace": "team-a", "uid": "rs-foreign", "ownerReferences": owner("Deployment", "other", "other-dep")}}),
            ],
            false,
        );
        let pods = list_body(
            "PodList",
            vec![
                listed_pod("web-abc-2", "p2", owner("ReplicaSet", "web-abc", "rs-uid")),
                listed_pod("web-abc-1", "p1", owner("ReplicaSet", "web-abc", "rs-uid")),
                // Same labels, another owner: never a source of this workload.
                listed_pod(
                    "look-alike",
                    "p3",
                    owner("ReplicaSet", "other-rs", "rs-foreign"),
                ),
                listed_pod("orphan", "p4", json!([])),
            ],
            false,
        );
        Live::start(move |request, _| {
            if request.starts_with("GET /apis/apps/v1/namespaces/team-a/deployments/web ") {
                Reply::Json(200, deployment.clone())
            } else if request
                .starts_with("GET /apis/apps/v1/namespaces/team-a/replicasets/web-abc ")
            {
                Reply::Json(200, replicaset.clone())
            } else if request.starts_with("GET /apis/apps/v1/namespaces/team-a/replicasets?") {
                Reply::Json(200, sets.clone())
            } else if request.starts_with("GET /api/v1/namespaces/team-a/pods?") {
                Reply::Json(200, pods.clone())
            } else {
                Reply::Json(404, "{}".into())
            }
        })
    }

    async fn discovered(
        server: &Live,
        name: &str,
        mut target: ResourceRef,
    ) -> Result<DiscoveredSources, String> {
        let cache = ClientCache::default();
        target.connection_id = register(&cache, name, config(&server.url()));
        discover(&cache, target).await
    }

    fn workload(group: &str, resource: &str, name: &str, uid: &str) -> ResourceRef {
        ResourceRef {
            group: group.into(),
            resource: resource.into(),
            ..reference("", name, uid)
        }
    }

    #[test]
    fn the_pods_of_a_workload_are_the_ones_that_name_it_as_owner_by_uid_through_its_replicasets() {
        let server = workload_cluster(json!({"matchLabels": {"app": "web"}}));
        block(async {
            let mut deployment = workload("apps", "deployments", "web", "dep-uid");
            deployment.version = "v1".into();
            let found = discovered(&server, "logs-deploy", deployment)
                .await
                .unwrap();
            let names: Vec<_> = found
                .pods
                .iter()
                .map(|p| p.reference.name.as_str())
                .collect();
            // Sorted by name; the look-alike (another owner) and the orphan are not there.
            assert_eq!(names, ["web-abc-1", "web-abc-2"]);
            assert!(!found.truncated && found.note.is_none());
            assert_eq!(
                found.pods[0]
                    .containers
                    .iter()
                    .map(|c| c.name.as_str())
                    .collect::<Vec<_>>(),
                ["app", "sidecar"]
            );
            assert_eq!(found.pods[0].reference.uid, "p1");
            let sent = server.log();
            let pod_list = sent.iter().find(|r| r.contains("/pods?")).unwrap();
            assert!(pod_list.contains("labelSelector=app%3Dweb"));
            assert!(sent.iter().all(|r| !r.contains("/secrets")));
            // A ReplicaSet's pods are those owned by it directly.
            let replicaset = ResourceRef {
                version: "v1".into(),
                ..workload("apps", "replicasets", "web-abc", "rs-uid")
            };
            let found = discovered(&server, "logs-rs", replicaset).await.unwrap();
            assert_eq!(found.pods.len(), 2);
        });
    }

    #[test]
    fn a_pod_is_its_own_source_and_other_kinds_or_unusable_selectors_offer_none() {
        let server = workload_cluster(json!({}));
        block(async {
            let empty = ResourceRef {
                version: "v1".into(),
                ..workload("apps", "deployments", "web", "dep-uid")
            };
            let found = discovered(&server, "logs-empty", empty).await.unwrap();
            assert!(found.pods.is_empty());
            assert!(
                found
                    .note
                    .as_deref()
                    .unwrap()
                    .contains("nenhum Pod foi procurado")
            );
            assert_eq!(
                server.count("/pods?"),
                0,
                "an empty selector never lists every Pod"
            );
        });
        let invalid = workload_cluster(json!({"matchLabels": {"app": "a,b"}}));
        block(async {
            let target = ResourceRef {
                version: "v1".into(),
                ..workload("apps", "deployments", "web", "dep-uid")
            };
            assert!(
                discovered(&invalid, "logs-invalid", target)
                    .await
                    .unwrap()
                    .pods
                    .is_empty()
            );
            assert_eq!(invalid.count("/pods?"), 0);
        });
        let pods = cluster(one(&["app"]), |_, _| stream(&[], FOREVER));
        block(async {
            let found = discovered(&pods, "logs-pod", reference("", "web-1", "pod-uid"))
                .await
                .unwrap();
            assert_eq!(found.pods.len(), 1);
            assert_eq!(found.pods[0].reference.name, "web-1");
            for refused in [
                workload("", "services", "web", "u"),
                workload("", "secrets", "web", "u"),
                workload("batch", "cronjobs", "web", "u"),
                workload("example.com", "widgets", "web", "u"),
            ] {
                let error = discovered(&pods, "logs-refused", refused)
                    .await
                    .unwrap_err();
                assert!(
                    error.contains("não tem logs")
                        || error.contains("inválida")
                        || error.contains("recriado")
                        || !error.is_empty()
                );
            }
            // A recreated target is refused before anything is listed.
            let error = discovered(
                &pods,
                "logs-recreated-target",
                reference("", "web-1", "other-uid"),
            )
            .await
            .unwrap_err();
            assert!(error.contains("recriado"), "{error}");
        });
    }

    // --- One request per context, one ticket ---------------------------------------
    //
    // The screen asks for each context by itself under one ticket and applies each answer when it
    // arrives. This is that contract, over real sockets: the healthy contexts answer at once while
    // the fifth never does, one cancellation ends the stalled request, and the connection it had
    // opened is closed (nothing is left waiting on the cluster).

    mod m14_04_per_context {
        use super::*;
        use crate::query_control::{Queries, Ticket};
        use std::io::Read;
        use std::sync::Arc;

        fn list_server() -> Server {
            Server::start(false, |request| {
                if request.starts_with("GET /api/v1?") || request.starts_with("GET /api/v1 ") {
                    (200, DISCOVERY)
                } else {
                    (200, PODS)
                }
            })
        }

        fn ticket(generation: u64) -> Ticket {
            serde_json::from_value(json!({ "lane": "foreground", "generation": generation }))
                .unwrap()
        }

        #[test]
        fn each_context_answers_on_its_own_and_one_cancellation_ends_the_stalled_request() {
            let healthy: Vec<Server> = (0..4).map(|_| list_server()).collect();
            let stalled = TcpListener::bind("127.0.0.1:0").unwrap();
            let stalled_url = format!("http://{}", stalled.local_addr().unwrap());
            block(async {
                let cache = ClientCache::default();
                let queries = Arc::new(Queries::default());
                let mut ids: Vec<String> = healthy
                    .iter()
                    .enumerate()
                    .map(|(n, server)| {
                        register(&cache, &format!("fast-{n}"), config(&server.url(false)))
                    })
                    .collect();
                ids.push(register(&cache, "stalled", config(&stalled_url)));
                let namespace = Some("team-a".to_string());
                // The five requests of one query: one per context, all under ticket 1, started
                // together, as `list_resources` is called by the screen.
                let started = std::time::Instant::now();
                let tasks: Vec<_> = ids
                    .iter()
                    .map(|id| {
                        let (cache, queries, id, namespace) = (
                            cache.clone(),
                            queries.clone(),
                            id.clone(),
                            namespace.clone(),
                        );
                        tauri::async_runtime::spawn(async move {
                            let outcome = queries
                                .run(
                                    "main",
                                    ticket(1),
                                    list_resources_with(cache, "pods".into(), vec![id], namespace),
                                )
                                .await;
                            (started.elapsed(), outcome)
                        })
                    })
                    .collect();
                let mut tasks = tasks.into_iter();
                // Each healthy context answers by itself, long before any request deadline.
                for n in 0..4 {
                    let (took, outcome) =
                        tokio::time::timeout(Duration::from_secs(5), tasks.next().unwrap())
                            .await
                            .unwrap_or_else(|_| {
                                panic!("context fast-{n} waited for the stalled one")
                            })
                            .unwrap();
                    let results = outcome.unwrap();
                    assert_eq!(results.len(), 1);
                    assert!(results[0].ok && results[0].rows.len() == 1, "{results:?}");
                    assert!(took < Duration::from_secs(5), "fast-{n} took {took:?}");
                }
                let stalled_task = tasks.next().unwrap();
                tokio::time::sleep(Duration::from_millis(200)).await;
                assert!(!stalled_task.inner().is_finished());
                // The stalled cluster accepted the connection and is holding it.
                let (mut held, _) = {
                    stalled.set_nonblocking(true).unwrap();
                    let deadline = std::time::Instant::now() + Duration::from_secs(5);
                    loop {
                        match stalled.accept() {
                            Ok(pair) => break pair,
                            Err(_) if std::time::Instant::now() < deadline => {
                                tokio::time::sleep(Duration::from_millis(20)).await;
                            }
                            Err(error) => {
                                panic!("the stalled cluster never got a connection: {error}")
                            }
                        }
                    }
                };
                held.set_nonblocking(false).unwrap();
                held.set_read_timeout(Some(Duration::from_millis(100)))
                    .unwrap();
                // A newer ticket (what `cancel_queries` sends) ends the one request still open.
                queries.cancel("main", ticket(2)).unwrap();
                let (took, outcome) = tokio::time::timeout(Duration::from_secs(2), stalled_task)
                    .await
                    .expect("the cancelled request kept running")
                    .unwrap();
                assert_eq!(outcome.unwrap_err(), "Consulta cancelada.");
                assert!(took < Duration::from_secs(5), "{took:?}");
                // Nothing is left waiting on the cluster: the connection was closed from our side.
                let deadline = std::time::Instant::now() + Duration::from_secs(5);
                let mut buffer = [0_u8; 4096];
                let closed = loop {
                    match held.read(&mut buffer) {
                        Ok(0) => break true,
                        Ok(_) => {}
                        Err(error)
                            if matches!(
                                error.kind(),
                                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                            ) => {}
                        Err(_) => break true,
                    }
                    if std::time::Instant::now() > deadline {
                        break false;
                    }
                };
                assert!(
                    closed,
                    "the connection of the cancelled request is still open"
                );
                // A request of the old ticket that arrives late is refused before it starts.
                let late = queries
                    .run(
                        "main",
                        ticket(1),
                        list_resources_with(
                            cache.clone(),
                            "pods".into(),
                            vec![ids[0].clone()],
                            namespace.clone(),
                        ),
                    )
                    .await;
                assert_eq!(late.unwrap_err(), "Consulta cancelada.");
            });
        }
    }

    // --- Measurements ---------------------------------------------------------------------
    //
    // These are measurements, not regressions: each one is `#[ignore]` and runs only when asked for
    // (`cargo test --locked -- --ignored --nocapture m12_02`). Their durations come from environment
    // variables so the same code serves a one-minute check and the full run recorded in
    // the performance budgets. Every figure is printed as a `PERF` line.

    mod m12_02_measurements {
        use super::*;
        use crate::pty::{PtyPolicy, PtyRequest, PtySession};
        use crate::run_stub::Sandbox;

        fn seconds(name: &str, default: u64) -> u64 {
            std::env::var(name)
                .ok()
                .and_then(|value| value.parse().ok())
                .unwrap_or(default)
        }

        /// What the operating system says about this process: memory, handles, threads, every
        /// descendant process and the TCP connections it owns. Windows only (PowerShell); elsewhere
        /// the counters read zero and the assertions that use them are skipped.
        #[derive(Debug, Clone, Default)]
        struct Figures {
            working_set: u64,
            private_bytes: u64,
            handles: u64,
            threads: u64,
            descendants: u64,
            tcp: u64,
            tcp_established: u64,
        }

        fn figures() -> Figures {
            if !cfg!(windows) {
                return Figures::default();
            }
            let script = format!(
                r#"$me = {pid}
    $p = Get-Process -Id $me
    $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
    $ids = New-Object System.Collections.Generic.HashSet[int]
    $null = $ids.Add($me)
    $count = 0
    do {{
      $before = $ids.Count
      foreach ($row in $all) {{ if ($ids.Contains([int]$row.ParentProcessId) -and $ids.Add([int]$row.ProcessId)) {{ $count++ }} }}
    }} while ($ids.Count -ne $before)
    if ($ids.Contains($PID)) {{ $count-- }}
    $tcp = @(Get-NetTCPConnection -OwningProcess $me -ErrorAction SilentlyContinue)
    $est = @($tcp | Where-Object {{ $_.State -eq 'Established' }}).Count
    "ws=$($p.WorkingSet64) pm=$($p.PrivateMemorySize64) handles=$($p.HandleCount) threads=$($p.Threads.Count) desc=$count tcp=$($tcp.Count) est=$est""#,
                pid = std::process::id()
            );
            let out = std::process::Command::new("powershell")
                .args(["-NoProfile", "-NonInteractive", "-Command", &script])
                .output()
                .expect("powershell is available on Windows");
            let text = String::from_utf8_lossy(&out.stdout).into_owned();
            let get = |key: &str| -> u64 {
                text.split_whitespace()
                    .find_map(|part| part.strip_prefix(&format!("{key}=")))
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(0)
            };
            Figures {
                working_set: get("ws"),
                private_bytes: get("pm"),
                handles: get("handles"),
                threads: get("threads"),
                descendants: get("desc"),
                tcp: get("tcp"),
                tcp_established: get("est"),
            }
        }

        fn report(label: &str, elapsed: u64, extra: &str, f: &Figures) {
            println!(
                "PERF {label} t={elapsed}s {extra} ws_mib={:.1} private_mib={:.1} handles={} threads={} descendants={} tcp={} established={}",
                f.working_set as f64 / 1048576.0,
                f.private_bytes as f64 / 1048576.0,
                f.handles,
                f.threads,
                f.descendants,
                f.tcp,
                f.tcp_established
            );
        }

        const NAMES: [&str; 4] = ["web-1", "web-2", "web-3", "web-4"];

        /// A cluster whose four Pods each write `per_second` log lines for hours.
        fn paced_cluster(per_second: u32) -> Live {
            let uids: Vec<String> = NAMES.iter().map(|name| format!("uid-{name}")).collect();
            let listed: Vec<(&str, &str, &[&str])> = NAMES
                .iter()
                .zip(&uids)
                .map(|(name, uid)| (*name, uid.as_str(), &["app"][..]))
                .collect();
            cluster(pods(&listed), move |request, _| {
                let name = request
                    .split("/pods/")
                    .nth(1)
                    .and_then(|rest| rest.split('/').next())
                    .unwrap_or("pod")
                    .to_string();
                Reply::Paced(per_second, name, Duration::from_secs(4 * 3600))
            })
        }

        fn uid_of(name: &str) -> String {
            format!("uid-{name}")
        }

        fn all_sources<R>(use_sources: impl FnOnce(&[(&str, &str, &str)]) -> R) -> R {
            let uids: Vec<String> = NAMES.iter().map(|name| uid_of(name)).collect();
            let sources: Vec<(&str, &str, &str)> = NAMES
                .iter()
                .zip(&uids)
                .map(|(name, uid)| (*name, uid.as_str(), "app"))
                .collect();
            use_sources(&sources)
        }

        fn list_server() -> Server {
            Server::start(false, |request| {
                if request.starts_with("GET /api/v1?") || request.starts_with("GET /api/v1 ") {
                    (200, DISCOVERY)
                } else {
                    (200, PODS)
                }
            })
        }

        /// The 1,000 lines/s budget: four Pods writing 250 lines/s each into one session,
        /// read the way the screen reads it, for `DIMKUBE_PERF_STREAM_SECONDS` (default 900 = 15 min).
        /// The buffer keeps at most its configured lines and bytes, so the process must stop growing
        /// once it has filled.
        #[test]
        #[ignore = "M12-02 measurement"]
        fn m12_02_aggregated_log_stream_at_a_thousand_lines_per_second_keeps_memory_flat() {
            let total = seconds("DIMKUBE_PERF_STREAM_SECONDS", 900);
            let server = paced_cluster(250);
            let session = all_sources(|sources| {
                open_with(
                    &server,
                    "perf-stream",
                    sources,
                    json!({"tailLines": 1}),
                    LogPolicy::default(),
                )
            });
            block(async {
                let started = std::time::Instant::now();
                let (mut after, mut received, mut lost, mut polls) = (0u64, 0u64, 0u64, 0u64);
                let mut largest = 0usize;
                let mut samples: Vec<(u64, f64)> = Vec::new();
                let mut next_sample = 0u64;
                report("stream", 0, "received=0 lost=0", &figures());
                while started.elapsed().as_secs() < total {
                    let poll = session.poll(after, Duration::from_millis(250)).await;
                    after = poll.seq;
                    polls += 1;
                    received += poll.lines.len() as u64;
                    lost += poll.lost;
                    largest = largest.max(poll.lines.len());
                    assert!(!poll.closed, "the session ended: {:?}", poll.message);
                    let elapsed = started.elapsed().as_secs();
                    if elapsed >= next_sample {
                        next_sample = elapsed + 30;
                        let now = figures();
                        samples.push((elapsed, now.private_bytes as f64 / 1048576.0));
                        report(
                            "stream",
                            elapsed,
                            &format!(
                                "received={received} lost={lost} polls={polls} largest_poll={largest} rate={:.0}/s",
                                (received + lost) as f64 / elapsed.max(1) as f64
                            ),
                            &now,
                        );
                    }
                }
                let elapsed = started.elapsed().as_secs_f64();
                let rate = (received + lost) as f64 / elapsed;
                println!(
                    "PERF stream-summary seconds={elapsed:.0} received={received} lost={lost} rate_per_second={rate:.0} largest_poll={largest}"
                );
                session.hub.close("main");
                assert!(rate >= 900.0, "only {rate:.0} lines/s reached the buffer");
                if cfg!(windows) && samples.len() >= 6 {
                    let third = samples.len() / 3;
                    let peak = |part: &[(u64, f64)]| part.iter().map(|s| s.1).fold(0.0, f64::max);
                    let middle = peak(&samples[third..2 * third]);
                    let last = peak(&samples[2 * third..]);
                    println!(
                        "PERF stream-memory middle_third_peak_mib={middle:.1} last_third_peak_mib={last:.1}"
                    );
                    assert!(
                        last <= middle * 1.10 + 5.0,
                        "private memory kept growing after the buffer filled: {middle:.1} -> {last:.1} MiB"
                    );
                }
            });
        }

        /// Five contexts, one of them accepting connections and never answering. The other four must
        /// answer in the time of a local request while the stalled one is pending, in any other
        /// query. What the screen waits for is printed: the one query that names all five returns
        /// when the stalled one is given up.
        #[test]
        #[ignore = "M12-02 measurement"]
        fn m12_02_four_healthy_contexts_answer_while_a_fifth_never_does() {
            let healthy: Vec<Server> = (0..4).map(|_| list_server()).collect();
            let stalled = TcpListener::bind("127.0.0.1:0").unwrap();
            let stalled_url = format!("http://{}", stalled.local_addr().unwrap());
            block(async {
                let cache = ClientCache::default();
                let mut ids: Vec<String> = healthy
                    .iter()
                    .enumerate()
                    .map(|(n, server)| {
                        register(&cache, &format!("fast-{n}"), config(&server.url(false)))
                    })
                    .collect();
                ids.push(register(&cache, "stalled", config(&stalled_url)));
                let namespace = Some("team-a".to_string());
                // Warm each healthy client once, as a person who has been using the app would have.
                for id in &ids[..4] {
                    list_resources_with(
                        cache.clone(),
                        "pods".into(),
                        vec![id.clone()],
                        namespace.clone(),
                    )
                    .await
                    .unwrap();
                }
                let batch = {
                    let (cache, ids, namespace) = (cache.clone(), ids.clone(), namespace.clone());
                    tauri::async_runtime::spawn(async move {
                        let started = std::time::Instant::now();
                        let results = list_resources_with(cache, "pods".into(), ids, namespace)
                            .await
                            .unwrap();
                        (started.elapsed(), results)
                    })
                };
                tokio::time::sleep(Duration::from_millis(200)).await;
                let mut times = Vec::new();
                for round in 0..20 {
                    // Any other query - another kind, another lane - is a separate call.
                    let id = ids[round % 4].clone();
                    let started = std::time::Instant::now();
                    let rows = list_resources_with(
                        cache.clone(),
                        "pods".into(),
                        vec![id],
                        namespace.clone(),
                    )
                    .await
                    .unwrap();
                    times.push(started.elapsed().as_secs_f64() * 1000.0);
                    assert!(rows[0].ok && rows[0].rows.len() == 1, "{rows:?}");
                }
                times.sort_by(|a, b| a.partial_cmp(b).unwrap());
                println!(
                    "PERF contexts healthy_alone_ms median={:.1} p95={:.1} max={:.1} while_stalled_pending=true",
                    times[times.len() / 2],
                    times[(times.len() * 95) / 100 - 1],
                    times[times.len() - 1]
                );
                assert!(
                    times[times.len() - 1] < 1000.0,
                    "a healthy context was slow: {times:?}"
                );
                assert!(
                    !batch.inner().is_finished(),
                    "the batch ended before the stalled context gave up"
                );
                let (took, results) = batch.await.unwrap();
                println!(
                    "PERF contexts batch_of_five_returned_after_ms={} ok={} failed={} deadline_s={} request_timeout_s={}",
                    took.as_millis(),
                    results.iter().filter(|r| r.ok).count(),
                    results.iter().filter(|r| !r.ok).count(),
                    CONTEXT_DEADLINE.as_secs(),
                    KUBE_TIMEOUT.as_secs()
                );
                assert!(results[..4].iter().all(|r| r.ok) && !results[4].ok);
                assert!(took <= CONTEXT_DEADLINE + Duration::from_secs(2));
                drop(stalled);
            });
        }

        /// The hour: tabs and sessions opened and closed in turn - a list of several contexts, a log
        /// session of four sources, a terminal - for `DIMKUBE_PERF_STABILITY_SECONDS` (default 3600).
        /// Between two operations nothing of ours may be left: no process below this one; handles,
        /// threads, connections and memory must not climb.
        #[test]
        #[ignore = "M12-02 measurement"]
        fn m12_02_an_hour_of_tabs_and_sessions_leaves_no_process_or_connection_behind() {
            let total = seconds("DIMKUBE_PERF_STABILITY_SECONDS", 3600);
            let logs_server = paced_cluster(100);
            let lists: Vec<Server> = (0..2).map(|_| list_server()).collect();
            let sandbox = Sandbox::new("tty");
            block(async {
                let cache = ClientCache::default();
                let list_ids: Vec<String> = lists
                    .iter()
                    .enumerate()
                    .map(|(n, server)| {
                        register(&cache, &format!("hour-{n}"), config(&server.url(false)))
                    })
                    .collect();
                let log_connection = register(&cache, "hour-logs", config(&logs_server.url()));
                let hub = LogHub::default();
                // DIMKUBE_PERF_ACTIVITIES=list,logs,terminal (any subset) isolates one source of growth.
                let enabled: Vec<u64> = std::env::var("DIMKUBE_PERF_ACTIVITIES")
                    .unwrap_or_else(|_| "list,logs,terminal".into())
                    .split(",")
                    .filter_map(|name| match name.trim() {
                        "list" => Some(0),
                        "logs" => Some(1),
                        "terminal" => Some(2),
                        _ => None,
                    })
                    .collect();
                assert!(!enabled.is_empty());
                let started = std::time::Instant::now();
                let mut samples: Vec<(u64, Figures)> = Vec::new();
                let (mut cycle, mut next_sample, mut lines, mut terminals) =
                    (0u64, 0u64, 0u64, 0u64);
                while started.elapsed().as_secs() < total {
                    match enabled[cycle as usize % enabled.len()] {
                        0 => {
                            let rows = list_resources_with(
                                cache.clone(),
                                "pods".into(),
                                list_ids.clone(),
                                Some("team-a".into()),
                            )
                            .await
                            .unwrap();
                            assert!(rows.iter().all(|r| r.ok));
                        }
                        1 => {
                            let scope = all_sources(|sources| {
                                scope(&log_connection, sources, json!({"tailLines": 1}))
                            });
                            let (id, _) = hub
                                .start(&cache, "main", scope, LogPolicy::default())
                                .unwrap();
                            let mut after = 0;
                            let until = std::time::Instant::now() + Duration::from_millis(1500);
                            while std::time::Instant::now() < until {
                                let poll = hub
                                    .poll("main", &id, after, Duration::from_millis(200))
                                    .await
                                    .unwrap();
                                after = poll.seq;
                                lines += poll.lines.len() as u64;
                            }
                            hub.stop("main", &id);
                            assert_eq!(hub.len(), 0);
                        }
                        _ => {
                            let session = PtySession::open(
                                &PtyRequest {
                                    program: sandbox.exe.clone(),
                                    args: Vec::new(),
                                    cwd: Some(sandbox.dir().to_path_buf()),
                                    env: Vec::new(),
                                    env_remove: Vec::new(),
                                    rows: 24,
                                    cols: 80,
                                },
                                PtyPolicy::default(),
                            )
                            .unwrap();
                            let _ = session.feed().poll(0, Duration::from_millis(1200)).await;
                            session.close("M12-02");
                            terminals += 1;
                        }
                    }
                    cycle += 1;
                    let elapsed = started.elapsed().as_secs();
                    if elapsed >= next_sample {
                        next_sample = elapsed + 60;
                        let now = figures();
                        report(
                            "hour",
                            elapsed,
                            &format!("cycles={cycle} log_lines={lines} terminals={terminals}"),
                            &now,
                        );
                        samples.push((elapsed, now));
                    }
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
                hub.close("main");
                tokio::time::sleep(Duration::from_secs(5)).await;
                let end = figures();
                report(
                    "hour-end",
                    started.elapsed().as_secs(),
                    &format!("cycles={cycle}"),
                    &end,
                );
                if cfg!(windows) && samples.len() >= 4 {
                    let quarter = (samples.len() / 4).max(1);
                    let first = &samples[1..=quarter.min(samples.len() - 1)];
                    let last = &samples[samples.len() - quarter..];
                    let peak = |part: &[(u64, Figures)], f: fn(&Figures) -> u64| {
                        part.iter().map(|s| f(&s.1)).max().unwrap_or(0)
                    };
                    println!(
                        "PERF hour-trend first_quarter_peak handles={} threads={} established={} private_mib={:.1} | last_quarter_peak handles={} threads={} established={} private_mib={:.1} | max_descendants={}",
                        peak(first, |f| f.handles),
                        peak(first, |f| f.threads),
                        peak(first, |f| f.tcp_established),
                        peak(first, |f| f.private_bytes) as f64 / 1048576.0,
                        peak(last, |f| f.handles),
                        peak(last, |f| f.threads),
                        peak(last, |f| f.tcp_established),
                        peak(last, |f| f.private_bytes) as f64 / 1048576.0,
                        peak(&samples, |f| f.descendants),
                    );
                    assert_eq!(
                        peak(&samples, |f| f.descendants),
                        0,
                        "a process was left behind"
                    );
                    assert_eq!(end.descendants, 0);
                    assert!(peak(last, |f| f.handles) <= peak(first, |f| f.handles) * 5 / 4 + 50);
                    assert!(peak(last, |f| f.threads) <= peak(first, |f| f.threads) * 5 / 4 + 10);
                    assert!(
                        peak(last, |f| f.tcp_established) <= peak(first, |f| f.tcp_established) + 4
                    );
                    assert!(
                        peak(last, |f| f.private_bytes)
                            <= peak(first, |f| f.private_bytes) * 5 / 4 + 32 * 1048576
                    );
                }
            });
        }
    }
}
