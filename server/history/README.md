# 员工历史查询

任务和群聊通过最终正文 `<mention:员工ID/>` 定向投递，经理派工、成员咨询与完成回报共用这一格式。普通 @姓名、引用和代码示例不唤醒成员。单聊无协调工具。协调文本对模型声明最小长度，Bridge 拒绝纯空白。可恢复执行的经理预先看到节点工具，写入时由 Store 校验实时状态。动作与正文分开处理，历史查询只读取已提交的记录。详见[协调契约](../../docs/03-domain-model.md)。


当前群成员可读取入群前的会话历史，成员名单变动不改写消息的发送时快照。read_conversation 校验归属后直接分页读取保留消息，删除群聊不改变成员的历史读取资格。

员工按需调用 baton_memory.recall，宿主不再自动检索记忆。

动态记忆附在本轮输入末尾，使用与其他章节相同的纯文本标题。

【工具使用】和记忆工具说明由场景系统模板直接提供。历史桥负责实际工具注册与记忆检索。

每轮通过同一个 socket 绑定来源员工。baton_platform 提供 list_employees 和 read_console（本人 conversationId、runId、traceId 三选一）。baton_conversation 提供 list_sessions、read_conversation。baton_task 提供 list_tasks、read_task、read_collaboration，任务内还提供 resume_execution，并按投递职责注册 ask_user、coordinate 和 update_workflow_nodes。coordinate 限经理 submit 与自动化 fail，没有可用动作时不注册。原生配置统一从 historyMcp.servers 生成。详见[参数和分页](../../docs/19-agent-history.md)。

调用桥创建私有 socket 和配置，调用结束后清理。打包版以 Electron 的 Node 模式启动 MCP；Codex 仅向 MCP 子进程转发其启动环境。历史 MCP 为软依赖。

## 任务内查询

任务查询可传 taskId 和 runId，默认当前执行。跨任务只允许查询本人可见的执行，所有写入仍由桥绑定本轮身份。

仅执行中的任务负责人可用 `update_workflow_nodes`。输入 `{nodes:[{nodeId,status}],reason?}`，状态为 pending（未开始）、running（进行中）、completed（已完成）、skipped（已跳过）、blocked（已阻塞）。一次提交一个或多个节点，可附 1–500 字原因。空批次、重复或未知节点、非法状态、额外字段、过期调用整批拒绝。返回 `{nodes:[{nodeId,status}]}`（本次写入），未传节点不变，记录 workflow.nodes_updated 事件。普通成员、单聊和群聊不注册。

- `read_task` 在任务中可不传参数。`nodes` 列出冻结节点的 id、title 和 status。询问进度、派工或提交验收前，查询运行状态、节点进度、各状态投递数、最近验收报告和各成员的当前工作。执行数包含调用者自己，不能据此认定还有其他人在执行。
- `read_collaboration` 在核对原话、回复关系或补齐背景时读取当前运行的公开协作记录。默认最近 10 条，`limit` 为 1–20。每页按时间正序返回，`hasMore` 为真时将 `nextBefore` 作为下一次的 `before`。不返回私聊、控制台或原生会话内容。

场景模板固定说明工具用途。Bridge 在调用前确定工具列表，Store 在写入时复核状态。待验收时直接收到人类消息的普通任务成员和经理可见 ask_user，经理还可见 coordinate。必须恢复执行后才能在同一轮使用。

普通任务通过 `baton_task.ask_user`：`questions` 数组一次最多 5 题，独立单选、多选、自由输入和附件答复。是否允许自填由工具的 MCP Schema 说明，系统提示词不重复这项参数说明。调用桥绑定当前执行，整批答完后原投递才恢复。自动化、不可恢复的答疑和无效执行不注册该工具。

一次 `ask_user` 用 `questions` 批量提交 1 至 5 题。整批只创建一条提问消息，返回共用的 `questionId`、`sequence` 和 `questionCount`。整批答复引用该 ID，原子保存为一条新消息。

待验收时，直接收到人类消息的员工可用 baton_task.resume_execution({reason})，reason 为 1–500 字。按用户明确要求撤回验收并返回 {status:"running",purpose:"manager" 或 "instruction"}，不重复投递。校验任务、收件人、消息来源、投递和运行中 Trace。所有任务轮都能看到此工具。成员间转交、非待验收状态下的调用会被拒绝。单聊与群聊不提供此工具。

历史桥对 STREAM_RUNTIME_IDS 延后生成提示词快照，由适配器在合成最终指令时回调。

## 本机 MCP 市场

bridge.mjs 在调用 Provider 前附上已解析的 localMcpOwner。由角色继承工具的员工同样使用自身身份，历史查询权限保持原规则。
