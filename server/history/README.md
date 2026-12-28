# 员工历史查询

当前群成员可读取入群前的会话历史，成员名单变动不改写消息的发送时快照。read_conversation 校验归属后直接分页读取保留消息，删除群聊不改变成员的历史读取资格。

注入的长期记忆标记为历史参考资料，按条保留记忆编号与可用来源，使用与交接记录相同的引用边界。

动态记忆附在本轮输入末尾，使用与其他章节相同的纯文本标题。

历史桥把可用的记忆、任务和历史工具说明合并在末尾的【工具使用】段。

每次 Runtime 调用自动注册 `baton_history`，历史查询均只读。身份由调用桥绑定，任务中的冻结成员映射回来源员工。共六个通用工具。

| 工具 | 返回范围 | 查看详情 |
| --- | --- | --- |
| `list_tasks` | 本人担任经理或成员的任务，包含草稿、历史执行；每个任务一行 | `read_task` 传 taskId，可选 runId，返回目标及本人参与的执行记录 |
| `list_sessions` | 本人私聊、当前所属群聊及保留本人会话记录的群聊 | `read_conversation` 传 conversationId，限本人私聊与当前所属群 |

目录返回 detailTool，按最近更新时间排序。传入 `page`（从 1 开始）和 `limit`（默认 20，最多 100），依据 `hasMore` 翻页。两个详情工具默认最近 10 条，最多 20 条，使用 nextBefore 作为 before 回查。list_employees 按 query 查询员工目录。read_console 传 runId 或 conversationId，只能回顾本人执行，使用 nextCursor 作为 cursor 翻页。员工长期记忆通过独立的 `baton_memory` 管理。

调用桥创建私有 socket 和配置，调用结束后清理。打包版以 Electron 的 Node 模式启动 MCP；Codex 仅向 MCP 子进程转发其启动环境。历史 MCP 为软依赖。

## 任务内查询

只有任务执行调用额外注册以下只读工具。桥接进程绑定当前任务、Run 和员工，调用方不能改传其他任务或成员。私聊、群聊仍只提供上面的六个通用工具。

仅执行中的任务负责人可用 `update_workflow_nodes`。输入 `{nodes:[{nodeId,status}],reason?}`，状态为 pending（未开始）、running（进行中）、completed（已完成）、skipped（已跳过）、blocked（已阻塞）。一次提交一个或多个节点，可附 1–500 字原因。空批次、重复或未知节点、非法状态、额外字段、过期调用整批拒绝。返回 `{nodes:[{nodeId,status}]}`（本次写入），未传节点不变，记录 workflow.nodes_updated 事件。普通成员、单聊和群聊不注册。

- `current_task` 不传参数。`nodes` 列出冻结节点的 id、title 和 status。询问进度、派工、等待或提交验收前，查询运行状态、节点进度、各状态投递数、最近验收报告和各成员的当前工作。执行数包含调用者自己，不能据此认定还有其他人在执行。
- `current_collaboration` 在核对原话、回复关系或补齐背景时读取当前运行的公开协作记录。默认最近 10 条，`limit` 为 1–20。每页按时间正序返回，`hasMore` 为真时将 `nextBefore` 作为下一次的 `before`。不返回私聊、控制台或原生会话内容。

Bridge 将可用工具按记忆、任务和平台分组，说明每个工具的名称与用途。经理的节点更新说明插入组装器指定的工作流末尾，调用前移除位置字段。

普通任务的有效业务投递另注册 `baton_interaction.ask_user`：`questions` 数组一次最多 5 题，独立单选、多选、自由输入和附件答复。是否允许自填由工具的 MCP Schema 说明，系统提示词不重复这项参数说明。调用桥绑定当前执行，整批答完后原投递才恢复。自动化、只读答疑和无效执行不注册该工具，提示词也不出现其用法。

一次 `ask_user` 用 `questions` 批量提交 1 至 5 题。整批只创建一条提问消息，返回共用的 `questionId`、`sequence` 和 `questionCount`。整批答复引用该 ID，原子保存为一条新消息。
