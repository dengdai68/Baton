# Electron

关闭窗口时优先执行已保存的退出或保留菜单栏设置。工作空间服务已配置且未选择关闭行为时，默认隐藏到菜单栏。退出桌面应用不关闭独立常驻服务。

重启更新及常驻服务换版不查询任务运行状态。保存、沟通、插件更新等其他操作仍受重启预约保护。

更新控制器只对下载并校验完成且未忽略的版本开启 showReminder。检查、下载进度与错误在设置页展示。

宿主的浏览器资料、日志、崩溃转储、更新缓存和开发实例目录名取自 `server/storage-layout.mjs`。存储面板分别显示浏览器用量及桌面日志与崩溃转储的合计用量。

`main.mjs` 装配桌面窗口、菜单和 IPC，`preload.cjs` 提供受限的宿主接口。后台服务管理见 `daemon.mjs`、`daemon-service.mjs`，启动路径和进程环境见 `runtime-paths.mjs`。应用窗口加载 [web/](../../web/README.md)，服务端业务由 [server/](../../server/README.md) 实现。

安装版配置直接放在 `~/.baton`，开发实例仍隔离在 `desktop-dev`。`configuration-root-migration.mjs` 在打开认证库与持久浏览器前，将已授权的旧 `desktop` 配置逐项 rename 到父目录；私有意图记录支持中断恢复，冲突/旧实例活动明确拒绝，错误提示使用共享内存 partition，不启动空实例。Runtime 旧根仅追加到 locator 的读取映射；工作目录和业务记录原位保留。

纸张设计继续落地：待我处理、下一步/更多菜单、命令面板、列表/看板、详情抽屉、精确回复上下文、即时保存与一体化标题栏。共享 tokens 位于 web/tokens.css，组件位于 web/styles.css，compact.css 只保留密度。员工和扩展使用同一目录语言，窄沟通窗口保留首屏发送。扩展新增 usage=all|unused 筛选，App/CLI/HTTP/Store 同步，当前未删除员工或角色引用均算使用；搜索筛选先于分页，不改导入、编辑、执行或冻结协议。

仓库更名为 `dengdai68/Baton`：应用更新 API、严格附件来源、设置 GitHub 链接与打包发布配置使用新地址；应用身份、数据目录和 CLI 业务协议保持不变。README 仅介绍能力，安装/开发入口见 CONTRIBUTING。

工作目录页签行移除下分隔线，当前文件/CHANGE 共用右侧无边框刷新图标；CHANGE 移除更改计数工具栏，对比布局/范围移入文件预览标题右侧，与当前文件保持同一标题结构。刷新忙碌/失败恢复及原文件选择语义不变。共享弹窗改用原生 dialog 维护键盘模态与焦点返回，表单仍仅显式关闭；统一 Runtime 同行字段、设置选中态、主题预览和语义焦点 tokens，移除弹窗硬编码阴影并支持减少动画。桌面维持紧凑尺寸，粗指针操作使用 44px 点击区。仅界面/交互变化，无 App/CLI/HTTP/Store 契约变化。

发布网络回退：现有 ad-hoc 构建工作流的 `draft_assets_only` 可在 CI 按冻结标签完成验收并上传完整六个附件，仅接受现有草稿，不自动公开；正式签名工作流和证书门禁不变。操作与授权见 CONTRIBUTING。

沟通会话头像在 compact.css 保持 38px、两字与员工身份颜色；共享 renderer 的 floating-list.mjs 使用原生 Popover 顶层候选，按窗口空间定位，不受桌面弹框正文滚动裁剪。含表单的创建/编辑弹框仅显式退出，textarea 拖动时顶部锚定；宿主只复用这些 DOM 规则，不增加 IPC 或系统权限。

客户端是唯一产品入口。子服务要求父进程 IPC、bootstrap 信息和随机 loopback 端口；父进程断开即退出，页面始终使用客户端样式。常驻模式下父进程是 launchd 运行的 `daemon.mjs`，应用经私有 socket 连接它（见下表与 docs/32）。

任务与目录共用紧凑顶栏，团队/工作流搜索和任务归档/新建均在搜索行；目录操作区上移。用户提供的蓝紫 A PNG 为唯一图标源，保留原始字节并生成 macOS ICNS；侧栏使用干净圆角图，Dock/安装包共用带透明留白的彩色图；菜单栏使用独立单色模板，不新增宿主桥。控制台显示完整脱敏提示词、原生会话 ID、正文/思考/工具与异常，不显示工具审计详情。人类协作元信息在气泡外右对齐，正文内边距独立，已知 @成员以黑色粗体展示。

