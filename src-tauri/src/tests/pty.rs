//! Real pseudo-terminals (ConPTY here, the system PTY on Unix): an interactive test program
//! (`run_stub.rs`, mode `tty`) started from a path with spaces and a non-ASCII letter, asked
//! questions over the terminal like a person at a keyboard. No cluster, no real shell.
use super::*;
use crate::run_stub::{self, Sandbox, alive, dead_soon, wait_until};

const WINDOW: &str = "main";

fn run<T>(future: impl Future<Output = T>) -> T {
    tauri::async_runtime::block_on(future)
}

fn unbase64(text: &str) -> Vec<u8> {
    let mut out = Vec::new();
    let mut bits = 0u32;
    let mut count = 0;
    for byte in text.bytes().filter(|byte| *byte != b'=') {
        let value = BASE64.iter().position(|c| *c == byte).unwrap() as u32;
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

fn fast() -> PtyPolicy {
    PtyPolicy {
        drain_grace: Duration::from_millis(250),
        ..PtyPolicy::default()
    }
}

fn request(sandbox: &Sandbox) -> PtyRequest {
    PtyRequest {
        program: sandbox.exe.clone(),
        args: Vec::new(),
        cwd: Some(sandbox.dir().to_path_buf()),
        env: Vec::new(),
        env_remove: Vec::new(),
        rows: 24,
        cols: 80,
    }
}

/// Everything a session printed so far, read like the UI does.
struct Screen {
    session: Arc<PtySession>,
    after: u64,
    bytes: Vec<u8>,
}

impl Screen {
    fn new(session: Arc<PtySession>) -> Self {
        Self {
            session,
            after: 0,
            bytes: Vec::new(),
        }
    }

    /// Takes what arrived. A terminal must answer the cursor-position request ConPTY sends at the
    /// start (`ESC [ 6 n`): until it does, the console holds back the program's output. The
    /// emulator does it in the app; here the test plays the emulator.
    fn absorb(&mut self, bytes: Vec<u8>) {
        let requests = bytes.windows(4).filter(|part| part == b"[6n").count();
        self.bytes.extend(bytes);
        for _ in 0..requests {
            self.session.write("[1;1R").unwrap();
        }
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes).into_owned()
    }

    /// Reads until `needle` shows up in what arrived since `mark`.
    fn wait_for(&mut self, needle: &str, mark: usize) -> bool {
        let started = Instant::now();
        loop {
            if String::from_utf8_lossy(&self.bytes[mark..]).contains(needle) {
                return true;
            }
            if started.elapsed() > Duration::from_secs(20) {
                return false;
            }
            let poll = run(self
                .session
                .feed()
                .poll(self.after, Duration::from_millis(200)));
            self.after = poll.seq;
            self.absorb(unbase64(&poll.data));
            if poll.closed && !String::from_utf8_lossy(&self.bytes[mark..]).contains(needle) {
                return false;
            }
        }
    }

    /// Types `line` and waits for `needle` in the answer.
    fn ask(&mut self, line: &str, needle: &str) -> bool {
        let mark = self.bytes.len();
        self.session.write(line).unwrap();
        self.wait_for(needle, mark)
    }

    fn until_closed(&mut self) -> PtyPoll {
        loop {
            let poll = run(self
                .session
                .feed()
                .poll(self.after, Duration::from_millis(200)));
            self.after = poll.seq;
            self.absorb(unbase64(&poll.data));
            if poll.closed {
                return poll;
            }
        }
    }
}

fn start(mode: &str) -> (Sandbox, Screen) {
    let sandbox = Sandbox::new(mode);
    let session = PtySession::open(&request(&sandbox), fast()).unwrap();
    (sandbox, Screen::new(session))
}

// ---- the bytes --------------------------------------------------------------------------------

#[test]
fn base64_follows_the_standard_alphabet_with_padding() {
    for (text, encoded) in [
        ("", ""),
        ("f", "Zg=="),
        ("fo", "Zm8="),
        ("foo", "Zm9v"),
        ("foob", "Zm9vYg=="),
        ("fooba", "Zm9vYmE="),
        ("foobar", "Zm9vYmFy"),
    ] {
        assert_eq!(base64(text.as_bytes()), encoded);
    }
    let every: Vec<u8> = (0..=255).collect();
    assert_eq!(unbase64(&base64(&every)), every);
    assert_eq!(base64(b"\x1b[31m\xff\xfe"), "G1szMW3//g==");
}

// ---- an interactive session ---------------------------------------------------------------------

#[test]
fn a_program_runs_interactively_from_a_path_with_spaces_and_answers_what_is_typed() {
    let sandbox = Sandbox::new("tty");
    // Wide enough that the long path is not split across two lines.
    let session = PtySession::open(
        &PtyRequest {
            cols: 400,
            ..request(&sandbox)
        },
        fast(),
    )
    .unwrap();
    let mut screen = Screen::new(session);
    assert!(screen.wait_for("READY", 0), "{}", screen.text());
    assert!(screen.ask("hello\r", "got:hello"), "{}", screen.text());
    assert!(
        screen.ask("ünïcode ç\r", "got:ünïcode ç"),
        "{}",
        screen.text()
    );
    // The program ran in the directory it was asked to run in, which has spaces and an accent.
    let expected = format!("cwd={}", sandbox.dir().display());
    assert!(screen.ask("cwd\r", &expected), "{}", screen.text());
    screen.session.write("exit\r").unwrap();
    let last = screen.until_closed();
    assert_eq!((last.state, last.exit_code), (PtyState::Exited, Some(0)));
}

#[test]
fn ctrl_c_is_a_keystroke_that_interrupts_the_program_and_not_text() {
    let (_sandbox, mut screen) = start("tty");
    assert!(screen.wait_for("READY", 0));
    assert!(screen.ask("one\r", "got:one"));
    // 0x03 is what the keyboard sends for Ctrl+C: the terminal turns it into an interrupt.
    assert!(screen.ask("\u{3}", "interrupted"), "{}", screen.text());
    // The program survived its handler and keeps answering.
    assert!(screen.ask("two\r", "got:two"), "{}", screen.text());
    assert!(!screen.text().contains("got:\u{3}"));
    screen.session.close("test over");
}

#[test]
fn the_terminal_can_be_resized_and_the_program_sees_the_new_size() {
    let (_sandbox, mut screen) = start("tty");
    assert!(screen.wait_for("READY", 0));
    assert!(screen.ask("size\r", "size=80x24"), "{}", screen.text());
    screen.session.resize(30, 100).unwrap();
    // The resize reaches the console asynchronously: ask until the program reports it.
    let seen = wait_until(Duration::from_secs(10), || {
        screen.ask("size\r", "size=100x30").then_some(())
    });
    assert!(seen.is_some(), "{}", screen.text());
    // And back, so that the first size was not just a default.
    screen.session.resize(24, 80).unwrap();
    let back = wait_until(Duration::from_secs(10), || {
        screen.ask("size\r", "size=80x24").then_some(())
    });
    assert!(back.is_some(), "{}", screen.text());
    screen.session.close("test over");
}

#[test]
fn escape_sequences_arrive_as_bytes_for_the_emulator() {
    let (_sandbox, mut screen) = start("tty");
    assert!(screen.wait_for("READY", 0));
    let mark = screen.bytes.len();
    assert!(screen.ask("colors\r", "done"), "{}", screen.text());
    let received = &screen.bytes[mark..];
    // The text and an escape sequence reached the reader: nothing cleaned them for display.
    assert!(String::from_utf8_lossy(received).contains("red"));
    assert!(received.windows(2).any(|pair| pair == [0x1b, b'[']));
    screen.session.close("test over");
}

#[test]
fn a_program_that_exits_reports_its_code_and_the_session_is_over() {
    let sandbox = Sandbox::new("exit7");
    let session = PtySession::open(&request(&sandbox), fast()).unwrap();
    let mut screen = Screen::new(session);
    let last = screen.until_closed();
    assert_eq!((last.state, last.exit_code), (PtyState::Exited, Some(7)));
    assert!(screen.text().contains("about to fail"), "{}", screen.text());
    // A session that is over takes no more keystrokes.
    assert!(screen.session.write("x").unwrap_err().contains("encerrado"));
    screen.session.close("test over");
}

#[test]
fn the_environment_of_the_program_is_the_one_asked_for() {
    let sandbox = Sandbox::new("tty");
    let mut asked = request(&sandbox);
    asked.env = vec![("DIMKUBE_PTY_SET".into(), "valor com espaço".into())];
    asked.env_remove = vec!["PATHEXT_NOT_REAL".into(), "USERNAME".into(), "USER".into()];
    let mut screen = Screen::new(PtySession::open(&asked, fast()).unwrap());
    assert!(screen.wait_for("READY", 0));
    assert!(
        screen.ask("env DIMKUBE_PTY_SET\r", "DIMKUBE_PTY_SET=valor com espaço"),
        "{}",
        screen.text()
    );
    let name = if cfg!(windows) { "USERNAME" } else { "USER" };
    assert!(
        screen.ask(&format!("env {name}\r"), &format!("{name}=<unset>")),
        "{}",
        screen.text()
    );
    screen.session.close("test over");
}

// ---- ending the program and everything it started ----------------------------------------------

#[test]
fn closing_ends_the_program_its_helper_and_the_reading_thread() {
    let (sandbox, mut screen) = start("tty");
    assert!(screen.wait_for("READY", 0));
    assert!(screen.ask("tree\r", "tree-ready"), "{}", screen.text());
    let parent = sandbox.pid("pid");
    let helper = sandbox.pid("child.pid");
    assert!(alive(parent) && alive(helper));
    screen.session.close("O terminal foi encerrado.");
    let last = screen.until_closed();
    assert_eq!(last.state, PtyState::Stopped);
    assert!(dead_soon(parent), "the program is gone");
    assert!(dead_soon(helper), "and so is what it started");
    assert!(
        wait_until(Duration::from_secs(10), || screen
            .session
            .reader_done()
            .then_some(()))
        .is_some(),
        "the thread that reads the output ended"
    );
    // Repeating is harmless and nothing can be written any more.
    screen.session.close("again");
    assert!(screen.session.write("x").is_err());
    assert!(screen.session.resize(10, 10).is_err());
}

#[test]
fn dropping_the_session_ends_the_program() {
    let (sandbox, mut screen) = start("tty");
    assert!(screen.wait_for("READY", 0));
    assert!(screen.ask("tree\r", "tree-ready"));
    let parent = sandbox.pid("pid");
    let helper = sandbox.pid("child.pid");
    drop(screen);
    assert!(dead_soon(parent) && dead_soon(helper));
}

// ---- limits and refusals -----------------------------------------------------------------------

#[test]
fn requests_that_are_not_well_formed_start_nothing() {
    let sandbox = Sandbox::new("tty");
    let good = request(&sandbox);
    let relative = PtyRequest {
        program: PathBuf::from("kubectl"),
        ..good.clone()
    };
    let missing_dir = PtyRequest {
        cwd: Some(sandbox.dir().join("none")),
        ..good.clone()
    };
    let file_as_dir = PtyRequest {
        cwd: Some(sandbox.exe.clone()),
        ..good.clone()
    };
    let nul = PtyRequest {
        args: vec!["a\0b".into()],
        ..good.clone()
    };
    let many = PtyRequest {
        args: vec!["a".into(); 65],
        ..good.clone()
    };
    let long = PtyRequest {
        args: vec!["a".repeat(4097)],
        ..good.clone()
    };
    let bad_name = PtyRequest {
        env: vec![("1BAD".into(), "x".into())],
        ..good.clone()
    };
    let bad_equal = PtyRequest {
        env: vec![("A=B".into(), "x".into())],
        ..good.clone()
    };
    let bad_remove = PtyRequest {
        env_remove: vec!["".into()],
        ..good.clone()
    };
    let nul_value = PtyRequest {
        env: vec![("OK".into(), "a\0b".into())],
        ..good.clone()
    };
    let zero = PtyRequest {
        rows: 0,
        ..good.clone()
    };
    let wide = PtyRequest {
        cols: MAX_COLS + 1,
        ..good.clone()
    };
    let tall = PtyRequest {
        rows: MAX_ROWS + 1,
        ..good.clone()
    };
    for (name, bad) in [
        ("relative", relative),
        ("missing cwd", missing_dir),
        ("file as cwd", file_as_dir),
        ("nul arg", nul),
        ("many args", many),
        ("long arg", long),
        ("env name", bad_name),
        ("env equals", bad_equal),
        ("env remove", bad_remove),
        ("env nul", nul_value),
        ("zero rows", zero),
        ("wide", wide),
        ("tall", tall),
    ] {
        assert!(PtySession::open(&bad, fast()).is_err(), "{name}");
    }
    assert!(sandbox.read("args.txt").is_none() && sandbox.read("cwd.txt").is_none());
}

#[test]
fn a_program_that_cannot_run_fails_with_a_fixed_message_that_hides_the_path() {
    let sandbox = Sandbox::new("tty");
    let mut missing = request(&sandbox);
    missing.program = sandbox.dir().join("does not exist").join(run_stub::BINARY);
    let error = PtySession::open(&missing, fast()).err().unwrap();
    assert!(
        error.contains("Não foi possível iniciar o terminal"),
        "{error}"
    );
    assert!(
        !error.contains("does not exist") && !error.contains("bin dir"),
        "{error}"
    );
}

#[test]
fn writes_are_bounded_and_text_is_sent_as_given() {
    let (_sandbox, mut screen) = start("tty");
    assert!(screen.wait_for("READY", 0));
    let error = screen
        .session
        .write(&"x".repeat(MAX_WRITE + 1))
        .unwrap_err();
    assert!(error.contains("65536"), "{error}");
    assert!(screen.session.write(&"x".repeat(100)).is_ok());
    assert!(screen.session.resize(0, 80).is_err());
    assert!(screen.session.resize(24, MAX_COLS + 1).is_err());
    screen.session.close("test over");
}

#[test]
fn the_buffer_is_bounded_and_what_a_slow_reader_missed_is_counted() {
    let sandbox = Sandbox::new("tty");
    let policy = PtyPolicy {
        max_bytes: 4096,
        ..fast()
    };
    let session = PtySession::open(&request(&sandbox), policy).unwrap();
    let mut screen = Screen::new(session);
    assert!(screen.wait_for("READY", 0));
    screen.session.write("flood\r").unwrap();
    // Not reading while it floods, then reading once.
    let ended = wait_until(Duration::from_secs(30), || {
        let poll = run(screen
            .session
            .feed()
            .poll(u64::MAX - 1, Duration::from_millis(50)));
        // The program is not over (it waits for more input): wait until the output stops growing.
        let before = poll.seq;
        std::thread::sleep(Duration::from_millis(500));
        let after = run(screen.session.feed().poll(u64::MAX - 1, Duration::ZERO)).seq;
        (before == after && after > 10).then_some(())
    });
    assert!(ended.is_some());
    let all = run(screen.session.feed().poll(0, Duration::ZERO));
    let data = unbase64(&all.data);
    assert!(data.len() < 4096 + 8192, "bounded: {}", data.len());
    assert!(all.lost > 0, "the loss is reported");
    assert!(
        String::from_utf8_lossy(&data).contains("flood-end"),
        "the newest output is kept"
    );
    screen.session.close("test over");
}

#[test]
fn a_reader_that_leaves_ends_the_terminal() {
    let sandbox = Sandbox::new("tty");
    let policy = PtyPolicy {
        lease: Duration::from_millis(300),
        ..fast()
    };
    let hub = PtyHub::default();
    let id = hub.open(WINDOW, &request(&sandbox), policy).unwrap();
    let poll = run(hub.poll(WINDOW, &id, 0, Duration::from_secs(10))).unwrap();
    assert!(!poll.closed);
    std::thread::sleep(Duration::from_millis(900));
    // Nobody polled for longer than the lease: the next terminal that opens takes its place.
    let hub_limited = PtyHub::with_limit(1);
    let first = hub_limited
        .open(WINDOW, &request(&sandbox), policy)
        .unwrap();
    let pid = hub_limited.session(WINDOW, &first).unwrap().pid().unwrap();
    std::thread::sleep(Duration::from_millis(900));
    let second_sandbox = Sandbox::new("tty");
    let second = hub_limited
        .open(WINDOW, &request(&second_sandbox), policy)
        .unwrap();
    assert_ne!(first, second);
    assert!(dead_soon(pid));
    hub.close_all();
    hub_limited.close_all();
}

// ---- ownership ---------------------------------------------------------------------------------

#[test]
fn a_terminal_belongs_to_the_window_that_opened_it() {
    let sandbox = Sandbox::new("tty");
    let hub = PtyHub::default();
    let id = hub.open(WINDOW, &request(&sandbox), fast()).unwrap();
    let pid = hub.session(WINDOW, &id).unwrap().pid().unwrap();
    for outcome in [
        hub.write("intruder", &id, "x\r"),
        hub.resize("intruder", &id, 10, 10),
        run(hub.poll("intruder", &id, 0, Duration::ZERO)).map(|_| ()),
    ] {
        assert!(outcome.unwrap_err().contains("desconhecido"));
    }
    hub.close("intruder", &id);
    hub.close_window("intruder");
    assert_eq!(hub.len(), 1);
    assert!(alive(pid), "the intruder changed nothing");
    assert!(hub.write(WINDOW, &id, "ok\r").is_ok());
    hub.close_window(WINDOW);
    assert_eq!(hub.len(), 0);
    assert!(dead_soon(pid));
    assert!(
        hub.write(WINDOW, &id, "x")
            .unwrap_err()
            .contains("desconhecido")
    );
}

#[test]
fn the_number_of_terminals_is_bounded_and_closing_one_frees_its_place() {
    let hub = PtyHub::with_limit(2);
    let boxes: Vec<Sandbox> = (0..3).map(|_| Sandbox::new("tty")).collect();
    let first = hub.open(WINDOW, &request(&boxes[0]), fast()).unwrap();
    let second = hub.open(WINDOW, &request(&boxes[1]), fast()).unwrap();
    let error = hub.open(WINDOW, &request(&boxes[2]), fast()).unwrap_err();
    assert!(error.contains("Limite de 2 terminais"), "{error}");
    assert!(boxes[2].read("args.txt").is_none());
    hub.close(WINDOW, &first);
    let third = hub.open(WINDOW, &request(&boxes[2]), fast()).unwrap();
    assert_ne!(second, third);
    hub.close_all();
    assert_eq!(hub.len(), 0);
}

#[test]
fn the_wire_format_is_camel_case_with_base64_data() {
    let (_sandbox, mut screen) = start("tty");
    assert!(screen.wait_for("READY", 0));
    let poll = run(screen.session.feed().poll(0, Duration::ZERO));
    let wire = serde_json::to_value(&poll).unwrap();
    assert_eq!(wire["state"], "running");
    assert!(wire["exitCode"].is_null() && wire["signal"].is_null());
    assert!(wire["data"].is_string() && wire["lost"].is_u64() && wire["closed"] == false);
    assert_eq!(
        unbase64(wire["data"].as_str().unwrap()),
        unbase64(&poll.data)
    );
    for (state, name) in [(PtyState::Exited, "exited"), (PtyState::Stopped, "stopped")] {
        assert_eq!(serde_json::to_value(state).unwrap(), name);
    }
    screen.session.close("test over");
}

/// A whole session as ConPTY (or the Unix PTY) printed it, for the emulator's browser test: the
/// request for the cursor position, colours, an interrupt and an exit. With
/// `DIMKUBE_WRITE_CAPTURE=<file>` the bytes are saved there (the sandbox path, which holds the
/// user's name, is replaced by a neutral one); otherwise the properties the emulator relies on
/// are only checked.
#[test]
fn a_whole_session_is_captured_for_the_emulator() {
    let (sandbox, mut screen) = start("tty");
    assert!(screen.wait_for("READY", 0));
    assert!(screen.ask("colors\r", "done"), "{}", screen.text());
    assert!(screen.ask("hello world\r", "got:hello world"));
    assert!(screen.ask("\u{3}", "interrupted"), "{}", screen.text());
    assert!(screen.ask("size\r", "size=80x24"));
    screen.session.write("exit\r").unwrap();
    let last = screen.until_closed();
    assert_eq!(last.exit_code, Some(0));
    let bytes = screen.bytes.clone();
    // What the emulator has to cope with: plain text and colours and, on Windows, its own request
    // first. The cursor-position request (`ESC [ 6 n`) is ConPTY's: a Unix PTY never sends it.
    #[cfg(windows)]
    assert!(bytes.windows(4).any(|part| part == b"\x1b[6n"));
    assert!(bytes.windows(5).any(|part| part == b"\x1b[31m"));
    if let Some(file) = std::env::var_os("DIMKUBE_WRITE_CAPTURE") {
        let real = sandbox.exe.display().to_string();
        let neutral = r"C:\proof\kubectl.exe";
        let text = String::from_utf8_lossy(&bytes).replace(&real, neutral);
        assert!(!text.contains("Users"), "no user name in the capture");
        std::fs::write(file, base64(text.as_bytes())).unwrap();
    }
}

// ---- lifecycle: a screen that went away, the window, the app -----------------------------------

/// What a container terminal holds (a private kubeconfig): the directory goes when this is dropped.
struct Private(PathBuf);

impl Private {
    fn new(sandbox: &Sandbox, name: &str) -> Self {
        let dir = sandbox.dir().join(format!("private ç {name}"));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("kubeconfig"), "synthetic").unwrap();
        Self(dir)
    }
}

