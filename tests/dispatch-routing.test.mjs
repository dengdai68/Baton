import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCatalogFixtureStore, createFixtureStore, freezeHistoricalRepository } from "./fixture-store.mjs";
import { createSqlitePersistence } from "../server/persistence.mjs";
import { collaborationRecords } from "../client/console-projections.mjs";
import { createRunFiles } from "../server/run-files.mjs";
import { executeRun, managerOutputSchema, normalizeManagerOutput, requestHumanIntervention, scheduleManagerFollowup } from "../server/orchestrator.mjs";

test('unaddressed task messages route to the frozen manager while terminal runs remain inquiry-only', () => {
  for (const status of ['running', 'paused', 'completed', 'cancelled', 'awaiting_acceptance']) {
    const store = createFixtureStore();
    try {
      const run = store.createRun(store.listTasks()[0].id);
      if (['completed', 'awaiting_acceptance'].includes(status)) {
        store.updateRun(run.id, { status: 'running' }); store.updateRun(run.id, { status: 'review' }); store.updateRun(run.id, { status: 'awaiting_acceptance' });
        if (status === 'completed') store.confirmRunCompletion(run.id);
      } else store.updateRun(run.id, { status });
      for (const extra of [{}, { recipientAgentId: null }]) {
        const sent = store.submitHumanMessage(run.id, { content: '请说明当前结果', ...extra });
        assert.equal(sent.message.recipient.id, run.manager.id);
        const delivery = store.listDispatches(run.id).find(item => item.sourceMessageId === sent.message.id);
        const inquiry = ['paused', 'completed', 'failed', 'cancelled', 'awaiting_acceptance'].includes(status);
        assert.equal(sent.interactionOnly, inquiry);
        assert.equal(delivery.recipientAgentId, run.manager.id);
        assert.equal(delivery.purpose, inquiry ? 'inquiry' : 'manager');
        assert.equal(store.getRun(run.id).status, status);
      }
      const before = store.snapshot();
      assert.throws(() => store.submitHumanMessage(run.id, { content: '错误接收人', recipientAgentId: 'foreign-member' }), /不属于当前 Run/);
      assert.deepEqual(store.snapshot(), before);
    } finally { store.close(); }
  }
});

test('dispatch provenance is same-Run metadata and does not deliver or consume the source message', () => {
  const store = createFixtureStore();
  try {
    const task = store.listTasks()[0], run = store.createRun(task.id);
    store.updateRun(run.id, { status: 'running' }); store.setTaskStatus(task.id, 'running');
    const message = store.addMessage({ runId: run.id, sender: { type: 'agent', id: run.manager.id, name: run.manager.name }, kind: 'manager_decision', content: '请分析需求' });
    scheduleManagerFollowup(store, run.id, { id: 'source-delivery', recipientAgentId: run.manager.id }, { nextNodeId: 'requirements', nextAgentId: 'agent_analyst', rationale: '交给需求分析' }, message.id);
    const delivery = store.listDispatches(run.id)[0];
    const directed = store.getRunMessage(run.id, delivery.sourceMessageId);
    assert.equal(directed.content, message.content); assert.equal(directed.recipient.id, 'agent_analyst'); assert.deepEqual(delivery.messageIds, [directed.id]);
    assert.equal(store.getRunWorkspace(run.id).messages.find(item => item.id === message.id).recipient.type, 'team');
    assert.ok(store.memberInputMessages(delivery.id).some(item => item.id === message.id));
    const otherTask = store.createTask({managerAgentId:'system_project_manager', title: "其他任务", objective: "来源隔离", memberAgentIds: task.memberAgentIds, workflowTemplateId: task.workflowTemplateId, workspacePath: task.workspacePath });
    const other = store.createRun(otherTask.id);
    const foreign = store.addMessage({ runId: other.id, content: '另一执行的消息' });
    for (const sourceMessageId of [foreign.id, 'missing']) assert.throws(() => store.enqueueDispatch(run.id, { recipientAgentId: 'agent_tester', workflowNodeId: 'testing', purpose: 'node', sourceMessageId }), /来源消息不属于 Run/);
    const human = store.submitHumanMessage(run.id, { recipientAgentId: 'agent_tester', content: '补充测试要求' });
    assert.equal(store.listDispatches(run.id).find(item => item.messageIds.includes(human.message.id)).sourceMessageId, human.message.id);
    const claimed = store.claimDispatch(run.id);
    const question = store.askQuestion(claimed.id, { audience: 'agent', recipientAgentId: 'agent_engineer', question: '请核对实现边界' });
    assert.equal(store.listDispatches(run.id).find(item => item.parentDispatchId === claimed.id).sourceMessageId, question.id);
    store.pauseRun(run.id);
    assert.ok(store.getRunWorkspace(run.id, { summary: true }).events.some(item => item.type === 'run.paused'));
  } finally { store.close(); }
});

test('automatic retries preserve failure history and consumed inputs are not replayed after a failed turn', async t => {
  const root = await mkdtemp(join(tmpdir(), 'af-retry-receipt-'));
  t.after(() => rm(root, { recursive:true, force:true }));
  const executable=join(root,'provider.mjs'), capture=join(root,'inputs.jsonl');
  await writeFile(executable, `#!/usr/bin/env node
import {appendFileSync} from 'node:fs';
appendFileSync(${JSON.stringify(capture)},JSON.stringify(process.argv.at(-1))+'\\n');
console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'I received this assignment.'}]}}));
console.error('API Error: 503 temporarily unavailable');
process.exitCode=1;
`, {mode:0o700});
  const store=createCatalogFixtureStore({workspaceRoot:join(root,'work')}); t.after(()=>store.close());
  store.updateAgent('agent_analyst',{runtime:{provider:'claude-code',executable}});
  const task=store.createTask({managerAgentId:'system_project_manager',title:'续接验证',objective:'OBJECTIVE_ONCE',memberAgentIds: store.listTeams()[0].memberAgentIds,workflowTemplateId:'software_delivery'});
  const run=store.createRun(task.id); store.updateRun(run.id,{status:'running'});store.setTaskStatus(task.id,'running');
  const message=store.addMessage({runId:run.id,recipientAgentId:'agent_analyst',content:'ASSIGNMENT_ONCE'});
  const delivery=store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'node',messageIds:[message.id]});
  await executeRun(store,run.id,{runFilesRoot:join(root,'audit'),autoRetryDelayMs:0});
  const inputs=(await readFile(capture,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(inputs.length,4);
  assert.match(inputs[0],/OBJECTIVE_ONCE|ASSIGNMENT_ONCE/);
  for(const input of inputs.slice(1))assert.doesNotMatch(input,/OBJECTIVE_ONCE|ASSIGNMENT_ONCE|职责交付定义/);
  const final=store.getDispatch(delivery.id);
  assert.equal(final.status,'cancelled');assert.equal(final.attempts,4);assert.equal(final.nextRetryAt,null);
  assert.match(final.lastError,/API Error: 503 temporarily unavailable/);
  assert.equal(store.getRun(run.id).status,'failed');
  await executeRun(store,run.id,{runFilesRoot:join(root,'audit')});
  assert.equal(store.getDispatch(delivery.id).attempts,4);
  store.retryFailedNode(run.id, "requirements");
  const recovered = store.getDispatch(delivery.id);
  assert.equal(recovered.autoRetryCount, 0);
  t.diagnostic(`4 invocations, ${inputs.slice(1).length} retries without replay; node recovery restored the allowance`);
});


test('switching an employee to a codex fixture mid-task starts a new session whose first input is the handover block', async t => {
  const root = await mkdtemp(join(tmpdir(), 'af-runtime-switch-'));
  t.after(() => rm(root, { recursive:true, force:true }));
  const claude = join(root, 'claude.mjs'), codex = join(root, 'codex.mjs'), capture = join(root, 'inputs.jsonl');
  const worker = join(root, 'worker.done');
  await writeFile(claude, `#!/usr/bin/env node
import {appendFileSync,existsSync,writeFileSync,readFileSync} from 'node:fs';
const input=process.argv.at(-1),system=readFileSync(process.argv[process.argv.indexOf('--append-system-prompt-file')+1],'utf8');
appendFileSync(${JSON.stringify(capture)},JSON.stringify({runtime:'claude',system, input})+String.fromCharCode(10));
if(input.includes('HANDOFF_MARKER') && !existsSync(${JSON.stringify(worker)})){writeFileSync(${JSON.stringify(worker)},'1');console.log(JSON.stringify({type:'result',is_error:false,result:'HANDOFF_MARKER done by claude'}));}
else console.log(JSON.stringify({type:'result',is_error:false,result:'claude ok'}));
`, {mode:0o700});
  await writeFile(codex, `#!/usr/bin/env node
import {appendFileSync,readFileSync} from 'node:fs';
const args=process.argv.slice(2);
if(args.includes('features')){console.log('skip_host_skill_discovery stable false');process.exit(0);}
if(args.includes('mcp')&&args.includes('list')){console.log('[]');process.exit(0);}
const input=args.at(-1),system=(args.find(a=>a.startsWith('developer_instructions='))||'').slice('developer_instructions='.length);
appendFileSync(${JSON.stringify(capture)},JSON.stringify({runtime:'codex',system:JSON.parse(system),input})+String.fromCharCode(10));
const text=JSON.stringify({summary:'codex ok'});
process.stdout.write(JSON.stringify({type:'thread.started',thread_id:'0199a213-81c0-7800-8aa1-bbab2a035a53'})+String.fromCharCode(10));
process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}})+String.fromCharCode(10));
process.stdout.write(JSON.stringify({type:'turn.completed'})+String.fromCharCode(10));
`, {mode:0o700});
  const store=createCatalogFixtureStore({workspaceRoot:join(root,'work')}); t.after(()=>store.close());
  store.updateAgent('agent_analyst',{runtime:{provider:'claude-code',executable:claude}});
  const task=store.createTask({managerAgentId:'system_project_manager',title:'Runtime 切换',objective:'OBJECTIVE_SWITCH',memberAgentIds:store.listTeams()[0].memberAgentIds,workflowTemplateId:'software_delivery'});
  const run=store.createRun(task.id); store.updateRun(run.id,{status:'running'});store.setTaskStatus(task.id,'running');
  const message=store.addMessage({runId:run.id,recipientAgentId:'agent_analyst',content:'HANDOFF_MARKER'});
  store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'node',messageIds:[message.id]});
  await executeRun(store,run.id,{runFilesRoot:join(root,'audit')});
  // The first turn finished; now the employee moves to a Codex fixture and a follow-up is dispatched.
  store.updateAgent('agent_analyst',{runtime:{provider:'codex',executable:codex}});
  store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'instruction'});
  await executeRun(store,run.id,{runFilesRoot:join(root,'audit')});
  const inputs=(await readFile(capture,'utf8')).trim().split('\n').map(JSON.parse);
  const codexInputs=inputs.filter(row=>row.runtime==='codex');
  assert.equal(codexInputs.length,1,'one codex turn');
  assert.match(codexInputs[0].input,/^【Runtime 交接】\nRuntime 已从 Claude Code 切换为 Codex/,'the new session starts with the handover block');
  assert.doesNotMatch(codexInputs[0].input,/baton tasks console /);
  assert.match(codexInputs[0].input,/task_created.*OBJECTIVE_SWITCH[\s\S]*HANDOFF_MARKER/);
  assert.equal(codexInputs[0].system,inputs[0].system,'system instructions are byte-identical across the switch');
  assert.equal(store.getRun(run.id).memberSessions.agent_analyst.handover,undefined,'the receipt cleared the marker');
  const workspace=store.getRunWorkspace(run.id);
  assert.ok(workspace.events.some(item=>item.type==='session.runtime_changed'));
  const codexTrace=workspace.traces.find(item=>item.agentId==='agent_analyst'&&item.runtime?.provider==='codex');
  assert.ok(codexTrace,'the trace records the codex runtime');
});

