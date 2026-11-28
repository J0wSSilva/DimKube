use super::*;
use futures_util::io::Cursor;
use serde_json::json;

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

fn source(container: &str) -> serde_json::Value {
    json!({"reference": pod_ref(), "container": container})
}

fn request(changes: serde_json::Value) -> Result<LogScope, String> {
    let mut base = json!({"sources": [source("app")]});
    for (key, value) in changes.as_object().unwrap() {
        base[key] = value.clone();
    }
    serde_json::from_value::<LogRequest>(base)
        .map_err(|error| error.to_string())?
        .scope()
}

#[test]
fn a_request_names_one_to_eight_containers_with_bounded_options() {
    let scope = request(json!({})).unwrap();
    assert_eq!(
        (
            scope.tail_lines,
            scope.since_seconds,
            scope.previous,
            scope.timestamps
        ),
        (DEFAULT_TAIL, None, false, false)
    );
    let params = scope.params("app", None);
    assert!(params.follow && !params.previous);
    assert_eq!(params.container.as_deref(), Some("app"));
    assert_eq!(params.tail_lines, Some(200));
    let full = request(
        json!({"tailLines": 5000, "sinceSeconds": 604800, "timestamps": true, "sources": [source("init-db")]}),
    )
    .unwrap();
    assert_eq!(
        (full.tail_lines, full.since_seconds, full.timestamps),
        (5000, Some(604800), true)
    );
    // A previous instance is finished: it is read, never followed.
    let previous = request(json!({"previous": true}))
        .unwrap()
        .params("app", None);
    assert!(previous.previous && !previous.follow);
    // A reconnection resumes from a moment, without the tail.
    let resumed = scope.params("app", Some(30));
    assert_eq!(
        (resumed.tail_lines, resumed.since_seconds),
        (None, Some(30))
    );
    for invalid in [
        json!({"tailLines": 0}),
        json!({"tailLines": 5001}),
        json!({"sinceSeconds": 0}),
        json!({"sinceSeconds": 604801}),
        json!({"sources": []}),
        json!({"sources": [source("")]}),
        json!({"sources": [source("App")]}),
        json!({"sources": [source("a b")]}),
        json!({"sources": [source("a/b")]}),
        json!({"sources": [source("a\n")]}),
        json!({"sources": [source(&"x".repeat(64))]}),
        json!({"unknown": true}),
        json!({"tailLines": -1}),
        json!({"tailLines": "10"}),
        json!({"container": "app"}),
        json!({"sources": [{"reference": pod_ref(), "container": "app", "extra": 1}]}),
    ] {
        assert!(request(invalid.clone()).is_err(), "{invalid}");
    }
}

#[test]
fn sources_are_distinct_limited_and_of_one_connection() {
    let pod = |name: &str, uid: &str, connection: &str| {
        let mut reference = serde_json::to_value(pod_ref()).unwrap();
        reference["name"] = json!(name);
        reference["uid"] = json!(uid);
        reference["connectionId"] = json!(connection);
        reference
    };
    let many = |count: usize| {
        (0..count)
            .map(|n| json!({"reference": pod(&format!("web-{n}"), &format!("uid-{n}"), "conn"), "container": "app"}))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        request(json!({"sources": many(8)})).unwrap().sources.len(),
        8
    );
    assert_eq!(
        request(json!({"sources": many(9)})).unwrap_err(),
        "Escolha de 1 a 8 origens de logs."
    );
    // Two containers of one Pod are two sources; the same container twice is not.
    let two = json!([source("app"), source("sidecar")]);
    assert_eq!(request(json!({"sources": two})).unwrap().sources.len(), 2);
    assert_eq!(
        request(json!({"sources": [source("app"), source("app")]})).unwrap_err(),
        "Origem de logs repetida."
    );
    // The same name with another UID is another Pod (recreated), not a repeat.
    let recreated =
        json!([{"reference": pod("web-1", "uid-b", "conn"), "container": "app"}, source("app")]);
    assert!(request(json!({"sources": recreated})).is_ok());
    // One read is one connection.
    let mixed =
        json!([source("app"), {"reference": pod("web-2", "uid-c", "other"), "container": "app"}]);
    assert_eq!(
        request(json!({"sources": mixed})).unwrap_err(),
        "As origens de uma leitura são de uma só conexão."
    );
}

