# Electron 客户端

Electron 使用本仓库 renderer 界面，宿主代码位于 `apps/electron/`。

## 运行与数据

主进程启动自己的 loopback 子服务，随机端口与实例 ID 经 IPC 回传并匹配。子服务要求 IPC 父进程和 bootstrap 信息，父进程断开即退出，没有独立 Web 启动或部署配置。

开发可显式设置 `BATON_DESKTOP_DATA_ROOT` 隔离启动资料，并用当前协议 locator 选择专用业务根；测试绝不改写真实安装。旧目录有实例而新目录空时拒绝静默新建，不自动执行旧数据转换或重置。

标准安装、开发实例与用户工作目录的归属见[存储布局](30-storage-layout.md)。

## 宿主边界

窗口开启隔离与 sandbox，禁用 renderer Node。导航限定当前实例 origin；外链通过宿主处理。preload 只提供关闭偏好、CLI 安装、受限复制和打开当前 Run 工作目录等封闭能力，没有通用文件/进程接口。

主进程拥有确认窗口、菜单栏、关闭/退出和自有子进程。设置可选择关闭窗口退出或保留菜单栏，Cmd+Q 退出。退出会停止自有后台；常驻模式下服务由 launchd 托管的监督进程拥有，退出应用不停止服务（见「常驻服务」）。

启动后台前一次捕获登录 shell 环境，限时、可取消，内部启动字段受保护；日志不记录完整环境。

登录选择器从受限的桌面宿主接口获取系统机器名。本机项使用该名称，外部工作空间保留连接地址。

图标资源约定：web/icons/application.png 保留用户原始字节；build-app-icon.cjs 用 macOS Swift/CoreGraphics 与 sips/iconutil 生成干净的 application-ui.png、带 100/1024 透明边距的 application-dock.png 及同尺度 ICNS。菜单栏单独使用无底板的 trayTemplate.png/@2x 单色 A 模板，由 macOS 适配明暗和选中状态，不强制白色、不将整张彩色图变成模板。无浏览器、网络、新包依赖或宿主桥；生成是开发工具，发布读取已生成资源。

当前文件支持下载完整字节：共享界面通过认证 HTTP 取得文件后交由浏览器下载；桌面工具栏保持下载/刷新靠右，不新增通用宿主文件桥或放宽权限。安装包测试监听 Electron 原生 DownloadItem 完成事件，并只把保存位置重定向到隔离测试目录核对文件。

工作目录的「打开」调用零参数 `openWorkspaceDirectory`。宿主仅接受本窗口主 frame 的当前 `/runs/:id` 页面，通过同一登录 Session 的认证 workspace summary 读取该 Run 的绝对目录，核对 Run ID、页面未切换和真实目录后调用 shell.openPath；不接受 renderer 提供的路径。未登录、目录不可用或系统打开失败明确报错。此能力不扩展 CLI/HTTP 协议。

## 外观与语言

界面语言：默认跟随 macOS 首选语言（繁体地区与 zh-Hant 解析为繁體中文，其他中文为简体，其余为英文），设置 → 常规 → 语言可显式选择并保存到 `desktop-preferences.json` 的 `language` 键（与其他偏好序列化合并写入）。宿主用 `client/i18n.mjs` 与 `client/locales/` 翻译菜单、托盘、原生对话框、系统通知和 CLI 安装确认；renderer 仅新增两条关闭式通道：preload 同步读取一次的只读 `batonDesktop.locale`（`desktop:locale:get`，仅主窗口控制台页面，返回语言、已解析 locale 与目录，其他框架为 null）与 `setLanguage`（仅常规设置可写），没有通用文件或进程能力。同步交付使翻译模块无需顶层 await，Node 仍可 require 包含它的 ESM。`BATON_LOCALE` 只覆盖“跟随系统”时的系统语言，供隔离验收确定结果。业务数据、提示词、CLI 输出与存储历史不翻译；记录中由平台写入的默认工作流（默认协作 / 完成任务）与操作者“你”等非成员参与方名称以源文字存储，仅在界面展示时翻译。

桌面 renderer 与远程界面共享[设计系统](06-design-system.md)。原生宿主只接收明确的外观、语言和窗口命令。

## 命令行与安装包

