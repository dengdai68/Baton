import { tasks } from '../client/contracts/tasks.mjs';
import { validateInput } from '../client/contracts/validate.mjs';
import { BATON_TRACE_VERSION, RUNTIME_TRACE_KINDS, RUNTIME_TRACE_PRESENTATIONS, runtimeTraceKind, traceMetadata } from '../client/baton-trace.mjs';
import { collaborationRecords } from '../client/console-projections.mjs';

const milestones = {
  'run.paused': '任务暂停', 'run.blocked': '任务阻塞', 'run.resumed': '任务继续', 'run.failed': '执行失败',
  'run.cancelled': '任务终止', 'run.awaiting_acceptance': '提交验收', 'run.completed': '任务完成',
  'run.recovered': '中断恢复', 'run.retry_requested': '恢复失败投递', 'run.orchestration_retry_requested': '恢复协调执行',
  'run.acceptance_reopened': '重新协作',
};
const runtimeTitles = {
  runtime_session:'成员会话', runtime_status:'运行状态', runtime_output:'模型输出', runtime_thinking:'公开思考',
  runtime_tool_started:'工具开始', runtime_tool_completed:'工具结束', runtime_tool_failed:'工具失败',
  runtime_error:'运行错误', runtime_retry:'运行重试',
};
/** Normalize optional Store cursors, then resolve milestone codes using the current timeline projection. */
export function timelineQuery({ before = null, at = null, limit = 30, kind = null, runtime = false } = {}) {
  const query = { limit, runtime, ...(before !== null && { before }), ...(at !== null && { at }), ...(kind !== null && { kind }) };
  const issue = validateInput(query, tasks.timeline.query, 'query');
  if (issue) throw Error(issue.message);
  if (before && at) throw Error('时序图游标无效');
  const filterTypes = kind === null ? null : kind.split(',').map(value => value.replace(/^run_/, 'run.'));
  if (filterTypes?.some(type => !Object.hasOwn(milestones, type))) throw new Error('时序图运行里程碑筛选无效');
  return { before, at, limit, filterTypes, milestoneTypes:Object.keys(milestones), runtime,
    runtimeVersion:BATON_TRACE_VERSION, runtimeKinds:RUNTIME_TRACE_KINDS, runtimePresentations:RUNTIME_TRACE_PRESENTATIONS };
}

function messageFact(record, message) {
  const deliveries = record.deliveries.map(delivery => ({
    dispatchId:delivery.dispatchId, recipientAgentId:delivery.recipientAgentId, workflowNodeId:delivery.workflowNodeId,
    purposeCode:delivery.purposeCode, sourceMessageId:delivery.sourceMessageId, currentStatusCode:delivery.currentStatusCode,
    createdAt:delivery.createdAt, sourceQueuedAt:delivery.sourceQueuedAt, updatedAt:delivery.updatedAt, attempts:delivery.attempts, executionTraceId:delivery.executionTraceId,
    ...(delivery.autoRetry && {autoRetry:delivery.autoRetry}),
    history:delivery.history.filter(item => item.category === 'attempt').map(item => ({
      traceId:item.traceId, startedAt:item.timestamp, endedAt:item.endedAt, status:item.status,
    })),
  }));
  return {
    kind:record.interactionKind, title:record.title, actorId:message.sender.id, actorName:message.sender.name,
    ...(message.recipient.type === 'agents' && {recipients:message.recipient.members}),
    recipientId:message.recipient.type === 'agents' ? null : record.recipientAgentId || (message.recipient.type === 'team' ? null : message.recipient.id), recipientName:record.to,
    messageId:message.id, replyToMessageId:record.replyToMessageId, answerMessageId:record.answerMessageId,
    ...(record.replyProgress && {replyProgress:record.replyProgress}),
    messageKind:message.kind, status:record.statusCode, canReply:record.canReply, traceId:message.traceId,
    startMessageId:message.startMessageId, workflowNodeId:message.workflowNodeId, summary:record.content, deliveries,
  };
}

export function timelineRows(keys, run, workspace, get) {
  const records = new Map((workspace ? collaborationRecords(workspace) : []).map(item => [item.id, item]));
  const people = new Map((run.participants || []).map(person => [person.id, person.name]));
  const human = run.participants?.find(person => person.type === 'human');
  return keys.map(row => {
    const value = get(row.collection, row.id);
    const source = { runs:'run', events:'event', messages:'message', traces:'trace', artifacts:'artifact' }[row.collection];
    let fact;
    if (source === 'message') {
      fact = messageFact(records.get(value.id), value);
    } else if (source === 'trace') {
      const started = row.key.startsWith('trace_started:');
      fact = { kind:started ? 'trace_started' : 'trace_ended', title:started ? '执行开始' : '执行结束',
        actorId:value.agentId, traceId:value.id, startMessageId:value.inputMessageId, workflowNodeId:value.workflowNodeId,
        dispatchId:value.dispatchId || null, status:started ? 'running' : value.status, startedAt:value.startedAt, endedAt:value.endedAt };
    } else if (source === 'artifact') {
      fact = { kind:'artifact', title:value.deleted ? '文件删除快照' : '文件快照', actorId:value.ownerAgentId, traceId:value.traceId,
        artifactId:value.id, name:value.name, version:value.version, mediaType:value.mediaType || null,
        deleted:Boolean(value.deleted), summary:value.name };
    } else if (source === 'run') {
      fact = { kind:'run_started', title:'任务开始', actorId:'baton', recipientId:run.manager?.id };
    } else {
      const isRuntime = value.type === 'runtime.event';
      const kind = isRuntime ? runtimeTraceKind(value) : value.type.replace('.', '_');
      const title = isRuntime ? runtimeTitles[kind] : milestones[value.type];
      fact = { kind, title, actorId:value.actor?.id || 'baton', actorName:value.actor?.name,
        traceId:value.data?.traceId || value.data?.acceptanceRequest?.traceId || null };
      if (['run.blocked','run.paused'].includes(value.type)) fact.summary = value.data?.reason;
      if (value.type === 'run.awaiting_acceptance') {
        fact.actorId = run.manager?.id || fact.actorId;
        fact.actorName = people.get(fact.actorId);
        fact.recipientId = human?.id || null;
        if (!human) fact.title = '本轮交付完成';
      }
    }
    const trace = fact.traceId ? get('traces', fact.traceId) : null;
    const actorId = fact.actorId || null, recipientId = fact.recipientId || null;
    return {
      id:row.key, timestamp:row.timestamp, messageId:null, replyToMessageId:null, answerMessageId:null,
      traceId:null, artifactId:null, ...fact, actorId, recipientId,
      actorName:fact.actorName || people.get(actorId) || (actorId === 'baton' ? 'Baton' : actorId),
      recipientName:fact.recipientName || people.get(recipientId) || recipientId,
      startMessageId:fact.startMessageId || (trace?.runId === run.id ? trace.inputMessageId : null) || null,
      summary:typeof fact.summary === 'string' && fact.summary ? fact.summary : fact.title,
      batonTrace:traceMetadata(fact.kind,source,row.id),
    };
  });
}
