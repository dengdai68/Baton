# 本机 Runtime

Codex 在 mcp list --json 失败时通过独立 app-server 调用 config/read，仅提取 mcp_servers 的键。沿用原有服务名校验和本机禁用参数。空对象表示无服务，缺失字段不能视为空列表。未安装或不可执行的 CLI 保留启动错误。

Claude Code 启动前核对平台 MCP 配置与 Bridge 声明，市场和平台服务均从本轮授权定义生成私有配置副本，随调用结束清理。Claude Code 初始化时检查 MCP 白名单。已选服务缺失、连接失败或平台工具未装载时继续执行，审计字段 unavailableMcpCount 只统计未连接的市场服务。平台状态见 historyServerStatus 和 historyToolsAvailable。DeepSeek Harness 的 MCP 客户端统一允许启动失败。

Gemini CLI 在普通任务和沟通中通过 --include-directories 允许访问工作目录所在文件系统根下的路径，读写仍受操作系统权限约束。保持原工作目录，不从新增目录自动加载记忆。结构化调用和格式纠正不扩大目录范围。Claude Code 的 api_retry 只保留在执行记录中，控制台显示最终错误和平台重试计划。Antigravity 同一响应步骤的连续正文增量在落盘前合并，遇到工具、步骤变化或结束时分开。

任务与沟通直接返回正文，任务和群聊通过最终正文 `<mention:员工ID/>` 定向投递，经理派工、成员咨询与完成回报共用这一格式。普通 @姓名、引用和代码示例不唤醒成员。仅内部独立的结构化请求需要输出 Schema。

`registry.mjs` 的 `createInvocationWatchdog` 为 JSONL 和 Codex app-server 的每次调用维护一个计时器。普通空闲期限与 DeepSeek Harness 共用 `DEFAULT_IDLE_TIMEOUT_MS`，默认 3600 秒。JSONL 和 Codex app-server 收到明确重试后改用独立的 3600 秒连续重试期限。后续重试和无关的原生传输通知不续期，恢复进展后重新计算空闲时间。手动停止仍立即生效，连接探测可以传入独立的较短期限。

任务调用传入 deliveryDirectory 作为 BATON_TRACE_OUTPUT_DIR。workspacePath 控制进程 cwd，traceDirectory 保存执行日志和响应。

市场直接调用与 HTTP 共用插件来源、MCP 编辑及扩展选择的字段契约；Runtime 在读取已安装文件前检查版本 ID、重复项和兼容性。

retryableRuntimeFailure 在任务与沟通的 Provider 调用失败时分类原始错误。分钟配额、短时 retryDelay 与每日配额分别按 docs/29 的错误分类解释。适配器报告错误，重试额度和等待期限由 Store 管理。

