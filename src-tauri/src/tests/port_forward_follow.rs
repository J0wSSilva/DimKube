//! Following a Service and starting saved forwards over the same synthetic API and
//! real loopback traffic: a followed Service moves to another ready Pod only when its Pod is gone,
//! every move is written down with its reason, a pinned target never moves, the search has a limit
//! of attempts and of moves, a blocked context starts nothing, and a saved forward is a reference
//! that only becomes a session by the user's confirmed act.
use super::*;
use crate::preferences::{Change, PreferencesStore};
use crate::saved_forwards::{NewSaved, SavedKind};
use port_forward::{
    SavedStart, plan_reconnect, plan_saved, probe_forward, reconnect_forward, start_saved,
};

fn service_ports() -> Value {
    json!([{"name": "http", "port": 80, "targetPort": 8080, "protocol": "TCP"}])
}

fn slices(pods: &[(&str, &str)]) -> Value {
    let endpoints: Vec<Value> = pods
        .iter()
        .map(|(name, uid)| endpoint(name, uid, Some(true)))
        .collect();
    slice_list(vec![(
        json!([{"name": "http", "port": 8080, "protocol": "TCP"}]),
        json!(endpoints),
    )])
}

/// A world whose followed Services search `attempts` times, `base_ms` apart (doubling), and give up
/// after `burst` moves inside a minute. Pods `pod-a` and `pod-b` exist and each says who it is.
struct Follow {
    world: World,
}

impl std::ops::Deref for Follow {
    type Target = World;
    fn deref(&self) -> &World {
        &self.world
    }
}

fn follow_world(attempts: u32, base_ms: u64, burst: usize) -> Follow {
    let world = World {
        hub: PortForwardHub::with_policy(attempts, base_ms, burst, 60_000),
        ..world()
    };
    world.api.reply(
        SERVICE_PATH,
        200,
        service_json("ClusterIP", service_ports()),
    );
    for (name, uid, banner) in [
        ("pod-a", "uid-a", "from a\n"),
        ("pod-b", "uid-b", "from b\n"),
        ("pod-c", "uid-c", "from c\n"),
        ("pod-d", "uid-d", "from d\n"),
    ] {
        let (address, _seen) = tauri::async_runtime::block_on(program(banner, false));
        world.api.serves(name, 8080, address);
        world.api.pod(name, uid, "Running");
    }
    world.api.reply(
        SLICES_PATH,
        200,
        slices(&[("pod-a", "uid-a"), ("pod-b", "uid-b")]),
    );
    Follow { world }
}

impl Follow {
    fn open_service(&self, follow: bool) -> Result<ForwardInfo, String> {
        tauri::async_runtime::block_on(open_forward(
            &self.cache,
            &self.hub,
            WINDOW,
            &OpenRequest {
                reference: self.service_ref(),
                remote_port: 80,
                local_port: 0,
                address: Loopback::V4,
                follow,
            },
        ))
    }

    /// The Pod is gone from the cluster and from the Service.
    fn remove(&self, pod: &str, remaining: &[(&str, &str)]) {
        self.api.forget(&format!("{POD_PATH}{pod}"));
        self.api.reply(SLICES_PATH, 200, slices(remaining));
    }

    /// One local connection and the first line the Pod said, or `None` when it was closed.
    fn hello(&self, port: u16) -> Option<String> {
        tauri::async_runtime::block_on(async {
            let mut client = local(port).await;
            let mut line = vec![0u8; 7];
            match tokio::time::timeout(Duration::from_secs(15), client.read_exact(&mut line)).await
            {
                Ok(Ok(_)) => Some(String::from_utf8_lossy(&line).into_owned()),
                _ => None,
            }
        })
    }

    fn slice_reads(&self) -> usize {
        self.api
            .calls()
            .iter()
            .filter(|call| call.contains("endpointslices"))
            .count()
    }
}

