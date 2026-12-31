import { contracts } from '../client/contracts/index.mjs';
import { notifications } from './commands/notifications.mjs';
import { storage } from './commands/storage.mjs';
import { automations } from './commands/automations.mjs';
import { tasks, recoveryNote } from './commands/tasks.mjs';
import { runtimes } from './commands/runtimes.mjs';
import { agents } from './commands/agents.mjs';
import { roles } from './commands/roles.mjs';
import { teams } from './commands/teams.mjs';
import { workflows } from './commands/workflows.mjs';
import { plugins } from './commands/plugins.mjs';
import { mcps } from './commands/mcps.mjs';
import { communications } from './commands/communications.mjs';
import { guide } from './commands/guide.mjs';
import { globalUsage } from './commands/usage.mjs';

export { guide };
export const resources = {
  notifications, storage, automations, tasks, runtimes, agents,
  roles, teams, workflows, plugins, mcps, communications
};

// Resolve a help topic without authenticating or reading the local instance.
export function documentation(group, operation) {
  if (!group) return { ...guide, resources, usage: globalUsage };
  if (group === 'usage' && !operation) return { group, ...globalUsage };
  if (group === 'auth' && (!operation || Object.hasOwn(contracts.auth, operation))) {
    return { group, operation, ...guide.auth, output: guide.output, exitCodes: guide.exitCodes, safety: guide.limits };
  }
  const resource = resources[group];
  if (!Object.hasOwn(resources, group) || (operation && !resource.operations.includes(operation))) throw new Error('usage');
  const partial = operation === 'update' && ['agents', 'teams', 'roles', 'runtimes', 'automations', 'tasks'].includes(group);
  const input = resource.operationInputs?.[operation] || resource;
  return {
    group, ...(operation ? { operation } : {}), ...resource,
    ...(group === 'tasks' && ['retry-failed-node','retry-orchestration'].includes(operation)
      ? { notes: [recoveryNote, ...resource.notes] } : {}),
    ...(group === 'tasks' && operation === 'timeline'
      ? { notes: ['保留全部执行尝试与历史快照。文件快照的 workspaceVisible 表示该路径在当前文件中是否可见。泳道只展示变更路径的快照。', ...resource.notes] } : {}),
    ...(input.path ? { path: input.path } : {}),
    ...(input.query ? { query: input.query } : {}),
    ...(input.usageOutput ? { usageOutput: input.usageOutput } : {}),
    schema: { ...input.schema, ...(partial ? { required: contracts[group][operation].input.required } : {}) },
    example: input.example,
    inputMode: partial ? `partial patch（仅提交的字段更新${group === 'agents' ? '；runtime仅顶层合并' : ''}）` : input.inputMode || '完整对象；示例中的占位ID必须替换',
    readBeforeWrite: guide.readBeforeWrite, output: guide.output, safety: guide.limits
  };
}
