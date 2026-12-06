// Only these quantities cross the runtime boundary. Native envelopes stay private.
export const tokenFields = ['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens', 'reasoningOutputTokens'];
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const dollars = n => Number.isFinite(n) && n >= 0 ? n : null;
const modelId = s => typeof s === 'string' && /^[\p{L}\p{N}][\p{L}\p{N}_./:@+#\[\],= -]{0,199}$/u.test(s) ? s : null;

// Build a public snapshot, retaining the distinction between zero and missing.
export function invocationUsage(provider, model, values = {}, cost) {
  const costUsd = provider === 'claude-code' ? dollars(cost) : null;
  return {provider, model:modelId(model), ...Object.fromEntries(tokenFields.map(k => [k,count(values[k])])),
    costUsd, costSource:costUsd === null ? 'unavailable' : 'provider'};
}

// Translate common snake-case counters without adding cache or reasoning twice.
function snake(u) {
  return {inputTokens:u.input_tokens, outputTokens:u.output_tokens, cachedInputTokens:u.cache_read_input_tokens ?? u.cached_input_tokens,
    cacheWriteInputTokens:u.cache_creation_input_tokens ?? u.cache_write_input_tokens, reasoningOutputTokens:u.output_tokens_details?.thinking_tokens ?? u.reasoning_output_tokens};
}

// Claude's result is authoritative even when several underlying models participated.
function claude(frame, model) {
  const details = Object.entries(frame.modelUsage || {}).filter(([id,u]) => modelId(id) && u && typeof u === 'object').map(([id,u]) =>
    invocationUsage('claude-code',id,{...u,cachedInputTokens:u.cacheReadInputTokens,cacheWriteInputTokens:u.cacheCreationInputTokens,reasoningOutputTokens:u.thinkingTokens},u.costUSD));
  const usage = invocationUsage('claude-code',details.length === 1 ? details[0].model : model,snake(frame.usage || {}),frame.total_cost_usd);
  if (details.length) usage.modelUsage = Object.fromEntries(details.map(row => [row.model,row]));
  return usage;
}

// A collector lives only for this process invocation. Each callback replaces its persisted snapshot.
export function nativeUsageCollector(runtime, publish) {
  const provider = runtime.provider;
  let model = runtime.model, retry = 0;
  const samples = new Map();
  // Replace cumulative counters, or combine the latest sample for each distinct native request.
  const sample = (values,id) => {
    const next = invocationUsage(provider,model,values);
    if (tokenFields.every(k => next[k] === null)) return;
    if (id !== undefined) {
      samples.set(id,{...next});
      for (const k of tokenFields) {
        const reported = [...samples.values()].map(row => row[k]).filter(n => n !== null);
        next[k] = reported.length ? reported.reduce((a,b) => a+b,0) : null;
      }
    }
    return publish(next);
  };
  return (frame,reportedModel) => {
    if (!publish) return;
    if (reportedModel) model = modelId(reportedModel) || model;
    const {type,usage:u,message,part,data} = frame;
    if ((type === 'system' && frame.subtype === 'init') || type === 'init') model = modelId(frame.model) || model;
    if (['claude-code','qwen'].includes(provider) && type === 'assistant' && message?.id && message.usage) {
      model = modelId(message.model) || model;
      return sample(snake(message.usage),message.id);
    }
    if (provider === 'claude-code' && type === 'result' && (u || frame.modelUsage || dollars(frame.total_cost_usd) !== null)) return publish(claude(frame,model));
    if (provider === 'codex' && type === 'turn.completed' && u) return sample(snake(u));
    if (provider === 'codex' && type === 'thread/tokenUsage/updated') {
      const {last,total} = frame.params.tokenUsage;
      // last describes a single model request. The thread counter identifies repeated notifications, including after resume.
      if (last && total) return sample(last,JSON.stringify(tokenFields.map(k => total[k]).concat(total.totalTokens)));
    }
    if (provider === 'gemini' && type === 'result' && frame.stats) {
      const s = frame.stats;
      const ids = Object.keys(s.models || {});
      if (ids.length === 1) model = ids[0];
      const usage = invocationUsage(provider,model,{...snake(s),cachedInputTokens:s.cached});
      if (count(s.total_tokens) !== null) usage.totalTokens = s.total_tokens;
      const details = Object.entries(s.models || {}).filter(([id,v]) => modelId(id) && v).map(([id,v]) => {
        const row = invocationUsage(provider,id,{...snake(v),cachedInputTokens:v.cached});
        if (count(v.total_tokens) !== null) row.totalTokens = v.total_tokens;
        return [id,row];
      });
      if (details.length) usage.modelUsage = Object.fromEntries(details);
      return publish(usage);
    }
    if (provider === 'qwen' && type === 'result' && u && !frame.parent_tool_use_id) return sample(snake(u));
    if (provider === 'cursor' && u && (type === 'result' || type === 'usage' && frame.model_call_id)) {
      return sample({...u,cachedInputTokens:u.cacheReadTokens,cacheWriteInputTokens:u.cacheWriteTokens,reasoningOutputTokens:u.reasoningTokens},type === 'result' ? undefined : frame.model_call_id);
    }
    if (provider === 'pi' && type === 'message_end' && message?.role === 'assistant' && message.usage) {
      const s = message.usage;
      model = modelId(message.model) || model;
      return sample({inputTokens:s.input,outputTokens:s.output,cachedInputTokens:s.cacheRead,cacheWriteInputTokens:s.cacheWrite},message.id ?? message.timestamp ?? Symbol());
    }
    if (provider === 'opencode' && type === 'step_finish' && part?.tokens) {
      const s = part.tokens;
      return sample({inputTokens:s.input,outputTokens:s.output,cachedInputTokens:s.cache?.read,cacheWriteInputTokens:s.cache?.write,
        reasoningOutputTokens:s.reasoning},part.id ?? part.messageID ?? Symbol());
    }
    if (provider === 'dsh' && type === 'llm/retry-started') retry++;
    if (provider === 'dsh' && ['assistant/attempt','assistant/message'].includes(type) && data) {
      const s = data.usage ?? data.stream?.findLast(row => row.type === 'chunk' && row.chunk?.type === 'usage')?.chunk.usage;
      if (s) return sample({...s,cachedInputTokens:s.cacheReadTokens,cacheWriteInputTokens:s.cacheWriteTokens},[data.turn,data.step,retry].join('/'));
    }
  };
}
