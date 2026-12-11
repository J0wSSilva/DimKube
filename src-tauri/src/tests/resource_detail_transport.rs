use super::*;
use resources::ResourceRef;
use serde_json::json;

fn target(id: String, kind: Kind) -> ResourceRef {
    let gvk = kind.gvk();
    ResourceRef {
        connection_id: id,
        group: gvk.group,
        version: gvk.version,
        resource: kind.plural().into(),
        namespace: (!kind.cluster_scoped()).then(|| "team-a".into()),
        name: "web".into(),
        uid: "uid-1".into(),
    }
}

fn fixture(kind: Kind) -> (&'static str, &'static str) {
    let gvk = kind.gvk();
    let target = target("unused".into(), kind);
    let involved = json!({"apiVersion": if gvk.group.is_empty() { gvk.version } else { format!("{}/{}", gvk.group, gvk.version) },
        "kind": gvk.kind, "name":"web", "uid":"uid-1", "namespace":target.namespace});
    let object = json!({"apiVersion":involved["apiVersion"],"kind":involved["kind"],
        "metadata":{"name":"web","uid":"uid-1","namespace":target.namespace,"labels":{"app":"web"}},
        "status":{"conditions":[{"type":"Ready","status":"False","reason":"Waiting"}]}});
    let event = json!({"apiVersion":"v1","kind":"Event","metadata":{"name":"event-1","uid":"event-uid","namespace":"team-a"},
        "involvedObject":involved,"type":"Warning","reason":"Waiting","message":"aguardando","count":3});
    let mut events = vec![event.clone()];
    for field in ["uid", "name", "namespace", "apiVersion", "kind"] {
        let mut foreign = event.clone();
        foreign["involvedObject"][field] = json!("other");
        events.push(foreign);
    }
    (
        Box::leak(object.to_string().into_boxed_str()),
        Box::leak(
            json!({"apiVersion":"v1","kind":"EventList",
        "metadata":{"continue":"opaque-private-token"},"items":events})
            .to_string()
            .into_boxed_str(),
        ),
    )
}

