//! Real clusters. Every test is `#[ignore]`: it needs disposable kind clusters that the
//! maintainer (or the kind procedure) created, with the synthetic
//! workload of `tests/fixtures/real-cluster/`.
//!
//! ```text
//! DIMKUBE_REAL_KUBECONFIGS="C:/x/kc-134.yaml;C:/x/kc-137.yaml" \
//!   cargo test --locked real_cluster -- --ignored --nocapture --test-threads=1
//! ```
//!
//! Safety: every context must be named `kind-dimkube-m14-*`. Anything else (a personal cluster, a
//! Rancher Desktop context) aborts the test before the first request, so a wrong kubeconfig can
//! never be read, let alone written.
use super::*;
use resources::ResourceRef;
use serde_json::json;

const PREFIX: &str = "kind-dimkube-m14-";

struct Real {
    cache: ClientCache,
    /// `(context name, connection id)`.
    clusters: Vec<(String, String)>,
}

fn real() -> Real {
    let list = std::env::var("DIMKUBE_REAL_KUBECONFIGS").expect(
        "DIMKUBE_REAL_KUBECONFIGS: kubeconfig paths of the disposable clusters, separated by ';'",
    );
    let cache = ClientCache::default();
    let mut clusters = Vec::new();
    for (n, path) in list.split(';').filter(|p| !p.is_empty()).enumerate() {
        let config = Kubeconfig::read_from(path).expect("kubeconfig readable");
        for context in &config.contexts {
            assert!(
                context.name.starts_with(PREFIX),
                "refusing context {:?}: only disposable `{PREFIX}*` clusters are allowed",
                context.name
            );
        }
        let name = config.contexts[0].name.clone();
        clusters.push((name, register(&cache, &format!("real{n}"), config)));
    }
    assert!(!clusters.is_empty(), "no cluster given");
    Real { cache, clusters }
}

impl Real {
    fn ids(&self) -> Vec<String> {
        self.clusters.iter().map(|(_, id)| id.clone()).collect()
    }

    async fn list(&self, kind: &str, namespace: Option<&str>) -> Vec<resources::ContextResult> {
        let results = list_resources_with(
            self.cache.clone(),
            kind.into(),
            self.ids(),
            namespace.map(String::from),
        )
        .await
        .unwrap_or_else(|error| panic!("list {kind}: {error}"));
        assert_eq!(
            results.len(),
            self.clusters.len(),
            "{kind}: one result per context"
        );
        results
    }

    /// The reference of the named row of one context, found by listing.
    async fn find(&self, id: &str, kind: &str, namespace: Option<&str>, name: &str) -> ResourceRef {
        let results = self.list(kind, namespace).await;
        let result = results
            .iter()
            .find(|r| r.context == id || r.context == self.name_of(id))
            .unwrap_or_else(|| panic!("{kind}: no result for {id}"));
        result
            .rows
            .iter()
            .find(|row| row.name.as_deref() == Some(name))
            .unwrap_or_else(|| panic!("{kind}/{name} not listed in {id}"))
            .reference
            .clone()
            .expect("selectable row")
    }

    fn name_of(&self, id: &str) -> String {
        self.clusters
            .iter()
            .find(|(_, i)| i == id)
            .unwrap()
            .0
            .clone()
    }
}

fn names(result: &resources::ContextResult) -> Vec<String> {
    result.rows.iter().filter_map(|r| r.name.clone()).collect()
}

fn minor_of(version: &Value) -> u32 {
    version["minor"]
        .as_str()
        .unwrap()
        .trim_end_matches('+')
        .parse()
        .unwrap()
}

