# CLI

员工在群聊和任务中用最终正文的 `<mention:员工ID/>` 定向唤醒其他成员。CLI 代表人类发言，定向消息仍传任务 recipientAgentId / recipientAgentIds 或群聊 mentionAgentIds。需要显示标签时，在 content 对应位置写同一 ID 的标签。原文查询保留标签，不自动补写。


任务协作记录直接展示消息正文，包括原始 JSON 示例。

communications get 的 sequence 为会话内从 1 开始的序号。--page 2 向前翻页，--all 读取全部。

输入不符合资源契约时，CLI 与 HTTP 400 的 `error` 使用同一中文路径诊断。例如非法嵌套字段只显示其父对象。CLI 使用自身的错误码、退出码和恢复提示。

`baton notifications get` 和 `baton notifications update --file FILE.json` 管理通知偏好。

`commands/` 中每个资源文件维护命令说明、操作列表、示例及专用选项。字段及写入校验引用 `client/contracts/`。
`commands.mjs` 继续导出 `resources`、`guide`、`documentation`。完整机器目录的基线见 [catalog.json](../tests/fixtures/cli-help/catalog.json)。

`tasks file` 与 `tasks artifact` 返回音视频的 MIME、大小和媒体标志，`tasks download` 保存工作原件，`tasks artifact --output` 保存已校验的图片或媒体快照。播放器在客户端提供。`tasks file` 与客户端共用当前 HTML/HTM 的 10 MiB 上限；超过 512 KiB 时保留完整正文，不返回语法高亮。超限可用 `tasks download`。

等待自动重试时，tasks progress 的 pendingDispatches、tasks collaboration 的投递历史和 communications get 的 deliveries 均提供 autoRetry 对象，含 attempt、limit 和 ISO 时间 nextRetryAt。文本和 JSON 共用这些字段。

`tasks artifacts` 和 `tasks timeline` 使用 `hasMore` 和 `nextBefore` 翻页。`tasks progress` 用 `acceptanceReport` 返回本次提交验收的经理原文。

任务文件树与变更列表在分页前应用展示过滤；产物捕获遵循各级 `.gitignore` 并跳过缓存目录。`tasks artifacts` 和 `tasks timeline` 通过同一视图隐藏历史缓存。

tasks pin ID 和 tasks unpin ID 设置或取消置顶。任务目录按 pinnedAt、updatedAt 顺序分页。归档后清除置顶。

独立登录的访问及刷新 Cookie 保存在同一私有会话文件中，Server 按三天周期续期，最长 90 天。

`main.mjs` 执行资源命令，`workspace.mjs` 处理沟通及工作区读操作，`client.mjs` 负责已认证 HTTP 请求，`output.mjs` 格式化文本和 JSON。源码帮助使用 `npm run cli -- help`，操作示例见 [配置 CLI](../docs/21-configuration-cli.md)。

tasks collaboration 与桌面共用原文投影。列表分页、--all、时间戳和字段不变，视觉累加及本地时间标签只属于 App。

安装版默认 endpoint 为 `~/.baton/desktop-endpoint.json`，宿主委托授权在同一目录。旧 `~/.baton/desktop` 由安装版首次启动停机搬迁，CLI 不访问认证数据库、不自行迁移或回退旧目录。storage get 输出的 configurationRoot、命令帮助和连接校验同步新位置。

任务与长期沟通统一调用桌面认证 HTTP；cli/workspace.mjs 负责沟通命令、控制台持续读取和文件命令，client.mjs 流式下载不覆盖目标文件。现有配置 CRUD 保留，恢复资格、会话和路径规则由服务判定。完整命令矩阵见 docs/21；验证 tests/cli-workspace.test.mjs 与 scripts/test-app-cli-parity.mjs。

任务协作正文与 App 共用保存结果：原生回复含正文和唯一尾部协调 JSON 时，前文与其中非空、不同的 summary 按原顺序保留，相同文本只显示一次。既有消息不重写；完整原始回复仍可从对应控制台读取。命令、输入 schema、输出字段及任务状态语义不变。

扩展目录内容变化不再触发整树 SHA256 拒绝；插件详情、员工绑定和任务启动与 App 共用该规则，既有冻结引用也生效。清单文件摘要、执行计划和路径读取规则仍校验；命令参数、输入 schema 与输出字段不变。

任务 `message/reply` 支持 JSON `clientRequestId` 或 `--client-request-id`；同 Run 原命令重试返回原消息和 `replayed=true`，变更输入明确冲突。精确回复重试交 Store 判定已保存事实。带本机附件的重试按协作分页核对同请求原附件的名称/大小/摘要并复用 IDs，不下载完整工作区或重新上传已绑定文件。帮助/schema/文本和 JSON 保留该引用，详见 docs/21。

