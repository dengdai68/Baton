# 控制面

业务 Store 就绪后补齐已启用 Runtime 的原生能力。能力记录由本实例持有，配置保存、版本检查和后续调用共享结果。

群聊晚到的人类更正随未读历史提供，仅包含可见的序号、发件人和正文。原投递和回执不变。任务按本轮输入与未读协作记录判断，所有场景都不自动补回点。

沟通列表和详情共用 preview，群聊点名按成员名称显示后再截断，保留原始消息中的员工 ID 标签。

任务提示词只跟踪目标和节点职责的变更，不读取决策集合。

任务和群聊通过最终正文 `<mention:员工ID/>` 定向投递，经理派工、成员咨询与完成回报共用这一格式。普通 @姓名、引用和代码示例不唤醒成员。

处理 baton-update-prepare 时不读取巡检、恢复队列或任务执行状态。保留写入和维护操作互斥。

任务与沟通的系统提示词在【执行环境】显示当前任务及执行 ID 或会话 ID。投递与 Trace 标识不加入该段。

员工提示词中的平台查询分别使用 baton_platform、baton_conversation、baton_task。经理按节点和全体成员（包括自己）的能力分工。任务负责人通过 update_workflow_nodes 批量设置节点状态，派工和等待不更改节点进度。工具注册、调用身份与读写范围见 history/README.md。

任务员工完成后需在正文点回发起人，普通回复不会自动回传。每轮按序号展示最近 20 条未读背景和全部本轮待办，只有实际输入产生回执。

每个会话从 1 编号。群聊中员工回复只向点名对象创建投递，普通输入最多补充最近 20 条未读消息。

任务与沟通输入使用短标题和自然语言。任务答复按回复关系引用原问题，群聊仅补充成员可见的未读历史，组装层区分背景和待办，最终正文与 MCP 动作分别处理。

系统指令与本轮输入共用【章节名】格式，章节间留一空行。员工自定义指令与用户正文保持原样。

任务目录由 `store/queries.mjs` 从最新 Run 的有效成员生成。分页、详情和启动数据共用这份名单，经理 ID 对应来源员工。编辑运行成员只变更本次运行，历史任务快照继续用于审计。

## HTTP 输入边界

资源路由的 `contract.body` 与 `contract.query` 来自 `client/contracts/`。认证通过后，字段错误在执行命令前返回 HTTP 400 和 `{error, field}`。沿用 `{error}` 的调用方可继续读取中文错误。
直连设备与桌面使用同一分发器。受限设备操作先返回 403。认证登录与退出在 `auth.mjs` 声明操作；设备退出还在专用网关验证空输入，再撤销会话。

| 位置 | 共享契约负责 | 继续由处理器、Store 或适配器负责 |
| --- | --- | --- |
| `routes/directory.mjs`、`store/catalog.mjs` | 员工、角色及 Runtime 的公开字段，团队和工作流结构，目录分页、筛选、用量查询 | 角色/扩展/Runtime 存在与可用性，员工继承的绑定，团队成员，工作流名称唯一性及图关系 |
| `store/inputs.mjs` | 工作流写入的根、节点及连线字段 | 初始目录和冻结快照的规范化，图引用、分支与依赖环，以及只在内部流转的运行配置 |
| `routes/tasks.mjs`、`routes/runs.mjs`、`store/tasks.mjs`、`store/collaboration.mjs` | 草稿字段、成员数组、指令、回复、重试和空命令 | 成员展开、经理别名、冻结、忙碌检查、归档、删锁、幂等、提问归属及状态迁移 |
| `routes/automations.mjs`、`automations.mjs` | 创建、部分更新和列表查询 | Cron 计算、并发触发、停用删除和清理顺序。独立的 Cron 预览保留原协议 |
| `routes/communications.mjs`、`communication-store.mjs` | 会话、群编辑、消息、已读和重试。活跃会话与员工历史只共享消息分页，分别校验删除状态和成员资格 | 私聊/群聊约束、成员及附件归属、投递重试资格和幂等 |
| `routes/runtime.mjs`、`store/extensions.mjs`、`runtime/marketplace.mjs` | 配置编辑、插件导入字段、MCP 创建/编辑、工具刷新、扩展筛选 | 已安装版本、来源二选一、MCP 内容与隐藏值、兼容性及 Provider 档位 |
| `routes/account.mjs`、`attention.mjs` | 通知事件、渠道和提醒间隔 | 局部补丁合并、设备注册与投递。凭据和设备令牌使用专用边界 |
| `routes/settings.mjs`、`storage-maintenance.mjs` | 目录切换参数与清理目标 | 日志天数仅用于日志、目标路径、写入确认、维护锁及真实文件可达性 |
| `routes/files.mjs`、`http/media.mjs` | 路径查询类型、预览模式和大小上限的形状 | 文件归属、规范路径、完整性、互斥读取模式、媒体长度与字节范围 |
| `auth.mjs`、`workspace-http.mjs`、`relay-account.mjs` | 桌面登录字段、桌面、直连和 Relay 退出输入 | Host/Origin、凭据验证、登录限流和设备访问范围。原生设备登录使用网关账号协议的字段 |

表中的 `routes/` 指 `server/http/routes/`。直接供编排器、配置服务或测试夹具调用的领域方法，在入参遵循公开形状时复用同一校验器。含已解析绑定、快照或内部元数据的方法保留自身的不变量检查。

### 客户端请求核对

桌面路径相对 `web/`，手机路径相对 `apps/mobile/src/`。各组覆盖其现有入口与同一路由的 CLI 调用。

| 资源与操作 | 桌面请求点 | 手机请求点 | 核对结果 |
| --- | --- | --- | --- |
| 员工、角色、团队、工作流的列表、详情、增删改 | `app/catalog.mjs`、`app/page-data.mjs`、`workflow-editor.mjs` | `features/directory/api.ts`、`features/catalog.ts` | 目录编辑只发公开字段；手机分页和详情只读。角色、扩展、节点及连线使用各自定义的字段 |
| 插件、MCP 列表/详情、导入、编辑、删除、更新、兼容性、工具 | `marketplace.mjs` | `features/directory/api.ts` | 本机使用来源或 MCP 配置，空命令发空对象；手机工具发现只提交布尔 `refresh` |
| 任务创建、编辑、启动、归档、置顶和删除 | `app/{task-form,page-events}.mjs` | `features/tasks/{task-form.tsx,actions.ts,model.ts}` | 成员、经理、工作流进入任务配置，启动和归档使用空命令 |
| Run 成员、暂停、继续、终止和重试 | `app/{catalog,task-actions}.mjs` | `app/task/{[taskId],members}.tsx` | 按操作传成员列表、原因、节点 ID 或空对象 |
| Run 指令和回复 | `app/{inbox,task-actions,collaboration}.mjs` | `features/workspace/collaboration.tsx` | 可选收件人与回复 ID 省略；上传后只传附件 ID |
| Run 查询 | `app/{workspace,console-content}.mjs`、`task-lanes.mjs` | `features/workspace/{data.ts,console.tsx}` | 时间线、协作和控制台各带本资源的游标 |
| 会话建立、群编辑/删除、消息、已读和重试 | `communication.js` | `features/chats/model.ts`、`app/chat/{new,info,[chatId],console}.tsx` | 私聊传目标，群聊传成员；消息传幂等 ID、提及与附件，已读传消息 ID，重试使用路径中的投递 ID |
| 自动化配置、启停、删除、触发和历史 | `app/task-form.mjs`、`automations.mjs` | `features/tasks/task-form.tsx`、`features/automations/model.ts`、`app/automation/` | 配置增加 Cron 和布尔开关；分页与状态属于查询，手动触发发空对象 |
| 文件、差异、产物和附件 | `app/files.mjs`、`communication.js` | `features/workspace/{files,media-preview}.tsx`、`features/messages/attachment.tsx`、`app/task/file.tsx` | 差异只需含仓库前缀的相对路径，已移除多余的 `repo`。媒体和缩略图使用各自查询 |
| 用量、Runtime、工作目录和清理 | `usage.mjs`、`settings.mjs`、`app/workspace-details.mjs` | `features/settings.tsx` 及详情页 | 用量使用分组和日期；配置与清理的本机写入字段符合契约，手机读取受准许的设置 |
| 通知和登录/退出 | `notification-settings.mjs`、`login.js`、`workspace-choice.js`、`app/page-events.mjs` | `api/client.ts`、`workspace/session.tsx` | 签名凭据只从配置文件读取；设备登录与令牌续期沿用独立协议 |

