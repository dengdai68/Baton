import { RUNTIME_IDS } from '../../client/runtime-providers.mjs';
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
  for (const field of ['selectedMcpCount', 'unavailableMcpCount']) {
    if (Number.isSafeInteger(input[field]) && input[field] >= 0) data[field] = input[field];
  }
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

// Optional protocol test stream at the adapter boundary. Never copy arbitrary
// keys, native IDs, text, tool arguments, paths, or secrets into a fixture.
export function recordRuntimeProtocol(provider, sink) {
  if (!RUNTIME_IDS.includes(provider)) throw Error('未知 Runtime');
  const handles = new Map();
  let seq = 0, closed = false;
  const write = frame => sink({v:1, provider, seq:seq++, ...frame});
  write({phase:'start'});
  return {
    event(event) {
      if (closed) return;
      const {auditEvent,sessionId} = separateRuntimeSession(event);
      const {presentation,status,subtype} = auditEvent.data;
      const data = {presentation,...(status && {status}),...(subtype && {subtype})};
      for (const field of ['sessionId','toolUseId','toolResultId','subagentId']) {
        const id = field === 'sessionId' ? sessionId : auditEvent.data[field];
        if (!id) continue;
        if (!handles.has(id)) handles.set(id,'handle_' + (handles.size + 1));
        data[field] = handles.get(id);
      }
      write({phase:'event',providerEventType:auditEvent.providerEventType,data});
    },
    finish(phase) {
      if (closed) return;
      if (!['completed','failed','stopped'].includes(phase)) throw Error('无效结束状态');
      closed = true; write({phase});
    }
  };
}

// Replay into the very same projection used by chats and task consoles.
// Reject a partial capture, mixed providers, reordered frames or late events.
export function replayRuntimeProtocol(frames, source = 'event') {
  const provider = frames[0]?.provider, events = [];
  if (!RUNTIME_IDS.includes(provider) || frames.length < 2) throw Error('记录不完整');
  for (const [i, frame] of frames.entries()) {
    if (frame.v !== 1 || frame.seq !== i || frame.provider !== provider ||
        !(i === 0 ? frame.phase === 'start' : i === frames.length-1 ?
          ['completed','failed','stopped'].includes(frame.phase) : frame.phase === 'event')) throw Error('事件归属或顺序无效');
    if (frame.phase !== 'event') continue;
    const {providerEventType,data} = frame;
    if (!eventTypes.has(providerEventType) || Object.entries(data).some(([key,value]) =>
      !['presentation','status','subtype'].includes(key) && (!['sessionId','toolUseId','toolResultId','subagentId'].includes(key) ||
      !/^handle_[1-9]\d*$/.test(value)))) throw Error('非法协议字段');
    events.push(separateRuntimeSession({providerEventType,data},{source}).auditEvent);
  }
  return {provider,events,status:frames.at(-1).phase};
}