#[test]
fn a_followed_service_moves_to_another_ready_pod_and_every_move_is_visible() {
    let follow = follow_world(3, 20, 5);
    let info = follow.open_service(true).unwrap();
    assert!(info.follow);
    assert_eq!(
        (info.pod.as_str(), info.pod_uid.as_str()),
        ("pod-a", "uid-a")
    );
    assert_eq!(info.switches, 0);
    assert!(info.history.is_empty());
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from a\n"));

    follow.remove("pod-a", &[("pod-b", "uid-b")]);
    // The connection that finds the Pod gone is the one that moves the session, and it is served.
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from b\n"));
    let now = follow.info(&info.id);
    assert_eq!(now.state, ForwardState::Listening);
    assert_eq!((now.pod.as_str(), now.pod_uid.as_str()), ("pod-b", "uid-b"));
    assert_eq!(now.message, None);
    assert_eq!(now.issue, None);
    assert_eq!(now.switches, 1);
    assert_eq!(now.history.len(), 1);
    let switch = &now.history[0];
    assert_eq!(
        (switch.from_pod.as_str(), switch.from_uid.as_str()),
        ("pod-a", "uid-a")
    );
    assert_eq!(
        (switch.to_pod.as_str(), switch.to_uid.as_str()),
        ("pod-b", "uid-b")
    );
    assert_eq!(switch.reason, "O Pod deixou de existir.");
    assert!(switch.at > 1_700_000_000, "{}", switch.at);
    // The same port, the same Service: nothing else changed.
    assert_eq!(now.local_port, info.local_port);
    assert_eq!(now.service_port, Some(80));
    assert_eq!(now.id, info.id);
    // Later connections keep using the new Pod, with no further move.
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from b\n"));
    assert_eq!(follow.info(&info.id).switches, 1);
    let tunnels = follow.api.tunnel_calls();
    assert!(
        tunnels[0].contains("/pods/pod-a/portforward"),
        "{tunnels:?}"
    );
    assert!(tunnels.last().unwrap().contains("/pods/pod-b/portforward"));
}

#[test]
fn a_pod_recreated_under_the_same_name_is_a_move_with_its_own_reason() {
    let follow = follow_world(3, 20, 5);
    let info = follow.open_service(true).unwrap();
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from a\n"));
    // pod-a is the same name with another UID; the Service lists it with the new one.
    follow.api.pod("pod-a", "uid-a2", "Running");
    follow.api.reply(
        SLICES_PATH,
        200,
        slices(&[("pod-a", "uid-a2"), ("pod-b", "uid-b")]),
    );
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from a\n"));
    let now = follow.info(&info.id);
    assert_eq!(now.pod_uid, "uid-a2");
    assert_eq!(now.history.len(), 1);
    assert_eq!(now.history[0].from_uid, "uid-a");
    assert_eq!(now.history[0].to_uid, "uid-a2");
    assert_eq!(
        now.history[0].reason,
        "O Pod foi recriado com o mesmo nome (outro UID)."
    );
}

#[test]
fn a_pinned_service_never_moves_even_when_another_pod_is_ready() {
    let follow = follow_world(3, 20, 5);
    let info = follow.open_service(false).unwrap();
    assert!(!info.follow);
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from a\n"));
    let reads = follow.slice_reads();
    follow.remove("pod-a", &[("pod-b", "uid-b")]);
    assert_eq!(follow.hello(info.local_port), None);
    let now = follow.wait_state(&info.id, ForwardState::TargetLost);
    assert_eq!(now.pod, "pod-a", "the Pod it was opened for stays named");
    assert_eq!(now.switches, 0);
    assert!(now.history.is_empty());
    assert!(now.message.unwrap().contains("O Pod não existe mais"));
    // The Service was not even asked for another Pod, and nothing reached pod-b.
    assert_eq!(follow.slice_reads(), reads);
    assert!(
        follow
            .api
            .tunnel_calls()
            .iter()
            .all(|call| !call.contains("pod-b"))
    );
    assert!(wait_free(info.local_port), "the port is released");
}

