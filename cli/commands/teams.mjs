import { teams as inputs } from '../../client/contracts/teams.mjs';

export const teams = {
  description: "数字员工集合，用于创建任务或群聊时批量选人；不要求项目经理。",
  path: "/api/teams",
  key: "teams",
  operations: ["list", "get", "create", "update", "delete"],
  schema: inputs.create.body,
  example: { name: "企业知识内容组", mission: "将可信内部资料整理为可核验内容", memberAgentIds: ["<内容编辑员工ID>", "<独立审校员工ID>"] },
  notes: [
    "团队可为空，不绑定经理；任务通过必填managerAgentId从所选员工中指定本次经理，不看员工kind。",
    "update 未提交的字段保持原值；create 可指定 status，默认 active。",
    "delete ID --yes 删除团队标识；任务、独立群聊及历史不受影响。"
  ]
};
