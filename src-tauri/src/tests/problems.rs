use super::*;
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

fn pod(status: Value) -> Value {
    json!({"apiVersion": "v1", "kind": "Pod",
        "metadata": {"name": "web-1", "namespace": "team-a", "uid": "pod-uid"},
        "spec": {"containers": [{"name": "app"}, {"name": "sidecar"}]},
        "status": status})
}

fn ids(found: &[Observation]) -> Vec<&str> {
    found.iter().map(|o| o.id.as_str()).collect()
}

fn find<'a>(found: &'a [Observation], id: &str) -> &'a Observation {
    found
        .iter()
        .find(|o| o.id == id)
        .unwrap_or_else(|| panic!("no observation {id} in {:?}", ids(found)))
}

fn source<'a>(item: &'a Observation, name: &str) -> &'a str {
    item.evidence
        .iter()
        .find(|e| e.source == name)
        .unwrap_or_else(|| panic!("no evidence {name} in {:?}", item.evidence))
        .value
        .as_str()
}

fn analyzed_pod(object: &Value) -> Vec<Observation> {
    analyze(Kind::Pods, object, &[]).0
}

#[test]
fn text_from_the_cluster_is_one_bounded_line_without_control_characters() {
    assert_eq!(clean("uma\nlinha\r\ncom\ttabs"), "uma linha  com tabs");
    assert_eq!(clean("a\u{0}b\u{7}c"), "a\u{FFFD}b\u{FFFD}c");
    let long = "é".repeat(MAX_TEXT + 50);
    let cut = clean(&long);
    assert_eq!(cut.chars().count(), MAX_TEXT + 1);
    assert!(cut.ends_with('…'));
    assert_eq!(clean(&"x".repeat(MAX_TEXT)).chars().count(), MAX_TEXT);
}

#[test]
fn a_healthy_or_finished_pod_has_no_observations_and_says_nothing_about_health() {
    let healthy = pod(json!({
        "phase": "Running",
        "conditions": [
            {"type": "PodScheduled", "status": "True"},
            {"type": "Initialized", "status": "True"},
            {"type": "Ready", "status": "True"}],
        "containerStatuses": [
            {"name": "app", "ready": true, "restartCount": 0,
             "state": {"running": {"startedAt": "2026-10-26T12:00:00Z"}}}]
    }));
    assert!(analyzed_pod(&healthy).is_empty());
    // A completed Pod is not "not ready".
    let done = pod(json!({
        "phase": "Succeeded",
        "conditions": [{"type": "Ready", "status": "False", "reason": "PodCompleted"}],
        "containerStatuses": [
            {"name": "app", "ready": false, "restartCount": 0,
             "state": {"terminated": {"exitCode": 0, "reason": "Completed"}}}]
    }));
    assert!(analyzed_pod(&done).is_empty());
    // No status at all is no observation, not a made-up one.
    assert!(analyzed_pod(&json!({"metadata": {}})).is_empty());
    assert!(analyzed_pod(&pod(json!(null))).is_empty());
}

#[test]
fn a_crash_looping_container_is_observed_with_its_fields_and_one_hypothesis() {
    let object = pod(json!({
        "phase": "Running",
        "containerStatuses": [{
            "name": "app", "ready": false, "restartCount": 5,
            "state": {"waiting": {"reason": "CrashLoopBackOff", "message": "back-off 2m40s restarting"}},
            "lastState": {"terminated": {"reason": "Error", "exitCode": 1, "finishedAt": "2026-10-26T12:00:00Z"}}
        }]
    }));
    let found = analyzed_pod(&object);
    assert_eq!(
        ids(&found),
        vec!["container/app/waiting", "container/app/restarts"]
    );
    let waiting = find(&found, "container/app/waiting");
    assert_eq!(waiting.severity, Severity::Error);
    assert_eq!(
        source(
            waiting,
            "status.containerStatuses[app].state.waiting.reason"
        ),
        "CrashLoopBackOff"
    );
    assert_eq!(
        source(
            waiting,
            "status.containerStatuses[app].state.waiting.message"
        ),
        "back-off 2m40s restarting"
    );
    assert_eq!(waiting.hypotheses.len(), 1);
    assert!(waiting.hypotheses[0].check.contains("instância anterior"));
    let restarts = find(&found, "container/app/restarts");
    assert_eq!(restarts.severity, Severity::Warning);
    assert_eq!(
        source(restarts, "status.containerStatuses[app].restartCount"),
        "5"
    );
    assert_eq!(
        source(
            restarts,
            "status.containerStatuses[app].lastState.terminated.exitCode"
        ),
        "1"
    );
    // A generic error exit has no catalogued hypothesis: none is made up.
    assert!(restarts.hypotheses.is_empty());
}

