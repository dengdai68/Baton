import { roles as inputs } from '../../client/contracts/roles.mjs';

export const roles = {
  description: "角色：一组数字员工可共用的提示词、插件和 MCP；不是员工类型、职责标签或权限规则。",
  path: "/api/roles",
  key: "roles",
  operations: ["list", "get", "create", "update", "delete"],
  schema: inputs.create.body,
  example: {
    name: "事实核查员",
    prompt: "凡引用外部事实必须给出来源；无法核实时明确标注，不猜测。",
    extensionSelection: { pluginIds: [], mcpIds: [] }
  },
  notes: [
    "员工通过 roleIds 按数组顺序绑定一组角色，也可不绑定；解绑用 agents update 显式 roleIds: []。",
    "角色编辑只影响之后创建的任务与后续沟通投递；已创建 Task/Run 的冻结快照保持原提示词，历史仍可核验。",
    "角色变化不重建员工原生会话，下次调用生效；不承诺旧指令从原生历史中消除。",
    "update ID --file role.json 为部分更新，至少提供 name、prompt 或 extensionSelection 一项。",
    "delete ID --yes 删除未被任何员工（含停用）绑定的角色；仍有绑定时服务拒绝并列出员工，须先解除绑定。"
  ]
};