#[test]
fn detail_gets_each_supported_api_and_filters_events_by_full_reference() {
    for kind in [
        Kind::Jobs,
        Kind::Cronjobs,
        Kind::Nodes,
        Kind::Endpointslices,
        Kind::Ingresses,
        Kind::Networkpolicies,
        Kind::Configmaps,
        Kind::Serviceaccounts,
        Kind::Persistentvolumeclaims,
        Kind::Persistentvolumes,
        Kind::Storageclasses,
        Kind::Ingressclasses,
        Kind::Priorityclasses,
        Kind::Runtimeclasses,
        Kind::Csidrivers,
        Kind::Csinodes,
        Kind::Volumeattachments,
        Kind::Volumeattributesclasses,
        Kind::Leases,
        Kind::Limitranges,
        Kind::Resourcequotas,
        Kind::Podtemplates,
        Kind::Certificatesigningrequests,
        Kind::Validatingwebhookconfigurations,
        Kind::Mutatingwebhookconfigurations,
        Kind::Validatingadmissionpolicies,
        Kind::Validatingadmissionpolicybindings,
        Kind::Horizontalpodautoscalers,
        Kind::Poddisruptionbudgets,
        Kind::Roles,
        Kind::Clusterroles,
        Kind::Rolebindings,
        Kind::Clusterrolebindings,
        Kind::Events,
        Kind::Customresourcedefinitions,
        Kind::Pods,
        Kind::Deployments,
        Kind::Statefulsets,
        Kind::Replicasets,
        Kind::Daemonsets,
        Kind::Services,
        Kind::Namespaces,
    ] {
        let (object, events) = fixture(kind);
        let server = Server::start(false, move |request| {
            (
                200,
                if request.contains("/events?") {
                    events
                } else {
                    object
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "details", config(&server.url(false)));
            let reference = target(id.clone(), kind);
            let detail = resource_detail::load(&cache, reference.clone())
                .await
                .unwrap();
            let json = serde_json::to_value(&detail).unwrap();
            assert_eq!(json["reference"], serde_json::to_value(reference).unwrap());
            assert_eq!(json["conditions"][0]["status"], "False");
            assert_eq!(json["events"].as_array().unwrap().len(), 1);
            assert_eq!(json["events"][0]["message"], "aguardando");
            assert_eq!(json["eventsPartial"], true);
            assert!(!json.to_string().contains("opaque-private-token"));
            let yaml: Value = serde_saphyr::from_str(json["yaml"].as_str().unwrap()).unwrap();
            assert_eq!(yaml["metadata"]["labels"]["app"], "web");
            let requests = server.requests.lock().unwrap();
            assert_eq!(requests.len(), 2);
            let expected = match kind {
                Kind::Deployments => "/apis/apps/v1/namespaces/team-a/deployments/web",
                Kind::Statefulsets => "/apis/apps/v1/namespaces/team-a/statefulsets/web",
                Kind::Replicasets => "/apis/apps/v1/namespaces/team-a/replicasets/web",
                Kind::Daemonsets => "/apis/apps/v1/namespaces/team-a/daemonsets/web",
                Kind::Jobs => "/apis/batch/v1/namespaces/team-a/jobs/web",
                Kind::Cronjobs => "/apis/batch/v1/namespaces/team-a/cronjobs/web",
                Kind::Pods => "/api/v1/namespaces/team-a/pods/web",
                Kind::Configmaps => "/api/v1/namespaces/team-a/configmaps/web",
                Kind::Serviceaccounts => "/api/v1/namespaces/team-a/serviceaccounts/web",
                Kind::Persistentvolumeclaims => {
                    "/api/v1/namespaces/team-a/persistentvolumeclaims/web"
                }
                Kind::Secrets => "/api/v1/namespaces/team-a/secrets/web",
                Kind::Services => "/api/v1/namespaces/team-a/services/web",
                Kind::Namespaces => "/api/v1/namespaces/web",
                Kind::Events => "/api/v1/namespaces/team-a/events/web",
                Kind::Customresourcedefinitions => {
                    "/apis/apiextensions.k8s.io/v1/customresourcedefinitions/web"
                }
                Kind::Nodes => "/api/v1/nodes/web",
                Kind::Persistentvolumes => "/api/v1/persistentvolumes/web",
                Kind::Storageclasses => "/apis/storage.k8s.io/v1/storageclasses/web",
                Kind::Ingressclasses => "/apis/networking.k8s.io/v1/ingressclasses/web",
                Kind::Priorityclasses => "/apis/scheduling.k8s.io/v1/priorityclasses/web",
                Kind::Runtimeclasses => "/apis/node.k8s.io/v1/runtimeclasses/web",
                Kind::Csidrivers => "/apis/storage.k8s.io/v1/csidrivers/web",
                Kind::Csinodes => "/apis/storage.k8s.io/v1/csinodes/web",
                Kind::Volumeattachments => "/apis/storage.k8s.io/v1/volumeattachments/web",
                Kind::Volumeattributesclasses => {
                    "/apis/storage.k8s.io/v1/volumeattributesclasses/web"
                }
                Kind::Leases => "/apis/coordination.k8s.io/v1/namespaces/team-a/leases/web",
                Kind::Limitranges => "/api/v1/namespaces/team-a/limitranges/web",
                Kind::Resourcequotas => "/api/v1/namespaces/team-a/resourcequotas/web",
                Kind::Podtemplates => "/api/v1/namespaces/team-a/podtemplates/web",
                Kind::Certificatesigningrequests => {
                    "/apis/certificates.k8s.io/v1/certificatesigningrequests/web"
                }
                Kind::Validatingwebhookconfigurations => {
                    "/apis/admissionregistration.k8s.io/v1/validatingwebhookconfigurations/web"
                }
                Kind::Mutatingwebhookconfigurations => {
                    "/apis/admissionregistration.k8s.io/v1/mutatingwebhookconfigurations/web"
                }
                Kind::Validatingadmissionpolicies => {
                    "/apis/admissionregistration.k8s.io/v1/validatingadmissionpolicies/web"
                }
                Kind::Validatingadmissionpolicybindings => {
                    "/apis/admissionregistration.k8s.io/v1/validatingadmissionpolicybindings/web"
                }
                Kind::Poddisruptionbudgets => {
                    "/apis/policy/v1/namespaces/team-a/poddisruptionbudgets/web"
                }
                Kind::Roles => "/apis/rbac.authorization.k8s.io/v1/namespaces/team-a/roles/web",
                Kind::Clusterroles => "/apis/rbac.authorization.k8s.io/v1/clusterroles/web",
                Kind::Rolebindings => {
                    "/apis/rbac.authorization.k8s.io/v1/namespaces/team-a/rolebindings/web"
                }
                Kind::Clusterrolebindings => {
                    "/apis/rbac.authorization.k8s.io/v1/clusterrolebindings/web"
                }
                Kind::Horizontalpodautoscalers => {
                    "/apis/autoscaling/v2/namespaces/team-a/horizontalpodautoscalers/web"
                }
                Kind::Ingresses => "/apis/networking.k8s.io/v1/namespaces/team-a/ingresses/web",
                Kind::Networkpolicies => {
                    "/apis/networking.k8s.io/v1/namespaces/team-a/networkpolicies/web"
                }
                Kind::Endpointslices => {
                    "/apis/discovery.k8s.io/v1/namespaces/team-a/endpointslices/web"
                }
                Kind::Helmreleases => unreachable!("a release has its own detail test"),
            };
            assert!(
                requests[0].starts_with(&format!("GET {expected}?"))
                    || requests[0].starts_with(&format!("GET {expected} "))
            );
            let event_path = if kind.cluster_scoped() {
                "/api/v1/events?"
            } else {
                "/api/v1/namespaces/team-a/events?"
            };
            assert!(requests[1].starts_with(&format!("GET {event_path}")));
            assert!(requests[1].contains("fieldSelector=involvedObject.uid%3Duid-1"));
            assert!(requests[1].contains("limit=500"));
        });
    }
}

#[test]
fn detail_and_events_failures_are_sanitized_and_event_denial_keeps_yaml() {
    for kind in [
        Kind::Jobs,
        Kind::Cronjobs,
        Kind::Nodes,
        Kind::Endpointslices,
        Kind::Ingresses,
        Kind::Networkpolicies,
        Kind::Configmaps,
        Kind::Serviceaccounts,
        Kind::Persistentvolumeclaims,
        Kind::Persistentvolumes,
        Kind::Storageclasses,
        Kind::Ingressclasses,
        Kind::Priorityclasses,
        Kind::Runtimeclasses,
        Kind::Csidrivers,
        Kind::Csinodes,
        Kind::Volumeattachments,
        Kind::Volumeattributesclasses,
        Kind::Leases,
        Kind::Limitranges,
        Kind::Resourcequotas,
        Kind::Podtemplates,
        Kind::Certificatesigningrequests,
        Kind::Validatingwebhookconfigurations,
        Kind::Mutatingwebhookconfigurations,
        Kind::Validatingadmissionpolicies,
        Kind::Validatingadmissionpolicybindings,
        Kind::Horizontalpodautoscalers,
        Kind::Poddisruptionbudgets,
        Kind::Roles,
        Kind::Clusterroles,
        Kind::Rolebindings,
        Kind::Clusterrolebindings,
        Kind::Events,
        Kind::Customresourcedefinitions,
        Kind::Pods,
        Kind::Statefulsets,
        Kind::Replicasets,
        Kind::Daemonsets,
    ] {
        for phase in ["detail", "events"] {
            for status in [401, 403, 404, 500] {
                let (object, _) = fixture(kind);
                let body: &'static str = Box::leak(json!({"apiVersion":"v1","kind":"Status","status":"Failure","reason":"Denied", "code":status,
                "message":"synthetic-secret https://private.invalid"}).to_string().into_boxed_str());
                let server = Server::start(false, move |request| {
                    if phase == "detail" || request.contains("/events?") {
                        (status, body)
                    } else {
                        (200, object)
                    }
                });
                tauri::async_runtime::block_on(async {
                    let cache = ClientCache::default();
                    let id = register(&cache, "errors", config(&server.url(false)));
                    let result = resource_detail::load(&cache, target(id, kind)).await;
                    let message = if phase == "detail" {
                        result.unwrap_err()
                    } else {
                        let detail = serde_json::to_value(result.unwrap()).unwrap();
                        assert!(detail["yaml"].as_str().unwrap().contains(&kind.gvk().kind));
                        assert_eq!(detail["events"], json!([]));
                        assert_eq!(detail["eventsPartial"], false);
                        detail["eventsError"].as_str().unwrap().to_string()
                    };
                    assert!(message.contains(&status.to_string()));
                    assert!(
                        !message.contains("synthetic-secret")
                            && !message.contains("private.invalid")
                    );
                    let requests = server.requests.lock().unwrap();
                    assert_eq!(
                        requests.len(),
                        if phase == "detail" {
                            if status == 401 { 2 } else { 1 }
                        } else if status == 401 {
                            3
                        } else {
                            2
                        }
                    );
                });
            }
        }
    }
}