#[test]
fn an_oom_kill_gets_the_memory_hypothesis_on_the_state_and_on_the_restarts() {
    let object = pod(json!({
        "phase": "Running",
        "containerStatuses": [{
            "name": "app", "ready": false, "restartCount": 2,
            "state": {"terminated": {"reason": "OOMKilled", "exitCode": 137, "signal": 9}},
            "lastState": {"terminated": {"reason": "OOMKilled", "exitCode": 137}}
        }]
    }));
    let found = analyzed_pod(&object);
    let ended = find(&found, "container/app/terminated");
    assert_eq!(ended.severity, Severity::Error);
    assert_eq!(
        source(
            ended,
            "status.containerStatuses[app].state.terminated.exitCode"
        ),
        "137"
    );
    assert_eq!(
        source(
            ended,
            "status.containerStatuses[app].state.terminated.signal"
        ),
        "9"
    );
    assert!(ended.hypotheses[0].text.contains("limite de memória"));
    let restarts = find(&found, "container/app/restarts");
    assert_eq!(restarts.severity, Severity::Warning);
    assert!(restarts.hypotheses[0].check.contains("Métricas"));
    // Exit code zero is not a problem.
    let clean_exit = pod(json!({
        "phase": "Running",
        "containerStatuses": [{"name": "app", "ready": true, "restartCount": 0,
            "state": {"terminated": {"exitCode": 0, "reason": "Completed"}}}]
    }));
    assert!(analyzed_pod(&clean_exit).is_empty());
}

#[test]
fn restarts_without_an_abnormal_last_exit_are_only_information() {
    let object = pod(json!({
        "phase": "Running",
        "containerStatuses": [{"name": "app", "ready": true, "restartCount": 3,
            "state": {"running": {}},
            "lastState": {"terminated": {"reason": "Completed", "exitCode": 0}}}]
    }));
    let found = analyzed_pod(&object);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].severity, Severity::Info);
    assert!(found[0].summary.contains("3 vez(es)"));
}

#[test]
fn waiting_reasons_are_told_apart_and_unknown_ones_have_no_hypothesis() {
    let waiting = |reason: &str| {
        analyzed_pod(&pod(json!({
            "phase": "Pending",
            "containerStatuses": [{"name": "app", "ready": false, "restartCount": 0,
                "state": {"waiting": {"reason": reason}}}]
        })))
    };
    for (reason, severity, hypotheses) in [
        ("ErrImagePull", Severity::Error, 2),
        ("ImagePullBackOff", Severity::Error, 2),
        ("InvalidImageName", Severity::Error, 1),
        ("CreateContainerConfigError", Severity::Error, 1),
        ("CreateContainerError", Severity::Error, 1),
        ("RunContainerError", Severity::Error, 1),
        ("ErrImageNeverPull", Severity::Error, 0),
        ("ContainerCreating", Severity::Info, 0),
        ("PodInitializing", Severity::Info, 0),
        ("SomethingNew", Severity::Warning, 0),
    ] {
        let found = waiting(reason);
        let item = find(&found, "container/app/waiting");
        assert_eq!(item.severity, severity, "{reason}");
        assert_eq!(item.hypotheses.len(), hypotheses, "{reason}");
    }
}

