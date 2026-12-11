//! Managing port-forward sessions over the same synthetic API and real loopback traffic:
//! closing frees the port, a session that lost its Pod is never revived by itself, reconnecting is
//! the user's deliberate act on a UID they confirmed, the previous local port is reused only when it
//! is free, and a new session inherits nothing from the old one.
use super::*;
use port_forward::{
    Issue, ProbeOutcome, ReconnectPlan, ReconnectRequest, plan_reconnect, probe_forward,
    reconnect_forward,
};

fn plan(world: &World, id: &str) -> Result<ReconnectPlan, String> {
    plan_in(world, WINDOW, id)
}

fn plan_in(world: &World, window: &str, id: &str) -> Result<ReconnectPlan, String> {
    tauri::async_runtime::block_on(plan_reconnect(&world.cache, &world.hub, window, id))
}

fn reconnect_in(
    world: &World,
    window: &str,
    id: &str,
    uid: &str,
    local: u16,
) -> Result<ForwardInfo, String> {
    tauri::async_runtime::block_on(reconnect_forward(
        &world.cache,
        &world.hub,
        window,
        &ReconnectRequest {
            id: id.into(),
            pod_uid: uid.into(),
            local_port: local,
        },
    ))
}

fn reconnect(world: &World, id: &str, uid: &str, local: u16) -> Result<ForwardInfo, String> {
    reconnect_in(world, WINDOW, id, uid, local)
}

fn probe(world: &World, id: &str) -> Result<ProbeOutcome, String> {
    tauri::async_runtime::block_on(probe_forward(&world.cache, &world.hub, WINDOW, id))
}

/// Opens a session on `web` (uid-1) served by `program`, then replaces the Pod (uid-2) and lets the
/// next connection find out: the session is `target-lost` and its port is free.
fn lost_session(world: &World, program: SocketAddr) -> ForwardInfo {
    world.api.serves("web", 8080, program);
    let info = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    world.api.pod("web", "uid-2", "Running");
    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert!(closed_by_peer(&mut client).await);
    });
    world.wait_state(&info.id, ForwardState::TargetLost);
    assert!(wait_free(info.local_port));
    info
}

fn ids_of(world: &World) -> Vec<String> {
    world
        .hub
        .list(WINDOW)
        .into_iter()
        .map(|info| info.id)
        .collect()
}

