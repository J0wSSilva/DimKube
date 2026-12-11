//! A batch of deletes over a real loopback transport: every item is deleted on its own with the same
//! checks as a single delete, in order, with its own result; a failure undoes nothing and stops
//! nothing; the batch can be interrupted, and belongs to its window.
use super::resource_apply_transport::{Reply, WriteServer, reply, status};
use super::*;
use delete_batch::{BatchPoll, DeleteHub};
use resource_apply::Writes;
use resources::ResourceRef;
use serde_json::json;
use std::collections::HashMap;

fn item(connection: &str, kind: Kind, name: &str, uid: &str) -> ResourceRef {
    ResourceRef {
        connection_id: connection.into(),
        name: name.into(),
        uid: uid.into(),
        ..super::resource_delete_transport::reference(kind)
    }
}

fn object_path(kind: Kind, name: &str) -> String {
    super::resource_delete_transport::path(kind).replace("/web", &format!("/{name}"))
}

fn live(kind: Kind, name: &str, uid: &str) -> Value {
    let mut object = super::resource_delete_transport::object(kind);
    object["metadata"]["name"] = json!(name);
    object["metadata"]["uid"] = json!(uid);
    object
}

struct Route {
    live: Value,
    delete: Reply,
}

/// A server with one object per path; a path that is not listed does not exist.
fn serve(routes: Vec<(String, Route)>) -> WriteServer {
    let routes: HashMap<String, Route> = routes.into_iter().collect();
    WriteServer::start(move |request| {
        let target = request.target().split('?').next().unwrap_or("").to_string();
        match (request.method(), routes.get(&target)) {
            ("GET", Some(route)) => reply(200, &route.live),
            ("DELETE", Some(route)) => route.delete.clone(),
            _ => reply(404, status(404, "NotFound", "unexpected", json!([]))),
        }
    })
}

fn route(kind: Kind, name: &str, uid: &str) -> (String, Route) {
    (
        object_path(kind, name),
        Route {
            live: live(kind, name, uid),
            delete: super::resource_delete_transport::success(),
        },
    )
}

struct Setup {
    cache: ClientCache,
    writes: Writes,
    hub: DeleteHub,
    connection: String,
}

fn setup(server: &WriteServer) -> Setup {
    let cache = ClientCache::default();
    let connection = register(&cache, "batch", config(&server.url()));
    Setup {
        cache,
        writes: Writes::default(),
        hub: DeleteHub::default(),
        connection,
    }
}

impl Setup {
    fn start(
        &self,
        owner: &str,
        items: Vec<ResourceRef>,
    ) -> Result<delete_batch::BatchStarted, String> {
        let names: Vec<String> = items.iter().map(|item| item.name.clone()).collect();
        self.hub
            .start(&self.cache, &self.writes, owner, items, &names)
    }