#[test]
fn an_unschedulable_pod_shows_the_scheduler_message_and_two_hypotheses() {
    let object = pod(json!({
        "phase": "Pending",
        "conditions": [{"type": "PodScheduled", "status": "False", "reason": "Unschedulable",
            "message": "0/3 nodes are available: 3 Insufficient memory.",
            "lastTransitionTime": "2026-10-26T12:00:00Z"}]
    }));
    let found = analyzed_pod(&object);
    assert_eq!(ids(&found), vec!["pod/condition/PodScheduled", "pod/phase"]);
    let condition = find(&found, "pod/condition/PodScheduled");
    assert_eq!(condition.severity, Severity::Error);
    assert_eq!(
        source(condition, "status.conditions[PodScheduled].message"),
        "0/3 nodes are available: 3 Insufficient memory."
    );
    assert_eq!(
        source(condition, "status.conditions[PodScheduled].reason"),
        "Unschedulable"
    );
    assert_eq!(condition.hypotheses.len(), 2);
    // Pending itself is only information and has no hypothesis.
    let phase = find(&found, "pod/phase");
    assert_eq!(phase.severity, Severity::Info);
    assert!(phase.hypotheses.is_empty());
    // A False PodScheduled with another reason is not called unschedulable.
    let other = analyzed_pod(&pod(json!({
        "conditions": [{"type": "PodScheduled", "status": "False", "reason": "SchedulingGated"}]
    })));
    assert_eq!(other[0].severity, Severity::Warning);
    assert!(other[0].hypotheses.is_empty());
}

#[test]
fn conditions_that_are_not_true_are_observed_and_unknown_is_a_warning() {
    let found = analyzed_pod(&pod(json!({
        "phase": "Running",
        "conditions": [
            {"type": "Initialized", "status": "False", "reason": "ContainersNotInitialized"},
            {"type": "Ready", "status": "False", "reason": "ContainersNotReady",
             "message": "containers with unready status: [app]"},
            {"type": "ContainersReady", "status": "False"},
            {"type": "PodReadyToStartContainers", "status": "False"}]
    })));
    assert_eq!(
        ids(&found),
        vec!["pod/condition/Initialized", "pod/condition/Ready"]
    );
    assert_eq!(found[0].severity, Severity::Error);
    assert_eq!(found[1].severity, Severity::Warning);
    let unknown = analyzed_pod(&pod(json!({
        "conditions": [{"type": "Ready", "status": "Unknown"}]
    })));
    assert_eq!(unknown[0].severity, Severity::Warning);
}

#[test]
fn a_failed_pod_keeps_its_reason_and_only_an_evicted_one_gets_a_hypothesis() {
    let evicted = analyzed_pod(&pod(json!({
        "phase": "Failed", "reason": "Evicted",
        "message": "The node was low on resource: memory."
    })));
    let phase = find(&evicted, "pod/phase");
    assert_eq!(phase.severity, Severity::Error);
    assert_eq!(source(phase, "status.reason"), "Evicted");
    assert_eq!(
        source(phase, "status.message"),
        "The node was low on resource: memory."
    );
    assert_eq!(phase.hypotheses.len(), 1);
    let plain = analyzed_pod(&pod(json!({"phase": "Failed"})));
    assert!(find(&plain, "pod/phase").hypotheses.is_empty());
    let unknown = analyzed_pod(&pod(json!({"phase": "Unknown"})));
    assert_eq!(find(&unknown, "pod/phase").severity, Severity::Warning);
}

#[test]
fn a_running_container_that_is_not_ready_names_the_probe_only_when_it_is_declared() {
    let status = json!({
        "phase": "Running",
        "containerStatuses": [{"name": "app", "ready": false, "restartCount": 0,
            "state": {"running": {"startedAt": "2026-10-26T12:00:00Z"}}}]
    });
    let without = analyzed_pod(&pod(status.clone()));
    let item = find(&without, "container/app/not-ready");
    assert_eq!(item.severity, Severity::Warning);
    assert!(item.hypotheses.is_empty());
    assert_eq!(source(item, "status.containerStatuses[app].ready"), "false");
    let mut declared = pod(status);
    declared["spec"]["containers"][0]["readinessProbe"] = json!({"httpGet": {"path": "/"}});
    let with = analyzed_pod(&declared);
    let item = find(&with, "container/app/not-ready");
    assert_eq!(
        source(item, "spec.containers[app].readinessProbe"),
        "declarada"
    );
    assert_eq!(item.hypotheses.len(), 1);
}