当前工作文件的 HTML/HTM 预览接受最多 10 MiB，超限仍能完整流式下载。大于 512 KiB 的 HTML 保留原文但跳过高亮；静态清理和本地资源限额不变。

Run Files 在遍历前跳过 Python 虚拟环境。产物和泳道分页共用 visible_artifacts，多取一条确定是否有下一页；验收详情独立按 Trace 和经理身份读取报告。

任务时间线通过 `run-timeline.mjs` 将已保存的领域事实投影为 Baton Trace 行。查询支持历史游标与按来源定位，正式协议见 [docs/33](../docs/33-baton-trace.md)。

`auth.mjs` 为桌面首次设置签发会话 Cookie。用户可一直停留在表单上，创建管理员、重新签发授权或重启服务时旧授权失效。

Run Files 按各级 `.gitignore` 过滤快照与基线，文件浏览另有构建目录、编译产物、点路径和临时文件的展示规则，`out/` 保持可见。`server/tool-cache-directories.mjs` 定义采集、浏览及历史产物视图共用的缓存目录名。

Server 启动或开启远程访问时，从当前实例的 setting.json 重新读取 env.BATON_RELAY_URL，未配置该键时读取同名进程环境变量。工作空间设置显示连接状态和配对二维码，统一设备列表支持撤销直连与 Relay 会话。Relay 首页和 /healthz 返回准备状态。

本机与远程入口复用 `session-tokens.mjs`。Server 签发、轮换和撤销凭据，Relay 仅转发通道。

运行时读取用户的普通偏好，再应用当前数字员工的模型、思考档位和所选扩展。Claude Code 的输出预算及自动压缩环境参数通过子进程传入。 入口见 server/runtime/extensions.mjs 与 portable-extensions.mjs。

导航接口每次从任务目录查询待处理任务数量。SQLite 计数使用普通未归档任务的当前状态，和列表匹配。

成员会话仅更换模型时保留。跨 Provider 时由 prompts.mjs 提供控制台与历史查询指引，主调用确认输入后清除交接标记。

`index.mjs` 装配桌面接口、工作空间网关和后台恢复。`workspace-admin.mjs` 是独立部署入口，`workspace-http.mjs` 与 `workspace-identity.mjs` 负责远端访问和设备会话。`store.mjs`、`persistence.mjs` 与 `orchestrator.mjs` 分别处理领域状态、SQLite 持久化和执行调度。`run-files.mjs` 管理运行文件。[runtime/](runtime/README.md) 连接各 Provider，[history/](history/README.md) 提供受控历史查询。

`http/router.mjs` 按声明顺序匹配方法、原始路径段和可选查询条件。资源处理器在 `http/routes/`，JSON 读写和媒体 Range 在 `http/json.mjs` 和 `http/media.mjs`。
桌面、直连和 Relay 在各自认证后进入同一分发器。设备访问范围仍由 `workspace-http.mjs` 的 `deviceApiAllowed()` 判断。

本机工作空间信息及登录页的地址取自工作空间服务配置的 origin。公网网关独立限制登录请求大小、校验并发和来源失败次数，详见 docs/31-workspace-service.md。

安装版认证、配置与 Runtime 默认根为 `~/.baton`，CLI/宿主共用新定位。配置目录搬迁由 Electron 的 configuration-root-migration 在业务初始化前完成，不由 Store 改写历史。storage-layout 与 data-reset 仅允许配置根内专用 workspace/workspace-dev 业务子树；其他私有资源仍受保护。

扩展目录内容变化不再触发整树 SHA256 拒绝；插件详情、员工绑定和任务启动与 App 共用该规则，既有冻结引用也生效。清单文件摘要、执行计划和路径读取规则仍校验；命令参数、输入 schema 与输出字段不变。

群聊删除由 `communication-store.mjs` 的 `deleteCommunication` 拥有：仅群聊、成员回复 claimed/running 时拒绝，排队/失败回复取消并记审计，会话写入 `status=deleted`、`deletedAt` 后从列表、未读和全部会话操作中排除（「群聊已删除」），消息、附件、原生会话、事件与工作目录保留为历史；删除后的 pump 领取为空即结束。`http/routes/communications.mjs` 处理认证后的 `DELETE /api/communications/:id`，`persistence.mjs` 的会话目录查询同步排除已删除群聊。

任务 `POST /api/runs/:id/messages` 可选 `clientRequestId` 的 Run 范围幂等性由 `Store.submitHumanMessage` 拥有：原命令摘要、消息与派工回执原子保存；重放在状态/归档门禁前返回原事实。HTTP 仅对首次命令唤醒执行，冲突返回 409。协作投影透出请求 ID；详细契约见 docs/03、CLI 对齐见 docs/21。

纸张设计继续落地：待我处理、下一步/更多菜单、命令面板、列表/看板、详情抽屉、精确回复上下文、即时保存与一体化标题栏。共享 tokens 位于 web/tokens.css，组件位于 web/styles.css，compact.css 只保留密度。员工和扩展使用同一目录语言，窄沟通窗口保留首屏发送。扩展新增 usage=all|unused 筛选，App/CLI/HTTP/Store 同步，当前未删除员工或角色引用均算使用；搜索筛选先于分页，不改导入、编辑、执行或冻结协议。

createTask 的 teamIds 只是创建时选人输入：Store 校验团队 active，展开其中 active 成员，与显式 memberAgentIds 合并去重；显式停用成员仍拒绝，显式从最终成员中选择一位经理。任务仅持久化独立成员及冻结快照，团队后续变化不联动任务。不再使用任务优先级；CLI --start 顺序调用既有创建/启动 HTTP，不新增调度规则。

失败 Run 的一次人工恢复覆盖所有尚未解决的失败 Dispatch，按员工并行继续原会话，保留消息和咨询依赖、累计 attempts 与失败 Trace，不取消其他排队工作。同一员工串行，恢复期间只领取本批及其咨询链。成功、手动终止、已升级与自动退避中的其他投递不会被重新排队。已完成投递的旧错误不再成为恢复入口。没有执行投递的准备失败保留原队列，空队列才启动经理。

`store/tasks.mjs` 管理任务独立成员和唯一经理，`store/catalog.mjs` 负责员工逻辑删除。
`communication-store.mjs` 管理独立群聊、编辑成员与公开定向投递；`index.mjs` 提供同一认证 HTTP 入口，包含 `PUT /api/communications/:id`。删除只改变当前目录/成员关系，运行中的冻结任务和历史证据保留。契约见 [领域模型](../docs/03-domain-model.md) 与 [长期沟通](../docs/17-communication.md)。

