//! Scale and restart over a real loopback transport: the requests that leave (method, path, content
//! type, body), the HPA check before a scale, and what each answer becomes.
use super::resource_apply_transport::{Reply, WriteServer, reply, status};
use super::*;
use resource_apply::{ApplyOutcome, Writes};
use resources::ResourceRef;
use serde_json::json;

const NOW: u64 = 1_700_000_000;

fn reference(kind: Kind) -> ResourceRef {
    let gvk = kind.gvk();
    ResourceRef {
        connection_id: String::new(),
        group: gvk.group,
        version: gvk.version,
        resource: kind.plural().into(),
        namespace: Some("team-a".into()),
        name: "web".into(),
        uid: "uid-1".into(),
    }
}

fn path(kind: Kind) -> String {
    let gvk = kind.gvk();
    let base = if gvk.group.is_empty() {
        format!("/api/{}", gvk.version)
    } else {
        format!("/apis/{}/{}", gvk.group, gvk.version)
    };
    format!("{base}/namespaces/team-a/{}/web", kind.plural())
}

fn object(kind: Kind, extra: Value) -> Value {
    let gvk = kind.gvk();
    let mut value = json!({
        "apiVersion": format!("{}/{}", gvk.group, gvk.version),
        "kind": gvk.kind,
        "metadata": {"name": "web", "namespace": "team-a", "uid": "uid-1", "resourceVersion": "100"},
        "spec": {"replicas": 2},
    });
    for (key, item) in extra.as_object().unwrap() {
        value[key] = item.clone();
    }
    value
}

fn scale_object(replicas: i64, uid: &str, version: &str) -> Value {
    json!({"apiVersion": "autoscaling/v1", "kind": "Scale",
        "metadata": {"name": "web", "namespace": "team-a", "uid": uid, "resourceVersion": version},
        "spec": {"replicas": replicas}, "status": {"replicas": 2}})
}

fn hpa(name: &str, kind: &str, target: &str, api_version: &str) -> Value {
    json!({"metadata": {"name": name},
        "spec": {"minReplicas": 2, "maxReplicas": 8,
            "scaleTargetRef": {"apiVersion": api_version, "kind": kind, "name": target}},
        "status": {"currentReplicas": 2, "desiredReplicas": 3}})
}

fn hpa_list(items: Vec<Value>) -> Reply {
    reply(
        200,
        json!({"apiVersion": "autoscaling/v2", "kind": "HorizontalPodAutoscalerList",
            "metadata": {}, "items": items}),
    )
}

struct Cluster {
    kind: Kind,
    live: Value,
    hpas: Reply,
    scale: Reply,
    patch: Reply,
}

fn cluster(kind: Kind) -> Cluster {
    Cluster {
        kind,
        live: object(kind, json!({})),
        hpas: hpa_list(vec![]),
        scale: reply(200, scale_object(5, "uid-1", "101")),
        patch: reply(200, object(kind, json!({}))),
    }
}

fn serve(cluster: Cluster) -> WriteServer {
    let object_path = path(cluster.kind);
    WriteServer::start(move |request| {
        let target = request.target();
        match request.method() {
            "GET" if target.starts_with(&object_path) => reply(200, &cluster.live),
            "GET" if target.contains("horizontalpodautoscalers") => cluster.hpas.clone(),
            "PATCH" if target.starts_with(&format!("{object_path}/scale")) => cluster.scale.clone(),
            "PATCH" if target.starts_with(&object_path) => cluster.patch.clone(),
            _ => reply(
                404,
                status(404, "NotFound", "unexpected request", json!([])),
            ),
        }
    })
}

fn run<T>(
    server: &WriteServer,
    kind: Kind,
    op: impl AsyncFnOnce(&ClientCache, &Writes, ResourceRef) -> T,
) -> T {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "workload", config(&server.url()));
        op(
            &cache,
            &Writes::default(),
            ResourceRef {
                connection_id: id,
                ..reference(kind)
            },
        )
        .await
    })
}

