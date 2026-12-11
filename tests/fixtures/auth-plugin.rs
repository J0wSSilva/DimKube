//! Standalone native credential fixture, compiled by the Windows test harness.
//! No shell startup, provider tooling, external network or real credentials.
use std::{env, fs, io::Write, process, thread, time::Duration};

#[cfg(windows)]
fn check_pid(pid: u32) {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn WaitForSingleObject(handle: *mut c_void, milliseconds: u32) -> u32;
        fn CloseHandle(handle: *mut c_void) -> i32;
        fn GetLastError() -> u32;
    }
    // Wait for termination rather than relying on process-name enumeration.
    unsafe {
        let handle = OpenProcess(0x00100000, 0, pid); // SYNCHRONIZE
        if handle.is_null() {
            process::exit(if GetLastError() == 87 { 0 } else { 1 });
        }
        let result = WaitForSingleObject(handle, 1000);
        CloseHandle(handle);
        process::exit(if result == 0 { 0 } else { 1 });
    }
}

fn main() {
    let args: Vec<_> = env::args().skip(1).collect();
    #[cfg(windows)]
    if args.first().map(String::as_str) == Some("--check-pid") {
        check_pid(args[1].parse().unwrap());
    }
    assert_eq!(args, ["; synthetic literal $(never-execute)"]);
    let info = env::var("KUBERNETES_EXEC_INFO").unwrap();
    assert_eq!(
        info,
        r#"{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","spec":{"interactive":false}}"#
    );
    let marker = env::var_os("DIMKUBE_TEST_MARKER").unwrap();
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(marker)
        .unwrap()
        .write_all(b"run;")
        .unwrap();
    let mode = env::var("DIMKUBE_TEST_MODE").unwrap();
    match mode.as_str() {
        "fail" => {
            eprint!("synthetic-secret-stderr");
            print!("synthetic-secret-stdout");
            process::exit(9);
        }
        "large" => {
            std::io::stdout().write_all(&vec![b'x'; 1048577]).unwrap();
            return;
        }
        "invalid" => {
            print!("synthetic-secret-invalid");
            return;
        }
        "wait" => {
            fs::write(
                env::var_os("DIMKUBE_TEST_PID").unwrap(),
                process::id().to_string(),
            )
            .unwrap();
            thread::sleep(Duration::from_secs(20));
        }
        // A plugin that starts a helper which keeps the output open (a login server, a cache
        // daemon): the helper has to end with the plugin.
        "child" => {
            let pid_path = env::var_os("DIMKUBE_TEST_PID").unwrap();
            let mut helper_pid = std::path::PathBuf::from(&pid_path);
            helper_pid.set_file_name("helper-pid");
            process::Command::new(env::current_exe().unwrap())
                .args(&args)
                .env("DIMKUBE_TEST_MODE", "wait")
                .env("DIMKUBE_TEST_PID", helper_pid)
                .spawn()
                .unwrap();
            fs::write(pid_path, process::id().to_string()).unwrap();
            thread::sleep(Duration::from_secs(20));
        }
        "ok" | "expired" => {}
        _ => panic!("unknown fixture mode"),
    }
    let expiry = if mode == "expired" {
        "2000-01-01T00:00:00Z"
    } else {
        "2099-01-01T00:00:00Z"
    };
    print!(
        "{{\"apiVersion\":\"client.authentication.k8s.io/v1\",\"kind\":\"ExecCredential\",\"status\":{{\"token\":\"synthetic-token\",\"expirationTimestamp\":\"{expiry}\"}}}}"
    );
}
