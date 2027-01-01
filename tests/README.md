# 测试

communication.test.mjs 验证排队点名能看到稍后的人类叫停且不吞消息。run-timeline.test.mjs 覆盖逐级点名与反向回报、无投递的标签和不匹配的来源。

coordinate.test.mjs 验证 baton_task 合并工具、恢复前拒绝提问和恢复后同轮提问，并验证真实 stdio MCP 桥的作用范围、事务、重试、取消、群聊点名、有无待处理工作时的正文回复、连续人类消息和工具参数错误和废弃动作拒绝。

侧栏偏好测试验证已移除的入口会被忽略，工作流冒烟测试独立检查进度与拓扑渲染。

历史 MCP 测试覆盖目录与详情、群聊序号翻页、本人身份限制和原生会话恢复提示。

任务回归覆盖普通答复结束等待、显式交回续接、消息序号与最近 20 条未读背景。应用更新测试检查下载期间隐藏侧栏提醒。

沟通回归覆盖新成员读取入群前消息、20 条边界、跨页序号与无点名答复停止接力。

`provider-retry.test.mjs` 用模拟时钟验证 3600 秒空闲边界、连续重试期限、恢复进展、长任务和取消。`runtime-configuration.test.mjs` 与 `native-skills.test.mjs` 另用隔离子进程检查 Claude JSONL 和 Codex app-server 的 3600 秒边界。

`usage.test.mjs` 核对任务统计的精确值、落库重开、历史回填、重复回执和概要缩写。`communication.test.mjs` 覆盖加载历史后接收实时回复、历史滚动位置和已读边界。私聊和群聊还验证失败后继续发送、原消息单独重试及同成员串行回复。`provider-retry.test.mjs` 验证等待自动重试期间新消息可执行，重启后仍按原期限重试。打包测试通过隐藏窗口后的 CLI 查询与单次发送后的界面刷新验证这两条桌面路径。

`ai-contract.test.mjs` 验证真实注册表、责任文档、源码匹配和缺失同步项。
`markdown-links.test.mjs` 用内存夹具核对 Markdown、HTML 图片、引用式链接、重名标题及失效目标的诊断。

`http-routes.test.mjs` 逐路由比较桌面、直连设备与 CLI 的字段诊断。`http-contract-writes.test.mjs` 用临时实例执行每条写路由的成功示例，隔离运行配置、历史、私有凭据与 Provider 可执行夹具。

`client-projections.test.mjs` 覆盖员工改名后的经理决策、咨询双向和任务创建名称，同名不同 ID、缺失员工回退及原始消息不变；`smoke.test.mjs` 另覆盖回复身份的 Run/source ID 查找。真实 Electron 复测分页协作、待答复输入区与工作区概要在改名和重开后的身份一致性。

员工团队筛选由 `state-journal.test.mjs` 验证 SQL 去重、跨页、停用团队、无团队及 role/search/status 组合；`configuration-cli.test.mjs` 验证团队 ID/唯一名称/none、引用解析、错误和 --all。`cli-help.test.mjs` 逐字节核对团队参数帮助与 schema，真实 HTTP/CLI/Electron 联调使用同一隔离夹具验证 20+3 分页和桌面组合筛选。

市场回归覆盖 Baton 根清单的优先级、旧清单回退、固定提交单项安装和整批回滚。CLI 帮助基线包含根清单格式。

市场回归也覆盖空插件包、纯 MCP 包和无效独立 Skill。真实 HTTP 服务检查 App API 与 CLI 是否返回相同安装错误并保留原插件绑定。

插件更新按钮的测试同时验证忙碌和重试状态更新无障碍名称，以及图标内容保持可见。

`helpers/renderer-source.mjs` 供跨页源码检查和单个模块的控制器夹具读取源码。
`renderer-startup.test.mjs` 通过 Node 的 ES 模块链接器加载实际 HTML 入口，用隔离 DOM 和请求夹具覆盖待办首屏与会话失效，并通过回环 HTTP 验证入口和页面模块的认证、MIME 与文件内容。
`helpers/renderer-styles.mjs` 按入口 HTML 的链接顺序读取组件样式。本地服务和已认证的远程工作空间网关逐个校验 CSS 内容、MIME、加载顺序及匿名访问。

`http-routes.test.mjs` 用临时管理员和已终止 Run 逐项对照 `fixtures/http-routes.json` 中的方法、路径、查询和响应。清单按原处理顺序记录，含全局 OPTIONS 与按任意方法返回 410 的旧入口。

HTTP 认证与 CSP、请求体状态码、启动时回收暂存文件由 `fixtures/http-service.mjs` 启动隔离子服务验证。SSE、工作目录切换、产物读取与删除回滚用注册的处理器检查定时器、响应、文件操作与宿主通知。

