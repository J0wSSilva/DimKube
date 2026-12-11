use super::*;
use serde_json::json;

fn row(uid: &str, name: &str, status: &str) -> ResourceRow {
    ResourceRow {
        reference: None,
        uid: Some(uid.into()),
        name: Some(name.into()),
        namespace: Some("team-a".into()),
        status: Some(status.into()),
        detail: None,
        ready: None,
        restarts: None,
        age_seconds: Some(1),
        labels: Default::default(),
        managed_by: Default::default(),
    }
}

fn feed(policy: Policy) -> Arc<Feed> {
    Feed::new(policy)
}

fn quick() -> Policy {
    Policy {
        flush_interval: Duration::from_millis(5),
        backoff_base: Duration::from_millis(5),
        backoff_max: Duration::from_millis(20),
        stale_after: Duration::from_millis(60),
        settle: Duration::from_millis(25),
        lease: Duration::from_secs(5),
        jitter: false,
        ..Policy::default()
    }
}

fn poll(feed: &Feed, after: u64) -> Poll {
    tauri::async_runtime::block_on(feed.poll(after, Duration::from_millis(0)))
}

fn names(data: &Option<Data>) -> Vec<String> {
    match data {
        Some(Data::Snapshot { rows }) => rows.iter().map(|r| r.name.clone().unwrap()).collect(),
        Some(Data::Delta { upserts, .. }) => {
            upserts.iter().map(|r| r.name.clone().unwrap()).collect()
        }
        None => vec![],
    }
}

#[test]
fn a_new_feed_has_no_data_until_the_first_list_and_then_snapshots_in_server_order() {
    let feed = feed(quick());
    let first = poll(&feed, 0);
    assert_eq!(
        (first.seq, first.phase, first.data),
        (0, Phase::Listing, None)
    );
    assert!(!first.closed);
    feed.replace(vec![row("u2", "b", "Running"), row("u1", "a", "Running")]);
    let snapshot = poll(&feed, 0);
    assert_eq!(snapshot.seq, 1);
    // Server order is (namespace, name), whatever order the rows arrived in.
    assert_eq!(names(&snapshot.data), ["a", "b"]);
    assert!(matches!(snapshot.data, Some(Data::Snapshot { .. })));
    // A consumer that is up to date gets no data.
    let caught_up = poll(&feed, snapshot.seq);
    assert_eq!((caught_up.seq, caught_up.data), (1, None));
}

#[test]
fn rows_without_a_uid_cannot_be_keyed_and_are_never_published() {
    let feed = feed(quick());
    let mut anonymous = row("", "ghost", "Running");
    anonymous.uid = None;
    feed.replace(vec![
        anonymous,
        row("", "empty", "Running"),
        row("u1", "a", "Running"),
    ]);
    assert_eq!(names(&poll(&feed, 0).data), ["a"]);
    feed.apply(vec![row("", "ghost", "Pending")], vec![]);
    assert_eq!(names(&poll(&feed, 0).data), ["a"]);
}

#[test]
fn deltas_are_compacted_per_object_so_a_slow_consumer_reads_one_change() {
    let feed = feed(quick());
    feed.replace(vec![row("u1", "a", "Running"), row("u2", "b", "Running")]);
    let seen = poll(&feed, 0).seq;
    feed.apply(vec![row("u1", "a", "Pending")], vec![]);
    feed.apply(vec![row("u1", "a", "Failed")], vec![]);
    feed.apply(vec![row("u3", "c", "Running")], vec![]);
    feed.apply(vec![], vec!["u2".into()]);
    feed.apply(vec![row("u4", "d", "Running")], vec![]);
    feed.apply(vec![], vec!["u4".into()]);
    let delta = poll(&feed, seen);
    let Some(Data::Delta { upserts, removed }) = delta.data else {
        panic!("expected a delta")
    };
    let latest: Vec<_> = upserts
        .iter()
        .map(|r| (r.name.clone().unwrap(), r.status.clone().unwrap()))
        .collect();
    // a keeps its latest state, c is new; b and the short-lived d are removed.
    assert_eq!(
        latest,
        [
            ("a".into(), "Failed".into()),
            ("c".into(), "Running".into())
        ]
    );
    assert_eq!(removed, ["u2", "u4"]);
    assert_eq!(delta.seq, 7);
    // An object removed and added again is an upsert, not a removal.
    feed.apply(vec![], vec!["u1".into()]);
    feed.apply(vec![row("u1", "a", "Running")], vec![]);
    let Some(Data::Delta { upserts, removed }) = poll(&feed, delta.seq).data else {
        panic!("expected a delta")
    };
    assert_eq!((upserts.len(), removed.len()), (1, 0));
}