Runtime 原生恢复后按最后成功完成及零退出码结算，历史错误不覆盖恢复后的沟通/任务结果；未完成、非零退出和后续失败仍明确失败。诊断保留，配置更新不自动重建会话或改写旧调用。

普通任务的协作记录以任务创建事实开头，随后展示角色之间的 Message，保留真实发送者、接收者和正文；系统事件不生成记录行。sourceMessageId 关联实际派工，startMessageId 关联本轮提示词，Web/Electron/CLI 共用投影。底层事件与执行历史保留，无法关联的投递由执行查询查看，不伪造沟通。长消息安全渲染 Markdown 后折叠，展开保留阅读位置；错误详情在控制台，成员状态随最新执行更新。

私聊直接答复。群聊需要点名时在正文使用员工 ID 标签，明确咨询同事时由 Store 定向投递并按新消息入队，完成回调幂等，同一成员 FIFO 串行处理，没有 handoffToAgentId 或转交。群聊创建省略 name 时按所选员工姓名以中文逗号生成完整默认群名；成员读模型包含与员工卡片相同的 color/initials。人类 @/广播、FIFO/并行、会话与历史隔离不变，任务派工/咨询独立不变。

工作目录直接读取真实根，不再生成/读取展示清单，不预建 docs。目录查询按层/200项分页，普通根文件、业务自定义目录与大媒体可见；认证读取/下载仅保留工作根、敏感文件与链接检查。Git比较工作根初始化提交并保留绑定repos原始gitlink。Orchestrator记录各业务路径有限快照，Store工作流位置仅作建议、缺省空，不改写历史路径。

plugin-updates.mjs 属于编排层，仅响应手动更新全部命令，准备已装Git插件不可变候选并调用Store原子更新员工/角色绑定与审计；Runtime负责来源校验、Git提交查询与不可变文件。没有自动计时、开关或周期持久化。HTTP提供受认证GET状态与POST手动命令，重复在途请求合并；GET状态不初始化业务库。废弃settings端点410，配置字段拒绝。重置避开活动更新，服务重启清空观察状态。

MCP PUT 编辑由 Runtime 校验与准备新不可变文件，Store 事务核对并更新当前员工、退役旧目录版本及记录审计。HTTP 不循环保存部分员工；失败隐藏未使用候选，原配置/冻结文件保留。编辑不返回私有鉴权值。

Skill 路径不进入应用系统指令：Claude 原生插件 Skill 激活，Codex 所选技能经调用独占的原生 app-server 注册，并以线程级启用列表排除未选路径。历史 MCP 的能力目录/分页在服务定义中，不再复制进应用提示词；仅保留历史核对的行为原则。HTTP/Store 仍拥有状态，原生进程只返回执行事实。

Codex 的平台历史 MCP 接收 Bridge 全部自有环境，包含打包版 Node 模式；单个 MCP 启动失败时，员工可继续使用已连接的工具。Provider 环境隔离、员工市场选择与历史查询范围不变。协作页只展示真实经理结论消息，不再固定附加验收副本；内部验收事实、取消与审计保留。

私有提示词快照保留完整脱敏系统指令/本轮输入，共享控制台展示完整内容和已确认原生会话 ID；静态应用图标 PNG 返回正确 MIME。员工姓名/职责/能力及插件/MCP 选择变化续接原生沟通会话，下一次调用应用新配置；只有实际 Runtime 连接或启动目录变化才重建。Codex Apps 在调用级关闭，不修改全局配置。

群聊使用独立的【当前指令】，独立的【输出协议】的点名规则说明如何点名和回报结果。

[四场景提示词模板](prompt-templates/README.md)管理固定文案。模板只替换普通变量，可选内容在填值前组装。【工具使用】和记忆说明直接写在各场景系统模板中，组装时整体渲染一次，工具权限单独校验。prompts.mjs 筛选和格式化系统指令与当前输入。同批人类澄清答复在本轮请求中合并为连续的“问题N / 回答”，保留逐题附件但不重复原问题引用和消息外壳；成员咨询与普通消息格式不变。系统层含身份、稳定环境、成员目录和各 purpose 的规则，经理另获 Run 级工作流引用。本轮请求保留适用的节点 ID，省略内部投递分类，任务与群聊的未读会话历史为空时显示“无”，单聊省略这一段，文件位置随职责增量送达。成员输入回执记录最终应用指令的 SHA256，Codex 续接时若已确认摘要缺失或变化，经 app-server 的 `thread/inject_items` 写入完整 developer 消息，进程正常退出后记录 `instructions.synced` 再执行本轮。员工绑定角色的共用提示词作为快照数据（有序 `roleSnapshots`，已有单角色历史仍读取冻结值）并入身份段，组装层不查询 Store。Store 游标在模型产生内容或成功返回后确认，明确目标也不重投，不重放原生历史；派工使用经理显式员工 ID。协议见 docs/22。

Store 拥有 roles 集合：名称＋纯文本提示词，员工经 有序 `roleIds` 多选绑定（可空数组），绑定校验存在性；Task 创建冻结整组 `roleSnapshots` 文本，沟通投递在发送/重试时嵌入，删除拒绝当前员工（含停用）引用并列出名称。HTTP 提供认证 `/api/roles` CRUD 与 bootstrap 摘要；Runtime 不持有角色状态。

Runtime 原始错误脱敏后保留，外部错误立即标记任务失败并等待原员工人工重试；10 秒巡检只推进非等待、非失败的任务。

沟通附件由 Run Files 保存在会话 attachments 子目录，Store 只冻结引用和摘要；认证二进制上传最多 20 MiB，下载验证归属/字节/摘要/链接。调用正文和提示词在私有 .baton 目录，通用事件只持引用，原生会话绑定在投递尝试元数据；分页 API 供共享控制台，不制造 Task/Run。

data-home.mjs 为客户端子服务提供统一的默认数据根 ~/.baton/workspace；数据库和 Run Files 按实例隔离于该根的 .baton，Runtime 配置保留私有配置目录，认证与启动资料留在 ~/.baton。宿主当前工作根优先，历史 Task/Run 路径不搬迁。Store 新 Task ID 使用随机 UUID，避免跨实例共享根目录时同毫秒/序号碰撞；HTTP/Store 命令不扩权，CLI 仅连接客户端。

插件安装在来源复制阶段展开同仓库/目录内的符号链接，断链、循环、越界和特殊文件精确报错且整批回滚；执行用不可变普通文件副本，运行期完整性校验不放宽。HTTP/CLI 使用同一路径，契约见 docs/15。

插件/MCP 目录与详情经 Store 的 extensionRemovals 过滤；认证 DELETE 验证已安装目标，再由 Store 检查当前员工引用、拒绝已删 ID 的新绑定并原子写入删除事件。Runtime 文件保留给冻结任务，不在 HTTP 层删除历史文件。