#[test]
fn a_recreated_pod_is_reached_only_after_the_user_confirms_its_new_uid() {
    let world = world();
    let (old_program, old_seen) = tauri::async_runtime::block_on(program("old\n", false));
    let info = lost_session(&world, old_program);
    let tunnels = world.api.tunnel_calls().len();

    // The new Pod runs another program. Nothing reconnects by itself, however long it takes.
    let (new_program, new_seen) = tauri::async_runtime::block_on(program("new\n", false));
    world.api.serves("web", 8080, new_program);
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(ids_of(&world), [info.id.as_str()]);
    assert_eq!(world.info(&info.id).state, ForwardState::TargetLost);
    assert!(std::net::TcpStream::connect(("127.0.0.1", info.local_port)).is_err());
    assert_eq!(world.api.tunnel_calls().len(), tunnels);

    // Reading what reconnecting would do binds nothing that stays and tunnels nothing.
    let read = plan(&world, &info.id).unwrap();
    assert_eq!(read.pod, "web");
    assert_eq!(read.pod_uid, "uid-2");
    assert_eq!(read.previous_pod_uid, "uid-1");
    assert!(!read.same_pod);
    assert_eq!(read.previous_local_port, info.local_port);
    assert!(read.previous_port_free);
    assert_eq!((read.kind, read.remote_port), ("pod", 8080));
    assert!(port_is_free(info.local_port));
    assert_eq!(world.api.tunnel_calls().len(), tunnels);

    // The UID the user saw before is not the one asked for: nothing happens.
    for wrong in ["uid-1", "uid-3", " "] {
        let refused = reconnect(&world, &info.id, wrong, info.local_port).unwrap_err();
        assert!(
            refused.contains("mudou") || refused.contains("Confirme"),
            "{wrong}: {refused}"
        );
        assert_eq!(world.info(&info.id).state, ForwardState::TargetLost);
        assert_eq!(ids_of(&world), [info.id.as_str()]);
        assert!(
            port_is_free(info.local_port),
            "{wrong}: nothing stays bound"
        );
    }
    assert_eq!(new_seen.load(Ordering::SeqCst), 0);

    // Confirmed: a brand new session on the previous port, nothing inherited.
    let fresh = reconnect(&world, &info.id, "uid-2", info.local_port).unwrap();
    assert_ne!(fresh.id, info.id);
    assert_eq!(fresh.local_port, info.local_port);
    assert_eq!(fresh.state, ForwardState::Listening);
    assert_eq!(
        (fresh.pod.as_str(), fresh.pod_uid.as_str()),
        ("web", "uid-2")
    );
    assert_eq!(fresh.reference.uid, "uid-2");
    assert_eq!(fresh.message, None);
    assert_eq!(fresh.issue, None);
    assert_eq!(
        (
            fresh.active,
            fresh.total,
            fresh.failed,
            fresh.bytes_in,
            fresh.bytes_out
        ),
        (0, 0, 0, 0, 0)
    );
    assert_eq!(
        ids_of(&world),
        [fresh.id.as_str()],
        "the old one left the list"
    );
    let gone = tauri::async_runtime::block_on(world.hub.close(WINDOW, &info.id)).unwrap_err();
    assert!(gone.contains("desconhecido"));

    tauri::async_runtime::block_on(async {
        let mut client = local(fresh.local_port).await;
        assert_eq!(read_exactly(&mut client, 4).await, b"new\n");
    });
    assert_eq!(
        old_seen.load(Ordering::SeqCst),
        0,
        "the old program never saw a byte"
    );
    assert_eq!(new_seen.load(Ordering::SeqCst), 1);

    // Closing the new one frees the port again, and the next session starts from zero too.
    tauri::async_runtime::block_on(world.hub.close(WINDOW, &fresh.id)).unwrap();
    assert!(port_is_free(fresh.local_port));
    let third = world
        .open(&world.pod_ref("web", "uid-2"), 8080, fresh.local_port)
        .unwrap();
    assert!(third.id != fresh.id && third.id != info.id);
    assert_eq!((third.total, third.failed, third.bytes_in), (0, 0, 0));
}

#[test]
fn a_pod_that_changes_between_review_and_confirmation_is_not_reconnected() {
    let world = world();
    let (program, seen) = tauri::async_runtime::block_on(program("x\n", false));
    let info = lost_session(&world, program);
    assert_eq!(plan(&world, &info.id).unwrap().pod_uid, "uid-2");

    // The Pod is replaced again after the user looked.
    world.api.pod("web", "uid-3", "Running");
    let tunnels = world.api.tunnel_calls().len();
    let refused = reconnect(&world, &info.id, "uid-2", info.local_port).unwrap_err();
    assert!(
        refused.contains("uid-2") && refused.contains("uid-3"),
        "{refused}"
    );
    assert_eq!(world.info(&info.id).state, ForwardState::TargetLost);
    assert_eq!(ids_of(&world), [info.id.as_str()]);
    assert!(port_is_free(info.local_port), "the port was not kept");
    assert_eq!(world.api.tunnel_calls().len(), tunnels);
    assert_eq!(seen.load(Ordering::SeqCst), 0);

    // A new review shows the Pod as it is now, and that one can be confirmed.
    assert_eq!(plan(&world, &info.id).unwrap().pod_uid, "uid-3");
    let fresh = reconnect(&world, &info.id, "uid-3", info.local_port).unwrap();
    assert_eq!(fresh.pod_uid, "uid-3");
}

