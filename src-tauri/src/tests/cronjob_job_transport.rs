//! A Job from a CronJob over a real loopback transport: what is created, and what each answer
//! becomes. A creation is never repeated by the client: a repeated POST would make a second Job.
use super::resource_apply_transport::{Reply, WriteServer, reply, status};
use super::*;
use resource_apply::{ApplyOutcome, Writes};
use resources::ResourceRef;
use serde_json::json;

const CRONJOB: &str = "/apis/batch/v1/namespaces/team-a/cronjobs/report";
const JOBS: &str = "/apis/batch/v1/namespaces/team-a/jobs";

fn target(id: String) -> ResourceRef {
    ResourceRef {
        connection_id: id,
        group: "batch".into(),
        version: "v1".into(),
        resource: "cronjobs".into(),
        namespace: Some("team-a".into()),
        name: "report".into(),
        uid: "cron-uid".into(),
    }
}

fn cronjob() -> Value {
    json!({"apiVersion": "batch/v1", "kind": "CronJob",
        "metadata": {"name": "report", "namespace": "team-a", "uid": "cron-uid", "resourceVersion": "10"},
        "spec": {"schedule": "0 * * * *", "suspend": true,
            "jobTemplate": {"metadata": {"labels": {"app": "report"}},
                "spec": {"backoffLimit": 2, "template": {"spec": {"restartPolicy": "Never",
                    "containers": [{"name": "run", "image": "report:1"}]}}}}}})
}

struct Cluster {
    live: Value,
    post: Option<Reply>,
}

fn created(name: &str, uid: &str, owner: &str) -> Reply {
    reply(
        201,
        json!({"apiVersion": "batch/v1", "kind": "Job",
            "metadata": {"name": name, "namespace": "team-a", "uid": uid, "resourceVersion": "11",
                "ownerReferences": [{"apiVersion": "batch/v1", "kind": "CronJob", "name": "report",
                    "uid": owner, "controller": true}]}}),
    )
}

fn serve(cluster: Cluster) -> WriteServer {
    WriteServer::start(move |request| match (request.method(), request.target()) {
        ("GET", target) if target.starts_with(CRONJOB) => reply(200, &cluster.live),
        ("POST", target) if target.starts_with(JOBS) => match &cluster.post {
            Some(post) => post.clone(),
            // Echo what was sent, with a UID, as the API server does.
            None => {
                let mut job: Value = serde_json::from_str(&request.body).unwrap();
                job["metadata"]["uid"] = json!("job-uid");
                job["metadata"]["resourceVersion"] = json!("11");
                reply(201, job)
            }
        },
        _ => reply(404, status(404, "NotFound", "unexpected", json!([]))),
    })
}

fn create(server: &WriteServer, seed: u128) -> Result<ApplyOutcome, String> {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let id = register(&cache, "cronjob", config(&server.url()));
        cronjob_job::create(&cache, &Writes::default(), target(id), seed).await
    })
}

#[test]
fn a_job_is_created_from_the_template_even_when_the_cronjob_is_suspended() {
    let server = serve(Cluster {
        live: cronjob(),
        post: None,
    });
    let result = create(&server, 42).unwrap();
    assert_eq!(result.state(), "applied");
    let shown = serde_json::to_value(&result).unwrap();
    let name = shown["created"]["name"].as_str().unwrap().to_string();
    assert!(name.starts_with("report-manual-"), "{name}");
    assert_eq!(shown["created"]["uid"], "job-uid");
    assert!(result.message().contains(&name));
    assert_eq!(result.resource_version(), Some("11"));
    let posts = server.with_method("POST");
    assert_eq!(posts.len(), 1);
    let (path, body, content_type) = &posts[0];
    assert!(path.starts_with(&format!("{JOBS}?")), "{path}");
    assert!(path.contains("fieldManager=dimkube"), "{path}");
    assert_eq!(content_type.as_deref(), Some("application/json"));
    let sent: Value = serde_json::from_str(body).unwrap();
    assert_eq!(sent["kind"], "Job");
    assert_eq!(sent["metadata"]["name"], name);
    assert_eq!(
        sent["metadata"]["annotations"]["cronjob.kubernetes.io/instantiate"],
        "manual"
    );
    assert_eq!(sent["metadata"]["ownerReferences"][0]["uid"], "cron-uid");
    assert_eq!(sent["metadata"]["ownerReferences"][0]["controller"], true);
    assert_eq!(sent["spec"]["backoffLimit"], 2);
    // The schedule and the CronJob itself are not touched: no write but the one creation.
    assert!(server.with_method("PATCH").is_empty() && server.with_method("PUT").is_empty());
}