| 模块 | 职责 |
| --- | --- |
| `index.mjs` | HTTP 路由、认证、静态资源、SSE |
| `store.mjs`、`store/` | 组装领域状态、命令、读模型与提交后通知 |
| `orchestrator.mjs` | 派工、协作、会话续接及执行 |
| `persistence.mjs` | SQLite 元数据 |
| `run-files.mjs` | 工作目录、执行内容、提示词和 Artifact 快照 |
| `workspace-git.mjs` | 按仓库隔离 Git 状态错误，按目标路径查找 Diff 基线 |
| `auth.mjs` | 管理员、持久会话和登录限流 |
| `communication*.mjs` | 私聊、群聊、消息投递 |
| `history/` | 员工历史工具和派生查询索引 |
| `runtime/` | CLI、模型目录、Skill/MCP 与私有配置 |
| `data-home.mjs`、`data-reset.mjs` | 实例路径和显式数据清除 |
| `diagnostics.mjs` | 本机诊断日志，保留普通文本，保护已知凭据、私密字段和提示词 |

Store 拥有状态，Runtime 不直接写领域对象。平台执行员工和经理的协调决定，不核验业务质量、节点覆盖或文件证据；记录失败不作为拒收业务结论的理由。

任务摘要不包含 Runtime 日志；控制台按成员和游标分页，正文与提示词另行读取。读取文件时验证资源归属和完整性，避免展示错误内容。

工作目录 `content?download=1&path=...` 共用工作根、敏感路径和符号链接检查，以 attachment/octet-stream 流式返回完整当前文件，不受预览上限影响；传输错误进入诊断，不回写领域状态。

服务仅由客户端 IPC 携带 bootstrap 信息启动，固定 127.0.0.1、系统随机端口、实际 origin；普通 node 直接启动在存储初始化前拒绝，父进程断开即退出。不读取 .env/HOST/PORT/公开域名，不提供独立 Web 部署。所有 HTML 加入客户端样式。

认证工作目录 PUT 先验证非根绝对路径，再 mkdir 创建缺失父/子目录，核对实际位置和权限后由 Store 保存；失败保留原设置及诊断 cause，不清理目录或搬动旧任务。CLI 创建任务继续使用当前根，不新增设置命令。

扩展统一为插件级不可变版本：Git/本机来源中全部插件作为一个批次发布，失败不留下部分安装；自带 MCP 拆成独立市场项，不随插件启用。认证详情接口按需读组件/脱敏 JSON；员工输入仅 pluginIds/mcpIds，创建/编辑均可设置状态。stdio/SSE/Streamable HTTP 支持三种 Runtime。完整契约见 docs/15。

插件市场接受 Claude/Codex 市场中的本地条目及 HTTPS github/url/git-subdir 远程条目，保留真实 revision；不支持来源整批失败。组件按 Runtime 分别解析，API 返回 providers/compatibility 及原因，员工绑定由同一解析拒绝不兼容选择。配置根允许祖先正常别名、受管目录本身拒绝链接。含 cwd/env_vars 的 MCP 供 Codex/DeepSeek Harness 使用，工作目录由启动器应用。

手动重复导入由 HTTP 串行准备；Store 按同来源地址＋名称、MCP 按安装名称覆盖，Store.replaceImportedExtensions 事务更新当前员工（含停用）、合并重复引用并退役旧目录项。失败整批保留原状态，候选退役；冻结任务和排队调用的文件不变。回执包含 reference-only replacements/employees/historyRetained。

控制台展示已保存的公开 thinking 正文；敏感片段仍过滤，首尾空白与换行规范化不标为脱敏。历史正文为空时明确说明“未保存可显示的思考正文”，不以“已脱敏”占位，不补造未公开或未保存内容。

固定 Runtime 目录/部分更新与 Store 可用门禁见 docs/15；调用前校验 enabled，冻结模型事实不改。auth.mjs 签发父会话关联的独立 CLI 委托，退出或宿主重启失效，清除工作目录保留当前登录，正式端点与私有文件发布契约见 docs/14、18。

长任务的 Claude 后台等待使用原生生命周期，不以成功轮次后的安静误判执行失败。prompts 只投递必要上下文：成员消息来源与正文保留，内部路由元数据、空配置、员工选人说明及批量 Artifact 哈希不重复注入；交付证据按需查询，详见 docs/22。

经理可以只回复正文。即使队列已空，本轮也正常完成，正文不会触发协调纠错或验收。工具参数错误直接返回给调用者，真正的点名或协调投递失败仍保留一次纠错。

固定 Runtime 增加 DeepSeek Harness；认证配置资源、Store 开关/冻结/会话确认、任务 Orchestrator 和普通沟通都调用独立 SDK 适配器。原生模型目录和连接测试共用真实配置，不另设 DeepSeek Harness HTTP 权限或存储 Token。MCP 安装/导入返回 DeepSeek Harness 兼容声明；专用 Hook/Subagent 组件不兼容，已有安装版本不迁移。

DeepSeek Harness 插件兼容层随本机实测版本 0.2.2-rc.1 重拷贝官方 hooks 桥并更新 provenance；版本不匹配仍明确拒绝含这些组件的调用。Runtime 展示名称为 Claude Code、Codex、DeepSeek Harness，内部 Provider/CLI 命令仍为 claude-code/codex/dsh。服务通过与执行相同的 CLI 环境检查可执行文件（不运行模型、不读取凭据）；Store 注入该只读事实，在 list/get 返回 installed 和实际 enabled。未安装或客户端 PATH 找不到可执行文件时 enabled=false、界面开关关闭并锁定，HTTP/CLI 拒绝修改 enabled 和发起新调用；安装检查不改写用户开关偏好、员工或 Task 冻结事实。安装/PATH 修复后重开客户端或重新进入 Runtime 设置重新读取；已安装但未登录不属于未安装。

submitHumanMessage 允许省略/null recipientAgentId，默认路由给冻结 Run 经理；显式成员校验和精确澄清回复优先规则保持。终态仅答疑、归档只读；HTTP/CLI 使用同一领域命令。

插件源标准兼容由 runtime/plugin-compatibility 及目标 Runtime 适配器负责；当前安装支持矩阵只读重算，Store 冻结摘要，HTTP/CLI 共用同一结果。契约见 docs/26。

插件/MCP 兼容机制由三种 Runtime 分别真实验证，入口 scripts/test-plugin-runtimes-real.mjs；详见 docs/26。

ai-minions/常见源 frontmatter 兼容按 docs/26 v3 处理：源文本和历史 v2 计划保留，原生私有投影规范化描述，目录中的格式异常只影响对应插件。HTTP/CLI 共享当前兼容结果与安全错误位置，不返回 YAMLException.mark.buffer 或完整 Skill 正文。

插件导入将组件格式错误与来源完整性错误区分：前者返回定位 warnings 并安装有效部分，后者仍原子失败。员工角色改为有序 roleIds/roleSnapshots，HTTP 拒绝旧 roleId 写入；历史单角色快照保留。

员工当前配置只允许 business/manager，HTTP/CLI 拒绝 developer/repository；新任务仓库字段为空、所有成员从 Run 根启动，仓库说明由提示词承载。历史任务的 repositoryMode/sources/bindings 仍由原冻结规则执行；不启动迁移、不改写旧任务。

`server/task-patrol.mjs` 每 10 秒检测运行元数据。存在执行中的 Trace/Dispatch 或正在准备的执行时跳过；已有可执行队列则继续队列；运行中没有执行者和待执行交接时，若最近结束的是经理成功执行的一轮，必须空闲满 60 秒，再由 Store 创建经理巡检投递，异步调用 Orchestrator。单飞覆盖准备阶段，定时器不等待模型。错误、等待人类澄清、暂停、验收及结束不会触发经理推进；终态已有独立答疑队列仍可执行。经理根据状态和角色沟通记录继续协调，平台不评价业务结果。