#[test]
fn recreated_resources_are_rejected_before_fetching_events_and_invalid_targets_do_no_io() {
    for kind in [
        Kind::Jobs,
        Kind::Cronjobs,
        Kind::Nodes,
        Kind::Endpointslices,
        Kind::Ingresses,
        Kind::Networkpolicies,
        Kind::Configmaps,
        Kind::Serviceaccounts,
        Kind::Persistentvolumeclaims,
        Kind::Persistentvolumes,
        Kind::Storageclasses,
        Kind::Ingressclasses,
        Kind::Priorityclasses,
        Kind::Runtimeclasses,
        Kind::Csidrivers,
        Kind::Csinodes,
        Kind::Volumeattachments,
        Kind::Volumeattributesclasses,
        Kind::Leases,
        Kind::Limitranges,
        Kind::Resourcequotas,
        Kind::Podtemplates,
        Kind::Certificatesigningrequests,
        Kind::Validatingwebhookconfigurations,
        Kind::Mutatingwebhookconfigurations,
        Kind::Validatingadmissionpolicies,
        Kind::Validatingadmissionpolicybindings,
        Kind::Horizontalpodautoscalers,
        Kind::Poddisruptionbudgets,
        Kind::Roles,
        Kind::Clusterroles,
        Kind::Rolebindings,
        Kind::Clusterrolebindings,
        Kind::Events,
        Kind::Customresourcedefinitions,
        Kind::Pods,
        Kind::Statefulsets,
        Kind::Replicasets,
        Kind::Daemonsets,
    ] {
        let (object, _) = fixture(kind);
        let object: &'static str = Box::leak(object.replace("uid-1", "uid-2").into_boxed_str());
        let server = Server::start(false, move |_| (200, object));
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "recreated", config(&server.url(false)));
            let reference = target(id, kind);
            assert!(
                resource_detail::load(&cache, reference.clone())
                    .await
                    .unwrap_err()
                    .contains("recriado")
            );
            assert_eq!(server.requests.lock().unwrap().len(), 1);
            let mut invalid = reference.clone();
            invalid.uid = "uid,other=1".into();
            assert!(resource_detail::load(&cache, invalid).await.is_err());
            assert_eq!(server.requests.lock().unwrap().len(), 1);
            // An API outside the catalog is only reached through its own CRD: the object of
            // the catalog kind is never fetched for it, and the core group is never custom.
            let mut other = reference;
            other.resource = "widgets".into();
            assert!(resource_detail::load(&cache, other).await.is_err());
            assert!(
                server.requests.lock().unwrap()[1..]
                    .iter()
                    .all(|r| r.contains("/customresourcedefinitions/widgets."))
            );
        });
    }
}

