use super::*;

#[cfg(windows)]
#[test]
fn plugin_executes_only_after_trust_and_explicit_renewal_obsoletes_previous_work() {
    tauri::async_runtime::block_on(async {
        let fixture = authentication::tests::windows::Fixture::new("ok");
        let mut config = Kubeconfig::from_yaml("apiVersion: v1\nkind: Config\nclusters:\n- name: demo\n  cluster:\n    server: http://127.0.0.1:1\nusers:\n- name: demo\n  user: {}\ncontexts:\n- name: demo\n  context:\n    cluster: demo\n    user: demo\n").unwrap();
        config.auth_infos[0].auth_info.as_mut().unwrap().exec = Some(fixture.exec.clone());
        let cache = ClientCache::default();
        let rows = cache.connections.register(None, config.clone()).unwrap();
        let id = &rows[0].id;
        assert_eq!(cache.connections.list()[0].authentication.method, "exec");
        assert!(cache.connections.renew(std::slice::from_ref(id)).is_err());
        assert!(
            with_connection(&cache, id, |_| std::future::ready(Ok(())))
                .await
                .is_err()
        );
        assert!(!fixture.marker().exists());
        cache.connections.trust(std::slice::from_ref(id)).unwrap();
        assert!(!fixture.marker().exists());
        for _ in 0..2 {
            with_connection(&cache, id, |_| std::future::ready(Ok(())))
                .await
                .unwrap();
        }
        assert_eq!(std::fs::read_to_string(fixture.marker()).unwrap(), "run;");
        let key = cache.connections.snapshot(id).unwrap().cache_key;
        cache.connections.renew(std::slice::from_ref(id)).unwrap();
        assert!(cache.connections.ensure_current(id, &key).is_err());
        assert!(cache.connections.list()[0].trusted);
        with_connection(&cache, id, |_| std::future::ready(Ok(())))
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(fixture.marker()).unwrap(),
            "run;run;"
        );
        cache.connections.register(None, config).unwrap();
        assert!(
            with_connection(&cache, id, |_| std::future::ready(Ok(())))
                .await
                .is_err()
        );
        assert_eq!(
            std::fs::read_to_string(fixture.marker()).unwrap(),
            "run;run;"
        );
    });
}

#[test]
fn expired_cached_credential_is_replaced_and_failed_renewal_does_not_reuse_it() {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        cache
            .get_or_build("expired", || async {
                Ok(BuiltClient {
                    client: offline_client(),
                    expires_at: Some(k8s_openapi::jiff::Timestamp::now()),
                })
            })
            .await
            .unwrap();
        let failed = cache
            .get_or_build("expired", || async {
                Err::<Client, _>("renovação recusada".into())
            })
            .await;
        assert_eq!(failed.err().as_deref(), Some("renovação recusada"));
        let builds = Arc::new(AtomicU64::new(0));
        cache
            .get_or_build("expired", counted_builder(builds.clone()))
            .await
            .unwrap();
        cache
            .get_or_build("expired", counted_builder(builds.clone()))
            .await
            .unwrap();
        assert_eq!(builds.load(Ordering::SeqCst), 1);
    });
}

#[cfg(windows)]
#[test]
fn real_plugin_token_reaches_only_loopback_api_and_401_executes_one_renewal() {
    use std::io::{Read, Write};
    // Native fixture compilation must precede the loopback server deadline.
    let fixture = authentication::tests::windows::Fixture::new("ok");
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let server = std::thread::spawn(move || {
        let started = std::time::Instant::now();
        let mut requests = 0;
        while requests < 2 && started.elapsed() < Duration::from_secs(15) {
            let (mut stream, _) = match listener.accept() {
                Ok(stream) => stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(5));
                    continue;
                }
                Err(error) => panic!("loopback fixture: {error}"),
            };
            // Windows can inherit the listener's nonblocking mode.
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut request = Vec::new();
            let mut buffer = [0_u8; 4096];
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                let read = stream.read(&mut buffer).unwrap();
                assert_ne!(read, 0);
                request.extend_from_slice(&buffer[..read]);
                assert!(request.len() < 16384);
            }
            let request = String::from_utf8(request).unwrap().to_ascii_lowercase();
            assert!(request.starts_with("get /version "));
            assert!(request.contains("authorization: bearer synthetic-token\r\n"));
            let (status, body) = if requests == 0 {
                (
                    "401 Unauthorized",
                    r#"{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Unauthorized","message":"synthetic-secret","code":401}"#,
                )
            } else {
                (
                    "200 OK",
                    r#"{"major":"1","minor":"34","gitVersion":"v1.34.0"}"#,
                )
            };
            write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            requests += 1;
        }
        assert_eq!(requests, 2);
    });
    tauri::async_runtime::block_on(async {
        let mut config = Kubeconfig::from_yaml(&format!("apiVersion: v1\nkind: Config\nclusters:\n- name: demo\n  cluster:\n    server: http://{address}\nusers:\n- name: demo\n  user: {{}}\ncontexts:\n- name: demo\n  context:\n    cluster: demo\n    user: demo\n")).unwrap();
        config.auth_infos[0].auth_info.as_mut().unwrap().exec = Some(fixture.exec.clone());
        let cache = ClientCache::default();
        let id = cache.connections.register(None, config).unwrap()[0]
            .id
            .clone();
        cache.connections.trust(std::slice::from_ref(&id)).unwrap();
        let version = with_connection(&cache, &id, |client| async move {
            call(KUBE_TIMEOUT, client.apiserver_version())
                .await
                .map_err(CallError::into_failure)
        })
        .await
        .unwrap();
        assert_eq!(version.git_version, "v1.34.0");
        assert_eq!(
            std::fs::read_to_string(fixture.marker()).unwrap(),
            "run;run;"
        );
    });
    server.join().unwrap();
}