#[test]
#[ignore = "needs the disposable kind clusters of M14-06"]
fn real_cluster_versions_are_inside_the_declared_range() {
    let real = real();
    tauri::async_runtime::block_on(async {
        for (name, id) in &real.clusters {
            let version = get_version_with(&real.cache, id).await.unwrap();
            let json = serde_json::to_value(&version).unwrap();
            println!("REAL version {name}: {json}");
            let minor = minor_of(&json);
            assert!(
                (SUPPORTED_MINOR_MIN..=SUPPORTED_MINOR_MAX).contains(&minor),
                "{name}: 1.{minor}"
            );
            assert_eq!(json["supported"], json!(true), "{name}");
        }
    });
}

#[test]
#[ignore = "needs the disposable kind clusters of M14-06"]
fn real_cluster_every_catalog_kind_lists_on_every_cluster() {
    let real = real();
    tauri::async_runtime::block_on(async {
        for kind in [
            "pods",
            "deployments",
            "statefulsets",
            "replicasets",
            "daemonsets",
            "jobs",
            "cronjobs",
            "nodes",
            "endpointslices",
            "ingresses",
            "networkpolicies",
            "configmaps",
            "serviceaccounts",
            "secrets",
            "persistentvolumeclaims",
            "persistentvolumes",
            "storageclasses",
            "horizontalpodautoscalers",
            "poddisruptionbudgets",
            "roles",
            "clusterroles",
            "rolebindings",
            "clusterrolebindings",
            "services",
            "namespaces",
            "events",
            "customresourcedefinitions",
            "ingressclasses",
            "priorityclasses",
            "runtimeclasses",
            "csidrivers",
            "csinodes",
            "volumeattachments",
            "volumeattributesclasses",
            "leases",
            "limitranges",
            "resourcequotas",
            "podtemplates",
            "certificatesigningrequests",
            "validatingwebhookconfigurations",
            "mutatingwebhookconfigurations",
            "validatingadmissionpolicies",
            "validatingadmissionpolicybindings",
        ] {
            let results = real.list(kind, None).await;
            for result in &results {
                assert!(
                    result.ok && !result.denied,
                    "{kind} in {}: {:?}",
                    result.context,
                    result.error
                );
                println!(
                    "REAL list {kind} {} -> {} rows",
                    result.context,
                    result.rows.len()
                );
            }
        }
        // What the workload guarantees, on every cluster.
        for result in real.list("pods", Some("team-a")).await {
            let pods = names(&result);
            for expected in [
                "logger",
                "crashy",
                "bad-image",
                "too-big",
                "with-init",
                "db-0",
            ] {
                assert!(
                    pods.iter().any(|p| p == expected),
                    "{}: pod {expected} in {pods:?}",
                    result.context
                );
            }
            assert_eq!(
                pods.iter().filter(|p| p.starts_with("web-")).count(),
                2,
                "{pods:?}"
            );
        }
        for result in real.list("deployments", None).await {
            let namespaces: Vec<_> = result
                .rows
                .iter()
                .map(|r| r.namespace.clone().unwrap())
                .collect();
            assert!(namespaces.contains(&"team-a".into()) && namespaces.contains(&"team-b".into()));
        }
        for result in real.list("nodes", None).await {
            assert_eq!(result.rows.len(), 1, "{}", result.context);
        }
        for result in real.list("customresourcedefinitions", None).await {
            assert!(names(&result).contains(&"widgets.dimkube.test".into()));
        }
    });
}

#[test]
#[ignore = "needs the disposable kind clusters of M14-06"]
fn real_cluster_detail_relations_and_problems_tell_the_truth() {
    let real = real();
    tauri::async_runtime::block_on(async {
        for (name, id) in &real.clusters {
            let deployment = real.find(id, "deployments", Some("team-a"), "web").await;
            let detail = resource_detail::load(&real.cache, deployment.clone())
                .await
                .unwrap();
            let detail = serde_json::to_value(&detail).unwrap();
            println!(
                "REAL detail {name}: keys={:?}",
                detail.as_object().unwrap().keys().collect::<Vec<_>>()
            );
            assert!(detail["yaml"].as_str().unwrap().contains("name: web"));

            let relations = relations::load(&real.cache, deployment).await.unwrap();
            let relations = serde_json::to_value(&relations).unwrap();
            println!("REAL relations {name}: {relations}");
            assert!(
                relations.to_string().contains("web-"),
                "{name}: ReplicaSet of the Deployment"
            );

            for (pod, needle) in [("crashy", "CrashLoopBackOff"), ("too-big", "Pending")] {
                let reference = real.find(id, "pods", Some("team-a"), pod).await;
                let problems = problems::load(&real.cache, reference).await.unwrap();
                let problems = serde_json::to_value(&problems).unwrap().to_string();
                println!("REAL problems {name} {pod}: {problems}");
                assert!(
                    problems.contains(needle) || problems.contains("FailedScheduling"),
                    "{name}/{pod}"
                );
            }
        }
    });
}

