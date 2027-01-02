# 数字员工与扩展配置

## 员工、角色与 Runtime

### 员工写入协议

员工只引用共享 Runtime，并独立选择完整插件及 MCP：

```json
{"runtime":{"profileId":"<Runtime ID>","extensionSelection":{"pluginIds":[],"mcpIds":[]}}}
```

HTTP/CLI 拒绝 `skillIds`、员工 `mcpJson`、连接字段、手工路径及派生 manifest。省略 runtime 或更新字段时保留现有绑定；显式 extensionSelection 必须包含两个数组并完整替换。新员工默认使用固定 Claude Code 项，停用时须先在设置启用；不能自行新建连接。

安装、列表、员工选择均以插件版本为单位；Skill/Subagent/Hook 只在插件详情中查看，不可单选。插件自带 MCP 会拆为独立市场项，选插件不会隐式启用服务。

员工保留的存储字段 kind 只接受 business/manager，界面不再展示“员工类型”，字段不决定任何任务的经理身份；普通任务和自动化显式选择所选员工中的 managerAgentId。废弃的 developer、repository 值及仓库输入明确拒绝。原仓库地址和基线可由操作者写入 systemPrompt。新任务从统一工作根执行，不自动准备仓库；旧 Task/Run 仓库事实保留。当前旧员工仅在操作者显式编辑时去除旧绑定，不做启动迁移或重置。

角色支持 extensionSelection（pluginIds/mcpIds）并自动合并到员工执行快照；员工直接选择独立保存，解绑角色不清除直接选择。新增任务和后续沟通使用当前角色扩展，冻结历史保持原引用。删除扩展同步解除角色和员工关联，更新/编辑/重复导入同步替换两类关联。插件源码及 MCP 私有配置继续保存文件；SQLite 只维护业务关联与历史冻结事实；当前扩展清单保存在配置 JSON。

## 运行中任务与沟通的 Runtime 生效时机

修改员工的 Runtime（切换 provider、模型或可执行文件）对正在运行的任务和沟通在下一轮生效：每个新 Trace 使用员工当时的姓名、说明、职责、能力、角色提示词和有效 Runtime；执行中的 Trace 保留本轮输入快照。同一 Provider 下只改模型或思考等级保留原会话。跨 Provider 时新会话收到历史查询指引，详见 [领域模型](03-domain-model.md) 与 [提示词组装](22-prompt-assembly.md)。员工被删除或当前配置失效时沿用任务冻结的 Runtime。

测试按钮使用保存配置、新会话与空扩展调用真实 CLI/模型；成功须验证结构化应答。失败/超时写本机日志，页面只显示结果和日志路径。不创建业务任务，也不等于任务可交付。沿用各 CLI 自身登录，不新增模型 Token/Base URL 存储。

思考等级 effort 可空，保存在 Runtime 模型配置中。Store 校验 Provider 允许的值，HTTP 对目录已知模型再校验逐模型能力。手工模型及查询失败时保留用户输入。

模型目录通过认证的 GET /api/settings/runtime-profiles/models 查询。Codex 投影 debug models 的可见项与逐模型档位；Claude 查询进程环境或本机配置指定的 ANTHROPIC_BASE_URL 的 GET /v1/models，只有 API Key 时查询官方服务；订阅登录和独立云平台沿用本地别名。网关查询失败可手工填写 ID。目录、编辑框和配置摘要原样显示模型 ID，保留大小写与 [1m] 后缀。只读公开模型信息，隐藏凭据；失败和空集分别返回。目录可见性不保证账号有权调用。

Claude 调用与续接使用 --model 和 --effort，Codex 使用 --model 和 model_reasoning_effort。连接测试使用已保存的模型和档位。切换模型时清除已知不适用的旧档位，未知能力交由原生 CLI 解析。

Claude 在调用时读取用户 settings.json，普通设置写入权限 0600 的临时文件，结束即删除。环境变量直接传入子进程，已有进程环境优先。员工模型与思考档位、当前插件、MCP 和 Baton 的工作区 Hook 由启动参数指定。用户 Hook、Skill、子代理、插件、MCP、执行辅助命令以及重新指定扩展来源的环境设置不参与合并。模型目录仅展示模型相关字段。