test('native init and provider errors do not acknowledge unconsumed member input', async t => {
  const root=await mkdtemp(join(tmpdir(),'af-unconsumed-native-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const executable=join(root,'provider.mjs'),capture=join(root,'inputs.jsonl');
  await writeFile(executable,`#!/usr/bin/env node
import {appendFileSync} from 'node:fs';
let text='';for await(const chunk of process.stdin)text+=chunk;appendFileSync(${JSON.stringify(capture)},JSON.stringify(text)+'\\n');
console.log(JSON.stringify({type:'system',subtype:'init',session_id:'native_unconsumed_12345'}));
console.log(JSON.stringify({type:'result',subtype:'error_during_execution',error:{message:'Authentication required: not logged in'}}));process.exitCode=1;
`,{mode:0o700});
  const store=createCatalogFixtureStore({workspaceRoot:join(root,'work')});t.after(()=>store.close());
  const employee=store.createAgent({name:'Unconsumed native input',runtime:{provider:'qwen',executable}});
  const task=store.createTask({title:'Native receipt',objective:'OBJECTIVE_NOT_CONSUMED',memberAgentIds:[employee.id],managerAgentId:employee.id});
  const run=store.createRun(task.id);store.updateRun(run.id,{status:'running'});store.setTaskStatus(task.id,'running');
  for(let attempt=0;attempt<2;attempt++){await executeRun(store,run.id,{runFilesRoot:join(root,'audit')});if(!attempt)store.retryFailedOrchestration(run.id);}
  const inputs=(await readFile(capture,'utf8')).trim().split('\n').map(JSON.parse);assert.equal(inputs.length,2);for(const input of inputs)assert.match(input,/OBJECTIVE_NOT_CONSUMED/);
});

test('a failed native turn without a confirmed session retains the complete assignment for retry',async t=>{
 const root=await mkdtemp(join(tmpdir(),'af-unconfirmed-input-'));t.after(()=>rm(root,{recursive:true,force:true}));const capture=join(root,'inputs.jsonl'),executable=join(root,'provider');
 await writeFile(executable,`#!/usr/bin/env node
import{appendFileSync}from'node:fs';const args=process.argv.slice(2);appendFileSync(${JSON.stringify(capture)},JSON.stringify(args[args.indexOf('-p')+1])+'\\n');console.log(JSON.stringify({role:'assistant',content:'The model started, but no native terminal session hint arrived.'}));console.error('API Error: 503 temporarily unavailable');process.exitCode=1;
`,{mode:0o700});
 const store=createCatalogFixtureStore({workspaceRoot:join(root,'work')});t.after(()=>store.close());const agent=store.createAgent({name:'Unconfirmed Kimi',runtime:{provider:'kimi',executable}}),task=store.createTask({title:'Native input receipt',objective:'KEEP_FULL_OBJECTIVE_UNTIL_SESSION_CONFIRMED',memberAgentIds:[agent.id],managerAgentId:agent.id}),run=store.createRun(task.id);store.updateRun(run.id,{status:'running'});store.setTaskStatus(task.id,'running');
 for(let i=0;i<2;i++){await executeRun(store,run.id,{runFilesRoot:join(root,'audit')});if(!i)store.retryScheduledDispatches(run.id);}
 const inputs=(await readFile(capture,'utf8')).trim().split('\n').map(JSON.parse);assert.equal(inputs.length,2);for(const input of inputs)assert.match(input,/KEEP_FULL_OBJECTIVE_UNTIL_SESSION_CONFIRMED/);
});

test("an unanswered human question blocks every queued dispatch through messages, retry, pause and resume", () => {
  const store = createFixtureStore();
  const run = store.createRun(store.listTasks()[0].id);
  store.updateRun(run.id, { status: "running" }); store.setTaskStatus(run.taskId, "running");
  const parent = store.enqueueDispatch(run.id, { recipientAgentId: "agent_analyst", workflowNodeId: "requirements", purpose: "node", messageIds: [] });
  assert.equal(store.claimDispatch(run.id).id, parent.id);
  const question = store.askQuestion(parent.id, { audience: "human", question: "请确认范围", questionType: "scope", routingReason: "需人类决定", consideredMemberIds: ["agent_analyst"] }, "trace_fixture");
  assert.equal(store.getRun(run.id).status, "awaiting_human");
  assert.throws(() => store.submitHumanMessage(run.id, { content: "这是新指令，不是答复" }), /澄清/);
  assert.throws(() => store.submitHumanMessage(run.id, { recipientAgentId: "agent_tester", content: "请先测试" }), /澄清/);
  assert.equal(store.getRun(run.id).status, "awaiting_human");
  assert.equal(store.claimDispatch(run.id), null);
  assert.equal(store.getRunRecoveryPlan(run.id).shouldExecute, false);
  assert.throws(() => store.answerQuestion(run.id, "missing", "答复", { type: "human", id: "human_operator" }), /待回答问题/);
  assert.throws(() => store.answerQuestion(run.id, question.id, "答复", { type: "agent", id: "agent_analyst" }), /待回答问题/);
  assert.throws(() => store.answerQuestion(run.id, question.id, " ", { type: "human", id: "human_operator" }), /消息内容/);
  store.pauseRun(run.id); store.resumeRun(run.id);
  assert.equal(store.getRun(run.id).status, "awaiting_human");
  assert.equal(store.claimDispatch(run.id), null);
  const answer = store.answerQuestion(run.id, question.id, "确认范围", { type: "human", id: "human_operator", name: "你" });
  assert.equal(answer.replyToMessageId, question.id);
  assert.equal(store.getRun(run.id).status, "running");
  assert.equal(store.claimDispatch(run.id).id, parent.id);
  assert.throws(() => store.answerQuestion(run.id, question.id, "重复", { type: "human", id: "human_operator" }), /待回答问题/);
  assert.ok(!store.getRunWorkspace(run.id).messages.some((item) => item.content === "这是新指令，不是答复"));
});

test('a malformed consultation inside managerDecision cannot request human acceptance', () => {
  const store=createFixtureStore();
  try {
    const run=store.createRun(store.listTasks()[0].id);store.updateRun(run.id,{status:'running'});
    assert.throws(()=>scheduleManagerFollowup(store,run.id,{traceIds:[]},{nextNodeId:null,nextAgentId:null,type:'consultation',question:'请确认',audience:'human'}),/coordination\.consultation/);
    assert.equal(store.getRun(run.id).status,'running');
    assert.equal(store.getRun(run.id).acceptanceRequest ?? null,null);
  } finally {store.close();}
});

test("public Run messages reach the next real subprocess without waking background recipients", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "af-team-context-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executable = join(root, "provider.mjs"), capture = join(root, "prompt.txt");
  await writeFile(executable, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
const userPrompt = process.argv.at(-1) || "";
const instructionFlag = process.argv.indexOf("--append-system-prompt-file");
const systemPrompt = instructionFlag < 0 ? "" : (await import("node:fs")).readFileSync(process.argv[instructionFlag+1],"utf8");
const prompt = "[应用系统指令]" + String.fromCharCode(10) + systemPrompt + String.fromCharCode(10,10) + "[本轮输入]" + String.fromCharCode(10) + userPrompt;
writeFileSync(${JSON.stringify(capture)}, prompt);
const config = JSON.parse((await import('node:fs')).readFileSync(process.argv.at(process.argv.lastIndexOf('--mcp-config')+1),'utf8'));
const {request} = await import('node:http');
await new Promise((resolve,reject)=>{
  const req=request({socketPath:config.mcpServers.baton_interaction.env.BATON_HISTORY_SOCKET,path:'/query',method:'POST'},res=>{res.resume();res.once('end',()=>res.statusCode===200?resolve():reject(Error('ask_user failed')));});
  req.on('error',reject);req.end(JSON.stringify({tool:'ask_user',args:{questions:[{question:'确认下一步',reason:'需人类确认'}]}}));
});
const result = { summary: 'This late report must not be accepted.' };
console.log(JSON.stringify({ type: "result", result: JSON.stringify(result) }));
`);
  await chmod(executable, 0o755);
  const store = createCatalogFixtureStore({ workspaceRoot: join(root, "workspaces") });
  store.updateAgent("agent_analyst", { runtime: { provider: "claude-code", executable } });
  const workflow = store.createWorkflowTemplate({ name: "共享消息验证", nodes: [{ id: "requirements", title: "需求", staffingGuidance: "需求成员", artifactPaths: ["docs/requirements/"], dependsOn: [] }] });
  const task = store.createTask({managerAgentId:'system_project_manager', title: "团队共享", objective: "验证下一成员上下文", memberAgentIds: store.listTeams()[0].memberAgentIds, workflowTemplateId: workflow.id, nodeAssignments: { requirements: "agent_analyst" }, managerRuntime: { provider: "claude-code", executable } });
  const run = store.createRun(task.id);
  store.updateRun(run.id, { status: "running" }); store.setTaskStatus(task.id, "running");
  const shared = store.addMessage({ runId: run.id, sender: { type: "agent", id: run.manager.id, name: run.manager.name }, content: "TEAM_SHARED_SENTINEL", kind: "manager_decision" });
  store.addMessage({ runId: run.id, sender: { type: "agent", id: run.manager.id, name: run.manager.name }, recipientAgentId: "agent_tester", content: "DIRECTED_TESTER_SENTINEL", kind: "instruction" });
  assert.equal(store.listDispatches(run.id).length, 0, "broadcast creates no deliveries");
  store.enqueueDispatch(run.id, { recipientAgentId: "agent_analyst", workflowNodeId: "requirements", purpose: "node", messageIds: [], dedupeKey: "next-real-work" });
  await executeRun(store, run.id, { runFilesRoot: join(root, "audit") });
  const prompt = await (await import("node:fs/promises")).readFile(capture, "utf8");
  assert.match(prompt, /TEAM_SHARED_SENTINEL/);
  assert.match(prompt, /DIRECTED_TESTER_SENTINEL/);
  assert.equal(store.getRunWorkspace(run.id).traces.filter((trace) => trace.agentId === "agent_tester").length, 0);
  assert.equal(store.getRun(run.id).status, "awaiting_human");
  assert.equal(store.getRunWorkspace(run.id).messages.find((message) => message.id === shared.id).recipient.type, "team");
});

test("persistent restart and multiple unanswered questions retain the gate until each exact human answer", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "af-multi-human-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = join(root, "state.sqlite");
  const store = createFixtureStore({ databasePath });
  const run = store.createRun(store.listTasks()[0].id);
  store.updateRun(run.id, { status: "running" }); store.setTaskStatus(run.taskId, "running");
  const parent = store.enqueueDispatch(run.id, { recipientAgentId: "agent_analyst", workflowNodeId: "requirements", purpose: "node", messageIds: [] });
  store.claimDispatch(run.id);
  const first = store.askQuestion(parent.id, { audience: "human", question: "第一问", questionType: "scope", routingReason: "待人类", consideredMemberIds: ["agent_analyst"] }, "trace_first");
  assert.throws(()=>store.submitHumanMessage(run.id, { content: "这只是普通消息", recipientAgentId: run.manager.id }), /澄清/);
  const snapshot = store.snapshot(); store.close();
  const second = { ...first, id: "message_second_question", conversationId: "conversation_second", content: "第二问", sender: { type: "agent", id: "agent_tester", name: "测试" } };
  snapshot.messages.push(second);
  snapshot.dispatches.push({ ...snapshot.dispatches.find((item) => item.id === parent.id), id: "dispatch_second_question", recipientAgentId: "agent_tester", workflowNodeId: "testing", messageIds: [second.id], status: "waiting", waitingMessageId: second.id });
  const persistence = createSqlitePersistence(databasePath); persistence.save(snapshot); persistence.close();
  const restored = createFixtureStore({ databasePath });
  assert.equal(restored.getRunRecoveryPlan(run.id).shouldExecute, false);
  assert.equal(restored.pendingQuestions(run.id).length, 2);
  restored.answerQuestion(run.id, first.id, "第一答", { type: "human", id: "human_operator", name: "你" });
  assert.equal(restored.getRun(run.id).status, "awaiting_human");
  assert.equal(restored.claimDispatch(run.id), null);
  restored.answerQuestion(run.id, second.id, "第二答", { type: "human", id: "human_operator", name: "你" });
  assert.equal(restored.getRun(run.id).status, "running");
  assert.equal(restored.pendingQuestions(run.id).length, 0);
  assert.ok(restored.getRunWorkspace(run.id).messages.some((item) => item.id === first.id));
  restored.close();
});

// P1: a direct @ instruction must never be silently bound to nodes[0] when the
// addressed member has no assigned node (empty or partial nodeAssignments). It
// goes to the manager for formal dispatch; the @ intent stays on the message.
// P3 scope note (human ruling message_mvj08do9_1u0): retry backoff only stops
// blocking NON-TERMINAL handoff/review scheduling; completion eligibility
// (canCompleteRun/confirmRunCompletion/archiveTask) stays strict — every
// dispatch must be done or legitimately cancelled before completion.

test("direct @ to an unassigned member directly reaches that employee", () => {
  const store = createCatalogFixtureStore();
  const task = store.createTask({managerAgentId:'system_project_manager', title: "Unassigned fixture", objective: "Routing without nodeAssignments", workspacePath: mkdtempSync(join(tmpdir(), "af-routing-unassigned-")), memberAgentIds: store.listTeams()[0].memberAgentIds, workflowTemplateId: "software_delivery" });
  assert.deepEqual(task.nodeAssignments, {});
  const run = store.createRun(task.id);
  store.updateRun(run.id, { status: "running" }); store.setTaskStatus(run.taskId, "running");
  const firstNode = task.workflowSnapshot.nodes[0];

  // A non-test-role member (no role-name hardcoding) and the test-role member
  // behave identically: no instruction dispatch, one manager dispatch each.
  for (const recipientId of ["agent_engineer", "agent_tester"]) {
    const sent = store.submitHumanMessage(run.id, { recipientAgentId: recipientId, content: "@成员 请直接验证交付" });
    const dispatches = store.listDispatches(run.id).filter((item) => item.messageIds.includes(sent.message.id));
    assert.equal(dispatches.length, 1);
    assert.equal(dispatches[0].purpose, "instruction");
    assert.equal(dispatches[0].recipientAgentId, recipientId);
    assert.equal(sent.message.recipient.id, recipientId, "original @ intent stays visible on the message");
    assert.equal(sent.message.kind, "instruction");
  }
  // requestHumanIntervention follows the same rule.
  const message = store.addMessage({ runId: run.id, recipientAgentId: "agent_designer", content: "@成员 请复核", kind: "instruction" });
  requestHumanIntervention(store, run.id, message.id);
  const followup = store.listDispatches(run.id).filter((item) => item.messageIds.includes(message.id));
  assert.equal(followup.length, 1);
  assert.equal(followup[0].purpose, "instruction");
  assert.equal(followup[0].recipientAgentId, "agent_designer");
});

test("manager recipient without any assigned node never throws and binds as a manager dispatch (regression ①)", () => {
  const store = createCatalogFixtureStore();
  const task = store.createTask({managerAgentId:'system_project_manager', title: "Manager recipient fixture", objective: "Manager routing without nodeAssignments", workspacePath: mkdtempSync(join(tmpdir(), "af-routing-manager-")), memberAgentIds: store.listTeams()[0].memberAgentIds, workflowTemplateId: "software_delivery" });
  assert.deepEqual(task.nodeAssignments, {});
  const run = store.createRun(task.id);
  store.updateRun(run.id, { status: "running" }); store.setTaskStatus(run.taskId, "running");
  // Human message addressed to the manager (submitHumanMessage path).
  const sent = store.submitHumanMessage(run.id, { recipientAgentId: run.manager.id, content: "请安排下一步" });
  const viaSubmit = store.listDispatches(run.id).find((item) => item.messageIds.includes(sent.message.id));
  assert.equal(viaSubmit.purpose, "manager");
  assert.equal(viaSubmit.recipientAgentId, run.manager.id);
  assert.equal(viaSubmit.workflowNodeId, task.workflowSnapshot.nodes[0].id, "manager deliveries use the conventional first node; they open no Artifact boundary");
  // requestHumanIntervention path previously threw TypeError: ownNode.id (human QA exit 1).
  const message = store.addMessage({ runId: run.id, recipientAgentId: run.manager.id, content: "请重新安排", kind: "instruction" });
  requestHumanIntervention(store, run.id, message.id);
  const viaIntervention = store.listDispatches(run.id).find((item) => item.messageIds.includes(message.id));
  assert.equal(viaIntervention.purpose, "manager");
  assert.equal(viaIntervention.recipientAgentId, run.manager.id);
});

test("direct @ follows actual dispatch responsibility, not static Task assignments", () => {
  const store = createFixtureStore();
  const run = store.createRun(store.listTasks()[0].id);
  store.updateRun(run.id, { status: "running" }); store.setTaskStatus(run.taskId, "running");
  for (const [recipientAgentId, workflowNodeId] of [["agent_tester", "testing"], ["agent_analyst", "requirements"]]) {
    const item = store.enqueueDispatch(run.id, { recipientAgentId, workflowNodeId, purpose: "node" });
    store.claimDispatch(run.id); store.completeDispatch(item.id);
  }
  const sent = store.submitHumanMessage(run.id, { recipientAgentId: "agent_tester", content: "@成员 请验证" });
  const dispatch = store.listDispatches(run.id).find((item) => item.messageIds.includes(sent.message.id));
  assert.equal(dispatch.purpose, "instruction");
  assert.equal(dispatch.recipientAgentId, "agent_tester");
  assert.equal(dispatch.workflowNodeId, "testing", "assigned node binding is preserved");
  const intervention = store.addMessage({ runId: run.id, recipientAgentId: "agent_analyst", content: "@成员 请补充", kind: "instruction" });
  requestHumanIntervention(store, run.id, intervention.id);
  const followup = store.listDispatches(run.id).find((item) => item.messageIds.includes(intervention.id));
  assert.equal(followup.purpose, "instruction");
  assert.equal(followup.workflowNodeId, "requirements");
  // Messages to the manager stay manager dispatches.
  const toManager = store.submitHumanMessage(run.id, { content: "请安排下一步", recipientAgentId: run.manager.id });
  assert.equal(store.listDispatches(run.id).find((item) => item.messageIds.includes(toManager.message.id)).purpose, "manager");
});

test("read-only inquiries still reach an unassigned member directly without opening any Artifact boundary", () => {
  const store = createCatalogFixtureStore();
  const task = store.createTask({managerAgentId:'system_project_manager', title: "Inquiry fixture", objective: "Inquiry routing", workspacePath: mkdtempSync(join(tmpdir(), "af-routing-inquiry-")), memberAgentIds: store.listTeams()[0].memberAgentIds, workflowTemplateId: "software_delivery" });
  const run = store.createRun(task.id);
  store.pauseRun(run.id);
  const sent = store.submitHumanMessage(run.id, { recipientAgentId: "agent_engineer", content: "只读咨询：目前的取舍是什么？" });
  assert.equal(sent.interactionOnly, true);
  const dispatch = store.listDispatches(run.id).find((item) => item.messageIds.includes(sent.message.id));
  assert.equal(dispatch.purpose, "inquiry");
  assert.equal(dispatch.recipientAgentId, "agent_engineer");
  assert.equal(dispatch.interactionOnly, true);
});

// P2: the Artifact boundary is NOT widened. After P1 routes work correctly, a
// member's legitimate artifacts under their bound node are accepted, while
// out-of-bounds writes are still rejected with the declared paths named.

test("artifact boundary accepts declared roots and still rejects out-of-bounds writes with declared paths", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "af-artifact-boundary-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace"), audit = join(root, "audit");
  await mkdir(join(workspace, "docs", "testing"), { recursive: true });
  await mkdir(join(workspace, "docs", "requirements"), { recursive: true });
  await mkdir(join(workspace, "repos", "app"), { recursive: true });
  const files = createRunFiles({ root: audit });
  const allowed = ["docs/testing/", "repos/app"];

  const before = await files.snapshotWorkspace(workspace, { excludeRunFiles: true, includeRoots: ["docs", "repos"] });
  await writeFile(join(workspace, "docs", "testing", "review.md"), "# 独立测试报告\n");
  const accepted = await files.captureWorkspaceChanges({ runId: "run_p2", traceId: "trace_accept", workspacePath: workspace, before, includeRoots: ["docs", "repos"], allowedRoots: allowed });
  assert.deepEqual(accepted.artifacts.map((item) => item.name), ["docs/testing/review.md"]);

  const before2 = await files.snapshotWorkspace(workspace, { excludeRunFiles: true, includeRoots: ["docs", "repos"] });
  await writeFile(join(workspace, "docs", "requirements", "brief.md"), "# 越界写入\n");
  await assert.rejects(
    files.captureWorkspaceChanges({ runId: "run_p2", traceId: "trace_reject", workspacePath: workspace, before: before2, includeRoots: ["docs", "repos"], allowedRoots: allowed }),
    (error) => {
      assert.match(error.message, /只能验收声明的 Artifact 路径/);
      assert.match(error.message, /docs\/testing/, "error names the declared paths");
      assert.match(error.message, /repos\/app/, "error names the declared repository root");
      assert.match(error.message, /docs\/requirements\/brief\.md/, "error names the out-of-bounds change");
      return true;
    }
  );

  // Management/consultation calls still accept nothing at all.
  const before3 = await files.snapshotWorkspace(workspace, { excludeRunFiles: true, includeRoots: ["docs", "repos"] });
  await writeFile(join(workspace, "docs", "testing", "sneak.md"), "x");
  await assert.rejects(
    files.captureWorkspaceChanges({ runId: "run_p2", traceId: "trace_none", workspacePath: workspace, before: before3, includeRoots: ["docs", "repos"], allowedRoots: [] }),
    /无（本次调用不允许修改业务文件）/
  );
});

// P3: an accepted managerDecision must materialize even while a failed dispatch
// sits in retry backoff; real pending work still takes priority.

function backoffDispatch(store, run, nodeId, agentId) {
  const delivery = store.enqueueDispatch(run.id, { recipientAgentId: agentId, workflowNodeId: nodeId, purpose: "instruction", dedupeKey: "backoff:" + nodeId });
  store.claimDispatch(run.id);
  const trace = store.createTrace(run.id, { workflowNodeId: nodeId, agentId, type: "instruction" });
  store.attachDispatchTrace(delivery.id, trace.id);
  store.completeTrace(trace.id, { status: "failed", error: "Artifact 边界拒收" });
  store.retryDispatch(delivery.id, "Artifact 边界拒收", 300000);
  return { delivery, trace };
}

test("manager redispatch materializes during retry backoff while failed evidence is preserved", () => {
  const store = createFixtureStore();
  const run = store.createRun(store.listTasks()[0].id);
  store.updateRun(run.id, { status: "running" }); store.setTaskStatus(run.taskId, "running");
  const failed = backoffDispatch(store, run, "testing", "agent_tester");
  const managerDelivery = store.enqueueDispatch(run.id, { recipientAgentId: run.manager.id, workflowNodeId: "requirements", purpose: "manager", dedupeKey: "manager-decision" });
  store.claimDispatch(run.id);
  store.completeDispatch(managerDelivery.id);

  const result = scheduleManagerFollowup(store, run.id, managerDelivery, { nextNodeId: "requirements", nextAgentId: "agent_analyst", rationale: "返工重派产品" });
  assert.equal(result.scheduled, "handoff");
  const handoff = store.listDispatches(run.id).find((item) => item.dedupeKey === "assignment:" + managerDelivery.id + ":0");
  assert.ok(handoff, "the redispatch dispatch really exists");
  assert.equal(handoff.purpose, "node");
  assert.equal(handoff.recipientAgentId, "agent_analyst");
  assert.equal(handoff.workflowNodeId, "requirements");
  // The failed dispatch, its failure and its retry schedule are untouched.
  const preserved = store.getDispatch(failed.delivery.id);
  assert.equal(preserved.status, "queued");
  assert.ok(preserved.nextRetryAt);
  assert.equal(preserved.lastError, "Artifact 边界拒收");
  assert.equal(store.getRunWorkspace(run.id).traces.find((item) => item.id === failed.trace.id).status, "failed");
});

test("pending work does not block independent manager handoffs; recipient queues remain FIFO", () => {
  const store = createFixtureStore(), run = store.createRun(store.listTasks()[0].id);
  const first = store.enqueueDispatch(run.id, { recipientAgentId: 'agent_tester', workflowNodeId: 'testing', purpose: 'instruction' });
  const managerDelivery = { id:'independent-handoff', recipientAgentId:run.manager.id };
  assert.equal(scheduleManagerFollowup(store, run.id, managerDelivery, { nextNodeId:'requirements', nextAgentId:'agent_analyst', rationale:'独立工作' }).scheduled, 'handoff');
  assert.equal(store.claimDispatch(run.id).id, first.id);
  assert.equal(store.claimDispatch(run.id).recipientAgentId, 'agent_analyst');
  assert.equal(store.getDispatch(first.id).status, 'claimed');
  store.close();
});

test("a concluded run settles pending coordination follow-ups so completion and archival stay possible", () => {
  // QA-06 shape: two manager dispatches interleave — one decision defers
  // (redispatch queued), the other concludes acceptance. The pending
  // redispatch must not become a permanent unclaimable blocker.
  const store = createFixtureStore();
  const run = store.createRun(store.listTasks()[0].id);
  store.updateRun(run.id, { status: "running" }); store.setTaskStatus(run.taskId, "running");
  const a = store.enqueueDispatch(run.id, { recipientAgentId: run.manager.id, workflowNodeId: "requirements", purpose: "manager", dedupeKey: "decision-a" });
  store.claimDispatch(run.id); store.completeDispatch(a.id);
  const b = store.enqueueDispatch(run.id, { recipientAgentId: run.manager.id, workflowNodeId: "requirements", purpose: "manager", dedupeKey: "decision-b" });
  const redispatch = store.enqueueDispatch(run.id, { recipientAgentId: run.manager.id, workflowNodeId: 'requirements', purpose: 'manager', coordinationFollowup: true, deferredRevisit: true, dedupeKey: 'historical-redispatch' });
  assert.equal(store.claimDispatch(run.id).id, b.id); store.completeDispatch(b.id);
  assert.equal(scheduleManagerFollowup(store, run.id, b, { nextNodeId: null, rationale: "经理提交验收" }).scheduled, "acceptance");
  assert.equal(store.getDispatch(redispatch.id).status, "cancelled", "acceptance settles the superseded deferred revisit");
  const settled = store.getRunWorkspace(run.id).events.find((item) => item.type === "dispatch.coordination_followups_settled");
  assert.deepEqual(settled?.data.dispatchIds, [redispatch.id]);
  store.confirmRunCompletion(run.id);
  assert.equal(store.canCompleteRun(run.id), true);
  store.archiveTask(run.taskId);
  assert.equal(store.getTask(run.taskId).archivedAt !== null, true);
  assert.equal(store.getDispatch(redispatch.id).status, "cancelled", "the settled record is preserved, not deleted");
  store.close();
});

// R11② (brief v6 §4.6 P3, human ruling message_mvj00z8c_1se): the terminal
// delivery_review may only be scheduled once every dispatch is done or
// cancelled. With any unfinished dispatch — including one in retry backoff —
// the manager's next:null decision waits honestly ("blocked"), never loops
// final reviews and never fakes completion.

test("the manager handoff directly requests acceptance without a final review gate", () => {
  const store = createFixtureStore(), run = store.createRun(store.listTasks()[0].id);
  store.updateRun(run.id, { status: "running" }); store.setTaskStatus(run.taskId, "running");
  const failed = backoffDispatch(store, run, "testing", "agent_tester");
  const delivery = { id: "manager-finish", traceIds: [] };
  assert.throws(() => scheduleManagerFollowup(store, run.id, delivery, { nextNodeId:null, rationale:'提交人类验收' }), /仍有成员/);
  store.retryScheduledDispatches(run.id);store.claimDispatch(run.id);store.completeDispatch(failed.delivery.id);
  assert.equal(scheduleManagerFollowup(store, run.id, delivery, { nextNodeId: null, rationale: "提交人类验收" }).scheduled, "acceptance");
  assert.equal(store.getRun(run.id).status, "awaiting_acceptance");
  assert.equal(store.getDispatch(failed.delivery.id).status, "done");
  assert.equal(store.listDispatches(run.id).some(item => item.purpose === "delivery_review"), false);
});

test("human acceptance is not vetoed by a platform result gate", () => {
  const store = createFixtureStore(), run = store.createRun(store.listTasks()[0].id);
  store.updateRun(run.id, { status: "running" }); store.setTaskStatus(run.taskId, "running");
  const failed = backoffDispatch(store, run, "testing", "agent_tester");
  store.retryScheduledDispatches(run.id);store.claimDispatch(run.id);store.completeDispatch(failed.delivery.id);
  store.requestHumanAcceptance(run.id);
  assert.equal(store.confirmRunCompletion(run.id).status, "completed");
  assert.equal(store.getDispatch(failed.delivery.id).status, "done");
});

test("formal routing chain: direct @ → manager dispatch → node delivery → legitimate artifact accepted, out-of-bounds rejected", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "af-routing-chain-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createCatalogFixtureStore();
  const workspace = join(root, "workspace");
  await mkdir(workspace, { recursive: true });
  const task = store.createTask({managerAgentId:'system_project_manager', title: "Chain fixture", objective: "Formal routing chain", workspacePath: workspace, memberAgentIds: store.listTeams()[0].memberAgentIds, workflowTemplateId: "software_delivery" });
  assert.deepEqual(task.nodeAssignments, {});
  const run = store.createRun(task.id);
  store.updateRun(run.id, { status: "running" }); store.setTaskStatus(run.taskId, "running");

  // Link 1 (P1): direct @ to the unassigned tester becomes a manager dispatch.
  const sent = store.submitHumanMessage(run.id, { content: "请安排独立验证交付并写 docs/testing/review.md" });
  const managerDelivery = store.listDispatches(run.id).find((item) => item.messageIds.includes(sent.message.id));
  assert.equal(managerDelivery.purpose, "manager");
  assert.equal(managerDelivery.recipientAgentId, run.manager.id);
  assert.equal(sent.message.recipient.id, run.manager.id);

  // Link 2 (P3): the manager formally assigns the testing node to the tester;
  // the decision materializes as a real node delivery.
  store.claimDispatch(run.id);
  store.completeDispatch(managerDelivery.id);
  assert.equal(scheduleManagerFollowup(store, run.id, managerDelivery, { nextNodeId: "testing", nextAgentId: "agent_tester", rationale: "正式派发独立测试" }).scheduled, "handoff");
  const nodeDelivery = store.listDispatches(run.id).find((item) => item.dedupeKey === "assignment:" + managerDelivery.id + ":0");
  assert.equal(nodeDelivery.purpose, "node");
  assert.equal(nodeDelivery.recipientAgentId, "agent_tester");
  assert.equal(nodeDelivery.workflowNodeId, "testing");

  // Link 3 (P2): under that bound node the legitimate artifact is accepted by
  // the un-widened boundary; an out-of-bounds write is still rejected.
  const node = task.workflowSnapshot.nodes.find((item) => item.id === nodeDelivery.workflowNodeId);
  const allowed = [...new Set([...(node.artifactPaths || []), ...(node.repositoryPath ? [node.repositoryPath] : [])])];
  assert.deepEqual(allowed, ["docs/testing/"], "boundary stays the bound node's declared paths (no repository binding with empty nodeAssignments)");
  await mkdir(join(workspace, "docs", "testing"), { recursive: true });
  await mkdir(join(workspace, "docs", "requirements"), { recursive: true });
  const files = createRunFiles({ root: join(root, "audit") });
  const before = await files.snapshotWorkspace(workspace, { excludeRunFiles: true, includeRoots: ["docs", "repos"] });
  await writeFile(join(workspace, "docs", "testing", "review.md"), "# 独立测试报告\n");
  const accepted = await files.captureWorkspaceChanges({ runId: run.id, traceId: "trace_chain", workspacePath: workspace, before, includeRoots: ["docs", "repos"], allowedRoots: allowed });
  assert.deepEqual(accepted.artifacts.map((item) => item.name), ["docs/testing/review.md"], "the formally routed member's legitimate artifact is accepted");
  const before2 = await files.snapshotWorkspace(workspace, { excludeRunFiles: true, includeRoots: ["docs", "repos"] });
  await writeFile(join(workspace, "docs", "requirements", "brief.md"), "越界");
  await assert.rejects(
    files.captureWorkspaceChanges({ runId: run.id, traceId: "trace_chain_2", workspacePath: workspace, before: before2, includeRoots: ["docs", "repos"], allowedRoots: allowed }),
    /只能验收声明的 Artifact 路径：docs\/testing；检测到 1 个越界变更：docs\/requirements\/brief\.md/
  );
});

// R9 (brief v6): the REAL orchestration chain — executeRun → claimDispatch →
// invokeDispatch (executable provider fixture) → parse → capture → accept —
// not a hand-assembled allowedRoots composition. Covers the formally routed
// developer with a bound repository writing into that repository (node
// purpose), the assigned-member @ regression (instruction purpose), and the
// real capture rejecting an out-of-bounds write.

test("real orchestration chain: formally routed developer's repo write is accepted by invokeDispatch→capture; assigned @ regression", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "af-real-chain-"));
  const envKeys = ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"], previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  t.after(async () => {
    for (const key of envKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    await rm(root, { recursive: true, force: true });
  });
  const executable = join(root, "provider.mjs");
  await writeFile(executable, `#!/usr/bin/env node
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const userPrompt = process.argv.at(-1) || "";
const instructionFlag = process.argv.indexOf("--append-system-prompt-file");
const systemPrompt = instructionFlag < 0 ? "" : (await import("node:fs")).readFileSync(process.argv[instructionFlag+1],"utf8");
const prompt = "[应用系统指令]" + String.fromCharCode(10) + systemPrompt + String.fromCharCode(10,10) + "[本轮输入]" + String.fromCharCode(10) + userPrompt;
const promptHash = createHash("sha256").update(prompt, "utf8").digest("hex");
const out = { kind: "node_result", summary: "fixture 交付", artifacts: [], decisions: [], needsHuman: false, consultation: null, inputAssessment: { sufficient: true, sourceNodeIds: [], rationale: "输入充分", missingEvidence: [] }, deliveryReview: null, managerDecision: null };
if (existsSync(${JSON.stringify(join(root,"retry-scenario"))})) {
  if (prompt.includes('"purpose":"delivery_review"')) out.deliveryReview = { verdict: "pass", restartFromNodeId: "", findings: ["源码、测试和报告均已接纳"] };
  else if (prompt.includes("managerDecision 用 nextNodeId")) out.managerDecision = { nextNodeId: prompt.includes("fixture 交付") ? null : "development", nextAgentId: prompt.includes("fixture 交付") ? null : "agent_engineer", rationale: "核对代码交付" };
  else if (!existsSync("../../retry-marker")) {
    writeFileSync("../../retry-marker", "failed");
    writeFileSync("SOURCE.js", "export const value = 1;\\n");
    writeFileSync("SOURCE.test.js", "assert.equal(value, 1);\\n");
    console.error('API Error: 503 temporarily unavailable');
    process.exit(1);
  } else { mkdirSync("../../docs/development", { recursive: true }); writeFileSync("../../docs/development/report.md", "# Retried code delivery\\n"); }
} else if (prompt.includes('"purpose":"delivery_review"')) {
  out.deliveryReview = { verdict: "pass", restartFromNodeId: "requirements", findings: ["fixture 已核对整体交付及独立测试"] };
} else if (prompt.includes("managerDecision 用 nextNodeId")) {
  out.managerDecision = prompt.includes("独立测试已完成") ? { nextNodeId: null, nextAgentId: null, rationale: "交付已接纳，进入复核" } : prompt.includes("已在绑定仓库完成研发交付") ? { nextNodeId: "testing", nextAgentId: "agent_tester", rationale: "交独立成员测试" } : { nextNodeId: "development", nextAgentId: "agent_engineer", rationale: "正式派发研发" };
} else {
  if (prompt.includes('本轮职责：处理指令（instruction）')) { mkdirSync("../../docs/requirements", { recursive: true }); writeFileSync("../../docs/requirements/brief.md", "越界写入\\n"); }
  else if (prompt.includes('工作流节点：testing')) { mkdirSync("docs/testing", { recursive: true }); writeFileSync("docs/testing/review.md", "# 独立测试报告\\n"); out.summary = "独立测试已完成"; }
  else { writeFileSync("FEATURE.md", "# 真实研发交付\\nPROMPT_SHA256:" + promptHash + "\\n"); out.summary = "已在绑定仓库完成研发交付"; }
}
if(out.managerDecision?.nextNodeId === null) out.managerDecision.nextAgentId = null;
if(out.managerDecision?.nextNodeId && !out.managerDecision.nextAgentId) out.managerDecision.nextAgentId = ({development:"agent_engineer",develop:"agent_engineer",testing:"agent_tester",regression:"agent_tester",architecture:"agent_designer"})[out.managerDecision.nextNodeId] || "agent_analyst";
console.log(JSON.stringify({ type: "result", result: JSON.stringify(out) }));
`);
  await chmod(executable, 0o755);
  const origin = join(root, "origin");
  await mkdir(origin);
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("-C", origin, "init", "-b", "main");
  await writeFile(join(origin, "README.md"), "baseline\n");
  git("-C", origin, "add", "README.md");
  git("-C", origin, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-m", "baseline");
  process.env.GIT_CONFIG_COUNT = "1";
  process.env.GIT_CONFIG_KEY_0 = `url.file://${origin}.insteadOf`;
  process.env.GIT_CONFIG_VALUE_0 = "https://example.test/app.git";

  let store = createCatalogFixtureStore({ workspaceRoot: join(root, "work") });
  for (const agent of store.listAgents().filter((agent) => agent.kind !== "manager")) store.updateAgent(agent.id, { runtime: { provider: "claude-code", executable } });

  // Run 1: empty nodeAssignments — direct @ routes through the manager.
  const task = store.createTask({managerAgentId:'system_project_manager', title: "真实链路", objective: "真实编排链路", memberAgentIds: store.listTeams()[0].memberAgentIds, workflowTemplateId: "software_delivery", managerRuntime: { provider: "claude-code", executable } });
  assert.deepEqual(task.nodeAssignments, {});
  store=freezeHistoricalRepository(store,task.id);
  const run = store.createRun(task.id);
  store.updateRun(run.id, { status: "running" }); store.setTaskStatus(run.taskId, "running");
  const sent = store.submitHumanMessage(run.id, { content: "请安排工程师在绑定仓库完成研发交付" });
  assert.equal(store.listDispatches(run.id).find((item) => item.messageIds.includes(sent.message.id)).purpose, "manager");

  await executeRun(store, run.id, { runFilesRoot: join(root, "audit") });

  const workspace = store.getRunWorkspace(run.id);
  assert.equal(workspace.run.status, "awaiting_acceptance", "manager controls the handoff to the human");
  const workerDelivery = workspace.dispatches.find(item => item.recipientAgentId === "agent_engineer" && item.purpose === "node");
  const decisionMessage = workspace.messages.find(item => item.id === workerDelivery.sourceMessageId);
  assert.equal(decisionMessage.kind, "handoff");
  assert.equal(decisionMessage.recipient.id, "agent_engineer");
  assert.equal(decisionMessage.sender.id, run.manager.id);
  const handoffMessage = workspace.messages.find(item => item.kind === "handoff" && item.sender.id === "agent_engineer");
  assert.equal(workspace.dispatches.find(item => item.sourceMessageId === handoffMessage.id).recipientAgentId, run.manager.id);
  const engineerTrace = workspace.traces.find((trace) => trace.agentId === "agent_engineer" && trace.type === "node");
  assert.ok(engineerTrace, "the engineer ran a real node delivery through invokeDispatch");
  assert.equal(engineerTrace.workflowNodeId, "development", "formally dispatched node, never nodes[0]");
  assert.ok(!workspace.traces.some((trace) => trace.agentId === "agent_engineer" && trace.workflowNodeId === "requirements"), "no silent first-node binding anywhere");
  assert.ok(workspace.artifacts.some((artifact) => artifact.name === "repos/app/FEATURE.md"), "the developer's legitimate write in the bound repository was accepted by the real capture");
  assert.ok(workspace.messages.some((message) => message.kind === "manager_decision"), "the formal manager dispatch is visible in the collaboration record");

  // The console prompt snapshot must equal the platform-assembled dispatch
  // prompt (fixture hashes argv, which adds only the fixed history wrapper).
  assert.ok(engineerTrace.promptRef, "the dispatch persisted a prompt snapshot reference");
  const snapshotFiles = createRunFiles({ root: join(root, "audit") });
  const snapshot = await snapshotFiles.readConsoleContent(store.getTracePromptReference(run.id, engineerTrace.id));
  assert.equal(snapshot.kind, "prompt-snapshot");
  assert.equal(snapshot.prompt.redacted, false, "fixture prompt contains no credential shapes");
  assert.equal(snapshot.prompt.truncated, false);
  assert.match(snapshot.prompt.text, /真实链路/);
  assert.match(snapshot.prompt.text, /【未读会话历史】\n/);
  const received = snapshot.prompt.text;
  const receivedHash = createHash("sha256").update(received, "utf8").digest("hex");
  const delivered = await readFile(join(workspace.run.task.workspacePath, "repos/app/FEATURE.md"), "utf8");
  assert.ok(delivered.includes(`PROMPT_SHA256:${receivedHash}`), "the snapshot matches the dispatch prompt the provider actually received");

  // Run 2: assigned-member @ regression — the declared directory is guidance,
  // not an execution permission boundary.
  const task2 = store.createTask({managerAgentId:'system_project_manager', title: "真实链路回归", objective: "已分配成员回归与越界", memberAgentIds: store.listTeams()[0].memberAgentIds, workflowTemplateId: "software_delivery", nodeAssignments: { requirements: "agent_analyst", design: "agent_designer", development: "agent_engineer", testing: "agent_tester", bug_fix: "agent_engineer", regression: "agent_tester" }, managerRuntime: { provider: "claude-code", executable } });
  store=freezeHistoricalRepository(store,task2.id);
  const run2 = store.createRun(task2.id);
  store.updateRun(run2.id, { status: "running" }); store.setTaskStatus(run2.taskId, "running");
  const prior = store.enqueueDispatch(run2.id, { recipientAgentId: "agent_engineer", workflowNodeId: "development", purpose: "node" });
  store.claimDispatch(run2.id); store.completeDispatch(prior.id);
  const sent2 = store.submitHumanMessage(run2.id, { recipientAgentId: "agent_engineer", content: "@Kai · 研发工程师 请继续研发" });
  const instruction = store.listDispatches(run2.id).find((item) => item.messageIds.includes(sent2.message.id));
  assert.equal(instruction.purpose, "instruction");
  assert.equal(instruction.workflowNodeId, "development");

  await executeRun(store, run2.id, { runFilesRoot: join(root, "audit") });

  const workspace2 = store.getRunWorkspace(run2.id);
  const instructionTrace = workspace2.traces.find((trace) => trace.type === "instruction");
  assert.ok(instructionTrace, "the instruction ran through the real invokeDispatch");
  assert.ok(instructionTrace.promptRef, "the completed Trace keeps its prompt snapshot");
  assert.equal(instructionTrace.status, "completed", "a cross-directory write is accepted: "+JSON.stringify(instructionTrace.error || instructionTrace.failure));
  assert.equal(instructionTrace.workflowNodeId, "development");
  const retried = workspace2.dispatches.find((item) => item.id === instruction.id);
  assert.equal(retried.status, "done");
  assert.ok(workspace2.artifacts.some((artifact) => artifact.name === "docs/requirements/brief.md"));

  // Run 3: a failed developer subprocess writes repository source/tests; its
  // retry writes only a report. The original code files must still be captured.
  const task3 = store.createTask({managerAgentId:'system_project_manager', title: "失败重试代码", objective: "失败后源码和测试仍应接纳", memberAgentIds: store.listTeams()[0].memberAgentIds, workflowTemplateId: "software_delivery", nodeAssignments: { requirements: "agent_analyst", design: "agent_designer", development: "agent_engineer", testing: "agent_tester", bug_fix: "agent_engineer", regression: "agent_tester" }, managerRuntime: { provider: "claude-code", executable } });
  await writeFile(join(root,"retry-scenario"),"enabled");
  store=freezeHistoricalRepository(store,task3.id);
  const run3 = store.createRun(task3.id);
  await executeRun(store, run3.id, { runFilesRoot: join(root, "audit") });
  const first3 = store.getRunWorkspace(run3.id);
  const failed3 = first3.traces.find((trace) => trace.type === "node" && trace.status === "failed");
  assert.ok(failed3, "the first developer invocation actually failed after writing code");
  assert.equal(first3.artifacts.length, 0);
  store.retryScheduledDispatches(run3.id);
  await executeRun(store, run3.id, { runFilesRoot: join(root, "audit") });
  const complete3 = store.getRunWorkspace(run3.id);
  assert.equal(complete3.run.status, "awaiting_acceptance");
  assert.equal(complete3.traces.find((trace) => trace.id === failed3.id).status, "failed");
  assert.deepEqual(complete3.artifacts.map((artifact) => artifact.name).sort(), ["docs/development/report.md", "repos/app/SOURCE.js", "repos/app/SOURCE.test.js",'retry-marker']);
  assert.equal(complete3.artifacts.filter((artifact) => artifact.category === "code").length, 2);
});

// Deterministic failure self-healing (task_mvlrlhko_16o): the same
// workspace/protocol rejection twice in a row must stop the identical backoff
// loop and escalate to the manager with the failure facts; transient provider
// failures keep the existing retry behaviour and never escalate.

test("store records failure signatures and only claimed business dispatches can escalate", () => {
  const store = createFixtureStore();
  const run = store.createRun(store.listTasks()[0].id);
  store.updateRun(run.id, { status: "running" }); store.setTaskStatus(run.taskId, "running");
  const delivery = store.enqueueDispatch(run.id, { recipientAgentId: "agent_tester", workflowNodeId: "testing", purpose: "instruction" });
  store.claimDispatch(run.id);
  const retried = store.retryDispatch(delivery.id, "协议错误A", 300000, { kind: "protocol", signature: "protocol:协议错误", streak: 1 });
  assert.equal(retried.lastErrorKind, "protocol");
  assert.equal(retried.lastErrorSignature, "protocol:协议错误");
  assert.equal(retried.errorStreak, 1);
  assert.equal(retried.status, "queued");
  assert.throws(() => store.escalateFailedDispatch(delivery.id, { error: "x", kind: "protocol", signature: "s" }), /未领取/, "a queued dispatch is not mid-invocation and cannot escalate");
  const managerDelivery = store.enqueueDispatch(run.id, { recipientAgentId: run.manager.id, workflowNodeId: "requirements", purpose: "manager" });
  assert.equal(store.claimDispatch(run.id).id, managerDelivery.id);
  assert.throws(() => store.escalateFailedDispatch(managerDelivery.id, { error: "x", kind: "protocol", signature: "s" }), /只有业务投递/, "manager/review dispatches keep the existing retry semantics");
  store.completeDispatch(managerDelivery.id);
  store.retryScheduledDispatches(run.id);
  assert.equal(store.claimDispatch(run.id).id, delivery.id);
  const escalated = store.escalateFailedDispatch(delivery.id, { error: "协议错误A", kind: "protocol", signature: "protocol:协议错误", streak: 2 });
  assert.equal(escalated.status, "cancelled");
  assert.equal(escalated.errorStreak, 2);
  assert.ok(escalated.escalatedAt);
  assert.equal(escalated.nextRetryAt, null, "no further automatic retry is scheduled");
  const escalation = store.listDispatches(run.id).find((item) => item.dedupeKey === "escalate:" + delivery.id);
  assert.equal(escalation.purpose, "manager");
  assert.equal(escalation.recipientAgentId, run.manager.id);
  assert.equal(escalation.messageIds.length, 1, "the escalation dispatch carries the failure facts message");
  const note = store.getRunWorkspace(run.id).messages.find((item) => item.id === escalation.messageIds[0]);
  assert.equal(note.kind, "escalation");
  assert.match(note.content, /自动升级/);
  assert.match(note.content, /协议错误A/, "the manager receives the real failure summary");
  const event = store.timeline(run.id).find((item) => item.type === "dispatch.escalated");
  assert.equal(event.data.failureKind, "protocol");
  assert.equal(event.data.dispatchId, delivery.id);
  assert.ok(store.getRunWorkspace(run.id, { summary: true }).events.some((item) => item.type === "dispatch.escalated"), "the summary projection keeps escalation visible to CLI/Web");
  assert.equal(store.claimDispatch(run.id).id, escalation.id, "the cancelled dispatch is never claimed again; the manager escalation is next");
});

test("real orchestration keeps provider retries and protocol escalation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "af-escalation-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const executable = join(root, "provider.mjs");
  await writeFile(executable, `#!/usr/bin/env node
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import {askUserFixture} from ${JSON.stringify(new URL('./helpers/provider-ask-user.mjs',import.meta.url).href)};

const userPrompt = process.argv.at(-1) || "";
const instructionFlag = process.argv.indexOf("--append-system-prompt-file");
const systemPrompt = instructionFlag < 0 ? "" : (await import("node:fs")).readFileSync(process.argv[instructionFlag+1],"utf8");
const prompt = "[应用系统指令]" + String.fromCharCode(10) + systemPrompt + String.fromCharCode(10,10) + "[本轮输入]" + String.fromCharCode(10) + userPrompt;
const out = { kind: "node_result", summary: "fixture", artifacts: [], decisions: [], needsHuman: false, consultation: null, inputAssessment: { sufficient: true, sourceNodeIds: [], rationale: "输入充分", missingEvidence: [] }, deliveryReview: null, managerDecision: null };
if (prompt.includes('"purpose":"delivery_review"')) {
  out.deliveryReview = { verdict: "pass", restartFromNodeId: "testing", findings: ["团队已修复并复核真实交付"] };
} else if (prompt.includes("managerDecision 用 nextNodeId") && prompt.includes("确定性工作区失败")) {
  if (prompt.includes("已清理本轮越界暂存并重新交付")) {
    out.managerDecision = { nextNodeId: null, nextAgentId: null, rationale: "成员修复已接纳" };
  } else {
    out.summary = "自动升级后由测试成员清理本轮越界暂存";
    out.managerDecision = { nextNodeId: "testing", nextAgentId: "agent_tester", rationale: "团队内部可修复" };
  }
} else if (prompt.includes("managerDecision 用 nextNodeId")) {
  out.needsHuman = true;
  out.inputAssessment = { sufficient: false, sourceNodeIds: [], rationale: "需要人类决策", missingEvidence: ["人类判断"] };
  await askUserFixture([{question:'确定性失败已升级，请人类决策',reason:'团队无法修复的确定性失败'}]);
} else if (prompt.includes('工作流节点：testing')) {
  if (prompt.includes("变动错误") && prompt.includes('"lastErrorKind":"workspace_artifact"')) {
    console.log(JSON.stringify({ type: "result", result: "这不是合法JSON" }));
    process.exit(0);
  }
  if ((prompt.includes("自动修复") && prompt.includes('"lastErrorKind":"workspace_artifact"') && prompt.includes("这是本次优先处理的修复事项")) || prompt.includes("自动升级后由测试成员清理本轮越界暂存")) {
    rmSync("docs/requirements", { recursive: true, force: true });
    mkdirSync("docs/testing", { recursive: true });
    writeFileSync("docs/testing/report.md", "已清理本轮越界暂存并重新交付\\n");
    out.summary = "已清理本轮越界暂存并重新交付";
  } else {
    mkdirSync("docs/requirements", { recursive: true });
    writeFileSync("docs/requirements/brief.md", "越界写入\\n");
  }
} else if (prompt.includes('工作流节点：requirements')) {
  process.exit(1);
} else if (prompt.includes('工作流节点：design')) {
  console.log(JSON.stringify({ type: "result", result: "这不是合法JSON" }));
  process.exit(0);
}
if(out.managerDecision?.nextNodeId === null) out.managerDecision.nextAgentId = null;
if(out.managerDecision?.nextNodeId && !out.managerDecision.nextAgentId) out.managerDecision.nextAgentId = ({development:"agent_engineer",develop:"agent_engineer",testing:"agent_tester",regression:"agent_tester",architecture:"agent_designer"})[out.managerDecision.nextNodeId] || "agent_analyst";
console.log(JSON.stringify({ type: "result", result: JSON.stringify(out) }));
`);
  await chmod(executable, 0o755);
  const store = createCatalogFixtureStore({ workspaceRoot: join(root, "workspaces") });
  for (const agent of store.listAgents()) store.updateAgent(agent.id, { runtime: { provider: "claude-code", executable } });
  const assignments = { requirements: "agent_analyst", design: "agent_designer", development: "agent_engineer", testing: "agent_tester", bug_fix: "agent_engineer", regression: "agent_tester" };
  const makeRun = (title) => {
    const task = store.createTask({managerAgentId:'system_project_manager', title, objective: "自愈验证", memberAgentIds: store.listTeams()[0].memberAgentIds, workflowTemplateId: "software_delivery", nodeAssignments: assignments });
    const run = store.createRun(task.id);
    store.updateRun(run.id, { status: "running" }); store.setTaskStatus(task.id, "running");
    return run;
  };

  // Unknown process failures stop automatically; they are not assumed transient.
  const run2 = makeRun("Provider 抖动");
  const flaky = store.enqueueDispatch(run2.id, { recipientAgentId: "agent_analyst", workflowNodeId: "requirements", purpose: "node", dedupeKey: "flaky" });
  await executeRun(store, run2.id, { runFilesRoot: join(root, "audit") });
  assert.throws(() => store.retryScheduledDispatches(run2.id), /没有等待退避/);
  let current = store.getDispatch(flaky.id);
  assert.equal(current.status, "cancelled", "unknown failures must not loop");
  assert.equal(current.lastErrorKind, "provider");
  assert.equal(current.errorStreak, 1);
  assert.equal(current.nextRetryAt, null);
  assert.equal(store.getRun(run2.id).status, 'failed');
  assert.match(current.lastError, /exit=1/);
  assert.ok(!store.listDispatches(run2.id).some((item) => item.dedupeKey === "escalate:" + flaky.id));
  assert.ok(!store.timeline(run2.id).some((item) => item.type === "dispatch.escalated"));

  const run3 = makeRun("普通文字交接");
  const delivery = store.enqueueDispatch(run3.id, { recipientAgentId: "agent_designer", workflowNodeId: "design", purpose: "node", dedupeKey: "text" });
  await executeRun(store, run3.id, { runFilesRoot: join(root, "audit") });
  assert.equal(store.getDispatch(delivery.id).status, "done");
  assert.ok(store.getRunWorkspace(run3.id).messages.some(item => item.content === "这不是合法JSON"));
  assert.equal(store.timeline(run3.id).some(item => item.type === "dispatch.escalated"), false);
});

test('manual recovery resumes the failed delivery and native member session without cancelling pending work', () => {
  for (const purpose of ['node', 'instruction', 'consultation', 'manager']) {
    const store = createFixtureStore();
    try {
      const run = store.createRun(store.listTasks()[0].id);
      store.updateRun(run.id, {status:'running'}); store.setTaskStatus(run.taskId,'running');
      const agentId = purpose === 'manager' ? run.manager.id : 'agent_analyst';
      const parent = purpose === 'consultation' ? store.enqueueDispatch(run.id,{recipientAgentId:run.manager.id,workflowNodeId:'requirements',purpose:'manager'}) : null;
      if (parent) { store.claimDispatch(run.id); store.completeDispatch(parent.id); }
      const message = store.addMessage({runId:run.id,recipientAgentId:agentId,content:'Keep original assignment'});
      const delivery = store.enqueueDispatch(run.id,{recipientAgentId:agentId,workflowNodeId:'requirements',purpose,messageIds:[message.id],sourceMessageId:message.id,parentDispatchId:parent?.id});
      store.claimDispatch(run.id);
      const trace=store.createTrace(run.id,{agentId,workflowNodeId:'requirements',type:purpose});store.attachDispatchTrace(delivery.id,trace.id);
      const session=store.prepareMemberSession(delivery.id,trace.id,store.getRunTask(run.id).workspacePath);
      const pending=store.enqueueDispatch(run.id,{recipientAgentId:'agent_tester',workflowNodeId:'testing',purpose:'node'});
      store.completeTrace(trace.id,{status:'failed',error:'401 token expired'});store.stopFailedDispatch(delivery.id,'401 token expired',{kind:'provider'});
      const saved=store.getDispatch(delivery.id);
      assert.equal(store.getRun(run.id).failure.dispatchId,delivery.id);
      const retry=()=>purpose==='manager'?store.retryFailedOrchestration(run.id):store.retryFailedNode(run.id,'requirements');
      retry();assert.throws(retry,/失败 Run/);
      assert.equal(store.getDispatch(pending.id).status,'queued');
      const resumed=store.claimDispatch(run.id); assert.equal(resumed.id,delivery.id);assert.equal(resumed.recipientAgentId,agentId);
      assert.deepEqual(resumed.messageIds,saved.messageIds);assert.equal(resumed.sourceMessageId,saved.sourceMessageId);assert.equal(resumed.parentDispatchId,saved.parentDispatchId);
      assert.equal(resumed.attempts,2);assert.equal(resumed.lastError,saved.lastError);assert.deepEqual(resumed.traceIds,[trace.id]);
      const next=store.createTrace(run.id,{agentId,workflowNodeId:'requirements',type:purpose});store.attachDispatchTrace(delivery.id,next.id);
      const continuation=store.prepareMemberSession(delivery.id,next.id,store.getRunTask(run.id).workspacePath);
      assert.equal(continuation.sessionId,session.sessionId);assert.equal(continuation.resume,true);
      store.completeTrace(next.id,{status:'failed',error:'quota exceeded'});store.stopFailedDispatch(delivery.id,'quota exceeded',{kind:'provider'});
      assert.equal(store.getRun(run.id).status,'failed');retry();assert.equal(store.claimDispatch(run.id).id,delivery.id);
    } finally {store.close();}
  }
});

test('completed historical worker errors cannot redirect recovery away from a failed manager',()=>{
  const store=createFixtureStore();
  try {
    const run=store.createRun(store.listTasks()[0].id);store.updateRun(run.id,{status:'running'});store.setTaskStatus(run.taskId,'running');
    const worker=store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'node'});store.claimDispatch(run.id);
    const t=store.createTrace(run.id,{agentId:'agent_analyst',workflowNodeId:'requirements',type:'node'});store.attachDispatchTrace(worker.id,t.id);store.completeTrace(t.id,{status:'failed',error:'503 unavailable'});store.retryDispatch(worker.id,'503 unavailable',0);store.claimDispatch(run.id);store.completeDispatch(worker.id);
    const manager=store.enqueueDispatch(run.id,{recipientAgentId:run.manager.id,workflowNodeId:'design',purpose:'manager'});store.claimDispatch(run.id);
    const mt=store.createTrace(run.id,{agentId:run.manager.id,workflowNodeId:'design',type:'manager'});store.attachDispatchTrace(manager.id,mt.id);store.completeTrace(mt.id,{status:'failed',error:'quota exceeded'});store.stopFailedDispatch(manager.id,'quota exceeded',{kind:'provider'});
    assert.throws(()=>store.retryFailedNode(run.id,'requirements'),/没有可恢复/);store.retryFailedOrchestration(run.id);assert.equal(store.claimDispatch(run.id).id,manager.id);assert.equal(store.getDispatch(worker.id).status,'done');
  }finally{store.close();}
});