fn resolved_from_yaml(yaml: &str) -> Result<Resolved, String> {
    Kubeconfig::from_yaml(yaml)
        .map(resolve)
        .map_err(|e| describe_error(&e))
}

fn contexts_from_yaml(yaml: &str) -> Result<KubeContexts, String> {
    resolved_from_yaml(yaml).map(|resolved| extract_contexts(&resolved))
}

const TWO_CONTEXTS: &str = "\
apiVersion: v1
kind: Config
current-context: staging
clusters:
- name: fake-cluster-a
  cluster:
    server: https://fake-a.invalid:6443
    certificate-authority-data: ZmFrZS1jYS1kYXRh
- name: fake-cluster-b
  cluster:
    server: https://fake-b.invalid:6443
users:
- name: fake-user
  user:
    token: fake-token-do-not-leak
contexts:
- name: staging
  context:
    cluster: fake-cluster-a
    user: fake-user
- name: production
  context:
    cluster: fake-cluster-b
    user: fake-user
";

#[test]
fn lists_two_contexts_and_current() {
    let result = contexts_from_yaml(TWO_CONTEXTS).unwrap();
    assert_eq!(
        result,
        KubeContexts {
            contexts: vec!["staging".to_string(), "production".to_string()],
            current: Some("staging".to_string()),
        }
    );
}

#[test]
fn serialized_output_has_only_names() {
    let json = serde_json::to_string(&contexts_from_yaml(TWO_CONTEXTS).unwrap()).unwrap();
    for secret in ["fake-token", "fake-a.invalid", "fake-b.invalid", "ZmFrZS1j"] {
        assert!(!json.contains(secret), "leaked {secret}: {json}");
    }
}

#[test]
fn no_current_context_is_none() {
    let yaml = "apiVersion: v1\nkind: Config\ncontexts:\n- name: only\n  context:\n    cluster: c\n    user: u\n";
    let result = contexts_from_yaml(yaml).unwrap();
    assert_eq!(result.contexts, vec!["only".to_string()]);
    assert_eq!(result.current, None);
}

#[test]
fn invalid_yaml_returns_generic_error_without_content() {
    let yaml = "contexts: [unclosed\ntoken: fake-token-do-not-leak\n  - : :\n";
    let err = contexts_from_yaml(yaml).unwrap_err();
    assert_eq!(err, "O kubeconfig contém YAML inválido.");
    assert!(!err.contains("fake-token"));
}

#[test]
fn resolved_context_is_the_current_context() {
    let resolved = resolved_from_yaml(TWO_CONTEXTS).unwrap();
    assert_eq!(resolved.current, Ok("staging".to_string()));

    let other = TWO_CONTEXTS.replace("current-context: staging", "current-context: production");
    assert_eq!(
        resolved_from_yaml(&other).unwrap().current,
        Ok("production".to_string())
    );
}

#[test]
fn missing_current_context_is_a_fixed_error() {
    let yaml = TWO_CONTEXTS.replace("current-context: staging\n", "");
    assert_eq!(
        resolved_from_yaml(&yaml).unwrap().current,
        Err("O kubeconfig não define um current-context.".to_string())
    );
}

#[test]
fn current_context_absent_from_the_list_is_a_fixed_error() {
    let yaml = TWO_CONTEXTS.replace("current-context: staging", "current-context: ghost");
    let err = resolved_from_yaml(&yaml).unwrap().current.unwrap_err();
    assert_eq!(
        err,
        "O current-context do kubeconfig não existe na lista de contextos."
    );
    assert!(!err.contains("ghost"));
}

fn reason_of(container_statuses: &str) -> Option<String> {
    let pod: Value = serde_json::from_str(&format!(
            r#"{{"metadata": {{"name": "p"}}, "status": {{"containerStatuses": {container_statuses}}}}}"#
        ))
        .unwrap();
    pod_row(&pod).reason
}

#[test]
fn waiting_reason_is_reported() {
    let reason = reason_of(
        r#"[{"ready": false, "restartCount": 0,
                 "state": {"waiting": {"reason": "ImagePullBackOff", "message": "pull access denied"}}}]"#,
    );
    assert_eq!(reason.as_deref(), Some("ImagePullBackOff"));
}

#[test]
fn terminated_reason_is_reported_when_there_is_no_waiting() {
    let reason = reason_of(
        r#"[{"ready": false, "restartCount": 0,
                 "state": {"terminated": {"reason": "Completed", "exitCode": 0}}}]"#,
    );
    assert_eq!(reason.as_deref(), Some("Completed"));
}

