// Compile the trusted, application-owned schema once per invocation. The SDK
// validator checks the decoded value without coercion or field injection.
import { continuationUsage } from './usage.mjs';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';

export function createResultValidator(schema) {
  const validate = new AjvJsonSchemaValidator().getValidator(schema);
  return (text) => {
    if (typeof text !== 'string') return '请提交 JSON 文本。';
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      return '最终回复必须是单个有效 JSON 值，不能带 Markdown 围栏或说明文字。';
    }
    const result = validate(value);
    if (result.valid) return null;
    return (result.errorMessage || '结果不符合本轮 JSON Schema。').slice(0, 640);
  };
}

// Only a completed response can enter format correction. A failed correction
// must never be retried as the original business request by the orchestrator.
export async function runWithResultValidation(input, invoke) {
  if (!input.outputSchema) return invoke(input);
  const validate = createResultValidator(input.outputSchema);
  const nextUsage =
    input.onUsage && ['gemini', 'cursor'].includes(input.runtime?.provider)
      ? continuationUsage(input.runtime, input.onUsage)
      : null;
  let attempts = 0;
  let terminalReview;
  let sessionId;
  async function reserveCorrection(issue, source) {
    if (!issue || attempts >= 2 || input.canStart?.() === false) return null;
    attempts++;
    await input.onEvent?.({
      providerEventType: 'response.correction',
      message: '已请求模型修正最终回复格式',
      data: { auditVersion: 2, presentation: 'system', attempt: attempts, source }
    });
    return (
      '只纠正上一条最终回复的 JSON 格式。保留已完成工作的结果，不再调用工具或重复执行工作。校验错误：' + issue
    );
  }
  const onEvent = (event) => {
    if (event.providerEventType === 'thread.started') sessionId = event.data.sessionId;
    return input.onEvent?.(event);
  };
  let turn = {
    ...input,
    onEvent,
    requestFormatCorrection: (text, source) => input.onClarificationSaved?.() ? null : reserveCorrection(validate(text), source),
    reviewTerminalResult(text) {
      terminalReview = { text, issue: validate(text) };
    }
  };
  for (;;) {
    let result;
    try {
      if (nextUsage) turn.observeUsage = nextUsage();
      result = await invoke(turn);
    } catch (error) {
      if (!attempts || error.name === 'RuntimeCancelledError') throw error;
      throw Object.assign(new Error('原会话的格式纠正未完成。', { cause: error }), { retryable: false });
    }
    if (input.onClarificationSaved?.()) return result;
    const reviewed = terminalReview !== undefined && terminalReview.text === result.finalText;
    const issue = reviewed ? terminalReview.issue : validate(result.finalText);
    if (!issue) return result;
    const prompt = sessionId && (await reserveCorrection(issue, reviewed ? 'sessionEnd' : 'adapter'));
    if (!prompt)
      throw Object.assign(new Error('最终回复未通过 JSON Schema 校验：' + issue), { retryable: false });
    terminalReview = undefined;
    turn = {
      ...input,
      onEvent,
      formatCorrection: true,
      onPrompt: undefined,
      session: { ...input.session, sessionId, resume: true },
      prompt
    };
  }
}
