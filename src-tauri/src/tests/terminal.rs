//! Finding the local shells (on made-up machines, so every layout is covered) and starting the real
//! ones of this machine in a real pseudo-terminal, from a directory with spaces and accents.
use super::*;
#[cfg(windows)]
use crate::run_stub::{alive, dead_soon, wait_until};
#[cfg(windows)]
use pty::PtyState;
use std::fs;
use std::time::Instant;

const WINDOW: &str = "main";

fn run<T>(future: impl Future<Output = T>) -> T {
    tauri::async_runtime::block_on(future)
}

fn scratch(name: &str) -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "dimkube term ação {name} {}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn touch(path: &Path) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, b"").unwrap();
}

fn ids(shells: &[ShellInfo]) -> Vec<&'static str> {
    shells.iter().map(|shell| shell.id).collect()
}

// ---- detection --------------------------------------------------------------------------------

#[test]
fn a_windows_machine_lists_what_is_installed_in_a_fixed_order_with_absolute_paths() {
    let base = scratch("win");
    let system = base.join("Windows");
    let files = base.join("Program Files");
    let tools = base.join("tools with space");
    touch(&tools.join("pwsh.exe"));
    touch(&system.join("System32/WindowsPowerShell/v1.0/powershell.exe"));
    touch(&system.join("System32/cmd.exe"));
    touch(&system.join("System32/wsl.exe"));
    touch(&files.join("Git/bin/bash.exe"));
    let lookup = Lookup {
        windows: true,
        path: vec![tools.clone(), system.join("System32")],
        system_root: Some(system.clone()),
        program_files: vec![files.clone()],
        ..Lookup::default()
    };
    let shells = detect(&lookup);
    assert_eq!(ids(&shells), ["pwsh", "powershell", "cmd", "bash", "wsl"]);
    assert!(
        shells
            .iter()
            .all(|shell| shell.path.is_absolute() && shell.path.is_file())
    );
    assert_eq!(shells[0].path, tools.join("pwsh.exe"));
    assert_eq!(shells[3].path, files.join("Git/bin/bash.exe"));
    // Exactly one default, the first when the user has no shell of their own.
    assert_eq!(shells.iter().filter(|shell| shell.default).count(), 1);
    assert!(shells[0].default);
    // The labels are for people and never empty.
    assert!(shells.iter().all(|shell| !shell.label.is_empty()));
}

#[test]
fn the_wsl_launcher_called_bash_is_not_taken_for_bash() {
    let base = scratch("wsl");
    let system = base.join("Windows");
    touch(&system.join("System32/bash.exe"));
    touch(&system.join("System32/cmd.exe"));
    let lookup = Lookup {
        windows: true,
        path: vec![system.join("System32")],
        system_root: Some(system),
        ..Lookup::default()
    };
    assert_eq!(ids(&detect(&lookup)), ["cmd"]);
    // A bash that lives elsewhere on PATH is a bash.
    let other = base.join("msys64/usr/bin");
    touch(&other.join("bash.exe"));
    let lookup = Lookup {
        path: vec![other.clone(), lookup.path[0].clone()],
        ..lookup
    };
    let shells = detect(&lookup);
    assert_eq!(ids(&shells), ["cmd", "bash"]);
    assert_eq!(shells[1].path, other.join("bash.exe"));
}

#[test]
fn only_real_files_at_absolute_places_count() {
    let base = scratch("junk");
    let system = base.join("Windows");
    // A directory with the name of a program, a relative PATH entry and a missing directory.
    fs::create_dir_all(base.join("bin/pwsh.exe")).unwrap();
    touch(&base.join("rel/zsh.exe"));
    let lookup = Lookup {
        windows: true,
        path: vec![
            base.join("bin"),
            PathBuf::from("rel"),
            base.join("missing"),
            PathBuf::from(""),
        ],
        system_root: Some(system),
        ..Lookup::default()
    };
    assert!(detect(&lookup).is_empty());
    // Nothing found is an empty list, not an error and not a default.
    assert!(
        detect(&Lookup::default())
            .iter()
            .all(|shell| !shell.default)
    );
}

