# Baton for iPhone 与 Android

任务成员编辑页从点击保存到退出保持候选行和锁定状态不变。成功后任务详情刷新成员，失败可继续编辑。

聊天和协作记录保留以 `[主机:端口]:` 开头的日志。输入框图片预览和附件使用细边框。

任务协作记录在正文展示点名，标题隐藏接收方和普通协作标签。

群聊消息保留动作和关联任务，不显示接力次数提示。

任务协作和群聊的输入框将从候选列表选中的员工保存为带 ID 和文本范围的标签。输入框和消息正文中的 @姓名 统一使用强调色、中等字重和浅色圆角底纹。输入框圆角为 4，正文圆角为 3，左右各留 3 个逻辑像素。Android 逐行绘制折行标签，整段退格后光标留在删除处。仅标签参与定向投递，手输或粘贴的普通 @ 文本不校验姓名。发送时将选中范围编码为 `<mention:员工ID/>`。协作记录只解析原文中的标签，不补写、不按姓名推断。

会话列表与群聊详情共用 ChatGroupAvatar，按成员顺序展示最多四个首字。团队和任务选择继续使用 GroupAvatar。

单聊、群聊和任务协作按姓名、#序号、时间展示消息头。序号取自当前消息，分页沿用原号，未落库时留空。保留时间和已有控制台入口。

会话序号用于历史查询，分页不重新编号。

iOS 设备打包脚本在 Xcode 编译前执行 `pod install`，把当前 JavaScript 依赖使用的原生模块链接到安装包。

## 请求类型维护

修改 `client/contracts/` 中的操作后，在仓库根目录运行 `npm run generate:contracts`，将 `apps/mobile/src/api/contracts.generated.ts` 随契约提交。
发送 JSON 请求时从 `@/api/contracts.generated` 导入操作对应的 `Input` 类型，构造查询时可使用 `Query` 类型。表单校验复用 `@shared/contracts/validate.mjs`。
根目录的 `npm run check:contracts` 和 `npm test` 都会检查生成文件。手机端在 `apps/mobile/` 下运行 `npm run typecheck` 和 `npm test`。

`AgentListQuery` 随共享契约包含可选 `team?: string`，团队 ID 与 `none` 的语义同桌面/CLI。此次仅同步生成类型，未改变手机目录的控件或读写权限。

## 工作空间通信

手机通过直连网关获得与桌面相同的公开字段错误。Git 差异预览传递工作区相对路径，嵌套仓库由服务端按路径识别。

协作消息按实际选择提交 `recipientAgentId` 或 `replyToMessageId`。两项省略时由当前 Run 的经理接收。

工作目录支持音视频预览。直连与 Relay 都通过 BatonTransport 显示下载进度，写入缓存后由 `expo-video` 或 `expo-audio` 播放本地 URI。视频支持全屏，音频支持播放、定位和时长。超过 500 MiB 可手动分享。离开页面会释放播放器；插件只用于前台播放，无需麦克风权限。

手机任务列表、任务头部及任务和沟通控制台使用与 Mac 相同的本地重试时间，跨天附日期。任务详情的成员显示「等待自动重试 n/3」，耗尽后显示失败。

待验收详情显示本次经理报告正文；文件页按需读取可用快照。

任务及沟通控制台的红色终止按钮与控制台标题共用安全区内的一行，并沿水平中线对齐。沟通与任务输入框同步更新当前工作空间的草稿。二级页面的返回箭头以内容区左边线对齐，点击区域为 44 × 44 个布局单位。自动化启用开关的轨道高度为 24 点。Android Relay 配对使用 Android Keystore 中的 EC 设备密钥，允许 TLS 对握手摘要签名。

手机通过 HTTP/1.1 Upgrade（baton-tunnel）在反向代理后建立 Relay 通道，内层 TLS 校验设备身份和 Server 指纹。