纸张设计继续落地：待我处理、下一步/更多菜单、命令面板、列表/看板、详情抽屉、精确回复上下文、即时保存与一体化标题栏。共享 tokens 位于 web/tokens.css，组件位于 web/styles.css，compact.css 只保留密度。员工和扩展使用同一目录语言，窄沟通窗口保留首屏发送。扩展新增 usage=all|unused 筛选，App/CLI/HTTP/Store 同步，当前未删除员工或角色引用均算使用；搜索筛选先于分页，不改导入、编辑、执行或冻结协议。

`tasks list/get` 通过 `members` 和 `memberCount` 返回最新 Run 的当前成员，草稿使用所选成员。经理引用来源员工 ID。

核心管理能力与 App 对齐：员工搜索包含能力标签；团队支持启停；工作流依赖 dependsOn 与交接 handoffFrom 独立保存，交付定义为空时由 Store 补默认值。tasks create 接受 teamIds 与 memberAgentIds 并集，由 Store 展开可用团队中的 active 成员、去重并校验managerAgentId指向所选可用成员；不保存团队绑定。不再使用任务优先级。create --start 显式创建并启动，失败输出 TASK_CREATED_START_FAILED 与 taskId，先查询状态勿重复创建。任务列表按更新/归档时间降序，未知状态拒绝。

`tasks list --workflow ID_OR_NAME` 支持精确 ID 或唯一的当前/任务冻结名称；歧义须用 ID，不存在明确报错。与 search/status/archived 组合后分页，摘要包含 workflow 的 ID 与任务冻结名称，不返回完整工作流配置。

任务失败人工恢复在客户端继续原失败员工的投递与会话；CLI 提供同一恢复接口。progress 保留累计 attempts/脱敏错误，协作查询保留失败及恢复事件。

任务从团队与员工 ID 合并成独立成员集合，必须显式从所选员工中指定一位本次经理；团队不拥有任务或群聊。领域规则见 [领域模型](../docs/03-domain-model.md)，CLI 输入输出见 [CLI 指南](../docs/21-configuration-cli.md)。

任务创建可传 teamIds 进行批量选人，持久化使用 memberAgentIds；移除 --team。团队 managerAgentId 废弃，成员可空；员工删除保留持久标记及历史。详情只输出成员 ID/名称引用，不包含员工提示词/扩展配置。长期私聊和群聊由 communications 命令组覆盖。员工回复失败后，可用 message 和新的 clientRequestId 继续发送，或用 retry 和原 deliveryId 单独重试。

协作读模型仅返回员工、经理、人类之间的沟通消息；关联投递与执行元数据保留，系统事件不再单独生成记录行。sourceMessageId 关联同 Run 消息，不按正文或时间猜测历史。startMessageId 对应 Trace.inputMessageId，用于定位本轮提示词；完整执行事实和文件仍由控制台与 artifacts 查询。

本仓库仅提供客户端。CLI 配置/任务/auth 命令和参数不变，连接私有 endpoint，不提供服务器部署目标。

瞬时 Provider 故障按原投递自动重试，最多 3 次，每次等待 3 分钟。非瞬时错误或额度用尽才停止原投递，Run 进入 failed、Task 进入 blocked，等待人工恢复。

失败后保留脱敏错误并禁止新消息，修复后用客户端或 CLI 的恢复命令重试原员工投递和会话。只有确认的原生会话丢失允许重建一次；经理非终止安排仍尊重已有投递，验收后的协调跟进结算只保留审计事件。

工作流 artifactPaths 是规范工作目录相对文件/目录建议，可省略为空；任意业务根均可使用，不再强制docs。create/update/schema/帮助/文本标签同步；任务artifacts仍按实际不可变快照查询，当前目录浏览/下载通过同一认证 HTTP 的 files/file/download 命令完成。

plugins updates查询手动状态，check-updates等价于插件页“更新全部”：异步发起所有已安装Git来源更新，随后updates读取最终回执；重复在途请求合并。帮助/schema/输出与受认证HTTP同步，移除auto-update与自动周期配置。回执只含插件ID/原ID/名称，不倾倒其他资源；命令不创建任务或确认完成。Git网络由客户端服务处理。

MCP 新增 update ID --file patch.json，渐进帮助/schema 描述 name/description/content 部分更新、隐藏值保留与新版本回执。命令通过认证 PUT，不访问市场私有文件；省略 JSON 保留配置，成功后使用返回的新 ID。

