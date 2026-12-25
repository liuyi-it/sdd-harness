# Spring Boot 工单回归样例

这里是已完成的业务工程，不包含项目运行状态或预填的插件结果。复跑成品能检查服务行为；要验收 DSH 极简模式插件，需要另从只有健康接口的基线开始。

## 业务验收

- `POST /api/tickets`：例如 `{"customer_id":42,"title":"  进程验收  "}`。客户 ID 必须是正整数，标题必须是字符串，去掉首尾空白后为 1 至 120 个 Unicode 码点。成功返回 201 及 `ticket_id`、`customer_id`、`title`、`status=OPEN`。
- `GET /api/tickets/{ticket_id}`：已创建返回 200；任何未创建的 ID，包括非 UUID 字符串，返回 404 和 `code=NOT_FOUND`。
- 无效类型、空标题、过长标题、未知字段和不合法 JSON 返回 400 和 `code=BAD_REQUEST`。
- 保留 `GET /api/health`。工单只保存在内存，并发创建不覆盖已有工单，重启后清空。不包含数据库、认证、外部通知或前端。

## 在独立目录复跑成品

需要 Java 17、Maven 和 Python 3。确认 Maven 实际使用 Java 17，然后在仓库根目录用 Bash 执行：

```bash
(
  set -eu
  demo="$(mktemp -d)"
  printf '工单样例：%s\n' "$demo"
  cp -R fixtures/springboot/{pom.xml,src,.gitignore} "$demo/"
  cd "$demo"
  mvn -B verify
  python3 -B -m unittest discover -s src/test/python -v
)
```

首次运行可能需要联网获取依赖。遇到失败先区分 Java 版本、私服或依赖下载问题与业务断言错误。确需隔离 Maven 配置时，用 `-s` 单独传入已核对的设置文件路径，使用独立临时缓存，不改全局配置。构建和测试会执行工程代码，先确认来源可信。

历史 macOS 业务试验中，Maven 通过 23 项测试，包括 20 个并发创建后逐一读取；[Python 进程测试](src/test/python/test_ticket_process.py)通过 1 项，启动打包的 JAR，在本机随机端口发送 HTTP 请求，终止并重启进程，确认旧工单消失。这些数字不是当前 DSH 插件的验收结果。20 并发只验证行为，不代表容量或吞吐量；未验证 Windows、生产网关、数据库或部署。

## 从健康接口基线验收插件

另建独立本地 Git 项目，仅按原相对路径复制 `.gitignore`、[构建定义](pom.xml)、[应用配置](src/main/resources/application.properties)、[应用入口](src/main/java/example/tickets/TicketApplication.java)、[健康接口](src/main/java/example/tickets/HealthController.java)和[健康测试](src/test/java/example/tickets/HealthTest.java)。先运行 `mvn -B test`，成功后保存该演示项目的 Git 基线。不要预放工单代码或对应测试。

按[插件说明](../../plugins/dsh/README.md)加载插件，在新项目根目录打开 DSH 极简模式会话，输入：

> 在现有 Spring Boot 服务中实现工单创建和查询。customer_id 为正整数，title 去首尾空白后为 1 至 120 个 Unicode 码点。JSON 使用 snake_case，严格校验字段类型并拒绝未知字段。创建返回 201 和 OPEN，查询成功返回 200，非法输入或不合法 JSON 返回 400 和 BAD_REQUEST，所有未知工单（包括非 UUID）返回 404 和 NOT_FOUND。内存存储，重启清空；20 个并发创建不覆盖。保留健康检查，不增加数据库、认证、通知或前端。添加真实 HTTP 测试，完成 Maven 验证、打包后重启测试和交付。

检查规格与计划是否覆盖 HTTP 契约、并发和重启风险，确认测试真实失败后才实现，并用原验证参数复跑。中断后应恢复同一行动，审查后更改业务文件应阻止用旧结果归档。记录实际协作和审查方式，不能把固定回复或成品代码当作独立审查。更多步骤见[插件回归说明](../../docs/usability.md)。