run-timeline.test.mjs 校验环境过滤先于时间线和产物分页，并覆盖旧快照与去重计数。

Baton Trace 的 Runtime 规范和任务时间线投影分别在 `runtime-trace-event.test.mjs` 与 `run-timeline.test.mjs`。正式客户端的端到端验收见 [scripts/](../scripts/README.md)。

workspace-git.test.mjs 验证文件树与变更列表一致过滤、嵌套 .gitignore、例外规则和刷新。workspace-service.test.mjs 验证 Relay 配置优先级。

migrate-data-home.test.mjs 把脚本放进模拟的 `Resources/scripts/`，布局只放在 `app.asar/server/`，并经 macOS 符号链接临时目录运行，验证演练计划仍然输出；两处都没有布局时须报错并给出 Electron 运行方式。electron.test.mjs 断言存储布局不列入 `extraResources`，以免后台服务在 asar 内找不到它。

`relay-client.mjs` 以手机设备身份经 Relay 隧道发送请求，可指定方法并附加请求头。relay.test.mjs 用它验证同一设备重新配对会替换旧通道、旧凭据失效，以及手机上报的地址优先于 Relay 观测的对端地址。

根目录运行 `npm test` 执行本目录的 Node 测试。按需运行 `node --test tests/workspace-service.test.mjs` 验证工作空间网关，或运行 `node --test tests/client-projections.test.mjs` 验证共享投影。隔离测试数据与构造工具集中在 `fixture-*.mjs`。桌面专项验收见 [scripts/](../scripts/README.md)，手机测试见 [apps/mobile/tests/](../apps/mobile/tests/README.md)。

仓库更名为 `dengdai68/Baton`：应用更新 API、严格附件来源、设置 GitHub 链接与打包发布配置使用新地址；应用身份、数据目录和 CLI 业务协议保持不变。README 仅介绍能力，安装/开发入口见 CONTRIBUTING。

本仓库仅验收客户端。HTTP 夹具模拟自有 IPC 子服务，不是独立 Web 产品；UI 只操作隔离 Electron，真实任务用 test-prompt-e2e，沟通用 test-communication-workbench。

工作目录回归：自定义目录/根文件/大媒体的真实Git状态、任务初始提交比较、1005项分页、根读取/下载、工作流路径和重启保留；路径穿越、内部凭据、链接拒绝。真实开发端到端通过CLI配置、Claude实现与独立测试、非docs产物/媒体、Web与打包界面、人类确认。

plugin-updates.test.mjs 使用本机 HTTPS Git smart-HTTP 真仓库验证提交变化、同版本号更新、原生文件/员工引用、删除项不重装、MCP不重复安装、兼容失败保留和恢复、来源隔离、取消/单飞/持久开关及周期校验。settings/communication 测试覆盖设置草稿、最近执行成员与最近更新会话选择。plugin-git-fixture.mjs 的临时TLS信任仅用于测试进程，不进入安装包。BATON_PLUGIN_UPDATE_SCHEDULE_REAL=1 可实等120秒；普通单测仅缩短注入时钟间隔。

MCP 编辑覆盖脱敏保留/凭据清除/服务重命名拒绝、不可变文件、当前员工原子绑定、并发冲突回滚及 CLI 部分 PUT。隔离实际 UI 验收涵盖空团队、编辑取消/错误/成功、宽窄布局与 API/CLI 回读，不修改操作者实例。

portable-runtime.test.mjs 的 Kimi 夹具在模型输出之后往 stderr 写入含 401/Unauthorized/-403 的代码行，断言调用正常完成；在任何模型输出之前出现真实认证错误时仍立即终止。

native-skills.test.mjs 使用明确的 stdio 协议夹具检查额外根、线程启用列表、输入/输出 schema、精确续接、缺失技能/会话、错误、交互请求、取消及超时；夹具通过不替代真实模型验收。

打包历史回归覆盖 Codex 真实启动参数完整转发 Bridge 环境、required 和 Provider 不继承 Node 模式；package:mac:check 用内置 Electron 实际 MCP 握手、列出全部十一个历史工具并检索随机已存记录，不以提示词声明代替可用性。真实模型脚本另有 PACKAGED 模式：Claude/Codex 历史检索、代码任务完整验收、完成后答疑和归档拒绝。协作投影 UI 覆盖所有未归档状态可输入、真实消息时序、无固定验收副本/停止答疑及紧凑气泡，最终确认门禁保留。

