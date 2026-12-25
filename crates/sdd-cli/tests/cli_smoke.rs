use std::process::Command;

fn sdd() -> Command {
    Command::new(env!("CARGO_BIN_EXE_sdd"))
}

#[test]
fn help_lists_the_unified_spec_commands() {
    let output = sdd().arg("--help").output().unwrap();
    assert!(output.status.success());
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(stdout.contains("DSH 极简模式"));
    assert!(stdout.contains("插件随包程序"));
    for command in [
        "init", "status", "spec", "change", "plan", "build", "verify", "archive", "codebase",
    ] {
        assert!(stdout.contains(command), "帮助缺少 {command}: {stdout}");
    }
    for removed in ["new", "design", "auto", "review"] {
        assert!(
            !stdout.contains(&format!(" {removed}")),
            "帮助仍包含 {removed}: {stdout}"
        );
    }
}

#[test]
fn removed_commands_are_rejected_by_clap() {
    for command in ["new", "design", "auto", "review"] {
        let output = sdd().arg(command).output().unwrap();
        assert_eq!(output.status.code(), Some(2));
    }
}

#[test]
fn result_json_options_are_registered_for_agent_phases() {
    for command in ["spec", "change", "plan", "build", "verify"] {
        let output = sdd().args([command, "--help"]).output().unwrap();
        assert!(output.status.success());
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(stdout.contains("--result-json"), "{command}: {stdout}");
        assert!(stdout.contains("标准输入"), "{command}: {stdout}");
    }
}

#[test]
fn init_help_describes_project_initialization() {
    let output = sdd().args(["init", "--help"]).output().unwrap();
    assert!(output.status.success());
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(stdout.contains("初始化项目状态和代码索引"));
    assert!(stdout.contains("--structurePolicy"));
    assert!(!stdout.contains("--host-adapter"));
}

#[test]
fn global_change_is_available_to_every_change_scoped_command() {
    let dir = tempfile::tempdir().unwrap();
    for command in [
        "status", "spec", "change", "plan", "build", "verify", "archive",
    ] {
        let output = sdd()
            .current_dir(dir.path())
            .args(["--change", "demo", command, "--json"])
            .output()
            .unwrap();
        assert_ne!(output.status.code(), Some(2), "{command} 未接受 --change");
    }
}
