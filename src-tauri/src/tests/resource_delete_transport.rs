//! Deleting one object over a real loopback transport: what leaves (method, path, body), the
//! identity and the confirmation checked first, and what each answer becomes.
use super::resource_apply_transport::{Reply, WriteServer, reply, status};
use super::*;
use resource_apply::{ApplyOutcome, Writes};
use resources::ResourceRef;
use serde_json::json;

pub(crate) fn reference(kind: Kind) -> ResourceRef {
    let gvk = kind.gvk();
    ResourceRef {
        connection_id: String::new(),
        group: gvk.group,
        version: gvk.version,
        resource: kind.plural().into(),
        namespace: (!kind.cluster_scoped()).then(|| "team-a".into()),
        name: "web".into(),
        uid: "uid-1".into(),
    }
}

pub(crate) fn path(kind: Kind) -> String {
    let gvk = kind.gvk();
    let base = if gvk.group.is_empty() {
        format!("/api/{}", gvk.version)
    } else {
        format!("/apis/{}/{}", gvk.group, gvk.version)
    };
    if kind.cluster_scoped() {
        format!("{base}/{}/web", kind.plural())
    } else {
        format!("{base}/namespaces/team-a/{}/web", kind.plural())
    }
}

pub(crate) fn object(kind: Kind) -> Value {
    let gvk = kind.gvk();
    let target = reference(kind);
    let mut value = json!({
        "apiVersion": if gvk.group.is_empty() { gvk.version.clone() } else { format!("{}/{}", gvk.group, gvk.version) },
        "kind": gvk.kind,
        "metadata": {"name": "web", "namespace": target.namespace, "uid": "uid-1", "resourceVersion": "100"},
    });
    if value["metadata"]["namespace"].is_null() {
        value["metadata"]
            .as_object_mut()
            .unwrap()
            .remove("namespace");
    }
    value
}

pub(crate) fn success() -> Reply {
    reply(
        200,
        json!({"apiVersion": "v1", "kind": "Status", "status": "Success", "code": 200}),
    )
}

struct Cluster {
    kind: Kind,
    live: Value,
    delete: Reply,
}

fn cluster(kind: Kind) -> Cluster {
    Cluster {
        kind,
        live: object(kind),
        delete: success(),
    }
}

fn serve(cluster: Cluster) -> WriteServer {
    let object_path = path(cluster.kind);
    WriteServer::start(move |request| match (request.method(), request.target()) {
        ("GET", target) if target.starts_with(&object_path) => reply(200, &cluster.live),
        ("DELETE", target) if target.starts_with(&object_path) => cluster.delete.clone(),
        _ => reply(404, status(404, "NotFound", "unexpected", json!([]))),
    })
}

fn delete(server: &WriteServer, kind: Kind, confirmation: &str) -> Result<ApplyOutcome, String> {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "delete", config(&server.url()));
        resource_delete::delete_one(
            &cache,
            &Writes::default(),
            ResourceRef {
                connection_id: id,
                ..reference(kind)
            },
            confirmation,
        )
        .await
    })
}

#[test]
fn a_delete_carries_the_uid_precondition_and_never_a_force() {
    for kind in [
        Kind::Pods,
        Kind::Deployments,
        Kind::Configmaps,
        Kind::Secrets,
        Kind::Services,
        Kind::Jobs,
        Kind::Persistentvolumeclaims,
        Kind::Nodes,
        Kind::Namespaces,
        Kind::Persistentvolumes,
    ] {
        let server = serve(cluster(kind));
        let result = delete(&server, kind, "web").unwrap();
        assert_eq!(result.state(), "deleted", "{kind:?}");
        let deletes = server.with_method("DELETE");
        assert_eq!(deletes.len(), 1, "{kind:?}");
        let (target, body, content_type) = &deletes[0];
        assert!(target.starts_with(&path(kind)), "{target}");
        assert_eq!(content_type.as_deref(), Some("application/json"));
        let sent: Value = serde_json::from_str(body).unwrap();
        assert_eq!(
            sent,
            json!({"propagationPolicy": "Background", "preconditions": {"uid": "uid-1"}}),
            "{kind:?}"
        );
        // No force: neither a zero grace period in the body nor in the query.
        assert!(
            !body.contains("gracePeriod") && !target.contains("gracePeriod"),
            "{kind:?}"
        );
        // Only a read and the one delete.
        assert_eq!(server.calls().len(), 2, "{kind:?}");
    }
}

#[test]
fn the_name_must_be_typed_back_exactly_before_anything_is_sent() {
    let server = serve(cluster(Kind::Deployments));
    for bad in [
        "",
        "WEB",
        "web ",
        " web",
        "we",
        "webs",
        "web\n",
        "team-a/web",
        "deployments/web",
    ] {
        let error = delete(&server, Kind::Deployments, bad).unwrap_err();
        assert!(error.contains("confirmação não confere"), "{bad:?}");
    }
    assert!(server.calls().is_empty());
    assert_eq!(
        delete(&server, Kind::Deployments, "web").unwrap().state(),
        "deleted"
    );
}