#[test]
fn waiting_takes_priority_over_terminated() {
    let both_in_one = reason_of(
        r#"[{"state": {"waiting": {"reason": "CrashLoopBackOff"},
                           "terminated": {"reason": "Error"}}}]"#,
    );
    assert_eq!(both_in_one.as_deref(), Some("CrashLoopBackOff"));

    // The terminated container comes first, but a waiting reason elsewhere wins.
    let across_containers = reason_of(
        r#"[{"state": {"terminated": {"reason": "OOMKilled"}}},
                {"state": {"waiting": {"reason": "ImagePullBackOff"}}}]"#,
    );
    assert_eq!(across_containers.as_deref(), Some("ImagePullBackOff"));
}

#[test]
fn running_container_or_missing_container_statuses_have_no_reason() {
    assert_eq!(
        reason_of(r#"[{"ready": true, "state": {"running": {}}}]"#),
        None
    );
    assert_eq!(reason_of("[]"), None);

    let pod: Value =
        serde_json::from_str(r#"{"metadata": {"name": "p"}, "status": {"phase": "Pending"}}"#)
            .unwrap();
    assert_eq!(pod_row(&pod).reason, None);
}

fn pod_reason_of(status: &str) -> Option<String> {
    let pod: Value = serde_json::from_str(&format!(
        r#"{{"metadata": {{"name": "p"}}, "status": {status}}}"#
    ))
    .unwrap();
    pod_row(&pod).reason
}

#[test]
fn init_container_waiting_is_reported_with_init_prefix() {
    let reason = pod_reason_of(
        r#"{"phase": "Pending",
                "initContainerStatuses": [
                  {"state": {"waiting": {"reason": "ImagePullBackOff", "message": "pull access denied"}}}]}"#,
    );
    assert_eq!(reason.as_deref(), Some("Init:ImagePullBackOff"));
}

#[test]
fn completed_init_container_does_not_hide_main_container_reason() {
    let reason = pod_reason_of(
        r#"{"initContainerStatuses": [
                  {"state": {"terminated": {"reason": "Completed", "exitCode": 0}}}],
                "containerStatuses": [
                  {"state": {"waiting": {"reason": "CrashLoopBackOff"}}}]}"#,
    );
    assert_eq!(reason.as_deref(), Some("CrashLoopBackOff"));
}

#[test]
fn failed_init_container_is_reported_with_init_prefix() {
    let reason = pod_reason_of(
        r#"{"initContainerStatuses": [
                  {"state": {"terminated": {"reason": "Error", "exitCode": 1}}}]}"#,
    );
    assert_eq!(reason.as_deref(), Some("Init:Error"));
}

#[test]
fn first_problematic_init_container_wins_in_list_order() {
    let reason = pod_reason_of(
        r#"{"initContainerStatuses": [
                  {"state": {"terminated": {"reason": "Completed"}}},
                  {"state": {"waiting": {"reason": "PodInitializing"}}},
                  {"state": {"terminated": {"reason": "Error"}}}]}"#,
    );
    assert_eq!(reason.as_deref(), Some("Init:PodInitializing"));
}

#[test]
fn without_init_container_statuses_the_container_rule_is_unchanged() {
    let reason = pod_reason_of(
        r#"{"containerStatuses": [
                  {"state": {"terminated": {"reason": "OOMKilled"}}}]}"#,
    );
    assert_eq!(reason.as_deref(), Some("OOMKilled"));
    assert_eq!(pod_reason_of(r#"{"phase": "Running"}"#), None);
    assert_eq!(pod_reason_of(r#"{"initContainerStatuses": []}"#), None);
}

#[test]
fn waiting_reason_is_followed_by_the_previous_termination() {
    let reason = reason_of(
        r#"[{"restartCount": 5,
                 "state": {"waiting": {"reason": "CrashLoopBackOff", "message": "back-off"}},
                 "lastState": {"terminated": {"reason": "Error", "exitCode": 1, "message": "boom"}}}]"#,
    );
    assert_eq!(reason.as_deref(), Some("CrashLoopBackOff (Error)"));
}

#[test]
fn running_container_shows_only_the_previous_termination() {
    let reason = reason_of(
        r#"[{"ready": true, "restartCount": 1, "state": {"running": {}},
                 "lastState": {"terminated": {"reason": "OOMKilled", "exitCode": 137}}}]"#,
    );
    assert_eq!(reason.as_deref(), Some("(OOMKilled)"));
}

#[test]
fn waiting_without_last_state_keeps_the_current_behavior() {
    let reason = reason_of(r#"[{"state": {"waiting": {"reason": "CrashLoopBackOff"}}}]"#);
    assert_eq!(reason.as_deref(), Some("CrashLoopBackOff"));
}

#[test]
fn previous_termination_belongs_to_the_container_that_gave_the_current_reason() {
    // The waiting container is the second one; the first container's lastState must not leak in.
    let reason = reason_of(
        r#"[{"state": {"running": {}},
                 "lastState": {"terminated": {"reason": "OOMKilled"}}},
                {"state": {"waiting": {"reason": "CrashLoopBackOff"}},
                 "lastState": {"terminated": {"reason": "Error"}}}]"#,
    );
    assert_eq!(reason.as_deref(), Some("CrashLoopBackOff (Error)"));

    let only_previous = reason_of(
        r#"[{"state": {"running": {}}},
                {"state": {"running": {}}, "lastState": {"terminated": {"reason": "Error"}}},
                {"state": {"running": {}}, "lastState": {"terminated": {"reason": "OOMKilled"}}}]"#,
    );
    assert_eq!(only_previous.as_deref(), Some("(Error)"));
}

