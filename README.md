<div align="center">
  <img src="web/icons/application-ui.png" alt="Baton" width="80" />
  <h1>Baton · AI Team OS</h1>
  <p><strong>让 AI 员工一起完成任务，让每位员工记住自己的工作经验。</strong></p>
  <p><a href="https://github.com/dengdai68/Baton/releases/latest">下载 macOS 版</a> · <a href="#团队协作">团队协作</a> · <a href="#记忆系统">记忆系统</a> · <a href="#快速上手">快速上手</a> · <a href="#手机端">iOS 与 Android</a> · <a href="#cli">CLI</a> · <a href="docs/README.md">文档</a> · <a href="README.en.md">English</a></p>
</div>

Baton 在你的 Mac 上把 Claude Code、Codex 等 AI 助手组织成一支团队。你可以先在群里讨论，再指定一位经理带队交付。每位员工都有自己的长期记忆，换一个任务，仍能用上此前记下的偏好。

[![Baton 桌面导览，从项目看板、数字员工和新建任务，到协作记录、泳道、文件预览和群聊](docs/media/quickstart.gif)](docs/media/quickstart.gif)

*上图是「林间笔记」示例项目的 21 秒导览。截图和回放采自当前源码，使用隔离的示例数据，未调用模型。已发布版本的界面可能略有不同。*

## 团队协作

假设你要为「林间笔记」写一份发布说明。素材里写着“价格未定”，初稿却出现了“免费试用”。你可以这样让团队核对并修正。

**在群里找对人。** 发一句「@资料分析师 核对定价原文，@内容编辑 标出稿子里涉及价格的句子」。两位员工分别回答。你不点名时，群内所有员工都会收到消息。员工之间要继续接力，需要明确点名下一位，单纯回复不会让双方来回触发。

**在任务里交接文件。** 选一位经理，告诉团队要交付什么。经理可以先请分析师核对事实，再把结果交给编辑改稿，最后让审校员对照原文检查。你可以让不同成员使用不同的模型，也可以让全员共用一个运行时。

**沿着记录验收。** 在「记录」里看谁把哪条结论交给了谁，在「文件 → 变更」里确认“免费试用”是否已改回“价格未定”。有疑问就直接追问，普通任务由你确认完成。

## 记忆系统

这次的定价可能会变，核对定价的方法却值得保留。你可以在私聊里告诉编辑：

> 请记住，以后写发布说明时，价格和上线日期都要有明确来源。资料里没写的，列为待确认。

| 想保留什么 | 保存在哪儿 | 下次怎么用 |
| --- | --- | --- |
| “定价必须有来源” | 编辑的通用记忆 | 同一位编辑写其他产品的发布说明时，也能找回这条偏好。 |
| “林间笔记这版价格未定” | 限定在该任务或会话的记忆 | 只在原任务或会话中召回，避免把这次的定价套用到其他产品。 |
| “谁核对了价格，当时怎么说的？” | 任务记录或聊天历史 | 员工可在有权查看的记录中回查原话，核对结论的出处。 |

**每位员工有独立的记忆库。** 你告诉编辑的偏好不会自动同步给审校员。需要全员遵守的要求，可以写进任务说明，或放进大家共用的角色指令。

**记忆如何参与下一轮工作？** 每轮调用模型前，Baton 在本机结合语义和关键词检索，最多选取 3 条相关记忆作为参考。检索在本机完成，选中的内容会随本轮输入发送给所用模型。

**你可以检查和纠正记忆。** 打开「数字员工 → 选择员工 → 记忆」，搜索、修改或删除记录。更正会影响后续检索，已发送给模型的内容无法撤回。详见[员工记忆](server/memory/README.md)和[历史查询](docs/19-agent-history.md)。

## 安装