impl Drop for Private {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn short_lease(lease_ms: u64) -> PtyPolicy {
    PtyPolicy {
        lease: Duration::from_millis(lease_ms),
        ..fast()
    }
}

/// Reads the session like the screen does until `span` has passed (so it counts as followed).
fn follow_for(screen: &mut Screen, span: Duration) {
    let started = Instant::now();
    while started.elapsed() < span {
        let poll = run(screen
            .session
            .feed()
            .poll(screen.after, Duration::from_millis(100)));
        screen.after = poll.seq;
        screen.absorb(unbase64(&poll.data));
    }
}

#[test]
fn a_session_nobody_follows_any_more_is_ended_with_its_processes_and_what_it_held() {
    let sandbox = Sandbox::new("tty");
    let held = Private::new(&sandbox, "abandoned");
    let dir = held.0.clone();
    let hub = PtyHub::default();
    let id = hub
        .open_with(
            WINDOW,
            &request(&sandbox),
            short_lease(1500),
            Some(Box::new(held)),
            Some(("conn".into(), "rev".into())),
        )
        .unwrap();
    let mut screen = Screen::new(hub.session(WINDOW, &id).unwrap());
    assert!(screen.wait_for("READY", 0));
    assert!(screen.ask("tree\r", "tree-ready"), "{}", screen.text());
    let (parent, helper) = (sandbox.pid("pid"), sandbox.pid("child.pid"));
    assert!(alive(parent) && alive(helper) && dir.exists());
    // The webview reloads: nobody reads this terminal again.
    let session = screen.session.clone();
    drop(screen);
    let ended = wait_until(Duration::from_secs(20), || {
        session.feed().closed().then_some(())
    });
    assert!(
        ended.is_some(),
        "the session was ended without anyone asking"
    );
    assert!(dead_soon(parent), "the program is gone");
    assert!(dead_soon(helper), "and so is what it started");
    // The feed is marked closed first; the processes are ended and what the session held is let go
    // after that (`PtySession::close`), and closing the pseudo-console can take a while on a loaded
    // machine (instrumented coverage run: this read failed once on `dir.exists()` with the program
    // already gone). It must still happen, so it is awaited like the processes are.
    assert!(
        wait_until(Duration::from_secs(20), || (!dir.exists()).then_some(())).is_some(),
        "and so is what it was holding"
    );
    assert!(
        wait_until(Duration::from_secs(10), || session
            .reader_done()
            .then_some(()))
        .is_some(),
        "the thread that reads the output ended"
    );
    // Whoever asks later is told how it ended, in fixed words.
    let last = run(hub.poll(WINDOW, &id, 0, Duration::ZERO)).unwrap();
    assert!(last.closed);
    assert_eq!(last.state, PtyState::Stopped);
    assert_eq!(last.message.as_deref(), Some(ABANDONED), "{last:?}");
    assert!(hub.write(WINDOW, &id, "x").is_err());
    // The place is free again for the next terminal.
    let limited = PtyHub::with_limit(1);
    let first = limited
        .open(WINDOW, &request(&sandbox), short_lease(1500))
        .unwrap();
    std::thread::sleep(Duration::from_millis(2500));
    let next = limited
        .open(WINDOW, &request(&sandbox), short_lease(1500))
        .unwrap();
    assert_ne!(first, next);
    limited.close_all();
    hub.close_all();
}

#[test]
fn a_session_that_is_followed_is_not_ended_however_long_it_runs() {
    let sandbox = Sandbox::new("tty");
    let held = Private::new(&sandbox, "followed");
    let dir = held.0.clone();
    let session = PtySession::open(&request(&sandbox), short_lease(600)).unwrap();
    session.hold(Box::new(held));
    let mut screen = Screen::new(session);
    assert!(screen.wait_for("READY", 0));
    // Several leases go by while it is read every 100 ms.
    follow_for(&mut screen, Duration::from_millis(2500));
    assert!(!screen.session.feed().closed());
    assert!(dir.exists());
    assert!(alive(screen.session.pid().unwrap()));
    assert!(screen.ask("hello\r", "got:hello"), "{}", screen.text());
    // And the moment it is left alone the lease runs out.
    let session = screen.session.clone();
    drop(screen);
    assert!(
        wait_until(Duration::from_secs(20), || session
            .feed()
            .closed()
            .then_some(()))
        .is_some()
    );
    // The feed is marked closed first; the program is ended and what it held is released right
    // after, which on a loaded machine is a moment later. It must still happen.
    assert!(
        wait_until(Duration::from_secs(10), || (!dir.exists()).then_some(())).is_some(),
        "what the program was holding is released once the lease has run out"
    );
}

#[test]
fn the_watcher_does_not_keep_a_session_alive() {
    let sandbox = Sandbox::new("tty");
    // A long lease: the watcher keeps looking (every second) and never has reason to act.
    let session = PtySession::open(
        &request(&sandbox),
        PtyPolicy {
            lease: Duration::from_secs(8),
            ..fast()
        },
    )
    .unwrap();
    let mut screen = Screen::new(session);
    assert!(screen.wait_for("READY", 0));
    let pid = screen.session.pid().unwrap();
    let weak = Arc::downgrade(&screen.session);
    std::thread::sleep(Duration::from_millis(1500));
    assert!(alive(pid));
    drop(screen);
    assert!(
        wait_until(Duration::from_secs(10), || weak
            .upgrade()
            .is_none()
            .then_some(()))
        .is_some(),
        "nothing but its owner holds the session"
    );
    assert!(dead_soon(pid));
}

#[test]
fn a_program_that_ends_by_itself_lets_go_of_what_it_held() {
    let sandbox = Sandbox::new("exit7");
    let held = Private::new(&sandbox, "exited");
    let dir = held.0.clone();
    let session = PtySession::open(&request(&sandbox), short_lease(2000)).unwrap();
    session.hold(Box::new(held));
    let mut screen = Screen::new(session);
    let last = screen.until_closed();
    assert_eq!(last.exit_code, Some(7));
    // Nobody released it, yet the directory does not wait for the hub to need the place.
    assert!(
        wait_until(Duration::from_secs(10), || (!dir.exists()).then_some(())).is_some(),
        "the private directory was removed after the program ended"
    );
    // Holding something on a session that is already over keeps nothing.
    let late = Private::new(&sandbox, "late");
    let late_dir = late.0.clone();
    screen.session.hold(Box::new(late));
    assert!(!late_dir.exists());
}

#[test]
fn the_app_closing_ends_every_terminal_with_everything_it_started() {
    let hub = PtyHub::default();
    let boxes: Vec<Sandbox> = (0..3).map(|_| Sandbox::new("tty")).collect();
    let mut kept = Vec::new();
    let mut ids = Vec::new();
    for (index, sandbox) in boxes.iter().enumerate() {
        let window = ["main", "second", "main"][index];
        let held = Private::new(sandbox, "exit");
        kept.push(held.0.clone());
        let id = hub
            .open_with(
                window,
                &request(sandbox),
                fast(),
                Some(Box::new(held)),
                None,
            )
            .unwrap();
        let mut screen = Screen::new(hub.session(window, &id).unwrap());
        assert!(screen.wait_for("READY", 0));
        assert!(screen.ask("tree\r", "tree-ready"), "{}", screen.text());
        ids.push((window, id));
    }
    let pids: Vec<(u32, u32)> = boxes
        .iter()
        .map(|sandbox| (sandbox.pid("pid"), sandbox.pid("child.pid")))
        .collect();
    assert!(pids.iter().all(|(a, b)| alive(*a) && alive(*b)));
    assert_eq!(hub.len(), 3);
    hub.close_all();
    assert_eq!(hub.len(), 0);
    for (parent, helper) in pids {
        assert!(dead_soon(parent) && dead_soon(helper));
    }
    assert!(kept.iter().all(|dir| !dir.exists()));
    for (window, id) in ids {
        assert!(
            hub.write(window, &id, "x")
                .unwrap_err()
                .contains("desconhecido")
        );
    }
    // Repeating after the app already closed everything is harmless.
    hub.close_all();
}

#[test]
fn a_window_that_is_destroyed_ends_only_its_own_terminals() {
    let hub = PtyHub::default();
    let mine = Sandbox::new("tty");
    let theirs = Sandbox::new("tty");
    let own = hub.open(WINDOW, &request(&mine), fast()).unwrap();
    let other = hub.open("second", &request(&theirs), fast()).unwrap();
    for (window, id, sandbox) in [(WINDOW, &own, &mine), ("second", &other, &theirs)] {
        let mut screen = Screen::new(hub.session(window, id).unwrap());
        assert!(screen.wait_for("READY", 0));
        assert!(screen.ask("tree\r", "tree-ready"), "{}", screen.text());
        assert!(alive(sandbox.pid("pid")) && alive(sandbox.pid("child.pid")));
    }
    hub.close_window(WINDOW);
    assert!(dead_soon(mine.pid("pid")) && dead_soon(mine.pid("child.pid")));
    assert!(alive(theirs.pid("pid")) && alive(theirs.pid("child.pid")));
    assert_eq!(hub.len(), 1);
    hub.close_window("second");
    assert!(dead_soon(theirs.pid("pid")) && dead_soon(theirs.pid("child.pid")));
    assert_eq!(hub.len(), 0);
}

#[test]
fn a_handle_of_another_window_does_nothing_in_any_way_including_when_the_connection_changes() {
    let hub = PtyHub::default();
    let sandbox = Sandbox::new("tty");
    let held = Private::new(&sandbox, "owned");
    let dir = held.0.clone();
    let id = hub
        .open_with(
            WINDOW,
            &request(&sandbox),
            fast(),
            Some(Box::new(held)),
            Some(("conn".into(), "rev-1".into())),
        )
        .unwrap();
    let mut screen = Screen::new(hub.session(WINDOW, &id).unwrap());
    assert!(screen.wait_for("READY", 0));
    let pid = screen.session.pid().unwrap();
    // Every way a handle can be used, from a window that does not own it, including a guess at
    // other handles: the same refusal, and the owner notices nothing.
    for window in ["intruder", "", "main ", "MAIN"] {
        for handle in [id.as_str(), "pty-2", "pty-999", ""] {
            for outcome in [
                hub.write(window, handle, "echo stolen\r"),
                hub.resize(window, handle, 5, 5),
                run(hub.poll(window, handle, 0, Duration::ZERO)).map(|_| ()),
            ] {
                assert_eq!(outcome.unwrap_err(), UNKNOWN, "{window:?} {handle:?}");
            }
            hub.close(window, handle);
        }
        hub.close_window(window);
    }
    assert_eq!(hub.len(), 1);
    assert!(alive(pid) && dir.exists());
    follow_for(&mut screen, Duration::from_millis(500));
    assert!(!screen.text().contains("stolen"), "{}", screen.text());
    assert!(screen.session.resize(24, 80).is_ok());
    // The connection check is no way around the owner: a revision that still matches changes
    // nothing, and only the connection (never a window) ends it.
    hub.revalidate(|_| Some("rev-1".into()));
    assert_eq!(hub.len(), 1);
    assert!(alive(pid));
    hub.revalidate(|_| Some("rev-2".into()));
    assert_eq!(hub.len(), 0);
    assert!(dead_soon(pid));
    assert!(!dir.exists());
}