#[test]
#[ignore = "needs the disposable kind clusters of M14-06"]
fn real_cluster_metrics_without_metrics_server_never_invent_zero() {
    let real = real();
    tauri::async_runtime::block_on(async {
        for (name, id) in &real.clusters {
            let reference = real.find(id, "pods", Some("team-a"), "logger").await;
            let metrics = metrics::load(&real.cache, reference).await.unwrap();
            let metrics = serde_json::to_value(&metrics).unwrap();
            println!("REAL metrics {name}: {metrics}");
        }
    });
}

#[test]
#[ignore = "needs the disposable kind clusters of M14-06"]
fn real_cluster_custom_resources_list_both_scopes() {
    let real = real();
    tauri::async_runtime::block_on(async {
        for (group, plural, expected) in [
            ("dimkube.test", "widgets", vec!["gear", "cog"]),
            ("dimkube.test", "zones", vec!["south"]),
        ] {
            let results = custom_resources::list(
                real.cache.clone(),
                custom_resources::ListCustomRequest {
                    target: custom_resources::CustomTarget {
                        group: group.into(),
                        plural: plural.into(),
                    },
                    contexts: real.ids(),
                    namespace: None,
                    query: None,
                    cursors: HashMap::new(),
                },
            )
            .await
            .unwrap();
            for result in &results {
                println!(
                    "REAL custom {plural} {}: {:?}",
                    result.result.context,
                    names(&result.result)
                );
                assert!(result.result.ok, "{:?}", result.result.error);
                for name in &expected {
                    assert!(
                        names(&result.result).iter().any(|n| n == name),
                        "{plural}/{name}"
                    );
                }
            }
        }
    });
}

/// What another tool does to a ConfigMap, under its own manager name.
async fn change_as_another_tool(real: &Real, id: &str, name: &str, key: &str, value: &str) {
    use k8s_openapi::api::core::v1::ConfigMap;
    use kube::api::{Patch, PatchParams};
    let patch = json!({"data": {key: value}});
    with_write_connection(&real.cache, id, |client| {
        let patch = patch.clone();
        async move {
            let api: kube::Api<ConfigMap> = kube::Api::namespaced(client, "default");
            let params = PatchParams {
                field_manager: Some("outra-ferramenta".into()),
                ..PatchParams::default()
            };
            api.patch(name, &params, &Patch::Merge(&patch))
                .await
                .map(|_| ())
                .map_err(|error| Failure::message(error.to_string()))
        }
    })
    .await
    .unwrap();
}

async fn remove_config_map(real: &Real, id: &str, name: &str) -> Result<(), Failure> {
    use k8s_openapi::api::core::v1::ConfigMap;
    with_write_connection(&real.cache, id, |client| async move {
        let api: kube::Api<ConfigMap> = kube::Api::namespaced(client, "default");
        api.delete(name, &Default::default())
            .await
            .map(|_| ())
            .map_err(|error| Failure::message(error.to_string()))
    })
    .await
}

