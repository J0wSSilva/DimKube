//! A kubectl that is not kubectl, for tests that run real processes. It records what it received
//! next to itself, behaves as the `mode` file beside it says, and can start a helper process of
//! its own (the same program with `DIMKUBE_ROLE=child`) to prove the whole tree is ended. No
//! cluster is ever contacted.
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

#[cfg(windows)]
pub(crate) const BINARY: &str = "kubectl.exe";
#[cfg(not(windows))]
pub(crate) const BINARY: &str = "kubectl";

const STUB: &str = r##"
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

static INTERRUPTED: AtomicBool = AtomicBool::new(false);

#[cfg(windows)]
mod sys {
    use super::INTERRUPTED;
    use std::sync::atomic::Ordering;
    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    pub struct Coord {
        pub x: i16,
        pub y: i16,
    }
    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    pub struct Rect {
        pub left: i16,
        pub top: i16,
        pub right: i16,
        pub bottom: i16,
    }
    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    pub struct Info {
        pub size: Coord,
        pub cursor: Coord,
        pub attrs: u16,
        pub window: Rect,
        pub max: Coord,
    }
    extern "system" {
        fn GetStdHandle(n: u32) -> isize;
        fn GetConsoleScreenBufferInfo(h: isize, info: *mut Info) -> i32;
        fn SetConsoleCtrlHandler(h: Option<unsafe extern "system" fn(u32) -> i32>, add: i32) -> i32;
    }
    unsafe extern "system" fn handler(kind: u32) -> i32 {
        if kind == 0 {
            INTERRUPTED.store(true, Ordering::SeqCst);
            1
        } else {
            0
        }
    }
    pub fn install() {
        unsafe {
            SetConsoleCtrlHandler(Some(handler), 1);
        }
    }
    pub fn size() -> String {
        unsafe {
            let mut info = Info::default();
            let handle = GetStdHandle(-11i32 as u32);
            if GetConsoleScreenBufferInfo(handle, &mut info) == 0 {
                return "unknown".into();
            }
            format!(
                "{}x{}",
                info.window.right - info.window.left + 1,
                info.window.bottom - info.window.top + 1
            )
        }
    }
}

#[cfg(unix)]
mod sys {
    use super::INTERRUPTED;
    use std::sync::atomic::Ordering;
    extern "C" {
        fn signal(sig: i32, handler: usize) -> usize;
    }
    extern "C" fn on_interrupt(_: i32) {
        INTERRUPTED.store(true, Ordering::SeqCst);
    }
    pub fn install() {
        unsafe {
            signal(2, on_interrupt as usize);
        }
    }
    pub fn size() -> String {
        let output = std::process::Command::new("stty")
            .arg("size")
            .stdin(std::process::Stdio::inherit())
            .output();
        match output {
            Ok(output) => {
                let text = String::from_utf8_lossy(&output.stdout).to_string();
                let mut numbers = text.split_whitespace();
                match (numbers.next(), numbers.next()) {
                    (Some(rows), Some(cols)) => format!("{cols}x{rows}"),
                    _ => "unknown".into(),
                }
            }
            Err(_) => "unknown".into(),
        }
    }
}

/// An interactive program for pseudo-terminal tests: it reads lines and answers them.
fn tty(dir: &std::path::Path, exe: &std::path::Path) {
    sys::install();
    println!("READY");
    std::io::stdout().flush().unwrap();
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || {
        let stdin = std::io::stdin();
        let mut line = String::new();
        loop {
            line.clear();
            match stdin.read_line(&mut line) {
                Ok(read) if read > 0 => {
                    if tx.send(line.trim().to_string()).is_err() {
                        return;
                    }
                }
                // An interrupt can end a read without input; keep reading.
                _ => std::thread::sleep(Duration::from_millis(20)),
            }
        }
    });
    loop {
        if INTERRUPTED.swap(false, Ordering::SeqCst) {
            println!("interrupted");
            std::io::stdout().flush().unwrap();
        }
        match rx.recv_timeout(Duration::from_millis(40)) {
            Ok(command) => {
                match command.as_str() {
                    "exit" => return,
                    "size" => println!("size={}", sys::size()),
                    "cwd" => println!("cwd={}", std::env::current_dir().unwrap().display()),
                    "colors" => println!("\x1b[31mred\x1b[0m done"),
                    "flood" => {
                        for n in 0..20000 {
                            println!("flood line {n}");
                        }
                        println!("flood-end");
                    }
                    "tree" => {
                        std::fs::write(dir.join("pid"), std::process::id().to_string()).unwrap();
                        let _child = std::process::Command::new(exe)
                            .env("DIMKUBE_ROLE", "child")
                            .stdin(std::process::Stdio::null())
                            .stdout(std::process::Stdio::null())
                            .stderr(std::process::Stdio::null())
                            .spawn()
                            .unwrap();
                        for _ in 0..200 {
                            if dir.join("child.pid").exists() {
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(25));
                        }
                        println!("tree-ready");
                    }
                    other => {
                        if let Some(name) = other.strip_prefix("env ") {
                            match std::env::var(name) {
                                Ok(value) => println!("{name}={value}"),
                                Err(_) => println!("{name}=<unset>"),
                            }
                        } else {
                            println!("got:{other}");
                        }
                    }
                }
                std::io::stdout().flush().unwrap();
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(_) => return,
        }
    }
}