    /// Polls until the batch is done (at most five seconds).
    fn finish(&self, owner: &str, id: &str) -> BatchPoll {
        tauri::async_runtime::block_on(async {
            for _ in 0..500 {
                let poll = self.hub.poll(owner, id, 0).unwrap();
                if poll.done {
                    return poll;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            panic!("the batch did not finish");
        })
    }
}

fn states(poll: &BatchPoll) -> Vec<(String, String)> {
    let shown = serde_json::to_value(poll).unwrap();
    shown["results"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| {
            (
                item["name"].as_str().unwrap().to_string(),
                item["outcome"]["state"].as_str().unwrap().to_string(),
            )
        })
        .collect()
}

fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter()
        .map(|(a, b)| (a.to_string(), b.to_string()))
        .collect()
}

#[test]
fn a_batch_deletes_one_item_after_the_other_each_with_its_own_precondition() {
    let server = serve(vec![
        route(Kind::Pods, "a", "uid-a"),
        route(Kind::Configmaps, "b", "uid-b"),
        route(Kind::Secrets, "c", "uid-c"),
    ]);
    let setup = setup(&server);
    let started = setup
        .start(
            "main",
            vec![
                item(&setup.connection, Kind::Pods, "a", "uid-a"),
                item(&setup.connection, Kind::Configmaps, "b", "uid-b"),
                item(&setup.connection, Kind::Secrets, "c", "uid-c"),
            ],
        )
        .unwrap();
    assert_eq!(started.total, 3);
    let poll = setup.finish("main", &started.id);
    assert!(poll.done && !poll.cancelled);
    assert_eq!(
        states(&poll),
        pairs(&[("a", "deleted"), ("b", "deleted"), ("c", "deleted")])
    );
    // In order, one read and one delete per item, each delete with its own UID.
    let calls = server.calls();
    let order: Vec<(String, String)> = calls
        .iter()
        .map(|(method, target)| {
            (
                method.clone(),
                target.split('?').next().unwrap().to_string(),
            )
        })
        .collect();
    let expected: Vec<(String, String)> = [
        (Kind::Pods, "a"),
        (Kind::Configmaps, "b"),
        (Kind::Secrets, "c"),
    ]
    .iter()
    .flat_map(|(kind, name)| {
        [
            ("GET".to_string(), object_path(*kind, name)),
            ("DELETE".to_string(), object_path(*kind, name)),
        ]
    })
    .collect();
    assert_eq!(order, expected);
    let bodies: Vec<Value> = server
        .with_method("DELETE")
        .iter()
        .map(|(_, body, _)| serde_json::from_str(body).unwrap())
        .collect();
    for (body, uid) in bodies.iter().zip(["uid-a", "uid-b", "uid-c"]) {
        assert_eq!(
            *body,
            json!({"propagationPolicy": "Background", "preconditions": {"uid": uid}})
        );
    }
}

#[test]
fn a_failed_item_undoes_nothing_and_stops_nothing() {
    let mut denied = route(Kind::Configmaps, "b", "uid-b");
    denied.1.delete = reply(403, status(403, "Forbidden", "synthetic-secret", json!([])));
    // The third object was recreated: its live UID is not the one that was selected.
    let mut recreated = route(Kind::Secrets, "c", "uid-c");
    recreated.1.live = live(Kind::Secrets, "c", "uid-other");
    let server = serve(vec![
        route(Kind::Pods, "a", "uid-a"),
        denied,
        recreated,
        route(Kind::Services, "d", "uid-d"),
    ]);
    let setup = setup(&server);
    let started = setup
        .start(
            "main",
            vec![
                item(&setup.connection, Kind::Pods, "a", "uid-a"),
                item(&setup.connection, Kind::Configmaps, "b", "uid-b"),
                item(&setup.connection, Kind::Secrets, "c", "uid-c"),
                item(&setup.connection, Kind::Services, "d", "uid-d"),
            ],
        )
        .unwrap();
    let poll = setup.finish("main", &started.id);
    assert_eq!(
        states(&poll),
        pairs(&[
            ("a", "deleted"),
            ("b", "denied"),
            ("c", "replaced"),
            ("d", "deleted")
        ])
    );
    // Deleted stays deleted: no request that recreates, restores or retries anything.
    let methods: Vec<String> = server
        .calls()
        .iter()
        .map(|(method, _)| method.clone())
        .collect();
    assert!(
        methods
            .iter()
            .all(|method| method == "GET" || method == "DELETE"),
        "{methods:?}"
    );
    assert_eq!(
        server.with_method("DELETE").len(),
        3,
        "the recreated one is never deleted"
    );
    assert!(
        !serde_json::to_string(&poll)
            .unwrap()
            .contains("synthetic-secret")
    );
}

#[test]
fn an_item_that_cannot_be_confirmed_is_unknown_and_the_batch_goes_on() {
    let mut lost = route(Kind::Configmaps, "b", "uid-b");
    lost.1.delete = Reply {
        status: 0,
        body: String::new(),
        delay_ms: 0,
        hang_up: true,
    };
    let mut broken = route(Kind::Secrets, "c", "uid-c");
    broken.1.delete = reply(503, status(503, "X", "m", json!([])));
    let server = serve(vec![lost, broken, route(Kind::Pods, "a", "uid-a")]);
    let setup = setup(&server);
    let started = setup
        .start(
            "main",
            vec![
                item(&setup.connection, Kind::Configmaps, "b", "uid-b"),
                item(&setup.connection, Kind::Secrets, "c", "uid-c"),
                item(&setup.connection, Kind::Pods, "a", "uid-a"),
            ],
        )
        .unwrap();
    let poll = setup.finish("main", &started.id);
    assert_eq!(
        states(&poll),
        pairs(&[("b", "unknown"), ("c", "unknown"), ("a", "deleted")])
    );
    // One delete per item: nothing was repeated.
    assert_eq!(server.with_method("DELETE").len(), 3);
}

#[test]
fn stopping_a_batch_ends_it_before_the_next_item_and_the_one_in_flight_finishes() {
    let mut slow = route(Kind::Pods, "a", "uid-a");
    slow.1.delete = Reply {
        delay_ms: 500,
        ..super::resource_delete_transport::success()
    };
    let server = serve(vec![
        slow,
        route(Kind::Configmaps, "b", "uid-b"),
        route(Kind::Secrets, "c", "uid-c"),
    ]);
    let setup = setup(&server);
    let started = setup
        .start(
            "main",
            vec![
                item(&setup.connection, Kind::Pods, "a", "uid-a"),
                item(&setup.connection, Kind::Configmaps, "b", "uid-b"),
                item(&setup.connection, Kind::Secrets, "c", "uid-c"),
            ],
        )
        .unwrap();
    // Stop as soon as the first delete has left.
    for _ in 0..500 {
        if !server.with_method("DELETE").is_empty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    setup.hub.cancel("main", &started.id);
    let poll = setup.finish("main", &started.id);
    assert!(poll.cancelled);
    assert_eq!(
        states(&poll),
        pairs(&[("a", "deleted"), ("b", "skipped"), ("c", "skipped")])
    );
    let shown = serde_json::to_value(&poll).unwrap();
    assert!(
        shown["results"][1]["outcome"]["message"]
            .as_str()
            .unwrap()
            .contains("interrompido")
    );
    // The skipped ones were never sent: no read and no delete for them.
    assert_eq!(server.with_method("DELETE").len(), 1);
    assert!(
        server
            .calls()
            .iter()
            .all(|(_, target)| target.contains("/pods/a"))
    );
}

#[test]
fn polling_returns_only_what_is_new() {
    let server = serve(vec![
        route(Kind::Pods, "a", "uid-a"),
        route(Kind::Configmaps, "b", "uid-b"),
    ]);
    let setup = setup(&server);
    let started = setup
        .start(
            "main",
            vec![
                item(&setup.connection, Kind::Pods, "a", "uid-a"),
                item(&setup.connection, Kind::Configmaps, "b", "uid-b"),
            ],
        )
        .unwrap();
    setup.finish("main", &started.id);
    let after_one = setup.hub.poll("main", &started.id, 1).unwrap();
    assert_eq!(states(&after_one), pairs(&[("b", "deleted")]));
    let after_all = setup.hub.poll("main", &started.id, 2).unwrap();
    assert!(after_all.done && after_all.results.is_empty());
    let beyond = setup.hub.poll("main", &started.id, 99).unwrap();
    assert!(beyond.results.is_empty());
}

#[test]
fn a_batch_belongs_to_the_window_that_started_it() {
    let mut slow = route(Kind::Pods, "a", "uid-a");
    slow.1.delete = Reply {
        delay_ms: 300,
        ..super::resource_delete_transport::success()
    };
    let server = serve(vec![slow, route(Kind::Configmaps, "b", "uid-b")]);
    let setup = setup(&server);
    let started = setup
        .start(
            "main",
            vec![
                item(&setup.connection, Kind::Pods, "a", "uid-a"),
                item(&setup.connection, Kind::Configmaps, "b", "uid-b"),
            ],
        )
        .unwrap();
    // Another window can neither read, stop nor release it.
    assert!(setup.hub.poll("other", &started.id, 0).is_err());
    setup.hub.cancel("other", &started.id);
    setup.hub.release("other", &started.id);
    assert!(setup.hub.poll("main", &started.id, 0).is_ok());
    let poll = setup.finish("main", &started.id);
    assert!(!poll.cancelled);
    assert_eq!(states(&poll), pairs(&[("a", "deleted"), ("b", "deleted")]));
    // Released by its owner, it is gone; an unknown id is refused.
    setup.hub.release("main", &started.id);
    assert!(
        setup
            .hub
            .poll("main", &started.id, 0)
            .unwrap_err()
            .contains("desconhecido")
    );
    assert!(setup.hub.poll("main", "batch-0-0", 0).is_err());
}

#[test]
fn closing_a_window_stops_and_forgets_its_batches() {
    let mut slow = route(Kind::Pods, "a", "uid-a");
    slow.1.delete = Reply {
        delay_ms: 400,
        ..super::resource_delete_transport::success()
    };
    let server = serve(vec![slow, route(Kind::Configmaps, "b", "uid-b")]);
    let setup = setup(&server);
    let started = setup
        .start(
            "main",
            vec![
                item(&setup.connection, Kind::Pods, "a", "uid-a"),
                item(&setup.connection, Kind::Configmaps, "b", "uid-b"),
            ],
        )
        .unwrap();
    for _ in 0..500 {
        if !server.with_method("DELETE").is_empty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    setup.hub.close_window("main");
    assert!(setup.hub.poll("main", &started.id, 0).is_err());
    // The item that was in flight finished; the next one was never sent.
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(server.with_method("DELETE").len(), 1);
}

#[test]
fn an_item_being_deleted_elsewhere_fails_alone_and_the_others_go_on() {
    let server = serve(vec![
        route(Kind::Pods, "a", "uid-a"),
        route(Kind::Configmaps, "b", "uid-b"),
    ]);
    let setup = setup(&server);
    // Someone else holds the write on the first object.
    let _held = setup.writes.begin(&setup.connection, "uid-a").unwrap();
    let started = setup
        .start(
            "main",
            vec![
                item(&setup.connection, Kind::Pods, "a", "uid-a"),
                item(&setup.connection, Kind::Configmaps, "b", "uid-b"),
            ],
        )
        .unwrap();
    let poll = setup.finish("main", &started.id);
    assert_eq!(states(&poll), pairs(&[("a", "failed"), ("b", "deleted")]));
    let shown = serde_json::to_value(&poll).unwrap();
    assert!(
        shown["results"][0]["outcome"]["message"]
            .as_str()
            .unwrap()
            .contains("em andamento")
    );
    assert!(
        server
            .calls()
            .iter()
            .all(|(_, target)| !target.contains("/pods/a"))
    );
}

#[test]
fn a_batch_that_is_not_valid_is_refused_whole_before_anything_is_sent() {
    let server = serve(vec![
        route(Kind::Pods, "a", "uid-a"),
        route(Kind::Configmaps, "b", "uid-b"),
    ]);
    let setup = setup(&server);
    let pod = |name: &str, uid: &str| item(&setup.connection, Kind::Pods, name, uid);
    let start = |items: Vec<ResourceRef>, names: &[&str]| {
        let names: Vec<String> = names.iter().map(|name| name.to_string()).collect();
        setup
            .hub
            .start(&setup.cache, &setup.writes, "main", items, &names)
    };
    // Size.
    assert!(start(vec![], &[]).unwrap_err().contains("de 1 a 50"));
    let many: Vec<ResourceRef> = (0..51)
        .map(|n| pod(&format!("p{n}"), &format!("u{n}")))
        .collect();
    let many_names: Vec<String> = (0..51).map(|n| format!("p{n}")).collect();
    let refs: Vec<&str> = many_names.iter().map(String::as_str).collect();
    assert!(start(many, &refs).unwrap_err().contains("de 1 a 50"));
    // The confirmation must be the names of the items, in order and as many.
    assert!(
        start(vec![pod("a", "uid-a")], &[])
            .unwrap_err()
            .contains("confirmação")
    );
    assert!(
        start(vec![pod("a", "uid-a")], &["b"])
            .unwrap_err()
            .contains("confirmação")
    );
    assert!(
        start(vec![pod("a", "uid-a"), pod("b", "uid-b")], &["b", "a"])
            .unwrap_err()
            .contains("confirmação")
    );
    assert!(
        start(vec![pod("a", "uid-a")], &["a", "a"])
            .unwrap_err()
            .contains("confirmação")
    );
    // One context only.
    let mut other = pod("b", "uid-b");
    other.connection_id = "another-context".into();
    assert!(
        start(vec![pod("a", "uid-a"), other], &["a", "b"])
            .unwrap_err()
            .contains("único contexto")
    );
    // The same object twice.
    assert!(
        start(vec![pod("a", "uid-a"), pod("a2", "uid-a")], &["a", "a2"])
            .unwrap_err()
            .contains("repete")
    );
    // A namespace or a CRD takes everything with it: one at a time.
    let mut namespace = item(&setup.connection, Kind::Namespaces, "ns", "uid-ns");
    namespace.namespace = None;
    assert!(
        start(vec![pod("a", "uid-a"), namespace], &["a", "ns"])
            .unwrap_err()
            .contains("um por vez")
    );
    let mut crd = item(
        &setup.connection,
        Kind::Customresourcedefinitions,
        "crd",
        "uid-crd",
    );
    crd.namespace = None;
    assert!(
        start(vec![crd], &["crd"])
            .unwrap_err()
            .contains("um por vez")
    );
    // A malformed reference, and a context that is not known.
    assert!(start(vec![pod("a", "")], &["a"]).is_err());
    let unknown = item("no-such-connection", Kind::Pods, "a", "uid-a");
    assert!(start(vec![unknown], &["a"]).is_err());
    assert!(server.calls().is_empty());
}

#[test]
fn a_window_cannot_pile_up_batches() {
    let mut slow = route(Kind::Pods, "a", "uid-a");
    slow.1.delete = Reply {
        delay_ms: 1500,
        ..super::resource_delete_transport::success()
    };
    let server = serve(vec![slow]);
    let setup = setup(&server);
    // Eight batches (each stuck on its slow first item) fill the window; the ninth is refused. Each
    // batch is a distinct object so that the per-object write guard does not interfere.
    let mut ids = vec![];
    for n in 0..8 {
        let id = setup
            .start(
                "main",
                vec![item(
                    &setup.connection,
                    Kind::Pods,
                    "a",
                    &format!("uid-{n}"),
                )],
            )
            .unwrap()
            .id;
        ids.push(id);
    }
    let refused = setup.start(
        "main",
        vec![item(&setup.connection, Kind::Pods, "a", "uid-9")],
    );
    assert!(refused.unwrap_err().contains("lotes demais"));
    // Another window is not affected by this one's batches.
    assert!(
        setup
            .start(
                "second",
                vec![item(&setup.connection, Kind::Pods, "a", "uid-x")]
            )
            .is_ok()
    );
    for id in &ids {
        setup.hub.cancel("main", id);
    }
    std::thread::sleep(Duration::from_millis(1800));
}