pluginIds 仍选择完整插件：所选 Skill 原生注册、按需触发，不作为路径提示追加到应用系统指令；CLI 帮助/schema 同步此语义，输入字段和输出不变。内置历史工具通过 MCP tools/list 和服务说明提供能力，不在应用提示词重复工具清单。

员工扩展选择为空或省略时，不继承全局 MCP/插件或 Codex 账号 Apps；只加载所选服务与平台历史工具，保留 Runtime 基础文件/Shell 工具。`agents create/update --help` 和 schema 的 mcpIds 说明已同步；字段、输出与认证协议不变。普通资料和扩展选择变化不重建沟通原生会话，Runtime 连接变化另行记录。

员工 systemPrompt 作为 Runtime 的应用系统指令传递；完整工作流仅项目经理持有，执行环境及可咨询成员目录也属于应用系统指令。CLI 字段不新增，帮助/schema 已同步含义；任务消息和精确澄清仍走同一认证 HTTP。

CLI 仅连接运行中的客户端；源码/安装版统一通过私有 endpoint 发现、验证实例后才读取会话或发送凭据。不连接 Web、无 --target 或目标环境分支、不回退 4310；离线帮助/输入校验不访问服务。开发测试可指定 --endpoint-file。默认使用宿主发布的客户端授权；独立登录保存到 ~/.baton/cli-session.json，显式 --session-file 可隔离使用。

`plugins import` 同样支持来源目录/所属 Git 仓库内的文件与目录链接，安装为普通文件，中文/空格文件名不变；断链、循环、越界、特殊文件明确定位并整批回滚，操作帮助/schema 说明该语义。无新参数，不扩大员工选择或 Runtime 权限。

插件和 MCP 增加 `delete ID --yes`；帮助说明当前员工引用会阻止删除、冻结历史文件保留，插件与独立 MCP 不连带删除。搜索继续使用 `list --search 文本`，UI 布局不引入额外 CLI 协议。

`main.mjs` 处理命令；`commands.mjs` 汇总各资源帮助；`client.mjs` 负责认证 HTTP；`output.mjs` 渲染文本/JSON；`password.mjs` 隐藏终端密码输入。`baton` 是安装包内的 Electron Node 启动器。

`roles` 组管理员工可共用的纯文本提示词角色（list/get/create/update/delete，update 部分更新，delete 需 `--yes` 且被绑定时拒绝）；员工经 `agents create/update` 的 有序 `roleIds` 数组绑定多个角色，[] 全部解绑；旧 roleId 输入拒绝。角色文本并入应用系统/developer 指令，冻结任务保持原文本；语义详见 docs/03、22。


根帮助列命令组，操作帮助列字段，`--json` 返回机器输出。根目录由 `output.mjs` 的有序 `catalog` 生成，须包含全部已注册命令组和 `auth`（测试校验）；非配置类命令组（任务、沟通）的操作说明来自 `groupOperations`，其余使用通用说明。所有 list 与记录读取（协作记录、待答问题、交付记录、触发记录、`communications get`）默认每页 20、最新在前，`--page N | --all` 翻页；`communications get` 沿服务端游标翻页并拒绝已移除的 `--before`。Runtime 与 MCP 工具没有时间字段，保持固定顺序。默认复用客户端授权；独立登录才持久保存 CLI 自己的会话。CLI 不读取浏览器 Cookie 或 SQLite。密码仅隐藏交互输入或显式 stdin，不作命令参数。

任务命令经过同一 HTTP；创建和启动分开，写入不自动重试。最终验收确认保留在 客户端。完整命令和失败语义见 [CLI 指南](../docs/21-configuration-cli.md)。

共享协作投影的颜色和界面状态码不进入 CLI 输出；`tasks collaboration` 保留状态文字，补充 dispatchId、recipientAgentId、workflowNodeId、executionTraceId、attempts、nextRetryAt、error 等投递关联字段；traceId 仍表示发言来源。

扩展按完整插件：`plugins import --file source.json` 直接整批安装 Git/本机目录中全部 Claude/Codex 插件；自带 MCP 拆分后仍由员工单独选择。`plugins get ID` 查组件，`mcps get ID` 查脱敏 JSON，stdio/SSE/Streamable HTTP 均支持。员工只写 pluginIds/mcpIds，创建和更新均可设置 active/inactive；操作帮助/schema 同步当前协议。

市场内相对目录和 HTTPS github/url/git-subdir 条目一起安装，保留 ref/sha；不支持的 npm/archive/command 整批报错。plugins list 只加 Runtime 摘要列，get 按需展开 compatibility/reasons，help/schema 说明静态兼容不等于真实调用已通过。含 cwd/env_vars 的 stdio MCP 只支持 Codex；员工选择与 UI/API 使用同一兼容性规则。

