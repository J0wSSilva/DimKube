//! The programs outside the app that DimKube works with: `kubectl` (console, container terminal),
//! Helm and the cloud CLIs (local terminal), and the credential plugins kubeconfigs of managed
//! clusters name. They are looked for in the `PATH` of the app by looking at the file system; none is
//! started (not even for `--version`), none is installed, and the names are fixed here: nothing the
//! screen sends decides what is searched. A relative `PATH` entry is skipped (the folder the app
//! started in must never decide what runs) and, on Windows, so is a network share (looking into it
//! would make the machine authenticate to the server it names).
use super::*;
use std::path::{Path, PathBuf};
use terminal::Lookup;

/// What a program is for, which is what the screen explains when it is missing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Role {
    /// Needed by the kubectl console, the container terminal and the commands run for the app.
    Kubectl,
    /// Package manager of the local terminal.
    Helm,
    /// Cloud command line used from the local terminal.
    CloudCli,
    /// Program a kubeconfig of a managed cluster names as its credential plugin.
    CredentialPlugin,
}

/// What the search found.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Presence {
    /// A program the app can start.
    Found,
    /// Windows only: just a `.cmd` or `.bat` of that name. A terminal runs it, the app does not.
    Script,
    Missing,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Dependency {
    /// The program name the screen matches against the plugin of a connection.
    pub(crate) id: &'static str,
    pub(crate) label: &'static str,
    pub(crate) role: Role,
    pub(crate) status: Presence,
    /// Absolute path of what was found (the script, for `script`); `None` when missing.
    pub(crate) path: Option<PathBuf>,
}

/// In the order the screen shows them.
const WANTED: &[(&str, &str, Role)] = &[
    ("kubectl", "kubectl", Role::Kubectl),
    ("helm", "Helm", Role::Helm),
    ("aws", "AWS CLI", Role::CloudCli),
    ("gcloud", "Google Cloud CLI", Role::CloudCli),
    ("az", "Azure CLI", Role::CloudCli),
    (
        "aws-iam-authenticator",
        "AWS IAM Authenticator",
        Role::CredentialPlugin,
    ),
    (
        "gke-gcloud-auth-plugin",
        "GKE auth plugin",
        Role::CredentialPlugin,
    ),
    ("kubelogin", "kubelogin (Azure AD)", Role::CredentialPlugin),
];

fn is_program(path: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    true
}

fn is_script(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|metadata| metadata.is_file())
}

fn with_suffix(dir: &Path, name: &str, suffix: &str) -> PathBuf {
    dir.join(format!("{name}{suffix}"))
}

/// The folders of the `PATH` that may be looked into: absolute ones, and on Windows not a network
/// share.
pub(crate) fn search_dirs(lookup: &Lookup) -> Vec<&Path> {
    lookup
        .path
        .iter()
        .filter(|dir| dir.is_absolute())
        .filter(|dir| {
            let text = dir.to_string_lossy();
            !(lookup.windows && (text.starts_with("\\\\") || text.starts_with("//")))
        })
        .map(PathBuf::as_path)
        .collect()
}

/// Where `name` is: the first folder of the `PATH` with a program the app can start, which wins
/// over a script of an earlier folder (the app cannot start the script); only if no folder has the
/// program is the first script reported.
pub(crate) fn locate(lookup: &Lookup, name: &str) -> (Presence, Option<PathBuf>) {
    let runnable: &[&str] = if lookup.windows {
        &[".exe", ".com"]
    } else {
        &[""]
    };
    let scripts: &[&str] = if lookup.windows {
        &[".cmd", ".bat"]
    } else {
        &[]
    };
    let mut script = None;
    for dir in search_dirs(lookup) {
        if let Some(found) = runnable
            .iter()
            .map(|suffix| with_suffix(dir, name, suffix))
            .find(|candidate| is_program(candidate))
        {
            return (Presence::Found, Some(found));
        }
        if script.is_none() {
            script = scripts
                .iter()
                .map(|suffix| with_suffix(dir, name, suffix))
                .find(|candidate| is_script(candidate));
        }
    }
    match script {
        Some(path) => (Presence::Script, Some(path)),
        None => (Presence::Missing, None),
    }
}

/// Every wanted program, found or not.
pub(crate) fn detect(lookup: &Lookup) -> Vec<Dependency> {
    WANTED
        .iter()
        .map(|(id, label, role)| {
            let (status, path) = locate(lookup, id);
            Dependency {
                id,
                label,
                role: *role,
                status,
                path,
            }
        })
        .collect()
}

/// Looks at the file system only; nothing is started and nothing is installed.
#[tauri::command]
pub(crate) fn terminal_dependencies() -> Vec<Dependency> {
    detect(&Lookup::system())
}

#[cfg(test)]
#[path = "tests/dependencies.rs"]
mod tests;
