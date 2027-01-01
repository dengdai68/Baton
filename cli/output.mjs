import { edition } from "../client/desktop-edition.mjs";
import {runtimeLabel,RUNTIME_IDS} from "../client/runtime-providers.mjs";
import { guide } from './commands.mjs';

// Plain text only: untrusted names/errors must never emit terminal control codes.
export const text = value => String(value).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
const width = value => Array.from(value).reduce((n, char) => n + (/\p{Mark}/u.test(char) || /[\u200d\ufe0f]/u.test(char) ? 0 : char.codePointAt(0) >= 0x1100 ? 2 : 1), 0);
function paragraph(value, columns, indent = '') {
  return text(value).split('\n').map(line => {
    const lines = []; let current = indent;
    for (const token of line.match(/[A-Za-z0-9_./~<>{}:\[\]@|+\-]+|[^\S\n]+|./gu) || []) {
      if (width(current + token) > columns && current !== indent) { lines.push(current.trimEnd()); current = indent; }
      if (current === indent && /^\s+$/.test(token)) continue;
      if (width(token) > columns - width(indent)) {
        for (const char of token) {
          if (width(current + char) > columns && current !== indent) { lines.push(current); current = indent; }
          current += char;
        }
      } else current += token;
    }
    return [...lines, current].join('\n');
  }).join('\n');
}
const groups = { notifications:'通知', communications:'沟通', storage:'数据存储', automations: '自动化', tasks: '任务', agents: '数字员工', roles: '角色', teams: '团队',
  workflows: '工作流', runtimes: 'Runtime', plugins: '插件', mcps: 'MCP' };
