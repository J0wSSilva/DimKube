//! Rollback over a real loopback transport: which requests leave, what is replaced, and what each
//! answer becomes.
use super::resource_apply_transport::{Reply, WriteServer, reply, status};
use super::*;
use resource_apply::{ApplyOutcome, Writes};
use resources::ResourceRef;
use serde_json::json;

const DEPLOYMENT: &str = "/apis/apps/v1/namespaces/team-a/deployments/web";

fn target(id: String) -> ResourceRef {
    ResourceRef {
        connection_id: id,
        group: "apps".into(),
        version: "v1".into(),
        resource: "deployments".into(),
        namespace: Some("team-a".into()),
        name: "web".into(),
        uid: "uid-1".into(),
    }
}

fn template(image: &str, hash: bool) -> Value {
    let mut labels = json!({"app": "web"});
    if hash {
        labels["pod-template-hash"] = json!("abc");
    }
    json!({"metadata": {"labels": labels}, "spec": {"containers": [{"name": "web", "image": image}]}})
}

fn live(image: &str, revision: &str) -> Value {
    json!({"apiVersion": "apps/v1", "kind": "Deployment",
        "metadata": {"name": "web", "namespace": "team-a", "uid": "uid-1", "resourceVersion": "100",
            "annotations": {"deployment.kubernetes.io/revision": revision},
            "managedFields": [{"manager": "kubectl"}]},
        "spec": {"replicas": 3, "template": template(image, false)},
        "status": {"replicas": 3}})
}

fn replica_set(
    name: &str,
    revision: &str,
    image: &str,
    owner_uid: &str,
    controller: bool,
) -> Value {
    json!({"metadata": {"name": name, "annotations": {"deployment.kubernetes.io/revision": revision},
            "ownerReferences": [{"apiVersion": "apps/v1", "kind": "Deployment", "name": "web",
                "uid": owner_uid, "controller": controller}]},
        "spec": {"replicas": 0, "template": template(image, true)}})
}

fn sets(items: Vec<Value>) -> Reply {
    reply(
        200,
        json!({"apiVersion": "apps/v1", "kind": "ReplicaSetList", "metadata": {}, "items": items}),
    )
}

struct Cluster {
    live: Value,
    sets: Reply,
    put: Reply,
}

fn cluster() -> Cluster {
    Cluster {
        live: live("web:3", "3"),
        sets: sets(vec![
            replica_set("web-1", "1", "web:1", "uid-1", true),
            replica_set("web-2", "2", "web:2", "uid-1", true),
            replica_set("web-3", "3", "web:3", "uid-1", true),
        ]),
        put: reply(
            200,
            json!({"apiVersion": "apps/v1", "kind": "Deployment",
                "metadata": {"name": "web", "namespace": "team-a", "uid": "uid-1", "resourceVersion": "101"}}),
        ),
    }
}

fn serve(cluster: Cluster) -> WriteServer {
    WriteServer::start(move |request| match (request.method(), request.target()) {
        ("GET", target) if target.starts_with(DEPLOYMENT) => reply(200, &cluster.live),
        ("GET", target) if target.contains("/replicasets") => cluster.sets.clone(),
        ("PUT", target) if target.starts_with(DEPLOYMENT) => cluster.put.clone(),
        _ => reply(404, status(404, "NotFound", "unexpected", json!([]))),
    })
}

fn rollback(server: &WriteServer, revision: i64) -> Result<ApplyOutcome, String> {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "rollback", config(&server.url()));
        deployment_rollback::rollback(&cache, &Writes::default(), target(id), revision).await
    })
}

#[test]
fn a_rollback_replaces_the_template_with_the_one_of_the_revision_and_keeps_the_rest() {
    let server = serve(cluster());
    let result = rollback(&server, 2).unwrap();
    assert_eq!(result.state(), "applied");
    assert!(result.message().contains("revisão 2"));
    assert!(result.message().contains("não foram desfeitos"));
    assert_eq!(result.resource_version(), Some("101"));
    let puts = server.with_method("PUT");
    assert_eq!(puts.len(), 1);
    let (path, body, _) = &puts[0];
    assert!(path.starts_with(&format!("{DEPLOYMENT}?")), "{path}");
    assert!(path.contains("fieldManager=dimkube"), "{path}");
    let sent: Value = serde_json::from_str(body).unwrap();
    // The template is the revision's, without the hash label; the precondition and the other
    // fields are the live ones; what the cluster owns is not sent.
    assert_eq!(sent["spec"]["template"], template("web:2", false));
    assert_eq!(sent["spec"]["replicas"], 3);
    assert_eq!(sent["metadata"]["resourceVersion"], "100");
    assert_eq!(sent["metadata"]["uid"], "uid-1");
    assert!(sent.get("status").is_none());
    assert!(sent["metadata"].get("managedFields").is_none());
    // Nothing else was written.
    assert!(server.with_method("PATCH").is_empty() && server.with_method("POST").is_empty());
}