紧凑任务摘要的 `providerRetryHistory[].data.autoRetry` 来自当次事件，包含 attempt、limit 和 ISO nextRetryAt。

每分钟限流和其他瞬时 Provider 故障最多自动重试 3 次，每次等待 3 分钟。次数用尽或非瞬时故障时，Run 标为 failed、Task 标为 blocked。

暂停与原生会话确实丢失时的一次重建按各自协议处理。错误期间禁止发送消息或 @ 其他成员，只能由人类重试原失败投递。重试保持员工、原生会话、消息引用、咨询链、累计 attempts 和失败 Trace，并在本轮输入动态加入“继续”，不创建协作消息。原投递优先领取，其他待执行投递保留。没有实际失败投递的工作区准备错误保留原队列，空队列才由经理启动。

员工问题报告、修复和验证全部采用角色 Message。Store 不再创建/更新独立问题清单，拒绝旧清单结果字段；HTTP 删除独立列表接口，工作区和执行摘要移除相关字段；历史原文不改写。

Codex 在 Provider 确认 thread.started 之前出现明确鉴权/未登录错误时，JSONL 与 app-server 调用立即失败并释放进程；此时控制台没有原生会话 ID 是真实事实，不使用应用占位 ID 续接。JSONL 的连续错误事件计入有上限的重试等待，不会无限重置空闲计时。已确认会话的 Provider 原生恢复仍按最终成功/失败结算。登录修复后，手动重试启动新的 CLI 进程读取当前账号状态，无需删除员工；已有已确认会话继续原 ID。

沟通遇到瞬时 Provider 故障时保留原投递和会话，持久化 nextAttemptAt，轮询到期后继续。最多重试 3 次，每次等待 3 分钟。非瞬时错误或次数耗尽时进入 failed，等待人工重试。

失败消息下提供“查看控制台”和“重试”；重试使用当前员工配置，未确认原生会话时创建真实新会话，已确认时续接。失败或等待自动重试时可继续发送新消息。重试仍对应原消息，与同一员工正在回复的消息串行执行，其他群成员可并行回复。

任务执行复用 Runtime 命令事件，最后一条可能写入的命令结束 5 秒后登记动态仓库。只读不触发，自动发现到首个子仓库为止。启动前记录已有仓库和 linked worktree 的 HEAD；动态仓库使用可验证的 clone、worktree 创建提交或新建仓库的空树，私有持久记录不随提交/重试更新。CHANGE 与 diff 动态发现并按最深仓库归属比较；缺少起点明确提示仅未提交差异，交接前和执行循环结束时处理待登记命令，无额外协作消息或自动 Git 写操作。

自动化配置和分页触发历史由 automations.mjs 提供 Store commands；automation-schedule.mjs 计算下一时间，automation-scheduler.mjs 10秒检测并异步执行。Task 来源冻结、人类路由门禁、前轮事务确认见 docs/27。普通任务优先级已移除。

PUT /api/runs/:id/members 经认证交给 Store 更新当前成员投影，不隐式启动执行；冻结历史保留。communication-store 的成员 running 来自该会话全部运行中投递，不依赖消息分页。

任务和自动化共用可选工作流语义：未选使用固定默认协作快照。自动化配置和预览接口拒绝 timeZone 输入，使用本机当地时区；生成标题带当地日期和时分秒。Runtime 诊断正文保存在受认证内容通道，事件仅保留摘要。

自动化任务标题统一为 `自动化名称#yyyy-MM-dd HH:mm:ss`（当地时区、24 小时制；定时取计划时刻，手动取触发时刻）。触发列表首列展示真实任务标题；HTTP/CLI 的触发回执、列表和 latestTrigger 返回 taskTitle，未生成任务为 null；不重写历史任务名称。

同任务并行：经理通过正文标签 一次向不同员工发送独立指令，`wait` 等待其他工作。Store 按成员领取且同成员串行；Orchestrator 一次准备、多个 Worker，新增消息唤醒领取。任一业务调用失败阻止新工作，但保留其他在途成员的结果与交接；重试原投递及其咨询链，不提前释放其他队列。验收前必须清空在途和排队工作（旧平台 deferredRevisit 可结算）。暂停/终止覆盖 Run 全部进程，失败任务也可终止。

沟通附件 GET 的 `preview=1` 分支在既有归属与完整性校验后按位图签名提供 image MIME；非位图返回 415，普通附件仍下载。鉴权、no-store/nosniff/CSP 和原文件记录保持，契约见 docs/17。

插件/MCP 目录摘要在 Store.registerExtensions 中登记，由 configuration-store 的私有 JSON 保存；queryExtensions 对缓存摘要搜索分页。persistence 协调 JSON revision 与业务绑定，导入、编辑、更新、软删除和全员工当前解绑保持提交一致性，不碰冻结事实和文件。

任务协作上传共用认证二进制入口与位图预览；Run Files 保存原字节，Store 保存同 Run 引用，orchestrator 在投递前核验附件并传递绝对路径。调度上下文和工作目录/Artifact 查询不再构建全量 getRunWorkspace；深拷贝移除 JSON 字符串中间结果，避免长任务重复展开员工配置导致 Invalid string length。

角色扩展内部保存按Provider解析引用，配置API仅返回选择ID；Store在任务和沟通快照中合并员工直接扩展与角色扩展。市场替换及删除同步当前角色关联。停用自动化删除先退出执行并暂存Run文件，再原子删除相关记录。

性能路径：Store → state-journal 实体逆操作/脏集合 → persistence 同步原子小事务。历史内容按 ID 延迟加载，目录/协作/日志使用索引分页；history 派生库以提交水位增量同步。execution-budget 只在编排层管理任务与沟通资源准入，diagnostic-writer 负责有界异步日志，file-fingerprints/attachment-thumbnails 负责文件摘要和派生图片。边界与缓存规则见 [docs/28](../docs/28-performance-architecture.md)。

经理在正文中逐人写出 ID 标签，sendMemberMessage 为同一条协作消息创建每人一次的投递。原子路由拒收只回滚投递/咨询/验收，实际报告与文件仍记录；rejectDispatchRouting 保存具体错误到原投递，允许一次原会话纠正，重复拒收失败并由人类继续。Provider 故障不走此纠正。合法验收遇到在途工作使用 deferredRevisit，领取须等待其他工作结束且不阻塞后续经理消息。

首次保存快照内集合时先完整物化，不能把“脏日志为空”当成“集合已落盘”；实体/事件初始化标记与主快照删除数组同事务提交。`state-journal` 回归覆盖已有安装 ID 的冷启动与再次重启。


极简工作流画布与CLI共同提交节点description/position和edges。Store统一校验/规范化连线及派生节点关系，普通交接可返工回路，前置依赖禁止成环；不执行连线正文条件。Run Files按每次经理Trace从任务冻结定义生成0600且排他创建的workflow.md；Orchestrator将文件引用交给纯prompt组装，生成失败按原投递失败处理，不注入全图或改用当前模板。新节点正文进入员工当前职责增量。


同一轮包含正文与 consult 时，先将非空且与问题正文不同的报告保存为普通角色 Message，再保存问题和等待关系；两条消息关联同一 Trace/本轮输入。缺少报告或正文与问题相同不另造消息，协调失败仍回滚路由并保留原报告；不从控制台补造旧 Message。

