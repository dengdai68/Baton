import { missions as inputs } from '../../client/contracts/missions.mjs';

const example = { objective: '持续跟踪首页推荐位的点击率，数据不足时向我提问', memberAgentIds: ['agent_analyst'] };
export const missions = {
  description: '长期目标、员工分工、普通任务与共享文件',
  path: '/api/missions',
  key: 'missions',
  operations: Object.keys(inputs),
  schema: inputs.create.input,
  example,
  notes: [
    'create 选择至少一个团队或员工，支持 ID 或唯一名称。成员决定分工，创建后可能调用模型。',
    'update ID 使用 message + content 补充要求，或 wake、pause、resume、end。结束不可撤销，已派任务独立运行。',
    'message 可同时带 document 对象，name 为文件名，text 为至多 128 KiB 的 Markdown、TXT、CSV 或 JSON 文本。每次生成单独文件。',
    'get ID 返回分工、任务编号与近期记录。用 tasks get 查看任务。files 列目录，file --path 查看文件。',
  ],
  operationInputs: Object.fromEntries(
    Object.entries(inputs).map(([name, op]) => [name, {
      schema: op.input,
      query: op.query,
      example: name === 'create' ? example : name === 'update' ? { action: 'message', content: '请先确认数据来源' } : {},
    }]),
  ),
};
