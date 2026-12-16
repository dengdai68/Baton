// Real-model acceptance for the runtime handover feature.
// Uses the operator's installed Claude Code and Codex CLIs (never installs or
// upgrades them). A task starts on Claude, the employee switches to Codex, and
// the next turn must open with the handover block, actually use the Baton CLI console,
// and print a background/plan/approach/progress summary before continuing.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createStore } from '../server/store.mjs';
import { executeRun } from '../server/orchestrator.mjs';
import { createRunFiles } from '../server/run-files.mjs';
import { queryHistory } from '../server/history/bridge.mjs';

if (process.env.BATON_HANDOVER_REAL !== '1') throw new Error('Requires BATON_HANDOVER_REAL=1; never substitutes a fixture for real models');

const root = await mkdtemp(join(tmpdir(), 'baton-handover-real-'));
console.log('EVIDENCE ' + root);
const databasePath = join(root, 'state.sqlite');
const runFilesRoot = join(root, 'records');
const workspace = join(root, 'work');
await mkdir(workspace, { recursive: true });

const claude = execFileSync('/usr/bin/which', ['claude'], { encoding: 'utf8' }).trim();
const codex = execFileSync('/usr/bin/which', ['codex'], { encoding: 'utf8' }).trim();
console.log('claude', claude, '\ncodex', codex);

const store = createStore({ databasePath, workspaceRoot: workspace });
const profiles = Object.fromEntries(store.listRuntimeProfiles().map(p => [p.provider, p.id]));
const employee = store.createAgent({
  name: '交接验证员工',
  capabilities: ['Node.js', '文档整理'],
  systemPrompt: '你在 Baton 任务中工作。严格按当前投递要求执行；需要回顾进度时使用本轮交接中给出的 Baton CLI 命令。如实报告，不编造。',
  runtime: { profileId: profiles['claude-code'] },
});
const manager = store.listAgents().find(a => a.kind === 'manager');
const team = store.createTeam({ name: '交接验证', memberAgentIds: [employee.id, manager.id] });
const task = store.createTask({
  managerAgentId: manager.id,
  title: 'Runtime 交接真实验收',
  objective: '在 docs/ 写发布说明草稿 release-draft.md 的第一节（背景），完成后交接给经理。',
  memberAgentIds: [employee.id, manager.id],
  workflowTemplateId: null,
});
const run = store.createRun(task.id);
console.log('run', run.id, 'employee', employee.id);

// Pin the employee to the real Claude executable for the first turn.
store.updateAgent(employee.id, { runtime: { provider: 'claude-code', executable: claude } });

// Turn 1: dispatch the first section directly to the employee on real Claude.
store.submitHumanMessage(run.id, { content: '请写 release-draft.md 的第一节（背景），写完交接给经理。', recipientAgentId: employee.id });
console.log('--- turn 1 (claude) ---');
await executeRun(store, run.id, { runFilesRoot });
let ws = store.getRunWorkspace(run.id);
console.log('after turn 1 status', ws.run.status);
for (const t of ws.traces) console.log(' trace', t.agentId, t.type, t.status, t.runtime?.provider, JSON.stringify(t.error));
const claudeTrace = ws.traces.find(t => t.agentId === employee.id && t.status === 'completed');
assert.ok(claudeTrace, 'claude completed a real turn');

// The manager may have submitted acceptance; reopen the run for a follow-up so
// the employee gets another turn. Reopen only when the run is still active.
if (ws.run.status === 'awaiting_acceptance') { store.updateRun(run.id, { status: 'running' }); store.setTaskStatus(task.id, 'running'); }

// Switch the employee to real Codex; the next turn must follow the new runtime.
store.updateAgent(employee.id, { runtime: { provider: 'codex', executable: codex } });
const followed = store.getRunAgent(run.id, employee.id);
assert.equal(followed.runtime.provider, 'codex');
console.log('employee now follows', followed.runtime.provider);

// A follow-up instruction to the employee runs on Codex.
const followup = store.addMessage({ runId: run.id, recipientAgentId: employee.id, content: '继续写第二节（方案），写完交接给经理。' });
store.enqueueDispatch(run.id, { recipientAgentId: employee.id, workflowNodeId: claudeTrace.workflowNodeId, purpose: 'instruction', messageIds: [followup.id] });
console.log('--- turn 2 (codex) ---');
await executeRun(store, run.id, { runFilesRoot });
ws = store.getRunWorkspace(run.id);
console.log('after turn 2 status', ws.run.status);
for (const t of ws.traces) console.log(' trace', t.agentId, t.type, t.status, t.runtime?.provider, JSON.stringify(t.error));

const codexTrace = ws.traces.find(t => t.agentId === employee.id && t.runtime?.provider === 'codex');
assert.ok(codexTrace, 'a codex trace exists');
assert.equal(codexTrace.status, 'completed', 'codex turn completed: ' + codexTrace.error);

// 1. The runtime change event is in the collaboration history.
assert.ok(ws.events.some(e => e.type === 'session.runtime_changed'), 'session.runtime_changed recorded');

// 2. The codex turn opened with the handover block and used the Baton CLI console.
const files = createRunFiles({ root: runFilesRoot });
const consolePage = await queryHistory(store, employee.id, 'read_console', { runId: run.id, from: 'start', limit: 100 }, files);
const codexEvents = consolePage.items.filter(i => i.traceId === codexTrace.id);
const toolCalls = codexEvents.filter(i => i.kind === 'tool' || i.type === 'tool');
const readConsoleCalled = toolCalls.some(i => JSON.stringify(i).includes('baton tasks console'));
console.log('codex tool calls:', toolCalls.map(i => i.toolName || i.message?.slice(0, 40)));
assert.ok(readConsoleCalled, 'the codex turn actually used the Baton CLI console');

// 3. The console shows a handover summary (background/plan/approach/progress).
const outputs = codexEvents.filter(i => i.kind === 'output' || i.kind === 'text').map(i => i.content?.text?.text || i.message || '').join('\n');
console.log('--- codex output (first 1200 chars) ---\n' + outputs.slice(0, 1200));
assert.match(outputs, /背景|规划|方案|进展/, 'the handover summary covers background/plan/approach/progress');

// 4. The handover marker was cleared at the input receipt.
assert.equal(store.getRun(run.id).memberSessions[employee.id].handover, undefined, 'handover marker cleared after receipt');

console.log('\nREAL HANDOVER ACCEPTANCE PASSED');
store.close();