#[test]
fn only_pods_with_a_complete_identity_can_be_read() {
    for (field, value) in [
        ("resource", "deployments"),
        ("resource", "secrets"),
        ("group", "apps"),
        ("uid", "uid,x=1"),
        ("name", "A_b"),
        ("namespace", "Team_A"),
    ] {
        let mut reference = serde_json::to_value(pod_ref()).unwrap();
        reference[field] = json!(value);
        assert!(
            request(json!({"sources": [{"reference": reference, "container": "app"}]})).is_err(),
            "{field}={value}"
        );
    }
    let mut cluster = serde_json::to_value(pod_ref()).unwrap();
    cluster["namespace"] = json!(null);
    assert!(request(json!({"sources": [{"reference": cluster, "container": "app"}]})).is_err());
    // A custom resource that happens to be called "pods" is not a Pod.
    let mut custom = serde_json::to_value(pod_ref()).unwrap();
    custom["group"] = json!("example.com");
    assert!(request(json!({"sources": [{"reference": custom, "container": "app"}]})).is_err());
}

#[test]
fn text_is_lossy_utf8_without_control_characters_but_tabs() {
    assert_eq!(clean(b"plain\ttext"), "plain\ttext");
    assert_eq!(clean("açã é 日本語".as_bytes()), "açã é 日本語");
    // A terminal escape in a log never reaches the screen as one.
    assert_eq!(clean(b"\x1b[31mred\x1b[0m"), "\u{FFFD}[31mred\u{FFFD}[0m");
    assert_eq!(clean(b"bell\x07nul\x00"), "bell\u{FFFD}nul\u{FFFD}");
    assert_eq!(clean(&[0x66, 0xff, 0x6f]), "f\u{FFFD}o");
}

fn feed(policy: LogPolicy) -> Arc<LogFeed> {
    LogFeed::new(policy, 1)
}

fn small() -> LogPolicy {
    LogPolicy {
        max_lines: 5,
        max_bytes: 1024,
        max_line_bytes: 16,
        lease: Duration::from_secs(5),
        check_interval: Duration::from_millis(5),
        reconnect_delay: Duration::from_millis(5),
        max_reconnects: 2,
    }
}

fn read_into(feed: &Arc<LogFeed>, source: usize, bytes: &[u8]) -> bool {
    let reader: LogReader = Box::pin(Cursor::new(bytes.to_vec()));
    let connected: &(dyn Fn() -> bool + Sync) = &|| true;
    let mut produced = false;
    let done = tauri::async_runtime::block_on(read(feed, source, reader, connected, &mut produced));
    assert!(matches!(done, Read::Finished));
    produced
}

fn read_all(feed: &Arc<LogFeed>, bytes: &[u8]) {
    read_into(feed, 0, bytes);
}

fn lines(feed: &LogFeed, after: u64) -> LogPoll {
    tauri::async_runtime::block_on(feed.poll(after, Duration::ZERO))
}

fn texts(poll: &LogPoll) -> Vec<&str> {
    poll.lines.iter().map(|line| line.text.as_str()).collect()
}

#[test]
fn lines_are_split_on_newlines_with_crlf_empty_lines_and_an_unterminated_last_line() {
    let feed = feed(LogPolicy {
        max_line_bytes: 1024,
        ..small()
    });
    assert!(read_into(&feed, 0, b"one\r\ntwo\n\nthree\nfour"));
    let poll = lines(&feed, 0);
    assert_eq!(texts(&poll), ["one", "two", "", "three", "four"]);
    assert_eq!((poll.lost, poll.truncated), (0, 0));
    assert!(poll.lines.iter().all(|line| line.src == 0 && !line.notice));
    // An empty stream has no lines at all and produced nothing.
    let empty = self::feed(small());
    assert!(!read_into(&empty, 0, b""));
    assert!(lines(&empty, 0).lines.is_empty());
    // A trailing newline does not make an extra empty line.
    let tidy = self::feed(small());
    read_all(&tidy, b"a\nb\n");
    assert_eq!(texts(&lines(&tidy, 0)), ["a", "b"]);
}