#[test]
fn details_cancel_during_get_or_events_and_reject_connection_revision_changes() {
    for phase in ["detail", "events", "revision"] {
        let (object, events) = fixture(Kind::Pods);
        let (started, ready) = tokio::sync::oneshot::channel();
        let started = Mutex::new(Some(started));
        let (release, released) = std::sync::mpsc::channel();
        let server = Server::start(false, move |request| {
            if (phase == "detail" || request.contains("/events?"))
                && let Some(started) = started.lock().unwrap().take()
            {
                started.send(()).unwrap();
                released.recv_timeout(Duration::from_secs(3)).unwrap();
            }
            (
                200,
                if request.contains("/events?") {
                    events
                } else {
                    object
                },
            )
        });
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "cancel-detail", config(&server.url(false)));
            let queries = Arc::new(query_control::Queries::default());
            let ticket = |generation| {
                serde_json::from_value(json!({"lane":"detail","generation":generation})).unwrap()
            };
            let worker = {
                let cache = cache.clone();
                let id = id.clone();
                let queries = queries.clone();
                tauri::async_runtime::spawn(async move {
                    queries
                        .run(
                            "main",
                            ticket(1),
                            resource_detail::load(&cache, target(id, Kind::Pods)),
                        )
                        .await
                })
            };
            tokio::time::timeout(Duration::from_secs(2), ready)
                .await
                .unwrap()
                .unwrap();
            if phase == "revision" {
                cache.connections.renew(&[id]).unwrap();
                release.send(()).unwrap();
            } else {
                queries.cancel("main", ticket(2)).unwrap();
            }
            let result = tokio::time::timeout(Duration::from_secs(1), worker)
                .await
                .unwrap()
                .unwrap();
            assert!(result.is_err());
            if phase != "revision" {
                assert_eq!(result.unwrap_err(), "Consulta cancelada.");
                release.send(()).unwrap();
            }
        });
    }
}