test('explicit recovery takes priority over an older queued manager and survives reopening the Store',()=>{
  const root=mkdtempSync(join(tmpdir(),'af-manual-recovery-')),databasePath=join(root,'state.sqlite');let store=createFixtureStore({databasePath});
  try{
    const run=store.createRun(store.listTasks()[0].id);store.updateRun(run.id,{status:'running'});store.setTaskStatus(run.taskId,'running');
    const earlier=store.enqueueDispatch(run.id,{recipientAgentId:run.manager.id,workflowNodeId:'requirements',purpose:'manager'});store.claimDispatch(run.id);store.retryDispatch(earlier.id,'temporary manager outage',300000);
    const work=store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'node'});store.claimDispatch(run.id);
    const trace=store.createTrace(run.id,{agentId:'agent_analyst',workflowNodeId:'requirements',type:'node'});store.attachDispatchTrace(work.id,trace.id);store.completeTrace(trace.id,{status:'failed',error:'quota exceeded'});store.stopFailedDispatch(work.id,'quota exceeded',{kind:'provider'});
    store.retryFailedNode(run.id,'requirements');store.retryScheduledDispatches(run.id);store.close();store=createFixtureStore({databasePath});
    assert.equal(store.claimDispatch(run.id).id,work.id);assert.equal(store.getDispatch(earlier.id).status,'queued');assert.deepEqual(store.getRun(run.id).retryingDispatchIds,[work.id]);
  }finally{store.close();}
});