#[test]
fn a_pod_cannot_be_followed_and_a_fixed_pod_never_moves() {
    let follow = follow_world(3, 20, 5);
    let error = tauri::async_runtime::block_on(open_forward(
        &follow.cache,
        &follow.hub,
        WINDOW,
        &OpenRequest {
            reference: follow.pod_ref("pod-a", "uid-a"),
            remote_port: 8080,
            local_port: 0,
            address: Loopback::V4,
            follow: true,
        },
    ))
    .unwrap_err();
    assert!(error.contains("Só um Service pode ser seguido"), "{error}");
    assert!(follow.hub.list(WINDOW).is_empty());

    let info = follow
        .open(&follow.pod_ref("pod-a", "uid-a"), 8080, 0)
        .unwrap();
    assert!(!info.follow);
    follow.api.pod("pod-a", "uid-other", "Running");
    assert_eq!(follow.hello(info.local_port), None);
    let now = follow.wait_state(&info.id, ForwardState::TargetLost);
    assert!(now.message.unwrap().contains("UID diferente"));
    assert_eq!((now.pod.as_str(), now.pod_uid.as_str()), ("pod-a", "uid-a"));
    assert!(
        follow
            .api
            .tunnel_calls()
            .iter()
            .all(|call| !call.contains("pod-b")),
        "no other Pod got the traffic"
    );
}

#[test]
fn the_search_has_a_limit_refuses_connections_meanwhile_and_gives_up() {
    // 3 attempts, 300 ms then 600 ms apart: the search lasts about a second.
    let follow = follow_world(3, 300, 5);
    let info = follow.open_service(true).unwrap();
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from a\n"));
    follow.remove("pod-a", &[]);
    let local_port = info.local_port;
    let first = std::thread::spawn({
        let port = local_port;
        move || {
            tauri::async_runtime::block_on(async {
                let mut client = local(port).await;
                closed_by_peer(&mut client).await
            })
        }
    });
    let searching = follow.wait_state(&info.id, ForwardState::Searching);
    assert!(searching.message.unwrap().contains("Procurando outro Pod"));
    assert_eq!(searching.history.len(), 0);
    // A connection made while it searches is closed at once and never tunnelled.
    assert_eq!(follow.hello(local_port), None);
    assert!(
        first.join().unwrap(),
        "the connection that found the loss is closed"
    );
    // A probe is not made meanwhile (it is refused while searching, and after the session ended).
    let probe =
        tauri::async_runtime::block_on(probe_forward(&follow.cache, &follow.hub, WINDOW, &info.id));
    assert!(probe.is_err());
    let lost = follow.wait_state(&info.id, ForwardState::TargetLost);
    let message = lost.message.unwrap();
    assert!(message.contains("em 3 tentativas"), "{message}");
    assert!(message.contains("em vez de ficar procurando"), "{message}");
    assert_eq!(lost.switches, 0);
    // Exactly three reads of the Service's slices for the loss, in the search (plus the one that
    // opened the session), and then no more: no loop.
    let reads = follow.slice_reads();
    assert_eq!(reads, 1 + 3, "{reads}");
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(follow.slice_reads(), reads, "it kept looking");
    assert!(wait_free(local_port));
    // An ended session is never revived by itself; reconnecting is the user's act.
    assert_eq!(follow.info(&info.id).state, ForwardState::TargetLost);
}

#[test]
fn closing_a_session_that_is_searching_stops_the_search_and_frees_the_port() {
    let follow = follow_world(5, 400, 5);
    let info = follow.open_service(true).unwrap();
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from a\n"));
    follow.remove("pod-a", &[]);
    let port = info.local_port;
    std::thread::spawn(move || {
        tauri::async_runtime::block_on(async {
            let mut client = local(port).await;
            closed_by_peer(&mut client).await
        })
    });
    follow.wait_state(&info.id, ForwardState::Searching);
    tauri::async_runtime::block_on(follow.hub.close(WINDOW, &info.id)).unwrap();
    assert!(wait_free(port));
    let reads = follow.slice_reads();
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(
        follow.slice_reads(),
        reads,
        "the search went on after closing"
    );
    assert!(follow.hub.list(WINDOW).is_empty());
}

