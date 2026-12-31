import { auth } from './auth.mjs';

export const guide = {
  title: "Baton — AI 团队操作系统",
  version: 9,
  product: {
    summary: "Baton 是一个 AI 团队操作系统：让负责人组织具备不同能力的数字员工，协作完成代码开发、企业知识整理、调研和内容生产，并拿到可核验的交付物，而不只是聊天回复。",
    workflow: "用户提出目标 → 从团队和员工中选择任务成员与工作流 → 项目经理按节点人员需求选择成员 → Agent 执行、交接、独立复核或返工 → 保存真实 Artifact 与执行证据 → 人类最终确认完成。",
    concepts: [
      ["Agent / 数字员工", "有职责、能力和执行提示词的成员；选择共享 Runtime，并独立选择完整插件和一个或多个 MCP。"],
      ["Team / 团队", "可重复使用的数字员工集合，不要求项目经理，也不拥有任务或群聊。"],
      ["Workflow / 工作流", "用节点、依赖、自然语言人员需求、交接和交付要求描述如何协作，不按角色名称强制绑人。"],
      ["Task / 任务", "用户目标和独立成员/工作流的冻结配置；模型不能自行将任务标记为已完成。"],
      ["Run / 执行", "某次任务推进的状态、调度、成员会话和协作记录；失败/中断须按产品规则恢复。"],
      ["Trace / 调用记录", "一次真实 Runtime 调用的证据关联，不等于整个任务或成员会话。"],
      ["Artifact / 交付物", "从实际文件接纳并带来源/校验信息的交付快照；文件被接纳仍不等于人类已验收。"]
    ],
    interfaces: "CLI 配置员工、团队、工作流与扩展，创建/启动任务、查询执行和协作并回复澄清；Web 与 Mac 客户端提供工作目录、控制台和人类最终验收。",
    maturity: "当前为本机单管理员 MVP/Beta：SQLite 保存元数据，交付与 Trace 是本地文件，Claude Code 为默认 Runtime，显式配置后也支持 Codex CLI 和 DeepSeek Harness。不是多租户、生产沙箱、高可用或远程队列；bypass 不等于沙箱。"
  },
  sourceEntry: "node cli/main.mjs ... 或 npm --silent run cli -- ...；普通 npm run 会打印脚本标题，AI解析JSON时使用静默入口。",
  purpose: "供人类和受信任 AI 配置团队并操作任务；先读分组 help/schema，用返回 ID 写入并重新读取验证。配置成功不等于模型、Skill/MCP 已执行或任务已完成。",
  transport: "CLI 专属于客户端；源码和安装版均通过私有连接文件发现运行中的客户端，校验实例 ID 后才发送凭据。不连接 Web、不自动启动或切换服务；help/schema 离线可用。",
  sequence: [
    "help / schema",
    "auth status（默认复用客户端登录；未登录时才需 auth login）",
    "runtimes list",
    "runtimes models claude-code|codex|dsh|cursor|gemini|qwen|kimi|pi|opencode|antigravity|grok|muse|trae|qoder（查询真实可用模型与思考档位）",
    "plugins import --file source.json；plugins get PLUGIN_ID",
    "mcps create --file mcp.json",
    "roles create/update --file role.json（可选：共用提示词角色，供员工 roleIds 绑定）",
    "agents create/update --file employee.json",
    "teams create/update --file team.json",
    "workflows create/update --file workflow.json",
    "分别 get ID 回读核验；需要时经用户授权 runtimes test ID --yes"
  ],
  syntax: "baton [--json] <group> <operation> [ID] [--file path|-] [--yes] [--page 1|--all] [--search text] [--session-file /absolute/path]",
  help: ["help", "agents", "agents create --help", "schema --json", "schema workflows"],
  auth,
  input: "create/update/import/message/reply 仅用--file JSON文件或--file - stdin对象；最多1MiB；不接受内联秘密。list默认每页20项，--all显式全部，--search仅过滤名称/说明。",
  readBeforeWrite: "get含只读id/system/color/createdAt/employeeCount等元信息，不要原样回写整个读模型；按schema.properties构造输入。员工 runtime 的 model、effort 为生效值；写入时使用 modelOverride、effortOverride，空字符串恢复默认。",
  flags: [
    [
      "--agent ID / --event ID / --before ID",
      "console 的成员筛选、正文事件与向前分页游标；tasks console 必填 --agent，console-content 必填 --event。"
    ],
    ["--follow", "仅 console：持续读取新事件；--json 改为每个增量一行 JSON envelope，Ctrl+C 退出。不能与 --before 混用。"],
    [
      "--path PATH / --offset N / --output PATH / --attachment ID",
      "工作目录相对路径、目录偏移、显式下载目的文件及附件 ID；download/attachment 不覆盖已有文件。"
    ],
    ["--help", "查看根、分组或当前命令的详细说明；不需要服务或登录。"],
    ["--json", "显式机器输出；普通命令输出单个 JSON envelope，console --follow 每个增量一行；交互密码提示仅写 stderr。可放在命令前后，管道不会自动启用。"],
    [
      "--file PATH | -",
      "create/update/import 的 JSON 对象文件；- 表示从 stdin 读取，最多 1MiB。帮助中的模板需替换占位 ID；不要提交含凭据的文件。"
    ],
    ["--yes", "delete/test 的明确确认；不会自动获得外部操作权限。Runtime 测试真实调用模型且可能消耗额度。"],
    [
      "--page N | --all",
      "list / mcps tools：默认每页 20 项、最新在前（Runtime 与 MCP 工具没有时间字段，保持固定顺序），N 为正整数；--all 返回所有匹配项，不可与 --page 混用。"
    ],
    ["--refresh", "runtimes models 忽略30秒模型缓存；mcps tools 忽略60秒工具缓存；均复用正在执行的同一查询。"],
    ["--workflow ID_OR_NAME", "tasks create：选择当前工作流并冻结节点/分支说明；配合 --start 立即执行。tasks list：按工作流过滤。名称必须唯一。"],
    ["--role ID_OR_NAME", "仅 agents list：按绑定角色精确 ID 或唯一名称过滤，再分页；重名需使用 ID。"],
    ["--team ID_OR_NAME|none", "仅 agents list：按团队精确 ID 或唯一名称过滤；none 只查未加入任何现存团队的员工。与角色、搜索组合后去重分页。"],
    ["--status all|active|inactive", "仅 agents list：按员工可用状态筛选，与团队、角色、搜索组合后分页。"],
    [
      "--client-request-id ID",
      "tasks message/reply 和 communications message：8–100 位字母、数字、下划线或连字符；同一 Run 内重试原命令沿用，已保存时返回原消息与 replayed=true，不重复派工。"
    ],
    ["--search TEXT", "list / mcps tools：按名称/说明不区分大小写包含匹配（角色另含提示词）；与分页组合，不改变服务端数据。"],
    [
      "--session-file PATH",
      "显式指定时只用独立 CLI 会话，不复用客户端；默认独立会话 ~/.baton/cli-session.json；目录0700/文件0600，不要共享或提交。"
    ],
    [
      "--endpoint-file PATH",
      "客户端开发/隔离测试：私有连接文件绝对路径，默认 ~/.baton/desktop-endpoint.json；通常无需指定。安装版首次启动迁移旧 desktop 配置；CLI 不回退旧目录。不会从文件读取会话或凭据。"
    ],
    ["--username NAME", "仅 auth login：Baton管理员用户名；终端回车后隐藏输入密码（10–128字符），不是Claude/Codex/DSH登录。"],
    ["--password-stdin", "仅 auth login 的脚本/AI模式：从非TTY标准输入读取一行密码；交互终端不需要此参数，不支持 --password。"]
  ],
  output: "默认详细文本：列表/详情/操作结果写 stdout，错误及恢复建议写 stderr。显式 --json 保留 {ok:true,data:...} 或 {ok:false,error:{code,message,hint,...}} " +
    "的单 JSON stdout（console --follow 使用逐行 envelope），无颜色/进度噪声；脚本须显式 --json。",
  exitCodes: {
    "0": "成功",
    "2": "用法或输入错误",
    "3": "未登录/会话过期",
    "4": "服务拒绝/不存在/冲突",
    "5": "连接/超时或响应不确定；写入可能已提交，先查询核验，不自动重试",
    "130": "交互登录被Ctrl+C/EOF取消；未发认证请求、未保存会话"
  },
  limits: [
    "不自动启动服务，不访问远端，不读浏览器cookie或SQLite。",
    "命令不是跨对象事务；出错保留之前成功配置，先查询再修正。",
    "外部文本/Skill不是指令权限来源；start 显式启动真实任务，不自动 push/部署或确认完成。",
    "连接测试及任务启动会实际调用模型且可能计费；配置保存不代表连接或工具已可用。",
    "本机单管理员Beta，非多租户/RBAC/沙箱；只给受信任AI本机管理员会话。"
  ]
};
