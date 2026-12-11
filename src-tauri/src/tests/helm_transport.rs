//! Helm releases over a real loopback transport: only metadata is ever requested, the
//! payload of a record never leaves even when the server sends it, the three list states stay
//! apart, and no writer touches a release record. Synthetic API only, never a cluster.
use super::resource_apply_transport::{Reply, Request, WriteServer, reply, status};
use super::*;
use delete_batch::DeleteHub;
use resource_apply::{ApplyRequest, Writes};
use resources::ResourceRef;
use serde_json::json;

const PAYLOAD: &str = "H4sIAAAAAAAAA-synthetic-chart-values-and-credentials";
const DISCOVERY: &str = r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[{"name":"secrets","singularName":"secret","namespaced":true,"kind":"Secret","verbs":["list","get","delete","patch"]}]}"#;

fn record(namespace: &str, release: &str, revision: u32, status: &str) -> Value {
    json!({
        "metadata": {
            "name": format!("sh.helm.release.v1.{release}.v{revision}"),
            "namespace": namespace,
            "uid": format!("uid-{release}-{revision}"),
            "resourceVersion": "100",
            "creationTimestamp": format!("2026-10-21T11:{:02}:00Z", revision.min(59)),
            "labels": {"owner": "helm", "name": release, "version": revision.to_string(), "status": status}
        },
        // What a server that ignores the metadata request would add: it must never be read.
        "type": "helm.sh/release.v1",
        "data": {"release": PAYLOAD}
    })
}

fn list_of(items: Vec<Value>, token: Option<&str>) -> Value {
    json!({"kind": "PartialObjectMetadataList", "apiVersion": "meta.k8s.io/v1",
        "metadata": token.map(|t| json!({"continue": t})).unwrap_or(json!({})), "items": items})
}

fn is_secret_list(request: &Request) -> bool {
    request.method() == "GET" && request.target().contains("/secrets?")
}

fn accept(request: &Request) -> String {
    request
        .header("accept")
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn discovery_or_not_found(request: &Request) -> Option<Reply> {
    (request.method() == "GET" && request.target() == "/api/v1").then(|| reply(200, DISCOVERY))
}

fn release_reference(id: &str, release: &str, revision: u32) -> ResourceRef {
    ResourceRef {
        connection_id: id.into(),
        group: String::new(),
        version: "v1".into(),
        resource: "helmreleases".into(),
        namespace: Some("team-a".into()),
        name: format!("sh.helm.release.v1.{release}.v{revision}"),
        uid: format!("uid-{release}-{revision}"),
    }
}

fn list_releases(
    server: &WriteServer,
    namespace: Option<&str>,
    query: Option<resources::ServerQuery>,
) -> resources::ContextResult {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "helm", config(&server.url()));
        let mut request = server_request(vec![id]);
        request.kind = Kind::Helmreleases;
        request.namespace = namespace.map(str::to_string);
        request.query = query;
        resource_query::list(cache, request)
            .await
            .unwrap()
            .remove(0)
    })
}

