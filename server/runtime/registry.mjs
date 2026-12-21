const active = new Map();
export const DEFAULT_IDLE_TIMEOUT_MS = 3_600_000;

// One deadline per invocation. Provider backoff is neither ordinary silence
// nor progress: the first retry replaces the idle timer until work resumes.
export function createInvocationWatchdog({ apiRetryTimeoutMs = 3_600_000, idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS }, expire, idleMessage) {
  let timer, retrying = false;
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
    retrying = false;
  };
  const arm = (ms, message) => {
    timer = setTimeout(() => expire(message), ms);
    timer.unref();
  };
  const progress = () => {
    stop();
    arm(idleTimeoutMs, idleMessage || `Provider 超过 ${Math.round(idleTimeoutMs / 1000)} 秒未产生可审计进展事件`);
  };
  return {
    progress, stop,
    touch() { if (!retrying) progress(); },
    retry() {
      if (retrying) return;
      stop();
      retrying = true;
      arm(apiRetryTimeoutMs, `Provider API 连续重试超过 ${Math.round(apiRetryTimeoutMs / 1000)} 秒，已停止本次调用，请处理错误后重试`);
    },
  };
}

export function registerExecution(key, execution, group = key) {
  if (active.has(key)) throw new Error("该执行会话已有本地 Agent 进程在执行");
  const entry = { execution, group };
  active.set(key, entry);
  return () => { if (active.get(key) === entry) active.delete(key); };
}

export function terminateExecution(runId, reason = "用户终止") {
  const entries = [...active.entries()].filter(([key, entry]) => key === runId || entry.group === runId);
  for (const [, entry] of entries) entry.execution.terminate(reason);
  return entries.length > 0;
}

export function hasActiveExecution(runId) {
  return active.has(runId) || [...active.values()].some(entry => entry.group === runId);
}
