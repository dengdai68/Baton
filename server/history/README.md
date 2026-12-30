# 员工历史查询

任务和群聊通过最终正文 `<mention:员工ID/>` 定向投递，经理派工、成员咨询与完成回报共用这一格式。普通 @姓名、引用和代码示例不唤醒成员。单聊无协调工具。协调文本对模型声明最小长度，Bridge 拒绝纯空白。可恢复执行的经理预先看到节点工具，写入时由 Store 校验实时状态。动作与正文分开处理，历史查询只读取已提交的记录。详见[协调契约](../../docs/03-domain-model.md)。


当前群成员可读取入群前的会话历史，成员名单变动不改写消息的发送时快照。read_conversation 校验归属后直接分页读取保留消息，删除群聊不改变成员的历史读取资格。

注入的长期记忆标记为历史参考资料，按条保留记忆编号与可用来源，使用与交接记录相同的引用边界。

动态记忆附在本轮输入末尾，使用与其他章节相同的纯文本标题。

历史桥把可用的记忆、任务和历史工具说明合并在末尾的【工具使用】段。

每轮通过同一个 socket 绑定来源员工。baton_platform 提供 list_employees 和 read_console（本人 conversationId、runId、traceId 三选一）。baton_conversation 提供 list_sessions、read_conversation。baton_task 提供 list_tasks、read_task、read_collaboration，按权限加入控制工具。baton_team 只注册本轮允许的任务协调和提问。原生配置统一从 historyMcp.servers 生成。详见[参数和分页](../../docs/19-agent-history.md)。

调用桥创建私有 socket 和配置，调用结束后清理。打包版以 Electron 的 Node 模式启动 MCP；Codex 仅向 MCP 子进程转发其启动环境。历史 MCP 为软依赖。

## 任务内查询

任务查询可传 taskId 和 runId，默认当前执行。跨任务只允许查询本人可见的执行，所有写入仍由桥绑定本轮身份。

仅执行中的任务负责人可用 `update_workflow_nodes`。输入 `{nodes:[{nodeId,status}],reason?}`，状态为 pending（未开始）、running（进行中）、completed（已完成）、skipped（已跳过）、blocked（已阻塞）。一次提交一个或多个节点，可附 1–500 字原因。空批次、重复或未知节点、非法状态、额外字段、过期调用整批拒绝。返回 `{nodes:[{nodeId,status}]}`（本次写入），未传节点不变，记录 workflow.nodes_updated 事件。普通成员、单聊和群聊不注册。

- `read_task` 在任务中可不传参数。`nodes` 列出冻结节点的 id、title 和 status。询问进度、派工、等待或提交验收前，查询运行状态、节点进度、各状态投递数、最近验收报告和各成员的当前工作。执行数包含调用者自己，不能据此认定还有其他人在执行。
- `read_collaboration` 在核对原话、回复关系或补齐背景时读取当前运行的公开协作记录。默认最近 10 条，`limit` 为 1–20。每页按时间正序返回，`hasMore` 为真时将 `nextBefore` 作为下一次的 `before`。不返回私聊、控制台或原生会话内容。

Bridge 确定本轮可用工具、角色权限和记忆检索结果后调用 finishPrompts。群聊与任务共用 server/prompt-templates/shared.system.txt 中的点名规则；工具说明、等待与验收、工作流更新按权限渲染。记忆只填入本轮输入，快照继续隐藏记忆原文。模板对象不传给 Runtime。

普通任务的有效业务投递另注册 `baton_team.ask_user`：`questions` 数组一次最多 5 题，独立单选、多选、自由输入和附件答复。是否允许自填由工具的 MCP Schema 说明，系统提示词不重复这项参数说明。调用桥绑定当前执行，整批答完后原投递才恢复。自动化、只读答疑和无效执行不注册该工具，提示词也不出现其用法。

一次 `ask_user` 用 `questions` 批量提交 1 至 5 题。整批只创建一条提问消息，返回共用的 `questionId`、`sequence` 和 `questionCount`。整批答复引用该 ID，原子保存为一条新消息。

待验收时，直接收到人类消息的员工可用 baton_task.resume_execution({reason})，reason 为 1–500 字。按用户明确要求撤回验收并返回 {status:"running",purpose:"manager" 或 "instruction"}，不重复投递。校验任务、收件人、消息来源、投递和运行中 Trace。成员间转交和咨询不提供此工具。
