use super::*;
use serde_json::json;

fn target(kind: Kind) -> ResourceRef {
    let gvk = kind.gvk();
    ResourceRef {
        connection_id: "connection".into(),
        group: gvk.group,
        version: gvk.version,
        resource: kind.plural().into(),
        namespace: (!kind.cluster_scoped()).then(|| "team".into()),
        name: "web".into(),
        uid: "uid-1".into(),
    }
}

#[test]
fn endpointslice_snapshot_preserves_endpoint_conditions_ports_and_topology_without_global_conditions()
 {
    let target = target(Kind::Endpointslices);
    let object = json!({"apiVersion":"discovery.k8s.io/v1","kind":"EndpointSlice",
        "metadata":{"name":target.name,"namespace":target.namespace,"uid":target.uid},
        "addressType":"IPv6", "ports":[{"name":"http","port":8080,"protocol":"TCP","appProtocol":"kubernetes.io/h2c"},{"port":null,"protocol":"UDP"}],
        "endpoints":[{"addresses":["2001:db8::1"],"conditions":{"ready":false,"serving":true,"terminating":true},
            "targetRef":{"kind":"Pod","name":"web-1","uid":"pod-uid"},"nodeName":"worker-1","zone":"zone-a","hostname":"web-1"},
            {"addresses":["2001:db8::2"],"conditions":{}}]});
    let detail = snapshot(
        object.clone(),
        target,
        &Identity::catalog(Kind::Endpointslices),
    )
    .unwrap();
    let roundtrip: Value = serde_saphyr::from_str(&detail.yaml).unwrap();
    assert_eq!(roundtrip, object);
    assert!(detail.conditions.is_empty());
}

#[test]
fn validates_only_supported_targets_before_any_connection_or_io() {
    for kind in [
        Kind::Jobs,
        Kind::Cronjobs,
        Kind::Nodes,
        Kind::Endpointslices,
        Kind::Ingresses,
        Kind::Networkpolicies,
        Kind::Configmaps,
        Kind::Secrets,
        Kind::Pods,
        Kind::Deployments,
        Kind::Statefulsets,
        Kind::Replicasets,
        Kind::Daemonsets,
        Kind::Services,
        Kind::Namespaces,
    ] {
        assert_eq!(validate(&target(kind)).unwrap(), Some(kind));
    }
    for field in [
        "group",
        "version",
        "resource",
        "connectionId",
        "name",
        "uid",
        "namespace",
    ] {
        for invalid in ["", "../other", "x,y=1", &"x".repeat(254)] {
            if field == "connectionId" && !invalid.is_empty() {
                continue;
            }
            let mut value = serde_json::to_value(target(Kind::Pods)).unwrap();
            value[field] = json!(invalid);
            let target: ResourceRef = serde_json::from_value(value).unwrap();
            assert!(tauri::async_runtime::block_on(load(&ClientCache::default(), target)).is_err());
        }
    }
    let mut namespace = target(Kind::Namespaces);
    namespace.namespace = Some("team".into());
    assert!(validate(&namespace).is_err());
    let mut node = target(Kind::Nodes);
    node.namespace = Some("team".into());
    assert!(validate(&node).is_err());
    node.namespace = None;
    node.name = "worker.example.internal".into();
    assert_eq!(validate(&node).unwrap(), Some(Kind::Nodes));
    let mut pod = target(Kind::Pods);
    pod.namespace = None;
    assert!(validate(&pod).is_err());
    assert!(serde_json::from_value::<ResourceRef>(json!({"resource":"secrets"})).is_err());
}