团队/工作流使用共享目录工具栏，不再在创建操作区下添加列表顶边框；保留条目间分隔，不修改域命令或宿主接口。

角色入口沿用 compact.css 的 SVG 蒙版图标机制，人物名牌轮廓通过 currentColor 着色，避免缺少 --desktop-nav-icon 时背景成为实心方块。侧栏隐藏/恢复仍由共享 preferences.mjs 管理；宽窄窗口和浅色/深色主题在隔离角色 UI 验收中覆盖，不新增宿主接口。

沟通附件、未读与右侧半屏控制台复用认证 HTTP 和共享 renderer，compact.css 仅调整紧凑间距；不新增通用宿主桥。测试使用隔离 HOME、实例与下载目录；真实模型专项只在源码隔离客户端调用已授权 Claude Code，安装包使用受控 CLI。

runtime-paths.mjs 与 server/data-home.mjs 共用存储布局，默认根 ~/.baton/workspace；当前 locator 指定业务根，认证实例保持独立。已有任务路径不搬动。测试使用显式 fixture locator。CLI 源码/安装版统一只发现客户端，无 Web 目标；CLI 安装入口仅宿主界面显示。

员工、插件/MCP 目录共享同行搜索/操作与卡片；compact.css 只调整桌面密度。市场详情删除使用共享应用确认框与认证 HTTP，失败就地提示，不新增原生弹框或宿主接口。

| 文件 | 职责 |
| --- | --- |
| `main.mjs` | 窗口、菜单栏、自有子服务或连接常驻服务、启动与退出 |
| `daemon.mjs` | 常驻服务监督进程：拥有业务服务子进程（同一 IPC 协议），经配置根 0600 `daemon.sock` 提供状态、通知订阅、空闲预约与工作目录切换重启 |
| `daemon-service.mjs` | launchd 用户代理 `com.baton.daemon` 的定义、安装、重启与移除，以及 `daemon.sock` 客户端 |
| `policy.mjs`、`preload.cjs` | 精确来源校验与封闭宿主方法 |
| `runtime-paths.mjs` | 独立实例路径和后台环境 |
| `login-shell-env.mjs` | 一次性登录 shell 环境捕获 |
| `preferences.mjs` | 关闭行为、外观、语言、更新渠道与常驻服务偏好 |
| `app-dialog.*`、`cli-confirmation.*` | 宿主确认窗口；共用 `showSizedToContent` 按内容定高后显示，文件白名单都含 `web/tokens.css` |
| `cli-installation.mjs` | 用户级命令安装 |
| `compact.css` | 纸张设计 Token 与桌面组件层（服务端注入每个 HTML；唯一颜色来源） |

外观：设置 → 外观 选择浅色/深色/跟随系统（默认浅色），偏好经 `setAppearance` 宿主桥同步：`nativeTheme.themeSource` 切换原生窗口背景并写入 `desktop-preferences.json`；原生确认窗（app-dialog / cli-confirmation）加载 `compact.css` 独自跟随同一外观。旧 warm/minimal 取值被拒绝并回落浅色。

运行与边界见 [Electron 文档](../../docs/18-electron-client.md)。共享业务 UI 在 `web/`，此目录不拥有 Store 或 Provider 状态。

`runtime-paths.mjs` 同时定义 Chromium userData/sessionData、日志和崩溃目录，作为认证 profile/日志默认位于 ~/.baton 的实例目录；main 在 ready 前设置。执行资料与任务文件使用工作目录。业务 SQLite、设置、认证、Runtime、扩展与启动定位使用配置目录。

员工和插件/MCP 市场使用响应式紧凑卡片，保留既有命令与信息；创建员工也可停用，插件与 MCP 搜索器分行。插件详情用概要和组件标签页，不扩展宿主接口。

任务空间沿用共享的当前文件/CHANGE 文件树和返回列表入口；已移除交付版本页面，仅清理对应桌面样式，不改变历史文件或后台接口。

当前文件下载复用认证 HTTP 和浏览器下载，不新增宿主文件/进程桥；工具栏为下载/刷新保留右对齐紧凑组合，覆盖窄窗口。

提示词随普通时间线分页；运行中成员、协作类型和沟通发送者复用共享语义色，桌面保留紧凑中性正文。打包 E2E 检查活动/终态颜色、超过 50 条的分页及沟通颜色。