#[test]
fn a_consumer_that_fell_behind_the_buffer_or_a_relist_gets_a_snapshot_never_a_gap() {
    let feed = feed(Policy {
        outbox_cap: 3,
        ..quick()
    });
    feed.replace(vec![row("u1", "a", "Running")]);
    let seen = poll(&feed, 0).seq;
    for n in 0..5 {
        feed.apply(
            vec![row(&format!("n{n}"), &format!("n{n}"), "Running")],
            vec![],
        );
    }
    // Five deltas, three kept: the consumer at `seen` can no longer be served by deltas.
    let behind = poll(&feed, seen);
    assert!(matches!(behind.data, Some(Data::Snapshot { .. })));
    assert_eq!(names(&behind.data).len(), 6);
    // A consumer inside the kept window still reads a delta.
    let recent = poll(&feed, behind.seq - 2);
    assert!(matches!(recent.data, Some(Data::Delta { .. })));
    // A relist replaces everything and invalidates every older position.
    feed.replace(vec![row("u9", "z", "Running")]);
    let relisted = poll(&feed, behind.seq);
    assert_eq!(names(&relisted.data), ["z"]);
    assert!(matches!(relisted.data, Some(Data::Snapshot { .. })));
    // The very first poll after a relist is also a snapshot, of the current state only.
    assert_eq!(names(&poll(&feed, 0).data), ["z"]);
}

#[test]
fn phase_changes_bump_the_sequence_without_data_and_terminal_phases_close_the_feed() {
    let feed = feed(quick());
    feed.replace(vec![row("u1", "a", "Running")]);
    let seen = poll(&feed, 0).seq;
    feed.set_phase(Phase::Live, 0, None);
    let live = poll(&feed, seen);
    assert_eq!(
        (live.phase, live.data.is_none(), live.seq),
        (Phase::Live, true, seen + 1)
    );
    // Setting the same phase again changes nothing.
    feed.set_phase(Phase::Live, 0, None);
    assert_eq!(poll(&feed, live.seq).seq, live.seq);
    feed.set_phase(Phase::Reconnecting, 2, Some("Falha"));
    let degraded = poll(&feed, live.seq);
    assert_eq!(
        (
            degraded.phase,
            degraded.attempt,
            degraded.message.as_deref()
        ),
        (Phase::Reconnecting, 2, Some("Falha"))
    );
    assert!(degraded.phase_since >= live.phase_since);
    feed.finish(Phase::Denied, "Sem permissão");
    let ended = poll(&feed, degraded.seq);
    assert!(ended.closed);
    assert_eq!(
        (ended.phase, ended.message.as_deref()),
        (Phase::Denied, Some("Sem permissão"))
    );
    // Nothing changes a closed feed.
    feed.set_phase(Phase::Live, 0, None);
    feed.finish(Phase::Stopped, "outra");
    feed.apply(vec![row("u2", "b", "Running")], vec![]);
    let still = poll(&feed, ended.seq);
    assert_eq!((still.phase, still.closed), (Phase::Denied, true));
    assert!(Phase::Denied.terminal() && Phase::Partial.terminal() && Phase::Stopped.terminal());
    assert!(!Phase::Live.terminal() && !Phase::Stale.terminal() && !Phase::Reconnecting.terminal());
}

