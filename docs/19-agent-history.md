# 员工历史查询

任务和群聊通过最终正文 `<mention:员工ID/>` 定向投递，经理派工、成员咨询与完成回报共用这一格式。普通 @姓名、引用和代码示例不唤醒成员。单聊无协调工具。动作与正文分开处理，历史查询只读取已提交的记录。详见[协调契约](03-domain-model.md)。


当前群成员可查入群前的本群消息。群聊删除后，按保留的成员名单检查读取资格，名单外的员工不能凭会话 ID 读取消息。使用 read_conversation 按 sequence 定位消息，传 limit=20 和上一页的 nextBefore 作为 before。

交接记录和长期记忆以带边界的参考文字呈现，记忆保留编号及可用的运行、执行记录和执行键。引用不会变成本轮待办。

长期记忆由员工通过 baton_memory.recall 按需查询，不自动追加到提示词。

应用系统指令末尾的【工具使用】段按调用范围列出工具说明，历史原文仍作为参考资料处理。

## MCP 分工

每轮调用通过同一私有桥绑定本人身份。替换旧服务名后需重启客户端重新生成调用配置，外部配置须同步更新。无需重置历史数据。

- baton_platform 提供 list_employees 与 read_console。控制台只查本人，conversationId（沟通）、runId（任务本次执行）、traceId（单次任务调用）必选其一。from 默认 latest，可选 start。limit 默认 20，最多 100，使用 nextCursor 继续同一查询。Run 首页附最近 30 次本人执行概览。沟通按 deliveryId 和 attempt 标识调用。
- baton_conversation 提供 list_sessions、read_conversation，沟通内默认当前会话，其他场景需传 conversationId。群聊点名由最终正文触发，规则在【输出协议】的点名规则中说明，不列入【工具使用】。
- baton_task 提供 list_tasks、read_task（目标和执行状态）、read_collaboration（公开协作记录）。任务内默认当前 taskId 和 runId，其他场景必须指定 taskId。跨任务未指定 runId 时取本人最近参与且可见的执行。仅被分配且没有可见执行时返回任务基本信息或空记录。会话和协作记录默认 10 条，最多 20 条，用 nextBefore 作为 before。
- baton_task 在任务轮始终提供 resume_execution。普通任务执行轮中，成员和经理可用 ask_user，经理还可用 coordinate 的 submit。自动化成员可用 coordinate 的 fail，经理还可 submit。fail 必须传非空 reason，submit 只传 action。baton_memory 的权限与接口不变。

### 从员工详情维护记忆

在员工目录打开「记忆」，可查看该员工的通用记忆，以及限定任务和会话的有效记忆。用户可以查找、修改正文和确认删除。修改立即影响之后的检索，不能撤回已经发给模型的内容。历史工具和执行时的 MCP 仍按原范围读取，员工不能借此列举其他任务或员工的记忆。命令行用法见[管理员工记忆](21-configuration-cli.md#管理员工记忆)。

## 任务内查询

任务查询可传 taskId 和 runId，默认当前执行。跨任务只允许查询本人可见的执行，所有写入仍由桥绑定本轮身份。

可恢复执行的经理在待验收答疑轮也能看到节点更新工具，但必须先成功调用 resume_execution，才可在同轮写入。仅执行中的任务负责人可用 `update_workflow_nodes`。输入 `{nodes:[{nodeId,status}],reason?}`，状态为 pending（未开始）、running（进行中）、completed（已完成）、skipped（已跳过）、blocked（已阻塞）。一次提交一个或多个节点，可附 1–500 字原因。空批次、重复或未知节点、非法状态、额外字段、过期调用整批拒绝。返回 `{nodes:[{nodeId,status}]}`（本次写入），未传节点不变，记录 workflow.nodes_updated 事件。普通成员、单聊和群聊不注册。

- `read_task` 在任务中可不传参数。`nodes` 列出冻结节点的 id、title 和 status。询问进度、派工或提交验收前，查询运行状态、节点进度、各状态投递数、最近验收报告和各成员的当前工作。执行数包含调用者自己，不能据此认定还有其他人在执行。
- `read_collaboration` 在核对原话、回复关系或补齐背景时读取当前运行的公开协作记录。默认最近 10 条，`limit` 为 1–20。每页按时间正序返回，`hasMore` 为真时将 `nextBefore` 作为下一次的 `before`。不返回私聊、控制台或原生会话内容。

四个场景的系统模板固定说明记忆工具的用途。记忆服务未绑定时仍有说明，实际不注册 baton_memory，也不注入记忆。经理模板固定说明工作流更新，实际操作须具备对应权限。

普通任务澄清通过 `baton_task.ask_user` 记录为公开协作消息，而不是私有执行日志。`read_collaboration` 可读取问题与答案。自动化、不可恢复的答疑和无效执行不注册该工具。普通任务待验收时，直接收到人类消息的成员和经理预先可见 ask_user，经理还可见 coordinate。恢复执行后即可在同一轮使用，恢复前调用会被拒绝。

待验收的直接人类答疑投递可用 baton_task.resume_execution({reason}) 继续工作，入口和权限见 [MCP 工具](../server/history/README.md)。

五种 headless CLI 均在生成本轮指令与 Skill 索引后记录提示词，复用当前员工的历史 MCP 作用域与会话绑定。

## 本机 MCP 市场

调用桥在解析员工后，将源员工 ID 传入本机 MCP 启动流程。身份目录不会从模型入参或对话内容选择，探测工具使用单独的临时身份标识 probe。
