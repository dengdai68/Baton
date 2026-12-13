# Baton Trace v1

Baton 用同一份记录描述任务中发生的事。每条记录都有协议版本、Baton 定义的事件类型和来源引用。控制台展示执行证据，协作记录展示人和成员之间的消息，泳道按时间排列消息、执行区间、文件快照和运行状态。同一来源在不同界面有相同的身份，可以准确地跳回原文或执行。

## 事件与引用

公共契约在 `client/baton-trace.mjs`。元数据为 `{version: 1, kind, ref: {source, id}}`。引用指向已保存的实体，结合 Run 或沟通会话范围解析。时间线行另带稳定行 ID 和发生时间。一次 Trace 可以有开始与结束两行，两行引用同一个执行 ID。分页、断线重连、回放和切换语言都保留引用。无实际引用的操作不生成跳转链接。

| 来源 | 记录与语义 |
| --- | --- |
| Message 与 Dispatch | 由消息类型、实际投递来源、接收者和投递用途区分派工、指令、交接、咨询、答复与普通消息。经理的 `handoff` 关联发给该成员的 `node` 投递表示派工。定向交接可以产生 `instruction` 投递。答复通过 `replyToMessageId` 回到原问题。 |
| Trace | 开始、结束、状态、执行人及该轮起始消息。发送者写消息的执行和接收者随后开始的执行分别保留。消息创建、执行开始和执行结束各用自己的时间。 |
| Artifact | 按执行登记的不可变快照，保存版本、路径、执行人和登记时间。并行修改共享目录时，执行人仅表示快照归属。同一轮内多次写入可能只登记一次。历史版本按 Artifact ID 读取，差异须有可比较的内容。 |
| Run 与 Runtime 事件 | 运行、等待、失败、恢复和验收取自领域事实。适配器只能产生执行证据；协调协议由 Store 解释。原生流和工具输出不能创建派工、咨询、验收或已读回执。 |

## Runtime 适配

任务事件 ref.source 为 event，沟通为 communicationEvent。ref.id 指向已持久化的事件，traceId 或投递 ID 与尝试号标识调用。
原生会话只在确认后绑定到 providerSessionId。读取 auditVersion:2 记录时，仅从语义明确的展示字段投影引用，保留原始数据库与文件。

| Runtime 事件种类 | 已记录的事实 |
| --- | --- |
| runtime_session、runtime_status | 原生会话连接、初始化与状态 |
| runtime_output、runtime_thinking | 正文或公开思考 |
| runtime_tool_started、runtime_tool_completed、runtime_tool_failed | 工具调用和对应结果 |
| runtime_retry、runtime_error | 原生重试和失败诊断 |

Claude Code、Codex、DeepSeek Harness 及六个 portable Runtime 在适配层解析各自的会话信号、公开输出、工具调用与结果、错误、重试和状态，映射到版本化的 Baton 事件。执行与沟通各自保留内部会话隔离。执行明细通过受认证的控制台内容接口读取，遵循现有脱敏与输出边界。时间线和协作列表不传输原始 Provider JSON、系统提示或工具参数。未保存的事件与逐消息已读时间保持未知。

## 读取和操作

泳道文件和 CLI 的产物列表共用可见快照 ID；同一路径的不同版本可以分别打开。版本身份见[领域模型](03-domain-model.md)。

认证后的 `GET /api/runs/:id/timeline` 返回 `items`、`hasMore`、`nextBefore`。默认查询最近一页，页内按时间升序。用 `before` 读更早的记录，用 `at` 定位包含指定行的页面；相同时间用稳定的来源 ID 排序。默认页展示任务事实；显式传 `runtime=1` 可加入按白名单公开的执行事件，再用相同事件引用打开控制台明细。泳道把同一 Trace 的开始与正常结束画成执行人泳道上的激活条，起止落在各自时间之前最近的一行；失败的结束保留为单独一行，行 ID 不变。客户端连接现有工作区事件流，按 ID 更新。回放仅移动本地播放位置，收到实时更新仍以 Store 为准。

CLI 通过 `baton tasks timeline TASK_ID` 读取同一接口。用户回复时携带所选问题的原消息 ID，失败恢复资格由当前投递决定，普通任务的最终完成由正式客户端的验收确认操作发起。

泳道按游标读取指定数量的事实，并通过 `hasMore` 判断是否继续。验收记录通过 Trace 关联经理消息；文件快照通过自身 ID 单独查看。

Codex 的空 reasoning 生命周期记录保留在审计历史中，控制台跳过没有正文引用的条目。

普通任务的协作记录将 Task 创建事实投影为 task_created，引用源为 task，显示创建时间、任务描述和负责经理。它占用最早一页的一条记录；自动化执行没有人类创建行。

按 Trace ID 手动终止后，该次执行状态为 `cancelled`。协作回复与被终止的调用关联。
多人任务指令通过共同的 sourceMessageId 关联多份投递，各员工的执行使用各自的 Trace。