const operations = {'stop-discussion':'停止同一轮群聊讨论','stop-execution':'终止员工的本次执行',pause:'暂停当前执行',resume:'继续原执行','retry-now':'立即重试待恢复投递','retry-failed-node':'从失败节点恢复任务全部失败项','retry-orchestration':'从协调错误恢复任务全部失败项',pin:'置顶任务',unpin:'取消置顶',archive:'归档已完成任务',unarchive:'恢复归档任务',console:'读取脱敏控制台事件','console-content':'读取已保存执行正文',files:'浏览工作目录',file:'读取文件内容',download:'下载文件原始字节',changes:'读取工作区变更',diff:'读取文件差异',artifact:'读取交付快照',attachment:'下载附件',message:'发送消息与附件',read:'标记会话已读',retry:'重试原失败回复',tools:'查询 MCP 工具','check-compatibility':'刷新扩展兼容性', trigger: '立即执行自动化', triggers: '分页查询触发记录', list: '列出与搜索配置', get: '读取完整详情', create: '创建配置', update: '更新配置', delete: '删除允许删除的配置', test: '真实测试模型连接', import: '从公共目录、Git 或本地安装插件', models: '查询 Provider 可用模型与思考档位' };
operations.usage = '查询 Token 用量与已报告费用';
Object.assign(operations, {updates:'查询插件更新状态','check-updates':'立即检查Git插件更新'});
// Groups whose operations are not configuration records keep their own wording:
// tasks have a run lifecycle, and conversations page like the desktop list
// without search.
const groupOperations = {
  runtimes:{'update-status':'查询版本维护状态','check-update':'检查可用版本',upgrade:'更新服务主机上的 Runtime'},
  mcps:{import:"从公共目录安装 HTTPS 或本机 MCP 服务"},
  notifications:{get:"查看通知偏好",update:"修改通知偏好"},
  storage: {usage:'查看存储用量与可回收空间', clean:'清理指定项目'},
  tasks: { projects:'搜索项目', 'create-project':'创建项目', 'update-project':'修改、归档或恢复项目', move:'批量修改任务归属', list: '搜索任务列表', get: '读取任务目标与要求', create: '创建待启动任务', update: '编辑尚未启动的任务草稿', start: '启动真实任务执行', terminate: '终止执行并保留记录', delete: '永久删除任务及本地记录', progress: '读取当前执行进度与下一步', timeline:'查看任务协作时序图记录', collaboration: '查看完整协作记录（消息、派工与状态）', questions: '查询未答人类澄清', message: '向任务成员发消息，待验收时默认先答疑', reply: '按问题 ID 精确回复澄清', artifacts: '查询已接纳交付信息', members: '查询或修改当前执行成员' },
  communications: { list: '列出私聊与群聊', get: '读取会话消息与投递状态', create: '打开私聊或新建群聊', update: '修改群聊名称或成员', delete: '删除群聊' }
};
/** One-line summary of an operation: the group's own wording first, then the shared one. */
const operationLabel = (group, operation) => groupOperations[group]?.[operation] || operations[operation];
// Root directory in reading order. It must name every registered command group
// plus auth; tests/configuration-cli.test.mjs fails when one is missing.
const catalog = [
  ['usage', 'Token 用量与已报告费用'],
  ['tasks', '任务 / 进度 / 协作 / 澄清'], ['communications', '私聊 / 群聊 / 消息与附件'], ['automations', '自动化 / 定时执行 / 触发记录'],
  ['agents', '数字员工'], ['roles', '角色（共用系统提示词）'], ['mcps', 'MCP 市场'], ['plugins', '插件市场'], ['workflows', '工作流'], ['teams', '团队'],
  ['runtimes', 'Runtime 配置与连接查询'], ['notifications','系统通知与手机推送'], ['storage', '数据目录 / 存储用量与清理'], ['auth', '登录 / 会话状态 / 退出登录']
];
const catalogWidth = Math.max(...catalog.map(([name]) => name.length));
const labels = { startMessageId: '本轮输入消息 ID', dispatchId: '投递 ID', sourceMessageId: '来源消息 ID', recipientAgentId: '接手成员 ID', workflowNodeId: '节点 ID', workflowNodeName: '节点', executionTraceId: '接手执行 Trace ID', attempts: '尝试次数', nextRetryAt: '下次重试', error: '失败原因', relatedDispatchIds: '关联投递 ID', eventType: '协作事件', senderType: '发起者类型', purpose: '投递用途', replacements: '覆盖版本', id: 'ID', name: '名称', description: '说明', kind: '类型', status: '状态', provider: 'Provider', enabled: '可用', model: '模型', modelOverride: '员工指定模型', effortOverride: '员工指定思考等级', environmentKeys:'已配置的环境变量名', executable: 'CLI 路径', profile: 'Codex profile', profileId: 'Runtime 配置 ID', runtime: '执行配置', systemPrompt: '执行与协作提示词', roleIds: '绑定角色 ID', prompt: '共用系统提示词', capabilities: '能力', memberAgentIds: '员工 ID', managerAgentId: '项目经理 ID', mission: '团队目标', nodes: '工作流节点', staffingGuidance: '人员需求', dependsOn: '前置节点', handoffFrom: '交接来源', deliverable: '交付要求', artifactPaths: '建议交付位置', inheritedExtensionSelection: '角色继承扩展', extensionSelection: '直接扩展选择', pluginIds: '整插件版本 ID', mcpIds: 'MCP 版本 ID', username: '管理员', expiresAt: '会话到期时间', sessionFile: '私有会话文件', system: '系统配置', createdAt: '创建时间', updatedAt: '更新时间', logPath: '本机日志', testId: '连接测试 ID', unsupported: '未加载组件', plugins: '插件', skills: '技能', entries: '组件', effort: '思考等级', levels: '可选档位', models: '模型', notes: '来源说明', source: '来源', current: '当前生效', resolvedTo: '解析到模型', supportedInApi: 'API 可用', default: '默认档位' };
Object.assign(labels, { deleted: '已删除', historyRetained: '历史文件保留' });
Object.assign(labels, { sequence: '会话序号', senderId: '发送者 ID', clientRequestId: '发送请求 ID', replayed: '返回已保存回执' });
Object.assign(labels, { installed: '本机已安装', checkedAt:'最近检查时间' });
Object.assign(labels, { previousId: '更新前 ID', employees: '已更新的员工引用' });
Object.assign(labels, {running:'正在检查',lastCheckedAt:'最近检查',lastResult:'最近结果',checkedSources:'已检查来源',updatedPlugins:'已更新插件数',updates:'更新记录',errors:'未应用的来源',message:'说明'});
Object.assign(labels, { compatibility:'Runtime 兼容性', supported:'支持', reasons:'不兼容原因', 'claude-code':'Claude Code', codex:'Codex', dsh:'DeepSeek Harness', providers:'支持的 Runtime' });
Object.assign(labels, { addressedRecipient:'原消息指向', routingNote:'实际路由说明', deliveries:'关联投递（当前状态）', history:'执行明细（实际发生时间）', scope:'处理范围', currentStatus:'当前投递状态', currentStatusCode:'当前投递状态码', sourceLink:'来源关联依据', sourceNotice:'来源说明', recipientName:'接手成员', previousError:'此前错误（原记录）', endedAt:'结束时间', statusLabel:'本次执行结果', relatedEvents:'关联状态记录', acceptanceRecordId:'对应验收记录 ID', confirmationNote:'确认说明', files:'文件引用（最多8项）', purposeCode:'投递用途代码' });
Object.assign(labels, Object.fromEntries(RUNTIME_IDS.map(id=>[id,runtimeLabel(id)])));
Object.assign(labels,{workspaceRoot:'工作目录',configurationRoot:'配置目录',configurationFile:'配置清单',businessRoot:'应用资料目录',databasePath:'数据库',runFilesRoot:'执行资料目录',runtimeConfigRoot:'扩展目录',authenticationRoot:'认证目录',logDirectory:'日志目录',restarting:'正在整理并重启'});
const label = key => labels[key] ? `${labels[key]} (${key})` : text(key);
Object.assign(labels, { autoRetry:'自动重试', attempt:'本次序号', limit:'上限' });
Object.assign(labels, { pinnedAt:'置顶时间', automation: '自动化', cron: 'Cron 表达式', timeZone: '时区', nextTriggerAt: '下次执行', plannedAt: '计划时间', outcome: '触发结果', completion: '完成方式', automationId: '自动化 ID', latestTrigger: '最近触发', latestExecution: '最近实际执行', trigger: '触发记录', workflow: '工作流', manager: '项目经理', workspacePath: '工作目录', title: '任务名称', objective: '用户目标', workflowTemplateId: '工作流 ID', attempts: '尝试次数', lastErrorKind: '失败类别', lastError: '上次失败', nextRetryAt: '下次重试时间', taskTitle: '任务标题', taskId: '任务 ID', runId: '执行 ID', taskStatus: '任务状态', runStatus: '执行状态', workflowNodes: '工作流进度', pendingQuestions: '待答人类问题', pendingDispatches: '未结束投递', activeTraces: '正在执行', members: '员工引用', memberCount: '成员数', participants: '执行成员', acceptanceRequest: '经理验收交接', deliveryReview: '历史交付复核', nextAction: '下一步', content: '内容', replyToMessageId: '所回复问题 ID', recipientAgentId: '接收成员 ID', items: '记录', total: '总数', summary: '交付摘要', failure: '失败原因', timestamp: '时间', from: '发送方', to: '接收方' });
Object.assign(labels, {type:'类型',condition:'分支条件', edges:'连线',target:'连线终点',dependency:'前置依赖',handoff:'读取交接',position:'画布坐标',x:'横坐标',y:'纵坐标'});
function scalar(value, key) {
  if (key === 'expiresAt' && value === null) return '不过期（主动退出或撤销后失效）';
  if (value === null) return '未设置 (null)';
  if (value === undefined) return '未提供';
  if (typeof value === 'boolean') return value ? '是 (true)' : '否 (false)';
  if (value === '') return '空字符串';
  if ((key === 'expiresAt' || key === 'checkedAt') && typeof value === 'number' && Number.isFinite(new Date(value).getTime())) return `${new Date(value).toISOString()} (${value})`;
  return String(value);
}
function details(value, columns, indent = '', key = '') {
  if (!value || typeof value !== 'object') return paragraph(scalar(value, key), columns, indent);
  const entries = Object.entries(value);
  if (!entries.length) return indent + (Array.isArray(value) ? '无（空列表）' : '无（空对象）');
  return entries.map(([name, item]) => {
    const title = Array.isArray(value) ? `${Number(name) + 1}.` : `${label(name)}：`;
    if (item && typeof item === 'object') return `${indent}${title}\n${details(item, columns, indent + '  ', name)}`;
    if (typeof item === 'string' && item.includes('\n')) return `${indent}${title}\n${text(item).split('\n').map(line => indent + '  ' + line).join('\n')}`;
    return paragraph(`${title} ${scalar(item, name)}`, columns, indent);
  }).join('\n');
}
export function commandUsage(group, operation) {
  if (group === 'notifications') return 'baton notifications '+operation+(operation === 'update' ? ' --file FILE.json' : '')+' [--json]';
  if (group==='agents' && operation==='memories') return 'baton agents memories ID_OR_NAME [--search TEXT] [--page N | --all]';
  if (group==='agents' && operation==='update-memory') return 'baton agents update-memory ID_OR_NAME --memory MEMORY_ID --file FILE.json';
  if (group==='agents' && operation==='delete-memory') return 'baton agents delete-memory ID_OR_NAME --memory MEMORY_ID --yes';
  if (group === 'usage') return 'baton usage [--from ISO --to ISO] [--by agent|model|task|provider|round] [--json]';
  if (operation === 'usage' && group !== 'storage') {
    const suffix = {tasks:'TASK_ID [--run RUN_ID]',agents:'AGENT_ID [--from ISO --to ISO]',automations:'AUTOMATION_ID'}[group];
    return 'baton '+group+' usage '+suffix+' [--json]';
  }
  if(group==='communications')return `baton communications ${operation}${['list','create'].includes(operation)?'':' CONVERSATION_ID'}${['create','update','message','read','retry','stop-discussion','stop-execution'].includes(operation)?' --file FILE.json':''}${operation==='delete'?' --yes':''}${['get','list'].includes(operation)?' [--page N | --all]':''}${operation==='console'?' [--agent ID] [--before ID | --follow]':operation==='console-content'?' --event EVENT_ID':operation==='attachment'?' --attachment ID --output FILE':operation==='artifact'?' --artifact ID [--output FILE]':''}`;
  if(group==='tasks' && ['projects','create-project','update-project','move'].includes(operation))
    return 'baton tasks '+operation+({projects:' [--search TEXT]', 'create-project':' --file FILE.json','update-project':' --project ID_OR_NAME --file FILE.json',move:' --file FILE.json [--project ID_OR_NAME]'})[operation];
  if(group==='tasks' && ['stop-execution','pause','resume','retry-now','retry-failed-node','retry-orchestration','pin','unpin','archive','unarchive','console','console-content','files','file','download','changes','diff','attachment','artifact'].includes(operation))return `baton tasks ${operation} TASK_ID${['pin','unpin','archive','unarchive'].includes(operation)?'':' [--run RUN_ID]'}${['stop-execution','retry-failed-node'].includes(operation)?' --file FILE.json':operation==='console'?' --agent ID [--before ID | --follow]':operation==='console-content'?' --event ID':operation==='files'?' [--path DIR] [--offset N]':operation==='file'?' --path FILE':operation==='download'?' --path FILE --output FILE':operation==='diff'?' [--path FILE] [--full]':operation==='attachment'?' --attachment ID --output FILE':operation==='artifact'?' --artifact ID [--output FILE]':''}`;

  if(group==='storage' && operation==='clean')return 'baton storage clean --target database|extensions|hidden-artifacts|logs [--older-than-days N] --yes [--json]';
  if(group==='storage' && operation==='usage')return 'baton storage usage [--json]';
  if(group==='storage')return `baton storage ${operation}${operation==='update'?' --file FILE.json --yes':''}`;
  if (group === 'tasks' && operation === 'timeline') return 'baton tasks timeline TASK_ID [--run RUN_ID] [--page N | --all] [--limit N] [--at ROW_ID | --before ROW_ID] [--kind run_paused] [--runtime]';
  if (group === 'tasks') return `baton tasks ${operation}${['list', 'create'].includes(operation) ? '' : ' TASK_ID'}${['create', 'update', 'message', 'reply'].includes(operation) ? ' --file FILE.json' : ''}${['create','update'].includes(operation) ? ' [--workflow ID_OR_NAME] [--project ID_OR_NAME] [--start]' : operation === 'members' ? ' [--file FILE.json] [--run RUN_ID]' : ''}${operation === 'list' ? ' [--search TEXT] [--status STATUS] [--workflow ID_OR_NAME] [--project ID_OR_NAME] [--archived] [--page N | --all]' : ['collaboration', 'questions', 'artifacts'].includes(operation) ? ' [--run RUN_ID] [--page N | --all]' : ['progress', 'message', 'reply', 'terminate'].includes(operation) ? ' [--run RUN_ID]' : ''}${['terminate', 'delete'].includes(operation) ? ' --yes' : ''}`;
  if (group === 'auth') return `baton auth ${operation}${operation === 'login' ? ' --username NAME [--password-stdin]' : ''}`;
  const id = ['get', 'update', 'delete', 'test', 'update-status', 'check-update', 'upgrade', 'trigger', 'triggers', 'tools', 'check-compatibility'].includes(operation) ? ' ID' : operation === 'models' ? ' PROVIDER' : '';
  if (group === 'automations' && ['list', 'triggers'].includes(operation)) return `baton automations ${operation}${id}${operation === 'list' ? ' [--search TEXT]' : ''} [--status STATUS] [--page N | --all]`;
  if(group==='agents' && operation==='list') return 'baton agents list [--search TEXT] [--role ID_OR_NAME] [--team ID_OR_NAME|none] [--status all|active|inactive] [--page N | --all]';
  const file = ['create', 'update', 'import'].includes(operation) ? ' --file FILE.json' : '';
  const yes = ['delete', 'test', 'upgrade'].includes(operation) ? ' --yes' : '';
  return `baton ${group} ${operation}${id}${file}${yes}${operation === 'list' ? ' [--page N | --all] [--search TEXT]' : ''}`;
}
function fields(schema, columns, prefix = '', nested = false) {
  return Object.entries(schema.properties || {}).flatMap(([name, field]) => {
    const path = prefix + name, type = Array.isArray(field.type) ? field.type.join(' | ') : field.type;
    const required = schema.required?.includes(name) ? (nested ? '父项提供时必填' : '必填') : '可选';
    const constraints = [field.enum && `可选值：${field.enum.join(' / ')}`, field.pattern && `格式：${field.pattern}`, field.minItems && `至少 ${field.minItems} 项`, field.maxItems !== undefined && `最多 ${field.maxItems} 项`, field.maxLength && `最多 ${field.maxLength} 字符`].filter(Boolean);
    const description = field.description || '按类型提供；详见输入模板。';
    const output = [paragraph(`${path}  ${type}${field.items ? '<' + field.items.type + '>' : ''} · ${required}`, columns, '  '), paragraph([constraints.length ? description.replace(/[。；]$/, '') : description, ...constraints].join('；'), columns, '    ')];
    if (field.properties) output.push(...fields(field, columns, path + '.', true));
    if (field.items?.properties) output.push(...fields(field.items, columns, path + '[].', true));
    return output;
  });
}
const section = (heading, content) => `${heading}\n${content}`;
const bullets = (values, columns) => values.map(value => paragraph('• ' + value, columns, '  ')).join('\n');
function applicableFlags(group, ops) {
  if(group==='mcps' && ops.length===1 && ops[0]==='tools')return [
    '--oauth authorize|reauthorize|logout：本机授权、重新授权或退出授权。',
    ...guide.flags.filter(([flag])=>['--help','--json','--search TEXT','--page N | --all','--refresh','--session-file PATH','--endpoint-file PATH'].includes(flag)).map(([flag,description])=>flag+'：'+description)
  ];
  if (group==='agents' && ops.length===1 && ['memories','update-memory','delete-memory'].includes(ops[0])) {
    return ['ID_OR_NAME：精确员工 ID 或唯一名称。', ...(ops[0]==='memories'
      ? ['--search TEXT：按正文搜索。','--page N 或 --all：指定页码或读取全部。']
      : ['--memory MEMORY_ID：从该员工的 memories 结果读取完整 ID。',ops[0]==='update-memory'?'--file FILE.json 或 -：从文件或标准输入读取正文。':'--yes：确认删除。'])];
  }
  if(ops.length===1 && ['tasks','communications'].includes(group) && ['console','console-content','files','file','download','changes','diff','artifact','attachment','stop-discussion','stop-execution','pause','resume','retry-now','retry-failed-node','retry-orchestration','pin','unpin','archive','unarchive'].includes(ops[0])) {
    const extra = {
      console:['--agent ID：任务必填，沟通选填；按成员读取。','--before EVENT_ID：向前分页；与 --follow 互斥。','--follow：每2秒补齐增量；--json 为逐行 envelope，Ctrl+C 停止。'],
      'console-content':['--event EVENT_ID：必填，读取已保存脱敏正文。'],
      files:['--path DIR：可选相对目录；--offset N：非负偏移。'],
      file:['--path FILE：必填，工作目录相对文件路径或本次 Run 的 Trace output 绝对文件路径；音视频返回格式与字节数。'],
      download:['--path FILE --output LOCAL：必填，支持工作目录相对文件路径或本次 Run 的 Trace output 绝对文件路径，不覆盖已有目的文件。'],
      diff:['--path FILE：相对文件路径；--full：读取完整差异。'],
      artifact:['--artifact ID：必填；--output LOCAL：选填，保存已校验的图片或音视频快照。'],
      attachment:['--attachment ID --output LOCAL：必填，下载该任务/会话附件。'],
      'stop-discussion':['--file PATH | -：必填，JSON 对象字段 messageId，来自该群的消息。'],
      'stop-execution':['--file PATH | -：必填，JSON 对象字段 traceId，来自该成员的控制台。'],
      'retry-failed-node':['--file PATH | -：必填，workflowNodeId 指定当前失败节点，恢复范围为整次运行。'],
    }[ops[0]] || [];
    return [...guide.flags.filter(([flag])=>['--help','--json','--session-file PATH','--endpoint-file PATH'].includes(flag)).map(([flag,description])=>`${flag}：${description}`),...extra,...(group==='tasks'&&!['pin','unpin','archive','unarchive'].includes(ops[0])?['--run RUN_ID：选择同任务执行；默认最新。']:[])];
  }
  if(group==='storage' && ops.length===1 && ops[0]==='clean')return [
    '--target：database、extensions、hidden-artifacts 或 logs。','--older-than-days N：仅 logs，默认 7 天。','--yes：确认清理。','--json：输出机器可读回执。'
  ];
  if(group==='communications')return ['--file PATH | -：create/update/message/read/retry/stop-discussion/stop-execution 的 JSON 对象。','--page N | --all：list 与 get 默认每页 20 项、最新在前（会话按最近活动，消息按时间）；--page N 读取第 N 页，--all 读取全部，二者不可混用。','--yes：删除群聊必须显式指定。','--client-request-id ID：message 可用此选项提供发送去重标识。',...guide.flags.filter(([flag])=>['--help','--json','--session-file PATH','--endpoint-file PATH'].includes(flag)).map(([flag,description])=>`${flag}：${description}`)];
  if (group === 'tasks') return [
    ...(ops.includes('message') ? ['待验收时先投递答疑，收件员工可按用户明确要求恢复工作。传 resumeExecution: true 可直接撤回验收并继续执行。'] : []),
    ...(ops.some(op=>['list','create','update','move','update-project'].includes(op))?['--project ID_OR_NAME：项目 ID 或名称；任务操作用 none 表示未加入项目。']:[]),
    ...(ops.includes('projects')?['--search TEXT：按项目名称筛选，含已归档项目。']:[]),
    ...(ops.some(op=>['create','update'].includes(op)) ? ['--workflow ID_OR_NAME：选择当前工作流的精确 ID 或唯一名称。','--start：创建或修改保存成功后立即启动，与 App 保存并开始等价；失败保留任务 ID，请查询状态，勿重复提交。'] : []),
    ...(ops.some(op => ['terminate', 'delete'].includes(op)) ? ['--yes：显式确认终止执行或永久删除任务及本地交付记录；活跃任务须先 terminate。'] : []),
    ...guide.flags.filter(([flag]) => ['--help', '--json', '--session-file PATH', '--endpoint-file PATH'].includes(flag)).map(([flag, description]) => `${flag}：${description}`),
    ...(ops.some(op => ['create', 'update', 'message', 'reply', 'members','move','create-project','update-project'].includes(op)) ? ['--file PATH | -：JSON 对象文件；- 从 stdin 读取，最多1MiB；字段与示例见下方。'] : []),
    ...(ops.includes('timeline') ? ['--limit N：每页 1–100 条，默认 20。','--at ROW_ID | --before ROW_ID：定位指定记录，或读取更早记录。','--kind TYPES：按运行里程碑代码筛选，可用逗号分隔。','--runtime：包括已归一化的成员运行时活动。'] : []),
    ...(ops.includes('list') ? ['--search TEXT：任务名称不区分大小写包含匹配。', '--status STATUS：分组 active（进行中）、interrupted（错误中断），或精确状态 backlog（草稿）/planning/running/awaiting_human/review/awaiting_acceptance/paused/blocked/failed/done/cancelled。', '--workflow ID_OR_NAME：按工作流精确 ID 或唯一名称筛选（含任务冻结名称），与名称、状态组合后分页。', '--archived：仅查询已归档任务，默认只显示未归档。'] : []),
    ...(ops.some(op => ['list', 'timeline', 'collaboration', 'questions', 'artifacts'].includes(op)) ? ['--page N | --all：默认每页20项、最新在前（任务按最近更新，协作记录、待答问题与交付记录按时间）；--all 显式读取全部，不可与 --page 混用。'] : []),
    ...(ops.some(op => ['progress', 'timeline', 'collaboration', 'questions', 'artifacts', 'message', 'reply', 'terminate', 'members'].includes(op)) ? ['--run RUN_ID：可选，选择同一任务的指定执行；默认最新执行，输出回显所选 runId。'] : [])
  ];
  if(['plugins','mcps'].includes(group) && ops.includes('list')) return ['--online：查询公共市场。与 --search、--page 或 --all 组合使用。', '--usage all|unused：默认 all；unused 为未被当前员工或角色使用，与搜索组合后分页。', ...guide.flags.filter(([flag])=>['--help','--json','--search TEXT','--page N | --all','--session-file PATH','--endpoint-file PATH'].includes(flag)).map(([flag,description])=>`${flag}：${description}`)];
  return guide.flags.filter(([flag]) => {
    if(group==='notifications')return ['--help','--json','--session-file PATH','--endpoint-file PATH'].includes(flag) || flag.startsWith('--file') && ops.some(op => ['test','update'].includes(op));
    if(group==='storage')return flag==='--yes'&&ops.includes('update')||['--help','--json'].includes(flag)||flag.startsWith('--file')&&ops.includes('update')||flag.startsWith('--session-file')||flag.startsWith('--endpoint-file');
    if (flag.startsWith('--file')) return ops.some(op => ['create', 'update', 'import'].includes(op));
    if (flag === '--yes') return ops.some(op => ['delete', 'test', 'upgrade'].includes(op));
    if (flag.startsWith('--page') || flag.startsWith('--search')) return ops.includes('list') || (group === 'automations' && flag.startsWith('--page') && ops.includes('triggers'));
    if (flag.startsWith('--username')) return group === 'auth' && ops.includes('login');
    if (flag === '--password-stdin') return group === 'auth' && ops.includes('login');
    if (flag.startsWith('--executable')) return ops.includes('models');
    return true;
  }).map(([flag, description]) => {
    if (flag === '--yes' && group === 'storage') description = '确认切换目录并清除全部任务、运行历史和沟通会话。';
    else if (flag === '--yes' && ops.length === 1) description = ops[0] === 'delete'
      ? '显式确认删除该 ID 的配置；真实引用仍由服务校验，不自动解除引用或删除历史。'
      : '授权一次真实模型连接测试，可能消耗账号额度；不是业务交付。';
    return `${flag}：${description}`;
  }).concat(group === 'automations' && ops.some(op => ['list', 'triggers'].includes(op)) ? [ops.includes('list') ? '--status STATUS：启用状态 all/enabled/disabled。' : '--status STATUS：触发状态 all/running/planning/review/paused/awaiting_acceptance/completed/failed/cancelled/skipped。'] : []);
}
function help(data, columns, { schema = false } = {}) {
  if (data.group === 'usage' || data.usageOutput && data.operation === 'usage') {
    return [commandUsage(data.group,data.operation), ...Object.entries(data.query).map(([key,v]) => '--'+key+'  '+(v.description || v.enum.join(' | '))),
      data.usageOutput, '默认包含全部历史。认证与其他只读查询相同。'].join('\n');
  }
  if (!data.group) return [
    text(data.product.summary),
    section('命令目录', catalog.map(([name, summary]) => `  ${name.padEnd(catalogWidth)} ${summary}`).join('\n')),
    '查看具体操作参数：在命令后加 --help，例如 baton agents get --help。'
  ].join('\n\n');
  if (!data.operation && (!schema || data.group === 'auth')) return [
    `Baton CLI — ${data.group === 'auth' ? '管理员会话' : groups[data.group]}`,
    ...(data.group === 'auth' ? [] : [paragraph(data.description, columns)]),
    section('子命令', (data.group === 'auth' ? [
      ['login', '登录已有管理员账号'], ['status', '验证本 CLI 会话状态'], ['logout', '退出本 CLI 会话']
    ] : data.operations.map(op => [op, operationLabel(data.group, op)])).map(([op, description]) => `  ${op.padEnd(14)} ${description}`).join('\n')),
    `查看具体操作参数：在命令后加 --help，例如 baton ${data.group} ${data.group === 'auth' ? 'login' : ['storage','notifications'].includes(data.group)?'get':'list'} --help。`
  ].join('\n\n');
  if (data.group === 'auth') return [
    'Baton CLI — 管理员会话',
    section('用法', '  ' + commandUsage('auth', data.operation || 'status')),
    section('参数与前置条件', bullets([guide.transport, ...applicableFlags('auth', [data.operation || 'status'])], columns)),
    section('行为与会话', bullets([guide.auth[data.operation || 'status'], guide.auth.storage], columns)),
    ...(data.operation === 'login' ? [section('交互登录', '  baton auth login --username 你的用户名\n  回车后按提示输入密码，输入不回显；Ctrl+C 取消。'), section('脚本/AI模式（密码不放命令参数，变量由操作者安全提供）', '  printf "%s\\n" "$AF_LOGIN_PASSWORD" | baton auth login --username 你的用户名 --password-stdin\n  unset AF_LOGIN_PASSWORD')] : []),
    section('输出', paragraph(guide.output, columns, '  ')),
    section('退出码与恢复', bullets(Object.entries(guide.exitCodes).map(([code, value]) => `${code}：${value}`), columns)),
    section('安全边界', bullets(guide.limits, columns))
  ].join('\n\n');
  const ops = data.operation ? [data.operation] : data.operations;
  const writing = schema || ['update-memory','move','create-project','update-project','create', 'update', 'import', 'message', 'reply', 'members', 'read', 'retry', 'stop-discussion', 'stop-execution', 'retry-failed-node'].includes(data.operation);
  const notes = schema ? data.notes : writing
    ? data.notes.filter(note => !/^(delete |test )/.test(note))
    : data.notes.filter(note => note.startsWith(`${data.operation} `));
  const singleton = ['storage','notifications'].includes(data.group);
  const id = !singleton && ['get', 'update', 'delete', 'test', 'update-status', 'check-update', 'upgrade', 'start', 'progress', 'timeline', 'collaboration', 'questions',
    'message', 'reply', 'artifacts', 'trigger', 'triggers', 'members', 'tools', 'check-compatibility'].includes(data.operation);
  return [
    `Baton CLI — ${groups[data.group]}${data.operation ? ' / ' + data.operation : ''}`,
    paragraph(data.description, columns),
    ...(data.disclosure ? [paragraph(data.disclosure, columns)] : []),
    section('用法', ops.map(op => `  ${commandUsage(data.group, op)}${data.group !== 'tasks' && operationLabel(data.group, op) ? ' — ' + operationLabel(data.group, op) : ''}`).join('\n')),
    section('参数与前置条件', bullets([guide.transport, ...(id ? ['ID：必填精确资源ID，从本组 list/get 返回值获取；不能使用名称或路径。'] : []), ...applicableFlags(data.group, ops), '认证会话与客户端独立。用法未列的专用参数不可混用。'], columns)),
    ...(writing ? [section('输入模式', paragraph(data.inputMode, columns, '  ')), section('完整字段说明', fields(data.schema, columns).join('\n')), section('JSON 输入模板（替换占位 ID 后保存到 FILE.json）', JSON.stringify(data.example, null, 2).split('\n').map(line => '  ' + line).join('\n'))] : []),
    ...((data.group === 'tasks' ? data.notes : notes).length ? [section('行为、限制与更新语义', bullets(data.group === 'tasks' ? data.notes : notes, columns))] : []),
    section('回读与下一步', bullets([...(writing ? [data.readBeforeWrite] : []),
      data.group==='notifications' ? '回读偏好：baton notifications get' :
      data.group==='storage' ? (['usage','clean'].includes(data.operation) ? '回读用量：baton storage usage' : '重启后回读：baton storage get；确认工作根及业务目录与请求一致。')
        : `查看${groups[data.group]}：baton ${data.group} list；详情：baton ${data.group} get ID。`,
      `完整字段：baton schema ${data.group}；机器目录加 --json。配置保存不代表已执行，也不确认任何 Task 完成。`], columns)),
    section('输出', paragraph(guide.output, columns, '  ')),
    section('失败恢复', bullets(Object.entries(guide.exitCodes).map(([code, value]) => `${code}：${value}`), columns)),
    section('安全与非效果', bullets(data.safety, columns))
  ].join('\n\n');
}
function list(group, data, columns) {
  const count = value => Array.isArray(value) ? value.length : '—';
  const extra = {
    communications: [['类型',item=>item.kind],['未读',item=>item.unreadCount],['待回复',item=>item.pending]],
    automations: [['状态', item => item.enabled ? '已启用' : '已停用'], ['Cron', item => item.cron], ['时区', item => item.timeZone], ['下次执行', item => item.nextTriggerAt || '—']],
    tasks: [...(data.items.some(item=>item.projectId)?[['项目 ID', item=>item.projectId||'未加入']]:[]), ['工作流', item => item.workflow ? `${item.workflow.name || '未命名'} (${item.workflow.id})${(item.workflow.active||[]).map(n=>" · "+n.title+" "+n.status).join("")}` : '—'],
      ['状态', item => item.autoRetry ? `自动重试 ${item.autoRetry.attempt}/${item.autoRetry.limit} · ${item.autoRetry.nextRetryAt}` : item.status],
      ['成员数', item => item.memberCount], ['成员', item => item.members?.map(member => member.name || member.id).join('、') || '—']],
    agents: [['类型', item => item.kind], ['状态', item => item.status], ['角色', item => item.roleIds?.length ? item.roleIds.join('、') : '不绑定']],
    roles: [['提示词', item => (item.prompt || '').length > 60 ? item.prompt.slice(0, 60) + '…' : item.prompt || '—']],
    teams: [['状态', item => item.status]],
    runtimes: [['可用', item => item.installed === false ? '未安装' : item.enabled ? '是' : '否'], ['模型', item => item.model || 'CLI 默认'], ['思考等级', item => item.effort || 'CLI 默认']],
    workflows: [['节点数', item => count(item.nodes)]],
    plugins: [['Runtime',item=>(item.providers || []).map(provider=>runtimeLabel(provider)).join(' / ') || '暂无兼容 Runtime'],['组件', item => `Skill ${item.components?.skills || 0} / Agent ${item.components?.agents || 0} / Hook ${item.components?.hooks || 0}`]],
    mcps: [['说明', item => item.description]]
  }[group];
  const headings = ['ID', group === 'runtimes' ? 'Runtime' : '名称', ...extra.map(([heading]) => heading)];
  const rows = data.items.map(item => [item.id, item.name || item.title || runtimeLabel(item.provider), ...extra.map(([, read]) => read(item))].map(value => text(value ?? '—').replaceAll('\n', ' ↵ ')));
  const widths = headings.map((head, i) => rows.reduce((max, row) => Math.max(max, width(row[i])), width(head)));
  const body = rows.length ? widths.reduce((a, b) => a + b, 4) <= columns
    ? [headings, ...rows].map(row => row.map((cell, i) => cell + ' '.repeat(Math.max(0, widths[i] - width(cell)))).join('  ').trimEnd()).join('\n')
    : rows.map((row, index) => `${index + 1}. ${row[1]}\n${row.map((cell, i) => i === 1 ? null : `   ${headings[i]}：${cell}`).filter(Boolean).join('\n')}`).join('\n\n')
    : data.total ? '本页没有记录；请检查页码。' : group === 'tasks' ? '没有匹配的任务；请检查名称、状态、团队和归档条件。' : '没有匹配的配置；若使用了 --search，请检查或清除搜索条件。';
  return [
    `${groups[group]}列表`, body,
    `共 ${data.total} 项；本次展示 ${data.items.length} 项${data.page === null ? '（--all）' : `；第 ${data.page} / ${Math.max(1, Math.ceil(data.total / data.pageSize))} 页，每页 ${data.pageSize} 项`}。`,
    data.hasMore ? `下一页：${edition.cli} ${group} list --page ${data.page + 1}（若使用了 --search，请保留相同条件）。` : '当前页没有下一页；可用 --page 1 返回首页，或 --all 显式读取全部匹配项。',
    `完整详情：${edition.cli} ${group} get ID；搜索：${edition.cli} ${group} list --search TEXT；字段说明：${edition.cli} help ${group}。`,
    group === 'tasks' ? '进度：' + edition.cli + ' tasks progress 任务ID；协作：' + edition.cli + ' tasks collaboration 任务ID。任务完成以人类确认为准。' : '这里只显示配置摘要；存在配置不代表 Runtime/扩展已执行或任务已完成。'
  ].join('\n\n');
}
export function formatOutput(args, data, { columns = 100, help: isHelp = false } = {}) {
  columns = Math.max(40, Math.min(160, columns || 100));
  if (!args.length || ['help', 'schema'].includes(args[0]) || isHelp) return help(data, columns, { schema: args[0] === 'schema' }).replace(/\bbaton /g, edition.cli + ' ');
  const [group, operation] = args;
  if (group==='agents' && operation==='memories') {
    const title='有效记忆 '+data.total+' 条'+(data.page?' · '+data.page+'/'+data.totalPages:'');
    return [title,...data.items.map(row=>[
      text(row.id),text([({employee:'员工通用',task:'仅任务',communication:'仅沟通'})[row.scope],row.contextName,row.contextId,row.updatedAt,row.expiresAt && '到期 '+row.expiresAt].filter(Boolean).join(' · ')),
      paragraph(row.content,columns)
    ].join('\n'))].join('\n\n');
  }
  if (group==='agents' && operation==='update-memory') return (data.unchanged?'记忆未改变 ':'记忆已更新 ')+text(data.id);
  if (group==='agents' && operation==='delete-memory') return '记忆已删除 '+text(data.id);
  if (['plugins','mcps'].includes(group) && operation === 'list' && data.catalogRevision) {
    const entries = data.items.map(item => [item.name + ' · ' + item.kind, item.description,
      ...(group==='mcps'?[item.source.type==='stdio' ? "本机 · "+item.source.platform+(item.source.version?" · v"+item.source.version:"") : item.source.url]:[item.source.url + ' · ' + item.source.path, item.source.sha + ' · ' + item.license])].join('\n'));
    return [`公共市场 · 共 ${data.total} 项` + (data.page ? ` · 第 ${data.page}/${data.totalPages} 页` : ''),
      ...entries, `目录版本 ${data.catalogRevision}`,
      ...(group==='mcps' && data.items.some(item=>item.source.type==='stdio')?['本机服务须在文件中同时填写上述 catalogRevision。']:[]),
      '使用 ' + edition.cli + ' '+group+' import --file source.json 安装，文件填写 {"catalogId":"条目名"}。'].join('\n\n');
  }
  if (group === 'notifications') {
    return ['提醒间隔：'+(data.reminderHours ? data.reminderHours+' 小时' : '关闭'),'推送显示名称：'+(data.showNames ? '开启' : '关闭'),
      ...Object.entries(data.events).map(([type,value]) => type+'  Mac '+(value.desktop ? '开启' : '关闭')+'  手机 '+(value.push ? '开启' : '关闭'))].join('\n');
  }
  if (group === 'usage' || operation === 'usage' && group !== 'storage') {
    const line = row => {
      const tokens = row.totalTokens?.toLocaleString('zh-CN') ?? (row.calls === 0 ? '暂无调用' : row.recordedCalls ? '未提供' : '未记录');
      const cost = row.costUsd === null ? '未提供' : 'USD '+row.costUsd.toFixed(4);
      return tokens+' Token  费用 '+cost+'  费用覆盖 '+row.costCoverage.reported+'/'+row.calls;
    };
    return ['合计  '+line(data.totals),...Object.entries(data.groups).flatMap(([dimension,rows]) => [
      {agent:'按员工',model:'按模型',provider:'按 Provider',task:'按任务',round:'按轮次'}[dimension],
      ...rows.map(row => '  '+text([row.provider,row.label ?? '未记录',row.key !== row.label ? row.key : null].filter(Boolean).join(' / '))+'  '+line(row))
    ])].join('\n');
  }
  if (group === 'storage' && operation === 'usage') {
    const labels = {database:'业务数据库',history:'历史索引库',records:'执行记录总量',runs:'任务记录',communications:'沟通记录',
      'hidden-artifacts':'已隐藏的非交付产物快照',extensions:'插件与 MCP 安装副本',logs:'日志',browser:'桌面浏览器数据',
      'desktop-diagnostics':'桌面日志与崩溃转储','legacy-config':'旧版配置目录','legacy-run-files':'旧版执行记录目录'};
    return [`存储用量（字节）  ${data.computedAt}`,...data.items.map(item => {
      const name = labels[item.id] || '未识别目录';
      const facts = item.pageSize ? `  主文件 ${item.fileBytes}  WAL ${item.walBytes}  空闲页 ${item.freelistCount}/${item.pageCount} × ${item.pageSize}` : '';
      return `${name}${item.path ? ' '+text(item.path) : ''}  占用 ${item.bytes}  可回收 ${item.reclaimableBytes}${facts}`;
    })].join('\n');
  }
  if (group === 'storage' && operation === 'clean') return [`已释放 ${data.freedBytes} 字节（${data.target}）`, details(data.details, columns)].join('\n');
  if (operation === 'stop-discussion') return '已停止本轮讨论。\n' + details(data,columns);
  if (operation === 'stop-execution') return '本次执行已手动终止。\n' + details(data, columns);
  if (operation === 'list') return list(group, data, columns);
  if (group === 'tasks') {
    if (['projects','move','create-project','update-project'].includes(operation)) return details(data,columns);
    if (operation === 'artifacts') return details(data,columns);
    if (operation === 'timeline') {
      const lines = data.items.map(item => {
        const parties = [item.actorName, item.recipientName].filter(Boolean).join(' → ');
        const summary = item.summary !== item.title ? String(item.summary || '').split('\n')[0] : '';
        const visibility = item.kind === 'artifact' && item.workspaceVisible === false ? '当前文件不可见' : '';
        return text([item.timestamp, item.title, parties, summary, visibility, item.id].filter(Boolean).join('  '));
      });
      return [`任务时序图（本页 ${data.items.length} 条，最新在前）`, ...lines].join('\n');
    }
    const title = { pin:'任务已置顶', unpin:'已取消置顶', get: '任务详情', create: data.run ? '任务已创建并启动' : '任务草稿已保存（尚未启动）', update: data.run ? '任务修改已保存并启动' : '任务草稿修改已保存（尚未启动）', start: '任务执行已启动', terminate: '任务执行已终止（记录保留）', delete: '任务已删除', progress: '任务进度', collaboration: '协作记录（最新在前）', questions: '待答人类澄清', message: data.interactionOnly ? '答疑请求已提交' : data.resumed ? '消息已提交，任务已继续' : '协作指令已提交', reply: '澄清回答已提交', artifacts: '已接纳交付信息', pause:'任务已暂停',resume:'任务已继续', 'retry-now':'已请求立即重试','retry-failed-node':'已请求恢复所有仍失败的执行','retry-orchestration':'已请求恢复协调执行和所有仍失败的执行',archive:'任务已归档',unarchive:'任务已恢复归档',console:'控制台事件','console-content':'执行正文',files:'工作目录',file:'文件内容',download:'文件已下载',changes:'工作区变更',diff:'文件差异',attachment:'附件已下载',artifact:'交付快照' }[operation];
    const task = operation === 'get' ? data : data.task;
    const taskId = task?.id || data.taskId || data.run?.taskId || args[2];
    const commands = operation === 'delete' ? ['任务列表：' + edition.cli + ' tasks list'] : [
      ...(['create','update'].includes(operation) ? [`任务详情：${edition.cli} tasks get ${taskId}`, data.run ? `任务进度：${edition.cli} tasks progress ${taskId}` : `启动任务：${edition.cli} tasks start ${taskId}`] : []),
      ...(operation === 'get' ? [['workflow', 'workflows'], ['manager', 'agents']].filter(([key]) => task[key]?.id).map(([key, group]) => `${labels[key]}配置：${edition.cli} ${group} get ${task[key].id}`) : []),
      `执行进度：${edition.cli} tasks progress ${taskId}`,
      `协作记录：${edition.cli} tasks collaboration ${taskId}`,
      ...(operation === 'progress' ? [`澄清正文：${edition.cli} tasks questions ${taskId}${data.runId ? ` --run ${data.runId}` : ''}`, `交付信息：${edition.cli} tasks artifacts ${taskId}${data.runId ? ` --run ${data.runId}` : ''}`] : [])
    ];
    return [title, details(data, columns), section('按需查看', commands.map(command => '  ' + text(command)).join('\n'))].join('\n\n');
  }
  if(group==='runtimes' && ['update-status','check-update','upgrade'].includes(operation))
    return [operationLabel(group,operation),details(data,columns),'使用 ' + edition.cli + ' runtimes update-status ID 回读结果。'].join('\n');
  if(group==='communications')return ['沟通 · '+operation,details(data,columns)].join('\n\n');
  const title = group === 'auth' ? { login: 'CLI 登录成功', status: 'CLI 会话有效', logout: 'CLI 独立会话退出结果' }[operation]
    : { get: `${groups[group]}详情`, create: `已创建${groups[group]}配置`, update: `已更新${groups[group]}配置`, delete: `已删除${groups[group]}配置`, import: group==='mcps'?'MCP 安装结果':'插件安装结果', test: 'Runtime 连接测试通过', models: 'Provider 模型目录' }[operation];
  const next = group === 'auth' ? operation === 'logout' ? '仅撤销本 CLI 会话，不退出客户端、不停止任务。' : '默认复用客户端登录，未登录时使用独立 CLI 会话；私有会话文件切勿分享。下一步：' + edition.cli + ' runtimes list。'
    : `下一步：${edition.cli} ${group} list / get ID 回读；详细行为见 ${edition.cli} help ${group}。配置操作不代表 Task 已完成；连接与工具可用性须另外验证。`;
  const imported = (group === 'plugins' && operation === 'import') || (group === 'mcps' && ['create','import'].includes(operation));
  const warnings=imported && data.warnings?.length?`⚠️ ${data.warnings.length} 项组件未安装：\n`+data.warnings.map(item=>`${item.plugin} · ${item.component} · ${item.path}：${item.message}`).join('\n'):'';
  const receipt = imported && data.replacements ? `覆盖 ${data.replacements.length} 个已有版本；更新 ${data.employees?.length || 0} 位员工；历史配置保留。` : '';
  return [title, receipt, warnings, details(imported?Object.fromEntries(Object.entries(data).filter(([key])=>key!=='warnings')):data, columns), paragraph(next, columns)].filter(Boolean).join('\n\n');
}
export function formatError(error, exitCode, { columns = 100 } = {}) {
  return [`错误 [${text(error.code)}]：${text(error.message)}`, ...(error.status ? [`HTTP 状态：${error.status}`] : []), `处理建议：${text(error.hint)}`, `退出码：${exitCode}`, `查看参数：在命令后加 --help，例如 ${edition.cli} agents get --help；脚本需显式 --json。`].map(value => paragraph(value, columns)).join('\n');
}

Object.assign(labels,{acceptanceReport:'经理总结报告',managerAgentId:"本次经理员工ID",tools:"工具",inputSchema:"输入参数",outputSchema:"返回值定义",annotations:"工具属性",checkedAt:"读取时间",availableTotal:"服务工具总数"});
