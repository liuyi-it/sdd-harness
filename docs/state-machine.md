# 状态机

## 项目状态

项目级状态只有三个初始化阶段：

```text
NOT_INITIALIZED → INITIALIZING → INDEX_READY
```

插件的 `status` 只读，首次 `start` 时按需初始化。完成初始化后，项目级 state 保持 `INDEX_READY`；具体进度由每个 change 的 workflow 保存。工具操作与内部调用的对应关系见[随包程序协议](cli-reference.md)。

## Change 状态

单个任务、无需修复时的主线：

```text
SPEC_WAITING_AGENT → SPEC_WAITING_REVIEW → SPEC_READY
  → PLAN_WAITING_AGENT → PLAN_READY
  → BUILD_WAITING_AGENT → BUILD_READY
  → QUALITY_WAITING_REVIEW → QUALITY_READY → ARCHIVED
```

仍有实施任务时，从 `BUILD_WAITING_AGENT` 回到 `PLAN_READY` 再派发。质量检查失败时可转入 `QUALITY_WAITING_FIX`，修复后重新检查；用尽修复预算仍未通过则进入 `QUALITY_BLOCKED`。

- `*_WAITING_AGENT`：Core 已准备上下文和 Schema，等待 Agent 通过插件回传结果对象。
- `SPEC_WAITING_REVIEW`：统一规格候选已回传，等待 `AGENT_REVIEW_EXECUTION` 的只读审查；READY 后才写入唯一 `spec.md`。
- 审查只接受 `READY` 或 `NOT_READY`。未通过时保留当前目标和发现。出现新风险时，Core 原子追加风险并生成新的 `targetHash`，由同一审查者重新独立审查，不能复用旧的自审结论。需要两轮审查时，先产品、后架构。
- 不完整的独立审查最多重派一次，不得改称 `self_fallback`；第二次仍不完整以退出码 8 阻断并保留审查行动，不生成 READY 文档。历史审查记录和 findings 只追加，完整结果不可覆盖；原命令重复提交相同完整结果时幂等恢复推进。
- 插件用 `next` 恢复等待中的同一行动；回传时用 `submit` 绑定最新 `replyTo`，无需用户手工拼装 JSON。
- `PLAN_READY`：存在可派发或可重试的纵向任务。
- `BUILD_WAITING_AGENT`：恰好一个任务为 BUILDING，pendingAgentAction 必须指向同一 taskId。
- `BUILD_READY`：所有计划任务为 DONE。
- `QUALITY_WAITING_FIX`：统一质量门禁失败，等待当前受控修复结果。
- `QUALITY_WAITING_REVIEW`：确定性质量门禁已完成，等待绑定当前质量报告和版本/哈希的只读审查。
- QUALITY targetHash 绑定确定性质量报告内容（排除 Core 生成的语义审查附录）以及 spec、plan、tasks、fixes 和 workspace；绑定变化时旧审查结果失效，必须重新取得行动。
- `QUALITY_BLOCKED`：默认一轮受控修复已用完，报告问题并询问用户。普通验证保持阻断；即使用户已手动修复，也要明确授权后才可使用 `retry` 重新进入修复验证。修复行动带 `userAuthorized` 和完整 `resultSchema`。
- `QUALITY_READY`：统一质量报告通过，可归档。
- `ARCHIVED`：归档后不再计入活动任务；仍可按标识查询，或用 `revise` 显式修订并重新进入规格阶段。

## 多任务选择

活动任务是 phase 不为 `ARCHIVED` 的 workflow。以下规则适用于 Core 需要已有任务、但未指定目标的情况，不影响新建需求。

- 0 个：阶段命令返回 `E_MISSING_CHANGE`。
- 1 个：未传 `--change` 时可唯一解析。
- 多个：阶段命令返回 `E_CHANGE_SELECTION_REQUIRED`。插件先查状态，展示候选并询问用户，不直接推进。
- `status`：多个活动任务时不报选择错误，返回 `MULTIPLE_CHANGES` 和全部 `activeChanges`。

禁止依据更新时间、创建时间、目录顺序或“最近使用”自动选择。

## 修订与归档

`revise` 指定目标和新需求，更新 run 的原始需求并进入 `SPEC_WAITING_AGENT`。统一规格审查通过时，旧 plan、reports、archive、任务结果和对应制品索引同时作废；唯一 `spec.md` 同时承载需求规格与技术设计，Git 负责历史。

`PLAN_WAITING_AGENT` 允许修订。已在等待修订结果时，再次 `revise` 更新为最新需求，`next` 则恢复当前行动。修订行动提供此前完整规格，Agent 据此保留仍有效的需求和设计。

修订等待期间，状态与选择候选显示最新需求标题；阶段错误建议保留目标标识。状态查询保持只读，质量阻断时可直接查看当前问题。

归档前会重新比较质量报告中的 Git 指纹，并复核审查绑定的版本和哈希。验证或审查后发生新改动时退回 `BUILD_READY`，必须重新验证。归档生成 `archive.md` 后移除该需求的其他可读文档，机器模型仍保留在 Runtime。

`tasks.md` 展示计划定义，实时进度由 status 提供；归档记录已完成任务数，不复制不会更新的未完成复选框。
