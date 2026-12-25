# SDD Harness · DSH 规格驱动开发插件

这是一个专为 **DeepSeek Harness（DSH）极简模式**开发的本地插件。打开业务项目，用自然语言说清要改什么、希望做到哪一步。Agent 根据真实代码澄清关键问题，把验收条件和技术设计写在同一份规格里，再按授权制定计划、实施、验证和归档。

> 例如：「订单满 100 元免运费，否则收 10 元，负金额要拒绝。先做规格和计划，不改代码。」确认后再说：「按计划实现，跑完测试、验证并归档，不要提交。」

## 安装

需要 DSH（`^0.4.0-alpha.1`）和本机可用的 Git 命令。插件自带本机程序，不需要全局安装 `sdd` 或在业务项目里执行初始化脚本。

如果业务项目是 Git 仓库，当前分支至少要有一次提交，供插件核对实际改动。插件不会替你提交。非 Git 项目也可以使用，但无法通过 Git 核验改动范围。

### 用源码构建

在本仓库根目录运行以下命令，需要 Node.js、npm 和 Rust 工具链，无需 `npm install`：

```bash
npm --prefix plugins/dsh run build
```

在 DSH 的 **插件 → 添加插件** 中选择构建好的 [plugins/dsh](plugins/dsh/) 目录，**不要选仓库根目录**。换平台或修改 Rust 源码后重新构建。

### 用平台包安装

从 [GitHub Releases](https://github.com/liuyi-it/sdd-harness/releases) 选择提供完整插件包的版本。下载 `sdd-dsh-<平台>.tgz` 及同名 `.sha256` 文件。平台名为 `macos-arm64`、`macos-x64`、`linux-x64`、`linux-x64-musl` 或 `windows-x64`。只提供单个可执行文件的旧版本不能作为插件安装。

先在空目录中核对 SHA-256，匹配后再解压。例如 macOS Apple Silicon：

```bash
shasum -a 256 -c sdd-dsh-macos-arm64.tgz.sha256 && tar -xzf sdd-dsh-macos-arm64.tgz
```

Linux 可用 `sha256sum -c`，Windows 可用 PowerShell 的 `Get-FileHash -Algorithm SHA256` 比对。保留解压后的完整 `package/` 目录和程序执行权限，在 DSH 的 **插件 → 添加插件** 中选择该目录。使用平台包无需安装 Rust。

## 开始使用

1. 在**本地业务项目根目录**打开极简模式会话。说「只查看当前开发进度」，确认出现「查看开发进度」工具卡片。只查进度不会创建项目状态。
2. 直接描述新需求。首次开始时，插件自动初始化进度和索引。普通问答、只读分析不会要求进入开发流程。
3. 中断后说「继续上次的运费需求」。有多个候选且目标不明确时，Agent 会列出标题和阶段供选择。等待中也能修订需求；受影响的计划和验证证据会作废。

| 你的要求 | Agent 应该停在哪里 |
| --- | --- |
| 只做规格或计划 | 交付对应文档，不改业务代码 |
| 只验证，不修改 | 报告验证结果；未通过也不擅自修复 |
| 实现并交付 | 在授权范围内完成任务、真实测试、验证和归档；不自动提交、推送或发布 |
| 检查未通过 | 授权范围内最多自动修复一轮；仍然阻断时说明原因，额外修复须重新授权 |

更多对话示例和排查步骤见 [插件使用说明](plugins/dsh/README.md)。停用或卸载请使用 DSH 的插件管理，项目进度不会随插件删除。

## 项目状态与升级

- `0.8.0` 使用新的项目进度格式（runtime 10、config 5）。**不能直接续用旧格式进度，也不会自动迁移或覆盖。** 如果项目已有旧进度，请保留原目录，用匹配版本查阅原成果。要使用新插件，请另建不包含旧 `.sdd/` 的独立项目副本。不要删除旧进度或锁文件来解决报错。
- 正式进度和流程文档位于业务项目的 `.sdd/`。工作区、协作和规格规则随插件下发，不写入项目接入文件。可选的 CodeGraph 可建立或复用 `.codegraph/`；不可用时会提示并降级为文件扫描。
- DSH Agent 负责理解需求、调查、编辑、执行测试和语义审查。随包程序校验阶段、文件范围、提交的证据及归档条件。校验通过不证明测试实际执行，也不能拦截任意终端操作。使用前请确认项目可信、会话权限合适。

## 开发与验证

[插件目录](plugins/dsh/) 包含工具注册、会话权限检查、流程控制、进度卡片和集成测试。[随包程序](crates/sdd-cli/) 与 [Rust 核心](crates/sdd-core/) 只服务于插件；[策略](assets/policies/) 与 [Schema](schemas/) 在构建时内嵌。无需单独安装或发布 Rust 包。

```bash
cargo fmt --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
npm --prefix plugins/dsh run build
npm --prefix plugins/dsh test
```

集成测试需要 Git 与 Python 3。测试使用临时项目和最小宿主接口，实际运行随包程序和业务测试，覆盖中断恢复、修订、多需求选择、失败与成功证据、质量阻断和归档。该回归不能替代在真实 DSH 会话中对模型行为的验收。

## 文档

- [插件使用与排查](plugins/dsh/README.md) · [可用性试用与回归](docs/usability.md) · [工单样例](fixtures/springboot/README.md)
- [架构](docs/architecture.md) · [状态机](docs/state-machine.md) · [随包程序协议](docs/cli-reference.md) · [Schema](docs/schemas.md)
- [安全边界](docs/security.md) · [仓库协作指南](AGENTS.md) · [第三方声明](THIRD_PARTY_NOTICES.md) · [MIT 许可证](LICENSE)