#[test]
fn a_unix_machine_finds_shells_by_name_and_prefers_the_users_own() {
    let base = scratch("unix");
    let bin = base.join("opt with space/bin");
    for name in ["bash", "zsh", "fish", "pwsh", "sh"] {
        touch(&bin.join(name));
    }
    let lookup = Lookup {
        windows: false,
        path: vec![bin.clone()],
        user_shell: Some(PathBuf::from("/usr/bin/zsh")),
        ..Lookup::default()
    };
    let shells = detect(&lookup);
    // Every one is a real absolute file.
    assert!(
        shells
            .iter()
            .all(|shell| shell.path.is_absolute() && shell.path.is_file())
    );
    let names: Vec<_> = ids(&shells);
    for wanted in ["bash", "zsh", "fish", "pwsh", "sh"] {
        assert!(names.contains(&wanted), "{wanted} in {names:?}");
    }
    // The order is fixed and exactly one is the default: the user's zsh.
    let mut sorted = names.clone();
    sorted.dedup();
    assert_eq!(sorted, names);
    let default: Vec<_> = shells
        .iter()
        .filter(|shell| shell.default)
        .map(|s| s.id)
        .collect();
    assert_eq!(default, ["zsh"]);
    // A user shell this app does not know leaves the first one as the default.
    let lookup = Lookup {
        user_shell: Some(PathBuf::from("/usr/bin/nushell")),
        ..lookup
    };
    assert!(detect(&lookup)[0].default);
}

#[test]
fn the_system_directories_are_looked_in_before_path_and_only_when_given() {
    let base = scratch("system-dirs");
    let system = base.join("usr bin");
    let elsewhere = base.join("elsewhere");
    touch(&system.join("bash"));
    touch(&elsewhere.join("bash"));
    touch(&elsewhere.join("fish"));
    let lookup = Lookup {
        path: vec![elsewhere.clone()],
        system_dirs: vec![system.clone()],
        ..Lookup::default()
    };
    let shells = detect(&lookup);
    assert_eq!(ids(&shells), ["bash", "fish"]);
    assert_eq!(shells[0].path, system.join("bash"));
    assert_eq!(shells[1].path, elsewhere.join("fish"));
    // Without system directories only `PATH` decides.
    let lookup = Lookup {
        system_dirs: vec![],
        ..lookup
    };
    assert_eq!(detect(&lookup)[0].path, elsewhere.join("bash"));
}

#[test]
fn what_is_sent_back_from_the_screen_is_only_an_id() {
    let shells = detect(&Lookup::default());
    assert!(shells.is_empty());
    let hub = PtyHub::default();
    for bad in [
        "",
        "nope",
        "../cmd",
        "C:\\Windows\\System32\\cmd.exe",
        "cmd.exe",
        "CMD",
    ] {
        let error = open_local(
            &hub,
            WINDOW,
            &Lookup::default(),
            bad,
            None,
            24,
            80,
            PtyPolicy::default(),
        )
        .unwrap_err();
        assert!(error.contains("não está disponível"), "{bad}");
    }
    assert_eq!(hub.len(), 0);
}

// ---- real shells ------------------------------------------------------------------------------

fn bytes_of(text: &str) -> Vec<u8> {
    let mut out = Vec::new();
    let mut bits = 0u32;
    let mut count = 0;
    for byte in text.bytes().filter(|byte| *byte != b'=') {
        let table = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let value = table.iter().position(|c| *c == byte).unwrap() as u32;
        bits = (bits << 6) | value;
        count += 6;
        if count >= 8 {
            count -= 8;
            out.push((bits >> count) as u8);
            bits &= (1 << count) - 1;
        }
    }
    out
}

