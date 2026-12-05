import { randomUUID } from 'node:crypto';
import { RUNTIME_TRACE_PRESENTATIONS, runtimeTraceKind, traceMetadata } from '../../client/baton-trace.mjs';

// Only accepted, normalized adapter fields can reach a durable event. Bodies
// and native session handles take separate paths at the Store/Run Files boundary.
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(value)
  && !/^(?:sk-|gh[pousr]_|github_pat_|AKIA[0-9A-Z]{16})/i.test(value);

// Legacy console diagnostics can still name these known wire notifications.
// An unrecognized native type is data from the provider, not a public label.
const eventTypes = new Set([
  'system','assistant','user','result','error','warning','thinking','tool','tool_progress','tool_use_summary',
  'thread.started','turn.started','turn.completed','turn.failed','item.started','item.completed',
  'instructions.synced','session_recovery','assistant.message','tool.started','tool.completed','provider.event','stderr','stdout',
  'turn_start','turn_end','agent_start','agent_end','agent_settled','message_start','message_update','message_end',
  'tool_execution_update','dsh.assistant','dsh.tool.call','dsh.tool.result','dsh.turn.end','dsh.subagent',
  'dsh.hook.invoked','dsh.hook.result','session','init','message','step_start','step_finish',
]);

export const instructionsSyncedMessage = '已向 Codex 原生会话写入更新后的应用指令。';

const summaries = {
  runtime_session: '成员会话已连接', runtime_status: 'Provider 执行状态',
  runtime_output: '模型回复', runtime_thinking: '公开思考',
  runtime_tool_started: '已请求本机工具', runtime_tool_completed: '本机工具已返回结果',
  runtime_tool_failed: '本机工具执行失败', runtime_error: 'Provider 执行错误',
  runtime_retry: 'Provider 正在重试请求',
};

export function separateRuntimeSession(event, { source = 'event' } = {}) {
  const input = event?.data || {};
  const data = { auditVersion: 2, presentation: RUNTIME_TRACE_PRESENTATIONS.includes(input.presentation) ? input.presentation : 'system' };
  for (const field of ['toolUseId', 'toolResultId', 'toolName', 'subagentId', 'hookEvent', 'decision']) {
    if (identifier(input[field]) || (field === 'toolName' && ['工具','本机工具'].includes(input[field]))) data[field] = input[field];
  }
  if (['init','api_retry','dsh_instructions_applied'].includes(input.subtype)) data.subtype = input.subtype;
  if (['running','completed','failed','started','stopped','cancelled'].includes(input.status)) data.status = input.status;
  for (const field of ['systemPromptApplied', 'historyToolsAvailable']) {
    if (typeof input[field] === 'boolean') data[field] = input[field];
  }
  if (['connected','unreported','unavailable'].includes(input.historyServerStatus)) data.historyServerStatus = input.historyServerStatus;
  if (Number.isSafeInteger(input.selectedMcpCount) && input.selectedMcpCount >= 0) data.selectedMcpCount = input.selectedMcpCount;
  if (Array.isArray(input.extensionIds)) data.extensionIds = input.extensionIds.filter(identifier);
  const providerEventType = eventTypes.has(event?.providerEventType) ? event.providerEventType : 'provider.event';
  const content = event?.content;
  const kind = runtimeTraceKind({ data, providerEventType, content });
  const recordId = (source === 'communicationEvent' ? 'chat_event_' : 'evt_') + randomUUID();
  data.batonTrace = traceMetadata(kind, source, recordId);
  return {
    sessionId: typeof input.sessionId === 'string' ? input.sessionId : null,
    content,
    auditEvent: { providerEventType, message: providerEventType === 'instructions.synced' ? instructionsSyncedMessage : summaries[kind], data },
  };
}
