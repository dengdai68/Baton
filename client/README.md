# 客户端共享模块

桌面与手机共用 addresses.mjs 的 messageTokenizer，在 Markdown 识别引用定义前保留主机端口日志。

单聊、群聊和任务协作按姓名、#序号、时间展示消息头。序号取自当前消息，分页沿用原号，未落库时留空。共享控制台过滤原生 api_retry，保留最终错误与平台重试计划。

员工群聊回复的 mentionAgentIds 为空时仅保存，已保存记录带会话序号 sequence。

HTTP 与 CLI 共享操作的字段、枚举、数值边界、标量解码和首错消息。客户端展示可通过本地化消息目录翻译字段诊断，原始 HTTP 与 CLI 的中文消息可逐字比较。

通知测试的请求体为 `{ deviceId?: string }`。任务消息的接收人和回复 ID 均可省略。

## 共享 API 输入

`contracts/index.mjs` 按资源和操作导出请求体、查询参数与 CLI 写入输入。字段说明与约束在各资源模块维护。`schema.mjs` 创建封闭对象，`validate.mjs` 返回首个错误的位置、规则和中文消息。
模块可以在 Node、renderer 和手机端导入，加载时只构造数据。`contracts/types.d.ts` 提供操作名与校验错误类型。手机请求体与查询参数由 `npm run generate:contracts` 写入 `apps/mobile/src/api/contracts.generated.ts`。
接口维护步骤见 [系统架构](../docs/02-system-architecture.md#api-契约adr)。

`fonts/NotoSansSC-VariableFont.ttf` 是用户所供 AskUser 设计中的同一份 Noto Sans SC，桌面通过 @font-face、手机通过 expo-font 共用；许可证保留在同目录 `OFL.txt`。只用于「需要你回答」区域，不扩大为全应用字体。

## 共享展示投影

Mac 与手机的媒体格式错误、时长、下载进度和大文件提示共用语言目录。文件名按用户原文展示。

任务标题与系统重试事件共用本地时间格式，当天显示 HH:mm，跨天显示日期。重试记录从事件的 `data.autoRetry` 读取当次安排。成员按接收人、焦点按节点投递显示「等待自动重试 n/3」。

任务验收关联同一 Trace 的经理报告；文件入口和目录树只展示可用操作和内容。

`baton-trace.mjs` 定义 Baton Trace v1 的事件元数据与类型化来源引用。控制台、任务泳道和协作记录通过同一来源 ID 定位，分类规则见 [docs/33](../docs/33-baton-trace.md)。

工作空间远程访问与手机扫码登录的提示文本共用英文及繁体中文目录。

运行时模型目录展示用户默认模型；任务与沟通执行时由员工显式选择的模型和思考档位覆盖默认值。

`TASK_ATTENTION_STATUSES` 是待处理列表分组、共享状态筛选和后端导航计数的共同定义。

存储设置与 CLI 使用相同的路径模型。桌面设置分别显示工作目录、执行资料目录和业务数据库。清除数据提示涵盖业务 SQLite 与整个当前工作目录，英文和繁体中文使用同一表述。

Mac 的 [web/](../web/README.md)、[手机端](../apps/mobile/README.md) 和 [CLI](../cli/README.md) 共享这里的展示规则。`console-projections.mjs` 整理任务、协作消息及控制台事件，`workflow-description.mjs` 定义工作流图的连线投影，`mcp-tool-page.mjs` 提供 MCP 工具列表搜索与分页，`byte-cache.mjs` 提供按容量淘汰的缓存。`runtime-providers.mjs` 集中定义跨端使用的 Runtime 标识及名称，服务端也引用这些定义。译文维护见 [locales/](locales/README.md)。

沟通标题使用共享的「沟通」译文。读取进度和错误在内容区域使用各自的状态文案。

App 与 CLI 的任务协作记录均直接显示消息正文。JSON 示例、引号和代码围栏按原文保留，不解析成交接动作。

mcp-tool-page.mjs 是桌面与 CLI 共用的纯 MCP 工具搜索/20条分页投影，不发请求、不调用工具；schema 保留完整返回。

`collaborationRecords` 保留 Message 的真实 `senderId`，供 renderer 按冻结成员身份选择头像和同色 Markdown 强调；CLI 文本/JSON 保留该发送者引用，不按姓名或 Trace 反推。该投影将任务 Message 的可选 `clientRequestId` 原样透出，供 renderer 和 CLI 精确确认逻辑发送；不按正文或时间归并消息，内部请求摘要/回执不进入该展示投影。

`collaborationRecords` 保留整批提问和答复的实际消息 ID，按数组位置展示题目、答案和对应附件。一次 `ask_user` 用 `questions` 批量提交 1 至 5 题。整批只创建一条提问消息，返回共用的 `questionId`、`sequence` 和 `questionCount`。整批答复引用该 ID，原子保存为一条新消息。

workspaceAgents 使用服务端 deletedAgentIds 过滤已删除员工（经理以 sourceAgentId 识别）；仅过滤成员列表，不改写 Run、Trace、协作正文与历史事实。

普通任务的协作首行展示「你 → 经理 · 创建任务」和任务描述，其余记录展示员工、经理、人类之间的沟通 Message；系统提示、启动、投递、重试和结算事件不作为记录行。底层不可变事件、Dispatch 和 Trace 继续保留，关联执行元数据供查询。消息保存本轮 `startMessageId`，对应 Trace 的 `inputMessageId`；“本轮控制台”按该 ID 打开、定位本次提示词，不受日志分页影响。成员原生会话贯穿任务且彼此隔离，每次执行拥有独立输入轮次 ID。Codex 续接同步指令后，任务和沟通控制台均显示本轮的 `instructions.synced` 系统事件，完整指令可在快照的「应用系统指令」中查看。

角色可交接给除自己之外的任意参与者；人类显式指定员工直接送达，未指定则交给经理。错误任务拒绝新指令，等待原员工重试。

`console-projections.mjs` 将已认证读模型转为任务状态、员工执行状态、协作记录、工具分组、Shell 和 Diff 展示数据。协作记录为 `session.runtime_changed` 提供「Runtime 交接」标题，控制台按 Trace 记录的实际 Runtime 显示标签。

纯函数不访问 DOM、网络、文件、数据库或 Runtime，不发领域命令。Web 和 Electron 使用同一投影；HTTP 始终负责认证。测试见 `tests/client-projections.test.mjs`。

`isRoutineConsoleEvent` 在 `buildConsoleEntries` 中隐藏无正文的常规状态通知（开始/保存、普通会话连接、空 Provider 进度和诊断占位），不删除源事件。正文引用、工具、错误、重试、会话重建、恢复与未知记录仍保留；原始分页边界不按可见条数重算。任务和沟通共用此规则，CLI/API/日志不变。

Pi 的无正文 `agent_start/end/settled`、`turn_start/end`、`message_start/update/end`、`tool_execution_update` 及 portable 会话/完成占位使用同一过滤：仅识别已知事件类型和精确“Provider 执行状态”摘要；有正文引用、工具、异常和未知消息仍显示。已保存记录与实时追加共用规则，Runtime 协议与 CLI/API 不变。

任务审计的精确 Provider 类型前缀在识别通知前归一；无正文的 trace.accepted 同属常规确认，不重复回显交接保存状态。

本次提示词完整展示已脱敏系统层和本轮输入。工具阶段按 Trace + 原生调用 ID 合并，不把重复阶段计为多次调用；不同 ID 的真实调用保留。空 tool_progress 摘要隐藏，真实工具/正文引用仍保留。

协作投影的 `tone` / `statusCode` 仅供界面按真实消息/投递状态配色；CLI 不输出视觉元数据，文本/JSON 同步完整协作投影，仍不输出视觉元数据。

`toolCommandSummary` 提取已脱敏 Shell 命令或 Read/Write 文件路径；`toolFileInput` 提取完整 JSON 中的文件路径与写入文本，无法解析不猜测。

共享 Runtime 名称投影识别 DeepSeek Harness；DeepSeek Harness 事件仍进入现有 auditVersion=2 正文/思考/工具和原生会话显示，不引入公开原始 SDK 报文。

协作 UI 不重复展示回复的问题副本，但共享投影和 CLI 仍保留 replyToMessageId/来源关联；记录数量与 @ 说明不占协作顶部。未指定接收人的默认经理路由由 Store 拥有。

控制台正文按纯文本显示，保留原始换行、缩进和 Markdown 标记。长行随窗口折行，正文随时间线纵向滚动。兼容性标签来自同一服务派生矩阵。

workflowProgressRows 按冻结工作流顺序读取 Run.workflowNodeStatuses，未设置时显示未开始。Mac 和手机共用该投影，成员执行与重试单独展示。所有问题和处理反馈通过协作消息呈现。

自动化直接复用任务工作区与既有协作/控制台投影，不另建执行详情组件。操作者可向指定自动化轮次发送协作消息；任务协作统一移除“全部/涉及我”筛选，保留历史分页与最新定位。

workspaceAgents 默认排除已移除成员；历史 Trace 保留冻结身份。任务成员列表复用执行状态与控制台选择。协作记录中发送者即接收者的消息不再显示“→ 同一员工”；经理自办时“继续由经理协调”的跟进投递也不再写成目标；底层消息与投递的真实接收者不变，App 与 CLI 共用该投影。

并行成员状态按各自最新 Trace 显示：Run 已 failed 时，仍在收尾的成员保留“执行中”；完成/取消等状态继续覆盖旧执行。App 的当前执行行展示所有 running Trace 对应成员，CLI progress 的 activeTraces 使用同一事实范围。

共享 STATUS_TEXT 与 TASK_FILTERS 将 backlog 显示为「草稿」，协议仍为 backlog；任务启动及 Run 状态不变。

collaborationRecords 保留 Message.clientRequestId 与 Message.attachments 元数据；请求引用用于准确合并本地发送记录与服务器确认，不按正文或时间猜测；任务和沟通共用图片预览/下载展示，CLI 保留对应引用。Trace/Artifact 中 agent 为 id/name 引用，完整成员配置从 Run.participants 读取。

ByteCache 按 UTF-8 字节及项数实施 LRU，支持并发读取去重和失败移除。控制台正文、提示词及沟通 Markdown 分别配置预算；缓存不拥有领域状态。collaborationRecords 可接收按页补齐的问题/答复、投递和验收文件摘要，与全历史投影保持消息语义和本轮输入定位一致。


workflow-description.mjs 是不读文件、不执行派工的纯投影：将工作流节点和连线确定性组合为Markdown，并为未显式给连线的节点关系提供同一只读投影。画布文本预览与Run Files共用它，完整正文保留，布局不进入模型指令；Store拥有校验、规范化和冻结状态。

工作流分支：nodes.type=process/condition，edges.condition为自然语言条件（最多2000字符），默认流程/空条件；App/CLI同协议并冻结。条件节点菱形、经理选择满足条件的一条分支；预览返回保留画布有效尺寸。test-workflow-editor覆盖反复切换、宽窄布局、类型切换与分支保存回读。

任务经理属于Task/Run上下文，由managerAgentId确定；可咨询成员目录使用taskRole而非持久员工kind判定身份。员工种类仍作为历史字段保留，不作为协调或选人依据。

工作流文字投影继续排除position及端口等呈现参数；process单出口、condition分支由Store写入校验，编辑器与CLI同步。既有冻结workflow.md不修改。

共享 runtime-providers.mjs 统一十四种 Runtime ID、显示名、执行文件、思考词汇和原生会话标识；`runtimeDisplayName` 组合显示名与模型用于交接记录。不拥有调用或领域状态。

Runtime 原生 thinking 与最终回复使用不同事件类型；Cursor thinking delta 仅作为公开思考呈现，不可用作完成或会话确认。

市场兼容标签复用 RUNTIME_IDS 十四项；原生扩展适配与组件边界见 docs/29。市场详情显式检查兼容性后刷新当前目录，不变更员工选择或历史。

runtime-providers 思考集合同步新增六项；OpenCode 可用档位是模型返回的 native variant，服务端最终按所选模型验证。

## 共享协作输入与报告通知

合并经理报告以 coalescedSourceMessageIds 明确关联全部来源，每条消息展示同一个真实 Dispatch/Trace 的处理状态；不把背景阅读当业务投递，不推断正文来源。Web/Electron 与 CLI 继续共用 collaborationRecords。

## 界面多语言

`i18n.mjs` 是 renderer 与 Electron 宿主共用的翻译层：键为简体中文源文本，zh-CN 不需要目录、恒等返回；`locales/en.json` 与 `locales/zh-TW.json` 提供英文和繁体（台湾用语）。`$t(源文本, 参数)` 支持 `{0}` 位置参数或命名参数，英文复数写作 `{one, other}`，按 `count` 或首个数字参数选择；同字不同义使用 `文字@@上下文` 键（如 `启用@@status`），源语言只显示 `@@` 之前的文字。

`$tm(text)` 用于服务端错误、系统事件与暂停原因等外部文字：先精确匹配，再用含 `{0}` 且至少 4 个汉字的目录键作模板匹配，捕获片段递归翻译；未知文本（含业务内容）原样返回，结果有界缓存。`localizeStatic(root)` 一次性翻译静态 HTML 文本节点与 title/aria/placeholder/alt 属性。

记录里由平台写入的文字同样只在展示时翻译，存储与投影保持原文（员工收到、CLI 输出的仍是源文字）：`console-projections.mjs` 的 `partyName(type, name)` 只翻译非成员参与方（操作者“你”、全体团队、系统/Baton、事件中的本机用户）。协作消息的成员标签按 ID/sourceAgentId 使用当前 Run 参与者名称，员工改名后与侧栏一致；待人类答复的输入区回复提示同样按 ID 解析，原问题关联不变。无法解析或已删除成员回退消息内快照。senderId、recipientId、正文和历史消息对象不改写。`workflowDisplay(snapshot)` 只为无模板 ID 的默认工作流快照（“默认协作 / 完成任务”及其说明）返回翻译后的展示副本，模板快照原样返回，该副本不得用于模型可见文本。协作记录为此附带 `recipientType`（与 `senderType` 对应）。

应用更新状态同样由宿主以源文字产生、界面经 `$tm` 显示。更新渠道新增的测试版文字（如模板“发现测试版 {0}”，模板至少 4 个汉字以便 `$tm` 匹配）与设置页的渠道选项已收录两份目录；措辞改为不限定“正式版”的旧条目在目录中同步改名，不保留失效键。

浏览器中模块求值时直接读取 preload 同步提供的 `batonDesktop.locale`（宿主已解析的语言与目录）并选定语言，因此依赖它的模块常量已是译文；模块不含顶层 await，Node 可 `require()` 包含它的 ESM 图。没有宿主或目录缺失时保持源语言。Node 端（服务、CLI、单测）保持 zh-CN。业务数据、AI 提示词、冻结工作流说明（`workflow-description.mjs` 输出及其预览）、CLI 输出与存储历史从不翻译；客户端发往服务端的系统原因保持源文字，仅在展示时翻译。

英文译文只在实测超出所在区域时缩短（如群聊副标题、`Filter tasks` 筛选框）；放得下或仅在区域内换行的文字保持完整译文，不为与中文等长而改写。

新增界面文字时以 `$t("…")` 双引号字面量书写，并在两份目录补齐；`tests/i18n.test.mjs` 校验所有 `$t` 键与静态 HTML 均有译文、占位符一致、译文不新增 `< > & "`，英文无汉字、繁体无常见简体字。

控制台的 retainsConsoleEvent 共用于实时接收和历史分页。正文、工具、错误及提示词起点占用展示窗口，已隐藏的状态事件只用于推进原始归档游标。

协作与聊天正文字号在 Mac 采用 13px、iPhone 采用 15pt。工作空间管理的界面文本复用简中、繁中与英文目录。

手机配对入口、「设置 → 工作空间 → 远程访问」区块及「此设备已被移除」提示的文字由 `locales/` 提供，工作区连接失败、重试与配对结果在原生 App 中显示。

工作目录切换确认和「关于 Baton」使用当前界面语言，宿主与设置页共享版本、确认和状态文案的翻译目录。

存储面板按需读取用量。桌面诊断、旧版配置目录与旧版执行记录目录按稳定的行 ID 显示界面译名，目录路径照原样展示。清理确认、进度和已知错误沿用界面译文。

usage.mjs 供桌面与手机共享，用当前界面语言格式化 Token、四位小数 USD 和费用覆盖率。缺少续接基线及历史计数口径无法核实的调用显示「未记录」，已报告的零值正常展示。

attention.mjs 定义六类通知及其本地化标题，供 Mac、CLI 和服务端共用。noticeLabel 仅在名称前 160 个字符内检查路径和特定凭据格式。 [关注事项协议](../docs/34-push-notifications.md)

翻译目录保存按钮提示的文字。HTML 属性及图标由 renderer 的安全模板提供。

日志路径说明中的尖括号作为普通字符翻译，renderer 统一处理 HTML 转义。

手机系统推送和 Mac 通知共享 attention.mjs 的事件标题与一句说明。communication.failed 表示需手动处理的沟通失败。

通知偏好命令提供查询和局部更新；发送验证使用隔离测试。

任务概要通过 compactTaskUsage 展示 k/m/b Token 数及一位小数的美元费用；详细报表使用 usageSummary 展示精确数值和费用覆盖率。

plugins.list 查询的 online 字段选择公共目录。plugins.import 输入支持 catalogId 与可选的 catalogRevision，HTTP 与 CLI 共用来源互斥校验。

控制台仅在有正文引用时展示 Codex reasoning 条目，历史 Trace 同样按此规则呈现。

控制台按 Baton Trace 语义过滤无正文的通用 runtime_status 占位，包括 Codex 标为 output 的回合与条目通知。有内容引用、工具、异常及具体状态说明仍然展示。

任务和沟通的 `stop-execution` 请求共用字段 `traceId`，成功回执包含该 ID 和关联回复的 `messageId`。

员工写入字段 modelOverride、effortOverride 可分别留空，读取的 runtime.model 和 runtime.effort 表示生效值。
任务消息契约支持 recipientAgentIds。协作投影通过 addressedRecipients 表达原始接收成员，通过 deliveries 表达各成员的执行结果。

多人咨询的 replyProgress 按原始收件人 ID 和 inquiry_answer 的发送者聚合，每位员工最多计一次。

任务概要使用紧凑的费用格式。费用覆盖率保留在详细用量说明中。

Runtime 和员工写入契约共用 environmentEntries。配置返回 environmentKeys 名称数组，CLI 与 App 均可保留已有私密值、替换或删除。

`contracts/tasks.mjs` 的 file 和 download 共用 path。任务可读取工作目录相对文件或该 Run 的 Trace output 绝对文件，目录浏览和差异仍使用相对路径。

## 任务项目与桌面导航

`contracts/tasks.mjs` 定义项目目录、归属变更和草稿输入。项目字段仅属于普通任务，自动化复用的基础任务契约保持独立。

项目文件夹颜色由 Store 创建时随机分配，改名、归档、恢复均保留原值。`tasks create-project`、`tasks update-project` 和任务内的 `newProject` 使用同一输入契约，`color` 仅在输出中提供。

`contracts/agents.mjs` 中的 memories、update-memory、delete-memory 分别约束目录搜索分页、只改正文和空对象删除。记忆 ID 随路径传输。共享类型不授予手机访问权限。

`agents.list.query.team` 是可选只读筛选：团队 ID 按当前 `memberAgentIds` 命中，`none` 表示未加入任何现存团队；省略不限制。它与 role、search、status 组合后由 Store 去重分页，App 与 CLI 使用同一参数。

`contracts/addresses.mjs` 统一桌面与手机的点名解析。手机按单次输入变化判断是否新插入 @，不从已有草稿恢复候选框。`runtime-providers.mjs` 公开适配器能力，调用端可据此区分原生 Schema、Hook 与结果校验。

群聊默认全员回复，显式点名时仅投递给指定成员。创建与更新不接受答复策略字段。

任务协作和群聊的输入框将从候选列表选中的员工保存为带 ID 和文本范围的标签，显示为带浅色背景的 @姓名。仅标签参与定向投递，手输或粘贴的普通 @ 文本不校验姓名。发送时将选中范围编码为 `<mention:员工ID/>`。协作记录只解析原文中的标签，不补写、不按姓名推断。

contracts/mcps.mjs 声明 tools 请求的 oauth 可选枚举，App 与 CLI 使用同一工具发现端点。

MCP 的 list.online 与 import 契约由 `contracts/mcps.mjs` 定义。公共目录条目以 catalogId 标识，安装后使用返回的本机 id。

withProjectColors 在筛选前按完整项目目录分配浅色与深色显示值。相同存储色首次出现时使用原色，后续同色项目使用补充色，不写回配置。

文件树使用 createGitLabelScanner 按当前目录路径集合逐项发布分支名，最多并行查询四个目录，已收起路径的迟到响应会被忽略。

任务协作问题收到回答后保留 answered 状态码，单人回答不再附加状态文字。

普通任务问题与答复复用共享协作投影：冻结选项、精确回复序号与提问原因随消息展示，不把结构化答复转换成普通消息。

contracts/runtime-profiles.mjs 维护版本查询、检查和升级三个空输入契约。升级确认由 CLI --yes 或界面更新按钮提供。

任务消息契约的 resumeExecution 只用于待验收时追加工作。普通消息与精确澄清答复均不携带该字段。

console-projections.mjs 的 messageFilePath 供桌面和手机解析任务目录与本次 Trace 输出引用，禁止目录穿越与外部协议。

任务消息的 interactionOnly 表示提交时按答疑投递，后续执行状态以服务端 Task/Run 为准。

普通任务创建、更新的 CLI 输入支持 `attachmentPaths`，HTTP 只接收 `attachmentIds`。共享投影将输入附件放在 `task_created` 记录中。

工作流以首个节点为起点。普通节点可连接多个不同去向，`edges[].condition` 是出口的自然语言说明，留空表示默认出口，最多一个。`description` 保留完整交接说明。旧 `condition` 节点兼容读取和保存。普通交接可以返工，前置依赖禁止成环。经理结合实际证据选择去向，平台不执行表达式。

STREAM_RUNTIME_IDS 包括 portable 和 headless 两组 CLI。任务和沟通控制台共享正文、公开思考、工具与错误的展示规则，保留执行级提示词快照入口。

desktop-edition.mjs 仅供 Node 宿主、后台和 CLI 读取包内版本身份，浏览器不导入。

flowcharts.mjs 统一桌面、手机与工作区的 Mermaid 流程图识别、默认方向和输入上限。

公共 MCP 导入共用 mcps.import 契约。HTTPS 条目可省略 catalogRevision，本机条目由服务端强制核对预览版本。