#[test]
fn init_reason_ignores_last_state_of_main_containers() {
    let reason = pod_reason_of(
        r#"{"initContainerStatuses": [
                  {"state": {"waiting": {"reason": "ImagePullBackOff"}}}],
                "containerStatuses": [
                  {"state": {"waiting": {"reason": "PodInitializing"}},
                   "lastState": {"terminated": {"reason": "Error"}}}]}"#,
    );
    assert_eq!(reason.as_deref(), Some("Init:ImagePullBackOff"));
}

fn supported(minor: &str) -> bool {
    cluster_version("ctx", "1", minor, "v1.0.0")
        .unwrap()
        .supported
}

#[test]
fn minor_range_is_inclusive_on_both_ends() {
    assert!(!supported("33"));
    assert!(supported("34"));
    assert!(supported("37"));
    assert!(!supported("38"));
}

#[test]
fn minor_with_provider_suffix_is_parsed() {
    assert!(supported("36+"));
    assert!(!supported("33+"));
}

#[test]
fn invalid_minor_is_a_fixed_error() {
    for bad in ["", "abc", "+", "99999999999999999999"] {
        assert_eq!(
            cluster_version("ctx", "1", bad, "v1.0.0").unwrap_err(),
            "Não foi possível interpretar a versão do cluster.",
            "minor {bad:?}"
        );
    }
}

#[test]
fn cluster_version_carries_only_the_reported_strings_and_support_flag() {
    let v = cluster_version("prod", "1", "36+", "v1.36.2-eks-abc").unwrap();
    assert_eq!(v.context, "prod");
    assert_eq!(v.major, "1");
    assert_eq!(v.minor, "36+");
    assert_eq!(v.git_version, "v1.36.2-eks-abc");
    let json = serde_json::to_value(&v).unwrap();
    assert_eq!(json["gitVersion"], "v1.36.2-eks-abc");
    assert_eq!(json["supported"], true);
    let mut keys: Vec<_> = json.as_object().unwrap().keys().cloned().collect();
    keys.sort();
    assert_eq!(
        keys,
        ["context", "gitVersion", "major", "minor", "supported"]
    );
}

fn version_json(text: &str) -> Result<ClusterVersion, String> {
    cluster_version_from_json("ctx", &serde_json::from_str::<Value>(text).unwrap())
}

#[test]
fn version_json_with_provider_suffix_is_supported() {
    let v = version_json(
        r#"{"major": "1", "minor": "36+", "gitVersion": "v1.36.2-eks-abc",
                "goVersion": "go1.24", "platform": "linux/amd64"}"#,
    )
    .unwrap();
    assert_eq!(v.minor, "36+");
    assert_eq!(v.git_version, "v1.36.2-eks-abc");
    assert!(v.supported);
}

