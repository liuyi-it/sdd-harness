//! init 命令：创建 `.sdd/` 基础目录、写入默认配置并初始化状态。
//!
//! DSH 在插件包中提供工具，初始化只保存项目状态和索引。
//! 知识图谱索引由 knowledge 模块接入，不托管外部服务进程。

use std::path::PathBuf;

use serde_json::json;

use crate::contracts::{CliWarning, CommandResult};
use crate::error::SddError;
use crate::state::file_lock::lock_sdd;

pub fn run_init(cwd: &str, args: Option<&serde_json::Value>) -> Result<CommandResult, SddError> {
    super::validate_args(args, &["timeout", "structurePolicy"])?;
    let timeout_ms = super::timeout_ms(args)?;
    let structure_policy = super::string_arg(args, "structurePolicy")?;
    if structure_policy.is_some_and(|policy| !matches!(policy, "free-design" | "user-defined")) {
        return Err(SddError::new(
            "E_INVALID_PHASE_COMMAND",
            "structurePolicy 仅支持 free-design 或 user-defined",
        ));
    }
    let _guard = lock_sdd(cwd, timeout_ms)?;

    // 首次初始化状态和当前配置在同一事务提交；重复 init 只更新当前配置。
    let store = crate::state::RuntimeStore::new(cwd);
    let (first_init, _) = store.try_update(|document| {
        let first_init = !document.state.initialized;
        if let Some(policy) = structure_policy {
            document.config["workflow"]["structurePolicy"] = json!(policy);
        }
        if first_init {
            crate::state::state_store::apply_state_update(&mut document.state, |state| {
                state.current_phase = "INITIALIZING".to_string();
                state.last_command = Some("sdd init".to_string());
            })?;
        }
        Ok(first_init)
    })?;

    // 空项目检测：无源文件时附加 warning，不改变初始化状态机。
    let mut warnings = Vec::new();
    if first_init && structure_policy.is_none() && is_empty_project(cwd) {
        warnings.push(CliWarning::new(
            "W_EMPTY_PROJECT",
            "空项目已就绪，可直接描述需求；目录结构将在规格阶段确定",
        ));
    }

    let index_timeout_ms = timeout_ms.unwrap_or(60_000);
    let index = crate::knowledge::router::KnowledgeRouter::new().initialize(cwd, index_timeout_ms);
    let diagnostic = index
        .diagnostics
        .first()
        .expect("CodeGraph 必须返回一条索引诊断");
    if diagnostic.degraded {
        let reason = diagnostic
            .reason
            .as_deref()
            .expect("失败的 CodeGraph 索引诊断必须提供原因");
        warnings.push(
            CliWarning::new(
                "W_KNOWLEDGE_UNAVAILABLE",
                format!(
                    "知识图谱引擎不可用（{}：{}）：已降级为受限文件扫描",
                    diagnostic.provider, reason
                ),
            )
            .with_next("sdd codebase doctor"),
        );
    }
    let (_, document) = store.try_update(|document| {
        crate::commands::codebase::apply_index(cwd, document, &index, |state| {
            state.initialized = true;
            if first_init {
                state.current_phase = "INDEX_READY".to_string();
            }
            state.last_command = Some("sdd init".to_string());
        })
    })?;
    let ready = document.state;

    Ok(CommandResult {
        ok: true,
        state: ready.current_phase.clone(),
        exit_code: 0,
        change_id: None,
        next: crate::commands::status::next_command(&ready.current_phase),
        data: None,
        rendered: None,
        warnings: if warnings.is_empty() {
            None
        } else {
            Some(warnings)
        },
        action_required: None,
        error: None,
    })
}

/// 空项目检测：无 README/源文件/包清单时视为空项目
fn is_empty_project(cwd: &str) -> bool {
    let markers = [
        "README.md",
        "package.json",
        "Cargo.toml",
        "pyproject.toml",
        "go.mod",
        "pom.xml",
        "src",
        "lib",
        "tests",
    ];
    let root = PathBuf::from(cwd);
    for marker in markers {
        if root.join(marker).exists() {
            return false;
        }
    }
    true
}
