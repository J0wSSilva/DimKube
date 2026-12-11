use super::*;

#[test]
fn renewal_is_atomic_scoped_to_source_and_preserves_trust_and_ids() {
    let config = Kubeconfig::from_yaml("apiVersion: v1\nkind: Config\ncontexts:\n- name: one\n  context:\n    cluster: demo\n- name: two\n  context:\n    cluster: demo\n").unwrap();
    let connections = Connections::default();
    let first = connections
        .register(Some(PathBuf::from("fixture-a")), config.clone())
        .unwrap();
    let rows = connections
        .register(Some(PathBuf::from("fixture-b")), config)
        .unwrap();
    let ids: Vec<_> = rows.iter().map(|row| row.id.clone()).collect();
    connections.trust(&ids).unwrap();
    let keys: Vec<_> = ids
        .iter()
        .map(|id| connections.snapshot(id).unwrap().cache_key)
        .collect();
    assert!(
        connections
            .renew(&[ids[0].clone(), "missing".into()])
            .is_err()
    );
    for (id, key) in ids.iter().zip(&keys) {
        assert!(connections.ensure_current(id, key).is_ok());
    }
    let renewed = connections.renew(&[ids[0].clone()]).unwrap();
    assert!(renewed.iter().all(|row| row.trusted));
    assert_eq!(renewed[0].id, first[0].id);
    for index in 0..ids.len() {
        assert_eq!(
            connections
                .ensure_current(&ids[index], &keys[index])
                .is_err(),
            index < 2
        );
    }
}

