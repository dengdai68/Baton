# BatonTransport

Android 的 RequestReplay.kt 仅允许 GET、HEAD 在连接失败时由 OkHttp 自动重试。每次调用的请求体只允许发送一次，阻止带 Retry-After: 0 的 503 自动重放。直连和 Relay 共用此规则。明确的 401 续期与手动重试由上层重新创建请求。运行 `./gradlew :baton-transport:testDebugUnitTest` 验证复用连接丢失回执和 503 场景。

Android 的 `setCrashPage` 仅传固定页面和操作代号。未捕获异常时，原生模块在现有 `reason` 字段内记录原因和有限栈帧。仅在主线程尝试读取 Fabric 插入失败涉及的视图类型。视图已移除时保留数字标识，省略类型。编译时引用宿主已提供的 React Native 视图类，避免混淆后丢失类型名称。

文件 GET 经直连或 Relay 流式写入应用缓存。可选 `downloadId` 关联 `onFileProgress` 的累计字节数；`client.file()` 返回完整本地 URI，供前台播放器和分享使用。

`index.ts` 定义给 TypeScript 调用的接口，`expo-module.config.json` 登记两端模块。`ios/` 保存 Swift 源码和 podspec，`android/` 保存 Kotlin 源码、模块 Gradle 配置、清单及 JVM 测试。模块负责证书探测与校验、HTTP 请求、SSE、附件传输以及本机局域网 IP 读取（`localAddress`，供配对与请求头向 Mac 上报设备地址）。修改原生实现后按 [手机端构建说明](../../README.md) 重新构建目标平台。

Swift、Kotlin、清单、podspec 和 Gradle 配置都属于应纳入 Git 的源码。模块的 `android/build/`、`android/.cxx/` 和 `android/.gradle/` 由本机工具生成。

BatonMentionLayer 作为编辑框下方的原生视图，根据 UTF-16 起止位置对绘制圆角底色。Android 按 Layout 每行的文字起止位置绘制，软换行处以当前行文字边界为准，iOS 使用 UITextView 的选择矩形。视图不修改文字、选择区或输入法状态。
