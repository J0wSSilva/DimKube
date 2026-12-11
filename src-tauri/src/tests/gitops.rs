use super::*;
use serde_json::json;

fn object(metadata: Value) -> Value {
    json!({ "metadata": metadata })
}

/// A Deployment `team-a/web` that carries this tracking annotation.
fn tracked(value: &str) -> Vec<Mark> {
    marks(
        &object(json!({"name": "web", "namespace": "team-a",
            "annotations": {"argocd.argoproj.io/tracking-id": value}})),
        "apps",
        "Deployment",
    )
}

fn labelled(labels: Value) -> Vec<Mark> {
    marks(
        &object(json!({"name": "web", "namespace": "team-a", "labels": labels})),
        "apps",
        "Deployment",
    )
}

fn wire(marks: &[Mark]) -> Value {
    serde_json::to_value(marks).unwrap()
}

#[test]
fn a_tracking_annotation_of_the_object_itself_names_the_application() {
    assert_eq!(
        wire(&tracked("loja:apps/Deployment:team-a/web")),
        json!([{"tool": "argocd", "owner": {"name": "loja", "namespace": null},
            "evidence": "annotation", "reconcileDisabled": false}])
    );
    assert_eq!(
        wire(&tracked("equipe-a_loja:apps/Deployment:team-a/web"))[0]["owner"],
        json!({"name": "loja", "namespace": "equipe-a"})
    );
}

#[test]
fn a_tracking_annotation_that_describes_another_object_is_not_a_mark() {
    for value in [
        "loja:apps/ReplicaSet:team-a/web",
        "loja:extensions/Deployment:team-a/web",
        "loja:/Deployment:team-a/web",
        "loja:apps/deployment:team-a/web",
        "loja:apps/Deployment:team-b/web",
        "loja:apps/Deployment:/web",
        "loja:apps/Deployment:team-a/web-2",
        "loja:apps/Deployment:team-a/we",
        "loja:apps/Deployment:team-a/",
    ] {
        assert!(tracked(value).is_empty(), "{value}");
    }
}

#[test]
fn a_malformed_tracking_annotation_is_not_a_mark() {
    for value in [
        "",
        "loja",
        "loja:apps/Deployment",
        "loja:Deployment:team-a/web",
        "loja:apps/v1/Deployment:team-a/web",
        "loja:apps/Deployment:web",
        "loja:apps/Deployment:team-a/web/extra",
        "loja/apps/Deployment/team-a/web",
        " loja:apps/Deployment:team-a/web",
        "loja:apps/Deployment:team-a/web\n",
    ] {
        assert!(tracked(value).is_empty(), "{value:?}");
    }
    // A value that is not a string is ignored.
    for value in [json!(7), json!(null), json!(["loja"]), json!({"a": "b"})] {
        let object = object(json!({"name": "web", "namespace": "team-a",
            "annotations": {"argocd.argoproj.io/tracking-id": value}}));
        assert!(marks(&object, "apps", "Deployment").is_empty());
    }
}

#[test]
fn an_owner_that_is_not_a_kubernetes_name_never_leaves() {
    let long_name = "a".repeat(254);
    let long_namespace = format!("{}_loja", "a".repeat(64));
    for application in [
        "",
        "Loja",
        "loja app",
        "<script>",
        "-loja",
        "loja-",
        "a..b",
        "_loja",
        "loja_",
        "a_b_c",
        "ns.with.dot_loja",
        long_name.as_str(),
        long_namespace.as_str(),
    ] {
        let value = format!("{application}:apps/Deployment:team-a/web");
        assert!(tracked(&value).is_empty(), "{application:?}");
    }
    // The limits themselves are accepted: a subdomain of 253 and a label of 63.
    let name = [
        "a".repeat(63),
        "b".repeat(63),
        "c".repeat(63),
        "d".repeat(61),
    ]
    .join(".");
    assert_eq!(name.len(), 253);
    let value = format!("{}_{name}:apps/Deployment:team-a/web", "n".repeat(63));
    assert_eq!(tracked(&value).len(), 1);
}

#[test]
fn core_objects_have_an_empty_group_and_a_name_may_hold_colons() {
    let config_map = object(json!({"name": "app", "namespace": "team-a",
        "annotations": {"argocd.argoproj.io/tracking-id": "loja:/ConfigMap:team-a/app"}}));
    assert_eq!(marks(&config_map, "", "ConfigMap").len(), 1);
    assert!(marks(&config_map, "", "Secret").is_empty());
    assert!(marks(&config_map, "example.com", "ConfigMap").is_empty());
    let role = object(json!({"name": "system:loja",
        "annotations": {"argocd.argoproj.io/tracking-id":
            "loja:rbac.authorization.k8s.io/ClusterRole:destino/system:loja"}}));
    assert_eq!(
        marks(&role, "rbac.authorization.k8s.io", "ClusterRole").len(),
        1
    );
}

#[test]
fn on_a_cluster_scoped_object_the_destination_namespace_is_not_compared() {
    for namespace in ["", "destino", "outro"] {
        let value = format!("loja:/Namespace:{namespace}/web");
        let object = object(json!({"name": "web",
            "annotations": {"argocd.argoproj.io/tracking-id": value}}));
        assert_eq!(marks(&object, "", "Namespace").len(), 1, "{namespace:?}");
        // The name still has to be the object's own.
        assert!(
            marks(
                &json!({"metadata": {"name": "other",
            "annotations": object["metadata"]["annotations"]}}),
                "",
                "Namespace"
            )
            .is_empty()
        );
    }
}