fn scale(
    server: &WriteServer,
    kind: Kind,
    replicas: i64,
    from: i64,
    confirm_hpa: bool,
) -> Result<ApplyOutcome, String> {
    run(server, kind, async |cache, writes, reference| {
        workload_ops::scale(cache, writes, reference, replicas, from, confirm_hpa).await
    })
}

fn restart(server: &WriteServer, kind: Kind) -> Result<ApplyOutcome, String> {
    run(server, kind, async |cache, writes, reference| {
        workload_ops::restart(cache, writes, reference, NOW).await
    })
}

#[test]
fn a_scale_patches_the_scale_subresource_with_the_live_version_as_precondition() {
    let server = serve(cluster(Kind::Deployments));
    let result = scale(&server, Kind::Deployments, 5, 2, false).unwrap();
    assert_eq!(result.state(), "applied");
    assert!(
        result.message().contains("de 2 para 5"),
        "{}",
        result.message()
    );
    assert_eq!(result.resource_version(), Some("101"));
    let patches = server.patches();
    assert_eq!(patches.len(), 1);
    let (target, body, content_type) = &patches[0];
    assert!(
        target.starts_with(&format!("{}/scale?", path(Kind::Deployments))),
        "{target}"
    );
    assert!(target.contains("fieldManager=dimkube"), "{target}");
    assert_eq!(
        content_type.as_deref(),
        Some("application/merge-patch+json")
    );
    let sent: Value = serde_json::from_str(body).unwrap();
    assert_eq!(
        sent,
        json!({"metadata": {"resourceVersion": "100"}, "spec": {"replicas": 5}})
    );
    // The workload and the HPAs were read before, in that order.
    let calls = server.calls();
    assert_eq!(calls[0].0, "GET");
    assert!(calls[0].1.starts_with(&path(Kind::Deployments)));
    assert!(calls[1].1.contains("horizontalpodautoscalers"));
}

#[test]
fn statefulsets_and_replicasets_scale_through_their_own_paths() {
    for kind in [Kind::Statefulsets, Kind::Replicasets] {
        let server = serve(cluster(kind));
        let result = scale(&server, kind, 0, 2, false).unwrap();
        assert_eq!(result.state(), "applied", "{kind:?}");
        assert!(
            server.patches()[0]
                .0
                .starts_with(&format!("{}/scale?", path(kind)))
        );
    }
}

#[test]
fn an_hpa_that_targets_the_workload_stops_the_scale_until_it_is_confirmed() {
    let mut setup = cluster(Kind::Deployments);
    setup.hpas = hpa_list(vec![
        hpa("web-hpa", "Deployment", "web", "apps/v1"),
        // Other targets are not this workload's HPA: another name, kind or API group.
        hpa("other-name", "Deployment", "api", "apps/v1"),
        hpa("other-kind", "StatefulSet", "web", "apps/v1"),
        hpa("other-group", "Deployment", "web", "example.com/v1"),
    ]);
    let server = serve(setup);
    let blocked = scale(&server, Kind::Deployments, 5, 2, false).unwrap();
    assert_eq!(blocked.state(), "hpa");
    assert!(blocked.message().contains("Nada foi gravado"));
    let shown = serde_json::to_value(&blocked).unwrap();
    assert_eq!(shown["details"].as_array().unwrap().len(), 1);
    assert_eq!(shown["details"][0]["field"], "web-hpa");
    assert!(
        shown["details"][0]["message"]
            .as_str()
            .unwrap()
            .contains("máx. 8")
    );
    assert!(server.patches().is_empty());
    // Confirmed, it goes through.
    let confirmed = scale(&server, Kind::Deployments, 5, 2, true).unwrap();
    assert_eq!(confirmed.state(), "applied");
    assert_eq!(server.patches().len(), 1);
}

#[test]
fn hpas_that_are_not_this_workloads_do_not_block_the_scale() {
    let mut setup = cluster(Kind::Deployments);
    setup.hpas = hpa_list(vec![
        hpa("other-name", "Deployment", "api", "apps/v1"),
        hpa("other-kind", "StatefulSet", "web", "apps/v1"),
    ]);
    let server = serve(setup);
    assert_eq!(
        scale(&server, Kind::Deployments, 3, 2, false)
            .unwrap()
            .state(),
        "applied"
    );
}