品牌样式使用 docs/06 的蓝/青/紫共享 tokens；员工可用不显示徽章，Runtime 支持标签使用品牌蓝，全部目录空态明确共用背景、虚线边框、圆角与间距。侧栏、Dock/ICNS 使用用户原图派生的干净彩色资源，菜单栏使用独立无底板单色模板，随系统明暗变色。仅视觉变化，无 HTTP/CLI 或任务状态变更。

持久 Mac 安装版启动默认调用用户级 CLI 安装器，保留非受管命令/链接冲突；手动修复仍沿现有确认窗口。宿主用 Electron Cookie API 的当前会话经正式认证接口换取独立 CLI 委托，序列化发布私有实例凭证，退出登录后失效；不向 renderer 暴露凭证，详见 docs/14、18。

设置页复用 renderer 的默认折叠 Runtime 编辑，宿主样式统一 h3=15px、h4=13px；设置布局不改变配置协议。实际六行模型下拉与鼠标跨边界由 test-runtime-settings 的安装包模式验证。

设置中的 Runtime 使用紧凑二级分组与分隔行；主/子标题保持递减。任务中心和归档列表显示一个下一步，编辑/归档/删除放入更多菜单；保留原确认、禁用条件及 HTTP/CLI 协议。桌面密度只由 compact.css 覆盖。

新建任务为内容优先的 task-create-modal：正文随窗口在六至十二行之间调整，最高十二行，超出文字在输入框内滚动；团队/流程底部同排，目录仅小字。不再展示执行说明或经理/节点详情；底部操作固定、短窗口正文滚动，现有创建/启动与 CLI 字段不变。

工作目录打开由零参数 IPC 承担：主 frame 按当前页面经同 Session 认证 HTTP 解析目录，任务页使用该 Run 的工作目录，工作空间设置使用已保存的业务资料目录。核对页面后调用 shell.openPath，不暴露通用路径参数。tests/electron 覆盖边界拒绝，test-runtime-settings 在隔离安装包实际打开一个夹具目录。

任务中心搜索区与任务列表左右外缘对齐，搜索区到列表保留8px间距，当前任务/空搜索/归档列表一致；桌面compact.css去除full-panel的重复内边距。仅展示调整，无HTTP/CLI协议变化；test-runtime-settings覆盖两主题宽窄窗口。

目录空态统一由 `web/styles.css` 的 `.directory-empty` 维护，跨满列表/卡片行并对齐左右边缘，内边距14px 16px；沟通选择器跟随其列表宽度。实时同步移至登录信息旁，窄侧栏保留可访问的状态圆点，顶栏不重复。仅呈现变化，无 CLI/API 协议影响。

应用图标保留用户原始 PNG；侧栏使用清理边缘的彩色圆角图，Dock/安装包使用相同的 824/1024 图形比例及透明留白，避免图标过大或白色底板。顶部菜单栏使用独立的 18pt/2x 单色 A 模板，随 macOS 明暗背景和选中状态变色。详见 web/icons/README.md；无 CLI/API 或任务协议变化。

应用更新由 updates.mjs 管理：默认稳定版渠道只检查公开仓库 latest 正式 Release；Beta 渠道读取最近 Release 列表，另接受标记为 prerelease 的 `vX.Y.Z-beta.N`，按 SemVer 取最高、禁止降级；draft 与其他标签始终排除。启动20秒及每6小时检查，默认自动下载，关闭「自动更新」后手动下载。渠道由 preferences.mjs 保存为 `desktop-preferences.json` 的 `updateChannel`（与其他偏好合并写入），控制器 `setChannel` 先保存再重新检查，下载/安装中拒绝。主进程限定 settings/updates 的检查/下载/安装/渠道/自动更新 IPC，状态订阅只发主窗口。Developer ID 安装版使用 electron-updater/Squirrel.Mac，临时签名版流式下载并校验 DMG 后手动安装。原生重启需自有服务的原子空闲锁，繁忙/未知拒绝，失败或30秒超时释放；普通退出不自动安装。详见 docs/24-desktop-updates.md。

安装版始终自动检查更新。设置页管理渠道和手动操作。主窗口的侧栏提醒只允许对已下载的当前版本执行忽略或重启安装。忽略的版本由宿主保存。

任务问题与处理反馈统一阅读协作消息；宿主紧凑样式移除独立问题清单/风险面板覆盖，客户端不再提供该面板或问题计数。

