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

// Mark a current attempt before the first receipt, including old sessions whose opening counter is unknown.
export function openingUsage(runtime, session, resume) {
  const usage = {...invocationUsage(runtime.provider,runtime.model),scope:'invocation'};
  const cumulative = ['claude-code','qwen'].includes(runtime.provider) || (runtime.provider === 'codex' && !runtime.skillPaths?.length);
  if (cumulative && resume && session.usageBaseline === undefined) usage.baseline = 'missing';
  return usage;
}

// Translate common snake-case counters without adding cache or reasoning twice.
function snake(u) {
  return {inputTokens:u.input_tokens, outputTokens:u.output_tokens, cachedInputTokens:u.cache_read_input_tokens ?? u.cached_input_tokens,
    cacheWriteInputTokens:u.cache_creation_input_tokens ?? u.cache_write_input_tokens, reasoningOutputTokens:u.output_tokens_details?.thinking_tokens ?? u.reasoning_output_tokens};
}

// Sum only reported model counters, preserving a missing field when every model omits it.
function sumModels(rows) {
  const values = {};
  for (const row of rows) {
    for (const key of tokenFields) if (row[key] !== null) values[key] = (values[key] ?? 0) + row[key];
  }
  return values;
}

// Claude bills internal requests in modelUsage. result.usage omits those requests.
function claude(frame, model) {
  const rows = Object.entries(frame.modelUsage || {}).filter(([id,u]) => modelId(id) && u && typeof u === 'object').map(([id,u]) =>
    invocationUsage('claude-code',id,{...u,cachedInputTokens:u.cacheReadInputTokens,cacheWriteInputTokens:u.cacheCreationInputTokens,reasoningOutputTokens:u.thinkingTokens},u.costUSD));
  const usage = invocationUsage('claude-code',rows.length === 1 ? rows[0].model : model,sumModels(rows),frame.total_cost_usd);
  if (rows.length) usage.modelUsage = Object.fromEntries(rows.map(row => [row.model,row]));
  return usage;
}

// Subtract from the invocation's opening snapshot, including when a CLI repeats its final frame.
function cumulativeDelta(current, previous) {
  if (previous === undefined) return {...invocationUsage(current.provider,current.model),baseline:'missing'};
  const resetFields = [];
  // A new model starts at zero. A missing counter on an existing model has no known starting value.
  function difference(value, prior, key, prefix = '') {
    if (value === null || (prior && prior[key] == null)) return null;
    const start = prior?.[key] ?? 0;
    if (value >= start) return value - start;
    resetFields.push(prefix + key);
    return value;
  }
  // Keep USD from the top-level receipt separate from each model's own USD.
  function subtract(row, prior, prefix) {
    const values = Object.fromEntries(tokenFields.map(key => [key,difference(row[key],prior,key,prefix)]));
    return invocationUsage(row.provider,row.model,values,difference(row.costUsd,prior,'costUsd',prefix));
  }
  let usage;
  if (current.provider === 'claude-code') {
    const details = Object.entries(current.modelUsage || {}).map(([id,row]) => {
      const prior = previous?.modelUsage;
      if (previous && !prior) return [id,invocationUsage(row.provider,id)];
      return [id,subtract(row,prior && Object.hasOwn(prior,id) ? prior[id] : null,id + '.')];
    });
    usage = invocationUsage(current.provider,current.model,sumModels(details.map(([,row]) => row)),difference(current.costUsd,previous,'costUsd'));
    if (details.length) usage.modelUsage = Object.fromEntries(details);
  } else usage = subtract(current,previous,'');
  if (resetFields.length) Object.assign(usage,{baseline:'reset',resetFields});
  return usage;
}

// Carry previously reported fields and models across sparse receipts so their reappearance is never counted twice.
function nextBaseline(current, previous) {
  if (!previous) return current;
  const next = {...current};
  for (const key of [...tokenFields,'costUsd']) if (current[key] === null) next[key] = previous[key] ?? null;
  next.costSource = next.costUsd === null ? 'unavailable' : 'provider';
  if (previous.modelUsage) {
    next.modelUsage = {...previous.modelUsage,...current.modelUsage};
    for (const [id,row] of Object.entries(current.modelUsage || {})) {
      if (Object.hasOwn(previous.modelUsage,id)) next.modelUsage[id] = nextBaseline(row,previous.modelUsage[id]);
    }
  }
  return next;
}

