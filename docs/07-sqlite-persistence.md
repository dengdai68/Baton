# SQLite

业务元数据由 `server/persistence.mjs` 保存到 SQLite，Store 是领域写入入口。文件快照、提示词和执行正文由 Run Files 保存，不把大块文件内容写入业务状态。

认证使用独立数据库，保存密码摘要、会话摘要与登录限流。Runtime 私有配置独立存储，不进入公开目录读模型。

插件/MCP 摘要与 Runtime 主设置保存在配置目录的 configuration.json。Store 使用同一内存状态维护领域规则，保存时剥离全局配置；configuration_revision 只记录已提交的 JSON revision，业务表只存员工/角色关联与冻结事实。阶段 JSON、SQLite 事务及启动恢复保证跨文件一致性。清单搜索分页使用已加载元数据，不扫描安装目录。

普通任务和自动化将用户要求保存在 objective。既有任务通过当前读模型返回，历史 Trace 正文保持冻结。

## 实体持久化和历史读取

`workspace_snapshots` 仅保存小型业务标量与 installationId；带 ID 的领域集合存 `workspace_entities(collection,id,position,value_json)`，事件沿用独立表，扩展主清单在配置 JSON。实体变更日志提供脏 ID/集合替换标记，增量写入与 `workspace_revision/workspace_changes` 同一事务；无变化事务不落盘。失败不推进持久缓存/水位，并由 Store 回滚内存逆操作。启动按 ID/位置建立稀疏集合，历史正文按需读取，干净强引用每集合最多 256 项；当前目录仍可按需查询完整详情。

`consoleReviewPage` 按成员位置（position）双向分页读取某一员工在 Run 或沟通中的控制台事件（正文/工具/错误及会话、执行边界），供内部控制台投影使用；提示词快照与例行记账事件在 SQL 层排除，游标固定高水位。指定 traceId 时在 Run、员工筛选基础上按事件 data.traceId 精确过滤，分页游标同时绑定该 Trace。

任务时序图在 SQLite 内按 Run 读取消息、Trace 起止、文件版本以及不可变事件。部分表达式索引按 Run、时间、集合位置及 ID 排列。消息索引只含人类或员工发送的记录，Runtime 索引额外保存公开分类的版本、类型与旧审计标记。默认查询跳过 Runtime 分支。按需加入时，未识别版本及没有安全分类的旧记录不进入结果。每个来源只取一页候选，在同时间按来源顺序、集合位置和 ID 稳定合并。游标由实体类型和 ID 组成，可经主键直接定位，并再次校验 Run 和当前筛选。回答索引通过同一 Run 与 `replyToMessageId` 查到原问题的首条精确答复。

分页只合并有界的轻量键，当前筛选的 `total` 从各分支索引统计。选中事件只提取参与者、关联 Trace、明确的暂停/阻塞原因和 Runtime 公开分类所需字段，提供方正文与工具原文不进入时序图读模型。新索引由现存事实建立，保留原事件和快照版本。[Baton Trace 协议](33-baton-trace.md)

集合尚未落入实体/事件表时，脏日志不能代表完整基线：首次保存必须全量物化该集合（包括空集合），再在同一事务移除快照内对应数组。干净日志和仅部分实体改动都不得跳过初始化；失败时保留原快照及未初始化标记，提交后才进入增量模式。这是当前领域数据的存储表示转换，不改写配置协议或冻结事实。

目录、自动化及触发记录在 SQL 内过滤、计数、分页，最后展开当前页对象；沟通会话目录同时排除 `status=deleted` 的群聊与已删除员工的私聊，无新表、字段迁移或数据重写。员工目录的 `team` 用 `EXISTS` 匹配当前团队 `memberAgentIds`，不以 JOIN 制造多团队重复行；`none` 用对应的 `NOT EXISTS` 排除任何现存团队归属，停用团队仍参与。旧 `managerAgentId` 与 `listTeams` 一样计入当前成员投影。team 与 search、role、status 先进入 WHERE，再计算 total 和读取当前页。目录默认每页 20、最新在前：任务按 `updatedAt`（归档视图按 `archivedAt`）、沟通会话按 `updatedAt` 倒序；员工、角色、团队、工作流按 `position` 倒序，即最新创建在前（编辑不改变位置，工作流没有时间字段也适用）。App 目录页与 CLI list 共用此顺序。事件时间与错误索引用于全局日志 keyset；Run/成员/Trace/状态/会话索引用于控制台、未读与巡检。历史工具索引另存可丢弃派生库，以持久水位补齐变化。显式全快照仍用于隔离测试/内部检查，不进入 App/CLI 常规刷新路径。设计取舍见 [docs/28](28-performance-architecture.md)。