#[test]
fn snapshots_preserve_yaml_metadata_and_actual_conditions_for_all_supported_kinds() {
    for kind in [
        Kind::Jobs,
        Kind::Cronjobs,
        Kind::Nodes,
        Kind::Endpointslices,
        Kind::Ingresses,
        Kind::Networkpolicies,
        Kind::Configmaps,
        Kind::Secrets,
        Kind::Pods,
        Kind::Deployments,
        Kind::Statefulsets,
        Kind::Replicasets,
        Kind::Daemonsets,
        Kind::Services,
        Kind::Namespaces,
    ] {
        let target = target(kind);
        let gvk = kind.gvk();
        let object = json!({
            "apiVersion": if gvk.group.is_empty() { gvk.version } else { format!("{}/{}", gvk.group, gvk.version) },
            "kind": gvk.kind,
            "metadata": {"name": target.name, "uid": target.uid, "namespace": target.namespace,
                "labels":{"app":"web"}, "annotations":{"multiline":"a\nb"},
                "ownerReferences":[{"name":"parent","uid":"owner-uid"}]},
            "spec":{"ports":[{"port":80}]},
            "status":{"conditions":[{"type":"Ready","status":"False","reason":"Pending","message":"aguardando"}]}
        });
        let detail = snapshot(object.clone(), target.clone(), &Identity::catalog(kind)).unwrap();
        let roundtrip: Value = serde_saphyr::from_str(&detail.yaml).unwrap();
        assert_eq!(roundtrip, object);
        assert_eq!(detail.metadata["labels"]["app"], "web");
        assert_eq!(detail.conditions[0]["status"], "False");
        assert!(
            detail.events.is_empty() && detail.events_error.is_none() && !detail.events_partial
        );
        let mut absent = object.clone();
        absent.as_object_mut().unwrap().remove("status");
        assert!(
            snapshot(absent, target.clone(), &Identity::catalog(kind))
                .unwrap()
                .conditions
                .is_empty()
        );
        for field in ["uid", "name", "namespace"] {
            let mut foreign = object.clone();
            foreign["metadata"][field] = json!("other");
            assert_eq!(
                snapshot(foreign, target.clone(), &Identity::catalog(kind))
                    .unwrap_err()
                    .message,
                REPLACED
            );
        }
        for field in ["apiVersion", "kind", "metadata"] {
            let mut foreign = object.clone();
            foreign[field] = Value::Null;
            assert_eq!(
                snapshot(foreign, target.clone(), &Identity::catalog(kind))
                    .unwrap_err()
                    .message,
                REPLACED
            );
        }
    }
}

#[test]
fn ingress_yaml_preserves_routing_tls_references_legacy_class_and_reported_ports() {
    let target = target(Kind::Ingresses);
    let object = json!({"apiVersion":"networking.k8s.io/v1","kind":"Ingress",
        "metadata":{"name":target.name,"namespace":target.namespace,"uid":target.uid,"annotations":{"kubernetes.io/ingress.class":"legacy"}},
        "spec":{"ingressClassName":"nginx","defaultBackend":{"resource":{"apiGroup":"storage.example.test","kind":"StorageBucket","name":"assets"}},
            "rules":[{"host":"*.example.test","http":{"paths":[
                {"path":"/exact","pathType":"Exact","backend":{"service":{"name":"web","port":{"number":8080}}}},
                {"path":"/prefix","pathType":"Prefix","backend":{"service":{"name":"web","port":{"name":"http"}}}},
                {"path":"/custom","pathType":"ImplementationSpecific","backend":{"resource":{"apiGroup":"storage.example.test","kind":"StorageBucket","name":"assets"}}}
            ]}},{"http":{"paths":[]}}],"tls":[{"hosts":["web.example.test"],"secretName":"web-tls"}]},
        "status":{"loadBalancer":{"ingress":[{"ip":"2001:db8::1","hostname":"lb.example.test","ports":[{"port":443,"protocol":"TCP","error":"example.test/Failure"}]}]}}});
    let detail = snapshot(
        object.clone(),
        target.clone(),
        &Identity::catalog(Kind::Ingresses),
    )
    .unwrap();
    let roundtrip: Value = serde_saphyr::from_str(&detail.yaml).unwrap();
    assert_eq!(roundtrip, object);
    assert!(detail.conditions.is_empty());
    // Another group or version is no longer an unknown API: it is a custom resource, accepted
    // only if the cluster has a CRD for it (checked at read time). A missing namespace is not.
    for (field, value) in [
        ("group", json!("extensions")),
        ("version", json!("v1beta1")),
    ] {
        let mut custom = serde_json::to_value(&target).unwrap();
        custom[field] = value;
        assert_eq!(validate(&serde_json::from_value(custom).unwrap()), Ok(None));
    }
    let mut invalid = serde_json::to_value(&target).unwrap();
    invalid["namespace"] = Value::Null;
    assert!(validate(&serde_json::from_value(invalid).unwrap()).is_err());
}