// A collector belongs to one invocation. The second callback argument is private session accounting.
export function nativeUsageCollector(runtime, publish, session) {
  const provider = runtime.provider;
  let model = runtime.model, retry = 0;
  const samples = new Map();
  // Ignore empty results. A failed call without a receipt is carried by the next final counter.
  const cumulative = current => {
    const hasCost = current.costUsd !== null || Object.values(current.modelUsage || {}).some(row => row.costUsd !== null);
    if (!hasCost && tokenFields.every(key => current[key] === null)) return;
    const previous = session?.resume ? session.usageBaseline : null;
    return publish(cumulativeDelta(current,previous),nextBaseline(current,previous));
  };
  // Replace cumulative counters, or combine the latest sample for each distinct native request.
  const sample = (values,id,threadTotal) => {
    const next = invocationUsage(provider,model,values);
    if (tokenFields.every(k => next[k] === null)) return;
    if (id !== undefined) {
      samples.set(id,{...next});
      for (const k of tokenFields) {
        const reported = [...samples.values()].map(row => row[k]).filter(n => n !== null);
        next[k] = reported.length ? reported.reduce((a,b) => a+b,0) : null;
      }
    }
    return publish(next,threadTotal);
  };
  return (frame,reportedModel) => {
    if (!publish) return;
    if (reportedModel) model = modelId(reportedModel) || model;
    const {type,usage:u,message,part,data} = frame;
    if ((type === 'system' && frame.subtype === 'init') || type === 'init') model = modelId(frame.model) || model;
    if (['claude-code','qwen'].includes(provider) && type === 'assistant') model = modelId(message?.model) || model;
    if (provider==='muse' && frame.payload_type==='run.usage' && frame.stream?.kind==='session'){
      const rows=frame.payload?.models;
      if(Array.isArray(rows) && rows.length===1){
        const [s]=rows; model=modelId(s.model) || model;
        return sample({...snake(s),cachedInputTokens:s.cached_tokens,reasoningOutputTokens:s.reasoning_tokens});
      }
    }
    if (provider==='antigravity' && frame.event==='result' && frame.result?.usage) {
      const s=frame.result.usage;
      return sample({...snake(s),reasoningOutputTokens:s.thinking_tokens,cachedInputTokens:s.cache_read_tokens});
    }
    if ((provider==='trae' && type==='turn.completed' || ['grok','qoder'].includes(provider) && type==='result') && u) return sample(snake(u));
    if (provider === 'claude-code' && type === 'result') return cumulative(claude(frame,model));
    if (provider === 'codex' && type === 'turn.completed' && u) return cumulative(invocationUsage(provider,model,snake(u)));
    if (provider === 'codex' && type === 'thread/tokenUsage/updated') {
      const {last,total} = frame.params.tokenUsage;
      // last describes a single model request. The thread counter identifies repeated notifications, including after resume.
      if (last && total) {
        const id = JSON.stringify(tokenFields.map(k => total[k]).concat(total.totalTokens));
        // An older replay must not move the exec continuation point back after a newer response.
        if (!samples.has(id)) return sample(last,id,invocationUsage(provider,model,total));
      }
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
    if (provider === 'qwen' && type === 'result' && u && !frame.parent_tool_use_id) return cumulative(invocationUsage(provider,model,snake(u)));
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

export function combineUsage(base, receipt) {
  if (!base) return receipt;
  const merged = {...receipt};
  for (const key of [...tokenFields,'totalTokens','costUsd']) {
    if (base[key] != null || receipt[key] != null) merged[key] = (base[key] ?? 0) + (receipt[key] ?? 0);
  }
  if (base.modelUsage || receipt.modelUsage) {
    merged.modelUsage = {...base.modelUsage};
    for (const [id,row] of Object.entries(receipt.modelUsage || {})) merged.modelUsage[id] = combineUsage(merged.modelUsage[id],row);
  }
  return merged;
}

// Cursor and Gemini report per-process totals. Separate format-correction
// processes belong to one trace; later receipts must not overwrite earlier ones.
export function continuationUsage(runtime, publish) {
  let previous;
  let latest;
  return () => {
    previous = latest;
    return nativeUsageCollector(runtime, usage => {
      latest = combineUsage(previous,usage);
      return publish(latest);
    });
  };
}
