import { str, strings, object, operation } from './schema.mjs';
import { directory, pageSize, history, consoleQuery, attachmentQuery } from './queries.mjs';
import { attachmentFields, clientRequestId, uploadedMessage } from './messages.mjs';
import { taskUsage } from './usage.mjs';

export const task = object({
  managerAgentId: str('必填：从所选员工或团队展开的员工中指定一位可用员工为本次经理；与员工kind无关，不自动推断。'),
  title: str('任务名称。'),
  objective: str('完整用户目标、输入事实和约束。'),
  memberAgentIds: { ...strings('可选的个人员工 ID；与 teamIds 中可用团队的 active 成员合并去重，不按员工类型限制成员。'), uniqueItems: true },
  teamIds: { ...strings('可选的团队 ID 数组，服务端展开 active 成员并与个人成员合并；只用于创建时选人，不保存团队绑定。'), uniqueItems: true },
  workflowTemplateId: { type: ['string', 'null'], description: '可选工作流 ID；省略、null 或空字符串使用固定的默认协作提示，不自动选择已有模板。' },
}, ['title', 'objective', 'managerAgentId']);

// Projects group ordinary tasks. Automation keeps the original, independent form.
const projectId = { type: ['string', 'null'], description: '项目 ID；null 表示不加入项目，编辑时省略保留原归属。' };
const projectFields = {
  name: { ...str('工作空间内唯一的项目名称。创建时自动随机分配文件夹颜色。'), minLength: 1, maxLength: 100 },
};
const ordinaryTask = {...task, properties:{...task.properties, projectId,
  attachmentIds: { ...attachmentFields.attachmentIds, description:'任务附件 ID，按展示顺序传入，最多 10 个。编辑时省略保留，空数组清空。' },
  newProject: object(projectFields, ['name']) }};
const taskUpdate = {
  ...task,
  required: [],
  minProperties: 1,
  properties: {
    ...ordinaryTask.properties,
    managerAgentId: str('省略保持原经理；必须属于修改后的最终成员集合，移除原经理时须同时指定新经理。'),
    memberAgentIds: { ...task.properties.memberAgentIds, description: '与 teamIds 都省略时保留成员；提供其中任一字段时，用两者展开的并集替换全部成员。' },
    teamIds: { ...task.properties.teamIds, description: '可用团队 ID 数组，展开 active 成员并参与替换任务成员；不保存团队绑定。' },
    workflowTemplateId: {
      ...task.properties.workflowTemplateId,
      description: '省略保留所选工作流 ID；null 或空字符串恢复默认协作。每次保存重新冻结当前所选工作流。'
    }
  }
};

const message = object({
  ...attachmentFields,
  clientRequestId,
  content: str('本次协作内容；有附件时可以为空。'),
  resumeExecution: { type: 'boolean', description: '待验收时默认先答疑，收件员工可按明确要求恢复工作。设为 true 直接恢复，不能用于澄清回复。' },
  recipientAgentId: str('可选：progress 返回的当前 Run 成员 ID；省略交给本次 Run 的项目经理。指定单个收件人，与 recipientAgentIds 互斥。'),
  recipientAgentIds: { ...strings('可选：本条指令的多个当前 Run 成员 ID，按人投递。与单个地址及澄清回复互斥。'), minItems: 1 }
}, ['content']);

const selectedIndices = { type: 'array', items: { type: 'integer', minimum: 0, maximum: 5 }, uniqueItems: true, maxItems: 6, description: '选择冻结选项的零起始位置。allowInput=false 的选择题至少选一项且不得填写文字。' };

export const askUserInput = object({
  questions: { type: 'array', minItems: 1, maxItems: 5, items: object({
    question: { ...str('题干正文，不加题号。平台按数组顺序自动编号。'), minLength: 1, maxLength: 800 },
    reason: { ...str('为什么需要用户补充或决定'), minLength: 1, maxLength: 500 },
    options: { type: 'array', minItems: 0, maxItems: 6, items: object({
      label: { ...str('选项名称'), minLength: 1, maxLength: 80 },
      description: { ...str('选项说明'), maxLength: 160 },
    }, ['label']) },
    multiSelect: { type: 'boolean' },
    allowInput: { type: 'boolean', default: true, description: '是否允许用户自己输入答案。默认 true，用户可以选择选项，也可以直接输入答案。设为 false 时不显示输入框，用户只能从选项中选择。没有选项的题目必须允许输入。' },
  }, ['question', 'reason']) },
}, ['questions']);

const answers = { type:'array', minItems:2, maxItems:5, description:'多题时按原题顺序一次答完。每题填写 content、selectedIndices 或 attachmentIndices（本次附件列表的零起始下标）。',
  items:object({ content:str('本题文字答复'), selectedIndices,
    attachmentIndices:{type:'array', items:{type:'integer',minimum:0,maximum:9},uniqueItems:true,maxItems:10} }, []) };

const reply = object({
  ...attachmentFields,
  clientRequestId,
  content: str('自由文字；选择选项或附有效附件时可省略。'),
  selectedIndices, answers,
  replyToMessageId: str('questions 返回的未答人类问题 ID，精确指定，不猜名称。')
}, ['replyToMessageId']);

