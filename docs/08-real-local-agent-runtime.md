# 本机 Runtime

Codex 的 features list 结果按本机安装版本保留，调用阶段继续按工作目录查询 MCP。检测与失效规则见[原生能力检测](29-runtime-providers.md#原生能力检测)。

明确支持 skip_host_skill_discovery 时关闭本机 Skill 自动发现。探测未确认时省略该开关并记录原因和耗时，不中断任务或沟通。MCP 列表探测异常时自动使用 config/read 读取本机服务名，禁用未授权服务后继续执行。仅在两条路径都无法确认隔离时中断该次探测。CLI 无法启动、所选原生技能加载失败仍返回错误。

Gemini CLI 在普通任务和沟通中通过 --include-directories 允许访问工作目录所在文件系统根下的路径，读写仍受操作系统权限约束。保持原工作目录，不从新增目录自动加载记忆。结构化调用和格式纠正不扩大目录范围。

任务和沟通默认允许连续 3600 秒无进展，收到进展后重新计时。JSONL 和 Codex app-server 在首次明确 API 重试时暂停空闲计时，改用独立的 3600 秒连续重试期限。后续重试不续期，恢复进展后重新计算空闲时间。正常执行没有一小时总时限。手动停止、连接测试、指令同步和调用退出后的投递退避各自独立。

Claude Code 启动前核对平台 MCP 文件与本次 Bridge 声明，核对内容包含服务名、命令、参数和环境。无法验证或配置不一致时不启动进程。已授权服务的连接失败仍允许继续。

Claude Code、Codex 和 DeepSeek Harness 启动任务和沟通会话时，已选 MCP、历史与记忆服务独立初始化。某项握手失败时，本轮仍能回复并使用已就绪的工具；该工具需要在后续调用中成功连接后才能使用。

任务投递的 outputDirectory 和 Provider 进程的 BATON_TRACE_OUTPUT_DIR 都指向任务工作目录，包含已结束任务的后续咨询。

`server/runtime/local-cli.mjs` 适配 Claude Code 和 Codex CLI。连接配置、目录查询、环境与扩展加载由同目录模块负责；领域状态由 Store 和 Orchestrator 管理。

## 调用

- 使用已安装并登录的本机 CLI，真实执行命令。
- 员工从 Run 工作根或绑定仓库启动；以本机用户权限运行，目录不是沙箱。
- 同一成员后续调用恢复已绑定的原生会话；不同成员会话独立。
- 模型与思考等级透传 Provider 对应参数；模型目录来源见员工配置文档。
- 平台接受普通文字交接，不要求 Provider 通过业务结果 Schema 验证。

任务、沟通及所选扩展的配置规则见[员工配置](15-employee-runtime-configuration.md)。每类原生会话、参数和用量来源见[Provider 适配](29-runtime-providers.md)。

## 会话进程与执行上下文

员工同步等待原生子 Agent 时，父调用继续持有执行 Trace 和已认领投递。Claude Code 适配器跟踪 task_started、background_tasks_changed 和 task_notification，存在已报告的后台任务时会跳过静默超时。十秒巡检只在没有进行中的调用且队列空闲时请求经理推进。Runtime 自行脱离父调用的后台工作没有独立的 Baton 成员投递。

运行时读取用户的普通偏好，再应用当前数字员工的模型、思考档位和所选扩展。Claude Code 的输出预算及自动压缩环境参数通过子进程传入。 入口见 server/runtime/extensions.mjs 与 portable-extensions.mjs。

Claude/Codex 原生调用中先出现鉴权或连接错误、随后明确成功完成且进程退出码为 0 时，按恢复后的结果结算；旧错误事件保留供追溯，但不再把后续正文或调用状态标成错误。未收到成功完成、非零退出、或成功后再次失败仍按失败处理，保留最新失败原因。此规则适用于任务与沟通，不启动额外重试、不修改凭据或冻结配置。

Codex 在 Provider 确认 thread.started 之前出现明确鉴权/未登录错误时，app-server 调用立即失败并释放进程；此时控制台没有原生会话 ID 是真实事实，不使用应用占位 ID 续接。连续重试不会无限重置空闲计时。已确认会话的 Provider 原生恢复仍按最终成功/失败结算。登录修复后，手动重试启动新的 CLI 进程读取当前账号状态，无需删除员工；已有已确认会话继续原 ID。

Kimi、Gemini、Qwen、Cursor、OpenCode、Pi 在确认原生会话之前也做早期鉴权判断，但只在 Provider 尚未产生任何模型回复、思考或工具事件时生效：出现第一条此类事件即视为认证已成功，此后 stderr 中出现的 401/403/Unauthorized 文字（例如员工读取的代码或文档）不再终止调用。Kimi 只在本轮结束的 resume hint 中上报会话 ID，过去整轮都在做这项判断，曾因工具输出里的代码行号 401 或 ecode.Unauthorized 误杀并标记不可重试。

同一任务不同成员可以并行调用 Provider，每个成员保留独立原生会话与串行输入。Runtime 注册键为 Run/员工、停止分组为 Run；暂停/终止向组内全部调用发送停止。模型共享任务工作目录，不提供自动 worktree 或 Git 合并。文件快照记录本轮观察到的内容，不证明并行修改的唯一作者。

任务附件在调用前由 Run Files 校验字节数、摘要与目录链，taskPrompt 的当前消息携带真实绝对路径及文件名，不将二进制嵌入提示词或数据库。附件读取失败明确使当前投递失败，保留原员工重试；不假定仅凭扩展名已读取图片。执行读取采用 Store 精简上下文，不复制全量审计和重复员工配置。

支持附加目录的原生 CLI 调用可携带内部 `contextDirectories`：只由任务/沟通服务从当前消息的已存储附件路径派生，不作为公开配置输入。适配器把本轮 Trace 与附件目录映射为 Cursor add-dir、Gemini/Qwen include-directories，保证可读取工作流和上传内容；这不是操作权限或文件沙箱。

### Claude 后台等待与平台空闲计时

Claude Code print/stream-json 可以在 result 之后等待后台命令、子代理、Monitor 或计划唤醒，再执行后续轮次。平台按原生后台任务生命周期区分等待与活动执行：有已知后台工作或成功轮次等待时，停止无进展计时；后续执行重新启用。仅活动轮次既无后台工作也无可审计进展时才报空闲超时。不能把首个 result 当最终交付，也不能因十分钟后台安静就取消 TTS。等待由原生 CLI 的后台生命周期和等待上限管理；保留人类暂停/终止、API 重试计时、非零退出与结构化失败。参见 [Claude 官方说明](https://code.claude.com/docs/en/headless#background-tasks-at-exit)。

## 记录

持久事件保存固定生命周期、进展、失败类别、工具状态及关联。Provider 原始 stdout/stderr 不作为业务交付事实。

执行正文、公开思考、工具输入输出先保护已知配置值、结构化私密字段和提示词回显并限长，再保存到 Run Files；事件只持引用。本机诊断日志与执行正文保留普通文本，不按字符串格式识别凭据。已知配置值、结构化私密字段与提示词回显仍受保护。工具直接打印的其他凭据可能原样保存，分享日志前请检查内容。提示词保存为 Trace 绑定快照，查看时按需读取。快照失败只记诊断，仍继续调用员工。

原生会话 ID 绑定到 Trace；控制台的会话创建、恢复和初始化消息据此展示。Codex 内部占位 ID 不冒充原生 ID。

提示词快照在大小限制内原样展示系统指令与本轮输入，下方标记已确认原生会话 ID；未确认 Codex 占位 ID 不冒充原生 ID。控制台不显示重复范围说明和工具审计详情，不改变实际 Provider 指令分层。Codex 同一调用的完成阶段不重复保存已记录输入，首次在完成阶段出现或改变的参数仍保留，web_search action 亦保留；原始诊断不删改。

沟通同样保存公开 text/thinking/tools 和实际调用的 promptSnapshot，事件只持文件引用。内容位于 `communications/<会话ID>/.baton/<投递ID>/<尝试>/`，与附件分开；原生会话 ID 仅绑定到 Store 的投递尝试元数据，不进入通用审计。读取先验证会话/事件归属，再校验 SHA-256/字节；历史没有内容时不补造。

控制台展示已保存的公开 thinking 正文；不扫描正文中的敏感词，首尾空白与换行规范化不标为脱敏。历史正文为空时明确说明“未保存可显示的思考正文”，不以“已脱敏”占位，不补造未公开或未保存内容。

## 错误与私有诊断

扩展加载不再比较插件目录、资源目录和原始源副本的整树 SHA256；Python 字节码等目录内容变化不会阻断新任务或既有冻结引用。安装时仍记录目录摘要作为元数据，清单文件摘要、执行计划及实际读取的路径规则保持不变。Provider 环境继续设置 PYTHONDONTWRITEBYTECODE=1，以减少默认字节码写入；此变量不是写保护，Python -I 会忽略它。

Provider 最终错误保留原始措辞、退出码、路径和可用 stderr，仅保护已知配置值和提示词回显，不再替换成“Provider 执行失败”。完整诊断、栈和进程输出仍写私有日志，设置提供路径。错误分类只控制重试，不替代错误正文。

Provider 重试和错误的详细正文通过 execution content 保存：错误类别/信息、HTTP 状态、请求 ID、重试次数/上限/延迟与可用 stderr 错误行。只提取允许的诊断字段，不序列化请求或整个 Provider frame；保护系统与用户提示回显及已知配置值，不扫描正文中的敏感词。持久事件仅保留摘要，控制台按 contentRef 展开。Provider 未提供的信息及旧记录不能补造。

失败尝试由 Store 按[投递与恢复协议](03-domain-model.md)记录。私有诊断和并发预算见[性能架构](28-performance-architecture.md)。打包后的历史桥使用独立环境，授权与正文读取范围见[员工历史](19-agent-history.md)。

Codex 普通调用和 Skill 调用统一使用 app-server，单轮创建一个进程。初始化、Skill 准备、创建或恢复线程、同步指令及启动本轮等 RPC 各有 60 秒等待时间。指令写入成功后直接在同一线程发起本轮。匹配本轮的 turn/completed 确认成功且有正文后回收进程，退出状态不覆盖结果。

Codex 原生 app-server 的 reasoning 条目仅取公开 summary，用于任务和沟通控制台。

宿主可向原生 Runtime 注册保留名称 `baton_memory`，在绑定员工的库内检索、更正、遗忘和写入事实。员工配置与普通市场扩展不能覆盖这个名称。

Provider 子进程在原生启动环境上叠加 Runtime 默认变量和员工覆盖；使用当前登录账号的权限。Baton 管理的宿主、扩展发现与启动控制变量禁止覆盖。

`runtimeCapabilities` 描述 Baton 实际适配的能力。Codex app-server 先确认 thread 与 turn，再回放提前到达的该轮事件。OpenCode 在统计与结果提取之前过滤无关会话。

普通任务的人类澄清由执行范围内的 `baton_task.ask_user` 保存，返回 waiting 后释放当前执行，不保持 MCP 连接等待用户。

任务调用在校验员工插件之外合并本轮仓库 Skill，沟通和探测维持原入口。新接入及能力变更对照 [Runtime 能力矩阵](29-runtime-providers.md#任务仓库-skill-与-runtime-能力矩阵) 与 [维护技能](../.codex/skills/baton-runtime/SKILL.md)。

服务对同一 Provider 的调用和升级互斥，升级时新调用会被拒绝，请在空闲时执行。不会终止已有调用。其他进程和独立服务不在锁的范围内。安装失败后重新检查，无法保证外部安装器回滚。

Runtime 版本检查与调用协议独立。服务对已安装工具只读取版本并查询对应发布渠道，同时最多检查两项。升级仅由人类明确发起，不同 Runtime 可以同时升级，目标正在调用时拒绝升级。详见 [版本维护](29-runtime-providers.md#runtime-版本维护)。

Antigravity、Grok、Muse、TRAE、Qoder 的登录、命令与续接见 [Runtime 矩阵](29-runtime-providers.md)。CLI 的 stderr 保留在诊断日志中，非零退出仍上报失败。

## 本机 MCP 市场

本机市场服务经统一启动器执行。对于已分配的服务，运行适配器传递员工身份摘要，启动器检查文件并以独立 HOME 启动。未分配的员工不会收到服务定义。