Android 的沟通和协作记录根据系统键盘实际遮挡范围调整输入区，键盘打开时仍可点击发送。两页在点击发送后立即清空草稿并显示待发消息，提交确认后后台刷新记录。发送未确认的消息可恢复草稿或重试。iPhone 与 Android 的任务列表支持搜索、快捷分组和状态筛选。

| 目录或入口 | 用途 |
| --- | --- |
| [src/](src/README.md) | 路由、界面、接口调用和工作空间会话 |
| [modules/baton-transport/](modules/baton-transport/README.md) | Swift 和 Kotlin 原生网络实现 |
| [assets/](assets/README.md) | 应用图标与启动图 |
| [scripts/](scripts/README.md) | 生成共享界面 token |
| [tests/](tests/README.md) | 单元测试和真机验收入口 |
| `app.json`、`package.json`、`package-lock.json` | Expo 配置、命令和依赖版本 |
| `ios/`、`android/`、`build/` | 本机生成的原生工程和安装包 |

详情首次加载时，指示器居中显示在导航栏下方的内容区域。列表分页在列表内提示。沟通和协作记录仅在相邻消息之间绘制分隔线。

React Native + Expo（SDK 58）重写的手机客户端：iOS 与 Android 共用同一套代码和全部功能，连接同一个 Mac 工作空间。底部四个标签：任务、沟通、自动化、更多；每个标签页顶部显示对应标题。

- **任务**：搜索与新建在一行，下面并排显示项目与状态筛选。状态下拉保留已置顶、待我处理、进行中和已完成等快捷选择，可单选「草稿」，末项为已归档。新建普通任务可选「保存草稿」或「创建并开始」，在全部、搜索或草稿筛选中点按草稿直接进入编辑页，长按仍进入多选。任务表单使用 ComposerLayout，让按钮栏和滚动区共同避开软键盘。窄屏下操作按钮按需分行，首次提交后校验提示随输入和成员选择更新。置顶任务排在最前并带图钉标记，与 Mac 任务中心同一顺序。每个任务两行：标题；时间 · 状态 · 当前可做的操作图标。
- **任务空间**：协作记录即页面；顶部图标进入「文件」（工作目录与 Git 变更均按目录树展示，逐层等距缩进，仅列表区域可横向滚动，目录默认折叠，点击逐层展开，刷新时保留展开状态）、「任务详情」（概要、工作流进度（与 Mac 共用负责人更新的五种状态）、成员及其控制台、描述、工作目录）。详情使用与自动化配置一致的滑杆图标。暂停、继续、归档、恢复、删除按原条件显示在详情底部，终止执行排在最后，需二次确认。确认完成、继续或重试固定在输入框上方的暖黄色卡片中，复用答题卡的浅色与深色配色。确认按钮左侧显示「任务已完成，请确认完成。」。失败原因及重试错误在卡片内滚动，按钮保持可见。每次重试失败后错误区回到顶部，即使提示文字相同也能直接看到。无操作也无错误时收起。任务标题靠近返回箭头，短标题也从左侧开始。任务标题旁的状态标签最小高度为 20 点。任务详情的成员可像群聊一样增删：有执行中或待交接投递的员工与当前项目经理锁定并注明原因。
- **控制台**：与 Mac 共用 `client/console-projections.mjs` 投影——调用卡片（Runtime、模型、时间）、提示词快照、连续 Read 合并、Edit 差异、Shell 终端块、思考内容与失败标红一致。控制台正文按纯文本展示，保留换行和 Markdown 标记。
- **沟通**：私聊与群聊，@ 提及（任务和群聊仅在新输入 @ 或点击 @ 按钮时弹出非空列表，继续输入即关闭）、附件与图片（与 Mac 相同的图片判定、内嵌预览、全屏查看与分享），失败回复可图标重试或打开控制台；「会话信息」管理成员、重命名与删除群聊。