#[test]
fn a_revision_that_cannot_be_the_target_is_refused_before_any_write() {
    let server = serve(cluster());
    // The one that runs now, one that does not exist, and zero or negative.
    for (revision, expected) in [
        (3, "já é a revisão em execução"),
        (9, "não existe mais"),
        (0, "não existe mais"),
        (-1, "não existe mais"),
    ] {
        let result = rollback(&server, revision).unwrap();
        assert_eq!(result.state(), "failed", "{revision}");
        assert!(
            result.message().contains(expected),
            "{revision}: {}",
            result.message()
        );
        assert!(result.message().contains("Nada foi gravado"));
    }
    assert!(server.with_method("PUT").is_empty());
}

#[test]
fn a_revision_with_the_same_template_as_now_has_nothing_to_restore() {
    let mut setup = cluster();
    setup.sets = sets(vec![
        replica_set("web-2", "2", "web:3", "uid-1", true),
        replica_set("web-3", "3", "web:3", "uid-1", true),
    ]);
    let server = serve(setup);
    let result = rollback(&server, 2).unwrap();
    assert_eq!(result.state(), "failed");
    assert!(result.message().contains("mesmo template"));
    assert!(server.with_method("PUT").is_empty());
}

#[test]
fn only_replica_sets_this_deployment_controls_count_as_revisions() {
    let mut setup = cluster();
    setup.sets = sets(vec![
        // Another Deployment's ReplicaSet, one that is owned but not controlled, and the current.
        replica_set("other-2", "2", "evil:1", "uid-other", true),
        replica_set("web-2", "2", "evil:2", "uid-1", false),
        replica_set("web-3", "3", "web:3", "uid-1", true),
    ]);
    let server = serve(setup);
    let result = rollback(&server, 2).unwrap();
    assert_eq!(result.state(), "failed");
    assert!(result.message().contains("não existe mais"));
    assert!(server.with_method("PUT").is_empty());
}

#[test]
fn a_paused_deployment_a_recreated_one_and_a_stale_version_are_not_written_to() {
    let mut paused = cluster();
    paused.live["spec"]["paused"] = json!(true);
    let server = serve(paused);
    let result = rollback(&server, 2).unwrap();
    assert_eq!(result.state(), "failed");
    assert!(result.message().contains("pausado"));
    assert!(server.with_method("PUT").is_empty());

    for (field, value) in [
        ("uid", "uid-2"),
        ("name", "other"),
        ("namespace", "elsewhere"),
    ] {
        let mut setup = cluster();
        setup.live["metadata"][field] = json!(value);
        let server = serve(setup);
        assert_eq!(rollback(&server, 2).unwrap().state(), "replaced", "{field}");
        assert!(server.with_method("PUT").is_empty(), "{field}");
    }

    // The version moved between the read and the write: the cluster answers 409.
    let mut moved = cluster();
    moved.put = reply(
        409,
        status(409, "Conflict", "the object has been modified", json!([])),
    );
    let server = serve(moved);
    let result = rollback(&server, 2).unwrap();
    assert_eq!(result.state(), "stale");
    assert!(result.message().contains("Nada foi gravado"));
}

#[test]
fn failures_of_the_write_are_states_and_never_repeated() {
    for (code, state) in [
        (403, "denied"),
        (404, "gone"),
        (422, "invalid"),
        (429, "failed"),
        (500, "unknown"),
        (503, "unknown"),
        (504, "unknown"),
    ] {
        let mut setup = cluster();
        setup.put = reply(
            code,
            status(
                code,
                "X",
                "synthetic-secret https://private.invalid",
                json!([]),
            ),
        );
        let server = serve(setup);
        let result = rollback(&server, 2).unwrap();
        assert_eq!(result.state(), state, "{code}");
        assert_eq!(server.with_method("PUT").len(), 1, "{code} was repeated");
        let shown = serde_json::to_string(&result).unwrap();
        assert!(!shown.contains("synthetic-secret") && !shown.contains("private.invalid"));
    }
    let mut lost = cluster();
    lost.put = Reply {
        status: 0,
        body: String::new(),
        delay_ms: 0,
        hang_up: true,
    };
    let server = serve(lost);
    assert_eq!(rollback(&server, 2).unwrap().state(), "unknown");
    // A response for another object is not a rollback.
    let mut other = cluster();
    other.put = reply(
        200,
        json!({"apiVersion": "apps/v1", "kind": "Deployment",
            "metadata": {"name": "web", "namespace": "team-a", "uid": "uid-other", "resourceVersion": "101"}}),
    );
    let server = serve(other);
    assert_eq!(rollback(&server, 2).unwrap().state(), "unknown");
}

#[test]
fn only_deployments_roll_back_and_nothing_is_sent_for_other_kinds() {
    let server = serve(cluster());
    for (group, resource, version) in [
        ("apps", "statefulsets", "v1"),
        ("apps", "daemonsets", "v1"),
        ("apps", "replicasets", "v1"),
        ("", "pods", "v1"),
        ("batch", "jobs", "v1"),
    ] {
        let result = tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "rollback", config(&server.url()));
            deployment_rollback::rollback(
                &cache,
                &Writes::default(),
                ResourceRef {
                    group: group.into(),
                    resource: resource.into(),
                    version: version.into(),
                    ..target(id)
                },
                2,
            )
            .await
        });
        assert!(
            result
                .unwrap_err()
                .contains("só está disponível para Deployments"),
            "{group}/{resource}"
        );
    }
    assert!(server.calls().is_empty());
}