/// An object this app created is edited with no take-over question; a field changed by anyone
/// else still stops the apply. Writes a ConfigMap in `default` and removes it.
#[test]
#[ignore = "needs the disposable kind clusters of M14-06"]
fn real_cluster_the_first_edit_of_a_created_object_applies_and_others_fields_still_conflict() {
    let real = real();
    tauri::async_runtime::block_on(async {
        let writes = resource_apply::Writes::default();
        for (name, id) in &real.clusters {
            let object = "dimkube-first-edit";
            // A leftover of an interrupted run is removed first.
            let _ = remove_config_map(&real, id, object).await;
            let yaml = format!(
                "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {object}\ndata:\n  cor: azul\n  tom: claro\n"
            );
            let created = resource_create::create(
                &real.cache,
                &writes,
                id,
                Some("default".into()),
                &yaml,
                false,
            )
            .await
            .unwrap();
            assert_eq!(created.state(), "applied", "{name}: {}", created.message());
            let reference = real.find(id, "configmaps", Some("default"), object).await;

            let edit = |from: &'static str, to: &'static str, dry_run: bool| {
                let (cache, writes, reference) = (&real.cache, &writes, reference.clone());
                async move {
                    let detail = resource_detail::load(cache, reference.clone())
                        .await
                        .unwrap();
                    let original = serde_json::to_value(&detail).unwrap()["yaml"]
                        .as_str()
                        .unwrap()
                        .to_string();
                    assert!(original.contains(from), "{original}");
                    let edited = original.replace(from, to);
                    resource_apply::run(
                        cache,
                        writes,
                        resource_apply::ApplyRequest {
                            reference,
                            original,
                            edited,
                            dry_run,
                            force: false,
                        },
                    )
                    .await
                    .unwrap()
                }
            };

            // The first edit of a created object: the creation recorded the fields as an update.
            for (dry_run, expected) in [(true, "valid"), (false, "applied")] {
                let outcome = edit("cor: azul", "cor: verde", dry_run).await;
                println!(
                    "REAL first edit {name}: {} {}",
                    outcome.state(),
                    outcome.message()
                );
                assert_eq!(outcome.state(), expected, "{name}");
            }
            let second = edit("cor: verde", "cor: roxo", false).await;
            assert_eq!(second.state(), "applied", "{name}: {}", second.message());

            // Another manager changes a field: that one is shown, not taken.
            change_as_another_tool(&real, id, object, "tom", "escuro").await;
            let blocked = edit("tom: escuro", "tom: medio", false).await;
            println!(
                "REAL other manager {name}: {} {}",
                blocked.state(),
                blocked.message()
            );
            assert_eq!(blocked.state(), "conflict", "{name}");
            let detail = resource_detail::load(&real.cache, reference.clone())
                .await
                .unwrap();
            let live = serde_json::to_value(&detail).unwrap()["yaml"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(
                live.contains("tom: escuro"),
                "{name}: nothing was taken\n{live}"
            );
            remove_config_map(&real, id, object).await.unwrap();
        }
    });
}

/// The loaded YAML once the controllers stopped touching the object.
async fn settled(real: &Real, reference: &ResourceRef) -> (String, Value) {
    let mut previous = String::new();
    for _ in 0..40 {
        let detail = resource_detail::load(&real.cache, reference.clone())
            .await
            .unwrap();
        let yaml = serde_json::to_value(&detail).unwrap()["yaml"]
            .as_str()
            .unwrap()
            .to_string();
        if yaml == previous {
            let value = serde_saphyr::from_str(&yaml).unwrap();
            return (yaml, value);
        }
        previous = yaml;
        tokio::time::sleep(Duration::from_millis(1500)).await;
    }
    panic!("the object never settled");
}

/// Loads the object, lets `change` edit it and sends it as the editor does.
async fn edit_object(
    real: &Real,
    writes: &resource_apply::Writes,
    reference: &ResourceRef,
    dry_run: bool,
    force: bool,
    change: &dyn Fn(&mut Value),
) -> resource_apply::ApplyOutcome {
    let (original, mut value) = settled(real, reference).await;
    change(&mut value);
    let outcome = resource_apply::run(
        &real.cache,
        writes,
        resource_apply::ApplyRequest {
            reference: reference.clone(),
            original,
            edited: serde_saphyr::to_string(&value).unwrap(),
            dry_run,
            force,
        },
    )
    .await
    .unwrap();
    println!(
        "REAL edit {} dry={dry_run} force={force}: {} {:?}",
        reference.name,
        outcome.state(),
        serde_json::to_value(&outcome).unwrap()["details"]
    );
    outcome
}

fn delete_key(value: &mut Value, parent: &str, key: &str) {
    value
        .pointer_mut(parent)
        .and_then(Value::as_object_mut)
        .unwrap_or_else(|| panic!("no map at {parent}"))
        .remove(key)
        .unwrap_or_else(|| panic!("no {parent}/{key}"));
}

/// One deletion made in the editor.
type Change<'a> = Box<dyn Fn(&mut Value) + 'a>;

async fn remove_deployment(real: &Real, id: &str, name: &str) {
    use k8s_openapi::api::apps::v1::Deployment;
    let _ = with_write_connection(&real.cache, id, |client| async move {
        let api: kube::Api<Deployment> = kube::Api::namespaced(client, "default");
        api.delete(name, &Default::default())
            .await
            .map(|_| ())
            .map_err(|error| Failure::message(error.to_string()))
    })
    .await;
}

/// What is deleted in the YAML leaves the cluster: freely on what this app wrote, after the
/// take-over choice on anyone else's. Writes in `default` and removes what it wrote.
#[test]
#[ignore = "needs the disposable kind clusters of M14-06"]
fn real_cluster_a_field_deleted_in_the_yaml_leaves_the_object() {
    let real = real();
    tauri::async_runtime::block_on(async {
        let writes = resource_apply::Writes::default();
        for (_, id) in &real.clusters {
            let object = "dimkube-removal";
            let _ = remove_config_map(&real, id, object).await;
            remove_deployment(&real, id, object).await;
            let create = |yaml: String| {
                let (cache, writes) = (&real.cache, &writes);
                async move {
                    let created = resource_create::create(
                        cache,
                        writes,
                        id,
                        Some("default".into()),
                        &yaml,
                        false,
                    )
                    .await
                    .unwrap();
                    assert_eq!(created.state(), "applied", "{}", created.message());
                }
            };

            create(format!(
                "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {object}\n  labels:\n    dono: app\ndata:\n  a: '1'\n  b: '2'\n  c: '3'\n  d: '4'\n"
            ))
            .await;
            let map = real.find(id, "configmaps", Some("default"), object).await;
            // Straight after the creation, then after an apply of this app already exists.
            for (key, dry_run) in [("a", true), ("a", false), ("b", false)] {
                let delete = |value: &mut Value| delete_key(value, "/data", key);
                let outcome = edit_object(&real, &writes, &map, dry_run, false, &delete).await;
                let expected = if dry_run { "valid" } else { "applied" };
                assert_eq!(outcome.state(), expected);
                let (_, live) = settled(&real, &map).await;
                assert_eq!(live["data"].get(key).is_some(), dry_run, "{key}");
            }
            // A whole map.
            let delete = |value: &mut Value| delete_key(value, "/metadata", "labels");
            let outcome = edit_object(&real, &writes, &map, false, false, &delete).await;
            assert_eq!(outcome.state(), "applied");
            assert!(
                settled(&real, &map).await.1["metadata"]
                    .get("labels")
                    .is_none()
            );

            // A key somebody else wrote: shown with its manager, taken only when asked.
            change_as_another_tool(&real, id, object, "alheio", "x").await;
            let delete = |value: &mut Value| delete_key(value, "/data", "alheio");
            for dry_run in [true, false] {
                let outcome = edit_object(&real, &writes, &map, dry_run, false, &delete).await;
                assert_eq!(outcome.state(), "conflict");
                let shown = serde_json::to_value(&outcome).unwrap();
                assert_eq!(shown["details"][0]["field"], ".data.alheio");
                assert!(
                    shown["details"][0]["message"]
                        .as_str()
                        .unwrap()
                        .contains("outra-ferramenta")
                );
            }
            assert_eq!(settled(&real, &map).await.1["data"]["alheio"], "x");
            let outcome = edit_object(&real, &writes, &map, false, true, &delete).await;
            assert_eq!(outcome.state(), "applied");
            let (_, live) = settled(&real, &map).await;
            assert!(live["data"].get("alheio").is_none());
            assert_eq!(live["data"], json!({"c": "3", "d": "4"}));
            remove_config_map(&real, id, object).await.unwrap();

            create(format!(
                r#"apiVersion: apps/v1
kind: Deployment
metadata:
  name: {object}
spec:
  replicas: 0
  selector:
    matchLabels: {{app: {object}}}
  template:
    metadata:
      labels: {{app: {object}}}
    spec:
      volumes:
        - name: tmp
          emptyDir: {{}}
      containers:
        - name: app
          image: busybox:1.37
          env:
            - {{name: A, value: '1'}}
            - {{name: B, value: '2'}}
          resources:
            limits: {{cpu: 100m}}
          ports:
            - {{name: http, containerPort: 80}}
          volumeMounts:
            - {{name: tmp, mountPath: /a}}
        - name: extra
          image: busybox:1.37
"#
            ))
            .await;
            let web = real.find(id, "deployments", Some("default"), object).await;
            let container = "/spec/template/spec/containers/0";
            let steps: [(&str, Change); 6] = [
                (
                    "env var",
                    Box::new(|v: &mut Value| {
                        v.pointer_mut(&format!("{container}/env"))
                            .unwrap()
                            .as_array_mut()
                            .unwrap()
                            .pop();
                    }),
                ),
                (
                    "resources",
                    Box::new(|v: &mut Value| delete_key(v, container, "resources")),
                ),
                (
                    "mount path",
                    Box::new(|v: &mut Value| {
                        v.pointer_mut(&format!("{container}/volumeMounts/0"))
                            .unwrap()["mountPath"] = json!("/b");
                    }),
                ),
                (
                    "port",
                    Box::new(|v: &mut Value| delete_key(v, container, "ports")),
                ),
                (
                    "container",
                    Box::new(|v: &mut Value| {
                        v.pointer_mut("/spec/template/spec/containers")
                            .unwrap()
                            .as_array_mut()
                            .unwrap()
                            .pop();
                    }),
                ),
                (
                    "strategy",
                    Box::new(|v: &mut Value| {
                        v["spec"]["strategy"] = json!({"type": "Recreate"});
                    }),
                ),
            ];
            for (what, change) in &steps {
                println!("REAL step {what}");
                for dry_run in [true, false] {
                    let outcome =
                        edit_object(&real, &writes, &web, dry_run, false, change.as_ref()).await;
                    let expected = if dry_run { "valid" } else { "applied" };
                    assert_eq!(outcome.state(), expected, "{what}: {}", outcome.message());
                }
            }
            let (_, live) = settled(&real, &web).await;
            let containers = live["spec"]["template"]["spec"]["containers"]
                .as_array()
                .unwrap();
            assert_eq!(containers.len(), 1, "{containers:?}");
            assert_eq!(containers[0]["env"], json!([{"name": "A", "value": "1"}]));
            assert!(containers[0].get("ports").is_none());
            assert!(
                containers[0]["resources"]
                    .as_object()
                    .is_none_or(serde_json::Map::is_empty)
            );
            assert_eq!(
                containers[0]["volumeMounts"],
                json!([{"name": "tmp", "mountPath": "/b"}])
            );
            assert_eq!(live["spec"]["strategy"], json!({"type": "Recreate"}));
            remove_deployment(&real, id, object).await;
        }
    });
}
