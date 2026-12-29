# 关注事项与手机推送

## 决策

Mac 服务持有设备授权、通知偏好和工作空间身份，直接向 Apple APNs 或 Google FCM HTTP v1 投递。直连和 Relay 只负责手机连接工作空间，推送无需手机保持这条连接。服务账号、签名私钥及原生 token 留在 Mac。手机使用 Expo 的原生设备 token API。

macOS 拒绝或不支持系统通知时，已登录的桌面窗口显示可点击的应用内提醒。窗口在后台时，Dock 提示有新事项，返回窗口后可查看。

Mac 退出界面后，启用的常驻服务可继续发送。Mac 睡眠、服务停止或离线时无法投递。系统授权、专注模式和平台投递策略会影响展示。发送成功表示平台已接受请求。

## 事件、偏好与隐私

| 类型 | 标题所表达的事项 | 导航目标 |
| --- | --- | --- |
| run.awaiting_human | 员工向人类提出待答问题 | 任务 |
| run.awaiting_acceptance | 经理请求验收 | 任务 |
| run.failed | 执行失败，需人工处理，包括自动重试用尽 | 任务 |
| run.completed | 人类已确认完成 | 任务 |
| communication.failed | 沟通回复失败，等待手动重试 | 会话 |
| communication.message | 员工发来新消息 | 会话 |
| attention.reminder | 等待的整小时数 | 任务 |

业务提交成功后，服务按通知 ID 去重，并按类型分别检查 desktop、push 两个开关。macOS、Android 和 iOS 的通知标题说明发生的事件，正文用一句话说明可查看的内容或下一步，并在允许显示名称时带上任务或会话名。任务、会话和发送人名称仅检查前 160 个字符，清理控制字符并排除路径，匹配 Bearer、令牌前缀、私钥标记或凭据赋值时以 Baton 代替整个名称，正文中的名称最多显示 48 个字符。推送使用 Mac 语言偏好，手机应用内横幅使用手机语言。关闭 showNames 时仍显示通用说明。额外数据只包含用于去重和导航的 noticeId、installationId、type 及相应的 runId、taskId 或 conversationId。业务正文、提示词、Trace、附件和文件位置留在已授权界面。

GET /api/settings/notifications 返回 events、reminderHours 和 showNames。PUT 同一路径提交部分字段，嵌套到每一类的渠道，响应为完整偏好。默认两个渠道及推送显示名称全部开启，间隔为 24 小时。手机可以读取共享偏好；修改在 Mac 登录会话及本机 CLI 中进行，沿用远程设备的只读配置边界。

## 提醒与存储

控制根的 notifications.sqlite 文件权限为 0600，独立保存偏好、设备注册、最近发送结果和等待计数。业务库与冻结快照不保存投递状态。启动及之后每五分钟检查未归档的当前等待。等待人类答复须有待答人类问题，待验收须需要人为处理，失败 Run 对应的阻塞任务也符合条件。暂停期间不提醒。启用计划且下一次触发可自动确认的自动化跳过待验收提醒，停用后或失败需处理时按相应等待计算。

关闭间隔用 0 表示，其余取 4、12、24 小时。每次等待最多提醒三次，重新进入等待另行计时。服务持久记录发送次数和上次提醒时间，离线错过多个间隔时补一次，从本次发送继续计时。先登记提醒再投递，以避免重启重复发送；操作系统终止发送过程可能丢失该次横幅。

## 配置、注册与退出

Mac、Android 和 iOS 的通知页各提供一个「允许通知」开关。Mac 批量保存该机各事件的 desktop 开关。手机将选择保存在本机安全存储，关闭时停止前台横幅并注销该手机的后台推送。开启后可请求系统权限，系统已经拒绝再次询问时可直接进入系统设置。各端复用其他设置页的开关和分组行。

部署者在 Mac 配置根的 `credentials/push/` 中放置可选的 UTF-8 JSON 文件。请将目录权限设为 0700、文件权限设为 0600。服务发送时直接读取并验证当前文件，轮换密钥后使用新密钥签发令牌。

| 文件 | JSON 字段 |
| --- | --- |
| `apns.json` | `keyId`、`teamId`、`bundleId`（默认 `com.dengdai68.baton.mobile`）和 `private_key`（.p8 文件的 PEM 文本，P-256 EC） |
| `fcm.json` | 同一 Firebase 项目的服务账号 JSON，使用 `project_id`、`client_email` 和 RSA `private_key` |

手机在系统授权后以 PUT /api/devices/current/push 提交 platform 和原生 token，DELETE 注销。设备身份由已认证的直连或 Relay 会话确定。服务在退出、撤销和到期时清理注册，投递结果仅供内部诊断。配置文件及设备 token 保留在 Mac。管理 CLI 的偏好字段见[通知设置](21-configuration-cli.md#通知设置)。

## 构建期可选

手机在前台通过已认证的工作空间 SSE 接收 `attention` 事件。应用按手机语言显示可点击的通知，遵循对应事件的 push 开关和 showNames。直连和 Relay 共用现有连接。重新连接只接收后续事件，待处理事项仍可从任务和沟通页面查看。手机无须平台账号、通知权限或设备 token 即可使用前台提醒。

后台系统推送可单独部署。生成原生工程和打包时都设置 `BATON_MOBILE_PUSH=1`。唯一的 Expo 配置 `apps/mobile/app.config.js` 在 iOS 启用 APNs entitlement，在 Android 有匹配的 google-services.json 时启用 Firebase。默认构建可用普通签名；切换构建选项后重新生成对应平台的原生工程。

## 平台投递

Expo 在 iOS 上从 APNs 自定义 `body` 字典读取点击数据，在 Android 上读取 FCM 的 `message.data`。两处都只传同一组标识和通知类型，展示文字分别放在 `aps.alert` 和 `message.notification`。

- APNs 通过 HTTP/2 发送 alert，优先级 10，保留期限 24 小时。有默认声音，按任务或会话分组，合并标识取分组与类型的摘要。ES256 JWT 包含 kid、iss 和 iat，同一签名身份缓存约 50 分钟。未知环境先发 production，遇到 BadDeviceToken 再试 sandbox。成功后记住环境。410 Unregistered 或两个环境均返回 BadDeviceToken 时移除注册。
- FCM 用 RS256 服务账号断言和 firebase.messaging scope 换取 OAuth access token，到期前五分钟刷新。v1 messages:send 发送高优先级消息，使用 attention 渠道。UNREGISTERED 或明确指向 registration token 的 INVALID_ARGUMENT 清除注册，其余参数错误保留注册。
- 网络异常、429 和 5xx 各次投递最多再试两次，间隔 30 秒、120 秒。每台设备独立异步投递，业务请求不等待平台响应。传输测试向构造函数注入 HTTP/2、OAuth 和 FCM 的回环地址。
- 冷启动或运行中点击时，手机通过认证连接核对 installationId，再打开对应任务或会话。其他工作空间的通知只显示提示。同一事件同时通过实时连接和系统推送抵达前台时，按工作空间和通知 ID 去重。

群聊的咨询与答复作为真实员工消息通知。任务状态卡片为读取结果，不产生额外消息通知。通知夹具遵循包含 action 的群聊协议。

普通任务的人类澄清仍产生一条等待人类处理通知；整批共用一条协作消息，不为每位成员另行唤醒或重复推送。

协调工具的 registered 回执不触发通知。任务与群聊只在正文和投递提交后沿用原通知规则，ask_user 登记成功后仍即时提示澄清。
