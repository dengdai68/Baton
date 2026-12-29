# 认证与登录态

## 实例

客户端首次启动在应用内设置管理员，没有默认密码或公开注册。服务要求客户端 IPC 与一次性 bootstrap 信息；不提供终端管理员初始化。

HTTP 页面、API、静态脚本、SSE 与文件预览经过统一认证。公开入口限登录资源、健康检查、品牌图标与 vendor 静态资源（/icons/*、/vendor/*，供登录页等未认证页面渲染）、界面翻译模块 `/client/i18n.mjs`（无凭据的静态脚本；译文目录由桌面 preload 交付，不经 HTTP 公开）和受限的首次设置状态。

## 持久会话

密码使用 scrypt 加盐摘要。Server 持久化访问与刷新凭据的摘要。本机浏览器使用 HttpOnly、SameSite=Strict 的 `baton_session` 与 `baton_refresh` Cookie，每三天在下次请求时换发访问凭据。API 返回绝对期限 `expiresAt`，首次登录起最多 90 天。退出与重置账号撤销两项凭据。

CLI 默认使用客户端宿主发布的正式委托授权；客户端未登录时可保存独立私有会话，不读取浏览器存储或 SQLite，不保存密码。共享授权随客户端退出而撤销，具体机制见下文。

## HTTP 边界

写请求要求精确同源 Origin 与 JSON。服务只监听 127.0.0.1 随机端口，仅接受实际绑定的 origin；不读取公开域名、HOST 或 PORT 部署配置。登录限流持久化，不信任代理转发的客户端 IP。

SSE 在事件和心跳时检查会话。退出登录不等于终止任务。

认证的任务与沟通上传分别使用 `POST /api/runs/:runId/attachments`、`POST /api/communications/:id/attachments`。仅这两类写入接受原始二进制，仍校验 Host、同源 Origin、有效会话及 20 MiB 上限。预览和下载先验归属、再验文件完整性，禁止内联执行 HTML/SVG。

登录与退出的无效字段返回 400 和 `{error, field}`。合法形状的错误凭据返回 401。退出输入有误时原会话仍有效。

## 首次设置与重置

首次设置管理员没有填写时限。Electron 使用私有 bootstrap token 打开设置页，服务将授权保存在内存中，客户端只保存会话 Cookie。创建管理员后授权立即作废。重新打开首次设置入口会替换之前的授权，本机服务重启也会使旧授权失效。token 不写入 URL、页面、日志或 Provider 环境。

重置须提供当前密码和准确确认文字，保留账号与登录状态。[清理范围](30-storage-layout.md#清除所有数据)

主要接口：`GET /api/auth/session`、`POST /api/auth/login`、`POST /api/auth/logout`。配置路径见 [Electron](18-electron-client.md) 和 [CLI](21-configuration-cli.md)。

## 客户端授权供 CLI 使用

客户端宿主经 Electron 正式 Cookie API 获取自身登录会话，向认证的 `POST /api/auth/cli-session` 申请独立、关联父会话的委托 token；不把浏览器 Cookie 直接交给 CLI。服务仅在父会话仍有效时接受委托 token，父会话退出、账户重置或服务重启即失效。宿主在当前实例目录发布 0600 的 `desktop-cli-session.json`（目录0700），绑定 origin 与 instanceId；不进入 renderer、日志或 Provider。续存同一父会话复用委托，避免刷新使正在使用的 CLI 失效。

CLI 先验证私有 endpoint 和实例身份，再读取同目录的专用共享凭证；有有效客户端授权时优先使用，没有时使用自己的私有登录会话。显式 `--session-file` 隔离使用独立 CLI 会话。CLI 不读取 Chromium 存储或 SQLite。CLI logout 只撤销自己的独立会话，不能注销共享客户端会话；客户端授权由客户端退出登录管理。此能力不扩大权限，仍为本机同用户、单管理员。

工作空间账号、任务负责人、远程授权与 iOS 入口见[工作空间服务](31-workspace-service.md)。

普通任务创建前的 `POST /api/tasks/attachments` 与 Run 附件采用相同的二进制上传例外，只接受 `application/octet-stream`。保留同源检查，手机经已认证设备通道转发，创建和更新任务仍接收 JSON。