#[test]
fn releases_list_by_metadata_only_across_all_pages_and_keep_only_the_latest_revision() {
    for namespace in [Some("team-a"), None] {
        let server = WriteServer::start(|request| {
            if let Some(found) = discovery_or_not_found(request) {
                return found;
            }
            if is_secret_list(request) {
                return if request.target().contains("continue=") {
                    reply(
                        200,
                        list_of(
                            vec![
                                record("team-a", "web", 3, "deployed"),
                                record("team-a", "db", 1, "failed"),
                            ],
                            None,
                        ),
                    )
                } else {
                    // A hostile first page: a non-Helm Secret the selector should have kept out,
                    // and a record that carries its payload.
                    let mut foreign = record("team-a", "web", 9, "deployed");
                    foreign["metadata"]["labels"]["owner"] = json!("not-helm");
                    reply(
                        200,
                        list_of(
                            vec![
                                record("team-a", "web", 1, "superseded"),
                                record("team-a", "web", 2, "superseded"),
                                foreign,
                            ],
                            Some("private-next"),
                        ),
                    )
                };
            }
            reply(404, status(404, "NotFound", "unexpected", json!([])))
        });
        let result = list_releases(&server, namespace, None);
        assert!(result.ok && !result.denied && !result.partial, "{result:?}");
        assert!(result.continuation.is_none());
        assert_eq!(result.rows.len(), 2);
        let web = result
            .rows
            .iter()
            .find(|r| r.name.as_deref() == Some("web"))
            .unwrap();
        assert_eq!(web.ready.as_deref(), Some("3"));
        assert_eq!(web.status.as_deref(), Some("deployed"));
        assert_eq!(web.detail.as_deref(), Some("Revisões guardadas: 3"));
        let reference = web.reference.as_ref().unwrap();
        assert_eq!(reference.resource, "helmreleases");
        assert_eq!(reference.name, "sh.helm.release.v1.web.v3");
        let wire = serde_json::to_string(&result).unwrap();
        for private in [PAYLOAD, "private-next", "helm.sh/release.v1", "not-helm"] {
            assert!(!wire.contains(private), "{private} reached the IPC: {wire}");
        }
        let requests = server.requests.lock().unwrap();
        let lists: Vec<&Request> = requests.iter().filter(|r| is_secret_list(r)).collect();
        assert_eq!(
            lists.len(),
            2,
            "both pages are read to find the latest revision"
        );
        for list in &lists {
            assert_eq!(
                accept(list),
                "application/json;as=partialobjectmetadatalist;g=meta.k8s.io;v=v1"
            );
            let target = list.target();
            assert!(target.contains("labelSelector=owner%3Dhelm"), "{target}");
            assert!(
                target.contains("fieldSelector=type%3Dhelm.sh%2Frelease.v1"),
                "{target}"
            );
            assert!(target.contains("limit=500"), "{target}");
            let path = if namespace.is_some() {
                "GET /api/v1/namespaces/team-a/secrets?"
            } else {
                "GET /api/v1/secrets?"
            };
            assert!(list.head.starts_with(path), "{}", list.head);
        }
        // Only reads, and only of the Secrets API: no Pod, Event, Node or other Secret request.
        assert!(requests.iter().all(|r| r.method() == "GET"));
        assert!(
            requests
                .iter()
                .all(|r| r.target() == "/api/v1" || r.target().contains("/secrets?"))
        );
    }
}

#[test]
fn the_name_search_and_the_label_filter_narrow_the_records_without_leaving_the_selector() {
    let server = WriteServer::start(|request| {
        discovery_or_not_found(request).unwrap_or_else(|| {
            reply(
                200,
                list_of(vec![record("team-a", "web", 1, "deployed")], None),
            )
        })
    });
    let result = list_releases(
        &server,
        None,
        Some(resources::ServerQuery {
            exact_name: "web".into(),
            label_selector: "team=a".into(),
        }),
    );
    assert!(result.ok && result.rows.len() == 1);
    let requests = server.requests.lock().unwrap();
    let list = requests.iter().find(|r| is_secret_list(r)).unwrap();
    // `owner=helm` stays first; the search is the release name, not the record name.
    assert!(
        list.target()
            .contains("labelSelector=owner%3Dhelm%2Cname%3Dweb%2Cteam%3Da"),
        "{}",
        list.target()
    );
    assert!(
        !list.target().contains("metadata.name"),
        "{}",
        list.target()
    );
}

#[test]
fn the_page_ceiling_cuts_the_list_short_and_says_so_without_a_continuation() {
    let server = WriteServer::start(|request| {
        if let Some(found) = discovery_or_not_found(request) {
            return found;
        }
        reply(
            200,
            list_of(vec![record("team-a", "web", 1, "deployed")], Some("more")),
        )
    });
    let result = list_releases(&server, None, None);
    assert!(result.ok && result.partial, "{result:?}");
    assert!(result.continuation.is_none());
    assert_eq!(result.rows.len(), 1);
    let lists = server
        .requests
        .lock()
        .unwrap()
        .iter()
        .filter(|r| is_secret_list(r))
        .count();
    assert_eq!(lists, MAX_PAGES);
}

