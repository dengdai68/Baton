# 员工历史查询

当前群成员可查入群前的本群消息。群聊删除后，按保留的成员名单检查读取资格，名单外的员工不能凭会话 ID 读取消息。使用 read_conversation 按 sequence 定位消息，传 limit=20 和上一页的 nextBefore 作为 before。

交接记录和长期记忆以带边界的参考文字呈现，记忆保留编号及可用的运行、执行记录和执行键。引用不会变成本轮待办。

召回的长期记忆在本轮输入末尾单独分章，快照仍只记录引用占位。

应用系统指令末尾的【工具使用】段按调用范围列出工具说明，历史原文仍作为参考资料处理。

每次 Runtime 调用自动注册 `baton_history`，历史查询均只读。身份由调用桥绑定，任务中的冻结成员映射回来源员工。共六个通用工具。

| 工具 | 返回范围 | 查看详情 |
| --- | --- | --- |
| `list_tasks` | 本人担任经理或成员的任务，包含草稿、历史执行；每个任务一行 | `read_task` 传 taskId，可选 runId，返回目标及本人参与的执行记录 |
| `list_sessions` | 本人私聊、当前所属群聊及保留本人会话记录的群聊 | `read_conversation` 传 conversationId，限本人私聊与当前所属群 |

目录返回 detailTool，按最近更新时间排序。传入 `page`（从 1 开始）和 `limit`（默认 20，最多 100），依据 `hasMore` 翻页。两个详情工具默认最近 10 条，最多 20 条，使用 nextBefore 作为 before 回查。list_employees 按 query 查询员工目录。read_console 传 runId 或 conversationId，只能回顾本人执行，使用 nextCursor 作为 cursor 翻页。员工长期记忆通过独立的 `baton_memory` 管理。

调用桥创建私有 socket 和配置，调用结束后清理。打包版以 Electron 的 Node 模式启动 MCP；Codex 仅向 MCP 子进程转发其启动环境。历史 MCP 为软依赖。

### 从员工详情维护记忆

在员工目录打开「记忆」，可查看该员工的通用记忆，以及限定任务和会话的有效记忆。用户可以查找、修改正文和确认删除。修改立即影响之后的检索，不能撤回已经发给模型的内容。历史工具和执行时的 MCP 仍按原范围读取，员工不能借此列举其他任务或员工的记忆。命令行用法见[管理员工记忆](21-configuration-cli.md#管理员工记忆)。

## 任务内查询

只有任务执行调用额外注册以下只读工具。桥接进程绑定当前任务、Run 和员工，调用方不能改传其他任务或成员。私聊、群聊仍只提供上面的六个通用工具。

仅执行中的任务负责人可用 `update_workflow_nodes`。输入 `{nodes:[{nodeId,status}],reason?}`，状态为 pending（未开始）、running（进行中）、completed（已完成）、skipped（已跳过）、blocked（已阻塞）。一次提交一个或多个节点，可附 1–500 字原因。空批次、重复或未知节点、非法状态、额外字段、过期调用整批拒绝。返回 `{nodes:[{nodeId,status}]}`（本次写入），未传节点不变，记录 workflow.nodes_updated 事件。普通成员、单聊和群聊不注册。

- `current_task` 不传参数。`nodes` 列出冻结节点的 id、title 和 status。询问进度、派工、等待或提交验收前，查询运行状态、节点进度、各状态投递数、最近验收报告和各成员的当前工作。执行数包含调用者自己，不能据此认定还有其他人在执行。
- `current_collaboration` 在核对原话、回复关系或补齐背景时读取当前运行的公开协作记录。默认最近 10 条，`limit` 为 1–20。每页按时间正序返回，`hasMore` 为真时将 `nextBefore` 作为下一次的 `before`。不返回私聊、控制台或原生会话内容。

系统指令按可用性列出记忆工具、任务工具和平台工具的具体名称与用途。仅有节点更新权限的经理在【工作流】中收到 update_workflow_nodes 说明。

普通任务澄清通过 `baton_interaction.ask_user` 记录为公开协作消息，而不是私有执行日志。`current_collaboration` 可读取问题与答案；只读历史工具仍由 `baton_history` 提供。自动化、只读答疑和无效执行既不注册该工具，也不收到其提示词。