test('retrying a failed consulted employee preserves the suspended parent and returns its answer',()=>{
  const store=createFixtureStore();
  try{
    const run=store.createRun(store.listTasks()[0].id);store.updateRun(run.id,{status:'running'});store.setTaskStatus(run.taskId,'running');
    const parent=store.enqueueDispatch(run.id,{recipientAgentId:'agent_engineer',workflowNodeId:'development',purpose:'node'});store.claimDispatch(run.id);
    const pt=store.createTrace(run.id,{agentId:'agent_engineer',workflowNodeId:'development',type:'node'});store.attachDispatchTrace(parent.id,pt.id);
    const question=store.askQuestion(parent.id,{audience:'agent',recipientAgentId:'agent_tester',question:'Please verify the test case'},pt.id);store.completeTrace(pt.id);
    const child=store.claimDispatch(run.id),ct=store.createTrace(run.id,{agentId:'agent_tester',workflowNodeId:child.workflowNodeId,type:'consultation'});store.attachDispatchTrace(child.id,ct.id);store.completeTrace(ct.id,{status:'failed',error:'401 expired'});store.stopFailedDispatch(child.id,'401 expired',{kind:'provider'});
    store.retryFailedNode(run.id,child.workflowNodeId);assert.equal(store.getDispatch(parent.id).status,'waiting');assert.equal(store.claimDispatch(run.id).id,child.id);
    const next=store.createTrace(run.id,{agentId:'agent_tester',workflowNodeId:child.workflowNodeId,type:'consultation'});store.attachDispatchTrace(child.id,next.id);
    store.handoffDispatch(child.id,'agent_engineer','Verified',next.id);store.completeTrace(next.id);
    assert.equal(store.claimDispatch(run.id).id,parent.id);
  }finally{store.close();}
});

