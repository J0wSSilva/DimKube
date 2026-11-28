use super::*;
use crate::run_stub::{Sandbox, alive, dead_soon};
use std::time::Duration;

fn run<T>(future: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(future)
}

fn spawn(sandbox: &Sandbox) -> tokio::process::Child {
    let mut command = tokio::process::Command::new(&sandbox.exe);
    command.kill_on_drop(false);
    ProcessTree::configure(&mut command);
    run(async { command.spawn().unwrap() })
}

#[test]
fn killing_the_tree_ends_the_process_and_its_helper() {
    let sandbox = Sandbox::new("tree");
    let mut child = spawn(&sandbox);
    let tree = ProcessTree::new();
    assert!(tree.attach(&child).is_ok());
    let helper = sandbox.pid("child.pid");
    let parent = sandbox.pid("pid");
    assert!(alive(parent) && alive(helper));
    tree.kill();
    run(async { child.wait().await.unwrap() });
    assert!(dead_soon(helper));
    // Repeating is harmless, and so is finishing afterwards.
    tree.kill();
    tree.finish();
}

#[test]
fn a_tree_that_was_killed_refuses_a_process_attached_afterwards() {
    let sandbox = Sandbox::new("hang");
    let mut child = spawn(&sandbox);
    let tree = ProcessTree::new();
    tree.kill();
    assert!(tree.attach(&child).is_err());
    // The caller kills the refused process itself.
    run(async {
        child.start_kill().unwrap();
        child.wait().await.unwrap();
    });
}

#[test]
fn a_tree_attaches_only_one_process() {
    let sandbox = Sandbox::new("hang");
    let mut child = spawn(&sandbox);
    let tree = ProcessTree::new();
    assert!(tree.attach(&child).is_ok());
    assert!(tree.attach(&child).is_err());
    tree.kill();
    run(async { child.wait().await.unwrap() });
}

#[test]
fn dropping_the_tree_ends_what_is_left() {
    let sandbox = Sandbox::new("tree");
    let mut child = spawn(&sandbox);
    let tree = ProcessTree::new();
    assert!(tree.attach(&child).is_ok());
    let helper = sandbox.pid("child.pid");
    drop(tree);
    run(async {
        tokio::time::timeout(Duration::from_secs(10), child.wait())
            .await
            .expect("the process ended")
            .unwrap()
    });
    assert!(dead_soon(helper));
}
