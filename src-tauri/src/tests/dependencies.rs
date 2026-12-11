//! Finding the programs outside the app on made-up machines, so every layout is covered: the files
//! are empty, which proves that nothing was started to learn they are there.
use super::*;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};

fn scratch(name: &str) -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "dimkube dep ação {name} {}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn touch(path: &Path) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, b"").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
}

fn windows(path: Vec<PathBuf>) -> Lookup {
    Lookup {
        windows: true,
        path,
        ..Lookup::default()
    }
}

fn unix(path: Vec<PathBuf>) -> Lookup {
    Lookup {
        windows: false,
        path,
        ..Lookup::default()
    }
}

fn by_id<'a>(found: &'a [Dependency], id: &str) -> &'a Dependency {
    found.iter().find(|item| item.id == id).unwrap()
}

#[test]
fn the_wanted_programs_are_a_fixed_list_in_a_fixed_order() {
    let found = detect(&unix(vec![]));
    let ids: Vec<&str> = found.iter().map(|item| item.id).collect();
    assert_eq!(
        ids,
        [
            "kubectl",
            "helm",
            "aws",
            "gcloud",
            "az",
            "aws-iam-authenticator",
            "gke-gcloud-auth-plugin",
            "kubelogin"
        ]
    );
    // Nothing on the PATH: every one is missing, with no path.
    assert!(
        found
            .iter()
            .all(|item| item.status == Presence::Missing && item.path.is_none())
    );
    assert!(found.iter().all(|item| !item.label.is_empty()));
    // The roles: what the screen explains.
    assert_eq!(by_id(&found, "kubectl").role, Role::Kubectl);
    assert_eq!(by_id(&found, "helm").role, Role::Helm);
    for id in ["aws", "gcloud", "az"] {
        assert_eq!(by_id(&found, id).role, Role::CloudCli, "{id}");
    }
    for id in [
        "aws-iam-authenticator",
        "gke-gcloud-auth-plugin",
        "kubelogin",
    ] {
        assert_eq!(by_id(&found, id).role, Role::CredentialPlugin, "{id}");
    }
}