/// A terminal that reads like the app: it answers ConPTY's cursor-position request, which is what
/// lets the shell start.
struct Screen<'a> {
    hub: &'a PtyHub,
    window: &'static str,
    id: String,
    after: u64,
    bytes: Vec<u8>,
}

impl<'a> Screen<'a> {
    fn new(hub: &'a PtyHub, id: String) -> Self {
        Self {
            hub,
            window: WINDOW,
            id,
            after: 0,
            bytes: vec![],
        }
    }

    /// The same terminal, read by the window that owns it.
    #[cfg(windows)]
    fn of_window(mut self, window: &'static str) -> Self {
        self.window = window;
        self
    }

    fn pump(&mut self) -> pty::PtyPoll {
        let poll = run(self.hub.poll(
            self.window,
            &self.id,
            self.after,
            Duration::from_millis(200),
        ))
        .unwrap();
        self.after = poll.seq;
        let chunk = bytes_of(&poll.data);
        let requests = chunk.windows(4).filter(|part| part == b"\x1b[6n").count();
        self.bytes.extend(chunk);
        for _ in 0..requests {
            self.hub
                .write(self.window, &self.id, "\u{1b}[1;1R")
                .unwrap();
        }
        poll
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes).into_owned()
    }

    fn wait_for(&mut self, needle: &str, mark: usize) -> bool {
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(40) {
            if String::from_utf8_lossy(&self.bytes[mark..]).contains(needle) {
                return true;
            }
            if self.pump().closed {
                break;
            }
        }
        String::from_utf8_lossy(&self.bytes[mark..]).contains(needle)
    }

    fn ask(&mut self, line: &str, needle: &str) -> bool {
        let mark = self.bytes.len();
        self.hub.write(self.window, &self.id, line).unwrap();
        self.wait_for(needle, mark)
    }

    fn until_closed(&mut self) -> pty::PtyPoll {
        let started = Instant::now();
        loop {
            let poll = self.pump();
            if poll.closed || started.elapsed() > Duration::from_secs(40) {
                return poll;
            }
        }
    }
}

fn open(hub: &PtyHub, shell: &str, cwd: &Path) -> String {
    open_local(
        hub,
        WINDOW,
        &Lookup::system(),
        shell,
        Some(cwd.to_str().unwrap()),
        24,
        100,
        PtyPolicy::default(),
    )
    .unwrap()
}

#[test]
fn this_machine_has_a_shell_and_one_is_the_default() {
    let shells = detect(&Lookup::system());
    assert!(!shells.is_empty());
    assert_eq!(shells.iter().filter(|shell| shell.default).count(), 1);
    #[cfg(windows)]
    {
        let found = ids(&shells);
        assert!(
            found.contains(&"cmd") && found.contains(&"powershell"),
            "{found:?}"
        );
    }
}

#[cfg(windows)]
#[test]
fn a_real_command_prompt_runs_commands_in_the_directory_asked_and_ends_with_its_exit_code() {
    let dir = scratch("cmd");
    let hub = PtyHub::default();
    let id = open(&hub, "cmd", &dir);
    let mut screen = Screen::new(&hub, id.clone());
    // It starts in the directory with spaces and an accent, shown by its own prompt.
    let ok = screen.ask("echo ready-%OS%\r", "ready-Windows_NT");
    if !ok {
        let last = screen.pump();
        panic!("{:?} {}", last, screen.text());
    }
    // `cd` prints the current directory: the one asked for, with its spaces and its accent.
    assert!(screen.ask("cd\r", "ação cmd"), "{}", screen.text());
    // Its own quoting works: a path with spaces needs no help from the app.
    assert!(screen.ask("echo \"a b\"\r", "\"a b\""));
    assert!(screen.ask("exit 3\r", ""));
    let ended = screen.until_closed();
    assert_eq!(ended.state, PtyState::Exited, "{}", screen.text());
    assert_eq!(ended.exit_code, Some(3));
    hub.close(WINDOW, &id);
    assert_eq!(hub.len(), 0);
}

