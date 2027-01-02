# CLI 指南

员工在群聊和任务中用最终正文的 `<mention:员工ID/>` 定向唤醒其他成员。CLI 代表人类发言，定向消息仍传任务 recipientAgentId / recipientAgentIds 或群聊 mentionAgentIds。需要显示标签时，在 content 对应位置写同一 ID 的标签。原文查询保留标签，不自动补写。


任务协作查询中的消息带有 Run 内从 1 开始的 sequence。用户发送指令的命令和默认接收者保持不变。

communications get 返回会话内稳定的 sequence，从 1 开始。每页 20 条，由新到旧，--page 2 读取上一页。员工点名仅按结构化成员 ID 投递。

CLI 命令和 HTTP 路由按同一资源契约定位非法输入。HTTP 400 的 `error` 等于 CLI 中文错误消息，`field` 是 `input` 或 `query` 开头的路径。CLI 的退出码、恢复提示和 JSON 错误封装仍可用于脚本。

字段说明、请求体与查询参数的来源是 `client/contracts/`。使用 `baton schema <资源> [操作]` 查看字段和模板，加 `--json` 可读取机器目录。
CLI 的命令说明和示例在 `cli/commands/`。离线输出的逐字基线在 `tests/fixtures/cli-help/`，包括用量、自动重试、存储、通知和认证帮助。设计见 [API 契约 ADR](02-system-architecture.md#api-契约adr)。

## 安装与连接

桌面「设置 → CLI」可安装用户级命令。源码运行 `npm run cli -- help`。

```bash
baton auth login --username admin
baton auth status
baton teams list
baton agents create --help
baton schema agents --json
```

TTY 隐藏输入密码；脚本使用显式 `--password-stdin`。没有密码命令行参数。独立会话私有保存，凭据期限见[认证契约](14-console-authentication.md#持久会话)；不读取浏览器 Cookie、数据库或全局 Provider 凭据。`auth logout` 撤销本 CLI 会话。

独立 CLI 登录将访问和刷新 Cookie 一并保存在原有私有会话文件中。Server 每三天按使用换发访问凭据，90 天截止后需要重新登录。桌面委托随父会话失效。命令、参数与公开输出沿用现有契约。

## App 与 CLI 共用业务接口

CLI 只调用桌面现有的受认证 HTTP 接口；Store、Orchestrator、Run Files 继续拥有状态、恢复资格、路径和文件规则。人类最终确认完成仍仅在客户端。没有新的数据库访问、Provider 调用入口或批量操作协议。

| 能力 | CLI | 桌面共用接口 |
| --- | --- | --- |
| 暂停、继续、立即重试 | `tasks pause/resume/retry-now TASK_ID [--run ID]` | `POST /api/runs/:id/pause\|resume\|retry-now` |
| 原失败投递恢复 | `tasks retry-failed-node TASK_ID --file node.json`（`workflowNodeId`）；`retry-orchestration` | `POST /api/runs/:id/retry-failed-node\|retry-orchestration` |
| 归档与恢复归档 | `tasks archive/unarchive TASK_ID` | `POST /api/tasks/:id/archive\|unarchive` |
| 脱敏控制台 | `tasks console TASK_ID --agent ID [--before ID \| --follow]`；`communications console ID [--agent ID]` | `GET /api/runs/:id/console`、`/api/communications/:id/console` |
| 按需读取执行正文 | `tasks/communications console-content ID --event EVENT_ID` | 对应 `GET .../console-content/:eventId` |
| 当前工作目录 | `tasks files ID [--path DIR] [--offset N]`、`file ID --path FILE`、`download ID --path FILE --output LOCAL` | `GET .../working-directory`、`.../working-directory/content`。HTML/HTM 单文件最多 10 MiB；超限用 `download`。 |
| 交付快照 | `tasks artifact ID --artifact ARTIFACT_ID [--output LOCAL]` | `GET .../artifacts/:id/content\|raw` |
| 变更与差异 | `tasks changes ID`、`tasks diff ID [--path FILE] [--full]` | `GET .../working-directory/changes\|diff` |
| 附件下载 | `tasks/communications attachment ID --attachment ID --output LOCAL` | 对应 `GET .../attachments/:attachmentId` |
| 长期私聊及群聊 | `communications list/get/create/update/delete/message/read/retry` | 现有 `/api/communications` 路由 |

工作目录、控制台和恢复命令可用 `--run` 精确指定同任务执行，默认最新 Run；归档操作属于 Task。恢复沿用原成员会话与记录，不创建替代任务。失败/不确定写入不自动重发。下载流式保存原始字节，目的文件必须不存在；断线清理未完成文件，不输出二进制到终端。

普通命令 `--json` 输出单个 `{ok,data}` 或 `{ok:false,error}`；`console --follow --json` 输出逐行 envelope，每个增量一行。任务控制台的 --agent 使用 tasks progress 返回的 Run 参与者 ID；任务经理拥有独立的 Run 标识，不能直接使用目录员工 ID。初始读取最近100条，随后每2秒沿现有 before 游标补齐新增事件；跨页突增不跳过，已有事件不重复输出。Ctrl+C 停止读取，CLI 退出130；认证/读取失败明确结束，不自动切换实例或无限重试。`--follow` 与 `--before` 互斥。

沟通 create 输入：私聊 `{kind:"agent",targetId:"员工ID"}` 复用长期私聊；群聊 `{kind:"group",memberAgentIds:["员工ID"],name:"可选名称"}` 每次新建独立会话。update 部分更新群名称或完整成员数组，`[]` 清空；私聊不能编辑/删除，群聊正在回复时不能删除，均由 Store 拒绝。get 默认读取最新 20 条消息及其投递状态、最新在前，`--page N` 向更早翻页，`--all` 读取全部，输出含 `page`/`pageSize`/`hasMore`；`--before` 已移除，传入时提示改用 `--page`。list 支持 `--page/--all`，最近活动在前，与桌面一样不提供搜索。读操作不自动标记已读，read 输入 `{messageId}` 显式确认。旧回复失败不阻塞新消息。retry 输入 `{deliveryId}` 继续原失败回复。

沟通 message 输入 `{content,clientRequestId,mentionAgentIds?,attachmentPaths?,attachmentIds?}`；`clientRequestId` 必填，可用 `--client-request-id` 替代输入字段，原请求重试沿用，变更内容使用新 ID。群聊显式 [] 广播，省略 mentionAgentIds 时按正文 @姓名 解析，姓名后用空格或标点，无点名广播，歧义或未知成员拒绝发送；私聊发送给唯一员工。成功表示消息已保存/入队，不代表员工已回复；附件通过同一 HTTP 上传，有键重试核对原文件摘要并复用已保存附件。成员关联只输出 ID/名称/状态，不展开职责和角色提示词。

流程图桌面“协作与交付设置”可编辑节点类型、人员需求、交付要求、建议交付路径，以及连线的前置依赖/读取交接上下文。值与 workflows create/update/get 的同名字段一致，保存仍由同一 Store 校验。MCP 工具列表在桌面和 CLI 共用 `client/mcp-tool-page.mjs`，先搜索名称/说明再每页20条，桌面支持查看 inputSchema/outputSchema；刷新仍用原发现接口，不调用工具。

## 资源、列表与关联引用

插件更新命令：plugins updates 查询手动更新状态、最近回执和错误摘要；plugins check-updates 等价于插件页右上的“更新全部”，手动发起所有已安装Git来源检查（异步返回，随后updates读取最终结果）。重复在途请求合并。两个操作的 --help 逐层展示参数，默认可读文本、显式 --json；CLI仍只连接受认证客户端。plugins auto-update及自动开关/周期schema已移除，调用明确拒绝。手动更新原子切换当前员工与角色，冻结任务、排队调用和MCP选择不变；没有后台自动检查。

mcps update ID --file patch.json 编辑名称/说明/单服务 JSON，至少提供一项；省略 content 保留配置。完整参数与脱敏值保留规则见 mcps update --help。成功返回新 id、previousId 和更新员工 ID/名称，不倾倒员工详情；后续用新 ID get。当前员工原子切换，冻结任务和排队调用不变，不兼容或并发修改时拒绝。安装仍用 create；首次不自动绑定，重复导入按安装名称覆盖并更新已有选择。

`runtimes models PROVIDER [--refresh]`：默认共享 30 秒缓存，--refresh 重查；并发刷新仍合并正在执行的相同查询。失败不缓存。附件路径流式上传，不再整体读入内存，单文件 20 MiB 和每消息 10 个上限不变。

命令组包含任务、沟通（私聊/群聊）、自动化、员工、角色、MCP、插件、工作流、团队、Runtime 和数据存储，另有 `auth` 会话命令。根帮助的命令目录列出全部命令组，`tests/configuration-cli.test.mjs` 校验新注册的命令组不会漏列；组帮助列操作，操作 `--help` 和 `schema` 提供字段与 JSON 模板。沟通的 list/get/create/update/delete 按会话说明（列出私聊与群聊、读取会话消息与投递状态、打开私聊或新建群聊、修改群聊名称或成员、删除群聊），列表与桌面一样不提供搜索。默认可读文本，机器消费者显式 `--json`。

分页与顺序统一规则：所有 list，以及 tasks collaboration/questions/artifacts、automations triggers、communications get，默认每页 20、最新在前；`--page N` 读取第 N 页，`--all` 读取全部，二者不可混用。任务、沟通会话、自动化按最近活动；员工、角色、团队、工作流按创建（最新创建在前，编辑不改变位置，App 目录页同序）；插件和 MCP 按安装时间；协作记录、待答问题、交付记录、触发记录和沟通消息按时间。Runtime（固定 9 个 Provider，与设置页同序）与 MCP 工具没有时间字段，保持固定顺序。

角色：`roles list/get/create/update/delete` 管理共用名称、提示词及插件/MCP选择的角色；list `--search` 与界面一致，按名称和提示词匹配。update 为部分更新（至少 name/prompt/extensionSelection 一项），delete 需要 `--yes` 且仍有员工（含停用）绑定时拒绝并列出员工。员工以有序、不重复的 `roleIds` 数组绑定一组角色，省略保持不变、[] 全部解绑；旧 roleId/null 输入明确拒绝；角色提示词并入该员工沟通与任务执行的应用系统/developer 指令，不进入每轮用户消息。角色编辑应用到所有任务的下一条 Trace 与后续沟通投递，历史快照保持原文本；删除角色不改写历史快照。

员工通过 `runtime.profileId` 引用连接，扩展只接受完整 `extensionSelection:{pluginIds:[],mcpIds:[]}`。拒绝单 Skill、员工 `mcpJson`、手工路径及派生字段。工作流用 `staffingGuidance` 表达人员需求；员工仅 business/manager 两类，仓库说明写入 systemPrompt；拒绝 developer 与 repository 输入。`pluginSources`、工作流 `ownerRole/repositoryPath/reuseOwnerFrom` 不属于当前写入协议。

插件：`plugins list` 默认列出已装摘要。`plugins list --online --search TEXT` 搜索公共目录，可用 `--page N` 或 `--all`。响应含 catalogRevision、条目名、来源路径、提交和许可证。将 `{"catalogId":"brand-guidelines"}` 写入 source.json，运行 `plugins import --file source.json` 即可单项安装；附加 catalogRevision 可校验目录版本。`plugins get ID` 按需返回 Skill/Subagent/Hook 详情。`plugins import --file source.json` 接受 `{"url":"https://…git"}` 或 `{"path":"/absolute/plugins"}`，优先识别根 [Baton 市场清单](15-employee-runtime-configuration.md#baton-市场清单)，一次原子安装来源中全部插件和 Skill，返回插件摘要与拆分 MCP 摘要；组件定义错误返回 warnings，清单、路径或完整性错误拒绝整批发布。不再接受 discover/sourceId/pluginName 或安装信任参数。自带 MCP 另入 MCP 市场，员工单独选择，不随插件启用。`mcps create --file mcp.json` 安装单服务 JSON，支持 stdio/SSE/Streamable HTTP，十四种 Runtime 均可用；`mcps get ID` 返回脱敏 JSON。安装不执行 Hook/依赖、不自动绑定。员工 create/update 可指定 status 为 active/inactive。详细字段用操作后的 `--help` 查看。

`runtimes models PROVIDER` 返回真实模型/思考等级目录；`effort` 空值使用 CLI 默认。详细参数以当前命令帮助为准。

Baton 清单中的独立 Skill 元数据无效，或包内既没有 Runtime 可用的插件组件也没有可登记的 MCP 时，`plugins import` 与 App 使用相同的服务错误。命令退出码为 4，已安装版本和员工绑定保持不变。只有 MCP 可安装时，回执只包含 MCP 安装项。

输入文件最大 1 MiB，HTTP 响应最大 16 MiB，请求限时 120 秒。会话目录/文件要求当前用户、0700/0600，拒绝符号链接。命令只走认证 HTTP，不直接访问 Store 或 Runtime。

插件导入部分成功时返回 warnings（plugin/component/path/message）；默认文本明确打印 ⚠️ 与每项路径/原因，JSON 保留结构化数组。相应插件 get 可再次查看，不输出原始错误组件正文。

`agents list --role ID_OR_NAME` 按当前绑定角色精确 ID 或唯一名称筛选；同名歧义拒绝并要求 ID，不存在的角色明确失败。与 --search 组合后分页/--all，和 App 角色下拉一致。沿用受认证 /api/agents、/api/roles 的目录读模型，不新增写入字段或权限。角色卡片移除 ID、创建时间与绑定人数仅属呈现调整，CLI ID 仍用于关联。

`agents list --team ID_OR_NAME` 按当前团队的 `memberAgentIds` 筛选；`--team none` 只查未加入任何现存团队的员工，停用团队仍算归属。团队名称使用精确唯一匹配，歧义或不存在明确失败；角色与团队共用一次引用目录读取。HTTP `team` 与 `role`、`search`、`status` 组合后在服务端去重、计数、分页，`--all` 连续读取全部匹配页。CLI 同步支持 `--status all|active|inactive` 并在请求前校验枚举。App 团队下拉和 CLI 使用同一 `/api/agents` 契约，不做当前页本地过滤。

roles create/update 的 schema 与 App 同步增加 extensionSelection，必须同时提供 pluginIds/mcpIds，均引用已安装版本；创建省略为空，更新省略保留，两个空数组清空。roles list/get 返回选择 ID；agents list/get 的 inheritedExtensionSelection 表示角色继承来源，runtime.extensionSelection 仍为直接选择。保存时校验 Provider 兼容及合并命名空间，执行自动去重。automations delete ID --yes 仅删除停用自动化，同时终止关联执行并永久删除全部任务和触发记录，返回 taskIds/runIds；与 App 删除确认一致。

MCP工具列表：baton mcps tools MCP_ID [--refresh]，返回tools、total、checkedAt，包含工具名称/说明和输入/输出schema，45秒超时，成功缓存60秒，失败明确返回错误且不缓存。使用受认证POST /api/runtime/mcp-marketplace/:id/tools，过期/已删ID拒绝；不读取数据库或绕过私有配置管理，不调用具体工具。

mcps tools支持--search名称/说明筛选后分页，默认每页20条，--page N与--all互斥；--all返回全部匹配工具。输出tools、匹配total、服务availableTotal、page/pageSize/totalPages/hasMore及checkedAt；与App详情搜索和20条分页相同，查询只读取一次工具定义。

插件 App/CLI 等价导入：url/path 输入可指向无清单的根 SKILL.md 或 skills/<目录>/SKILL.md，自动每 Skill 一插件，名称/完整描述来自 frontmatter。列表、搜索、分页、详情、导入、删除与 Git 手动更新均沿用插件协议与成功/失败回执；本地目录再次导入更新。无单独 Skill 资源或安装脚本执行。Skill 改名/移除使手动更新保留旧版本并报错；冻结任务与排队调用不变。

## 任务的创建与管理

- `tasks create/start`：创建与启动分开。
- `tasks list/get/progress`：摘要、任务事实和当前进展。list/get 的 members 和 memberCount 来自最新一次执行的有效成员，经理使用员工目录 ID。草稿返回创建或编辑时的选择。
- `tasks collaboration/questions/artifacts`：协作、未答问题与交付元数据。
- `tasks message` 待验收时默认先答疑，收件员工可按用户明确要求使用 resume_execution 恢复执行。interactionOnly 表示投递时的模式。明确追加工作时传 `{"content":"请增加示例","resumeExecution":true}`，成功回执为 `resumed=true`。其他状态拒绝此开关，澄清回复使用独立的 `tasks reply`。
- `tasks message` 可省略接收人，由当前 Run 的经理处理。指定一人用 `recipientAgentId`，多人用 `recipientAgentIds` 数组。每位成员收到一次投递。用 `tasks reply` 和问题 ID 精确回答澄清。
- `tasks terminate/delete`：终止后保留历史，删除须显式 `--yes` 且任务已停止。

历史执行可用 `--run RUN_ID` 指定，Run 须属于任务。写消息需要已启动的 Run；回复必须匹配当前未答问题。最终任务完成由 客户端的人类确认。

任务输出不递归展开员工提示词或完整冻结配置，关联信息通过 ID/名称引用，按需用对应命令查询。

tasks pin ID 和 tasks unpin ID 设置或取消置顶。任务目录按 pinnedAt、updatedAt 顺序分页。归档后清除置顶。

`tasks members TASK_ID [--run RUN_ID]` 查询当前成员；附 `--file FILE.json`（或 `-`）完整替换 `{ "memberAgentIds": [...] }`，使用同一认证 PUT /api/runs/:id/members。经理可用其目录 ID 或当前 Run ID，但不能重复；不能移除经理或有未结投递的成员。历史快照保留。teams create/update 均接受 status=active|inactive，创建默认 active，与 App 名称旁“可用／停用”单选一致。tasks message 在存在待人类澄清时拒绝，须 tasks reply 精确回复。

任务草稿双端对齐：App「保存草稿」对应 `tasks create --file task.json`，返回 status=backlog 且没有 Run；`tasks list --status backlog` 筛选草稿，`tasks get ID` 查询，`tasks update ID --file patch.json` 编辑，`tasks start ID` 显式开始，`tasks delete ID --yes` 删除。App「保存并开始」对应 `tasks create --file task.json --start`。字段、默认值、冻结快照与失败回执保持一致；任务创建校验未放宽。

任务级经理：tasks create与automations create必填managerAgentId，为最终所选员工集合中的可用员工ID；不根据Agent.kind推断，不自动选择第一人。选择团队与个人的并集规则不变；automations update省略保持，移除所选经理则同时指定新经理，否则拒绝。Task/Run使用冻结配置与独立经理会话，不改目录员工。员工kind仅保留存储字段，新建省略默认business；App隐藏类型，CLI帮助不赋予类型业务含义。

草稿编辑与 App 等价：`tasks update ID --file patch.json [--workflow ID_OR_NAME] [--start]` 仅编辑未启动且没有 Run 的普通任务，返回同一任务 ID/title/status 回执；至少提交一项，省略字段保持，`workflowTemplateId: null`/空串恢复默认协作。提交 memberAgentIds/teamIds 中任一字段时以两者并集替换完整成员，省略经理保留原值，移除原经理时须同时指定新经理；团队由 Store 展开，调用者不用手算。保存重新冻结当前所选员工/经理/工作流，创建时间与工作目录不变；其他状态、来源、ID、路径及 Runtime 字段不可写。`--workflow` 解析当前 ID/唯一名称，与文件非空 ID 冲突拒绝。`--start` 先 PUT 保存再 POST 启动，启动未确认时返回 `TASK_UPDATED_START_FAILED` 与 taskId，保留修改；先 progress 查询，勿重复更新。

核心 App/CLI 对齐：tasks create --file input.json [--start] 支持 teamIds、memberAgentIds 混合选人，服务端展开去重；可只传其中之一，通过managerAgentId从成员中显式指定一位可用经理。不再使用任务优先级。--start 显式创建后启动，可能消耗模型额度；失败返回 TASK_CREATED_START_FAILED、taskId 与查询建议，不自动重试、不回滚已创建任务。先 progress 核实，再按状态决定是否 start，不能重复 create。员工搜索包含 capabilities；工作流交付定义可省略，依赖/交接来源独立；团队启停与 App 同步。tasks list 校验状态并按更新时间（归档按归档时间）降序分页。

`baton tasks list --workflow ID_OR_NAME` 按工作流精确 ID 或唯一名称（当前或任务冻结名称）筛选；同名歧义明确拒绝，改用 ID。与 `--search`、`--status`、`--archived` 组合后分页；文本/JSON 摘要包含 `workflow: {id, name}`，name 为任务冻结名称。

## 协作与执行

tasks progress 的 activeTraces 列出所有在途调用，pendingDispatches 列出 claimed、queued 和 waiting 投递。workflowNodes 按冻结顺序列出节点 id、title 和 status（pending、running、completed、skipped、blocked）。CLI 只读进度，写入由执行中的任务负责人通过 MCP 完成。
失败后有成员收尾时，nextAction 说明仍在执行；tasks terminate --yes 同时停止全部调用。多条经理报告可以关联同一个 dispatchId 与 Trace。

等待自动重试时，tasks progress 的 pendingDispatches、tasks collaboration 的投递历史和 communications get 的 deliveries 均提供 autoRetry 对象，含 attempt、limit 和 ISO 时间 nextRetryAt。文本和 JSON 共用这些字段。

`tasks artifacts` 与 `tasks timeline` 以 `hasMore` 和 `nextBefore` 表示下一页。`tasks progress` 的 `acceptanceReport` 是经理在提交验收的 Trace 中发出的报告原文。环境目录从历史产物分页和 timeline 的文件事实中一并排除。

App 与 CLI 的任务协作记录均直接显示消息正文。JSON 示例、引号和代码围栏按原文保留，不解析成交接动作。

`tasks message TASK_ID --file message.json --client-request-id ID` 和 `tasks reply TASK_ID --file reply.json --client-request-id ID` 支持可选发送请求 ID，也可在 JSON 中提供 `clientRequestId`，两处同时指定必须一致。ID 为 8–100 位字母、数字、下划线或连字符，仅在所选 Run 内生效（重试应固定 `--run`）。原命令重试返回原 `message.id`、`message.clientRequestId` 和 `replayed=true`，不重复派工；正文、指定接收人、精确回复或附件变化须换新 ID，否则明确冲突。已回答/归档后的重试仍可确认已保存事实，不能借此发送新命令。附件路径重试只按现有协作分页查找同 ID，核对本机文件名、字节数和 SHA-256 后复用原附件 ID；文件已变化则拒绝，上传和发送仍是独立步骤。无 ID 时不自动重试。成功发送与 `tasks collaboration` 文本/JSON 都保留请求 ID；响应不确定时可以用原 ID 和原输入重试核验。

### 任务时序图与精确定位

`baton tasks timeline TASK_ID` 查询最近一次 Run 的协作消息、成员执行起止、已归档文件快照和任务里程碑。加 `--run RUN_ID` 可选该任务的历史执行。CLI 默认返回最近 20 条，最新在前。支持 `--limit 1..100`、`--page N` 或 `--all`，机器读取加 `--json`。加 `--runtime` 才会包含具有公开分类的 Runtime 活动。仅查询里程碑可用 `--kind run_paused,run_blocked` 等完整类型。

协作记录与时序图共用互动分类。JSON 中用 `kind` 区分派工、指令、交接、咨询和答复，用 `actorId`、`recipientId` 定位双方。答复的 `replyToMessageId` 指向原问题，可用 `--at message:<原问题ID> --limit 1` 精确读取。投递的排队时间、各次执行起止、发信执行的 `traceId` 与轮次入口 `startMessageId` 分别给出。文件行的 `artifactId` 标识该版本快照；`tasks artifact TASK_ID --artifact ID` 可读取可用快照内容及与上一版本的 `diff`，无可用对比时该字段为空。[Baton Trace 协议](33-baton-trace.md)

认证端点 `GET /api/runs/:id/timeline` 返回 `{items,hasMore,nextBefore}`。HTTP 默认从最新一页选 30 条，单页按时间正序返回。将返回的 `nextBefore` 用作 `before` 可取更早一页，`at` 返回截至指定行且含该行的一页。两个游标互斥，须属于同一 Run 和当前筛选范围。HTTP 的 `runtime=1`、`kind` 和 `limit` 与上述 CLI 参数对应。翻页以 `hasMore` 为准。

tasks message/reply 的 JSON 支持 attachmentPaths（本机文件路径数组）与 attachmentIds（同一 Run 已上传引用）；两者合计最多10个，单文件最多20 MiB。CLI 以二进制经认证 HTTP 上传后提交附件 ID，不读取数据库。content 必填，有附件时可为空字符串；reply 仍要求精确 replyToMessageId。回执 message.attachments 与 collaboration 列表包含附件元数据；错误/归档/自动化边界同 App。示例：{"content":"参考附件","attachmentPaths":["/absolute/参考图片.png","/absolute/说明.txt"]}。

## 自动化、工作空间与存储

automations list/get/create/update/delete/trigger/triggers 与 App 使用同一认证 HTTP。create 字段继承任务内容/成员/工作流/验收要求，附 cron、enabled（默认 true），时区由本机解析，拒绝 timeZone 输入；update 是非空部分更新。list 支持 --search/--status enabled|disabled/--page，triggers ID 支持 --status/--page，两者 --all 显式逐页请求。trigger ID 立即运行，不改变下次计划时间，返回 started/failed/skipped；失败无新 Run，不能当作已执行。历史配置不倾倒在列表，详情返回 ID 关联；已有记录的自动化只能停用，不允许删除历史。普通 tasks list 只查普通任务；tasks create 不接受 priority。操作管理与提前确认在客户端，自动化的人类协作入口明确拒绝。

automations get 的 automation.latestExecution 显示最近一次实际 Run 的标识、开始时间与当前状态；无实际运行时为 null。

无界面 Server 在容器内使用本节的独立 CLI 登录，然后由 `workspace-admin.mjs relay DIR` 调用同一回环管理 API。端点文件、会话文件、签发邀请及移除设备的命令见[工作空间部署](31-workspace-service.md#无图形界面接入-relay)。

`baton storage usage [--json]` 按需读取各项字节、可回收字节与统计时间。`desktop-diagnostics` 为桌面日志与崩溃转储合计。
`legacy-config`、`legacy-run-files` 和 `unknown` 分别表示旧版配置、旧版执行记录与未识别目录，同时返回 name、path。这些分类均只读。
`baton storage clean --target database|extensions|hidden-artifacts|logs [--older-than-days N] --yes` 显式清理一项。日志默认保留 7 天，N 为正整数。缺少 --yes 在发起请求前拒绝。
JSON 成功回执的 data 含 target、freedBytes、details。工作目录查询与切换仍通过 storage get/update。详见[存储用量与清理](30-storage-layout.md#存储用量与显式清理)。

## 输出与失败

tasks file 和 tasks artifact 的媒体结果给出 audio/video、binary、mediaType、bytes 和空正文；tasks download 和 tasks artifact --output 保存原始字节。

`--json` 成功为 `{ok:true,data:...}`，失败为 `{ok:false,error:...}`。普通文本错误写 stderr；交互密码提示也只写 stderr。

退出码：0 成功，2 输入/用法，3 登录/会话，4 服务拒绝，5 连接/超时/不确定响应，130 交互取消。写入不自动重试；连接中断后先读取核实，再决定是否重发。

CLI 输出、帮助与错误保持简体中文，不读取客户端界面语言；界面语言是客户端宿主偏好，不属于 CLI 可配置能力，App/CLI 业务语义不变。

## Token 与美元用量

```sh
baton tasks usage TASK_ID [--run RUN_ID]
baton agents usage AGENT_ID [--from ISO --to ISO]
baton automations usage AUTOMATION_ID
baton usage [--from ISO --to ISO] [--by agent|model|task|provider|round]
```

以上均为认证只读命令，支持 --help、schema 和 --json。默认查询全部保留历史；任务默认包含所有 Run，自动化默认按触发轮次拆分。日期使用 UTC 的 ISO 日期，时间戳需含时区，from 含、to 不含，也可单独传入一个边界。

HTTP 对应 GET /api/usage 及 /api/{tasks|agents|automations}/{id}/usage。可选 period=today、7d 或 30d，依服务本地日历计算，与 from/to 互斥。by 控制分组；tasks 可用 run 指定一次执行，外部 Run 返回错误。
返回 range、totals 与 groups。每组保留 key、label，模型组另含 provider。calls 包含未计量历史，recordedCalls 表示具有单次用量结构的调用数。缺少基线的续接仅增加 calls 与费用覆盖分母。
costCoverage.reported / costCoverage.total 表示报告费用的次数 / 调用数；没有报告时 costUsd 为 null，报告零美元时为 0。一份调用可进入多个模型组，总调用数从原始调用统计。

## 通知设置

`baton notifications get` 读取完整偏好。`baton notifications update --file FILE.json` 支持部分更新和 `--file -`。例如 `{"events":{"run.failed":{"desktop":true,"push":false}},"reminderHours":12,"showNames":false}`。提醒间隔取 0、4、12、24，0 表示关闭。配置由本机认证 HTTP 保存。

通知命令支持 --json 和 --help。完整字段与事件类型见 `baton schema notifications`。系统权限由各端设置页面管理。

沟通回复需要人工重试时使用 `communication.failed`。通知偏好的 `push` 字段控制手机事件投递和已配置的系统推送。手机仅在后台显示通知。

CLI 连接后台与桌面窗口是否可见无关，保留在 macOS 菜单栏时仍可查询。CLI 在发送认证信息前对私有端点执行最长 10 秒的健康检查；文件权限、端口不可达、超时和实例不匹配分别提示，连接失败的退出码为 5。

普通任务的协作历史包含「创建任务」，总数和分页包含这条记录；本机操作者在协作身份字段显示为「你」。

任务和沟通均支持 `stop-execution ID --file FILE.json`，文件填写控制台中正在运行的 `traceId`。任务可用 `--run RUN_ID` 选择特定运行。

任务列表的 --status active 合并 planning、running、review，--status interrupted 合并 blocked、failed。精确状态值仍可单独查询。

数字员工的创建和编辑支持 `runtime.modelOverride` 和 `runtime.effortOverride`。新建时省略继承 Runtime；编辑同一 Runtime 时省略保留，传空字符串恢复继承。切换 profileId 后从新 Runtime 的默认值开始。可用模型和逐模型档位通过 `runtimes models` 查询。

tasks collaboration 的多人咨询记录包含 replyProgress（answered、total 和按发送时顺序排列的 members）；成员的 answerId 指向该员工的实际回复。

自动化触发记录返回的 taskId 可直接用于 `baton tasks message`，未指定接收人时发给本轮经理。

runtimes update 的 environment 与 agents create/update 的 runtime.environment 均为完整数组。省略保持、[] 清空，已有名称省略 value 可保留原值。查询返回 environmentKeys。

读取报告中的录屏或图片时，`tasks file TASK_ID --run RUN_ID --path FILE` 和 `tasks download TASK_ID --run RUN_ID --path FILE --output LOCAL` 支持工作目录相对文件路径和所选 Run 的 Trace output 绝对文件路径。其他执行、未登记 Trace、符号链接和敏感文件均拒绝。下载不覆盖已有目的文件。

任务恢复沿用原命令和输入。`retry-failed-node` 的 `workflowNodeId` 用于校验当前失败节点，协调失败使用 `retry-orchestration`。提交一次即恢复同一 Run 所有尚未解决的失败投递。已成功、已手动终止和自动退避中的其他投递不重发。仍有成员执行时拒绝恢复，可从 `tasks progress` 查看进度。

`baton tasks timeline` 保留重试和文件历史。JSON 文件条目的 `workspaceVisible` 表示读取时该路径在当前文件树是否可见，文本会标出「当前文件不可见」。泳道再按 `tasks changes` 返回的路径筛选。命令参数与分页游标不变。

## 任务项目与桌面导航

`baton tasks projects [--search 名称]` 列出项目、颜色、归档状态、未归档任务数和未加入项目的数量。项目表不分页。`tasks create-project --file project.json` 接受 `{"name":"桌面客户端"}`，文件夹颜色由系统随机分配，创建和修改时均不接受 `color`。`tasks update-project --project 桌面客户端 --file patch.json` 可修改名称，或提交 `{"archived":true}` 归档，传 false 恢复。项目不提供硬删除。

`tasks list`、`tasks create`、`tasks update`、`tasks move` 的 `--project` 可用项目 ID 或名称，特殊值 `none` 表示未加入项目。也可在写入 JSON 里传 `projectId`，null 表示移出。创建和编辑草稿支持 `newProject` 对象现场新建，不能同时指定其他项目。创建默认独立，编辑省略时保留原值。成员、团队、工作流和 `--start` 语义不变。

`baton tasks move --project 桌面客户端 --file tasks.json` 的文件内容为 `{"taskIds":["task_1","task_2"]}`。所有任务同时移动，返回 changes 中的 id、previous、projectId。无效目标、自动化或已归档任务使整批失败。项目归档后原任务可查，可移出，不能再移入。

带项目的任务创建或编辑并启动成功，回执 task.projectId 和列表、详情使用同一项目 ID。

## 管理员工记忆

在「数字员工 → 员工 → 员工详情 → 记忆」或通过以下命令维护同一份记忆。员工参数接受精确 ID 或唯一名称，重名时使用 ID。记忆参数只接受该员工列表返回的完整 ID。

```bash
baton agents memories "内容编辑" --search 周报 --page 1
baton agents memories "内容编辑" --all --json
printf '%s' '{"content":"周报先给出结论，再列出数据来源。"}' | baton agents update-memory "内容编辑" --memory "$MEMORY_ID" --file -
baton agents delete-memory "内容编辑" --memory "$NEW_MEMORY_ID" --yes
```

`MEMORY_ID` 取自查询结果。更正后用返回的 `id` 更新 `NEW_MEMORY_ID`。删除命令是独立操作，仅在确实需要删除该条记忆时使用。

- 默认每页 20 条，按最近更新时间倒序。搜索匹配正文子串。每条结果包含 ID、正文、范围、上下文 ID 和可用的名称、更新时间与到期时间。过期、已更正或已删除的版本不再列出。
- 更新仅接收 `content`。去掉首尾空白后须为 1 到 2000 个字符，不能写入凭据。成功返回 `id` 和 `replaces`，正文未变时返回原 ID 和 `unchanged`。范围、来源和截止时间保留。
- 删除要求 `--yes`，返回原 ID 和 `forgotten`。后续召回排除该记忆，不清除聊天、历史执行或已经送入模型的上下文。
- 若员工或其他窗口已更改该条记忆，刷新列表后再决定是否重试。请求失败不会自动改写其他版本。可通过 `baton schema agents update-memory --json` 查看正文格式。

`communications create --file` 可提交 `{"kind":"group","parentId":"群ID","name":"话题"}`。`update` 可改群名与成员。创建及更新均拒绝 `replyMode` 和 `defaultAgentId`。未点名时全员回复，@ 时仅点名成员回复。`communications stop-discussion 会话ID --file` 输入 messageId。`tasks create` 的 sourceChat 含 conversationId、messageId，沿用普通任务成员和启动参数。`communications get` 返回 linkedTasks；`tasks get` 返回来源。`runtimes get` 的 capabilities 声明当前适配能力。

baton mcps tools ID --oauth authorize|reauthorize|logout 分别发起本机浏览器授权、清除后重新授权或仅清除本机凭据。本机执行 baton mcps tools ID 或 --refresh 时，若服务需要 OAuth 且静默刷新不可用，会自动打开浏览器。创建或更新支持授权的远程 MCP 后自动尝试连接，connection.connected 为 false 表示安装已保存但连接失败，使用同一 ID 重试。 授权请求最长 115 秒，logout 返回空工具列表与 disconnected。远程工作区禁止此参数。

用 `baton mcps list --online --search pixso --all` 搜索公共目录，也可用 `--page N` 分页。列表返回 name、description、source.url 以及目录 catalogRevision。将 `{"catalogId":"pixso-oauth-mcp"}` 保存到 source.json，运行 `baton mcps import --file source.json`。可附加 catalogRevision 固定所见版本。版本变化时刷新再选。同名替换、员工关联和连接结果与 create 一致，connection.connected 为 false 时仍可用 tools 重试。线上列表不能按 unused 筛选。

GitHub 官方 MCP 的 mcps import、create、update 和 tools 复用桌面端设备码流程。首次授权需要本机浏览器，默认申请 read:user。tools ID --oauth logout 清除本机授权。CLI 参数、JSON 回执和连接失败时保留配置的语义不变。

单题可直接传 `content`、`selectedIndices`。多题从 `tasks questions` 读取 `clarification.questions`，用 `tasks reply` 提交一个 `replyToMessageId` 和按原题顺序排列的 `answers` 数组。每项可含 `content`、`selectedIndices`、`attachmentIndices`。附件下标从 0 开始，先计已有附件 ID，再计上传路径，每个附件必须恰好归属一道题。缺题或答案无效时整批拒绝。单选题和多选题均可设置 `allowInput`，默认 `true`。设为 `false` 时隐藏输入框，答复必须至少选一项且不能附加文字。

baton runtimes check-update ID 启动检查，baton runtimes update-status ID 读取状态，available 后用 baton runtimes upgrade ID --yes 更新当前服务主机上的安装。ID 也接受 Provider 或完整名称。支持 --json。受理响应 checking / updating 不表示完成，继续查询 phase，直到 current、available、updated、unsupported、check_failed 或 update_failed。current 和 latest 为版本，canUpdate 表示能否申请更新，source 与 reason 说明安装来源及失败原因。checkedAt 表示完成检查的 Unix 毫秒时间，首次检查前不返回。失败时重新检查。update 只写配置，重新启用时会触发版本检查。服务启动 30 秒后和每 6 小时自动检查已安装工具，仅 upgrade --yes 或点击界面更新按钮才会安装。可分别对不同 Runtime 发起并行升级，按 ID 单独查询结果。

`tasks create` 和 `tasks update` 的输入可带 `attachmentPaths`（本机文件路径数组）。CLI 通过已认证的 `POST /api/tasks/attachments` 上传，HTTP 创建和编辑只接收 `attachmentIds`。每个文件最多 20 MiB，每个任务最多 10 个。`tasks get` 可查 ID、名称、大小和 SHA-256。编辑时两字段均省略即保留原附件，`attachmentIds: []` 清空，追加时先列出要保留的 ID，再提供新路径。草稿可用 `tasks attachment TASK_ID --attachment ID --output FILE` 下载。已启动任务通过协作消息补充附件。

`mcps list --online`、`plugins list --online` 和按 catalogId 导入共用服务端配置。在实例控制目录的 `setting.json` 中，`env.BATON_MCP_MARKETPLACE_URL` 与 `env.BATON_PLUGIN_MARKETPLACE_URL` 分别指定 MCP、插件在线市场。未指定的键各自使用 `https://github.com/dengdai68/Baton-Marketplace.git`。修改后重启工作空间服务。 CLI 参数及 JSON 结构保持不变。

工作流以首个节点为起点。普通节点可连接多个不同去向，`edges[].condition` 是出口的自然语言说明，留空表示默认出口，最多一个。`description` 保留完整交接说明。旧 `condition` 节点兼容读取和保存。普通交接可以返工，前置依赖禁止成环。经理结合实际证据选择去向，平台不执行表达式。

`tasks list --json` 在有进行中或阻塞节点时包含 `workflow.active`。`tasks progress` 继续展示完整节点状态。

runtimes 的 list、get、update、models、test 和版本查询共用固定目录。新增 antigravity、grok、muse、trae、qoder。模型可手工指定，未核验升级来源时 upgrade 不可用。

macOS 测试版安装 baton-bate，命令、参数、帮助、JSON 和认证规则与 baton 相同。默认端点和会话均取自 ~/.baton-bate，测试版未启动或未登录时不会回退到正式版。

## 本机 MCP 市场

mcps list --online 对本机条目返回 source.type（stdio）、source.platform 和可选的 source.version。mcps import 使用 catalogId 与查询返回的 catalogRevision，版本变化时需重新查询。HTTPS 条目的参数兼容旧版。安装成功不会自动分配给员工。

插件和 MCP 的 list --online 复用实例的目录预览，--json 中可能出现 refreshing（正在刷新）或 offline（刷新失败沿用缓存）。安装时仍按 catalogRevision 核对来源。