#[test]
fn networkpolicy_yaml_preserves_selectors_peers_ports_and_empty_rules() {
    let target = target(Kind::Networkpolicies);
    let object = json!({"apiVersion":"networking.k8s.io/v1","kind":"NetworkPolicy",
        "metadata":{"name":target.name,"namespace":target.namespace,"uid":target.uid},
        "spec":{"podSelector":{"matchLabels":{"app":"db"},"matchExpressions":[{"key":"env","operator":"In","values":["prod"]}]},
        "policyTypes":["Ingress","Egress"],"ingress":[{},
            {"from":[{"podSelector":{},"namespaceSelector":{"matchLabels":{"team":"a"}}},
                {"podSelector":{"matchExpressions":[{"key":"role","operator":"Exists"}]}},
                {"ipBlock":{"cidr":"192.0.2.0/24","except":["192.0.2.1/32"]}}],
             "ports":[{"port":"http","protocol":"TCP"},{"port":8000,"endPort":8100,"protocol":"UDP"},{"protocol":"SCTP","port":5000}]}],"egress":[]}});
    let detail = snapshot(
        object.clone(),
        target.clone(),
        &Identity::catalog(Kind::Networkpolicies),
    )
    .unwrap();
    let roundtrip: Value = serde_saphyr::from_str(&detail.yaml).unwrap();
    assert_eq!(roundtrip, object);
    assert!(detail.conditions.is_empty());
    // The core group is never custom; another version or plural of the same group is only
    // reachable through a CRD of that name.
    let mut core = serde_json::to_value(&target).unwrap();
    core["group"] = json!("");
    assert!(validate(&serde_json::from_value(core).unwrap()).is_err());
    for (field, value) in [("version", "v1beta1"), ("resource", "secrets")] {
        let mut changed = serde_json::to_value(&target).unwrap();
        changed[field] = json!(value);
        assert_eq!(
            validate(&serde_json::from_value(changed).unwrap()),
            Ok(None)
        );
    }
}

#[test]
fn configmap_yaml_roundtrip_preserves_text_binary_and_immutable_without_resolution() {
    for immutable in [json!(true), json!(false), json!(null)] {
        let target = target(Kind::Configmaps);
        let object = json!({"apiVersion":"v1","kind":"ConfigMap",
            "metadata":{"name":target.name,"namespace":target.namespace,"uid":target.uid},
            "data":{"empty":"","unicode":"日本語 çã","multiline":"linha 1\nlinha 2\n","reference":"secret://do-not-resolve"},
            "binaryData":{"non-utf8.bin":"AP8=","empty.bin":""},"immutable":immutable});
        let detail =
            snapshot(object.clone(), target, &Identity::catalog(Kind::Configmaps)).unwrap();
        let roundtrip: Value = serde_saphyr::from_str(&detail.yaml).unwrap();
        assert_eq!(roundtrip, object);
        assert!(detail.conditions.is_empty() && detail.events.is_empty());
    }
}

#[test]
fn pod_details_list_container_names_only_and_other_kinds_list_none() {
    let pod = json!({"kind": "Pod", "spec": {
        "containers": [{"name": "app", "env": [{"name": "TOKEN", "value": "private-value"}]}, {"name": "App"}, {"name": 3}],
        "initContainers": [{"name": "init-db"}],
        "ephemeralContainers": [{"name": "debug"}],
    }});
    let containers = containers_of(&pod);
    let named: Vec<_> = containers
        .iter()
        .map(|c| (c.name.as_str(), c.kind))
        .collect();
    // Invalid names (uppercase, not text) are dropped; roles are kept; nothing else is read.
    assert_eq!(
        named,
        [
            ("app", "container"),
            ("init-db", "init"),
            ("debug", "ephemeral")
        ]
    );
    assert!(
        !serde_json::to_string(&containers)
            .unwrap()
            .contains("private-value")
    );
    for other in [
        json!({"kind": "Deployment", "spec": {"containers": [{"name": "app"}]}}),
        json!({"kind": "Pod"}),
        json!({"kind": "Pod", "spec": {"containers": "x"}}),
        json!(null),
    ] {
        assert!(containers_of(&other).is_empty(), "{other}");
    }
    let many: Vec<_> = (0..100).map(|n| json!({"name": format!("c{n}")})).collect();
    assert_eq!(
        containers_of(&json!({"kind": "Pod", "spec": {"containers": many}})).len(),
        64
    );
}