`trace-event.mjs` 在任务和沟通的共同审计边界分离原生会话句柄、已脱敏内容及可持久化摘要，使用 `client/baton-trace.mjs` 的版本、事件类型和记录引用。协议见 [docs/29](../../docs/29-runtime-providers.md#baton-trace-v1)，回归见 `tests/runtime-trace-event.test.mjs`。

运行时读取用户的普通偏好，再应用当前数字员工的模型、思考档位和所选扩展。员工 Runtime 的可执行文件在 profile 解析时保留（profile 只提供 provider/model/effort），运行中任务每轮跟随员工当前连接身份（provider/model/profile/effort 与扩展选择），详见 [领域模型](../../docs/03-domain-model.md)。Claude Code 的输出预算及自动压缩环境参数通过子进程传入。 入口见 server/runtime/extensions.mjs 与 portable-extensions.mjs。

`registry.mjs` 登记、查询和终止活动执行，`configuration.mjs` 管理 Runtime 配置，`marketplace.mjs` 处理扩展目录，`local-cli.mjs`、`codex-app-server.mjs` 和 `dsh.mjs` 对接各自执行协议。DeepSeek Harness 的内置桥接副本及来源在 [vendor/dsh-hooks/](vendor/dsh-hooks/README.md)。

纸张设计继续落地：待我处理、下一步/更多菜单、命令面板、列表/看板、详情抽屉、精确回复上下文、即时保存与一体化标题栏。共享 tokens 位于 web/tokens.css，组件位于 web/styles.css，compact.css 只保留密度。员工和扩展使用同一目录语言，窄沟通窗口保留首屏发送。扩展新增 usage=all|unused 筛选，App/CLI/HTTP/Store 同步，当前未删除员工或角色引用均算使用；搜索筛选先于分页，不改导入、编辑、执行或冻结协议。

JSONL 入口按原生最终完成与进程退出结算恢复：早期错误在后续明确成功且 exit=0 时不再作为最终失败；非零退出、无成功完成、或后续新失败继续失败。Codex 的错误展示只标记实际错误事件，不污染其后的正文/思考/完成事件；原历史错误不删除。

失败原文、退出码和可用 stderr 仅保护已知配置值和提示词回显，不替换为泛化提示；重试资格另行判定，只有明确临时服务/连接错误可退避，次数由 Orchestrator/Store 控制。扩展加载不再核对插件、资源和原始源目录的整树 SHA256，目录缓存变化不会阻断当前或冻结引用；清单摘要、执行计划和实际组件读取的路径规则仍校验。Provider 继承 PYTHONDONTWRITEBYTECODE=1，避免普通 Python 导入向安装树写缓存；不忽略已有缓存、不自动清理真实安装目录，也不承诺沙箱隔离。

remotePluginRevision 用 ls-remote 查询真实提交并保留 ref/sha；importPlugins 可传 signal 和内部 transient 选项，自动更新源码用后清理，不保留重复检出。插件 source 记录安装 origin 及依赖 ref/sha/revision；marketplace 内部 pluginNames/includeMcps 限定自动更新只准备当前已装名称且不新装 MCP。公开安装输入仍仅 url/path，未扩权。

MCP mcpEditInput 复用 parseMcpJson 与既有安装校验；脱敏值只在相同 JSON 路径且未更改时恢复原私有值。编辑产出新不可变安装版本，不覆盖旧 mcp.json，兼容性与服务名冲突继续走 resolve。目录绑定事务由 Store 负责。

员工绑定的 Skill 原生加载：Claude 保留 --plugin-dir，移除禁用全部技能的参数，空 setting-sources 排除自动发现的扩展，再通过私有设置文件应用用户偏好并关闭可关闭的 bundled skills；Provider 必备内置能力不等于员工安装插件。Codex 有所选 Skill 时使用调用独占的 codex-app-server.mjs，以 extraRoots/set 注册精确目录、原生发现、每线程 skills.config 仅启用所选路径；无 Skill 的调用跳过额外目录和目录查询，在相同入口精确续接原生 thread。原生加载失败不回退为提示词读文件。应用系统指令不再追加 Skill 路径或历史工具目录；MCP 名称/参数/分页由真实服务定义提供。

打包版历史服务以 Electron Node 模式启动：Codex 适配器传递 Bridge 的完整 MCP env，历史、记忆与员工选择的市场 MCP 均为可选工具，单个 MCP 握手失败时 Codex 仍可执行本轮；ELECTRON_RUN_AS_NODE 只给历史 MCP 子进程，cliEnvironment 仍从 Provider 环境移除。平台历史与员工选择的市场 MCP 独立，不新增配置字段。

本机执行正文只按已知值、提示词和结构化私密字段过滤，保留普通文本中的路径、UUID 和示例赋值。promptSnapshot 在大小限制内原样保存系统指令/本轮输入，控制台如实展示二者和已确认原生会话 ID。Codex 工具阶段按原生调用 ID 关联，完成事件不重复保存相同参数，晚到或改变的参数与 search/open action 仍保留。Codex 每次调用关闭账号 Apps；继续禁用全局 MCP 和插件。native-capabilities.mjs 按安装版本持久化原生能力，启用时补查，版本检查与升级验证驱动刷新。只有 features list 能确认 skip_host_skill_discovery 时才设置该项，否则记录 provider.host_skill_isolation_unavailable 告警并允许本机 Skill 自动发现。App Server 保留所选路径校验和线程级过滤。基础 Shell/文件/原生搜索工具仍由 Runtime 提供，不把扩展隔离称为沙箱。

应用 systemPrompt 与当前 prompt 分离。Claude 使用 Trace 私有追加指令文件并关闭旧系统快照。Codex 每轮独占一个 app-server。续接指令摘要变化或缺失时，thread/inject_items 确认后记录 instructions.synced，再在同一进程内 turn/start。准备阶段每个 RPC 限时 60 秒，超时日志记录方法、用时和定时器延迟。仅匹配本轮的 turn/completed 和有效正文确认完成，清理进程不改变结论。详情见 docs/22。

来源内文件/目录链接仅在安装复制时展开（含同仓库共享资源），安装副本全为真实文件/目录；断链、循环、来源外链接和特殊文件按插件/相对路径明确失败，整批回滚。普通文件名的中文、空格保持不变，展开后仍计入大小/数量限制；执行期实际组件读取仍拒绝链接路径，不再遍历整个安装树比较哈希。

- `local-cli.mjs`：Claude Code/Codex/DeepSeek Harness 调用、事件投影、会话恢复和取消。
- `model-catalog.mjs`：真实模型目录及思考等级能力。
- `configuration.mjs`：可信 Git/本地插件来源、私有仓库读取凭据。
- `readPluginCatalog` 优先读根 `marketplace.json`，将 Baton v1 的 skill/plugin 和 git/local 来源转为现有安装输入。Claude/Codex 市场清单继续兼容相对目录及 HTTPS github/url/git-subdir 条目。各 Runtime 的兼容性与原因由安装器分别计算，传给目录和员工入口。详见 [Baton 市场清单](../../docs/15-employee-runtime-configuration.md#baton-市场清单)。
- 公共目录要求可识别的根 Baton 清单。手动导入识别格式后选择解析器。直接发现和市场安装共用独立 Skill 元数据校验。Baton 在各 Runtime 的执行计划生成后判断包内是否有可用插件组件。输出样式与显式 LSP 声明在此之前校验。只有 MCP 可用时只登记拆出的服务。
- 插件安装记录按 Runtime 保存源清单是否声明托管 App。可执行清单剔除 App 配置，详情和绑定重算从安装记录保留对应拒绝原因。已有安装可沿用记录中的同一拒绝原因。
- 市场配置根先解析祖先目录别名（如 macOS /tmp），受管根/子目录本身仍拒绝链接；执行引用使用真实路径并保持完整性校验。
- `marketplace.mjs`、`extensions.mjs`：Claude/Codex/Agent Plugins 来源整批原子安装；自带 MCP 独立入市场，员工另选；完整性加载与原生 Subagent/共同 Hook 投影，Skill 不单选。
- `plugin-hooks.mjs`：从私有完整性校验插件读取选中 Hook 命令，不将命令正文放入 Provider 参数；不写全局配置。
- `mcp-launcher.mjs`：私有 stdio 子进程及现有 SDK SSE/Streamable HTTP 桥接，拒绝重定向；远程鉴权不进参数。
- Codex stdio 的 cwd/env_vars 保留，cwd 在私有启动器中生效；这些版本不标记 Claude 兼容。插件两份清单的 MCP 若不同则独立拆分，不覆盖彼此。
- `cli-environment.mjs`、`launch-diagnostics.mjs`：启动环境和本机诊断。
- `probe.mjs`：隔离目录中的真实连接测试。

Runtime 适配 Provider，不评价业务结果，不写 Store 状态。员工以本机用户权限运行；工作目录是启动位置。Provider 原生会话先绑定 Store，再从持久审计事件中剥离调用级字段；执行正文和提示词使用受限快照引用。

模型目录：Codex 使用本机 `codex debug models`，Claude 按实际网关地址与认证查询 GET /v1/models，仅投影模型元数据；无可查询地址和 API Key 的登录方式沿用本地配置与别名。模型与 effort 透传现有 CLI。网关模型 ID 保留原始大小写及上下文后缀（例如 [1m]）。

配置、扩展及安全边界见 [员工配置](../../docs/15-employee-runtime-configuration.md) 和 [Runtime](../../docs/08-real-local-agent-runtime.md)。

控制台展示已保存的公开 thinking 正文；不扫描正文中的敏感词，首尾空白与换行规范化不标为脱敏。历史正文为空时明确说明“未保存可显示的思考正文”，不以“已脱敏”占位，不补造未公开或未保存内容。

Runtime 可编辑项仅 model/effort，CLI 可执行文件按服务 PATH 发现；可用开关由 Store 和调用方校验，适配器不拥有开关状态。历史冻结 model/effort 继续传给 Provider。测试私有 CLI 用隔离 Shell PATH，不再创建具名连接或写自定义 executable。

Claude stream-json 的 result 表示一轮结束，不表示整个进程结束。适配器跟踪原生 background_tasks_changed/task_started/task_notification：已知后台工作运行期间以及成功轮次等待原生后续工作时，不启动平台的无进展计时器；新正文/原生任务通知重新进入执行阶段，无后台工作时恢复计时。由 Claude 自身负责 print 后台等待上限，平台不增加另一套业务时限，也不在第一条成功 result 时提前结算。最终仍须进程正常退出且无结构化失败；取消、会话错误、API 重试上限与退出码校验不变。

DeepSeek Harness 入口 dsh.mjs、私有原生 bridge dsh-plugin.mjs：独立 SDK JSON-RPC、模型目录、会话原生恢复、系统指令和所选 Skill/MCP；保留 session/wait 后续工作边界，取消进程组并等待退出。外部 DeepSeek Harness 不访问 ASAR；bridge 在 Trace 私有目录物化，仅用 Node 内置模块和原生 context。当前内置 DeepSeek 路由、off/low/high/max，不加载全局插件和默认 Skill，不解析 DeepSeek Harness 凭据。详见 docs/25。

Runtime 展示名称为 Claude Code、Codex、DeepSeek Harness，内部 Provider/CLI 命令仍为 claude-code/codex/dsh。服务通过与执行相同的 CLI 环境检查可执行文件（不运行模型、不读取凭据）；Store 注入该只读事实，在 list/get 返回 installed 和实际 enabled。未安装或客户端 PATH 找不到可执行文件时 enabled=false、界面开关关闭并锁定，HTTP/CLI 拒绝修改 enabled 和发起新调用；安装检查不改写用户开关偏好、员工或 Task 冻结事实。安装/PATH 修复后重开客户端或重新进入 Runtime 设置重新读取；已安装但未登录不属于未安装。

`plugin-compatibility.mjs` 安全解析源 frontmatter 并生成无提示词的冻结计划；marketplace 从当前安装只读派生支持矩阵。`dsh-extensions.mjs` 在 Harness 中创建原生独立子代理与选中 Hook，版本固定（0.2.2-rc.1）的 MIT 原代码/许可在 `vendor/dsh-hooks/`；官方 hooks 桥升级随 Runtime 实测版本同步重拷贝并更新 provenance。私有目录生成 peer import URL 与源工具名映射，不改全局配置。设计/边界见 docs/26。MCP 启动器在三种 Runtime 共用；新调用保留源名称，旧冻结引用保留旧投影。

`plugin-agent-tools.mjs` 为 Codex 源子代理生成原生工具选择 Hook；按 child session 记录选择，不限制父员工/其他子代理，不改操作系统或领域权限。

跨 Runtime 真实兼容门禁：scripts/test-plugin-runtimes-real.mjs，按源格式和 Provider 分列 Skill、独立子代理、Hook 与 stdio/HTTP/SSE MCP 实际调用；不把支持矩阵当实际执行证据。

插件执行计划 v3 对已知 Claude 模型别名在非 Claude Runtime 继承目标模型并保留 sourceModel；DeepSeek 选择现有 Codex 清单时使用完整方言而不混合 Hook。单行 description 冒号仅在原生调用副本中编码，原文/正文/支持文件保留；解析错误只暴露组件相对路径和行列，格式错误不使其他已安装插件目录不可用。旧 v2 引用仍验原摘要。实际源验证为 test-ai-minions-real，机制验证仍为 test-plugin-runtimes-real。

导入逐组件隔离定义错误：Skill/Command/Subagent Markdown 与 Hook JSON/事件/匹配组/处理器仅跳过失败单元。原始 source 不变，原生执行副本只含有效 Markdown 与规范化清单/Hook；warnings 由市场/HTTP/CLI/界面共享。越界/链接/完整性/清单错误仍阻断，执行期保持严格。详见 docs/26。

Codex 在 Provider 确认 thread.started 之前出现明确鉴权/未登录错误时，app-server 调用立即失败并释放进程；此时控制台没有原生会话 ID 是真实事实，不使用应用占位 ID 续接。原生 willRetry 通知触发独立的重试期限。已确认会话的 Provider 原生恢复仍按最终成功/失败结算。登录修复后，手动重试启动新的 CLI 进程读取当前账号状态，无需删除员工；已有已确认会话继续原 ID。

Kimi、Gemini、Qwen、Cursor、OpenCode、Pi 在确认原生会话之前也做早期鉴权判断，但只在 Provider 尚未产生任何模型回复、思考或工具事件时生效：出现第一条此类事件即视为认证已成功，此后 stderr 中出现的 401/403/Unauthorized 文字（例如员工读取的代码或文档）不再终止调用。Kimi 只在本轮结束的 resume hint 中上报会话 ID，过去整轮都在做这项判断，曾因工具输出里的代码行号 401 或 ecode.Unauthorized 误杀并标记不可重试。

任务执行复用 Runtime 命令事件，最后一条可能写入的命令结束 5 秒后登记动态仓库。只读不触发，自动发现到首个子仓库为止。基准只取明确 clone reflog 起点，私有持久记录不随提交/重试更新。CHANGE 与 diff 动态发现并按最深仓库归属比较；缺少起点明确提示仅未提交差异，交接前和执行循环结束时处理待登记命令，无额外协作消息或自动 Git 写操作。

local-cli 将 Claude api_retry、Codex error/stderr 的明确诊断字段保存为脱敏 execution content；不记录整帧或请求 body，重试后的成功仍按原完成协议结算。

任务 Runtime 使用 `executionKey = Trace ID`，`registerExecution` 第三个参数为 Run 分组；同键不允许重叠，不同成员可并发，`terminateExecution(runId)` 停止该组所有调用。Claude CLI、Codex app-server、DSH 共用注册逻辑；沟通使用独立的投递尝试 ID，按会话分组；探测沿用自身执行键。注册释放按 entry 身份核对，避免旧回调删除新调用。

marketplace 负责安装文件准备、单项详情和实际绑定/执行校验；HTTP 列表不再调用磁盘 catalog() 全量解析，导入摘要交给 Store 登记配置 JSON。低层 catalog() 仅保留文件诊断和 Runtime 测试用途，不作产品目录源。当前兼容性展示为导入快照；目录协议见 docs/15。

Marketplace.resolveRole 解析角色选择到兼容Provider引用；resolveRoleReplacements 在插件更新、重复导入及MCP编辑时准备角色的新引用。源码/MCP内容保持不可变文件，角色与员工关联留在 Store/SQLite。

性能：市场 ID→安装目录索引按批次目录指纹失效，单操作共享解析/校验结果；跨操作摘要缓存仍校验文件元数据和链接，不跳过变化内容哈希。模型目录 30 秒缓存/in-flight 去重，Provider、二进制、环境摘要、账号/配置变动失效，支持显式 refresh。任务/沟通资源池属于编排层，Runtime 仍只适配 Provider，不拥有任务业务状态。

mcp-tools.mjs复用mcp-launcher读取真实工具定义（initialize/tools/list），支持stdio/SSE/HTTP；成功60秒缓存、同配置并发合并、最多4连接、64项/16MiB缓存和每清单2000项/2MiB，45秒总超时，失败不缓存、finally关闭。只脱敏真实值、保留schema中password等参数定义；市场列表不执行发现，详情和CLI按需读取。

工具发现适配器仅首次显式读取工具时动态加载；普通Runtime启动器、元数据列表和安装配置读取不导入工具发现客户端，不额外启动服务。

桌面安装版的工具发现使用宿主提供的 `BATON_ELECTRON_NODE` 启动 Node 子进程，与历史桥保持一致；不使用后台 Electron Helper 作为启动器。源码运行回退到当前 Node 可执行文件。

新增 portable-cli.mjs 适配 Cursor、Gemini、Qwen、Kimi、Pi、OpenCode 的原生非交互输出、精确会话续接和控制台内容；local-cli.runRuntime 统一分派并复用进程注册/取消/脱敏。市场插件/MCP 由 portable-extensions 投影，拒绝未映射的源行为及不能隔离的全局扩展配置；详见 docs/29。

Gemini 非交互调用显式信任任务工作目录并指定 extensions none，保持现有账号配置与全局文件不变。系统设置路径在原生 CLI 中要求 root 所有权，适配器不写入该路径，也不以未经验证的设置覆盖宣称扩展已隔离。Cursor thinking delta 按原生事件保存公开思考。

Gemini 使用稳定的成员私有 GEMINI_CLI_HOME 投影用户偏好和认证设置，原生钥匙串/旧 OAuth 路径仍由 CLI 自行读取。Qwen 调用快照取自实际传给 --append-system-prompt 的完整文本，供任务和沟通确认指令摘要。Qwen 使用 safe-mode 禁用扩展而保留认证；不使用会跳过账号设置的 bare 模式。

Cursor 在成员稳定的私有 HOME 中保存原生会话，仅引用已有钥匙串/文件认证并投影普通 CLI 设置，关闭全局扩展隐式加载。原用户目录通过调用指令及 BATON_HOST_HOME 提供；不限制本机文件操作。

portable-extensions.mjs 复用 selectedExtensions/readPluginExecutionPlan 校验与 MCP 私有启动器，为六个新增 Runtime 生成命名空间 Skill 及原生 MCP 配置。Skill 相对资源保留，子代理映射各 Runtime 原生接口；pi-agents.mjs 只由原生 Pi 扩展加载器执行，独立进程/会话传递冻结正文、源工具选择、模型及取消，不拥有领域状态。Cursor 拒绝源工具约束，Pi 要求显式基础工具清单。Hook/未映射工具/专用字段整插件明确拒绝。不得用拼接 Skill 全文或 Shell 客户端替代原生加载。

model-catalog 投影新增六种原生模型目录与思考档位，忽略提供方鉴权等非模型字段；错误不保留未脱敏 stdout/stderr。原生参数映射由 portable-cli/portable-extensions 完成，不写全局账号设置；OpenCode 模型元数据来自 api --standalone model.list。

业务配置根与认证分离：插件/MCP、DSH 受管会话等位于配置数据根，Git 托管凭据位于宿主传入的 credentials/。local-cli 日志入口对 Runtime 副本解析受管旧地址，marketplace 读取目录/冻结清单也使用相同解析；完整性与计划摘要照常验证，不更改旧快照或全局 CLI 配置。docs/30 说明物理整理边界。

当前存储归属以 [配置目录与工作目录](../../docs/30-storage-layout.md) 为准：配置、认证、Runtime、插件/MCP 清单及源文件保存在 `~/.baton`；员工、角色、团队、工作流、自动化、任务与沟通及执行内容保存在工作目录，默认 `~/.baton/workspace`。清除所有数据删除整个当前工作目录，保留配置和登录。插件/MCP 列表与 Runtime 设置使用私有 JSON，SQLite 只存业务关联及配置提交 revision。

裸 Skill：configuration 无清单时仅识别根 SKILL.md 或 skills/<目录>/SKILL.md，安全读取 name/description；marketplace 在 plugin/skills/<name>/ 复制完整目录并生成外壳，source 保留原字节。Git 更新复用 source.origin 与名称身份，不改 Runtime 协议；本地重新导入更新。完整描述不截断，元信息无效整批失败。测试见 marketplace/plugin-updates 与 test-bare-skills。

plugin-compatibility 不检查 Skill 可选 allowed-tools/allowedTools 来决定支持与否；保持源字节和 native 投影元信息，其他字段/Hook/子代理与摘要校验不变。已有安装 detail/resolve 直接按当前规则重新计算，显式 compatibility 命令刷新目录缓存。portable-extensions 测试覆盖九 Runtime 绑定、六 Runtime 字段保留与旧摘要刷新，真实 OpenCode 验证含会话续接。

Runtime 审计事件、诊断与错误摘要保持源语言产生和保存；界面按当前语言翻译已知文字，原始 Provider 输出不翻译。

存储清理按冻结引用保留安装版本，混合批次更新 batch.json 后清空市场位置索引缓存。保留规则见 [扩展兼容性](../../docs/26-runtime-plugin-compatibility.md)。

usage.mjs 逐 Provider 解释原生计数，onUsage 的第一项为单次用量，第二项可携带供 Store 保存的原生累计基线。累计型协议只在最终回执上计量。App Server 按当前线程与轮次过滤通知。来源对照见[原生用量来源](../../docs/29-runtime-providers.md#原生用量来源)。

公共市场的预览只检出固定目录仓库。单项导入按登记名称筛选后获取固定 SHA 的上游来源；临时检出随本次操作回收，安装记录保留上游和目录两个版本。

Codex app-server 从已完成 reasoning 条目的 summary 提取公开摘要。

baton_memory 由宿主绑定员工后经原生 MCP 配置传入，市场禁止使用该名称。

structured-result.mjs 在 Runtime 边界校验本轮应用提供的 Schema。无原生输出约束的 portable CLI 仅对已完成但格式错误的响应发起原会话纠正。缺失原生会话、纠正失败或超过次数会结束该调用。DeepSeek Harness 的结束 Hook 复用同一校验器。

portable-stop-hook.mjs 绑定本次调用的私有 socket 和原生扩展，portable-stop-client.mjs 在对应 Provider 进程或命令 Hook 内运行。正文在内存中校验，计数归一次调用所有，进程退出后回收挂载。无输出约束的员工普通交接沿用文本路径。

调用参数 configuredEnvironment 仅传给本次子进程，避免并行员工互相影响。受保护的宿主变量及扩展控制项沿用 CLI 环境策略。

`usage.mjs` 的 `combineUsage` 合并同一次执行内多个独立调用的用量。Runtime 交接不产生摘要调用。

集成测试可向 runRuntime 传 recordProtocol 回调收集单次调用的白名单事件。用 replayRuntimeProtocol 校验顺序并分别投影任务及沟通事件。默认不采集、不落盘，不能从这些记录恢复原生会话。

mcp-oauth.mjs 为 MCP 启动器提供 OAuth。Bearer 401 或未提供认证方案的 401 后可静默刷新；仅本机读取工具可按需拉起系统浏览器。回环监听使用随机端口和 state，SDK 处理 PKCE。凭据以 0600 独立保存，退出或删除时清理。

公共市场分别读取 marketplace.json 和 mcps.json。marketplace.mjs 按实例、类型、来源、系统和架构隔离目录缓存。运行配置根目录的 .catalog-*.json 仅保存目录预览、提交号、时间和校验值，以私有权限原子替换。60 秒内直接复用，之后先返回已有目录并合并后台刷新。刷新失败保留旧目录，30 秒后允许重试。损坏时重新读取，安装时重新获取并核对指定提交，版本冲突清除对应预览。

mcp-callback.html 是本机授权回执，内联共享设计变量和 Baton 标识。仅在校验回调后显示固定文案，不加载外部资源，不插入请求参数。

mcp-github.mjs 只识别 GitHub 官方 HTTPS MCP 根端点。Client ID 与 GitHub 登录地址由客户端固定。市场 oauthProviders 仅声明受支持的绑定，不能指定登录地址或权限。设备码页通过随机回环地址短暂显示 user_code，私有 device_code 仅用于轮询。沿用安装级凭据和登出清理。

普通任务的有效执行可选注册 `baton_task.ask_user`。问题持久化后 Provider 的正常退出路径优先于后续协调输出；取消或无法保存仍报告错误。

任务仓库 Skill 由 workspace-hooks 在首轮登记及每次续接时通过 repository-skills.mjs 生成调用专属目录。先独立校验冻结的员工选择，再由 nativePluginRuntime 或 preparePortableExtensions 附加仓库条目。Codex 按合并后路径决定是否使用 App Server。入口、目录优先级和限制见 [Runtime 能力矩阵](../../docs/29-runtime-providers.md#任务仓库-skill-与-runtime-能力矩阵)，回归见 tests/repository-skills.test.mjs。

updates.mjs 根据 cli-environment 的实际 PATH 识别全局 npm 或原生安装。不同 Provider 可同时升级。runRuntime 层按 Provider 互斥调用与升级，服务维护仍会检查是否有任何升级在途。支持矩阵见 docs/29。

updates.mjs 负责自动检查和显式升级。启动 30 秒后及每 6 小时检查已安装工具，同一项不会并发检查。恢复版本缓存时重新解析本机安装，升级前再次校验实际版本和路径。详见 [版本维护](../../docs/29-runtime-providers.md#runtime-版本维护)。

在实例控制目录的 `setting.json` 中，`env.BATON_MCP_MARKETPLACE_URL` 与 `env.BATON_PLUGIN_MARKETPLACE_URL` 分别指定 MCP、插件在线市场。未指定的键各自使用 `https://github.com/dengdai68/Baton-Marketplace.git`。修改后重启工作空间服务。 在线列表与按 catalogId 导入在 createMarketplace 内统一解析来源。

共享 Git 读取流程按 mcpOnly 区分 MCP 市场和插件仓库的失败提示。列表与按 catalogId 导入使用相同提示，原始 Git 错误仅保留为 cause。

headless-cli.mjs 为 agy、grok、muse、traecli 和 qodercli 准备调用级配置。portable-cli.mjs 负责流式事件与终态，沿用 local-cli 的进程回收、原生错误和取消路径。仅报告经原生 --version 识别的版本。

沟通用会话 ID 和员工 ID 固定原生上下文，投递 ID 仅标识本次执行。Grok 的 agent-host 和 sessions 在同一成员的多轮调用间保留，临时 MCP 配置随调用释放。Antigravity 引用原生统一登录标记，仅为本轮注入的 Baton 服务设置 MCP 许可。Qoder 返回套餐限制时保留失败状态并提示核对权益。

## 本机 MCP 市场

configuration.mjs 从官方目录的同一 checkout 读取统一 entries，按服务端平台选择 stdio 命令或安装脚本。local-mcp.mjs 负责文件验证、安装和启动环境。marketplace.mjs 在发布前实际探测工具，mcp-launcher.mjs 在每次启动时复核运行文件。回归见 tests/local-mcp.test.mjs。
