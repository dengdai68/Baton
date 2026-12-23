// Isolated real Claude Code → Codex acceptance. Do not substitute a provider fixture.
import assert from 'node:assert/strict';
import { rm, mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createStore } from '../server/store.mjs';
import { executeRun } from '../server/orchestrator.mjs';
import { randomUUID } from 'node:crypto';
import { runRuntime } from '../server/runtime/local-cli.mjs';

if (process.env.BATON_HANDOVER_REAL !== '1') throw new Error('Requires BATON_HANDOVER_REAL=1; never substitutes a fixture for real models');

const root = await mkdtemp(join(tmpdir(), 'baton-handover-real-'));
let store;
try {
  const databasePath = join(root, 'state.sqlite');
  const runFilesRoot = join(root, 'records');
  const workspace = join(root, 'work');
  await mkdir(workspace, { recursive: true });

  const claude = execFileSync('/usr/bin/which', ['claude'], { encoding: 'utf8' }).trim();
  const codex = execFileSync('/usr/bin/which', ['codex'], { encoding: 'utf8' }).trim();
  console.log('claude', claude, '\ncodex', codex);

  store = createStore({ databasePath, workspaceRoot: workspace });
  const profiles = Object.fromEntries(store.listRuntimeProfiles().map(p => [p.provider, p.id]));
  const employee = store.createAgent({
    name: '交接验证员工',
    capabilities: ['Node.js', '文档整理'],
    systemPrompt: '你在 Baton 任务中工作。严格按当前投递要求执行；根据本轮提供的历史直接继续。如实报告，不编造。',
    runtime: { profileId: profiles['claude-code'] },
  });
  const manager = store.createAgent({name:'交接验证经理',kind:'manager',systemPrompt:'按要求组织任务，员工提交后交给用户验收。',runtime:{profileId:profiles.codex}});
  store.updateAgent(manager.id, {runtime:{provider:'codex',executable:codex}});
  const code = randomUUID().slice(0,10);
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
  store.submitHumanMessage(run.id, { content: `请写 release-draft.md 的第一节（背景），写完交接给经理。记住校验码 ${code}，不要写入文件或第一轮回复。`, recipientAgentId: employee.id });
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
  const followup = store.addMessage({ runId: run.id, recipientAgentId: employee.id, content: '继续写第二节（方案），写完在回复中给出前一轮校验码并交接给经理。' });
  store.enqueueDispatch(run.id, { recipientAgentId: employee.id, workflowNodeId: claudeTrace.workflowNodeId, purpose: 'instruction', messageIds: [followup.id] });
  console.log('--- turn 2 (codex) ---');
  await executeRun(store, run.id, { runFilesRoot, invoke: input => {
    if (input.session?.handover) {
      assert.equal(input.session.resume, false);
      assert.ok(input.prompt.includes(code));
      assert.doesNotMatch(input.prompt, /baton tasks console/);
    }
    return runRuntime(input);
  } });
  ws = store.getRunWorkspace(run.id);
  console.log('after turn 2 status', ws.run.status);
  for (const t of ws.traces) console.log(' trace', t.agentId, t.type, t.status, t.runtime?.provider, JSON.stringify(t.error));

  const codexTrace = ws.traces.find(t => t.agentId === employee.id && t.runtime?.provider === 'codex');
  assert.ok(codexTrace, 'a codex trace exists');
  assert.equal(codexTrace.status, 'completed', 'codex turn completed: ' + codexTrace.error);

  // 1. The runtime change event is in the collaboration history.
  assert.ok(ws.events.some(e => e.type === 'session.runtime_changed'), 'session.runtime_changed recorded');

  assert.ok(ws.messages.some(row=>row.traceId === codexTrace.id && row.content.includes(code)), 'Codex recalled the previous code');
  assert.equal(store.getRun(run.id).memberSessions[employee.id].handover, undefined, 'handover marker cleared after receipt');
  console.log('REAL HANDOVER ACCEPTANCE PASSED');
} finally {
  store?.close();
  await rm(root, {recursive:true,force:true});
}