Runtime 目录固定为Claude Code、Codex、DeepSeek Harness、Cursor、Gemini CLI、Qwen Code、Kimi Code、Pi、OpenCode，每种 Provider 只有一项；名称由 Provider 决定，不允许创建、删除或自定义名称/CLI 路径/Codex profile。`GET /api/settings/runtime-profiles` 返回 id、provider、enabled、model、effort、employeeCount 及已配置的 environmentKeys；`PUT .../:id` 接受非空部分对象 `{enabled?:boolean, model?:string, effort?:string, environment?:Array<{name:string,value?:string}>}`。旧创建/删除、名称及连接字段写入明确拒绝；员工仍用 profileId 引用，既有 Runtime ID 不变。模型目录不接受自定义 executable，沿服务发现的本机 CLI。当前员工随保存更新模型与档位，已有 Task/Run/排队投递的模型及档位快照不改。

新工作区预置九项，实际可用由本机安装与用户开关共同决定。开发阶段不维护具名多连接协议或迁移：多个同 Provider 配置的旧开发数据须由操作者先合并配置，服务明确报错，不擅自选择或重置真实实例。

Runtime 展示名称为Claude Code、Codex、DeepSeek Harness、Cursor、Gemini CLI、Qwen Code、Kimi Code、Pi、OpenCode；固定 Provider ID、执行文件与能力边界见 [多 Runtime 接入](29-runtime-providers.md)。服务通过与执行相同的 CLI 环境检查可执行文件（不运行模型、不读取凭据）；Store 注入该只读事实，在 list/get 返回 installed 和实际 enabled。未安装或客户端 PATH 找不到可执行文件时 enabled=false、界面开关关闭并锁定，HTTP/CLI 拒绝修改 enabled 和发起新调用；安装检查不改写用户开关偏好、员工或 Task 冻结事实。安装/PATH 修复后重开客户端或重新进入 Runtime 设置重新读取；已安装但未登录不属于未安装。

### GitHub / GitLab 私有仓库拉取 Token

桌面设置不再提供仓库访问入口。已有本机 `git-credentials.json` 仍位于私有配置实例的 `credentials/` 下、权限为 0600，格式固定为版本号和 GitHub/GitLab Token。`GET /api/runtime/git-credentials` 只返回两个公共 HTTPS 主机的 `{ id, label, host, configured }` 状态；`PUT`/`DELETE /api/runtime/git-credentials/github|gitlab` 仅在已登录管理员会话中写入或移除，读取后绝不回显 Token。托管根目录和文件均拒绝链接，文件拒绝异常结构与过大内容，并以临时文件重命名提交；它不是 Store 数据、员工配置字段或可导出的业务 metadata。主题和导航偏好使用单独的浏览器本地存储，绝不混入 Token。

已有历史 Task 保留冻结的不含凭据 repository URL/ref；新 Task 不再生成仓库绑定或自动检出。`server/index.mjs` 只把 URL 解析能力交给 Run Files；Run Files 只在 URL 精确匹配 `https://github.com/...` 或 `https://gitlab.com/...` 时，在 clone/fetch 子进程中以临时 credential helper 传入 Token（GitHub 用户名 `x-access-token`，GitLab 用户名 `oauth2`），按主机拒绝重定向/其他主机请求并在检出后删除 helper。Token 不进入 URL、命令参数、workspace-ready 标记、Task/Run/Trace/Event/Artifact、日志或 Agent Prompt。clone 禁用 Git hooks、子模块与 LFS 自动下载；既有本机 Git URL 重写并不成为平台 Token 授权。

这仅解决公共 GitHub/GitLab HTTPS 的读取：SSH、自托管实例、GitHub App/OAuth、Token 轮换和写权限不在范围；已有本机 Git/SSH 认证仍可照常工作。拉取 Token 不等于 `deliveryAuthorization`，不授权 push、合并或部署；这些外部操作仍需 Task 明确的人类授权。由于 Runtime 是用户授权的本机 bypass，0600 私有文件和临时 helper 不是沙箱，也不能防御同一 OS 用户的直接读取。

## 插件和 MCP 的安装、更新与删除

