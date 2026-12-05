import test from 'node:test';
import assert from 'node:assert/strict';
import { traceMetadata, runtimeTraceKind, runtimeTraceMetadata } from '../client/baton-trace.mjs';
import { classifyEvent } from '../client/console-projections.mjs';
import { separateRuntimeSession } from '../server/runtime/trace-event.mjs';
import { executionContent } from '../server/runtime/local-cli.mjs';

test('Baton trace records keep source references distinct from native session handles and private content', () => {
  const body = executionContent({ text: 'ordinary output PRIVATE_PROMPT', input: { password: 'PRIVATE_VALUE' } }, 'PRIVATE_PROMPT');
  const event = {
    providerEventType: 'UNTRUSTED_TYPE', message: 'PRIVATE_SUMMARY', raw: { secret: 'PRIVATE_ENVELOPE' },
    data: { auditVersion: 2, sessionId: 'PRIVATE_SESSION', presentation: 'output', accessToken: 'PRIVATE_TOKEN',
      toolName: 'sk-toolcredential123456', prompt: 'PRIVATE_PROMPT', batonTrace: { kind: 'dispatch' } }, content: body,
  };
  for (const source of ['event','communicationEvent']) {
    const { sessionId, content, auditEvent } = separateRuntimeSession(event, { source });
    assert.equal(sessionId, 'PRIVATE_SESSION');
    assert.equal(content, body);
    assert.doesNotMatch(JSON.stringify(content), /PRIVATE_PROMPT|PRIVATE_VALUE/);
    assert.doesNotMatch(JSON.stringify(auditEvent), /PRIVATE|UNTRUSTED_TYPE|toolcredential|dispatch/);
    const meta = auditEvent.data.batonTrace;
    assert.deepEqual(meta, traceMetadata('runtime_output', source, meta.ref.id));
    assert.equal(auditEvent.providerEventType, 'provider.event');
    assert.equal(classifyEvent({ type: 'runtime.event', data: auditEvent.data }), 'output');
  }
});

test('older audited events project the same execution kinds without rewriting stored facts', () => {
  for (const [presentation, detail, kind] of [
    ['system', { providerEventType: 'thread.started' }, 'runtime_session'],
    ['system', { providerEventType: 'system', subtype: 'init' }, 'runtime_session'],
    ['system', {}, 'runtime_status'],
    ['output', {}, 'runtime_status'],
    ['output', { contentRef: {} }, 'runtime_output'],
    ['text', { contentRef: {} }, 'runtime_output'],
    ['thinking', {}, 'runtime_thinking'],
    ['tool', {}, 'runtime_tool_started'],
    ['tool_result', { status: 'completed' }, 'runtime_tool_completed'],
    ['tool_result', { status: 'failed' }, 'runtime_tool_failed'],
    ['error', {}, 'runtime_error'],
    ['error', { subtype: 'api_retry' }, 'runtime_retry'],
  ]) {
    const event = { id: 'evt-example', data: { auditVersion: 2, presentation, ...detail } };
    assert.equal(runtimeTraceKind(event), kind);
    assert.deepEqual(runtimeTraceMetadata(event,'event'), traceMetadata(kind,'event',event.id));
    assert.equal(event.data.batonTrace, undefined);
  }
  assert.equal(runtimeTraceKind({ data: { auditVersion: 1, presentation: 'tool' } }), null);
  assert.equal(runtimeTraceKind({ data: { auditVersion: 2, presentation: 'invented' } }), null);
  assert.equal(runtimeTraceKind({ data: { batonTrace: { version: 2, kind: 'runtime_error' }, presentation: 'tool', auditVersion: 2 } }), null);
});