提示词展示回归覆盖完整脱敏系统层/本轮输入与已确认会话 ID，保留截断/缺失语义；工具阶段按 Trace + 调用 ID 合并，不按相同参数合并真实独立调用，无 ID 不猜测。投影与 Electron DOM 验证两个参数完全相同的独立调用，各自只显示一次输入和输出，重复开始/完成阶段不制造额外调用。覆盖晚到 web_search action、员工资料/扩展编辑后会话不重建及 Runtime 连接变更重建。图标核对用户原图 SHA-256、PNG/ICNS 和宿主引用；团队/工作流搜索与紧凑工具栏由宽窄目录脚本操作验证。

控制台投影覆盖常规通知隐藏、正文/思考/工具及异常/未知记录保留、源事件不变，以及降噪后的工具配对/分组；原始事件仍用于分页和提示词时间边界。

prompts.test.mjs 覆盖四个场景的变量单次替换、空段省略、旧条件语法拒绝、原文保留、错误定位、权限相关文案、跨 Trace 与 purpose 的系统指令稳定性、经理工作流引用、职责增量、名单变更后的 Codex developer 消息同步及输入回执。native-skills.test.mjs 验证 Codex 单进程内恢复、同步和启动的顺序，以及各阶段 60 秒超时、取消和清理。communication.test.mjs 对私聊与群聊分别检查 Codex 和 Claude 的新建、续接及失败重试；既有协调夹具显式读取系统文件并选择员工，不依赖旧节点映射。真实模型验收另见 scripts/test-prompt-e2e.mjs。

roles.test.mjs 覆盖角色 CRUD 校验与审计事件、员工 roleId 绑定/解绑/非法拒绝、删除引用拒绝（含停用员工）、Task/Run 快照冻结角色文本与删除后可核验、沟通投递快照发送时嵌入与显式重试刷新、角色提示词只进系统指令不进当前输入、旧 role 字段不复活，以及 roles CLI 渐进帮助/schema 和认证 CRUD 请求形态。

settings.test.mjs 的偏好持久化用例包含角色隐藏选择，防止新增侧栏入口遗漏 NAVIGATION 后在保存/读取时丢失；实际隐藏、重载、恢复默认和 SVG 宽窄窗口显示由 scripts/test-roles-ui.mjs 验证。

沟通工作台新增附件归属/同名/空文件/二进制/完整性/链接/超限、发送幂等与上传失败保留、仅真实未读提示及控制台按调用分页的回归。真实 Provider 不作为单测夹具：由 scripts/test-communication-workbench.mjs 显式执行随机文件读取验收，安装包再验证相同 UI/API。

CLI 资源单测使用真实权限受限的连接文件和明确的 health 夹具，失效/不安全/实例失配时不得发送凭据或回退 Web。配置/任务 CLI 真实 E2E 在独立 Electron 随机端口执行，保持 Web 4310 不受影响；新 Task UUID 的跨进程回归固定时间戳验证共享工作根不碰撞。fixture home 和已保存的隔离任务目录防止写入操作者目录。

市场安装覆盖来源内文件/目录链接、中文/空格路径、可执行位、空目录和来源移除后的独立读取；断链、循环、越界及 FIFO 验证明确错误与整批回滚，运行期链接篡改仍拒绝。CLI 操作帮助验证相同安装语义。

`npm test` 通过 `scripts/run-tests.mjs` 运行 Node 测试，清理继承的实例与 Git hook 环境，并将日志指向临时目录。

主要覆盖：领域与投递、Runtime、认证、员工配置、CLI、文件存储、Git Diff、历史查询、展示投影及 Electron 策略。

- `settings.test.mjs`：设置、会话展示、延迟加载、团队搜索与停用成员保留。文件变更异步重绘时，顶部刷新按钮跟随请求进入加载态，成功或失败后恢复可用；文件树不重复显示刷新入口。
- 工作目录保存用真实临时文件系统测试缺失目录创建、已有文件保留、根/相对路径/文件阻挡拒绝与失败不保存；协作按发送者（不按接收者）布局，市场状态在卡片网格外，加载失败不误报空态。
- `client-projections.test.mjs`：跨客户端纯投影与认证静态资源入口。
- `electron.test.mjs`：宿主边界与打包清单。
- `media-preview.test.mjs`：认证 HTTP 与 CLI 验证 HTML 字节上限、原文完整性、静态清理、超限下载与普通文本上限，以及音视频范围读取。
- `daemon.test.mjs`：常驻服务监督进程（替身服务讲真实 IPC 协议）、私有 socket、空闲预约、缺失数据盘拒绝启动与 launchd 代理定义；launchctl 为注入的假实现，不触碰真实 launchd 或 `~/.baton`。
- `workspace-service.test.mjs`：工作空间网关的设备范围、认证限流、会话续期与闲置失效、私有文件权限、错误脱敏、安全响应头与实时连接上限。
- `package-mac-local.test.mjs`：本机签名构建的签名身份选择。
- `ai-contract.test.mjs`：规则入口、模块联动和提交检查。