test('explicit handoff from B resumes A with the linked answer',()=>{
 const store=createFixtureStore();try{
  const run=store.createRun(store.listTasks()[0].id);
  const a=store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'node'});store.claimDispatch(run.id);
  const question=store.askQuestion(a.id,{audience:'agent',recipientAgentId:'agent_engineer',question:'请澄清接口字段'});
  assert.equal(store.getDispatch(a.id).status,'waiting');assert.equal(store.getRun(run.id).status,'running');
  const b=store.claimDispatch(run.id);assert.equal(b.recipientAgentId,'agent_engineer');assert.equal(b.parentDispatchId,a.id);
  assert.throws(()=>store.answerQuestion(run.id,question.id,'不属于我的问题',{type:'agent',id:'agent_tester'}),/待回答问题/);
  const answer=store.handoffDispatch(b.id,'agent_analyst','字段为 name');
  assert.equal(answer.replyToMessageId,question.id);assert.equal(answer.recipient.id,'agent_analyst');
  assert.equal(store.memberInputMessages(a.id,{includeCurrent:true}).find(row=>row.id===answer.id).originalRequest,'请澄清接口字段');
  assert.equal(store.memberInputMessages(a.id).find(row=>row.id===answer.id).originalRequest,undefined);
  assert.equal(store.getDispatch(a.id).status,'queued');assert.ok(store.getDispatch(a.id).messageIds.includes(answer.id));
  assert.equal(store.claimDispatch(run.id).id,a.id);
 }finally{store.close();}
});