重复 plugins import 按同来源地址＋插件名称覆盖；mcps create（含插件拆分 MCP）按安装名称覆盖，去首尾空格并区分大小写。当前员工引用原子切换，冻结历史不变，不兼容时整批拒绝。输入参数保持；help/schema、文本覆盖计数及 JSON replacements/employees/historyRetained 回执同步。

Runtime 命令固定为 list/get/update/test/models，按 ID 或固定 Provider 引用，model/effort/enabled 为非空部分更新，旧 create/delete/名称/自定义 CLI 路径明确拒绝。默认优先验证并使用宿主发布的父会话关联凭证；显式 --session-file 隔离独立 CLI 登录。logout 只撤销独立会话，共享授权在客户端退出。见 docs/14、15、21。

DeepSeek Harness 是第三个固定 Runtime；runtimes list/get/update/test/models 均支持 dsh 引用，schema 含 DeepSeek Harness off/low/high/max 和模型 Provider/ID 说明。员工通过 profileId 绑定；不新增凭据或可执行路径输入。模型目录真实启动本机 SDK 但不调用模型生成；test --yes 才调用模型。

Runtime 展示名称为 Claude Code、Codex、DeepSeek Harness，内部 Provider/CLI 命令仍为 claude-code/codex/dsh。服务通过与执行相同的 CLI 环境检查可执行文件（不运行模型、不读取凭据）；Store 注入该只读事实，在 list/get 返回 installed 和实际 enabled。未安装或客户端 PATH 找不到可执行文件时 enabled=false、界面开关关闭并锁定，HTTP/CLI 拒绝修改 enabled 和发起新调用；安装检查不改写用户开关偏好、员工或 Task 冻结事实。安装/PATH 修复后重开客户端或重新进入 Runtime 设置重新读取；已安装但未登录不属于未安装。

tasks message 在待验收时先返回 interactionOnly=true，表示以答疑投递。收件员工可按用户明确要求调用 resume_execution 恢复工作。要撤回验收并追加工作，消息 JSON 传 resumeExecution=true。重复请求须沿用同一操作和 clientRequestId。

tasks message 接受自动化触发记录中的 taskId，消息只投递到相应轮次。recipientAgentId 可省略，默认发给当前 Run 的项目经理；显式提供需为当前 Run 成员 ID。多人使用 `recipientAgentIds` 数组，按成员 ID 去重，每人独立投递一次。tasks reply 仍必须指定待答问题 ID，普通消息不会被猜成澄清回答；回执保留实际接收方。

插件/MCP 跨 Runtime 支持按源标准计划统一查询；既有安装无需重装，`plugins get` 可核对每种 Runtime 的当前原因。输入命令不新增兼容转换开关，MCP cwd/env_vars 在十四种 Runtime 共用私有启动器，详见 docs/26。

插件导入/查询共享源标准 v3：已知 Claude 模型别名在其他 Runtime 继承目标模型；单行描述冒号在原生投影规范化，未知结构明确拒绝。某个已安装插件格式错误在该条兼容原因中显示，不阻塞全部列表；原始源和冻结任务不改写。命令、输入 schema 和引用输出不新增转换参数。

插件 import 的 warnings 明确列出跳过组件；文本 ⚠️、JSON 结构化结果和插件 get 共享相对路径/原因。路径或完整性失败仍拒绝批次。

员工 kind 只接受 business/manager，schema/help 移除 repository 与 developer；仓库说明放 systemPrompt。当前员工 get 不展示废弃仓库字段。普通沟通使用独立 communications 命令组，与 Task 消息分开。

tasks collaboration 文本/JSON 返回普通任务的创建记录和角色沟通；消息包含 startMessageId；tasks message 指定员工直接送达，错误任务拒绝新消息。tasks progress 对 failed 提示恢复原员工投递。帮助/schema 同步以上含义；恢复命令复用原接口，最终完成仍由客户端人类确认。

tasks progress 移除 openDefects；问题报告与处理反馈统一使用 tasks collaboration 查询、tasks message/reply 交接。帮助/schema 同步此读模型变化，不增加命令或确认权限。

automations 新增 list/get/create/update/delete/trigger/triggers；列表与触发历史按页查询，--all 显式逐页读取，配置字段与 App 弹窗一致。update 支持 enabled 开关，停用后可删除全部对应任务及触发历史；trigger 的失败/跳过回执不代表任务已启动。tasks list 仅普通任务；priority 已废弃，输入/schema/输出同步移除。

任务成员查询/修改使用 tasks members TASK_ID，写入附 --file，完整成员列表含经理；App 编辑与 CLI 共用 Store 的状态、忙碌成员、唯一经理校验。团队创建支持 status，默认 active。

