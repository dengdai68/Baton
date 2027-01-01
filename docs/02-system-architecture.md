# 系统架构

原生 CLI 能力由 Runtime 按实例控制目录持久化。服务初始化已启用项，版本检查和本机升级验证触发更新。App 和 CLI 共用原有启用入口，业务数据和接口字段不变。

消息 Markdown 的日志识别位于共享客户端层，桌面和移动端各自提供解析器实例。服务端原文、控制台和 CLI 保持一致。

### 提示词模板

固定提示词随服务放在 server/prompt-templates/，作为 server.prompts 模块的只读资源随安装包分发。四个场景共用文本插值，不执行脚本、不读取工作目录；代码负责收件范围、材料、权限和投递回执，模板只控制文案与布局。单轮渲染固定使用同一套模板，工具权限确定后填入最终文本并计算摘要。

待验收期间的答疑可通过最终正文点名接续，后续投递沿用 inquiry，不进入业务派工队列。

任务提示词不加载决策集合，历史查询仍可按运行读取已保存的决定。

员工目录的团队筛选共享同一路径：`contracts/agents.mjs` 声明可选 `team`（团队 ID 或 none），桌面和 CLI 经认证 HTTP 进入 Store，`persistence.queryEntities` 与 search、role、status 组合后在 SQL 内去重、计数、分页。团队归属不改变授权范围，客户端不按当前页补过滤。

应用更新的重启预约不查询任务状态。进行中的沟通、写入、Runtime 测试和插件更新仍会推迟后台替换。

沟通 Store 分配会话序号并筛选最近 20 条未读背景，群聊回复关联不隐式派发。

任务交付目录由 Orchestrator 从任务工作目录指定。员工绑定仓库可以改变进程的工作目录，Trace 记录单独归档。

本机控制面从 `server/index.mjs` 启动。桌面入口在写请求计数和重置、重启检查内完成认证，工作空间网关先验证设备和访问范围，再进入相同的请求计数和业务入口。
`serveApi()` 在业务请求分发前等待 Store 就绪并检查配置发布状态。`server/http/routes.mjs` 组装表项，`server/http/router.mjs` 按方法、原始路径和查询条件顺序选择资源处理器，专属命名空间保留自己的授权与未匹配响应。
处理器通过实例上下文取得当前 Store、Run Files、执行服务和共享锁。SSE 在连接期间继续使用调用方的会话校验函数。

```text
Electron renderer / CLI
        │ HTTP + SSE
server/index.mjs ─ auth.mjs
        │
      Store ─ SQLite
        │
  Orchestrator ─ Run Files / Workspace Git
        │
      Runtime ─ 原生 Provider CLI
```

- HTTP 负责认证、路由、输入边界和资源读取。
- Store 拥有 Task、Run、Trace、Message、Dispatch 等持久状态与命令。
- Orchestrator 执行经理的协调决定、调用员工、投递消息和记录事实。
- Runtime 只适配本机 Provider，不能直接更改领域状态。
- Run Files 保存文件快照，SQLite 保存元数据；Workspace Git 提供源代码差异。
- SQLite 按任务保存从 Trace 回执汇总的 Token、费用及员工和模型分组，同一事务内刷新。任务概要和 CLI 读取同一份统计。

平台不按业务质量、节点覆盖率或文件证据改判员工结果，不增加自动收尾复核。

### Store 的模块边界

`server/store.mjs` 负责装配。每次 `createStore` 建立独立状态、journal 和持久化连接，并在最外层事务提交后交付事件与通知。