#[test]
fn version_json_without_git_version_is_a_fixed_error() {
    assert_eq!(
        version_json(r#"{"major": "1", "minor": "36"}"#).unwrap_err(),
        "A resposta de versão do cluster está incompleta."
    );
}

#[test]
fn version_json_with_missing_or_non_string_fields_is_a_fixed_error() {
    for bad in [
        r#"{}"#,
        r#"{"major": "1", "gitVersion": "v1.36.0"}"#,
        r#"{"minor": "36", "gitVersion": "v1.36.0"}"#,
        r#"{"major": 1, "minor": 36, "gitVersion": "v1.36.0"}"#,
        r#"{"major": "1", "minor": "36", "gitVersion": null}"#,
        r#"[]"#,
        r#""v1.36""#,
    ] {
        assert_eq!(
            version_json(bad).unwrap_err(),
            "A resposta de versão do cluster está incompleta.",
            "{bad}"
        );
    }
}

#[test]
fn version_json_with_unparseable_minor_keeps_the_minor_error() {
    assert_eq!(
        version_json(r#"{"major": "1", "minor": "x", "gitVersion": "v1"}"#).unwrap_err(),
        "Não foi possível interpretar a versão do cluster."
    );
}

#[test]
fn app_config_timeout_is_the_kube_timeout_constant() {
    assert_eq!(app_config().timeout_seconds, KUBE_TIMEOUT.as_secs());
    assert_eq!(app_config().timeout_seconds, 10);
}

#[test]
fn app_config_range_is_the_supported_range_constants() {
    let json = serde_json::to_value(app_config()).unwrap();
    assert_eq!(json["supportedMin"], SUPPORTED_MINOR_MIN);
    assert_eq!(json["supportedMax"], SUPPORTED_MINOR_MAX);
    assert_eq!(json["timeoutSeconds"], KUBE_TIMEOUT.as_secs());
}

#[test]
fn list_resources_rejects_an_unknown_kind_before_any_io() {
    for bad in ["widgets", "", "Pods", "pods/../x"] {
        let outcome = tauri::async_runtime::block_on(list_resources_with(
            ClientCache::default(),
            bad.to_string(),
            vec!["any".to_string()],
            None,
        ));
        assert_eq!(
            outcome.unwrap_err(),
            "Recurso inválido: use pods, deployments, statefulsets, replicasets, daemonsets, jobs, cronjobs, nodes, endpointslices, ingresses, networkpolicies, configmaps, serviceaccounts, secrets, persistentvolumeclaims, persistentvolumes, storageclasses, horizontalpodautoscalers, poddisruptionbudgets, roles, clusterroles, rolebindings, clusterrolebindings, services, namespaces, events, customresourcedefinitions, ingressclasses, priorityclasses, runtimeclasses, csidrivers, csinodes, volumeattachments, volumeattributesclasses, leases, limitranges, resourcequotas, podtemplates, certificatesigningrequests, validatingwebhookconfigurations, mutatingwebhookconfigurations, validatingadmissionpolicies, validatingadmissionpolicybindings ou helmreleases.",
            "{bad:?}"
        );
    }
}

#[test]
fn list_resources_with_no_contexts_returns_nothing_without_reading_the_kubeconfig() {
    let outcome = tauri::async_runtime::block_on(list_resources_with(
        ClientCache::default(),
        "pods".to_string(),
        Vec::new(),
        None,
    ));
    assert_eq!(outcome.unwrap().len(), 0);
}

#[test]
fn a_context_missing_from_the_kubeconfig_is_refused_without_echoing_it() {
    let config = Kubeconfig::from_yaml(TWO_CONTEXTS).unwrap();
    // `Client` has no `Debug`, so `unwrap_err` is not available.
    let err = tauri::async_runtime::block_on(build_client(config, "ghost-context", false)).err();
    assert_eq!(
        err.as_deref(),
        Some("Contexto não encontrado no kubeconfig.")
    );
}

/// A client that never touches the network: nothing connects until a request is sent.
fn offline_client() -> Client {
    Client::try_from(Config::new("http://127.0.0.1:1".parse().unwrap())).unwrap()
}

#[test]
fn obsolete_result_and_401_retry_are_rejected_after_retrust_or_renewal() {
    tauri::async_runtime::block_on(async {
        for (unauthorized, renewal) in [(false, false), (true, false), (false, true), (true, true)]
        {
            let cache = ClientCache::default();
            let config = Kubeconfig::from_yaml("apiVersion: v1\nkind: Config\ncontexts:\n- name: fixture\n  context:\n    cluster: fake\n").unwrap();
            let rows = cache.connections.register(None, config.clone()).unwrap();
            let id = &rows[0].id;
            cache.connections.trust(std::slice::from_ref(id)).unwrap();
            let key = cache.connections.snapshot(id).unwrap().cache_key;
            cache
                .get_or_build(&key, || async { Ok(offline_client()) })
                .await
                .unwrap();
            let calls = AtomicU64::new(0);
            let outcome = with_connection(&cache, id, |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                if renewal {
                    cache.renew(std::slice::from_ref(id)).unwrap();
                } else {
                    cache.connections.register(None, config.clone()).unwrap();
                    cache.connections.trust(std::slice::from_ref(id)).unwrap();
                }
                std::future::ready(if unauthorized {
                    Err(Failure::unauthorized("401"))
                } else {
                    Ok("obsolete")
                })
            })
            .await;
            assert!(outcome.unwrap_err().message.contains("configuração mudou"));
            assert_eq!(calls.load(Ordering::SeqCst), 1);
        }
    });
}

#[test]
fn replaced_untrusted_source_refuses_queries_even_with_a_cached_client() {
    let cache = ClientCache::default();
    let config = Kubeconfig::from_yaml(TWO_CONTEXTS).unwrap();
    let rows = cache.connections.register(None, config.clone()).unwrap();
    let id = &rows[0].id;
    cache.connections.trust(std::slice::from_ref(id)).unwrap();
    let snapshot = cache.connections.snapshot(id).unwrap();
    tauri::async_runtime::block_on(
        cache.get_or_build(&snapshot.cache_key, || async { Ok(offline_client()) }),
    )
    .unwrap();
    cache.connections.register(None, config).unwrap();
    let error = tauri::async_runtime::block_on(get_version_with(&cache, id)).unwrap_err();
    assert!(error.contains("Confie na origem"));
    let results = tauri::async_runtime::block_on(list_resources_with(
        cache.clone(),
        "pods".into(),
        vec![id.clone()],
        None,
    ))
    .unwrap();
    assert!(!results[0].ok);
    assert!(
        results[0]
            .error
            .as_ref()
            .unwrap()
            .contains("Confie na origem")
    );
}

fn counted_builder(
    builds: Arc<AtomicU64>,
) -> impl Fn() -> std::future::Ready<Result<Client, String>> {
    move || {
        builds.fetch_add(1, Ordering::SeqCst);
        std::future::ready(Ok(offline_client()))
    }
}

#[test]
fn a_request_that_never_resolves_times_out() {
    let outcome = tauri::async_runtime::block_on(call(
        Duration::from_millis(50),
        std::future::pending::<Result<(), kube::Error>>(),
    ));
    let failure = outcome.unwrap_err().into_failure();
    assert_eq!(failure, Failure::message("Tempo limite de 10 s excedido."));
}

#[test]
fn a_request_that_finishes_in_time_keeps_its_own_result() {
    let ok = tauri::async_runtime::block_on(call(Duration::from_secs(5), async {
        Ok::<_, kube::Error>(7)
    }));
    assert_eq!(ok.unwrap(), 7);
}

#[test]
fn a_401_is_flagged_so_the_client_can_be_replaced_and_other_errors_are_not() {
    let api = |code| {
        CallError::Kube(kube::Error::Api(Box::new(
            kube::core::Status::failure("token=fake-secret", "Reason").with_code(code),
        )))
        .into_failure()
    };
    assert!(api(401).unauthorized);
    assert!(!api(403).unauthorized);
    assert!(!api(500).unauthorized);
    assert!(!CallError::Timeout.into_failure().unauthorized);
    assert!(!api(401).message.contains("fake-secret"));
}

fn api_error(code: u16) -> CallError {
    CallError::Kube(kube::Error::Api(Box::new(
        kube::core::Status::failure("token=fake-secret", "Reason").with_code(code),
    )))
}

#[test]
fn a_403_on_a_list_is_a_permission_message_not_a_connection_failure() {
    let failure = api_error(403).into_failure_for(Kind::Pods, "prod");
    assert_eq!(
        failure,
        Failure::denied("Sem permissão para listar pods em prod")
    );
    assert!(failure.denied && !failure.unauthorized);

    let services = api_error(403).into_failure_for(Kind::Services, "staging");
    assert_eq!(
        services.message,
        "Sem permissão para listar services em staging"
    );
}

#[test]
fn only_a_403_becomes_denied_and_nothing_leaks() {
    let unauthorized = api_error(401).into_failure_for(Kind::Pods, "prod");
    assert!(unauthorized.unauthorized && !unauthorized.denied);
    let server = api_error(500).into_failure_for(Kind::Pods, "prod");
    assert_eq!(server.message, "O cluster retornou um erro (HTTP 500).");
    assert!(!server.denied && !server.unauthorized);
    let timeout = CallError::Timeout.into_failure_for(Kind::Pods, "prod");
    assert!(!timeout.denied && timeout.message.starts_with("Tempo limite"));
    for failure in [&unauthorized, &server, &timeout] {
        assert!(!failure.message.contains("fake-secret"));
    }
}

#[test]
fn paging_stops_without_a_token_and_follows_it_below_the_limit() {
    assert_eq!(next_page(None, 1, 20), NextPage::Done);
    assert_eq!(next_page(Some(String::new()), 1, 20), NextPage::Done);
    assert_eq!(
        next_page(Some("abc".into()), 1, 20),
        NextPage::Fetch("abc".into())
    );
    assert_eq!(
        next_page(Some("abc".into()), 19, 20),
        NextPage::Fetch("abc".into())
    );
}

#[test]
fn paging_at_the_limit_with_more_available_is_partial() {
    assert_eq!(next_page(Some("abc".into()), 20, 20), NextPage::Partial);
    assert_eq!(next_page(Some("abc".into()), 1, 1), NextPage::Partial);
    // The last page that fits exactly is not partial.
    assert_eq!(next_page(None, 20, 20), NextPage::Done);
}

fn row(name: &str) -> resources::ResourceRow {
    resources::ResourceRow {
        reference: None,
        uid: None,
        name: Some(name.to_string()),
        namespace: None,
        status: None,
        detail: None,
        ready: None,
        restarts: None,
        age_seconds: None,
        labels: Default::default(),
        managed_by: Default::default(),
    }
}

#[test]
fn a_context_with_slow_pages_runs_out_of_total_time_and_the_others_keep_their_results() {
    let results = tauri::async_runtime::block_on(search_contexts(
        vec![
            "slow".to_string(),
            "fast".to_string(),
            "also-fast".to_string(),
        ],
        Duration::from_millis(100),
        |context| async move {
            if context == "slow" {
                // Every "page" is quick on its own, so no per-request timeout
                // would fire, but together they exceed the total deadline.
                for _ in 0..50 {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            }
            Ok(ListOutcome {
                rows: vec![row(&context)],
                partial: false,
                continuation: None,
            })
        },
    ));
    let names: Vec<_> = results.iter().map(|r| r.context.as_str()).collect();
    assert_eq!(names, ["slow", "fast", "also-fast"]);
    assert!(!results[0].ok && !results[0].denied && results[0].rows.is_empty());
    assert_eq!(
        results[0].error.as_deref(),
        Some("Tempo esgotado ao consultar slow")
    );
    for other in &results[1..] {
        assert!(other.ok && other.error.is_none());
        assert_eq!(other.rows.len(), 1);
    }
}

#[test]
fn work_that_finishes_in_time_keeps_its_own_result_under_the_deadline() {
    let ok = tauri::async_runtime::block_on(within_context_deadline(
        Duration::from_secs(5),
        "prod",
        async { Ok::<_, Failure>(7) },
    ));
    assert_eq!(ok, Ok(7));
    let denied = tauri::async_runtime::block_on(within_context_deadline(
        Duration::from_secs(5),
        "prod",
        async { Err::<u8, _>(Failure::denied("Sem permissão para listar pods em prod")) },
    ));
    assert!(denied.unwrap_err().denied);
}

#[test]
fn the_context_deadline_is_thirty_seconds_and_sits_above_the_request_timeout() {
    assert_eq!(CONTEXT_DEADLINE, Duration::from_secs(30));
    assert!(CONTEXT_DEADLINE > KUBE_TIMEOUT);
}

#[test]
fn app_config_reports_the_deadline_it_enforces() {
    let json = serde_json::to_value(app_config()).unwrap();
    assert_eq!(json["contextDeadlineSeconds"], CONTEXT_DEADLINE.as_secs());
    assert_eq!(json["timeoutSeconds"], KUBE_TIMEOUT.as_secs());
}

#[test]
fn app_config_reports_the_paging_limits() {
    let json = serde_json::to_value(app_config()).unwrap();
    assert_eq!(json["pageSize"], PAGE_SIZE);
    assert_eq!(json["maxPages"], MAX_PAGES);
}

#[test]
fn the_second_call_reuses_the_same_client() {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let builds = Arc::new(AtomicU64::new(0));
        let build = counted_builder(builds.clone());
        let (first, _) = cache.get_or_build("prod", &build).await.unwrap();
        let (second, _) = cache.get_or_build("prod", &build).await.unwrap();
        assert_eq!(builds.load(Ordering::SeqCst), 1);
        assert_eq!(first, second);

        // Another context has its own client.
        cache.get_or_build("staging", &build).await.unwrap();
        assert_eq!(builds.load(Ordering::SeqCst), 2);
    });
}