tasks/automations create 的 workflowTemplateId 可省略、null 或空字符串；默认协作不会隐式选取目录模板。automations 输入移除 timeZone，按本机当地时间执行。tasks members 支持失败与待验收等非终结状态，仍保护经理和未结投递成员。

员工列表支持 --role ID_OR_NAME，与搜索组合后分页；精确 ID 优先，名称需唯一。App 采用同一角色目录与 roleIds 绑定关系。

员工列表同时支持 --team ID_OR_NAME；`--team none` 只查未加入任何现存团队的员工，停用团队仍算归属。角色和团队共用一次 `/api/catalog-references` 读取，名称歧义或不存在分别返回 AMBIGUOUS_REFERENCE / NOT_FOUND。team 与 role、search、status 在服务端组合后去重、计数、分页；`--status all|active|inactive` 使用共享枚举并在 CLI 输入阶段校验。`--all` 保留同一条件读取全部页，不在 CLI 当前页补过滤。

自动化任务标题统一为 `自动化名称#yyyy-MM-dd HH:mm:ss`（当地时区、24 小时制；定时取计划时刻，手动取触发时刻）。触发列表首列展示真实任务标题；HTTP/CLI 的触发回执、列表和 latestTrigger 返回 taskTitle，未生成任务为 null；不重写历史任务名称。

并行任务不增加创建参数或开关：App/CLI 通过同一 HTTP 创建与启动，经理按任务指令批量分工。`tasks progress` 的 activeTraces/pendingDispatches 展示全部成员执行与队列；错误后仍有成员收尾时 nextAction 明示等待收尾后重试。`tasks terminate --yes` 停止全部成员，包含 failed 后仍在执行的成员；最终确认在客户端，失败重试也可通过 CLI 完成。

任务草稿：tasks create 默认只保存完整任务（backlog），tasks start ID 显式执行，create --start 对齐 App「保存并开始」。列表 --status backlog、详情和删除沿用既有命令，不引入第二套 draft 状态或未完成字段协议。

插件/MCP 列表改为服务端搜索分页，--all 显式逐页收集；删除直达指定 ID，无需读取整个目录。plugins/mcps delete --yes 与 App 同为软删除＋全员工当前解绑，回执含受影响员工引用。

tasks message/reply 支持 JSON attachmentPaths/attachmentIds，CLI 保留二进制原字节，经同一认证 HTTP 上传、发送并返回引用；content 有附件时可空，最多10个/单文件20 MiB，具体字段见 schema。client.request 仅对 Buffer 使用 octet-stream，普通命令仍发送 JSON。

roles create/update 支持 extensionSelection，和 App 的角色插件/MCP选择一致；agents 返回 inheritedExtensionSelection 区分继承来源。automations delete ID --yes 仅接受停用自动化，删除全部对应任务和触发历史并先终止执行。

配置和任务列表现在直接使用服务端分页/搜索/筛选；`--all` 显式逐页取得结果，精确 ID 详情不扫描目录。`tasks progress/questions` 读取 compact 状态，collaboration/artifacts 按游标取得对应页。角色/工作流名称通过轻量引用目录解析，仍拒绝歧义。`runtimes models PROVIDER --refresh` 重查目录；Claude Code 配置了网关时，与 App 一样按当前地址请求 GET /v1/models，返回实际模型 ID，查询失败可手工指定模型；任务附件以流上传，仍限 20 MiB。App/CLI 字段、默认值与失败语义不变，最终确认仍只在客户端。

任务协议纠错与客户端共用后端：progress 展示原成员的真实错误和状态；协调格式一次纠正后仍失败则由客户端恢复。没有新增 CLI 派工字段或重试/验收权限；角色协作记录不加入平台纠错消息。


workflows create/update 支持最简节点title/description（id省略生成node_N），可选人员需求/交付字段/position，以及有正文的edges；edges提供时为关系来源，节点dependsOn/handoffFrom同时提供必须一致，否则由Store派生。默认普通交接允许返工回路，dependency=true的前置依赖禁止成环。schema/help/文本与JSON回读同步App画布；不新增CLI执行或人类确认权限。



执行画布工作流：`baton tasks create --workflow "工作流名称或ID" --file task.json --start`。文件提供title、objective、memberAgentIds/teamIds；省略--start只存草稿。工作流名称必须唯一；和workflowTemplateId同时指定时需为相同ID，冲突不创建任务。节点、分支和连线提示词冻结为workflow.md，由经理读取；执行/协作与App一致，完成在客户端确认。

