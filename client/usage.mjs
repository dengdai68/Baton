import {$t,intlLocale} from './i18n.mjs';

// Keep native counters available, while including only disjoint categories in the displayed total.
export function usageTokens(u) {
  if (!u) return null;
  if (Number.isFinite(u.totalTokens)) return u.totalTokens;
  const parts = [u.inputTokens,u.outputTokens];
  if (['claude-code','dsh','cursor','opencode','pi'].includes(u.provider)) parts.push(u.cachedInputTokens,u.cacheWriteInputTokens);
  if (u.provider === 'opencode') parts.push(u.reasoningOutputTokens);
  const counts = parts.filter(Number.isFinite);
  return counts.length ? counts.reduce((a,b) => a+b,0) : null;
}

// Older resumed receipts for these providers have no reliable invocation boundary.
export function missingUsageBaseline(row, sessionMode) {
  return row?.baseline === 'missing' || (sessionMode === 'resume' && !row?.scope && ['claude-code','codex','qwen'].includes(row?.provider));
}

// Format a single snapshot or an aggregate in the active interface language.
export function usageSummary(row, sessionMode) {
  if (row?.calls === 0) return $t("暂无调用");
  if (!row || row.recordedCalls === 0 || missingUsageBaseline(row,sessionMode)) return $t("未记录");
  const locale = intlLocale();
  const tokens = 'totalTokens' in row ? row.totalTokens : usageTokens(row);
  const cost = row.costUsd == null ? $t("费用未提供")
    : new Intl.NumberFormat(locale,{style:'currency',currency:'USD',currencyDisplay:'code',minimumFractionDigits:4,maximumFractionDigits:4}).format(row.costUsd);
  const quantity = tokens == null ? $t("Token 未提供") : $t("{0} Token",[tokens.toLocaleString(locale)]);
  const parts = [quantity,cost];
  const coverage = row.costCoverage;
  if (coverage && coverage.reported < coverage.total) parts.push($t("部分调用未提供费用（{0}/{1} 已报告）",
    [coverage.reported.toLocaleString(locale),coverage.total.toLocaleString(locale)]));
  return parts.join(' · ');
}