#[test]
fn init_and_ephemeral_containers_are_judged_by_their_own_rules() {
    let found = analyzed_pod(&pod(json!({
        "phase": "Pending",
        "initContainerStatuses": [
            {"name": "init-ok", "ready": true, "restartCount": 0,
             "state": {"terminated": {"exitCode": 0, "reason": "Completed"}}},
            {"name": "init-bad", "ready": false, "restartCount": 0,
             "state": {"terminated": {"exitCode": 2, "reason": "Error"}}},
            {"name": "init-wait", "ready": false, "restartCount": 0,
             "state": {"waiting": {"reason": "PodInitializing"}}}],
        "ephemeralContainerStatuses": [
            {"name": "debugger", "ready": false, "restartCount": 0,
             "state": {"running": {}}}]
    })));
    assert_eq!(
        ids(&found),
        vec![
            "container/init-bad/terminated",
            "pod/phase",
            "container/init-wait/waiting"
        ]
    );
    assert_eq!(
        source(
            find(&found, "container/init-bad/terminated"),
            "status.initContainerStatuses[init-bad].state.terminated.exitCode"
        ),
        "2"
    );
    assert_eq!(
        find(&found, "container/init-bad/terminated").summary,
        "O init container init-bad terminou com código de saída 2."
    );
    assert_eq!(
        find(
            &analyzed_pod(&pod(
                json!({"containerStatuses": [{"name": "app", "restartCount": 0,
            "state": {"waiting": {"reason": "ErrImagePull"}}}]})
            )),
            "container/app/waiting"
        )
        .summary,
        "O container app está aguardando: ErrImagePull."
    );
    // A running ephemeral container that is not ready is not a probe problem.
    assert!(!ids(&found).contains(&"container/debugger/not-ready"));
}

#[test]
fn a_pod_being_deleted_and_invalid_container_names_are_handled() {
    let mut object = pod(json!({
        "phase": "Running",
        "containerStatuses": [
            {"name": "App", "restartCount": 9, "state": {"waiting": {"reason": "CrashLoopBackOff"}}},
            {"restartCount": 9},
            {"name": 3, "restartCount": 9}]
    }));
    object["metadata"]["deletionTimestamp"] = json!("2026-10-26T12:00:00Z");
    object["metadata"]["deletionGracePeriodSeconds"] = json!(30);
    let found = analyzed_pod(&object);
    assert_eq!(ids(&found), vec!["pod/terminating"]);
    assert_eq!(
        source(&found[0], "metadata.deletionGracePeriodSeconds"),
        "30"
    );
    // Only 64 containers are read.
    let many: Vec<Value> = (0..100)
        .map(|n| {
            json!({"name": format!("c{n}"), "restartCount": 1, "ready": true,
            "state": {"running": {}}})
        })
        .collect();
    assert_eq!(
        analyzed_pod(&pod(json!({"containerStatuses": many}))).len(),
        64
    );
}

fn node(conditions: Value, spec: Value) -> Value {
    json!({"apiVersion": "v1", "kind": "Node", "metadata": {"name": "node-1", "uid": "n1"},
        "spec": spec, "status": {"conditions": conditions}})
}

