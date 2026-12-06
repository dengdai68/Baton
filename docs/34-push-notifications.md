# 关注事项与手机推送

## 决策

Mac 服务持有设备授权、通知偏好和工作空间身份，直接向 Apple APNs 或 Google FCM HTTP v1 投递。直连和 Relay 只负责手机连接工作空间，推送无需手机保持这条连接。服务账号、签名私钥及原生 token 留在 Mac。手机使用 Expo 的原生设备 token API。

Mac 退出界面后，启用的常驻服务可继续发送。Mac 睡眠、服务停止或离线时无法投递。系统授权、专注模式和平台投递策略会影响展示。发送成功表示平台已接受请求。

## 事件、偏好与隐私

| 类型 | 标题所表达的事项 | 导航目标 |
| --- | --- | --- |
| run.awaiting_human | 员工向人类提出待答问题 | 任务 |
| run.awaiting_acceptance | 经理请求验收 | 任务 |
| run.failed | 执行失败，需人工处理，包括自动重试用尽 | 任务 |
| run.completed | 人类已确认完成 | 任务 |
| communication.message | 员工发来新消息 | 会话 |
| attention.reminder | 等待的整小时数 | 任务 |

业务提交成功后，服务按通知 ID 去重，并按类型分别检查 desktop、push 两个开关。任务或会话名称、发送员工名称经凭据形态脱敏、控制字符清理及 160 字符截断。发送推送时读取 Mac 语言偏好并使用共享翻译目录。手机关闭 showNames 时仅显示事项标题。额外数据仅有 installationId、type 及相应的 runId、taskId 或 conversationId。业务正文、提示词、Trace、附件和文件位置不进入通知。

GET /api/settings/notifications 返回 events、reminderHours 和 showNames。PUT 同一路径提交部分字段，嵌套到每一类的渠道，响应为完整偏好。默认两个渠道及推送显示名称全部开启，间隔为 24 小时。手机可以读取共享偏好；修改在 Mac 登录会话及本机 CLI 中进行，沿用远程设备的只读配置边界。

## 提醒与存储

控制根的 notifications.sqlite 文件权限为 0600，独立保存偏好、设备注册、最近发送结果和等待计数。业务库与冻结快照不保存投递状态。启动及之后每五分钟检查未归档的当前等待。等待人类答复须有待答人类问题，待验收须需要人为处理，失败 Run 对应的阻塞任务也符合条件。暂停期间不提醒。启用计划且下一次触发可自动确认的自动化跳过待验收提醒，停用后或失败需处理时按相应等待计算。

关闭间隔用 0 表示，其余取 4、12、24 小时。每次等待最多提醒三次，重新进入等待另行计时。服务持久记录发送次数和上次提醒时间，离线错过多个间隔时补一次，从本次发送继续计时。先登记提醒再投递，以避免重启重复发送；操作系统终止发送过程可能丢失该次横幅。

## 配置、注册与退出

通知操作使用[共享 HTTP 字段校验](02-system-architecture.md#api-契约adr)。测试通知可指定设备 ID，管理 CLI 的输入见[通知设置](21-configuration-cli.md#通知设置)。

Mac 设置 → 通知中选择 APNs 的 .p8 私钥、Key ID、Team ID 和 Bundle ID，或 Firebase 服务账号 JSON。Mac 使用浏览器文件输入读取，向 /api/settings/notifications/credentials/apns 或 /fcm 提交。GET、PUT、DELETE 只对本机开放。APNs 密钥必须为 P-256 EC，FCM 需要 project_id、client_email 和 RSA private_key。凭据按服务原子替换于 credentialsRoot/push，目录 0700、文件 0600。响应仅含配置状态、公开标识、SHA-256 公钥指纹的前 12 个十六进制字符和更新时间。

手机在系统授权后以 PUT /api/devices/current/push 提交 platform 和原生 token，DELETE 注销。直连设备 ID 或 Relay 通道 ID 取自认证上下文。桌面会话不能注册。退出、撤销后清除注册；定时检查与每次发送均复核设备所属账号、会话及到期时间。平台确认 token 无效后清除 token，设备仍登录时保留最近结果供设置页查看。诊断只保留设备 ID、token 指纹与结果。

POST /api/settings/notifications/test 接受空对象，也可用 deviceId 指定一台设备。响应 queued 是已排队的注册设备数。人工测试可独立验证设备通道。设置页的刷新按钮显示最近一次结果和时间。

## 构建期可选

手机推送按构建开关：`apps/mobile/app.config.ts` 读取 `BATON_MOBILE_PUSH`，未设置为 1 时把 expo-notifications 的 `enableRemoteNotifications` 与 `extra.androidPush` 都置为 false。此时 iOS 原生工程不含 `aps-environment`（个人 Apple 团队无法签名 Push Notifications 能力），Android 不启用推送，两端 `pushAvailable` 为 false：手机端不调用 `getDevicePushTokenAsync`、设置 → 通知显示「此安装包未配置推送」，注册接口不被调用。服务端投递逻辑不变，只是没有注册设备时 `test` 的 queued 为 0。

## 平台投递

Expo 在 iOS 上从 APNs 自定义 `body` 字典读取点击数据，在 Android 上读取 FCM 的 `message.data`。两处都只传同一组标识和通知类型，展示文字分别放在 `aps.alert` 和 `message.notification`。

- APNs 通过 HTTP/2 发送 alert，优先级 10，保留期限 24 小时。有默认声音，按任务或会话分组，合并标识取分组与类型的摘要。ES256 JWT 包含 kid、iss 和 iat，同一签名身份缓存约 50 分钟。未知环境先发 production，遇到 BadDeviceToken 再试 sandbox。成功后记住环境。410 Unregistered 或两个环境均返回 BadDeviceToken 时移除注册。
- FCM 用 RS256 服务账号断言和 firebase.messaging scope 换取 OAuth access token，到期前五分钟刷新。v1 messages:send 发送高优先级消息，使用 attention 渠道。UNREGISTERED 或明确指向 registration token 的 INVALID_ARGUMENT 清除注册，其余参数错误保留注册。
- 网络异常、429 和 5xx 各次投递最多再试两次，间隔 30 秒、120 秒。每台设备独立异步投递，业务请求不等待平台响应。传输测试向构造函数注入 HTTP/2、OAuth 和 FCM 的回环地址。
- 冷启动或运行中点击时，手机通过认证连接核对 installationId，再打开对应任务或会话。其他工作空间的通知只显示提示。前台横幅由手机原生通知处理器呈现。

桌面通知设置通过共享 HTML 模板显示设备名称及公开凭据元数据。