// Exercise the real dispatch/persistence/prompt path with a controlled CLI;
// this is protocol regression coverage, not real-model acceptance.
for (const scenario of ['single', 'corrected', 'repeated', 'mixed', 'consultation']) {
  test(`routing feedback: ${scenario} preserves work and never silently loses a handoff`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'af-routing-feedback-'));
    let store = createCatalogFixtureStore({ databasePath: join(root, 'state.sqlite'), workspaceRoot: join(root, 'work') });
    t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
    const executable = join(root, 'provider.mjs'), fixed = join(root, 'fixed');
    await writeFile(executable, `#!/usr/bin/env node
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {askUserFixture} from ${JSON.stringify(new URL('./helpers/provider-ask-user.mjs',import.meta.url).href)};

const system=readFileSync(process.argv[process.argv.indexOf('--append-system-prompt-file')+1],'utf8'),prompt=process.argv.at(-1);
const manager=JSON.parse(system.match(/可咨询角色：(.*)/)[1]).find(x=>x.taskRole==='manager').id;
const isManager=system.includes('managerDecision 用 nextNodeId'),scenario=${JSON.stringify(scenario)};
let result;
if(isManager){
 const correction=prompt.includes('协调纠错反馈'),done=existsSync('delivery.txt');
 if(correction&&!prompt.includes('本次没有建立派工、咨询或验收'))throw Error('missing precise rejection');
 if(!done)writeFileSync('manager-note.txt','真实文件事实保留');
 const decision={nextNodeId:'requirements',nextAgentId:'agent_analyst',instruction:'EXACT_WORKER_INSTRUCTION: 仅写 delivery.txt 内容 delivered',rationale:'独立准备'};
 if(done)result={summary:'员工已交接',managerDecision:{nextNodeId:null,nextAgentId:null}};
 else if(scenario==='repeated'&&!existsSync(${JSON.stringify(fixed)})||scenario==='corrected'&&!correction)result={summary:'派工报告仍保留',managerDecision:{...decision,unexpected:true}};
 else if(scenario==='mixed'&&!correction)result={summary:'混用决定',managerDecision:decision,consultation:{audience:'human',question:'不得真的创建此问题'}};
 else if(scenario==='consultation'&&!correction)result={summary:'咨询目标无效',consultation:{recipientAgentId:'missing',question:'不得真的创建此问题'}};
 else result={summary:'概要不替代完整定向指令',managerDecision:decision};
}else{
 if(!prompt.includes('EXACT_WORKER_INSTRUCTION'))throw Error('instruction was lost');
 writeFileSync('delivery.txt','delivered');result={summary:'员工结果',handoff:{recipientAgentId:manager}};
}
console.log(JSON.stringify({type:'result',is_error:false,result:JSON.stringify(result)}));
`, { mode: 0o700 });
    for (const agent of store.listAgents()) store.updateAgent(agent.id, { runtime: { provider: 'claude-code', executable } });
    const task = store.createTask({managerAgentId:'system_project_manager', title: '派工协议验收', objective: '验证完整指令及拒收反馈', memberAgentIds: store.listTeams()[0].memberAgentIds, workflowTemplateId: 'software_delivery' });
    const run = store.createRun(task.id), options = { runFilesRoot: join(root, 'audit') };
    await executeRun(store, run.id, options);
    let w = store.getRunWorkspace(run.id);
    if (scenario === 'repeated') {
      assert.equal(w.run.status, 'failed'); assert.equal(w.traces.length, 2);
      assert.equal(w.dispatches.length, 1); assert.equal(w.dispatches[0].status, 'cancelled');
      assert.ok(w.traces.every(trace => trace.status === 'failed' && trace.agentId === run.manager.id));
      assert.equal(store.prepareRunPatrol(run.id), false);
      await executeRun(store, run.id, options); assert.equal(store.getRunWorkspace(run.id).traces.length, 2);
      const d = w.dispatches[0]; assert.equal(d.routingCorrectionCount, 1);
      // Reopening the Store must not erase feedback or permit a patrol loop.
      store.close(); store = createCatalogFixtureStore({ databasePath: join(root, 'state.sqlite'), workspaceRoot: join(root, 'work') });
      assert.deepEqual(store.getDispatch(d.id).routingError, d.routingError);
      assert.equal(store.prepareRunPatrol(run.id), false);
      assert.throws(() => store.submitHumanMessage(run.id, { content: '无关新指令' }), /错误中断/);
      await writeFile(fixed, 'allow correction');
      store.retryFailedOrchestration(run.id);
      assert.equal(store.getDispatch(d.id).routingCorrectionCount, 0);
      await executeRun(store, run.id, options); w = store.getRunWorkspace(run.id);
    }
    assert.equal(w.run.status, 'awaiting_acceptance'); assert.equal(w.pendingQuestions.length, 0);
    const managerTraces = w.traces.filter(trace => trace.agentId === run.manager.id);
    if (scenario !== 'single') {
      assert.equal(managerTraces[0].status, 'failed');
      assert.equal(managerTraces[1].dispatchId, managerTraces[0].dispatchId);
      assert.equal(managerTraces[1].providerSessionId, managerTraces[0].providerSessionId);
      assert.equal(managerTraces[1].sessionMode, 'resume');
      const errors = w.events.filter(event => event.type === 'run.routing_incomplete');
      assert.equal(errors.length, scenario === 'repeated' ? 2 : 1);
      assert.equal(errors[0].data.correctionScheduled, true);
      if (scenario === 'repeated') assert.equal(errors[1].data.correctionScheduled, false);
      assert.ok(w.artifacts.some(artifact => artifact.traceId === managerTraces[0].id && artifact.name === 'manager-note.txt'));
      assert.ok(w.messages.some(message => message.traceId === managerTraces[0].id));
    }
    const workers = w.traces.filter(trace => trace.agentId !== run.manager.id);
    assert.equal(workers.length, 1); assert.equal(workers[0].status, 'completed');
    assert.ok(w.messages.every(message => message.sender.type !== 'system'));
    assert.ok(w.dispatches.every(item => ['done','cancelled'].includes(item.status)));
    assert.equal((await readFile(join(w.run.task.workspacePath, 'delivery.txt'), 'utf8')), 'delivered');
    store.confirmRunCompletion(run.id); assert.equal(store.getRun(run.id).status, 'completed');
  });
}