#[test]
fn a_node_reports_what_its_conditions_say_and_nothing_when_they_are_good() {
    let good = node(
        json!([
            {"type": "Ready", "status": "True"},
            {"type": "MemoryPressure", "status": "False"},
            {"type": "DiskPressure", "status": "False"},
            {"type": "PIDPressure", "status": "False"},
            {"type": "NetworkUnavailable", "status": "False"}]),
        json!({}),
    );
    assert!(analyze(Kind::Nodes, &good, &[]).0.is_empty());
    let bad = node(
        json!([
            {"type": "Ready", "status": "False", "reason": "KubeletNotReady", "message": "PLEG is not healthy"},
            {"type": "MemoryPressure", "status": "True", "reason": "KubeletHasInsufficientMemory"},
            {"type": "DiskPressure", "status": "True"},
            {"type": "PIDPressure", "status": "True"},
            {"type": "NetworkUnavailable", "status": "True"}]),
        json!({}),
    );
    let (found, truncated) = analyze(Kind::Nodes, &bad, &[]);
    assert!(!truncated);
    assert_eq!(found.len(), 5);
    let ready = find(&found, "node/condition/Ready");
    assert_eq!(ready.severity, Severity::Error);
    assert_eq!(
        source(ready, "status.conditions[Ready].message"),
        "PLEG is not healthy"
    );
    for kind in [
        "Ready",
        "MemoryPressure",
        "DiskPressure",
        "PIDPressure",
        "NetworkUnavailable",
    ] {
        assert_eq!(
            find(&found, &format!("node/condition/{kind}"))
                .hypotheses
                .len(),
            1,
            "{kind}"
        );
    }
    let unknown = analyze(
        Kind::Nodes,
        &node(
            json!([{"type": "Ready", "status": "Unknown", "reason": "NodeStatusUnknown"}]),
            json!({}),
        ),
        &[],
    )
    .0;
    assert_eq!(unknown[0].severity, Severity::Warning);
}

#[test]
fn a_node_cordon_and_blocking_taints_are_information_and_other_taints_are_ignored() {
    let object = node(
        json!([]),
        json!({"unschedulable": true, "taints": [
            {"key": "node.kubernetes.io/unreachable", "effect": "NoExecute"},
            {"key": "dedicated", "value": "gpu", "effect": "NoSchedule"},
            {"key": "soft", "effect": "PreferNoSchedule"},
            {"effect": "NoSchedule"}]}),
    );
    let found = analyze(Kind::Nodes, &object, &[]).0;
    assert_eq!(
        ids(&found),
        vec![
            "node/cordoned",
            "node/taint/node.kubernetes.io/unreachable/NoExecute",
            "node/taint/dedicated/NoSchedule"
        ]
    );
    assert!(
        found
            .iter()
            .all(|o| o.severity == Severity::Info && o.hypotheses.is_empty())
    );
    let taints: Vec<Value> = (0..30)
        .map(|n| json!({"key": format!("k{n}"), "effect": "NoSchedule"}))
        .collect();
    assert_eq!(
        analyze(
            Kind::Nodes,
            &node(json!([]), json!({"taints": taints})),
            &[]
        )
        .0
        .len(),
        10
    );
}

fn workload(kind: &str, spec: Value, status: Value) -> Value {
    json!({"apiVersion": "apps/v1", "kind": kind, "metadata": {"name": "web", "uid": "w1"},
        "spec": spec, "status": status})
}

#[test]
fn a_deployment_that_cannot_progress_says_which_condition_and_how_many_replicas_are_ready() {
    let object = workload(
        "Deployment",
        json!({"replicas": 3}),
        json!({"readyReplicas": 1, "availableReplicas": 1, "unavailableReplicas": 2, "replicas": 3,
            "conditions": [
                {"type": "Available", "status": "False", "reason": "MinimumReplicasUnavailable"},
                {"type": "Progressing", "status": "False", "reason": "ProgressDeadlineExceeded",
                 "message": "ReplicaSet \"web-abc\" has timed out progressing."},
                {"type": "ReplicaFailure", "status": "True", "reason": "FailedCreate",
                 "message": "exceeded quota"}]}),
    );
    let (found, _) = analyze(Kind::Deployments, &object, &[]);
    assert_eq!(found.len(), 4);
    let progressing = find(&found, "workload/condition/Progressing");
    assert_eq!(progressing.severity, Severity::Error);
    assert_eq!(progressing.hypotheses.len(), 1);
    assert!(progressing.hypotheses[0].check.contains("Relações"));
    assert_eq!(
        source(progressing, "status.conditions[Progressing].reason"),
        "ProgressDeadlineExceeded"
    );
    // Available False without a catalogued reason keeps the evidence and no hypothesis.
    assert!(
        find(&found, "workload/condition/Available")
            .hypotheses
            .is_empty()
    );
    assert_eq!(
        find(&found, "workload/condition/ReplicaFailure")
            .hypotheses
            .len(),
        1
    );
    let replicas = find(&found, "workload/replicas");
    assert_eq!(
        replicas.summary,
        "Há 1 réplica(s) pronta(s) de 3 desejada(s)."
    );
    assert_eq!(source(replicas, "spec.replicas"), "3");
    assert_eq!(source(replicas, "status.unavailableReplicas"), "2");
}

