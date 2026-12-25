# 随包程序协议（插件开发者）

用户只需在 DSH 极简模式下使用[插件](../plugins/dsh/README.md)。本页说明[工作流桥接](../plugins/dsh/workflow.js)如何调用同包的 Rust 程序，供开发和排障使用。程序负责确定性流程，不会启动模型、生成业务方案或代跑测试。

## 隔离复现一次中断恢复

在源码仓库根目录用 Bash 执行。构建本机插件后，在独立临时 Git 项目下查询、初始化、创建需求，并恢复同一规格行动。不会在源码仓库创建业务状态。

```bash
(
  set -eu
  npm --prefix plugins/dsh run build
  SDD="$PWD/plugins/dsh/bin/sdd"
  demo="$(mktemp -d)"
  printf '演示项目：%s\n' "$demo"
  git init -q "$demo"
  git -C "$demo" -c user.name=Demo -c user.email=demo@example.invalid commit -qm '演示基线' --allow-empty
  "$SDD" --cwd "$demo" --json status
  "$SDD" --cwd "$demo" --json init
  "$SDD" --cwd "$demo" --json spec --change shipping -- '满 100 元免运费，否则收 10 元，拒绝负数。'
  "$SDD" --cwd "$demo" --json spec --change shipping
)
```

第一次查询应为 `NOT_INITIALIZED`，后两次规格调用都应返回 `SPEC_WAITING_AGENT` 和同一需求的行动。没有 Agent 回传结果时，程序会停在这里。完整实施、真实红绿测试和归档复现见[插件回归说明](usability.md)。Windows 包内程序名为 `sdd.exe`。

## 工具操作与程序调用

插件只向极简模式提供一个 `sdd` 工具。每次操作先读取状态，再按阶段选择参数，使用当前本地会话项目的绝对路径作为 `--cwd`，请求 `--json`，不执行输出中的命令文本。已有目标用 `--change` 指定；需要选择且目标不唯一时，展示标题和阶段，请用户确认，不能按时间猜测。新建独立需求不需要先选旧任务。

| `action` | 其他工具参数 | 内部调用与停止条件 |
| --- | --- | --- |
| `status` | 可选 `changeId` | `status`，只读；无状态也不初始化。 |
| `start` | `requirement` | 首次按需 `init`，再以 `spec` 和非空需求创建新任务。 |
| `revise` | `changeId`、`requirement` | `change` 更新需求，重新生成并审查统一规格。 |
| `next` | 可选 `changeId` | 根据状态恢复或推进 `spec`、`change`、`plan`、`build next` 或 `verify`。质量就绪或阻断时不自动归档或续修。 |
| `submit` | `changeId`、`replyTo`、`result` | 核对当前行动后，回传阶段、审查、任务或修复结果。 |
| `retry` | `changeId`、`authorization` | 仅在 `QUALITY_BLOCKED` 且用户明确授权额外修复后使用。插件要求附授权原话，再调用 `verify --continue`，不与结果回传合并。 |
| `recheck` | `changeId` | 仅在 `QUALITY_READY` 重新 `verify`，不归档。 |
| `archive` | `changeId` | 仅在 `QUALITY_READY` 单独 `archive`，复核任务、Git 指纹和审查绑定，不提交业务变更。 |

- `init` 只维护项目状态和索引。开发调试时可以指定 `--structurePolicy user-defined`（遵循用户指定结构）或 `--structurePolicy free-design`（允许自行设计，优先已有约定）；空项目不必先指定结构。
- 新需求文本最长 32768 个 Unicode 字符。恢复 `spec` 或 `change` 时不传新需求；在计划等待中也支持修订，等待修订时再次提供新输入会更新当前要求。新规格审查通过后，旧计划和派生证据失效。
- 业务调查、编辑和验证遵守行动中的工作区及文件范围。若有 `workspace.worktreePath`，在该工作树操作业务文件，插件仍从原项目读写控制状态。只读会话只允许查询。用户只要求规格、计划或验证时，到对应结果即停；仅验证时收到修复行动也不能擅自修改。

## 结果与恢复