for (const scenario of ['manager', 'employee', 'same', 'empty', 'missing']) {
  test(`ask_user ignores late reports without losing the question: ${scenario}`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'af-consultation-report-'));
    const databasePath = join(root, 'state.sqlite');
    let store = createCatalogFixtureStore({ databasePath, workspaceRoot: join(root, 'work') });
    t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
    const executable = join(root, 'provider.mjs'), started = join(root, 'started');
    await writeFile(executable, `#!/usr/bin/env node
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {askUserFixture} from ${JSON.stringify(new URL('./helpers/provider-ask-user.mjs',import.meta.url).href)};
const system=readFileSync(process.argv[process.argv.indexOf('--append-system-prompt-file')+1],'utf8');
const manager=JSON.parse(system.match(/可咨询角色：(.*)/)[1]).find(x=>x.taskRole==='manager').id;
const scenario=${JSON.stringify(scenario)};let result;
if(!existsSync(${JSON.stringify(started)})){
 writeFileSync(${JSON.stringify(started)},'consulted');
 await askUserFixture([{question:'请确认是否继续交付？',reason:'需用户决定'}]);
 result={};
 if(scenario!=='missing')result.summary=scenario==='same'?'  请确认是否继续交付？  ':scenario==='empty'?'':'H3耗时108分钟，Seedance耗时15分钟。';
}else if(system.includes('managerDecision 用 nextNodeId'))result={summary:'已收到确认，提交人类验收。',managerDecision:{nextNodeId:null,nextAgentId:null}};
else result={summary:'已收到确认，交回经理。',handoff:{recipientAgentId:manager}};
console.log(JSON.stringify({type:'result',is_error:false,result:JSON.stringify(result)}));
`, { mode: 0o700 });
    for (const employee of store.listAgents()) store.updateAgent(employee.id, { runtime: { provider: 'claude-code', executable } });
    const manager = store.listAgents().find(employee => employee.kind === 'manager');
    const task = store.createTask({managerAgentId:manager.id, title: '咨询报告保留', objective: '回答耗时后再向人类澄清。', memberAgentIds: [manager.id, 'agent_analyst'] });
    const run = store.createRun(task.id);
    const input = store.submitHumanMessage(run.id, { content: '两路视频分别用了多久？', ...(scenario === 'employee' ? { recipientAgentId: 'agent_analyst' } : {}) });
    const options = { runFilesRoot: join(root, 'audit') };
    await executeRun(store, run.id, options);
    let workspace = store.getRunWorkspace(run.id);
    assert.equal(workspace.run.status, 'awaiting_human');
    assert.equal(workspace.pendingQuestions.length, 1);
    const question = workspace.pendingQuestions[0];
    assert.equal(workspace.messages.length, 2, 'late provider output does not become a new report');
    assert.ok(question.startMessageId);
    const parent = workspace.dispatches.find(delivery => delivery.waitingMessageId === question.id);
    assert.equal(parent.status, 'waiting');
    store.close(); store = createCatalogFixtureStore({ databasePath, workspaceRoot: join(root, 'work') });
    assert.equal(store.getRunWorkspace(run.id).messages.filter(message => message.content.includes('H3耗时108分钟')).length, 0);
    const answer = store.answerQuestion(run.id, question.id, '继续交付', { type: 'human', id: 'human_operator', name: '你' });
    assert.equal(answer.replyToMessageId, question.id);
    await executeRun(store, run.id, options);
    workspace = store.getRunWorkspace(run.id);
    assert.equal(workspace.run.status, 'awaiting_acceptance');
    assert.equal(workspace.pendingQuestions.length, 0);
    assert.equal(workspace.messages.filter(message => message.content.includes('H3耗时108分钟')).length, 0);
    assert.ok(workspace.dispatches.every(delivery => ['done', 'cancelled'].includes(delivery.status)));
    store.confirmRunCompletion(run.id); assert.equal(store.getRun(run.id).status, 'completed');
    assert.equal(store.getRunMessage(run.id, input.message.id).content, '两路视频分别用了多久？');
  });
}

test('human message request IDs replay atomically across state changes and persistent restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'af-message-idempotency-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = join(root, 'state.sqlite');
  let store = createFixtureStore({ databasePath });
  t.after(() => store.close());
  const run = store.createRun(store.listTasks()[0].id);
  const command = { content: '稳定逻辑发送', clientRequestId: 'request-original-001' };
  const first = store.submitHumanMessage(run.id, command, { initialize: true });
  assert.equal(first.replayed, false);
  assert.equal(first.message.clientRequestId, command.clientRequestId);
  assert.equal(store.listDispatches(run.id).length, 2, 'first send keeps initial manager and message dispatches');
  const before = store.snapshot();
  assert.deepEqual(store.submitHumanMessage(run.id, command, { initialize: true }), { ...first, replayed: true });
  assert.deepEqual(store.snapshot(), before, 'replay has no events, messages, state or dispatch mutations');
  for (const patch of [{content:'修改正文'}, {recipientAgentId:'agent_analyst'}, {replyToMessageId:'other_question'}, {attachmentIds:['other_attachment']}]) {
    assert.throws(() => store.submitHumanMessage(run.id, {...command, ...patch}, {initialize:true}), error => error.code === 'CLIENT_REQUEST_CONFLICT');
    assert.deepEqual(store.snapshot(), before);
  }
  for (const clientRequestId of [null, '', 'short', 'a'.repeat(101), 'request/invalid', 123]) assert.throws(() => store.submitHumanMessage(run.id, {...command,clientRequestId}), /clientRequestId/);
  const rollback = {content:'回滚后可以重新发送',clientRequestId:'request-rollback-001'};
  assert.throws(() => store.transaction(() => {store.submitHumanMessage(run.id,rollback,{initialize:true});throw Error('rollback');}), /rollback/);
  assert.deepEqual(store.snapshot(), before);
  assert.equal(store.submitHumanMessage(run.id, rollback).replayed, false);
  const projected = collaborationRecords(store.getRunWorkspace(run.id)).find(item => item.id === first.message.id);
  assert.equal(projected.clientRequestId,command.clientRequestId);
  assert.equal('clientRequest' in projected,false);
  store.updateRun(run.id,{status:'failed'});
  assert.equal(store.submitHumanMessage(run.id,command,{initialize:true}).message.id,first.message.id);
  assert.throws(()=>store.submitHumanMessage(run.id,{content:'新消息',clientRequestId:'new-request-failed'}),/错误中断/);
  store.updateRun(run.id,{status:'running'});
  for (let dispatch; (dispatch = store.claimDispatch(run.id));) store.completeDispatch(dispatch.id);
  store.requestHumanAcceptance(run.id);store.confirmRunCompletion(run.id);store.archiveTask(run.taskId);
  store.close();store=createFixtureStore({databasePath});
  const archived=store.snapshot();
  assert.deepEqual(store.submitHumanMessage(run.id,command,{initialize:true}),{...first,replayed:true});
  assert.deepEqual(store.snapshot(),archived);
  assert.throws(()=>store.submitHumanMessage(run.id,{content:'归档新消息',clientRequestId:'new-request-archived'}),/归档/);
});

test('keyed exact answers retain attachment scope, pending questions and first-send rollback', () => {
  const store=createFixtureStore();
  try {
    const task=store.listTasks()[0],run=store.createRun(task.id);
    const input={content:'原命令',clientRequestId:'request-shared-run'};
    const other=store.createTask({managerAgentId:'system_project_manager',title:'隔离 Run',objective:'范围',memberAgentIds:task.memberAgentIds,workflowTemplateId:task.workflowTemplateId,workspacePath:task.workspacePath});
    const otherRun=store.createRun(other.id);
    const foreign=store.registerRunAttachment(otherRun.id,{id:'attachment_11111111-2222-4333-8444-555555555555',name:'a.txt',path:'attachments/attachment_11111111-2222-4333-8444-555555555555/a.txt',bytes:1,sha256:'a'.repeat(64)});
    const before=store.snapshot();
    assert.throws(()=>store.submitHumanMessage(run.id,{...input,attachmentIds:[foreign.id]},{initialize:true}),/附件不属于/);
    assert.deepEqual(store.snapshot(),before,'initial dispatches roll back when message validation fails');
    const first=store.submitHumanMessage(run.id,input),second=store.submitHumanMessage(otherRun.id,input);
    assert.notEqual(first.message.id,second.message.id,'same key is scoped by Run');
    store.claimDispatch(run.id);
    const question=store.askQuestion(store.listDispatches(run.id)[0].id,{audience:'human',question:'精确回复此问题'});
    const attachment=store.registerRunAttachment(run.id,{...foreign,id:'attachment_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',path:'attachments/attachment_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/a.txt'});
    const answer={content:'',attachmentIds:[attachment.id],replyToMessageId:question.id,clientRequestId:'request-exact-answer'};
    const receipt=store.submitHumanMessage(run.id,answer,{initialize:true});
    for (const patch of [{content:null},{content:{}},{recipientAgentId:42},{replyToMessageId:[]},{attachmentIds:'invalid'}]) {
      assert.throws(() => store.submitHumanMessage(run.id, {...answer, ...patch}), /类型应为/);
    }
    assert.equal(receipt.message.replyToMessageId,question.id);assert.equal(receipt.message.recipient.id,question.sender.id);
    const after=store.snapshot();assert.deepEqual(store.submitHumanMessage(run.id,answer,{initialize:true}),{...receipt,replayed:true});assert.deepEqual(store.snapshot(),after);
    assert.throws(()=>store.submitHumanMessage(run.id,{...answer,clientRequestId:'request-new-answer'}),/待回答问题/);
    assert.throws(()=>store.submitHumanMessage(run.id,{...answer,attachmentIds:[]}),error=>error.code==='CLIENT_REQUEST_CONFLICT');
  } finally { store.close(); }
});

// Codex rejects an output schema unless every object is closed and requires every
// property; Claude Code accepts the same shape. Returns the visited object paths.
function assertStrictSchema(schema, path = '$', visited = []) {
  for (const [index, item] of (schema.anyOf || []).entries()) assertStrictSchema(item, `${path}|${index}`, visited);
  const types = [].concat(schema.type ?? []);
  if (types.includes('object')) {
    assert.equal(schema.additionalProperties, false, `${path} must be closed`);
    assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort(), `${path} must require every property`);
    visited.push(path);
    for (const [key, item] of Object.entries(schema.properties)) assertStrictSchema(item, `${path}.${key}`, visited);
  }
  if (types.includes('array')) assertStrictSchema(schema.items, `${path}[]`, visited);
  return visited;
}
const branchKeys = schema => schema.anyOf.map(item => Object.keys(item.properties).join(','));

test('manager coordination schema is strict, exclusive and follows the task kind', t => {
  for (const automation of [false, true]) {
    const schema = managerOutputSchema({ automation });
    const visited = assertStrictSchema(schema);
    t.diagnostic(`${automation ? 'automation' : 'task'} schema: ${visited.length} closed objects`);
    assert.deepEqual(Object.keys(schema.properties), ['summary', 'coordination']);
    // Exactly one coordination choice: each branch is a closed object with a single key.
    assert.deepEqual(branchKeys(schema.properties.coordination), ['managerDecision', 'handoff', 'consultation', ...(automation ? ['automationFailure'] : [])]);
    const [decision, , consultation] = schema.properties.coordination.anyOf.map(item => Object.values(item.properties)[0]);
    // Decision forms cannot be mixed: single, batch, wait and acceptance are separate branches.
    assert.deepEqual(branchKeys(decision), ['nextNodeId,nextAgentId,instruction,rationale', 'assignments,rationale', 'wait,rationale', 'nextNodeId,nextAgentId,rationale']);
    const [single, batch, wait, acceptance] = decision.anyOf;
    assert.deepEqual(single.properties.nextNodeId, { type: 'string' });
    assert.deepEqual(batch.properties.assignments.items.properties.instruction, { type: 'string' }, 'every batch item carries the instruction the Store requires');
    assert.deepEqual(wait.properties.wait, { type: 'boolean', enum: [true] });
    assert.deepEqual([acceptance.properties.nextNodeId, acceptance.properties.nextAgentId], [{ type: 'null' }, { type: 'null' }]);
    assert.deepEqual(consultation.properties.audience?.enum, automation ? ['agent'] : undefined);
    t.diagnostic(`coordination=${JSON.stringify(branchKeys(schema.properties.coordination))} decision=${JSON.stringify(branchKeys(decision))}`);
  }
});

test('strict coordination maps to the protocol; output without coordination is unchanged', t => {
  const batch = [{ nextNodeId: 'requirements', nextAgentId: 'agent_analyst', instruction: '整理需求' }, { nextNodeId: 'design', nextAgentId: 'agent_designer', instruction: '准备设计' }];
  const strict = coordination => ({ kind: 'node_result', summary: '经理说明', managerDecision: null, consultation: null, rawResponse: '{}', coordination });
  const cases = [
    ['single', { managerDecision: { nextNodeId: 'requirements', nextAgentId: 'agent_analyst', instruction: null, rationale: '交给产品' } }, { managerDecision: { nextNodeId: 'requirements', nextAgentId: 'agent_analyst', rationale: '交给产品' } }],
    ['batch', { managerDecision: { assignments: batch, rationale: null } }, { managerDecision: { assignments: batch } }],
    ['wait', { managerDecision: { wait: true, rationale: '等待需求分析' } }, { managerDecision: { wait: true, rationale: '等待需求分析' } }],
    ['acceptance', { managerDecision: { nextNodeId: null, nextAgentId: null, rationale: null } }, { managerDecision: { nextNodeId: null, nextAgentId: null } }],
    ['handoff', { handoff: { recipientAgentId: 'agent_tester' } }, { handoff: { recipientAgentId: 'agent_tester' } }],
    ['consultation', { consultation: { audience: 'human', recipientAgentId: null, question: '范围？', questionType: null, routingReason: null } }, { consultation: { audience: 'human', recipientAgentId: null, question: '范围？', questionType: null, routingReason: null } }],
    ['automationFailure', { automationFailure: '缺少数据源' }, { automationFailure: '缺少数据源' }],
  ];
  for (const [name, coordination, expected] of cases) {
    const mapped = normalizeManagerOutput(strict(coordination));
    t.diagnostic(`${name}: ${JSON.stringify(coordination)} -> ${JSON.stringify(Object.fromEntries(Object.keys(expected).map(key => [key, mapped[key]])))}`);
    assert.ok(!Object.hasOwn(mapped, 'coordination'));
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(mapped[key], value, `${name} ${key}`);
    assert.equal(mapped.summary, '经理说明'); assert.equal(mapped.rawResponse, '{}', 'rawResponse keeps the provider text');
  }
  // Without coordination the provider did not enforce the schema: the prompt protocol applies as is.
  for (const output of [{ summary: '只有正文', managerDecision: null }, { summary: '缺目标', managerDecision: { rationale: '缺少必填字段' } }, { summary: '文本', coordination: '不是对象' }]) {
    assert.equal(normalizeManagerOutput(output), output, JSON.stringify(output));
  }
  // A non-enforcing provider that fills two branches keeps both, so acceptDelivery still rejects the mix.
  const mixed = normalizeManagerOutput(strict({ managerDecision: { wait: true }, consultation: { audience: 'agent', recipientAgentId: 'agent_tester', question: '?' } }));
  assert.ok(mixed.managerDecision && mixed.consultation);
  t.diagnostic('unenforced output is returned unchanged; a mixed coordination object keeps both choices for rejection');
  const store = createFixtureStore();
  try {
    const run = store.createRun(store.listTasks()[0].id);
    store.updateRun(run.id, { status: 'running' }); store.setTaskStatus(run.taskId, 'running');
    const delivery = { id: 'strict-manager', recipientAgentId: run.manager.id };
    assert.equal(scheduleManagerFollowup(store, run.id, delivery, normalizeManagerOutput(strict(cases[1][1])).managerDecision).scheduled, 'assignments');
    const single = normalizeManagerOutput(strict({ managerDecision: { nextNodeId: 'testing', nextAgentId: 'agent_tester', instruction: null, rationale: null } })).managerDecision;
    assert.equal(scheduleManagerFollowup(store, run.id, { id: 'strict-single', recipientAgentId: run.manager.id }, { ...single, instruction: '经理说明' }).scheduled, 'handoff');
    t.diagnostic(`mapped decisions scheduled ${store.listDispatches(run.id).map(item => `${item.purpose}->${item.recipientAgentId}`).join(', ')}`);
  } finally { store.close(); }
});