#[test]
fn programs_on_the_path_are_found_with_their_absolute_path_and_none_is_started() {
    let base = scratch("win");
    let tools = base.join("tools with space");
    let more = base.join("more");
    touch(&tools.join("kubectl.exe"));
    touch(&tools.join("helm.exe"));
    touch(&more.join("aws.exe"));
    touch(&more.join("kubelogin.com"));
    let found = detect(&windows(vec![tools.clone(), more.clone()]));
    for (id, expected) in [
        ("kubectl", Some(tools.join("kubectl.exe"))),
        ("helm", Some(tools.join("helm.exe"))),
        ("aws", Some(more.join("aws.exe"))),
        ("kubelogin", Some(more.join("kubelogin.com"))),
        ("gcloud", None),
        ("az", None),
        ("gke-gcloud-auth-plugin", None),
        ("aws-iam-authenticator", None),
    ] {
        let item = by_id(&found, id);
        assert_eq!(item.path, expected, "{id}");
        assert_eq!(
            item.status,
            if expected.is_some() {
                Presence::Found
            } else {
                Presence::Missing
            },
            "{id}"
        );
        if let Some(path) = &item.path {
            assert!(path.is_absolute() && path.is_file(), "{id}");
        }
    }
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn the_first_folder_of_the_path_wins() {
    let base = scratch("order");
    let first = base.join("first");
    let second = base.join("second");
    touch(&first.join("helm"));
    touch(&second.join("helm"));
    let found = detect(&unix(vec![first.clone(), second]));
    assert_eq!(by_id(&found, "helm").path, Some(first.join("helm")));
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn a_windows_script_is_reported_as_a_script_and_an_executable_beats_it() {
    // Azure CLI and the Google Cloud CLI ship `.cmd` launchers: a terminal runs them, the app does not.
    let base = scratch("script");
    let launchers = base.join("launchers");
    let real = base.join("real");
    touch(&launchers.join("az.cmd"));
    touch(&launchers.join("gcloud.bat"));
    touch(&launchers.join("kubelogin.cmd"));
    touch(&real.join("kubelogin.exe"));
    let found = detect(&windows(vec![launchers.clone(), real.clone()]));
    let az = by_id(&found, "az");
    assert_eq!(az.status, Presence::Script);
    assert_eq!(az.path, Some(launchers.join("az.cmd")));
    let gcloud = by_id(&found, "gcloud");
    assert_eq!(gcloud.status, Presence::Script);
    assert_eq!(gcloud.path, Some(launchers.join("gcloud.bat")));
    // The script in an earlier folder does not hide the program the app can start.
    let kubelogin = by_id(&found, "kubelogin");
    assert_eq!(kubelogin.status, Presence::Found);
    assert_eq!(kubelogin.path, Some(real.join("kubelogin.exe")));
    // Scripts are a Windows idea: on another system `az.cmd` is just a file with a strange name.
    let found = detect(&unix(vec![launchers]));
    assert_eq!(by_id(&found, "az").status, Presence::Missing);
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn a_name_with_a_different_extension_or_a_folder_of_that_name_is_not_the_program() {
    let base = scratch("lookalike");
    let dir = base.join("bin");
    touch(&dir.join("helm.txt"));
    touch(&dir.join("kubectl.exe.bak"));
    touch(&dir.join("helmet.exe"));
    touch(&dir.join("aws-cli.exe"));
    fs::create_dir_all(dir.join("az.exe")).unwrap();
    fs::create_dir_all(dir.join("gcloud")).unwrap();
    for lookup in [windows(vec![dir.clone()]), unix(vec![dir.clone()])] {
        let found = detect(&lookup);
        for item in &found {
            assert_eq!(item.status, Presence::Missing, "{}", item.id);
        }
    }
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn a_relative_folder_of_the_path_never_decides_what_is_found() {
    let base = scratch("relative");
    let absolute = base.join("bin");
    let lookup = unix(vec![
        PathBuf::from("here"),
        PathBuf::from("./here"),
        PathBuf::from("."),
        PathBuf::from(".."),
        PathBuf::new(),
        absolute.clone(),
    ]);
    // The folder the app started in must never decide what runs: only the absolute entry is left.
    assert_eq!(search_dirs(&lookup), [absolute.as_path()]);
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn network_shares_are_dropped_from_the_folders_only_on_windows() {
    let share = PathBuf::from(r"\\server\share\bin");
    let slashes = PathBuf::from("//server/share/bin");
    let local = std::env::temp_dir();
    let lookup = windows(vec![share.clone(), slashes.clone(), local.clone()]);
    assert_eq!(search_dirs(&lookup), [local.as_path()]);
    // Elsewhere those strings are not absolute paths of a share, and are judged like any other.
    let elsewhere = unix(vec![share, slashes, local.clone()]);
    assert!(search_dirs(&elsewhere).contains(&local.as_path()));
}

#[test]
fn a_network_share_in_the_path_is_not_looked_into_on_windows() {
    let found = detect(&windows(vec![
        PathBuf::from(r"\\attacker\share\bin"),
        PathBuf::from("//attacker/share/bin"),
    ]));
    assert!(found.iter().all(|item| item.status == Presence::Missing));
}

#[cfg(unix)]
#[test]
fn a_file_without_the_execute_permission_is_not_a_program() {
    use std::os::unix::fs::PermissionsExt;
    let base = scratch("mode");
    let dir = base.join("bin");
    touch(&dir.join("helm"));
    fs::set_permissions(dir.join("helm"), fs::Permissions::from_mode(0o644)).unwrap();
    touch(&dir.join("aws"));
    let found = detect(&unix(vec![dir.clone()]));
    assert_eq!(by_id(&found, "helm").status, Presence::Missing);
    assert_eq!(by_id(&found, "aws").status, Presence::Found);
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn the_answer_for_the_screen_has_fixed_codes_and_no_text_of_the_machine_but_the_path() {
    let base = scratch("json");
    let dir = base.join("bin");
    touch(&dir.join("kubectl.exe"));
    touch(&dir.join("az.cmd"));
    let found = detect(&windows(vec![dir.clone()]));
    let value = serde_json::to_value(&found).unwrap();
    let list = value.as_array().unwrap();
    assert_eq!(list.len(), 8);
    for item in list {
        let keys: Vec<&str> = item
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        let mut sorted = keys.clone();
        sorted.sort_unstable();
        assert_eq!(sorted, ["id", "label", "path", "role", "status"]);
    }
    assert_eq!(list[0]["role"], "kubectl");
    assert_eq!(list[0]["status"], "found");
    assert_eq!(list[1]["status"], "missing");
    assert!(list[1]["path"].is_null());
    assert_eq!(list[2]["role"], "cloud-cli");
    assert_eq!(list[4]["status"], "script");
    assert_eq!(list[5]["role"], "credential-plugin");
    let _ = fs::remove_dir_all(&base);
}

#[test]
fn this_machines_answer_lists_all_eight_in_order_without_starting_anything() {
    let found = terminal_dependencies();
    assert_eq!(found.len(), 8);
    assert_eq!(found[0].id, "kubectl");
    for item in &found {
        match item.status {
            Presence::Missing => assert!(item.path.is_none(), "{}", item.id),
            _ => assert!(
                item.path
                    .as_ref()
                    .is_some_and(|path| path.is_absolute() && path.is_file()),
                "{}",
                item.id
            ),
        }
    }
}

#[test]
fn the_screen_and_the_backend_want_the_same_programs_in_the_same_order() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/contracts/dependencies.json"
    ))
    .unwrap();
    let wanted = fixture["wanted"].as_array().unwrap();
    let found = serde_json::to_value(detect(&unix(vec![]))).unwrap();
    let found = found.as_array().unwrap();
    assert_eq!(wanted.len(), found.len());
    for (expected, actual) in wanted.iter().zip(found) {
        for key in ["id", "label", "role"] {
            assert_eq!(expected[key], actual[key], "{key} of {}", expected["id"]);
        }
    }
}