#[test]
fn concurrent_first_queries_for_one_context_build_a_single_client() {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let builds = Arc::new(AtomicU64::new(0));
        let tasks: Vec<_> = (0..8)
            .map(|_| {
                let (cache, build) = (cache.clone(), counted_builder(builds.clone()));
                tauri::async_runtime::spawn(async move {
                    cache
                        .get_or_build("prod", build)
                        .await
                        .map(|(generation, _)| generation)
                })
            })
            .collect();
        let mut generations = Vec::new();
        for task in tasks {
            generations.push(task.await.unwrap().unwrap());
        }
        assert_eq!(builds.load(Ordering::SeqCst), 1);
        assert!(generations.iter().all(|g| *g == generations[0]));
    });
}

#[test]
fn a_failed_build_is_not_cached() {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let err = cache
            .get_or_build("prod", || {
                std::future::ready(Err::<Client, _>("sem acesso".to_string()))
            })
            .await
            .err();
        assert_eq!(err.as_deref(), Some("sem acesso"));
        let builds = Arc::new(AtomicU64::new(0));
        cache
            .get_or_build("prod", counted_builder(builds.clone()))
            .await
            .unwrap();
        assert_eq!(builds.load(Ordering::SeqCst), 1);
    });
}

#[test]
fn renewing_one_source_keeps_other_sources_cached() {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let config = Kubeconfig::from_yaml("apiVersion: v1\nkind: Config\ncontexts:\n- name: demo\n  context:\n    cluster: fake\n").unwrap();
        cache
            .connections
            .register(Some("fixture-a".into()), config.clone())
            .unwrap();
        let rows = cache
            .connections
            .register(Some("fixture-b".into()), config)
            .unwrap();
        let ids: Vec<_> = rows.iter().map(|row| row.id.clone()).collect();
        cache.connections.trust(&ids).unwrap();
        let builds = Arc::new(AtomicU64::new(0));
        let keys: Vec<_> = ids
            .iter()
            .map(|id| cache.connections.snapshot(id).unwrap().cache_key)
            .collect();
        for key in &keys {
            cache
                .get_or_build(key, counted_builder(builds.clone()))
                .await
                .unwrap();
        }
        assert_eq!(builds.load(Ordering::SeqCst), 2);
        cache.renew(&[ids[0].clone()]).unwrap();
        cache
            .get_or_build(&keys[1], counted_builder(builds.clone()))
            .await
            .unwrap();
        assert_eq!(builds.load(Ordering::SeqCst), 2);
        let renewed_key = cache.connections.snapshot(&ids[0]).unwrap().cache_key;
        cache
            .get_or_build(&renewed_key, counted_builder(builds.clone()))
            .await
            .unwrap();
        assert_eq!(builds.load(Ordering::SeqCst), 3);
    });
}