test('all runtime manager turns receive the strict schema and employee handoffs may use prose', async t => {
  for (const provider of ['claude-code', 'codex', 'dsh', 'gemini', 'qwen', 'cursor', 'kimi', 'pi', 'opencode']) {
    const root = await mkdtemp(join(tmpdir(), 'af-manager-schema-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const executable = join(root, 'provider');
    await writeFile(executable, '#!/bin/sh\nexit 1\n', { mode: 0o700 }); // never spawned: invoke is injected
    const store = createCatalogFixtureStore({ workspaceRoot: join(root, 'work') }); t.after(() => store.close());
    const manager = store.createAgent({ name: `Schema ${provider}`, runtime: { provider, executable } });
    const task = store.createTask({ title: '严格协调', objective: '派工后提交验收', managerAgentId: manager.id, memberAgentIds: [manager.id, 'agent_analyst'], workflowTemplateId: 'software_delivery' });
    const run = store.createRun(task.id), turns = [];
    const invoke = async request => {
      const trace = store.getRunWorkspace(run.id).traces.find(item => item.id === request.traceId);
      const turn = { type: trace.type, agentId: trace.agentId, directory: request.traceDirectory, schema: request.outputSchema || null,
        schemaFile: request.schemaPath ? JSON.parse(await readFile(request.schemaPath, 'utf8')) : null, schemaPath: request.schemaPath || null };
      turns.push(turn);
      if (trace.type !== 'manager') return { finalText: '需求已整理：登录页支持邮箱验证码。' };
      const first = turns.filter(item => item.type === 'manager').length === 1;
      const summary = first ? '安排需求分析' : '提交验收';
      turn.finalText = JSON.stringify({ summary, coordination: { managerDecision: first
        ? { nextNodeId: 'requirements', nextAgentId: 'agent_analyst', instruction: '整理登录需求', rationale: null }
        : { nextNodeId: null, nextAgentId: null, rationale: '需求已交付' } } });
      return { finalText: turn.finalText };
    };
    await executeRun(store, run.id, { runFilesRoot: join(root, 'audit'), invoke });
    t.diagnostic(`${provider}: ${turns.map(item => `${item.type}(${item.schema ? 'schema' : 'prompt'})`).join(' -> ')}; run=${store.getRun(run.id).status}`);
    assert.deepEqual(turns.map(item => `${item.type}:${item.agentId}`), [`manager:${run.manager.id}`, 'node:agent_analyst', `manager:${run.manager.id}`]);
    for (const turn of turns) {
      const expected = turn.type === 'manager' ? managerOutputSchema() : null;
      assert.deepEqual(turn.schema, expected, `${provider} ${turn.type} schema`);
      assert.deepEqual(turn.schemaFile, expected, `${provider} ${turn.type} schema file`);
      if (expected) assert.equal(turn.schemaPath, join(turn.directory, 'internal', 'provider-schema.json'));
    }
    // Every runtime ends with the same protocol decisions; strict nulls are gone.
    const protocol = [{ nextNodeId: 'requirements', nextAgentId: 'agent_analyst', instruction: '整理登录需求' }, { nextNodeId: null, nextAgentId: null, rationale: '需求已交付' }];
    for (const [index, turn] of turns.filter(item => item.type === 'manager').entries()) {
      const accepted = JSON.parse(await readFile(join(turn.directory, 'internal', 'accepted-node-result.json'), 'utf8'));
      assert.equal(accepted.rawResponse, turn.finalText, 'rawResponse keeps the provider text');
      assert.ok(!Object.hasOwn(accepted, 'coordination'), 'the stored result uses the protocol fields');
      assert.deepEqual(accepted.managerDecision, protocol[index]);
      t.diagnostic(`${provider} accepted managerDecision ${JSON.stringify(accepted.managerDecision)}`);
    }
    assert.equal(store.getRun(run.id).status, 'awaiting_acceptance');
    assert.ok(!store.getRunWorkspace(run.id).events.some(item => item.type === 'run.routing_incomplete'), 'no coordination correction was needed');
  }
});

test('multiple mentions share one message with atomic, idempotent per-member delivery', t => {
  const store = createFixtureStore();
  t.after(() => store.close());
  const run = store.createRun(store.listTasks()[0].id);
  const ids = [run.manager.id, 'agent_engineer'];
  const input = { content: '请两位分别核实', clientRequestId: 'multi-recipient-001', recipientAgentIds: [...ids, ids[0]] };
  const before = store.snapshot();
  for (const patch of [{recipientAgentIds:[ids[0],'outsider']},{recipientAgentIds:[]},{recipientAgentId:ids[0]},{replyToMessageId:'question'}]) {
    assert.throws(() => store.submitHumanMessage(run.id,{...input,...patch},{initialize:true}));
    assert.deepEqual(store.snapshot(),before);
  }
  const {message} = store.submitHumanMessage(run.id, input);
  assert.deepEqual(message.recipient.members.map(item => item.id),ids);
  const replay = store.submitHumanMessage(run.id,{...input,recipientAgentIds:[...ids].reverse()});
  assert.equal(replay.message.id,message.id);
  assert.equal(replay.replayed,true);
  requestHumanIntervention(store,run.id,message.id);
  const deliveries = store.listDispatches(run.id).filter(item => item.sourceMessageId === message.id);
  assert.deepEqual(deliveries.map(item=>item.recipientAgentId).sort(),[...ids].sort());
  assert.equal(store.getRunWorkspace(run.id).messages.filter(item=>item.content===input.content).length,1);
});

test('paged group inquiries count distinct addressed senders, including replies outside the page', t => {
  const store = createFixtureStore();
  t.after(() => store.close());
  const run = store.createRun(store.listTasks()[0].id);
  const members = run.participants.filter(member => member.type !== 'human').slice(0, 4);
  assert.equal(members.length, 4);
  for (const total of [2, 3, 4]) {
    const recipients = members.slice(0, total);
    const question = store.addMessage({runId: run.id, kind: 'inquiry', recipients, content: '请分别回复'});
    const reply = (sender, kind = 'inquiry_answer') => store.addMessage({
      runId: run.id, sender, recipientHuman: true, replyToMessageId: question.id, kind, content: '回执'
    });
    const first = reply(recipients[0]);
    const read = () => {
      const page = store.getRunCollaboration(run.id, {before:first.id, limit:1});
      assert.deepEqual(page.selected, [question.id]);
      return collaborationRecords(page.workspace).find(row => row.id === question.id);
    };
    reply(recipients[0]);
    reply({type:'agent', id:'other', name:recipients[1].name});
    reply(recipients[1], 'manual_stop');
    assert.equal(read().replyProgress.answered, 1);
    assert.equal(read().statusCode, 'waiting');
    assert.deepEqual(read().replyProgress.members.map(member => member.state), ['answered', ...Array(total - 1).fill('pending')]);
    for (const member of recipients.slice(1).reverse()) reply(member);
    const result = read();
    assert.equal(result.replyProgress.answered, total);
    assert.equal(result.statusCode, 'answered');
    assert.deepEqual(result.replyProgress.members.map(member => member.id), recipients.map(member => member.id));
  }
});

test("structured result correction resumes the observed session and never wraps invalid text", async () => {
  const {runWithResultValidation} = await import("../server/runtime/structured-result.mjs");
  const input = {outputSchema:{type:"object",required:["reply"],additionalProperties:false,properties:{reply:{type:"string"}}},prompt:"perform the original work",onPrompt(){}};
  const answers = ['ordinary prose','{"reply":1}','{"reply":"fixed"}'];
  const prompts = [];
  const result = await runWithResultValidation(input, async turn => {
    prompts.push(turn.prompt);
    if (prompts.length === 1) await turn.onEvent({providerEventType:"thread.started",data:{sessionId:"observed-session"}});
    else {
      assert.equal(turn.session.sessionId,"observed-session");
      assert.equal(turn.session.resume,true);
      assert.equal(turn.onPrompt,undefined);
      assert.ok(!turn.prompt.includes(input.prompt));
    }
    return {finalText:answers.shift()};
  });
  assert.deepEqual(result,{finalText:'{"reply":"fixed"}'});
  assert.equal(prompts.length,3);
  let attempts=0;
  await assert.rejects(runWithResultValidation(input, async turn => {
    attempts++;
    await turn.onEvent({providerEventType:"thread.started",data:{sessionId:"observed-session"}});
    return {finalText:'{"reply":"ok","unknown":true}'};
  }),error=>error.retryable===false);
  assert.equal(attempts,3);
});

test('handover covers every collaboration page, including the employee’s own replies and peer instructions', t => {
  const root = mkdtempSync(join(tmpdir(), "baton-history-pages-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const store = createCatalogFixtureStore({workspaceRoot:join(root,"work")});
  t.after(()=>store.close());
  const task = store.createTask({managerAgentId:'system_project_manager',title:'所有协作',objective:'start-here',memberAgentIds:store.listTeams()[0].memberAgentIds,workflowTemplateId:'software_delivery'});
  const run = store.createRun(task.id);
  const other = store.createTask({managerAgentId:'system_project_manager',title:'其他任务',objective:'private',memberAgentIds:store.listTeams()[0].memberAgentIds,workflowTemplateId:'software_delivery'});
  store.addMessage({runId:store.createRun(other.id).id,content:'foreign-secret'});
  store.transaction(()=>{
    for (let i=0; i<105; i++) store.addMessage({runId:run.id,content:'question-'+i,recipientAgentId:'agent_designer'});
  });
  const from = {type:'agent',id:'agent_analyst',name:'分析'};
  store.addMessage({runId:run.id,sender:from,content:'own-reply',kind:'handoff'});
  const records = store.runHandoverRecords(run.id);
  const ids = [];
  let before;
  do {
    const page = store.getRunCollaboration(run.id,{before, limit:30});
    ids.unshift(...page.selected);
    before = page.hasMore ? page.nextBefore : null;
  } while (before);
  assert.deepEqual(records.map(record=>record.id),ids);
  assert.equal(records.length,107);
  assert.equal(records[0].content,'start-here');
  assert.equal(records.at(-1).content,'own-reply');
  assert.ok(!JSON.stringify(records).includes('foreign-secret'));
});

test('plain consultation answers close nested waits without scheduling the requesters',t=>{
  const store=createFixtureStore();t.after(()=>store.close());
  const run=store.createRun(store.listTasks()[0].id);
  const a=store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'node'});
  store.claimDispatch(run.id);
  store.askQuestion(a.id,{audience:'agent',recipientAgentId:'agent_engineer',question:'接口？'});
  const b=store.claimDispatch(run.id);
  const q=store.askQuestion(b.id,{audience:'agent',recipientAgentId:'agent_tester',question:'已验证？'});
  const c=store.claimDispatch(run.id);
  const reply=store.answerQuestion(run.id,q.id,'已验证',{type:'agent',id:c.recipientAgentId,name:'C'});
  store.completeDispatch(c.id);
  assert.equal(reply.replyToMessageId,q.id);
  assert.deepEqual([a,b,c].map(d=>store.getDispatch(d.id).status),['done','done','done']);
  assert.deepEqual(store.pendingQuestions(run.id),[]);
  assert.equal(store.claimDispatch(run.id),null);
});

test('acceptance survives parallel questions, including the manager, until explicitly reopened', () => {
  const store = createFixtureStore();
  try {
    const run = store.createRun(store.listTasks()[0].id), id = run.id;
    store.updateRun(id, { deliveryReview: { verdict: 'pass', findings: ['原始评审'] } });
    store.requestHumanAcceptance(id, { summary: '原始验收' });
    const original = store.getRun(id);
    const question = { content: '各自说明一下结果', recipientAgentIds: ['agent_analyst', run.manager.id], clientRequestId: 'question-1' };
    const sent = store.submitHumanMessage(id, question, { initialize: true });
    assert.equal(sent.interactionOnly, true);
    assert.equal(store.getRunTask(id).status, 'awaiting_acceptance');
    const both = [store.claimDispatch(id), store.claimDispatch(id)];
    for (const d of both) {
      assert.equal(d.purpose, 'inquiry');
      assert.ok(store.canExecuteDispatch(d.id));
      assert.equal(store.getRun(id).status, 'awaiting_acceptance');
      assert.equal(store.prepareRunPatrol(id), false);
      store.completeDispatch(d.id);
    }
    store.syncWaiting(id);
    assert.equal(store.prepareRunPatrol(id), false);
    assert.deepEqual(store.getRun(id).acceptanceRequest, original.acceptanceRequest);
    assert.deepEqual(store.getRun(id).deliveryReview, original.deliveryReview);
    assert.throws(() => store.submitHumanMessage(id, {...question, resumeExecution:true}), /clientRequestId/);
    assert.throws(() => store.submitHumanMessage(id, {content:'修改',resumeExecution:true,recipientAgentId:'missing'}), /不属于/);
    assert.equal(store.getRun(id).status, 'awaiting_acceptance');
    const change = { content:'请补一个示例', recipientAgentId:'agent_analyst', resumeExecution:true, clientRequestId:'change-1' };
    assert.ok(store.submitHumanMessage(id,change).resumed);
    assert.ok(store.submitHumanMessage(id,change).replayed);
    assert.equal(store.getRunTask(id).status, 'running');
    assert.equal(store.getRun(id).acceptanceRequest,null);
    assert.equal(store.getRun(id).deliveryReview,null);
    assert.throws(() => store.submitHumanMessage(id,{...change,clientRequestId:'change-2'}), /待验收/);
    assert.deepEqual(store.listDispatches(id).filter(d=>d.status==='queued').map(d=>d.purpose),['instruction']);
  } finally { store.close(); }
});
