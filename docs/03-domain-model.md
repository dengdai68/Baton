# 领域模型

员工历史 MCP 目录返回 detailTool，移除 cli 字段。详情按调用员工身份限制，当前任务工具仍绑定本轮执行。无需重置数据。

任务普通交接和员工咨询答复不自动唤醒发起者。明确交回提问者时恢复其等待的投递，普通答复只结清等待。经理正式节点派工后的汇总、人类答复后的续接保留。协作消息按 Run 内写入顺序从 1 编号。

任务咨询和澄清的答复可附上同一 Run 内接收者发出的原问题。引用仅供理解本轮答复，不新增投递，也不推进原问题的回执。

领域规则由同一个 Store 和事务执行。对应实现位于 `server/store/`。

## 目录、任务与成员

新任务的 repositoryMode 为 workspace，repositorySources 和 repositoryBindings 为空，员工从 Run 工作根启动。已有任务的仓库引用、成员与工作流快照继续按冻结值读取。
普通任务的 kind 为 manual；自动化 Task 的来源字段见[触发与确认](27-automations.md#调度与完成)。

任务创建接受可选 teamIds 和 memberAgentIds；至少选一人或一个团队。Store 展开可用团队中的 active 成员，与显式员工合并去重，校验显式 managerAgentId 为最终员工集合中的一位可用员工；显式停用/删除员工、停用/不存在团队、数组内重复 ID 拒绝。teamIds 不持久化，不恢复旧 teamId 团队绑定。任务不再使用任务优先级，废弃字段明确拒绝；冻结事实和人类最终确认不变。

| 对象 | 含义 |
| --- | --- |
| Agent | 数字员工及当前运行配置 |
| Role | 共用提示词与插件/MCP选择，供员工按有序 roleIds 多选绑定 |
| Team | 可复用的数字员工集合 |
| Workflow | 节点、人员需求、自然语言交付及交接关系 |
| Task | 人类目标、独立成员和冻结配置 |
| Run | 一次任务执行与整体协调状态 |
| Dispatch | 持久化投递、尝试和重试安排 |
| Trace | 一次员工调用、原生会话和提示词引用 |
| Message | 带发送者、接收者和 conversationId 的协作消息 |
| Artifact | 绑定 Trace 的不可变文件快照元数据 |
| Decision | 员工记录的决定 |
| Event | 生命周期与执行审计事实 |

普通任务可设置 pinnedAt 作为列表置顶时间。取消置顶或归档时清空；置顶操作保留任务执行状态和最后活动时间。

导航的待处理任务数按任务当前状态查询普通未归档任务。等待澄清、待验收、执行中断、暂停和阻塞属于待处理。历史运行和缺少任务主记录的运行不参与统计。

任务人类消息可提供 `clientRequestId`（8–100 位 ASCII 字母、数字、下划线或连字符）。ID 仅在同一 Run 内唯一；Store 将该 ID、原命令的 SHA-256 摘要（正文保留原始空白；省略正文与附件-only 空串等价，省略/null 接收人及回复等价；附件按 ID 顺序）与原始 queued/resumed/interactionOnly 回执随 Message 在同一事务保存。相同 ID 和命令返回原消息及 `replayed=true`，不新增事件、消息、派工，不唤醒执行；首次为 `replayed=false`。重放先于当前状态/归档门禁，因此消息保存后进入失败、已回答或归档仍能确认原事实。相同 ID 改命令返回 HTTP 409；未保存的新命令仍遵循全部原有门禁。未提供 ID 沿用一次新发送语义，不按正文或时间猜测重复。认证与执行协调规则不变。`/collaboration` 与 CLI 输出保留 `clientRequestId` 用于精确认领；仅内部 Message.clientRequest 保存摘要和回执，不进入协作展示。

员工删除为 `status=deleted`、`deletedAt` 的持久标记，目录/选人/团队和群聊成员列表不再显示，禁止编辑和新投递；自动移除当前团队与独立群聊的成员引用，取消尚未执行的沟通投递并留审计。已运行沟通可以保存最后答复，但不再唤醒其他员工；正在执行的任务保留全部冻结成员继续完成。任务协作中的旧发言与控制台证据保留；员工 Tab 不列出已删除者。已删除员工不再阻止当前角色/扩展退役，冻结调用仍使用已保存的提示词/文件。

角色（Role）提供名称、纯文本提示词及插件/MCP选择，是一组员工可共用的应用系统配置；不是员工类型、职责标签、工作流人员绑定或权限规则，不进入派工/选人逻辑。员工以有序、无重复的 `roleIds` 数组绑定零个或多个角色；`updateAgent` 省略保持不变，`[]` 解除全部绑定，null/重复/未知 ID 拒绝且不部分保存。每个角色的提示词按数组顺序加入应用系统/developer 指令，不自动消解冲突、不参与派工权限。Task 创建把整组 `roleSnapshots`（各 ID、名称和当时提示词）随员工/经理快照冻结，Run 再克隆；后续角色编辑、重排、解绑或删除不影响在途与历史任务。沟通在发送和显式重试时保存当时的整组角色；排队/历史投递不改写，角色变化不重建原生会话。任一当前员工（含停用）绑定的任何角色均拒绝删除，列出引用员工；解除绑定后可删除，冻结文本仍保留。当前写协议不再接受 `roleId`；已有非空旧员工绑定须在旧版本解除后升级或由操作者显式重新初始化配置，不自动迁移/清除真实实例。无绑定员工初始化为 `roleIds: []`。已有历史 `roleSnapshot` 作为冻结事实仍可原样读取和执行，不从当前角色补查。旧 `role` 遗留字段仍废弃。角色增删改记录 `configuration.role_created/role_updated/role_deleted` 审计事件。

Task 创建时冻结独立员工集合与工作流配置；历史已冻结的仓库配置保留，角色提示词文本随员工快照一并冻结。这份创建记录保留原值，后续 Trace 按调用时的员工配置执行。

运行中成员由 Run.participants 冻结快照与 removedParticipantIds 投影；添加成员冻结当前配置，移除不删除历史，重新加入复用原快照。必须保留当前经理；经理原始员工 ID 在写入口映射为 Run 身份，映射后拒绝重复。执行中、待投递或等待回复的成员不能移除。失败、已结束及待验收 Run 不允许编辑。成员变化仅产生审计事件，不插入协作消息。待人类澄清时仅接受精确 replyToMessageId 回复，拒绝新指令。员工改名同步当前 initials，已冻结成员身份不回写；分页协作和工作区概要的显示标签按 ID/sourceAgentId 使用当前名称，同名不同 ID 不合并，缺失员工保留消息快照。该展示解析不修改冻结成员、原始消息或执行会话。

工作流选择可省略、null 或空字符串；Task 保存 workflowTemplateId=null 与固定“默认协作”单节点 delivery 快照，经理按目标协调，普通/自动化沿用各自人类边界。不从目录隐式选模板。非终结 Run（包括失败、待验收）可修改成员，但归档、完成、取消拒绝；经理和未结投递成员不可移除。

普通任务草稿复用 Task.status=backlog，仅 kind=manual、未归档且没有任何 Run 时可通过 PUT /api/tasks/:id 编辑。接受 title、objective、memberAgentIds、teamIds、managerAgentId、workflowTemplateId 的非空部分对象，未知字段明确拒绝；省略保持，工作流 null/空字符串恢复默认协作。成员与团队选择都省略时保留成员，提交其中任一字段则以两者展开并集替换全部成员；省略经理保持原经理，若其不在新集合中须显式另选。每次保存复用创建校验，重新冻结当前所选成员、经理及工作流；不可用成员/团队与已删除工作流均拒绝，失败保持原草稿。Task ID、createdAt、工作目录及受管标志保持，不创建 Run、投递或目录、不调用 Provider。App 草稿标题/编辑入口复用创建表单，支持保存修改或保存并开始；CLI tasks update ID --file patch.json [--workflow ID_OR_NAME] [--start] 等价。保存和启动是独立命令，启动被拒绝或响应不确定时保留修改、先查询状态再决定，不重复保存/创建。启动后原冻结任务和历史保持不可编辑。

经理为任务身份：Task创建必须提交managerAgentId（非空员工ID，属于展开后的memberAgentIds且active），不按Agent.kind推断或自动选择；所有员工均可担任。managerSnapshot保存该员工原配置，memberSnapshots保存其余员工；Run继续使用独立经理别名/sourceAgentId和冻结会话，不修改全局员工类型。Agent.kind字段保留但不参与选人、成员增删或任务角色判断，新建默认business；App移除类型输入与标识。Run启动后经理不更换、不能移除；任何其他员工均可作为普通成员加入。已有Task/Run冻结事实保留；旧自动化需显式编辑选择经理，不迁移或猜测。

## ADR · 任务成员的归属

背景：人类可能从多支团队组建一次任务的执行人员。
决定：创建时展开团队并冻结独立的成员集合与本次经理。
后果：之后编辑或删除团队不改写在途任务及其执行历史。

## 工作流模板

工作流 artifactPaths 是工作目录内建议交付位置（文件或目录），可为空，不再限定/补齐 docs。持久化与冻结配置保留原路径，不进行路径迁移或重置。当前文件/CHANGE覆盖所有普通业务路径，repos 仍可保留历史冻结检出或员工自行准备的仓库及初始提交关系；读取排除内部元数据、凭据和符号链接。执行快照记录各业务路径，仍受20MiB单文件与5000文件上限，快照失败不是员工执行权限或任务结论；大文件可在工作目录查看元数据并下载，不能冒充已保存不可变快照。

工作流仍是项目经理参考的自然语言协作图，不是自动执行引擎。当前 App 与 CLI 共用 `nodes` 和 `edges`：节点最简只需 title，type 为 process（默认流程）或 condition（条件判断），description 保存完整说明，id 省略按数组顺序生成 node_N；staffingGuidance 可空，保留 deliverable、artifactPaths 等补充要求。position 为可选画布坐标 {x,y}，均为 -100000 至 100000 的有限数，仅用于呈现。最多100个节点、300条连线，正文最多20000字符。

每条 edge 包含 id（省略生成 link_N）、source、target、condition（默认空，最多2000字符的自然语言分支条件）、description、dependency（默认false）和 handoff（默认true）。同向节点对唯一，不能自连或引用不存在节点；至少启用一种关系。普通交接允许返工回路，只有 dependency 关系禁止成环。提供 edges 时它是关系来源，nodes.dependsOn/handoffFrom 若同时提供必须一致，Store 输出这两个派生字段；省略 edges 时由节点关系生成连线，不维护两套独立关系。空 edges 表示没有连线。

总体说明在两行文本框内直接修改，显示行数不限制正文长度，与图元素一起保存或放弃。编辑和删除图元素只改变待保存模板；任务创建冻结节点、连线及正文，后续模板编辑不改变 Task/Run。经理每次调用从该冻结快照生成私有 workflow.md，系统指令只给文件路径、SHA256和读取要求；员工收到当前节点说明与交付指令。原生会话、并行派工、失败恢复、人类确认和自动化验收边界不变。

条件节点以菱形呈现，经理结合实际证据从出线选择满足条件的一条继续，未知条件先澄清；不同时执行互斥分支。流程节点仍可把独立工作交给多人并行。条件与交接说明进入冻结文件，平台不求值表达式、不自动裁判业务结果；不要求草稿图的所有出口均已连好。

未填写交付要求时，流程节点默认交付可验收文件，条件节点默认说明判断证据与理由并交回经理，不要求每次判断生成独立文件。

工作流当前写入规则：process节点最多一条出口连线（包含前置依赖和普通交接），多出口必须显式改为condition；所有创建/完整替换入口和新Task冻结当前模板时使用同一Store校验。已有模板读取及已冻结Task/Run不改写、不推断类型；编辑存在多出口的流程节点时先显式转换。edge可选sourcePort/targetPort为top/right/bottom/left，省略交由视图自动选侧；四边端口只影响呈现，不改变source/target和协作执行。

## 协调与运行状态

多人任务指令保存一条消息，recipient.type 为 agents，members 保存接收成员的 id 和 name。每位成员的投递独立关联同一个 sourceMessageId。

问题、修复与验证通过角色消息报告。输出出现 defects、resolvesDefectIds 或 verifiedDefectIds 时明确拒绝，提示使用 summary、consultation 或 handoff。
业务结果与文件证据由参与者判断；读模型不从旧清单生成替代消息。

任务由经理首次推进。员工、经理、人类均可向其他任务参与者发送消息；不得 @ 自己。模型使用 handoff.recipientAgentId 定向交接，普通任务通过 baton_interaction.ask_user 向人类澄清；经理仍通过 managerDecision 明确工作节点和接收者或提交人类验收。人类指定员工时直接送达，不因该员工尚无节点分配而转发经理。

新 Run 从 running（进行中）开始；planning/review 只保留既有冻结记录语义，界面统一显示进行中。错误中断 failed、待人类澄清 awaiting_human、待验收 awaiting_acceptance 是需要人类处理的三种自动停止状态；人为暂停和终止仍由用户控制。非瞬时业务调用失败或自动重试额度用尽时中断整个任务并拒绝新消息/答疑/跨成员派工，修复后只能显式重试原投递。重试给该员工的动态输入加“继续”，不创建协作 Message，失败历史保留。

每10秒巡检只检查运行元数据，异步触发各 Run 的执行，不等待模型。没有执行中的 Trace/Dispatch：先继续已有可执行投递；没有待执行投递且没有待答人类问题时，Store 建立一次经理巡检投递，让原经理会话读取当前状态与沟通记录继续推进。单飞覆盖准备阶段，错误、等待澄清、暂停、验收和结束不触发经理。

Dispatch 的 sourceMessageId 只关联同 Run 消息，用于追溯实际接手执行，不改变输入游标。无法关联的投递留在执行查询，不伪造角色沟通。

经理通过协调决定安排后续节点、员工和人类交接。没有下一步时可请求人类验收；平台记录决定，不核对节点完成率、业务结论或文件证据。员工可以普通文字交接。普通任务完成由人类确认。

每次 Run 按冻结工作流保存 workflowNodeStatuses，未设置的节点为 pending。仅执行中的负责人通过 baton_history.update_workflow_nodes 原子更新任意子集，可并行、跳过或返工。派工、执行、等待与任务验收不推断或清空节点状态，节点状态也不触发调度、验收或权限变更。

任务协作的人类新消息未提供 recipientAgentId（省略或 null）时，由 Store 路由给该 Run 的冻结项目经理；显式指定仍校验当前 Run 成员。精确澄清回复继续由 replyToMessageId 决定接收人，普通消息不能隐式回答待答问题。已完成/暂停/终止 Run 的无指定消息仍为经理答疑，不恢复业务执行；失败 Run 拒绝新消息，先重试；已归档继续只读。

同一 Run 内不同员工可并行，同一员工（含经理）的 claimed 投递/原生会话串行。经理可返回 managerDecision.assignments 数组，每项包含 nextNodeId、nextAgentId、instruction；一次派工须全部验证通过才记录定向协作消息和队列，拒绝重复员工、自指派和混合决策。单人 nextNodeId/nextAgentId/instruction/rationale 是同一协议的单项简写，归一为 assignments 后由同一 Store 命令校验、生成定向指令与投递。instruction 可省略，此时使用本轮 summary，其次 rationale；显式空值或非文本拒绝，不丢弃指令。验收仅接受 nextNodeId=null、nextAgentId 省略或 null，不允许同时带派工 instruction。等待其他员工结果使用 managerDecision.wait=true，须存在其他未完成工作；不增加人工开关、不由平台判断业务依赖。经理可在其他员工执行期间处理已返回结果、追加派工，只有没有其他业务投递/执行时才能请求验收。

队列只阻塞同一员工，不让忙碌成员阻塞其他人；经理及员工在执行期间收到的新消息排队，完成后及时唤醒。失败达到停止条件时标记整项任务并停止领取新投递，已领取的其他员工允许收尾并保存结果/排队交接；在途调用收尾后，一次人工恢复将同一 Run 中所有仍失败的业务投递原子地重新排队。Run.retryingDispatchIds 记录本批原投递，允许不同成员并行、同成员串行以及必要的咨询链，全部收尾后才放行无关排队工作。再次失败时只重试尚未解决的投递。暂停/终止覆盖全部成员进程，failed 也允许显式终止为 cancelled；重启回收全部在途调用，失败 Run 保持失败且不自动重试。人类澄清停止新投递，在途调用同样收尾。共享目录和任务累计 CHANGE 保持不变，不自动隔离或合并 Git，不以文件快照推断并行员工的独占修改归属。App/CLI 使用同一执行与查询协议，无并行开关或新增配置字段。

协调协议拒收与业务执行失败分开处理：拒收事务不产生任何派工、等待问题或验收状态，原始角色报告、文件事实和失败 Trace 保留。Store 把具体原因及原 Trace ID 保存在原 Dispatch 的 routingError，立即在同一成员会话中安排一次格式纠正；纠正仍失败则停止该投递并标记整项任务 failed，巡检不再空转。人工重试继续原投递并重新给予一次纠正机会。反馈只进入本轮输入和控制台审计，不生成系统协作消息，不把模型回复文件当作投递成功回执；瞬时 Provider 重试与协调纠错单独计数。

合法验收遇到仍在执行、排队或等待答复的工作时，记录延后决定并在其他工作结束后请经理重新协调；延后投递不阻塞后续员工报告，也不消耗协议纠正次数。原始 nextNodeId=null、nextAgentId 非空或同时携带 instruction 属混合决定，明确拒绝，不静默验收。

同一轮包含 `summary` 与 `consultation` 时，先将非空且与问题正文不同的报告保存为普通角色 Message，再保存问题和等待关系；两条消息关联同一 Trace/本轮输入。缺少报告或正文与问题相同不另造消息，协调失败仍回滚路由并保留原报告；不从控制台补造旧 Message。

自动化的触发、重叠、删除和验收例外由[自动化契约](27-automations.md)定义。

## 会话、失败与恢复

瞬时 Provider 故障按原投递自动重试，最多 3 次，每次等待 3 分钟。非瞬时错误或额度用尽才停止原投递，Run 进入 failed、Task 进入 blocked，等待人工恢复。

自动重试等待期间 Run 保持运行。计数按投递累计，与总尝试次数独立。成功或人类恢复时清零；暂停停止业务领取，取消终止排队投递。服务重启继续使用原到期时间。dispatch.retry_scheduled 的 data.autoRetry 包含 attempt、limit 和 nextRetryAt，终止事件以 autoRetryExhausted 标识额度耗尽。
多个成员同时执行时，其他成员可继续工作。显式继续暂停的任务或 retry-now 可提前释放等待并重置额度。

暂停与原生会话确实丢失时的一次重建按各自协议处理。错误期间禁止发送消息或 @ 其他成员，只能由人类重试原失败投递。重试保持员工、原生会话、消息引用、咨询链、累计 attempts 和失败 Trace，并在本轮输入动态加入“继续”，不创建协作消息。原投递优先领取，其他待执行投递保留。没有实际失败投递的工作区准备错误保留原队列，空队列才由经理启动。 进入验收或完成时取消平台协调跟进投递，结算只保留审计事件，不显示协作消息。

任务成员每轮采用员工当前有效配置，员工被删除或当前配置失效时沿用冻结值。任务和沟通按 Provider、可执行文件与原生 profile 判断连接是否相同。比较指纹时固定原模型名，仅切换模型或思考等级复用已有会话。连接变化、沟通启动目录变化或原生会话丢失时建立新会话并保留交接标记。跨 Provider 时交接全部公开协作或本会话可见历史，历史不重新投递。标记只在本轮真实输入得到确认后清除，摘要调用和启动失败均不确认。Trace 记录实际 Runtime（`trace.runtime`），`session.runtime_changed` 记录连接切换。

Task、Run、Trace、Artifact 和历史消息保留关联。删除配置时保留实际引用关系；归档与终止不抹去历史。清除数据只能通过显式管理员入口。

员工每次执行使用冻结的身份与独立的原生会话。指令摘要、消息游标和确认条件见[提示词组装](22-prompt-assembly.md)。Provider 错误分类见[原生适配](29-runtime-providers.md#瞬时失败)。

## 读模型与事件

Orchestrator 使用 getRunExecutionContext 并定向读取投递所需消息；工作区读取通过 getRunTask/getRunArtifact 验证归属。Trace/Artifact 只投影员工 ID 和名称，执行日志另行分页。

验收报告由当前 acceptanceRequest 的 Trace 和经理身份关联到已保存的经理消息。若无原文则留空。文件版本按路径递增。文件修改或删除保留各自的版本 ID。Python 虚拟环境与工具缓存目录从产物投影排除，原始历史保留。

协作记录只展示员工、经理、人类之间的沟通 Message；系统提示、启动、投递、重试和结算事件不作为记录行。底层不可变事件、Dispatch 和 Trace 继续保留，关联执行元数据供查询。消息保存本轮 `startMessageId`，对应 Trace 的 `inputMessageId`；“本轮控制台”按该 ID 打开、定位本次提示词，不受日志分页影响。成员原生会话贯穿任务且彼此隔离，每次执行拥有独立输入轮次 ID。 接收人表示实际处理对象，不代表私密范围；未指定对象的发言只显示发送者。

`GET /api/bootstrap` 返回目录摘要；`GET /api/runs/:id/workspace?view=summary` 排除 Runtime 日志；`GET /api/runs/:id/console` 按成员、Trace 与游标分页。完整执行正文与提示词使用各自按需读取接口。

任务协作附件：runAttachments 保存 id/runId/name/path/bytes/sha256/createdAt 元数据；消息以 attachmentIds 引用同一 Run 已登记文件并冻结 attachments。每条最多10个、单文件20 MiB；有附件可无文字。普通指令及精确澄清回答共用附件校验，错误/归档/自动化不接受人类上传；任务删除随 Run 删除元数据和文件，历史消息引用不随员工变更重写。Store 深拷贝使用 structuredClone，避免 JSON 中间字符串上限；工作区 Trace/Artifact 的 agent 仅含 id/name，完整冻结成员保留于 Run。

工作空间更新通知只从成功提交的 journal 变化产生。客户端重新读取任务、沟通或控制台记录；通知本身不作为业务记录保存。

调用正文、文件版本、工作目录和访问规则分别见 [Baton Trace](33-baton-trace.md)、[文件读取](13-local-artifact-rendering.md)和[历史查询](19-agent-history.md)。

## 调用用量

每个任务 Trace 和沟通 delivery 的每个 invocation 保存一份 `usage`。provider、model 表示本次调用的运行时与模型。
inputTokens、cachedInputTokens、cacheWriteInputTokens、outputTokens、reasoningOutputTokens 使用原生计数口径，缺失值为 null。
costUsd 只接受 Claude 报告的美元费用，costSource 为 provider 或 unavailable。modelUsage 保存按模型的单次调用明细，调用总数只计一次。历史记录缺少 usage 时显示「未记录」。

任务 `run.memberSessions[agentId]` 和沟通 `conversation.sessions[agentId]` 的 `usageBaseline` 只属于该记录的原生 sessionId。新建或重建会话时设为 null，表示从零开始。收到最终累计回执后，Store 在一次保存中写入本次调用差值和归一化累计基线。基线随 SQLite 持久化，跨重启保留。Runtime 交接、原生会话丢失或人工重建时重新从零开始。

Claude 先按模型及字段求差，再合计 Token。总费用取 total_cost_usd 的差。Codex exec 和 Qwen 对各自最终回执逐字段求差。没有最终回执的失败调用保留原基线，其消耗随同一会话下一张有效回执计入。若 Provider 重置某字段，该字段采用当前值，其他字段仍按差值计。调用记录以 `baseline: "reset"` 和 `resetFields` 指明受影响分项。

新调用的 `usage.scope` 为 `invocation`。旧会话缺少 usageBaseline 字段时，首次续接的累计回执只用于建立基线，调用记录的计数和费用均为 null，`baseline: "missing"`。控制台和报表显示「未记录」。旧版 Claude、Qwen 与未区分传输模式的 Codex 续接记录保留原始历史；报表只计这些调用的次数，排除无法核实为单次的用量。

汇总以调用开始时间归属，时间区间左闭右开。costCoverage 的 reported / total 分别为报告费用的调用数和全部调用数，零美元也算已报告。没有已知费用时费用为 null。

通知偏好属于设备呈现设置。平台凭据由部署文件提供，设备列表仅描述连接。通知设置与人类验收各自独立。

任务统计以 Task 为键汇总全部 Run，重放或替换同一 Trace 回执不会增加调用次数。概要只显示 Token 与已报告美元费用，员工与模型维度可通过用量 API 和 CLI 查询。

任务目录按最新 Run 的有效数字员工展示成员（排除人类和已移除成员），经理引用其来源员工 ID。草稿使用当前选择的成员。创建快照与已发生的 Trace、交接仍保留当时的身份。

任务成员资格与经理别名随 Run 冻结。每个新 Trace 从员工目录解析当前人设和绑定角色，固定本轮署名、调用资料和成员目录。已删除员工沿用任务快照；历史 Trace 通过当次的提示词快照核验。

单次投递可由用户手动终止，保留原 Trace 和回复。后续消息可以创建新的投递。

手动终止最后一个活跃业务 Trace 后，Run 和 Task 进入 paused，Run 标记 idlePatrolStopped。下一条新指令恢复业务协作；重发原指令保留挂起状态。有其他执行中的成员时，只结束选中的 Trace。

数字员工的 runtime.modelOverride 与 runtime.effortOverride 记录员工显式选择；runtime.model、runtime.effort 为有效值。运行中的 Trace 保留已冻结的配置。

手动终止正在重试的投递会解除该投递的重试限制。恢复运行时，已记录手动终止的旧投递也会释放残留限制，让现有队列按原顺序领取。

任务概要展示已报告的费用合计。调用费用的覆盖率由用量报告单独提供，缺失的费用不计为零。

普通任务和自动化 Run 处于 awaiting_acceptance 时，向经理或任意成员发送的普通消息均为 inquiry，答疑期间及答复后保留 Task 和 Run 状态、验收请求和交付评审。空闲巡检不追加经理总结。只有显式发送 resumeExecution=true 的追加要求才撤回本次验收并恢复 running。已完成或取消的轮次按 inquiry 回答并保留终态。自动化员工仍不能发起人类澄清。

员工保存自己的 Runtime 环境变量名称，值与 Runtime 默认值位于私有配置。经理按源员工 ID 取值；同一员工在任务与沟通的下一次调用使用相同覆盖规则。

### 普通任务的项目归属
工作空间的 projects 目录保存 ID、唯一名称、颜色和归档时间。颜色由 Store 在创建时随机分配并持久化。独立创建、随任务新建与更新均不接受 `color` 输入。已存项目无需重新初始化。普通任务的 projectId 可空，缺省与 null 均为独立任务。新建时同时提供 newProject 可在同一事务创建项目和任务。归档只停止接收新任务，原任务仍可查看或移出。批量归类仅写归属，保留 Run、协作历史、文件路径、排期与员工快照。自动化独立管理。

### 员工记忆修订

员工目录中的一条记忆指向该员工库的一个有效版本。更正时沿用范围、来源和期限，新版本指向原版本，原版本退出召回。即使只改变大小写或改回旧文案，旧 ID 也不能再次指向当前内容。删除标记当前版本已忘记，保留历史事实。原有 Trace、冻结快照和会话不变。

群聊答复协议新增必填 action，适配器须同步更新，已有历史无需重置。话题以 parentId 关联根群，继承成员且拥有独立会话。任务的 sourceChat 不可编辑。停止以 rootMessageId 为范围，单员工停止只取消同根该员工的后续唤醒。

群聊与话题未点名时投递给全员，显式点名时仅投递给所选员工。创建和更新不再接受 `replyMode` 或 `defaultAgentId`，已有群忽略旧策略，不重置历史。任务公开消息按员工确认背景接收，另按 Dispatch 确认本轮待办接收。

群聊 answer、report 与原 ask、delegate 逐条关联。所有动作仅向 mentionAgentIds 指定的成员投递，同根共用 12 次接力额度及停止状态。回复关联本身不会唤醒员工。

一次 `ask_user` 用 `questions` 批量提交 1 至 5 题。整批只创建一条提问消息，返回共用的 `questionId`、`sequence` 和 `questionCount`。整批答复引用该 ID，原子保存为一条新消息。多题用 `clarification.questions` 和 `clarificationAnswer.answers` 冻结有序题目及答案。只有全部校验通过才恢复原投递。其他待答问题仍阻塞执行，暂停时可收答且保持暂停。单题保留直接答复格式，多题逐条提交不再接受。单选题和多选题均可设置 `allowInput`，默认 `true`。设为 `false` 时隐藏输入框，答复必须至少选一项且不能附加文字。