任务必须显式managerAgentId，从最终active成员中选一位，不按员工kind推断。Task冻结经理原配置，Run继续独立经理别名/sourceAgentId与会话；新增其他成员不按kind拒绝，当前经理不可移除。自动化保存/更新/触发同一字段，配置版本与历史Run不联动。
runtime/mcp-tools.mjs通过已安装不可变配置与现有mcp-launcher建立短连接，仅initialize/tools/list；45秒超时、成功60秒缓存、并发合并/上限和工具体积边界，finally关闭。POST认证tools入口校验当前目录项，CLI/UI共用，详情失败独立于配置读取。


Runtime 固定目录与本机安装门禁覆盖十四项；任务/沟通/探测复用 runRuntime，Store 仅保存配置和已确认会话，OpenCode ses_ 标识不再因下划线被拒绝。新增适配边界见 docs/29。

工作目录 content?media=1 的 GET/HEAD 与音视频快照 artifacts/:id/raw 共用 Run Files 的媒体读取与响应逻辑，快照先验证完整摘要，单段 Range 返回206/416；保护认证及文件边界，有界流与断连清理，不转码。Runtime 保存的 model/effort 与 App/CLI 共用原生目录。

工作目录由宿主启动参数提供，生产 Store 以当前启动工作根分配新任务，不再让旧库内工作目录设置覆盖它。业务 SQLite 固定在配置根；Run Files 使用工作根。HTTP storage 查询/修改先冻结调度与写入，保存已确认的新目录与一次性标记，再通知唯一 IPC 父进程重启；新服务打开业务库前清除任务、运行历史和沟通会话；Runtime 与目录读取只解析受管资源地址，不变更冻结事实。数据清理包含独立 Git 凭据，日志实例以稳定认证位置标识；完整协议见 docs/30。

当前存储归属以 [配置目录与工作目录](../docs/30-storage-layout.md) 为准：配置、认证、Runtime 与扩展保存在 `~/.baton`。业务数据库与历史索引位于 `~/.baton/sqlite/`，执行文件位于工作目录。清除所有数据会清空工作目录与业务 SQLite，保留用于重启的工作目录和 `records` 目录。配置和登录保留。插件/MCP 列表与 Runtime 设置使用私有 JSON，SQLite 只存业务关联及配置提交 revision。

员工启动目录：新普通任务与自动化采用 `<工作目录>/tasks/<TaskID>/<RunID>`；沟通采用 Store 首次分配并持久保存的 `<工作目录>/communications/<会话ID>`，群聊成员共享文件目录但原生会话独立。既有任务路径不重写，已分配的沟通目录不随工作根切换；目录变更重建模型上下文并保留聊天历史。内部附件、提示词和执行内容仍由 Run Files 管理，详见 docs/30-storage-layout.md 与 docs/17-communication.md。

执行正文与校验记录位于 `<工作目录>/records`，业务数据库与历史索引位于配置根的 `sqlite/`；沟通 cwd/上传附件在 `<工作目录>/communications/<会话ID>`。不再创建 `.baton/desktop/baton-runs`；配置仍在 Home。路径与目录切换契约见 docs/30。App/CLI storage get/update 使用同一 HTTP 定位，不直接读取数据库。

工作目录定位只持久化 workspaceRoot，records 路径固定由 workspaceRoot/records 推导；storage.json 不接受 businessRoot。App/CLI 返回的 businessRoot 为只读计算结果，开发实例通过独立工作根隔离，见 docs/30。

## 提示词输入精简

输入精简：巡检复用成员消息回执，群聊不复制本人旧回复，沟通在原生会话确认及模型活动后确认接收，失败续接只引用已读目标。实时进度通过任务内 MCP 查询；超过4096字符的正文由 prompts 生成计划，Run Files 写入私有内容寻址 input-materials，调用前失败即停止。冻结 workflow.md 同时保留 Trace 证据与 Run 稳定读取入口。App/CLI 配置和业务查询协议不变，详见 docs/22。

## 共享协作输入与报告通知

Run 全员在下一次合法调用自动补齐未读公开消息；按本轮投递的消息 ID 分离待办与未读背景。经理队尾未尝试的员工报告通知合并，人工指令/咨询/重试不合并，所有来源同一次真实投递。最终回复为完整正文，协调操作走 coordinate。

## 业务按需初始化

`index.mjs` 的认证/health/静态页先就绪；`ensureBusiness()` 合并首次业务请求和十秒后台检测，恢复执行后启动原调度器。纯配置 GET 使用配置文件，不打开业务库。初始化错误保留阶段诊断并返回业务 503，不重试扫描或阻断登录。`persistence.mjs` 的懒集合同时延迟 ID/顺序与正文；未访问历史不会因其他集合提交被加载。`configuration-store.mjs` 的只读视图不会调和 pending revision 或写文件。

沟通可根据用户要求直接执行操作，不设置仅讨论、不修改文件或系统配置的限制。复杂、需要多人协作或持续跟进的工作可以提醒用户创建任务；是否创建由用户决定，不作为继续处理的前提。私聊正文、群聊 mentionAgentIds、真实附件路径、来源规则和原生会话续接保持不变；既有会话下一次调用使用当前应用提示词，不重建或清除历史。

草稿编辑由 Store.updateTask 统一校验，经认证 PUT /api/tasks/:id 暴露；复用 buildTask 候选验证与当前选择快照，事务保存同一 Task 身份与工作目录，只有未启动的普通 backlog 且无 Run 可编辑。成员替换/空值/不可用选择与 App/CLI 同源；保存不执行，启动是后续独立命令。

插件导入同时接受根或 skills/<目录>/SKILL.md 裸 Skill，自动一 Skill 一插件且不改来源；保持名称/完整描述、支持文件、来源提交和既有更新/冻结语义。HTTP url/path 输入及回执不变，详见 docs/15、26。

Skill allowed-tools/allowedTools 是可选元信息，平台兼容性计算不再据此拒绝。原文与投影保留；App/CLI 共用现有 compatibility 刷新端点更新旧目录摘要，其他校验及冻结历史不变。

Store.subscribeNotifications 发布未来已提交的任务待验收/完成及员工沟通新消息元数据；事务回滚丢弃、监听异常隔离、关闭 Store 清理，不新增持久事件或扫描历史。index 只向当前自有桌面 IPC 透传，系统通知失败不改业务结果。通知不含正文、附件、Trace 或提示词，边界见 docs/18。

任务、单聊和群聊均直接保留最终正文。代码示例没有调度语义。

慢请求诊断：index 在 accountRequest 计时，耗时 ≥ `BATON_SLOW_REQUEST_MS`（默认 500 ms，0–60000，非法值写 `http.slow_request_threshold_invalid` 并用默认）记录 `http.request_slow`（method、pathname、queryKeys 仅参数名、status、elapsedMs、responseBytes、remote、thresholdMs），桌面与手机网关共用；SSE 建立后即返回，不计入长连接时长。

经理使用正文标签派工，有未结束的投递时可用正文结束本轮，工作结束后通过 baton_task.coordinate 提交验收。自动化成员与经理可报告失败。桥在单次调用中暂存动作，成功结束后由 Orchestrator 交给 Store 与正文一起提交。

目录顺序：`persistence.queryEntities` 让员工、角色、团队、工作流按写入位置倒序（最新创建在前），任务与沟通会话按最近活动倒序；`/api/{agents,roles,teams,workflow-templates}?page=` 的 App 目录页与 CLI list 因此同序。不带 `page` 的完整列表保持原有顺序，HTTP 参数与字段不变。