协作记录、控制台和沟通消息向上滚动到顶会自动加载更早的历史（`onStartReached`），顶部只显示加载状态，不需要点击按钮；当前阅读位置保留，不跳到底部。
- **自动化**：搜索下方可切换全部、启用中、已停用。列表分两行（标题；Cron · 状态），启用的在前；详情页与任务详情同一布局：导航标题即自动化名称，状态行（状态 · 下次执行 · 启用开关）、执行规则（可读描述与 Cron）、最近触发与内容描述；顶部图标立即执行、查看触发记录和直接编辑配置。
- **更多**（只读）：顶部左侧显示当前工作空间，右侧显示以「数字员工」「团队」标题字形为参照的无边框设置齿轮，随系统字号缩放，点击区域为 44 × 44；底部四个标签的外观不变。「组织」下设数字员工、工作流、扩展中心。数字员工内按员工、角色、团队排列，扩展中心内切换插件和 MCP。三个入口始终使用单列等宽等高卡片，图标在左，标题和说明在中间，箭头在右。数字员工、团队、工作流、角色、插件、MCP 仍进入原有可搜索目录和详情。新建与修改在 Mac 上进行；手机登录会话在网关层就禁止修改这些配置。
- **设置**：「这台手机」分组是常规、外观、通知，「工作空间配置」分组是只读运行时、CLI 和运行日志，标注「在 Mac 管理」。手动选择的界面语言在切回前台和重新打开应用后继续生效。移动端翻译读取当前语言，因此保留普通 React 渲染，避免自动缓存跨语言复用旧文案。通知摘要只反映手机偏好和可用时的系统权限，不代表推送已注册。退出登录独立显示并保留确认。

登录时输入账号密码，在登录按钮下方选择或添加工作空间。展开选择器后显示添加入口。地址省略协议时优先使用 HTTPS；输入局域网 IP 或 .local 名称时可探测到 Mac 的 HTTP 9582 服务，确认提示中的明文地址即可添加，明确填写 http:// 时使用明文连接。局域网自签名证书需核对指纹，设备令牌保存在钥匙串（Android 为 Keystore 加密存储）。

界面约定：能用图标的操作都用图标（`src/ui/icon-button.tsx`、原生菜单 `src/ui/menu.tsx`），详情与设置页用分组卡片（`src/ui/grouped.tsx`），颜色全部来自 Graphite tokens，浅色与深色同时验收。

### Android 与 iOS 的对应

功能一致，交互按平台使用系统控件；平台分支集中在 `src/ui`，页面只调用共用接口：

| 能力 | iOS | Android |
| --- | --- | --- |
| 导航栏按钮 | iOS 26 栏按钮（`unstable_header*Items`） | 工具栏视图（`headerLeft/Right`），由 `src/ui/header.tsx` 的 `headerRightOptions` / `headerLeftOptions` 统一生成 |
| 筛选与更多菜单 | SwiftUI Menu（SF Symbol 图标） | Material 3 下拉菜单（只显示文字、勾选与红色危险项） |
| 归档任务的操作 | 底部操作表 | 系统对话框（`showActions`，点外部或返回键取消） |
| 群聊重命名 | `Alert.prompt` | 同样的单输入框对话框（`PromptDialog`） |
| 图片全屏查看 | 可缩放 ScrollView | 双指 1–4 倍缩放、放大后拖动、单击关闭（gesture-handler + Reanimated） |
| 返回 | 导航栏返回 | 导航栏返回箭头与系统返回键 |
| 等宽字体 | Menlo | monospace |
| 明文 http:// 地址 | NSAllowsArbitraryLoads | 传输模块清单开启 `usesCleartextTraffic` |

Android 只申请相机与网络权限（`app.json` 屏蔽模板带入的悬浮窗与旧存储权限）；相册和文件使用系统选择器。

## 应用图标

图标源稿是 `assets/icon.png`（1024×1024，白底蓝色 B 字形加播放三角）。`assets/` 下由它派生平台图标，构建时按平台与系统外观自动选择：