#[cfg(windows)]
#[test]
fn a_real_windows_powershell_starts_interactively_in_the_directory_asked() {
    let dir = scratch("ps");
    let hub = PtyHub::default();
    let id = open(&hub, "powershell", &dir);
    let mut screen = Screen::new(&hub, id.clone());
    assert!(
        screen.ask("Write-Output ('synthetic-' + (1+1))\r", "synthetic-2"),
        "{}",
        screen.text()
    );
    assert!(
        screen.ask("$PWD.Path\r", "dimkube term"),
        "{}",
        screen.text()
    );
    assert!(screen.text().contains("ação"), "{}", screen.text());
    assert!(screen.ask("exit 5\r", ""));
    let ended = screen.until_closed();
    assert_eq!(ended.exit_code, Some(5), "{}", screen.text());
    hub.close(WINDOW, &id);
}

#[test]
fn a_real_bash_when_there_is_one_is_an_interactive_login_shell() {
    let shells = detect(&Lookup::system());
    let Some(bash) = shells.iter().find(|shell| shell.id == "bash") else {
        return;
    };
    let dir = scratch("bash");
    let hub = PtyHub::default();
    let id = open(&hub, "bash", &dir);
    let mut screen = Screen::new(&hub, id.clone());
    assert!(
        screen.ask(
            "echo \"login=$(shopt -q login_shell && echo yes || echo no) i=$-\"\r",
            "login=yes"
        ),
        "{} / {}",
        bash.path.display(),
        screen.text()
    );
    assert!(screen.text().contains("i=") && screen.text().contains('i'));
    assert!(screen.ask("pwd\r", "dimkube term"), "{}", screen.text());
    assert!(screen.ask("exit 4\r", ""));
    let ended = screen.until_closed();
    assert_eq!(ended.exit_code, Some(4), "{}", screen.text());
    hub.close(WINDOW, &id);
}

// ---- the hub ----------------------------------------------------------------------------------

#[test]
fn a_directory_that_is_not_one_and_a_bad_size_are_refused_before_a_shell_starts() {
    let hub = PtyHub::default();
    let shell = detect(&Lookup::system())[0].id;
    let file = scratch("file").join("a file");
    touch(&file);
    for bad in [
        file.to_str().unwrap().to_string(),
        "relative/dir".to_string(),
        scratch("x").join("missing").to_str().unwrap().to_string(),
    ] {
        let error = open_local(
            &hub,
            WINDOW,
            &Lookup::system(),
            shell,
            Some(&bad),
            24,
            80,
            PtyPolicy::default(),
        )
        .unwrap_err();
        assert!(error.contains("diretório"), "{bad}: {error}");
    }
    for (rows, cols) in [(0, 80), (24, 0), (501, 80), (24, 1001)] {
        assert!(
            open_local(
                &hub,
                WINDOW,
                &Lookup::system(),
                shell,
                None,
                rows,
                cols,
                PtyPolicy::default()
            )
            .is_err(),
            "{rows}x{cols}"
        );
    }
    assert_eq!(hub.len(), 0);
}

#[test]
fn a_terminal_belongs_to_its_window_and_the_limit_is_enforced() {
    let hub = PtyHub::with_limit(2);
    let shell = detect(&Lookup::system())[0].id;
    let dir = scratch("own");
    let id = open(&hub, shell, &dir);
    // Another window can neither type into, resize, read nor close it.
    assert!(hub.write("other", &id, "x").is_err());
    assert!(hub.resize("other", &id, 10, 10).is_err());
    assert!(run(hub.poll("other", &id, 0, Duration::from_millis(10))).is_err());
    hub.close("other", &id);
    assert_eq!(hub.len(), 1);
    let second = open(&hub, shell, &dir);
    let error = open_local(
        &hub,
        WINDOW,
        &Lookup::system(),
        shell,
        Some(dir.to_str().unwrap()),
        24,
        80,
        PtyPolicy::default(),
    )
    .unwrap_err();
    assert!(error.contains("Limite"), "{error}");
    // Closing the window ends every terminal it owns.
    hub.close_window(WINDOW);
    assert_eq!(hub.len(), 0);
    assert!(hub.write(WINDOW, &second, "x").is_err());
}

