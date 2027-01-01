# Contributing

Codex 适配验证请运行 `node --test tests/native-skills.test.mjs`，并用隔离会话实测同一线程内更换指令、续聊和工具调用。

验证运行中切换时，等旧 Runtime 真实写出标记、调用仍在执行时再修改员工配置。分别核对旧轮结束、新一轮原生会话、随机口令与同文件续写。点名测试核对甲→乙→丙→乙→甲，并在丙执行前追加人类叫停，确认不再回点。

验证群聊接力时显式点名接收员工，并检查员工未点名的回复没有新增投递。

仓库目录及各模块入口见 [根 README](README.md#仓库目录)。

本仓库是 Baton 客户端的独立源码，默认 `npm start` 启动 Electron。`web/` 和 `server/` 均是应用的本机组成部分；不要求检出 Baton 原仓库。抽取边界见 [docs/23](docs/23-desktop-extraction.md)。测试与包构建使用隔离数据，不覆盖现有安装。

先阅读 [AGENTS.md](AGENTS.md)、[代码导航](docs/00-ai-map.md) 和目标模块的 README。

## 安装与本机运行

从 [GitHub Releases](https://github.com/dengdai68/Baton/releases) 下载 DMG，将 Baton 拖入 Applications。当前安装包面向 macOS 13+ / Apple Silicon，正式发布使用 Developer ID Application 签名并通过 Apple 公证。应用内首次创建管理员，并在设置中配置 Runtime 和工作目录。Claude Code、Codex 或 DeepSeek Harness 需在本机安装并完成各自授权；应用自带本机服务，无需部署服务器。

源码开发需要 Node.js 22.12+（推荐 Node 24）、npm 和 Git：

```bash
git clone https://github.com/dengdai68/Baton.git
cd Baton
npm ci
npm start
```

`npm start` / `npm run dev` 启动 Electron 及其自有随机端口子服务，不复用 4310，也不提供独立 Web 部署。数据根默认 `~/.baton/workspace`，执行资料位于 `<数据根>/records/`，任务文件为该根下独立 Task/Run，业务 SQLite 位于 `~/.baton/sqlite/`；安装版认证、配置、浏览器、Runtime 和启动定位直接位于 `~/.baton`，旧 desktop 配置由首次启动搬迁，开发配置仍隔离在 desktop-dev。目录整理与现有实例显式搬运见 docs/30-storage-layout.md。仓库改名不改变应用身份。数字员工以当前本机用户权限执行，Runtime bypass 不是沙箱；当前为本机单管理员应用。

安装版启动时提供用户级 `baton` 命令，可在「设置 → CLI」查看及修复；源码入口为 `npm run cli -- help`。CLI 连接运行中的客户端并复用当前登录授权，完整指南见 [docs/21](docs/21-configuration-cli.md)。

## 开发流程

自动化详情可用长任务目标和两页执行记录检查左右独立滚动、整行跳转及返回页码。没有生成任务的记录应保留原因且不能跳转。

团队和角色目录改动需在宽窄窗口验证整行查看、右侧详情、居中编辑及保存回读，并检查独立操作不会触发行点击。

1. 确认问题、影响范围和现有测试。
2. 新增或修改接口时，先在 `client/contracts/` 定义请求体和查询参数，再从仓库根目录运行 `npm run generate:contracts`，随后实现受影响的 HTTP、CLI 和客户端入口。
   将契约、生成文件与负责文档一起提交。入口或归属变化时更新注册表。根测试会先运行 `npm run check:contracts` 检查生成文件。
3. 运行 `npm test`、`npm run check:ai`、`npm run check:impact` 和 `git diff --check`。

GitHub 检查在新分支的首次推送上使用默认分支作为比较起点。扩展导入的回归测试使用隔离服务，校验 App API 与 CLI 的失败回执和原绑定。

修改沟通或任务输入框时，运行 `node scripts/test-composer-caret.mjs`，覆盖宽窄窗口的 @ 长名单键盘选择、换行和草稿光标。

验收插件市场界面时，使用隔离实例验证工具栏、在线结果、详情返回、单项安装和失败恢复。覆盖宽窄窗口、主题及键盘焦点。
4. UI 改动检查宽窄窗口；API/CLI 改动验证受影响的入口。涉及执行行为时，用隔离数据验证真实流程。
5. 提交 PR，说明行为变化、验证结果及已知限制。

客户端 renderer、Electron、CLI 共享 HTTP 和领域语义。已被 CLI 覆盖的功能变更须同时更新命令、帮助、schema、输出与测试。

测试使用临时目录，不能清理操作者数据、外部项目或全局 CLI 凭据。开发阶段不承诺旧协议兼容；破坏性变更须明确说明，不能自动重置真实实例。

运行时超时回归可执行 `node --test tests/provider-retry.test.mjs tests/dsh.test.mjs`，用模拟时钟分别检查无进展和连续 API 重试的边界。

真实流程脚本以隔离 HOME 启动桌面应用时，Baton 服务由 launchd 启动且不继承脚本环境：需要本机 Claude Code/Codex 登录时，用启动壳只为该 CLI 恢复真实 HOME，不复制或修改凭据；隔离实例放在系统卷的任务临时目录（外接卷上 launchd 无法加载服务），结束后卸载本实例的 LaunchAgent 并删除目录。具体参数见 [scripts/README](scripts/README.md)。排查界面或接口卡顿时，慢于 500 ms 的请求会以 `http.request_slow` 写入实例诊断日志（可用 `BATON_SLOW_REQUEST_MS` 调整阈值），含路由、状态、耗时与响应大小，不含查询取值。

## 文档维护

产品能力按模块写入[产品规格](docs/01-product-requirements.md)。接口、数据、状态、安全边界和不变量各由[文档索引](docs/README.md)中的一份契约负责。
跨模块引用该契约的相对链接。需要保留选型理由时，在负责文档追加三句 ADR，交代背景、决定和后果。已完成的变更按版本写入[变更记录](CHANGELOG.md)。

修改实现时按[注册表](ai/module-registry.json)的 `whenChanged.mustUpdate` 更新负责文档与局部 README。前者描述适用条件和结果，后者帮助定位入口及验证。
新增、移除或移动入口时一并维护注册路径和测试引用，常用导航入口变化时更新[代码地图](docs/00-ai-map.md)。模块登记的配套测试与实现同时变更时，沿用实现的同步清单。

用户能观察到的功能、修复、CLI/API 行为和操作方式变化，在 CHANGELOG 的 `[Unreleased]` 说明影响。提交前 `npm run check:impact` 默认将产品源码改动当作可见变化。
纯内部实现可用 `npm run check:impact -- --internal` 核查；仅文档或工具改动也有用户可见影响时使用 `--user-visible`。这两个选项只决定变更记录要求。
CI 对 `--range BASE END` 范围使用影响产品文件的提交主题：仅含 refactor、test、docs、chore 时按内部改动处理，其他主题要求变更记录。提交类型应如实反映影响。
`--staged` 检查暂存区；默认检查工作区、暂存区和未跟踪的非忽略文件。运行 `npm run check:ai` 核对所有仓库 Markdown 的本地文件、图片与标题锚点。

## 提交格式

```text
<type>(<scope>): <summary>

Intent:
Changes:
Verification:
Risks:
History:
```

提交前执行 `npm run check:commit -- <消息文件>`。类型包括 `feat`、`fix`、`perf`、`refactor`、`docs`、`test`、`chore`、`arch`、`security`。

## 发布

发布操作使用 [baton-release](.codex/skills/baton-release/SKILL.md)。默认 Beta，正式版仅在明确要求时发布；版本递增、标签操作和 Release 标题/说明遵循该 skill。下述旧 CI 入口不能直接用于新的 Beta 发布，格式差异与替代路径见 skill；签名与附件校验要求继续保留。签名状态在交付报告中说明，Release 正文保持 skill 要求的变更列表与底部注。

历史 MCP 验收使用隔离员工，核对工具目录只有 `list_tasks` 和 `list_sessions`，并以两个员工交叉查询验证归属；详情命令通过已登录的 Baton CLI 验证。

版本与锁文件保持一致。macOS 打包前，将 `BATON_SIGN_IDENTITY` 设为 [AGENTS.md](AGENTS.md) 中指定的证书指纹。记忆模型可通过 BATON_MEMORY_MODEL_HOME 指定已校验资源目录。仅本机使用时运行 `npm run package:mac:local`，验证签名和安装包后覆盖安装到 `/Applications/Baton(Bate).app`。测试版发布构建使用 `npm run package:mac:beta`，正式版使用 `npm run package:mac`。用 BATON_PACKAGED_APP 指定待验证的完整应用路径。仅在明确要求发布 GitHub 版本时，先完成本机安装，再为发布构建按 AGENTS.md 配置并确认公证流量直连，覆盖 Apple 公证服务、实际上传端点和票据服务，再使用钥匙串中的公证凭据构建：

```bash
APPLE_KEYCHAIN_PROFILE=baton-notary npm run package:mac -- \
  -c.mac.identity="${BATON_SIGN_IDENTITY:?请先设置证书指纹}" \
  -c.forceCodeSigning=true -c.mac.notarize=true -c.dmg.sign=true
```

本机签名构建的应用位于 `release/mac-arm64/Baton.app`。从旧 ad-hoc 版本首次切换时，macOS 可能要求重新授予文件访问权限。分发 DMG 时，将最终签名的 DMG 也提交公证，装订票据后重新生成对应的 blockmap、更新清单和校验值。公开前核验最终交付包的签名、公证票据和 Gatekeeper 结果。

electron-builder 会把 `extraResources` 的来源文件移出 `app.asar`：后台服务加载的模块不得列入 `extraResources`。asar 之外的脚本需要共享模块时，在安装包中经 Electron 的 Node 模式从 `app.asar` 读取，例如 `scripts/migrate-data-home.mjs` 读取存储布局。electron-builder 还会按扩展名排除 `.d.ts` 等文件，运行时代码不得依赖这类文件。

Release 工作流只在发布成功后删除本次构建输出 ID 对应的 Actions 中转产物；失败时保留最多一天以便重试。正式 Release 附件与 Actions 存储独立，不批量删除其他构建、日志、Git 标签或源码历史。

仓库内 Codex skill 位于 `.codex/skills/baton-development/SKILL.md`，用于选择共享界面与验收路径；AGENTS.md 仍为唯一贡献规则入口，设计事实仍由 docs/06 维护。无需安装额外依赖。

[正式版工作流](.github/workflows/release-macos-stable.yml)使用与 `package.json` 一致的已批准标签。配置仓库 secrets：MAC_CSC_LINK（指定证书的 p12 文件或其 base64）、MAC_CSC_KEY_PASSWORD、MAC_CSC_NAME、APPLE_ID、APPLE_APP_SPECIFIC_PASSWORD、APPLE_TEAM_ID。正式版和手动发布都上传 DMG、ZIP、latest-mac.yml、blockmap 与 SHA256SUMS.txt，正式 Release 设为 latest。旧 ad-hoc 客户端首次升级到 Developer ID 版本需手动安装。私钥、密码和 CI 临时文件只保存在相应的凭据存储或临时目录。

向 GitHub 草稿上传大文件中断时，可使用[分片上传恢复工作流](.github/workflows/recover-release-upload.yml)重组已验证的原始附件，并核对 SHA-256。

当前存储归属以 [配置目录与工作目录](docs/30-storage-layout.md) 为准：配置、认证、Runtime 与扩展位于 `~/.baton`。业务 SQLite 位于 `~/.baton/sqlite/`，执行文件位于工作目录。清除所有数据会清除当前工作目录和业务 SQLite，保留配置和登录。插件/MCP 列表与 Runtime 设置使用私有 JSON，SQLite 只存业务关联及配置提交 revision。

员工启动目录：新普通任务与自动化采用 `<工作目录>/tasks/<TaskID>/<RunID>`；沟通采用 Store 首次分配并持久保存的 `<工作目录>/communications/<会话ID>`，群聊成员共享文件目录但原生会话独立。既有任务路径不重写，已分配的沟通目录不随工作根切换；目录变更重建模型上下文并保留聊天历史。内部附件、提示词和执行内容仍由 Run Files 管理，详见 docs/30-storage-layout.md 与 docs/17-communication.md。


## Git 跟踪与本机文件

| 位置 | 文件归属和处理方式 |
| --- | --- |
| `package-lock.json`、`apps/mobile/package-lock.json` | 跟踪两端各自的 npm 依赖锁；`node_modules/` 由 npm 安装 |
| `apps/mobile/ios/`、`apps/mobile/android/` | 由 Expo 按 `apps/mobile/app.json` 及原生模块生成；iOS 首次打包前按[构建文档](apps/mobile/README.md)准备 Xcode 工程，Android 打包脚本在原生工程缺失时会预生成 |
| `apps/mobile/modules/` | 跟踪 Swift、Kotlin、Gradle 配置和测试；Gradle 缓存、编译输出以及 C/C++ 中间文件留在本机 |
| `apps/mobile/build/`、`release/` | 本机签名包和发布构建产物 |
| `.data/`、`screenshots/`、`.visualizations/`、`coverage/`、`test-results/`、`playwright-report/` | 本机测试、报告和截图；供文档长期引用的媒体使用 [docs/media/](docs/media/README.md) |
| `~/.baton/`、当前实例工作目录 | 实例配置、会话和业务资料默认保存在仓库外；仓库内的 SQLite、数据库旁文件、环境文件、日志和指定目录下的本机数据由忽略规则覆盖 |

查看具体匹配使用 `git check-ignore -v -- <路径>`。检查已跟踪文件是否又命中了忽略规则，使用 `git ls-files -ci --exclude-standard`。手机端的签名材料和 `.xcode.env.local` 保存在本机。

通知验证使用隔离工作空间。安装包中三端各提供本机开关与授权入口；可选后台推送配置文件和权限见[通知配置](docs/34-push-notifications.md)。

控制台正文显示验收可用 `BATON_CONSOLE_LAYOUT_APP=/Applications/Baton.app node scripts/test-console-layout.mjs` 检查宽窄窗口下的原文和换行。

修改新建任务表单后，检查成员、项目、流程模板各自的标签与控件水平排列，并核对成员输入框和项目选择框的左边缘对齐。宽窗口下成员独占一行，项目与流程模板并排。窄窗口下三项依次可用。

本机安装包的 `npm run package:mac:check` 会检查沟通与任务员工详情的配置行对齐，在窗口保留于菜单栏时用内置 CLI 读取任务协作，也会验证查看更早消息后收到员工回复。文件树验收会创建隔离的 Git Worktree，核对分离 HEAD 的短提交号。

任务附件回归用 `node scripts/test-task-attachments.mjs`，通过真实按钮唤起选择器，核对协作记录中的文件链接仍能独立打开预览。可通过 BATON_ATTACHMENTS_APP 指定签名包。

任务澄清的输入框回归用 `BATON_COLLABORATION_SCROLL_ONLY=1 node scripts/test-collaboration-flow.mjs` 验证，覆盖已保存回复先于摘要刷新和回复被拒绝两种情况。

安装包验收还需检查「变更」默认折叠，展开超过两批的目录后能查看最后一个文件的差异。

安装包的文件阅读器验收应实际打开 HTML 和带 Mermaid flowchart 的 Markdown，切换原文后再打开另一文件，验证默认阅读模式。

构建带员工记忆的 macOS arm64 包需要本机可执行的 `uv`。构建阶段获取固定版本的 Python、Python 依赖及离线模型；已有校验一致的模型可通过 `BATON_MEMORY_MODEL_HOME` 复用。

验证多人咨询展示时，使用打包测试的隔离任务和员工。

调整模型选择器时，在员工编辑与运行时设置分别验证目录刷新、手工填写和思考档位。员工清空覆盖值后应恢复继承。

macOS 安装包的导航验收同时使用快捷键搜索已有任务和未读会话，并核对跳转目标。

## 任务项目与桌面导航

macOS 先检查折叠栏能完整容纳原生窗口按钮。验收默认折叠的桌面导航时，以可见头像和已登录账号内容判断登录状态。通过数字员工或扩展中心的分类标签进入子页面。项目切换应只显示任务目录，详情须由用户点开。

修改任务或员工筛选时，先用 `tests/smoke.test.mjs` 核对查询参数和完整分页，再在隔离 Electron 中操作项目内归档、列表/看板恢复、清除筛选、旧链接、焦点和窄窗口。归档查询必须保留项目；员工团队筛选与角色、搜索在服务端组合后分页，不能用当前页本地过滤代替。

任务控制台验收从任务详情的成员行和协作记录分别打开弹窗，核对所选员工、目标执行和完整日志宽度。用 Esc 关闭后检查原视图及草稿。

验证跨 Runtime 交接时，使用隔离工作区与临时随机约束。分别检查单独换模型的原生会话标识、跨 Provider 新会话的首轮输入、长历史摘要与当前投递回执。

本机签名构建使用 ZIP 目标以嵌入原生更新所需的 app-update.yml，构建脚本只保留 .app。修改应用更新时运行 node scripts/test-application-updates.mjs，核对展开版本卡、折叠图标与下载期间隐藏提醒，安装包检查同时核对缓存配置。

页面加载变更运行 `node scripts/test-progressive-loading.mjs`，检查分区骨架、目录复用、延迟与错误响应、任务成员变更和窄窗口。测试仅检查 Runtime 可执行文件存在性，不会调用模型。

提示词模板仅支持普通 `{{变量名}}`，可选内容由组装层填入完整文本或空串。调整固定文案请从[提示词模板目录](server/prompt-templates/README.md)选择场景，先运行 `node --test tests/prompts.test.mjs tests/coordinate.test.mjs tests/communication.test.mjs`。验证提示词时分别检查系统指令和本轮输入。调整经理身份文案时同步核对 smoke 测试中识别经理的模拟响应。打包验收按【本轮请求】识别消息，单聊省略【未读会话历史】，群聊和任务的空历史应显示“无”。

普通任务批量澄清使用 `tests/ask-user.test.mjs` 验证真实 MCP 调用、逐题答复、重复提交、重启和终态保护；完整流程仍须跑真实模型到人类验收。

变更任务仓库 Skill 适配时，按 [Runtime 维护技能](.codex/skills/baton-runtime/SKILL.md) 核对 [能力矩阵](docs/29-runtime-providers.md#任务仓库-skill-与-runtime-能力矩阵)，通过 [真实入口](scripts/README.md) 分别验证受影响的 Provider。

Runtime 设置改动可用 node scripts/test-runtime-settings.mjs 验证弹窗和开关反馈。检查连接成功提示时核对结论与一位小数的秒数，确保没有附加日志路径或测试 ID。版本维护另跑 node --test tests/runtime-updates.test.mjs tests/http-contract-writes.test.mjs。

验证待验收消息时，分别测试普通答疑与显式继续执行。核对答疑结束后保留原验收请求且空闲巡检不唤醒经理。

验证远程访问变更时运行 `node scripts/test-remote-access.mjs`，使用隔离实例与本地 Relay，检查键盘开关、断连、重连和设备配对。