UI 使用隔离 Electron 实例检查宽窄布局、搜索、展开和滚动。真实 Provider E2E 为显式专项命令，不以夹具冒充模型执行。夹具、截图、日志、数据库和凭据不得提交。

安装包检查先确认控制台未选择员工时没有日志，再显式选择员工、滚动到正文并验证延迟内容。

提示词回归覆盖未完整加载的长调用、交错调用去重与隐藏帧分页边界。协作/沟通配色只投影真实消息事实；CLI 回归确保视觉元数据不泄漏到 JSON。

重复导入验证：marketplace.test.mjs 覆盖插件＋MCP同事务替换、停用员工、过期绑定回滚及历史文件可读；configuration-cli.test.mjs 覆盖渐进帮助/schema与覆盖回执。test-marketplace-edit.mjs 使用隔离 Electron/CLI/API 验证并发导入、不同来源、整批失败与角色宽窄空态。

完整协作记录：client-projections 覆盖全部消息/实际投递/协调事件、同文不同消息、无来源历史投递、发言与执行 Trace 分离和原始 Provider 数据排除；dispatch-routing 验证同 Run 来源校验及消息输入/排队语义不变；configuration-cli 验证文本/JSON 投影。真实桌面与 HTTP/CLI 验收见 scripts/test-collaboration-flow.mjs。慢请求诊断由 http-routes 以真实服务子进程验证：阈值 0 时记录路由、查询参数名、状态、耗时与字节数且日志不含查询取值，非法阈值记录后按 500 ms 默认执行。

协作可读性回归：历史时间与当前状态隔离、失败/恢复的逐次执行明细、已存投递/Trace 唯一关联及歧义回退、不同轮人类确认对应不同验收、验收时文件有界引用与删除/未来记录排除；不根据自然语言判断质量。

员工状态回归覆盖最新调用失败→重试→成功和其他成员隔离；交接 JSON 投影覆盖正文提取、重复结果移除、无关 JSON 保留与原始事实不变。隔离 Electron 验证无顶部错误摘要、日志错误红色、5行 Markdown 原位展开和验收无自动附件。

控制台展示已保存的公开 thinking 正文；敏感片段仍过滤，首尾空白与换行规范化不标为脱敏。历史正文为空时明确说明“未保存可显示的思考正文”，不以“已脱敏”占位，不补造未公开或未保存内容。

`node scripts/test-brand-presentation.mjs` 在隔离 Electron 中验证两主题、1320/760px：员工可用与 Runtime 支持同色、支持/不支持及头像/按钮/空态文字对比、键盘焦点、三目录空态 computed style 完全一致、详情入口与真实 HTTP 失败。仅展示夹具，不执行 Provider/MCP。`BATON_BRAND_APP=/absolute/path/Baton.app` 可检查指定构建包；证据在忽略的 `.data/brand-presentation-*`。

固定 Runtime 回归在 runtime-profiles/configuration-catalog/configuration-cli：两项稳定、字段拒绝、开关门禁、冻结快照与事务回滚。auth 测试真实 HTTP 的委托签发、父退出/重置/重启失效；CLI 测试实例校验与显式会话隔离。scripts/test-runtime-settings.mjs 补实际页内折叠/开关/共享授权及打包默认安装验收。

任务中心操作直接可见的展示回归覆盖删除确认保留、归档/恢复往返和两主题宽窄布局，入口 scripts/test-runtime-settings.mjs；不以其生命周期夹具作为真实 Provider 执行证据。

settings.test.mjs 覆盖远程访问的 Relay 状态映射（未设置/已连接/403 未获准/其他错误/连接中）、一次性邀请结果（等待/已添加/过期边界）与倒计时格式，并断言独立 `/phone/index.html` 入口已删除。`node scripts/test-remote-access.mjs` 在隔离 Electron 中启动本地 Relay 与协议手机：设置 → 工作空间页内完成保存地址、403 指纹提示、放行后连接、二维码与倒计时、手机兑换后“已添加/不是我，移除”、过期重新生成、取消，以及离开页面后停止轮询；两主题 1320/760px 无横向溢出。`BATON_LOCALE=en` 检查英文无中文残留，`BATON_REMOTE_KEEP=1` 保留证据目录 `.data/remote-access-*`，默认结束即删除。