- **Android 自适应图标**（`android.adaptiveIcon`）：`android-icon-foreground.png` 把 B 字形收进安全区。Android 预构建时对普通和圆形图标的彩色、单色前景统一在四边各内收 2%，B 的宽高为原来的 96%，背景不变，配 `backgroundColor #FCFDFE`；Android 16/17 及以上启动器据此裁成圆形、圆角或异形，不再拉伸或留白。`android-icon-monochrome.png` 是单层剪影，供 Android 13+ 主题图标（Material You）按壁纸取色。
- **iOS 图标**（`ios.icon` 三态）：浅色和深色外观都用 `icon.png` 原稿——显式提供深色项是为了阻止 iOS 18 自动压暗图标产生黑边；`ios-icon-tinted.png` 是 iOS 18 着色外观的剪影，系统按用户选择的着色取色。
- **启动页**：浅色、深色共用 `splash-icon.png`（仅 B 字形、透明底），白底或深色底上都不会出现卡片边框或色块痕迹。

派生图由 `icon.png` 生成：按已知白底反解半透明边缘的真实颜色，B 字形在任何底色上都没有白边或黑边。换源稿后需重新导出。

## 运行（开发）

```bash
npm ci
npx expo prebuild --platform ios --clean   # 生成 ios/（CNG，勿手改）
npm start                                   # Metro；手机/模拟器装 dev build 后连接
npm run ios                                 # 或直接构建到模拟器
```

Android 需要 JDK 17 与 Android SDK（platform 37、build-tools 37.0.0、NDK 27.1.12297006、CMake 3.22.1，版本以 `node_modules/react-native/gradle/libs.versions.toml` 为准）。示例安装：`brew install openjdk@17`，从 developer.android.com 下载 command-line tools 到 `~/Library/Android/sdk/cmdline-tools/latest` 后用 `sdkmanager` 安装上述包。手机打开「开发者选项 → USB 调试」并在首次连接时允许这台 Mac。

```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=$HOME/Library/Android/sdk
npm run prebuild:android                    # 生成 android/（CNG，勿手改，已被 .gitignore 忽略）
npm run android                             # 构建 debug 版并装到 adb 连接的设备（需 Metro）
```

native 模块在 `modules/baton-transport`：`ios/`（URLSession，Swift）与 `android/`（OkHttp，Kotlin）实现 `index.ts` 的同一契约——证书指纹固定的 HTTPS、证书探测、SSE、上传/下载与不可变缓存、`CODE: detail` 错误。改 Swift 后需重新 `xcodebuild` / `expo run:ios`；改 Kotlin 后重新 Gradle 构建。

## 测试

```bash
npm test            # 单元测试（登录地址解析、目录树、Android 驱动的界面树解析）
npm run typecheck   # tsc
node tests/e2e/run.mjs <steps.json> <out-dir>                    # iOS 模拟器/设备上已装 App 的 UI 驱动
node tests/e2e/run.mjs <steps.json> <out-dir> android[:serial]   # Android 设备/模拟器（adb + uiautomator）
node --test ../../tests/i18n.test.mjs           # 仓库根：手机文案必须有 en / zh-TW 条目
(cd android && ./gradlew :baton-transport:testDebugUnitTest)     # Kotlin 传输规则单测（SSE 分帧、指纹、文件名）
```

隔离验收工作空间（仓库根执行）：`node apps/mobile/tests/e2e/workspace.mjs [--port 9543] [--http]`。脚本在新建的临时目录里创建本机工作空间、管理员账号和示例数据（暂停中带图片附件的任务、待验收任务、已归档任务、带图片的私聊、群聊、自动化），打印地址、账号和密码；Ctrl-C 停止服务并删除整个目录。默认创建自签名 HTTPS 工作空间（首次连接需核对证书指纹）；本机按约定只暴露 HTTP 时加 `--http`。示例员工使用 Codex Runtime，而隔离 HOME 中没有它的 CLI 与凭据，发送消息会很快失败并进入重试界面，不会调用任何模型。Android 设备经 `adb reverse tcp:9543 tcp:9543` 访问 Mac 回环地址，登录地址填 `http://127.0.0.1:9543`。