#[test]
fn two_creations_get_different_names() {
    let server = serve(Cluster {
        live: cronjob(),
        post: None,
    });
    let first = serde_json::to_value(create(&server, 1).unwrap()).unwrap();
    let second = serde_json::to_value(create(&server, 2).unwrap()).unwrap();
    assert_ne!(first["created"]["name"], second["created"]["name"]);
}

#[test]
fn a_taken_name_creates_nothing_and_says_so() {
    let server = serve(Cluster {
        live: cronjob(),
        post: Some(reply(
            409,
            status(
                409,
                "AlreadyExists",
                "jobs.batch \"x\" already exists",
                json!([]),
            ),
        )),
    });
    let result = create(&server, 42).unwrap();
    assert_eq!(result.state(), "failed");
    assert!(result.message().contains("Já existe um Job"));
    assert!(result.message().contains("Nada foi gravado"));
    assert_eq!(server.with_method("POST").len(), 1);
}

#[test]
fn a_cronjob_without_a_template_or_recreated_is_not_used() {
    let mut broken = cronjob();
    broken["spec"]
        .as_object_mut()
        .unwrap()
        .remove("jobTemplate");
    let server = serve(Cluster {
        live: broken,
        post: None,
    });
    let result = create(&server, 1).unwrap();
    assert_eq!(result.state(), "failed");
    assert!(result.message().contains("jobTemplate"));
    assert!(server.with_method("POST").is_empty());

    for (field, value) in [
        ("uid", "uid-2"),
        ("name", "other"),
        ("namespace", "elsewhere"),
    ] {
        let mut live = cronjob();
        live["metadata"][field] = json!(value);
        let server = serve(Cluster { live, post: None });
        assert_eq!(create(&server, 1).unwrap().state(), "replaced", "{field}");
        assert!(server.with_method("POST").is_empty(), "{field}");
    }
}

#[test]
fn a_response_that_is_not_the_requested_job_is_not_reported_as_created() {
    // The wrong name, no UID, or an owner that is not this CronJob.
    let cases = [
        created("other-name", "job-uid", "cron-uid"),
        created("PLACEHOLDER", "", "cron-uid"),
        created("PLACEHOLDER", "job-uid", "someone-else"),
    ];
    for post in cases {
        let name = cronjob_job::job_name("report", 5);
        let mut post = post;
        post.body = post.body.replace("PLACEHOLDER", &name);
        let server = serve(Cluster {
            live: cronjob(),
            post: Some(post),
        });
        let result = create(&server, 5).unwrap();
        assert_eq!(result.state(), "unknown");
        assert!(
            !serde_json::to_string(&result)
                .unwrap()
                .contains("\"created\":{")
        );
    }
}

#[test]
fn failures_of_the_creation_are_states_and_a_post_is_never_repeated() {
    for (code, state) in [
        (403, "denied"),
        (404, "gone"),
        (422, "invalid"),
        (429, "failed"),
        (500, "unknown"),
        (503, "unknown"),
        (504, "unknown"),
    ] {
        let server = serve(Cluster {
            live: cronjob(),
            post: Some(reply(
                code,
                status(
                    code,
                    "X",
                    "synthetic-secret https://private.invalid",
                    json!([]),
                ),
            )),
        });
        let result = create(&server, 9).unwrap();
        assert_eq!(result.state(), state, "{code}");
        // A repeated POST would make a second Job.
        assert_eq!(server.with_method("POST").len(), 1, "{code} was repeated");
        let shown = serde_json::to_string(&result).unwrap();
        assert!(!shown.contains("synthetic-secret") && !shown.contains("private.invalid"));
    }
    let server = serve(Cluster {
        live: cronjob(),
        post: Some(Reply {
            status: 0,
            body: String::new(),
            delay_ms: 0,
            hang_up: true,
        }),
    });
    assert_eq!(create(&server, 9).unwrap().state(), "unknown");
}

#[test]
fn only_cronjobs_create_jobs_and_nothing_is_sent_for_other_kinds() {
    let server = serve(Cluster {
        live: cronjob(),
        post: None,
    });
    for (group, resource) in [("batch", "jobs"), ("apps", "deployments"), ("", "pods")] {
        let result = tauri::async_runtime::block_on(async {
            let cache = ClientCache::default();
            let id = register(&cache, "cronjob", config(&server.url()));
            cronjob_job::create(
                &cache,
                &Writes::default(),
                ResourceRef {
                    group: group.into(),
                    resource: resource.into(),
                    ..target(id)
                },
                1,
            )
            .await
        });
        assert!(
            result
                .unwrap_err()
                .contains("só está disponível para CronJobs"),
            "{resource}"
        );
    }
    assert!(server.calls().is_empty());
}
