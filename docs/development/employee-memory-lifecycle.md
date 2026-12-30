# 数字员工记忆生命周期报告

研究版本为 mcp-memory-service 13.3.0，提交 4e48c94。存储分析以 Baton 拟采用的本地 SQLite-vec 后端为准。本文前四节描述上游行为，第五、六节给出 Baton 的产品策略与验收条件。Baton 当前使用 Node worker 和同一离线模型，现行实现见[记忆模块](../../server/memory/README.md)。[上游源码](https://github.com/doobidoo/mcp-memory-service/tree/4e48c94ac2beebfb21c1bd2c6d97000676f7e846) · [员工隔离实验与接入方案](employee-memory-proposal.md)

## 一、记忆从哪里来

一条记忆有正文、内容哈希、类型、标签、元数据及时间信息。模型每次运行的上下文有限；记忆服务把选中的信息存到上下文之外。下次使用时，需要有人发起查询，再把返回的文本交给正在工作的模型。换模型后仍可使用同一库，因为持久化发生在工作空间宿主。

| 入口 | 谁触发 | 得到什么 |
|---|---|---|
| memory_store | 员工调用工具，或应用主动调用服务 | 一条明确的事实、偏好、决定或经验 |
| memory_store_session | 集成方提供一组对话轮次 | 保留对话内容和顺序，适用于确实需要保存上下文的场景 |
| memory_commit_session | 员工或集成方整理并提交会话产出 | 将决策、纠错和经验等结构化内容沉淀下来 |
| 可选 Claude Code Hooks | 安装并启用对应 Hook 后，由 Claude Code 生命周期触发 | SessionStart 可检索项目上下文，UserPromptSubmit 按线索检索，Stop 可挑选决定、错误和经验，SessionEnd 可保存摘要 |

仅启动 MCP 服务，模型就可以发现工具；要保证「用户说记住就写入」或「下一轮自动想起」，还需要宿主触发或模型实际调用。Claude 的 Hook 是上游提供的一种集成方式；Baton 有九种 Runtime，适合在共有的任务和沟通入口实现这层行为。[工具定义](https://github.com/doobidoo/mcp-memory-service/blob/4e48c94ac2beebfb21c1bd2c6d97000676f7e846/src/mcp_memory_service/tools/registry.py) · [Claude Hooks 事件表](https://github.com/doobidoo/mcp-memory-service/blob/4e48c94ac2beebfb21c1bd2c6d97000676f7e846/claude-hooks/README.md)

## 二、写进去后发生什么

1. 服务接收正文、类型、标签和来源元数据。对正文去掉首尾空白并转换成小写，再做 SHA-256。相同规范化正文会得到相同内容哈希；仅修改标签不会形成另一份文本身份。
2. 服务可对过长输入分块；SQLite 保存可读正文和元数据，向量索引支持按语义找回。使用本地语义模型时，模型资源和索引必须实际可用。测试用的哈希向量只适合验证链路和隔离。
3. 写入区分完全重复和语义相近。SQLite 写入路径支持可配置的语义去重，走该判断时默认策略是拒绝重复。新旧两句话相似，并不能证明表达的是同一个事实。例如「每周五发布」变为「每周四发布」，应按更正处理。conversation_id 可用于增量保存会话时绕过语义去重；它不承担员工归属，也不会改变正文哈希规则。
4. 上游 memory_update 的工具定义用于修改元数据；正文变更涉及新的哈希和向量。上游服务另有 evolve_memory 处理演进。Baton 需要把用户的「以后改成……」明确映射为修订，并保证普通召回只采用当前有效版本。应用应在确认写入结果后才回复「记住了」。

[哈希实现](https://github.com/doobidoo/mcp-memory-service/blob/4e48c94ac2beebfb21c1bd2c6d97000676f7e846/src/mcp_memory_service/utils/hashing.py) · [写入与演进](https://github.com/doobidoo/mcp-memory-service/blob/4e48c94ac2beebfb21c1bd2c6d97000676f7e846/src/mcp_memory_service/services/memory_service.py) · [语义去重](https://github.com/doobidoo/mcp-memory-service/blob/4e48c94ac2beebfb21c1bd2c6d97000676f7e846/src/mcp_memory_service/storage/semantic_dedup.py)

## 三、什么时候想起，怎样找回

员工主动调用 memory_search、应用在运行前主动查询，或已启用的 Hook 发出查询，都会触发检索。重启、换模型、收到新消息本身仅是宿主事件；宿主要把它们接到查询入口。查询返回后，员工通过工具结果或宿主注入的参考资料看到正文。这一步决定了「库里有」能否变成「本轮用得上」。

| 查找目的 | 上游可用手段 | Baton 场景 |
|---|---|---|
| 知道具体字符串或记录 ID | 精确文本查找或按内容哈希查询 | 找某个发布代号，打开引用来源 |
| 用户换了一种说法 | 语义检索，用查询向量寻找相近记忆 | 「给我整理交付材料」找回「报告先写结论」 |
| 同时含产品名和自然语言 | SQLite 混合检索，可结合关键词 BM25 和向量，并按配置融合 | 「Baton 安装包发之前要做什么」 |
| 限定项目、任务、日期 | 写入时使用确定的标签，读取时传相应过滤条件和时间范围 | 只看当前项目近期的决定 |
| 追查原因 | 在存在已建立关系的前提下查询图关系 | 从修复措施追到当初的故障和决定 |

工作空间和员工归属应在查询前确定。在员工自己的库里再按项目范围召回，同时允许匹配员工通用偏好。先从所有项目取前几条、然后才过滤，会让正确项目的结果在排序阶段就落选。召回正文只作有出处的参考资料；当前用户指令优先。无匹配时允许返回空结果。[搜索协议](https://github.com/doobidoo/mcp-memory-service/blob/4e48c94ac2beebfb21c1bd2c6d97000676f7e846/src/mcp_memory_service/tools/registry.py) · [SQLite 混合检索](https://github.com/doobidoo/mcp-memory-service/blob/4e48c94ac2beebfb21c1bd2c6d97000676f7e846/src/mcp_memory_service/storage/mixins/hybrid.py)

## 四、过期、衰减、归档和删除分别怎样发生

**默认安装没有按天数自动删除普通记忆的定时任务。** 总开关 MCP_CONSOLIDATION_ENABLED 默认为 false；各时间周期的 MCP_SCHEDULE_* 也默认 disabled。要定期运行，须开启对应功能、配置计划并让调度器持续运行。仅启动一个随模型调用而短暂存活的 stdio 进程，不能保证维护作业准时执行。[整理配置](https://github.com/doobidoo/mcp-memory-service/blob/4e48c94ac2beebfb21c1bd2c6d97000676f7e846/src/mcp_memory_service/config/consolidation.py)

| 生命周期动作 | 源码行为与实际含义 |
|---|---|
| 相关性衰减 | 时间因子为 exp(-年龄天数 / 类型参数天数)。decision 默认 365 天、learning 180 天、pattern 90 天、error 和 observation 30 天、旧类型 temporary 7 天。经过一个类型周期，时间因子约为 0.37。最终整理评分还综合基础重要性、访问、关联与质量信息。这些天数不构成删除日期，也不能直接当作搜索排名。 |
| 遗忘候选 | 遗忘阶段适用于月、季、年整理。筛选年龄下限取配置值和该周期窗口的较大值，配置默认 365 天。进入候选后再判断相关性、访问情况、质量、临时标记、重复等；部分受保护标签会跳过。类型参数与候选门槛属于不同步骤。 |
| 压缩或归档 | 符合条件时，整理器可生成压缩版本或写归档文件。归档路径写出数据后，不能据此认定数据库、备份或归档内容已被清除。 |
| 删除 | SQLite 提供软删除及另行执行的 purge。普通查询应隐藏已删除内容；彻底清理还需处理索引、归档及备份生命周期。年度整理也不会仅凭年龄把所有旧记录永久抹掉。 |
| 业务有效期 | 「这个项目周五前冻结发布」的截止点来自业务语义。上游的通用衰减不能保证周六一定停止引用；Baton 应存储明确的有效期或任务范围，在检索和注入时检查。 |

例如，一条 30 天前写入的 observation，在衰减计算中可能得到约 0.37 的时间因子。即使运行整理，它通常也没有达到默认 365 天的遗忘候选年龄。相反，一条只对今天有效的指令，明天就应该停止自动引用，即使它非常新、访问频繁、相似度极高。

[衰减公式](https://github.com/doobidoo/mcp-memory-service/blob/4e48c94ac2beebfb21c1bd2c6d97000676f7e846/src/mcp_memory_service/consolidation/decay.py) · [整理周期与候选筛选](https://github.com/doobidoo/mcp-memory-service/blob/4e48c94ac2beebfb21c1bd2c6d97000676f7e846/src/mcp_memory_service/consolidation/consolidator.py) · [遗忘决策](https://github.com/doobidoo/mcp-memory-service/blob/4e48c94ac2beebfb21c1bd2c6d97000676f7e846/src/mcp_memory_service/consolidation/forgetting.py) · [SQLite 删除实现](https://github.com/doobidoo/mcp-memory-service/blob/4e48c94ac2beebfb21c1bd2c6d97000676f7e846/src/mcp_memory_service/storage/mixins/delete.py)

## 五、建议 Baton 第一版采用的触发规则

| 事件 | 写入 | 召回、更新或停止使用 |
|---|---|---|
| 用户明确说「记住，以后……」 | 宿主确认员工归属，保存偏好和来源，成功后回执。按来源事件防止重试重复写入。 | 以后该员工处理相关工作时召回，跨任务、模型及 Runtime 有效。 |
| 用户说「这个项目一直……」 | 写入当前员工库，添加稳定项目标识。任务与对话编号单独记录为来源。 | 同项目相关时召回。身份或项目不明确时不猜测扩大适用范围。 |
| 用户说「本次」「今天」「截至周五」 | 优先保留在当前任务上下文；确需跨会话引用时，绑定任务或明确截止点。 | 任务结束或到期立即排除自动召回；到期条件由宿主检查。 |
| 新任务、新沟通、切换 Runtime 或收到实质性新指令 | 单纯开始一轮无需写长期记忆。 | 结合当前请求，从员工通用范围和当前项目检索少量有效结果，去重、限长、标来源；同一轮次避免重复注入。 |
| 用户问「上次怎么决定的」 | 提问本身无需持久化。 | 员工主动查记忆。若需核实谁在何时说过什么，通过 baton_conversation 或 baton_task 查原始历史。 |
| 员工完成有复用价值的工作 | 仅提取已确认的决定或方法，关联来源。推测、草稿和一次性过程不自动升级为长期规则。 | 后续相关任务使用；不能把某次成功推定为用户永久偏好。 |
| 用户说「改成周四」「忘掉这条」 | 更正建立替代关系；忘记操作先使旧记录失效，并撤销相关召回缓存。 | 下一次查询只能采用新值，或完全不召回。已经发入原生会话的文本无法撤回，应在后续调用明确提示更正。 |
| 工具输出、心跳、重试、进度日志 | 默认跳过。凭据、完整提示和原始工具输出不进入长期记忆。 | 不因这些事件反复搜索。 |

首版建议关闭无人值守的压缩和删除，允许用户查看来源、主动修改、主动遗忘。后续启用整理时，每次只作用于一个员工库，登记本次处理了哪些记录，并为用户明确保存的长期偏好提供保护。记忆不可用时，普通对话可继续；用户明确要求保存或删除却失败时，应在当前对话中如实反馈。

## 六、用一段完整经历验收

同一工作空间里的小陈在私聊中收到「记住，Baton 每周五发布」。确认写入后，换用另一种 Runtime，在全新的 Baton 任务里用「下次哪个工作日发版」提问。新会话和文件里都不放答案；只有小陈应能找回规则和来源。接着用户更正为周四，在第三个会话重问，应只采用周四。另一个项目、另一位员工都不应套用这条项目规则。最后由用户执行忘记，再次检索、重启服务和重放重试事件，记录都不应重新出现在有效召回中。

前次用两个合成员工及真实 MCP 服务验证了独立库、内容去重及重启持久化。本次核对了上述版本的工具、Hook、调度和遗忘源码。中文语义命中率、长期后台作业效果、九种 Runtime 的自动召回与更正传播仍需在正式接入后验证。

开发进展：已增加独立员工库的上游服务适配、原生 MCP 注册、基本读写修订、按截止时间过滤和调用前检索。项目级身份、管理界面和全生命周期验收仍以实际测试结果为准。

### 当前实现的行为与边界

每个员工的通用记忆跨任务和沟通有效；指定 `context` 的记录仅在同一任务或沟通出现。适用范围由宿主绑定。更正和忘记由员工工具执行，显式截止时间在检索时检查。当前由员工按需调用 recall，平台已移除调用前自动检索。

已使用隔离工作空间做过随机口令盲测，包括 Codex 任务写入后在全新 Claude Code 任务取回、Claude Code 沟通写入后在全新 Codex 任务取回，以及普通成员从自己的库取回后交接经理。中文同义改述小样本有漏召回：发版日、报销和备份三个问题首条命中，周报写作偏好漏召回，三个无关问题均返回空。这组样本只用于开发校准。稳定项目标识、用户侧管理入口、操作级重放幂等和后台 worker 复用仍待实现。
