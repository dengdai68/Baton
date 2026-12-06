import { object, operation, str } from './schema.mjs';

export const timeRange = { from: str('ISO 开始时间（含）'), to: str('ISO 结束时间（不含）') };
export const by = { type: 'string', enum: ['agent','model','task','provider','round'] };
export const run = str('任务内 Run ID');
const iso = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.source;
const query = object({
  from: { ...timeRange.from, pattern: iso },
  to: { ...timeRange.to, pattern: iso },
  by: { ...by, description: '用量分组维度。' },
  period: { type: 'string', enum: ['today', '7d', '30d'], description: '本地日历时间范围。' }
});
export const usage = operation(undefined, query);
export const taskUsage = operation(undefined, object({ ...query.properties, run }));
