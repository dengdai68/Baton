# CLI 指南

CLI 命令和 HTTP 路由按同一资源契约定位非法输入。HTTP 400 的 `error` 等于 CLI 中文错误消息，`field` 是 `input` 或 `query` 开头的路径。CLI 的退出码、恢复提示和 JSON 错误封装仍可用于脚本。

`baton notifications test [--file FILE.json] [--json]` 与 Mac 通知设置共用测试入口。文件可含已注册手机的 `deviceId`，省略时测试全部已注册设备。响应中的 `queued` 为排队设备数。

字段说明、请求体与查询参数的来源是 `client/contracts/`。使用 `baton schema <资源> [操作]` 查看字段和模板，加 `--json` 可读取机器目录。
CLI 的命令说明和示例在 `cli/commands/`。离线输出的逐字基线在 `tests/fixtures/cli-help/`，包括用量、自动重试、存储、通知和认证帮助。设计见 [API 契约 ADR](02-system-architecture.md#api-契约adr)。

等待自动重试时，tasks progress 的 pendingDispatches、tasks collaboration 的投递历史和 communications get 的 deliveries 均提供 autoRetry 对象，含 attempt、limit 和 ISO 时间 nextRetryAt。文本和 JSON 共用这些字段。

tasks artifacts 返回的 total 按版本统计，fileCount 按出现过的相对路径去重。tasks progress 对应返回 artifactCount 与 artifactFileCount。环境目录从历史产物分页和 timeline 的文件事实中一并排除。

任务文件树和变更列表按展示规则过滤。产物捕获遵循各级 `.gitignore` 并跳过工具缓存目录；历史缓存目录在分页和计数前过滤。详见[产物捕获契约](13-local-artifact-rendering.md)。

tasks pin ID 和 tasks unpin ID 设置或取消置顶。任务目录按 pinnedAt、updatedAt 顺序分页。归档后清除置顶。

独立 CLI 登录将访问和刷新 Cookie 一并保存在原有私有会话文件中。Server 每三天按使用换发访问凭据，90 天截止后需要重新登录。桌面委托随父会话失效。命令、参数与公开输出沿用现有契约。

任务协作报告使用与 App 相同的 collaborationContent 投影：summary/handoff 信封提取正文，历史中边界完整但正文引号错误的两字段信封可仅作展示提取；不执行或修正交接，未知或不完整内容保留原文。CLI 保留原时间戳、分页与 --all；App 的累加历史及本地时间标签不新增命令或权限。

安装版配置直接位于 `~/.baton`，默认连接文件为 `~/.baton/desktop-endpoint.json`，委托授权同目录。安装版首次启动负责用户授权的旧 `desktop` 配置搬迁，CLI 不自行迁移、不回退旧路径、不读取认证数据库；命令、schema 与 HTTP 语义不变，storage get 的 configurationRoot 为新根。

## App 与 CLI 共用业务接口

CLI 只调用桌面现有的受认证 HTTP 接口；Store、Orchestrator、Run Files 继续拥有状态、恢复资格、路径和文件规则。人类最终确认完成仍仅在客户端。没有新的数据库访问、Provider 调用入口或批量操作协议。

| 能力 | CLI | 桌面共用接口 |
| --- | --- | --- |
| 暂停、继续、立即重试 | `tasks pause/resume/retry-now TASK_ID [--run ID]` | `POST /api/runs/:id/pause\|resume\|retry-now` |
| 原失败投递恢复 | `tasks retry-failed-node TASK_ID --file node.json`（`workflowNodeId`）；`retry-orchestration` | `POST /api/runs/:id/retry-failed-node\|retry-orchestration` |
| 归档与恢复归档 | `tasks archive/unarchive TASK_ID` | `POST /api/tasks/:id/archive\|unarchive` |
| 脱敏控制台 | `tasks console TASK_ID --agent ID [--before ID | --follow]`；`communications console ID [--agent ID]` | `GET /api/runs/:id/console`、`/api/communications/:id/console` |
| 按需读取执行正文 | `tasks/communications console-content ID --event EVENT_ID` | 对应 `GET .../console-content/:eventId` |
| 当前工作目录 | `tasks files ID [--path DIR] [--offset N]`、`file ID --path FILE`、`download ID --path FILE --output LOCAL` | `GET .../working-directory`、`.../working-directory/content` |
| 交付快照 | `tasks artifact ID --artifact ARTIFACT_ID [--output LOCAL]` | `GET .../artifacts/:id/content\|raw` |
| 变更与差异 | `tasks changes ID`、`tasks diff ID [--path FILE] [--full]` | `GET .../working-directory/changes\|diff` |
| 附件下载 | `tasks/communications attachment ID --attachment ID --output LOCAL` | 对应 `GET .../attachments/:attachmentId` |
| 长期私聊及群聊 | `communications list/get/create/update/delete/message/read/retry` | 现有 `/api/communications` 路由 |

工作目录、控制台和恢复命令可用 `--run` 精确指定同任务执行，默认最新 Run；归档操作属于 Task。恢复沿用原成员会话与记录，不创建替代任务。失败/不确定写入不自动重发。下载流式保存原始字节，目的文件必须不存在；断线清理未完成文件，不输出二进制到终端。

普通命令 `--json` 输出单个 `{ok,data}` 或 `{ok:false,error}`；`console --follow --json` 输出逐行 envelope，每个增量一行。任务控制台的 --agent 使用 tasks progress 返回的 Run 参与者 ID；任务经理拥有独立的 Run 标识，不能直接使用目录员工 ID。初始读取最近100条，随后每2秒沿现有 before 游标补齐新增事件；跨页突增不跳过，已有事件不重复输出。Ctrl+C 停止读取，CLI 退出130；认证/读取失败明确结束，不自动切换实例或无限重试。`--follow` 与 `--before` 互斥。

沟通 create 输入：私聊 `{kind:"agent",targetId:"员工ID"}` 复用长期私聊；群聊 `{kind:"group",memberAgentIds:["员工ID"],name:"可选名称"}` 每次新建独立会话。update 部分更新群名称或完整成员数组，`[]` 清空；私聊不能编辑/删除，群聊正在回复时不能删除，均由 Store 拒绝。get 默认读取最新 20 条消息及其投递状态、最新在前，`--page N` 向更早翻页，`--all` 读取全部，输出含 `page`/`pageSize`/`hasMore`；`--before` 已移除，传入时提示改用 `--page`。list 支持 `--page/--all`，最近活动在前，与桌面一样不提供搜索。读操作不自动标记已读，read 输入 `{messageId}` 显式确认。retry 输入 `{deliveryId}` 继续原失败回复。

沟通 message 输入 `{content,clientRequestId,mentionAgentIds?,attachmentPaths?,attachmentIds?}`；`clientRequestId` 必填，可用 `--client-request-id` 替代输入字段，原请求重试沿用，变更内容使用新 ID。群聊空 @ 列表表示全部可用成员；私聊发送给唯一员工。成功表示消息已保存/入队，不代表员工已回复；附件通过同一 HTTP 上传，有键重试核对原文件摘要并复用已保存附件。成员关联只输出 ID/名称/状态，不展开职责和角色提示词。

流程图桌面“协作与交付设置”可编辑节点类型、人员需求、交付要求、建议交付路径，以及连线的前置依赖/读取交接上下文。值与 workflows create/update/get 的同名字段一致，保存仍由同一 Store 校验。MCP 工具列表在桌面和 CLI 共用 `client/mcp-tool-page.mjs`，先搜索名称/说明再每页20条，桌面支持查看 inputSchema/outputSchema；刷新仍用原发现接口，不调用工具。


任务协作正文与 App 共用保存结果：原生回复含正文和唯一尾部协调 JSON 时，前文与其中非空、不同的 summary 按原顺序保留，相同文本只显示一次。既有消息不重写；完整原始回复仍可从对应控制台读取。命令、输入 schema、输出字段及任务状态语义不变。

扩展目录内容变化不再触发整树 SHA256 拒绝；插件详情、员工绑定和任务启动与 App 共用该规则，既有冻结引用也生效。清单文件摘要、执行计划和路径读取规则仍校验；命令参数、输入 schema 与输出字段不变。

`tasks message TASK_ID --file message.json --client-request-id ID` 和 `tasks reply TASK_ID --file reply.json --client-request-id ID` 支持可选发送请求 ID，也可在 JSON 中提供 `clientRequestId`，两处同时指定必须一致。ID 为 8–100 位字母、数字、下划线或连字符，仅在所选 Run 内生效（重试应固定 `--run`）。原命令重试返回原 `message.id`、`message.clientRequestId` 和 `replayed=true`，不重复派工；正文、指定接收人、精确回复或附件变化须换新 ID，否则明确冲突。已回答/归档后的重试仍可确认已保存事实，不能借此发送新命令。附件路径重试只按现有协作分页查找同 ID，核对本机文件名、字节数和 SHA-256 后复用原附件 ID；文件已变化则拒绝，上传和发送仍是独立步骤。无 ID 时不自动重试。成功发送与 `tasks collaboration` 文本/JSON 都保留请求 ID；响应不确定时可以用原 ID 和原输入重试核验。

纸张设计继续落地：待我处理、下一步/更多菜单、命令面板、列表/看板、详情抽屉、精确回复上下文、即时保存与一体化标题栏。共享 tokens 位于 web/tokens.css，组件位于 web/styles.css，compact.css 只保留密度。员工和扩展使用同一目录语言，窄沟通窗口保留首屏发送。扩展新增 usage=all|unused 筛选，App/CLI/HTTP/Store 同步，当前未删除员工或角色引用均算使用；搜索筛选先于分页，不改导入、编辑、执行或冻结协议。

核心 App/CLI 对齐：tasks create --file input.json [--start] 支持 teamIds、memberAgentIds 混合选人，服务端展开去重；可只传其中之一，通过managerAgentId从成员中显式指定一位可用经理。acceptanceCriteria 可省略或 []，最多20条/每条500字符；不再使用任务优先级。--start 显式创建后启动，可能消耗模型额度；失败返回 TASK_CREATED_START_FAILED、taskId 与查询建议，不自动重试、不回滚已创建任务。先 progress 核实，再按状态决定是否 start，不能重复 create。员工搜索包含 capabilities；工作流交付定义可省略，依赖/交接来源独立；团队启停与 App 同步。tasks list 校验状态并按更新时间（归档按归档时间）降序分页。

`baton tasks list --workflow ID_OR_NAME` 按工作流精确 ID 或唯一名称（当前或任务冻结名称）筛选；同名歧义明确拒绝，改用 ID。与 `--search`、`--status`、`--archived` 组合后分页；文本/JSON 摘要包含 `workflow: {id, name}`，name 为任务冻结名称。

客户端人工恢复会继续原失败员工的 Dispatch 与会话，保留累计 attempts、消息引用和失败 Trace；CLI progress/协作查询继续展示真实历史，恢复使用本文 tasks retry-failed-node/retry-orchestration 命令。

任务通过独立成员集合创建，Store 校验显式managerAgentId属于可用成员，团队仅用来批量选人。删除员工与团队的冻结历史语义见 [领域模型](03-domain-model.md)。

CLI tasks create schema 使用 teamIds 与 memberAgentIds，由 Store 合并为独立成员；移除 teamId 和 tasks list --team。tasks get 返回成员 ID/名称引用，不倾倒员工提示词/Runtime；tasks list 显示成员数。teams create/update 不接受 managerAgentId，memberAgentIds 可以为空。agents delete --yes 逻辑删除并返回 historyRetained，teams delete --yes 不再因任务/群聊历史拒绝。help/schema/example/text/JSON 共用当前协议。长期沟通使用本文 communications 命令组。

协作记录只展示员工、经理、人类之间的沟通 Message；系统提示、启动、投递、重试和结算事件不作为记录行。底层不可变事件、Dispatch 和 Trace 继续保留，关联执行元数据供查询。消息保存本轮 `startMessageId`，对应 Trace 的 `inputMessageId`；“本轮控制台”按该 ID 打开、定位本次提示词，不受日志分页影响。成员原生会话贯穿任务且彼此隔离，每次执行拥有独立输入轮次 ID。

### 任务时序图与精确定位

`baton tasks timeline TASK_ID` 查询最近一次 Run 的协作消息、成员执行起止、已归档文件快照和任务里程碑。加 `--run RUN_ID` 可选该任务的历史执行。CLI 默认返回最近 20 条，最新在前。支持 `--limit 1..100`、`--page N` 或 `--all`，机器读取加 `--json`。加 `--runtime` 才会包含具有公开分类的 Runtime 活动。仅查询里程碑可用 `--kind run_paused,run_blocked` 等完整类型。

协作记录与时序图共用互动分类。JSON 中用 `kind` 区分派工、指令、交接、咨询和答复，用 `actorId`、`recipientId` 定位双方。答复的 `replyToMessageId` 指向原问题，可用 `--at message:<原问题ID> --limit 1` 精确读取。投递的排队时间、各次执行起止、发信执行的 `traceId` 与轮次入口 `startMessageId` 分别给出。文件行的 `artifactId` 标识该版本快照；`tasks artifact TASK_ID --artifact ID` 可读取可用快照内容及与上一版本的 `diff`，无可用对比时该字段为空。[Baton Trace 协议](33-baton-trace.md)

认证端点 `GET /api/runs/:id/timeline` 返回 `{items,total,hasMore,nextBefore}`，取代原来的 `{run,events}`。HTTP 默认从最新一页选 30 条，单页按时间正序返回。将返回的 `nextBefore` 用作 `before` 可取更早一页，`at` 返回截至指定行且含该行的一页。两个游标互斥，须属于同一 Run 和当前筛选范围。HTTP 的 `runtime=1`、`kind` 和 `limit` 与上述 CLI 参数对应。`total` 始终是当前筛选的总数。

角色可交接给除自己之外的任意参与者；人类显式指定员工直接送达，未指定则交给经理。错误任务拒绝新指令，等待原员工重试。

重复手动导入按同一来源地址＋插件名称匹配插件，按安装名称（去首尾空格、区分大小写）匹配 MCP；不同来源的同名插件保留。成功以新不可变版本覆盖当前目录项，原子更新所有当前员工（含停用）的选择并合并重复引用；Task/Run、排队投递和历史文件不变。失败整批保留原目录及绑定，候选从当前目录退役。首次安装不自动绑定员工；已存在的重复项在下次同标识导入时一并替换，不做全库清理。响应增加 replacements（kind/id/previousId/name）、employees（仅 ID/名称）、historyRetained；原 plugins/mcps 或 MCP 摘要字段不变。

本仓库仅提供客户端；首次管理员设置在应用内。CLI 继续连接客户端私有 endpoint，配置/任务/auth 命令和字段不变。

瞬时 Provider 故障按原投递自动重试，最多 3 次，每次等待 3 分钟。非瞬时错误或额度用尽才停止原投递，Run 进入 failed、Task 进入 blocked，等待人工恢复。

失败后保留脱敏错误并禁止新消息，修复后由客户端或 CLI 恢复命令重试原员工投递和会话。只有确认的原生会话丢失允许重建一次；经理非终止安排仍尊重已有投递，验收后的协调跟进结算只保留审计事件。

workflows create/update/schema/--help 的 artifactPaths 支持任意规范工作目录相对文件或目录（artifacts/media/、reports/、summary.md），缺省为空；不再限定docs或作为接纳白名单。任务artifacts可查询非docs业务快照；当前工作目录通过本文 files/file/download 命令读取。

插件更新命令：plugins updates 查询手动更新状态、最近回执和错误摘要；plugins check-updates 等价于插件页右上的“更新全部”，手动发起所有已安装Git来源检查（异步返回，随后updates读取最终结果）。重复在途请求合并。两个操作的 --help 逐层展示参数，默认可读文本、显式 --json；CLI仍只连接受认证客户端。plugins auto-update及自动开关/周期schema已移除，调用明确拒绝。手动更新原子切换当前员工与角色，冻结任务、排队调用和MCP选择不变；没有后台自动检查。

mcps update ID --file patch.json 编辑名称/说明/单服务 JSON，至少提供一项；省略 content 保留配置。完整参数与脱敏值保留规则见 mcps update --help。成功返回新 id、previousId 和更新员工 ID/名称，不倾倒员工详情；后续用新 ID get。当前员工原子切换，冻结任务和排队调用不变，不兼容或并发修改时拒绝。安装仍用 create；首次不自动绑定，重复导入按安装名称覆盖并更新已有选择。

pluginIds 仍选择完整插件；所选 Skill 经 Runtime 原生注册、按需激活，不向应用系统指令追加路径和逐一读取说明。内置历史 MCP 通过真实工具定义提供能力。CLI 字段、输出和关联查询不变，agents 帮助/schema 同步语义；原生注册/触发须真实验证，不能仅凭安装或静态兼容标签判断。

平台历史工具由任务/沟通 Runtime 自动提供，不需 CLI 安装或员工额外选择；打包版启动环境修复不增加命令、输入字段或输出。任务继续使用原有 messages/send/reply 语义：未归档可发送，归档只读；移除 Web 的停止答疑按钮不改变 CLI/API 或人类最终确认边界。

员工 `runtime.extensionSelection` 省略或空数组均表示不加载市场扩展，不继承全局 MCP、插件或 Codex Apps。MCP 选择帮助已同步隔离边界；基础文件/Shell 工具仍可用，CLI 无新参数或输出字段。员工资料/扩展编辑不重建沟通原生会话，下一次调用应用新配置；实际 Runtime 连接变化才重建。运行中任务同样跟随员工当前 Runtime：用 `agents update ID --file`（`runtime.profileId`）切换后，下一轮自动使用新 Runtime 并建立带交接标记的新会话，员工先通过 `read_console` 回顾本人控制台历史再继续；`tasks console` / `console-content` 可查看该交接总结，`session.runtime_changed` 事件进入协作记录。

员工 `systemPrompt` 表示通过 Runtime 系统/developer 指令传递的长期工作法，而不是每轮用户正文。完整工作流只给经理；环境与可咨询成员目录在指令层。已有配置、任务新指令和精确澄清命令不新增参数或权限，帮助/schema 同步该含义。

CLI 专属于客户端：源码和安装版都只发现运行中的客户端，校验私有 endpoint 的实例 ID 后才读取会话/发送凭据；无 Web 目标、无 4310 回退。客户端退出、连接文件不安全或实例失配返回 CLIENT_UNAVAILABLE（退出码 5）。已移除 --target，废弃选项明确拒绝；help/schema 和输入校验保持离线。开发/隔离测试可用 --endpoint-file 指定客户端私有连接文件，不手填 origin。默认会话统一为 ~/.baton/cli-session.json（可显式 --session-file）；旧安装版 CLI 需要重新登录，不搬迁会话。普通 Web 设置不提供 CLI 安装入口。

新实例数据根默认 ~/.baton/workspace，当前位置由宿主私有启动定位提供；业务 SQLite、Trace、插件/MCP 与任务文件使用同一配置根，认证、CLI 连接发现和运行日志保留 ~/.baton。已有 Task/Run 路径不改写。

`baton storage get` 返回实际工作目录、执行文件、SQLite、配置和日志路径。设置页选择「切换并清除记录」，CLI 使用 `baton storage update --file location.json --yes` 确认。 输入文件只包含绝对路径 `workspaceRoot`。服务忙碌时返回 409。`restarting:true` 表示已受理，重启后再次 get 核对实际路径。确认切换工作目录后，清除全部任务、运行历史、自动化触发记录和沟通会话。原目录文件保留在原处，员工、角色、团队、工作流、自动化配置及账号继续使用。

`plugins import --file source.json` 安装时展开来源目录/所属 Git 仓库内的符号链接，形成不依赖原目录的普通文件副本；中文、空格等文件名保留。断链、循环、越界目标和特殊文件返回插件名/相对路径，整批不发布，不静默忽略。输入仍只有 url/path 二选一，`--help` 和 schema 同步说明，无额外兼容开关；员工选择及详情查询协议不变。

插件和 MCP 支持 `baton plugins delete ID --yes`、`baton mcps delete ID --yes`。先 `list --search 文本` 或 `get ID` 核对目标；没有 `--yes` 不发删除请求。删除会在同一事务中解除所有员工（含停用）的当前绑定。成功回执包含 ID、名称、deleted、受影响 employees 与 historyRetained；再 list 不显示、get 返回 404。历史冻结引用和文件保留，插件删除不影响独立 MCP。各操作的 `--help`/schema 与认证 HTTP 同步。

任务协作的界面配色不进入 CLI 文本/JSON；仍输出真实状态文字，不输出 `tone` / `statusCode` 等视觉元数据。

## 安装与连接

桌面「设置 → CLI」可安装用户级命令。源码运行 `npm run cli -- help`。


```bash
baton auth login --username admin
baton auth status
baton teams list
baton agents create --help
baton schema agents --json
```

TTY 隐藏输入密码；脚本使用显式 `--password-stdin`。没有密码命令行参数。会话私有持久保存，默认不因时间到期；不读取浏览器 Cookie、数据库或全局 Provider 凭据。`auth logout` 撤销本 CLI 会话。

## 配置

命令组包含任务、沟通（私聊/群聊）、自动化、员工、角色、MCP、插件、工作流、团队、Runtime 和数据存储，另有 `auth` 会话命令。根帮助的命令目录列出全部命令组，`tests/configuration-cli.test.mjs` 校验新注册的命令组不会漏列；组帮助列操作，操作 `--help` 和 `schema` 提供字段与 JSON 模板。沟通的 list/get/create/update/delete 按会话说明（列出私聊与群聊、读取会话消息与投递状态、打开私聊或新建群聊、修改群聊名称或成员、删除群聊），列表与桌面一样不提供搜索。默认可读文本，机器消费者显式 `--json`。

分页与顺序统一规则：所有 list，以及 tasks collaboration/questions/artifacts、automations triggers、communications get，默认每页 20、最新在前；`--page N` 读取第 N 页，`--all` 读取全部，二者不可混用。任务、沟通会话、自动化按最近活动；员工、角色、团队、工作流按创建（最新创建在前，编辑不改变位置，App 目录页同序）；插件和 MCP 按安装时间；协作记录、待答问题、交付记录、触发记录和沟通消息按时间。Runtime（固定 9 个 Provider，与设置页同序）与 MCP 工具没有时间字段，保持固定顺序。

角色：`roles list/get/create/update/delete` 管理共用名称、提示词及插件/MCP选择的角色；list `--search` 与界面一致，按名称和提示词匹配。update 为部分更新（至少 name/prompt/extensionSelection 一项），delete 需要 `--yes` 且仍有员工（含停用）绑定时拒绝并列出员工。员工以有序、不重复的 `roleIds` 数组绑定一组角色，省略保持不变、[] 全部解绑；旧 roleId/null 输入明确拒绝；角色提示词并入该员工沟通与任务执行的应用系统/developer 指令，不进入每轮用户消息。角色编辑只影响之后创建的任务与后续沟通投递，冻结 Task/Run 快照保持原文本；删除角色不改写历史快照。

员工通过 `runtime.profileId` 引用连接，扩展只接受完整 `extensionSelection:{pluginIds:[],mcpIds:[]}`。拒绝单 Skill、员工 `mcpJson`、手工路径及派生字段。工作流用 `staffingGuidance` 表达人员需求；员工仅 business/manager 两类，仓库说明写入 systemPrompt；拒绝 developer 与 repository 输入。`pluginSources`、工作流 `ownerRole/repositoryPath/reuseOwnerFrom` 不属于当前写入协议。

插件：`plugins list` 只列已装摘要；`plugins get ID` 按需返回 Skill/Subagent/Hook 详情。`plugins import --file source.json` 接受 `{"url":"https://…git"}` 或 `{"path":"/absolute/plugins"}`，一次原子安装来源全部 Claude/Codex 插件，返回插件摘要与拆分 MCP 摘要；任何条目失败则整批不发布。不再接受 discover/sourceId/pluginName 或安装信任参数。自带 MCP 另入 MCP 市场，员工单独选择，不随插件启用。`mcps create --file mcp.json` 安装单服务 JSON，支持 stdio/SSE/Streamable HTTP，九种 Runtime 均可用；`mcps get ID` 返回脱敏 JSON。安装不执行 Hook/依赖、不自动绑定。员工 create/update 可指定 status 为 active/inactive。详细字段用操作后的 `--help` 查看，在线市场暂不提供。

市场来源遵循 Claude/Codex 的 Git/本地部分规范：相对目录、local/path、HTTPS github/url/git-subdir，支持 ref 和完整 sha（sha 优先），安装所有条目并保留真实提交。不执行 npm/archive/command 来源，遇到时整批失败。`plugins list` 的 Runtime 列只列支持项；`plugins get ID` 的 compatibility 给出九种 Runtime 的 supported/reasons，组件注明 providers。静态支持不代表依赖、CLI 或账号已实测。不兼容的员工选择由 HTTP 拒绝。stdio MCP 额外提供 cwd（绝对路径）/env_vars（变量名数组）时由九种 Runtime 共用私有启动器处理。

`runtimes models PROVIDER` 返回真实模型/思考等级目录；`effort` 空值使用 CLI 默认。详细参数以当前命令帮助为准。

## 任务

- `tasks create/start`：创建与启动分开。
- `tasks list/get/progress`：摘要、任务事实和当前进展。
- `tasks collaboration/questions/artifacts`：协作、未答问题与交付元数据。
- `tasks message/reply`：发消息（recipientAgentId 可选，省略默认给当前 Run 项目经理；显式指定则发给该成员），或精确回复待答人类问题。
- `tasks terminate/delete`：终止后保留历史，删除须显式 `--yes` 且任务已停止。

历史执行可用 `--run RUN_ID` 指定，Run 须属于任务。写消息需要已启动的 Run；回复必须匹配当前未答问题。最终任务完成由 客户端的人类确认。

任务输出不递归展开员工提示词或完整冻结配置，关联信息通过 ID/名称引用，按需用对应命令查询。

## 输出与失败

`--json` 成功为 `{ok:true,data:...}`，失败为 `{ok:false,error:...}`。普通文本错误写 stderr；交互密码提示也只写 stderr。

退出码：0 成功，2 输入/用法，3 登录/会话，4 服务拒绝，5 连接/超时/不确定响应，130 交互取消。写入不自动重试；连接中断后先读取核实，再决定是否重发。

输入文件最大 1 MiB，HTTP 响应最大 16 MiB，请求限时 120 秒。会话目录/文件要求当前用户、0700/0600，拒绝符号链接。命令只走认证 HTTP，不直接访问 Store 或 Runtime。

## 当前 Runtime 与客户端登录

`runtimes` 仅有 list/get/update/test/models；固定 Claude Code 和 Codex，不能 create/delete/命名。update ID --file patch.json 接受 model、effort、enabled 的非空部分对象；ID 或固定 Provider 名称可引用。models PROVIDER 不再支持 --executable。停用阻止新的 Provider 调用，不取消已运行调用；历史快照不变。

安装版默认安装 Shell 命令，无需手动点击。CLI 默认复用已登录客户端的正式委托授权，客户端未登录且无独立 CLI 会话时才需 `auth login`。显式 --session-file 使用独立会话；auth logout 只撤销独立会话，共享授权请在客户端退出。实例重启自动更新共享凭证，CLI 不跟随旧端口、不读取浏览器 Cookie/数据库。

DeepSeek Harness 的 CLI 入口为 runtimes list/get/update/test/models，按 dsh 或固定 ID 引用；runtimes models dsh 返回本机 SDK 的 Provider/模型ID 和逐模型档位。update --file 支持 model、effort、enabled，DeepSeek Harness effort 接受空/off/low/high/max，其他 Provider 不接受 off。员工仍只绑定 profileId 和选择扩展版本，不新增 Token/Base URL/可执行路径参数。help/schema/默认文本/显式 JSON 均同步第三个 Provider；test --yes 真实调用 DeepSeek Harness。当前仅内置 DeepSeek 路由；Subagent/command Hook 按 docs/26 原生映射，未映射字段明确拒绝。

Runtime 展示名称为Claude Code、Codex、DeepSeek Harness、Cursor、Gemini CLI、Qwen Code、Kimi Code、Pi、OpenCode；固定 Provider ID、执行文件与能力边界见 [多 Runtime 接入](29-runtime-providers.md)。服务通过与执行相同的 CLI 环境检查可执行文件（不运行模型、不读取凭据）；Store 注入该只读事实，在 list/get 返回 installed 和实际 enabled。未安装或客户端 PATH 找不到可执行文件时 enabled=false、界面开关关闭并锁定，HTTP/CLI 拒绝修改 enabled 和发起新调用；安装检查不改写用户开关偏好、员工或 Task 冻结事实。安装/PATH 修复后重开客户端或重新进入 Runtime 设置重新读取；已安装但未登录不属于未安装。

插件兼容性由统一的源标准执行计划计算（docs/26）。`plugins list/get` 与员工选择共用当前结果；已有插件不需重装，旧 providers 不作为新 Runtime 的能力门禁。`mcps create/get` 的 cwd/env_vars 在九种 Runtime 中经统一私有启动器保留；无新增导入开关或手工降级字段，命令/输入 schema 不变。新增绑定的执行计划摘要为服务生成，CLI 不接受用户伪造引用。

插件兼容语义补充：Runtime v3 对已知 Claude 模型别名在其他 Provider 继承目标模型，保留原名供执行计划核验；不声称使用同一个模型。描述的单行冒号仅在调用私有投影规范化，未知 YAML 结构/标签仍拒绝。list/get 将格式异常限定到相应插件的兼容原因，错误仅包含相对组件路径及行列；既有命令、输入 schema 和关联引用格式不变。

插件导入部分成功时返回 warnings（plugin/component/path/message）；默认文本明确打印 ⚠️ 与每项路径/原因，JSON 保留结构化数组。相应插件 get 可再次查看，不输出原始错误组件正文。

任务协作改为仅角色沟通，文本/JSON 新增 startMessageId（应用本轮输入 ID）。tasks message 的 recipient 直接路由至所选员工，failed 任务拒绝发送；tasks progress 优先提示原员工重试。CLI 不新增恢复或最终确认权限。每 10 秒巡检为空闲的进行中任务唤醒经理，到期的瞬时故障由巡检唤醒。

tasks progress 不再输出 openDefects；任务与执行摘要不再提供独立问题计数。问题、修复与核验反馈使用 tasks collaboration 查询，tasks message/reply 发送。无新增参数或权限，最终确认仍在客户端；旧清单消费者应改用角色沟通记录，无需重置实例。

沟通恢复及任务控制均使用本文 CLI 命令和桌面同一 HTTP，Runtime 启动鉴权规则不变。

任务仓库基准由内置工具 Hook 自动登记；当前文件 changes/diff 由客户端与 CLI 共同调用现有只读接口。员工/插件/MCP 配置协议不变，用户无需绑定额外插件。

automations list/get/create/update/delete/trigger/triggers 与 App 使用同一认证 HTTP。create 字段继承任务内容/成员/工作流/验收要求，附 cron、enabled（默认 true），时区由本机解析，拒绝 timeZone 输入；update 是非空部分更新。list 支持 --search/--status enabled|disabled/--page，triggers ID 支持 --status/--page，两者 --all 显式逐页请求。trigger ID 立即运行，不改变下次计划时间，返回 started/failed/skipped；失败无新 Run，不能当作已执行。历史配置不倾倒在列表，详情返回 ID 关联；已有记录的自动化只能停用，不允许删除历史。普通 tasks list 只查普通任务；tasks create 不接受 priority。操作管理与提前确认在客户端，自动化的人类协作入口明确拒绝。

`tasks members TASK_ID [--run RUN_ID]` 查询当前成员；附 `--file FILE.json`（或 `-`）完整替换 `{ "memberAgentIds": [...] }`，使用同一认证 PUT /api/runs/:id/members。经理可用其目录 ID 或当前 Run ID，但不能重复；不能移除经理或有未结投递的成员。历史快照保留。teams create/update 均接受 status=active|inactive，创建默认 active，与 App 名称旁“可用／停用”单选一致。tasks message 在存在待人类澄清时拒绝，须 tasks reply 精确回复。

普通任务和自动化的 workflowTemplateId 都可省略、null 或空字符串，使用固定默认协作提示；显式无效 ID 拒绝。CLI schema/help 与 App 选填项一致；任务摘要默认工作流为 `{id:null,name:"默认协作"}`。tasks members 允许所有非终结状态（含失败与待验收），归档、完成、取消仍拒绝；经理与有未结投递的成员仍不可移除。改名同步头像文字，历史冻结身份不改写。

`agents list --role ID_OR_NAME` 按当前绑定角色精确 ID 或唯一名称筛选；同名歧义拒绝并要求 ID，不存在的角色明确失败。与 --search 组合后分页/--all，和 App 角色下拉一致。沿用受认证 /api/agents、/api/roles 的目录读模型，不新增写入字段或权限。角色卡片移除 ID、创建时间与绑定人数仅属呈现调整，CLI ID 仍用于关联。

自动化任务标题统一为 `自动化名称#yyyy-MM-dd HH:mm:ss`（当地时区、24 小时制；定时取计划时刻，手动取触发时刻）。触发列表首列展示真实任务标题；HTTP/CLI 的触发回执、列表和 latestTrigger 返回 taskTitle，未生成任务为 null；不重写历史任务名称。

同任务并行无需新增输入字段：App/CLI 创建/启动的目标、成员、可选工作流、验收标准及默认值一致。经理可批量派工，不同员工并行，同员工排队。`tasks progress` 文本/JSON 的 activeTraces 返回所有运行 Trace，pendingDispatches 返回所有 claimed/queued/waiting；不再把 currentFocus 当作唯一执行者。failed 且有在途成员时 nextAction 提示收尾，`tasks terminate --yes` 同时停止全部调用（包括失败后收尾者）。重试/最终确认继续保留客户端边界。

任务草稿双端对齐：App「保存草稿」对应 `tasks create --file task.json`，返回 status=backlog 且没有 Run；`tasks list --status backlog` 筛选草稿，`tasks get ID` 查询，`tasks update ID --file patch.json` 编辑，`tasks start ID` 显式开始，`tasks delete ID --yes` 删除。App「保存并开始」对应 `tasks create --file task.json --start`。字段、默认值、冻结快照与失败回执保持一致；任务创建校验未放宽。

插件/MCP list 通过认证 HTTP 使用服务端 page/search，每页20项，--all 逐页收集；默认和 App 相同。delete ID --yes 对齐 App 确认删除：软删除并解除所有员工（含停用）的当前绑定，返回 employees ID/名称及 historyRetained；无需先手工解绑，独立 MCP 不随插件删除。详情/创建/导入/编辑字段不变，删除后的旧 ID 详情404、重新绑定失败。

tasks message/reply 的 JSON 支持 attachmentPaths（本机文件路径数组）与 attachmentIds（同一 Run 已上传引用）；两者合计最多10个，单文件最多20 MiB。CLI 以二进制经认证 HTTP 上传后提交附件 ID，不读取数据库。content 必填，有附件时可为空字符串；reply 仍要求精确 replyToMessageId。回执 message.attachments 与 collaboration 列表包含附件元数据；错误/归档/自动化边界同 App。示例：{"content":"参考附件","attachmentPaths":["/absolute/参考图片.png","/absolute/说明.txt"]}。

roles create/update 的 schema 与 App 同步增加 extensionSelection，必须同时提供 pluginIds/mcpIds，均引用已安装版本；创建省略为空，更新省略保留，两个空数组清空。roles list/get 返回选择 ID；agents list/get 的 inheritedExtensionSelection 表示角色继承来源，runtime.extensionSelection 仍为直接选择。保存时校验 Provider 兼容及合并命名空间，执行自动去重。automations delete ID --yes 仅删除停用自动化，同时终止关联执行并永久删除全部任务和触发记录，返回 taskIds/runIds；与 App 删除确认一致。

## 分页与按需读取契约

员工、角色、团队、工作流、普通任务列表统一由认证 HTTP 服务端过滤/分页，`--all` 顺序读取全部页；详情使用精确 ID 端点。普通任务自动排除自动化任务，角色/工作流名称经轻量关联目录解析并检查唯一性。`tasks progress/questions` 读取 compact 状态；collaboration/artifacts 用消息/文件游标映射 `--page`，保留总数与 hasMore。分页是读取方式调整，不减少 App/CLI 管理能力。

`runtimes models PROVIDER [--refresh]`：默认共享 30 秒缓存，--refresh 重查；并发刷新仍合并正在执行的相同查询。失败不缓存。附件路径流式上传，不再整体读入内存，单文件 20 MiB 和每消息 10 个上限不变。

派工协议纠错不增加 CLI 写入能力或创建参数：App/CLI 共用 Store，单人/多人指令均完整定向送达。progress 保留真实失败 Trace 和失败原因，协调格式最多自动纠正一次，重复拒收为 failed；客户端重试继续原成员。collaboration 仍只有角色沟通，不混入纠错系统提示；已存在创建/查询/成员管理的字段与默认值不变。


工作流画布与 CLI 使用同一 JSON：nodes 支持可选 type（process/condition，默认process）、description（完整正文）、position:{x,y}；staffingGuidance 改为选填，节点最简只需 title，省略ID生成 node_N。edges 保存连线 source/target/condition/description，condition为默认空的自然语言分支条件（最多2000字符），省略ID生成 link_N，dependency 默认false、handoff默认true；普通交接可回路，前置依赖不可成环。同向节点对不重复、不自连。提供 edges 后节点关系必须与之相符或省略，让 Store 派生 dependsOn/handoffFrom；省略 edges 则使用节点关系。节点1–100个，连线最多300条，坐标有限且绝对值不超过100000，正文最多20000字符。create/update 的 schema、渐进帮助、文本/JSON回读、空数组及错误语义与 App 一致，update仍完整替换；先get再编辑时仅提交schema列出的输入字段。列表、搜索、分页、详情、删除及任务创建工作流选择保持原命令。图形坐标不是执行权限或派工绑定；任务冻结后，经理按系统指令读取 workflow.md。

条件节点按证据选择满足条件的一条分支，由经理解释推进，不执行代码表达式；CLI 与 App 的process节点最多一条出口，多出口需显式指定condition；sourcePort/targetPort为可选top/right/bottom/left，非法值拒绝。create/update及新任务冻结当前模板由同一Store校验。已有冻结Task/Run不重写。省略 type 归一 process，未知类型/非文本或超长 condition 均拒绝。

未填写交付要求时，流程节点默认交付可验收文件，条件节点默认说明判断证据与理由并交回经理，不要求每次判断生成独立文件。

画布工作流可直接用于CLI启动：`baton tasks create --workflow ID_OR_NAME --file task.json --start`。当前工作流精确ID优先，名称须唯一；不接受仅在历史任务中的已删模板。文件中的workflowTemplateId若非空须与选择ID一致，否则USAGE且无任务写入；名称不存在/重名分别NOT_FOUND/AMBIGUOUS_REFERENCE。省略--start保留草稿语义；启动失败仍返回已创建任务ID。复用已冻结的节点/条件/连线说明、经理读取文件和同一Run执行链，无独立图执行引擎；最终验收仍仅客户端。

任务级经理：tasks create与automations create必填managerAgentId，为最终所选员工集合中的可用员工ID；不根据Agent.kind推断，不自动选择第一人。选择团队与个人的并集规则不变；automations update省略保持，移除所选经理则同时指定新经理，否则拒绝。Task/Run使用冻结配置与独立经理会话，不改目录员工。员工kind仅保留存储字段，新建省略默认business；App隐藏类型，CLI帮助不赋予类型业务含义。
MCP工具列表：baton mcps tools MCP_ID [--refresh]，返回tools、total、checkedAt，包含工具名称/说明和输入/输出schema，45秒超时，成功缓存60秒，失败明确返回错误且不缓存。使用受认证POST /api/runtime/mcp-marketplace/:id/tools，过期/已删ID拒绝；不读取数据库或绕过私有配置管理，不调用具体工具。

mcps tools支持--search名称/说明筛选后分页，默认每页20条，--page N与--all互斥；--all返回全部匹配工具。输出tools、匹配total、服务availableTotal、page/pageSize/totalPages/hasMore及checkedAt；与App详情搜索和20条分页相同，查询只读取一次工具定义。

一键整理和缩放是图形呈现操作，CLI无需视图命令；可通过既有workflow完整替换写position与可选端口，读取结果相同。CLI创建/编辑、查询与任务启动均遵循单出口规则，不要求调用者手工补齐图形默认值。

新增原生 CLI Runtime 的事件、会话、模型目录和扩展边界见 [docs/29](29-runtime-providers.md)。本轮不将 Claude/Codex 插件方言直接标记为新 Runtime 兼容；未支持的扩展拒绝绑定，不能静默忽略。

新增六种 Runtime 的基础 Skill/可适配 Command 插件、原生 MCP、私有配置及不兼容组件边界见 [多 Runtime 接入](../docs/29-runtime-providers.md)。App 市场详情“检查兼容性”与 CLI `plugins check-compatibility ID` / `mcps check-compatibility ID` 等价；仅刷新当前目录摘要，不改写安装、员工/角色绑定或历史。

runtimes models 的新增目标返回原生可选模型与逐模型 levels，非统一空目录；runtimes update 同一 model/effort 校验。OpenCode effort 可以是模型目录里的自定义 variant（单行安全标识），其余按 Provider 集合校验；Cursor/Gemini/OpenCode 非空 effort 需 model。工作文件与快照的播放器在客户端提供。CLI 的 `tasks file`、`tasks artifact` 返回 audio/video、binary、mediaType、bytes 和空正文；`tasks download` 与 `tasks artifact --output` 可保存对应媒体原字节。

当前存储归属以 [配置目录与工作目录](30-storage-layout.md) 为准：配置、认证、Runtime 与扩展保存在 `~/.baton`。业务数据库与历史索引位于 `~/.baton/sqlite/`，执行文件位于工作目录。清除所有数据会清除当前工作目录和业务 SQLite，保留配置和登录。插件/MCP 列表与 Runtime 设置使用私有 JSON，SQLite 只存业务关联及配置提交 revision。

员工启动目录：新普通任务与自动化采用 `<工作目录>/tasks/<TaskID>/<RunID>`；沟通采用 Store 首次分配并持久保存的 `<工作目录>/communications/<会话ID>`，群聊成员共享文件目录但原生会话独立。既有任务路径不重写，已分配的沟通目录不随工作根切换；目录变更重建模型上下文并保留聊天历史。内部附件、提示词和执行内容仍由 Run Files 管理，详见 docs/30-storage-layout.md 与 docs/17-communication.md。

工作目录定位只持久化 workspaceRoot，records 路径固定由 workspaceRoot/records 推导；storage.json 不接受 businessRoot。App/CLI 返回的 businessRoot 为只读计算结果，开发实例通过独立工作根隔离，见 docs/30。

## 共享协作输入与报告通知

任务协作与 App 共用 Run 公开消息增量和经理报告通知合并。collaboration 的多条来源可关联同一个 dispatchId/Trace，代表同一次协调，不代表独立调用；progress 不重复列出已合并通知。当前消息输入、管理字段、创建/启动及最终客户端验收协议不变。

草稿编辑与 App 等价：`tasks update ID --file patch.json [--workflow ID_OR_NAME] [--start]` 仅编辑未启动且没有 Run 的普通任务，返回同一任务 ID/title/status 回执；至少提交一项，省略字段保持，`acceptanceCriteria: []` 清空、`workflowTemplateId: null`/空串恢复默认协作。提交 memberAgentIds/teamIds 中任一字段时以两者并集替换完整成员，省略经理保留原值，移除原经理时须同时指定新经理；团队由 Store 展开，调用者不用手算。保存重新冻结当前所选员工/经理/工作流，创建时间与工作目录不变；其他状态、来源、ID、路径及 Runtime 字段不可写。`--workflow` 解析当前 ID/唯一名称，与文件非空 ID 冲突拒绝。`--start` 先 PUT 保存再 POST 启动，启动未确认时返回 `TASK_UPDATED_START_FAILED` 与 taskId，保留修改；先 progress 查询，勿重复更新。

插件 App/CLI 等价导入：url/path 输入可指向无清单的根 SKILL.md 或 skills/<目录>/SKILL.md，自动每 Skill 一插件，名称/完整描述来自 frontmatter。列表、搜索、分页、详情、导入、删除与 Git 手动更新均沿用插件协议与成功/失败回执；本地目录再次导入更新。无单独 Skill 资源或安装脚本执行。Skill 改名/移除使手动更新保留旧版本并报错；冻结任务与排队调用不变。

可选 Skill 元信息 allowed-tools/allowedTools 不再触发平台不兼容；App 详情检查兼容性与 CLI plugins check-compatibility ID 同步刷新旧目录摘要，保留同一安装 ID、源文件和既有绑定。get、导入、员工/角色选择共用当前兼容性结果，不新增参数，也不改变其他输入/失败规则。

任务和沟通的系统通知属于 Electron 原生呈现，CLI 不新增通知命令或宿主权限。App/CLI 仍通过相同认证 HTTP/Store 触发业务操作；只要客户端在线且登录有效，CLI 产生的同类已提交事件也走同一通知订阅，离线不补发历史。创建、启动、查询、沟通的参数、schema 与成功/失败语义保持不变。

CLI 输出、帮助与错误保持简体中文，不读取客户端界面语言；界面语言是客户端宿主偏好，不属于 CLI 可配置能力，App/CLI 业务语义不变。

automations get 的 automation.latestExecution 显示最近一次实际 Run 的标识、开始时间与当前状态；无实际运行时为 null。

无界面 Server 在容器内使用本节的独立 CLI 登录，然后由 `workspace-admin.mjs relay DIR` 调用同一回环管理 API。端点文件、会话文件、签发邀请及移除设备的命令见[工作空间部署](31-workspace-service.md#无图形界面接入-relay)。

`baton storage usage [--json]` 按需读取各项字节、可回收字节与统计时间。`desktop-diagnostics` 为桌面日志与崩溃转储合计。
`legacy-config`、`legacy-run-files` 和 `unknown` 分别表示旧版配置、旧版执行记录与未识别目录，同时返回 name、path。这些分类均只读。
`baton storage clean --target database|extensions|hidden-artifacts|logs [--older-than-days N] --yes` 显式清理一项。日志默认保留 7 天，N 为正整数。缺少 --yes 在发起请求前拒绝。
JSON 成功回执的 data 含 target、freedBytes、details。工作目录查询与切换仍通过 storage get/update。详见[存储用量与清理](30-storage-layout.md#存储用量与显式清理)。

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

`baton notifications test` 向已注册设备排队测试通知，返回 queued 数量；设备最近发送结果可在 Mac 设置查看。三条命令均支持 --json、--help。完整字段和六类事件见 `baton schema notifications`。
