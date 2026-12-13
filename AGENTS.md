# Baton App 仓库协作规则

本文件只定义贡献者的规则与约束，不是产品手册。`AGENTS.md` 是唯一规则入口，`CLAUDE.md` 只引用本文件；不要复制维护第二份规则。

## 开始前

- 本机开发直接在 `main` 上修改和提交，不新建或切换功能分支；用户明确要求其他分支时除外。
- 先检查 Git 状态和最近变更；保留用户及其他会话的修改，不覆盖、不回退、不混入提交。任务工作目录是默认上下文，不是员工权限边界。
- 读取 `ai/module-registry.json`、`docs/00-ai-map.md`，再读目标模块的局部 README、源码、测试与相关契约；优先用 `rg` 定位。
- 本仓库新功能与界面开发可使用 [baton-development](.codex/skills/baton-development/SKILL.md)；它提供共享样式与产品落地方法，贡献规则仍以本文件为准。
- GitHub 打包发布使用 [baton-release](.codex/skills/baton-release/SKILL.md)，版本、渠道、标签及 Release 文案按该流程执行；仅本机安装不等于发布。
- 每次打 macOS 包（含本机安装、Beta 和正式版）都须使用 `Developer ID Application: HAN JIAN KAI (62UU2N6M4X)` 签名，按证书 SHA-1 指纹 `B568F592EB4B8F42041EFA74EF044B986E1F71DD` 选取并核验签名身份。本机安装只需签名及安装包验证。仅在用户明确要求发布 GitHub Beta 或正式版时提交 Apple 公证；先完成本机安装，再公证待发布的产物。收到 `Accepted` 后装订公证票据，验证票据及 Gatekeeper 放行后再公开发布。公证上传失败或仍在处理时，GitHub Release 保持草稿。
- 发布 GitHub 版本时，Apple 公证从首次请求起全程直连，包括提交、上传、状态查询和票据装订。用户已长期授权按公证进程和实际目标域名设置直连，无需逐包确认。直连失败时排查直连链路，禁止回退到代理。结束后清理本次临时规则。
- 按需查阅：产品 `docs/01`，架构 `docs/02`，领域 `docs/03`，设计 `docs/06`；完整文件名见 [文档索引](docs/README.md)。
- 产品能力看 [README](README.md)，运行与安装看 [CONTRIBUTING](CONTRIBUTING.md)，工程流程与提交格式看 [CONTRIBUTING](CONTRIBUTING.md)；不要把功能说明、版本历史或验收台账堆入本文件。

## 分层与底线

- 客户端界面 / Electron 负责呈现与发命令；HTTP 负责认证、路由和边界校验；Store 拥有领域规则与状态；Orchestrator 通过 Store 推进执行；Runtime 只适配 Provider，不拥有领域状态。文件内容由 Run Files 管理，SQLite 只存元数据。
- CLI 通过同一受认证 HTTP 配置资源、创建/启动任务、查询执行与协作、发送指令及精确回复澄清；不直接访问数据库、提取浏览器会话或绕过 Store。人类最终确认保留在 客户端。契约见 [docs/21](docs/21-configuration-cli.md)。
- Task/Run 记录协调状态；平台只执行员工与经理的协调决定，不做业务结果、流程完整性或内容证据校验，不自动改判或增加复核。员工可用普通文字交接；普通任务完成由人类显式确认；自动化按用户配置的下一轮触发规则确认，边界见 docs/27-automations.md。
- 保留冻结快照、不可变事件、Trace/Artifact 历史及成员会话隔离；不按角色名称硬编码派工。角色、团队与 Task 不限制数字员工的本机操作；协议破坏须更新 `docs/03-domain-model.md` 与 CHANGELOG。
- 认证默认拒绝；禁止泄露凭据、完整提示或未脱敏工具输出。私有配置、诊断、扩展与历史可见性按 [docs/08](docs/08-real-local-agent-runtime.md)、[14](docs/14-console-authentication.md)、[15](docs/15-employee-runtime-configuration.md)、[17](docs/17-communication.md)、[19](docs/19-agent-history.md) 执行。
- 本机单管理员 MVP/Beta 不是多租户、生产沙箱或高可用系统；Runtime bypass 不是沙箱。Electron 保持隔离和关闭式宿主接口，不新增通用文件/进程桥；详见 [docs/18](docs/18-electron-client.md)。
- 客户端 renderer 与 Electron 宿主共享真实语义与命令；复用各自设计 tokens，保持键盘可达、窄屏可用和明确空态/错误，不另造页面级设计系统。

## 修改要求