任务创建展示在 smoke 静态契约与 scripts/test-task-creation.mjs 隔离界面验收同步；显式验收内容仍按原协议冻结，隐藏说明不改变 Runtime 权限或 CLI 能力。

application-updates.test.mjs 覆盖严格正式版与SemVer、GitHub 404/错误、下载并发与显式触发、真实流式校验/失败清理、后台周期停止、IPC来源限制及真实子服务空闲锁（忙写入拒绝、锁中HTTP写入拒绝、正确ID释放）。签名安装真实闭环仍需正式签名Release。

dsh.test.mjs 覆盖第三个固定 Provider、冻结模型/角色与禁用、公开事件过滤、SDK 身份、原生后续等待、非 JSON/终止原因、会话缺失与取消。协议夹具仅验证传输，真实模型与完整任务另跑 test-dsh-real。

Runtime 安装可用性由 cli-environment 与 runtime-profiles 测试分别覆盖 PATH/可执行权限/链接/移除及 Store 的锁定、调用门禁、冻结事实和偏好保留；CLI 覆盖完整展示名称和安装状态输出。

任务协作消息覆盖未指定/null 接收人默认冻结经理、显式成员校验、待答澄清不被普通消息消费、终态仅答疑；renderer 保留明确 @ 与精确回复，移除顶部冗余和答复问题副本。

`plugin-compatibility.test.mjs` 覆盖安全 YAML、两种源的冻结计划、源完整性、旧安装只读重算、未映射组件与 Hook 审计隐私；真实子代理/Hook 在 scripts/test-dsh-real.mjs 另验。

plugin-compatibility 新增单行描述规范化、错误不泄露缓冲区、格式错误插件不阻断其他条目、原生支持文件保留、v3 模型与方言映射、v2 摘要稳定及原生工具别名选择回归。实际外部来源和三 Runtime 由 scripts/test-ai-minions-real.mjs 另验。

roles.test 覆盖有序多角色校验/原子失败/冻结/历史读取；marketplace.test 覆盖错误组件隔离、原生清单排除与原始源保留。

沟通覆盖 reply-only schema、旧转交参数/字段拒绝、没有自动子投递及事务失败回滚。历史仓库由 fixture-store 的 freezeHistoricalRepository 显式构造已冻结任务，当前员工仍为普通类型；保留原检出/重试/历史执行核验，不用废弃输入创建新配置。

人工失败恢复：dispatch-routing/smoke 验证原员工、投递引用、咨询父链、累计次数、原生会话、再次失败、重复请求拒绝、历史错误排除、优先领取和重启持久化；CLI 帮助同步但不新增恢复命令。test-task-retry-real.mjs 另用真实 Claude 任务、明确的进程失败注入、实际 UI 点击与人类验收验证完整续接，不以单测夹具代替。

task-patrol.test.mjs 覆盖 10 秒巡检、经理成功回复后 60 秒空闲期与新消息即时处理、准备阶段单飞、空闲经理恢复、人类等待/失败/终态排除、直接交接和动态继续输入。真实模型端到端验证见 scripts/test-task-collaboration-real.mjs，不以单元夹具代替。

workspace-git / workspace-hooks 覆盖动态克隆后提交、并发登记、重启与 reflog 清理后固定基准、嵌套归属、缺失基准提示、链接拒绝和命令延迟登记、并行合并、只读跳过和失败隔离。真实完整任务与宽窄 CHANGE 验收入口 scripts/test-workspace-clone-real.mjs。

automations.test.mjs 验证触发标题的当地时分秒、延迟执行仍取计划时刻、午夜零点、配置改名后历史标题保留以及未生成任务返回 null；configuration-cli 验证 taskTitle 的帮助、JSON 透传与中文文本输出。

`task-parallel.test.mjs` 覆盖批量原子性/幂等、同员工串行与跨员工并行、失败收尾与逐个重试、咨询链、重启回收、人类澄清、验收防抢跑和全组暂停/终止。受控 Provider 屏障验证 A/B 同时执行与 C 先于 B 结束；真实模型证据由 scripts/test-task-parallel-real.mjs 单独产生。CLI 对应 configuration-cli.test.mjs 同时核对文本/JSON 全量进度与失败收尾。

插件/MCP 数据库目录由 extension-catalog.test.mjs 覆盖服务端分页、字面搜索、软删除、事务回滚、重启与私密正文不落目录表；marketplace/plugin-updates/configuration-cli 测试覆盖员工解绑、更新与 CLI 分页契约。隔离 UI/API/CLI 验收使用 scripts/test-market-catalog.mjs 与 scripts/test-marketplace-edit.mjs。