`server/store/` 内的领域代码复用共享函数。命令组从入口取得实例上下文，使用调用者的 `this` 调用同一 Store 上的其他方法。文件分工见[控制面模块索引](../server/README.md#store-命令与内部模块)。

## API 契约（ADR）

CLI 的写入校验、离线帮助和客户端类型需要引用同一组字段。分别维护会让可选字段、枚举或部分更新在不同入口产生分歧。
`client/contracts/` 按资源维护操作目录，`index.mjs` 导出 `contracts[资源][操作]`。每个操作的 `body` 描述 JSON 请求体，`query` 描述解码后的查询参数，两者都是封闭对象。全局用量对应 `usage.get`。
查询适配器负责把 URL 中的数字和布尔值解码。资源 ID、命令行分页循环以及下载目的路径由相应的路由或命令处理。

普通写入直接复用 `body` 作为 `input`。CLI 接受不同形状时，资源模块用同一组字段构造输入视图。例如，CLI 将附件路径上传后传送附件 ID，沟通重试将投递 ID 放入路由，工作目录切换由确认选项补入请求体。
CLI 从资源契约取字段说明，命令示例和帮助排版由 `cli/commands/` 与 `cli/output.mjs` 维护。

`validateInput(value, schema, path)` 成功返回 `null`，失败返回首个 `{ path, rule, message }`。对象的未知键只定位到父对象，以免回显私有输入。
Store 在当前事务和冻结事实下判断引用是否存在、名称是否冲突、调用者是否有权限以及状态能否迁移。契约校验仅需输入本身，独立于数据库和运行环境。

HTTP 路由通过 `contract` 声明操作。认证、设备访问范围、请求大小与维护锁沿用各自的入口规则。分发器读取一次 JSON，按声明解码查询，再依次检查 `body`、`query`。处理器接收通过校验的值。
整数接受十进制数字，布尔值接受 `true/false` 或 `1/0`。同名查询参数重复出现按类型错误处理。缺省请求体视为 `{}`，显式 `null` 按实际类型校验。
首个契约错误返回 HTTP 400，例如 `{"error":"input.name 必填","field":"input.name"}`。查询路径以 `query` 开头。HEAD 只传状态。错误可公开给获准设备，未知字段只报告父路径。
CLI 使用相同中文诊断，并附上既有的退出码、错误码和操作提示。HTTP 通过校验后进入原处理器，沿用成功状态、响应及领域判断。二进制上传、SSE、设备配对等专用协议由各自的入口处理。
### 手机端类型生成与一致性检查

在仓库根目录运行 `npm run generate:contracts`。生成器遍历操作目录，将 HTTP 的 `body`、解码后的 `query` 和枚举写入 `apps/mobile/src/api/contracts.generated.ts`。
例如 `TaskCreateInput` 描述创建任务的请求体，`TaskListQuery` 描述任务目录查询，`ChatMessageInput` 接受上传后的附件 ID。响应继续由各页面建模。
手机表单和消息发送通过 `@shared/contracts/validate.mjs` 校验长度、数量等运行时约束，TypeScript 声明位于同目录的 `validate.d.mts`。

`npm run check:contracts` 在内存中重新生成并逐字比较工作树中的生成文件。缺失或内容有差异时返回失败并提示生成命令。根 `npm test` 在运行测试前执行此检查。

新增或修改接口时先修改资源模块中的请求体、查询参数及字段说明，再核对各端输入转换、生成类型、HTTP 路由和 Store 规则。
更新受影响的 CLI 命令、文档和注册项，使用正常及非法输入验证操作。公开输出变化时逐项复核并更新对应的 CLI 快照。验收入口见 [CLI 指南](21-configuration-cli.md)。

## 执行与恢复

切换 Provider 时 Store 选取单个 Run 的协作事实或会话内对当前员工可见的消息。执行层在取得资源后交给新 Runtime，总结调用沿用本次执行的取消标识，独立于原生会话回执。仅换模型继续原会话。

Dispatch 持久化投递与尝试状态；Trace 记录一次实际调用。失败保留原始事实，重试创建新的执行记录。人工恢复由 Store 重新排队原失败 Dispatch，并优先交给原收件员工；复用原成员会话与投递上下文，不从经理重新派工，也不取消其他待执行投递。启动恢复把被中断的调用记入历史，并根据持久投递恢复可继续的工作。桌面退出会停止其自有后台与执行进程，不保证离线继续运行。

投递和验收由 [Store 协调协议](03-domain-model.md)定义。调用准备与领取受单飞保护，巡检只检查运行元数据并异步唤醒可推进的 Run。经理仅回复正文时正常结束本轮。最近结束的是经理成功执行的一轮时，空闲巡检至少等 60 秒，已有队列和新消息照常处理。

Orchestrator 在私有执行目录准备输入、交给 Runtime、经 Store 提交员工的结果。所有 Runtime 直接返回最终正文。协调动作通过本轮的私有 MCP 桥登记，Orchestrator 在成功结束时将其与正文交给 Store 一起提交。[提示词与回执](22-prompt-assembly.md) · [执行资源预算](28-performance-architecture.md)

## 服务实例与启动

HTTP 层记录慢请求诊断：耗时达到阈值（默认 500 ms，`BATON_SLOW_REQUEST_MS` 可设 0–60000，非法值记录后回退默认）的每个请求写出 `http.request_slow`，含方法、路径、查询参数名（不含取值）、状态、耗时与发送字节数，用于把界面卡顿定位到具体路由；SSE 流只在建立时计时。本机服务先建立认证、静态界面与 IPC ready，不创建业务 Store。首个认证业务请求或管理员已配置后的十秒后台检测触发同一个初始化 Promise；顺序完成数据重置恢复、Store 打开、删除恢复、投递恢复与调度器启动。调度不依赖用户打开页面。失败保存原始阶段诊断并对业务接口返回 503，不循环重建；登录、health、连接视图和纯配置读取保持可用。子服务 cwd 为配置目录，员工启动目录仍由任务/沟通协议决定。宿主仍检查已保存的数据盘定位，避免断盘时静默创建新实例。

初始化只枚举集合名称和小配置快照；各业务集合的 ID/顺序及正文分别按首次访问加载。分页读模型继续使用 SQL 限定查询，未访问的产物/事件不因其他集合保存或提交而加载。执行恢复只读取必要的运行、投递、会话状态；存在真实待恢复执行时允许加载其所需记录。此决策复用原 Store、SQLite、定时器，不增加缓存库、服务或兼容迁移。

桌面宿主与独立工作空间网关的启动条件分别见 [Electron](18-electron-client.md) 和[工作空间](31-workspace-service.md)。认证、配置文件、执行资料与业务库各自的生命周期见[存储布局](30-storage-layout.md)。

## Renderer 结构

桌面和远程工作空间从同一个 `web/app.js` 启动。浏览器通过现有静态资源路由加载 `web/app/` 的 ES 模块。入口组装页面工厂，在挂载页面前连接导航、数据刷新和工作区重绘回调。页面之间的双向调用经这些回调完成。

`state.mjs` 导出共享视图和临时请求状态。每个 Run 保有独立的文件与协作阅读状态，每个 Run 与员工组合保有独立的控制台分页。API 和 SSE 分别由 `api.mjs` 和 `live-events.mjs` 管理。各页职责见 [renderer 模块索引](../web/README.md#页面模块)。

Renderer 将来自任务、模型、文件与配置的内容视为不可信数据，使用默认转义的模板组装界面，并在 DOM 写入边界检查片段身份。

Store 提交后的任务与沟通事件由关注事项服务按通知偏好分发到桌面宿主、手机工作空间 SSE 和可选 APNs/FCM 通道。手机前台不展示通知，后台系统推送仍由原生平台投递。

APNs 和 FCM 凭据从配置根的私有 JSON 文件读取。

插件公共目录由独立 GitHub 仓库维护。目录查询仅读取注册表，进程内复用一分钟；单项导入重新读取仓库并在获取所选来源之前校验预览版本，随后复用现有扩展安装事务。

Run Files 提供受限的本地资源读取。Run Files 对 HTML 工作文件有独立的 10 MiB 有界读取上限，不改变其他格式或快照的上限。工作文件预览由 HTTP 层使用 parse5 提取静态 HTML，并使用 beautiful-mermaid 将 Markdown 的流程图生成为独立 SVG 图片。移动端 react-native-webview 仅用于呈现禁用脚本的静态 HTML。

单次执行终止先由 Store 在事务中保存取消状态与回复，再由运行时注册表终止目标调用或其资源等待。

员工长期记忆由宿主按工作空间和员工 ID 绑定独立数据库，Runtime 通过专用 MCP 访问。由员工按需查询，宿主不自动检索。

## 员工长期记忆

员工上下文由宿主绑定，MCP worker 使用 Electron 自带 Node，员工私库采用 SQLite 事务及 sqlite-vec。沿用已固定的多语言 ONNX 权重以复用旧向量。推理和分词在独立进程执行，模型随包离线分发，员工库随工作空间保留。实现与适用范围见[记忆模块](../server/memory/README.md)。

环境变量值由 Store 写入私有 configuration.json。HTTP 的配置响应只返回名称，执行层在启动 Provider 时按员工和 Runtime 解析值。

任务 Markdown 链接沿用已认证的文件内容接口。工作目录外仅接受记录根下当前 Run 已登记 Trace 的 output 文件。由 Store 校验归属，Run Files 限定读取根，见[任务文件访问](13-local-artifact-rendering.md)。

时序接口先从 Store 读取固定页的历史事实，再由 Run Files 批量核对该页快照路径的当前可见性。可见性只影响界面投影，不参与游标定位、快照采集或调度。

## 任务项目与桌面导航

项目是工作空间内的普通任务分组。桌面端和 CLI 走相同的 projects、project-tasks 和 tasks HTTP 契约。Store 在事务内分配归属，执行器只使用原有任务和 Run。项目不创建独立进程或文件目录。

项目文件夹颜色由 Store 创建时随机分配，改名、归档、恢复均保留原值。`tasks create-project`、`tasks update-project` 和任务内的 `newProject` 使用同一输入契约，`color` 仅在输出中提供。

### 员工记忆管理

已认证的目录接口 `GET /api/agents/:id/memories` 接受 page、pageSize、search。对同一路径下的 `/:memoryId` 使用 PUT 提交仅含 content 的对象，DELETE 只接受空对象。目录 Store 校验当前员工，Run Files 选择库路径，独立子进程处理数据库事务与离线向量，避免锁等待阻塞工作区。无库返回空列表，过期或已变更的 ID 返回 409，存储或模型不可用返回 503。接口不接收库路径或模型参数。

群与话题分别持有会话和工作目录，根群成员变更在一个 Store 事务中同步。任务归属仍由 Task/Run 管理，来源消息不承担调度职责。群内任务卡片读取最新执行，不回写自动消息。

桌面和手机草稿通过 addresses.mjs 维护标签范围，任务和群聊使用选中成员的 ID 发送。群聊无标签时显式传空数组。手机按单次输入变化判断是否新插入 @，不从已有草稿恢复候选框。仅省略 ID 数组的 API 调用仍由 Store 解析正文。员工动作由 Store 按原消息关系路由，提示词不负责维护队列。

MCP 授权由本机已认证的工具发现请求按需触发，远程工作区不能发起或清除授权。启动器通过 MCP SDK 完成授权发现、注册、PKCE 和刷新，凭据不进入 HTTP 响应、命令行或员工配置。

任务文件列表与单目录 Git 标识查询分离。后者沿用 Run 的认证和文件可见性，按相对路径只读查询，不参与仓库注册或比较基准的计算。

客户端展示缓存仅保存在当前渲染进程或工作空间的查询缓存内。服务端继续负责鉴权和真实状态。共享 `skeleton` 使用现有安全 HTML 模板，不生成可交互的假按钮，不改变 HTTP 缓存策略。

普通任务的 `baton_task.ask_user` 由 Runtime 调用桥绑定当前执行，Store 原子保存整批问题并挂起原投递。它不接收模型传入的任务、员工或投递身份；答复通过现有认证 HTTP 消息接口一次提交整批答案，仅保存一条回复。

手机致命异常由原生模块写入标记，移动端会话负责异步记录与补报。工作空间网关和设备路由依次验证手机授权与安装标识，接收端串行原子替换诊断文件，详见 [工作空间协议](31-workspace-service.md)。

手机崩溃报告中的 JS 异常仅按固定类别落盘，服务端同时处理旧客户端上传的栈位置。

任务调用将运行 ID、成员 ID 和 Provider 用于区分原生配置目录，跨 Trace 续接时保持目录稳定。执行取消、日志与工作区 Hook 仍按 Trace 隔离。

认证路由 /api/settings/runtime-profiles/:id 下，GET update-status 读取快照，POST check-update 和 upgrade 只接收空对象。服务进程负责执行并验证安装，客户端轮询读取。配对手机沿用只读限制。

任务消息的答疑和恢复执行由 Store 按当前状态及显式 resumeExecution 参数决定。客户端不根据消息措辞推断用户意图。

本机服务管理 Runtime 版本检查定时器，读取当前 PATH 并将成功结果写入配置目录。设置和 CLI 共用版本状态与升级互斥，不依赖打开业务库启动定时检查。

恢复执行复用撤回验收的 Store 事务。MCP 桥绑定当前投递；编排器在接收答疑结果前重读投递职责，同轮处理派工，无需二次调用。

工作空间 Server 启动时从实例 setting.json 读取 Relay 地址与两类市场的 Git 来源。Relay 账户模块在实例数据库持久化开关，受本机登录限制的 HTTP 路由负责读取和切换，设置页使用服务端返回的状态。

新接入的非交互 CLI 共用 JSONL 进程管理与任务历史桥。headless-cli 组装本轮原生参数和配置，portable-cli 将原生帧映射到 Baton Trace。客户端共用控制台内容投影。

macOS 双版本按签名包内标识分开配置根、工作根、后台、CLI 和更新缓存。应用文件名与 Shell 环境不决定版本。详见 [桌面客户端](18-electron-client.md)。

桌面和手机共用 client/flowcharts.mjs 筛选 Markdown 代码块。当前工作区通过已认证的预览接口复用文件渲染器，仅返回静态图像。流程图无需外部服务，接口限制见[文件渲染](13-local-artifact-rendering.md)。

流程图连线缺少终点时，消息预览和 Markdown 文件预览都保留该代码块的完整源码，同一文档中的其他图仍独立渲染。

工作区仅在渲染副本中拆分分号分隔的语句，响应仍用原始代码匹配客户端的 Markdown 代码块。

工作区将双主题样式嵌入静态流程图。桌面图片和手机 WebView 通过 color-scheme 传递当前外观，不需要额外的主题参数或重新请求图像。
