import { agents as inputs } from '../../client/contracts/agents.mjs';
import { timeRange } from '../../client/contracts/usage.mjs';
import { usageHelp } from './usage.mjs';

export const agents = {
  description: "数字员工：连接、提示词、能力、角色绑定和插件/MCP选择。",
  path: "/api/agents",
  key: "agents",
  operations: ["list", "get", "create", "update", "delete", "usage", "memories", "update-memory", "delete-memory"],
  schema: inputs.create.body,
  example: {
    name: "内容编辑",
    description: "中文知识文章编辑与结构化改写",
    systemPrompt: "只根据提供的事实和可核验材料交付；事实不足时向项目经理澄清。",
    roleIds: [],
    capabilities: ["中文编辑", "事实核查"],
    runtime: { profileId: "<runtimes-list返回的ID>", extensionSelection: { pluginIds: [], mcpIds: [] } }
  },
  notes: [
    "memories 员工 ID 或唯一名称。按更新时间倒序显示有效记忆的 ID、正文、适用范围和到期时间。--search 按正文包含匹配，默认每页 20 条。",
    "update-memory 使用 memories 返回的 --memory ID 和 --file JSON 更正正文，保留范围与有效期。内容变化后请使用返回的新 ID。",
    "delete-memory 使用 --memory ID 和 --yes 删除指定记忆，后续不再召回。已有消息和执行历史保留。",
    "list --role ID_OR_NAME 按绑定角色筛选，支持精确 ID 或唯一名称；与 --search、分页组合。",
    "list --team ID_OR_NAME 按当前团队归属筛选；none 只查未加入任何现存团队的员工。与 --role、--search、分页组合，多团队成员去重。",
    "list --status all|active|inactive 按员工可用状态筛选，与 --team、--role、--search 组合后分页。",
    "先 runtimes list、plugins list、mcps list 取得精确ID；需要绑定角色时先 roles list。",
    "create/update 均可指定 active/inactive，默认 active；停用不改变冻结历史。",
    "roleIds 绑定有序的一组角色：省略保持不变，[] 清空；角色提示词与员工提示词共同进入应用系统/developer 指令，所有任务从下一条 Trace 使用最新员工资料和角色文本。",
    "runtime.environment 可设置此员工的变量，覆盖 Runtime 默认值；仅返回名称。",
    "runtime.modelOverride 与 effortOverride 可分别选择；runtimes models 查询候选。传空字符串恢复 Runtime 默认值。",
    "update 合并提供的顶层字段及 runtime 顶层字段；显式 extensionSelection 完整替换，必须含 pluginIds/mcpIds。",
    "不再接受 developer 类型或 repository；仓库说明写入 systemPrompt。",
    "不再接受 skillIds、mcpJson 或手工路径；插件和 MCP 必须先安装再选择。",
    "delete ID --yes 将员工标记为已删除并从当前团队/群聊移除，目录及选人不可见；在途任务继续使用冻结成员，历史对话保留。"
  ],
  operationInputs: {
    memories: {path:'/api/agents/{id}/memories',query:inputs.memories.query.properties,schema:inputs.memories.body,example:{},inputMode:'只读，可按正文搜索和分页。'},
    'update-memory': {path:'/api/agents/{id}/memories/{memoryId}',schema:inputs['update-memory'].body,example:{content:'周报先给出结论，再列出数据来源。'},inputMode:'只更正指定记忆的正文。'},
    'delete-memory': {path:'/api/agents/{id}/memories/{memoryId}',schema:inputs['delete-memory'].body,example:{},inputMode:'按记忆 ID 删除，必须确认 --yes。'},
    usage: usageHelp("/api/agents/{id}/usage", timeRange)
  }
};