#[test]
fn a_line_over_the_limit_is_cut_and_marked_and_the_rest_of_it_is_dropped() {
    let feed = feed(small());
    read_all(
        &feed,
        b"0123456789abcdefTAIL-IGNORED\nshort\n0123456789abcdef\n",
    );
    let poll = lines(&feed, 0);
    assert_eq!(
        texts(&poll),
        [
            "0123456789abcdef …[linha truncada]",
            "short",
            // Exactly at the limit is not cut.
            "0123456789abcdef"
        ]
    );
    assert_eq!(poll.truncated, 1);
    // A cut line that ends the stream without a newline is still reported.
    let last = self::feed(small());
    read_all(&last, b"0123456789abcdef0123");
    assert_eq!(
        texts(&lines(&last, 0)),
        ["0123456789abcdef …[linha truncada]"]
    );
}

#[test]
fn a_consumer_that_reads_too_slowly_loses_the_oldest_lines_and_is_told_how_many() {
    let feed = feed(small());
    let data: String = (1..=12).map(|n| format!("l{n}\n")).collect();
    read_all(&feed, data.as_bytes());
    let poll = lines(&feed, 0);
    assert_eq!(texts(&poll), ["l8", "l9", "l10", "l11", "l12"]);
    assert_eq!(poll.lost, 7);
    // A consumer that kept up sees no loss.
    let caught = lines(&feed, poll.seq - 2);
    assert_eq!((caught.lines.len(), caught.lost), (2, 0));
    // The byte limit drops too: two 600-byte lines never fit in 1 KiB together.
    let heavy = self::feed(LogPolicy {
        max_line_bytes: 1024,
        ..small()
    });
    let big = "x".repeat(600);
    read_all(&heavy, format!("{big}\n{big}\n").as_bytes());
    let poll = lines(&heavy, 0);
    assert_eq!((poll.lines.len(), poll.lost), (1, 1));
}

#[test]
fn lines_keep_their_origin_when_several_sources_write_into_one_buffer() {
    let feed = LogFeed::new(
        LogPolicy {
            max_line_bytes: 1024,
            ..small()
        },
        3,
    );
    read_into(&feed, 0, b"a1\na2\n");
    read_into(&feed, 2, b"c1\n");
    notice(&feed, 1, RECONNECTING);
    read_into(&feed, 1, b"b1\n");
    let poll = lines(&feed, 0);
    let seen: Vec<_> = poll
        .lines
        .iter()
        .map(|l| (l.src, l.text.as_str(), l.notice))
        .collect();
    assert_eq!(
        seen,
        [
            (0, "a1", false),
            (0, "a2", false),
            (2, "c1", false),
            (1, RECONNECTING, true),
            (1, "b1", false)
        ]
    );
    // A notice is the reader's own message, flagged, never confusable with a container line.
    assert!(poll.lines.iter().filter(|l| l.notice).count() == 1);
}

fn states(items: &[LogState]) -> Vec<SourceState> {
    items
        .iter()
        .map(|state| SourceState {
            state: *state,
            message: Some("m".into()),
            reconnects: 0,
        })
        .collect()
}

#[test]
fn the_session_state_follows_its_sources() {
    use LogState::*;
    // Live as long as any source is live or still connecting.
    assert_eq!(overall(&states(&[Ended, Streaming, Failed])).0, Streaming);
    assert_eq!(overall(&states(&[Ended, Connecting])).0, Connecting);
    assert_eq!(overall(&states(&[Connecting, Streaming])).0, Streaming);
    // Done when all are: ended if any ended normally, otherwise the shared refusal.
    assert_eq!(overall(&states(&[Ended, Failed, Denied])).0, Ended);
    assert_eq!(overall(&states(&[Denied, Denied])).0, Denied);
    assert_eq!(
        overall(&states(&[NotFound, NotFound, NotFound])).0,
        NotFound
    );
    assert_eq!(overall(&states(&[Denied, NotFound])).0, Failed);
    assert_eq!(overall(&states(&[Stopped, Failed])).0, Stopped);
    // One source keeps its own message; several are summarized, never one source's text.
    assert_eq!(overall(&states(&[Ended])), (Ended, Some("m".to_string())));
    let (state, message) = overall(&states(&[Ended, Failed, Ended]));
    assert_eq!(state, Ended);
    assert_eq!(
        message.as_deref(),
        Some("2 de 3 leituras terminaram normalmente; veja o estado de cada origem.")
    );
    assert_eq!(overall(&states(&[Streaming])).1, None);
}