#[test]
fn both_flux_owner_labels_name_the_kustomization_or_the_helm_release() {
    for (group, tool) in [
        ("kustomize.toolkit.fluxcd.io", "fluxKustomization"),
        ("helm.toolkit.fluxcd.io", "fluxHelmRelease"),
    ] {
        let name = format!("{group}/name");
        let namespace = format!("{group}/namespace");
        assert_eq!(
            wire(&labelled(
                json!({ &name: "loja", &namespace: "flux-system" })
            )),
            json!([{"tool": tool, "owner": {"name": "loja", "namespace": "flux-system"},
                "evidence": "label", "reconcileDisabled": false}])
        );
        // Only one of the two, an invalid value or a non-string is nothing.
        for labels in [
            json!({ &name: "loja" }),
            json!({ &namespace: "flux-system" }),
            json!({ &name: "", &namespace: "flux-system" }),
            json!({ &name: "loja", &namespace: "" }),
            json!({ &name: "Loja", &namespace: "flux-system" }),
            json!({ &name: "loja", &namespace: "flux.system" }),
            json!({ &name: 1, &namespace: "flux-system" }),
            json!({ &name: "a".repeat(254), &namespace: "flux-system" }),
        ] {
            assert!(labelled(labels.clone()).is_empty(), "{labels}");
        }
        // The same keys as annotations are not the owner labels.
        let annotated = object(json!({"name": "web", "namespace": "team-a",
            "annotations": { &name: "loja", &namespace: "flux-system" }}));
        assert!(marks(&annotated, "apps", "Deployment").is_empty());
    }
}

#[test]
fn reconcile_disabled_is_read_from_labels_or_annotations_for_a_kustomization_only() {
    let labels = json!({"kustomize.toolkit.fluxcd.io/name": "loja",
        "kustomize.toolkit.fluxcd.io/namespace": "flux-system",
        "helm.toolkit.fluxcd.io/name": "base",
        "helm.toolkit.fluxcd.io/namespace": "flux-system"});
    let disabled = |field: &str, value: &str| {
        let mut metadata =
            json!({"name": "web", "namespace": "team-a", "labels": labels, "annotations": {}});
        metadata[field]["kustomize.toolkit.fluxcd.io/reconcile"] = json!(value);
        marks(&object(metadata), "apps", "Deployment")
            .into_iter()
            .map(|mark| (mark.tool, mark.reconcile_disabled))
            .collect::<Vec<_>>()
    };
    for field in ["labels", "annotations"] {
        for value in ["disabled", "Disabled", "DISABLED"] {
            assert_eq!(
                disabled(field, value),
                [
                    (Tool::FluxKustomization, true),
                    (Tool::FluxHelmRelease, false)
                ],
                "{field} {value}"
            );
        }
        for value in ["enabled", "", "disabled ", "true"] {
            assert!(!disabled(field, value)[0].1, "{field} {value:?}");
        }
    }
    // Without the owner labels the annotation alone says nothing about an owner.
    let alone = object(json!({"name": "web", "namespace": "team-a",
        "annotations": {"kustomize.toolkit.fluxcd.io/reconcile": "disabled"}}));
    assert!(marks(&alone, "apps", "Deployment").is_empty());
}

#[test]
fn every_mark_is_reported_in_a_fixed_order() {
    let object = object(json!({"name": "web", "namespace": "team-a",
        "labels": {"helm.toolkit.fluxcd.io/name": "base",
            "helm.toolkit.fluxcd.io/namespace": "flux-system",
            "kustomize.toolkit.fluxcd.io/name": "apps",
            "kustomize.toolkit.fluxcd.io/namespace": "flux-system"},
        "annotations": {"argocd.argoproj.io/tracking-id": "loja:apps/Deployment:team-a/web",
            "private": "synthetic-sensitive"}}));
    let marks = marks(&object, "apps", "Deployment");
    assert_eq!(
        marks.iter().map(|mark| mark.tool).collect::<Vec<_>>(),
        [Tool::Argocd, Tool::FluxKustomization, Tool::FluxHelmRelease]
    );
    let text = wire(&marks).to_string();
    assert!(!text.contains("synthetic-sensitive") && !text.contains("team-a"));
}

#[test]
fn labels_that_do_not_identify_a_tool_and_missing_metadata_say_nothing() {
    assert!(
        labelled(json!({"app.kubernetes.io/instance": "loja",
            "app.kubernetes.io/managed-by": "Helm", "argocd.argoproj.io/instance": "loja"}))
        .is_empty()
    );
    for object in [
        json!({}),
        json!(null),
        json!({"metadata": null}),
        json!({"metadata": {"labels": [], "annotations": "x"}}),
        // Without a name there is nothing to compare the annotation with.
        json!({"metadata": {"annotations":
            {"argocd.argoproj.io/tracking-id": "loja:apps/Deployment:team-a/web"}}}),
    ] {
        assert!(marks(&object, "apps", "Deployment").is_empty(), "{object}");
    }
}

#[test]
fn the_wire_form_is_the_fixture_the_screen_is_tested_with() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/gitops.json"
    ))
    .unwrap();
    let object = object(json!({"name": "web", "namespace": "team-a",
        "labels": {"kustomize.toolkit.fluxcd.io/name": "apps",
            "kustomize.toolkit.fluxcd.io/namespace": "flux-system",
            "kustomize.toolkit.fluxcd.io/reconcile": "disabled",
            "helm.toolkit.fluxcd.io/name": "base",
            "helm.toolkit.fluxcd.io/namespace": "plataforma"},
        "annotations": {"argocd.argoproj.io/tracking-id": "loja:apps/Deployment:team-a/web"}}));
    assert_eq!(wire(&marks(&object, "apps", "Deployment")), fixture);
}