#[test]
fn polling_waits_for_a_change_and_wakes_every_waiting_consumer() {
    let feed = feed(quick());
    feed.replace(vec![row("u1", "a", "Running")]);
    tauri::async_runtime::block_on(async {
        let seen = feed.poll(0, Duration::ZERO).await.seq;
        let slow = {
            let feed = feed.clone();
            tauri::async_runtime::spawn(
                async move { feed.poll(seen, Duration::from_secs(5)).await },
            )
        };
        let other = {
            let feed = feed.clone();
            tauri::async_runtime::spawn(
                async move { feed.poll(seen, Duration::from_secs(5)).await },
            )
        };
        tokio::time::sleep(Duration::from_millis(30)).await;
        feed.apply(vec![row("u1", "a", "Failed")], vec![]);
        for waiting in [slow, other] {
            let answer = tokio::time::timeout(Duration::from_secs(2), waiting)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(answer.seq, seen + 1);
            assert!(matches!(answer.data, Some(Data::Delta { .. })));
        }
        // With nothing to say, a poll returns at its deadline with the same sequence.
        let started = std::time::Instant::now();
        let idle = feed.poll(seen + 1, Duration::from_millis(40)).await;
        assert_eq!((idle.seq, idle.data), (seen + 1, None));
        assert!(started.elapsed() >= Duration::from_millis(35));
    });
}

#[test]
fn a_feed_nobody_polls_is_stopped_by_its_lease_and_every_poll_renews_it() {
    let feed = feed(Policy {
        lease: Duration::from_millis(400),
        ..quick()
    });
    assert!(!feed.stopped());
    // Without the poll the lease would be over by the second check (250 + 250 > 400); with it only
    // 250 of 400 have passed, so a slow machine has 150 ms of room before this reads as a failure.
    std::thread::sleep(Duration::from_millis(250));
    poll(&feed, 0);
    std::thread::sleep(Duration::from_millis(250));
    assert!(!feed.stopped(), "a poll must renew the lease");
    // Left alone the lease ends the feed: wait for it rather than guess how late the machine is.
    assert!(
        crate::run_stub::wait_until(Duration::from_secs(10), || feed.stopped().then_some(()))
            .is_some()
    );
}

#[test]
fn freshness_follows_the_last_moment_the_data_was_known_current() {
    let feed = feed(quick());
    assert!(!feed.fresh());
    feed.mark_sync();
    assert!(feed.fresh());
    std::thread::sleep(Duration::from_millis(80));
    assert!(!feed.fresh());
}

#[test]
fn backoff_doubles_up_to_the_cap_and_jitter_stays_within_twenty_percent() {
    let exact = Policy {
        backoff_base: Duration::from_secs(1),
        backoff_max: Duration::from_secs(30),
        jitter: false,
        ..Policy::default()
    };
    let delays: Vec<_> = (0..=8).map(|n| backoff(&exact, n).as_secs()).collect();
    assert_eq!(delays, [1, 1, 2, 4, 8, 16, 30, 30, 30]);
    assert_eq!(backoff(&exact, u32::MAX), Duration::from_secs(30));
    let jittered = Policy {
        jitter: true,
        ..exact
    };
    for attempt in 1..=10 {
        let plain = backoff(
            &Policy {
                jitter: false,
                ..jittered.clone()
            },
            attempt,
        );
        let delay = backoff(&jittered, attempt);
        assert!(
            delay >= plain.mul_f64(0.79) && delay <= plain.mul_f64(1.21),
            "{attempt}: {delay:?}"
        );
    }
}

fn request(value: Value) -> Result<Scope, String> {
    serde_json::from_value::<WatchRequest>(value)
        .map_err(|e| e.to_string())?
        .scope()
}