#[test]
fn states_end_the_session_once_and_nothing_changes_a_closed_one() {
    let feed = feed(small());
    let connecting = lines(&feed, 0);
    assert_eq!(
        (connecting.state, connecting.closed),
        (LogState::Connecting, false)
    );
    feed.set(0, LogState::Streaming, None);
    feed.push(
        LogLine {
            src: 0,
            text: "a".into(),
            notice: false,
        },
        false,
    );
    let streaming = lines(&feed, 0);
    assert_eq!(
        (streaming.state, streaming.lines.len()),
        (LogState::Streaming, 1)
    );
    feed.set(0, LogState::Ended, Some("fim"));
    let ended = lines(&feed, 0);
    assert!(ended.closed && ended.state == LogState::Ended);
    feed.set(0, LogState::Failed, Some("outra"));
    feed.stop_all("parado");
    feed.push(
        LogLine {
            src: 0,
            text: "late".into(),
            notice: false,
        },
        false,
    );
    let still = lines(&feed, 0);
    assert_eq!(
        (still.state, still.message.as_deref(), still.lines.len()),
        (LogState::Ended, Some("fim"), 1)
    );
    for state in [
        LogState::Failed,
        LogState::Denied,
        LogState::NotFound,
        LogState::Stopped,
        LogState::Ended,
    ] {
        assert!(state.terminal());
    }
    assert!(!LogState::Connecting.terminal() && !LogState::Streaming.terminal());
    let wire = serde_json::to_value(&still).unwrap();
    assert_eq!(wire["state"], "ended");
    assert_eq!(wire["lost"], 0);
    assert_eq!(wire["sources"][0]["state"], "ended");
    assert_eq!(
        wire["lines"][0],
        json!({"src": 0, "text": "a", "notice": false})
    );
    assert_eq!(
        serde_json::to_value(LogState::NotFound).unwrap(),
        "not-found"
    );
}

#[test]
fn stopping_ends_every_unfinished_source_and_keeps_the_ones_that_ended() {
    let feed = LogFeed::new(small(), 3);
    feed.set(0, LogState::Ended, Some("fim"));
    feed.set(1, LogState::Streaming, None);
    feed.stop_all("parado");
    let poll = lines(&feed, 0);
    assert_eq!(poll.state, LogState::Stopped);
    assert!(poll.closed);
    let seen: Vec<_> = poll.sources.iter().map(|s| s.state).collect();
    assert_eq!(
        seen,
        [LogState::Ended, LogState::Stopped, LogState::Stopped]
    );
    feed.note_reconnect(1);
    assert_eq!(lines(&feed, 0).sources[1].reconnects, 1);
}

#[test]
fn a_poll_waits_for_a_line_and_a_session_nobody_polls_expires() {
    let feed = feed(LogPolicy {
        lease: Duration::from_millis(60),
        ..small()
    });
    tauri::async_runtime::block_on(async {
        let waiting = {
            let feed = feed.clone();
            tauri::async_runtime::spawn(async move { feed.poll(0, Duration::from_secs(5)).await })
        };
        tokio::time::sleep(Duration::from_millis(30)).await;
        feed.push(
            LogLine {
                src: 0,
                text: "hello".into(),
                notice: false,
            },
            false,
        );
        let answer = tokio::time::timeout(Duration::from_secs(2), waiting)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(texts(&answer), ["hello"]);
        let started = std::time::Instant::now();
        let idle = feed.poll(answer.seq, Duration::from_millis(40)).await;
        assert!(idle.lines.is_empty() && started.elapsed() >= Duration::from_millis(35));
        assert!(!feed.expired(), "a poll renews the lease");
        tokio::time::sleep(Duration::from_millis(90)).await;
        assert!(feed.expired());
    });
}