#[test]
fn invalidating_an_old_generation_keeps_a_newer_client() {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let builds = Arc::new(AtomicU64::new(0));
        let build = counted_builder(builds.clone());
        let (old, _) = cache.get_or_build("prod", &build).await.unwrap();
        cache.invalidate("prod", old).await;
        let (new, _) = cache.get_or_build("prod", &build).await.unwrap();
        assert_ne!(old, new);
        assert_eq!(builds.load(Ordering::SeqCst), 2);

        // A late failure from the old client must not discard the new one.
        cache.invalidate("prod", old).await;
        cache.get_or_build("prod", &build).await.unwrap();
        assert_eq!(builds.load(Ordering::SeqCst), 2);
    });
}

#[test]
fn a_401_replaces_the_client_once_and_then_succeeds() {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let builds = Arc::new(AtomicU64::new(0));
        let attempts = Arc::new(AtomicU64::new(0));
        let outcome = with_client(&cache, "prod", counted_builder(builds.clone()), |_client| {
            let first = attempts.fetch_add(1, Ordering::SeqCst) == 0;
            std::future::ready(if first {
                Err(Failure::unauthorized("401"))
            } else {
                Ok("dados")
            })
        })
        .await;
        assert_eq!(outcome, Ok("dados"));
        assert_eq!(builds.load(Ordering::SeqCst), 2);
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
    });
}