#[test]
fn a_service_that_keeps_losing_its_pod_stops_being_followed() {
    // At most two moves inside the window.
    let follow = follow_world(3, 20, 2);
    let info = follow.open_service(true).unwrap();
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from a\n"));
    follow.remove("pod-a", &[("pod-b", "uid-b")]);
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from b\n"));
    follow.remove("pod-b", &[("pod-c", "uid-c")]);
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from c\n"));
    assert_eq!(follow.info(&info.id).switches, 2);
    follow.remove("pod-c", &[("pod-d", "uid-d")]);
    assert_eq!(follow.hello(info.local_port), None);
    let now = follow.wait_state(&info.id, ForwardState::TargetLost);
    assert!(now.message.unwrap().contains("trocou de Pod 2 vezes"));
    assert_eq!(now.switches, 2, "the third move was not made");
    assert_eq!(now.pod, "pod-c");
    assert_eq!(now.history.len(), 2);
    assert!(
        follow
            .api
            .tunnel_calls()
            .iter()
            .all(|call| !call.contains("pod-d")),
        "no traffic reached the Pod it refused to move to"
    );
}

#[test]
fn only_the_last_ten_moves_are_kept_but_all_of_them_are_counted() {
    let follow = follow_world(3, 10, 100);
    let info = follow.open_service(true).unwrap();
    // Flip between pod-a and pod-b by changing the UID each time: each is another Pod.
    for round in 0..12 {
        let name = if round % 2 == 0 { "pod-b" } else { "pod-a" };
        let gone = if round % 2 == 0 { "pod-a" } else { "pod-b" };
        let uid = format!("uid-{name}-{round}");
        follow.api.forget(&format!("{POD_PATH}{gone}"));
        follow.api.pod(name, &uid, "Running");
        follow.api.reply(SLICES_PATH, 200, slices(&[(name, &uid)]));
        let before = follow.info(&info.id).switches;
        // The first connection after the loss moves the session.
        let _ = follow.hello(info.local_port);
        let now = follow.info(&info.id);
        assert_eq!(now.switches, before + 1, "round {round}");
        assert!(now.history.len() <= 10);
    }
    let now = follow.info(&info.id);
    assert_eq!(now.switches, 12);
    assert_eq!(now.history.len(), 10);
    assert_eq!(now.history.last().unwrap().to_uid, now.pod_uid);
}

#[test]
fn a_blocked_context_never_searches_nor_moves() {
    use crate::protection::Mode;
    let follow = follow_world(3, 20, 5);
    let info = follow.open_service(true).unwrap();
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from a\n"));
    follow.remove("pod-a", &[("pod-b", "uid-b")]);
    let reads = follow.slice_reads();
    let tunnels = follow.api.tunnel_calls().len();
    for mode in [Mode::Protected, Mode::ReadOnly] {
        mark(&follow, Some(mode));
        assert_eq!(follow.hello(info.local_port), None, "{mode:?}");
        let now = crate::run_stub::wait_until(Duration::from_secs(10), || {
            Some(follow.info(&info.id)).filter(|now| now.failed >= 1)
        })
        .unwrap();
        assert_eq!(now.state, ForwardState::Listening, "{mode:?}");
        assert_eq!(now.pod, "pod-a", "{mode:?}");
        assert_eq!(now.switches, 0, "{mode:?}");
    }
    assert_eq!(
        follow.slice_reads(),
        reads,
        "the Service was read while blocked"
    );
    assert_eq!(follow.api.tunnel_calls().len(), tunnels);
    // Unlocked, the very next connection moves it.
    mark(&follow, None);
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from b\n"));
    assert_eq!(follow.info(&info.id).switches, 1);
}