const runMessage = object({
  ...uploadedMessage(message).properties,
  selectedIndices, answers,
  replyToMessageId: reply.properties.replyToMessageId
});

const membersInput = object({
  memberAgentIds: {
    type: "array",
    items: { type: "string" },
    minItems: 1,
    uniqueItems: true,
    description: "当前 Run 的完整成员 ID 集合，必须保留经理；只新增可用普通员工。"
  }
}, ["memberAgentIds"]);

const retryFailedNodeInput = object({ workflowNodeId: str("失败节点 ID，按 progress / 控制台事实指定。") }, ["workflowNodeId"]);

const reason = object({ reason: str('执行状态变更原因。') });

const workspaceQuery = object({
  view: { type: 'string', enum: ['compact', 'summary'], description: '工作区查询视图。' }
});

const path = str('工作目录相对路径。');

const fileQuery = object({
  path: str('工作目录相对文件路径，任务还可指定本次 Run 的 Trace output 绝对文件路径。'),
  raw: { type: 'boolean', description: '读取原始文件。' },
  download: { type: 'boolean', description: '下载文件。' },
  media: { type: 'boolean', description: '按媒体读取。' },
  maxBytes: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: '媒体传输长度上限。' }
}, ['path']);

const timelineCursor = /^(?:message|artifact|trace_started|trace_ended|event|run_started):[a-zA-Z0-9_-]{1,128}$/.source;

const diffQuery = object({ path, full: { type: 'boolean', description: '读取完整差异。' } });

const taskStatus = {
  type: 'string',
  enum: ['', 'all', 'active', 'interrupted', 'backlog', 'planning', 'running', 'awaiting_human', 'review', 'awaiting_acceptance', 'paused', 'blocked', 'failed', 'done', 'cancelled'],
  description: '任务状态，空字符串表示全部。'
};

function taskWrite(body) {
  return operation(body, undefined, { ...body, properties: { ...body.properties,
    attachmentPaths: { ...attachmentFields.attachmentPaths, description: '本机图片或文件路径，经 CLI 上传到任务。与 attachmentIds 合计最多 10 个，每个不超过 20 MiB。编辑时先列出要保留的 ID。' }
  } });
}

export const tasks = {
  list: operation(undefined, object({
    ...directory.properties,
    project: str('项目 ID；none 只查未加入项目的任务。'),
    status: taskStatus,
    archived: { type: 'boolean', description: '查询归档任务。' },
    workflow: str('工作流 ID。')
  })),
  get: operation(),
  create: taskWrite(object({
    ...ordinaryTask.properties,
    sourceChat: object({
      conversationId: str('来源群或话题的会话 ID。'),
      messageId: str('转为任务的公开消息 ID，同一条消息只关联一项任务。')
    }, ['conversationId','messageId'])
  }, ordinaryTask.required)),
  projects: operation(),
  'create-project': operation(object(projectFields, ['name'])),
  'update-project': operation({...object({...projectFields, archived:{type:'boolean',description:'归档或恢复项目。'}}),minProperties:1}),
  move: operation(object({taskIds:{...strings('要更改归属的普通任务 ID。'), uniqueItems:true, minItems:1},
    projectId},['taskIds','projectId'])),
  update: taskWrite(taskUpdate),
  start: operation(),
  terminate: operation(reason),
  delete: operation(),
  progress: operation(undefined, workspaceQuery),
  timeline: operation(undefined, object({
    before: { ...history.properties.before, pattern: timelineCursor },
    limit: pageSize,
    at: { ...str('定位时间线记录。'), pattern: timelineCursor },
    kind: { ...str('运行里程碑代码，可用逗号分隔。'), pattern: '^run_[a-z_]+(?:,run_[a-z_]+)*$' },
    runtime: { type: 'boolean', description: '包括运行时事件。' }
  })),
  collaboration: operation(undefined, object({
    before: history.properties.before, limit: pageSize,
    human: { type: 'boolean', description: '仅查询人类协作。' }
  })),
  questions: operation(undefined, workspaceQuery),
  message: operation(runMessage, undefined, message),
  reply: operation(runMessage, undefined, reply),
  artifacts: operation(undefined, object({ before: history.properties.before, limit: pageSize })),
  members: operation(membersInput, workspaceQuery),
  pause: operation(reason),
  resume: operation(),
  "retry-now": operation(),
  "retry-failed-node": operation(retryFailedNodeInput),
  "retry-orchestration": operation(),
  pin: operation(),
  unpin: operation(),
  archive: operation(),
  unarchive: operation(),
  console: operation(undefined, object({ ...consoleQuery.properties, traceId: str('按 Trace ID 查询。') })),
  "stop-execution": operation(object({traceId:str("当前成员正在执行的 Trace ID。")},["traceId"])),
  "console-content": operation(),
  files: operation(undefined, object({
    path,
    offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: '目录条目偏移。' }
  })),
  file: operation(undefined, fileQuery),
  download: operation(undefined, fileQuery),
  changes: operation(undefined, diffQuery),
  diff: operation(undefined, diffQuery),
  attachment: operation(undefined, attachmentQuery),
  artifact: operation(),
  usage: taskUsage
};