#[test]
fn healthy_scaled_to_zero_and_default_replica_workloads_are_judged_correctly() {
    let healthy = workload(
        "Deployment",
        json!({"replicas": 2}),
        json!({"readyReplicas": 2,
            "conditions": [{"type": "Available", "status": "True"}, {"type": "Progressing", "status": "True"}]}),
    );
    assert!(analyze(Kind::Deployments, &healthy, &[]).0.is_empty());
    let zero = workload("Deployment", json!({"replicas": 0}), json!({}));
    assert!(analyze(Kind::Deployments, &zero, &[]).0.is_empty());
    // `replicas` omitted means one, and no ready replica is observed as zero of one.
    let default = workload("StatefulSet", json!({}), json!({}));
    let found = analyze(Kind::Statefulsets, &default, &[]).0;
    assert_eq!(
        found[0].summary,
        "Há 0 réplica(s) pronta(s) de 1 desejada(s)."
    );
    let replicaset = workload(
        "ReplicaSet",
        json!({"replicas": 1}),
        json!({"readyReplicas": 1, "conditions": [{"type": "ReplicaFailure", "status": "True", "reason": "FailedCreate"}]}),
    );
    assert_eq!(
        ids(&analyze(Kind::Replicasets, &replicaset, &[]).0),
        vec!["workload/condition/ReplicaFailure"]
    );
    let unknown = workload(
        "Deployment",
        json!({"replicas": 1}),
        json!({"readyReplicas": 1, "conditions": [{"type": "Available", "status": "Unknown"}]}),
    );
    assert_eq!(
        analyze(Kind::Deployments, &unknown, &[]).0[0].severity,
        Severity::Warning
    );
}

#[test]
fn daemon_sets_and_jobs_report_their_own_counts_and_conditions() {
    let daemon = workload(
        "DaemonSet",
        json!({}),
        json!({"desiredNumberScheduled": 5, "numberReady": 3, "numberMisscheduled": 1, "numberUnavailable": 2}),
    );
    let (found, _) = analyze(Kind::Daemonsets, &daemon, &[]);
    assert_eq!(
        ids(&found),
        vec!["workload/replicas", "workload/misscheduled"]
    );
    assert_eq!(
        found[0].summary,
        "Há 3 Pod(s) pronto(s) de 5 desejado(s) nos nodes."
    );
    assert_eq!(source(&found[0], "status.numberUnavailable"), "2");
    let fine = workload(
        "DaemonSet",
        json!({}),
        json!({"desiredNumberScheduled": 2, "numberReady": 2}),
    );
    assert!(analyze(Kind::Daemonsets, &fine, &[]).0.is_empty());

    let job = json!({"apiVersion": "batch/v1", "kind": "Job", "metadata": {"name": "j", "uid": "j1"},
        "spec": {"backoffLimit": 2},
        "status": {"failed": 3, "active": 0, "succeeded": 0,
            "conditions": [{"type": "Failed", "status": "True", "reason": "BackoffLimitExceeded",
                "message": "Job has reached the specified backoff limit"}]}});
    let (found, _) = analyze(Kind::Jobs, &job, &[]);
    assert_eq!(
        ids(&found),
        vec!["workload/condition/Failed", "workload/failed-pods"]
    );
    assert_eq!(found[0].severity, Severity::Error);
    assert!(found[0].hypotheses[0].text.contains("backoffLimit"));
    assert_eq!(source(&found[1], "spec.backoffLimit"), "2");
    let ok = json!({"kind": "Job", "status": {"succeeded": 1,
        "conditions": [{"type": "Complete", "status": "True"}]}});
    assert!(analyze(Kind::Jobs, &ok, &[]).0.is_empty());
    let deadline = json!({"kind": "Job", "status": {"conditions": [
        {"type": "Failed", "status": "True", "reason": "DeadlineExceeded"}]}});
    assert_eq!(analyze(Kind::Jobs, &deadline, &[]).0[0].hypotheses.len(), 1);
}