#[test]
fn empty_denied_and_unavailable_are_three_different_answers() {
    // empty: the cluster answered and has no release
    let server = WriteServer::start(|request| {
        discovery_or_not_found(request).unwrap_or_else(|| reply(200, list_of(vec![], None)))
    });
    let empty = list_releases(&server, None, None);
    assert!(
        empty.ok
            && empty.rows.is_empty()
            && !empty.denied
            && !empty.partial
            && empty.error.is_none()
    );

    for code in [403u16, 404, 500] {
        let server = WriteServer::start(move |request| {
            discovery_or_not_found(request).unwrap_or_else(|| {
                reply(
                    code,
                    status(
                        code,
                        "Failure",
                        "synthetic-sensitive https://private.invalid",
                        json!([]),
                    ),
                )
            })
        });
        let result = list_releases(&server, None, None);
        assert!(!result.ok && result.rows.is_empty(), "{code}");
        assert_eq!(result.denied, code == 403, "{code}");
        assert!(result.error.is_some());
        let wire = serde_json::to_string(&result).unwrap();
        assert!(
            !wire.contains("synthetic-sensitive") && !wire.contains("private.invalid"),
            "{wire}"
        );
        // Never a fallback to a full list: every list asked for metadata.
        let requests = server.requests.lock().unwrap();
        assert!(
            requests
                .iter()
                .filter(|r| is_secret_list(r))
                .all(|r| accept(r).contains("as=partialobjectmetadatalist"))
        );
    }
    // The Secrets API missing from the cluster: unavailable, not empty and not denied.
    let server = WriteServer::start(|request| {
        if request.method() == "GET" && request.target() == "/api/v1" {
            return reply(
                200,
                r#"{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"v1","resources":[]}"#,
            );
        }
        reply(404, status(404, "NotFound", "x", json!([])))
    });
    let missing = list_releases(&server, None, None);
    assert!(!missing.ok && !missing.denied && missing.rows.is_empty());
}

fn detail_server(revisions: Vec<Value>, revisions_reply: Option<u16>) -> WriteServer {
    WriteServer::start(move |request| {
        if let Some(found) = discovery_or_not_found(request) {
            return found;
        }
        if is_secret_list(request) {
            return match revisions_reply {
                Some(code) => reply(
                    code,
                    status(code, "Failure", "synthetic-sensitive", json!([])),
                ),
                None => reply(200, list_of(revisions.clone(), None)),
            };
        }
        if request.method() == "GET"
            && request
                .target()
                .starts_with("/api/v1/namespaces/team-a/secrets/sh.helm.release.v1.web.v3")
        {
            // The full object, payload included, although the metadata form was requested.
            let mut full = record("team-a", "web", 3, "deployed");
            full["apiVersion"] = json!("v1");
            full["kind"] = json!("Secret");
            return reply(200, full);
        }
        reply(404, status(404, "NotFound", "unexpected", json!([])))
    })
}

fn open_detail(
    server: &WriteServer,
    reference: impl FnOnce(String) -> ResourceRef,
) -> Result<Value, String> {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "helm", config(&server.url()));
        resource_detail::load(&cache, reference(id))
            .await
            .map(|d| serde_json::to_value(d).unwrap())
    })
}