1. 在 **Apple Silicon Mac（macOS 13 或更高版本）** 上，从 [GitHub Releases](https://github.com/dengdai68/Baton/releases/latest) 下载 DMG，把 Baton 拖到「应用程序」。正式版使用 Developer ID 签名并通过 Apple 公证。
2. 首次启动时创建本机管理员，确认工作目录。桌面应用自带本机服务，单机使用无需另行部署。
3. 在 Mac 上安装并登录至少一种支持的原生 CLI，打开 **设置 → 运行时** 检查连接。第一次使用可以让所有员工共用这一个运行时。

支持 **Claude Code、Codex、DeepSeek Harness、Cursor、Gemini CLI、Qwen Code、Kimi Code、Pi 和 OpenCode**。不同运行时支持的模型、思考等级和扩展有所不同，详见[运行时接入](docs/29-runtime-providers.md)和[扩展兼容性](docs/26-runtime-plugin-compatibility.md)。

> 员工以你在 Mac 上的系统权限执行操作。项目用于整理任务，工作目录用于存放文件，两者都不提供沙箱隔离。模型调用可能将内容发送至对应服务，订阅、API 和第三方工具费用另计。

## 快速上手

**1. 选人。** 在「数字员工 → 员工」检查名称、职责和运行时。第一次可以只选一位员工，由这位员工担任经理并完成工作。多人协作时，可在「角色」里复用提示词和工具，或在「团队」里保存常用组合。

**2. 创建任务。** 在「任务中心」点右上角的 **＋**，输入标题和内容描述，添加员工或团队。点击一位已选员工指定本次经理，名字旁会出现星标。项目和工作流都可以留空。

| 数字员工 | 新建任务 |
| :---: | :---: |
| [![员工目录中的角色、职责和运行时](docs/media/employees.png)](docs/media/employees.png) | [![新建任务时选择项目、成员、经理和可选工作流](docs/media/task-create.png)](docs/media/task-create.png) |

把下面这段复制到「内容描述」，无需提供自己的仓库或文件。

```text
林间笔记是 macOS 上的本地 Markdown 笔记工具，支持全文搜索、双向链接和 Markdown 导出。
目前为测试版，价格未定。

请在任务工作目录写入两份文件。
1. release-note.md 用表格介绍三项功能，注明平台、版本和价格状态。
2. review.md 逐项对照原始素材，列出遗漏、夸大或仍需确认的内容。
如有独立审校员，请交给审校员检查初稿。不要把「价格未定」写成「免费试用」。
```

**3. 开始协作。** 「保存草稿」只保存任务。「保存并开始」会调用模型。打开任务的「记录」查看派工和交接，直接回答澄清问题，或用 `@` 同时指定多位员工。需要了解某一步时，点击记录旁的控制台图标，或从任务详情的成员行打开该员工的日志。

**4. 检查交付。** 打开「文件 → 当前文件」，对照 `release-note.md` 和 `review.md` 检查价格表述。要看改过哪些行，切到「变更」再展开对应文件。普通任务进入「待验收」后，由你在客户端确认完成。

| 谁把工作交给了谁 | 最终写出了什么 |
| :---: | :---: |
| [![经理把任务交给分析师，收到核对结果后再派给编辑](docs/media/workspace-collaboration.png)](docs/media/workspace-collaboration.png) | [![当前文件中预览发布说明的功能表和定价说明](docs/media/workspace-files.png)](docs/media/workspace-files.png) |

需要完整的四人示例和员工提示词？查看[第一次使用教程](docs/quickstart.md)。

### 回放任务泳道

在任务中点 **泳道 → 回放**。从左往右看参与者，从上往下看事件顺序。下图中，编辑写入 `release-note.md` 后交回经理，审校员接手并写入 `review.md`，最后由经理提交验收。

[![泳道回放，展示经理派工、编辑和审校员分别写入文件并交接、经理提交验收](docs/media/task-lanes-replay.gif)](docs/media/task-lanes-replay.gif)

## 日常使用

### 用项目整理任务

展开左上角的侧栏，在任务中心的「项目列表」旁点 **＋** 新建项目。选中项目后，右侧显示任务列表或看板。点任务才会进入详情。已有任务可批量调整归属，「全部任务」和「未加入项目」也能直接查看。

| 按项目筛选任务 | 按状态查看看板 |
| :---: | :---: |
| [![展开的一级导航、项目列表与林间笔记的任务列表](docs/media/task-center.png)](docs/media/task-center.png) | [![同一项目的草稿、进行中、待我处理和已完成四列](docs/media/project-board.png)](docs/media/project-board.png) |

### 在群聊中共享资料

与员工私聊，或在群聊里用 `@` 让不同成员分别回答。可以粘贴图片、上传文件，点击消息里的相对文件链接预览和下载。HTTP 和 HTTPS 链接在浏览器打开。

[![林间笔记群聊，资料分析师、内容编辑和独立审校分别回答素材、文案与价格问题](docs/media/team-chat.png)](docs/media/team-chat.png)

| 你想做的事 | 在 Baton 里怎么做 |
| --- | --- |
| 换模型继续工作 | 在员工运行配置里修改运行时、模型或思考等级，下一轮生效。需要新会话时，员工可通过 Baton 回看自己的执行历史。[会话交接](docs/15-employee-runtime-configuration.md) |
| 复用分工和工具 | 在「工作流」定义步骤与交接。在「扩展中心」管理插件和 MCP，也可从 [Baton Marketplace](https://github.com/dengdai68/Baton-Marketplace) 安装 Skill 或插件，分配给角色或员工。 |
| 定时生成周报 | 在「自动化」配置计划、成员和工作流，查看每轮触发记录。下一轮如何处理上轮结果取决于[自动化设置](docs/27-automations.md)。 |
| 处理执行中断 | 从控制台查看失败原因。排除问题后，使用任务恢复入口一次重试仍失败的成员，保留成功成员的结果。 |

## 手机端

[查看手机安装包](https://github.com/dengdai68/Baton/releases) · [iOS 和 Android 构建说明](apps/mobile/README.md) · [工作空间与 Relay 配置](docs/31-workspace-service.md)

- **连接 Mac**。在手机登录页添加工作空间地址，也可以在 Mac 的「设置 → 工作空间 → 远程访问」配置 Relay，点「添加手机」生成配对码，再用手机扫码。
- **切换工作空间**。点「更多」左上角的空间名称。多个空间可保持登录，切换前先验证目标连接。断线时仍停在当前空间。
- **处理任务**。在手机上查看任务、回复澄清、检查文件、参与群聊或终止运行中的员工。「更多」用单列卡片进入数字员工、工作流和扩展中心。

## CLI

先启动并登录桌面客户端。安装版提供 `baton` 命令，找不到时可在「设置 → CLI」检查和修复。以下命令只查询信息，项目名请换成自己的。

```bash
baton agents list
baton tasks projects
baton tasks list --project "林间笔记" --json
baton tasks list --project none
baton communications list
baton tasks create --help
```

拿到任务 ID 后，运行 `baton tasks collaboration TASK_ID` 看协作记录，或用 `baton tasks files TASK_ID` 列出文件。创建任务默认保存草稿，加 `--start` 才启动。更多命令、字段和脚本用法见 [CLI 指南](docs/21-configuration-cli.md)。

## 从源码启动

需要 Git、npm 和 Node.js 22.12 或更高版本，推荐 Node 24。

```bash
git clone https://github.com/dengdai68/Baton.git
cd Baton
npm ci
npm start
```

`npm start` 启动 Electron 和本机后台。源码 CLI 入口是 `node cli/main.mjs --help`。界面支持简体中文、繁體中文和 English，可在「设置 → 常规」切换。

## 仓库目录

| 入口 | 内容 |
| --- | --- |
| [apps](apps/README.md) · [web](web/README.md) · [client](client/README.md) | 桌面宿主、手机应用、主界面和跨端共用逻辑 |
| [server](server/README.md) · [cli](cli/README.md) | 工作空间服务、调度、运行时和命令行 |
| [scripts](scripts/README.md) · [tests](tests/README.md) · [ai](ai/README.md) | 构建、验证、测试和模块注册表 |
| [.github](.github/AUTOMATION.md) · [.codex](.codex/README.md) · [.interface-design](.interface-design/README.md) | CI、发布、仓库工作流程和设计稿 |

[文档索引](docs/README.md) · [贡献指南](CONTRIBUTING.md) · [更新记录](CHANGELOG.md) · [反馈问题](https://github.com/dengdai68/Baton/issues) · [Apache-2.0](LICENSE) · [第三方声明](NOTICE)