#[test]
fn when_the_hpas_cannot_be_listed_the_interference_is_unknown_and_needs_confirmation() {
    let mut setup = cluster(Kind::Deployments);
    setup.hpas = reply(403, status(403, "Forbidden", "synthetic-secret", json!([])));
    let server = serve(setup);
    let blocked = scale(&server, Kind::Deployments, 5, 2, false).unwrap();
    assert_eq!(blocked.state(), "hpa");
    assert!(blocked.message().contains("Não foi possível verificar"));
    assert!(
        !serde_json::to_string(&blocked)
            .unwrap()
            .contains("synthetic-secret")
    );
    assert!(server.patches().is_empty());
    assert_eq!(
        scale(&server, Kind::Deployments, 5, 2, true)
            .unwrap()
            .state(),
        "applied"
    );
}

#[test]
fn a_scale_from_a_stale_view_or_with_nothing_to_do_is_refused_before_any_write() {
    let server = serve(cluster(Kind::Deployments));
    // The cluster has 2; the user saw 3.
    let stale = scale(&server, Kind::Deployments, 5, 3, false).unwrap();
    assert_eq!(stale.state(), "stale");
    assert!(stale.message().contains("agora 2"));
    assert!(server.patches().is_empty());
    // Nothing to do, and out-of-range numbers, never reach the network.
    let before = server.calls().len();
    assert!(
        scale(&server, Kind::Deployments, 2, 2, false)
            .unwrap_err()
            .contains("já está")
    );
    for bad in [-1, 10_001, i64::MAX, i64::MIN] {
        assert!(
            scale(&server, Kind::Deployments, bad, 2, false)
                .unwrap_err()
                .contains("entre 0 e 10000")
        );
    }
    assert_eq!(server.calls().len(), before);
    // The limits themselves are valid.
    assert_eq!(
        scale(&server, Kind::Deployments, 0, 2, false)
            .unwrap()
            .state(),
        "applied"
    );
    assert_eq!(
        scale(&server, Kind::Deployments, 10_000, 2, false)
            .unwrap()
            .state(),
        "applied"
    );
}

#[test]
fn a_workload_without_replicas_in_its_spec_counts_as_one() {
    let mut setup = cluster(Kind::Deployments);
    setup.live = object(Kind::Deployments, json!({"spec": {}}));
    let server = serve(setup);
    assert_eq!(
        scale(&server, Kind::Deployments, 3, 1, false)
            .unwrap()
            .state(),
        "applied"
    );
}

#[test]
fn a_recreated_workload_is_never_written_to() {
    for (field, value) in [
        ("uid", "uid-2"),
        ("name", "other"),
        ("namespace", "elsewhere"),
    ] {
        let mut setup = cluster(Kind::Deployments);
        setup.live["metadata"][field] = json!(value);
        let server = serve(setup);
        assert_eq!(
            scale(&server, Kind::Deployments, 5, 2, false)
                .unwrap()
                .state(),
            "replaced",
            "{field}"
        );
        assert_eq!(
            restart(&server, Kind::Deployments).unwrap().state(),
            "replaced",
            "{field}"
        );
        assert!(server.patches().is_empty(), "{field}");
    }
}

#[test]
fn a_response_for_another_object_is_not_reported_as_scaled_or_restarted() {
    let mut setup = cluster(Kind::Deployments);
    setup.scale = reply(200, scale_object(5, "uid-other", "101"));
    setup.patch = reply(
        200,
        object(
            Kind::Deployments,
            json!({"metadata": {"name": "web", "namespace": "team-a", "uid": "uid-other"}}),
        ),
    );
    let server = serve(setup);
    assert_eq!(
        scale(&server, Kind::Deployments, 5, 2, false)
            .unwrap()
            .state(),
        "unknown"
    );
    assert_eq!(
        restart(&server, Kind::Deployments).unwrap().state(),
        "unknown"
    );
}

