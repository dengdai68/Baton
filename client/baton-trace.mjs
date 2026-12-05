// Shared by adapters, Store read models and clients. A reference names an
// existing record in the Run or conversation being read, never a native ID.
export const BATON_TRACE_VERSION = 1;

export function traceRecordRef(source, id) {
  return { source, id };
}

export function traceMetadata(kind, source, id) {
  return { version: BATON_TRACE_VERSION, kind, ref: traceRecordRef(source, id) };
}

export const RUNTIME_TRACE_KINDS = Object.freeze([
  'runtime_session', 'runtime_status', 'runtime_output', 'runtime_thinking',
  'runtime_tool_started', 'runtime_tool_completed', 'runtime_tool_failed',
  'runtime_error', 'runtime_retry',
]);

export const RUNTIME_TRACE_PRESENTATIONS = Object.freeze([
  'system', 'output', 'assistant', 'text', 'thinking', 'tool', 'tool_result', 'error',
]);

// A native lifecycle frame can arrive without a body. Its reception proves
// neither an assistant utterance nor the successful completion of a Run.
export function runtimeTraceKind(event) {
  const data = event?.data;
  if (!data) return null;
  if (data.batonTrace) {
    const { version, kind } = data.batonTrace;
    return version === BATON_TRACE_VERSION && RUNTIME_TRACE_KINDS.includes(kind) ? kind : null;
  }
  if (data.auditVersion !== 2 || !RUNTIME_TRACE_PRESENTATIONS.includes(data.presentation)) return null;
  const type = data.providerEventType || event.providerEventType;
  if (data.subtype === 'api_retry') return 'runtime_retry';
  switch (data.presentation) {
    case 'tool_result': return data.status === 'failed' ? 'runtime_tool_failed' : 'runtime_tool_completed';
    case 'tool': return 'runtime_tool_started';
    case 'error': return 'runtime_error';
    case 'thinking': return 'runtime_thinking';
    case 'assistant':
    case 'text':
    case 'output': return data.contentRef || event.content?.fields?.text ? 'runtime_output' : 'runtime_status';
    default: return type === 'thread.started' || (type === 'system' && data.subtype === 'init') ? 'runtime_session' : 'runtime_status';
  }
}

export function runtimeTraceMetadata(event, source) {
  const kind = runtimeTraceKind(event);
  return kind && event.id ? traceMetadata(kind, source, event.id) : null;
}
