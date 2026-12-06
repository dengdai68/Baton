# 代码导航

通知测试的可选设备 ID 在 `client/contracts/notifications.mjs` 声明。桌面与手机的协作发送入口分别在 `web/app/task-actions.mjs`、`web/app/inbox.mjs` 和 `apps/mobile/src/features/workspace/collaboration.tsx`。

手机端的 HTTP 输入类型在 `apps/mobile/src/api/contracts.generated.ts`。生成入口为 `scripts/generate-contract-types.mjs`，文本夹具与漂移回归在 `tests/generate-contract-types.test.mjs`。

共享 API 输入与查询契约由 `client/contracts/index.mjs` 汇总，结构化错误在 `client/contracts/validate.mjs`。CLI 命令说明位于 `cli/commands/`，汇总入口为 `cli/commands.mjs`。
资源覆盖、错误路径与 CLI 输入转换由 `tests/api-contracts.test.mjs` 验证。边界见 [API 契约 ADR](02-system-architecture.md#api-契约adr)。

CLI 离线帮助的逐字基线在 `tests/fixtures/cli-help/`。回归入口 `tests/cli-help.test.mjs` 按命令目录检查每个分组、操作以及根帮助和 guide。

HTTP 分发顺序和响应基线见 `tests/fixtures/http-routes.json`。路由的 `contract` 指向共享操作，拒绝路径与直连网关见 `tests/http-routes.test.mjs`。
逐条合法写入、失败后恢复以及隔离 Runtime 夹具见 `tests/http-contract-writes.test.mjs`。请求点及保留的领域规则见 [控制面说明](../server/README.md#http-输入边界)。

音视频预览由 server/run-files.mjs 检查容器与快照摘要，server/http/media.mjs 提供单段字节 Range。web/app/files.mjs 维护工作文件及快照播放器，手机在 features/workspace/media-preview.tsx 播放原生传输下载的本地文件。协议见
[媒体预览](13-local-artifact-rendering.md#当前文件与历史快照的音视频预览)。

`server/storage-layout.mjs` 定义配置根的精确目录名、随机目录前缀及旧版目录名。Electron、独立服务、迁移脚本和存储扫描共用该清单。只读分类和测试入口见[存储布局](30-storage-layout.md#存储用量与显式清理)。

存储用量和受管文件清理位于 `server/storage-maintenance.mjs`。设置 → 工作空间 → 存储和 CLI storage usage/clean 共用认证 settings 接口。业务及历史库各用服务进程内的连接回收空间，Store 提交隐藏快照标记。契约见 [存储布局](30-storage-layout.md)，隔离回归见 `tests/storage-maintenance.test.mjs`。

Provider 重试策略和到期状态在 server/provider-retry.mjs，原始错误分类在 server/runtime/local-cli.mjs，分钟限流与按天配额的边界由 tests/provider-retry.test.mjs 覆盖。Store 保存原投递的次数和期限，任务巡检与沟通轮询领取到期工作。
任务摘要在 server/persistence.mjs 提取历史事件的 data.autoRetry。桌面和手机的本地到期时间、成员和焦点等待状态在 client/console-projections.mjs 投影。

泳道和 CLI 的产物列表共用 SQLite 的 visible_artifacts 读模型。任务文件页展示当前文件和变更；文件、协作工具栏对齐。控制台和协作记录通过 web/console-stream.mjs 的 onHistoryStart 触顶分页。文件角标按路径计数。手机待验收行在摘要含有 `artifactFileCount` 时展示文件数，入口在 `apps/mobile/src/features/tasks/model.ts`。泳道触顶分页、版本预览和重新进入任务空间的验收见 scripts/test-trace-lanes.mjs。

Baton Trace v1 的版本与来源引用在 `client/baton-trace.mjs`，Runtime 适配由 `server/runtime/trace-event.mjs` 收口。任务事实经 `server/run-timeline.mjs` 提供分页读取，正式泳道入口在 `web/task-lanes.mjs`，版式依据设计稿 `.interface-design/redesign/pages/task-lanes.html`；跨视图契约见 [docs/33](33-baton-trace.md)。

Mac 首次设置管理员的会话生命周期由 `server/auth.mjs` 管理，无填写时限。契约见 [认证与登录态](14-console-authentication.md)，隔离时钟回归在 `tests/auth.test.mjs`。

移动端任务和自动化的紧凑导航按钮在 `apps/mobile/src/ui/header.tsx`，Android Relay 设备密钥及 TLS 握手在 `apps/mobile/modules/baton-transport/android/src/main/java/expo/modules/batontransport/RelayTls.kt`。

Run Files 的快照、基线与文件浏览复用按目录缓存的 `.gitignore` 匹配器。工具缓存目录名在 `server/tool-cache-directories.mjs` 集中定义，SQLite 视图也用它过滤历史。浏览另有生成文件过滤（`out/` 保持可见）。契约见 [docs/13](13-local-artifact-rendering.md)。

Server 优先从实例目录 setting.json 的 env.BATON_RELAY_URL 读取 Relay 地址，未配置该键时读取同名进程环境变量。工作空间设置显示连接状态和配对二维码，统一设备列表支持撤销直连与 Relay 会话。Relay 首页和 /healthz 返回准备状态。 任务目录分页优先返回置顶任务。

登录工作空间选择由 `web/workspace-choice.js` 和 `apps/mobile/src/app/connect.tsx` 呈现。Relay 监听和 CONNECT 协议在 `relay/server.mjs` 与 `relay/wire.mjs`，手机端在 `apps/mobile/modules/baton-transport` 选择外层 HTTP 或 HTTPS。无协议局域网地址的探测规则位于 `apps/mobile/src/workspace/link.ts`。

客户端经直连或 Relay 访问 Server。共享令牌契约在 server/session-tokens.mjs、docs/14 与 docs/31；手机登录、扫码与续期在 apps/mobile/src/app 和 workspace/session.tsx。

运行时读取用户的普通偏好，再应用当前数字员工的模型、思考档位和所选扩展。Claude Code 的输出预算及自动压缩环境参数通过子进程传入。 入口见 server/runtime/extensions.mjs 与 portable-extensions.mjs。

「待我处理」角标实时统计符合任务目录条件的当前任务，标题汇总各状态列表的分页总数。角标和列表共用待处理状态定义。

Baton 业务 SQLite 和派生历史索引固定在配置根的 `sqlite/`。工作目录的 `records` 保存执行文件。App 与 CLI 共享实际路径查询和确认清除任务、运行历史与沟通会话的工作目录切换契约。清除数据保留工作目录和 records 目录，以便重启。

手机任务状态筛选在 `apps/mobile/src/app/(workspace)/tasks/index.tsx`。沟通和协作记录共用 `ComposerLayout`，Android 由禁用触摸的容器内的 `BatonKeyboardInsetsModule.kt` 提供系统键盘遮挡尺寸。`apps/mobile/src/app/chat/[chatId].tsx` 和 `apps/mobile/src/features/workspace/collaboration.tsx` 在点击时显示待发记录，提交回执确认后异步刷新历史。

公网登录限流由 `server/workspace-http.mjs` 执行。账号与 IP 的 24 小时封禁持久保存于 `server/workspace-identity.mjs` 的工作空间访问库。

手机客户端源码统一在 `apps/mobile/`，iPhone 原生工程在 `apps/mobile/ios/`。独立工作空间服务的启动命令见 [工作空间服务](31-workspace-service.md#独立运行服务)。

Mac 登录和设置展示的服务端地址与公网登录限制见 docs/31 和 server/workspace-http.mjs。手机的整页和列表加载提示共用 apps/mobile/src/ui/states.tsx。

英文布局与记录字号：`client/locales/en.json` 仅缩短实测超出区域的群聊副标题与任务筛选译文；`web/styles/` 将协作记录与沟通正文降为 `--fs-body`/`--lh-body`，≤860px 设置导航换行、目录搜索保持可收缩 220px，`web/app/workspace.mjs` 让控制台成员元信息按 Runtime/状态分段换行。仅呈现，
CLI/HTTP/Store 不变；隔离 Electron 英文宽窄截图验证。

附件与收起侧栏：web/communication.js 共用图片按钮（持久附件和本地发送反馈均直接显示图片），web/styles/ 统一56px待发卡片、320px消息图片上限及有界预览；≤1000px自动收起与手动收起都隐藏计数。验收 scripts/test-communication-media.mjs 覆盖源/包内、横竖小图、失败回退、下载、任务/沟通、两主题宽窄及零 Provider；HTTP/CLI 附件协议无变化。

协作历史连续读取：web/app/collaboration.mjs 向前累加旧页、按 ID 去重并恢复可见消息锚点，web/styles/ 居中加载入口；任务与沟通消息共用 client/console-projections.mjs 的月日/跨年时间标签。collaborationContent 展示已知 summary/handoff 报告（含历史引号错误），App/CLI 共用，
不改历史、路由或执行。验收：client-projections/settings/communication tests、test-collaboration-flow。

配置根扁平化：apps/electron/configuration-root-migration.mjs 在认证/浏览器打开前搬迁旧 ~/.baton/desktop 到 ~/.baton，私有 journal 记录原 inode 并恢复中断，冲突与活动旧实例拒绝；main/runtime-paths、server/data-home 与 cli/client 共用新根。storage.json 保留工作根并追加旧 Runtime 根读取映射；默认 workspace 子树仍可安全整理/清除，业务数据不搬迁。契约 docs/30、18、21；回归 configuration-root-migration/data-home/storage-layout/data-reset 与打包隔离 HOME 验收。

沟通留白：`web/styles/` 的身份栏、消息记录与输入卡片统一使用 `--sp-7`（20px），≤860px 为 `--sp-5`（12px），消息头像/分隔线与头部、输入卡片外缘对齐；正文缩进和任务协作留白保留。仅样式调整，App/CLI/HTTP/Store 协议不变；设计事实见 docs/06 与 .interface-design/system.md，宽窄/主题及输入回归复用隔离 Electron 验证。

App/CLI 对齐：cli/main.mjs 将任务暂停/恢复/重试/归档映射到现有 HTTP，cli/workspace.mjs 提供长期沟通、控制台游标持续读取及文件命令；client.mjs 流式下载，最终确认仍仅客户端。MCP 工具搜索分页共用 client/mcp-tool-page.mjs，workflow-editor 补齐高级业务字段。契约 docs/21、17、06；隔离验收 scripts/test-app-cli-parity.mjs、tests/cli-workspace.test.mjs。

MCP 超时与详情编辑：server/runtime/mcp-tools.mjs 使用45秒发现预算；web/styles/ 的 directory-detail-header 显式 no-drag，确保抽屉覆盖宿主标题栏时的真实鼠标命中。CLI tools 帮助与 docs/15、21 同步，字段不变；tests/mcp-tools.test.mjs 覆盖超过旧15秒的初始化。

扩展目录加载：runtime/marketplace.mjs 移除插件、资源和原始源副本的整树 SHA256 比较；安装摘要仅作元数据，缓存变化不阻断当前/冻结引用。App/CLI 共用加载规则，命令字段不变；回归 tests/marketplace.test.mjs，契约 docs/08、15、26。

待我处理性能与自办呈现：`web/app/inbox.mjs` 的 refreshInbox 以 runId+run.status+task.updatedAt 签名缓存 compact 详情，空闲轮询不再产生每任务一次 workspace 请求；`client/console-projections.mjs` 对发送者即接收者的消息隐藏目标。DeepSeek Harness 兼容层升级
0.2.2-rc.1（turnBoundaryOf），官方桥重拷贝见 `server/runtime/vendor/dsh-hooks/`；真实验收 test-dsh-real 覆盖单人经理自办不显示自指目标。

待办详情连续处理：`web/app/inbox.mjs` 的 `advanceInbox`、`renderInboxPreview`、`sendInboxAnswer` 保留已回答问题/上下文与任务内容，标题同行进入工作区；回答成功及确认完成后选择下一项，失败保留草稿。`web/styles/` 维护标题同行与窄屏换行。验证 `tests/settings.test.mjs` 的
inbox 场景及隔离 Electron；HTTP/CLI/Store 不变。

消息输入与 MCP 编辑：`web/communication.js`、`web/app/collaboration.mjs` 在显示本地消息时清空 composer，只对未确认失败展示恢复操作；保留精确回执合并及新草稿保护。`web/marketplace.mjs` 在详情读取失败后恢复编辑按钮，点击重新读取配置，复用原编辑表单。验证：communication/smoke tests、
test-market-catalog；HTTP/CLI/Store 无协议变化。

远程访问入口：`web/settings.mjs` 的 `createRemoteAccessUI` 在「设置 → 工作空间」页内只读显示 Server 配置的 Relay 地址与连接状态、Mac 接入指纹、页内一次性配对面板、统一设备列表以及局域网与 SSH 转发，只在 Mac 本机会话显示，调用 `/api/account/relay` 与 `/api/phone/*`；`web/phone/` 只保留早期云端入口。协议见 relay/README 与 docs/31，纯函数由 tests/settings.test.mjs 覆盖，隔离 Electron 与本地 Relay 的宽窄、双主题验收见 `scripts/test-remote-access.mjs`。无 HTTP/Store 契约变化；Relay 管理是 Mac 本机操作，CLI 无对应命令。

CLI 设置文案与自动化行内状态：`web/settings.mjs` 的分类/标题为「CLI」，保留宿主安装/刷新和快速开始，移除安装说明与登录提示；`web/styles/` 的 `.automation-latest .status-pill` 在清除底色/圆角时同时清除共享内阴影，保留图标语义及控件焦点。隔离验收见 `scripts/test-runtime-settings.mjs`、`scripts/test-automations.mjs`；无 CLI/HTTP/Store 契约变化。

画布连线/任务行操作/群聊删除：`web/workflow-editor.mjs` 关闭会把拖动中临时线算入的 X6 allowMulti，重复连线由编辑器校验，连线后焦点回画布；`web/app/tasks.mjs`、`web/styles/` 让任务行下一步与更多菜单常显左对齐；`web/communication.js` 用齿轮进入编辑群聊并在弹框底部删除群聊（注入共享
confirmDialog）。`server/communication-store.mjs` 的 deleteCommunication 做群聊逻辑删除，`server/index.mjs` 提供 DELETE 路由，`server/persistence.mjs` 目录查询排除已删除；契约见 docs/17，验收见 test-workflow-editor、
test-directory-headers、test-communication-workbench 与 communication.test。CLI 不覆盖长期沟通，无 CLI 变化。

Baton更名：App/CLI/更新仓库与环境变量统一；当前协议、私有配置位置及显式本机切换见 `docs/development/baton-identity-cutover.md`。发送者配色按共享senderId引用，表单/成员换行复用共享控件。待办详情与市场辅助计数渐进加载，不扩大API或派工语义。

首屏与发送反馈（延迟/失败验收：`scripts/test-progressive-loading.mjs`）：`web/app/workspace.mjs` 与 `web/app/page-data.mjs` 拆开任务元信息/协作和目录/引用加载；`automations.mjs` 先显示当前页，再补计数与触发历史；
`web/app/collaboration.mjs`/`communication.js` 按Run/会话保留本地发送记录与真实确认。控制台保持点击后读取；任务消息由App/CLI共享可选`clientRequestId`，Store原子保存并去重，协作投影保留请求引用。工作流指定端口对齐与空心命中在编辑器/布局模块；共享CSS统一协作边距、Markdown与设置入口。

目录抽屉外部点击关闭与团队编辑入口由 `web/app/page-events.mjs` 管理；分组缩进在 `web/styles/`；工作流菱形与箭头在编辑器/只读图。回归见 `test-redesign`、`test-directory-headers`、`test-workflow-editor`；均复用既有业务命令。

石墨逐页结构（视觉规范 .interface-design/system.md）：web/index.html 与 web/app/navigation.mjs 的页面动作槽负责共用 48px 标题栏（图标 + 标题 + 计数，计数由各视图的 data-title-count 提供）；目录、待办、设置和工作区分别约束自己的内容滚动。
marketplace/automations通过headerActions连接顶栏；workflow-editor负责全视口编辑、画布内工具和属性浮层。图形/路由/设置保存仍走已有命令，详见docs/development/paper-alignment-review.md。

沟通头像/天分隔与团队行列表/工作流节点链卡片：`web/communication.js`、`web/app/catalog.mjs`、`web/styles/`；回归见 communication/smoke/electron tests 与 `scripts/test-directory-headers.mjs`、
`scripts/test-workflow-editor.mjs`。保留全部命令，无 HTTP/CLI/Store 契约变化。

石墨设计落地（2026-11-13 替代纸张）：待我处理、下一步/更多菜单、命令面板、列表/看板、详情抽屉、精确回复上下文、即时保存与一体化标题栏。共享 tokens 位于 web/tokens.css，组件位于 web/styles/，compact.css 只保留密度。员工和扩展使用同一目录语言，窄沟通窗口保留首屏发送。扩展新增 usage=all|unused 筛选，App/CLI/HTTP/Store 同步，当前未删除员工或角色引用均算使用；搜索筛选先于分页，不改导入、编辑、执行或冻结协议。

仓库更名为 `dengdai68/Baton`：应用更新 API、严格附件来源、设置 GitHub 链接与打包发布配置使用新地址；应用身份、数据目录和 CLI 业务协议保持不变。README 面向超级个体介绍 AI Team OS，依次提供能力概览、任务主流程图、CLI 命令目录、macOS 安装和源码启动；首次体验见 docs/quickstart.md，详细开发入口见 CONTRIBUTING。首轮中文推广成稿见 docs/development/promotion-kit.md；不改变 App/CLI/HTTP/Store 契约。

GitHub 发布入口：`.codex/skills/baton-release/SKILL.md`；默认 Beta、正式版补丁递增、仅正式版显式打 tag，以及版本标题/简洁说明规则由该 skill 定义。现有旧 CI 发布入口的差异在 skill 中列明。

核心管理双端对齐：Store.createTask 展开 teamIds/个人成员，cli/main.mjs 支持 create --start 与部分成功回执；web/app/catalog.mjs 独立保存员工 capabilities、工作流 handoffFrom，编辑团队状态并移除任务优先级。configuration-cli/catalog 测试及
test-task-creation 隔离 App/CLI 交叉验收覆盖协议与回读。

任务列表工作流：web/app/tasks.mjs 按稳定工作流 ID 组合筛选、展示冻结名称；cli/main.mjs 的 tasks list 同步 --workflow ID_OR_NAME 与引用摘要。scripts/test-directory-headers.mjs 覆盖跨页、组合条件、重置、两主题宽窄布局。

失败人工恢复：Store.retryFailedNode/retryFailedOrchestration 重新排队原失败 Dispatch，pendingRetryDispatchId 优先领取，保留会话、指令引用、咨询父链及累计次数；排除已完成投递的历史错误。web/app/task-actions.mjs 恢复入口与提示同步，CLI 不新增恢复命令。真实会话续接验收见
scripts/test-task-retry-real.mjs。

发行回退：`.github/workflows/release-macos-beta.yml` 的 `draft_assets_only` 从冻结标签构建并只上传草稿完整附件；`tests/electron.test.mjs` 验证公开/未知状态拒绝上传，签名正式工作流保持独立。

下拉定位：`web/floating-list.mjs` 以原生 Popover 顶层容器统一成员/扩展、Runtime 模型和 @ 列表的窗口定位与生命周期，避免弹框滚动裁剪；视觉与退出规则见 docs/06。沟通列表头像复用员工身份颜色，新建对话默认不聚焦选人；居中表单弹框仅显式退出；目录详情与角色编辑抽屉点击外部或 Escape 关闭，内部候选菜单不触发退出，textarea 拖动不改变弹框顶部。

`server/store/tasks.mjs` 冻结任务成员列表和唯一经理，`server/store/catalog.mjs` 负责员工逻辑删除。
运行中任务每轮跟随员工当前 Runtime（身份/角色冻结），成员与沟通会话记录连接指纹，变化或会话丢失时建立带交接标记的新会话并在下一轮输入前置 `read_console` 回顾要求。契约见 [领域模型](03-domain-model.md)。`client/console-projections.mjs` 过滤当前员工 Tab，历史控制台仍可按 Trace 打开。

群聊：`server/communication-store.mjs` 管理独立名字/成员与定向投递，`communication.mjs` 调用 Runtime，`web/communication.js` 展示成员详情及最右侧控制台。创建/编辑 API、公开交流与轮次规则见 [长期沟通](17-communication.md)。

Runtime 恢复结算：local-cli 仅在原生明确成功完成且进程正常退出时让早期错误退为历史；Codex 后续输出不继承旧错误展示。runtime-configuration 覆盖恢复、缺少完成、非零退出及后续新失败；test-roles-ui 覆盖八行提示词和 MCP 卡片隐藏短 ID，CLI 协议不变。

任务创建：web/app/task-form.mjs 的 newTaskModal 只保留标题、内容、可选折叠验收标准和底部成员/流程，移除人员说明生成器；task-create-modal 复用弹框分组与样式。test-task-creation 使用隔离 Electron 验证两主题三种窗口尺寸及真实 HTTP 创建；明确拒绝启动，不将展示测试当 Provider 证据。

设置二级分组密度由 compact.css 统一收紧 Runtime/仓库访问；web/app/tasks.mjs 的 renderTasks 直接展示允许的操作，移除菜单与全局菜单监听。test-runtime-settings 覆盖两主题宽窄展示、删除确认及归档/恢复往返；API/CLI/Store 不变。

设置层级与选择器：settings.mjs 的固定 Runtime 以原生 details 默认收起，页内展开保留表单；styles//compact.css 统一 h3/h4 递减字号。模型与思考等级同排，两类下拉距输入4px并可展示六行，鼠标跨边界不关闭；模型/思考只变显示标签首字母，不改 Provider ID 或 HTTP/CLI 输入值。隔离 Electron 两主题及宽窄验收见 test-runtime-settings。

公开思考展示：Runtime executionContent 保留凭据过滤，空白规范化不再误标脱敏；web/app/console-content.mjs 展示已保存 thinking 正文，空历史正文明确提示未保存，不补造 Provider 未公开内容。验证见 runtime-configuration/settings 与 test-collaboration-flow。

协作记录仅展示角色之间的 Message，保留真实发送者、接收者和正文；系统事件不生成记录行。sourceMessageId 关联实际派工，startMessageId 关联本轮提示词，Web/Electron/CLI 共用投影。底层事件与执行历史保留，无法关联的投递由执行查询查看，不伪造沟通。长消息安全渲染 Markdown 后折叠，展开保留阅读位置；错误详情在控制台，成员状态随最新执行更新。

独立客户端入口：npm start/dev → apps/electron/main.mjs → 自有 server/index.mjs → web/ 与 client/。全部相对依赖、CLI、Runtime、测试在本仓库；抽取来源、保留边界与发布身份见 docs/23-desktop-extraction.md。服务只由客户端 IPC 启动，直接运行拒绝；无独立 Web 部署。renderer 始终用客户端样式，所有 UI 验收只操作 Electron。

普通沟通：communication.mjs 的输出 schema 仅要求 reply；communication-store 只完成当前成员答复，不生成候选转交或子投递，原生会话/消息/历史保留。经理安排独立员工不被其他在途投递阻塞，同一成员的消息排队；Run 进入验收或确认完成时，Store 取消未执行的平台协调跟进投递并记录审计，归档不再被残留复核投递阻塞。

工作目录：run-files 不再读写 .baton-workspace.json 或限定 docs；目录按 path/offset 分页读取，界面按需展开、继续加载和同层重试。CHANGE 将所有业务路径按真实层级合并，工作根与绑定子仓库比较任务初始提交。Workflow artifactPaths 仅为规范相对交付位置，可为空；Store/CLI/提示词同步，不再改写到 docs。执行快照覆盖全部业务路径但保留大小/敏感文件限制，历史冻结文件不迁移。

插件更新：`plugin-updates.mjs` 只按插件页「更新全部」或 CLI `plugins check-updates` 的显式命令运行；GET读取单飞状态，旧自动设置入口返回410，未提供自动周期或服务端定时器。App仅执行中轮询进度，离页停止。应用自身更新仍由Electron updates管理。

MCP 编辑：marketplace.mjs 复用安装校验并保留未改动脱敏值；HTTP 准备新版本与员工绑定，Store 事务更新当前员工、退役旧版本，冻结任务/排队投递不改。界面详情编辑与 CLI mcps update 同协议；团队空态仅保留创建团队引导。

原生 Skill：local-cli 保留 Claude --plugin-dir 但不禁用 Skill；所选 Codex Skill 走调用独占 codex-app-server.mjs，额外根注册、目录核对、线程级启用、精确续接，复用控制台投影。无 Skill 保留 exec，不作失败回退。prompts 不生成技能路径指引；history/mcp 的服务说明和 schema 拥有目录/分页。test-prompt-e2e 的 NATIVE_SKILLS_REAL 模式真实验证；CLI 字段不变、帮助同步。

CLI 连接集中在 cli/client.mjs 的私有 endpoint 发现与实例校验，无目标环境分支；客户端始终提供 CLI 分类。server/data-home.mjs 与 storage-layout.mjs 统一默认数据根 ~/.baton/workspace，Electron 解析独立启动定位并经 storage-relocation.mjs 整理资料；Store 随机 Task UUID 防止共享根碰撞，历史路径不变。真实 CLI 开发 E2E 启动独立 Electron 随机端口，不伪装 Web endpoint。

规则入口：[AGENTS.md](../AGENTS.md)。机器可读模块及联动文件见 `ai/module-registry.json`。

| 目录/入口 | 职责 | 文档 |
| --- | --- | --- |
| `server/index.mjs` | HTTP 服务启动、认证、业务就绪检查和静态资源 | [架构](02-system-architecture.md) |
| `server/http/routes.mjs`、`server/http/router.mjs`、`server/http/routes/` | 有序路由表、资源处理器和 SSE | [架构](02-system-architecture.md) |
| `server/store.mjs`、`server/store/` | Store 装配、领域命令与读模型 | [领域](03-domain-model.md) |
| `server/orchestrator.mjs` | 派工、会话续接、协作和进程执行 | [Runtime](08-real-local-agent-runtime.md) |
| `server/runtime/` | Claude Code/Codex、模型目录、Skill/MCP | [配置](15-employee-runtime-configuration.md) |
| `server/run-files.mjs` | 执行内容、提示词和交付快照 | [文件](13-local-artifact-rendering.md) |
| `server/workspace-git.mjs` | 工作区 Git 状态和 Diff | [文件](13-local-artifact-rendering.md) |
| `server/history/` | 员工历史查询和索引 | [历史](19-agent-history.md) |
| `server/communication*.mjs` | 长期会话与消息投递 | [沟通](17-communication.md) |
| `server/auth.mjs` | 管理员、会话、Origin 与登录限流 | [认证](14-console-authentication.md) |
| `client/console-projections.mjs` | 无副作用的共享展示投影 | [client](../client/README.md) |
| `client/i18n.mjs`、`client/locales/` | 界面多语言：简体源文本为键，繁体/英文目录 | [client](../client/README.md) |
| `web/app.js`、`web/app/` | Renderer 启动与页面模块 | [页面模块索引](../web/README.md#页面模块) |
| `web/settings.mjs` | 外观、工作空间（含远程访问）、Runtime、仓库和 CLI 设置 | [配置](15-employee-runtime-configuration.md)、[工作空间服务](31-workspace-service.md) |
| `apps/electron/` | 桌面窗口、自有后台和受限宿主接口 | [桌面](18-electron-client.md) |
| `cli/` | 认证 HTTP 命令、帮助与输出 | [CLI](21-configuration-cli.md) |
| `tests/`、`scripts/` | 隔离测试、构建及工程检查 | [测试](../tests/README.md) |

## Store 源码导航

调用方从 `server/store.mjs` 导入 `createStore` 和 `clearWorkspaceHistory`。以下文件位于 `server/store/`。

- 输入校验见 `shared.mjs`、`inputs.mjs`。
- 初始状态见 `initial-state.mjs`。
- 目录资源见 `catalog-context.mjs`、`catalog.mjs`、`extensions.mjs`。
- 投递与协作见 `dispatch.mjs`、`member-sessions.mjs`、`collaboration.mjs`。
- 任务与 Run 生命周期见 `tasks.mjs`、`runs.mjs`。
- Trace 与产物见 `traces.mjs`、`run-workspace.mjs`。
- 读模型见 `queries.mjs`、`workspace-access.mjs`。

## 修改入口

- 失败与续接：runtime/local-cli 保留脱敏原始错误并独立判定临时故障；marketplace 仅校验清单摘要、执行计划和实际组件读取路径，不再比较插件/资源/原始源目录整树 SHA256，cli-environment 禁止默认 Python 字节码写入。orchestrator 将瞬时错误交给 Store 延迟重试，非瞬时错误或次数耗尽时停止投递并标记任务失败；prompts 按内容摘要追加变化，模型实际活动确认输入游标。10 秒巡检继续队列或唤醒空闲任务经理，CLI 进度/帮助同步失败恢复语义。

- 任务目录标题由顶栏展示，index.html/styles/ 将内部任务/归档 h2 保留为无占位的可访问语义；web/app/navigation.mjs 更新归档顶栏名称。目录实机回归验证宽窄 客户端及往返搜索。Release 工作流发布成功后按构建输出的精确 artifact ID 清理 Actions 中转包，失败最多保留一天，不删除发布附件/标签。

- 真实模型验收的窄窗口截图等待 renderer 尺寸到位再保存，避免原生窗口异步调整让证据仍是宽屏；不改变产品代码或业务协议。

- 历史与后续答疑：local-cli.mjs 为 Codex 的平台历史 MCP 完整传递 Bridge 自有环境（打包版 Electron Node 标记）并设为 required，不改变 Provider 自身环境。web/app/collaboration.mjs 协作流渲染全部消息及关联派工、协调事实，移除固定验收副本和停止答疑按钮；styles/ 缩小人类气泡。
  安装包协议测试与 test-prompt-e2e 的 PACKAGED 模式覆盖真实历史调用和完成后答疑；CLI/状态机/历史可见性不变。

- 应用标志：web/icons/application.png 保留用户提供的蓝紫 A 原图字节；scripts/build-app-icon.cjs 以 Swift/CoreGraphics 保留完整构图并生成圆角与透明留白，sips/iconutil 生成 ICNS 尺寸。侧栏/Dock/安装包同源，菜单栏使用原生单色模板；无浏览器、新依赖或业务权限，移除过时三柱 SVG。

- 紧凑工作台：团队/工作流在 web/app/page-data.mjs 搜索后分页，任务归档/新建在搜索行；共享/compact 样式上移目录操作。tracePromptMarkup 展示完整脱敏提示词及已确认原生会话 ID；工具仅按 Trace/原生调用 ID 归并重复阶段，单次调用内重复输入只显示一次，不同调用即使参数相同也保留各自输入输出，无 ID 不猜测。
  人类协作元信息与正文气泡分离；侧栏/安装包同源图标。CLI 字段不变，扩展隔离帮助同步。

- 控制台降噪：client/console-projections.mjs 的 isRoutineConsoleEvent 在分组前过滤无内容的常规通知，统一识别任务 Provider 类型前缀与沟通无前缀事件，任务与沟通共用；原始分页窗口、审计、日志及 CLI 不变。内容引用、工具、异常与未知消息不隐藏。

- 指令分层：server/prompts.mjs 组装系统指令/当前输入；工作流仅经理、执行环境进系统层。Store 消息游标只投递新消息，原生会话拥有历史；Bridge 准备工具指引和快照，Runtime 使用 Claude 系统追加文件/Codex developer_instructions。真实验收见 scripts/test-prompt-e2e.mjs，CLI 参数不变。

- 目录顶部一致性：index.html 为团队/工作流采用同行搜索/创建工具栏，styles/ 统一紧凑高度；compact.css 移除团队/工作流列表顶边框。scripts/test-directory-headers.mjs 以隔离数据操作六页、宽窄 客户端、跨页搜索及创建弹框；CLI/HTTP/执行协议不变。

- 沟通工作台：`communication.js` 新建只选人，一人私聊、多人独立群聊；省略群名由 `communication-store` 按员工姓名生成。单聊无成员栏且使用控制台图标，群聊使用带人数/员工头像的加宽成员栏和居中只读详情弹层；双击标题区编辑群名。控制台仅展示所选员工，无全员 Tab，更早记录仍按游标加载。`styles/` 负责单行省略与固定图标，`test-communication-workbench` 覆盖两主题宽窄、改名失败/轮询保留、创建和定向控制台；Runtime/CLI 不变，契约见 docs/17。

- 沟通工作台：communication-store 拥有附件引用与每次投递/尝试的会话事实；Run Files 管理原文件和私有正文，HTTP 暴露同源上传、校验下载、成员分页控制台。communication.js 管理半屏布局/草稿/未读，app.js 注入与任务空间同一个 renderer/hydrator。详情见 docs/17；CLI 未覆盖长期沟通，本轮无 CLI 命令/字段变化。市场头像复用员工 palette。

- 员工扩展选择器的开/关及焦点归还集中在 `web/marketplace.mjs`；鼠标移出、表单外部点击与键盘焦点离开关闭列表，事件仅绑定当前表单，不扩展 HTTP/CLI 或 Runtime 协议。源码与安装包 UI 回归覆盖插件/MCP 各自的鼠标、键盘及保存回读。

- 插件来源链接在 `marketplace.mjs` 的安装复制阶段按 `configuration.mjs` 提供的 sourceRoot 展开，执行期仍拒绝链接；CLI 操作帮助同步边界。详情统一滚动区与稳定卡片布局在 `styles/`，滚轮/键盘、跨行对齐和真实链接 Skill 加载分别由 Electron/插件 E2E 覆盖。

- 协调流程：Store → Orchestrator → Runtime；平台只执行协调决定，不评价业务结果。
- 角色：Store 拥有 roles 集合与员工有序 `roleIds` 多选绑定校验/删除拒绝；Task 创建把角色文本冻结为员工快照的 `roleSnapshots`，沟通投递快照在发送/重试时嵌入；`prompts.mjs` 把快照中的角色提示词并入应用系统指令（任务与沟通共用，Claude `--append-system-prompt-file` / Codex `developer_instructions` 通道不变），Runtime 无角色状态。界面 BUILD 组有独立角色目录；CLI 为 `roles` 组与 `agents` 的 `roleIds`。
- 角色侧栏展示：`web/preferences.mjs` 的 NAVIGATION 包含 roles，隐藏选择可重载保留、默认恢复与空 BUILD 分组共用现有偏好逻辑；`web/index.html` 用 SVG 人物名牌替代字体符号，`apps/electron/compact.css` 补同形蒙版以修复实心方块。`test-roles-ui.mjs` 验证偏好及宽窄窗口、两种主题；只改展示，CLI 无变动。
- 配置能力：HTTP/Store、界面与 CLI 一起核对；当前输入协议见员工配置和 CLI 文档。员工/插件/MCP 目录共用同行搜索工具栏与卡片；插件/MCP 删除经 Store 记录 extensionRemovals 并拒绝当前员工引用，文件保留供冻结任务使用。
- 插件/MCP：`web/marketplace.mjs` → 认证目录/详情与来源整批 import → Runtime 不可变插件版本及拆分 MCP；员工只选 pluginIds/mcpIds，创建/编辑均可设置 active/inactive。`mcp-launcher.mjs` 通过现有 SDK 桥接 SSE/Streamable HTTP；`plugin-hooks.mjs` 为 Codex 执行完整性校验的选定命令 Hook，Subagent 配置投影到 Trace。Electron 认证/启动定位仍在 ~/.baton，业务资料指向配置根内 .baton/<实例>，见 docs/30。
- 市场整批导入解析 Claude/Codex 本地及 HTTPS Git 条目，ref/sha 记录实际来源；配置根先归一祖先别名。清单/Hook/Skill 分 Runtime 投影，目录/CLI 展示静态兼容性与原因，员工绑定拒绝不兼容。Codex MCP cwd 在私有启动器生效，npm/archive/command 来源仍明确拒绝，详见 docs/15。
- 展示：优先共享投影和现有样式，桌面差异放入 `compact.css`；工具命令/文件摘要解析在共享投影，可见行加载与 Read/Write 正文展示在 `web/app/console-content.mjs`。
- 消息方向由 renderer 的真实 sender 判断：人类右、员工左，不改变协作投影/CLI。市场整行空/错误状态在 `marketplace.mjs` 的网格外；工作根设置在 HTTP 校验并创建目录后交 Store 保存，见 docs/02、06。
- 工作目录：当前文件与 CHANGE 共用 `workingFileTree`；不再提供交付版本页面，历史文件仍由 Run Files/API/CLI 管理。提示词组装、澄清与新指令的代码路径见 [提示词组装](22-prompt-assembly.md)。
- 文件下载：`web/app/files.mjs` 的下载命令 → 认证 `content?download=1` → Run Files 的共享路径校验和流式读取；根目录间距使用 界面中两个文件面板共享的样式。现有 CLI 查询 Artifact 历史，不包含当前文件下载命令，本轮不扩展 CLI 权限或协议。
- 新增模块：先更新注册表；契约变化同步 source of truth、测试和变更记录。
- `renderWorkingChanges` 与 `directoryPageMarkup` 保持左侧纯目录树，不展示空态和说明段落；读取错误移至树外，右侧预览保留比较基准，CLI/API 不受影响。

发布检查：`scripts/test-packaged-electron.mjs` 验证控制台默认选择最近执行者，再显式切换员工读取历史；无选择时不再期待旧的空白提示，仍触发真实按需加载。沟通夹具创建独立群聊，并按实际输出 schema 区分私聊 reply 与群聊 mentionAgentIds。

记录可读性：`renderChatStream` 按 Trace 时间合并提示词/事件并尊重分页窗口；`collaborationRecords` 提供视觉状态投影，沟通按稳定发送者配色，共享 tokens 在 renderer、紧凑覆盖在宿主；CLI 排除视觉元数据。

源码 UI 验收先等待员工首页加载完成再遍历旧页，不把先行渲染的提示词元数据误认为历史已加载；按记录 ID 定位需要滚动读取的正文。

重复导入：server/index.mjs 串行准备，Store 按来源＋名称（插件）或安装名称（MCP）匹配；Store.replaceImportedExtensions 原子切换当前员工及退役旧版本；冻结历史保留。CLI 同步覆盖回执与渐进帮助。角色空态复用 MCP 整行提示。

全部目录空态共用 directory-empty，整行对齐、14px 16px 内边距、主题浅色背景、虚线边框和6px圆角。

品牌与目录视觉：web/styles/ 维护蓝/青/紫 tokens、状态标签与 directory-empty；apps/electron/compact.css 复用品牌，仅覆盖宿主密度和主题表面。用户新 PNG 生成同源 ICNS，菜单栏用彩色缩略图而非 alpha 模板。开发方法入口 `.codex/skills/baton-development/SKILL.md` 引用 AGENTS 与 docs/06；隔离验收 `scripts/test-brand-presentation.mjs`。

Runtime 设置入口：固定两项与 Store enabled 门禁见 docs/15，宿主默认 CLI 安装及委托凭证发布见 docs/18，认证生命周期见 docs/14，CLI 部分更新协议见 docs/21；验收脚本 scripts/test-runtime-settings.mjs 支持隔离源码/安装包及显式真实 Provider 模式。

任务目录打开：web/app/workspace-details.mjs 在复制后提供打开按钮 → preload 零参数 openWorkspaceDirectory → main 核对当前 Run 与认证 summary 中的目录 → shell.openPath。无新 HTTP/CLI 协议；宿主边界见 docs/18。

任务中心搜索区与任务列表左右外缘对齐，搜索区到列表保留8px间距，当前任务/空搜索/归档列表一致；桌面compact.css去除full-panel的重复内边距。仅展示调整，无HTTP/CLI协议变化；test-runtime-settings覆盖两主题宽窄窗口。

目录空态统一由 `web/styles/` 的 `.directory-empty` 维护，跨满列表/卡片行并对齐左右边缘，内边距14px 16px；沟通选择器跟随其列表宽度。实时同步移至登录信息旁，窄侧栏保留可访问的状态圆点，顶栏不重复。仅呈现变化，无 CLI/API 协议影响。

应用标志更新为用户最新提供的 1536×1536 蓝紫渐变版本，PNG 原样保留（SHA-256 `530b81a4b34e489a9886d289c27151d1359fa2d8ebc3118c8d3c89adf46f38c9`），侧栏、Dock 与安装包使用同源派生图；菜单栏保留原生单色 A 模板，macOS 包图标从同源 PNG 生成 ICNS，不改变主题配色或 CLI/API。

长任务排查：`server/runtime/local-cli.mjs` 区分 Claude 原生后台等待与活动轮次空闲；`server/prompts.mjs` 维护必要业务上下文及增量投递；`web/app/console-stream.mjs` 的控制台按事件更新并在摘要刷新时保留阅读 DOM。

经理正文已返回但 Run 空队列仍 running：查 orchestrator.acceptDelivery 的 managerDecision 完整性及 routing: 纠错投递，不以正文“已验收”自动改状态。

- 应用图标按用途派生：build-app-icon.cjs 保留用户原始 PNG，生成干净 UI 图、824/1024 比例 Dock 图及同尺度 ICNS、18pt/2x 菜单栏模板；主进程启用原生模板适配明暗，不将彩色底板作为模板。资源与复现见 web/icons/README.md，无 CLI/API/任务协议影响。

应用更新：apps/electron/updates.mjs 拥有正式版发现/下载状态，主进程封闭 IPC 与原生 MacUpdater；更新状态和按钮仅在设置/updates 区域展示，复用 renderer 样式，不创建通知卡。server/index.mjs 仅通过父子私有 IPC 原子预留空闲重启，锁期间拒绝新写入并暂停调度。发布/签名边界见 docs/24-desktop-updates.md；不改变 CLI 配置命令或任务决定。

更新页的两个配置区直接使用设置 h3 标题，不重复 Tab 名称；settings.mjs 将动态版本 span 与 GitHub 文字链接并列，状态刷新不覆盖链接。styles/ 复用设置间距并支持换行，test-application-updates 覆盖标题层级与版本旁链接。无版本号、CLI/API 或更新机制变化。

DeepSeek Harness：dsh.mjs 驱动独立 SDK，dsh-plugin.mjs 在原生 Runtime 注入字面系统段和模型目录；local-cli 负责统一诊断/错误类型。Store 提供固定 dsh 槽位、effort 和原生身份确认，Orchestrator/communication/probe 路由同一实现。marketplace 声明原生 Skill/MCP 的 DeepSeek Harness 兼容性并拒绝专有 Hook/Subagent，UI/CLI 同步；dsh.test 与 test-dsh-real 分别验证协议和真实任务。决策见 docs/25。

Runtime 安装状态：cli-environment.runtimeInstalled 按实际执行 PATH 只读检查，index 注入 Store；Store 的 installed/有效 enabled 同步 UI 和 CLI，缺失时开关关闭锁定，拒绝 enabled 修改及新调用。完整展示名称 DeepSeek Harness 不改变 dsh 标识。

协作简化：web/app/collaboration.mjs 不展示总条数、强制 @ 说明和回复问题副本；Store 的 submitHumanMessage 对未指定接收者路由给冻结 Run 经理，CLI message schema/help/example 同步可选接收方。精确澄清与归档/终态规则不变；styles/ 将提示词会话 ID 与内容框左边缘对齐。

跨 Runtime 插件源标准与冻结执行计划见 [docs/26](26-runtime-plugin-compatibility.md)；入口 `server/runtime/plugin-compatibility.mjs`，DeepSeek 原生组件物化 `dsh-extensions.mjs`。已有安装兼容性由当前适配器派生，不能依赖历史 providers。

市场卡片在 web/marketplace.mjs 只保留真实插件版本与详情，不显示 MCP 短 ID；Runtime 兼容信息保留在详情和员工选择器。三 Runtime、两源格式与三种 MCP 传输的真实兼容验证入口为 scripts/test-plugin-runtimes-real.mjs。

正式安装包回归 scripts/test-packaged-electron.mjs 在隔离 HOME/PATH 验证 Codex 缺失时关闭并拒绝启用，再安装只供检查存在的可执行夹具验证开关更新；不依赖或调用操作者的 Codex。

应用更新下载展示：settings.mjs 将进度条和百分比保持同一行，下载期间隐藏独立 settings-note；styles/ 使用无底板/边框的紧凑进度行。test-application-updates 覆盖手动/原生进度、结束隐藏、两主题宽窄布局；下载、校验、宿主和 CLI/API 协议不变。

ai-minions 兼容：plugin-compatibility 的 v3 计划处理已知源模型别名和 Skill/提问工具；解析仅规范化因单行 description 冒号产生的 YAML 错误。extensions.nativePluginRuntime 在私有调用目录生成原生 YAML 投影，source/安装树/冻结引用不变；市场将格式错误限定到对应插件并返回可定位且不含原文的原因。真实源验收见 scripts/test-ai-minions-real.mjs，协议见 docs/26。

组件错误隔离：marketplace 导入独立捕获 Markdown/Hook 定义错误，原始 source 完整保留、有效执行树排除错误文件并生成按方言的原生清单；返回 warnings，web 安装警告弹框/详情与 CLI 共用。路径/完整性错误仍阻断批次。多角色由 Store 校验 roleIds 并冻结 roleSnapshots，prompts 按顺序注入，员工表单以框内多选标签添加/移除，不展示排序；真实兼容矩阵同时验证坏组件不影响三个 Runtime 和整组角色生效。

员工框内多选：web/marketplace.mjs 的 createEmployeeMultiSelect 同时服务角色、插件与 MCP；web/app/catalog.mjs 只组合角色目录和保存值，styles/ 统一输入边框内的标签/搜索/横向滚动与悬停桥。移除角色排序箭头/序号，绑定及 Runtime/CLI 协议不变；test-roles-ui 覆盖两主题宽窄、框内几何对齐、
键盘及保存回读。

员工配置简化：web/app/catalog.mjs/CLI 只展示并接受 business/manager，不再接收 repository。Store 新 Task 的仓库来源/绑定为空，工作根统一；旧任务冻结仓库仍由 Run Files/Orchestrator 原逻辑执行。沟通真实续接验证见 test-communication-direct-real，完整新任务验收见
test-dsh-real。

任务协作：`server/task-patrol.mjs`（10 秒非阻塞检测）→ Store 经理巡检投递 → Orchestrator；错误只由人工续接原员工。共享协作投影仅角色消息，Trace.inputMessageId / Message.startMessageId 连接本轮提示词。契约见 docs/03、docs/22；回归见 tests/task-patrol.test.mjs、scripts/test-task-collaboration-real.mjs。

问题沟通统一进入 Message：Store 不再维护独立问题清单，Runtime 结果中的旧清单字段明确拒绝；prompts 引导用 summary/consultation/handoff 报告和交接。UI 移除风险面板及角标，CLI progress 移除 openDefects，历史索引只索引当前领域记录。见 docs/03、docs/21、docs/22。

Runtime 启动恢复：local-cli/codex-app-server 在原生会话建立前识别鉴权失败并结束，communication-store 失败只等显式重试。web/communication 提供失败重试入口和蓝色控制台选中态；web/app/styles 同步描述字号与无文字目录加载。真实验收见 scripts/test-codex-login-recovery-real.mjs。

任务执行内置 PostToolUse Hook 经调用级私有 socket 触发 Run Files 登记动态克隆仓库；基准只取明确 clone reflog 起点，私有持久记录不随提交/重试更新。CHANGE 与 diff 动态发现并按最深仓库归属比较；缺少起点明确提示仅未提交差异，读取/轮次结束补查，无额外协作消息或自动 Git 写操作。

当前文件与 CHANGE 左侧目录树仅展示文件/目录及必要操作，移除空目录、展开后读取、无更改、仓库基准等提示段落及 CHANGE 解释副标题；实际读取错误移至树外，比较基准保留在右侧预览头部。仅展示变更，无 CLI/API 协议变化。

待答复的人类澄清卡片由共享样式 `.collaboration-row.needs-answer` 保留左右 12px 内边距，时间、正文及操作与左侧状态色条分开；桌面紧凑布局只覆盖垂直内边距，水平内边距遵循共享样式。仅样式调整，无 CLI/API 或消息语义变化。

员工卡片布局由 web/app/catalog.mjs 与 web/styles/ 维护：头像、姓名与右上状态/经理类型顶部对齐，同排左右对齐 Runtime 与扩展数量；纯展示变化。

自动化入口：server/automations.mjs 管理配置/分页记录和事务触发，automation-schedule.mjs 使用固定 cron-parser 计算五段 Cron/IANA 时区，automation-scheduler.mjs 每10秒领取并异步执行；web/automations.mjs 目录复用 web/app/task-form.mjs 创建弹窗和
web/app/workspace.mjs 工作区。普通列表排除自动化，人类协作按 Task.kind 隔离。契约见 docs/27；验收 tests/automations.test.mjs、scripts/test-automations.mjs、scripts/test-automations-real.mjs。

发布上传恢复：`.github/workflows/recover-release-upload.yml` 在 GitHub runner 还原草稿中的原始安装包分片，校验操作者清单哈希、分片和原 SHA256SUMS，保留原源码提交和构建，成功后清理临时分片但不公开；契约见 docs/24。

Store.updateRunMembers 管理当前成员并保留冻结历史；CLI tasks members 同步认证 PUT。history 增加员工目录两工具。tests/task-members.test.mjs、scripts/test-issue3-ui.mjs、scripts/test-issue3-real.mjs 验证 Issue #3。

自动化空态：web/automations.mjs 复用 directory-empty 标题＋说明结构，与其他目录页同高；搜索无匹配与尚未创建分别说明。

当前任务/自动化默认流程为 Store 固定协作快照；可选模板协议见 docs/03、21、27。Provider 详细诊断在 local-cli 的 execution content，资料展示共享 web/communication.js 的 employeeDetailMarkup。

员工目录角色筛选入口为 web/app/page-data.mjs 与 cli/main.mjs，共用认证目录及 roleIds；任务详情 Tab 展开与自动化页头由 renderer 管理。员工澄清原投递等待/答复续接仍以 Store askQuestion/answerQuestion 为准，dispatch-routing 测试覆盖 A→B→A。

自动化与员工筛选密度：web/automations.mjs 管理输入防抖、状态即查和触发分页，styles//compact.css 对齐任务列表控件与8px间距；配置复用 workflowDetails 查看流程，test-automations 覆盖两主题宽窄布局、即时查询与返回分页。执行协议不变。

群聊追问由 communication-store 按每条明确 @ 消息入队，复用同成员 FIFO 与完成幂等，不再按人类根消息抑制已参与员工。prompts 同步忙碌排队与结束语义。communication.test 覆盖 A→B→A、忙碌/失败队首及重复回调。员工详情共用展开 Markdown 提示词，文件工具进入预览标题，test-issue3-ui 检查两主题宽窄布局。

主目录控件统一：compact.css 让任务、自动化、团队、工作流、员工、角色、插件/MCP 市场共用32px搜索/筛选高度；styles/ 将角色页纳入44px目录工具栏。test-directory-headers 对比任务控件高度及员工/角色顶部、搜索和卡片坐标。无 CLI/API 变化。

界面规范对齐：工作目录页签行移除下分隔线，当前文件/CHANGE 共用右侧无边框刷新图标；CHANGE 移除更改计数工具栏，对比布局/范围移入文件预览标题右侧，与当前文件保持同一标题结构。刷新忙碌/失败恢复及原文件选择语义不变。共享弹窗改用原生 dialog 维护键盘模态与焦点返回，居中表单仍仅显式关闭，目录编辑抽屉点击外部或 Escape 关闭；统一 Runtime 同行字段、设置选中态、主题预览和语义焦点 tokens，移除弹窗硬编码阴影并支持减少动画。桌面维持紧凑尺寸，粗指针操作使用 44px 点击区。仅界面/交互变化，无 App/CLI/HTTP/Store 契约变化。 现行尺寸及已处理冲突记录在 `.interface-design/system.md`；隔离验证扩展 `scripts/test-issue3-ui.mjs`。

自动化任务标题统一为 `自动化名称#yyyy-MM-dd HH:mm:ss`（当地时区、24 小时制；定时取计划时刻，手动取触发时刻）。触发列表首列展示真实任务标题；HTTP/CLI 的触发回执、列表和 latestTrigger 返回 taskTitle，未生成任务为 null；不重写历史任务名称。

自动化触发记录仅按是否存在已创建的 Task/Run 提供「查看详情」，运行、暂停、待验收、完成、失败或取消均保留；未生成任务的跳过/创建回滚记录无入口。操作列固定在表格右侧，窄窗口无需横向滚动寻找详情。

`server/store/dispatch.mjs` 按员工领取队列、批量派工原子创建定向消息，`orchestrator.mjs` 单次准备后并行调度不同员工，新增消息唤醒调度器；`runtime/registry.mjs` 按 Run/员工注册、按 Run 停止全部调用。
`prompts.mjs` 给经理提供 assignments、wait 与全量待执行状态。App/CLI 展示全部运行 Trace。验证：`tests/task-parallel.test.mjs`、`scripts/test-task-parallel-real.mjs`。

沟通图片/文件与自动化密度：`web/communication.js`、`web/automations.mjs`、`web/styles/`；位图 preview 在 `server/index.mjs`，契约 docs/17，隔离验收 `scripts/test-communication-media.mjs`。

任务草稿：`web/app/task-form.mjs newTaskModal` 将保存和开始分开；`client/console-projections.mjs` 的 backlog 标签为草稿；Store/HTTP 沿用 createTask 与 createRun，CLI 默认 create 与 --start 等价。隔离 UI/CLI 与真实启动验收见
`scripts/test-task-drafts.mjs`。

扩展配置目录：store.registerExtensions/queryExtensions/removeExtension → configuration-store 私有 JSON；persistence 用 SQLite revision 协调业务绑定。HTTP 导入/编辑与 plugin-updates 一致提交，App/CLI 搜索后分页使用元数据缓存。契约 docs/30、docs/15、docs/07；测试 configuration-store、extension-catalog 与 scripts/test-market-catalog。

长任务与协作附件：store.getRunExecutionContext 与单条读取供 orchestrator/工作目录使用；Run Files 保存任务附件，HTTP 复用受认证二进制路由，web/app + communication 复用图片与文件组件，CLI message/reply 接受 attachmentPaths。契约 docs/03、13、14、21、22；test-task-attachments 含真实 Claude 验收模式。

附件输入呈现：`web/communication.js` 的 `attachmentControls/draftAttachments` 由沟通与 `web/app/collaboration.mjs` 协作输入区共用；`web/styles/` 的
`.message-composer-input/.communication-draft-attachments/.composer-icon-button` 维护统一边界、缩略图与图标状态。

输入卡片预览区的图片和文件统一48px高，图片保持比例；共享实现位于 `web/styles/`，协作与沟通一致。

角色扩展：store/communication-store 冻结合并，runtime/marketplace 解析，index/App/CLI同步选择契约；tests/extension-catalog.test.mjs 覆盖合并去重、解绑与冻结历史。自动化级联删除：automations/index/run-files；tests/automations.test.mjs、
scripts/test-automations.mjs。固定高度多选及统一表单滚动：web/marketplace.mjs、web/app/catalog.mjs、web/styles/。

## 有界数据路径

性能架构见 [docs/28](28-performance-architecture.md)，审查与复测见 [性能报告](development/performance-audit-2026-11-06.md)。持久写：`server/state-journal.mjs` → `persistence.mjs` 实体增量事务；历史：`server/history/index.mjs` 提交水位；资源准入：`server/execution-budget.mjs`（任务/沟通共享）；文件摘要：`server/file-fingerprints.mjs`；缩略图：`server/attachment-thumbnails.mjs`；异步诊断：`server/diagnostic-writer.mjs`；客户端字节缓存：`client/byte-cache.mjs`。目录分页/compact/协作游标契约由 Store/HTTP 所有，App 和 CLI 共用。

派工协议纠错：orchestrator 将单人 instruction 归一为 assignments → Store 原子定向投递；协议拒收由 Store.rejectDispatchRouting 保留原报告/文件、失败 Trace 和 routingError，在同一会话内一次纠正，重复失败转人工续接。验收遇到其他工作时延后，deferredRevisit 不阻塞员工报告或反复调用。见 docs/03、22；tests/dispatch-routing、task-parallel 与 test-task-collaboration-real 验证。

已有快照首次进入实体存储：`persistence.save` 在同一事务完整物化未初始化集合，再剥离快照数组；`tests/state-journal.test.mjs` 覆盖干净/部分脏日志、失败回滚及已有实例列表/详情与重启一致。

协作回复后的滚动：`web/app/collaboration.mjs` 的 `renderCollaboration` 统一捕获/恢复阅读位置；`sendInstruction` 成功后退出历史页并请求最新页，“最新”按钮使用同一跟随规则。定向宽窄隔离验收使用
`BATON_COLLABORATION_SCROLL_ONLY=1 node scripts/test-collaboration-flow.mjs`，包含真实澄清回复与发送失败保留阅读位置；无 Provider 调用或 CLI 协议变化。

工作流画布：web/workflow-editor.mjs复用X6编辑节点/连线与正文，client/workflow-description.mjs共享确定性预览/Markdown；Store维护edges及派生节点关系、校验与冻结。Run Files为经理Trace写workflow.md，prompts仅引用路径，员工只收到当前节点正文。App/CLI字段与默认语义同轮对齐；验收见scripts/test-workflow-editor.mjs。

工作流分支：nodes.type=process/condition，edges.condition为自然语言条件（最多2000字符），默认流程/空条件；App/CLI同协议并冻结。条件节点菱形、经理选择满足条件的一条分支；预览返回保留画布有效尺寸。test-workflow-editor覆盖反复切换、宽窄布局、类型切换与分支保存回读。

工作流编辑呈现由web/workflow-editor.mjs和web/app/catalog.mjs维护：标题输入、全宽总体说明、画布删除、140px节点及稳定中心附近插入；右栏仅标题/提示词。键盘操作直接作用画布元素，原有节点补充资料与关系标识继续保留，HTTP/CLI与执行协议不变；
scripts/test-workflow-editor.mjs同时支持源码与BATON_WORKFLOW_EDITOR_APP指定的包。

工作流名称输入框：web/app/catalog.mjs workflowModal与web/styles/ .workflow-editor-heading保留直接命名，宽度480px封顶，13px/600及32px高，完整2px焦点环；其他创建页面保持原布局。CLI tasks create --workflow
ID_OR_NAME经当前catalog-references解析后调用相同Task/Run接口，冲突在写入前拒绝。

咨询报告保留：`orchestrator.acceptDelivery` 在咨询提前返回前保存独立 summary；问题与报告共用 Trace/startMessageId，App/CLI 读取同一 Message。缺失/空/相同正文不另造报告，路由失败仍事务回滚；见 docs/03、22 与 tests/dispatch-routing。

任务经理选择：store.buildTask/createRun与automations.mjs以managerAgentId从成员中指定并冻结经理，保留Agent.kind但不参与身份判断；orchestrator roster传taskRole，prompts使用本轮身份。App员工多选标签通过marketplace.createEmployeeMultiSelect单选★，团队展开员工；CLI tasks/automations schema同一必填字段。MCP工具发现server/runtime/mcp-tools.mjs复用mcp-launcher，只initialize/tools/list；marketplace封装、HTTP认证入口、CLI mcps tools与详情共用工具发现；详情默认展开上方脱敏连接配置，一次展示全部工具名称和说明，CLI保留既有查询及schema输出。

MCP连接配置在marketplace.mjs以静态section直接展示；任务创建/自动化的成员选择在styles/ #task-members-picker单独启用标签/长姓名换行与自动增高，常规多选不变。验收test-task-creation覆盖大团队、经理键盘切换及移除后保存、宽窄两主题。纯展示变化，无HTTP/CLI输入输出变化。

工作流呈现入口web/workflow-layout.mjs由workflow-editor和manual-graphs复用：ELK排版、优先直线/单直角、必要的正交回路、四边端口、视口5%–300%缩放与平移。Store在workflow新写入/Task冻结时限制process单出口，condition允许分支；CLI端口schema/help同轮对齐。只读格式化不落盘，历史快照不重写。

工作流编辑端口显示仅由web/styles/的悬停、键盘焦点与画布按下状态控制：默认透明，不卸载端口或改变边；scripts/test-workflow-editor.mjs核对两种节点及宽窄主题。属于视觉状态，无App/CLI协议变化。

多 Runtime：client/runtime-providers.mjs 共享九项目录；local-cli.runRuntime 分派 portable-cli 原生流，orchestrator/communication/probe共用。Cursor/Gemini成员私有配置保留认证引用、关闭扩展并显式信任非交互目录，Cursor原生thinking delta进入公开思考内容。Store原生会话确认支持 ses_ 标识；UI/CLI同字段门禁与帮助。契约与验证见 docs/29、tests/portable-runtime.test.mjs、scripts/test-portable-runtimes.mjs。

Runtime 扩展：portable-extensions.mjs 在既有市场完整性校验后物化原生 Skill/独立子代理/MCP 配置，九种 Runtime 共用绑定与历史桥。市场显式兼容性检查只更新 Store 目录缓存，列表不做磁盘全扫描；CLI/App 同步入口与实际验收见 docs/29。pi-agents.mjs 仅由原生 Pi 加载，子进程不拥有领域状态；独立会话/工具/取消夹具在 tests/pi-plugin-agents.test.mjs。

模型与视频：model-catalog 从新六种 Runtime 的原生元数据投影 label/levels；portable-cli/portable-extensions 传递 Cursor 原生变体、Gemini thinkingLevel、Qwen reasoningEffort、Kimi 环境档位、Pi thinking 与 OpenCode #variant。当前文件 video
元数据与描述符由 Run Files 所有，index 认证流式 Range，web/app/files.mjs 原生播放器；无整文件缓冲或转码。

工作目录切换由 server/storage-layout.mjs 写入定位和一次性标记，Store 在开放业务读写前完成清理。App 与 CLI 共用确认、忙碌门禁及重启回执。scripts/test-storage-layout.mjs 核对旧文件和配置保留，详见 docs/30。

配置目录拥有桌面更新缓存；更新器从配置目录打开已验证安装包，见 docs/24-desktop-updates.md。

存储搬运后的冻结 MCP 资源在 history/bridge 的前置检查前即解析，不能仅在 local-cli 执行边界解析；清单与计划校验、保留名称规则不变，整树 SHA256 不再作为加载门禁。

当前存储归属以 [配置目录与工作目录](30-storage-layout.md) 为准：配置、认证、Runtime、插件/MCP 清单及源文件保存在 `~/.baton`；员工、角色、团队、工作流、自动化、任务与沟通及执行内容保存在工作目录，默认 `~/.baton/workspace`。清除所有数据删除整个当前工作目录，保留配置和登录。插件/MCP 列表与 Runtime 设置使用私有 JSON，SQLite 只存业务关联及配置提交 revision。

`server/configuration-store.mjs` 管理私有配置 JSON 的缓存、阶段提交与崩溃恢复；`server/persistence.mjs` 原子提交业务变更和配置 revision，不存扩展清单正文。

共享启动目录：store.buildTask 分配 tasks/TaskID，createRun 分配 RunID；communication-store.prepareCommunicationWorkspace 首次持久分配 communications/会话ID，communication 服务把 cwd 与内部成员/尝试记录分离，prompts 区分共享工作文件和附件资料位置。真实验收见 test-storage-layout，群成员 FIFO/会话隔离与共享文件见 communication tests。

业务记录统一位于 `<工作目录>/records`：数据库、历史索引及 runs/communications 执行正文与校验记录共享此根；沟通 cwd/上传附件在 `<工作目录>/communications/<会话ID>`。不再创建 `.baton/desktop/baton-runs`；配置仍在 Home。路径与目录切换契约见 docs/30。App/CLI storage get/update 使用同一 HTTP 定位，不直接读取数据库。

工作目录定位只持久化 workspaceRoot，records 路径固定由 workspaceRoot/records 推导；storage.json 不接受 businessRoot。App/CLI 返回的 businessRoot 为只读计算结果，开发实例通过独立工作根隔离，见 docs/30。

待实施的共享协作与提示词设计见 `docs/development/prompt-assembly-and-shared-collaboration-design.md`：目标是当前 Run 全员可读公开角色消息，按成员原生会话增量补齐；阅读与业务待办分别确认，不因旁观记录唤醒全员。文件分开列出 Leader/成员、自动化及私聊/群聊的完整拟实施 systemPrompt、每轮 userPrompt 与响应协议；仅动态数据使用 mock，不代表 prompts/store/communication 已切换到新协议。该设计阶段的固定文案导出及安装包源码校验见 `docs/development/current-prompt-wording-export.md`。

提示词增量与资料入口：prompts.mjs 将稳定系统指令与每轮 Trace、职责和未读消息分开，提供员工目录引导。任务与沟通在输入回执保存 instructionsSha，Codex 续接时若已确认摘要缺失或变化，经 app-server 的 `thread/inject_items` 写入完整 developer 消息，进程正常退出后记录 `instructions.synced` 再执行本轮。prompts.mjs 统一长正文资料计划、按实体状态增量和巡检消息去重；communication-store 的原生会话消息回执区分输入已接收与回复成功。run-files 保存内容寻址 input-materials 与稳定 workflow 入口，orchestrator/communication 在调用前写入并传实际目录。契约 docs/22，回归 prompts/communication/run-files-security，App/CLI 公共字段不变。

共享协作输入：store.memberInputMessages 按成员回执补齐当前 Run 全部公开外部消息，prompts 明确本轮处理消息与背景，orchestrator 在附件异步校验前固定水位；回复解析按原顺序保留正文和尾部 JSON 中不同的完整 summary，相同文本只保留一次。Store 合并经理队尾未尝试报告并保留多来源/幂等键，console-projections 同时服务 App/CLI 关联。契约 docs/22、03，覆盖 prompts/task-parallel/smoke。

真实共享协作验收：scripts/test-shared-collaboration-real.mjs；随机标记仅配置给各自员工，通过公开报告传递，再经同伴咨询和原生续接回忆，最后客户端确认。不用Provider夹具代替。

输入框换行：web/communication.js 的 insertComposerLineBreak 由沟通和任务协作共用，保留 Shift + Enter 原生编辑与撤销，其他修饰键显式保持当前光标可见；任务局部/整体刷新保持草稿焦点、选区和视口；不改变消息、投递或 CLI 契约。scripts/test-composer-caret.mjs 覆盖长草稿末尾/中间编辑、软换行、选择替换、输入法守卫、@ 选择和发送，隔离 HOME/数据且不调用模型。

## 按需业务启动

认证/连接就绪与业务初始化分离：`server/index.mjs` → `ensureBusiness`；集合元数据懒加载：`server/persistence.mjs`；纯 JSON 配置读视图：`server/configuration-store.mjs`；页面连接/通知边界：`web/app/page-data.mjs`。架构决策见 docs/02、SQL 行为见 docs/07。
验证包含 tests/auth.test.mjs、tests/state-journal.test.mjs 与 tests/configuration-store.test.mjs。

打包后启动边界验收：`scripts/test-startup-loading.mjs`，以临时 HOME 实际操作设置、插件/MCP市场和任务中心；真实模型协作续接继续使用 scripts/test-task-collaboration-real.mjs。

沟通执行指引：server/prompts.mjs 的共享 chatRules 允许按用户要求直接操作，复杂工作仅建议创建任务。私聊/群聊共用行为指引，输出路由、会话和 Task 协调协议保持；见 docs/17、docs/22，回归覆盖 tests/prompts.test.mjs。

`server/store/tasks.mjs` 的 updateTask 复用 buildTask 校验并保持身份/目录，经 server/index.mjs PUT /api/tasks/:id 暴露。
web/app/task-form.mjs 复用任务表单回填与保存，cli tasks update 同步部分字段、--workflow/--start、schema/help 与启动未确认回执。仅普通 backlog 且无 Run 可编辑；验证见 configuration-catalog/configuration-cli 与
scripts/test-task-drafts.mjs（可选真实模型到人类验收）。

裸 Skill 分发：server/runtime/configuration.mjs 无清单结构识别 → marketplace.mjs 私有插件外壳与原始副本 → 既有 plugin-updates/Store 原子换绑；App/CLI 同一 url/path 导入，测试 marketplace/plugin-updates，实际验收 scripts/test-bare-skills.mjs；契约 docs/15、26。

Skill 可选工具元信息：plugin-compatibility 不以 allowed-tools/allowedTools 拒绝目标，portable-extensions 保留字段；marketplace 的 detail/resolve 当前计算与 App/CLI 显式兼容性摘要刷新共用。tests/portable-extensions 覆盖旧安装刷新及源/投影保留；scripts/test-portable-extensions-real 使用含该字段的原生 Skill 验证会话续接。

桌面通知：`server/store.mjs` 与 `server/communication-store.mjs` 发布提交后的临时元数据，`server/index.mjs` 沿自有 IPC 发给 `apps/electron/notifications.mjs`，main 完成认证/生命周期/原生显示和精确路由；无 renderer 通用桥或历史轮询。`web/toast.mjs` 管理始终在 dialog/Popover 之上的页面反馈。契约 docs/18、06、17；单测 `tests/desktop-notifications.test.mjs`，隔离界面/安装包验收 `scripts/test-desktop-notifications.mjs`。
石墨设计系统：web/tokens.css 是唯一 Token 源（light-dark() 声明 + color-scheme 随 light/dark/system），compact.css 只定义宿主密度，styles/ 只引用 tokens；外观三档默认浅色，宿主经 setAppearance 桥同步原生窗口；侧栏填充选中、30% 圆角方形单字符头像、记录区 fluid 留白与细分隔线。同步 ai/module-registry.json（web.console/apps.electron 的 interface-graphite）、CHANGELOG.md、web/README.md、docs/06-design-system.md；隔离验证 scripts/test-redesign.mjs 与 scripts/test-brand-presentation/test-issue3-ui/test-directory-headers。

任务中心分组行列表：web/app/tasks.mjs 的 taskMatchesChip/renderTasks 复用既有 HTTP 单状态分页，客户端先组合筛选再分页；web/styles/ 使用共享 tokens。验证 tests/smoke.test.mjs、scripts/test-directory-headers.mjs、scripts/test-redesign.mjs；
归档表格与 CLI 契约不变。

待我处理：web/app/inbox.mjs 的 inboxFacts/refreshInbox/renderInbox/renderInboxPreview/sendInboxAnswer 复用分页任务、compact workspace、协作分页与精确消息回复；状态行/预览和最近20条完成回看为客户端呈现，tests/settings.test.mjs
覆盖回复失败/下一项/停留与请求隔离。无 CLI/HTTP/Store 变化。

任务空间协作焦点与浮层抽屉：web/app/workspace-details.mjs workspaceDetailsMarkup 读取现有冻结节点、workflowFocus 与交付 Trace，web/styles/ 管理状态与 8px 浮层/760px 全屏；tests/smoke.test.mjs 覆盖记录事实、失败重试和折叠，无协议或 CLI 变化。

目录对齐（纸张期落地，现按石墨取值）：web/automations.mjs 复用 status 查询与 PUT enabled，web/app/catalog.mjs 角色整行编辑/独立删除菜单，web/marketplace.mjs 在既有分页和 usage 查询上做客户端 chips 与卡片摘要；MCP 配置只读推导类型、显式工具发现后保留本会话计数/错误，Git
更新仍复用全来源更新命令。登录/初始化共用 login.css 无卡片布局；验证 test-automations、test-roles-ui、test-market-catalog、test-directory-headers，协议不变。

设计稿复核（纸张期，现以石墨为准）：侧栏命令/导航分组（web/index.html）、员工卡片（web/app/catalog.mjs）、协作消息与输入卡片（web/app/collaboration.mjs、styles/）、沟通成员（styles/）；仅展示无CLI协议变化。验收 test-redesign、test-collaboration-flow；审查范围见
docs/development/paper-alignment-review.md。

控制台实时阅读由 `web/console-stream.mjs` 统一：任务 SSE/可见控制台5秒补查、沟通2秒轮询持续收新记录；上滚只停止自动滚动。稳定行锚点/ResizeObserver 处理增量、延迟正文与窄屏布局，现有 before 分页补齐断线和突发窗口。首次读取与历史分页按可展示事件计数，后台补查使用原始事件的最新 ID。入口 app.js/communication.js；验收 scripts/test-console-live.mjs，HTTP/CLI/执行状态协议不变。

界面多语言：`client/i18n.mjs` 以简体中文源文本为键（zh-CN 恒等），`client/locales/{en,zh-TW}.json` 提供英文与繁体；renderer 用 `$t`，服务端/系统文字只在展示时经 `$tm` 精确或模板匹配翻译，未知文本（业务内容）原样显示；记录中平台写入的默认工作流与“你”等参与方名称经 `workflowDisplay` / `partyName` 展示翻译，成员与自定义工作流不翻译。Electron 宿主菜单、托盘、对话框、通知与 CLI 安装确认同步翻译；业务数据、提示词、冻结工作流说明、CLI 输出与存储历史不翻译。语言默认跟随 macOS，设置 → 常规可切换并重新加载。宿主经 preload 同步交付 `batonDesktop.locale`（语言与目录），翻译模块不含顶层 await，Node 仍可 require 包含它的 ESM 图。完整性、同步加载与模式校验见 `tests/i18n.test.mjs`，隔离实机验收见 `scripts/test-i18n.mjs`；打包验收 `scripts/test-packaged-electron.mjs` 核对宿主桥接口清单含只读 `locale` 数据与 `setLanguage`。

CLI 根帮助：`cli/output.mjs` 的有序 `catalog` 生成命令目录，须覆盖 `cli/commands.mjs` 注册的全部命令组与 `auth`，`tests/configuration-cli.test.mjs` 校验遗漏；任务与沟通的操作说明来自 `groupOperations`，沟通列表与桌面一样不提供搜索。仅帮助文字，命令、参数、输出与 HTTP 不变。

列表分页与顺序：CLI 所有 list 与记录读取默认每页 20、最新在前（规则见 docs/21）。`server/persistence.mjs` 的 queryEntities 让员工/角色/团队/工作流按写入位置倒序（最新创建在前，App 目录页同序），任务与沟通会话按最近活动；`cli/workspace.mjs` 的 communications get 沿 before 游标每页 20 条、最新在前，拒绝已移除的 `--before`；`cli/main.mjs` 的 tasks questions 按 createdAt 倒序。验收见 tests/state-journal、tests/cli-workspace 与 scripts/test-app-cli-parity.mjs；Runtime 与 MCP 工具无时间字段，保持固定顺序。

应用更新渠道：`apps/electron/updates.mjs` 的 `selectRelease`/`pickRelease` 按渠道选版本——稳定版（默认）只看 GitHub latest 正式版，Beta 版读取最近 Release 列表并另接受 prerelease 的 `vX.Y.Z-beta.N`，取 SemVer 最高、禁止降级；`setChannel` 先经 `preferences.mjs` 保存 `updateChannel` 再重新检查。宿主 `desktop:updates:channel` 仅限设置 → 更新页，preload 暴露 `setAppUpdateChannel`，`web/settings.mjs` 渲染渠道下拉。规则见 docs/24，验收 tests/application-updates、tests/electron 与 scripts/test-application-updates.mjs；CLI 不涉及应用更新。

Pi 控制台降噪：`client/console-projections.mjs` 的已知类型/精确摘要规则补齐 message_start/update/end、turn_start/end、agent_start/end/settled、tool_execution_update 与 portable 会话/完成占位；已保存页与实时追加共用过滤，正文/工具/异常/未知记录保留。仅客户端呈现，CLI/API 和 Runtime 无变化；验证 `tests/client-projections.test.mjs`、`BATON_CONSOLE_NOISE_ONLY=1 node scripts/test-console-live.mjs`（任务/沟通、宽窄布局、实时与重新读取；可用 BATON_CONSOLE_LIVE_APP 验证独立包）。

工作空间账号、任务负责人、远程授权与手机入口见[工作空间服务](31-workspace-service.md)。

手机客户端 `apps/mobile` 是 iOS 与 Android 共用的 React Native 代码：平台分支集中在 `src/ui`（header 栏按钮、menu 操作列表、form 重命名对话框、image-viewer 缩放、composer 键盘收起）；原生传输 `modules/baton-transport` 的 `ios/`（Swift）与 `android/`（Kotlin/OkHttp）实现同一 `index.ts` 契约，`android/src/test` 为 JVM 单测；`tests/e2e/run.mjs` 以 `android[:serial]` 走 adb 驱动 `tests/e2e/android.mjs`，`tests/e2e/workspace.mjs` 提供离线隔离验收工作空间。

常驻服务：`apps/electron/daemon.mjs` 由 launchd 用户代理（`apps/electron/daemon-service.mjs` 生成与管理）以应用可执行文件的 Node 模式运行，像宿主一样拥有 `server/index.mjs` 子进程并沿用同一 IPC 协议，经配置根私有 `daemon.sock` 向 main 提供状态、通知订阅与空闲预约；Mac 主进程在两种退出策略下都连接同一服务，设置 → 工作空间 → 本机服务切换（宿主 `getServiceStatus`/`setResidentService` 仅限设置页）。手机网关 `server/workspace-http.mjs` 按设备范围（mobile 只读配置 / desktop）放行、按客户端地址限制认证失败、对远程请求隐藏内部错误；`server/workspace-identity.mjs` 记录设备最近访问并在闲置 30 天后失效。决策与安全模型 docs/32；测试 tests/daemon、tests/workspace-service、tests/electron。

登录地址在桌面偏好或 iOS 钥匙串内增删，连通圆点由健康检查驱动。工作空间的内网 HTTP 和代理公网 HTTPS 共用同一服务，入口配置见 docs/31。单工作空间登录入口为 web/workspace-choice.js、server/workspace-http.mjs 和 iOS SessionProvider。实时通知从 Store journal 送到两端。详见 docs/31-workspace-service.md。

手机 Relay 服务、出站连接器、Mac 接入证书和旧版指纹迁移见 [部署与协议](../relay/README.md)。配对回归入口为 `tests/relay.test.mjs`，覆盖 Mac 证书兼容性、撤销后的 401 移除提示和同一 Mac 重连接管路由。完整手机 App 的模拟器操作及验证边界见 [交互报告](../relay/INTERACTION-REPORT.md)。

Server（9582）和 Relay（9583）的容器入口为 `server/Dockerfile`、`relay/Dockerfile`。构建上下文、初始账号和无界面 Relay 管理见[工作空间部署](31-workspace-service.md#docker-部署独立-server)。

调用用量协议见 docs/03 与 docs/29。server/runtime/usage.mjs 依据当前成员会话的 usageBaseline 计算单次差值，任务与沟通 Store 同步提交调用与基线，server/usage.mjs 与 persistence.usageCalls 生成任务、沟通和自动化读模型。
client/usage.mjs 和 web/usage.mjs 呈现本地化摘要与明细。tests/usage.test.mjs、tests/native-skills.test.mjs 覆盖离线协议和查询链路。

关注事项类型与标题位于 client/attention.mjs，Store 在提交后交出元数据。server/attention.mjs 管理投递状态，server/push.mjs 处理签名与发送，web/notification-settings.mjs 和手机 settings/notifications.tsx 提供设置入口。协议见[通知与手机推送](34-push-notifications.md)。

## Renderer 模块导航

从 `web/app.js` 查看桌面与远程工作空间共用的启动顺序和页面回调。页面实现和共享状态位于 `web/app/`，各文件职责见 [web 模块索引](../web/README.md#页面模块)。
源码断言使用 `tests/helpers/renderer-source.mjs`。入口链接及首页成功、登录失效夹具见 `tests/renderer-startup.test.mjs`。

共享组件与页面布局见 [web/styles/](../web/styles/)，加载顺序见 `web/index.html`。本地与网关样式响应回归见 `tests/renderer-startup.test.mjs`。

样式引用检查入口是 `scripts/check-style-usage.mjs`，动态类、选择器列表与嵌套规则的夹具见 `tests/style-usage.test.mjs`。

HTML 模板、URL 校验和 DOM 写入入口见 `web/html.mjs`，页面控制器、泳道、沟通、目录、工作流与设置都通过该入口组合可复用片段。桌面、登录和远程工作空间入口共享零例外的源码检查，扫描与转义夹具见 `tests/render-safety.test.mjs`。
