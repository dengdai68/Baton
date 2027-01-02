# 代码导航

[双版本](../client/desktop-edition.mjs) · [聊天翻页](../web/communication.js) · [自动化详情](../web/automations.mjs)

[点名](../client/contracts/addresses.mjs) · [流程图](../client/flowcharts.mjs)

[点名提示](../server/prompts.mjs)，提交验收和自动化失败见[协调工具](../server/history/coordinate.mjs)。[协调测试](../tests/coordinate.test.mjs)与[空闲巡检测试](../tests/task-patrol.test.mjs)。

[能力检测](../server/runtime/native-capabilities.mjs) · [MCP 与技能](../server/runtime/extensions.mjs) · [模块注册表](../ai/module-registry.json)。

| 模块 | 入口文件 | 负责文档 | 代表测试（tests/） |
| --- | --- | --- | --- |
| HTTP 与共享输入 | [server/index.mjs](../server/index.mjs)、[client/contracts/index.mjs](../client/contracts/index.mjs) | [分层与接口](02-system-architecture.md) | [http-routes](../tests/http-routes.test.mjs)、[api-contracts](../tests/api-contracts.test.mjs) |
| 任务、员工、工作流及[节点状态](../server/store/traces.mjs)、[出口编辑](../web/workflow-editor.mjs)与[工作流图](../web/workflow-graphs.mjs) | [server/store.mjs](../server/store.mjs) | [领域模型](03-domain-model.md) | [task-members](../tests/task-members.test.mjs)、[dispatch-routing](../tests/dispatch-routing.test.mjs) |
| 编排与自动化 | [server/orchestrator.mjs](../server/orchestrator.mjs)、[server/automation-scheduler.mjs](../server/automation-scheduler.mjs) | [协调](03-domain-model.md)、[计划触发](27-automations.md) | [task-parallel](../tests/task-parallel.test.mjs)、[automations](../tests/automations.test.mjs) |
| 持久化与文件 | [server/persistence.mjs](../server/persistence.mjs)、[server/run-files.mjs](../server/run-files.mjs) | [SQLite](07-sqlite-persistence.md)、[文件访问与任务 Markdown 链接](13-local-artifact-rendering.md)、[存储布局](30-storage-layout.md) | [state-journal](../tests/state-journal.test.mjs)、[run-files-security](../tests/run-files-security.test.mjs) |
| 任务用量统计 | [任务用量统计表](../server/persistence.mjs)、[用量聚合](../server/usage.mjs)、[概要显示](../client/usage.mjs) | [SQLite](07-sqlite-persistence.md)、[领域模型](03-domain-model.md) | [usage](../tests/usage.test.mjs) |
| Runtime 自动检查与手动升级 | [更新服务](../server/runtime/updates.mjs)、[设置](../web/settings.mjs) | [更新范围](29-runtime-providers.md#runtime-版本维护) | [更新测试](../tests/runtime-updates.test.mjs) |
| 仓库 Skill | [发现与投影](../server/runtime/repository-skills.mjs)、[命令事件与延迟登记](../server/workspace-hooks.mjs) | [Runtime 能力矩阵](29-runtime-providers.md#任务仓库-skill-与-runtime-能力矩阵) | [repository-skills](../tests/repository-skills.test.mjs) |
| 员工执行与扩展 | [Runtime 适配](../server/runtime/local-cli.mjs)、[Codex 续接](../server/runtime/codex-app-server.mjs)、[结构化结果校验](../server/runtime/structured-result.mjs)、[结束 Hook](../server/runtime/portable-stop-hook.mjs)、[提示词模板](../server/prompt-templates/README.md)、[server/prompts.mjs](../server/prompts.mjs)、[跨运行时交接指引](../server/prompt-templates/shared.user.txt) | [Runtime](08-real-local-agent-runtime.md)、[员工配置](15-employee-runtime-configuration.md)、[提示词](22-prompt-assembly.md) | [runtime-configuration](../tests/runtime-configuration.test.mjs)、[prompts](../tests/prompts.test.mjs) |
| MCP 浏览器授权 | [授权与刷新](../server/runtime/mcp-oauth.mjs)、[GitHub 设备码](../server/runtime/mcp-github.mjs)、[浏览器回执](../server/runtime/mcp-callback.html)、[启动器](../server/runtime/mcp-launcher.mjs) | [运行时配置](15-employee-runtime-configuration.md) | [工具发现](../tests/mcp-tools.test.mjs) |
| 插件与 MCP 市场 | [实例配置](../server/workspace-config.mjs)、 [server/runtime/configuration.mjs](../server/runtime/configuration.mjs)、[市场](../server/runtime/marketplace.mjs)、[本机安装](../server/runtime/local-mcp.mjs) | [Baton 市场清单](15-employee-runtime-configuration.md#baton-市场清单) | [marketplace](../tests/marketplace.test.mjs) |
| 沟通、[点名解析](../client/contracts/addresses.mjs)与员工历史 MCP 查询 | [server/communication.mjs](../server/communication.mjs)、[server/history/index.mjs](../server/history/index.mjs) | [长期沟通](17-communication.md)、[历史可见性](19-agent-history.md) | [communication](../tests/communication.test.mjs)、[history](../tests/history.test.mjs) |
| 工作空间与身份 | [Relay 开启重读地址](../server/relay-account.mjs)、 [server/auth.mjs](../server/auth.mjs)、[server/workspace-http.mjs](../server/workspace-http.mjs)、[relay/server.mjs](../relay/server.mjs) | [控制台认证](14-console-authentication.md)、[工作空间](31-workspace-service.md) | [auth](../tests/auth.test.mjs)、[workspace-service](../tests/workspace-service.test.mjs)、[relay](../tests/relay.test.mjs) |
| 桌面、手机与通知 | [apps/electron/main.mjs](../apps/electron/main.mjs)、[apps/mobile/src/](../apps/mobile/src/)、[server/attention.mjs](../server/attention.mjs) | [桌面宿主](18-electron-client.md)、[桌面通知与手机后台推送](34-push-notifications.md) | [electron](../tests/electron.test.mjs)、[attention-http](../tests/attention-http.test.mjs) |
| 页面、[项目导航](../web/app/projects.mjs)与[控制台弹窗](../web/app/workspace.mjs) | [web/app.js](../web/app.js)、[web/app/](../web/app/)、[web/styles/](../web/styles/)、[web/task-lanes.mjs](../web/task-lanes.mjs) | [设计](06-design-system.md)、[Baton Trace](33-baton-trace.md) | [renderer-startup](../tests/renderer-startup.test.mjs)、[run-timeline](../tests/run-timeline.test.mjs) |
| CLI | [cli/main.mjs](../cli/main.mjs)、[cli/commands.mjs](../cli/commands.mjs) | [命令与授权](21-configuration-cli.md) | [configuration-cli](../tests/configuration-cli.test.mjs)、[cli-help](../tests/cli-help.test.mjs) |

[完整文档索引](README.md)按问题列出专项契约。

[员工详情记忆](../web/app/employee-memory.mjs)由[目录接口](../server/http/routes/directory.mjs)调用[独立管理进程](../server/memory/management.mjs)。员工长期记忆查阅[宿主绑定与工具](../server/memory/README.md)及[生命周期](development/employee-memory-lifecycle.md)。

手机[重连](../apps/mobile/src/workspace/recovery.ts)与[测试](../apps/mobile/tests/recovery.test.ts)、[沟通和协作翻页](../apps/mobile/src/features/messages/history.ts)与[测试](../apps/mobile/tests/history.test.ts)。

手机[草稿](../apps/mobile/src/features/tasks/drafts.ts)、[筛选](../apps/mobile/src/features/tasks/model.ts)、[操作](../apps/mobile/src/features/tasks/controls.ts)。

手机[项目选择器](../apps/mobile/src/features/tasks/project-picker.tsx) 和 [请求参数](../apps/mobile/src/features/tasks/projects.ts)。

baton_task 的恢复执行、提问和协调见[协作命令](../server/store/collaboration.mjs)和[调用桥](../server/history/bridge.mjs)。普通任务的批量用户澄清见[调用桥](../server/history/bridge.mjs)、[MCP 适配器](../server/history/mcp.mjs)及[回归](../tests/ask-user.test.mjs)。

手机崩溃 [crash-log.ts](../apps/mobile/src/workspace/crash-log.ts) →[设备路由](../server/http/routes/account.mjs)，见[工作空间协议](31-workspace-service.md)。

手机消息列表排版见 [Markdown 渲染](../apps/mobile/src/ui/markdown.tsx) 和 [两端验收数据](../apps/mobile/tests/e2e/workspace.mjs)。负责人派工规则见 [系统提示](../server/prompts.mjs)、[经理输出 Schema](../server/orchestrator.mjs) 和 [派工校验](../server/store/dispatch.mjs)。

非交互 CLI 的启动与清理见 [headless-cli](../server/runtime/headless-cli.mjs)，事件与控制台验证见 [协议测试](../tests/headless-runtime.test.mjs) 和 [Trace](33-baton-trace.md)。
