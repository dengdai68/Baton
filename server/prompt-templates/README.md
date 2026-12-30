# 修改员工提示词

在下表选择一个文件，直接编辑正文。系统模板写稳定的行为要求，用户模板组织本轮消息、历史和任务上下文。

| 场景 | 应用系统指令 | 本轮输入 |
| --- | --- | --- |
| 单聊 | [direct.system.txt](direct.system.txt) | [direct.user.txt](direct.user.txt) |
| 群聊 | [group.system.txt](group.system.txt) | [group.user.txt](group.user.txt) |
| 任务 Leader | [leader.system.txt](leader.system.txt) | [leader.user.txt](leader.user.txt) |
| 任务普通成员 | [member.system.txt](member.system.txt) | [member.user.txt](member.user.txt) |

任务按当前运行的经理 ID 选择模板，自动化复用任务模板。名称或角色名不会改变场景和权限。

## 怎么改

- 只调整经理分工，编辑 leader.system.txt 的【当前指令】。
- 只调整群聊中历史与本轮请求的顺序，编辑 group.user.txt，连同标题和变量一起移动。
- 每份系统模板直接写出本场景的规则、点名协议（单聊除外）和工具说明。改群聊点名只编辑 group.system.txt。若三个场景都要改，分别修改群聊、经理和成员的【输出协议】。
- [shared.system.txt](shared.system.txt) 仅保留绑定角色的逐条格式、空群名和历史摘要指令。
- 调整消息、附件、长文本引用、澄清问答、交接和记忆格式，编辑 [shared.user.txt](shared.user.txt)。`@@ 名称` 是共享片段的分隔行，不会发给模型。请保留片段名称。

## 工具说明

每份系统模板末尾的 `@@ tools` 是分隔行，不发送给模型。请保留这一行，分隔行后面的内容会在工具权限确定后一次加入。按类型写明何时使用哪组工具，每类一行。仅在恢复执行、向人类提问等需要明确操作时点出具体方法。

- 行首的 `{{?memoryEnabled}}` 只控制这一行记忆说明。历史引用要求始终显示。
- 任务中的 `{{?askUser}}` 和 `{{?resume}}` 各控制一行，分别对应本轮能否向人类提问、恢复执行。
- 经理收到普通咨询时可能没有协调权限，`{{?manager}}` 只在本轮授权协调时显示相应说明。

## 占位符

- `{{identity}}` 直接填入「员工姓名」（员工 ID），`{{roles}}` 填入员工自身指令和绑定角色。替换只进行一次。
- `{{?roles}}【角色指令】` 表示有角色内容才显示这一行。
- 条件单独占段首一行时控制这一段，直到下一个空行。例如 `{{?canMention}}` 决定本轮是否显示任务点名协议。请保持条件和受控内容之间没有空行。
- `{{?resume:恢复执行后，}}` 表示仅在可恢复执行时插入这一小段文字。
- 变量名区分大小写。未知变量、错误的占位符或找不到的片段会使本轮组装失败。模板不支持执行代码或从工作目录包含文件。
- 变量由 [prompts.mjs](../prompts.mjs) 提供。新增数据源、改权限、改未读窗口或改变唤醒行为仍需修改代码及测试。文字不能授予工具权限。

| 用途 | 变量 |
| --- | --- |
| 身份、角色 | identity、roles |
| 工具和协议条件 | memoryEnabled、askUser、canMention、acceptance、resume、manager、canFail |
| 环境 | cwd、conversationId（沟通）、groupName（群聊）、members（群聊和任务的成员 JSON） |
| 任务 | taskTitle、taskId、runId、workspace、separateCwd、repositories、binding、automation |
| 经理 | acceptanceInquiry、ordinaryTurn、humanAcceptance、hasWorkflow、workflowPath、leader |
| 本轮资料 | handover、request、memory（仅用户模板）、received、history 和 earlier（单聊不提供） |
| 沟通续接与更正 | messageNumber、replyNumber、laterHuman（仅群聊，点名后到达的可见人类消息） |
| 任务增量 | routingError、goal、responsibility、assignments、hasRequest、purpose、mode、nodeId、lastError、retry、patrol、defaultRequest |

`request` 是已格式化的本轮消息，`history` 是带引用边界的最近 20 条未读消息或「无」。不要删除这两个位置或把外部消息移到系统指令中。工具权限、经理工作流操作和记忆检索结果在最终投递前填入。快照隐藏引用的长期记忆。

## 生效与验证

从源码运行时，每轮开始读取所选场景和共享文件，已经开始的调用保持原样。已安装的 Mac 客户端读取签名包内的文件，修改仓库后需要重新打包安装。手机使用连接的工作空间服务。

在仓库根目录运行 `node --test tests/prompts.test.mjs tests/coordinate.test.mjs tests/communication.test.mjs`。检查员工控制台中的「应用系统指令」与「本轮输入」，确认成员、消息、工具和章节顺序符合预期。