任务经理现由tasks create/automations create文件中的必填managerAgentId从所选员工中指定，所有员工都可担任；员工kind保留但不影响身份。自动化部分更新可单独切换经理，不能移除经理而不重选。原Task/Run和成员会话保持冻结。
mcps tools ID [--refresh]查询真实工具名称、说明、inputSchema/outputSchema及total/checkedAt，支持stdio/SSE/HTTP，仅列工具不调用；45秒超时、60秒成功缓存，失败不缓存。get仍只查询脱敏安装详情。

mcps tools支持--search名称/说明筛选后分页，默认每页20条，--page N与--all互斥；--all返回全部匹配工具。输出tools、匹配total、服务availableTotal、page/pageSize/totalPages/hasMore及checkedAt；与App详情搜索和20条分页相同，查询只读取一次工具定义。


Runtime list/get/update/test/models 覆盖十四项，可用固定 ID、Provider ID 或完整显示名；模型默认/手工输入、已安装开关及 effort 和 App/HTTP/Store 同步。原生插件/子代理/MCP 投影及逐组件兼容边界见 docs/29，不把静态支持当真实账号验证。

新增六种 Runtime 的基础 Skill/可适配 Command 插件、独立子代理、原生 MCP、私有配置及不兼容组件边界见 [多 Runtime 接入](../docs/29-runtime-providers.md)。App 市场详情“检查兼容性”与 CLI `plugins check-compatibility ID` / `mcps check-compatibility ID` 等价；仅刷新当前目录摘要，不改写安装、员工/角色绑定或历史。

插件/MCP check-compatibility 逐 ID 显式刷新目录兼容性；纯 Skill 插件可绑定新增六种 Runtime，专用组件按原因拒绝。

新增六种 runtimes models 查询原生候选和逐模型 levels，App/CLI 相同。effort 为原生思考档位，OpenCode 支持模型目录自定义 variant；Cursor/Gemini/OpenCode 非空 effort 需要 model。

`storage get` 查询路径。设置页选择「切换并清除记录」，CLI 使用 `baton storage update --file location.json --yes` 确认。 输入文件只包含 workspaceRoot，服务忙碌时拒绝切换。确认切换工作目录后，清除全部任务、运行历史、自动化触发记录和沟通会话。原目录文件保留在原处，员工、角色、团队、工作流、自动化配置及账号继续使用。

当前存储归属以 [配置目录与工作目录](../docs/30-storage-layout.md) 为准：配置、认证、Runtime 与扩展保存在 `~/.baton`。业务数据库与历史索引位于 `~/.baton/sqlite/`，执行文件位于工作目录。清除所有数据会清除当前工作目录和业务 SQLite，保留配置和登录。插件/MCP 列表与 Runtime 设置使用私有 JSON，SQLite 只存业务关联及配置提交 revision。

员工启动目录：新普通任务与自动化采用 `<工作目录>/tasks/<TaskID>/<RunID>`；沟通采用 Store 首次分配并持久保存的 `<工作目录>/communications/<会话ID>`，群聊成员共享文件目录但原生会话独立。既有任务路径不重写，已分配的沟通目录不随工作根切换；目录变更重建模型上下文并保留聊天历史。内部附件、提示词和执行内容仍由 Run Files 管理，详见 docs/30-storage-layout.md 与 docs/17-communication.md。

执行正文与校验记录位于 `<工作目录>/records`，业务数据库与历史索引位于配置根的 `sqlite/`；沟通 cwd/上传附件在 `<工作目录>/communications/<会话ID>`。不再创建 `.baton/desktop/baton-runs`；配置仍在 Home。路径与目录切换契约见 docs/30。App/CLI storage get/update 使用同一 HTTP 定位，不直接读取数据库。

工作目录定位只持久化 workspaceRoot，records 路径固定由 workspaceRoot/records 推导；storage.json 不接受 businessRoot。App/CLI 返回的 businessRoot 为只读计算结果，开发实例通过独立工作根隔离，见 docs/30。

## 共享协作输入与报告通知

任务协作读模型与 App 共用多来源报告通知合并：多条角色消息可以关联同一个真实投递/Trace；不增加 CLI 命令或输入字段，不把背景已读当执行结束。

tasks update ID --file patch.json [--workflow ID_OR_NAME] [--start] 与 App 编辑草稿等价，仅普通 backlog 且没有 Run 可写。部分字段省略保持；memberAgentIds/teamIds 任一提交则替换完整成员，经理须属于最终集合，验收 [] 清空、工作流 null/空串恢复默认。保存冻结当前选择，保留 Task ID/创建时间/目录，不创建执行。启动未确认用 TASK_UPDATED_START_FAILED 回报 taskId，修改保留，先查询状态勿重复提交。

