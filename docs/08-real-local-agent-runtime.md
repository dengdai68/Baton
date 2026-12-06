# 本机 Runtime

插件导入、MCP 编辑和扩展选择对直接调用方复用公开字段契约。适配器继续验证已安装版本、不可变清单、所选来源和凭据遮罩。

Provider 瞬时错误由 Store 按原投递延迟重试。每次调用独立保留执行记录，并按成员会话回执续接。分钟限流可进入重试，每日配额或计费错误停止执行。分类见 [Runtime 错误分类](29-runtime-providers.md#瞬时失败)。

员工同步等待原生子 Agent 时，父调用继续持有执行 Trace 和已认领投递。Claude Code 适配器跟踪 task_started、background_tasks_changed 和 task_notification，存在已报告的后台任务时会跳过静默超时。十秒巡检只在没有进行中的调用且队列空闲时请求经理推进。Runtime 自行脱离父调用的后台工作没有独立的 Baton 成员投递。

采集任务文件时跳过名为 `venv`、`.venv` 或根部含 `pyvenv.cfg` 的 Python 环境目录。泳道、CLI 与文件角标通过同一产物投影读取快照版本和去重路径数。

任务和沟通把九种 CLI 的输出归一为带版本、种类和源记录引用的 Baton Trace。控制台和任务时序图可由同一平台事件 ID 定位原执行事实。字段、历史读取和正文存储见[多 Runtime 原生 CLI 接入](29-runtime-providers.md#baton-trace-v1)。

产物采集和基线恢复遵循各级 `.gitignore` 并跳过工具缓存。文件树和变更列表还隐藏点路径、构建产物和临时文件，`out/` 保持可见。可交付的构建目录照常采集，详见[产物捕获契约](13-local-artifact-rendering.md)。

运行时读取用户的普通偏好，再应用当前数字员工的模型、思考档位和所选扩展。Claude Code 的输出预算及自动压缩环境参数通过子进程传入。 入口见 server/runtime/extensions.mjs 与 portable-extensions.mjs。

纸张设计继续落地：待我处理、下一步/更多菜单、命令面板、列表/看板、详情抽屉、精确回复上下文、即时保存与一体化标题栏。共享 tokens 位于 web/tokens.css，组件位于 web/styles.css，compact.css 只保留密度。员工和扩展使用同一目录语言，窄沟通窗口保留首屏发送。扩展新增 usage=all|unused 筛选，App/CLI/HTTP/Store 同步，当前未删除员工或角色引用均算使用；搜索筛选先于分页，不改导入、编辑、执行或冻结协议。

Claude/Codex 原生调用中先出现鉴权或连接错误、随后明确成功完成且进程退出码为 0 时，按恢复后的结果结算；旧错误事件保留供追溯，但不再把后续正文或调用状态标成错误。未收到成功完成、非零退出、或成功后再次失败仍按失败处理，保留最新失败原因。此规则适用于任务与沟通，不启动额外重试、不修改凭据或冻结配置。

执行文件记录不再限定 docs/repos：工作流给交付位置建议，Orchestrator 经 Run Files 记录各业务路径有限快照并保留诊断；目录与CHANGE直接观察普通工作文件，大媒体不因快照/预览上限被漏列。不改变员工本机权限、冻结历史或原生会话。

插件默认每2分钟跟踪 Git 提交（设置 → 插件更新可开关、配置1–1440整数分钟周期或立即检查）；固定 sha 不追随 HEAD，ref 保持原选择，外部市场根提交未变时仍检查其未固定依赖。自动安装不执行脚本、只替换当前已安装插件，不自动启用/更新 MCP。当前员工使用新版本，冻结工作继续使用旧文件；更新后的受信任插件仍可能在后续执行中运行 Hook，不是沙箱。

MCP 可在详情或 CLI 编辑：新配置仍经过原安装校验及 Runtime 兼容校验，当前员工统一转到新版本，已冻结执行继续读取原始不可变文件。普通读取始终脱敏；相同 JSON 位置未修改的脱敏值保存时保留原值，删除字段清除，不把占位符当作鉴权值。

所选 Skill 交给 Runtime 原生发现和按需激活，不再通过“已配置技能文件”指令逐一读取。Claude 保留所选 --plugin-dir，开启原生 Skill 并排除宿主设置；Codex 有所选 Skill 时使用调用独占 App Server 注册精确额外根，原生发现后用线程级 skills.config 仅启用选中路径。无 Skill 的 exec 与原生传输共用 thread 身份；失败不回退为提示词读文件。Provider 自动生成的技能/工具目录不属于平台提示词快照。历史 MCP 的目录/schema/分页由服务定义提供，应用仅保留历史核对原则。

Codex 平台历史 MCP 使用 Bridge 提供的完整子进程环境；打包版必须向该 MCP 的 env 显式传 ELECTRON_RUN_AS_NODE=1，不能依靠 Provider 继承（Provider 环境会移除此标记）。历史 MCP 设置 required=true，无法初始化时由 Codex 中止启动/续接并进入原有失败诊断，不静默省略工具。无需用户另装 Node 或手工加历史 MCP，不修改全局配置。

提示词快照完整保留并展示脱敏后的系统指令与本轮输入，下方标记已确认原生会话 ID；未确认 Codex 占位 ID 不冒充原生 ID。控制台不显示重复范围说明和工具审计详情，不改变实际 Provider 指令分层。Codex 同一调用的完成阶段不重复保存已记录输入，首次在完成阶段出现或改变的参数仍保留，web_search action 亦保留；原始诊断不删改。

沟通同样保存脱敏公开 text/thinking/tools 和实际调用的 promptSnapshot，事件只持文件引用。内容位于 `communications/<会话ID>/.baton/<投递ID>/<尝试>/`，与附件分开；原生会话 ID 仅绑定到 Store 的投递尝试元数据，不进入通用审计。读取先验证会话/事件归属，再校验 SHA-256/字节；历史没有内容时不补造。

插件来源内部符号链接在安装时展开为普通文件/目录，保留内容、名称及可执行标记；范围限于传入的来源目录/所属 Git 仓库。断链、循环、越界和特殊文件给出插件名及相对路径，原子安装不发布部分结果；已安装副本仍拒绝链接、执行前仍核验完整性，见 docs/15。该兼容不执行来源脚本，不改变员工扩展隔离。

`server/runtime/local-cli.mjs` 适配 Claude Code 和 Codex CLI。连接配置、目录查询、环境与扩展加载由同目录模块负责；领域状态由 Store 和 Orchestrator 管理。

每次调用分离应用系统指令和当前输入：工作流仅经理、环境与可咨询成员目录进入系统层；原生会话保留历史，平台只投递新消息，不重放 transcript。Claude 追加系统文件并关闭旧快照，Codex 创建会话时传入 developer 指令，续接时按已确认摘要通过 app-server 的 `thread/inject_items` 同步更新；分层快照覆盖平台最终指令和输入，不包含 Provider 内部上下文。详见 [提示词组装](22-prompt-assembly.md)。

工作目录完整文件下载由 Run Files 与认证 HTTP 负责，不调用 Runtime；它复用文件预览的可见性检查，但流式返回完整字节，不使用预览截断。见 [文件读取边界](13-local-artifact-rendering.md)。

## 调用

扩展以完整插件版本和独立 MCP 版本冻结；员工仅选择 pluginIds/mcpIds。来源中全部 Claude/Codex 插件整批发布，自带 MCP 独立安装另选。Claude 显式插件目录加载；Codex 用原生 Subagent 配置及共同命令型 Hook 投影，专有事件明确不兼容。Skill 显式提供，Markdown Command 派生为可复用 Skill 说明，不执行斜杠预处理；MCP 支持 stdio/SSE/Streamable HTTP，远程桥接复用现有官方 SDK，不把鉴权或 Hook 原命令放进 Provider 参数、不写全局配置。不是沙箱，Provider 生命周期差异仍存在。完整契约见 [配置](15-employee-runtime-configuration.md)。

Claude/Codex 市场中的本地与 HTTPS Git 条目整批解析，按 ref/sha 检出并保留来源；npm/archive/command 尚不支持。两套 Runtime 清单和组件分别解析，Codex 显式空 Hook 不继承 Claude 默认 Hook；目录提供静态兼容性及具体原因，员工不能保存不兼容选择。stdio MCP 的 cwd/env_vars 经共用私有启动器在三种 Runtime 保留。配置根的正常祖先别名先归一实际路径，根/受管目录本身仍拒绝链接。

- 使用已安装并登录的本机 CLI，真实执行命令。
- 员工从 Run 工作根或绑定仓库启动；以本机用户权限运行，目录不是沙箱。
- 同一成员后续调用恢复已绑定的原生会话；不同成员会话独立。
- 模型与思考等级透传 Provider 对应参数；模型目录来源见员工配置文档。
- 平台接受普通文字交接，不要求 Provider 通过业务结果 Schema 验证。

## 记录

持久事件保存固定生命周期、进展、失败类别、工具状态及关联。Provider 原始 stdout/stderr 不作为业务交付事实。

执行正文、公开思考、工具输入输出先脱敏和限长，再保存到 Run Files；事件只持引用。提示词保存为 Trace 绑定快照，查看时按需读取。快照失败只记诊断，仍继续调用员工。

原生会话 ID 绑定到 Trace；控制台的会话创建、恢复和初始化消息据此展示。Codex 内部占位 ID 不冒充原生 ID。

## 文件

交付文件和执行记录位于独立存储。Artifact 保留 Trace、路径、SHA-256 和文件副本；文件读取关联与完整性检查保护展示，不参与业务质量评价。

## 失败与诊断

Provider 最终错误保留原始措辞、退出码、路径和可用 stderr，仅脱敏凭据与提示词，不再替换成“Provider 执行失败”。完整诊断、栈和进程输出仍写私有日志，设置提供路径。错误分类只控制重试，不替代错误正文。

瞬时 Provider 故障最多自动重试 3 次，每次等待 3 分钟。次数用尽或非瞬时故障时，Run 标为 failed、Task 标为 blocked。

暂停与原生会话确实丢失时的一次重建按各自协议处理。错误期间禁止发送消息或 @ 其他成员，只能由人类重试原失败投递。重试保持员工、原生会话、消息引用、咨询链、累计 attempts 和失败 Trace，并在本轮输入动态加入“继续”，不创建协作消息。原投递优先领取，其他待执行投递保留。没有实际失败投递的工作区准备错误保留原队列，空队列才由经理启动。 `server/task-patrol.mjs` 每 10 秒检测运行元数据。存在执行中的 Trace/Dispatch 或正在准备的执行时跳过；已有可执行队列则继续队列；运行中没有执行者和待执行交接时，由 Store 创建经理巡检投递，异步调用 Orchestrator。单飞覆盖准备阶段，定时器不等待模型。错误、等待人类澄清、暂停、验收及结束不会触发经理推进；终态已有独立答疑队列仍可执行。经理根据状态和角色沟通记录继续协调，平台不评价业务结果。

扩展加载不再比较插件目录、资源目录和原始源副本的整树 SHA256；Python 字节码等目录内容变化不会阻断新任务或既有冻结引用。安装时仍记录目录摘要作为元数据，清单文件摘要、执行计划及实际读取的路径规则保持不变。Provider 环境继续设置 PYTHONDONTWRITEBYTECODE=1，以减少默认字节码写入；此变量不是写保护，Python -I 会忽略它。无需清理缓存、重装插件或改写历史引用。

退出桌面会终止其自有执行进程；重启依据持久状态恢复或记录中断。不要把桌面关闭描述为后台离线运行保证。

控制台展示已保存的公开 thinking 正文；敏感片段仍过滤，首尾空白与换行规范化不标为脱敏。历史正文为空时明确说明“未保存可显示的思考正文”，不以“已脱敏”占位，不补造未公开或未保存内容。

### Claude 后台等待与平台空闲计时

Claude Code print/stream-json 可以在 result 之后等待后台命令、子代理、Monitor 或计划唤醒，再执行后续轮次。平台按原生后台任务生命周期区分等待与活动执行：有已知后台工作或成功轮次等待时，停止无进展计时；后续执行重新启用。仅活动轮次既无后台工作也无可审计进展时才报空闲超时。不能把首个 result 当最终交付，也不能因十分钟后台安静就取消 TTS。等待由原生 CLI 的后台生命周期和等待上限管理；保留人类暂停/终止、API 重试计时、非零退出与结构化失败。参见 [Claude 官方说明](https://code.claude.com/docs/en/headless#background-tasks-at-exit)。

DeepSeek Harness 接入使用本机 dsh sdk（实测 0.2.2-rc.1），系统/角色提示词通过原生 systemPrompt.section 注入，字面模板不插值；用户消息只承载当前输入。通过 session/prompt 入队并以 session/wait 等待原生托管后续执行，检查完成原因和进程退出，不在第一条 turn/end 提前结算。取消终止调用进程组；会话缺失、非 JSON、token 上限和 SDK 不兼容均如实失败。仅助手公开正文/思考及工具事件进入脱敏内容，system/user/request header 不倾倒。详见 docs/25。

Runtime 展示名称为Claude Code、Codex、DeepSeek Harness、Cursor、Gemini CLI、Qwen Code、Kimi Code、Pi、OpenCode；固定 Provider ID、执行文件与能力边界见 [多 Runtime 接入](29-runtime-providers.md)。服务通过与执行相同的 CLI 环境检查可执行文件（不运行模型、不读取凭据）；Store 注入该只读事实，在 list/get 返回 installed 和实际 enabled。未安装或客户端 PATH 找不到可执行文件时 enabled=false、界面开关关闭并锁定，HTTP/CLI 拒绝修改 enabled 和发起新调用；安装检查不改写用户开关偏好、员工或 Task 冻结事实。安装/PATH 修复后重开客户端或重新进入 Runtime 设置重新读取；已安装但未登录不属于未安装。

跨 Runtime 扩展按 docs/26 的源标准计划执行。私有 Trace 物化 DeepSeek 原生子代理/官方 Hook 桥，peer 解析锚定实际 dsh CLI，版本不匹配拒绝含这些组件的调用。纯 Skill 不依赖 Hook 桥版本。原始安装源与历史冻结引用不重写。

源插件计划 v3 与旧 v2 的冻结边界、模型/工具映射及原生 YAML 私有投影见 docs/26；真实 ai-minions 验收通过独立来源目录导入和三个真实 Runtime 调用，不修改操作者插件/任务。

插件导入的定义错误隔离详见 docs/26：原始源保留，错误组件排除在原生执行副本外，三种 Runtime 接收相同有效部分及各自方言配置；执行时不放宽摘要与冻结计划核验。

Codex 在 Provider 确认 thread.started 之前出现明确鉴权/未登录错误时，JSONL 与 app-server 调用立即失败并释放进程；此时控制台没有原生会话 ID 是真实事实，不使用应用占位 ID 续接。JSONL 的连续错误事件计入有上限的重试等待，不会无限重置空闲计时。已确认会话的 Provider 原生恢复仍按最终成功/失败结算。登录修复后，手动重试启动新的 CLI 进程读取当前账号状态，无需删除员工；已有已确认会话继续原 ID。

任务执行内置 PostToolUse Hook 经调用级私有 socket 触发 Run Files 登记动态克隆仓库；基准只取明确 clone reflog 起点，私有持久记录不随提交/重试更新。CHANGE 与 diff 动态发现并按最深仓库归属比较；缺少起点明确提示仅未提交差异，读取/轮次结束补查，无额外协作消息或自动 Git 写操作。

Provider 重试和错误的详细正文通过 execution content 保存：错误类别/信息、HTTP 状态、请求 ID、重试次数/上限/延迟与可用 stderr 错误行。只提取允许的诊断字段，不序列化请求或整个 Provider frame；系统与用户提示分别脱敏，凭据过滤继续生效。持久事件仅保留摘要，控制台按 contentRef 展开。Provider 未提供的信息及旧记录不能补造。

同一任务不同成员可以并行调用 Provider，每个成员保留独立原生会话与串行输入。Runtime 注册键为 Run/员工、停止分组为 Run；暂停/终止向组内全部调用发送停止。模型共享任务工作目录，不提供自动 worktree 或 Git 合并。文件快照记录本轮观察到的内容，不证明并行修改的唯一作者。真实并发验收入口为 `BATON_TASK_PARALLEL_REAL=1 node scripts/test-task-parallel-real.mjs`，使用隔离 Electron/HOME/数据与实际 Claude。

插件/MCP 当前目录由 Store 数据库管理，Runtime 继续负责不可变文件与绑定/执行完整性。软删除解除所有员工的当前配置，不撤销已经冻结的调用；后续任务/沟通按新的当前选择运行。列表索引不会替代执行前校验。

任务附件在调用前由 Run Files 校验字节数、摘要与目录链，taskPrompt 的当前消息携带真实绝对路径及文件名，不将二进制嵌入提示词或数据库。附件读取失败明确使当前投递失败，保留原员工重试；不假定仅凭扩展名已读取图片。执行读取采用 Store 精简上下文，不复制全量审计和重复员工配置。

角色插件/MCP作为员工执行配置来源之一，派生时与直接选择按ID去重；Provider兼容和命名空间在保存时校验，冻结任务及已排队沟通不回写。扩展文件不迁入数据库。

## 资源和诊断预算

任务/沟通共享实例执行池：默认总并发 8、每 Provider 4；环境变量 `BATON_MAX_EXECUTIONS` 和 `BATON_MAX_PROVIDER_EXECUTIONS` 可设置 1–64。排队记录资源等待，暂停/终止可取消；各员工独立会话与同成员串行不变。模型目录缓存 30 秒、并发去重，账号/配置/二进制版本变动失效，界面刷新及 CLI `runtimes models PROVIDER --refresh` 显式重查。

诊断由独立 Worker 写 JSONL：普通队列 4 MiB、关键队列 6 MiB，超载普通日志记录丢弃计数，关键错误同步兜底，退出刷新。保留自有日志最多 256 MiB/30 天、10 MiB 分卷并保留当前分卷；不删除领域事件/Trace/Artifact。详细原始诊断仍先脱敏，不能从日志恢复凭据或完整提示词。


工作流文件上下文：经理调用前生成本Trace的私有workflow.md，内容取Task冻结快照，系统只提供绝对路径/SHA256与读取指引；不再内联整个JSON。文件生成失败由原投递记录错误，不调用Provider，也不回退使用当前模板。员工当前节点正文仍作为本轮职责增量传递。来源：server/run-files.mjs、server/orchestrator.mjs、server/prompts.mjs；详见docs/22。

新增原生 CLI Runtime 的事件、会话、模型目录和扩展边界见 [docs/29](29-runtime-providers.md)。本轮不将 Claude/Codex 插件方言直接标记为新 Runtime 兼容；未支持的扩展拒绝绑定，不能静默忽略。

新增原生 CLI 的调用可携带内部 `contextDirectories`：只由任务/沟通服务从当前消息的已存储附件路径派生，不作为公开配置输入。适配器把本轮 Trace 与附件目录映射为 Cursor add-dir、Gemini/Qwen include-directories，保证可读取工作流和上传内容；这不是操作权限或文件沙箱。

当前工作目录音视频元数据只读文件头；历史音视频快照在返回元数据或字节前核验完整 SHA-256。播放以独立 no-follow 描述符验证容器签名，由认证 HTTP 按请求字节流传输。该读取不扩大工作根/符号链接/凭据路径边界，不声明员工沙箱。

存储根切换不改变 Provider 协议、认证、原生会话 ID 或员工隔离。调用日志入口只复制 Runtime 路径引用并解析受管旧地址，随后仍执行清单/目录/计划 SHA256 校验；不改冻结 runtime、Skill 源字节或历史提示词。Git 托管凭据由认证实例的 credentials/ 单独读取，插件、MCP 位于本机配置目录，运行资料位于工作目录。详见 docs/30。

员工启动目录：新普通任务与自动化采用 `<工作目录>/tasks/<TaskID>/<RunID>`；沟通采用 Store 首次分配并持久保存的 `<工作目录>/communications/<会话ID>`，群聊成员共享文件目录但原生会话独立。既有任务路径不重写，已分配的沟通目录不随工作根切换；目录变更重建模型上下文并保留聊天历史。内部附件、提示词和执行内容仍由 Run Files 管理，详见 docs/30-storage-layout.md 与 docs/17-communication.md。

## 提示词输入精简

大输入正文经 Run Files 在调用前物化为私有 SHA256 资料文件，Provider 收到真实 path/摘要并按需读取；资料目录通过现有 contextDirectories 传递。冻结工作流提供稳定 Run 级入口且保留 Trace 证据。未修改 Runtime CLI 接入、系统指令原生通道或会话协议，文件读取仍计入上下文，见 docs/22。

裸 Skill 导入先包装为插件（根 SKILL.md 或 skills/<名称>/SKILL.md），原生加载、完整性与兼容性仍使用同一插件链路；不会自动安装技能声明的 CLI 或执行脚本。Git 更新保持冻结版本隔离，详见 docs/15、26。

Skill 的 allowed-tools/allowedTools 为可选元信息，不作为平台 Runtime 兼容性门禁；保留原字段，实际执行由目标 Runtime 自身规则处理。无需修改原始插件或历史快照，详情按当前规则重算，列表可通过检查兼容性刷新。


2026-11-14本轮真实验收使用官方Claude Code 2.1.325、Codex 0.167.2、DeepSeek Harness 0.2.2-rc.1。升级解决旧Claude缺少system-prompt-snapshot选项、旧DSH stdout混入目录日志的问题，未添加适配回退。验证包含普通App登录shell解析的实际CLI、原生会话续接、真实任务到人类验收及三Runtime私聊/群聊问答；resume系统指令另有请求形状检查，不能把模型输出服从性当请求未送达。后续仍应从官方来源更新并按实际executable验证。

存储清理会保留当前及可续接的冻结扩展引用和 MCP 对插件文件的依赖。按天数清理只作用于当前实例的运行日志分卷。Electron 日志与崩溃转储的合计用量只读。见[存储布局](30-storage-layout.md)。

用量在处理原生帧时交给 Store，累计型协议只接受最终回执。中途退出时，后续同会话的回执包含上次未结算的消耗。各输出模式的取值与累加边界见[原生用量来源](29-runtime-providers.md#原生用量来源)。
