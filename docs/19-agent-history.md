# 员工历史查询

每次 Runtime 调用自动注册只读的 `baton_history`。身份由调用桥绑定，任务中的冻结成员映射回来源员工。两个入口均只返回目录元数据。

| 工具 | 返回范围 | 查看详情 |
| --- | --- | --- |
| `list_tasks` | 本人担任经理或成员的任务，包含草稿、历史执行；每个任务一行 | `baton tasks get TASK_ID`，`baton tasks collaboration TASK_ID --run RUN_ID` |
| `list_sessions` | 本人私聊、当前所属群聊及保留本人会话记录的群聊 | `baton communications get CONVERSATION_ID` |

结果含 CLI 用法，按最近更新时间排序。传入 `page`（从 1 开始）和 `limit`（默认 20，最多 100），依据 `hasMore` 翻页。CLI 使用现有客户端认证。员工长期记忆通过独立的 `baton_memory` 管理。

调用桥创建私有 socket 和配置，调用结束后清理。打包版以 Electron 的 Node 模式启动 MCP；Codex 仅向 MCP 子进程转发其启动环境。历史 MCP 为软依赖。

### 从员工详情维护记忆

在员工目录打开「记忆」，可查看该员工的通用记忆，以及限定任务和会话的有效记忆。用户可以查找、修改正文和确认删除。修改立即影响之后的检索，不能撤回已经发给模型的内容。历史工具和执行时的 MCP 仍按原范围读取，员工不能借此列举其他任务或员工的记忆。命令行用法见[管理员工记忆](21-configuration-cli.md#管理员工记忆)。