#[test]
fn the_previous_port_is_reused_only_when_it_is_free() {
    let world = world();
    let (program, _) = tauri::async_runtime::block_on(program("x\n", false));
    let info = lost_session(&world, program);

    // Another program took the port in the meantime.
    let squatter = StdListener::bind(("127.0.0.1", info.local_port)).unwrap();
    let read = plan(&world, &info.id).unwrap();
    assert!(!read.previous_port_free);
    let busy = reconnect(&world, &info.id, "uid-2", info.local_port).unwrap_err();
    assert!(
        busy.contains(&info.local_port.to_string()) && busy.contains("porta"),
        "{busy}"
    );
    assert_eq!(world.info(&info.id).state, ForwardState::TargetLost);
    assert_eq!(ids_of(&world), [info.id.as_str()]);
    assert!(
        std::net::TcpStream::connect(("127.0.0.1", info.local_port)).is_ok(),
        "whoever holds the port is undisturbed"
    );

    // The user chooses another port (here, any free one) and it works; the squatter is still there.
    let other = free_port();
    let fresh = reconnect(&world, &info.id, "uid-2", other).unwrap();
    assert_eq!(fresh.local_port, other);
    assert_ne!(fresh.local_port, info.local_port);
    drop(squatter);

    // Another live session of the app holds the port: the message names who.
    let lost_again = {
        world.api.pod("web", "uid-1", "Running");
        let held = world
            .open(&world.pod_ref("web", "uid-1"), 8080, info.local_port)
            .unwrap();
        world.api.pod("web", "uid-4", "Running");
        let loser = world.open(&world.pod_ref("web", "uid-4"), 8080, 0).unwrap();
        world.api.pod("web", "uid-5", "Running");
        tauri::async_runtime::block_on(async {
            let mut client = local(loser.local_port).await;
            assert!(closed_by_peer(&mut client).await);
        });
        world.wait_state(&loser.id, ForwardState::TargetLost);
        (held, loser)
    };
    let (held, loser) = lost_again;
    assert_eq!(held.local_port, info.local_port);
    let taken = reconnect(&world, &loser.id, "uid-5", held.local_port).unwrap_err();
    assert!(
        taken.contains("já é usada por outro port-forward"),
        "{taken}"
    );
    assert_eq!(world.info(&loser.id).state, ForwardState::TargetLost);
    assert!(plan(&world, &loser.id).unwrap().previous_port_free);
}

