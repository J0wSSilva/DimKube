use super::*;
use serde_json::json;

fn api_error(code: u16, message: &str, causes: Value) -> CallError {
    let status: kube::core::Status = serde_json::from_value(json!({
        "status": "Failure", "code": code, "message": message, "reason": "X",
        "details": {"causes": causes}
    }))
    .unwrap();
    CallError::Kube(kube::Error::Api(Box::new(status)))
}

#[test]
fn only_what_the_cluster_owns_is_removed_from_what_is_sent() {
    let edited = json!({
        "apiVersion": "apps/v1", "kind": "Deployment",
        "metadata": {"name": "web", "namespace": "team", "uid": "u", "resourceVersion": "9",
            "labels": {"a": "b"}, "annotations": {"c": "d"}, "finalizers": ["f"],
            "ownerReferences": [{"name": "o"}],
            "managedFields": [{}], "creationTimestamp": "t", "generation": 2, "selfLink": "s",
            "deletionTimestamp": "d", "deletionGracePeriodSeconds": 3},
        "spec": {"replicas": 3}, "status": {"readyReplicas": 1}
    });
    let body = apply_body(&edited);
    assert_eq!(
        body,
        json!({
            "apiVersion": "apps/v1", "kind": "Deployment",
            "metadata": {"name": "web", "namespace": "team", "uid": "u", "resourceVersion": "9",
                "labels": {"a": "b"}, "annotations": {"c": "d"}, "finalizers": ["f"],
                "ownerReferences": [{"name": "o"}]},
            "spec": {"replicas": 3}
        })
    );
    // The edited document itself is not touched.
    assert!(edited.get("status").is_some());
}

#[test]
fn one_write_per_resource_and_connection_at_a_time() {
    let writes = Writes::default();
    let first = writes.begin("a", "uid-1").expect("free");
    assert!(writes.begin("a", "uid-1").is_none());
    // Another resource, or the same UID on another connection, is independent.
    let second = writes.begin("a", "uid-2").expect("other resource");
    let third = writes.begin("b", "uid-1").expect("other connection");
    drop(first);
    let again = writes.begin("a", "uid-1").expect("released on drop");
    assert!(writes.begin("a", "uid-1").is_none());
    drop((second, third, again));
    assert!(writes.begin("a", "uid-1").is_some());
    // A poisoned lock does not block writes forever.
    let poisoned = Writes::default();
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _held = poisoned.0.lock().unwrap();
        panic!("poison");
    }));
    assert!(poisoned.begin("a", "uid").is_some());
}

#[test]
fn server_text_is_bounded_and_free_of_control_characters() {
    assert_eq!(clean("  a\u{7}b\nc  "), "a b c");
    let long = clean(&"é".repeat(MESSAGE_LIMIT * 2));
    assert_eq!(long.chars().count(), MESSAGE_LIMIT);
    assert_eq!(clean(""), "");
}

#[test]
fn every_failure_maps_to_one_state_and_only_401_is_an_error() {
    let state = |error: CallError, writing: bool, secret: bool| {
        classify(error, writing, secret).map(|outcome| outcome.state())
    };
    assert_eq!(
        state(api_error(403, "m", json!([])), true, false),
        Ok("denied")
    );
    assert_eq!(
        state(api_error(404, "m", json!([])), false, false),
        Ok("gone")
    );
    assert_eq!(
        state(api_error(422, "m", json!([])), true, false),
        Ok("invalid")
    );
    assert_eq!(
        state(api_error(400, "m", json!([])), true, false),
        Ok("invalid")
    );
    assert_eq!(
        state(api_error(409, "other", json!([])), true, false),
        Ok("stale")
    );
    assert_eq!(
        state(
            api_error(
                409,
                "x",
                json!([{"reason": "FieldManagerConflict", "field": ".a", "message": "m"}])
            ),
            true,
            false
        ),
        Ok("conflict")
    );
    assert_eq!(
        state(
            api_error(409, "Apply failed with 1 conflict", json!([])),
            true,
            false
        ),
        Ok("conflict")
    );
    for code in [500, 502, 503, 504] {
        assert_eq!(
            state(api_error(code, "m", json!([])), true, false),
            Ok("unknown"),
            "{code}"
        );
        assert_eq!(
            state(api_error(code, "m", json!([])), false, false),
            Ok("failed"),
            "{code}"
        );
    }
    for code in [405, 415, 429] {
        assert_eq!(
            state(api_error(code, "m", json!([])), true, false),
            Ok("failed"),
            "{code}"
        );
    }
    assert_eq!(state(CallError::Timeout, true, false), Ok("unknown"));
    assert_eq!(state(CallError::Timeout, false, false), Ok("failed"));
    let unauthorized =
        classify(api_error(401, "synthetic-secret", json!([])), true, false).unwrap_err();
    assert!(unauthorized.unauthorized);
    assert!(!unauthorized.message.contains("synthetic-secret"));
}

#[test]
fn a_failure_before_the_request_left_is_a_failure_and_one_after_is_unknown() {
    let before = CallError::Kube(kube::Error::Auth(
        kube::client::AuthError::NoValidNativeRootCA(std::io::Error::other("x")),
    ));
    assert_eq!(classify(before, true, false).unwrap().state(), "failed");
    let after = CallError::Kube(kube::Error::Service("connection reset".into()));
    assert_eq!(classify(after, true, false).unwrap().state(), "unknown");
    let read = CallError::Kube(kube::Error::Service("connection reset".into()));
    assert_eq!(classify(read, false, false).unwrap().state(), "failed");
}

#[test]
fn details_are_capped_and_a_secrets_carry_no_text() {
    let many: Vec<Value> = (0..50)
        .map(|n| json!({"reason": "FieldValueInvalid", "field": format!("f{n}"), "message": "bad\u{7}"}))
        .collect();
    let outcome = classify(api_error(422, "m", Value::Array(many.clone())), true, false).unwrap();
    assert_eq!(outcome.details.len(), DETAIL_LIMIT);
    assert_eq!(outcome.details[0].message, "bad");
    let secret = classify(api_error(422, "m", Value::Array(many)), true, true).unwrap();
    assert!(
        secret
            .details
            .iter()
            .all(|detail| detail.message.is_empty())
    );
    assert_eq!(secret.details[0].field.as_deref(), Some("f0"));
    // A cause without a field has none.
    let bare = classify(
        api_error(422, "m", json!([{"reason": "X", "message": "m"}])),
        true,
        false,
    )
    .unwrap();
    assert_eq!(bare.details[0].field, None);
}

#[test]
fn the_field_manager_is_the_apps_name() {
    assert_eq!(FIELD_MANAGER, "dimkube");
}