E2E 驱动通过 bundle id / 包名驱动已安装的 App；步骤 JSON 支持 launch/activate/tab/tap/tapPoint/type/set/back/swipe/alert/shot/dump 等（`^` 前缀匹配、`~` 包含匹配）。示例：

```json
[{"action":"tab","value":"更多"},{"action":"tap","value":"^数字员工"},{"action":"shot","value":"agents"}]
```

预期：`<out-dir>/agents.png` 为数字员工列表；任一步找不到元素时退出码非 0，并保存 `failure-*.png` 与界面树（iOS `failure-tree.txt`，Android `failure-tree.xml`）。Android 按 content-desc（accessibilityLabel）、文本或 resource-id 匹配，`back` 发送系统返回键，`type`/`set` 逐词经 `adb shell input text` 输入（只支持 ASCII；中文输入法合成状态会吞掉注入文本，驱动会在运行期临时切换拉丁输入法并在退出时恢复），输入后校验文本确实进入输入框。仅 Android 的 `hideKeyboard` 在键盘弹出时收起键盘（未弹出时不动作，避免根页面返回键退出应用）。真机运行时驱动会自动唤醒屏幕、滑动解锁并临时保持唤醒。真机或模拟器验收：起隔离工作空间、生成配对链接、打开 App 走完整流程，浅色与深色各看一遍。

## 打包真机

GitHub 测试包使用 `BATON_MOBILE_DISTRIBUTION=github`。Android 发布构建读取 `BATON_ANDROID_KEYSTORE` 与 `BATON_ANDROID_KEYSTORE_PASSWORD`，使用别名 `baton-release`；升级使用同一发布签名。macOS 默认从 `~/.config/baton-signing/android-release.p12` 和钥匙串条目 `com.baton.android.release` 取值。iOS 公共 IPA 供使用者用自己的 Apple 身份重新签名安装。

```bash
./package-device.sh build/BatonMobile.ipa   # iPhone
./package-device.sh build/BatonMobile.apk   # Android：release APK（默认只含 arm64-v8a，ANDROID_ARCHS 可覆盖）
adb install -r build/BatonMobile.apk        # 安装到 adb 连接的手机，不需要 Metro
```

Android release 包使用 Expo 模板自带的调试签名，适合本机或测试设备直接安装；上架或分发需要换成自己的签名密钥，换签名后需先卸载旧包。

手机前台不弹通知，沟通未读和任务待处理计数照常更新。后台推送可选，构建条件见下文「原生推送」。

用 Xcode 组织 `Baton.xcworkspace`（scheme Baton）或直接_archive_ 出 IPA；开发签名 IPA 仅可装到描述文件授权的设备。首次安装如提示未受信任开发者，在 iPhone「设置 → 通用 → VPN 与设备管理」中信任。

## 结构

- `src/app/` Expo Router 路由；`(workspace)/` 为底部标签页（任务、沟通、自动化、更多），`task/`、`chat/`、`automation/`、`directory/`、`settings/` 为推入的详情页。
- `src/ui` Graphite 组件：图标按钮、原生菜单、分组卡片、搜索工具栏、图片查看器等（色板由 `scripts/build-tokens.mjs` 从 `web/tokens.css` 生成）。
- `src/lib/file-tree.ts` 把扁平路径列表展开为可折叠目录树（`tests/file-tree.test.ts`）。文件页按需打开工作目录或变更，来回切换会保留各自的列表位置与目录折叠状态。
- `src/features` 各业务能力：`tasks`、`workspace`（协作、文件、控制台、详情）、`chats`、`messages`（消息与附件）、`automations`、`directory`（更多的只读数据与详情视图）、`settings.tsx`（Mac 设置的只读读取）。
- `src/api` 网关客户端（Bearer + 证书固定 + SSE）；工作空间关闭后，仍在卸载的页面请求会失败而不是崩溃。
- `modules/baton-transport` 原生传输（`ios/` Swift、`android/` Kotlin 及其 JVM 单测）。
- `tests/e2e` UI 驱动（`run.mjs` 入口，iOS 用 XCUITest，Android 用 `android.mjs`）与隔离验收工作空间 `workspace.mjs`。
- `src/i18n` 复用 `client/i18n.mjs` 与 `client/locales/*.json`（简中源文本）。