## 投影与筛选

任务和沟通投递在各自的实体中持久化自动重试次数与到期时间。任务摘要按既有 Run/事件类型索引读取最近 20 条安排，返回原文、投递 ID 和当次的 `data.autoRetry`，供客户端按本地时区显示 ISO 到期时间。

连接内的 visible_artifacts 视图按 Run 过滤 Python 环境目录及其历史 pyvenv.cfg 所标识的目录。视图也按路径中的完整目录名隐藏 `TOOL_CACHE_DIRECTORIES` 所列缓存。时间线、产物分页和历史版本查询共用这一视图。两种分页多取一条判断是否还有记录。写入快照时按 Run 与相对路径索引读取最新版本。

历史产物的原始实体与文件均保留。视图无法重算采集时各级 `.gitignore` 的内容，历史记录仅按可从持久化路径判断的规则过滤。

任务目录在 SQLite 查询中先按 pinnedAt 降序、再按 updatedAt 降序排列，之后分页。缺少 pinnedAt 的任务按未置顶处理，归档按 archivedAt 排序。

待处理角标在每次读取导航通知时，通过任务状态索引实时汇总普通未归档任务。计数与分页目录共用任务筛选条件。

## 集合加载边界

`load({lazy:true})` 只装载快照和集合名称，不查询每个集合的全部 ID。首次读取某集合的长度、元素或身份索引时才查询其 ID/position；正文仍由有界缓存按行读取。Journal 的 release 对未访问集合为空操作，未修改集合直接跳过保存；替换未访问集合时仍加载旧 ID，确保删除差集正确。`onLoadDiagnostic` 报告集合名、行数、耗时，不输出正文。认证与 JSON 配置查询不打开业务库；业务首次请求及后台恢复共享一次初始化。

自动化详情分别查询最近触发和最近实际运行。后者按触发时间与 ID 倒序选择具有关联 Run 的记录，展示该 Run 的开始时间与当前状态。

新业务库与历史索引库使用 INCREMENTAL auto_vacuum。对已有库确认 database 清理后，服务空闲时在事务外对两个现存库设置该模式、执行 VACUUM，再用 WAL 的 TRUNCATE checkpoint 释放日志空间。工作目录历史清除、任务与运行记录批量删除，以及派生索引记录删除提交后执行一次 incremental_vacuum。用量中的空闲页估算为 freelist_count × page_size，实际回执按主库及 WAL 字节差值计。

Token 与美元用量保存在现有 Trace 和 communicationDeliveries 的 invocation JSON 字段。usageCalls 查询按任务、Run、源员工及时间读取必要字段，沟通尝试以 started 事件定位。原生累计基线保存在相应 Run 或沟通的成员会话 JSON，与本次用量一起提交。查询读取 sessionMode 识别旧版续接记录。

业务库、认证库与历史索引的路径、跨文件配置事务和显式清理见[存储布局](30-storage-layout.md)。

任务总用量及员工、模型分组持久化在 `task_usage_stats`，每个 task_id 一行，包含所有 Run。首次打开有历史任务的库时从既有调用事实补齐；Trace 的归属或使用回执变化时，在同一次保存事务内重算受影响任务。删除任务也删除对应统计。按日期或 Run 的报表继续读取原始调用事实。

任务目录的 active 和 interrupted 筛选在 SQL 查询阶段匹配各组状态；计数与分页使用同一条件。

协作分页按 Run 和原消息 ID 读取全部关联答复作为上下文，跨页回复不占当前页的消息名额。

## 任务项目与桌面导航

projects 使用工作空间现有集合持久化。普通任务只记录可空的 projectId。分页前按项目 ID 或空关联筛选，历史任务缺少该字段时也计入未加入项目。项目改名和归档不会改写 Run 快照。

工作流节点状态随 Run 元数据保存。Store 在同一事务中写入 workflowNodeStatuses 和 workflow.nodes_updated 事件，任务验收保留本次执行的节点进度。

## 产物可见性与用量保存性能

visible_artifacts 对每条候选产物检查同一运行的 pyvenv.cfg 标记。存在 workspace_venv_markers 时，相关子查询显式使用这个部分索引，避免重复遍历同一运行的其他产物。旧库在维护工具中尚无该索引时沿用原查询。过滤条件、版本顺序、分页和历史记录不变。

按任务汇总时，运行 ID 子查询用一元加号去除列的 TEXT 亲和性，使 SQLite 可以用 json_extract 的表达式索引查找对应 Trace。原 ID 值保持不变。单任务汇总、待更新报告和变更标记使用连接级预编译语句。保存时只检查快照是否存在，不读取整个旧快照。仍在同一写事务中刷新失效用量报告。
