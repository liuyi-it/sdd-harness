//! 以真实 CLI 进程验证初始化文件布局、损坏拒绝及操作系统锁释放。

use std::fs;
use std::path::Path;
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

fn cli(root: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_sdd"))
        .current_dir(root)
        .args(args)
        .arg("--json")
        // 本组只验证持久化，不依赖本机安装的可选 CodeGraph。
        .env("PATH", "")
        .output()
        .unwrap()
}

fn initialize(root: &Path) {
    let output = cli(root, &["init"]);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stdout)
    );
    let result: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(result["state"], "INDEX_READY");
    assert!(result["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|w| w["code"] == "W_KNOWLEDGE_UNAVAILABLE"));
}

fn entries(root: &Path) -> Vec<String> {
    let mut names = fs::read_dir(root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    names.sort();
    names
}

#[test]
fn status_does_not_initialize_a_project() {
    let dir = tempfile::tempdir().unwrap();
    let output = cli(dir.path(), &["status"]);
    assert!(output.status.success());
    let result: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(result["state"], "NOT_INITIALIZED");
    assert!(entries(dir.path()).is_empty());
}

#[test]
fn init_and_reinit_leave_only_runtime_and_lock() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for _ in 0..2 {
        initialize(root);
        assert_eq!(entries(root), [".sdd"]);
        assert_eq!(entries(&root.join(".sdd")), ["lock", "runtime.json"]);
        let runtime: Value =
            serde_json::from_slice(&fs::read(root.join(".sdd/runtime.json")).unwrap()).unwrap();
        assert_eq!(runtime["schemaVersion"], 10);
        assert_eq!(runtime["state"]["schemaVersion"], 4);
        assert_eq!(
            runtime["config"],
            json!({
                "schemaVersion": 5,
                "workflow": {"gitIsolation": false},
                "contextPack": {"maxSizeKb": 30},
                "audit": {"maxSizeMb": 5, "maxFiles": 200}
            })
        );
        assert!(cli(root, &["status"]).status.success());
    }
}

#[test]
fn init_and_reinit_preserve_existing_project_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let existing = [
        ("AGENTS.md", "用户自定义规则"),
        ("README.md", "项目说明"),
        (".gitignore", "build/\n"),
    ];
    for (file, content) in existing {
        fs::write(root.join(file), content).unwrap();
    }
    for _ in 0..2 {
        initialize(root);
        assert_eq!(
            entries(root),
            [".gitignore", ".sdd", "AGENTS.md", "README.md"]
        );
        for (file, content) in existing {
            assert_eq!(fs::read_to_string(root.join(file)).unwrap(), content);
        }
    }
}

#[test]
fn removed_init_option_is_rejected_before_creating_project_files() {
    let dir = tempfile::tempdir().unwrap();
    let output = cli(dir.path(), &["init", "--host-adapter", "dsh"]);
    assert_eq!(output.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&output.stderr).contains("--host-adapter"));
    assert!(entries(dir.path()).is_empty());
}

#[test]
fn corrupted_and_old_states_are_rejected_without_reinitialization() {
    let dir = tempfile::tempdir().unwrap();
    initialize(dir.path());
    let path = dir.path().join(".sdd/runtime.json");
    let mut value: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let mut old = value.clone();
    old["schemaVersion"] = json!(9);
    old["config"]["schemaVersion"] = json!(4);
    value["config"]["audit"]["maxFiles"] = json!(201);
    for (document, expected, exit_code) in [
        (value, "E_STATE_CORRUPTED", 1),
        (old, "E_STATE_VERSION_UNSUPPORTED", 3),
    ] {
        let bytes = serde_json::to_vec(&document).unwrap();
        fs::write(&path, &bytes).unwrap();
        for command in ["status", "init"] {
            let output = cli(dir.path(), &[command]);
            let result: Value = serde_json::from_slice(&output.stdout).unwrap();
            assert_eq!(output.status.code(), Some(exit_code));
            assert_eq!(result["exitCode"], exit_code);
            assert_eq!(result["error"]["code"], expected);
            assert_eq!(fs::read(&path).unwrap(), bytes);
            assert_eq!(entries(dir.path()), [".sdd"]);
            assert_eq!(entries(&dir.path().join(".sdd")), ["lock", "runtime.json"]);
        }
    }
}

// 即使父测试断言失败也回收子进程，避免测试本身留下锁占用。
struct LockProcess(Child);

impl Drop for LockProcess {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn lock_holder_process() {
    let Some(root) = std::env::var_os("SDD_TEST_LOCK_ROOT") else {
        return;
    };
    let root = Path::new(&root);
    let _guard = sdd_core::state::file_lock::lock_sdd(root.to_str().unwrap(), None).unwrap();
    fs::write(root.join("lock-ready"), "ready").unwrap();
    // 父测试会主动终止本进程；上界同时避免独立误调用永久等待。
    std::thread::sleep(Duration::from_secs(30));
}

#[test]
fn another_process_cannot_write_until_the_lock_holder_exits() {
    let dir = tempfile::tempdir().unwrap();
    initialize(dir.path());
    let child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "lock_holder_process", "--nocapture"])
        .env("SDD_TEST_LOCK_ROOT", dir.path())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let mut holder = LockProcess(child);
    let deadline = Instant::now() + Duration::from_secs(10);
    while !dir.path().join("lock-ready").exists() {
        assert!(holder.0.try_wait().unwrap().is_none(), "持锁进程提前退出");
        assert!(Instant::now() < deadline, "持锁进程未在期限内就绪");
        std::thread::sleep(Duration::from_millis(10));
    }
    let original = fs::read(dir.path().join(".sdd/runtime.json")).unwrap();
    let blocked = cli(dir.path(), &["init"]);
    assert!(!blocked.status.success());
    assert!(String::from_utf8_lossy(&blocked.stdout).contains("E_CONCURRENT_RUN"));
    assert_eq!(
        fs::read(dir.path().join(".sdd/runtime.json")).unwrap(),
        original
    );
    assert_eq!(entries(&dir.path().join(".sdd")), ["lock", "runtime.json"]);

    holder.0.kill().unwrap();
    holder.0.wait().unwrap();
    initialize(dir.path());
    assert_eq!(entries(&dir.path().join(".sdd")), ["lock", "runtime.json"]);
}
