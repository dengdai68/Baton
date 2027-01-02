# 多 Runtime 原生 CLI 接入

Codex 的 mcp list --json 探测失败时，使用相同工作目录、配置档和隔离选项，通过临时 app-server 的 config/read 获取服务名。临时进程不创建会话或发送任务。两条路径均无法确认授权隔离时，在启动会话前停止。

Claude Code 仅接收调用私有目录中的 MCP 配置。平台文件与内存授权声明不一致时，在启动 CLI 前拒绝调用，初始化事件仍校验运行时实际报告的服务。

Claude Code、Codex 与 DeepSeek Harness 允许 MCP 服务独立启动失败。服务名被拒绝、握手失败或缺少工具时，员工继续使用可用工具。Claude Code 在初始化事件中记录未连接市场服务数量和平台工具状态。冻结配置完整性、未授权服务检查及 Provider 最终结果校验保持不变。

Gemini CLI 在普通任务和沟通中通过 --include-directories 允许访问工作目录所在文件系统根下的路径，读写仍受操作系统权限约束。保持原工作目录，不从新增目录自动加载记忆。结构化调用和格式纠正不扩大目录范围。

Claude Code 的 api_retry 只保留在执行记录中，控制台显示最终错误和平台重试计划。Antigravity 同一响应步骤的连续正文增量在落盘前合并，遇到工具、步骤变化或结束时分开。

Codex 的本机 Skill 隔离开关可选。探测失败时允许本机自动发现，仍检查所选 Skill 和 MCP，详见[员工扩展配置](15-employee-runtime-configuration.md)。

## 原生能力检测

每个实例在控制目录的 `runtime-capabilities.json` 独立保存本机 CLI 版本、入口文件标识和已确认的布尔能力。只记录 Baton 要用的开关是否受支持，不保存完整功能清单、启用值、账号或员工配置。与更新状态分开保存，远程版本查询失败不影响已确认能力。

目前仅注册 Codex 的 `skipHostSkillDiscovery`。启用或启动已启用的 Runtime 时补齐缺项，并发调用共享同一次检测。重启、再次启用和定期检查复用同一安装版本的结果，包括明确不支持。安装变更由启动检查、现有版本检查和升级后的本机验证识别。空、异常或不可解析的列表不认作不支持，不写入结论，下一次版本检查可重试。正常执行只读结果，工作目录中的 MCP 与所选 Skill 仍每次核对。

## 适配速查