分页 `collaborationWorkspace` 与完整工作区概要通过同一 `currentRunAgent` 解析参与者和经理：员工改名后，协作消息按 ID 使用当前名称，已删除或无法解析的成员保留消息内快照。分页不会改写冻结消息或按名称合并身份。

员工目录 `team` 与 `search`、`role`、`status` 组合后计数分页：省略或空值不限制；团队 ID 用 `EXISTS` 匹配当前团队的 `memberAgentIds`，多团队员工不重复；`none` 只匹配不属于任何现存团队的员工。停用团队仍算归属，旧 `managerAgentId` 按 `listTeams` 的当前成员投影计入，删除团队后不再贡献归属。过滤在 SQL 的 total/page 查询之前完成。

## 多语言边界

服务端错误、事件与系统消息继续以简体中文源文字产生和存储，不随界面语言变化；客户端在展示点用 `$tm` 翻译已知文字，未知文字原样显示；默认工作流快照（`id: null`）与消息中的操作者/全体团队名称同样以源文字冻结，只在展示时翻译。认证守卫允许未登录读取 `/client/i18n.mjs`（不含凭据的静态脚本）；译文目录由桌面宿主经 preload 交付，不经 HTTP 公开。

工作空间账号、任务负责人、远程授权与 iOS 入口见[工作空间服务](../docs/31-workspace-service.md)。

## 工作空间网关安全

`workspace-http.mjs` 是公网可达的唯一入口：默认拒绝，只转发白名单路由；设备会话按配对范围授权（`mobile` 只读配置，`desktop` 为另一台 Mac 的客户端），按 IP 短期限流，并按账号与 IP 组合持久封禁 24 小时（`X-Forwarded-For` 仅信任已配置的直接代理来源）；远程请求的非预期内部错误只返回「请求处理失败」并写本机诊断；所有响应带 HSTS、CSP、`X-Frame-Options: DENY`、COOP/CORP 与 Permissions-Policy；每台设备最多 8 条实时事件流，网关最多 256 个并发连接。`workspace-identity.mjs` 只存令牌摘要，记录设备配对时间、最近访问时间与地址，会话闲置 30 天失效、使用即续期（每分钟最多写一次），访问库文件为 0600。安全模型与加密取舍见 [docs/32](../docs/32-resident-service.md)，测试 `tests/workspace-service.test.mjs`。

工作空间事件流、Mac 配对目录及网关访问范围见 docs/31-workspace-service.md。配对目录只对本机管理 API 开放。

`relay-account.mjs` 负责 Mac 邀请与设备通道，`relay-connector.mjs` 向公网建立出站连接。部署入口在 [relay/](../relay/README.md)。同一设备证书密钥重新配对会撤销并替换旧通道；设备列表优先显示手机经加密通道上报的局域网 IP（`/relay/redeem` 的 `address` 字段与 `X-Baton-Address` 请求头），未上报时才使用 Relay 观测的对端地址。