重复手动导入按同一来源地址＋插件名称匹配插件，按安装名称（去首尾空格、区分大小写）匹配 MCP；不同来源的同名插件保留。成功以新不可变版本覆盖当前目录项，原子更新所有当前员工（含停用）的选择并合并重复引用；Task/Run、排队投递和历史文件不变。致命失败整批保留原目录及绑定，候选从当前目录退役。首次安装不自动绑定员工；已存在的重复项在下次同标识导入时一并替换，不做全库清理。响应返回 replacements（kind/id/previousId/name）、employees（仅 ID/名称）、historyRetained；原 plugins/mcps 或 MCP 摘要字段不变。

插件页右上仅提供“更新全部”，由人类显式触发已安装Git插件更新；设置页不提供插件更新开关、周期或检查入口。GET /api/runtime/marketplace/updates 只查询本次服务的手动运行状态与最近结果，不启动业务库或Git网络；POST接受空对象并返回202，重复在途请求合并，随后GET查询最终回执。废弃PUT .../updates/settings返回410，更新命令拒绝配置字段。服务没有插件更新定时器，不持久化自动开关/周期；目录仅在手动更新期间查询进度，离页停止轮询，回页单次恢复状态。来源/不可变快照、当前员工与角色原子重绑定、失败保留原版本及冻结Task/Run/排队调用不变；不自动拆装MCP。

MCP 详情提供编辑名称、说明及 JSON；保存生成新版本并原子更新当前员工的 mcpIds，列表只保留新的当前版本，已启动任务和排队调用保持旧快照。PUT /api/runtime/mcp-marketplace/:id 接受非空部分对象 {name?,description?,content?}；content 是完整单服务 JSON 字符串，省略保留配置。GET 中未改动的脱敏值在相同 JSON 位置保留，删除字段清除，重命名服务或鉴权字段须填写真实新值。失败保留旧绑定；新候选退役且文件不作历史改写。返回新 id、previousId、employees（仅 ID/名称）、historyRetained。旧 ID 再编辑返回404；不兼容时整次拒绝。

