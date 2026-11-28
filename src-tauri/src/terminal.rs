//! Local shells in a terminal. The shells are found on this machine (never taken from the screen:
//! the screen only names one by its id), started interactively, and run in the PTY of `pty.rs` that
//! belongs to the window. A local shell is the user's own shell: it can do anything the user can,
//! including changing a cluster with `kubectl`, and nothing here is recorded.
use super::*;
use pty::{PtyHub, PtyPolicy, PtyPoll, PtyRequest};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ShellInfo {
    /// Stable name the screen sends back: `pwsh`, `powershell`, `cmd`, `bash`, `zsh`, `sh`, `fish`
    /// or `wsl`.
    pub(crate) id: &'static str,
    pub(crate) label: &'static str,
    pub(crate) path: PathBuf,
    /// The one opened by default (the user's `$SHELL`, or the first found).
    pub(crate) default: bool,
    #[serde(skip)]
    args: &'static [&'static str],
}

/// Where to look: the process environment, or a made-up one in tests.
#[derive(Debug, Clone, Default)]
pub(crate) struct Lookup {
    pub(crate) windows: bool,
    pub(crate) path: Vec<PathBuf>,
    /// Unix only: the system directories shells are looked for in before `PATH` (empty: only `PATH`).
    pub(crate) system_dirs: Vec<PathBuf>,
    pub(crate) system_root: Option<PathBuf>,
    pub(crate) program_files: Vec<PathBuf>,
    pub(crate) user_shell: Option<PathBuf>,
    pub(crate) home: Option<PathBuf>,
}

impl Lookup {
    pub(crate) fn system() -> Self {
        let path = std::env::var_os("PATH")
            .map(|value| std::env::split_paths(&value).collect())
            .unwrap_or_default();
        let var = |name: &str| std::env::var_os(name).map(PathBuf::from);
        Self {
            windows: cfg!(windows),
            path,
            system_dirs: ["/bin", "/usr/bin", "/usr/local/bin"]
                .map(PathBuf::from)
                .to_vec(),
            system_root: var("SystemRoot"),
            program_files: ["ProgramFiles", "ProgramW6432"]
                .iter()
                .filter_map(|name| var(name))
                .collect(),
            user_shell: var("SHELL"),
            home: var("USERPROFILE").or_else(|| var("HOME")),
        }
    }

    fn file(path: PathBuf) -> Option<PathBuf> {
        path.is_absolute().then_some(path).filter(|p| p.is_file())
    }

    /// The first directory of `PATH` that has `name`, as an absolute path.
    fn on_path(&self, name: &str) -> Option<PathBuf> {
        self.path
            .iter()
            .filter(|dir| dir.is_absolute())
            .find_map(|dir| Self::file(dir.join(name)))
    }

    /// `PATH` without the Windows directory that holds the WSL launcher disguised as `bash.exe`.
    fn on_path_outside_system(&self, name: &str) -> Option<PathBuf> {
        self.path
            .iter()
            .filter(|dir| dir.is_absolute())
            .filter(|dir| {
                self.system_root
                    .as_ref()
                    .is_none_or(|root| !dir.starts_with(root.join("System32")))
            })
            .find_map(|dir| Self::file(dir.join(name)))
    }
}

fn windows_shells(lookup: &Lookup) -> Vec<ShellInfo> {
    let mut shells = vec![];
    let mut add = |id, label, path: Option<PathBuf>, args| {
        if let Some(path) = path {
            shells.push(ShellInfo {
                id,
                label,
                path,
                default: false,
                args,
            });
        }
    };
    // Joined part by part: a path with mixed separators is not what Windows programs expect.
    let system = |parts: &[&str]| {
        lookup.system_root.as_ref().and_then(|root| {
            Lookup::file(
                parts
                    .iter()
                    .fold(root.clone(), |path, part| path.join(part)),
            )
        })
    };
    add(
        "pwsh",
        "PowerShell 7",
        lookup.on_path("pwsh.exe"),
        &["-NoLogo"],
    );
    add(
        "powershell",
        "Windows PowerShell",
        system(&["System32", "WindowsPowerShell", "v1.0", "powershell.exe"])
            .or_else(|| lookup.on_path("powershell.exe")),
        &["-NoLogo"],
    );
    add(
        "cmd",
        "Prompt de Comando",
        system(&["System32", "cmd.exe"]),
        &[],
    );
    // Git Bash is a real bash; the `bash.exe` in System32 is the WSL launcher and is `wsl` below.
    let git_bash = lookup
        .program_files
        .iter()
        .find_map(|dir| Lookup::file(dir.join("Git").join("bin").join("bash.exe")))
        .or_else(|| lookup.on_path_outside_system("bash.exe"));
    add("bash", "Bash", git_bash, &["-l", "-i"]);
    add("zsh", "Zsh", lookup.on_path("zsh.exe"), &["-l", "-i"]);
    add("wsl", "WSL", system(&["System32", "wsl.exe"]), &[]);
    shells
}