#[test]
fn a_service_replaced_by_another_is_not_followed() {
    let follow = follow_world(2, 20, 5);
    let info = follow.open_service(true).unwrap();
    assert_eq!(follow.hello(info.local_port).as_deref(), Some("from a\n"));
    // The Service named web is another object now (other UID), and pod-a is gone.
    let mut replaced = service_json("ClusterIP", service_ports());
    replaced["metadata"]["uid"] = json!("svc-uid-other");
    follow.api.reply(SERVICE_PATH, 200, replaced);
    follow.remove("pod-a", &[("pod-b", "uid-b")]);
    assert_eq!(follow.hello(info.local_port), None);
    let now = follow.wait_state(&info.id, ForwardState::TargetLost);
    assert_eq!(now.switches, 0);
    assert!(
        follow
            .api
            .tunnel_calls()
            .iter()
            .all(|call| !call.contains("pod-b"))
    );
}

#[test]
fn a_probe_of_a_followed_service_moves_it_like_a_connection() {
    let follow = follow_world(3, 20, 5);
    let info = follow.open_service(true).unwrap();
    follow.remove("pod-a", &[("pod-b", "uid-b")]);
    let outcome =
        tauri::async_runtime::block_on(probe_forward(&follow.cache, &follow.hub, WINDOW, &info.id))
            .unwrap();
    assert!(outcome.ok, "{}", outcome.message);
    assert_eq!(outcome.forward.pod, "pod-b");
    assert_eq!(outcome.forward.switches, 1);
}

#[test]
fn a_followed_service_reconnects_as_a_followed_service() {
    let follow = follow_world(2, 10, 5);
    let info = follow.open_service(true).unwrap();
    follow.remove("pod-a", &[]);
    let _ = follow.hello(info.local_port);
    follow.wait_state(&info.id, ForwardState::TargetLost);
    // Back: pod-b serves it.
    follow
        .api
        .reply(SLICES_PATH, 200, slices(&[("pod-b", "uid-b")]));
    let plan = tauri::async_runtime::block_on(plan_reconnect(
        &follow.cache,
        &follow.hub,
        WINDOW,
        &info.id,
    ))
    .unwrap();
    assert_eq!(plan.pod_uid, "uid-b");
    let again = tauri::async_runtime::block_on(reconnect_forward(
        &follow.cache,
        &follow.hub,
        WINDOW,
        &port_forward::ReconnectRequest {
            id: info.id.clone(),
            pod_uid: "uid-b".into(),
            local_port: 0,
        },
    ))
    .unwrap();
    assert!(again.follow);
    assert_eq!(again.switches, 0, "nothing is inherited");
    assert!(again.history.is_empty());
    assert_eq!(follow.hello(again.local_port).as_deref(), Some("from b\n"));
}

// --- saved forwards --------------------------------------------------------------------------------

struct Saved {
    follow: Follow,
    store: PreferencesStore,
}

impl std::ops::Deref for Saved {
    type Target = Follow;
    fn deref(&self) -> &Follow {
        &self.follow
    }
}

fn context_of(world: &World) -> String {
    let (source, name) = world.cache.connections.identity(&world.connection).unwrap();
    serde_json::to_string(&[source, name]).unwrap()
}

fn saved_world() -> Saved {
    Saved {
        follow: follow_world(3, 20, 5),
        store: PreferencesStore::default(),
    }
}

impl Saved {
    fn new_saved(&self, kind: SavedKind, name: &str, remote: u16, local: u16) -> NewSaved {
        NewSaved {
            label: format!("saved {name}"),
            context: context_of(self),
            namespace: NS.into(),
            kind,
            name: name.into(),
            remote_port: remote,
            local_port: local,
            address: Loopback::V4,
            follow: kind == SavedKind::Service,
        }
    }

    fn save(&self, forward: NewSaved) -> String {
        let view = self
            .store
            .update(Change::SavedForwardAdd { forward })
            .unwrap();
        view.preferences.forwards.last().unwrap().id.clone()
    }