task-attachments.test.mjs 覆盖附件原字节、归属、澄清续接、重启、摘要篡改/路径/大小拒绝，以及长任务执行读取不重复展开员工提示词和审计。

性能回归覆盖：实体增量写入/嵌套回滚/懒加载身份、历史水位重启、SQL 日志与共享投影一致、协作跨页问题/答复/投递/验收、流附件篡改/超限、缩略图并发、执行额度公平/取消、文件指纹失效、模型缓存刷新、诊断队列超载/保留及客户端字节 LRU。性能预算与冷热读取边界见[性能架构](../docs/28-performance-architecture.md)；合成数据不替代真实 Provider 任务至人类验收。

派工拒收回归使用受控 CLI 在点名投递时注入失败，检查原文件保留、一次纠正、重复失败、重启和人工续接。smoke 覆盖普通正文和形似验收决定的 JSON 均不会触发纠错或提交验收。真实模型验证见 test-task-collaboration-real，故障注入与模型实际执行分别记录。

`state-journal.test.mjs` 同时覆盖当前领域数据以快照形式保存时的首次物化：空/部分脏日志、首次事务失败保留原快照，以及已有安装 ID 的 Store 冷启动、列表/详情一致与冻结 Run 历史两次重启不变。

协作发送滚动的真实 DOM 回归在 `BATON_COLLABORATION_SCROLL_ONLY=1 node scripts/test-collaboration-flow.mjs`：宽窄窗口、两条待澄清问题、历史页内联回复、连续答复、HTTP 失败保留卡片草稿/阅读位置及“最新”定位。使用暂停 Run 的真实回复端点并核对仅有夹具 Trace；settings/smoke 的轻量 DOM 夹具补齐 querySelector 和动画帧接口，仅验证原有呈现契约。


workflow-editor.test.mjs覆盖最简节点/连线默认值、回路与依赖环区分、字段冲突原子拒绝、布局坐标、确定性完整Markdown、重启及任务冻结、0600/排他创建/链接拒绝；prompts.test.mjs验证经理只收到工作流文件路径，员工收到当前节点正文。实际画布和认证App/CLI交叉验收由scripts/test-workflow-editor.mjs负责。

工作流分支：nodes.type=process/condition，edges.condition为自然语言条件（最多2000字符），默认流程/空条件；App/CLI同协议并冻结。条件节点菱形、经理选择满足条件的一条分支；预览返回保留画布有效尺寸。test-workflow-editor覆盖反复切换、宽窄布局、类型切换与分支保存回读。

工作流编辑简化不改变Store字段；test-workflow-editor验证保留人员/交付/路径与关系标识、视口稳定添加、画布按钮及键盘删除/连接，移除已退役的属性清单断言；test-task-creation继续用真实App/CLI回读工作流定义。

CLI工作流执行入口覆盖tasks create --workflow精确ID/唯一名称、默认草稿/显式启动、缺失/重名/文件冲突写前拒绝。工作流标题宽度与画布使用scripts/test-workflow-editor.mjs的隔离Electron验收；真实Provider由REAL模式验证。

同一轮包含 `summary` 与 `consultation` 时，先将非空且与问题正文不同的报告保存为普通角色 Message，再保存问题和等待关系；两条消息关联同一 Trace/本轮输入。缺少报告或正文与问题相同不另造消息，协调失败仍回滚路由并保留原报告；不从控制台补造旧 Message。

任务/自动化用显式managerAgentId测试所选员工身份、冻结和错误输入；既有夹具同步必填字段。mcp-tools.test.mjs验证宿主指定的Node启动器、真实stdio/SSE/HTTP、分页、鉴权、并发合并、成功缓存/刷新、参数schema保留、超时/完整性失败及不调用工具。configuration-cli覆盖经理必填和mcps tools/--refresh认证端点。

员工卡片摘要的显示约束由test-task-creation的实际DOM验收覆盖；settings.test继续验证模型/思考配置可编辑与真实参数提交，不要求目录重复展示思考档位。

workflow-editor.test验证单出口原子拒绝、condition分支、四边端口枚举/持久化、ELK处理回路且节点不重叠、直线/单折角与不合法单折角回退；实际鼠标/键盘和CLI契约由test-workflow-editor验证。

portable-runtime.test.mjs 覆盖新增六种原生事件、精确会话和实际子进程 stdin/续接、UTF-8 JSONL、扩展隔离及十四项冻结配置；这些协议夹具不代表账号已真实通过。

portable-extensions 覆盖选中源完整性、相对资源、私有凭据引用、角色十四项绑定、明确组件拒绝与目录兼容性刷新；configuration-cli 覆盖检查命令的认证路由和离线参数拒绝。