独立 Server 的 Dockerfile 使用仓库根作为构建上下文，入口为 `workspace-admin.mjs`。HTTP、证书挂载、持久卷及容器内管理命令见[工作空间部署](../docs/31-workspace-service.md#docker-部署独立-server)。

工作空间的 Relay 地址可使用 HTTP 或 HTTPS。签发 HTTP 邀请时保留完整 origin，设备会话与令牌仍由 Server 管理。

工作空间服务的默认监听端口为 9582，独立部署可通过 `workspace init` 指定其他端口。

`storage-maintenance.mjs` 在 worker 中按需统计路径与可回收空间。扫描通过 `storage-layout.mjs` 识别当前配置目录、临时目录前缀及旧版目录。
认证后的 settings 路由在空闲期间锁住写入和调度，然后执行用户指定的清理。数据库用服务进程内的业务库和历史库连接执行 VACUUM。契约见[存储布局](../docs/30-storage-layout.md)。

认证 GET /api/usage 与任务、员工、自动化的 /usage 子资源共用 Store.getUsage。报表按单次计量。任务与沟通在写入调用用量的同时保存成员原生会话的累计基线。调用结构、金额覆盖率见[领域模型](../docs/03-domain-model.md#调用用量)。

attention.mjs 在独立投递库管理通知偏好、提醒和注册，并按事件和隐私偏好生成推送标题与正文。push.mjs 负责凭据及 APNs/FCM 投递。 [关注事项协议](../docs/34-push-notifications.md)

## Store 命令与内部模块

`store.mjs` 创建每个实例的 journal、持久化连接、事务和订阅。命令组通过同一个 Store 调用其他命令。

| 文件 | 职责 |
| --- | --- |
| [store/shared.mjs](store/shared.mjs) | 跨模块使用的时间、ID、复制、文本与控制台审计投影 |
| [store/inputs.mjs](store/inputs.mjs) | 员工和 Runtime 输入、扩展引用、工作流图的校验 |
| [store/initial-state.mjs](store/initial-state.mjs) | 初始化默认目录，读取旧快照并补全历史 Run 参与者 |
| [store/catalog-context.mjs](store/catalog-context.mjs) | 实例内员工、角色、团队和 Runtime 绑定的查找与校验 |
| [store/catalog.mjs](store/catalog.mjs) | 员工、角色、团队、工作流模板和 Runtime 设置命令 |
| [store/extensions.mjs](store/extensions.mjs) | 扩展目录查询、导入替换及角色与员工的引用更新 |
| [store/dispatch.mjs](store/dispatch.mjs) | 投递入队、领取、巡检、重试与失败升级 |
| [store/member-sessions.mjs](store/member-sessions.mjs) | 成员会话、原生会话绑定与输入回执 |
| [store/collaboration.mjs](store/collaboration.mjs) | 协作消息、咨询、答复、附件和等待状态 |
| [store/tasks.mjs](store/tasks.mjs) | 任务草稿、冻结快照、验收、归档与删除 |
| [store/runs.mjs](store/runs.mjs) | Run 启动、状态迁移、中断恢复与取消 |
| [store/traces.mjs](store/traces.mjs) | Trace、提示词引用、执行结果、产物与决策登记 |
| [store/run-workspace.mjs](store/run-workspace.mjs) | Run 工作区、协作、时间线、产物版本与调用用量 |
| [store/queries.mjs](store/queries.mjs) | 目录列表与分页、概览、关注计数和控制台查询 |
| [store/workspace-access.mjs](store/workspace-access.mjs) | 工作空间请求去重、访问范围和自动化查询 |

关注事项服务将提交后的脱敏通知发送给已认证手机的工作空间事件流，遵循手机通知及名称偏好。沟通回复进入手动重试时发布 communication.failed。

`task_usage_stats` 按任务保存跨 Run 的精确总计、费用覆盖率和员工/模型分组。工作区与默认 tasks usage 复用持久化报表；带筛选的用量查询仍按 Trace/沟通尝试的实际口径聚合。

插件市场 GET 支持 online=true 和 search/page。POST 接受单个 catalogId，成功结果、员工替换和权限沿用现有导入事务。

HTTP 工作文件路由在读取 HTML、Markdown 后生成静态 HTML 或流程图图片，原始下载沿用 Run Files。

任务投递在创建 Trace 时固定执行员工与协作成员目录。保存员工配置后，所有已有任务的下一次调用使用当前资料。

任务与沟通的 `stop-execution` 端点校验执行归属，重复停止同次调用返回同一条回复。

员工模型及思考等级的显式选择随员工配置保存，Store 解析出执行使用的有效值；任务与沟通读取同一员工配置。

员工记忆的库目录由 Run Files 映射，服务入口及依赖说明见[员工记忆](memory/README.md)。

沟通的 working-directory/content 端点按会话工作目录提供预览与下载；复用工作文件的路径检查和媒体校验。

任务协作分页及泳道共享多人咨询的逐人答复事实，使用原消息 ID 和员工 ID 关联。

手动终止正在重试的投递会解除该投递的重试限制。恢复运行时，已记录手动终止的旧投递也会释放残留限制，让现有队列按原顺序领取。

自动化轮次使用普通任务的 submitHumanMessage 入口。操作者的消息按 runId 投递，已结束轮次只答疑，不能触发新一轮计划。

运行配置的环境变量独立保存在私有设置中，只在调用边界按源员工和 Runtime 合并，业务快照与 API 仅含名称。

工作目录变更按 NUL 分隔流式解析 Git 路径列表。目录缓存仅限制缓存条数，单文件差异仍保留原有大小限制。

任务文件读取在 `http/routes/files.mjs` 核对 Trace 归属。`run-files.mjs` 只允许本次 Run 的 Trace output 绝对文件路径作为工作目录相对路径以外的只读来源，详见 [文件访问](../docs/13-local-artifact-rendering.md)。

任务时序 HTTP 路由通过 Run Files 的 `visibleWorkingFiles` 批量核对本页快照对应的当前文件，返回 `workspaceVisible`。无法访问时保留历史，标记为不可见。

## 任务项目与桌面导航

`store/tasks.mjs` 负责项目名称去重、归档和批量调整归属，`store/queries.mjs` 负责任务目录投影。GET/POST /api/projects、PUT /api/projects/:id 和 POST /api/project-tasks 通过直连与 Relay 的设备接口按路径和方法放行，复用任务路由与删除互斥检查。

项目文件夹颜色由 Store 创建时随机分配，改名、归档、恢复均保留原值。`tasks create-project`、`tasks update-project` 和任务内的 `newProject` 使用同一输入契约，`color` 仅在输出中提供。

员工记忆列表和修订由 `http/routes/directory.mjs` 派发。Store 查找可见员工及关联任务或会话名称，独立[记忆进程](memory/README.md)访问该员工库。只在明确查询记忆时读取正文。

群聊按 rootMessageId 限制自动接力并批量停止，话题按 conversationId 隔离。Task 创建事务校验群消息归属与重复关联。

任务执行的实时状态与公开协作原文通过[任务内查询](history/README.md#任务内查询)按需读取。任务提示按投递区分背景和待办。

群聊按根消息处理停止状态，不累计点名次数。任务投递仅保留模式、必要节点和错误，经理直接回复正文并通过 coordinate 登记动作。详见 docs/17、22。

MCP 的 tools 路由仅为本机请求开启交互式授权，远程请求仍可按权限读取工具或静默刷新。安装与连接分开返回，删除和覆盖安装会清除原版本的本机授权。

GET /api/runs/:runId/working-directory/git?path=DIR 只读查询一个可见目录。Run Files 检查路径、忽略规则和符号链接，Workspace Git 校验仓库根并读取当前 HEAD。普通目录返回 isGitRepository=false，仓库返回 gitBranch 和 gitShortCommit，未适用的值为 null。

`history/mcp.mjs` 是普通任务人类澄清的受控 MCP 入口。一次 `ask_user` 用 `questions` 批量提交 1 至 5 题。整批只创建一条提问消息，返回共用的 `questionId`、`sequence` 和 `questionCount`。整批答复引用该 ID，原子保存为一条新消息。投递用 `waitingMessageId` 等待该消息。

任务未读会话历史按实际消息取最近 20 条。成员确认接收本轮输入后，以上次选取输入时的末条消息为界，此前未展示的旧背景不再自动回填，仍可主动查询。新投递中明确转交的旧消息不受此限制。一次批量提问及其答复各占一条，各自记录已读回执。

手机崩溃报告经直连或 Relay 的手机授权进入 account.mjs。控制目录 mobile-crashes.json 仅保留最近 100 份，以报告 ID 去重，原子写入成功才确认。没有远程读取接口。

对旧客户端提交的 JS 崩溃报告，接收端在落盘前也只保留固定异常类别。

任务每次调用由 workspace-hooks.mjs 复用启动登记结果生成临时仓库 Skill，随调用清理。目录规则和 Provider 差异见 [Runtime 能力矩阵](../docs/29-runtime-providers.md#任务仓库-skill-与-runtime-能力矩阵)。

routes/runtime.mjs 在固定配置下提供版本维护，检查和升级返回已受理快照，后台升级期间拒绝目标保存和探测，并保护重启及数据维护。

待验收消息沿用独立 inquiry 投递，答疑不使经理巡检重新活跃。人类传 resumeExecution=true 直接撤回验收并派发追加工作，或由直接收件人按明确要求用 resume_execution 在原投递恢复工作，幂等重放优先于状态检查。

服务监听后启动 Runtime 检查定时器，关闭时注销。启用 Runtime 时调用相同检查，读取 update-status 不发起网络请求。

普通任务附件先经认证上传到 Run Files 的 `task-inputs` 目录，保存草稿时由 Store 事务认领，启动后按任务归属提供给员工及创建记录。

本机管理员通过 PATCH /api/account/relay 保存 enabled。Relay 关闭时断开并删除待兑换邀请，保留设备授权。在实例控制目录的 `setting.json` 中，`env.BATON_MCP_MARKETPLACE_URL` 与 `env.BATON_PLUGIN_MARKETPLACE_URL` 分别指定 MCP、插件在线市场。未指定的键各自使用 `https://github.com/dengdai68/Baton-Marketplace.git`。修改后重启工作空间服务。

经理系统提示明确仅向其他成员派工，自己的工作直接执行。单人与多人任务使用相同的协调协议。

工作流以首个节点为起点。普通节点可连接多个不同去向，`edges[].condition` 是出口的自然语言说明，留空表示默认出口，最多一个。`description` 保留完整交接说明。旧 `condition` 节点兼容读取和保存。普通交接可以返工，前置依赖禁止成环。经理结合实际证据选择去向，平台不执行表达式。

任务列表的 `workflowSnapshot.active` 仅在最新运行存在进行中或阻塞节点时返回，元素包含 id、title 和 status。完整进度仍读取运行的冻结工作流。

桌面版与后台通过同一包内标识选择配置根、工作根、日志和局域网端口，Baton(Bate) 使用 ~/.baton-bate 和 9584。

登录后可通过 POST /api/markdown/flowcharts 将 Markdown 流程图代码块转换为静态图像，限制见 docs/13-local-artifact-rendering.md。

流程图连线缺少终点时，消息预览和 Markdown 文件预览都保留该代码块的完整源码，同一文档中的其他图仍独立渲染。

渲染前将节点和标签之外的分号转换为换行，再逐条检查连线。

Markdown 流程图使用内嵌双主题 CSS，保留原始节点形状和连线。预览无需加载远端字体或执行脚本。

## 本机 MCP 市场

MCP 在线导入沿用串行注册队列。本机条目需要 catalogRevision，失败时清理暂存目录，卸载清理运行文件并保留员工数据。市场详情与在线列表沿用原端点。

产物可见性检查优先使用虚拟环境标记的部分索引。用量汇总按运行定位 Trace，随保存事务更新。回归覆盖见 tests/run-timeline.test.mjs、tests/usage.test.mjs 与 tests/smoke.test.mjs。