fn event(kind: &str, reason: &str, count: u64, stamp: &str, message: &str) -> Value {
    json!({"type": kind, "reason": reason, "count": count, "lastTimestamp": stamp,
        "message": message, "source": {"component": "kubelet"}})
}

#[test]
fn warning_events_are_grouped_by_reason_with_the_latest_message_and_normal_ones_are_ignored() {
    let list = vec![
        event(
            "Warning",
            "BackOff",
            3,
            "2026-10-26T12:00:00Z",
            "Back-off restarting failed container",
        ),
        event(
            "Warning",
            "BackOff",
            4,
            "2026-10-26T12:05:00Z",
            "Back-off again",
        ),
        event("Warning", "BackOff", 1, "2026-10-26T11:00:00Z", "older"),
        event("Normal", "Pulled", 9, "2026-10-26T12:00:00Z", "pulled"),
        event(
            "Warning",
            "Unhealthy",
            2,
            "2026-10-26T12:01:00Z",
            "Readiness probe failed",
        ),
        event("Warning", "Mystery", 1, "2026-10-26T12:02:00Z", "something"),
        event("Warning", "bad reason!", 1, "2026-10-26T12:02:00Z", "x"),
        event("Warning", "", 1, "2026-10-26T12:02:00Z", "x"),
        json!({"reason": "NoType"}),
    ];
    let (found, _) = analyze(Kind::Pods, &pod(json!({"phase": "Running"})), &list);
    assert_eq!(
        ids(&found),
        vec!["event/BackOff", "event/Unhealthy", "event/Mystery"]
    );
    let backoff = find(&found, "event/BackOff");
    assert_eq!(backoff.severity, Severity::Warning);
    assert_eq!(source(backoff, "event.count (soma)"), "8");
    assert_eq!(
        source(backoff, "event.message (mais recente)"),
        "Back-off again"
    );
    assert_eq!(
        source(backoff, "event.lastTimestamp (mais recente)"),
        "2026-10-26T12:05:00Z"
    );
    assert_eq!(source(backoff, "event.source.component"), "kubelet");
    assert_eq!(backoff.hypotheses.len(), 1);
    assert!(find(&found, "event/Mystery").hypotheses.is_empty());
    // No more than twenty reasons, and a missing count is one occurrence.
    let many: Vec<Value> = (0..40)
        .map(|n| json!({"type": "Warning", "reason": format!("R{n}")}))
        .collect();
    let (found, _) = analyze(Kind::Nodes, &node(json!([]), json!({})), &many);
    assert_eq!(found.len(), MAX_EVENT_REASONS);
    assert_eq!(source(&found[0], "event.count (soma)"), "1");
}

#[test]
fn observations_come_errors_first_and_are_capped() {
    let list = vec![event("Warning", "BackOff", 1, "2026-10-26T12:00:00Z", "x")];
    let object = pod(json!({
        "phase": "Pending",
        "containerStatuses": [{"name": "app", "restartCount": 1, "state": {"waiting": {"reason": "ErrImagePull"}}}]
    }));
    let (found, _) = analyze(Kind::Pods, &object, &list);
    let severities: Vec<Severity> = found.iter().map(|o| o.severity).collect();
    assert_eq!(severities[0], Severity::Error);
    assert!(severities.windows(2).all(|pair| {
        let rank = |s: &Severity| match s {
            Severity::Error => 0,
            Severity::Warning => 1,
            Severity::Info => 2,
        };
        rank(&pair[0]) <= rank(&pair[1])
    }));
    // More than a hundred would be cut and flagged (64 containers x 3 groups can exceed it).
    let statuses: Vec<Value> = (0..64)
        .map(|n| json!({"name": format!("c{n}"), "restartCount": 2, "state": {"waiting": {"reason": "ErrImagePull"}}}))
        .collect();
    let object = pod(json!({
        "containerStatuses": statuses.clone(),
        "initContainerStatuses": statuses
    }));
    let (found, truncated) = analyze(Kind::Pods, &object, &[]);
    assert_eq!(found.len(), MAX_OBSERVATIONS);
    assert!(truncated);
}

