import { plugins as inputs } from '../../client/contracts/plugins.mjs';

export const plugins = {
  listQuery: { online: inputs.list.query.properties.online, usage: inputs.list.query.properties.usage },
  description: "插件市场：安装 Git 或本地插件，自动包装裸 Skill。",
  path: "/api/runtime/marketplace",
  key: "plugins",
  operations: ["check-compatibility", "list", "get", "import", "delete", "updates", "check-updates"],
  schema: inputs.import.body,
  example: { url: "https://github.com/obra/superpowers.git" },
  operationInputs: {
    "check-compatibility": {
      schema: inputs['check-compatibility'].body,
      example: {},
      inputMode: "无配置输入；指定安装 ID，重新校验并更新当前目录兼容性摘要"
    },
    updates: { schema: inputs.updates.body, example: {}, inputMode: "无输入；查询检查状态与最近结果" },
    "check-updates": {
      schema: inputs['check-updates'].body,
      example: {},
      inputMode: "无输入；立即请求一次检查，不等待全部网络操作完成"
    }
  },
  notes: [
    "加载扩展不比较插件、资源和原始源目录的整树 SHA256；缓存等目录内容变化不阻断当前或冻结引用。清单文件摘要、执行计划和路径读取规则仍校验。",
    "Skill 的 allowed-tools/allowedTools 为可选元信息，不参与平台兼容性判断；源字段保留并由目标 Runtime 自身处理。已有安装可用 check-compatibility ID 刷新目录，无需重装。",
    "check-compatibility ID 重新核验不可变安装并更新当前目录的 Runtime 兼容性摘要；不调用模型、不改写安装、员工选择、角色或历史快照。六个新增 Runtime 现支持基础 Skill/可适配 Command、" +
      "独立子代理及 stdio/HTTP/SSE MCP；Cursor 拒绝带 tools/disallowedTools 的源子代理，Pi 要求显式基础工具清单；Hook、未映射工具/模型及专用 Skill 字段整插件明确拒绝。",
    "多组件插件中的格式错误以 warnings 返回，有效组件继续安装。独立 Skill 缺少有效的 name 或 description、以及 Baton 插件包没有可安装组件时，导入失败并保留已有版本。路径越界或完整性错误拒绝整批。",
    "updates 查询手动更新状态、最近更新和错误摘要；不触发Git网络操作。",
    "check-updates 与插件页“更新全部”等价，手动检查所有已安装Git来源；返回正在检查状态，随后使用 plugins updates 查询最终结果。重复请求合并同一次在途更新。",
    "仅更新当前已安装Git插件；本地目录不自动重装，固定sha不追随HEAD。新版本统一更新当前员工，已启动任务及排队调用不变；不更新或启用插件自带MCP。失败保留当前版本并写日志。",
    "来源目录内的文件/目录链接安装为普通文件；中文、空格等文件名保持原样。断链、循环、来源外链接及管道/套接字等特殊文件报具体位置并整批回滚。",
    "import --file source.json 安装来源中的有效插件组件；无插件清单时识别根 SKILL.md 或 skills/<名称>/SKILL.md，每个 Skill 自动包装为一个插件，名称和完整描述沿用 " +
      "frontmatter。Git 来源支持同一更新机制；本地目录通过再次导入更新。不执行安装脚本、不安装依赖。",
    "重复导入按同一来源地址＋插件名称覆盖；不同来源的同名插件保留。自带 MCP 按安装名称覆盖。原子更新当前员工（含停用）的选择，冻结任务和排队调用不变；不兼容或并发变更时整批拒绝。返回 " +
      "replacements（kind/id/previousId/name）、employees（ID/名称）、historyRetained。",
    "优先读取根 marketplace.json（Baton schemaVersion 1），支持独立 Skill、插件包和固定提交的 HTTPS Git 来源。也支持 Claude .claude-plugin、" +
      "Codex .agents/plugins 市场及 .codex-plugin/根 plugin.json；本地相对来源及 HTTPS github/url/git-subdir 来源，" +
      "保留 ref/sha，sha 优先。不支持 npm/archive/command 来源，遇到时整批报错。",
    "以导入的 Claude/Codex 源标准生成 Runtime 执行计划；已知 Claude 模型别名在其他 Runtime 继承目标模型，不声称同一模型；单行 description 冒号在原生私有投影规范化，" +
      "格式错误只返回相对文件与行列，不输出 Skill 原文；已有安装只读重算兼容性，无需重装。DeepSeek Harness 使用原生独立子代理及版本匹配的官方 command Hook 桥；不将子代理降级为 Skill。list " +
      "返回导入时登记的兼容性摘要，get 按单条文件重算兼容性及明确原因；支持不代表账号/依赖已实测；源专有而未映射的功能明确拒绝，不能静默跳过。",
    "自带 MCP 单独进入 MCP 市场，员工必须另选；不会随插件自动加载。",
    "list 为摘要，get ID 按需返回 Skill/Subagent/Hook 详情。首次手动安装不自动绑定员工；重复导入和手动更新切换当前员工，不修改冻结任务。plugins list --online [--search TEXT] 查询公共 GitHub 目录。使用 import --file 和 {\"catalogId\":\"条目名\"} 安装单项，可附列表返回的 catalogRevision 锁定预览。",
    "delete ID --yes 软删除，并在同一事务中从所有数字员工（含停用）的当前配置解除绑定；返回受影响员工 ID/名称。历史任务所需文件与冻结引用保留，不删除独立 MCP。"
  ]
};