#[test]
fn a_second_401_is_reported_without_looping() {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let builds = Arc::new(AtomicU64::new(0));
        let attempts = Arc::new(AtomicU64::new(0));
        let outcome = with_client(&cache, "prod", counted_builder(builds.clone()), |_client| {
            attempts.fetch_add(1, Ordering::SeqCst);
            std::future::ready(Err::<(), _>(Failure::unauthorized(
                "Autenticação recusada pelo cluster (HTTP 401).",
            )))
        })
        .await;
        assert_eq!(
            outcome.unwrap_err().message,
            "Autenticação recusada pelo cluster (HTTP 401)."
        );
        assert_eq!(builds.load(Ordering::SeqCst), 2);
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
    });
}

#[test]
fn other_failures_neither_replace_the_client_nor_retry() {
    tauri::async_runtime::block_on(async {
        let cache = ClientCache::default();
        let builds = Arc::new(AtomicU64::new(0));
        let attempts = Arc::new(AtomicU64::new(0));
        let outcome = with_client(&cache, "prod", counted_builder(builds.clone()), |_client| {
            attempts.fetch_add(1, Ordering::SeqCst);
            std::future::ready(Err::<(), _>(Failure::message("Falha de conexão")))
        })
        .await;
        assert_eq!(outcome.unwrap_err().message, "Falha de conexão");
        assert_eq!(builds.load(Ordering::SeqCst), 1);
        assert_eq!(attempts.load(Ordering::SeqCst), 1);

        // Later queries keep using the same client.
        with_client(&cache, "prod", counted_builder(builds.clone()), |_client| {
            std::future::ready(Ok::<_, Failure>(()))
        })
        .await
        .unwrap();
        assert_eq!(builds.load(Ordering::SeqCst), 1);
    });
}

#[test]
fn api_errors_map_to_fixed_messages_without_echoing_content() {
    let leaky = "token=fake-secret https://fake.invalid:6443";
    let status = |code| {
        kube::Error::Api(Box::new(
            kube::core::Status::failure(leaky, "Reason").with_code(code),
        ))
    };
    assert_eq!(
        describe_client_error(&status(401)),
        "Autenticação recusada pelo cluster (HTTP 401). Confira suas credenciais ou o login do provedor e use Renovar autenticação."
    );
    assert_eq!(
        describe_client_error(&status(403)),
        "Acesso negado pelo cluster (HTTP 403)."
    );
    let other = describe_client_error(&status(500));
    assert_eq!(other, "O cluster retornou um erro (HTTP 500).");
    assert!(!other.contains("fake"));
}

/// The two moments a terminal must not survive are wired in the real app: a destroyed window ends
/// its terminals and the app exiting ends all of them. The behaviour of both calls is proven with
/// real processes (`pty` and `terminal` tests); this keeps them from being unplugged.
#[test]
fn a_destroyed_window_and_the_app_exit_both_end_the_terminals() {
    let source = include_str!("../lib.rs");
    let on_window = source
        .split("WindowEvent::Destroyed")
        .nth(1)
        .and_then(|rest| rest.split(".invoke_handler").next())
        .unwrap();
    assert!(on_window.contains("pty::PtyHub>().close_window(window.label())"));
    assert!(on_window.contains("port_forward::PortForwardHub>()"));
    assert!(on_window.contains(".close_window(window.label())"));
    let on_exit = source
        .split("RunEvent::Exit")
        .nth(1)
        .and_then(|rest| rest.split("#[cfg(test)]").next())
        .unwrap();
    assert!(on_exit.contains("pty::PtyHub>().close_all()"));
    assert!(on_exit.contains("port_forward::PortForwardHub>().close_all()"));
}

/// A replaced connection ends the port-forwards that depend on it, in all three places that
/// replace one (reload, import and renewing the authentication).
#[test]
fn every_way_to_replace_a_connection_ends_its_port_forwards() {
    let source = include_str!("../lib.rs");
    assert_eq!(
        source
            .matches("end_changed_terminals(&cache, &terminals, &forwards);")
            .count(),
        3
    );
    assert!(source.contains("forwards.revalidate(current);"));
}
