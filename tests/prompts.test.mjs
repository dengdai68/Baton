import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, chmod, copyFile, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { taskPrompt, communicationPrompt, prepareSessionInput } from '../server/prompts.mjs';
import { runClaudeCodeCli, runCodexCli, promptSnapshot, separateRuntimeSession } from '../server/runtime/local-cli.mjs';
import { withHistoryTools, historyInstructions } from '../server/history/bridge.mjs';
import { createFixtureStore } from './fixture-store.mjs';
import { classifyEvent, retainsConsoleEvent } from '../client/console-projections.mjs';
import { executeRun, scheduleManagerFollowup } from '../server/orchestrator.mjs';

const taskInput = () => ({
  task: { title: '目标', objective: 'TASK_OBJECTIVE', workspacePath: '/work', repositorySources: [], repositoryBindings: {}, workflowSnapshot: { nodes: [{ id: 'first', title: 'CURRENT_WORK', deliverable: 'CURRENT_DELIVERY' }, { id: 'second', title: 'OTHER_NODE_SECRET' }] } },
  run: { id: 'run-one', manager:{id:'coordinator'} }, node: { id: 'first', title: 'CURRENT_WORK', description:'CURRENT_NODE_DESCRIPTION', deliverable: 'CURRENT_DELIVERY', artifactPaths: ['docs/first'] },
  trace: { id: 'trace-one' }, agent: { id: 'worker', name: '员工', kind: 'business', systemPrompt: 'PERSONA_RULE' }, directory: '/trace', cwd: '/work',
  workflowContext: { path: '/records/run-one/workflow/frozen/workflow.md', sha256: 'a'.repeat(64) },
  workspace: { traces: [], pendingQuestions: [], decisions: [], artifacts: [] }, messages: [], roster: [{ id: 'worker', name: '员工' }], mode: 'node', delivery: { messageIds: [], attempts: 1 }, session: { resume: false }
});

test('routing feedback is explicit current input, not a stale error or a role message', () => {
  const input = taskInput();
  input.delivery = { ...input.delivery, lastErrorKind:'routing', lastError:'EXACT_REJECTION', routingError:{traceId:'rejected-trace',message:'EXACT_REJECTION'} };
  const correction = taskPrompt(input);
  assert.equal(correction.prompt.match(/EXACT_REJECTION/g).length, 1);
  assert.match(correction.prompt,/rejected-trace/); assert.match(correction.prompt,/不要重复已完成的业务操作/);
  assert.deepEqual(input.messages, []);
  delete input.delivery.routingError;
  const resolved = taskPrompt(input);
  assert.doesNotMatch(resolved.prompt,/EXACT_REJECTION|协调纠错反馈/);
});

test('workflow is manager-only file context; complete graph never enters system or current input', () => {
  const input = taskInput(), worker = taskPrompt(input);
  assert.match(worker.systemPrompt, /PERSONA_RULE|任务工作目录：\/work/);
  assert.doesNotMatch(worker.prompt, /PERSONA_RULE|任务工作目录：|工作流定义|OTHER_NODE_SECRET/);
  assert.doesNotMatch(worker.systemPrompt, /OTHER_NODE_SECRET/);
  assert.match(worker.systemPrompt, /可咨询角色：/);
  assert.doesNotMatch(worker.prompt, /可咨询角色：/);
  assert.match(worker.prompt, /CURRENT_DELIVERY|TASK_OBJECTIVE/);
  assert.match(worker.prompt, /CURRENT_NODE_DESCRIPTION/);
  const manager = taskPrompt({ ...input, agent: { ...input.agent, id:'coordinator', kind: 'manager' }, mode: 'manager' });
  assert.doesNotMatch(manager.systemPrompt, /OTHER_NODE_SECRET|CURRENT_DELIVERY/);
  assert.ok(manager.systemPrompt.includes(input.workflowContext.path + '\nSHA256：' + input.workflowContext.sha256));
  assert.match(manager.systemPrompt, /先用文件工具读取/);
  assert.doesNotMatch(manager.prompt, /OTHER_NODE_SECRET|CURRENT_DELIVERY|workflowNodeId/);
  const continued = taskPrompt({ ...input, session: { resume: true, inputContext: worker.inputContext } });
  assert.doesNotMatch(continued.prompt, /TASK_OBJECTIVE/);
  assert.doesNotMatch(continued.prompt, /CURRENT_DELIVERY/);
});


