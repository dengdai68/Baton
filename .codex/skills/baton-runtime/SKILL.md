---
name: baton-runtime
description: 为 Baton 新增 Runtime、调整已有 Runtime 能力、适配新版 Provider 协议或验收已有适配器时使用。指导验证原生能力、结构化交付、会话隔离、工具和真实任务。
---

# Baton Runtime 接入与验收

从 [仓库规则](../../../AGENTS.md)、[Runtime 契约](../../../docs/29-runtime-providers.md) 和 [适配器入口](../../../server/runtime/README.md) 开始。新增 Provider 时逐项执行下表；升级已有适配器时标出受影响的行。报告里保留 CLI 版本、实际模型、调用入口、预期、观测和阻塞原因。安装与打包遵循仓库规则。

| 验收项 | 操作与通过条件 |
|---|---|
| 发现与配置 | 从官方渠道安装当时最新版，核对本机版本、help 和该版本协议。用 App 和 Baton CLI 选择 Runtime，测空模型/思考等级继承默认、显式选择和连接探测；核实实际请求采用相应配置。在员工详情保存新设置后，已有任务的下一次 Trace 使用有效配置，旧 Trace 可追溯。 |
| 最终输出 | 验证单聊、群聊、员工和经理均直接返回正文，不传 outputSchema。用完整 JSON 和夹有 JSON 的长 Markdown 验证原文不变，不能从中提取协调动作。传输事件和独立的历史摘要仍按原生契约处理。 |
| 协调 MCP | 验证群聊和任务均不提供 send_message，检查任务 baton_task.resume_execution 持续可见、待验收恢复后同轮可提问，以及 baton_task.coordinate 可见范围、同参幂等、冲突拒绝、与 ask_user 互斥、失败时丢弃以及会话续接后切换 socket。运行 BATON_COORDINATE_REAL=1 node scripts/test-coordinate-real.mjs <provider> [model]，真实跑通正文点名、员工点回、群聊往返、经理 submit 与人类验收边界。群聊只唤醒明确点名者。缺失经理动作仅纠正一次。 |
| 会话与隔离 | 第一轮给随机口令并写文件，第二轮续接复述口令并修改同一文件，核对原生会话 ID。覆盖私聊、经理和普通成员；同一员工在另一个任务使用独立会话。切换 Runtime 再切回，验证旧约束和新增要求都能复述并继续工作；原生会话丢失时查看实际恢复记录。[历史契约](../../../docs/19-agent-history.md) |
| 工具、扩展与文件 | 实际调用已选择的 Skill、MCP，以及适配器声明支持的插件 Hook 和子代理；验证未选择的扩展不会加载、可选 MCP 启动失败时员工仍能回复。Codex 另测 skip_host_skill_discovery 缺失、空列表和探测失败时告警继续，允许原生自动发现本机 Skill，MCP 隔离和所选技能校验保持有效。分别使用员工记忆和历史工具，核对员工与任务归属。创建并再次修改工作文件，核对工作目录、文件内容及变更记录。[扩展契约](../../../docs/26-runtime-plugin-compatibility.md) |
| 调度与失败 | 真实经理派工、员工执行并交接、经理提交待验收；群聊定向提及正确成员。主代理等待子代理时仍应显示运行中。手动终止要停止实际执行并留下记录。区分可重试的临时失败与认证、配额、配置错误；失败或重试不得产生重复业务交付。 |
| Trace 与用量 | 核对原生开始、工具调用/返回、正文、结束、失败、取消到 Baton Trace 的映射，再在控制台、协作记录和泳道核对各自应显示的内容。验证会话/员工归属、脱敏、没有空摘要；按 Provider 的单轮或累计口径核对续接与纠正用量，保留真实的零和未知值。[Trace 契约](../../../docs/33-baton-trace.md) |

先用协议夹具覆盖难以稳定诱发的错误，再从 Baton 正常入口跑真实模型。可参照 [portable 验收入口](../../../scripts/test-portable-runtimes.mjs) 的真实模式和 [DSH 验收入口](../../../scripts/test-dsh-real.mjs)。真实验收使用隔离工作区，以新生成的随机值、实际文件、会话 ID 及任务待验收状态作为证据。区分「真实模型通过」「仅 CLI 协议通过」「受账号或环境阻塞」和「该版本无此能力」。最后执行仓库交付检查，核验安装包并清理测试资源。

## 新增或更新能力

1. 从 [Provider 注册表](../../../client/runtime-providers.mjs) 枚举受影响的适配器。先在 [能力矩阵](../../../docs/29-runtime-providers.md#任务仓库-skill-与-runtime-能力矩阵) 标注适用入口、原生参数、首轮与续接、默认值、限制和不支持时的行为。新 Provider 添加行，新能力补充相应列或专题表，并同步更新本技能的验收项。
2. 顺着 [分派入口](../../../server/runtime/local-cli.mjs) 检查 Claude、Codex App Server、DSH 和六种 portable 入口。检查默认配置、员工显式选择与调用级资源的合并次序。保留原生会话、插件完整性校验和调用结束清理。明确区分原生能力、平台适配和无法支持的行为。
3. 仓库 Skill 先跑 `node --test tests/repository-skills.test.mjs tests/native-skills.test.mjs tests/workspace-hooks.test.mjs`。Codex 普通轮和 Skill 轮均核对每轮一个 app-server。指令变化时验证 thread/resume、thread/inject_items 和 turn/start 同进程顺序、每步 60 秒、写入失败不投递和成功后退出不影响正文。用隔离任务验证无仓库、执行中 clone、下一轮发现、多仓库同名、同仓库多来源、员工已有绑定、符号链接、异常 YAML、移除与取消清理。新增 Runtime 时核对命令工具名称、输入及开始与完成事件 ID，验证只读跳过、连续命令延迟 5 秒合并、交接前登记和仓库内停止递归。核对私聊、群聊和探测不携带任务 Skill。不要为发现 Skill 直接启用整个仓库配置。
4. 每个目标 CLI 核对官方最新版本，运行 `BATON_REPOSITORY_SKILLS_REAL=1 node scripts/test-repository-skills-real.mjs <provider> [model]`，用仅存于 Skill 正文的随机值验证原生调用和交付文件。检查经理原会话再次派工或提交待验收。分别记录原生目录可见、实际读取、完成任务的证据。升级涉及协议变化时回到上表补测对应能力，在交付中列出版本和仍待验证项。

新增原生能力时在 server/runtime/native-capabilities.mjs 注册确需探测的开关，覆盖首次启用、已有记录补项、并发、重启、版本变更与异常后重查。动态 MCP、员工选择和握手仍按调用校验。

新增 Runtime 时核对 server/runtime/updates.mjs 的安装来源、版本格式和发布渠道，验证自动检查、重启缓存、手动升级与使用中互斥。无法识别的来源不提供升级。

补测 headless 入口 antigravity、grok、muse、trae、qoder 时，分别核对原生授权、--version、模型目录、启动参数、精确 ID 续接、MCP 配置清理和控制台四类正文。协议测试见 tests/headless-runtime.test.mjs。Muse echo 与登录失败只算协议或错误路径证据。