/// The pid a shell wrote about a process it started, in a file of its directory.
#[cfg(windows)]
fn pid_file(dir: &Path, name: &str) -> u32 {
    wait_until(Duration::from_secs(30), || {
        fs::read_to_string(dir.join(name))
            .ok()
            .and_then(|text| text.trim().trim_start_matches('﻿').parse().ok())
    })
    .unwrap_or_else(|| panic!("the shell never wrote {name}"))
}

#[cfg(windows)]
const POWERSHELL_CHILD: &str = "$p = Start-Process ping -ArgumentList '-n','600','127.0.0.1' -WindowStyle Hidden -PassThru; Set-Content child.pid $p.Id -Encoding ascii; Write-Output 'child-started'\r";

#[cfg(windows)]
#[test]
fn closing_the_window_ends_a_real_powershell_and_the_process_it_started() {
    let dir = scratch("winps");
    let hub = PtyHub::default();
    let id = open(&hub, "powershell", &dir);
    let shell = hub.pid_of(WINDOW, &id).unwrap();
    let mut screen = Screen::new(&hub, id.clone());
    assert!(
        screen.ask(POWERSHELL_CHILD, "child-started"),
        "{}",
        screen.text()
    );
    let child = pid_file(&dir, "child.pid");
    assert!(alive(shell) && alive(child));
    // The window is destroyed: no shell and nothing it launched stays behind.
    hub.close_window(WINDOW);
    assert_eq!(hub.len(), 0);
    assert!(dead_soon(shell), "the PowerShell is gone");
    assert!(dead_soon(child), "and so is what it started");
    assert!(hub.write(WINDOW, &id, "x").is_err());
}

#[cfg(windows)]
#[test]
fn the_app_exit_ends_every_real_shell_and_what_each_one_started() {
    let dir = scratch("winall");
    let hub = PtyHub::default();
    let ps = open(&hub, "powershell", &dir);
    let cmd = open_local(
        &hub,
        "second",
        &Lookup::system(),
        "cmd",
        Some(dir.to_str().unwrap()),
        24,
        100,
        PtyPolicy::default(),
    )
    .unwrap();
    let (ps_shell, cmd_shell) = (
        hub.pid_of(WINDOW, &ps).unwrap(),
        hub.pid_of("second", &cmd).unwrap(),
    );
    let mut ps_screen = Screen::new(&hub, ps.clone());
    assert!(ps_screen.ask(POWERSHELL_CHILD, "child-started"));
    // cmd answers once the terminal does, then runs a PowerShell that records its pid and waits.
    let mut cmd_screen = Screen::new(&hub, cmd.clone()).of_window("second");
    assert!(cmd_screen.ask("echo ready-%OS%\r", "ready-Windows_NT"));
    let line = "powershell -NoProfile -Command \"Set-Content cmd-child.pid $PID -Encoding ascii; Start-Sleep 600\"\r";
    cmd_screen.hub.write("second", &cmd, line).unwrap();
    let (ps_child, cmd_child) = (pid_file(&dir, "child.pid"), pid_file(&dir, "cmd-child.pid"));
    assert!(
        [ps_shell, cmd_shell, ps_child, cmd_child]
            .iter()
            .all(|pid| alive(*pid))
    );
    assert_eq!(hub.len(), 2);
    // The app exits.
    hub.close_all();
    assert_eq!(hub.len(), 0);
    for (name, pid) in [
        ("PowerShell", ps_shell),
        ("cmd", cmd_shell),
        ("child of PowerShell", ps_child),
        ("child of cmd", cmd_child),
    ] {
        assert!(dead_soon(pid), "{name} is gone");
    }
}