#[test]
fn every_hypothesis_is_hedged_catalogued_and_points_to_something_to_check() {
    let keys = [
        "waiting:CrashLoopBackOff",
        "waiting:ImagePullBackOff",
        "waiting:ErrImagePull",
        "waiting:InvalidImageName",
        "waiting:CreateContainerConfigError",
        "waiting:CreateContainerError",
        "waiting:RunContainerError",
        "terminated:OOMKilled",
        "pod:Evicted",
        "cond:PodScheduled:Unschedulable",
        "ready-probe",
        "event:BackOff",
        "event:Unhealthy",
        "event:FailedScheduling",
        "event:FailedMount",
        "event:FailedAttachVolume",
        "event:FailedCreate",
        "event:Evicted",
        "event:NodeNotReady",
        "node:Ready",
        "node:MemoryPressure",
        "node:DiskPressure",
        "node:PIDPressure",
        "node:NetworkUnavailable",
        "workload:ProgressDeadlineExceeded",
        "workload:ReplicaFailure",
        "workload:BackoffLimitExceeded",
        "workload:DeadlineExceeded",
        "workload:replicas-short",
    ];
    for key in keys {
        let list = hypotheses(key);
        assert!(!list.is_empty(), "{key}");
        for item in list {
            // A possibility, never a verdict.
            assert!(
                item.text.contains("pode") || item.text.contains("podem"),
                "{key}: {}",
                item.text
            );
            assert!(!item.check.is_empty(), "{key}");
            assert!(
                item.text.ends_with('.') && item.check.ends_with('.'),
                "{key}"
            );
        }
    }
    for key in [
        "",
        "waiting:Unknown",
        "terminated:Error",
        "pod:Failed",
        "event:Normal",
        "x",
    ] {
        assert!(hypotheses(key).is_empty(), "{key}");
    }
}

#[test]
fn the_wire_shape_is_camel_case_with_lowercase_severities_and_lists_what_was_analyzed() {
    let (observations, truncated) = analyze(
        Kind::Pods,
        &pod(json!({"phase": "Failed", "reason": "Evicted"})),
        &[],
    );
    let problems = Problems {
        reference: pod_ref(),
        kind: "Pod".into(),
        observations,
        truncated,
        analyzed: analyzed(Kind::Pods),
        events_error: None,
        events_partial: true,
    };
    let json = serde_json::to_value(&problems).unwrap();
    assert_eq!(json["observations"][0]["severity"], "error");
    assert_eq!(json["observations"][0]["id"], "pod/phase");
    assert_eq!(
        json["observations"][0]["evidence"][0]["source"],
        "status.phase"
    );
    assert!(json["observations"][0]["hypotheses"][0]["check"].is_string());
    assert_eq!(json["eventsPartial"], true);
    assert_eq!(json["eventsError"], Value::Null);
    assert_eq!(json["truncated"], false);
    assert!(json["analyzed"].as_array().unwrap().len() >= 4);
    for kind in [
        Kind::Pods,
        Kind::Nodes,
        Kind::Deployments,
        Kind::Replicasets,
        Kind::Statefulsets,
        Kind::Daemonsets,
        Kind::Jobs,
    ] {
        assert!(supported(kind));
        assert!(analyzed(kind).last().unwrap().contains("Warning"));
    }
    for kind in [
        Kind::Services,
        Kind::Secrets,
        Kind::Configmaps,
        Kind::Cronjobs,
        Kind::Events,
    ] {
        assert!(!supported(kind));
    }
}

#[test]
fn unsupported_kinds_are_refused_before_any_request() {
    let cache = ClientCache::default();
    for resource in ["services", "secrets", "configmaps"] {
        let mut reference = pod_ref();
        reference.resource = resource.into();
        let error = tauri::async_runtime::block_on(load(&cache, reference)).unwrap_err();
        assert!(
            error.starts_with("O painel de problemas está disponível"),
            "{resource}"
        );
    }
}