#[test]
fn only_an_ended_session_of_this_window_can_be_reconnected() {
    let world = world();
    let (program, _) = tauri::async_runtime::block_on(program("alive\n", false));
    world.api.serves("web", 8080, program);
    let live = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();

    // A session that is serving is not reconnected: it is closed first, if that is what is wanted.
    for result in [
        plan(&world, &live.id).map(|_| ()),
        reconnect(&world, &live.id, "uid-1", 0).map(|_| ()),
    ] {
        let refused = result.unwrap_err();
        assert!(refused.contains("ainda está ativo"), "{refused}");
    }
    assert_eq!(world.info(&live.id).state, ForwardState::Listening);
    tauri::async_runtime::block_on(async {
        let mut client = local(live.local_port).await;
        assert_eq!(read_exactly(&mut client, 6).await, b"alive\n");
    });

    // Unknown ids and other windows' sessions look the same: unknown.
    world.api.pod("web", "uid-2", "Running");
    tauri::async_runtime::block_on(async {
        let mut client = local(live.local_port).await;
        assert!(closed_by_peer(&mut client).await);
    });
    world.wait_state(&live.id, ForwardState::TargetLost);
    for (window, id) in [
        (WINDOW, "pf-999"),
        ("other", live.id.as_str()),
        ("", live.id.as_str()),
    ] {
        let unknown = plan_in(&world, window, id).unwrap_err();
        assert!(unknown.contains("desconhecido"), "{window}/{id}: {unknown}");
        let unknown = reconnect_in(&world, window, id, "uid-2", 0).unwrap_err();
        assert!(unknown.contains("desconhecido"), "{window}/{id}: {unknown}");
    }
    assert_eq!(ids_of(&world), [live.id.as_str()]);

    // The request shape is strict.
    for bad in [
        json!({"id": "pf-1", "podUid": "u", "localPort": 0, "address": "0.0.0.0"}),
        json!({"id": "pf-1", "localPort": 0}),
        json!({"id": "pf-1", "podUid": "u", "localPort": 70000}),
        json!({"id": "pf-1", "podUid": "u", "localPort": -1}),
        json!({"id": "pf-1", "podUid": 7, "localPort": 0}),
    ] {
        assert!(
            serde_json::from_value::<ReconnectRequest>(bad.clone()).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn a_target_that_cannot_receive_a_tunnel_is_not_reconnected() {
    let world = world();
    let (program, _) = tauri::async_runtime::block_on(program("x\n", false));
    let info = lost_session(&world, program);

    // The Pod is gone for good.
    world.api.forget(&format!("{POD_PATH}web"));
    let gone = plan(&world, &info.id).unwrap_err();
    assert!(!gone.is_empty());
    assert!(reconnect(&world, &info.id, "uid-2", info.local_port).is_err());
    assert!(port_is_free(info.local_port));
    assert_eq!(ids_of(&world), [info.id.as_str()]);

    // It is back but not running yet.
    world.api.pod("web", "uid-6", "Pending");
    let pending = plan(&world, &info.id).unwrap_err();
    assert!(pending.contains("fase Pending"), "{pending}");
    let pending = reconnect(&world, &info.id, "uid-6", info.local_port).unwrap_err();
    assert!(pending.contains("fase Pending"), "{pending}");
    assert!(port_is_free(info.local_port));
    assert_eq!(world.info(&info.id).state, ForwardState::TargetLost);

    // Running: now it can be reviewed and confirmed.
    world.api.pod("web", "uid-6", "Running");
    assert_eq!(plan(&world, &info.id).unwrap().pod_uid, "uid-6");
    reconnect(&world, &info.id, "uid-6", 0).unwrap();
}

#[test]
fn a_session_stopped_with_its_pod_intact_is_reconnected_to_the_same_pod() {
    let world = world();
    let (program, _) = tauri::async_runtime::block_on(program("same\n", false));
    world.api.serves("web", 8080, program);
    let info = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    world
        .cache
        .renew(std::slice::from_ref(&world.connection))
        .unwrap();
    crate::end_changed_terminals(&world.cache, &pty::PtyHub::default(), &world.hub);
    let ended = world.wait_state(&info.id, ForwardState::Stopped);
    assert!(wait_free(ended.local_port));

    let read = plan(&world, &info.id).unwrap();
    assert!(read.same_pod, "{read:?}");
    assert_eq!(read.pod_uid, "uid-1");
    let fresh = reconnect(&world, &info.id, "uid-1", info.local_port).unwrap();
    assert_eq!(fresh.local_port, info.local_port);
    assert_eq!(fresh.state, ForwardState::Listening);
    tauri::async_runtime::block_on(async {
        let mut client = local(fresh.local_port).await;
        assert_eq!(read_exactly(&mut client, 5).await, b"same\n");
    });
    assert_eq!(ids_of(&world), [fresh.id.as_str()]);
}

#[test]
fn a_service_is_resolved_again_and_the_new_pod_is_what_the_user_confirms() {
    let world = world();
    let (from_a, a_seen) = tauri::async_runtime::block_on(program("from a\n", false));
    let (from_b, b_seen) = tauri::async_runtime::block_on(program("from b\n", false));
    world.api.serves("pod-a", 8080, from_a);
    world.api.serves("pod-b", 8080, from_b);
    world.api.pod("pod-a", "uid-a", "Running");
    world.api.pod("pod-b", "uid-b", "Running");
    world.api.reply(
        SERVICE_PATH,
        200,
        service_json(
            "ClusterIP",
            json!([{"name": "http", "port": 80, "targetPort": 8080, "protocol": "TCP"}]),
        ),
    );
    let ports = json!([{"name": "http", "port": 8080, "protocol": "TCP"}]);
    world.api.reply(
        SLICES_PATH,
        200,
        slice_list(vec![(
            ports.clone(),
            json!([
                endpoint("pod-a", "uid-a", Some(true)),
                endpoint("pod-b", "uid-b", Some(true))
            ]),
        )]),
    );
    let info = world.open(&world.service_ref(), 80, 0).unwrap();
    assert_eq!(
        (info.pod.as_str(), info.pod_uid.as_str()),
        ("pod-a", "uid-a")
    );

    // Pod A goes away; the Service now has only B.
    world.api.forget(&format!("{POD_PATH}pod-a"));
    world.api.reply(
        SLICES_PATH,
        200,
        slice_list(vec![(
            ports,
            json!([endpoint("pod-b", "uid-b", Some(true))]),
        )]),
    );
    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert!(closed_by_peer(&mut client).await);
    });
    world.wait_state(&info.id, ForwardState::TargetLost);
    assert!(wait_free(info.local_port));
    let tunnels = world.api.tunnel_calls().len();

    // It is B that would receive the traffic, said so, with its UID. A is no longer an option.
    let read = plan(&world, &info.id).unwrap();
    assert_eq!(read.kind, "service");
    assert_eq!(
        (read.pod.as_str(), read.pod_uid.as_str()),
        ("pod-b", "uid-b")
    );
    assert_eq!(
        (read.previous_pod.as_str(), read.previous_pod_uid.as_str()),
        ("pod-a", "uid-a")
    );
    assert!(!read.same_pod);
    assert_eq!((read.service_port, read.remote_port), (Some(80), 8080));
    let stale = reconnect(&world, &info.id, "uid-a", info.local_port).unwrap_err();
    assert!(
        stale.contains("uid-a") && stale.contains("uid-b"),
        "{stale}"
    );
    assert_eq!(world.api.tunnel_calls().len(), tunnels);

    let fresh = reconnect(&world, &info.id, "uid-b", info.local_port).unwrap();
    assert_eq!(
        (fresh.pod.as_str(), fresh.service_port),
        ("pod-b", Some(80))
    );
    tauri::async_runtime::block_on(async {
        let mut client = local(fresh.local_port).await;
        assert_eq!(read_exactly(&mut client, 7).await, b"from b\n");
    });
    assert_eq!(a_seen.load(Ordering::SeqCst), 0);
    assert_eq!(b_seen.load(Ordering::SeqCst), 1);

    tauri::async_runtime::block_on(world.hub.close(WINDOW, &fresh.id)).unwrap();
    assert!(wait_free(fresh.local_port));
}

#[test]
fn reconnecting_replaces_the_old_session_even_at_the_limit_and_only_once() {
    let mut world = world();
    world.hub = PortForwardHub::with_limit(1);
    let (program, _) = tauri::async_runtime::block_on(program("x\n", false));
    let info = lost_session(&world, program);
    // The only slot is taken by the ended session, and a new session is refused...
    let full = world
        .open(&world.pod_ref("web", "uid-2"), 8080, 0)
        .unwrap_err();
    assert!(full.contains("Limite de 1"), "{full}");
    // ...but reconnecting it takes its place.

    // Two reconnections at once: one wins, the other is refused, one session remains.
    let (first, second) = tauri::async_runtime::block_on(async {
        let ask = || ReconnectRequest {
            id: info.id.clone(),
            pod_uid: "uid-2".into(),
            local_port: 0,
        };
        let (one, two) = (ask(), ask());
        tokio::join!(
            reconnect_forward(&world.cache, &world.hub, WINDOW, &one),
            reconnect_forward(&world.cache, &world.hub, WINDOW, &two)
        )
    });
    let outcomes = [first.is_ok(), second.is_ok()];
    assert_eq!(outcomes.iter().filter(|ok| **ok).count(), 1, "{outcomes:?}");
    let refused = first.as_ref().err().or(second.as_ref().err()).unwrap();
    assert!(
        refused.contains("mudou enquanto") || refused.contains("desconhecido"),
        "{refused}"
    );
    let winner = first.or(second).unwrap();
    assert_eq!(ids_of(&world), [winner.id.as_str()]);
    // The loser left no port behind: only the winner's is held.
    assert!(!port_is_free(winner.local_port));
}

#[test]
fn closing_a_session_releases_its_port_while_traffic_is_in_flight_and_nothing_is_inherited() {
    let world = world();
    let (program, _) = tauri::async_runtime::block_on(program("hi\n", false));
    world.api.serves("web", 8080, program);
    let first = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    tauri::async_runtime::block_on(async {
        let mut a = local(first.local_port).await;
        let mut b = local(first.local_port).await;
        assert_eq!(read_exactly(&mut a, 3).await, b"hi\n");
        assert_eq!(read_exactly(&mut b, 3).await, b"hi\n");
        a.write_all(b"ping").await.unwrap();
        assert_eq!(read_exactly(&mut a, 4).await, b"ping");
        world.hub.close(WINDOW, &first.id).await.unwrap();
        assert!(closed_by_peer(&mut a).await);
        assert!(closed_by_peer(&mut b).await);
    });
    assert!(
        port_is_free(first.local_port),
        "free the moment close returned"
    );
    let used = world.info_or_none(&first.id);
    assert!(used.is_none());

    let second = world
        .open(&world.pod_ref("web", "uid-1"), 8080, first.local_port)
        .unwrap();
    assert_eq!(second.local_port, first.local_port);
    assert_ne!(second.id, first.id);
    assert_eq!((second.total, second.bytes_in, second.bytes_out), (0, 0, 0));
    tauri::async_runtime::block_on(async {
        let mut c = local(second.local_port).await;
        assert_eq!(read_exactly(&mut c, 3).await, b"hi\n");
    });
    let after = world.info(&second.id);
    assert_eq!(after.total, 1, "only its own connection is counted");
    assert!(world.info_or_none(&first.id).is_none());
}

impl World {
    fn info_or_none(&self, id: &str) -> Option<ForwardInfo> {
        self.hub.list(WINDOW).into_iter().find(|info| info.id == id)
    }
}

#[test]
fn problems_of_a_live_session_are_typed_and_a_probe_retries_without_faking_success() {
    let world = world();
    let (program, seen) = tauri::async_runtime::block_on(program("hello\n", false));
    world.api.serves("web", 8080, program);
    let info = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    assert_eq!(info.issue, None);
    assert_eq!(info.pod_uid, "uid-1");

    // RBAC: a connection fails with `denied`; a probe confirms it and counts no connection.
    *world.api.state.tunnel_status.lock().unwrap() = Some(403);
    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert!(closed_by_peer(&mut client).await);
    });
    let denied = crate::run_stub::wait_until(Duration::from_secs(10), || {
        Some(world.info(&info.id)).filter(|now| now.failed == 1)
    })
    .unwrap();
    assert_eq!(denied.issue, Some(Issue::Denied));
    assert!(denied.message.unwrap().contains("pods/portforward"));
    let retried = probe(&world, &info.id).unwrap();
    assert!(!retried.ok);
    assert!(retried.message.contains("pods/portforward"));
    assert_eq!(retried.forward.issue, Some(Issue::Denied));
    assert_eq!(
        retried.forward.failed, 1,
        "a probe is not a connection of the user"
    );
    assert_eq!(retried.forward.state, ForwardState::Listening);

    // The other ways the tunnel can be refused have their own kind and words.
    for (code, issue, words) in [
        (401, Issue::Unauthorized, "401"),
        (400, Issue::Websocket, "WebSocket"),
        (200, Issue::Websocket, "WebSocket"),
        (500, Issue::Websocket, "HTTP 500"),
    ] {
        *world.api.state.tunnel_status.lock().unwrap() = Some(code);
        let result = probe(&world, &info.id).unwrap();
        assert!(!result.ok, "{code}");
        assert_eq!(
            result.forward.issue,
            Some(issue),
            "{code}: {}",
            result.message
        );
        assert!(result.message.contains(words), "{code}: {}", result.message);
        assert_eq!(result.forward.state, ForwardState::Listening, "{code}");
    }
    assert_eq!(
        seen.load(Ordering::SeqCst),
        0,
        "no program was reached meanwhile"
    );

    // The program in the Pod refuses: `refused`, said by the cluster, and still not a success.
    *world.api.state.tunnel_status.lock().unwrap() = None;
    *world.api.state.remote_error.lock().unwrap() =
        Some("error forwarding port 8080 to pod: connection refused".into());
    let refused = probe(&world, &info.id).unwrap();
    assert!(!refused.ok);
    assert_eq!(refused.forward.issue, Some(Issue::Refused));
    assert!(refused.message.contains("connection refused"));
    assert_eq!(refused.forward.failed, 1);

    // The access is fixed: the probe opens the tunnel, is not refused, and clears the old problem.
    *world.api.state.remote_error.lock().unwrap() = None;
    let tunnels = world.api.tunnel_calls().len();
    let good = probe(&world, &info.id).unwrap();
    assert!(good.ok, "{}", good.message);
    assert_eq!(good.forward.issue, None);
    assert_eq!(good.forward.message, None);
    assert_eq!(good.forward.state, ForwardState::Listening);
    assert_eq!(world.api.tunnel_calls().len(), tunnels + 1);
    assert_eq!(
        seen.load(Ordering::SeqCst),
        1,
        "the probe dialed the program exactly once"
    );
    assert_eq!((good.forward.total, good.forward.failed), (1, 1));
    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert_eq!(read_exactly(&mut client, 6).await, b"hello\n");
    });

    // The wire shape the screen reads.
    let wire = serde_json::to_value(world.info(&info.id)).unwrap();
    assert_eq!(wire["podUid"], "uid-1");
    assert!(wire["issue"].is_null());
    assert_eq!(
        serde_json::to_value(Issue::Websocket).unwrap(),
        json!("websocket")
    );
}