#[test]
fn a_malformed_reference_never_reaches_the_network() {
    let server = serve(cluster(Kind::Deployments));
    let mut bad = reference(Kind::Deployments);
    bad.uid = String::new();
    let result = tauri::async_runtime::block_on(resource_delete::delete_one(
        &ClientCache::default(),
        &Writes::default(),
        bad,
        "web",
    ));
    assert!(result.is_err());
    let result = tauri::async_runtime::block_on(resource_delete::delete_one(
        &ClientCache::default(),
        &Writes::default(),
        ResourceRef {
            connection_id: "no-such-connection".into(),
            ..reference(Kind::Deployments)
        },
        "web",
    ));
    assert!(result.is_err());
    assert!(server.calls().is_empty());
}

#[test]
fn an_object_that_is_not_the_opened_one_is_never_deleted() {
    for (field, value) in [
        ("uid", "uid-2"),
        ("name", "other"),
        ("namespace", "elsewhere"),
    ] {
        let mut setup = cluster(Kind::Deployments);
        setup.live["metadata"][field] = json!(value);
        let server = serve(setup);
        let result = delete(&server, Kind::Deployments, "web").unwrap();
        assert_eq!(result.state(), "replaced", "{field}");
        assert!(result.message().contains("Nada foi excluído"));
        assert!(server.with_method("DELETE").is_empty(), "{field}");
    }
    // The precondition caught a recreation between the read and the delete.
    let mut raced = cluster(Kind::Deployments);
    raced.delete = reply(
        409,
        status(
            409,
            "Conflict",
            "Precondition failed: UID in precondition: uid-1, UID in object meta: uid-2",
            json!([]),
        ),
    );
    let server = serve(raced);
    let result = delete(&server, Kind::Deployments, "web").unwrap();
    assert_eq!(result.state(), "replaced");
    assert!(result.message().contains("precondição de UID"));
    assert_eq!(server.with_method("DELETE").len(), 1);
}

#[test]
fn an_accepted_delete_that_leaves_the_object_is_terminating_not_deleted() {
    let mut setup = cluster(Kind::Persistentvolumeclaims);
    let mut still = object(Kind::Persistentvolumeclaims);
    still["metadata"]["deletionTimestamp"] = json!("2026-10-27T10:00:00Z");
    still["metadata"]["finalizers"] =
        json!(["kubernetes.io/pvc-protection", "example.com/hold\u{7}"]);
    setup.delete = reply(200, &still);
    let server = serve(setup);
    let result = delete(&server, Kind::Persistentvolumeclaims, "web").unwrap();
    assert_eq!(result.state(), "terminating");
    assert!(result.message().contains("ainda existe"));
    let shown = serde_json::to_value(&result).unwrap();
    assert_eq!(shown["details"][0]["field"], "kubernetes.io/pvc-protection");
    assert_eq!(shown["details"][1]["field"], "example.com/hold");
    // A response for another object is not reported as accepted.
    let mut other = cluster(Kind::Persistentvolumeclaims);
    let mut foreign = object(Kind::Persistentvolumeclaims);
    foreign["metadata"]["uid"] = json!("uid-other");
    other.delete = reply(200, &foreign);
    let server = serve(other);
    assert_eq!(
        delete(&server, Kind::Persistentvolumeclaims, "web")
            .unwrap()
            .state(),
        "unknown"
    );
}

#[test]
fn failures_are_states_and_a_delete_is_never_repeated() {
    for (code, state) in [
        (403, "denied"),
        (404, "gone"),
        (422, "invalid"),
        (429, "failed"),
        (500, "unknown"),
        (503, "unknown"),
        (504, "unknown"),
    ] {
        let mut setup = cluster(Kind::Deployments);
        setup.delete = reply(
            code,
            status(
                code,
                "X",
                "synthetic-secret https://private.invalid",
                json!([]),
            ),
        );
        let server = serve(setup);
        let result = delete(&server, Kind::Deployments, "web").unwrap();
        assert_eq!(result.state(), state, "{code}");
        assert_eq!(server.with_method("DELETE").len(), 1, "{code} was repeated");
        let shown = serde_json::to_string(&result).unwrap();
        assert!(!shown.contains("synthetic-secret") && !shown.contains("private.invalid"));
    }
    let mut lost = cluster(Kind::Deployments);
    lost.delete = Reply {
        status: 0,
        body: String::new(),
        delay_ms: 0,
        hang_up: true,
    };
    let server = serve(lost);
    assert_eq!(
        delete(&server, Kind::Deployments, "web").unwrap().state(),
        "unknown"
    );
    // The read before the delete fails: nothing was sent.
    let server = WriteServer::start(|_| reply(403, status(403, "Forbidden", "m", json!([]))));
    let result = delete(&server, Kind::Deployments, "web").unwrap();
    assert_eq!(result.state(), "denied");
    assert!(server.with_method("DELETE").is_empty());
}

#[test]
fn two_deletes_of_the_same_object_do_not_overlap() {
    let mut setup = cluster(Kind::Deployments);
    setup.delete = Reply {
        delay_ms: 400,
        ..success()
    };
    let server = serve(setup);
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "delete", config(&server.url()));
        let writes = Writes::default();
        let target = ResourceRef {
            connection_id: id,
            ..reference(Kind::Deployments)
        };
        let (first, second) = futures_util::future::join(
            resource_delete::delete_one(&cache, &writes, target.clone(), "web"),
            async {
                tokio::time::sleep(Duration::from_millis(100)).await;
                resource_delete::delete_one(&cache, &writes, target.clone(), "web").await
            },
        )
        .await;
        assert_eq!(first.unwrap().state(), "deleted");
        assert!(second.unwrap_err().contains("em andamento"));
    });
    assert_eq!(server.with_method("DELETE").len(), 1);
}