- 开始前说明 Outcome、Evidence、Scope、Non-goals；先建立事实。产品问题先实际使用相关功能，不以静态代码直觉代替用户证据。
- 每轮只做一个边界清晰的改进；优先修根因，不做无证据大重构或堆叠 Guard/Retry。新依赖、框架、服务或目录约定须有 ADR/架构说明。
- **CLI 同步**：员工、团队、工作流、插件/Skill、MCP、Runtime 等 CLI 已覆盖能力发生变化时，必须在同一改动中同步对应 CLI 命令、参数、输入校验、输出、`--help`/schema、文档与测试；不得只改 Web/API。无影响的部分无需制造改动，但交付时说明核对结果；CLI 不适用的新能力须说明边界，不能借同步扩权。
- **App / CLI 强制功能对齐**：团队、工作流、数字员工、角色、MCP 市场、插件市场，以及任务中心的添加任务，必须在 App 与 CLI 提供等价的完整业务能力；不限于 CLI 已覆盖的命令，不能以“CLI 暂不支持”或“本次不新增命令”免除同步。逐项核对列表/搜索/筛选/分页、详情、创建/导入、编辑、删除及该模块实际提供的其他操作；输入字段、必填/可选规则、默认值、空值、关联对象选择、输出结果和成功/失败语义必须一致。添加任务须覆盖团队与个人成员选择、工作流、验收标准及创建/启动结果；交互形式可以不同，但 CLI 必须能完成 App 的同等操作，不得要求调用者手工补齐业务规则。新增或修改这些能力时，同一改动同步 App、CLI、HTTP/Store 契约、帮助/schema、文档和测试；交付逐项报告对齐证据，存在差异不得宣称完成。纯视觉呈现不要求复制为命令，人类最终验收仍按上述客户端边界执行。
- 当前为开发阶段，不维护旧版本数据兼容、迁移或自动备份；只维护一套当前配置协议，废弃输入明确拒绝并同步所有入口。破坏性变更写明重新初始化要求，不借清理擅自重置真实实例；当前运行的冻结事实与真实 Provider 协议适配仍须正确。
- 契约变化先更新 source of truth；遵循注册表 `whenChanged.mustUpdate`，同步注册表、导航地图、局部 README、相关文档、测试及 CHANGELOG。新增源码模块先注册，不留下失效入口。
- CLI 保持渐进帮助、默认可读文本与显式 `--json`；密码仅隐藏交互输入或显式 stdin 管道，不作命令参数。详细规则见 docs/21，不在这里重复命令手册。
- 新增能力交付前须逐项 review 入口、输入输出、关联查询及成功/失败语义；CLI 关联对象按 ID/名称引用，避免嵌套倾倒其他命令可查询的详情。
- 测试、截图、日志、数据库、会话和个人配置不得提交；测试使用隔离数据，绝不清除或改造操作者真实实例、外部项目或全局 CLI 凭据。

## 验证与交付

```bash
npm test
npm run check:ai
npm run check:impact
node --check server/index.mjs
node --check server/store.mjs
node --check server/orchestrator.mjs
node --check web/app.js
git diff --check
```

- 覆盖成功及最可能的失败路径；API 改动查 health 与真实端点，UI 改动实际操作宽窄布局，CLI 改动实际运行对应命令。执行流程改动须跑真实完整任务到人类验收，不能用 Provider 夹具冒充真实模型。
- 新增或调整 Runtime 接入时，必须自行从官方来源安装或升级涉及的每一个 Runtime CLI 到当时最新版，再逐一验证真实调用、会话续接及完整任务；缺少登录或账号权限须明确记录阻塞，协议夹具不能替代真实验证。
- 未验证、失败或被阻塞必须如实说明；交付报告包含改动、证据、已知限制与后续事项。只有实现、同步和验证齐全才算完成。
- **默认本机安装**：每次完成功能、修复或界面改动并通过验证后，都要构建并安装到 `/Applications/Baton.app`，启动并核验实际安装内容，无需再次询问是否安装；用户明确要求不安装时除外。安装前检查正在执行的任务和沟通，未经中断授权等待空闲后重启；已授权的安排不重复确认。本机安装不自动包含提交、push 或 GitHub Release。
- **安装不保留旧副本**：用户要求默认覆盖安装；先构建并验证新产物，再替换安装目标，不先删除可用应用再开始构建。除非用户明确要求回退备份，否则不得在 `/Applications`、临时目录或其他位置保留旧应用；`.AgentForge*`、`Baton.app.prev*`、`baton-previous-*`、`before-*` 等命名同样适用。
- **临时文件必须回收**：构建、打包、预览和测试只创建本任务专属临时目录并记录路径；任务成功或失败后都要在 `finally` / teardown 中清理，关闭本任务启动的进程后再删除。包括临时源码与 `node_modules` 副本、复制的 Electron 应用、`.data/packaged-electron-e2e-*`、fixture、解包目录、临时截图和日志；需要交付的少量证据先保存到指定位置，不为保留证据留下整套应用和测试环境。
- **AI 提示与交付检查包含清理**：任务计划和交付前检查都明确“安装不留旧副本，构建/测试结束删除临时文件”；核对实际遗留路径和大小，不能仅因放在 `/private/tmp` 或系统临时目录就视为已清理。只回收本任务创建且不再使用的资源，不删除其他会话的目录、真实工作区、用户成果、数据库或原生会话，不按通配符清空系统临时区；仍在使用或无法清理的路径须说明原因。
- 本仓库是独立客户端，`npm start` 启动 Electron 及其随机端口子服务。验证使用隔离 HOME/数据目录，不占用或重启原仓库的 Web `4310`，不覆盖操作者安装。宿主关闭只管理自己的后台。
- 需要提交时使用格式 `<type>(<scope>): <imperative summary>`，正文含 Intent / Changes / Verification / Risks / History，并运行 `npm run check:commit -- <消息文件>`。提交前检查范围、凭据与无关文件。
- 平台不设置任务级操作权限或角色文件范围；数字员工以本机用户权限依据任务目标执行本地和远程操作。操作结果仍须如实记录，普通任务最终完成仍由人类确认；自动化遵循 docs/27 的明确例外。