    fn plan(&self, id: &str) -> Result<port_forward::SavedPlan, String> {
        tauri::async_runtime::block_on(plan_saved(&self.cache, &self.hub, &self.store, id))
    }

    fn start(&self, id: &str, uid: &str, local: u16) -> Result<ForwardInfo, String> {
        tauri::async_runtime::block_on(start_saved(
            &self.cache,
            &self.hub,
            &self.store,
            WINDOW,
            &SavedStart {
                id: id.into(),
                pod_uid: uid.into(),
                local_port: local,
            },
        ))
    }
}

#[test]
fn a_saved_service_is_planned_confirmed_and_started_as_a_followed_session() {
    let saved = saved_world();
    let id = saved.save(saved.new_saved(SavedKind::Service, "web", 80, 0));
    // Saving and loading read nothing and start nothing.
    assert!(saved.api.calls().is_empty());
    assert!(saved.hub.list(WINDOW).is_empty());
    let plan = saved.plan(&id).unwrap();
    assert_eq!(
        (plan.kind, plan.pod.as_str(), plan.pod_uid.as_str()),
        ("service", "pod-a", "uid-a")
    );
    assert_eq!(plan.service_port, Some(80));
    assert_eq!(plan.remote_port, 8080);
    assert_eq!(plan.connection_id, saved.connection);
    assert!(plan.follow && plan.local_port_free);
    // Planning binds nothing and opens no tunnel.
    assert!(saved.hub.list(WINDOW).is_empty());
    assert!(saved.api.tunnel_calls().is_empty());

    let info = saved.start(&id, "uid-a", 0).unwrap();
    assert!(info.follow);
    assert_eq!(info.kind, "service");
    assert_eq!(info.address, "127.0.0.1");
    assert_eq!(info.reference.name, "web");
    assert_eq!(saved.hello(info.local_port).as_deref(), Some("from a\n"));
    // The saved one is untouched by being started (no UID, no state), and can be started again.
    assert_eq!(saved.store.saved_forward(&id).unwrap().local_port, 0);
    let second = saved.start(&id, "uid-a", 0).unwrap();
    assert_ne!(second.local_port, info.local_port);
}

#[test]
fn starting_needs_the_confirmed_uid_of_the_pod_that_would_receive_the_traffic() {
    let saved = saved_world();
    let id = saved.save(saved.new_saved(SavedKind::Service, "web", 80, 0));
    for uid in ["", "   "] {
        assert!(
            saved
                .start(&id, uid, 0)
                .unwrap_err()
                .contains("Confirme o UID")
        );
    }
    let error = saved.start(&id, "uid-b", 0).unwrap_err();
    assert!(error.contains("mudou desde que você revisou"), "{error}");
    assert!(saved.hub.list(WINDOW).is_empty());
    assert!(saved.api.tunnel_calls().is_empty());
    // The Pod changed between the plan and the click: refused, and the port it held is free.
    let port = free_port();
    let fixed = saved.save(saved.new_saved(SavedKind::Pod, "pod-a", 8080, port));
    let plan = saved.plan(&fixed).unwrap();
    assert_eq!(plan.kind, "pod");
    saved.api.pod("pod-a", "uid-a-new", "Running");
    let error = saved.start(&fixed, &plan.pod_uid, port).unwrap_err();
    assert!(error.contains("mudou desde que você revisou"), "{error}");
    assert!(port_is_free(port), "the refused start left its port bound");
    assert!(saved.hub.list(WINDOW).is_empty());
    // With the new UID confirmed it starts, pinned to that Pod.
    let info = saved.start(&fixed, "uid-a-new", port).unwrap();
    assert_eq!(
        (info.pod_uid.as_str(), info.local_port, info.follow),
        ("uid-a-new", port, false)
    );
}