#[test]
fn the_detail_of_a_release_reads_metadata_and_the_history_and_never_the_payload() {
    let server = detail_server(
        vec![
            record("team-a", "web", 1, "superseded"),
            record("team-a", "web", 3, "deployed"),
            record("team-a", "web", 2, "failed"),
            // another release's record, listed by a server that ignored the name filter
            record("team-a", "db", 7, "deployed"),
        ],
        None,
    );
    let detail = open_detail(&server, |id| release_reference(&id, "web", 3)).unwrap();
    let wire = detail.to_string();
    assert!(
        !wire.contains(PAYLOAD),
        "the payload reached the IPC: {wire}"
    );
    assert!(!wire.contains("helm.sh/release.v1"));
    assert_eq!(detail["kind"], "HelmRelease");
    assert_eq!(detail["metadata"]["name"], "sh.helm.release.v1.web.v3");
    assert_eq!(detail["metadata"]["labels"]["status"], "deployed");
    assert_eq!(detail["events"], json!([]));
    assert_eq!(detail["conditions"], json!([]));
    // The history, newest first, of this release only.
    assert_eq!(
        detail["revisions"],
        json!([
            {"revision": 3, "status": "deployed", "updated": "2026-10-21T11:03:00Z"},
            {"revision": 2, "status": "failed", "updated": "2026-10-21T11:02:00Z"},
            {"revision": 1, "status": "superseded", "updated": "2026-10-21T11:01:00Z"},
        ])
    );
    assert!(detail.get("revisionsError").is_none() && detail.get("revisionsPartial").is_none());
    // The YAML is the metadata the cluster reported, not the object.
    let yaml: Value = serde_saphyr::from_str(detail["yaml"].as_str().unwrap()).unwrap();
    assert_eq!(yaml["kind"], "PartialObjectMetadata");
    assert!(yaml.get("data").is_none() && yaml.get("type").is_none());
    let requests = server.requests.lock().unwrap();
    let get = requests
        .iter()
        .find(|r| r.target().contains("/secrets/sh.helm.release.v1.web.v3"))
        .unwrap();
    assert_eq!(
        accept(get),
        "application/json;as=partialobjectmetadata;g=meta.k8s.io;v=v1"
    );
    let list = requests.iter().find(|r| is_secret_list(r)).unwrap();
    assert!(
        list.target()
            .contains("labelSelector=owner%3Dhelm%2Cname%3Dweb"),
        "{}",
        list.target()
    );
    assert!(accept(list).contains("as=partialobjectmetadatalist"));
    // No Event, no other object.
    assert!(
        requests
            .iter()
            .all(|r| r.method() == "GET" && !r.target().contains("/events"))
    );
}

#[test]
fn a_history_that_cannot_be_read_does_not_hide_the_release() {
    let server = detail_server(vec![], Some(403));
    let detail = open_detail(&server, |id| release_reference(&id, "web", 3)).unwrap();
    assert!(detail.get("revisions").is_none());
    assert!(detail["revisionsError"].as_str().unwrap().len() > 3);
    assert!(!detail.to_string().contains("synthetic-sensitive"));
    assert_eq!(detail["metadata"]["name"], "sh.helm.release.v1.web.v3");
}

#[test]
fn a_release_record_that_is_another_object_now_is_refused() {
    let server = detail_server(vec![], None);
    // The same name under another UID (the record was replaced after the row was listed).
    let error = open_detail(&server, |id| ResourceRef {
        uid: "uid-other".into(),
        ..release_reference(&id, "web", 3)
    })
    .unwrap_err();
    assert!(error.contains("recriado"), "{error}");
    // A Secret that is not a Helm record is never shown as a release.
    let plain = WriteServer::start(|request| {
        if is_secret_list(request) {
            return reply(200, list_of(vec![], None));
        }
        let mut object = record("team-a", "web", 3, "deployed");
        object["metadata"]["labels"] = json!({"app": "web"});
        reply(200, object)
    });
    let error = open_detail(&plain, |id| release_reference(&id, "web", 3)).unwrap_err();
    assert!(error.contains("recriado"), "{error}");
    assert!(!error.contains(PAYLOAD));
}

#[test]
fn opening_the_record_as_a_secret_drops_its_payload_before_the_screen() {
    let server = detail_server(vec![], None);
    let detail = open_detail(&server, |id| ResourceRef {
        resource: "secrets".into(),
        ..release_reference(&id, "web", 3)
    })
    .unwrap();
    let wire = detail.to_string();
    assert!(!wire.contains(PAYLOAD), "{wire}");
    let yaml: Value = serde_saphyr::from_str(detail["yaml"].as_str().unwrap()).unwrap();
    assert!(yaml.get("data").is_none());
    assert_eq!(yaml["metadata"]["labels"]["owner"], "helm");
}