前台共用一个工作空间实时订阅。临时断线时灰色提示「正在连接」，按 1、2、4 秒重试三次，再报告离线。恢复前台或收到 ready 后补拉当前页面，发送不自动重试。Android 原生传输层禁止重放写请求。沟通与任务协作丢失回执时按请求 ID 核对历史，尚未确认的消息仍可手动重试。点击「更多」左上角工作空间名可添加、切换或移除登录。「添加工作空间」直接打开登录页，左上角可返回原工作空间，右上角可扫码。绿点表示已认证访问成功，红点表示暂时无法连接，灰点表示待验证或需要重新授权。手机验证空间身份后同步主机上的名称，离线时显示上次保存的名称。对勾标出当前空间，断线时保持选中。

登录页单行显示工作空间 URL，选择器和列表用相同的小圆点表示连通状态。每个已添加的地址都可单独移除。更多页显示当前账号，工作空间详情位于设置。

登录页还支持在标题右侧点扫码图标，扫描 Mac 生成的二维码。Relay 通道使用手机自己的客户端证书。Relay 地址可以显式使用 HTTP 或 HTTPS，HTTP 邀请保留内层 TLS 及 Mac 公钥指纹。iOS 的 CONNECT 入口要求 iOS 17 及以上。配对失败按服务器响应给出具体原因：二维码过期或已使用提示在 Mac 重新生成，其余失败带上 Mac 返回的原因或底层连接错误，不再只显示笼统的连接失败。Mac 移除这台手机后，授权失效页显示「此设备的授权已失效」和「重新配对」，直连登录仍显示原有的重新登录提示。安装与接入见 [Relay 部署说明](../../relay/README.md)。

任务详情的概要显示本任务累计 Token、USD 费用及报告覆盖率，来自已认证 workspace 的 taskUsage，与 Mac 共用格式化函数。

## 原生推送

后台推送通过 `app.config.js` 配置。切换开关或 Firebase 项目后，先用相同环境运行 `npx expo prebuild --clean --platform ios` 或 `android`，再运行打包脚本。

1. iOS 使用 `BATON_MOBILE_PUSH=1` 和具有 Push Notifications 能力的签名。Mac 读取配置根下的 `credentials/push/apns.json`。
2. Android 使用相同构建开关，提供匹配包名的 google-services.json 或设置 BATON_GOOGLE_SERVICES_FILE。Mac 读取 `credentials/push/fcm.json`。字段见[投递配置](../../docs/34-push-notifications.md)。

Android 和 iOS 系统推送的正文包含事件说明。点击后台推送可打开对应的任务或会话。
3. 设置 → 通知提供本机开关，可请求系统权限或打开系统设置。默认构建未启用后台推送。

任务详情的「Token 用量」与桌面共用紧凑格式，保留零值、缺失费用和部分费用标记。

公共市场安装由 Mac 插件市场或已认证 CLI 发起。远程设备沿用已有的扩展写入权限。

任务文件支持 HTML 静态预览及 Markdown 流程图，可在阅读器右上角切换原文。
聊天、任务说明和协作消息也可显示 `mermaid` 或 `flowchart` 代码块中的流程图。旧工作区或断线时保留源码。

在任务的「文件 → 当前文件」选择 Markdown 或 HTML，默认显示渲染结果，可通过代码和眼睛图标切换原文与预览。连接支持此上限的工作空间时，HTML/HTM 单文件最多 10 MiB；超限可通过「分享」下载。HTML 保持静态，禁用 JavaScript。