未填写扩展选择等同于空选择，不继承用户/项目的全局 MCP 和插件。Codex 每次调用显式关闭账号 Apps（`features.apps=false`）；Claude 使用 strict-mcp-config 与空 setting-sources，从用户设置继承普通偏好和环境变量，以调用专属设置文件叠加员工配置。所选 MCP 与平台历史服务仍加载，Runtime 基础文件、Shell、原生搜索工具不在此扩展清单中；这不是 OS 沙箱。员工资料/插件/MCP 编辑不重建原生沟通记忆，下一轮应用新配置。参见 [Codex 官方配置](https://developers.openai.com/codex/config-reference/) 与 [Claude CLI](https://code.claude.com/docs/en/cli-reference)。

删除在同一配置提交中将目录条目标为 deletedAt，并解除所有数字员工（含停用、已删除目录记录）的当前绑定与派生加载路径；回执包含 employees 的 ID/名称。成功后从目录和选择器隐藏，详情返回 404，禁止新绑定；独立 MCP 不随插件删除。历史任务/执行的冻结引用和不可变文件保留，删除不是清理历史文件或撤销正在运行的历史执行。

来源中有效组件作为一次原子安装发布；Skill/Hook/Subagent 定义格式错误独立跳过并返回 warnings，不影响有效兄弟组件。路径/完整性等致命错误仍不发布部分目录。详见 docs/26。插件自带 MCP 拆为独立市场版本，仍须员工单独选择，不随插件加载。MCP 接受 stdio、sse、streamableHttp（及标准 http/streamable-http 拼写），复用已有 MCP SDK 的客户端传输，在私有 stdio 启动器中桥接，供九种 Runtime 统一加载；不自动配置 OAuth 或安装依赖。

- 插件首页只列已安装项。HTTPS Git 仓库或本机绝对目录一次安装来源中的全部条目。优先读取根 `marketplace.json`。没有根清单时仍识别 `.agents/plugins/marketplace.json`、`.claude-plugin/marketplace.json`、`.claude-plugin/plugin.json`、`.codex-plugin/plugin.json` 和根 `plugin.json`。旧市场支持相对目录、Codex `local/path`、`url` 的同仓库 `./` 来源，以及 HTTPS `github`、`url`、`git-subdir` 远程来源。远程来源按 URL+ref/sha 复用检出，sha 优先；记录真实仓库与提交 ID。「在线发现」读取 Baton-Marketplace 的公共目录，可选中一个条目安装。登记版本、Git 来源、子目录和许可证在安装前可见。npm/archive/command 来源会报错并取消整批安装。
- 安装复制完整插件及支持文件到 Runtime 根下 `installed-plugins/<批次ID>/plugins/<版本ID>/plugin/`，拆分 MCP 在同批次 `mcps/<版本ID>/`，独立手动 MCP 在 `marketplace/<版本ID>/`。安装版根位于 `~/.baton/runtime-configs/`，开发实例为 `~/.baton/desktop-dev/runtime-configs/`；Git 托管凭据独立放在同一配置根的 `credentials/`。旧 desktop 配置首次启动搬迁时保留安装字节与冻结摘要，通过受管旧地址解析读取新位置，不重新导入或改写历史（docs/30）。准备完整批次后一次 rename 发布，失败清理临时批次，不暴露部分已安装项。版本不可变，保存 manifest 及完整目录摘要；执行前核验清单、冻结计划与实际读取路径。
- 配置根的祖先目录允许 macOS `/tmp` → `/private/tmp`、卷挂载等正常别名，先解析实际位置再创建与记录路径；配置根本身及受管子目录仍拒绝符号链接，运行中实际位置改变则报错。目录错误在诊断中保留具体路径和错误码，不自动删除或重建真实数据。
- 导入不运行安装脚本、Hook、依赖安装或 MCP；首次安装不自动绑定员工，重复导入按本页覆盖规则更新已有选择。拆分时解析默认或声明的 MCP JSON，把插件根变量替换成已安装目录；清空加载副本的默认 MCP 文件并移除 manifest 的 MCP 声明，避免 Provider 自动启用。选中员工实际执行 Hook，以本机用户权限运行；bypass 不是沙箱。
- 已安装插件的详情及员工选择器标记九种 Runtime 支持情况。在线目录展示登记的类型和来源，安装后才按实际文件计算兼容性。详情给出不兼容原因，并按需读取 Skill、Subagent、Hook 元信息及 manifest。
- 共享市场根目录且显式声明 Skill 子目录时，只加载该条目声明的 Skill；普通独立插件的自定义 Skill 路径仍补充默认目录。遵循 [Claude 插件清单规则](https://code.claude.com/docs/en/plugins-reference#marketplace-entries-and-the-manifest)，不会把同仓库其他插件的 Skill 自动混入所选插件。
- MCP 通过单服务 `mcpServers` JSON 安装为独立不可变版本，私有文件权限0600。详情接口隐藏 env/headers 等鉴权值；列表不携带 JSON。stdio、SSE、Streamable HTTP 均支持九种 Runtime；`streamableHttp`、`streamable-http` 归一为 Provider 的 `http` 类型。URL 未写 type 时按 HTTP 解析。stdio 的 `cwd`/`env_vars` 经九种 Runtime 共用的私有启动器保留；手动 cwd 必须绝对路径，插件相对 cwd 固定为不可变插件目录。子进程继承当前本机环境，env_vars 不是沙箱白名单。两套清单同名 MCP 若定义不同，拆成独立 Runtime 标记的版本，由员工选择一个，不互相覆盖。Codex 私有启动器复用现有 MCP SDK 桥接远程传输；鉴权不进入命令行，拒绝重定向，不自动配置 OAuth。
- Claude Code、Codex 和 DeepSeek Harness 在每轮启动时尝试连接已选 MCP。单个服务握手失败仅影响该服务，本轮仍可使用其余工具并回复；下轮重新连接。
- 员工编辑通过可搜索下拉添加插件/MCP，已选项以可移除标签展示。加载失败、版本缺失或 Provider 不兼容时阻止保存，不静默丢弃选择。
- 市场别名（如 stable/dev）可分别安装，但同一员工不能同时选择原生名称相同的两个插件版本，避免 Runtime 命名空间互相覆盖。

接口（均需管理员认证）：插件 `GET /api/runtime/marketplace`、`POST ...`（url/path/catalogId 三选一）、`GET .../:id`；安装返回 `{plugins:[摘要],mcps:[拆分摘要]}`。废弃 discover/sourceId/pluginName，不保留旧输入兼容。MCP `GET/POST /api/runtime/mcp-marketplace`、`GET .../:id`。CLI 同步使用 `plugins list/get/import`、`mcps list/get/create`、`agents create/update`；安装无额外信任参数，删除与真实 Runtime 测试仍须 `--yes`。

## Baton 市场清单

在市场目录的根 `marketplace.json` 建议声明 `format: "baton-marketplace"`，并填写 `schemaVersion: 1` 和 `entries`。Baton 继续识别同时声明 `schemaVersion` 和 `entries` 的现有清单。公开市场必须使用 Baton 清单。手动导入时，无关的同名 JSON 不影响 Claude Code、Codex 或裸 Skill 来源识别，已识别为 Baton 的清单若结构或版本无效会直接报错。

每项使用唯一 `name`、`description`、`license`、`kind` 和 `source`。`kind: "skill"` 要求来源目录含根 `SKILL.md`，并按直接导入的独立 Skill 规则检查 `name` 和 `description`。`kind: "plugin"` 只有在至少一个 Runtime 具备兼容的插件组件时才登记插件。输出样式路径需要实际的 Markdown 样式文件，显式声明的 LSP 配置需要有效服务定义。只有可拆出的 MCP 时只登记服务，并保留其支持文件。两类组件都不可用时整批报错。

`source: {"type":"git","url":"https://…git","commit":"完整的 40 位小写提交 ID","path":"仓库内的相对目录"}` 可省略 `path` 以使用整个仓库。公共目录要求 GitHub HTTPS 固定提交。自建市场也可声明 `source: {"type":"local","path":"相对市场目录的路径"}`，此处的 `local` 指同一市场目录内的文件，市场本身仍可通过 Git 安装。

## 加载与私有边界

安装允许来源仓库/本机市场目录内部的文件与目录符号链接（包括同仓库共享资源），将目标内容按链接原路径复制成普通文件/目录，保留字节与可执行标记；中文、空格等合法文件名保持不变。来源边界为本次传入的目录或各条目所属的 Git 仓库，不是任意上级目录。断链、循环链接、来源外目标及 socket/FIFO/设备等特殊文件明确报告插件名和相对路径，整批不发布，不静默漏装。展开后的文件仍计入原有大小/数量限制。安装副本和受管配置目录仍不允许符号链接；加载时保留清单摘要与执行计划校验，移除插件、资源及原始源目录的整树 SHA256 比较，实际组件读取继续校验路径；不执行来源中的脚本或 Hook。既有安装无需迁移，失败的来源重新安装即可。

安装时分别解析 Claude 与 Codex 清单，不把优先发现的清单组件覆盖到另一个 Runtime。Codex 根 manifest 的 `extensions.com.openai` 或 `.codex-plugin` 配置用于 Codex 投影；显式 `hooks: {}` 关闭默认 Hook，不继承 Claude 的启动 Hook。托管 App 配置从可执行清单移除，安装、重读详情及员工绑定都保留对应 Runtime 的不兼容原因。组件并集只用于详情展示，实际 Skill/Subagent/Hook 按员工所选 Runtime 投影并随任务冻结。切换 Runtime 不自动删除原选择；不兼容时 UI 和服务端均拒绝保存，须移除或更换插件。

Claude 使用所选 --plugin-dir 原生加载 Skill/Subagent/Hook，空 setting-sources 排除自动发现的扩展，再通过私有设置文件应用用户偏好、关闭可关闭的 bundled skills，不禁用全部 Skill。Codex 所选 Skill 通过调用独占 App Server 原生注册额外根，发现后以线程级 skills.config 仅启用所选路径；不把路径和逐一读取指令放进系统提示词。无 Skill 仍用 App Server，同一会话身份可续接，原生加载失败不退回读文件指令。既有 agents/共同 command Hook 投影保留，不改全局配置；源专有而尚无等价映射的功能必须明确拒绝，不能以省略组件声称完整兼容。不支持原生接口的 CLI 明确报错，需要支持原生注册与会话续接的 Codex CLI。

市场扩展按员工选择加载。Codex 的本机 Skill 自动发现开关是可选能力。按本机 CLI 安装版本保存该开关的支持情况。开关缺失、功能列表为空或探测失败时记录警告并继续，可能额外发现本机 Skill。仍校验所选 Skill，仍须读取并禁用未选的全局 MCP。选择变更只影响后续 Task/沟通；既有 Task/Run 与已排队投递冻结事实不重写。冻结快照的读取适配不是重新开放废弃的写入协议。开发期不自动转换旧 Skill 选择或安装版本：旧配置需重新安装插件/MCP并明确选择；不擅自重置真实实例。

这是加载隔离，不是 OS 沙箱：同一系统用户的员工仍可能主动访问其他本机文件。插件来源、Hook 和 MCP 均须可信。

扩展方言、组件错误隔离、冻结执行计划和预批准元信息见[兼容契约](26-runtime-plugin-compatibility.md)。

## 目录、搜索与工具发现

configuration.json 的 extensionCatalog 保存当前目录摘要，extensionRemovals 保存退役标识。配置提交与业务引用更新遵循[跨文件事务](30-storage-layout.md#json-与业务事务)。
删除事件 configuration.extension_deleted、编辑 MCP 的 configuration.mcp_updated 和批量更新的 configuration.plugins_updated 保留操作事实。

员工、角色、Runtime、插件及 MCP 的请求字段和查询由共享契约校验，错误返回 HTTP 400 和 `{error, field}`。通过形状校验后再检查安装版本、角色引用、Provider 能力及配置内容。

列表接受 `page`（正整数，默认1）与 `search`（名称/说明包含匹配，最多200字符），固定每页20项；返回原资源键 plugins/entries，加 total/page/pageSize/totalPages/hasMore。先过滤软删除和搜索再分页，按 createdAt 降序、ID 稳定排序；超尾页收敛到最后一页。拒绝未知或重复参数。App 翻页和防抖搜索、CLI --page/--search/--all 使用同一查询，员工选择器按页收集摘要，不读取组件正文。

导入候选文件准备完后，目录登记、重复来源替换、员工重绑定、旧版本软删除在同一事务提交；失败候选不进入当前目录。MCP 编辑和手动插件更新同步这一事务边界。手动更新只查询当前配置目录中未删除的安装项；删除与在途更新竞争由原版本/员工快照检查拒绝，不会自动复活。兼容性展示取安装时结果，真正绑定/执行按当前解析规则检查。

当前安装目录的唯一主数据是配置 JSON，不自动扫描旧目录或转换旧 SQLite 清单。现有实例仅在用户明确要求时停机显式整理；未整理的旧清单拒绝启动，不自动清除业务数据。

扩展详情通过安装批次目录指纹维护版本 ID→路径索引；绑定/执行准备在单次操作内共享解析与完整性检查，后续操作按文件指纹重新判断。元数据或内容发生变化仍拒绝使用冻结版本，不跳过篡改检测。Runtime 模型目录使用 30 秒短缓存与在途请求合并，账号配置、环境和可执行文件变更使缓存失效，App/CLI 显式刷新可绕过已完成缓存。完整资源边界见 [docs/28](28-performance-architecture.md)。

MCP工具发现：POST /api/runtime/mcp-marketplace/:id/tools，空对象或{refresh?:boolean,oauth?:"authorize"|"reauthorize"|"logout"}；只允许当前已安装项，读取不可变配置，使用与真实调用相同的mcp-launcher进行initialize/tools/list，支持stdio/SSE/HTTP，不调用业务工具。返回{tools:[{name,title?,description,inputSchema,outputSchema?,annotations?}],total,checkedAt}，名称/参数结构保留，真实凭据值脱敏。普通读取45秒、交互授权115秒总超时，成功缓存60秒且同配置请求合并，刷新绕过缓存，失败不缓存；进程与连接总会关闭，最多4个并发发现，每项最多2000工具/2MiB并限制分页。列表页仍只查询配置元数据缓存，不连接全部MCP。详情在静态展示的连接配置下独立加载并完整显示工具名称和说明，保留刷新；不显示搜索、分页和参数定义，失败不伪装成空列表。HTTP/CLI保留完整参数结构与既有查询能力，CLI mcps tools ID --all [--refresh]读取全部工具。

MCP 工具搜索、分页和强制刷新参数见[CLI 资源查询](21-configuration-cli.md#资源列表与关联引用)。

桌面 MCP 工具发现沿用宿主提供的 Node 可执行文件。若本地服务的 Python/Node 环境位于 NAS 等受系统保护位置，应用重新签名后既有 macOS 文件访问授权可能失效；应根据系统 TCC 日志恢复操作者原有授权。工具查询不绕过系统权限，不自动更改服务配置；超时不是工具列表为空的依据。

使用筛选 `usage=all|unused` 默认为 all。员工和角色未删除的当前引用都算使用。先搜索并排除已使用项，再排序分页；业务存储不可用时拒绝 unused。

## 裸 Skill 导入与更新

同一个插件安装入口接受 HTTPS Git 仓库或本机绝对目录。没有插件/市场清单时，先识别根 `SKILL.md`，否则识别 `skills/<目录>/SKILL.md`；只扫描这两种明确结构，不递归发现任意业务目录。根 Skill 优先；集合中的每个 Skill 各生成一个插件。已有清单优先，错误清单不会降级为裸 Skill 导入。

插件名称与完整描述分别取 Skill frontmatter 的 `name`、`description`，不按仓库名推断，不截断描述。要求有效且唯一的插件名称和非空文本描述；无效元信息、重复名称或路径越界整批拒绝。保留 Skill 原文、references/scripts/assets 及可执行标记；不运行其中的安装器或业务命令。安装副本在 `plugin/skills/<name>/` 保存完整 Skill 目录，并生成 `.claude-plugin/plugin.json` 外壳；原始目录另存 `source/` 并校验摘要，来源仓库不写入生成文件。链接边界和现有原子发布/完整性限制继续生效。

来源仍记录原仓库 URL 和 Git 提交。手动更新全部复用现有插件更新链路，以相同 origin URL＋Skill name 识别版本；Skill 正文、描述或支持文件变更均产生新不可变安装，原子切换当前员工与角色绑定，历史任务与排队调用保持旧快照。没有自增虚构版本号。Git Skill 改名或移除视为原插件缺失，本次手动更新失败并保留旧版本；需要用户明确重新导入。新增兄弟 Skill 不因手动更新隐式安装。本地目录更新仍通过再次导入。

包装只改变分发结构，不扩展 Runtime 的语义支持。`allowed-tools` 与 `allowedTools` 是可选元信息，不参与平台兼容性判断，保留字段并由目标 Runtime 自身处理；其他兼容性规则仍生效。App 和 CLI 的 list/search/page/get/import/delete、显式手动更新与检查回执完全复用插件协议，没有单独 Skill 资源或额外选择参数。

员工可以独立指定模型和思考等级。每个未指定的字段继承所绑定 Runtime 的对应配置；Runtime 也留空时由 CLI 决定。修改员工后从下一条 Trace 生效，既有 Trace 保留当时的有效值。

员工记忆按来源员工归属，baton_memory 为宿主保留名称，市场配置不得覆盖。

员工运行配置里的环境变量覆盖对应 Runtime 的同名变量；删除覆盖后，下一次调用重新继承 Runtime 设置。已保存的值只在本机私有配置中保存。编辑页和查询接口仅返回变量名。

### 远程 MCP 授权

远程 MCP 安装后可通过系统浏览器完成 OAuth 授权，同一安装的员工共享授权，详情更多菜单支持退出授权，下次本机读取工具时按需再次授权。未配置 Authorization 的 HTTPS 和回环服务支持此流程。本机 App 与 CLI 在安装、打开详情读取工具、刷新或重试查询时自动处理授权。收到 Bearer 401 或未指定认证方案的 401 后，先尝试静默刷新，需要登录才按 SDK 的资源发现与动态客户端注册流程授权。浏览器回调只接受 127.0.0.1 随机端口和匹配的 state，等待 90 秒。需要预注册客户端或私有登录协议的服务不保证支持。网络失败、拒绝授权和超时保留已安装项，支持重试。

详情和工具回执的 oauth 值为 disconnected、authorized 或 expired，表示本机凭据状态。重新授权先清除凭据，退出授权只清除本机副本，不代表远端撤销。删除和覆盖安装同样清除旧凭据；冻结配置文件不变。员工遇到 401 可使用刷新令牌，不能主动打开浏览器。

在 MCP 市场选择「在线发现」，可按名称、说明或地址搜索，查看地址后安装。公共目录只提供 HTTPS 服务，凭据在本机授权。与手动安装一样，同名覆盖会更新现有绑定，首次安装不自动分配员工。

浏览器显示“已收到授权”后可关闭标签页。Baton 仍需交换令牌并读取工具，最终连接状态以应用或 CLI 为准。

GitHub 官方端点 https://api.githubcopilot.com/mcp/ 通过本机浏览器展示设备码。复制后前往 GitHub 确认，返回 Baton 查看结果。仅输入本人发起的设备码。默认请求 read:user，不申请私有仓库写权限。需要额外权限时可手动配置最小权限的 Authorization 请求头。员工执行时不会拉起登录。市场安装、手动输入和已安装条目按地址识别，不依赖名称。


原 `baton_team` 已并入 `baton_task`，旧名称仍保留，与 `baton_platform`、`baton_task`、`baton_conversation`、`baton_memory` 一样不能由员工扩展配置冒充或覆盖。

仓库 Skill 随任务当前 checkout 发现，独立于员工和角色的插件绑定。App 与 CLI 启动的任务走相同执行入口，不产生新的安装记录、配置字段或命令。详见 [Runtime 能力矩阵](29-runtime-providers.md#任务仓库-skill-与-runtime-能力矩阵)。

### 自定义在线市场

在实例控制目录的 `setting.json` 中，`env.BATON_MCP_MARKETPLACE_URL` 与 `env.BATON_PLUGIN_MARKETPLACE_URL` 分别指定 MCP、插件在线市场。未指定的键各自使用 `https://github.com/dengdai68/Baton-Marketplace.git`。修改后重启工作空间服务。 Mac 默认路径为 `~/.baton/setting.json`。合并到已有 env 对象，保留其他配置。

```json
{
  "env": {
    "BATON_MCP_MARKETPLACE_URL": "https://git.example.org/team/mcps.git",
    "BATON_PLUGIN_MARKETPLACE_URL": "https://git.example.org/team/plugins.git"
  }
}
```

仓库分别提供根目录 mcps.json 和 marketplace.json，沿用原有清单格式与条目来源校验。地址会去除首尾空白，只接受不含凭据、查询或片段的 HTTPS Git 地址。无效字段使对应在线市场报错，文件或 env 结构错误影响两个在线市场。列表和 catalogId 导入使用同一市场地址，版本不符时刷新目录。已安装插件及手动来源不随地址改写。

## 本机 MCP 市场

在 Apple Silicon Mac 的 MCP 市场中选择在线发现，搜索 Obscura 并点击安装。成功后在员工或角色中勾选服务。工具探测使用 probe，各员工按源员工 ID 的 SHA-256 使用独立 HOME。登录状态保存在实例的 local-mcp-data/<服务>/<身份摘要>。这只区分默认账户，不限制普通用户的文件与 Shell 权限。

仅官方 Baton-Marketplace 的 HTTPS Git 地址可提供本机服务。客户端要求预览时的完整提交号与安装时一致，从同一检出目录读取 mcps.json 的 entries。http 使用原 HTTPS 地址，旧条目可省略 type。stdio 可直接提供 command 与可选的 args，或通过 path 选择 local/<path> 下的 install.sh、start.sh、mcp.json。未指定命令和路径时按服务名选择目录。platform 省略、空对象、空字符串或 null 表示共用顶层方案；填写对象时依次匹配系统和架构（如 darwin-arm64）、系统、default。每个值为独立命令或路径方案，无匹配则隐藏。自定义市场仍可提供 HTTPS 服务。

普通用户安装脚本接收 BATON_PACKAGE_DIR、BATON_INSTALL_DIR、BATON_DATA_DIR、BATON_OS 和 BATON_ARCH。标准输出必须是单个匹配名称的 stdio 服务，命令固定为 start.sh。执行环境仅提供系统 PATH、私有 HOME、TMPDIR 和上述参数。直接命令使用本机 PATH。客户端记录安装后的文件大小，缺失或截断时提示重新安装，无需在目录里维护文件摘要。若 macOS 阻止运行，应核对来源和系统设置中的隐私与安全性提示，不能确认时停止。

重复安装时验证现有工具。更新或修复先暂存并执行 tools/list，再替换当前员工与角色引用。安装失败可在卡片重试。卸载和升级移除旧程序，保留登录数据及历史记录，旧版本快照不能再启动已移除的程序。

## 在线市场缓存

插件与 MCP 在线列表首次打开且没有缓存时需要联网。成功读取后缓存完整目录，供本机分页、搜索和重启后使用。60 秒过期后优先显示旧结果，同时后台更新。在线列表可附带 refreshing 或 offline 布尔值，分别表示正在刷新或刷新失败正在使用缓存。刷新失败后 30 秒内复用旧结果。安装仍需要连接仓库核对版本，缓存不能替代安装来源。