portable-extensions 覆盖独立子代理原生投影、正文/资源保留和源工具约束的兼容边界；pi-plugin-agents 使用隔离原生加载器/子进程夹具验证独立会话、源工具清单、取消及启动失败，真实模型证据仍由 portable 两套脚本提供。

model-catalog/portable-runtime 覆盖原生模型/variant 投影、凭据不泄漏和参数映射；run-files-security 覆盖视频元数据/流读取、签名与路径边界。真实播放器/HTTP Range 与运行档位由 portable 验收脚本另验。

storage-layout.test.mjs 在隔离 SQLite 核对任务、运行历史、沟通及自动化触发记录清理，验证中断后重复清理和配置保留。

attention.test.mjs 使用本机 HTTP/2、FCM、OAuth 夹具与可控时钟验证投递。attention-http.test.mjs 验证 Mac、直连、Relay 和 CLI 的认证与注册生命周期。 [关注事项协议](../docs/34-push-notifications.md)

attention-http.test.mjs 验证设备未注册推送时通过认证 SSE 收到提交后的任务通知；attention.test.mjs 和 desktop-notifications.test.mjs 验证隐私、失败重试边界及导航。

marketplace.test.mjs 的公共目录回归覆盖只读预览、单项选择、目录版本变化、重复命名与失败后的安装集。

roles.test.mjs 核验两个既有任务的经理与成员采用更新后的资料，以及历史执行的署名。

HTTP 写入测试覆盖任务和沟通手动终止，并检查服务重启后重复请求的回执。

多人任务指令的原子投递、重复请求和非法接收成员由 dispatch-routing.test.mjs 覆盖。

dispatch-routing 覆盖跨页和重复答复。打包测试在首位员工回复后检查原消息，再检查两份独立答复与控制台入口。

automations.test.mjs 验证自动化轮次主动发言与员工禁止主动询问人类的边界。

`runtime-profiles.test.mjs` 验证环境变量按 Runtime 和员工合并、清空覆盖、拒绝无效名称，以及重启后的持久性与读取脱敏。

任务 Markdown 链接的路径解析覆盖见 `communication.test.mjs`，受认证的 Trace output 预览、分段播放、CLI 下载与拒绝路径覆盖见 `media-preview.test.mjs`。

文件变更回归覆盖超过 2 MiB 的 Git 路径列表、一万多个目录、折叠子树和同级条目分批显示。

`task-parallel.test.mjs` 覆盖多个员工同节点和跨节点失败、整批恢复、重复点击、部分再次失败、手动终止和普通队列隔离。

任务中心在 settings.test.mjs 检查协作记录增量刷新与历史数据淘汰，安装包验收检查切换文件后返回协作、草稿、阅读位置及新消息到达时的历史节点复用。

任务操作回执测试覆盖重复提交、失败回退、延迟详情、跨任务切换与单条 Trace 终止。

`run-timeline.test.mjs` 覆盖跨页恢复、同毫秒重试、独立失败和泳道绘制范围。`run-files-security.test.mjs` 对比泳道和当前文件树的可见路径。

## 任务项目与桌面导航

`http-contract-writes.test.mjs` 让已登录 CLI 经真实 HTTP 创建、筛选、移动任务，覆盖无效批次回滚、归档拒绝和恢复。桌面交互另用隔离 Electron 验证。

`settings.test.mjs` 检查任务中心待处理角标在零值、普通计数和大于 99 时的显示，以及独立待处理入口已移除。

桌面端用 `helpers/task-console.mjs` 从任务详情打开指定成员控制台，并断言弹窗只含单栏日志。运行和失败标记在任务详情验证。

`memory.test.mjs` 用隔离员工库核对目录改写后的原生 MCP 召回、范围、版本冲突和删除。`configuration-cli.test.mjs` 覆盖名称解析、搜索和删除确认，`http-routes.test.mjs` 核对手机凭据拒绝访问。运行含离线模型的用例时设置 BATON_MEMORY_MODEL_HOME。

Runtime 交接回归覆盖同 Provider 换模型、跨 Provider 的查询指引、历史不重放，以及失败重试。Markdown 以实际 Marked 检查段内换行及代码原样保留。

communication.test 覆盖群聊策略、独立话题、停止、接力上限和任务来源。runtime-trace-event.test 验证十四种适配器共用的安全事件投影。test-handover-chat-real 在隔离工作区验证 Claude Code → Codex → Claude Code 的随机码和文件连续编辑。

mcp-tools.test.mjs 用隔离回环服务检验 MCP OAuth 客户端注册、回调 state、PKCE、静默刷新与退出；configuration-cli.test.mjs 核对授权参数。