#[test]
fn a_saved_forward_in_a_blocked_context_starts_nothing_and_asks_the_cluster_nothing() {
    use crate::protection::Mode;
    let saved = saved_world();
    let id = saved.save(saved.new_saved(SavedKind::Service, "web", 80, 0));
    let port = free_port();
    let fixed = saved.save(saved.new_saved(SavedKind::Pod, "pod-a", 8080, port));
    for (mode, word) in [
        (Mode::ReadOnly, "somente leitura"),
        (Mode::Protected, "protegido"),
    ] {
        mark(&saved, Some(mode));
        for (target, uid, local) in [(&id, "uid-a", 0), (&fixed, "uid-a", port)] {
            let error = saved.start(target, uid, local).unwrap_err();
            assert!(error.contains(word), "{mode:?}: {error}");
            assert!(error.contains("Nada foi enviado ao cluster"), "{error}");
        }
        // Before anything: no request to the API, no port held, no session.
        assert!(
            saved.api.calls().is_empty(),
            "{mode:?}: {:?}",
            saved.api.calls()
        );
        assert!(saved.hub.list(WINDOW).is_empty());
        assert!(port_is_free(port), "{mode:?}");
    }
    // Planning is a read: it works and says what would happen; starting is what is refused.
    assert!(saved.plan(&id).is_ok());
    // Unlocked for a while, it starts; read-only never does.
    mark(&saved, Some(Mode::Protected));
    crate::protection::unlock_connection(
        &saved.cache.connections,
        &saved.connection,
        5,
        std::time::Instant::now(),
    )
    .unwrap();
    assert!(saved.start(&id, "uid-a", 0).is_ok());
    mark(&saved, Some(Mode::ReadOnly));
    assert!(saved.start(&id, "uid-a", 0).is_err());
    // And a forward started while allowed carries nothing once the context is blocked again.
    let live = saved.hub.list(WINDOW).remove(0);
    let tunnels = saved.api.tunnel_calls().len();
    assert_eq!(saved.hello(live.local_port), None);
    assert_eq!(saved.api.tunnel_calls().len(), tunnels);
}

#[test]
fn a_saved_forward_only_finds_the_context_it_names_and_nothing_else() {
    let saved = saved_world();
    // Another context of another source: not loaded here.
    let mut elsewhere = saved.new_saved(SavedKind::Service, "web", 80, 0);
    elsewhere.context = serde_json::to_string(&["C:\\other\\config", "selected"]).unwrap();
    let id = saved.save(elsewhere);
    for result in [
        saved.plan(&id).map(|_| ()),
        saved.start(&id, "uid-a", 0).map(|_| ()),
    ] {
        assert!(result.unwrap_err().contains("não está carregado"));
    }
    // Same context name, another source file: also a different context.
    let (source, name) = saved.cache.connections.identity(&saved.connection).unwrap();
    let mut homonym = saved.new_saved(SavedKind::Service, "web", 81, 0);
    homonym.context = serde_json::to_string(&[format!("{source}.copy"), name]).unwrap();
    let homonym = saved.save(homonym);
    assert!(
        saved
            .start(&homonym, "uid-a", 0)
            .unwrap_err()
            .contains("não está carregado")
    );
    // None of that touched any cluster or any port.
    assert!(saved.api.calls().is_empty());
    assert!(saved.hub.list(WINDOW).is_empty());
    // An id that does not exist.
    assert!(saved.plan("sf-99").unwrap_err().contains("desconhecido"));
    assert!(
        saved
            .start("sf-99", "uid-a", 0)
            .unwrap_err()
            .contains("desconhecido")
    );
}

