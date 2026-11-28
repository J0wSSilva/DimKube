use super::*;
use serde_json::json;

fn reference() -> ResourceRef {
    ResourceRef {
        connection_id: "c".into(),
        group: "batch".into(),
        version: "v1".into(),
        resource: "cronjobs".into(),
        namespace: Some("team-a".into()),
        name: "report".into(),
        uid: "cron-uid".into(),
    }
}

fn cronjob() -> Value {
    json!({"spec": {"schedule": "0 * * * *", "suspend": true,
        "jobTemplate": {
            "metadata": {"labels": {"app": "report"}, "annotations": {"team": "data"}},
            "spec": {"backoffLimit": 2, "template": {"spec": {"restartPolicy": "Never",
                "containers": [{"name": "run", "image": "report:1"}]}}}}}})
}

#[test]
fn the_job_is_the_template_owned_by_the_cronjob_and_marked_manual() {
    let job = job_from(&cronjob(), &reference(), "report-manual-abcde").unwrap();
    assert_eq!(
        job,
        json!({"apiVersion": "batch/v1", "kind": "Job",
            "metadata": {"name": "report-manual-abcde", "namespace": "team-a",
                "labels": {"app": "report"},
                "annotations": {"team": "data", "cronjob.kubernetes.io/instantiate": "manual"},
                "ownerReferences": [{"apiVersion": "batch/v1", "kind": "CronJob", "name": "report",
                    "uid": "cron-uid", "controller": true, "blockOwnerDeletion": true}]},
            "spec": {"backoffLimit": 2, "template": {"spec": {"restartPolicy": "Never",
                "containers": [{"name": "run", "image": "report:1"}]}}}})
    );
}

#[test]
fn a_template_without_labels_or_annotations_still_makes_a_job_and_a_broken_one_does_not() {
    let bare =
        json!({"spec": {"jobTemplate": {"spec": {"template": {"spec": {"containers": []}}}}}});
    let job = job_from(&bare, &reference(), "x-manual-abcde").unwrap();
    assert!(job["metadata"].get("labels").is_none());
    assert_eq!(
        job["metadata"]["annotations"],
        json!({"cronjob.kubernetes.io/instantiate": "manual"})
    );
    for broken in [
        json!({}),
        json!({"spec": {}}),
        json!({"spec": {"jobTemplate": {}}}),
        json!({"spec": {"jobTemplate": {"spec": "x"}}}),
        json!({"spec": {"jobTemplate": {"spec": null}}}),
    ] {
        assert!(job_from(&broken, &reference(), "x").is_none(), "{broken}");
    }
}

#[test]
fn the_name_is_dns_safe_bounded_and_varies_with_the_seed() {
    let name = job_name("report", 1_700_000_000_123_456_789);
    assert!(name.starts_with("report-manual-"));
    assert_eq!(name.len(), "report-manual-".len() + 5);
    assert!(
        name.chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    );
    // A CronJob name at its limit (52) is cut so that the Job name stays within 63.
    let long = "a".repeat(52);
    let cut = job_name(&long, 7);
    assert!(cut.len() <= 63, "{cut}");
    assert!(cut.starts_with(&"a".repeat(50)));
    // A cut that ends in a dash or a dot does not leave one next to the suffix.
    let dashed = format!("{}-b", "a".repeat(48));
    assert!(!job_name(&format!("{dashed}--"), 7).contains("--"));
    assert!(!job_name(&format!("{}.{}", "a".repeat(49), "b"), 7).contains(".-"));
    // Different clock readings give different suffixes (almost always: check many).
    let suffixes: std::collections::HashSet<String> = (0..2000u128)
        .map(|n| job_name("report", 1_700_000_000_000_000_000 + n * 7_919)[14..].to_string())
        .collect();
    assert!(suffixes.len() > 1900, "{}", suffixes.len());
    // Whatever the seed, the shape holds.
    for seed in [0, 1, u128::MAX, u128::MAX / 3] {
        let name = job_name("r", seed);
        assert_eq!(name.len(), "r-manual-".len() + 5, "{seed}");
        assert!(
            name.chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        );
    }
}