iOS 和 Android 在任务控制台、任务成员列表和沟通控制台用红色方形按钮终止指定员工的本次执行。群聊中可从各员工的「正在回复」行打开对应控制台。终止目标取自工作空间的当前执行状态；浏览历史执行时仅可查看记录。
任务协作输入框可同时 @ 多位当前成员。重试保留原请求 ID 和接收成员列表。

从自动化触发记录进入协作后，可通过底部输入框给本轮经理发消息，也可 @ 当前轮次的成员。

移动端沿用共享的 Runtime 和员工写入契约；Runtime 设置页仍为只读，环境变量在 Mac 或 CLI 配置。

## 任务项目与桌面导航

普通任务的可选项目字段随共享请求类型生成。手机端沿用原任务入口，省略项目字段即可创建独立任务，编辑时省略保留归属。

任务顶部的文件夹打开项目列表，支持搜索、新建、改名、归档和恢复。选择移动图标后可多选任务，移到指定项目或移出。新建任务默认采用选中的有效项目，也可以在表单中新建。控制台使用模态页面，按轮完整显示已加载记录，提示词与工具详情按需打开。

群聊信息页可创建和切换话题。未点名时全员回复，任务详情可返回来源会话。导航只携带 ID，消息正文从当前工作空间读取。

生成的 MCP 工具契约含桌面本机专用 oauth 字段，手机查询工具不传入该字段，授权由运行 Baton 的主机管理。

移动端 MCP 目录继续展示已安装服务。公共目录安装和交互式授权在桌面端或本机 CLI 完成。

### 项目和状态筛选

Mac 的「任务」项目栏可从搜索框旁的更多菜单单独开关全部任务、未加入项目、项目列表和已归档项目。默认隐藏归档项目，打开后平铺。手机四个主页面显示标题，任务和自动化状态菜单位于搜索框下。手机项目列表按颜色区分项目，默认折叠归档项目。已归档任务独立于归档项目，可从状态菜单末项查看并恢复。长按任务后可多选，右上角提供移动和置顶。全部选中项已置顶时可取消置顶，混选时只置顶尚未置顶的任务。失败项保留选中。新建表单先选成员再选流程模板，候选项在不超过屏幕四分之三高度的底部弹层内滚动。两端外观入口采用相同的日月图标。

项目目录、筛选、任务标签、新建与移动选择器复用 Mac 的完整目录配色，同色项目在显示时自动区分。

手机长按任务后松手保留选择，点击其他任务可增减选择，右上角可批量移动或置顶。iOS 的搜索栏和筛选栏位于原生导航栏下方，四个主页面沿用原生标题栏自带的下间距，避免重复留白。

工作目录和变更仅对当前展开层级异步加载 Git 分支标签。进入子目录或展开子树后才读取下一层，刷新不改动选择状态。

页面查询复用 `usePageQuery` 的聚焦与新鲜度策略，读者状态使用 `useReaderState`，按工作空间和 Run 区分。首次加载用 `LoadingState` 在当前区域展示骨架，下拉刷新独立于后台刷新。

沟通与任务协作复用 `src/features/messages/history.ts`。倒序列表将最新消息放在零偏移位置，按用户手势加载更早一页，阅读旧消息时由原生列表保持可见位置。

任务标题后显示状态，长标题单行尾部省略。协作记录加载占位放在倒序列表之外，避免加载时被翻转到底部。

手机答题卡提交成功后，按服务端回执中的消息 ID 将答复合入当前工作空间、本次执行的协作缓存，清除对应待答项。仅当回执确认已恢复执行且没有其他待答人类问题时，才将等待澄清更新为进行中。后台继续核对运行状态和分页记录，重新进入页面可直接读取已确认的答复。

