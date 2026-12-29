# 工程脚本

真实任务脚本通过 coordinate 登记派工与验收。运行 BATON_COORDINATE_REAL=1 node scripts/test-coordinate-real.mjs <provider> [model] 使用本机已有登录进行隔离验证，会消耗模型额度。沟通验证检查单聊正文、续接及群聊显式点名。

打包验证从【本轮请求】识别询问用途，常规经理协调不重复身份。

在仓库根目录运行 `npm run generate:contracts` 可更新手机端请求类型。`npm run check:contracts` 检查生成文件，根测试也会执行此检查。

## 文档与模块检查

`verify-ai-contract.mjs` 核对模块、覆盖范围和字节上限；`markdown-links.mjs` 用项目现有的 marked 解析本地链接。
`check-module-impact.mjs` 按 Git 快照检查同次变更中的负责文档和 README。命令与可见性选项见[文档维护](../CONTRIBUTING.md#文档维护)。

## 检查组件样式引用

在仓库根目录运行 `node scripts/check-style-usage.mjs`。脚本按入口 HTML 的顺序检查 `web/styles/`，逐行输出文件、行号、选择器分支及缺少的 class、ID 或 data 属性，末行汇总数量。报告只读，候选数量可以非零。

引用来源包括 `web/` 下的 JS、MJS 和 HTML、`client/` 下的 MJS，以及 `apps/electron/` 下的 HTML 和脚本（含 CJS preload）。检查识别字面量、`dataset` 驼峰属性、模板插值和字符串拼接前缀。未分类的同名词也算可能引用，因此结果是保守估计。

复核时对照对应页面的 DOM 生成逻辑、第三方组件和测试。选择器列表逐分支报告，混合了活跃分支的整条规则保留。X6 的 `.x6-node` 等类由库生成；控制台的 `hljs-` 和文件树的 `source-status-` 来自动态命名。

`migrate-data-home.mjs` 从 `server/storage-layout.mjs` 读取旧配置与开发实例的目标目录名。安装包只把脚本放在 asar 之外（`Resources/scripts/`），布局文件留在 `app.asar` 内供后台服务加载；脚本在安装包中经 Electron 的 Node 模式（`ELECTRON_RUN_AS_NODE=1`）从 `app.asar/server/` 读取布局，供停机迁移时独立运行。入口按真实路径判断，经符号链接目录运行也会执行。`test-packaged-electron.mjs` 在隔离目录实际运行包内脚本的演练模式。它逐个比对 `apps/electron`、`server`、`web`、`client`、`cli` 的源码与 `app.asar` 内容，跳过 electron-builder 按扩展名排除的 `.d.ts` 类型声明。隔离实例默认放在仓库的 `.data/packaged-*`；仓库位于 launchd 无法读取的数据卷时（服务注册报 `Bootstrap failed: 5`），用 `BATON_PACKAGED_EVIDENCE_PARENT=/private/tmp/<目录>` 改放位置，结束后删除该目录。

`test-trace-lanes.mjs` 核对泳道和产物快照 ID、Python 虚拟环境过滤、触顶加载和重进任务的默认视图。桌面交互覆盖沟通加号与选择器、四个任务图标及键盘切换、待答数量和精确回复、文件来源切换、宽窄窗口的固定工具栏、10 MiB HTML 的静态预览与原文切换。

`node scripts/test-trace-lanes.mjs` 在隔离 Electron、数据库与工作目录验证分页、协作类型、执行和历史快照定位、回放、CLI 与人工确认。夹具还会读取渲染后的 SVG 坐标，核对交错派工时每个收件人的箭头和执行条，并比较记录与泳道的左侧切换位置。添加 `--real` 默认调用真实 Claude Code，`BATON_TRACE_PROVIDER=codex|dsh` 可验证对应 Runtime；`BATON_TRACE_LANES_APP` 可指定待验收的本机应用包。

存储目录 E2E 验证更换工作目录前后 SQLite 路径和 inode 相同，并核对 Run Files 变化及清除数据的实际范围。配置目录升级验收在隔离旧实例退出后显式提供已验证的 SQLite 文件，同时保留旧工作目录。

打包验收为每个实例建立隔离 HOME，在 `.data/packaged-*` 使用短路径以满足 macOS Unix socket 的长度限制。

`run-tests.mjs` 是根目录 `npm test` 的入口。`verify-ai-contract.mjs` 和 `check-module-impact.mjs` 核对开发约定与模块登记。`package-mac-local.mjs` 构建本机签名包，`test-*.mjs` 执行各场景的独立验收。先查看脚本顶部的环境要求，部分真实 Runtime 验收会调用已配置的模型。

渐进加载回归会在隔离工作空间验证本机登录选择器和设置展示的服务端地址、首屏与实时连接的列表读取，以及合并后的自动化详情。

媒体专项：node scripts/test-communication-media.mjs 在本机临时目录的隔离 HOME 中验证沟通/协作直接图片预览、等高待发卡片、横竖比例/小图不放大、有界预览/关闭/下载、损坏图片及收起侧栏无计数；两主题×宽窄窗口，不调用 Provider。设置 BATON_MEDIA_APP=/绝对路径/Baton.app 验证打包版。检查自动化详情左右分栏布局。

协作呈现回归 `node scripts/test-collaboration-flow.mjs` 覆盖向前累加、可见锚点、居中入口、月日时间、App/CLI 历史信封正文一致、回复成功/失败及宽窄布局；使用本机临时目录中的隔离 Store 素材，不调用 Provider。仅运行分页与回复滚动可设置 BATON_COLLABORATION_SCROLL_ONLY=1。

打包 UI 夹具使用隔离 HOME 的 `~/.baton` 平铺配置根；旧 `desktop` 仅用于 configuration-root-migration 专项验证。生产配置根变化不改变源码显式隔离目录、Provider 调用或业务资料布局。

配置目录升级验收：设置 `BATON_CONFIG_OLD_APP`、`BATON_CONFIG_NEW_APP` 为旧、新安装包的 `.app` 路径，运行 `node scripts/test-configuration-root.mjs`。脚本在隔离 HOME 中验证旧版登录、新版活动实例拒绝、搬迁后的登录与配置保留、默认 CLI 连接、重复启动和目录冲突；不调用 Provider，不操作真实实例。

App/CLI 核心对齐验收：node scripts/test-app-cli-parity.mjs 使用临时 HOME/数据和真实 Electron/HTTP/CLI，验证流程图高级字段往返、25个真实 stdio MCP 工具的搜索分页/schema、群聊管理、文件读取下载与越界拒绝。BATON_PARITY_REAL=1 增加真实 Codex 任务暂停/继续、文件/控制台读取、客户端验收、归档恢复，以及真实私聊/去重/已读。BATON_PARITY_APP 指定隔离安装包；不会替换操作者安装。

画布/任务/沟通本轮验收：test-workflow-editor 先让拖线吸附目标节点的另一个端口再在目标端口松手（修复前稳定失败），核对焦点回到画布、Delete 只删新连线、重复连线被拒及保存端口；test-directory-headers 在两主题宽窄窗口核对草稿行「启动」「⋯」未悬停即可见且左对齐；test-communication-workbench 核对齿轮按钮尺寸与可读名称、编辑群聊底部删除位置、确认框取消/确认、删除后列表隐藏、私聊 DELETE 被拒，以及两主题宽窄的群聊设置截图。

`test-redesign.mjs` 直接检查自动化详情的成员与标题操作布局。`test-automations.mjs` 验证三列任务列表、左右分栏独立滚动、工作流预览和分页返回。

本轮Baton验收：test-task-creation/test-automations覆盖等高成员选择、仅Cron计划与非法输入；test-collaboration-flow覆盖senderId同名区分和按头像配色；test-progressive-loading覆盖待办先显、市场实际分页及独立辅助请求。test-plugin-updates只验证手动更新全部与CLI等价命令、冻结历史和失败恢复，不再验证自动开关。真实任务/沟通分别使用test-task-collaboration-real与test-communication-direct-real，所有环境标识均为BATON_*。

`test-redesign.mjs` 按逐页源码复核后的结构断言验证当前石墨设计：标题栏/侧栏/文档标题尺寸、主操作所在区域、搜索宽度和卡片内部几何，覆盖浅/深色 × 1440/760；实际操作四类目录抽屉的外部点击/Escape关闭、内部候选选择、角色草稿不自动保存和居中表单防误关，以及设置导航28px高度、无额外顶边线和图标/文字垂直居中，命令面板、侧栏快捷键、菜单焦点、任务看板、待办交付快照与人类确认（含失败重试）、回复上下文、抽屉、窄屏会话列表关闭和即时保存。截图仅作留证；必需夹具缺失、未捕获交互失败和页面错误都会使验收失败。可设 `BATON_REDESIGN_APP=/Applications/Baton.app` 可选择安装包；`BATON_REDESIGN_INTERACTION_ONLY=1` 只跑交互。使用隔离 HOME/Store 夹具与禁用 Provider 的测试命令，截图和日志只写 .data。相关既有 UI 脚本同步 light/dark 模式，废弃 warm/minimal 主题。

test-workflow-editor.mjs 同时核对两种节点在两主题、宽窄窗口的端口默认隐藏、悬停显示、键盘焦点和拖动期间显示、松开恢复；保留原有鼠标/键盘四边连线验收，不调用真实模型即可核对视觉变化。

性能改造验收：`test-task-creation.mjs` 验证服务端分页后的 App/CLI 管理功能；`test-communication-workbench.mjs` 检查有界历史、附件和窄屏控制台（保留标题，隐藏消息正文）。`test-packaged-electron.mjs` 在隔离 HOME 中额外验证真实 ASAR 的 sharp 原生缩略图解码与诊断 Worker 写入；`BATON_PACKAGED_APP` 可指向临时构建包，不安装到操作者实例。`BATON_TASK_PARALLEL_REAL=1 node scripts/test-task-parallel-real.mjs`：真实模型、隔离 Electron/HOME/数据库/工作区，经理同时派 A/B，A 返回后派 C 且 B 尚未结束；核对每员工会话串行、CLI 全量进度、宽窄窗口以及最终人类确认。员工固定使用 Claude Code；`BATON_TASK_PARALLEL_MANAGER=codex` 让经理改用 Codex（默认 claude-code），两种经理都须为每个协调轮次留下 `internal/provider-schema.json`、只返回一个严格 JSON，且全程没有协调纠正。Baton 服务由 launchd 以隔离 HOME 启动、不继承脚本环境：脚本在隔离 HOME 的 Shell 配置中用启动壳只为本机 `claude`、`codex` 恢复真实 HOME，以使用操作者已有登录，不复制或修改凭据；`CLAUDE_CONFIG_DIR` 仅在操作者设置时透传（显式设置会改用另一条钥匙串登录）。结束时卸载本实例的 LaunchAgent。测试屏障只写隔离文件，证据默认保存在忽略的 `.data/task-parallel-real-*`；仓库位于外接卷时 launchd 无法加载服务（bootstrap error 5），用 `BATON_TASK_PARALLEL_PARENT=/private/tmp/<任务目录>` 改到系统卷，结束后删除该目录。若验收工具中断，可用 `BATON_TASK_PARALLEL_RESUME=<父目录>/task-parallel-real-...` 恢复该隔离实例，结果明确标识重启续接，不覆盖首次证据。

仓库更名为 `dengdai68/Baton`：应用更新 API、严格附件来源、设置 GitHub 链接与打包发布配置使用新地址；应用身份、数据目录和 CLI 业务协议保持不变。README 仅介绍能力，安装/开发入口见 CONTRIBUTING。

test-task-creation.mjs 同时验收核心 App/CLI 对齐：真实 CLI 子进程与认证 HTTP 操作角色、团队、工作流、员工、MCP、插件和任务；验证团队合并选人、工作流独立交接来源、员工能力/角色往返、团队启停，以及两主题宽窄编辑。该展示/协议验收不启动 Provider；--start 成功/失败和不重试语义由 configuration-cli 测试覆盖。

test-directory-headers.mjs 同时验证任务工作流列、冻结名称、工作流筛选后分页、名称/状态组合与重置，覆盖 minimal 宽屏和 warm 窄屏；不执行 Provider。

`BATON_TASK_RETRY_REAL=1 node scripts/test-task-retry-real.mjs` 使用隔离 Electron/HOME/数据，通过真实 Claude 经理派工、员工编写与运行求和测试；只在员工第一次真实成功进程结束后注入一次非零退出/Token 失效错误。实际点击宽窄 UI 恢复按钮，验证原 Dispatch、同一原生会话且下一次执行直接为员工，再到经理交接和可见人类确认。调用真实模型需已有 Claude 登录；只读复用已有登录，不复制凭据或触碰当前实例。失败注入明确标记，不声称外部服务实际故障。 UI 检查中断后可用 BATON_TASK_RETRY_RESUME 指向本脚本已有的 .data/task-retry-real-* 目录，继续同一失败 Run；原 evidence.json 保留，续验另写 evidence-resumed.json。

`test-packaged-electron.mjs` 在创建任务前测量成员框、项目选择器和流程模板的位置与宽度，验证成员输入框与项目选择框左边缘对齐，成员独占上方一行，项目与流程模板在下方并排。

候选浮层与表单验收：test-task-creation 在两主题用真实鼠标拖动角色/团队 textarea，核对顶部稳定、背景/Escape 保留草稿，以及团队列表脱离正文裁剪、随窗口向上/向下定位和鼠标跨越间隔；test-runtime-settings 覆盖模型列表与原生思考 select；test-communication-workbench 覆盖底部关闭、不自动展开、稳定身份色与两字头像。各脚本均支持隔离安装包路径，不改造操作者实例。

任务/团队验收夹具使用显式 memberAgentIds，团队选人仅作为 UI 展开来源；真实任务按冻结成员运行。test-task-creation 与 test-communication-workbench 覆盖独立成员和群聊，test-prompt-e2e 验证真实完整任务与人类验收。

客户端专用验收：源码/安装包均操作 Electron，自有服务随机端口。test-prompt-e2e 验证真实任务和历史；test-communication-workbench 验证沟通；已移除固定端口 Web 设置/历史脚本和独立浏览器分支。

用 `BATON_HANDOVER_REAL=1 node scripts/test-handover-real.mjs` 和 `BATON_HANDOVER_REAL=1 node scripts/test-handover-chat-real.mjs` 在隔离目录验证任务与私聊。脚本调用本机 Claude Code 和 Codex，检查新会话直接收到历史并能回忆随机校验码。

test-roles-ui.mjs 在隔离 Electron 验收角色目录：导航入口、创建/编辑、搜索、每页20条分页、员工单选绑定/清空、绑定角色删除拒绝就地列出员工及窄窗口工具栏；不调用模型。BATON_ROLES_REAL=1 node scripts/test-roles-real.mjs 以真实 Claude Code/Codex 验证角色提示词进入沟通与任务的应用系统/developer 指令并生效（随机探针前缀），对照未绑定员工与经理不受污染，覆盖解绑/编辑后的后续投递与任务冻结原文；只使用已有 CLI 登录，证据写 .data/roles-real-*。

独立客户端源码 UI 验收按真实目录树逐级展开 docs/notes 后读取夹具，不假设工作目录仍有 docs 特殊默认展开。所有验收与构建都从 Baton-App 自身依赖运行，不连接原仓库服务。

角色 UI 验收还覆盖外观设置隐藏角色、重载后保留、空 BUILD 分组隐藏与恢复默认；保存暖白/极简宽屏及原生窄窗口的 SVG 人物名牌图标截图。只验证客户端展示偏好，不调用 Provider 或扩展 CLI 能力。

BATON_WORKSPACE_REAL=1 node scripts/test-workspace-files.mjs：隔离真实Claude代码开发/独立测试，全部通过CLI配置团队、员工、工作流与任务，非docs产物和真实样例MP4。BATON_WORKSPACE_APP指定打包app，BATON_WORKSPACE_CLAUDE指定实际CLI；同一隔离服务操作Electron的宽窄目录/CHANGE、1005项翻页、大文件下载与人类确认。不修改操作者任务或凭据，合成大小/分页数据明确为UI夹具。

验收脚本失败可用 BATON_WORKSPACE_RESUME=系统临时目录内的af-workspace-case-*证据目录，继续同一真实任务的UI及人类确认；不重新创建或启动模型任务。仅接受已有失败证据的隔离夹具，原失败evidence.json保留，续验写evidence-resumed.json。

node scripts/test-plugin-updates.mjs 通过隔离真实HTTPS Git验证安装、插件页手动更新全部、HTTP/CLI状态、单飞与失败；设置无插件更新项、旧配置端点拒绝且没有后台周期。BATON_PLUGIN_UPDATES_APP指定构建包；BATON_PLUGIN_UPDATE_TASK_REAL=1另做真实Claude的更新Skill任务到客户端验收。TLS信任及数据仅存在隔离夹具。

`node scripts/test-marketplace-edit.mjs` 实际操作隔离 Electron，验证空团队、MCP 编辑取消/错误/成功、脱敏值、绑定员工、CLI 更新及不兼容拒绝。指定 `BATON_MCP_EDIT_APP=/absolute/Baton.app` 使用真实打包 Electron；均不调用模型、不修改操作者数据。

BATON_PROMPT_E2E_REAL=1 BATON_NATIVE_SKILLS_REAL=1 node scripts/test-prompt-e2e.mjs：通过真实界面手工安装测试插件，以 Claude/Codex 原生会话执行技能附带脚本、实际 MCP/历史查询，校验未在提示词提供的随机产物；覆盖 exec/App Server 续接、移除选择、真实代码开发/独立测试/澄清阻塞和人类确认。隔离 HOME/数据库，不修改操作者任务或凭据。

真实任务的窄窗口截图必须在 setContentSize/setViewportSize 后等待 renderer 的 innerWidth/innerHeight 达到目标尺寸，不能把 OS 尚未完成调整的上一帧当作窄屏证据。

BATON_PROMPT_E2E_REAL=1 BATON_PROMPT_E2E_PACKAGED=1 node scripts/test-prompt-e2e.mjs 使用当前安装包的隔离 Electron（不与 WEB 模式混用）。两个真实 Provider 在续接时实际调用平台历史 list_sessions 取回本人群聊的随机名称；再完成 Claude 团队代码开发、澄清、独立测试、人类确认、完成后历史答疑和归档拒绝。调用使用现有模型登录，不读取/复制凭据，不覆盖操作者实例；证据明确 packaged surface。package:mac:check 另用受控 Provider 消费实际 Codex 参数，连接真正的打包历史 MCP，断言 Node 标记仅在子进程且两个工具及本人会话可读，不冒充模型。

build-app-icon.cjs 保留用户原始 application.png 字节与完整构图，不做放大裁切，使用 macOS Swift/CoreGraphics 生成标准圆角 UI 图、透明边距 100/1024 的 Dock 图及 18/36px 单色菜单栏模板，sips/iconutil 从 Dock 图生成同尺度 ICNS。临时文件使用专用 mkdtemp；无浏览器、网络、新包依赖或操作者配置访问。按 web/icons/README.md 重生成并验证，发布读取已生成资源。

test-directory-headers.mjs 覆盖任务操作顺序、任务/归档顶栏名称、无占位的内部语义标题、归档往返搜索保留、团队/工作流跨页搜索/空态/清空与宽窄 客户端布局；test-electron.mjs 对真实 DOM 验证完整脱敏系统/本轮输入、会话 ID、无工具审计详情、人类气泡外元信息与 @成员。使用隔离数据与明确标记的展示夹具。

任务与员工筛选回归统一操作 `data-task-chip="archived"`，不再查找旧的 `data-task-center-page`。`test-electron.mjs` 覆盖归档搜索空态和统一导航；`test-runtime-settings.mjs` 与 `test-packaged-electron.mjs` 从任务行/卡片直接恢复；`test-redesign.mjs` 的旧 `/tasks/archive` 入口只验证同一筛选别名。`tests/smoke.test.mjs` 另核对项目范围、归档 HTTP 参数映射、团队 `team=ID/none` 请求和服务端分页结果。

test-electron.mjs 用两个不同原生 ID、完全相同参数的 MCP 调用验证两行各自输入/输出，同时重复投递每个调用的开始/完成阶段，确认只修复单次调用重复渲染，不按参数合并真实调用。

`BATON_PROMPT_E2E_REAL=1 node scripts/test-prompt-e2e.mjs` 在隔离客户端以真实 Claude/Codex 验证系统指令及原生会话记忆（不重发随机码），再以 Claude 团队执行澄清阻塞、代码实现、独立测试及界面人类确认。私聊中途更新系统指令后，Claude 与 Codex 的续接回复都必须按新指令作答，并按第二轮 Trace 验证沟通控制台仅在 Codex 时记录 `instructions.synced`。只使用已有 CLI 登录，不复制/修改凭据，不接触真实任务。

失败后可通过 BATON_PROMPT_E2E_RESUME=.data/prompt-e2e-<证据目录> 续接同一隔离 Run；只允许该测试目录，保留失败记录和原生会话，通过正常消息请求经理继续，不编辑领域数据库。测试可使用正常 retry-now 命令作最多两次显式重试，不以重跑抹去失败。

`node scripts/test-directory-headers.mjs` 在隔离实例操作任务、沟通、团队、工作流、员工和 MCP 六页，覆盖 客户端宽窄布局及创建弹框，不启动 Provider。`BATON_DIRECTORY_HEADERS_PACKAGED=1` 检查本地构建安装包；`BATON_DIRECTORY_HEADERS_BASELINE=1` 仅采集改动前几何/截图，不能作为改动后断言通过。

沟通工作台验收断言顶部只出现最新/刷新、私聊无重复员工标签；群聊成员切换仍可操作且不在顶部工具栏，加载历史、折叠草稿和宽窄布局继续验证。

`test-communication-workbench.mjs` 覆盖真实市场卡片、附件上传/下载、同名文件、未读与个人控制台及真实 HTTP 失败路径；同时验证一人私聊/多人默认命名群聊、无标题创建、长姓名省略/固定图标/成员数、只读居中详情和群名编辑的失败/轮询保留，两主题宽窄布局。显式 `BATON_COMMUNICATION_E2E_REAL=1` 在源码隔离客户端调用已有 Claude Code，读取随机附件标记并触发缺失文件工具失败；host HOME/数据库/下载隔离。`BATON_COMMUNICATION_E2E_PACKAGED=1` 或 `BATON_COMMUNICATION_APP=/absolute/path/Baton.app` 为安装包受控验收，不与 REAL 同用。不复制凭据或重置真实实例。

BATON_CLI_E2E=1 或 BATON_TASK_CLI_E2E=1 的真实开发验收启动独立 Electron，CLI 使用其私有 endpoint，不连接或停止 Web 4310。任务工作根预存隔离目录，真实 Provider 继续使用操作者已配置的运行环境；配置、开发、失败探针、澄清阻塞及最终人类确认均记录在隔离证据目录。

员工插件/MCP 选择器回归需真实点击输入后移鼠标离开（仅 fill 不会产生 pointerleave），验证候选与 4px 间隙可穿越、复点重开、Escape/Tab 收起、方向键/Enter 选择和移除；检查隐藏候选不保留焦点，宽窄 客户端均实际操作。仅 UI 行为变化不需要触发 Provider 或改变 CLI 契约。

插件详情回归必须实际用滚轮到达最后一项、键盘翻页并核对底部操作，不能仅断言弹窗无溢出；覆盖 客户端宽窄视口。员工长/短/空简介检查跨行卡片高度及操作相对位置，CLI 在真实隔离服务执行插件整批导入。真实插件任务的首个 Skill 来自来源内符号链接，安装后核对普通文件并要求真实员工读取其 marker；不对用户本机私有插件执行 Hook/MCP。

命令入口见 `package.json`。测试只使用隔离数据，执行真实 Provider 的脚本可能消耗模型额度；不要指向日常实例。

`BATON_PLUGIN_E2E=1 node scripts/test-development-e2e.mjs` 手动安装本地完整插件（Skill/Subagent/Hook）及两个 MCP，通过员工搜索选择器绑定一个 MCP；真实空选择员工隔离探针、开发与独立测试完成后，核验工具/文件证据并在界面人工确认，不以夹具代替真实 Provider。

扩展验收在返工后读取最高 version 的报告快照，不把历史第一版误当当前交付；旧快照不删除或覆盖。源码 Electron 检查同时验证 Runtime 标签、具体不兼容原因和 UI/HTTP 拒绝，以及窄窗口中滚到顶部可恢复完整概要、滚到末尾可读最后组件。

设置 UI 回归以不存在的嵌套目录验证自动创建、已有文件保留和新任务分配/旧路径冻结；文件阻挡路径验证失败。市场空态须在卡片网格外占整行；安装包沟通检查人类靠右、员工靠左。

`BATON_WORKSPACE_E2E=1 node scripts/test-development-e2e.mjs` 在隔离实例通过设置页保存不存在的嵌套目录，再于新根完成真实 Claude 代码开发、独立测试及界面确认；不能在真实操作者实例执行。

打包控制台检查核对 75 条初始化通知不额外产生历史页，整轮可见内容能在一页内呈现时直接展示本轮提示词。检查遵循按角色点击和视口加载，不等待未触发的后台内容；覆盖未展开的 Bash/Read/Write 摘要、分组 Read 成功/失败、Write 转义正文与窄窗口。

任务空间回归覆盖当前文件/CHANGE 的同构树与独立折叠、移除交付版本、控制台不回显协作正文，以及返回按钮间距和列表搜索保留。

安装包回归使用三个声明根验证折叠后的实际几何间距，并实际下载文件核对字节与名称；覆盖未登录、非法路径、文件消失后的就地错误和窄窗口下载/刷新排列。

CHANGE 回归确认目录根下无重复「没有更改」，整体空态及错误/未初始化语义另由展示单测覆盖。

记录可读性回归使用超过 50 条的 Provider 夹具输出检查普通提示词分页；有界延迟观察真实运行中的夹具 Trace 与终态成员颜色，私聊/群聊检查姓名色和窄窗口，不冒充真实模型。源码检查同样显式选员工、加载旧页及滚动触发正文。

test-marketplace-edit.mjs 同时验收角色宽窄空态与 MCP 一致、重复插件/MCP UI/CLI/API 导入覆盖、插件拆分 MCP 和停用员工绑定、并发创建与不兼容整批回滚；BATON_MCP_EDIT_APP 可验证打包应用。

`node scripts/test-collaboration-flow.mjs` 用隔离 HOME/数据库/认证启动真实 Electron，验证经理派工、员工交接、成员咨询/答复、人类消息、平台协调与重试事实、分页、无冗余筛选、Markdown 安全和宽窄布局，并经真实 HTTP/CLI 核对同一投影。执行数据为终态的 Store 场景，不调用 Provider；证据写入忽略的 `.data/collaboration-flow-*`。

`BATON_COLLABORATION_APP=/absolute/path/Baton.app node scripts/test-collaboration-flow.mjs` 对指定构建/安装包运行同一套隔离协作验收，不访问原实例数据。

协作验收补充覆盖：无 sourceMessageId 时以源投递/Trace 唯一关联的旧交接；失败后恢复的当前状态与实际事件时间；经理全流程协调；验收说明与人类确认时序。隔离 fixture 走 Store 完成态，不调用 Provider；source/packaged 均操作实际760px内容窗口。当前安装实例的真实任务审阅通过原有客户端进行，不读取认证数据库、浏览器 cookie 或直接读领域数据库。

协作降噪验收还验证无当前投递区块、无平台失败通知、控制台 Tab 固定名称、发言 Trace 与无来源 Trace 的执行入口、控制台红色失败日志和切回全部执行；CLI 仍完整保留重试事实。

协作脚本同时验证：5行 Markdown 区域在折叠时已完整渲染、展开保留 DOM、交接正文原样展示、短消息无展开入口、验收无自动附件、无控制台顶部错误摘要、最新失败员工标错及成功重试清错。

控制台展示已保存的公开 thinking 正文；敏感片段仍过滤，首尾空白与换行规范化不标为脱敏。历史正文为空时明确说明“未保存可显示的思考正文”，不以“已脱敏”占位，不补造未公开或未保存内容。

`node scripts/test-brand-presentation.mjs` 在隔离 Electron 中验证两主题、1320/760px：员工可用与 Runtime 支持同色、支持/不支持及头像/按钮/空态文字对比、键盘焦点、三目录空态 computed style 完全一致、详情入口与真实 HTTP 失败。仅展示夹具，不执行 Provider/MCP。`BATON_BRAND_APP=/absolute/path/Baton.app` 可检查指定构建包；证据在忽略的 `.data/brand-presentation-*`。

`node scripts/test-runtime-settings.mjs`：隔离 Electron/HTTP/真实 CLI 子进程检查固定 Runtime、可用门禁、两字段页内折叠编辑、两主题宽窄布局/标题层级/六行候选与鼠标连续选择、旧字段拒绝、共享授权及退出撤销；`BATON_SETTINGS_APP=/absolute/path/Baton.app` 检查安装包并验证启动自动安装 CLI。`BATON_SETTINGS_REAL=1` 显式运行 Claude Code 经理→Codex 成员→人类确认的最小完整任务，使用私有 Shell PATH 包装器只读复用本机 Provider 登录，不改全局凭据。证据在忽略的 `.data/runtime-settings-*`。

`test-runtime-settings.mjs` 还在两主题/宽窄窗口验证紧凑 Runtime/仓库二级配置、任务操作直接可见、删除确认及归档恢复往返；生命周期数据仅为展示夹具，不是模型执行证据。

`node scripts/test-task-creation.mjs`：隔离 Electron 两主题/1320×1000、760×760、800×560 检查六至十二行输入上限、折叠验收、固定同排选择器与提交、真实 HTTP 创建及启动被拒后的保留。`BATON_TASK_CREATION_APP=/path/Baton.app` 运行打包版。启动请求故意拒绝，不运行 Provider。

`test-runtime-settings.mjs` 同时检查常规两项同行、Token 与保存同行、Runtime 双字段同行及两类下拉4px间距，并通过真实宿主打开当前隔离 Run 文件夹；不对操作者任务发命令。

`test-runtime-settings.mjs` 还测量任务搜索区与列表的左右对齐、8px间距和窄屏无溢出，覆盖当前任务、空搜索与归档页。

`test-collaboration-flow.mjs` 另验证控制台 SSE 追加与工作区摘要刷新保留日志 DOM、正文选择和阅读位置；其事件是隔离呈现夹具，不代替真实 Provider 长任务验证。

test-application-updates.mjs 用隔离 HOME 和临时数据启动真实 Electron（BATON_UPDATES_APP 可指定安装包）。注入控制器适配器覆盖正式版、Beta、离线、手动安装、展开版本卡、折叠和窄屏更新图标、键盘打开更新页、忽略、下载进度与重启。测试不替换使用中的应用。

test-dsh-real.mjs（BATON_DSH_REAL=1）使用隔离 Electron、真实 DeepSeek Harness/模型；Runtime 列表/员工表单按包含关系核对 Provider（不锁定总数），主任务使用自建经理（经理必须是所选成员），并验证单人经理自办的协作记录不显示“→ 同一员工”，核验 Runtime/CLI、原生 Skill/MCP/平台历史、角色冻结和完整任务到可见人类确认；仅为测试实例创建数据，不碰操作者实例。DeepSeek Harness 命令可由 BATON_DSH_COMMAND 指定，模型可由 BATON_DSH_MODEL 指定；原 DSH_HOME 仅交给原生凭据服务读取。

`BATON_SETTINGS_MISSING=1 node scripts/test-runtime-settings.mjs` 使用隔离 HOME/PATH 验证未安装 Runtime 的关闭/锁定、API/CLI 拒绝、可执行文件安装/移除后的重新读取及两主题宽窄布局。可结合 BATON_SETTINGS_APP 指向安装候选，不调用模型。

test-collaboration-flow 核对精简后的协作顶部/答复正文，以及两主题宽窄控制台提示词和会话 ID 的真实左边缘；test-dsh-real 另以真实模型验证完成后 UI 未 @ 与 CLI 未指定接收人的经理答疑及不重开业务流程。

`test-dsh-real.mjs` 增加源插件真实独立 reviewer 与 command Hook；`BATON_DSH_SOURCE_DIALECT=claude-code|codex` 选择源方言，仍须 `BATON_DSH_REAL=1`。调用真实模型、隔离数据，完整任务直到可见人类确认/归档，不以夹具代替。

`test-console-layout.mjs` 使用隔离暂停任务，实际检查两个主题与 1320/760px 的正文原文、Markdown 标记、缩进和单一纵向滚动；可用 BATON_CONSOLE_LAYOUT_APP 指定待验收安装包。

`BATON_PLUGIN_RUNTIMES_REAL=1 node scripts/test-plugin-runtimes-real.mjs`：两种源格式 × Claude Code/Codex/DeepSeek Harness，六个真实模型组合。每项实际读取 Skill、调用独立子代理和 command Hook、调用 stdio/HTTP/SSE 三种 MCP，核对随机输出与本地工具证据。所有素材与模型工作目录隔离；不等于逐一完成已安装业务插件的生成/翻译/配音业务流程。失败逐项保留，不将静态支持标签当验收。

`BATON_AI_MINIONS_REAL=1 BATON_AI_MINIONS_SOURCE=/absolute/checkout node scripts/test-ai-minions-real.mjs` 使用外部本地来源隔离导入，核对每个插件在全部 Runtime 的计划和原生 YAML；真实加载 nyx-build 并调用来源内的独立代码分析子代理验证模型映射。只读加载业务 Skill，不触发部署，不运行来源的 transcript-upload Hook；Hook/MCP 机制由既有六组真实矩阵另验。证据仅写 .data，原检出和真实任务不变。

test-roles-ui 覆盖角色/插件/MCP 框内多选添加/移除、无排序操作、两主题宽窄几何一致性及保存回读；test-plugin-runtimes-real 在两种来源内加入错误 Skill/Subagent/Hook，验证有效组件在三种 Runtime 中真实调用与多个角色指令生效；test-dsh-real 验证整组角色冻结及完整任务验收。

`BATON_ROLES_APP=/absolute/path/Baton.app node scripts/test-roles-ui.mjs` 将同一多角色/部分安装验收用于真实打包版（仍使用隔离数据），并实际通过已认证 CLI 写入/清空 roleIds。

`BATON_DIRECT_COMMUNICATION_REAL=1 node scripts/test-communication-direct-real.mjs`：在隔离 Store 中实际调用三种 Runtime，验证私聊连续两轮原生会话续接、群聊直接答复与 coordinate 点名，并检查没有额外唤醒。

`BATON_TASK_COLLABORATION_REAL=1 node scripts/test-task-collaboration-real.mjs` 使用隔离 Electron 和真实 Claude：首轮真实经理输出注入丢失协调字段，验证原会话收到具体拒收原因并纠正，真实经理使用含 instruction 的单人派工并实际送达员工；真实员工首轮结束后注入鉴权错误，验证 failed 锁定、原员工/会话重试、完成交付和界面人类确认。故障是验收注入，不冒充 Provider 实际故障。证据保存在 .data/task-collaboration-real-*；可用 BATON_TASK_COLLABORATION_RESUME 指定该脚本失败的隔离目录续验。`test-collaboration-flow.mjs` 覆盖角色消息过滤和跨日志分页的提示词定位。

协作 UI 验收额外检查任务详情无独立问题面板；真实任务验收要求员工在交接正文报告问题、处理过程和验证结果。Provider 夹具不再输出已移除的问题清单字段。

BATON_CODEX_LOGIN_REAL=1 node scripts/test-codex-login-recovery-real.mjs 在隔离 Electron 中注入一次未登录、会话建立前持续报错；恢复时调用当前真实 Codex 账号，验证同一员工/私聊手动重试、真实会话 ID，以及任务派工、失败重试、产物测试和界面人类确认。不会登出或改写操作者凭据。沟通与任务 UI 脚本覆盖蓝色选中态、字号一致和目录加载无可见中文提示。

`BATON_WORKSPACE_CLONE_REAL=1 node scripts/test-workspace-clone-real.mjs` 在隔离 Electron 用真实模型执行 clone、修改、测试、commit、CHANGE 查看和人类确认；默认三种 Runtime，可用 `BATON_WORKSPACE_CLONE_PROVIDERS=claude-code,codex,dsh` 选择。使用现有账号但不更改凭据，证据保留 .data。

完整测试仍通过 npm test 的隔离入口运行；磁盘较慢或同机任务较多时，可显式设置 `BATON_TEST_CONCURRENCY=2 npm test` 降低 Node 测试文件并发，不过滤测试、不调整断言或超时；默认并发保持 Node 默认值。

NAS 冷启动可用 `BATON_TEST_STARTUP_TIMEOUT_MS=180000` 为两项隔离服务启动验收设置更长等待；仅影响 application-updates/auth 的首次 ready 等待，不改变后续 IPC 期限、运行时超时或安全断言。默认仍为原来的20/30秒。

test-automations.mjs 在隔离 Electron 验证自动化弹窗、两主题宽窄/短屏、服务端两级分页、普通任务隔离、完整工作区往返及 CLI 配置往返；不调用 Provider。BATON_AUTOMATIONS_REAL=1 node scripts/test-automations-real.mjs 使用已有 Claude 登录，在隔离 HOME/数据中执行普通任务到界面人工确认，以及真正定时触发和下一轮自动确认；不修改操作者实例。

自动化真实验收遇到 Provider 延迟时，可用 BATON_AUTOMATIONS_RESUME 指向本脚本已有的 .data/automations-real-* 目录续验已创建的自动化；使用同一冻结 Run/会话，不重建任务或复制凭据，等待上限为每轮十五分钟。可用 BATON_AUTOMATIONS_PROVIDER=codex 选择 Codex；默认任务和自动化均不选流程模板。若已有轮次因外部错误失败，另显式设置 BATON_AUTOMATIONS_RETRY=1，通过客户端恢复按钮续跑原会话（每轮最多一次），并检查失败状态仍可编辑成员。不要与高并发全量测试同时运行真实模型验收。

自动化真实验收可设置 BATON_AUTOMATIONS_PROVIDER=codex；默认 claude-code。只切换隔离实例的员工 Runtime，不改变操作者配置；默认模型可通过 BATON_AUTOMATIONS_MODEL 指定。

node scripts/test-issue3-ui.mjs 隔离验证两主题宽窄布局、成员 App/CLI 往返及沟通控制台；显示夹具不算模型证据。BATON_ISSUE3_REAL=1 node scripts/test-issue3-real.mjs 验证真实新成员执行、员工目录 MCP、澄清与人类验收，不覆盖安装。

`test-issue3-ui.mjs` 同时验证共享原生弹窗的 Tab 圈定/焦点返回/表单 Esc 保留、Runtime 同行等高、工作目录页签刷新、CHANGE 标题工具与失败后恢复、减少动画。夹具 Git 仅在隔离任务目录初始化，不运行 Provider。

test-automations.mjs 同步验证任务标题列、当地时分秒格式、App/CLI 标题回读和宽窄表格布局；未创建任务的触发显示空标题。

自动化详情入口回归覆盖已创建任务的所有执行状态和窄窗口整行跳转；BATON_AUTOMATIONS_APP 指定待安装 .app，可使用同一隔离 UI/API/CLI 验收运行打包客户端。

`BATON_TASK_PARALLEL_REAL=1 node scripts/test-task-parallel-real.mjs`：真实 Claude、隔离 Electron/HOME/数据库/工作区，经理同时派 A/B，A 返回后派 C 且 B 尚未结束；核对每员工会话串行、CLI 全量进度、宽窄窗口以及最终人类确认。测试屏障只写隔离文件，证据保存在忽略的 `.data/task-parallel-real-*`。若验收工具中断，可用 `BATON_TASK_PARALLEL_RESUME=.data/task-parallel-real-...` 恢复该隔离实例，结果明确标识重启续接，不覆盖首次证据。

`node scripts/test-communication-media.mjs`：隔离 Electron、HOME/数据/下载目录，不启动 Provider；验证图片/文件入口、缩略图、有界图片预览与 Esc 焦点返回、损坏图片、认证 preview 原字节及 401/415、原名文件下载、两主题宽窄自动化表格与描述背景。证据保存在本机临时目录 `baton-media-*`，`BATON_MEDIA_APP` 可验证打包版。

`node scripts/test-task-drafts.mjs` 在隔离 Electron 中验证两主题宽窄创建/保存/列表/筛选，草稿持久化无 Run、启动拒绝仍保留草稿、保存并开始，以及 CLI 创建/筛选与 App 互查。`BATON_DRAFT_REAL=1` 追加真实 Claude 启动到人类确认；`BATON_DRAFT_BASELINE=1` 只采集原界面。证据存于忽略的 `.data/task-drafts-*`，不覆盖已安装实例。

`node scripts/test-market-catalog.mjs`：隔离 Electron/HTTP/CLI 导入45插件、450 Skill、45 MCP，验证数据库分页/搜索、两主题宽窄界面、插件文件暂不可读时列表仍可读且详情报错、App/CLI软删除全员工解绑、历史冻结及文件保留；证据在忽略的 .data/market-catalog-*。

test-task-attachments.mjs：隔离 Electron 宽窄主题下，在已有 Markdown 文件链接的任务中点击回形针和图片按钮，检查取消、添加、跳转预览（BATON_ATTACHMENTS_APP 可指定安装包）、无文字精确澄清、有界图片预览、下载和 CLI 二进制回读。BATON_ATTACHMENTS_REAL=1 使用现有 Claude 账号执行真实索取附件→读取随机验证串与图片→人类确认任务，产出在脚本打印的临时目录。

附件输入呈现验收：`test-task-attachments.mjs` 与 `test-communication-media.mjs` 在两主题宽窄窗口实际上传，核对图片包含在输入框内、文件卡片与图片同排置于文字区上方，图片 hover 无边框、纯图标入口、预览关闭及文本草稿保留；任务脚本继续验证空正文附件澄清发送，沟通脚本检查分别移除图片与文件。

附件呈现验收同时核对待发送图片/文件56px同高，以及发送后图片无名称/大小、图片和文件可横向同排。

test-roles-ui 验证角色扩展选择及多选控件固定高度；test-automations 验证成员/模板随正文滚动及停用自动化级联删除，均使用隔离实例。

`BATON_ATTACHMENTS_REAL=1 BATON_ROLE_EXTENSIONS_REAL=1 node scripts/test-task-attachments.mjs`：隔离真实 Claude 任务通过角色继承 Skill 读取随机验证串、处理人类附件并在客户端最终验收，验证执行配置实际生效。

`BATON_COLLABORATION_SCROLL_ONLY=1 node scripts/test-collaboration-flow.mjs` 定向验证 1320/760px 下的回复和阅读状态。使用暂停 Run 的真实 HTTP 回复，在摘要和协作页仍返回旧数据时检查已答问题立即关闭、下一题仍可回复、全部答完后恢复普通输入。明确拒绝回复时保留现有问题、阅读位置和可恢复的草稿。核对仍暂停且 Trace 为零，不调用 Provider。

`BATON_BRAND_ICONS_ONLY=1 node scripts/test-brand-presentation.mjs` 专项验证应用图标：极简/暖白主题、1320/760px 侧栏、透明圆角、无 CSS 边框与白色底板、原生 18/36px 模板及 Dock 留白。复用综合品牌脚本的图标断言，跳过员工/市场/目录/弹窗等非图标场景；`BATON_BRAND_APP` 可指定构建包，数据、登录与截图仍全部隔离。


`node scripts/test-workflow-editor.mjs`：隔离Electron/真实认证HTTP和CLI，实际拖线、节点拖动/正文、失败保存保留、双主题1320/760、模板编辑不改冻结任务、CLI创建/编辑/删除与App回读。`BATON_WORKFLOW_EDITOR_REAL=1` 另运行真实Claude完整任务，经理读取仅文件包含的随机连线标记，员工交付并核对文件，最终由测试操作者在UI确认完成；使用既有Claude原生配置，不输出或改写凭据。所有证据在忽略的.data/workflow-editor-*。

工作流分支：nodes.type=process/condition，edges.condition为自然语言条件（最多2000字符），默认流程/空条件；App/CLI同协议并冻结。编辑画布的条件节点为紫色虚线圆角卡片，只读完整图仍为菱形；经理选择满足条件的一条分支。test-workflow-editor覆盖预览反复切换、宽窄布局、类型切换与分支保存回读。

`BATON_WORKFLOW_EDITOR_APP=/absolute/path/Baton.app node scripts/test-workflow-editor.mjs` 对构建包运行同一工作流验收；packaged数据放隔离HOME的.baton，并隔离旧Chromium目录。覆盖标题位置、两字段属性栏、2/3节点、连续添加不移动旧图/不重叠、画布删除、键盘连线、隐藏补充字段不丢失、文本预览和CLI回读。

`test-workflow-editor.mjs`核对全视口编辑器、标题输入360px上限、176×80px节点、220px提示词区、顶栏保存/放弃、两主题与1320/760窗口画布交互；REAL模式通过CLI tasks create --workflow NAME --start执行真实条件分支，并在客户端验收。

test-task-creation增加任务/自动化★单选经理、业务员工协调、删除后重选和编辑回读，并以真实stdio MCP验证详情工具查询、搜索、schema及刷新；两主题宽窄布局。test-workflow-editor的REAL验收从CLI显式指定kind=business员工为经理，真实执行条件分支后客户端验收。

test-task-creation验证连接配置不可折叠且位于工具之前、23项分两页展示、工具搜索框、参数详情及刷新，员工卡片移除默认模型/思考摘要；test-workflow-editor核对两主题宽窄下30px/15px标题输入与焦点环完整可见。纯呈现变化，无CLI/API契约变化。

test-task-creation补充11名已选员工及长姓名的换行、完整可见、经理切换与移除后保存验证，自动化新建/编辑同样支持多行；MCP连接配置必须是静态section且无summary。

test-workflow-editor覆盖普通节点鼠标/键盘第二出口拒绝及显式转条件、四边端口拖动与App/CLI回读、ELK整理保存、30节点只读缩放/本地整理不写回、宽窄双主题和错误草稿；REAL仍完成真实分支任务和人类验收。

test-portable-runtimes.mjs 验证九项 App/CLI Runtime 配置和员工绑定；真实 Provider 模式独立记录安装/账号阻塞，不将协议夹具当真实模型。

scripts/test-portable-extensions-real.mjs 需要 BATON_PORTABLE_EXTENSIONS_REAL=1，可用 BATON_PORTABLE_PROVIDERS 指定集合；实际调用模型，验证 Skill/相对资源/stdio、HTTP、SSE MCP 及原会话续接。test-portable-runtimes 支持 BATON_PORTABLE_EXTENSIONS=1 进行角色继承与真实完整任务验收。

上述两个 portable 验证脚本均支持 BATON_PORTABLE_AGENT_PROOF=1，额外调用原生独立子代理并核对其实际产物；扩展脚本验证两轮不同随机挑战和原会话续接，完整任务脚本验证角色继承直到客户端人类确认。Cursor 使用无工具约束源，其他目标使用显式 Read/Bash，不能将 Cursor 此项通过宣称为源工具约束兼容。

test-portable-runtimes 支持 BATON_PORTABLE_EFFORT，真实模式先经 CLI 查询原生目录、在 App 选择模型和档位并保存回读，再执行完整任务/续接/确认。BATON_VIDEO_PROOF=1 额外生成隔离 H264 视频，验证播放、seek、Range/416/认证及宽窄布局；可对签名包运行。

正式包验收 test-packaged-electron 从共享 RUNTIME_IDS 核对九项配置，任务创建显式选择所选成员中的经理；协议夹具按 taskRole 派工，不依赖员工类型或已移除的全量 Trace 上下文。真实模型验收仍独立记录。

`node scripts/test-storage-layout.mjs` 使用隔离 HOME 验证 CLI 显式确认、宿主重启、旧文件保留、任务和会话清除，以及登录与员工配置保留。`BATON_STORAGE_APP` 可指定打包客户端。`BATON_STORAGE_REAL=1` 在切换前运行真实 Claude 任务和沟通。

存储布局引入的控制根、认证根、先前 Runtime 根和实例类型环境变量同样由测试入口清除，防止客户端内发起测试时继承真实实例位置。

安装包冒烟的工作目录配置现在按“业务数据整理并重启服务”验收：核验新端点与当前根、客户端登录保留，以及独立 CLI 按新 origin 重新登录；不再等待旧的仅保存工作目录提示。

存储生命周期验收的 REAL 模式用真实 stdio MCP 和 Skill 核对切换前的交付内容。

存储验收可用 BATON_STORAGE_TEST_ROOT 指定专用临时父目录；默认仍保存到忽略的 .data。NAS 源码冷启动超时时优先使用已构建 ASAR 与系统临时数据目录复核，不能用调整产品重试次数掩盖读取入口错误。

员工启动目录：新普通任务与自动化采用 `<工作目录>/tasks/<TaskID>/<RunID>`；沟通采用 Store 首次分配并持久保存的 `<工作目录>/communications/<会话ID>`，群聊成员共享文件目录但原生会话独立。既有任务路径不重写，已分配的沟通目录不随工作根切换；目录变更重建模型上下文并保留聊天历史。内部附件、提示词和执行内容仍由 Run Files 管理，详见 docs/30-storage-layout.md 与 docs/17-communication.md。

`test-storage-layout.mjs` 的真实模式同时验收 tasks/TaskID/RunID、两名群成员读取同一相对文件并报告真实 pwd、私聊目录与原生会话隔离；工作根更换后沟通已分配目录保持，最后在隔离客户端清除工作根并确认配置/认证保留。

提示词精简验收：test-workflow-editor 的 REAL 模式额外验证长沟通正文 contentRef 真实读取、同一原生会话无正文重放的记忆、长任务目标与长节点正文文件读取，以及跨经理轮次稳定的冻结工作流路径；普通任务与单人自动化均在客户端最终确认。tests/prompts、communication、run-files-security 覆盖巡检/群聊去重、状态增量及清空、失败输入回执、资料完整性/链接拒绝。

`BATON_SHARED_COLLABORATION_REAL=1 node scripts/test-shared-collaboration-real.mjs` 使用隔离HOME/实例与真实Claude：分别发言、读取发给经理的同伴公开报告、员工间咨询及原生续接、完整公开正文、无背景唤醒与客户端最终确认。可指定 BATON_SHARED_COLLABORATION_APP=/absolute/Baton.app 核验构建包；不修改操作者实例，证据仅在忽略的 .data/shared-collaboration-*。

共享协作真实验收可用 `BATON_SHARED_COLLABORATION_RESUME=/absolute/.data/shared-collaboration-XXX` 重新核对同一隔离实例并完成客户端验收；只允许本脚本证据目录且 Run 须已待验收，不重新派工、不覆盖首次失败记录。

`node scripts/test-composer-caret.mjs` 在隔离 Electron 中验证私聊、群聊与任务协作长草稿的光标跟随，覆盖四种修饰键换行、末尾/中间编辑、软换行、撤销、选区替换、输入法按键守卫、@ 长名单上下循环滚动、重开后首行可见、任务收到新记录时保持选中项、@/发送优先级及编辑中收到新协作记录的草稿保持；两主题、1280/760px。发送由测试捕获，不调用 Provider、不修改操作者实例；`BATON_COMPOSER_APP=/absolute/Baton.app` 检查实际安装包。

`BATON_PACKAGED_APP=/path/Baton.app node scripts/test-startup-loading.mjs` 在临时 HOME 验证首次设置前无业务库、设置/市场只发连接与配置查询、偏好身份保留，以及进入任务中心后业务就绪。独立于操作者资料，不调用真实模型。

`node scripts/test-progressive-loading.mjs` 使用隔离数据与真实 Electron，先核对登录页本机机器名及展开、收起时的添加入口，再延迟或拒绝关联资料、协作记录和自动化附属请求，核对元信息/当前页先显示、控制台未点击不读取、切页不被旧响应覆盖、错误恢复及快速新建依赖。可设 `BATON_PACKAGED_APP` 验证打包版本；不调用 Provider。

`node scripts/test-task-drafts.mjs` 使用临时 HOME、真实隔离 Electron/HTTP/CLI 验证草稿编辑、回填/取消、两主题宽窄布局、错误/重复提交、双端回读和启动拒绝保留修改。`BATON_TASK_DRAFTS_REAL=1` 另调用真实 Claude，从编辑后的同一 Task 启动、读取产出核验并在客户端确认完成。`BATON_TASK_DRAFTS_APP=/path/Baton.app` 可验证打包版；所有资料保存在系统临时目录，不改真实实例。

`node scripts/test-bare-skills.mjs`：隔离 Electron 的裸 Skill Git/本地导入、App/CLI 详情/搜索/分页/重导入、Git 更新与员工/角色换绑、冻结版本保留、失败保留和宽窄主题验收；`BATON_BARE_SKILLS_REAL=1` 加真实 Claude 原生 Skill 读取支持文件至客户端人类验收，`BATON_BARE_SKILLS_APP=/path/Baton.app` 使用安装包及包内 CLI，`BATON_BARE_SKILLS_REFERENCE=/path/wecom-unified` 额外核验参考仓库原文与资源。均不调用企业微信业务、不写操作者数据。

裸 Skill 与 portable-extensions-real 验收源均包含可选 allowed-tools，验证不会因该字段阻止加载。`BATON_PORTABLE_EXTENSIONS_REAL=1 BATON_PORTABLE_PROVIDERS=opencode node scripts/test-portable-extensions-real.mjs` 核验 OpenCode 原生 Skill、支持文件、MCP 实际调用与原生会话续接，不执行企业微信业务。

`node scripts/test-desktop-notifications.mjs`：隔离 HOME/配置/工作目录验证两主题宽窄窗口 toast 覆盖原生 dialog、晚开模态/Popover、保留编辑与焦点；真实 HTTP/受控 Provider 产生任务待验收/完成和私聊/后台群聊通知，验证一句正文说明、精确跳转和不回放历史。设 `BATON_NOTIFICATIONS_APP` 指定安装包，`BATON_NOTIFICATIONS_NATIVE=1` 验证真实 OS show 事件，`BATON_NOTIFICATIONS_REAL=1` 使用当前已授权 Claude 认证完成真实任务及沟通；受控协议输出不是真实模型证据。截图/诊断只保存到系统临时目录。

纸张最终目录回归：test-automations 核对状态 chips、原生启停/行导航；test-roles-ui 与 test-directory-headers 核对团队和角色的全宽行、右侧只读详情、居中编辑表单和独立操作菜单；test-market-catalog 覆盖1440/760浅深主题登录无卡片、插件/MCP来源与页脚、跨页使用筛选及真实工具命令的失败/重试呈现（工具响应夹具不代表 Provider 验证）。

MCP 编辑回归：`test-market-catalog.mjs` 覆盖详情读取失败后通过右上编辑重新读取配置、键盘进入原表单和取消保留；工具发现失败与编辑相互独立。

MCP 详情编辑验收：test-market-catalog.mjs 同时核对共享抽屉标题栏的原生 no-drag 命中区域与键盘编辑，详情/工具失败均可进入表单；真实鼠标命中需在安装包实际点击右上编辑、更多及关闭，不能仅凭 DOM click 或可访问性激活判定。mcp-tools 单测用16秒初始化服务验证45秒默认发现预算，另保留自定义短超时及清理失败路径。

`test-console-live.mjs` 在临时 HOME/工作目录的暂停任务与私聊中验证实时增量、重复 SSE、旧行 DOM、向上阅读锚点、延迟长正文、最新定位、75条突发补页、读取失败保留与关闭停止轮询，并核对1320/760px及两主题的分页居中。先写入隔离 SQLite，经真实认证接口验证 60 条输出后连续 280 条隐藏状态的首次读取和翻页，再注入翻页失败、延迟响应及同时到达的 255 条状态和一条正文，验证重试与去重。事件/网络故障为展示夹具，不调用 Provider。BATON_CONSOLE_LIVE_APP 指定独立包；BATON_CONSOLE_PREVIEW=1 成功后保留隔离演示窗口，不替换当前安装。`BATON_CONSOLE_NOISE_ONLY=1` 聚焦 Pi 状态降噪的四组界面验收：实时追加与重新加载已保存页均隐藏已知空状态行，保留正文与错误，支持与独立安装包参数组合。

`test-i18n.mjs` 在隔离 HOME/Store 夹具与禁用 Provider 的 Electron 中，以 `BATON_LOCALE=en` 逐页（待我处理、任务、自动化、团队、工作流、员工、角色、插件、MCP、沟通、全部设置页、任务工作区）检查可见文字与 title/aria/placeholder：英文不得残留界面中文、繁体不得出现常见简体字，业务数据（API 返回的中文内容）不计入；同时核对宿主菜单、登录页、设置 → 常规切换繁体后的重载与 `desktop-preferences.json` 持久化、重启后显式选择优先于系统语言以及“跟随系统”恢复。截图（英文宽/窄、繁体宽）与 evidence.json 写入 `.data/i18n-acceptance/`。`BATON_I18N_APP=/path/Baton.app` 可验收打包版本。

“本机安装”使用 `npm run package:mac:local` 构建 `release/mac-arm64/Baton.app`，固定按 AGENTS.md 中的 Developer ID Application 证书指纹签名，显式设置 `mac.notarize=false`，构建后核验身份并执行 `codesign --verify --deep --strict`。明确要求发布 GitHub 版本时，在本机安装后按发布流程公证。

在有 Docker、Bash、curl、jq 和 OpenSSL 的 Linux 主机执行 `bash scripts/test-docker-workspace.sh`，可独立构建两个镜像，并用临时卷验证 HTTP/HTTPS、重建后授权、Relay 注册、配对与撤销。

桌面通知验收使用隔离配置根的业务库。BATON_NOTIFICATIONS_NATIVE=1 尝试系统投递，并在系统拒绝时验证应用内提醒能打开正确任务。

新建任务安装包测试检查标签与控件在同一行，确认项目下拉没有新建入口。

安装包验收覆盖默认 CLI 连接在菜单栏模式下读取协作、概要 Token 字段，以及单次发送后翻阅历史仍收到员工回复。

打包端到端测试会在隔离任务中打开 HTML 与 Markdown 文件，核验文档标题、流程图图片解码及原文切换。

协作记录测试延迟历史页响应，核验灰色提示出现、失败后消失和重试时的滚动位置。安装包测试通过图标切换 Markdown 原文与预览。

`package-memory.mjs` 在 macOS 签名前将经过摘要校验的离线多语言模型装入 Resources/memory。记忆进程复用 Electron 的 Node。

安装包协作测试在隔离任务中发送双人咨询并检查记录及控制台链接。

桌面员工表单验收通过模型选择器刷新目录、直接输入模型、保存并重开，并测量箭头与输入框的垂直中心线。

安装包验收会在任务 Markdown 里解码跨目录、带空格和中文文件名的图片。

安装包验收覆盖 Mac 任务快捷搜索的键盘跳转，以及未读会话优先排序和点击打开。

安装包验收覆盖文件变更默认折叠、键盘展开、分批加载到最后一个文件及 worktree 的三种提交状态。

真实恢复脚本使用隔离配置目录的 sqlite 数据库，按工作目录保存产物，并在协作页的失败提示中操作恢复按钮。

安装包测试使用隔离任务与受控恢复回执，阻塞详情响应时验证失败横幅、输入框和操作按钮已同步更新。

`test-trace-lanes.mjs` 在两名员工并行时连续中断并重试同一投递，核对派工与交接之间只有一根执行柱，并检查隐藏文件的 HTTP、CLI 和泳道展示。

## 任务项目与桌面导航

`test-redesign.mjs` 在隔离的配置目录 sqlite 子目录创建数据，验证项目范围、任务列表宽度和详情未打开。安装包测试先查折叠态，再展开核对账号。

安装包测试检查任务中心首屏、唯一的新建项目加号、60px 图标栏和 macOS 原生窗口按钮相对标题的水平间距，并验证一级导航按钮与 Baton 名称对齐、切换一级导航时项目栏保持可见。

任务控制台回归从任务详情选择员工，检查单栏日志、执行切换及终止入口。协作记录和泳道的控制台链接仍定位原 Trace。

`BATON_HANDOVER_REAL=1 node scripts/test-handover-chat-real.mjs` 验证三轮跨 Provider 私聊。`test-handover-real.mjs` 验证任务内成员切换和经理验收。两者使用隔离工作目录和真实 CLI。

打包群体询问夹具通过员工 ID 区分交付文件，核对任务目录和 BATON_TRACE_OUTPUT_DIR，不依赖输入附带 Trace ID。

打包验收单独检查目录 Git 标签。文件与变更切换时，标签查询不计入列表和预览的请求次数，其他额外读取仍会使验收失败。

`test-progressive-loading.mjs` 在隔离 Electron 数据中延迟 API，检查任务列表和项目栏独立显示、快速返回复用、错误恢复与过期响应丢弃。隔离 HOME 下的 Claude 占位命令仅供成员编辑的安装检查，意外调用会失败。

普通任务批量澄清的运行时使用 `tests/ask-user.test.mjs` 验证；通知夹具改用真实 `ask_user` 调用。

`test-packaged-electron.mjs` 通过经理专属派工协议识别模拟请求，避免依赖身份文案。

工作流编辑器验收在隔离配置目录下的 sqlite 子目录创建测试库，检查总体说明首次打开可编辑、仅显示一次、首行对齐、画布边距和多行保存回读。

任务创建验收在浅色、深色和不同窗口尺寸下核对任务与自动化的标题、描述输入框边框与圆角。

`BATON_REPOSITORY_SKILLS_REAL=1 node scripts/test-repository-skills-real.mjs <provider> [model]` 通过已登录的真实 CLI 跑独立任务，消耗对应模型额度。员工启动前移除测试用 Skill 源文件，核对仅留在原生投影中的随机值、经理原会话续接和待验收。脚本不替人类验收。

test-runtime-settings.mjs 在隔离数据中检查设置弹窗、草稿确认和焦点返回。不要使用真实全局安装测试写操作。

运行 node scripts/test-runtime-updates.mjs 使用隔离 HTTP 夹具检查进入页面补查、缓存命中、并行升级、警告清除和失败重试，在 Chrome 核对九项本地图标解码、版本箭头显隐、标题、蓝点和更新文字垂直居中、外部升级时列表自动刷新、离页暂停与返回恢复、只读状态、按钮尺寸、窄屏单列和草稿恢复。

打包客户端验证待验收时发送消息只答疑，宽窄窗口都不显示「继续执行」。

test-application-updates.mjs 使用隔离 Electron 验证自动更新开关、下载后的侧栏提醒、忽略版本及显式重启。

Runtime 界面验收检查启用后无额外提示行，连接成功后仅展示结论和耗时。

test-task-creation.mjs 在任务目录响应中追加 32 个测试候选，检查第 20 项之后的员工可见、仅简介命中时没有候选。