test('runtime handover is turn input, never system instructions, and only with a marker', () => {
  const input = taskInput();
  const plain = taskPrompt(input);
  assert.doesNotMatch(plain.prompt, /Runtime 交接|read_console/, 'no marker, no handover block');
  assert.doesNotMatch(plain.systemPrompt, /Runtime 交接|read_console/);
  const handover = { reason: 'runtime_changed', from: { provider: 'claude-code', model: '' }, previousSessionId: 'old', at: 'now' };
  const agent = { ...input.agent, runtime: { provider: 'codex', model: 'gpt-5.5' } };
  const switched = taskPrompt({ ...input, agent, history: {text:"history", count:1}, session: { ...input.session, handover } });
  assert.match(switched.prompt, /^Runtime 交接：Runtime 已从 Claude Code 切换为 Codex · gpt-5\.5/, 'the block leads the turn input');
  assert.doesNotMatch(switched.prompt, /baton tasks console/);
  assert.match(switched.prompt, /背景、规划、方案、进展/);
  assert.equal(switched.systemPrompt, plain.systemPrompt, 'system instructions stay byte-identical');
  const lost = taskPrompt({ ...input, agent, session: { ...input.session, handover: { reason: 'session_lost', from: { provider: 'codex', model: 'gpt-5.5' }, at: 'now' } } });
  assert.match(lost.prompt, /原生会话已丢失/); assert.match(lost.prompt, /背景、规划、方案、进展/);
  const chatContext = { conversation: { id: 'chat_one', kind: 'agent' }, message: { id: 'm1', sender: { id: 'human_operator' }, content: '继续' } };
  const chat = communicationPrompt({ agent, context: chatContext, cwd: '/work', messages: [], history: {text:"chat-history", count:1}, session: { handover } });
  assert.match(chat.prompt, /Runtime 交接：Runtime 已从 Claude Code 切换为 Codex · gpt-5\.5/);
  assert.match(chat.prompt, /chat-history/); assert.doesNotMatch(chat.prompt, /baton communications console/);
  assert.equal(chat.systemPrompt, communicationPrompt({ agent, context: chatContext, cwd: '/work', messages: [] }).systemPrompt);
});

for (const manager of [false,true]) for (const autonomous of [false,true]) test(`stable task instructions across dispatches (manager=${manager}, automation=${autonomous})`, t => {
  const input={...taskInput(),cwd:'/bound-repository'};
  if(manager)input.agent.id=input.run.manager.id;
  if(autonomous)input.task.kind='automation';
  const modes=[manager?'manager':'node',...(!manager?['instruction']:[]),'consultation',...(!autonomous?['inquiry']:[])];
  const first=taskPrompt({...input,mode:modes[0]});
  for(const mode of modes) {
    const traceId='trace-'+mode, directory='/private-traces/'+traceId, node={...input.node,id:'node-'+mode,title:'changed title',artifactPaths:['changed/location']};
    const result=taskPrompt({...input,trace:{id:traceId},directory,node,delivery:{...input.delivery,purpose:mode}});
    const delivery=JSON.parse(result.prompt.split('\n')[0].slice('当前投递：'.length));
    assert.deepEqual([delivery.purpose,delivery.traceId,delivery.outputDirectory],[mode,traceId,input.task.workspacePath]);
    assert.equal(result.systemPrompt,first.systemPrompt);
    assert.doesNotMatch(result.systemPrompt,/private-traces|changed title|changed\/location|trace-one|docs\/first/);
    assert.doesNotMatch(result.systemPrompt+result.prompt,/deliveryReview|独立问题清单/);
  }
  assert.match(first.systemPrompt,manager?/purpose 为 manager：你是任务级项目经理/:/purpose 为 node 或 instruction：完成本次待办/);
  assert.match(first.systemPrompt,/purpose 为 consultation：.*本轮只回答/);
  assert.match(first.systemPrompt,/按「当前投递」的 purpose 选择对应规则。/);
  if(autonomous) {
    assert.match(first.systemPrompt,/purpose 为 inquiry/);
    assert.doesNotMatch(first.systemPrompt,/audience（agent 或 human）|请求人类验收/);
    assert.match(first.systemPrompt,/可咨询角色：[^\n]*\n成员目录只列出本次自动化成员。.*baton agents list/);
  } else {
    assert.match(first.systemPrompt,/purpose 为 inquiry：.*若有真实操作或文件变化如实记录/);
    assert.match(first.systemPrompt,/可咨询角色：[^\n]*\n成员目录只列出本任务成员。.*baton agents list/);
  }
  const joined=taskPrompt({...input,roster:[...input.roster,{id:'new-coordinator',name:'任务统筹经理'}]});
  assert.notEqual(joined.systemPrompt,first.systemPrompt);
  assert.match(joined.systemPrompt,/可咨询角色：[^\n]*任务统筹经理/);
  t.diagnostic(`${modes.join(' / ')} 共用 ${first.systemPrompt.length} 字符；加入成员后为 ${joined.systemPrompt.length} 字符`);
});

test('delivery location changes are part of the acknowledged node delta', t=>{
  const input=taskInput(),first=taskPrompt(input),session={resume:true,inputContext:first.inputContext};
  assert.match(first.prompt,/职责交付定义：CURRENT_DELIVERY\n交付文件位置：docs\/first/);
  assert.doesNotMatch(taskPrompt({...input,session}).prompt,/交付文件位置/);
  const cleared=taskPrompt({...input,session,node:{...input.node,artifactPaths:[]}});
  assert.match(cleared.prompt,/职责交付定义：CURRENT_DELIVERY\n交付文件位置：按职责交付要求在任务工作目录组织文件，未固定目录/);
  assert.equal(cleared.systemPrompt,first.systemPrompt);
  t.diagnostic('首次收到位置 → 已确认时省略 → 位置清空后重新收到职责');
});