fn main() {
    let exe = std::env::current_exe().unwrap();
    let dir = exe.parent().unwrap().to_path_buf();
    if std::env::var("DIMKUBE_ROLE").as_deref() == Ok("child") {
        std::fs::write(dir.join("child.pid"), std::process::id().to_string()).unwrap();
        std::thread::sleep(Duration::from_secs(600));
        return;
    }
    let mode = std::fs::read_to_string(dir.join("mode")).unwrap_or_default();
    if mode.trim() == "tty" {
        tty(&dir, &exe);
        return;
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::fs::write(dir.join("args.txt"), args.join("\n")).unwrap();
    let mut kube: Vec<String> = std::env::vars()
        .filter(|(name, _)| name.to_uppercase().starts_with("KUBE"))
        .map(|(name, value)| format!("{name}={value}"))
        .collect();
    kube.sort();
    std::fs::write(dir.join("env.txt"), kube.join("\n")).unwrap();
    std::fs::write(
        dir.join("cwd.txt"),
        std::env::current_dir().unwrap().display().to_string(),
    )
    .unwrap();
    if let Some(path) = args.iter().find_map(|arg| arg.strip_prefix("--kubeconfig=")) {
        std::fs::write(dir.join("kubeconfig.path"), path).unwrap();
        if let Ok(content) = std::fs::read(path) {
            std::fs::write(dir.join("kubeconfig.copy"), content).unwrap();
        }
    }
    // Written last: the files above appear one after the other (each `write` creates the file empty
    // before it fills it), so a test that saw `args.txt` could still read `env.txt` before it existed.
    // `recorded` says all of them are complete.
    std::fs::write(dir.join("recorded"), "").unwrap();
    let spawn_child = |inherit: bool| {
        let mut command = std::process::Command::new(&exe);
        command.env("DIMKUBE_ROLE", "child").stdin(std::process::Stdio::null());
        if !inherit {
            command
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
        }
        command.spawn().unwrap()
    };
    let wait_for = |name: &str| {
        for _ in 0..200 {
            if dir.join(name).exists() {
                return;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    };
    let out = std::io::stdout();
    match mode.trim() {
        "echo" => {
            println!("out one");
            eprintln!("err one");
            println!("out two");
        }
        "exit7" => {
            println!("about to fail");
            eprintln!("Error from server (NotFound): synthetic");
            std::process::exit(7);
        }
        "slow" => {
            println!("first");
            out.lock().flush().unwrap();
            std::thread::sleep(Duration::from_millis(1500));
            println!("second");
        }
        "hang" => {
            std::fs::write(dir.join("pid"), std::process::id().to_string()).unwrap();
            println!("started");
            out.lock().flush().unwrap();
            std::thread::sleep(Duration::from_secs(600));
        }
        "tree" => {
            std::fs::write(dir.join("pid"), std::process::id().to_string()).unwrap();
            let _child = spawn_child(false);
            wait_for("child.pid");
            println!("ready");
            out.lock().flush().unwrap();
            std::thread::sleep(Duration::from_secs(600));
        }
        "orphan" => {
            let _child = spawn_child(true);
            wait_for("child.pid");
            println!("parent done");
        }
        "flood" => {
            let mut lock = out.lock();
            for n in 0..30000 {
                writeln!(lock, "line {n}").unwrap();
            }
        }
        "longline" => {
            println!("{}", "x".repeat(100_000));
            println!("after");
        }
        "binary" => {
            let mut lock = out.lock();
            lock.write_all(b"ok\x1b[31mred\x1b[0m\xff\xfe tail\r\n").unwrap();
            lock.write_all(b"nul\x00byte\ttab\n").unwrap();
        }
        "nonl" => {
            print!("partial");
        }
        _ => {}
    }
}
"##;

/// The temporary directory as a program that asks for its own working directory sees it. On macOS
/// `/var/folders/…` is a link to `/private/var/folders/…` and a child reports the second, so paths the
/// tests compare with what a child prints must start from it. (Windows keeps the plain path: its
/// canonical form carries a `\?` prefix that no program expects.)
pub(crate) fn temp_base() -> PathBuf {
    let base = std::env::temp_dir();
    if cfg!(target_os = "macos") {
        base.canonicalize().unwrap_or(base)
    } else {
        base
    }
}

pub(crate) fn root() -> PathBuf {
    temp_base().join("dimkube kubectl run tests")
}

/// The stub, compiled once per source text and kept between runs.
fn stub() -> &'static Path {
    static BUILT: OnceLock<PathBuf> = OnceLock::new();
    BUILT.get_or_init(|| {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        STUB.hash(&mut hasher);
        let dir = root().join(format!("stub-{:x}", hasher.finish()));
        let exe = dir.join(BINARY);
        if exe.is_file() {
            return exe;
        }
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join(format!("stub-{}.rs", std::process::id()));
        std::fs::write(&source, STUB).unwrap();
        let partial = dir.join(format!("partial-{}.exe", std::process::id()));
        let status = std::process::Command::new("rustc")
            .args(["--edition", "2021"])
            .arg(&source)
            .arg("-o")
            .arg(&partial)
            .status()
            .expect("rustc is available while testing");
        assert!(status.success(), "the stub compiles");
        // Another test process may have won the race; either result is the same program.
        if std::fs::rename(&partial, &exe).is_err() {
            let _ = std::fs::remove_file(&partial);
        }
        let _ = std::fs::remove_file(&source);
        exe
    })
}

/// A directory whose path has spaces and a non-ASCII letter, holding a copy of the stub.
pub(crate) struct Sandbox {
    base: PathBuf,
    pub(crate) exe: PathBuf,
}

impl Sandbox {
    pub(crate) fn new(mode: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let base = root().join(format!(
            "run {}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let bin = base.join("bin dir ç");
        std::fs::create_dir_all(&bin).unwrap();
        let exe = bin.join(BINARY);
        // A hard link on Unix: a copy is written by this thread while another one forks, and the
        // child holds the file open for writing until it execs, so starting the copy fails with
        // "Text file busy" now and then. No test writes into the shared file (see `kubectl_run`).
        #[cfg(unix)]
        if std::fs::hard_link(stub(), &exe).is_err() {
            std::fs::copy(stub(), &exe).unwrap();
        }
        #[cfg(not(unix))]
        std::fs::copy(stub(), &exe).unwrap();
        std::fs::write(bin.join("mode"), mode).unwrap();
        Sandbox { base, exe }
    }

    pub(crate) fn dir(&self) -> &Path {
        self.exe.parent().unwrap()
    }

    pub(crate) fn path(&self) -> String {
        self.exe.display().to_string()
    }

    pub(crate) fn read(&self, name: &str) -> Option<String> {
        std::fs::read_to_string(self.dir().join(name)).ok()
    }

    /// Whether the stub (the plain, non-`tty` modes) has finished recording what it received: its
    /// arguments, environment, working directory and the copy of its kubeconfig. Until then some of
    /// those files may be missing or still empty.
    pub(crate) fn recorded(&self) -> bool {
        self.dir().join("recorded").exists()
    }

    /// The pid a stub process wrote about itself, once it did.
    pub(crate) fn pid(&self, name: &str) -> u32 {
        wait_until(Duration::from_secs(10), || self.read(name)).map_or_else(
            || panic!("the stub never wrote {name}"),
            |text| text.trim().parse().unwrap(),
        )
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        // The stub may still be closing; the files are theirs to delete later if so.
        for _ in 0..20 {
            if std::fs::remove_dir_all(&self.base).is_ok() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

pub(crate) fn alive(pid: u32) -> bool {
    #[cfg(windows)]
    {
        let output = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
            .output()
            .unwrap();
        String::from_utf8_lossy(&output.stdout).contains(&format!("\"{pid}\""))
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }
}

/// Polls `check` until it returns a value or the time is up.
pub(crate) fn wait_until<T>(limit: Duration, mut check: impl FnMut() -> Option<T>) -> Option<T> {
    let start = Instant::now();
    loop {
        if let Some(value) = check() {
            return Some(value);
        }
        if start.elapsed() > limit {
            return None;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

pub(crate) fn dead_soon(pid: u32) -> bool {
    wait_until(Duration::from_secs(10), || (!alive(pid)).then_some(())).is_some()
}
