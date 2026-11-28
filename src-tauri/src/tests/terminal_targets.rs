use super::*;
use serde_json::json;

fn owners(uids: &[&str]) -> Vec<String> {
    uids.iter().map(|uid| uid.to_string()).collect()
}

fn pod(name: &str, created: &str, owner: &str, controller: bool) -> Value {
    json!({"metadata": {"name": name, "uid": format!("uid-{name}"), "creationTimestamp": created,
            "ownerReferences": [{"uid": owner, "controller": controller}]},
        "spec": {"containers": [{"name": "app"}, {"name": "side"}]},
        "status": {"phase": "Running",
            "conditions": [{"type": "Ready", "status": "True"}],
            "containerStatuses": [
                {"name": "app", "state": {"running": {}}},
                {"name": "side", "state": {"running": {}}}]}})
}

fn chosen(pods: &[Value], owners_: &[&str], container: Option<&str>) -> Option<String> {
    select_pod(pods, &owners(owners_), container).map(|found| found.name)
}

#[test]
fn only_pods_the_owner_controls_by_uid_are_candidates() {
    let pods = [
        pod("web-1", "2026-11-01T09:00:00Z", "other", true),
        pod("web-2", "2026-11-01T10:00:00Z", "mine", false),
        pod("web-3", "2026-11-01T11:00:00Z", "mine", true),
    ];
    // The older Pods look the same and are as ready, but one is another owner's and one only
    // lists the owner without being its controller.
    assert_eq!(chosen(&pods, &["mine"], None).as_deref(), Some("web-3"));
    assert_eq!(chosen(&pods, &["nobody"], None), None);
    assert_eq!(chosen(&pods, &[], None), None);
    let mut orphan = pod("web-0", "2026-10-01T09:00:00Z", "mine", true);
    orphan["metadata"]["ownerReferences"] = json!([]);
    assert_eq!(chosen(&[orphan], &["mine"], None), None);
    let mut none = pod("web-0", "2026-10-01T09:00:00Z", "mine", true);
    none["metadata"]
        .as_object_mut()
        .unwrap()
        .remove("ownerReferences");
    assert_eq!(chosen(&[none], &["mine"], None), None);
}

#[test]
fn the_choice_is_repeatable_oldest_ready_pod_then_name() {
    let mut pods = vec![
        pod("b", "2026-11-01T09:00:00Z", "mine", true),
        pod("c", "2026-11-01T08:00:00Z", "mine", true),
        pod("a", "2026-11-01T09:00:00Z", "mine", true),
    ];
    assert_eq!(chosen(&pods, &["mine"], None).as_deref(), Some("c"));
    pods.reverse();
    assert_eq!(chosen(&pods, &["mine"], None).as_deref(), Some("c"));
    pods.retain(|pod| pod["metadata"]["name"] != "c");
    assert_eq!(chosen(&pods, &["mine"], None).as_deref(), Some("a"));
    // The Pod of any of the owners counts (the active ReplicaSets of a Deployment).
    let more = [
        pod("x", "2026-11-01T07:00:00Z", "second", true),
        pod("y", "2026-11-01T09:00:00Z", "first", true),
    ];
    assert_eq!(
        chosen(&more, &["first", "second"], None).as_deref(),
        Some("x")
    );
}

#[test]
fn a_pod_is_ready_only_when_running_not_deleted_and_reporting_ready() {
    let mut cases = vec![];
    let mut pending = pod("p", "2026-11-01T09:00:00Z", "mine", true);
    pending["status"]["phase"] = json!("Pending");
    cases.push(pending);
    let mut finished = pod("p", "2026-11-01T09:00:00Z", "mine", true);
    finished["status"]["phase"] = json!("Succeeded");
    cases.push(finished);
    let mut deleting = pod("p", "2026-11-01T09:00:00Z", "mine", true);
    deleting["metadata"]["deletionTimestamp"] = json!("2026-11-01T09:30:00Z");
    cases.push(deleting);
    let mut not_ready = pod("p", "2026-11-01T09:00:00Z", "mine", true);
    not_ready["status"]["conditions"] = json!([{"type": "Ready", "status": "False"}]);
    cases.push(not_ready);
    let mut unknown = pod("p", "2026-11-01T09:00:00Z", "mine", true);
    unknown["status"]["conditions"] = json!([{"type": "Ready", "status": "Unknown"}]);
    cases.push(unknown);
    let mut other = pod("p", "2026-11-01T09:00:00Z", "mine", true);
    other["status"]["conditions"] = json!([{"type": "ContainersReady", "status": "True"}]);
    cases.push(other);
    let mut bare = pod("p", "2026-11-01T09:00:00Z", "mine", true);
    bare["status"].as_object_mut().unwrap().remove("conditions");
    cases.push(bare);
    let mut windows = pod("p", "2026-11-01T09:00:00Z", "mine", true);
    windows["spec"]["os"] = json!({"name": "windows"});
    cases.push(windows);
    for case in cases {
        assert_eq!(
            chosen(std::slice::from_ref(&case), &["mine"], None),
            None,
            "{case}"
        );
    }
    assert!(
        chosen(
            &[pod("p", "2026-11-01T09:00:00Z", "mine", true)],
            &["mine"],
            None
        )
        .is_some()
    );
}