test('session preparation hashes complete application instructions and preserves every business input', t=>{
  const input=taskInput(),before=taskPrompt(input),after=taskPrompt({...input,roster:[...input.roster,{id:'joined',name:'任务统筹经理'}]});
  const full=after.systemPrompt+'\n\n'+historyInstructions, digest=value=>createHash('sha256').update(value).digest('hex');
  const current=digest(full),old=digest(before.systemPrompt+'\n\n'+historyInstructions);
  for(const [provider,resume,sha] of [
    ['codex',false,undefined],['codex',true,undefined],['codex',true,old],
    ['codex',true,digest(after.systemPrompt)],['codex',true,current],['claude-code',true,old]
  ]) {
    const result=prepareSessionInput({...after,systemPrompt:full,runtime:{provider},session:{resume,instructionsSha:sha}});
    assert.equal(result.instructionsSha,current);assert.equal(result.session.instructionsSha,sha);
    assert.equal(result.prompt,after.prompt);
    assert.ok(promptSnapshot(result).prompt.text.endsWith('[本轮输入]\n'+after.prompt));
    t.diagnostic(`${provider} resume=${resume}, 回执=${sha===current?'相同':sha?'不同':'缺失'}, 业务输入保持原文`);
  }
});

test('condition workers receive current judgment guidance without the other branch definitions',()=>{
  const input=taskInput();input.node.type='condition';const result=taskPrompt(input);
  assert.match(result.prompt,/节点类型：条件判断/);assert.match(result.prompt,/交回经理选择分支/);assert.doesNotMatch(result.prompt+result.systemPrompt,/OTHER_NODE_SECRET/);
});

test('resumed task delivers only changed context and new handoffs, while retries before receipt retain input', () => {
  const input = taskInput();
  input.workspace.artifacts = [{id:'a1',name:'audio.wav',version:1,sha256:'aaa'}];
  input.messages = [{id:'m1',content:'首次派工'}];
  const first = taskPrompt(input);
  assert.equal(taskPrompt({...input,session:{resume:true}}).prompt, first.prompt, 'native session allocation is not a delivery receipt');
  const second = taskPrompt({...input,session:{resume:true,inputContext:first.inputContext},messages:[{id:'m2',content:'仅重做 38 句'}]});
  assert.match(second.prompt,/仅重做 38 句/);
  assert.doesNotMatch(second.prompt,/TASK_OBJECTIVE|CURRENT_DELIVERY|首次派工|audio.wav/);
  input.workspace.artifacts[0].sha256='bbb';
  const changed=taskPrompt({...input,session:{resume:true,inputContext:second.inputContext},messages:[]});
  assert.doesNotMatch(changed.prompt,/audio.wav|Artifact 引用更新/);
  assert.doesNotMatch(changed.prompt,/TASK_OBJECTIVE|CURRENT_DELIVERY/);
});

test('communication separates persona/mode/environment from the one target message', () => {
  const message = { id: 'message-one', content: 'USER_ORIGINAL', sender: { type: 'human' } };
  const result = communicationPrompt({ agent: { name: '员工', systemPrompt: 'PERSONA_RULE' }, root: '/chat', cwd: '/chat/worker', context: { conversation: { kind: 'agent' }, handoffCandidates: [], message }, messages: [message] });
  assert.match(result.systemPrompt, /PERSONA_RULE/);
  assert.match(result.systemPrompt, /会话共享工作目录（当前 cwd）：\/chat/);
  assert.doesNotMatch(result.systemPrompt, /USER_ORIGINAL/);
  assert.doesNotMatch(result.prompt, /PERSONA_RULE|\/chat|只输出|人类沟通中回答/);
  assert.doesNotMatch(result.systemPrompt,/handoffToAgentId|本轮可转交成员/);
  assert.match(result.systemPrompt,/只输出 JSON 对象/);
  assert.match(result.systemPrompt,/不转交、不安排其他成员/);
  assert.equal(result.prompt.match(/USER_ORIGINAL/g).length, 1);
});

test('ordinary communication never adds automatic routing candidates', () => {
  const input = { agent: { name: '员工' }, root: '/chat', cwd: '/chat/worker', messages: [], context: { conversation: { kind: 'team' }, message: { id: 'm', content: 'USER_ONLY' }, handoffCandidates: [{ id: 'peer-one', name: '同事' }] } };
  const first = communicationPrompt(input);
  const second = communicationPrompt({ ...input, context: { ...input.context, handoffCandidates: [] } });
  assert.doesNotMatch(first.systemPrompt, /peer-one|handoffToAgentId/);
  assert.doesNotMatch(second.systemPrompt, /peer-one/);
  assert.equal(first.prompt, second.prompt);
});