`plugins import --file source.json` 同样支持裸 Skill 仓库或目录（根 SKILL.md 或 skills/<名称>/SKILL.md），每个 Skill 自动包装为同名同描述插件。后续 list/get/delete、updates/check-updates 与普通插件相同；本地目录重新 import 更新，不新增 Skill 命令。

Skill allowed-tools/allowedTools 不参与平台兼容性判断；已有插件用 `plugins check-compatibility ID` 刷新目录摘要即可，无需重新导入。get、员工/角色绑定与 App 使用同一当前计算，字段保留，其他不兼容原因仍拒绝。

automations get 包含最近实际运行 latestExecution；列表中的 latestTrigger 仍包含跳过及失败的触发。


### 任务时序图

`baton tasks timeline TASK_ID` 通过同一认证端点读取 App 时序图所用的消息、执行起止、版本化文件快照与运行里程碑。默认读取最近执行的 20 条，最新在前。用 `--run RUN_ID` 选择同任务的历史执行，`--page N` 或 `--all` 翻页，`--limit N` 设置每页 1–100 条。为取得原问题，将答复行的 `replyToMessageId` 用于 `--at message:<原问题ID> --limit 1`。当前运行时活动按需加 `--runtime`，等待资源和实际执行区间保留各自的时间语义。机器读取加 `--json`。

`baton storage usage [--json]` 查看分类用量。桌面日志与崩溃转储合计只读，旧版目录和未识别目录分别附路径。`baton storage clean --target logs --older-than-days 7 --yes` 清理指定时间以前的运行日志。其余目标及确认规则见 `baton storage clean --help`。