#[test]
fn a_saved_forward_respects_a_busy_port_and_the_limit_of_sessions() {
    let saved = saved_world();
    let port = free_port();
    let id = saved.save(saved.new_saved(SavedKind::Service, "web", 80, port));
    // Somebody else holds the port: the plan says so and the start is refused, with nothing left.
    let blocker = StdListener::bind(("127.0.0.1", port)).unwrap();
    assert!(!saved.plan(&id).unwrap().local_port_free);
    assert!(saved.start(&id, "uid-a", port).is_err());
    assert!(saved.hub.list(WINDOW).is_empty());
    drop(blocker);
    assert!(saved.plan(&id).unwrap().local_port_free);
    let info = saved.start(&id, "uid-a", port).unwrap();
    // The app's own session now holds it, and starting the same one again says whose it is.
    assert!(!saved.plan(&id).unwrap().local_port_free);
    let error = saved.start(&id, "uid-a", port).unwrap_err();
    assert!(
        error.contains("já é usada por outro port-forward do DimKube"),
        "{error}"
    );
    // Another local port for this start only: the saved one is not rewritten.
    let other = saved.start(&id, "uid-a", 0).unwrap();
    assert_ne!(other.local_port, info.local_port);
    assert_eq!(saved.store.saved_forward(&id).unwrap().local_port, port);

    // The limit of sessions applies as it does to a forward opened by hand.
    let limited = Saved {
        follow: Follow {
            world: World {
                hub: PortForwardHub::with_limit(1),
                ..follow_world(3, 20, 5).world
            },
        },
        store: PreferencesStore::default(),
    };
    let id = limited.save(limited.new_saved(SavedKind::Service, "web", 80, 0));
    limited.start(&id, "uid-a", 0).unwrap();
    let error = limited.start(&id, "uid-a", 0).unwrap_err();
    assert!(error.contains("Limite de 1 port-forwards"), "{error}");
}

#[test]
fn a_saved_pod_or_service_that_is_gone_or_cannot_be_forwarded_says_so() {
    let saved = saved_world();
    let gone = saved.save(saved.new_saved(SavedKind::Pod, "ghost", 8080, 0));
    assert!(!saved.plan(&gone).unwrap_err().is_empty());
    assert!(saved.start(&gone, "uid-x", 0).is_err());
    saved.api.reply(
        SLICES_PATH,
        200,
        slice_list(vec![(
            json!([{"name": "http", "port": 8080, "protocol": "TCP"}]),
            json!([]),
        )]),
    );
    let service = saved.save(saved.new_saved(SavedKind::Service, "web", 80, 0));
    assert!(
        saved
            .plan(&service)
            .unwrap_err()
            .contains("não tem endpoints prontos")
    );
    // A Service port the Service does not declare.
    let other = saved.save(saved.new_saved(SavedKind::Service, "web", 9999, 0));
    assert!(
        saved
            .plan(&other)
            .unwrap_err()
            .contains("não declara a porta 9999")
    );
    assert!(saved.hub.list(WINDOW).is_empty());
    assert!(saved.api.tunnel_calls().is_empty());
}

#[test]
fn nothing_in_the_hub_or_the_store_starts_a_saved_forward_by_itself() {
    // The store loaded from a file that holds saved forwards starts none: no session, no request.
    let saved = saved_world();
    saved.save(saved.new_saved(SavedKind::Service, "web", 80, 0));
    saved.save(saved.new_saved(SavedKind::Pod, "pod-a", 8080, 0));
    std::thread::sleep(Duration::from_millis(300));
    assert!(saved.hub.list(WINDOW).is_empty());
    assert!(saved.api.calls().is_empty());
    // And the only code that makes a session from a saved forward is the command that takes the
    // confirmed UID: no other function of the backend calls it.
    let code = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/port_forward.rs"))
        .unwrap();
    assert_eq!(
        code.matches("start_saved(").count(),
        2,
        "definition and command"
    );
    for file in std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/src")).unwrap() {
        let path = file.unwrap().path();
        if path.extension().is_some_and(|ext| ext == "rs")
            && !path.ends_with("port_forward.rs")
            && !path.ends_with("preferences.rs")
        {
            let text = std::fs::read_to_string(&path).unwrap();
            assert!(!text.contains("start_saved("), "{path:?}");
            assert!(
                !text.contains("saved_forward("),
                "{path:?} reads a saved forward"
            );
        }
    }
}