#[test]
fn a_connection_that_fails_names_its_kind_of_problem() {
    let world = world();
    let info = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    // Nothing listens in the Pod: the kubelet refuses on the error channel.
    tauri::async_runtime::block_on(async {
        let mut client = local(info.local_port).await;
        assert!(closed_by_peer(&mut client).await);
    });
    let refused = crate::run_stub::wait_until(Duration::from_secs(10), || {
        Some(world.info(&info.id)).filter(|now| now.failed == 1)
    })
    .unwrap();
    assert_eq!(refused.issue, Some(Issue::Refused));
    // A probe of a Pod that nothing serves says the same, and does not call it success.
    let again = probe(&world, &info.id).unwrap();
    assert!(!again.ok);
    assert_eq!(again.forward.issue, Some(Issue::Refused));
    assert_eq!(again.forward.failed, 1);
}

#[test]
fn a_probe_that_finds_the_pod_replaced_ends_the_session_without_tunnelling() {
    let world = world();
    let (program, seen) = tauri::async_runtime::block_on(program("x\n", false));
    world.api.serves("web", 8080, program);
    let info = world.open(&world.pod_ref("web", "uid-1"), 8080, 0).unwrap();
    world.api.pod("web", "uid-2", "Running");
    let tunnels = world.api.tunnel_calls().len();

    let result = probe(&world, &info.id).unwrap();
    assert!(!result.ok);
    assert!(result.message.contains("recriado"), "{}", result.message);
    assert_eq!(result.forward.state, ForwardState::TargetLost);
    assert_eq!(result.forward.issue, None);
    assert_eq!(
        world.api.tunnel_calls().len(),
        tunnels,
        "no tunnel to the new Pod"
    );
    assert_eq!(seen.load(Ordering::SeqCst), 0);
    assert!(wait_free(info.local_port));

    // An ended session is not probed, it is reconnected; strangers cannot probe it at all.
    let ended = probe(&world, &info.id).unwrap_err();
    assert!(ended.contains("reconecte"), "{ended}");
    let stranger =
        tauri::async_runtime::block_on(probe_forward(&world.cache, &world.hub, "other", &info.id))
            .unwrap_err();
    assert!(stranger.contains("desconhecido"), "{stranger}");
}