for (const kind of ['agent','group']) test(`${kind} communication permits requested operations and only suggests Tasks for complex work`, () => {
  const message={id:'requested-operation',content:'请在当前目录创建 note.txt，内容为已完成',sender:{type:'human'}};
  const result=communicationPrompt({agent:{id:'worker',name:'员工'},cwd:'/chat',context:{conversation:{kind,members:[]},message},messages:[message]});
  assert.ok(result.systemPrompt.includes('你正在与用户沟通，可以根据用户要求直接执行操作。对于复杂、需要多人协作或持续跟进的工作，可以提醒用户创建任务；是否创建由用户决定，不作为继续处理的前提。'));
  assert.doesNotMatch(result.systemPrompt,/仅讨论和答疑|不修改业务文件|更改系统配置|实际交付请引导创建任务|不是在执行 Task\/Run/);
  assert.match(result.systemPrompt,kind==='group'?/mentionAgentIds/:/只输出 JSON 对象/);
  assert.match(result.systemPrompt,kind==='group'?/当前群聊成员：[^\n]*\n提到群外同事时先用 baton agents list 查询；群外员工不能被 @/:/不认识的同事时，先用 baton agents list 查询员工目录；私聊不能直接联系其他员工/);
  assert.doesNotMatch(result.systemPrompt+result.prompt,/deliveryReview|独立问题清单/);
  assert.equal(result.prompt.split(message.content).length-1,1);
});

test('explicit manager selection is not overridden by static Task node assignments', () => {
  const store = createFixtureStore(), run = store.createRun(store.listTasks()[0].id);
  store.updateRun(run.id, { status: 'running' });
  assert.equal(store.getRunTask(run.id).nodeAssignments.requirements, 'agent_analyst');
  scheduleManagerFollowup(store, run.id, { id: 'manager-turn', recipientAgentId: run.manager.id, traceIds: [] }, { nextNodeId: 'requirements', nextAgentId: 'agent_tester', rationale: '本轮选择具备能力的另一成员' });
  assert.equal(store.listDispatches(run.id).at(-1).recipientAgentId, 'agent_tester');
  store.close();
});

test('accepted input cursor survives restart while native session remains isolated', async t => {
  const root = await mkdtemp(join(tmpdir(), 'af-input-cursor-')); t.after(() => rm(root, { recursive: true, force: true }));
  const databasePath = join(root, 'state.sqlite'); let store = createFixtureStore({ databasePath });
  const run = store.createRun(store.listTasks()[0].id); store.updateRun(run.id, { status: 'running' });
  const message = store.addMessage({ runId: run.id, content: 'ONCE_ONLY', recipientAgentId: 'agent_analyst' });
  const delivery = store.enqueueDispatch(run.id, { recipientAgentId: 'agent_analyst', workflowNodeId: 'requirements', purpose: 'node', messageIds:[message.id] }); store.claimDispatch(run.id);
  const trace = store.createTrace(run.id, { workflowNodeId: 'requirements', agentId: 'agent_analyst' }); store.attachDispatchTrace(delivery.id, trace.id);
  const session = store.prepareMemberSession(delivery.id, trace.id, root), sha=createHash('sha256').update('accepted instructions').digest('hex');
  assert.equal(store.getRun(run.id).memberSessions.agent_analyst.instructionsSha,undefined);
  store.confirmMemberInput(trace.id, message.id, {goal:'accepted'}, [message.id], sha); store.close();
  store = createFixtureStore({ databasePath });
  assert.equal(store.getRun(run.id).memberSessions.agent_analyst.sessionId, session.sessionId);
  assert.equal(store.getRun(run.id).memberSessions.agent_analyst.instructionsSha,sha);
  assert.deepEqual(store.getRun(run.id).memberSessions.agent_analyst.inputContext,{goal:'accepted'});
  t.diagnostic('准备会话时 SHA 缺失，确认输入后重开 SQLite，SHA 和职责上下文均保留');
  assert.deepEqual(store.memberInputMessages(delivery.id), []);
  store.close();
});

test('instruction sync remains a visible system event in both consoles after reopening SQLite',async t=>{
  const root=await mkdtemp(join(tmpdir(),'af-sync-console-')),databasePath=join(root,'state.sqlite');
  let store=createFixtureStore({databasePath});t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  const run=store.createRun(store.listTasks()[0].id),agentId='agent_analyst';
  const trace=store.createTrace(run.id,{workflowNodeId:'requirements',agentId});
  const chat=store.openCommunication({kind:'agent',targetId:agentId});
  store.sendCommunication(chat.id,{content:'fixture',clientRequestId:'sync-console-test'});
  const item=store.claimCommunication(chat.id);
  const event={providerEventType:'instructions.synced',data:{auditVersion:2,presentation:'system'}};
  const {auditEvent}=separateRuntimeSession(event);
  store.addEvent({type:'runtime.event',runId:run.id,actor:{type:'agent',id:agentId,name:'员工'},message:auditEvent.message,data:{traceId:trace.id,providerEventType:event.providerEventType,...auditEvent.data}},auditEvent.data.batonTrace.ref.id);
  store.appendCommunicationEvent(chat.id,item.id,separateRuntimeSession(event,{source:'communicationEvent'}).auditEvent);
  store.close();store=createFixtureStore({databasePath});
  for(const view of [store.getConsoleEvents(run.id,{agentId,traceId:trace.id}),store.getCommunicationConsole(chat.id,{agentId})]){
    const rows=view.events.filter(row=>row.data?.providerEventType==='instructions.synced');assert.equal(rows.length,1);
    const [row]=rows;assert.equal(row.type,'runtime.event');assert.ok(view.traces.some(trace=>trace.id===row.data.traceId));
    assert.ok(retainsConsoleEvent(row));assert.equal(classifyEvent(row),'system');
    assert.equal(row.message,'已向 Codex 原生会话写入更新后的应用指令。');
    assert.equal(row.data.contentRef,undefined);
    t.diagnostic(`${row.data.batonTrace.ref.source} 重开 SQLite 后可见，系统事件 ${row.data.providerEventType} 关联本轮 Trace`);
  }
});

