import { empty } from '../../client/contracts/schema.mjs';
import { timeRange, by } from '../../client/contracts/usage.mjs';

// Expose the documented CLI selectors for each usage endpoint.
export function usageHelp(path, query) {
  return {
    path, query, schema: empty, example: {}, inputMode: '只读查询，选项通过 URL 参数传入。',
    usageOutput: 'totals 与 groups 包含 Token 分类、totalTokens、costUsd 和 costCoverage（reported/total）。按单次调用汇总，缺少续接基线时该次用量未记录。未知数值为 null。'
  };
}

export const globalUsage = usageHelp('/api/usage', { ...timeRange, by });
