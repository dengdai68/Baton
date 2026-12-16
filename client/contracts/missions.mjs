import { object, operation, str, strings } from './schema.mjs';
import { directory } from './queries.mjs';

export const missions = {
  list: operation(undefined, object({ ...directory.properties, agentId: str('按员工查看参与中的目标') })),
  get: operation(),
  create: operation(object({
    objective: str('长期目标原文'),
    teamIds: strings('参与团队 ID'),
    memberAgentIds: strings('参与员工 ID'),
  }, ['objective'])),
  update: operation(object({
    action: { type: 'string', enum: ['message', 'pause', 'resume', 'wake', 'end'] },
    content: str('补充指令'),
    document: object({ name: str('资料文件名'), text: str('UTF-8 文本') }, ['name', 'text']),
  }, ['action'])),
  files: operation(undefined, object({ path: str('共享目录相对路径'), offset: { type: 'integer', minimum: 0 } })),
  file: operation(undefined, object({ path: str('文件相对路径') }, ['path'])),
};
