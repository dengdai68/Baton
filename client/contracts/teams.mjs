import { str, strings, object, operation } from './schema.mjs';
import { activeStatus, directory } from './queries.mjs';

const team = object({
  name: str('团队名称，必填。'),
  mission: str('团队目标/协作说明。'),
  memberAgentIds: { ...strings('团队员工集合，可空，可包含普通员工和项目经理；不要求经理。团队只用于批量选人，不拥有任务或群聊。'), uniqueItems: true },
  status: { type: 'string', enum: ['active', 'inactive'], description: '创建和更新支持停用/启用，省略默认 active；历史任务不变。' }
}, ['name', 'memberAgentIds']);

export const teams = {
  list: operation(undefined, object({ ...directory.properties, status: activeStatus })),
  get: operation(),
  create: operation(team),
  update: operation({ ...team, required: [] }),
  delete: operation()
};