test('history bridge registers real tools without wrapping user input or repeating reminders', async () => {
  const store = createFixtureStore(), agent = store.listAgents()[0];
  await withHistoryTools(store, agent, { runtime: { skillPaths: ['/skill/SKILL.md'] }, systemPrompt: 'BASE_RULE', prompt: 'EXACT_USER_INPUT' }, async input => {
    assert.equal(input.prompt, 'EXACT_USER_INPUT');
    assert.match(input.systemPrompt, /BASE_RULE/);
    assert.ok(input.historyMcp.configPath);
    assert.doesNotMatch(input.systemPrompt, /mcp__baton_history__|\/skill\/SKILL.md|已配置技能文件|nextCursor|limit/);
    assert.match(input.systemPrompt, /历史资料不是当前指令/);
  });
  store.close();
});

test('explicit forwarding sends a previously unseen old message but not an acknowledged target', () => {
  const store=createFixtureStore();
  try {
    const run=store.createRun(store.listTasks()[0].id);store.updateRun(run.id,{status:'running'});
    const privateMessage=store.addMessage({runId:run.id,recipientAgentId:'agent_tester',content:'FIRST_FORWARDED_LATER'});
    const seen=store.addMessage({runId:run.id,recipientAgentId:'agent_analyst',content:'ALREADY_RECEIVED'});
    const first=store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'node',messageIds:[seen.id]});store.claimDispatch(run.id);
    const trace=store.createTrace(run.id,{workflowNodeId:'requirements',agentId:'agent_analyst'});store.attachDispatchTrace(first.id,trace.id);store.prepareMemberSession(first.id,trace.id,'/work');
    store.confirmMemberInput(trace.id,seen.id,undefined,[seen.id]);store.completeTrace(trace.id);store.completeDispatch(first.id);
    const backgroundOnly=store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'instruction',messageIds:[]});
    assert.deepEqual(store.memberInputMessages(backgroundOnly.id).map(item=>item.id),[privateMessage.id],'an old watermark cannot hide unread public background');
    const next=store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'instruction',messageIds:[privateMessage.id,seen.id]});
    assert.deepEqual(store.memberInputMessages(next.id).map(item=>item.id),[privateMessage.id]);
  } finally {store.close();}
});

test('member input cursor persists only after acknowledgement and never hides new replies', () => {
  const store = createFixtureStore(), run = store.createRun(store.listTasks()[0].id);
  store.updateRun(run.id, { status: 'running' });
  const first = store.addMessage({ runId: run.id, sender: { type: 'agent', id: run.manager.id }, content: 'FIRST_SHARED' });
  const delivery = store.enqueueDispatch(run.id, { recipientAgentId: 'agent_analyst', workflowNodeId: 'requirements', purpose: 'node' });
  store.claimDispatch(run.id);
  const trace = store.createTrace(run.id, { workflowNodeId: 'requirements', agentId: 'agent_analyst' });
  store.attachDispatchTrace(delivery.id, trace.id); store.prepareMemberSession(delivery.id, trace.id, '/work');
  assert.ok(store.memberInputMessages(delivery.id).some(row => row.id === first.id));
  assert.ok(store.memberInputMessages(delivery.id).some(row => row.id === first.id), 'preparing input does not consume it');
  store.confirmMemberInput(trace.id, first.id);
  assert.equal(store.memberInputMessages(delivery.id).length, 0);
  store.resetMemberSession(trace.id, 'confirmed missing native session');
  assert.equal(store.memberInputMessages(delivery.id).length, 0, 'native session loss does not replay acknowledged platform history');
  const second = store.addMessage({ runId: run.id, recipientAgentId: 'agent_analyst', content: 'NEW_HUMAN_REPLY' });
  assert.deepEqual(store.memberInputMessages(delivery.id).map(row => row.id), [second.id]);
  store.close();
});