#[test]
fn a_release_has_no_relations_no_live_updates_and_no_writers() {
    let server = detail_server(vec![], None);
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "helm", config(&server.url()));
        let reference = release_reference(&id, "web", 3);
        assert!(relations::load(&cache, reference.clone()).await.is_err());

        // delete, one: refused before any request
        let writes = Writes::default();
        let error =
            resource_delete::delete_one(&cache, &writes, reference.clone(), &reference.name)
                .await
                .unwrap_err();
        assert_eq!(error, helm::BLOCKED);

        // edit, apply and patch: refused with the same sentence
        let yaml = "apiVersion: meta.k8s.io/v1\nkind: PartialObjectMetadata\nmetadata:\n  name: sh.helm.release.v1.web.v3\n";
        assert_eq!(
            resource_edit::review(&reference, yaml, yaml).unwrap_err(),
            helm::BLOCKED
        );
        let request = ApplyRequest {
            reference: reference.clone(),
            original: yaml.into(),
            edited: yaml.into(),
            dry_run: true,
            force: false,
        };
        assert_eq!(
            resource_apply::run(&cache, &writes, request)
                .await
                .unwrap_err(),
            helm::BLOCKED
        );
        assert_eq!(
            resource_patch::prepare(
                &reference,
                yaml,
                "metadata: {}",
                resource_patch::PatchStrategy::Merge
            )
            .err()
            .unwrap(),
            helm::BLOCKED
        );

        // batch: the whole batch is refused before anything is sent
        let hub = DeleteHub::default();
        let items = vec![reference.clone()];
        let names = vec![reference.name.clone()];
        assert_eq!(
            hub.start(&cache, &writes, "window", items, &names)
                .err()
                .unwrap(),
            helm::BLOCKED
        );
    });
    let requests = server.requests.lock().unwrap();
    assert!(
        requests.iter().all(|r| r.method() == "GET"),
        "a writer sent a request"
    );
    assert!(
        requests.is_empty(),
        "something was requested: {:?}",
        requests.iter().map(|r| r.target()).collect::<Vec<_>>()
    );
    let live = watch::WatchRequest {
        connection_id: "c".into(),
        kind: Some(Kind::Helmreleases),
        custom: None,
        namespace: None,
        query: None,
    };
    assert!(live.scope().is_err());
}

#[test]
fn the_record_of_a_release_is_never_deleted_or_edited_as_a_secret_either() {
    // The record opened and written through the generic Secret paths: the live object is a Helm
    // record, so the delete and the apply stop before sending anything.
    let live = {
        let mut object = record("team-a", "web", 3, "deployed");
        object["apiVersion"] = json!("v1");
        object["kind"] = json!("Secret");
        object
    };
    let target_path = "/api/v1/namespaces/team-a/secrets/sh.helm.release.v1.web.v3";
    let server = WriteServer::start(move |request| {
        if request.method() == "GET" && request.target().starts_with(target_path) {
            reply(200, &live)
        } else {
            reply(
                200,
                json!({"apiVersion": "v1", "kind": "Status", "status": "Success", "code": 200}),
            )
        }
    });
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "helm", config(&server.url()));
        let writes = Writes::default();
        let secret = ResourceRef {
            resource: "secrets".into(),
            ..release_reference(&id, "web", 3)
        };
        let outcome = resource_delete::delete_one(&cache, &writes, secret.clone(), &secret.name)
            .await
            .unwrap();
        assert_eq!(outcome.state(), "failed");
        assert_eq!(outcome.message(), helm::BLOCKED);

        // Through a batch: the record fails like a single delete.
        let hub = DeleteHub::default();
        let items = vec![secret.clone()];
        let names = vec![secret.name.clone()];
        let started = hub.start(&cache, &writes, "window", items, &names).unwrap();
        let poll = loop {
            let poll = hub.poll("window", &started.id, 0).unwrap();
            if poll.done {
                break poll;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        };
        let shown = serde_json::to_value(&poll).unwrap();
        assert_eq!(shown["results"][0]["outcome"]["state"], "failed");
        assert_eq!(shown["results"][0]["outcome"]["message"], helm::BLOCKED);

        // The editor of the Secret: the YAML the detail showed names a record of Helm.
        let yaml = "apiVersion: v1\nkind: Secret\ntype: helm.sh/release.v1\nmetadata:\n  name: sh.helm.release.v1.web.v3\n  namespace: team-a\n  uid: uid-web-3\n  resourceVersion: \"100\"\n  labels:\n    owner: helm\n";
        assert_eq!(
            resource_edit::review(&secret, yaml, yaml).unwrap_err(),
            helm::BLOCKED
        );
    });
    assert!(server.with_method("DELETE").is_empty() && server.patches().is_empty());
}