从 [Runtime 清单](../client/runtime-providers.mjs) 核对命令、模型与思考等级，再查 [仓库 Skill 矩阵](#任务仓库-skill-与-runtime-能力矩阵)、[插件兼容性](26-runtime-plugin-compatibility.md)、[会话指令](22-prompt-assembly.md) 和 下文的用量表。表中记录 Baton 使用的接口，版本升级时按真实请求重新验证。

| Runtime | 应用指令与会话 | 正文与协调 | 适配代码 |
| --- | --- | --- | --- |
| Claude Code | 追加指令文件，关闭旧快照，指定 UUID 或 --resume | 最终文本 + MCP | [local-cli](../server/runtime/local-cli.mjs) |
| Codex | 每轮一个 app-server，精确线程 ID，指令变化时同进程同步 | 最终文本 + MCP | [local-cli](../server/runtime/local-cli.mjs)、[App Server](../server/runtime/codex-app-server.mjs) |
| DeepSeek Harness | SDK 私有会话，systemPrompt.section | 最终文本 + MCP | [dsh](../server/runtime/dsh.mjs) |
| Cursor | 应用指令与本轮输入分段，--resume | 最终文本 + MCP | [portable](../server/runtime/portable-cli.mjs) |
| Gemini CLI | GEMINI_SYSTEM_MD，--resume | 最终文本 + MCP | portable |
| Qwen Code | --append-system-prompt，--resume | 最终文本 + MCP | portable |
| Kimi Code | 首轮 Agent 文件引用成员指令文件，--session | 最终文本 + MCP | portable |
| Pi | 私有会话文件、显式工具与扩展 | 最终文本 + MCP | portable |
| OpenCode | 独立服务的 baton Agent，--session | 最终文本 + MCP | portable |
| Antigravity CLI | agy --print --output-format stream-json，--conversation | 最终文本 + MCP | [headless](../server/runtime/headless-cli.mjs) |
| Grok Build | grok --prompt-file --output-format stream-json，--resume | 最终文本 + MCP | headless |
| Muse Code | muse exec --json --prompt-file，--session-id | 最终文本 + MCP | headless |
| TRAE CLI | traecli exec --json，exec resume | 最终文本 + MCP | headless |
| Qoder CLI | qodercli --print --output-format stream-json，--resume | 最终文本 + MCP | headless |

共享项包括任务、单聊、群聊、员工绑定 Skill、独立 MCP、取消和 Trace。可调用工具取决于场景及员工职责。插件中声明的子代理、Hooks、命令和工具权限需逐组件核对目标方言。普通员工交接支持文字，格式校验和业务验收相互独立。

## 瞬时失败

任务和沟通默认在连续 3600 秒无进展时停止本次调用，持续有进展的调用可超过一小时。单次调用中，JSONL 适配器识别到 API 重试或 Codex app-server 报告将重试时，Baton 从首次重试起最多等待 3600 秒。此期间不叠加普通空闲超时。Provider 自己可能更早返回错误；调用结束后再按投递策略判定是否重试。

任务与沟通在 Provider 调用边界分类原始错误。429、500、502、503、504、529、连接重置、DNS 临时失败、请求超时、限流、过载和两种 API 连续重试看门狗可重试。鉴权、权限、每日配额耗尽、余额不足、计费失败、参数或配置错误和缺少可执行文件立即停止。原生会话丢失沿用独立恢复协议。

Gemini 的 quota exceeded 若带每分钟限额、rate limit 或明确的短时重试时长，按瞬时限流处理。RESOURCE_EXHAUSTED 配合秒级或分钟级时长也可重试。时长提示取小于一小时的值，明确的每日配额、鉴权及计费错误优先。重试时间沿用投递策略。

## Baton Trace v1

各原生调用产生版本化事件并绑定平台记录 ID。十四种 Runtime 的事件与来源映射见[Baton Trace](33-baton-trace.md)。

## 决策与边界

Claude Code 的自定义网关目录按 GET /v1/models 分页读取，保留原始模型 ID，认证仅在服务端使用。

固定 Runtime 目录包括 Claude Code、Codex、DeepSeek Harness、Cursor、Gemini CLI、Qwen Code、Kimi Code、Pi、OpenCode、Antigravity CLI、Grok Build、Muse Code、TRAE CLI 和 Qoder CLI，每项保留独立模型、思考等级及可用开关。共享 `client/runtime-providers.mjs` 管理 ID、标签、执行文件与真实参数词汇（`runtimeDisplayName` 组合标签与模型用于交接记录），App、Store、HTTP、CLI 不各自维护不同目录。

适配器复用已有进程执行、取消、空闲检测、脱敏日志及调用注册，不建立第二个任务引擎，不直接访问领域 Store。任务、自动化和沟通走同一个 Runtime 分派器。仅凭原生事件确认会话，后续显式传精确会话 ID；不使用“最近会话”，不将平台占位 UUID 当作已创建会话。OpenCode 的 `ses_` ID 保留合法下划线。

Qwen 的指令摘要和快照取实际传给 --append-system-prompt 的文本。Claude 与 Codex 的续接及超时由[指令传输](22-prompt-assembly.md#provider-适配)规定。

只在原生完成事件及正常进程退出后接受最终文本；非零退出、明确错误、缺少完成及会话 ID 不匹配均失败。公开正文、思考和工具调用写现有 Trace 内容，原始帧和凭据不进入持久审计字段。结构化输出要求交给原生参数或本轮指令；最终业务响应仍由现有解析和协调逻辑解释。

新增 Runtime 提供任务、沟通、模型设置、会话续接、控制台、基础 Skill 插件和 MCP；Claude/Codex 插件的 Subagent/Hook 方言不直接宣称兼容，所选不支持扩展在现有市场绑定校验中明确拒绝。按组件整体兼容计划开放插件，独立 MCP 支持全部十四种 Runtime，不能静默忽略选中扩展或加载全局插件替代。新增 Runtime 不改写当前员工、冻结任务或全局账号配置，产品不自动安装或升级全局 CLI。

无法通过原生命令安全查询模型目录时返回明确错误并保留手工输入，不编造模型/档位。安装只读检查执行 PATH；未安装的槽位仍可见，但不能启用、测试或启动。账号登录继续由各 CLI 自己管理。

OpenCode 使用 `opencode api --standalone model.list` 查询模型及变体元数据，只投影可公开模型字段。Gemini 的应用系统指令通过私有 `GEMINI_SYSTEM_MD` 文件传递，按成员创建稳定的私有 `GEMINI_CLI_HOME`；继承普通用户偏好以及账号、模型和连接环境，仅加载所选 Skill/MCP，关闭未选择的 Hook，并显式跳过目录交互信任提示；Qwen追加系统指令，Kimi Code 2 使用创建时绑定的 Markdown Agent，每轮从私有指令文件读取最新应用说明，Pi追加系统文件，OpenCode 使用本轮私有 Agent 配置、独立服务器及关闭自动更新。Cursor没有独立系统指令参数时，显式在本轮消息前缀传入应用指令，属于传输能力限制，不能声称为原生system角色。新增适配器通过相同私有历史桥加载 baton_platform、baton_task、baton_conversation，不另造历史接口。

## 原生接口依据

- [Cursor Headless 输出](https://docs.cursor.com/en/cli/reference/output-format)：print、stream-json、精确 resume。
- [Gemini Headless](https://geminicli.com/docs/cli/headless/)：init/message/tool/result 流。
- [Qwen Headless](https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/headless.md)：stream-json、session_start、resume。
- [Kimi CLI](https://github.com/MoonshotAI/kimi-code)：`-p`（自带自动许可，不与 `--auto` 混用）、stream-json、精确 session；原生终结 `session.resume_hint` 才确认会话。
- [Pi JSON](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/json.md) 与 [CLI](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md)：session header、message_end、agent_settled、session 文件。
- [OpenCode CLI](https://opencode.ai/docs/cli/)：run --format json、--session、--auto；以本机帮助确认实际版本支持。

实现入口 `server/runtime/portable-cli.mjs`；验证入口 `tests/portable-runtime.test.mjs` 与隔离客户端 `scripts/test-portable-runtimes.mjs`。夹具只证明协议处理，真实模型验证单独记录，缺少安装/账号不能宣称通过真实执行。

## 启动与续接

| Runtime | 调用约束 |
| --- | --- |
| Cursor | 精确 `--resume`；账号由 `cursor-agent login` 管理 |
| Gemini CLI | 原生系统文件与 `--resume`；首次在 `gemini` 登录 |
| Qwen Code | 私有 QWEN_HOME 投影连接设置与所选 Skill/MCP；QWEN_RUNTIME_DIR 保留原生会话存储；原生 `--resume` |
| Kimi Code | Markdown Agent 仅创建时传入 |
| Pi | 原生 JSON / 精确会话，显式关闭未选择扩展 |
| OpenCode | 独立服务器；v2 Agent/system；MCP、Skill 原生策略默认拒绝并精确放行所选名称；未选择的原生插件配置拒绝加载 |
| Antigravity CLI | [非交互模式](https://antigravity.google/docs/cli/headless/)，agy login，独立 HOME 引用原生统一登录标记，按 conversation_id 续接。通过本次 --settings [仅放行当前内置 MCP](https://antigravity.google/docs/permissions/?tab=cli)，不修改全局权限 |
| Grok Build | [官方 CLI](https://x.ai/build)，grok login，独立 GROK_HOME，按会话和员工保留 sessions 与 agent-host，--rules 追加指令。合并连续思考片段，按原生函数名和调用 ID 配对工具及结果 |
| Muse Code | [非交互执行](https://dev.meta.ai/docs/muse-code/extending)，muse login，按服务器传 -c mcpServers.name，使用同一 UUID |
| TRAE CLI | [中国版非交互执行](https://docs.trae.cn/cli_non-interactive-execution)，traecli login，-c mcp_servers 覆盖本轮服务，绑定 thread_id |
| Qoder CLI | [脚本模式](https://docs.qoder.com/cli/run-in-scripts)，qodercli login，--strict-mcp-config 和 --append-system-prompt，绑定 session_id |

OpenCode v2 的 `run --session` 在 ID 不存在时会创建会话。因此续接先用精确 ID 执行只读 `session export --sanitize`，仅校验退出状态，流式丢弃所有输出；不缓存或复制历史，不把导出内容写入控制台。未找到会话走现有明确恢复路径，不在旧 ID 下静默新建。

Kimi 的创建时 Agent 指向按执行成员键隔离的 `.baton/runtime-context` 私有指令文件；续接只更新该文件，不改写原 Trace。没有原生终结提示时保留调用记录，不能声称已有可续接会话。

Cursor 原生插件、MCP 与 Skill 缺少统一的调用级关闭接口，因此为每位执行成员使用稳定的私有 CLI HOME、CURSOR_CONFIG_DIR 与 CURSOR_DATA_DIR。投影原生模型、权限、网络与其他普通偏好，不继承全局扩展；macOS 引用现有默认加密钥匙串数据库，文件认证引用原账号文件，由 CLI 自行读取，不提取令牌。工具仍以本机用户权限运行，应用指令明确给出原用户目录及 Git/SSH 等命令的 HOME 用法；这不是文件访问沙箱。

Gemini 的系统设置覆盖要求 root 所有权，不能用用户私有文件冒充系统设置。因此在 `.baton/runtime-context/<成员执行键>/gemini-home` 维护稳定的原生配置与会话缓存，投影用户普通偏好和连接字段，当前员工提供扩展。OS 钥匙串仍由原生 CLI 读取；旧 OAuth 文件通过 `GOOGLE_APPLICATION_CREDENTIALS` 引用，适配器只读文件元数据，不读取 token 字节。原始文件变动仅使该成员的派生认证缓存失效，全局配置和账号不改写。

新六种适配器在合成实际应用指令（含原用户目录及输出格式）后再发布唯一一次提示词快照；历史桥不提前保存不完整的原始输入。Gemini 以最后一个工具轮次之后的助手文本作为最终结果，避免把工具前旁白拼接进交接 JSON。未确认原生会话的失败轮次不推进输入消费游标。

Cursor、Gemini、Qwen 显式加入本轮 Trace 与当前消息附件的上下文目录，避免原生文件读取工具拒绝工作目录之外的工作流/上传文件。目录由已有归属校验后的文件元数据派生，App 与 CLI 的任务/消息入口共用，不开放任意原生启动参数。

Cursor 的 result.result 包含整轮助手转录（含工具前旁白），不能覆盖最终助手消息。适配器以最后一个完整 assistant 信封的文本块作为最终输出；只有没有 assistant 文本时才回退 terminal result。所有旁白仍保留在控制台，避免把转录拼入业务交接 JSON。

## 扩展投影

复用市场完整性校验、组件级兼容计划和冻结引用；`portable-extensions.mjs` 只物化调用级原生 Skill/子代理/MCP 配置，不拥有 Store 状态、不安装全局扩展。六种 Runtime 均提供原生 Skill 加载及 stdio MCP；HTTP/SSE 复用现有 mcp-launcher，凭据只由私有引用读取，不进入命令行或提示词。Skill 及相对支持文件保留在私有插件副本，注册名按插件命名空间区分；原生加载器负责发现与按需读取，不把正文拼入系统提示词。

插件是组件整体兼容的安装单元；原生尚无经验证等价映射的 Hook、子代理或专用 Skill 行为明确拒绝，不静默丢弃。市场兼容性属于可重新计算的目录摘要；显式检查更新当前目录元数据，不迁移配置、不改写不可变安装文件、员工绑定或历史任务快照。App 与 CLI 共用检查命令。

原生事实来源：Cursor `--plugin-dir` 与 [插件规范](https://prod.cursor.com/docs/reference/plugins)、[Gemini 原生 Skills](https://geminicli.com/docs/cli/skills/)、[Qwen Skills](https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/skills.md)、[Kimi MCP](https://moonshotai.github.io/kimi-code/en/customization/mcp.html)、Pi 已安装官方 CLI 的 `--skill`/`--no-skills` 及 MCP 配置实现、[OpenCode v2 Skills](https://opencode.ai/docs/skills/) 与 [MCP](https://opencode.ai/docs/mcp-servers/)。以安装版本的真实调用证据为交付门禁。

配置细节：Cursor 用 `--plugin-dir` 加载仅含选中 Skill 和无工具约束子代理的原生包装目录；Gemini 使用私有 `.gemini/skills` 与 `mcpServers`；Qwen 私有 HOME 隔离其他工具的全局 Skill，禁用项目/扩展/内置 Skill 层并仅提供私有用户 Skill；Kimi 用真实父目录 `--skills-dir` 和包含 `${base_prompt}` 的 Agent 模板，保留原生环境及 Skill 目录；Pi 用 `--no-skills --skill` 精确选中、显式加载内置 MCP 及所选子代理扩展，MCP 设置 `exposure:direct`；OpenCode v2 使用 `skills` 数组和 `mcp.servers`，按精确 ID 设置 `skill.use`/`mcp.use` 例外，不禁用 Provider 必备原生插件。

检查兼容性：App 市场详情的“检查兼容性”与 `plugins check-compatibility ID` / `mcps check-compatibility ID` 调用同一受认证 POST `/:id/compatibility`，重新验证安装并由 Store 仅更新目录 providers/compatibility/components/warnings。列表从配置目录分页读取，不在列表请求中全量解析磁盘。角色绑定按当前兼容性计算，不依据过期安装清单 providers 拒绝新增 Runtime。

员工选择新 Runtime 并绑定既有角色时，HTTP 先验证组合扩展，再由 Store 按该角色相同不可变扩展 ID 补齐缺失目标的派生执行计划；已有目标计划、角色选择及历史快照不修改。此为配置命令的按需解析，不在启动或读列表时迁移数据。

## 独立子代理原生投影

Gemini/Qwen/Kimi/OpenCode 使用原生子代理定义及工具选择；Pi 使用官方扩展 API 注册选中子代理工具，并像官方独立子代理扩展示例一样启动独立 Pi 进程/会话，传递冻结正文、继承父模型、限制源工具、等待真实结果并联动取消。不引入第二个 Task 引擎，不写 Store，不用父模型冒充独立审校。Pi 扩展由原生加载器提供 TypeBox，无新增应用依赖；源码仅在 Trace 私有目录物化，普通后台不导入原生扩展依赖。

Cursor CLI 的 Markdown 子代理接口只提供 readonly 而非等价 tools/disallowedTools 选择：含这些源约束的子代理仍明确不兼容；不删除约束或改成提示词承诺。没有工具约束的定义可以加载。需要完整工具选择时须使用其他已兼容 Runtime，不能把宽松工具集当作等价映射。

## 模型与思考选择

Cursor、Gemini 和 OpenCode 的非空 effort 需要 model。OpenCode 也接受模型目录声明的自定义 variant，须是安全的单行标识。其余 Provider 按已登记档位校验。
原生模型目录的候选来源：Cursor --list-models；Gemini models --output-format json；Kimi provider list --json 只投影 models 的名称/档位，忽略 providers、鉴权和地址；Pi --list-models；OpenCode 原生 API 模型元数据；Qwen 使用本机 modelProviders 与官方 OAuth 模型别名。目录输出统一 label、levels（id/default），来源和错误不展示私有配置。未知模型允许手工输入，不将未知能力误判为无思考。设置/CLI 使用同一模型校验。思考参数只写本轮原生配置/参数/环境，不写全局账号配置，冻结任务的选择不变。

原生思考传递：Cursor 从已列出的同族档位变体映射原生模型 ID（保留 fast），手工参数化模型使用 effort 覆盖；Gemini 3 在私有 modelConfigs.overrides 为选中模型设置 thinkingLevel（minimal/low/medium/high），Auto 和仅 token-budget 模型保持默认；Qwen 私有 model.reasoningEffort；Kimi 每轮 KIMI_MODEL_THINKING_EFFORT 并按目录 supportEfforts 校验；Pi --thinking（包括 max）；OpenCode --model provider/model#variant。目录错误不把原生 stdout/stderr 或 cause 附到公开错误，缓存只保留投影结果。

思考配置原生依据：[Gemini modelConfigs](https://geminicli.com/docs/cli/generation-settings/)、[Qwen model.reasoningEffort](https://github.com/QwenLM/qwen-code/blob/main/docs/users/configuration/settings.md)、[Kimi 环境变量](https://www.kimi.com/code/docs/en/kimi-code-cli/configuration/env-vars.html)、[OpenCode 模型变体](https://opencode.ai/docs/models/)。Cursor/Pi 参数以当次最新版原生 help 和真实目录为准。

Skill 可选字段 allowed-tools/allowedTools 不再构成六种 Runtime 的不兼容原因；源和调用投影保留字段，平台不据此增加工具授权或限制。其他特殊字段/Hook/子代理工具选择及完整性校验不变。已有目录通过 App/CLI 检查兼容性刷新，不必重装。

Cursor、Gemini、Qwen 和 Pi 的成员配置投影包含普通用户偏好。Kimi 在专属临时目录读取配置，混合 Hook 的 TOML 按字段筛选，结束后清理。OpenCode 的用户配置、显式配置文件及内联 JSONC 偏好与当前成员的 Agent、策略、Skill 和 MCP 配置叠加。

## 原生用量来源

下表对应 Baton 选择的非交互输出模式。字段未出现时保存 null，只有原生 Claude 结算金额计入美元合计。插件工具结果、价格表、Pi 的 price-derived cost 和 OpenCode 的本地 cost 均不参与费用统计。

| Runtime | Token 来源与计数边界 | 美元 | 续接语义（累计 / 单次） |
| --- | --- | --- | --- |
| Claude Code | 最终 `result.modelUsage` 包含 CLI 内部请求。各模型的 inputTokens、outputTokens、cacheReadInputTokens 和 cacheCreationInputTokens 分别求差，再合计。 | 总额取 total_cost_usd 差值，各模型取 costUSD 差值 | 会话累计 |
| Codex App Server | thread/tokenUsage/updated 按 threadId、turnId 匹配本轮。每次模型响应取 tokenUsage.last，通过 total 辨别重复通知并保留已结算响应的线程位置。 | 未提供 | 单次，汇总本轮的响应 |
| DeepSeek Harness | assistant/message 的 data.usage 或流中最后一个 usage chunk。同一 turn/step 替换，llm/retry-started 后另计。 | 未提供 | 单次 |
| Cursor | result.usage 的 inputTokens、outputTokens、cacheReadTokens、cacheWriteTokens、reasoningTokens。中间 usage/model_call 按 model_call_id 去重，result 为最终值。 | 未提供 | 续接语义未经真实验证，沿用单次处理 |
| Gemini CLI | result.stats 的 input_tokens、output_tokens、cached、total_tokens，stats.models 提供模型拆分。 | 未提供 | 单次 |
| Qwen Code | 顶层 result.usage 的 input_tokens、output_tokens 和可选缓存计数，包含助手消息以外的内部请求。 | 未提供 | 会话累计 |
| Kimi Code | 非交互 stream-json 的 PromptJsonWriter 输出助手、工具、重试及续接提示。 | 未提供 | 无数值用量 |
| Pi | message_end 的助手 message.usage（input、output、cacheRead、cacheWrite），同一消息只计一次。 | 未提供 | 单次 |
| OpenCode | step_finish 的 part.tokens（input、output、reasoning、cache.read/write），按步骤 ID 累加。 | 未提供 | 单次 |
| Antigravity CLI | result.usage 的 input_tokens、output_tokens、cache_read_tokens 和 thinking_tokens | 未提供 | 单次 |
| Grok Build、Qoder CLI | result.usage 可用时读取明确的输入和输出计数 | 未提供 | 单次 |
| TRAE CLI | turn.completed.usage | 未提供 | 单次 |
| Muse Code | run.usage 中单模型的 input_tokens、output_tokens、cached_tokens 与 reasoning_tokens，多模型不推算 | 未提供 | 单次 |

累计型 Runtime 缺少最终计数时沿用上一份基线。见[调用用量](03-domain-model.md#调用用量)。

跨 Provider 汇总保留各原生分项。展示的 totalTokens 优先取 Provider 的明确总数，否则只合并互不重叠的分项。Claude、Cursor、Pi、DSH 和 OpenCode 的缓存需另计；OpenCode 的 reasoning 也需另计。

原生工具配置可同时登记 baton_platform、baton_task、baton_conversation 和 baton_memory，后者的员工和来源由宿主设置。

## 正文与协调

所有适配器都须支持无 outputSchema 的最终文本和按调用注入的私有 MCP。任务与沟通不下发最终输出 Schema，不运行格式纠正。CLI 自身的 JSONL、SDK 事件以及内部历史压缩的结构化输出仍按各自契约处理。

单聊不加载交互服务。任务和群聊通过最终正文 `<mention:员工ID/>` 定向投递，经理派工、成员咨询与完成回报共用这一格式。普通 @姓名、引用和代码示例不唤醒成员。任务中 baton_task 始终提供 resume_execution，按投递职责提供 coordinate 和 ask_user。每轮使用独立 socket，不能依赖原生会话缓存的旧工具或旧环境。真实验收要看工具回执、成员实际收到的指令、原生会话 ID 与最终待验收状态。

十四种 Runtime 的实际子进程接收环境变量。设置中的连接测试和模型目录使用 Runtime 默认值；任务与沟通调用另外应用员工覆盖。

同一连接只修改模型或思考等级时沿用原生会话。跨 Provider 交接仅给出查询指引，详见 [提示词组装](22-prompt-assembly.md)。

## 适配契约与切换

每个 Provider 显式声明传输、结构化输出、纠错和会话能力，未接入的控制操作不得当作支持。Baton 以执行尝试、原生会话和轮次共同判定事件归属。仅归属本轮的事件能确认输入、累计费用或结束调用。回放只保存经过白名单投影的协议事件类别、相对顺序、匿名句柄和结束结果，不保存提示词、参数、工具内容或身份凭据。
切换 Provider 时新会话通过 MCP 按需查询既有执行与历史，无额外摘要调用。模型和思考等级变化不触发跨 Provider 交接。

各 Provider 的普通任务执行都可注册同一 `ask_user` 工具；保存成功后忽略迟到的协调输出，经理不因缺少协调动作而重试。

## 任务仓库 Skill 与 Runtime 能力矩阵

任务经理和成员共用同一规则。每次调用复用本次执行循环登记的有效 Git 根（Run 根及普通目录下遇到的第一层仓库，仓库内部的子仓库不自动加载），按仓库读取下列三个目录的直接子目录中的 `SKILL.md`。不改变 cwd、交付目录、原生会话 ID、冻结插件选择或员工配置。单聊、群聊、连接探测不经此入口。使用 Runtime 上报的命令开始和结束事件，按工具调用 ID 配对。同一 Run 内最后一条可能写入的命令结束 5 秒后更新登记，期间新命令重新计时。只读工具、明确只读的命令不触发登记。交接前和执行循环结束时处理待登记的变化。已知仓库的 Skill 每次重新投影，当前轮不热加载。未上报命令的外部新增仓库可能要等下次登记。历史会话中已读过的文字不会被撤回。

| Runtime | 同一仓库同名优先顺序 | 原生入口 | 续接与限制 |
| --- | --- | --- | --- |
| Claude Code | .claude → .agents → .codex | 临时插件，经 --plugin-dir 加载 | --resume，每轮传入，保留空 setting-sources |
| Codex | .agents → .codex → .claude | App Server 的 skills/extraRoots/set、skills/list、skills.config | thread/start 和 thread/resume 精确启用员工及仓库路径，无 Skill 仍用相同入口，跳过额外根注册和技能列表查询 |
| DeepSeek Harness | .agents → .claude → .codex | skill-filesystem.customSkillDirs | 会话独立 DSH_HOME，默认根关闭 |
| Cursor | 同上 | 仅含 Skill 的临时 Cursor 插件 | --resume，纠错轮仍用原限制 |
| Gemini CLI | 同上 | 私有 .gemini/skills | --resume，按轮重建 |
| Qwen Code | 同上 | 私有 QWEN_HOME/skills | --resume，原生会话存储独立 |
| Kimi Code | 同上 | --skills-dir 指向真实目录 | 不依赖符号链接目录发现 |
| Pi | 同上 | --no-skills 配合显式 --skill | 精确会话文件 |
| OpenCode | 同上 | skills 搜索目录和 skill.use 允许名单 | 独立服务，其他名称不自动放行 |
| Antigravity CLI、Grok Build、Muse Code、TRAE CLI、Qoder CLI | 同上 | 以名称及 SKILL.md 路径给出所选资料索引 | 由模型按需读取，不注册全局技能、子代理或 Hook |

表中为适配器配置契约。CLI 解析成功、模型能看到目录、实际调用成功要分别验证。版本、登录、模型和原生会话缓存可能影响结果。其他能力按下文的原生协议、[插件兼容](26-runtime-plugin-compatibility.md)、[DSH](25-dsh-runtime.md) 和 [Trace](33-baton-trace.md) 核对。增加 Runtime 或修改任何一项能力时，同步本表及 [维护技能](../.codex/skills/baton-runtime/SKILL.md) 中的验收项。

### 发现、命名与信任范围

- 仓库来源取自 [工作区登记](../server/workspace-hooks.mjs)，不按普通目录名称推断仓库，不重复遍历工作区。Git 根的三个隐藏目录是专门的发现入口，与文件树隐藏规则独立。已移除或登记失败的仓库跳过。
- 支持标准静态 Markdown，要求 name、description 和正文非空，文件上限 512 KiB。跳过路径上的符号链接、损坏的 YAML、禁止模型调用的定义和内联命令。优先级以同一仓库内首个有效的同名定义为准，同目录按目录名排序。多个仓库同名时都保留。
- 例如 frontend 和 backend 同时声明 build，都会生成以 repo-build 开头、带仓库名与稳定短摘要的独立名称。员工原有名称与版本不变。描述指出相对仓库路径，正文注明原 Skill 目录供读取相对资源。所有成员可看到同一任务的仓库 Skill，由模型依照描述选择，目录不构成访问权限隔离。
- [临时投影](../server/runtime/repository-skills.mjs) 只生成名称、描述、正文和必要的加载清单，不导入仓库配置、MCP、Hooks、子代理、安装脚本或额外授权字段。原始目录不写入，调用结束回收。Skill 正文仍可能引导员工调用工具，使用前应了解仓库来源。项目指令文件 AGENTS.md / CLAUDE.md 继续由各原生 Runtime 处理。
- 排查时先分清任务和沟通，核实仓库是否已在调用开始前登记，再核对有效目录、声明格式和同名优先级。检查最终传给 Provider 的目录、启用名单和实际工具调用。只看到文件、只通过连接探测或只拿到 JSON 响应，都不能证明 Skill 已经生效。

任务中的 Kimi 指令目录和 Cursor、Gemini、Qwen 私有配置目录按运行、成员及 Provider 区分，不能用每轮变化的 Trace ID 代替。每轮重建 Skill 和 MCP 选择。


**目录边界**。以上仓库发现的主要场景是 Run 下独立 clone 的子仓库。若直接在进程 cwd 中放入原生 Skill 或配置，仍受原有隔离检查约束。例如 Cursor、Gemini、Qwen 遇到 cwd 内无法隔离的 .agents、.claude 或 .codex 技能目录会拒绝启动。不要为绕开这一检查放开全局或项目扩展。

## Runtime 版本维护

服务启动 30 秒后检查所有已安装项，之后每 6 小时复查。进入运行时列表时补查没有结果或距上次检查已满 1 小时的安装，重新启用时立即检查。列表显示可用版本和更新按钮，点击才升级。不同 Runtime 的升级可同时进行，各自核验安装结果。同一 Runtime 正在调用、检查或升级时不接受升级。CLI 仍可手动检查和升级服务主机上的单项安装。根据 PATH 首个可执行文件的真实位置识别来源，npm 全局包按原 prefix 安装已检查的稳定版本（DSH 同时允许 RC 到 RC，禁止跨渠道）。原生安装使用自身更新器，其渠道可能与公开版本不同，完成后复查实际版本。未知来源交由原安装工具处理。

| Provider | npm 全局包 | 原生安装 |
| --- | --- | --- |
| Claude Code | @anthropic-ai/claude-code | claude update |
| Codex | @openai/codex | — |
| DeepSeek Harness | @deepseek-ai/dsh | — |
| Cursor | — | cursor-agent update，ACP 版本目录 |
| Gemini | @google/gemini-cli | — |
| Qwen | @qwen-code/qwen-code | — |
| Kimi | @moonshot-ai/kimi-code | kimi update --yes |
| Pi | @earendil-works/pi-coding-agent 或 @mariozechner/pi-coding-agent | — |
| OpenCode | @opencode/cli 或 opencode-ai | — |
| Antigravity、Grok、Muse、TRAE、Qoder | 官方原生安装程序，识别当前版本 | 尚无已核验的升级源，使用厂商更新工具 |

不自动安装缺失工具，不接收自定义更新命令，不修改会话或模型协议。配置冻结不固定外部二进制版本。控制目录的 runtime-updates.json 缓存已完成检查的版本、来源和时间。重启按当前安装重新识别，仅恢复匹配的版本，绝不恢复执行中的操作或从缓存读取安装命令。

仅查看状态时不运行 CLI。自动和手动检查、升级前复核及安装后验收均读取实际入口的 `--version`。包清单不能单独证明升级成功。安装器失败返回 `reason=install`，目标入口变动、无法执行、输出无效或版本与预期不符返回 `reason=verify`。核验失败时只报告已读到的实际版本，无法读取时为 null。

### 非交互 CLI 的验证边界

五个 headless 入口共享取消、超时、原生会话校验、输出格式校验和调用结束清理。模型目录分别读取 agy models、grok models、muse exec --list-models、traecli models --json、qodercli --list-models。目录无法读取时可手动输入模型或使用原生默认。版本可读或目录可见都不代表模型已授权。平台使用本机登录，不代替账号授权。仅原生输出明确提供的能力才写入记录，登录失败时不能声明任务、MCP 和续接已验收。

## 本机 MCP 市场

Codex、Claude Code、DSH 与 portable 适配器共用本机 MCP 启动协议。冻结配置路径、摘要和服务名之后附加员工身份摘要，仅本机服务需要此参数。
