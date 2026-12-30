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
- [shared.system.txt](shared.system.txt) 管理角色、任务类型、执行环境和工作流文件等动态内容格式。
- [shared.user.txt](shared.user.txt) 管理消息、附件、本轮请求、澄清问答、交接格式。

## 变量

模板只写普通文字和 `{{变量名}}`。例如 `{{identity}}` 已含姓名和员工 ID，`{{roles}}` 只含角色正文，没有角色指令时显示「无」。角色和工作流标题直接写在场景模板中。可选内容独占一行或一段，空值会省略对应的空行或空段。变量值只替换一次，消息里的花括号和换行原样保留。未知变量或错误语法会报错。

只有 shared 文件按 `@@ 名称` 区分复用的文本片段。场景模板直接写完整正文，包含固定的输出协议和工具说明。MCP 按本轮权限注册，模板不授予调用权限。

| 内容 | 主模板变量 |
| --- | --- |
| 身份与成员 | identity、roles、members |
| 沟通环境 | cwd、conversationId、groupName |
| 任务环境 | taskTitle、taskId、taskType、runId、workspace、runDirectory |
| 经理工作流文件 | workflow |
| 本轮输入 | handover、request、history（单聊省略历史） |

`handover` 位于开头，仅在交接时显示原因及查询参数。【本轮请求】固定在场景模板中，`request` 只包含正文或续接说明，`history` 是最近 20 条未读消息（含更早记录的查询提示）或「无」。不要删除这两个位置或把外部消息移到系统指令中。任务目标、节点职责、分工和纠错反馈按需并入 request。群聊点名排队期间的人类更正归入 history，不消费其独立投递。

## 生效与验证

从源码运行时，每轮开始读取所选场景和共享文件，已经开始的调用保持原样。已安装的 Mac 客户端读取签名包内的文件，修改仓库后需要重新打包安装。手机使用连接的工作空间服务。

在仓库根目录运行 `node --test tests/prompts.test.mjs tests/coordinate.test.mjs tests/communication.test.mjs`。检查员工控制台中的「应用系统指令」与「本轮输入」，确认成员、消息、工具和章节顺序符合预期。