#[test]
fn the_container_is_the_one_asked_for_the_declared_default_or_the_first() {
    let plain = pod("p", "2026-11-01T09:00:00Z", "mine", true);
    let container = |pod: &Value, asked: Option<&str>| {
        select_pod(std::slice::from_ref(pod), &owners(&["mine"]), asked)
            .map(|found| found.container)
    };
    assert_eq!(container(&plain, None).as_deref(), Some("app"));
    assert_eq!(container(&plain, Some("side")).as_deref(), Some("side"));
    assert_eq!(container(&plain, Some("ghost")), None);
    // An init container is not a choice here: it only runs for a moment.
    assert_eq!(container(&plain, Some("setup")), None);
    let mut annotated = plain.clone();
    annotated["metadata"]["annotations"] =
        json!({"kubectl.kubernetes.io/default-container": "side"});
    assert_eq!(container(&annotated, None).as_deref(), Some("side"));
    // A default that names no container of the Pod is ignored.
    annotated["metadata"]["annotations"] =
        json!({"kubectl.kubernetes.io/default-container": "ghost"});
    assert_eq!(container(&annotated, None).as_deref(), Some("app"));
    // A container that is not running cannot be entered, so that Pod is not offered.
    let mut crashing = plain.clone();
    crashing["status"]["containerStatuses"][1]["state"] =
        json!({"waiting": {"reason": "CrashLoopBackOff"}});
    assert_eq!(container(&crashing, Some("side")), None);
    assert_eq!(container(&crashing, Some("app")).as_deref(), Some("app"));
}

#[test]
fn names_and_uids_that_are_not_plain_never_become_a_target() {
    for (name, uid) in [
        ("bad name", "uid-1"),
        ("../x", "uid-1"),
        ("ok", "uid 1"),
        ("ok", ""),
    ] {
        let mut odd = pod("p", "2026-11-01T09:00:00Z", "mine", true);
        odd["metadata"]["name"] = json!(name);
        odd["metadata"]["uid"] = json!(uid);
        assert_eq!(chosen(&[odd], &["mine"], None), None, "{name:?} {uid:?}");
    }
}

#[test]
fn a_replica_set_counts_only_when_the_deployment_controls_it_and_wants_pods() {
    let set = |replicas: Option<u64>, owner: &str, controller: bool| {
        let mut set = json!({"metadata": {"uid": "rs-1",
            "ownerReferences": [{"uid": owner, "controller": controller}]}, "spec": {}});
        if let Some(replicas) = replicas {
            set["spec"]["replicas"] = json!(replicas);
        }
        set
    };
    assert_eq!(
        active_set(&set(Some(2), "dep", true), "dep").as_deref(),
        Some("rs-1")
    );
    // Unset means one; zero means an old revision.
    assert_eq!(
        active_set(&set(None, "dep", true), "dep").as_deref(),
        Some("rs-1")
    );
    assert_eq!(active_set(&set(Some(0), "dep", true), "dep"), None);
    assert_eq!(active_set(&set(Some(2), "other", true), "dep"), None);
    assert_eq!(active_set(&set(Some(2), "dep", false), "dep"), None);
    let mut odd = set(Some(2), "dep", true);
    odd["metadata"]["uid"] = json!("not a uid");
    assert_eq!(active_set(&odd, "dep"), None);
}
