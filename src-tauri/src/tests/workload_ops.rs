use super::*;
use serde_json::json;

fn state(kind: Kind, object: Value) -> (&'static str, String) {
    let status = rollout(kind, &object);
    (status.state, status.summary)
}

#[test]
fn unix_times_are_written_as_utc_rfc3339() {
    assert_eq!(rfc3339(0), "1970-01-01T00:00:00Z");
    assert_eq!(rfc3339(1_700_000_000), "2023-11-14T22:13:20Z");
    assert_eq!(rfc3339(951_782_400), "2000-02-29T00:00:00Z");
    assert_eq!(rfc3339(951_868_799), "2000-02-29T23:59:59Z");
    assert_eq!(rfc3339(951_868_800), "2000-03-01T00:00:00Z");
    // 1900 was not a leap year in the proleptic calendar and 2100 will not be.
    assert_eq!(rfc3339(4_107_542_400), "2100-03-01T00:00:00Z");
    assert_eq!(rfc3339(1_709_164_800), "2024-02-29T00:00:00Z");
    assert_eq!(rfc3339(1_735_689_599), "2024-12-31T23:59:59Z");
    assert_eq!(rfc3339(1_735_689_600), "2025-01-01T00:00:00Z");
}

#[test]
fn a_deployment_rollout_follows_kubectls_rules() {
    let base = |status: Value| json!({"metadata": {"generation": 3}, "spec": {"replicas": 3}, "status": status});
    let done = json!({"observedGeneration": 3, "replicas": 3, "updatedReplicas": 3,
        "readyReplicas": 3, "availableReplicas": 3});
    assert_eq!(
        state(Kind::Deployments, base(done.clone())),
        ("complete", "Rollout concluído.".into())
    );
    // The controller has not seen the change yet.
    let mut behind = done.clone();
    behind["observedGeneration"] = json!(2);
    assert_eq!(state(Kind::Deployments, base(behind)).0, "progressing");
    let mut updating = done.clone();
    updating["updatedReplicas"] = json!(1);
    let (kind, summary) = state(Kind::Deployments, base(updating));
    assert_eq!(
        (kind, summary.as_str()),
        ("progressing", "1 de 3 réplicas atualizadas.")
    );
    let mut old = done.clone();
    old["replicas"] = json!(4);
    assert!(
        state(Kind::Deployments, base(old))
            .1
            .contains("1 réplica(s) antiga(s)")
    );
    let mut unavailable = done.clone();
    unavailable["availableReplicas"] = json!(2);
    assert_eq!(
        state(Kind::Deployments, base(unavailable)).1,
        "2 de 3 réplicas disponíveis."
    );
    // A deadline that passed is a failure, with the controller's words.
    let mut failed = done.clone();
    failed["conditions"] = json!([{"type": "Progressing", "status": "False",
        "reason": "ProgressDeadlineExceeded", "message": "ReplicaSet \"web-1\" has timed out progressing."}]);
    let (kind, summary) = state(Kind::Deployments, base(failed));
    assert_eq!(kind, "failed");
    assert!(summary.contains("timed out progressing"));
    // Paused wins over everything else.
    let mut paused = base(done);
    paused["spec"]["paused"] = json!(true);
    assert_eq!(state(Kind::Deployments, paused).0, "paused");
}

#[test]
fn a_scale_down_to_zero_is_complete_when_nothing_is_left() {
    let zero = json!({"metadata": {"generation": 2}, "spec": {"replicas": 0},
        "status": {"observedGeneration": 2}});
    assert_eq!(state(Kind::Deployments, zero).0, "complete");
    let leftover = json!({"metadata": {"generation": 2}, "spec": {"replicas": 0},
        "status": {"observedGeneration": 2, "replicas": 2, "updatedReplicas": 0}});
    assert_eq!(state(Kind::Deployments, leftover).0, "progressing");
}

#[test]
fn statefulset_daemonset_and_replicaset_rollouts() {
    let sts = |status: Value| json!({"metadata": {"generation": 1}, "spec": {"replicas": 2}, "status": status});
    let done = json!({"observedGeneration": 1, "readyReplicas": 2, "updatedReplicas": 2,
        "currentRevision": "web-2", "updateRevision": "web-2"});
    assert_eq!(state(Kind::Statefulsets, sts(done.clone())).0, "complete");
    let mut pending = done.clone();
    pending["updateRevision"] = json!("web-3");
    assert_eq!(
        state(Kind::Statefulsets, sts(pending)).1,
        "Atualizando as réplicas para a nova revisão."
    );
    let mut unready = done.clone();
    unready["readyReplicas"] = json!(1);
    assert_eq!(
        state(Kind::Statefulsets, sts(unready)).1,
        "1 de 2 réplicas prontas."
    );
    let mut on_delete = sts(done);
    on_delete["spec"]["updateStrategy"] = json!({"type": "OnDelete"});
    assert_eq!(state(Kind::Statefulsets, on_delete).0, "unknown");

    let ds = |status: Value| json!({"metadata": {"generation": 1}, "status": status});
    let ok = json!({"observedGeneration": 1, "desiredNumberScheduled": 3, "updatedNumberScheduled": 3,
        "numberReady": 3, "numberAvailable": 3});
    assert_eq!(state(Kind::Daemonsets, ds(ok.clone())).0, "complete");
    let mut partial = ok.clone();
    partial["updatedNumberScheduled"] = json!(1);
    assert_eq!(
        state(Kind::Daemonsets, ds(partial)).1,
        "1 de 3 nós atualizados."
    );
    let mut slow = ok;
    slow["numberAvailable"] = json!(2);
    assert_eq!(state(Kind::Daemonsets, ds(slow)).1, "2 de 3 disponíveis.");

    let rs = |status: Value| json!({"metadata": {"generation": 1}, "spec": {"replicas": 2}, "status": status});
    assert_eq!(
        state(
            Kind::Replicasets,
            rs(json!({"replicas": 2, "readyReplicas": 2}))
        )
        .0,
        "complete"
    );
    assert_eq!(
        state(
            Kind::Replicasets,
            rs(json!({"replicas": 2, "readyReplicas": 1}))
        )
        .0,
        "progressing"
    );
    let failed = rs(json!({"replicas": 1, "readyReplicas": 1, "conditions": [
        {"type": "ReplicaFailure", "status": "True", "reason": "FailedCreate", "message": "exceeded quota"}]}));
    let (kind, summary) = state(Kind::Replicasets, failed);
    assert_eq!(kind, "failed");
    assert!(summary.contains("exceeded quota"));
}