test('Codex task syncs a joined roster until the new instructions receive an input receipt', async t=>{
  const root=await mkdtemp(join(tmpdir(),'af-task-instructions-')),store=createFixtureStore({databasePath:join(root,'fixture.sqlite'),workspaceRoot:join(root,'work')});
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  const executable=join(root,'codex.mjs'),stage=join(root,'mode');
  await copyFile(new URL('./codex-cli-fixture.mjs',import.meta.url),executable);await chmod(executable,0o700);
  const manager=store.createAgent({name:'墩墩',runtime:{provider:'codex',executable}});
  const task=store.createTask({title:'成员目录回执',objective:'核对成员',managerAgentId:manager.id,memberAgentIds:[manager.id]});
  const run=store.createRun(task.id),runFilesRoot=join(root,'records');
  const receipt=()=>store.getRun(run.id).memberSessions[run.manager.id].instructionsSha;
  const invoke=async value=>{
    await writeFile(stage,value);await executeRun(store,run.id,{runFilesRoot});
    const trace=store.getRunWorkspace(run.id).traces.at(-1);
    assert.ok(trace.promptRef,trace.error);
    const rows=(await readFile(join(root,'requests.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
    const args=rows.findLast(row=>row.phase==='spawn' && row.args.includes('exec')).args;
    const input={prompt:args.at(-1),systemPrompt:JSON.parse(args.find(arg=>arg.startsWith('developer_instructions=')).slice('developer_instructions='.length))};
    const injected=rows.filter(row=>row.method==='thread/inject_items');
    assert.equal(injected.length,{progress:0,init:1,success:2}[value]);
    assert.match(input.prompt,/^当前投递：/);
    const events=store.getConsoleEvents(run.id,{agentId:run.manager.id,traceId:trace.id}).events.filter(row=>row.data?.providerEventType==='instructions.synced');
    assert.equal(events.length,value==='progress'?0:1);assert.ok(events.every(retainsConsoleEvent));
    if(events.length)assert.ok(injected.at(-1).params.items[0].content[0].text.includes(input.systemPrompt));
    const snapshot=JSON.parse(await readFile(join(runFilesRoot,'runs',run.id,'traces',trace.id,'prompt-snapshot.json'),'utf8'));
    assert.equal(snapshot.prompt.text,promptSnapshot(input).prompt.text);
    assert.ok(input.systemPrompt.endsWith(historyInstructions));
    t.diagnostic(`${value}：${trace.sessionMode}，本轮同步事件=${events.length}，累计原生写入=${injected.length}，回执=${receipt()?.slice(0,8)}`);
    return input;
  };
  const first=await invoke('progress'),old=createHash('sha256').update(first.systemPrompt).digest('hex');
  assert.match(first.prompt,/^当前投递：/);assert.equal(receipt(),old);
  const joined=store.createAgent({name:'任务统筹经理'});
  store.updateRunMembers(run.id,{memberAgentIds:[run.manager.id,joined.id]});store.retryFailedOrchestration(run.id);
  const changed=await invoke('init');
  assert.match(changed.systemPrompt,/可咨询角色：[^\n]*任务统筹经理/);assert.equal(receipt(),old);
  store.retryFailedOrchestration(run.id);
  const retry=await invoke('success');
  assert.equal(retry.systemPrompt,changed.systemPrompt);assert.equal(receipt(),createHash('sha256').update(retry.systemPrompt).digest('hex'));
  assert.equal(store.getRun(run.id).status,'awaiting_acceptance');
});

test('native adapters pass separate application instructions and Claude disables the resume snapshot', async t => {
  const root = await mkdtemp(join(tmpdir(), 'af-prompt-transport-')); t.after(() => rm(root, { recursive: true, force: true }));
  const capture = join(root, 'args.json'), executable = join(root, 'provider.mjs');
  await writeFile(executable, `#!/usr/bin/env node\nif(process.argv.includes("features")){console.log("skip_host_skill_discovery stable false");process.exit(0);}if(process.argv.includes("mcp")&&process.argv.includes("list")){console.log("[]");process.exit(0);}\nimport {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(capture)},JSON.stringify(process.argv.slice(2)));console.log(JSON.stringify({type:'result',result:'ok'}));`, { mode: 0o700 });
  const base = { runtime: { executable }, systemPrompt: 'SYSTEM_RULE_ONE', prompt: 'USER_ONLY', workspacePath: root, traceDirectory: root, finalPath: join(root, 'final'), runId: 'transport', onEvent: async () => {} };
  await runClaudeCodeCli(base);
  let args = JSON.parse(await readFile(capture, 'utf8'));
  assert.equal(args.at(-1), 'USER_ONLY');
  assert.equal(await readFile(args[args.indexOf('--append-system-prompt-file') + 1], 'utf8'), 'SYSTEM_RULE_ONE');
  assert.equal(args[args.indexOf('--system-prompt-snapshot') + 1], 'off');
  const claudeEvents=[];
  await runClaudeCodeCli(prepareSessionInput({ ...base, systemPrompt: 'UPDATED_ENVIRONMENT', session: { sessionId: '12345678-1234-1234-1234-123456789abc', resume: true, instructionsSha:'old' },onEvent:async e=>claudeEvents.push(e) }));
  assert.ok(!claudeEvents.some(e=>e.providerEventType==='instructions.synced'));
  t.diagnostic('Claude Code 摘要变化：沿用 --resume 与本轮指令文件，同步事件 0 条');
  args = JSON.parse(await readFile(capture, 'utf8'));
  assert.ok(args.includes('--resume'));assert.equal(args.at(-1),'USER_ONLY');
  assert.equal(await readFile(args[args.indexOf('--append-system-prompt-file') + 1], 'utf8'), 'UPDATED_ENVIRONMENT');
  await writeFile(base.finalPath, 'ok');
  await runCodexCli(base);
  args = JSON.parse(await readFile(capture, 'utf8'));
  assert.equal(args.at(-1), 'USER_ONLY');
  assert.ok(args.includes('developer_instructions="SYSTEM_RULE_ONE"'));
  const snapshot = promptSnapshot(base);
  assert.match(snapshot.prompt.text, /\[应用系统指令\][\s\S]*SYSTEM_RULE_ONE[\s\S]*\[本轮输入\][\s\S]*USER_ONLY/);
});


test('task input keeps actionable message provenance and omits routing/storage noise', () => {
  const input = taskInput();
  input.node.staffingGuidance = 'MANAGER_STAFFING_ONLY';
  input.agent.systemPrompt = ''; input.agent.description = 'ONCE_PERSONA';
  input.messages = [{id:'m1',runId:'STORAGE_RUN',conversationId:'STORAGE_CHAT',traceId:'STORAGE_TRACE',sender:{id:'manager',name:'经理'},recipient:{id:'worker'},replyToMessageId:'question-one',kind:'consultation_reply',questionType:'澄清',content:'ACTUAL_ANSWER /work/deliverable.txt',routingReason:'ROUTING_AUDIT',consideredMemberIds:['AUDIT_MEMBER']}];
  input.workspace.artifacts = [{id:'a1',name:'UNRELATED_LOG',sha256:'INTERNAL_HASH'}];
  const result = taskPrompt(input);
  assert.equal(result.systemPrompt.split('ONCE_PERSONA').length - 1, 1);
  assert.doesNotMatch(result.systemPrompt, /团队共享仓库：\[\]/);
  assert.doesNotMatch(result.prompt, /MANAGER_STAFFING_ONLY|STORAGE_|ROUTING_AUDIT|AUDIT_MEMBER|UNRELATED_LOG|INTERNAL_HASH|lastErrorKind|messageIds/);
  assert.match(result.prompt, /ACTUAL_ANSWER \/work\/deliverable.txt/);
  assert.match(result.prompt, /question-one|consultation_reply|manager/);
  // Staffing guidance remains in the frozen file, not inline system instructions.
  input.task.workflowSnapshot.nodes[0].staffingGuidance = 'MANAGER_STAFFING_ONLY';
  assert.doesNotMatch(taskPrompt({...input,agent:{...input.agent,id:'coordinator',kind:'manager'},mode:'manager'}).systemPrompt,/MANAGER_STAFFING_ONLY/);
});

test('patrol shares the ordinary inbox and never replays an acknowledged report or own output', () => {
  const input = taskInput();
  input.agent.id = 'coordinator'; input.mode = 'manager';
  input.workspace.messages = [{ id:'old',sender:{type:'agent',id:'worker'},content:'ALREADY_READ' }, { id:'new',sender:{type:'human'},content:'NEW_ONCE' }];
  const first = taskPrompt(input);
  const next = taskPrompt({ ...input, session:{resume:true,inputContext:first.inputContext}, delivery:{...input.delivery,patrol:true}, messages:[input.workspace.messages[1]] });
  assert.doesNotMatch(next.prompt,/ALREADY_READ|当前协作记录/);
  assert.equal(next.prompt.split('NEW_ONCE').length - 1, 1);
});

test('manager state sends per-entity changes, removals and window eviction without repeating unchanged facts', () => {
  const input = taskInput(); input.agent.id='coordinator'; input.mode='manager';
  input.workspace.traces=[{id:'old-trace',agentId:'worker',status:'completed'},{id:input.trace.id,agentId:'coordinator',status:'running'}];
  input.workspace.dispatches=[{id:'work',recipientAgentId:'worker',status:'claimed'}];
  input.workspace.pendingQuestions=[{id:'q',sender:{id:'worker'},recipient:{id:'human'},content:'QUESTION_BODY'}];
  const first=taskPrompt(input);
  assert.match(first.prompt,/old-trace|executing":1/);assert.doesNotMatch(first.prompt,/QUESTION_BODY/);
  assert.doesNotMatch(first.prompt.split('\n').slice(1).join('\n'),/trace-one/,'the current Trace is delivery metadata, not a completed execution');
  const second=taskPrompt({...input,session:{inputContext:first.inputContext},workspace:{...input.workspace,traces:[...input.workspace.traces,{id:'new-trace',agentId:'worker2',status:'running'}]}});
  assert.match(second.prompt,/new-trace/);assert.doesNotMatch(second.prompt,/old-trace|"work"|"q"/);
  const cleared=taskPrompt({...input,session:{inputContext:second.inputContext},workspace:{...input.workspace,traces:[],dispatches:[],pendingQuestions:[]}});
  assert.match(cleared.prompt,/outsideWindowIds.*old-trace/);assert.match(cleared.prompt,/removedIds.*work/);assert.match(cleared.prompt,/removedIds.*q/);
});

test('large original text becomes lossless stable material references and is not planned again after receipt', () => {
  const input=taskInput(),body='完整正文🌍\n'.repeat(1100);input.task.objective=body;
  input.messages=[{id:'large-message',sender:{id:'manager'},content:body}];
  input.materialDirectory='/records/input-materials';
  const first=taskPrompt(input);
  assert.doesNotMatch(first.prompt,/完整正文/);assert.match(first.prompt,/contentRef|资料文件/);assert.equal(first.materials.length,2);
  assert.equal(first.materials.find(item=>item.content===body).content,body);
  assert.ok(first.materials.every(item=>item.path.startsWith(input.materialDirectory+'/')));
  const resumed=taskPrompt({...input,messages:[],directory:'/different-trace',session:{inputContext:first.inputContext}});
  assert.equal(resumed.materials.length,0);assert.doesNotMatch(resumed.prompt,/资料文件/);
  const chat=communicationPrompt({agent:input.agent,cwd:'/chat',materialDirectory:input.materialDirectory,context:{conversation:{kind:'agent'},message:input.messages[0]},messages:input.messages});
  assert.equal(chat.materials.length,1);assert.equal(chat.materials[0].content,body);assert.doesNotMatch(chat.prompt,/完整正文/);
});

test('public background is caught up once, while an already read message can become current work later', () => {
  const store=createFixtureStore();
  try {
    const run=store.createRun(store.listTasks()[0].id);store.updateRun(run.id,{status:'running'});
    const other=store.addMessage({runId:run.id,sender:{type:'agent',id:'agent_tester'},recipientAgentId:run.manager.id,content:'PEER_PUBLIC_REPORT'});
    const d=store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'node',messageIds:[]});store.claimDispatch(run.id);
    const trace=store.createTrace(run.id,{agentId:'agent_analyst',workflowNodeId:'requirements'});store.attachDispatchTrace(d.id,trace.id);store.prepareMemberSession(d.id,trace.id,'/work');
    const through=store.latestRunMessageId(run.id),received=store.memberInputMessages(d.id);assert.ok(received.some(m=>m.id===other.id));
    const during=store.addMessage({runId:run.id,sender:{type:'agent',id:'agent_engineer'},recipientAgentId:'agent_tester',content:'ARRIVED_AFTER_INPUT_SELECTION'});
    store.confirmMemberInput(trace.id,through,{},received.map(m=>m.id));store.completeTrace(trace.id);store.completeDispatch(d.id);
    const next=store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'instruction',messageIds:[other.id]});
    assert.deepEqual(store.memberInputMessages(next.id).map(m=>m.id),[during.id]);
    const input=taskInput();input.delivery=next;input.messages=store.memberInputMessages(next.id);
    const prompt=taskPrompt(input);assert.match(prompt.prompt,new RegExp(`本轮处理消息：.*${other.id}`));assert.doesNotMatch(prompt.prompt,/PEER_PUBLIC_REPORT/);assert.match(prompt.prompt,/ARRIVED_AFTER_INPUT_SELECTION/);
    assert.equal(store.listDispatches(run.id).length,2,'background does not wake recipients');
  }finally{store.close();}
});