紧凑协作行仅通过 padding-block 设置 12px 垂直间距，保留共享样式对待答复澄清卡片的 12px 水平内边距，避免时间、正文和操作紧贴状态色条。

员工卡片顶部采用头像、姓名、类型/状态三列，compact.css 的桌面网格与共享样式保持顶部对齐，不将状态挤入下一行。

自动化导航在共享 preferences 注册，并提供宿主时钟蒙版；业务由认证子服务调度，没有新增宿主接口。离线错过不补跑。

群聊行内重命名由 compact.css 保持单细强调色边框作为焦点指示，不叠加宿主默认外框；隔离两主题宽窄验收见 scripts/test-issue3-ui.mjs。

员工角色筛选与自动化搜索/状态在 compact.css 中统一为任务列表的32px控件高度；自动化工具栏到表格间距8px，详情页头收紧。查询仍经同一 HTTP，宿主生命周期与安装行为不变。

各 Tab 主目录的搜索框和下拉筛选共用任务中心的32px高度、内边距与圆角；角色页共用数字员工的44px工具栏及顶部/卡片间距。规则限定主目录，不改变弹框和任务工作区控件。纯视觉调整，HTTP/CLI 的搜索、筛选和分页语义不变。

自动化触发记录增加任务标题列后，桌面表格保留1100px最小宽度，防止通用820px密度覆盖挤压状态列；窄窗口在表格内横向滚动。

沟通媒体复用认证 HTTP 与 renderer 原生 dialog：图片覆盖应用窗口，文件走原生下载，不新增宿主 IPC。自动化触发表 compact 最小宽度与共享 CSS 同为 820px，足够宽时无横向滚动。隔离 `test-communication-media.mjs` 使用 Electron will-download 将验证文件保存到测试目录。


工作流极简编辑器沿用共享X6，compact.css仅约束模态宽度、工具栏密度及窄屏，不拥有领域状态或图形数据；底部保存保持可见，Graph/观察器由web/workflow-editor.mjs在关闭时释放。

统一存储由 runtime-paths + server/storage-layout 解析当前 locator；storage-relocation 在独占空闲锁之后只整理白名单资料，服务健康后清理原位置。宿主不读取 Store/SQLite。认证 profile/端点不随数据根移动；数据盘断开拒绝新建空实例。设置与 CLI 同一 HTTP 触发，未新增 renderer 通用宿主方法。目录及显式现有实例整理入口见 docs/30。

更新缓存属于配置目录，不随工作目录更换搬运；宿主仍保护正在下载的文件。

当前存储归属以 [配置目录与工作目录](../../docs/30-storage-layout.md) 为准：配置、认证、Runtime 与扩展保存在 `~/.baton`。业务数据库与历史索引位于 `~/.baton/sqlite/`，执行文件位于工作目录。清除所有数据会清除当前工作目录和业务 SQLite，保留配置和登录。插件/MCP 列表与 Runtime 设置使用私有 JSON，SQLite 只存业务关联及配置提交 revision。

执行正文与校验记录位于 `<工作目录>/records`，业务数据库与历史索引位于配置根的 `sqlite/`；沟通 cwd/上传附件在 `<工作目录>/communications/<会话ID>`。不再创建 `.baton/desktop/baton-runs`；配置仍在 Home。路径与目录切换契约见 docs/30。App/CLI storage get/update 使用同一 HTTP 定位，不直接读取数据库。

工作目录定位只持久化 workspaceRoot，records 路径固定由 workspaceRoot/records 推导；storage.json 不接受 businessRoot。App/CLI 返回的 businessRoot 为只读计算结果，开发实例通过独立工作根隔离，见 docs/30。

## 认证优先启动

登录与初始设置使用同一个工作空间选择器。本机显示系统机器名和「(本机)」，展开列表后可添加外部工作空间。

宿主保留数据盘定位检查，子服务 cwd 使用配置目录。服务 ready 只代表认证与 HTTP 已建立，业务库由首次业务请求或后台恢复打开；安装空闲预约等待真实业务状态，未知/失败不得视为空闲。任务和沟通的员工 cwd 规则保持不变。

系统通知由 `notifications.mjs` 校验、去重和管理，main 只接收自有已登录子服务提交的任务待验收/完成与员工沟通新消息元数据，点击打开对应任务/会话；原生失败不影响业务，不增加 renderer 发送桥。未关闭编辑表单先确认跳转。退出登录/后台替换清理通知，系统授权和专注模式决定真实显示。页面 toast 通过共享手动 Popover 跨过模态遮罩，详见 docs/18、06。