#[test]
fn containers_are_looked_up_among_regular_init_and_ephemeral_ones_only() {
    let pod = json!({"spec": {
        "containers": [{"name": "app"}, {"name": "sidecar"}],
        "initContainers": [{"name": "init-db"}],
        "ephemeralContainers": [{"name": "debug"}],
    }});
    for name in ["app", "sidecar", "init-db", "debug"] {
        assert!(container_exists(&pod, name), "{name}");
    }
    for name in ["App", "other", "", "app ", "app\n"] {
        assert!(!container_exists(&pod, name), "{name:?}");
    }
    for pod in [
        json!({}),
        json!({"spec": {"containers": "app"}}),
        json!({"spec": {"containers": [1, {"name": 3}]}}),
    ] {
        assert!(!container_exists(&pod, "app"));
    }
}

#[test]
fn a_container_is_running_only_if_the_cluster_says_so_for_that_container() {
    let pod = json!({"status": {
        "containerStatuses": [
            {"name": "app", "state": {"running": {"startedAt": "2026-10-26T12:00:00Z"}}},
            {"name": "done", "state": {"terminated": {"exitCode": 0}}},
            {"name": "waiting", "state": {"waiting": {"reason": "CrashLoopBackOff"}}},
        ],
        "initContainerStatuses": [{"name": "init", "state": {"running": {}}}],
    }});
    assert!(container_running(&pod, "app") && container_running(&pod, "init"));
    for name in ["done", "waiting", "ghost", ""] {
        assert!(!container_running(&pod, name), "{name:?}");
    }
    for pod in [
        json!({}),
        json!({"status": {"containerStatuses": "x"}}),
        json!({"status": {"containerStatuses": [{"name": "app"}]}}),
    ] {
        assert!(!container_running(&pod, "app"));
    }
}

#[test]
fn discovered_pods_need_a_complete_safe_identity_and_list_container_names_only() {
    let target = pod_ref();
    let pod = |metadata: serde_json::Value| json!({"metadata": metadata, "spec": {"containers": [{"name": "app", "env": [{"name": "T", "value": "private-value"}]}]}});
    let found = discovered(
        &target,
        &pod(json!({"name": "web-2", "namespace": "team-a", "uid": "u-2"})),
    )
    .unwrap();
    assert_eq!(found.reference.name, "web-2");
    assert_eq!(found.reference.connection_id, "conn");
    assert_eq!(
        (
            &*found.reference.group,
            &*found.reference.version,
            &*found.reference.resource
        ),
        ("", "v1", "pods")
    );
    assert_eq!(found.containers.len(), 1);
    assert!(
        !serde_json::to_string(&found)
            .unwrap()
            .contains("private-value")
    );
    for metadata in [
        json!({"namespace": "team-a", "uid": "u"}),
        json!({"name": "web", "uid": "u"}),
        json!({"name": "web", "namespace": "team-a"}),
        json!({"name": "web", "namespace": "team-a", "uid": "u,x=1"}),
        json!({"name": "we\nb", "namespace": "team-a", "uid": "u"}),
        json!({"name": "", "namespace": "team-a", "uid": "u"}),
        json!({"name": "x".repeat(254), "namespace": "team-a", "uid": "u"}),
    ] {
        assert!(
            discovered(&target, &pod(metadata.clone())).is_none(),
            "{metadata}"
        );
    }
}

#[test]
fn an_export_writes_exactly_the_given_text_and_refuses_what_is_too_large() {
    let dir = std::env::temp_dir().join(format!("dimkube-export-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("logs.txt");
    write_export(&path, "[web-1/app] linha 1\n[web-1/app] linha 2\n").unwrap();
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "[web-1/app] linha 1\n[web-1/app] linha 2\n"
    );
    write_export(&path, "").unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "");
    let big = "x".repeat(MAX_EXPORT_BYTES + 1);
    assert_eq!(
        write_export(&path, &big).unwrap_err(),
        "O conteúdo a exportar é grande demais."
    );
    // The refused export did not touch the file.
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "");
    // An unwritable destination is a fixed message that never echoes the path.
    let error = write_export(&dir.join("missing").join("x.txt"), "a").unwrap_err();
    assert_eq!(error, "Não foi possível gravar o arquivo.");
    assert!(!error.contains("missing"));
    std::fs::remove_dir_all(&dir).unwrap();
}