#[test]
fn reload_reads_changed_file_preserves_existing_ids_and_recovers_after_removal() {
    let dir = std::env::temp_dir().join(format!("dimkube-reload-test-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("config");
    let yaml = "apiVersion: v1\nkind: Config\ncontexts:\n- name: prod\n  context:\n    cluster: old\n- name: removed\n  context:\n    cluster: old\n";
    std::fs::write(&path, yaml).unwrap();
    let connections = Connections::default();
    let (origin, parsed) = read_selected(&path).unwrap();
    let before = connections.register(Some(origin), parsed).unwrap();
    let id = &before[0].id;
    connections.trust(std::slice::from_ref(id)).unwrap();
    let old_key = connections.snapshot(id).unwrap().cache_key;
    let changed = yaml.replace("old", "new").replace("removed", "added");
    std::fs::write(&path, &changed).unwrap();
    let result = connections.reload();
    assert!(result.errors.is_empty());
    assert_eq!(result.connections[0].id, *id);
    assert_ne!(result.connections[1].id, before[1].id);
    assert_eq!(result.connections[1].name, "added");
    assert!(!result.connections[0].trusted);
    assert!(connections.snapshot(id).is_err());
    connections.trust(std::slice::from_ref(id)).unwrap();
    let fresh = connections.snapshot(id).unwrap();
    assert_ne!(fresh.cache_key, old_key);
    assert_eq!(
        fresh.config.contexts[0].context.as_ref().unwrap().cluster,
        "new"
    );
    assert!(connections.ensure_current(id, &old_key).is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), changed);

    std::fs::remove_file(&path).unwrap();
    let failed = connections.reload();
    assert_eq!(failed.errors.len(), 1);
    assert!(failed.connections[0].error.is_some());
    assert!(!failed.connections[0].trusted);
    assert!(connections.trust(std::slice::from_ref(id)).is_err());
    assert!(connections.snapshot(id).is_err());
    std::fs::write(&path, &changed).unwrap();
    let recovered = connections.reload();
    assert!(recovered.errors.is_empty());
    assert_eq!(recovered.connections[0].id, *id);
    assert!(recovered.connections[0].error.is_none());
    assert!(!recovered.connections[0].trusted);
    connections.trust(std::slice::from_ref(id)).unwrap();
    assert_ne!(connections.snapshot(id).unwrap().cache_key, fresh.cache_key);
    std::fs::remove_file(&path).unwrap();
    std::fs::remove_dir(&dir).unwrap();
}

#[test]
fn reload_isolates_invalid_sources_and_cannot_trust_old_duplicate_snapshot() {
    let connections = Connections::default();
    connections.register(Some("a".into()), config()).unwrap();
    let before = connections.register(Some("b".into()), config()).unwrap();
    connections
        .trust(&before.iter().map(|row| row.id.clone()).collect::<Vec<_>>())
        .unwrap();
    let result = connections.reload_with(|origin| {
        let mut next = config();
        if origin == Some(std::path::Path::new("a")) {
            next.contexts.push(next.contexts[0].clone());
        }
        Ok(next)
    });
    assert_eq!(
        result.errors,
        ["O arquivo contém nomes de contexto duplicados."]
    );
    assert!(result.connections[0].error.is_some());
    assert!(result.connections[1].error.is_none());
    assert!(result.connections.iter().all(|row| !row.trusted));
    assert!(
        connections
            .trust(&[before[0].id.clone(), before[1].id.clone()])
            .is_err()
    );
    connections.trust(&[before[1].id.clone()]).unwrap();
    assert!(connections.snapshot(&before[0].id).is_err());
    assert!(connections.snapshot(&before[1].id).is_ok());
}

#[test]
fn reload_retries_default_discovery_when_registry_is_empty() {
    let connections = Connections::default();
    let result = connections.reload_with(|origin| {
        assert!(origin.is_none());
        Ok(config())
    });
    assert_eq!(result.connections.len(), 1);
    assert!(!result.connections[0].trusted);
    assert!(result.errors.is_empty());
}

fn config() -> Kubeconfig {
    Kubeconfig::from_yaml("apiVersion: v1\nkind: Config\ncontexts:\n- name: prod\n  context:\n    cluster: fake\n    user: fake\n").unwrap()
}

#[test]
fn homonymous_contexts_keep_independent_sources_and_trust() {
    let connections = Connections::default();
    connections
        .register(Some(PathBuf::from("a")), config())
        .unwrap();
    let rows = connections
        .register(Some(PathBuf::from("b")), config())
        .unwrap();
    assert_ne!(rows[0].id, rows[1].id);
    assert!(connections.snapshot(&rows[0].id).is_err());
    connections.trust(&[rows[0].id.clone()]).unwrap();
    assert_eq!(connections.snapshot(&rows[0].id).unwrap().context, "prod");
    assert!(connections.snapshot(&rows[1].id).is_err());
}

#[test]
fn reload_keeps_identity_but_revokes_trust() {
    let connections = Connections::default();
    let before = connections.register(None, config()).unwrap();
    connections.trust(&[before[0].id.clone()]).unwrap();
    let after = connections.register(None, config()).unwrap();
    assert_eq!(before[0].id, after[0].id);
    assert!(!after[0].trusted);
    assert!(connections.snapshot(&after[0].id).is_err());
}

#[test]
fn unknown_id_cannot_trust_a_source_and_snapshots_do_not_expose_config() {
    let connections = Connections::default();
    let config = Kubeconfig::from_yaml("apiVersion: v1\nkind: Config\nusers:\n- name: synthetic\n  user:\n    token: synthetic-sensitive-sentinel\ncontexts:\n- name: prod\n  context:\n    cluster: fake\n    user: synthetic\n").unwrap();
    connections.register(None, config).unwrap();
    assert!(connections.trust(&["unknown".into()]).is_err());
    assert!(connections.list().iter().all(|row| !row.trusted));
    let encoded = serde_json::to_string(&connections.list()).unwrap();
    assert!(!encoded.contains("auth_infos") && !encoded.contains("token"));
    assert!(!encoded.contains("synthetic-sensitive-sentinel"));
}

#[test]
fn replacement_never_reuses_a_cached_clients_revision() {
    let connections = Connections::default();
    let before = connections.register(None, config()).unwrap();
    connections.trust(&[before[0].id.clone()]).unwrap();
    let old = connections.snapshot(&before[0].id).unwrap();
    let after = connections.register(None, config()).unwrap();
    assert!(connections.snapshot(&after[0].id).is_err());
    connections.trust(&[after[0].id.clone()]).unwrap();
    let new = connections.snapshot(&after[0].id).unwrap();
    assert_ne!(old.cache_key, new.cache_key);
    assert_eq!(before[0].id, after[0].id);
}

#[test]
fn duplicate_contexts_and_mixed_invalid_trust_do_not_mutate_the_registry() {
    let connections = Connections::default();
    let rows = connections.register(None, config()).unwrap();
    let mut invalid = config();
    invalid.contexts.push(invalid.contexts[0].clone());
    assert!(connections.register(None, invalid).is_err());
    assert!(
        connections
            .trust(&[rows[0].id.clone(), "unknown".into()])
            .is_err()
    );
    assert_eq!(connections.list().len(), 1);
    assert!(!connections.list()[0].trusted);
}

#[test]
fn importing_preserves_file_bytes_and_resolves_certificate_paths() {
    let dir = std::env::temp_dir().join(format!("dimkube-import-test-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("fixture-config");
    let yaml = "apiVersion: v1\nkind: Config\nclusters:\n- name: fake\n  cluster:\n    server: https://fake.invalid\n    certificate-authority: ca.crt\ncontexts: []\n";
    std::fs::write(&path, yaml).unwrap();
    let result = read_selected(&path);
    let unchanged = std::fs::read_to_string(&path).unwrap();
    std::fs::remove_file(&path).unwrap();
    std::fs::remove_dir(&dir).unwrap();
    let (origin, parsed) = result.unwrap();
    assert_eq!(unchanged, yaml);
    assert!(origin.is_absolute());
    let certificate = parsed.clusters[0]
        .cluster
        .as_ref()
        .unwrap()
        .certificate_authority
        .as_ref()
        .unwrap();
    assert_eq!(
        PathBuf::from(certificate),
        origin.parent().unwrap().join("ca.crt")
    );
}

#[test]
fn the_diagnostics_see_why_a_connection_is_refused_and_what_is_loaded() {
    let plain = Kubeconfig::from_yaml(
        "apiVersion: v1\nkind: Config\ncontexts:\n- name: one\n  context:\n    cluster: demo\n",
    )
    .unwrap();
    let with_plugin = Kubeconfig::from_yaml("apiVersion: v1\nkind: Config\ncontexts:\n- name: a\n  context:\n    cluster: demo\n    user: u\n- name: b\n  context:\n    cluster: demo\n    user: u\n- name: c\n  context:\n    cluster: demo\nusers:\n- name: u\n  user:\n    exec:\n      command: /private/synthetic-secret/tool\n      apiVersion: client.authentication.k8s.io/v1\n      interactiveMode: Never\n      args: [synthetic-secret]\n").unwrap();
    let connections = Connections::default();
    assert_eq!(connections.overview().contexts, 0);
    let one = connections
        .register(Some(PathBuf::from("fixture-plain")), plain)
        .unwrap();
    let many = connections
        .register(Some(PathBuf::from("fixture-plugin")), with_plugin)
        .unwrap();
    assert_eq!(connections.problem("nobody"), Some(SourceProblem::Unknown));
    assert_eq!(connections.problem(""), Some(SourceProblem::Unknown));
    assert_eq!(
        connections.problem(&one[0].id),
        Some(SourceProblem::Untrusted)
    );
    let overview = connections.overview();
    assert_eq!(
        (overview.contexts, overview.trusted, overview.unavailable),
        (4, 0, 0)
    );
    assert_eq!(
        overview.commands,
        [
            "/private/synthetic-secret/tool",
            "/private/synthetic-secret/tool"
        ],
        "one per context that uses the plugin, in the backend only"
    );
    connections.trust(std::slice::from_ref(&one[0].id)).unwrap();
    assert_eq!(connections.problem(&one[0].id), None);
    let overview = connections.overview();
    assert_eq!((overview.trusted, overview.unavailable), (1, 0));
    // A reload that cannot read the files marks everything unavailable and untrusted.
    connections.reload();
    assert_eq!(
        connections.problem(&one[0].id),
        Some(SourceProblem::Unavailable)
    );
    assert_eq!(
        connections.problem(&many[0].id),
        Some(SourceProblem::Unavailable)
    );
    let overview = connections.overview();
    assert_eq!((overview.trusted, overview.unavailable), (0, 4));
    // The public list never carries the command.
    let public = serde_json::to_string(&connections.list()).unwrap();
    assert!(
        !public.contains("synthetic-secret") && !public.contains("private"),
        "{public}"
    );
}
