import { mcps as inputs } from '../../client/contracts/mcps.mjs';

export const mcps = {
  listQuery: { online: inputs.list.query.properties.online, usage: inputs.list.query.properties.usage },
  description: "MCP 市场：安装、查询与编辑独立服务，员工可选择多个。",
  path: "/api/runtime/mcp-marketplace",
  key: "entries",
  operations: ["check-compatibility", "list", "get", "import", "create", "update", "delete", "tools"],
  schema: inputs.create.input,
  operationInputs: {
    import: {schema:inputs.import.body,example:{catalogId:'pixso-oauth-mcp'},inputMode:'--file source.json 或 --file -'},
    tools: {schema:inputs.tools.body,example:{oauth:'authorize'},inputMode:'--oauth authorize|reauthorize|logout 或 --refresh'},
    "check-compatibility": {
      schema: inputs['check-compatibility'].body,
      example: {},
      inputMode: "无配置输入；指定安装 ID，重新校验并更新当前目录兼容性摘要"
    },
    update: {
      schema: inputs.update.input,
      example: { description: "更新后的知识服务说明" },
      inputMode: "部分更新；至少提供 name、description、content 中一项"
    }
  },
  example: {
    name: "本机知识查询",
    description: "可信本机工具服务",
    content: "{\"mcpServers\":{\"knowledge\":{\"command\":\"node\",\"args\":[\"/absolute/server.mjs\"]}}}"
  },
  notes: [
    "GitHub 官方 MCP 自动使用设备码登录。在本机浏览器复制设备码并前往 GitHub 确认。默认仅申请 read:user，私有仓库可改用带 Authorization 的手动配置。",
    "list --online 查询公共 MCP 目录，可搜索和分页。import --file source.json 按 catalogId 安装，建议附上列表中的 catalogRevision。同名覆盖及连接行为与 create 一致。",
    "check-compatibility ID 重新核验不可变安装并更新当前目录的 Runtime 兼容性摘要；不调用模型、不改写安装、员工选择、角色或历史快照。六个新增 Runtime 现支持基础 Skill/可适配 Command、" +
      "独立子代理及 stdio/HTTP/SSE MCP；Cursor 拒绝带 tools/disallowedTools 的源子代理，Pi 要求显式基础工具清单；Hook、未映射工具/模型及专用 Skill 字段整插件明确拒绝。",
    "安装或编辑未配置 Authorization 的 HTTPS 或回环 MCP 后尝试连接，按需打开本机浏览器。connection.connected 为 false 时配置仍已保存。本机 tools ID 读取工具时缺少授权会自动打开浏览器。--oauth authorize 强制重新检查，reauthorize 清除后重连，logout 清除本机授权。交互最多 115 秒。",
    "tools ID 按需连接已安装 MCP，真实查询工具名称、说明和输入/输出 schema；--search 按名称/说明筛选后分页，默认每页20条，--page N / --all 与App等价，--refresh " +
      "忽略60秒成功缓存。支持stdio/SSE/HTTP，普通查询45秒总超时，不调用工具；离线、超时、鉴权失败明确报错，失败不缓存。",
    "create --file mcp.json 安装独立服务；首次安装不自动绑定员工、不安装依赖。同一安装名称（去首尾空格、区分大小写）再次导入覆盖当前版本，更新当前员工选择；冻结任务、排队调用和历史文件保留，失败保留原配置。返回 " +
      "replacements（kind/id/previousId/name）、employees（ID/名称）、historyRetained。",
    "update ID --file patch.json 保存为新版本，原子更新当前员工选择；返回新 id、previousId 和员工 ID/名称。之后使用新 ID 查询。已启动任务、排队调用和历史私有文件不变；不兼容或员工并发变化时拒绝，旧配置不变。",
    "list 在配置清单缓存搜索并分页，--all 逐页收集摘要；get ID 按需返回 JSON 详情，鉴权值隐藏。原值仅保存在私有文件供Runtime使用。",
    "员工只选mcpIds，不再填写独立mcpJson。编辑不会读取或改写全局CLI配置。",
    "delete ID --yes 软删除并在同一事务中解除所有数字员工（含停用）的当前绑定；返回员工 ID/名称，保留历史任务的私有文件与冻结引用。"
  ]
};