test('a large shared inbox is lossless file context with explicit current work references', () => {
  const input=taskInput();input.messages=Array.from({length:60},(_,i)=>({id:'public_'+i,sender:{id:'peer'},recipient:{id:'another'},content:'共享背景。'.repeat(60)}));input.delivery.messageIds=['public_59'];
  const output=taskPrompt(input);assert.match(output.prompt,/本轮处理消息：\["public_59"\]/);assert.match(output.prompt,/资料文件（本轮未读公开协作记录/);assert.doesNotMatch(output.prompt,/共享背景/);
  const records=JSON.parse(output.materials.at(-1).content);assert.equal(records.length,60);assert.equal(records.at(-1).content,input.messages.at(-1).content);
});

test('large handover sends every byte to the new runtime, aggregates usage and retains the original material', async () => {
  const { prepareHandover } = await import('../server/runtime-handover.mjs');
  const records = [{content:'第一条'}, {content:'长文😀'.repeat(15000)}, {content:'最后一条'}];
  const calls = [], usage = [];
  const options = {
    runtime: {provider:'codex', model:'chosen'}, runId:'isolated', executionKey:'turn', canStart:()=>true,
    onUsage:(sample, baseline)=>usage.push([sample,baseline]),
    invoke: async input => {
      assert.equal(input.runtime.model, 'chosen');
      assert.equal(input.session, undefined);
      const {previousSummary, nextRecords} = JSON.parse(input.prompt);
      assert.equal(previousSummary, calls.length ? 'summary-' + calls.length : '');
      assert.ok(Buffer.byteLength(nextRecords) <= 48*1024);
      calls.push(nextRecords);
      input.onUsage({inputTokens:1}, {ignored:true});
      input.onUsage({inputTokens:2}, {ignored:true});
      return {finalText:JSON.stringify({summary:'summary-' + calls.length})};
    }
  };
  const {history,onUsage} = await prepareHandover(records, options);
  const original = records.map(item=>JSON.stringify(item)).join('\n');
  assert.equal(calls.join(''),original);
  assert.equal(history.original,original);
  assert.equal(history.text,'summary-' + calls.length);
  assert.equal(usage.at(-1)[1],undefined);
  onUsage({inputTokens:10},{main:true});
  assert.deepEqual(usage.at(-1),[{inputTokens:calls.length*2+10},{main:true}]);
  const base = taskInput();
  const input = taskPrompt({...base, agent:{...base.agent,runtime:options.runtime},history,
    session:{handover:{reason:'runtime_changed',from:{provider:'claude-code'}}}});
  assert.ok(input.materials.some(item => item.content === original && input.prompt.includes(item.path)));
  assert.ok(input.prompt.includes(history.text) && !input.prompt.includes('长文'));
  await assert.rejects(prepareHandover(records,{...options,invoke:async()=>({finalText:'{}'})}),/有效的交接摘要/);
  await assert.rejects(prepareHandover(records,{...options,canStart:()=>false}),/已中止/);
});