#[test]
fn failures_of_a_workload_write_are_states_and_a_write_is_never_repeated() {
    for (code, state) in [
        (403, "denied"),
        (404, "gone"),
        (409, "stale"),
        (422, "invalid"),
        (429, "failed"),
        (500, "unknown"),
        (503, "unknown"),
        (504, "unknown"),
    ] {
        let mut setup = cluster(Kind::Deployments);
        setup.scale = reply(
            code,
            status(
                code,
                "X",
                "synthetic-secret https://private.invalid",
                json!([]),
            ),
        );
        setup.patch = setup.scale.clone();
        let server = serve(setup);
        let scaled = scale(&server, Kind::Deployments, 5, 2, false).unwrap();
        assert_eq!(scaled.state(), state, "scale {code}");
        assert_eq!(server.patches().len(), 1, "scale {code} was repeated");
        let restarted = restart(&server, Kind::Deployments).unwrap();
        assert_eq!(restarted.state(), state, "restart {code}");
        assert_eq!(server.patches().len(), 2, "restart {code} was repeated");
        let shown = serde_json::to_string(&(scaled, restarted)).unwrap();
        assert!(
            !shown.contains("synthetic-secret") && !shown.contains("private.invalid"),
            "{code}"
        );
    }
}

#[test]
fn a_lost_connection_during_the_write_is_unknown() {
    let mut setup = cluster(Kind::Deployments);
    let hang_up = Reply {
        status: 0,
        body: String::new(),
        delay_ms: 0,
        hang_up: true,
    };
    setup.scale = hang_up.clone();
    setup.patch = hang_up;
    let server = serve(setup);
    assert_eq!(
        scale(&server, Kind::Deployments, 5, 2, false)
            .unwrap()
            .state(),
        "unknown"
    );
    assert_eq!(
        restart(&server, Kind::Deployments).unwrap().state(),
        "unknown"
    );
}

#[test]
fn only_the_right_kinds_scale_or_restart_and_nothing_is_sent_for_the_others() {
    let server = serve(cluster(Kind::Deployments));
    for kind in [
        Kind::Pods,
        Kind::Daemonsets,
        Kind::Jobs,
        Kind::Services,
        Kind::Secrets,
    ] {
        assert!(
            scale(&server, kind, 3, 1, false)
                .unwrap_err()
                .contains("não está disponível"),
            "{kind:?}"
        );
    }
    for kind in [
        Kind::Pods,
        Kind::Replicasets,
        Kind::Jobs,
        Kind::Cronjobs,
        Kind::Configmaps,
    ] {
        assert!(
            restart(&server, kind)
                .unwrap_err()
                .contains("não está disponível"),
            "{kind:?}"
        );
    }
    // A cluster-scoped kind (here with a namespace it cannot have) is refused as malformed.
    assert!(scale(&server, Kind::Nodes, 3, 1, false).is_err());
    assert!(restart(&server, Kind::Nodes).is_err());
    assert!(server.calls().is_empty());
}

#[test]
fn a_restart_stamps_the_pod_template_and_uses_the_live_version() {
    for kind in [Kind::Deployments, Kind::Statefulsets, Kind::Daemonsets] {
        let server = serve(cluster(kind));
        let result = restart(&server, kind).unwrap();
        assert_eq!(result.state(), "applied", "{kind:?}");
        assert_eq!(server.patches().len(), 1);
        let (target, body, content_type) = &server.patches()[0];
        assert!(target.starts_with(&format!("{}?", path(kind))), "{target}");
        assert!(!target.contains("/scale"), "{target}");
        assert!(target.contains("fieldManager=dimkube"));
        assert_eq!(
            content_type.as_deref(),
            Some("application/merge-patch+json")
        );
        let sent: Value = serde_json::from_str(body).unwrap();
        assert_eq!(
            sent,
            json!({"metadata": {"resourceVersion": "100"},
                "spec": {"template": {"metadata": {"annotations": {
                    "kubectl.kubernetes.io/restartedAt": "2023-11-14T22:13:20Z"}}}}})
        );
    }
}