#[test]
fn secret_detail_is_an_explicit_get_without_events_or_association() {
    const SECRET: &str = r#"{"apiVersion":"v1","kind":"Secret","metadata":{"name":"web","namespace":"team-a","uid":"uid-1"},"type":"Opaque","data":{"synthetic":"c3ludGhldGlj"}}"#;
    let server = Server::start(false, |_| (200, SECRET));
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "synthetic", config(&server.url(false)));
        assert!(server.requests.lock().unwrap().is_empty());
        let detail = resource_detail::load(&cache, target(id, Kind::Secrets))
            .await
            .unwrap();
        let detail = serde_json::to_value(detail).unwrap();
        let yaml: Value = serde_saphyr::from_str(detail["yaml"].as_str().unwrap()).unwrap();
        assert_eq!(yaml["data"]["synthetic"], "c3ludGhldGlj");
        assert!(detail["events"].as_array().unwrap().is_empty());
        assert_eq!(detail["eventsError"], Value::Null);
        let requests = server.requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert!(requests[0].starts_with("GET /api/v1/namespaces/team-a/secrets/web "));
    });
}

#[test]
fn secret_detail_rbac_recreation_and_malformed_responses_are_safe() {
    for code in [200, 403, 404, 500] {
        let body: &'static str = Box::leak(if code == 200 {
            json!({"apiVersion":"v1","kind":"Secret","metadata":{"name":"web","namespace":"team-a","uid":"uid-2"},"data":{"key":"synthetic-sensitive"}}).to_string()
        } else {
            json!({"kind":"Status","apiVersion":"v1","code":code,"message":"synthetic-sensitive https://private.invalid","reason":"Denied"}).to_string()
        }.into_boxed_str());
        let server = Server::start(false, move |_| (code, body));
        tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "synthetic", config(&server.url(false)));
            let error = resource_detail::load(&cache, target(id, Kind::Secrets))
                .await
                .unwrap_err();
            assert!(!error.contains("synthetic-sensitive") && !error.contains("private.invalid"));
            assert!(error.contains(if code == 200 { "recriado" } else { "HTTP" }));
            assert_eq!(server.requests.lock().unwrap().len(), 1);
        });
    }
}

#[test]
fn podtemplate_detail_is_an_explicit_get_with_namespaced_events_and_no_container_targets() {
    // The template reaches the screen only through this explicit detail, as it does for a
    // Deployment; the Secret it refers to is never fetched, and no container can be opened.
    const TEMPLATE: &str = r#"{"apiVersion":"v1","kind":"PodTemplate","metadata":{"name":"web","namespace":"team-a","uid":"uid-1"},"template":{"spec":{"containers":[{"name":"app","image":"example.invalid/app:1","command":["run"],"env":[{"name":"TOKEN","valueFrom":{"secretKeyRef":{"name":"creds","key":"k"}}}]}]}}}"#;
    let (_, events) = fixture(Kind::Podtemplates);
    let server = Server::start(false, move |request| {
        (
            200,
            if request.contains("/events?") {
                events
            } else {
                TEMPLATE
            },
        )
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "synthetic", config(&server.url(false)));
        let detail = resource_detail::load(&cache, target(id, Kind::Podtemplates))
            .await
            .unwrap();
        let detail = serde_json::to_value(detail).unwrap();
        let yaml: Value = serde_saphyr::from_str(detail["yaml"].as_str().unwrap()).unwrap();
        assert_eq!(yaml["template"]["spec"]["containers"][0]["name"], "app");
        assert_eq!(detail["kind"], "PodTemplate");
        assert!(detail["containers"].as_array().unwrap().is_empty());
        assert_eq!(detail["events"].as_array().unwrap().len(), 1);
        let requests = server.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests[0].starts_with("GET /api/v1/namespaces/team-a/podtemplates/web "));
        assert!(requests[1].starts_with("GET /api/v1/namespaces/team-a/events?"));
        assert!(
            requests
                .iter()
                .all(|r| !r.contains("/secrets") && !r.contains("/pods"))
        );
    });
}