程序返回 `state`、`changeId`、`actionRequired`、`data`、警告或错误等结构，进程退出码与 `exitCode` 一致。质量阻断或审查未完成也可能返回非零退出码，仍需保留相应报告和待处理行动。程序的 `--timeout` 以秒为单位，控制锁等待和子进程执行。插件另设单次调用 60 秒超时和 16 MiB 输出缓冲上限，首次初始化传入 `--timeout 45`。

插件提取当前行动并生成 `replyTo`。警告和错误只保留 `code` 和 `message`，不向 Agent 转发 `next` 中的终端命令。Agent 按行动的 `contextPack` 和完整 `resultSchema` 工作，提交**结果对象**，不是 JSON 字符串或文件路径。

1. 插件重新取得当前行动并比较 `replyTo`，即使阶段相同也不能提交已被修订替换的旧结果。失配后用 `next` 恢复，按最新行动重新核对。
2. 对规格、修订、计划、审查、修复，使用派发行动的原命令；对实施任务，使用 `build complete` 并通过 `--task` 绑定实际任务。统一传 `--result-json -`，从标准输入读取非空 UTF-8 JSON，最多 4 MiB。程序也支持内联 JSON，插件不把结果拼进命令行。
3. 回传后若有新行动，在授权内继续。审查按 `reviewId`、`targetHash` 和目标版本绑定；只有当前候选通过审查才能正式落盘或进入质量就绪。修复按 `fixId` 绑定，必须复跑要求的验证。错误时先查看状态和原因，不重放过期结果或手改状态。

插件的行动摘要用于拦截误交，不替代 Core 对 [Schema](schemas.md)、Git 差异和[状态转换](state-machine.md)的校验。遇到旧状态版本，拒绝读取且不覆盖。保留原目录，在不含旧 `.sdd/` 的独立业务源码副本中重新提出需求。

## 计划与验证证据

计划要完整覆盖规格中的需求和场景，任务依赖无环。`allowedFiles` 给出允许文件，`expectedNewFiles` 声明预计新增项，`forbiddenFiles` 可以是空数组；`testSeam` 指向允许范围内的具体测试文件。每个验证入口分开声明程序和参数，例如：

```json
{"command":"python3","args":["-m","unittest","-v"],"expected":"运费边界与负数测试通过。"}
```

目前允许的本地质量检查入口如下，可带参数：

- `cargo test`、`cargo check`、`cargo build`、`cargo clippy`、`cargo fmt`；
- `npm test`，或 `npm run` 后接 `test`、`lint`、`typecheck`、`build` 之一；
- `mvn` 的 `test` 或 `verify`，可附带 `clean`；
- `python` 或 `python3` 的 `-m unittest`、`-m pytest`，以及 `pytest`；
- `node --test`。

Maven 选项可以在质量目标前后。例如 `mvn -B -q -s settings.xml clean verify` 中，`-s` 消费下一项，不是生命周期目标。`-f`、`-pl`、`-P`、`-D` 等按各自规则解析，支持独立值、短选项附值或长选项 `=值`。`--color` 可省略值，带值只接受 `auto`、`always` 或 `never`。拒绝 `install`、`deploy`、额外插件目标、未知选项、缺失参数、`-fn` / `--fail-never` 和 `-Bq` 组合。

提交任务结果时，`taskId` 对应当前任务，`filesChanged` 与派发基线后的实际 Git 变化一致。`verification` 覆盖全部计划命令，不重不漏，逐项匹配程序和参数，不能把两个参数合成一个字符串。TDD 的 `evidence` 同时保留预期失败（`passed: false`、`expectedFailure: true`）及最终通过证据。额外执行的 `git diff --check` 可写入反馈，不冒充计划命令。规则拒绝 shell 拼接和发布入口，但不能证明构建脚本安全或测试确实执行，见[安全边界](security.md)。

## 项目级诊断

`codebase` 是随包程序的内部诊断入口，不是额外的 DSH 工具，不绑定 `--change`。`status` / `doctor` 查看提供方和降级原因；`index` / `rebuild` 在初始化后持久化索引；`query` 需要查询词，只有它接受 `--intent`。CodeGraph 缺失时仍可依据真实源码继续，不得把索引线索当作已核实的事实。各层职责见[架构](architecture.md)。