#[test]
fn a_request_names_exactly_one_source_and_follows_the_listing_rules() {
    let pods =
        request(json!({"connectionId": "c", "kind": "pods", "namespace": "team-a"})).unwrap();
    assert_eq!(pods.source, Source::Catalog(Kind::Pods));
    assert_eq!(pods.namespace.as_deref(), Some("team-a"));
    // A cluster-scoped kind ignores the namespace, exactly as its listing does.
    let nodes =
        request(json!({"connectionId": "c", "kind": "nodes", "namespace": "team-a"})).unwrap();
    assert_eq!(nodes.namespace, None);
    let custom = request(
        json!({"connectionId": "c", "custom": {"group": "example.com", "plural": "widgets"},
        "namespace": "team-a", "query": {"exactName": "w1", "labelSelector": "app=web"}}),
    )
    .unwrap();
    assert_eq!(
        custom.source,
        Source::Custom(CustomTarget {
            group: "example.com".into(),
            plural: "widgets".into()
        })
    );
    assert_eq!(custom.query.exact_name, "w1");
    // The same scope is the same key: equal requests would share one stream.
    let again =
        request(json!({"connectionId": "c", "kind": "pods", "namespace": "team-a"})).unwrap();
    assert_eq!(again, pods);
    let mut keys = std::collections::HashSet::new();
    assert!(keys.insert(pods.clone()) && !keys.insert(again));
    for invalid in [
        json!({"connectionId": "c"}),
        json!({"connectionId": "c", "kind": "pods", "custom": {"group": "example.com", "plural": "widgets"}}),
        json!({"connectionId": "", "kind": "pods"}),
        json!({"connectionId": "c", "kind": "widgets"}),
        json!({"connectionId": "c", "kind": "pods", "namespace": "Team_A"}),
        json!({"connectionId": "c", "custom": {"group": "Example.com", "plural": "widgets"}}),
        json!({"connectionId": "c", "custom": {"group": "", "plural": "secrets"}}),
        json!({"connectionId": "c", "kind": "pods", "query": {"exactName": "a,b", "labelSelector": ""}}),
        json!({"connectionId": "c", "kind": "pods", "query": {"exactName": "", "labelSelector": "a\n"}}),
        json!({"connectionId": "c", "kind": "pods", "extra": 1}),
    ] {
        assert!(request(invalid.clone()).is_err(), "{invalid}");
    }
}

#[test]
fn the_wire_shape_names_phases_and_data_kinds() {
    let wire = serde_json::to_value(Poll {
        seq: 3,
        phase: Phase::Reconnecting,
        attempt: 2,
        message: Some("m".into()),
        phase_since: 10,
        last_sync: Some(9),
        data: Some(Data::Delta {
            upserts: vec![row("u", "a", "Running")],
            removed: vec!["x".into()],
        }),
        closed: false,
    })
    .unwrap();
    assert_eq!(wire["phase"], "reconnecting");
    assert_eq!(wire["phaseSince"], 10);
    assert_eq!(wire["lastSync"], 9);
    assert_eq!(wire["data"]["kind"], "delta");
    assert_eq!(wire["data"]["removed"], json!(["x"]));
    let snapshot = serde_json::to_value(Data::Snapshot { rows: vec![] }).unwrap();
    assert_eq!(snapshot, json!({"kind": "snapshot", "rows": []}));
    for (phase, text) in [
        (Phase::Listing, "listing"),
        (Phase::Live, "live"),
        (Phase::Relisting, "relisting"),
        (Phase::Stale, "stale"),
        (Phase::Partial, "partial"),
        (Phase::Denied, "denied"),
        (Phase::Unavailable, "unavailable"),
        (Phase::Stopped, "stopped"),
    ] {
        assert_eq!(serde_json::to_value(phase).unwrap(), text);
    }
}

#[test]
fn recreation_and_delayed_old_deletion_keep_only_the_new_uid() {
    let feed = feed(quick());
    feed.replace(vec![row("old", "a", "Running")]);
    feed.apply(vec![row("new", "a", "Pending")], vec![]);
    feed.apply(vec![], vec!["old".into()]);
    let Some(Data::Snapshot { rows }) = poll(&feed, 0).data else {
        panic!("snapshot")
    };
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].uid.as_deref(), Some("new"));
}

#[test]
fn watch_growth_stops_at_the_listing_budget_and_keeps_the_last_snapshot() {
    let feed = feed(Policy {
        page_size: 1,
        max_pages: 1,
        ..quick()
    });
    feed.replace(vec![row("u1", "a", "Running")]);
    feed.apply(vec![row("u2", "b", "Running")], vec![]);
    let answer = poll(&feed, 0);
    assert!(answer.closed && answer.phase == Phase::Partial);
    assert_eq!(names(&answer.data), ["a"]);
    feed.apply(vec![], vec!["u1".into()]);
    assert_eq!(names(&poll(&feed, 0).data), ["a"]);
}