#[test]
fn the_conditions_come_along_bounded_and_clean() {
    let conditions: Vec<Value> = (0..40)
        .map(|n| json!({"type": format!("T{n}"), "status": "True", "message": "a\u{7}b"}))
        .collect();
    let object = json!({"metadata": {"generation": 1}, "spec": {"replicas": 1},
        "status": {"observedGeneration": 1, "replicas": 1, "updatedReplicas": 1, "availableReplicas": 1,
            "conditions": conditions}});
    let status = rollout(Kind::Deployments, &object);
    assert_eq!(status.conditions.len(), 20);
    assert_eq!(status.conditions[0].message.as_deref(), Some("a b"));
    // An entry without a type or status is dropped.
    let broken = json!({"metadata": {}, "spec": {"replicas": 1}, "status": {"conditions": [{"status": "True"}, {"type": "X"}]}});
    assert!(rollout(Kind::Deployments, &broken).conditions.is_empty());
}

#[test]
fn a_malformed_object_never_panics_and_is_not_called_complete_by_accident() {
    for object in [
        json!({}),
        json!({"status": 5}),
        json!({"spec": {"replicas": "x"}, "status": {"conditions": 3}}),
    ] {
        let status = rollout(Kind::Deployments, &object);
        assert!(["complete", "progressing"].contains(&status.state));
    }
    // A missing status for a workload that wants replicas is progressing, not complete.
    let wants = json!({"metadata": {"generation": 1}, "spec": {"replicas": 3}});
    assert_eq!(rollout(Kind::Deployments, &wants).state, "progressing");
}

#[test]
fn only_workloads_that_can_do_it_are_offered_each_operation() {
    assert!(
        scalable(Kind::Deployments) && scalable(Kind::Statefulsets) && scalable(Kind::Replicasets)
    );
    assert!(!scalable(Kind::Daemonsets) && !scalable(Kind::Pods) && !scalable(Kind::Jobs));
    assert!(
        restartable(Kind::Deployments)
            && restartable(Kind::Statefulsets)
            && restartable(Kind::Daemonsets)
    );
    assert!(
        !restartable(Kind::Replicasets) && !restartable(Kind::Pods) && !restartable(Kind::Cronjobs)
    );
}

#[test]
fn a_job_is_followed_by_its_executions_and_conditions() {
    let job = |spec: Value, status: Value| json!({"metadata": {"generation": 1}, "spec": spec, "status": status});
    let running = rollout(
        Kind::Jobs,
        &job(
            json!({"completions": 3}),
            json!({"succeeded": 1, "active": 2, "failed": 1}),
        ),
    );
    assert_eq!(running.subject, "job");
    assert_eq!(running.state, "progressing");
    assert_eq!(
        running.summary,
        "1 de 3 concluída(s), 2 ativa(s), 1 falha(s)."
    );
    assert_eq!(
        (
            running.desired,
            running.updated,
            running.ready,
            running.available
        ),
        (Some(3), Some(1), Some(2), Some(1))
    );
    // Completions default to one; succeeded alone is enough before the condition arrives.
    assert_eq!(
        rollout(Kind::Jobs, &job(json!({}), json!({"succeeded": 1}))).state,
        "complete"
    );
    assert_eq!(
        rollout(Kind::Jobs, &job(json!({}), json!({"active": 1}))).state,
        "progressing"
    );
    assert_eq!(
        rollout(Kind::Jobs, &job(json!({}), json!({}))).state,
        "progressing"
    );
    let done = rollout(
        Kind::Jobs,
        &job(
            json!({"completions": 2}),
            json!({"succeeded": 2, "conditions": [{"type": "Complete", "status": "True"}]}),
        ),
    );
    assert_eq!(done.state, "complete");
    assert_eq!(done.summary, "Concluído: 2 de 2 execução(ões) com sucesso.");
    // A failure wins, with the controller's words; a condition that is not True does not count.
    let failed = rollout(
        Kind::Jobs,
        &job(
            json!({}),
            json!({"failed": 4, "conditions": [
            {"type": "Failed", "status": "True", "reason": "BackoffLimitExceeded", "message": "Job has reached the specified backoff limit"}]}),
        ),
    );
    assert_eq!(failed.state, "failed");
    assert!(failed.summary.contains("backoff limit"));
    let not_yet = rollout(
        Kind::Jobs,
        &job(
            json!({}),
            json!({"conditions": [{"type": "Failed", "status": "False"}]}),
        ),
    );
    assert_eq!(not_yet.state, "progressing");
    assert_eq!(
        rollout(Kind::Jobs, &job(json!({"suspend": true}), json!({}))).state,
        "paused"
    );
    // A workload is a rollout, not a job.
    assert_eq!(rollout(Kind::Deployments, &json!({})).subject, "rollout");
}