使用 `baton usage --by model` 检查全局 Token 与已报告费用。tasks usage、agents usage 和 automations usage 查询指定对象，均支持 --json。总数和模型排行按单次用量计算，缺少基线的续接只计调用次数。时间边界和分组详见[CLI 指南](../docs/21-configuration-cli.md#token-与美元用量)。

notifications get 与 update --file 使用本机认证通知接口，支持文本与 JSON。 [关注事项协议](../docs/34-push-notifications.md)

Baton 保留在菜单栏时可正常运行 tasks collaboration。CLIENT_UNAVAILABLE 分别报告连接文件、健康检查超时、端口与实例身份问题，连接目标仍由本用户的私有端点指定。

用 `baton plugins list --online --search brand` 浏览公共目录，再用 `baton plugins import --file source.json` 安装。文件可写 `{"catalogId":"brand-guidelines"}`。如需确保与预览一致，附上返回的 catalogRevision。

公共目录和手动 Git/本地目录导入均优先识别根 `marketplace.json`。Baton 格式可声明独立 Skill 和插件包，完整格式见[插件市场](../docs/15-employee-runtime-configuration.md#baton-市场清单)。

`plugins import` 遇到无效独立 Skill 或空 Baton 插件包时以服务拒绝退出，已安装版本和员工选择保留。纯 MCP 的 Baton 包将服务登记到 MCP 市场。

员工和角色的更新命令与界面共用配置；任务从下一条 Trace 读取本次保存的资料。

任务和沟通的 stop-execution 命令按 Trace ID 停止一次执行并返回回复 ID。

员工配置示例：`{"runtime":{"modelOverride":"sonnet","effortOverride":"high"}}`。写入 agents create/update 的 JSON；编辑时传空字符串恢复对应 Runtime 默认值。

在 runtimes update 的 JSON 输入中使用 `{"environment":[{"name":"APP_REGION","value":"east"}]}`。员工使用 `{"runtime":{"environment":[{"name":"APP_REGION","value":"west"}]}}`。省略数组保持原配置，[] 清空本层；已保存项可以仅传 name 保留值。通过 --file 文件或 stdin 提交。

`tasks file` 和 `tasks download` 的 `--path` 可直接使用任务报告里的本次 Run 的 Trace output 绝对路径。历史执行需用 `--run` 选中对应 Run。

`tasks retry-failed-node` 和 `tasks retry-orchestration` 与客户端共用任务恢复逻辑，一次恢复同一 Run 中仍失败的所有投递。节点 ID 用于校验当前失败，成功结果和手动终止记录保留。

`tasks timeline` 保留所有执行尝试和历史快照，文本标出当前文件不可见的路径，JSON 提供 `workspaceVisible`，桌面泳道再按 `tasks changes` 的路径筛选，删除路径仅显示删除快照。

## 任务项目与桌面导航

从 `baton tasks projects --help` 开始。项目操作为 create-project、update-project、move，列表和草稿读写复用 tasks 组，`--project none` 选择未加入项目的任务。

项目文件夹颜色由 Store 创建时随机分配，改名、归档、恢复均保留原值。`tasks create-project`、`tasks update-project` 和任务内的 `newProject` 使用同一输入契约，`color` 仅在输出中提供。

创建或编辑草稿时加 --start，成功回执中的 task 也保留已关联的 projectId。

员工记忆使用 `agents memories`、`agents update-memory` 和 `agents delete-memory`。通过目录引用解析员工，再由同一认证客户端调用[记忆接口](../docs/21-configuration-cli.md#管理员工记忆)。不直接打开员工数据库。

`communications` 支持群成员编辑、话题和 stop-discussion。转任务使用 `tasks create` 的 sourceChat，查询用 `tasks get` 和 `communications get`。运行时能力见 `runtimes get`。

communications message 省略 mentionAgentIds 时解析正文 @姓名，姓名后用空格或标点。显式数组优先，[] 广播。员工回复仅唤醒明确点名的成员。

baton mcps tools ID --oauth authorize|reauthorize|logout 分别发起本机浏览器授权、清除后重新授权或仅清除本机凭据。本机执行 baton mcps tools ID 或 --refresh 时，若服务需要 OAuth 且静默刷新不可用，会自动打开浏览器。创建或更新支持授权的远程 MCP 后自动尝试连接，connection.connected 为 false 表示安装已保存但连接失败，使用同一 ID 重试。

`mcps list --online` 搜索公共 HTTPS 和本机服务，`mcps import --file -` 从标准输入读取 catalogId 和可选 catalogRevision。HTTPS 连接失败会保留安装结果。本机安装必须提供所见 catalogRevision，工具探测失败会回滚。

GitHub 官方 MCP 在本机读取工具时自动打开设备码页，默认申请 read:user。登录使用本机浏览器，设备码与令牌不进入 CLI 输出。

普通任务的 `tasks reply` 支持 `selectedIndices` 精确选择冻结选项；可附自由文字与附件，答案和原问题精确关联。

单题可直接传 `content`、`selectedIndices`。多题从 `tasks questions` 读取 `clarification.questions`，用 `tasks reply` 提交一个 `replyToMessageId` 和按原题顺序排列的 `answers` 数组。每项可含 `content`、`selectedIndices`、`attachmentIndices`。附件下标从 0 开始，先计已有附件 ID，再计上传路径，每个附件必须恰好归属一道题。缺题或答案无效时整批拒绝。单选题和多选题均可设置 `allowInput`，默认 `true`。设为 `false` 时隐藏输入框，答复必须至少选一项且不能附加文字。

runtimes check-update、update-status、upgrade --yes 复用 Runtime 引用解析和认证 HTTP。服务自动检查但不升级，重新启用会发起检查。不同 Runtime 可以同时手动升级。异步结果和最近检查时间 checkedAt 以 update-status 为准，详见 docs/21。

`tasks progress` 的 workflowNodes 按冻结顺序列出节点 ID、标题和状态。只有执行中的任务负责人可以通过 MCP 更新节点。

`tasks create` 和 `tasks update` 支持 `attachmentPaths` 上传本机图片或文件。`tasks get` 查看附件 ID，`tasks attachment` 可直接下载草稿附件。更新时省略附件字段保留原列表，显式提交 `attachmentIds` 指定保留项，空数组移除全部。合计最多 10 个，每个最多 20 MiB。

`mcps list --online`、`plugins list --online` 和按 catalogId 导入共用服务端配置。在实例控制目录的 `setting.json` 中，`env.BATON_MCP_MARKETPLACE_URL` 与 `env.BATON_PLUGIN_MARKETPLACE_URL` 分别指定 MCP、插件在线市场。未指定的键各自使用 `https://github.com/dengdai68/Baton-Marketplace.git`。修改后重启工作空间服务。 CLI 参数及 JSON 结构保持不变。

工作流以首个节点为起点。普通节点可连接多个不同去向，`edges[].condition` 是出口的自然语言说明，留空表示默认出口，最多一个。`description` 保留完整交接说明。旧 `condition` 节点兼容读取和保存。普通交接可以返工，前置依赖禁止成环。经理结合实际证据选择去向，平台不执行表达式。

`tasks list` 在 `workflow.active` 中展示当前节点，`tasks progress` 列出冻结节点的完整状态。

通过 runtimes list 查看十四个固定入口。使用 runtimes models trae 查询模型，使用 runtimes test trae --yes 发起真实连接测试。antigravity、grok、muse 与 qoder 使用相同命令。

正式版使用 baton，测试版使用 baton-bate。两者共享 CLI 实现，各自读取所属应用的端点与登录。可分别运行 baton help 与 baton-bate help 核对示例。