待答的人类澄清使用同一张答题卡，浅橙背景，外层和题卡圆角分别为 10px 和 8px。单选题和多选题均可设置 `allowInput`，默认 `true`。设为 `false` 时隐藏输入框，答复必须至少选一项且不能附加文字。一次 `ask_user` 用 `questions` 批量提交 1 至 5 题。整批只创建一条提问消息，返回共用的 `questionId`、`sequence` 和 `questionCount`。整批答复引用该 ID，原子保存为一条新消息。题干 14px，单行输入框 36px，选项能放下时同排，否则每行一项。输入文字取消本题选择，重新选择清空本题文字。提交时按题序组装答案，一次 POST 共用一个请求 ID。失败保留全部草稿，成功收起整张卡，等待期间禁止发送普通指令。 Android 答题卡的单行输入框使用原生垂直居中，空白提示和已输入的文字都应完整可见。

Android 和 iOS 使用现有 BatonTransport 原生模块捕获未处理的 Java/Kotlin 或 Objective-C 异常，以及 React Native 全局致命 JS 错误。更改后须重建原生应用。操作日志与补报限制见 [工作空间协议](../../docs/31-workspace-service.md)。

在 macOS 上运行 npm test 会在独立 Swift 进程验证 iOS 异常分类与标记字节上限。JS 测试覆盖多行错误消息以及伪装成栈帧的输入。

JS 致命错误的本机标记与补报均只保留固定类别，排除消息、文件名和栈帧位置。

日志初始化遇到暂时性文件错误时，在回到前台或定时检查时重试。初始化期间最多缓存最近 96 行，成功后继续分片轮转。补报忽略空分片及不完整操作行。

崩溃补报跳过不可读的操作分片。已有 120 份待发报告时，为当前会话保留额外空间，避免为了启动而删除待发报告。Android 任务成员页将保存阶段同步记入原生崩溃标记。重启并连回原工作空间后，可在宿主机控制目录的 `mobile-crashes.json` 中按发生时间核对保存阶段、底层异常和视图插入位置。

新建沟通尚无消息时，列表空态由原生 View 接收倒序列表的变换和布局回调。输入草稿期间提示保持正向，发出首条消息后展示消息列表。

生成的共享契约包含 Runtime 版本维护操作，手机仍不提供检查或升级写入口。

待验收时默认发送咨询，回执只提示「消息已发送」。普通答疑保留验收，直接收件人可按用户明确要求恢复工作。只有暂停后，状态栏才提供「继续」。

运行时页使用 Mac 的品牌图标和已安装版本，显示可用的新版本，不显示员工计数。创建任务时按团队或员工名称筛选，列表按需绘制。协作记录支持任务内的 Markdown 图片和图片文件链接，点击可放大。重试复用原请求 ID，清理已发内容时保留新输入。

新建普通任务和编辑草稿使用隐藏发送按钮的 Composer。图片和文件可混选、移除，保存时先上传再按 ID 写入任务，重开时使用 Task 缩略图。每个任务最多 10 个附件，单个最多 20 MiB。

Android 与 iOS 共用 src/ui/markdown.tsx。消息气泡按内容决定宽度时，列表正文保留自身测量宽度，超出可用空间再折行。在隔离工作空间打开「图片与附件展示验证」，检查首条创建任务记录中两个编号及正文，窄屏第二项应折行且不被裁切。

手机在新建任务时只显示流程模板选择器和选中的名称，任务列表只展示任务本身的状态。工作流详情仅在职责节点内显示出口与目标，不再单列交接关系，任务详情使用冻结快照列出各节点状态和去向。

工作空间断连时，任务、沟通和自动化列表在已有内容上方居中显示红色提示。无数据时保留重试按钮，恢复连接并刷新成功后清除提示。

设置识别 Antigravity、Grok、Muse、TRAE 与 Qoder 的桌面同源图标。控制台复用 client 的内容筛选和工具配对。

添加本地工作空间时，裸地址默认探测正式版 9582。显式输入局域网地址加 :9584 可探测测试版，仍须验证工作空间并单独登录。

聊天、任务协作和文件预览的流程图跟随 App 的浅色、深色或系统设置。双主题图像由更新后的工作区提供。
