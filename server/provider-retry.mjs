export const PROVIDER_RETRY = Object.freeze({ limit: 3, delayMs: 180000 });

// Allocate the next retry of the same delivery, independently of total invocations.
export function nextProviderRetry(count = 0, delayMs = PROVIDER_RETRY.delayMs) {
  if (count >= PROVIDER_RETRY.limit) return null;
  return { attempt: count + 1, limit: PROVIDER_RETRY.limit, nextRetryAt: new Date(Date.now() + delayMs).toISOString() };
}

// Project due work from the persisted dispatch or chat delivery.
export function pendingProviderRetry(item) {
  const nextRetryAt = item.nextAttemptAt || (item.lastErrorKind === 'provider' && item.nextRetryAt);
  if (item.status !== 'queued' || !item.autoRetryCount || !nextRetryAt) return null;
  return { attempt: item.autoRetryCount, limit: PROVIDER_RETRY.limit, nextRetryAt };
}

// Store an unambiguous timestamp in immutable history, including the allocated attempt.
export function providerRetryMessage({ attempt, limit, nextRetryAt }) {
  return `Provider 暂时不可用，将于 ${nextRetryAt} 自动重试（第 ${attempt}/${limit} 次）`;
}

export const providerRetriesExhausted = `已用尽 ${PROVIDER_RETRY.limit} 次自动重试，请处理错误后手动重试。`;