#[test]
fn a_paused_deployment_is_not_restarted() {
    let mut setup = cluster(Kind::Deployments);
    setup.live = object(
        Kind::Deployments,
        json!({"spec": {"replicas": 2, "paused": true}}),
    );
    let server = serve(setup);
    let result = restart(&server, Kind::Deployments).unwrap();
    assert_eq!(result.state(), "failed");
    assert!(result.message().contains("pausado"));
    assert!(result.message().contains("Nada foi gravado"));
    assert!(server.patches().is_empty());
}

#[test]
fn the_plan_lists_replicas_pause_and_the_hpas_that_target_the_workload() {
    let mut setup = cluster(Kind::Deployments);
    setup.live = object(
        Kind::Deployments,
        json!({"spec": {"replicas": 4, "paused": true}}),
    );
    setup.hpas = hpa_list(vec![
        hpa("web-hpa", "Deployment", "web", "apps/v1"),
        hpa("x", "Deployment", "api", "apps/v1"),
    ]);
    let server = serve(setup);
    let plan = run(&server, Kind::Deployments, async |cache, _, reference| {
        let kind = resource_detail::validate(&reference).unwrap().unwrap();
        with_connection(cache, &reference.connection_id.clone(), |client| {
            let reference = &reference;
            async move { workload_ops::plan(client, reference, kind).await }
        })
        .await
    })
    .unwrap();
    let plan = serde_json::to_value(plan).unwrap();
    assert_eq!(plan["kind"], "Deployment");
    assert_eq!(plan["replicas"], 4);
    assert_eq!(plan["paused"], true);
    assert_eq!(plan["scalable"], true);
    assert_eq!(plan["restartable"], true);
    assert_eq!(plan["hpas"].as_array().unwrap().len(), 1);
    assert_eq!(plan["hpas"][0]["name"], "web-hpa");
    assert_eq!(plan["hpas"][0]["min"], 2);
    assert_eq!(plan["hpas"][0]["max"], 8);
    assert_eq!(plan["hpasError"], Value::Null);
    // A read only: no write left.
    assert!(server.patches().is_empty());
}

#[test]
fn the_plan_of_a_daemonset_has_no_replicas_and_a_denied_hpa_list_is_said() {
    let mut setup = cluster(Kind::Daemonsets);
    setup.hpas = reply(403, status(403, "Forbidden", "m", json!([])));
    let server = serve(setup);
    let plan = run(&server, Kind::Daemonsets, async |cache, _, reference| {
        with_connection(cache, &reference.connection_id.clone(), |client| {
            let reference = &reference;
            async move { workload_ops::plan(client, reference, Kind::Daemonsets).await }
        })
        .await
    })
    .unwrap();
    let plan = serde_json::to_value(plan).unwrap();
    assert_eq!(plan["replicas"], Value::Null);
    assert_eq!(plan["scalable"], false);
    assert_eq!(plan["restartable"], true);
    assert!(
        plan["hpasError"]
            .as_str()
            .unwrap()
            .contains("Sem permissão")
    );
}

#[test]
fn a_scale_and_a_restart_of_the_same_workload_do_not_overlap() {
    let mut setup = cluster(Kind::Deployments);
    setup.scale = Reply {
        delay_ms: 400,
        ..reply(200, scale_object(5, "uid-1", "101"))
    };
    let server = serve(setup);
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "workload", config(&server.url()));
        let writes = Writes::default();
        let target = ResourceRef {
            connection_id: id,
            ..reference(Kind::Deployments)
        };
        let (first, second) = futures_util::future::join(
            workload_ops::scale(&cache, &writes, target.clone(), 5, 2, false),
            async {
                tokio::time::sleep(Duration::from_millis(100)).await;
                workload_ops::restart(&cache, &writes, target.clone(), NOW).await
            },
        )
        .await;
        assert_eq!(first.unwrap().state(), "applied");
        assert!(second.unwrap_err().contains("em andamento"));
    });
}