fn unix_shells(lookup: &Lookup) -> Vec<ShellInfo> {
    let mut shells = vec![];
    let mut add = |id, label, names: &[&str], args| {
        let found = names.iter().find_map(|name| {
            lookup
                .system_dirs
                .iter()
                .find_map(|dir| Lookup::file(dir.join(name)))
                .or_else(|| lookup.on_path(name))
        });
        if let Some(path) = found {
            shells.push(ShellInfo {
                id,
                label,
                path,
                default: false,
                args,
            });
        }
    };
    add("bash", "Bash", &["bash"], &["-l", "-i"]);
    add("zsh", "Zsh", &["zsh"], &["-l", "-i"]);
    add("fish", "Fish", &["fish"], &["-l", "-i"]);
    add("pwsh", "PowerShell 7", &["pwsh"], &["-NoLogo", "-Login"]);
    add("sh", "sh", &["sh"], &["-i"]);
    shells
}

/// The shells available, in a fixed order, one default.
pub(crate) fn detect(lookup: &Lookup) -> Vec<ShellInfo> {
    let mut shells = if lookup.windows {
        windows_shells(lookup)
    } else {
        unix_shells(lookup)
    };
    // The user's own shell is the default when it is one we know; else the first found.
    let preferred = lookup
        .user_shell
        .as_ref()
        .and_then(|path| path.file_stem())
        .and_then(|stem| stem.to_str())
        .and_then(|name| shells.iter().position(|shell| shell.id == name));
    if let Some(shell) = shells.get_mut(preferred.unwrap_or(0)) {
        shell.default = true;
    }
    shells
}

/// The request that opens `shell` (an id from `detect`) as an interactive login shell in `cwd`, or
/// in the home directory. The shell is found again here: only its id travels from the screen.
pub(crate) fn local_request(
    lookup: &Lookup,
    shell: &str,
    cwd: Option<&str>,
    rows: u16,
    cols: u16,
) -> Result<PtyRequest, String> {
    let shells = detect(lookup);
    let shell = shells
        .iter()
        .find(|candidate| candidate.id == shell)
        .ok_or("Esse shell não está disponível nesta máquina.")?;
    let cwd: Option<PathBuf> = match cwd.filter(|dir| !dir.is_empty()) {
        Some(dir) => Some(PathBuf::from(dir)),
        None => lookup.home.clone().filter(|home| Path::new(home).is_dir()),
    };
    let mut env = vec![("COLORTERM".to_string(), "truecolor".to_string())];
    if !lookup.windows {
        env.push(("TERM".into(), "xterm-256color".into()));
    }
    Ok(PtyRequest {
        program: shell.path.clone(),
        args: shell.args.iter().map(|arg| arg.to_string()).collect(),
        cwd,
        env,
        env_remove: vec![],
        rows,
        cols,
    })
}

/// Opens `shell` (an id from `detect`) as an interactive login shell in `cwd`, or in the home
/// directory.
// Each argument is a distinct decision of the caller (where to look, which shell, where, how big).
#[allow(clippy::too_many_arguments)]
pub(crate) fn open_local(
    hub: &PtyHub,
    window: &str,
    lookup: &Lookup,
    shell: &str,
    cwd: Option<&str>,
    rows: u16,
    cols: u16,
    policy: PtyPolicy,
) -> Result<String, String> {
    hub.open(
        window,
        &local_request(lookup, shell, cwd, rows, cols)?,
        policy,
    )
}

#[tauri::command]
pub(crate) fn terminal_shells() -> Vec<ShellInfo> {
    detect(&Lookup::system())
}

#[tauri::command]
pub(crate) fn terminal_open_local(
    hub: State<'_, PtyHub>,
    window: tauri::Window,
    shell: String,
    cwd: Option<String>,
    rows: u16,
    cols: u16,
) -> Result<String, String> {
    open_local(
        &hub,
        window.label(),
        &Lookup::system(),
        &shell,
        cwd.as_deref(),
        rows,
        cols,
        PtyPolicy::default(),
    )
}

/// Keystrokes and the terminal's own answers, as text.
#[tauri::command]
pub(crate) fn terminal_write(
    hub: State<'_, PtyHub>,
    window: tauri::Window,
    id: String,
    data: String,
) -> Result<(), String> {
    hub.write(window.label(), &id, &data)
}

#[tauri::command]
pub(crate) fn terminal_resize(
    hub: State<'_, PtyHub>,
    window: tauri::Window,
    id: String,
    rows: u16,
    cols: u16,
) -> Result<(), String> {
    hub.resize(window.label(), &id, rows, cols)
}

/// Output after `after`, waiting up to `wait_ms` (at most 30 s) for some.
#[tauri::command]
pub(crate) async fn terminal_poll(
    hub: State<'_, PtyHub>,
    window: tauri::Window,
    id: String,
    after: u64,
    wait_ms: u64,
) -> Result<PtyPoll, String> {
    hub.poll(window.label(), &id, after, Duration::from_millis(wait_ms))
        .await
}

#[tauri::command]
pub(crate) fn terminal_close(hub: State<'_, PtyHub>, window: tauri::Window, id: String) {
    hub.close(window.label(), &id);
}

#[cfg(test)]
#[path = "tests/terminal.rs"]
mod tests;