`npm run package:mac` 输出 Apple Silicon DMG/ZIP。当前要求 macOS 13+，采用 ad-hoc 签名，未经过 Developer ID 签名或 Apple 公证；发布上传 SHA-256 清单。构建和验证不得包含操作者的账户、凭据或业务数据。

Mac 安装版从持久位置启动时默认执行用户级 CLI 安装，复用现有受管安装器：`~/.local/bin/baton` 与 zsh/bash 的 PATH 标记块。不使用 sudo，不覆盖其他命令、链接或并发修改；不支持的 Shell/位置及安装失败保留设置页的状态与重试。源码模式及临时卷不自动安装。默认安装无需额外确认弹窗；用户在设置中仍可修复安装。

CLI 使用[父会话委托](14-console-authentication.md#客户端授权供-cli-使用)。候选来源、下载校验、签名与重启锁见[应用更新](24-desktop-updates.md)。

## 分阶段启动

子服务在认证就绪后报告 ready，业务库打开与恢复不再位于三十秒握手门禁内；超时阈值不变。子进程 cwd 使用配置目录；保留宿主对已保存数据盘的存在性检查。业务故障通过接口 503 与 `business.start_failed` 阶段日志报告，不能把未知执行状态当空闲；更新安装的 IPC 空闲预约必须等待业务初始化成功后判断。

## 系统通知与页面反馈

`apps/electron/notifications.mjs` 只接收自有子服务通过 IPC 发出的 `baton-notification` 元数据。Store 在提交后发布提问（run.awaiting_human）、待验收（run.awaiting_acceptance）、失败（run.failed）、人类确认完成（run.completed）和员工新消息（communication.message）。服务按类型和渠道过滤；历史读取、回滚和重启恢复不重放。独立调度器每五分钟检查真正需要人类处理的等待，到期产生 attention.reminder。Mac 设置 → 通知可分别控制两种渠道和推送名称，间隔可关闭或选 4、12、24 小时，默认 24 小时，同一次等待最多三次。详见[关注事项与手机推送](34-push-notifications.md)。

宿主逐项验证通知类型与业务 ID，在当前 Session 经同源 `/api/auth/session` 认证后才调用 Electron Notification；不增加 renderer 发送通知的方法，不开放浏览器 Notification 权限。IPC 仅携带事件/消息 ID、任务/Run 或会话 ID、任务/会话名称及发送员工姓名；系统通知不含消息正文、附件、提示词、Trace 或路径，文本经过凭据形态脱敏、控制字符清理和长度限制。每个存活宿主内按事件/消息 ID 去重，缓存有上限，退出登录、后台更换和退出时清理原通知。通知失败只记录诊断，不影响业务提交，也不自动重试。

任务通知点击打开 `/runs/<RunID>`，消息通知点击打开 `/communication/<会话ID>` 并显示窗口；点击时重新认证并核对原子服务身份。目标页面已经打开时只唤回窗口、不重新加载；其他页面存在未关闭的编辑表单时先询问是否前往，取消保留编辑。前台和后台均可通知，实际横幅、通知中心及声音由操作系统的 Baton 通知授权和专注模式决定，应用不绕过系统偏好。签名安装包验证真实通知显示事件；源码夹具只验证 IPC、元数据和路由，不冒充系统显示或真实模型。

## 常驻服务

宿主提供两条关闭式通道，仅限设置页：`getServiceStatus`（`desktop:service:status`）与 `setResidentService`（`desktop:service:resident`，仅 macOS；开关改变退出策略并保持同一服务和连接）。偏好保存在 `desktop-preferences.json` 的 `residentService`；非标准配置根、开发与测试默认关闭，`BATON_DESKTOP_RESIDENT=0/1` 可显式指定。应用更新不重启常驻服务；应用连接时比较构建标识（版本号 + 可执行文件修改时间，同版本号的本机重装也能识别），服务仍运行旧构建就在空闲时重启它，忙碌时 15 分钟后重试。本机安装应使用稳定签名身份（`npm run package:mac:local`），否则每次重装 macOS 都会收回外接卷等文件授权，服务打开数据时会停在等待授权。决策与公网安全模型见 [docs/32](32-resident-service.md)。

工作空间登录位于登录页及首次设置页。本机项显示当前桌面服务 URL 与「(本机)」，移除外部地址只更新登录偏好。外部地址打开单一沙箱窗口；本机设置 /settings/workspaces 管理目录、设备与后台运行。
