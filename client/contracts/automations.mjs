import { str, object, operation } from './schema.mjs';
import { directory } from './queries.mjs';
import { task } from './tasks.mjs';
import { usage } from './usage.mjs';

const automation = object({
  ...task.properties,
  cron: str('五段 Cron：分 时 日 月 周，支持数字与 * , - /。'),
  enabled: { type: 'boolean', description: '默认 true；停用不终止已有执行。' }
}, [...task.required, 'cron']);

const triggerStatus = {
  type: 'string',
  enum: ['all', 'running', 'planning', 'review', 'paused', 'awaiting_acceptance', 'completed', 'failed', 'cancelled', 'skipped'],
  description: '触发记录状态。'
};

export const automations = {
  list: operation(undefined, object({
    ...directory.properties,
    status: { type: 'string', enum: ['all', 'enabled', 'disabled'], description: '自动化启用状态。' }
  })),
  get: operation(),
  create: operation(automation),
  update: operation({ ...automation, required: [], minProperties: 1 }),
  delete: operation(),
  trigger: operation(),
  triggers: operation(undefined, object({ ...directory.properties, status: triggerStatus })),
  usage
};