## 界面语言

宿主偏好 `desktop-preferences.json` 新增 `language`（`system` / `zh-CN` / `zh-TW` / `en`，与 closeMode、appearance 合并写入）。启动时按偏好或 macOS 首选语言（`BATON_LOCALE` 可覆盖系统语言，供隔离验收）解析语言，读取 `client/locales/<locale>.json` 后构建应用菜单、托盘、原生对话框、系统通知与 CLI 安装确认窗。renderer 只有两条新增受限通道：preload 在页面脚本运行前以 `ipcRenderer.sendSync("desktop:locale:get")` 读取一次只读数据 `batonDesktop.locale`（语言、已解析 locale 与目录；仅主窗口控制台页面，其他框架得到 null），以及 `setLanguage`（`desktop:language:set`，仅设置 → 常规可写）；同步读取让翻译模块无需顶层 await。切换后立即重建菜单与托盘。配置迁移与更新状态文字保持源语言，在显示时翻译。

手机连接在「设置 → 工作空间」页面内管理：「远程访问」区块配置 Relay、生成一次性配对二维码并移除已配对的手机，「局域网与 SSH 转发」启用本机工作空间服务的直连地址。本地直连在当前实例默认启动单独的 HTTP 监听，关闭窗口后仍在菜单栏运行。连接其他工作空间时，外部窗口使用沙箱及独立会话，导航限制在所选 HTTPS origin。参见 [工作空间服务](../../docs/31-workspace-service.md)。

## 常驻服务

标准安装（`~/.baton`）默认由 launchd 用户代理运行本机服务，退出 Baton 后手机仍可连接；设置 → 工作空间 → 本机服务可即时切换退出策略，服务进程与端口保持不变。代理以应用可执行文件的 Node 模式运行 `daemon.mjs`，保持 Baton 的代码身份与文件访问授权；本机安装使用 `npm run package:mac:local` 的稳定签名，避免每次重装都要重新授权。宿主只新增设置页可用的 `getServiceStatus` / `setResidentService`。应用更新后服务在空闲时重启到新代码。开发与测试默认不常驻（`BATON_DESKTOP_RESIDENT=1` 显式开启，非标准配置根使用带哈希后缀的独立标签）。单测 `tests/daemon.test.mjs` 使用替身服务与假 launchctl。决策见 [docs/32](../../docs/32-resident-service.md)。

本机服务模式入口位于设置 → 工作空间。工作空间设置单独校验 IPC 发送页。

Mac 登录页保存可选地址并检测连通状态。移除已选的外部地址后，选择器回到当前本机服务地址。常驻开关即时改变退出策略，运行中的服务保持原连接。

「关于 Baton」显示应用图标、版本，以及独立排列的 Electron、Chromium 和 Node 版本；其受限弹窗加载共享排版 tokens。

宿主对关注事项再次验证 ID。通知名称仅使用共享 noticeLabel 的有界规则，不扫描任务正文。系统通知和应用内回退都显示事件标题、任务或会话名及一句说明，点击前复核会话并打开对应 Run 或沟通。 [关注事项协议](../../docs/34-push-notifications.md)

系统拒绝原生通知时，桌面窗口通过同一登录会话展示应用内提醒。点击「查看」复用原生通知的目标核验和编辑保护。

通知设置的宿主操作固定打开 macOS 的 Baton 通知面板。

沟通与任务协作正文中显式的 HTTP(S) 链接，包括同源链接，经外链确认后由系统浏览器打开。工作目录文件引用使用应用内预览。

Mac 前台任务与会话搜索默认使用 ⌘P 和 ⌘K，通用命令面板使用 ⌘⇧K。常规设置可改键或恢复默认；选择另一项使用的组合会交换两项。宿主保存选择，重新启动后继续生效。

任务成员、协作记录、泳道与沟通入口均打开控制台弹窗。任务内按 3 也可打开，Esc 或右上角关闭后回到原视图。执行段和协作正文完整显示，提示词和工具详情仍按需展开。数字员工与扩展中心第二行左侧放页签，右侧放筛选和搜索。项目颜色在创建时随机分配，桌面设置移除仓库访问入口。

安装包通过 client/desktop-edition.mjs 选择身份。Baton(Bate) 单独持有浏览器配置、单实例锁和后台服务，首次启动不导入正式版数据。