#[test]
fn a_reconnect_is_a_new_tunnel_and_is_refused_while_the_context_is_marked() {
    // Reconnecting opens a new session, so it asks the guard like a new forward does. The
    // lost session stays as it was, nothing is bound and nothing is tunnelled.
    use crate::protection::Mode;
    let world = world();
    let (program, _seen) = tauri::async_runtime::block_on(program("old\n", false));
    let info = lost_session(&world, program);
    let tunnels = world.api.tunnel_calls().len();
    for (mode, word) in [
        (Mode::ReadOnly, "somente leitura"),
        (Mode::Protected, "protegido"),
    ] {
        super::mark(&world, Some(mode));
        let refused = reconnect(&world, &info.id, "uid-2", info.local_port).unwrap_err();
        assert!(refused.contains(word), "{mode:?}: {refused}");
        assert_eq!(world.info(&info.id).state, ForwardState::TargetLost);
        assert_eq!(ids_of(&world), [info.id.as_str()]);
        assert!(port_is_free(info.local_port), "{mode:?}");
        assert_eq!(world.api.tunnel_calls().len(), tunnels, "{mode:?}");
    }
    // Unlocked, the same request goes through.
    super::mark(&world, Some(Mode::Protected));
    crate::protection::unlock_connection(
        &world.cache.connections,
        &world.connection,
        5,
        std::time::Instant::now(),
    )
    .unwrap();
    let fresh = reconnect(&world, &info.id, "uid-2", info.local_port).unwrap();
    assert_eq!(fresh.state, ForwardState::Listening);
}