输入框键盘回归在 smoke.test.mjs 中检查 @ 高亮、滚动目标与确认操作；实际行边界通过隔离的 test-composer-caret.mjs 检查。

MCP 工具发现验证本机与远程的交互边界、无认证头的 401 和显式 Basic 认证，避免后台弹出浏览器。

公共市场测试使用隔离 Git 目录覆盖 MCP 清单校验、目录变更、HTTP 安装与清理，不访问第三方账号。

GitHub MCP 测试隔离模拟设备授权和轮询，验证拒绝、降速、过期、静默刷新、回环页、令牌复用、退出和市场地址校验。

文件树回归覆盖可见目录的单项查询、分支切换、分离 HEAD、子模块以及折叠后丢弃过期响应。

提示词测试覆盖四种场景的身份、绑定角色、单聊省略历史、群聊和任务空历史及请求正文。历史工具测试核对经理的工作流提示位置及工具分类。

协作记录测试同时检查回答状态码和空的已回答标签。任务历史回归覆盖首次读取 20 条后不再回填旧背景、明确转交旧消息及选取输入期间新到消息。批量澄清另覆盖深色卡片、提交后题号与正文首行对齐、单选和多选关闭输入、同 Trace 分组、整批填写后一次提交、成功答案不重复发送、失败草稿保留、跨题单选独立、宽窄窗口选项布局与待答期间输入禁用；Store 和 MCP 测试核对底层恰好两条消息、附件归属和无部分写入，CLI 重放同一请求返回原答复。专项 Electron 验收逐项核对设计字体、颜色、题卡间距、32px 单行输入框、134×34px 按钮及提交后的合并记录。真实 Orchestrator→Prompt 回归逐字核对四题“问题N / 回答”合并输入，并排除旧原问题与答复外壳。自动化直接核对 MCP 配置和提示词均未暴露 `ask_user`。

手机崩溃接收接口由 http-routes.test.mjs 的隔离工作空间验证，覆盖真实手机认证路径、跨安装拒绝、字段限制与重复提交。移动端记录测试见 apps/mobile/tests/crash.test.ts。

设备路由回归同时检查旧 JS 标记的行列号不会写入服务端报告。

`prompts.test.mjs` 核对经理的完整分工指令，`smoke.test.mjs` 使用经理专属的派工协议区分模拟响应。

runtime-updates.test.mjs 覆盖定时检查、缓存恢复、跨 Runtime 并行升级、同一安装互斥与失败脱敏。http-contract-writes.test.mjs 使用独立 npm 替身验证指定 prefix、版本回读及 CLI 查询。

Runtime 更新成功夹具同时更换清单和命令输出。负例分别保留旧命令、去掉执行权限、返回非版本文本，均须核验失败。界面检查覆盖唯一读屏标题、只读版本区和更新后恢复、更新门禁和错误播报。

dispatch-routing 覆盖待验收多人咨询、巡检、显式撤回与幂等重放。打包检查覆盖 Enter 答疑及宽窄窗口下待验收时隐藏恢复执行按钮。

history.test 验证负责人批量更新工作流节点的 MCP 作用域、整批拒绝、并行与返工。client-projections.test 和 smoke.test 验证两端共享进度与成员执行状态独立。

application-updates.test 覆盖自动下载偏好、下载失败重试、忽略版本与侧栏就绪条件。

dispatch-routing.test.mjs 覆盖人类直接答疑的恢复权限、当前投递转为业务执行、成员回报经理及重新验收。

Relay 持久开关与邀请清理由 relay.test.mjs 覆盖，路由清单包含本机 PATCH 校验。workspace-service.test.mjs 和 marketplace.test.mjs 覆盖实例配置与分市场列表、导入来源。

prompts.test.mjs 检查单人与多人任务的经理提示一致，覆盖普通任务与自动化任务。

headless-runtime.test.mjs 核对五种非交互 CLI 的命令、MCP 配置和清理、模型目录、会话标识、终态、控制台噪声与错误。真实模型单独运行 scripts/test-coordinate-real.mjs。

Markdown 流程图的登录保护与图像回退由 media-preview.test.mjs 验证，http-contract-writes.test.mjs 覆盖有效请求，http-routes.test.mjs 核对路由清单和无效输入。

## 本机 MCP 安装

local-mcp.test.mjs 用隔离目录覆盖固定版本、来源、越界、完整性、回滚和数据保留。包含平台匹配、通用命令和依赖安装。脚本样例在支持 /bin/sh 的普通用户环境运行，真实 Obscura 验收使用 Apple Silicon Mac。CLI 帮助快照同步本机服务的 catalogRevision 规则。
