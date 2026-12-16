# 文档索引

[首次使用](quickstart.md)从安装走到第一次文件交付。[产品规格](01-product-requirements.md)按模块介绍用户能完成的工作。
开发时用[模块地图](00-ai-map.md)定位代码与测试。下表按问题列出负责契约的文档，版本变化查[变更记录](../CHANGELOG.md)。

| 要查的问题 | 负责文档 |
| --- | --- |
| 请求如何校验、状态由谁推进 | [系统分层与 API 输入](02-system-architecture.md)、[领域模型与协调](03-domain-model.md) |
| 页面、图表与执行记录如何呈现 | [设计系统](06-design-system.md)、[本地图形](12-local-diagram-rendering.md)、[Baton Trace](33-baton-trace.md) |
| 状态、文件与索引存在哪里 | [SQLite 事务](07-sqlite-persistence.md)、[文件与差异](13-local-artifact-rendering.md)、[存储布局与清理](30-storage-layout.md) |
| 员工如何执行、加载配置与扩展 | [本机执行](08-real-local-agent-runtime.md)、[员工私有配置](15-employee-runtime-configuration.md)、[插件兼容](26-runtime-plugin-compatibility.md) |
| 如何组装提示、适配原生 CLI | [提示词](22-prompt-assembly.md)、[DeepSeek Harness](25-dsh-runtime.md)、[Provider 协议](29-runtime-providers.md) |
| 谁能登录、读消息和查历史 | [控制台认证](14-console-authentication.md)、[长期沟通](17-communication.md)、[员工历史](19-agent-history.md) |
| 客户端怎样接入与更新 | [Electron 宿主](18-electron-client.md)、[CLI](21-configuration-cli.md)、[独立客户端边界](23-desktop-extraction.md)、[桌面更新](24-desktop-updates.md) |
| 如何调度、分页和控制开销 | [自动化](27-automations.md)、[性能与资源预算](28-performance-architecture.md) |
| 如何从其他设备连接并接收提醒 | [工作空间服务](31-workspace-service.md)、[常驻服务](32-resident-service.md)、[通知](34-push-notifications.md) |

[macOS 长期目标使用与运行边界](35-missions.md)

[长期目标系统设计提案](development/mission-system-design.md) · [目标概览与共享文件](development/mission-walkthrough.html) · [团队分工](development/mission-walkthrough.html#owners) · [团队运行过程](development/mission-process.html)（模拟数据，尚未上线）

[演示素材目录](media/README.md)说明首页与教程所用的截图和动图。[贡献指南](../CONTRIBUTING.md)说明如何维护各层文档。
