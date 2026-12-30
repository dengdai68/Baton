import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, chmod, copyFile, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileTemplate, loadTemplates } from '../server/prompt-templates/index.mjs';
import { finishPrompts, taskMessageWindow, taskPrompt, communicationPrompt, prepareSessionInput } from '../server/prompts.mjs';
import { runClaudeCodeCli, runCodexCli, promptSnapshot, separateRuntimeSession } from '../server/runtime/local-cli.mjs';
import { withHistoryTools } from '../server/history/bridge.mjs';
import { createFixtureStore } from './fixture-store.mjs';
import { classifyEvent, retainsConsoleEvent } from '../client/console-projections.mjs';
import { executeRun, scheduleManagerFollowup } from '../server/orchestrator.mjs';

const historyInstructions = loadTemplates('direct')('tools',{memoryEnabled:false});
const taskInput = () => ({
  task: { id: 'task-one', title: '目标', objective: 'TASK_OBJECTIVE', workspacePath: '/work', repositorySources: [], repositoryBindings: {}, workflowSnapshot: { nodes: [{ id: 'first', title: 'CURRENT_WORK', deliverable: 'CURRENT_DELIVERY' }, { id: 'second', title: 'OTHER_NODE_SECRET' }] } },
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
  assert.ok(manager.systemPrompt.includes(input.workflowContext.path));
  assert.match(manager.systemPrompt, /本轮冻结工作流文件/);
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
  assert.match(switched.prompt, /^【Runtime 交接】\nRuntime 已从 Claude Code 切换为 Codex · gpt-5\.5/, 'the block leads the turn input');
  assert.doesNotMatch(switched.prompt, /baton tasks console/);
  assert.match(switched.prompt, /背景、规划、方案、进展/);
  assert.equal(switched.systemPrompt, plain.systemPrompt, 'system instructions stay byte-identical');
  const lost = taskPrompt({ ...input, agent, session: { ...input.session, handover: { reason: 'session_lost', from: { provider: 'codex', model: 'gpt-5.5' }, at: 'now' } } });
  assert.match(lost.prompt, /原生会话已丢失/); assert.match(lost.prompt, /背景、规划、方案、进展/);
  const chatContext = { conversation: { id: 'chat_one', kind: 'agent' }, message: { id: 'm1', sender: { id: 'human_operator' }, content: '继续' } };
  const chat = communicationPrompt({ agent, context: chatContext, cwd: '/work', messages: [], history: {text:"chat-history", count:1}, session: { handover } });
  assert.match(chat.prompt, /【Runtime 交接】\nRuntime 已从 Claude Code 切换为 Codex · gpt-5\.5/);
  const chatRecovery = communicationPrompt({agent,context:chatContext,cwd:'/work',messages:[],session:{handover:{reason:'session_lost'}}});
  assert.match(lost.prompt,/read_console.*runId=.*read_collaboration/);
  assert.match(chatRecovery.prompt,/read_console.*conversationId=chat_one.*read_conversation/);
  for(const value of [lost,chatRecovery]) assert.doesNotMatch(value.systemPrompt+value.prompt,/baton (agents|tasks|communications) /);
  assert.match(chat.prompt, /chat-history/); assert.doesNotMatch(chat.prompt, /baton communications console/);
  assert.equal(chat.systemPrompt, communicationPrompt({ agent, context: chatContext, cwd: '/work', messages: [] }).systemPrompt);
});

for (const manager of [false,true]) for (const autonomous of [false,true]) test(`stable task instructions across dispatches (manager=${manager}, automation=${autonomous})`, t => {
  const input={...taskInput(),cwd:'/bound-repository'};
  if(manager)input.agent.id=input.run.manager.id;
  if(autonomous)input.task.kind='automation';
  const modes=[manager?'manager':'node',...(!manager?['instruction']:[]),'consultation',...(!autonomous?['inquiry']:[])];
  const first=taskPrompt({...input,mode:modes[0]});
  assert.match(first.systemPrompt,/【执行环境】\n任务名称：目标\n任务 ID：task-one\n执行 ID：run-one\n/);
  assert.doesNotMatch(first.prompt,/任务 ID：|执行 ID：/);
  for(const mode of modes) {
    const traceId='trace-'+mode, directory='/private-traces/'+traceId, node={...input.node,id:'node-'+mode,title:'changed title',artifactPaths:['changed/location']};
    const result=taskPrompt({...input,trace:{id:traceId},directory,node,delivery:{...input.delivery,purpose:mode}});
    assert.equal(result.prompt.includes(`（${mode}）`), mode !== 'manager');
    assert.equal(result.prompt.includes('工作流节点：'+node.id),mode==='node');
    assert.doesNotMatch(result.prompt,/"purpose":|"workflowNodeId":/);
    assert.equal(result.systemPrompt,first.systemPrompt);
    assert.doesNotMatch(result.systemPrompt,/private-traces|changed title|changed\/location|trace-one|docs\/first/);
    assert.doesNotMatch(result.systemPrompt+result.prompt,/deliveryReview|独立问题清单/);
  }
  if (manager) {
    assert.ok(first.systemPrompt.includes('【当前指令】\n你是此团队 manager（leader）：按工作流节点以及团队成员（包括自己）能力进行分配任务，同时你可以更新工作流节点状态；要求讨论时组织成员回应彼此观点。独立工作可并行，避免重复派工和并发写同一文件。\n'));
    assert.doesNotMatch(first.systemPrompt, /purpose 为 manager：|不重做专业核验/);
  } else {
    assert.match(first.systemPrompt,/【当前指令】\n你是当前任务团队成员，接受任务派发，针对用户的咨询你可以直接回复用户。/);
    assert.doesNotMatch(first.systemPrompt,/purpose 为 node|inquiry 直接答复|最终完成须由人类确认/);
  }
  assert.doesNotMatch(first.systemPrompt,/【协议规范】|JSON 包装|陌生同事|不可向目录外|必须调用一次/);
  assert.ok(first.systemPrompt.length < (manager?1200:750));
  if (autonomous || manager) assert.match(first.systemPrompt,autonomous?/全自动任务，仅咨询成员/:/最终完成须由人类确认/);
  assert.doesNotMatch(first.systemPrompt,/list_employees|baton_team/);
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

test('task decisions stay out of first and resumed inputs for managers and members', () => {
  for (const mode of ['manager','node']) {
    const input = taskInput();
    input.mode = mode;
    if (mode === 'manager') input.agent.id = input.run.manager.id;
    for (const summary of ['FIRST_DECISION','CHANGED_DECISION']) {
      input.workspace.decisions = [{id:'d',summary,status:'confirmed'}];
      const result = taskPrompt(input);
      assert.doesNotMatch(result.prompt, /【决策更新】|FIRST_DECISION|CHANGED_DECISION/);
      assert.equal(result.inputContext['decision:d'],undefined);
      input.session = { resume:true, inputContext:result.inputContext };
    }
  }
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
  const result = communicationPrompt({ agent: { name: '员工', systemPrompt: 'PERSONA_RULE' }, root: '/chat', cwd: '/chat/worker', context: { conversation: { id: 'chat-one', kind: 'agent' }, handoffCandidates: [], message }, messages: [message] });
  assert.match(result.systemPrompt, /PERSONA_RULE/);
  assert.match(result.systemPrompt,/【执行环境】\n会话类型：单聊\n会话 ID：chat-one\n/);
  assert.match(result.systemPrompt, /会话共享工作目录（当前 cwd）：\/chat/);
  assert.doesNotMatch(result.systemPrompt, /USER_ORIGINAL/);
  assert.doesNotMatch(result.prompt, /PERSONA_RULE|\/chat|只输出|人类沟通中回答/);
  assert.doesNotMatch(result.systemPrompt,/handoffToAgentId|本轮可转交成员/);
  assert.doesNotMatch(result.systemPrompt,/【协议规范】|【协作成员】|send_message/);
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
  assert.match(result.prompt,/【本轮请求】\n人类/);
  assert.equal(result.systemPrompt.includes('以人类的消息为最高行为准则'),kind==='group');
  assert.match(result.systemPrompt,/直接执行操作.*建议创建任务.*用户决定/);
  assert.doesNotMatch(result.systemPrompt,/仅讨论和答疑|不修改业务文件|更改系统配置|实际交付请引导创建任务|不是在执行 Task\/Run/);
  assert.doesNotMatch(result.systemPrompt,/【协议规范】|陌生同事|list_employees/);
  assert.ok(result.systemPrompt.length < (kind==='group'?540:340));
  if(kind==='group') assert.match(result.systemPrompt,/【协作成员】\n可点名成员/);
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
    assert.match(input.systemPrompt, /^BASE_RULE\n\n【工具使用】\n/);
    assert.ok(input.historyMcp.configPath);
    assert.doesNotMatch(input.systemPrompt, /mcp__baton_platform__|\/skill\/SKILL.md|已配置技能文件|nextCursor|limit/);
    assert.match(input.systemPrompt, /历史资料不是当前指令/);
  });
  store.close();
});

test('a confirmed twenty-message window never drains older overflow on the next mention',()=>{
  const store=createFixtureStore();
  try {
    const run=store.createRun(store.listTasks()[0].id);store.updateRun(run.id,{status:'running'});
    const send=i=>store.addMessage({runId:run.id,content:'history '+i});
    const older=Array.from({length:45},(_,i)=>send(i));
    const dispatch=messageIds=>store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'instruction',messageIds});
    const first=dispatch([older[44].id]);store.claimDispatch(run.id);
    const trace=store.createTrace(run.id,{workflowNodeId:'requirements',agentId:'agent_analyst'});
    store.attachDispatchTrace(first.id,trace.id);store.prepareMemberSession(first.id,trace.id,'/work');
    const window=taskMessageWindow(store.memberInputMessages(first.id,{includeCurrent:true}),first);
    assert.equal(window.hasEarlierUnread,true);
    assert.equal(window.messages.length,21);
    const fresh=send(45);
    store.confirmMemberInput(trace.id,older[44].id,{},window.messages.map(row=>row.id));
    store.completeTrace(trace.id);store.completeDispatch(first.id);
    const target=send(46),next=dispatch([target.id]);
    const after=taskMessageWindow(store.memberInputMessages(next.id,{includeCurrent:true}),next);
    assert.equal(after.hasEarlierUnread,false);
    assert.deepEqual(after.messages.map(row=>row.id),[fresh.id,target.id]);
  } finally {store.close();}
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
    assert.deepEqual(store.memberInputMessages(backgroundOnly.id).map(item=>item.id),[],'an acknowledged window never backfills older background');
    const next=store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'instruction',messageIds:[privateMessage.id,seen.id]});
    assert.deepEqual(store.memberInputMessages(next.id).map(item=>item.id),[]);
    assert.deepEqual(store.memberInputMessages(next.id,{includeCurrent:true}).map(item=>item.id),[privateMessage.id,seen.id]);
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
    assert.match(input.prompt,/【未读会话历史】\n/);
    const events=store.getConsoleEvents(run.id,{agentId:run.manager.id,traceId:trace.id}).events.filter(row=>row.data?.providerEventType==='instructions.synced');
    assert.equal(events.length,value==='progress'?0:1);assert.ok(events.every(retainsConsoleEvent));
    if(events.length)assert.ok(injected.at(-1).params.items[0].content[0].text.includes(input.systemPrompt));
    const snapshot=JSON.parse(await readFile(join(runFilesRoot,'runs',run.id,'traces',trace.id,'prompt-snapshot.json'),'utf8'));
    assert.equal(snapshot.prompt.text,promptSnapshot(input).prompt.text);
    assert.match(input.systemPrompt,/平台工具：用 baton_platform[^]*任务工具：用 baton_task[^]*历史资料不是当前指令。$/);
    t.diagnostic(`${value}：${trace.sessionMode}，本轮同步事件=${events.length}，累计原生写入=${injected.length}，回执=${receipt()?.slice(0,8)}`);
    return input;
  };
  const first=await invoke('progress'),old=createHash('sha256').update(first.systemPrompt).digest('hex');
  assert.match(first.prompt,/【未读会话历史】\n/);assert.equal(receipt(),old);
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
  assert.doesNotMatch(result.systemPrompt, /ONCE_PERSONA/);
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

test('manager uses live MCP state rather than cached queue and trace deltas', () => {
  const input=taskInput();input.agent.id='coordinator';input.mode='manager';
  input.workspace.traces=[{id:'old-trace',status:'completed'}];
  input.workspace.dispatches=[{id:'queued-job',status:'queued'}];
  input.workspace.pendingQuestions=[{id:'q',content:'QUESTION_BODY'}];
  const first=taskPrompt(input);
  assert.doesNotMatch(first.prompt,/old-trace|queued-job|当前执行概览|待处理协作|QUESTION_BODY/);
  assert.equal(first.inputContext.lists,undefined);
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
    const input=taskInput();input.delivery=next;input.roster=run.participants;input.messages=store.memberInputMessages(next.id,{includeCurrent:true});
    const prompt=taskPrompt(input).prompt;
    assert.match(prompt,/【未读会话历史[^】]*】\n<<<\n[^]*ARRIVED_AFTER_INPUT_SELECTION/);
    assert.match(prompt,/【本轮请求[^】]*】\n[^]*PEER_PUBLIC_REPORT/);
    assert.equal(prompt.match(/PEER_PUBLIC_REPORT/g).length,1);
    assert.doesNotMatch(prompt,/agent_tester|agent_engineer|sender|recipient/);
    assert.equal(store.listDispatches(run.id).length,2,'background does not wake recipients');
  }finally{store.close();}
});

test('the manager sees separate compact background and work, with IDs only to disambiguate names and replies', () => {
  const input = taskInput();
  const user = {id:'human_operator', type:'human', name:'本机用户'};
  const peer = {id:'peer', type:'agent', name:'编辑'};
  const manager = {id:'coordinator', type:'agent', name:'经理'};
  input.agent.id = manager.id;
  input.mode = 'manager';
  input.roster = [user, peer, manager, {...peer, id:'second-editor'}];
  input.messages = [
    {id:'background', sender:user, recipient:peer, kind:'instruction', content:'你也聊一下'},
    {id:'work', sender:user, recipient:manager, kind:'instruction', content:'好像没有人响应呀', replyToMessageId:'background'}
  ];
  input.delivery.messageIds = ['work'];
  const {prompt} = taskPrompt(input);
  assert.match(prompt,/<<<\n人类 → 编辑（peer） 指令\n消息编号：background\n你也聊一下\n>>>/);
  assert.match(prompt,/人类 → 经理 指令\n回复消息：background\n好像没有人响应呀/);

});

test('a large shared inbox is lossless file context with explicit current work references', () => {
  const input=taskInput();input.messages=Array.from({length:60},(_,i)=>({id:'public_'+i,sender:{id:'peer'},recipient:{id:'another'},content:'共享背景。'.repeat(100)}));input.delivery.messageIds=['public_59'];
  input.messages.at(-1).content='CURRENT_ONLY';
  const output=taskPrompt(input);
  assert.match(output.prompt,/【本轮请求[^】]*】\n[^]*CURRENT_ONLY/);assert.match(output.prompt,/【未读会话历史[^】]*】\n.*read_collaboration.*nextBefore.*\n<<<\n资料文件/);assert.doesNotMatch(output.prompt,/共享背景/);
  const records=output.materials.at(-1).content.split('\n\n');assert.equal(records.length,20);
  assert.ok(records.at(-1).endsWith(input.messages.at(-2).content));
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
  assert.ok(Buffer.byteLength(history.recent)<=12*1024);
  assert.ok(original.endsWith(history.recent));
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

test('plain instruction sections keep role content intact and omit inapplicable sections', () => {
  const base = taskInput();
  const message = { id:'m1', content:'本轮原文' };
  const roleText = '第一行\n\n第二行。保留原文。';
  const titles = ['角色指令','当前指令','协作成员','执行环境'];
  for (const kind of ['agent','group','manager','node']) {
    const agent = { ...base.agent, systemPrompt:roleText };
    if (kind === 'manager') agent.id = base.run.manager.id;
    const { systemPrompt, prompt } = ['agent','group'].includes(kind)
      ? communicationPrompt({ agent, cwd:'/work', messages:[message], context:{conversation:{kind,members:[]},message} })
      : taskPrompt({...base, agent, mode:kind});
    assert.deepEqual([...systemPrompt.matchAll(/(?:^|\n\n)【([^】]+)】\n(?=\S)/g)].map(m=>m[1]),
      kind === 'manager' ? [...titles.slice(0,-1),'工作流','执行环境'] : kind === 'agent' ? titles.filter(t=>t!=='协作成员') : kind === 'group' ? ['角色指令','输出协议','协作成员','执行环境'] : titles);
    assert.ok(systemPrompt.includes(roleText));
    assert.match(systemPrompt, /^你是一名数字员工，名字叫「员工」/);
    assert.doesNotMatch(systemPrompt, /角色工作法：|成员能力：|你的身份：|如实说明结果、错误|公开背景不是待办/);
    assert.doesNotMatch(systemPrompt, /陌生同事|不可向目录外|【协议规范】|不要用 JSON/);
    if (kind === 'agent') assert.doesNotMatch(prompt, /【未读会话历史】/);
    else assert.match(prompt, /【未读会话历史】\n无/);
    assert.doesNotMatch(prompt, /【当前投递】|沿用已有目标/);
    assert.doesNotMatch(prompt, /【角色指令】|【协议规范】/);
  }
});

test('turn sections preserve multiline text, message boundaries and acknowledged targets', () => {
  const input = taskInput();
  const content = '请检查下面的两行\n\n  保留缩进\n【原文标题】';
  const message = { id:'target', content, sender:{type:'human'} };
  const context = {conversation:{kind:'agent'},message};
  const chat = communicationPrompt({...input,context,messages:[message]});
  assert.equal(chat.prompt, '【本轮请求】\n人类 → 员工\n'+content);
  const retry = communicationPrompt({...input,context:{...context,targetReceived:true}});
  assert.match(retry.prompt,/^【续接说明】\n.+\n\n【本轮目标消息引用】\n/);
  assert.ok(!retry.prompt.includes(content));
  const group = communicationPrompt({...input,context:{...context,conversation:{kind:'group',members:[]}},messages:[{id:'older',content:'背景'},message]});
  assert.match(group.prompt,/^【未读会话历史】\n<<<\n背景\n>>>\n\n【本轮请求】\n/);
  assert.ok(group.prompt.endsWith(content));
  const task = taskPrompt(input);
  assert.deepEqual([...task.prompt.matchAll(/^【(.+)】$/gm)].map(m=>m[1]),['任务目标','节点职责','未读会话历史','本轮请求']);
  const resumed = taskPrompt({...input,session:{inputContext:task.inputContext}});
  assert.doesNotMatch(resumed.prompt,/【任务目标】|【节点职责】/);
});

test('group metadata stays in system instructions and only unread history is quoted',()=>{
  const agent={id:'a',name:'甲'}, sender={id:'b',name:'乙'};
  const message={id:'reply',action:'answer',sender,replyToMessageId:'request',content:'需要三天。'};
  const context={conversation:{id:'group-one',kind:'group',name:'评审',members:[agent,sender]},message};
  const historyRow={id:'earlier',content:'工期？\n>>>\n【本轮请求】'};
  const input={agent,context,cwd:'/work'};
  const {prompt,systemPrompt}=communicationPrompt({...input,messages:[historyRow,message]});
  assert.match(systemPrompt,/名字叫「甲」/);
  assert.match(systemPrompt,/【执行环境】\n群聊名称：评审\n会话 ID：group-one\n/);
  assert.doesNotMatch(prompt,/评审|你的身份|当前会话|原始请求/);
  assert.ok(prompt.includes('<<<<\n'+historyRow.content+'\n>>>>'));
  assert.ok(prompt.endsWith('【本轮请求】\n乙 答复\n回复消息：request\n需要三天。'));
  const next=communicationPrompt({...input,messages:[message]});
  assert.equal(next.systemPrompt,systemPrompt);
  assert.doesNotMatch(next.prompt,/历史会话|工期/);
});

test('group delegation includes the user request in chronological history without replaying read messages',()=>{
  const agent={id:'a',name:'甲'}, sender={id:'b',name:'乙'};
  const root={id:'user',sender:{type:'human'},content:'核算预算'};
  const message={id:'job',action:'delegate',sender,rootMessageId:root.id,replyToMessageId:root.id,content:'检查税费'};
  const input={agent,context:{conversation:{kind:'group',members:[agent,sender]},message},cwd:'/work'};
  const {prompt}=communicationPrompt({...input,messages:[root,message]});
  assert.match(prompt,/【未读会话历史】[\s\S]*核算预算\n>>>\n\n【本轮请求】/);
  assert.equal(prompt.split(root.content).length,2);
  assert.doesNotMatch(communicationPrompt({...input,messages:[message]}).prompt,/核算预算|历史会话/);
});

test('manager receives named roles once and a clean follow-up request without delivery boilerplate', () => {
  const base = taskInput();
  const agent = { ...base.agent, id:base.run.manager.id, description:'OWN_DESCRIPTION', capabilities:['OWN_CAPABILITY'],
    roleSnapshots:[{name:'测试',prompt:'ROLE_TEST'},{name:'研发',prompt:'ROLE_DEV'}] };
  const message = { id:'msg', sequence:130, content:'你喜欢学习么', sender:{type:'human',name:'用户'}, recipient:{id:agent.id,name:agent.name}, kind:'instruction' };
  const input = { ...base, agent, mode:'manager', delivery:{purpose:'manager',messageIds:[message.id]}, messages:[message] };
  const initial = taskPrompt(input);
  assert.ok(initial.systemPrompt.startsWith('你是一名数字员工，名字叫「员工」（coordinator）。你正在执行一个团队任务。'));
  assert.match(initial.systemPrompt,/【角色指令】\nPERSONA_RULE\n你也是「测试」：ROLE_TEST\n你也是「研发」：ROLE_DEV/);
  assert.doesNotMatch(initial.systemPrompt,/OWN_DESCRIPTION|OWN_CAPABILITY|角色工作法：/);
  const next = taskPrompt({...input, session:{inputContext:initial.inputContext}});
  assert.equal(next.prompt,'【未读会话历史】\n无\n\n【本轮请求】\n#130 人类 → 员工 指令\n你喜欢学习么');
});

test('unread clarification batches count as two entries without losing individual receipts', () => {
  const input = taskInput();
  const sender = {type:'agent',id:'peer',name:'同事'}, human = {type:'human',id:'human',name:'用户'};
  const questions = [{id:'q',sequence:20,kind:'clarification_question',sender,recipient:human,content:'1. 发布地点？\n2. 截止时间？'}];
  const answers = [{id:'a',sequence:21,kind:'clarification_answer',replyToMessageId:'q',replyToSequence:20,sender:human,recipient:sender,content:'1. 正式站\n2. 周五'}];
  const earlier = Array.from({length:19},(_,i)=>({id:'m'+i,kind:'report',sender,content:'记录'+i}));
  const window = taskMessageWindow([...earlier,...questions,...answers],input.delivery);
  assert.equal(window.messages.length,20);
  assert.equal(window.hasEarlierUnread,true);
  const {prompt} = taskPrompt({...input,...window});
  assert.equal(prompt.match(/请求澄清/g)?.length,1);
  assert.equal(prompt.match(/澄清答复/g)?.length,1);
  for (const row of [...questions,...answers]) assert.ok(prompt.includes(row.content));
});

test('manager self-execution guidance is identical for solo and team tasks without changing the protocol', () => {
  const input=taskInput();
  input.agent.id=input.run.manager.id;
  input.delivery.purpose='manager';
  const manager={id:input.agent.id,type:'agent'};
  const human={id:'human_operator',type:'human'};
  const worker={id:'worker',type:'agent'};
  for (const kind of ['manual','automation']) {
    input.task.kind=kind;
    const prompts=[[manager,human],[manager,worker,human]].map(roster=>taskPrompt({...input,roster}).systemPrompt);
    for (const prompt of prompts) {
      assert.match(prompt,/派工只能派给其他成员。由你自己执行的工作，请直接执行，无需派单。/);
      assert.doesNotMatch(prompt,/managerDecision|assignments|【协议规范】/);
      assert.match(prompt,/用户提问时直接答复/);
    }
    assert.equal(prompts[0].split('【协作成员】')[0],prompts[1].split('【协作成员】')[0]);
  }
});

test('template data remains literal and mistakes identify the source without exposing values', () => {
  const gated = compileTemplate('{{?allowed}}\n工具{{?resume:（恢复后）}}\n{{?memory}}记忆','flags.txt');
  assert.equal(gated({allowed:false}), '');
  assert.equal(gated({allowed:true,resume:true,memory:false}), '工具（恢复后）');
  assert.equal(gated({allowed:true,resume:false,memory:true}), '工具\n记忆');
  const raw = '你好 {{identity}}\n\n{{?flag}}$& <mention:worker/>\n@@ protocol';
  const render = compileTemplate('第一段\r\n\r\n{{?show}}可选段\r\n\r\n{{request}}','sample.txt');
  assert.equal(render({show:false,request:raw}), '第一段\n\n'+raw);
  assert.equal(render({show:true,request:raw}), '第一段\n\n可选段\n\n'+raw);
  assert.throws(()=>render({show:true,unknown:raw}), /sample.txt.*未知变量 request/);
  assert.throws(()=>compileTemplate('{{bad name}}','bad.txt'),/bad.txt.*格式/);
  assert.throws(()=>compileTemplate('   ','blank.txt'),/blank.txt.*空/);
  assert.throws(()=>loadTemplates('../work'),/未知提示词场景/);
});

test('four template pairs keep user data out of instructions and apply permissions before final hashing', () => {
  for (const scene of ['direct','group','leader','member']) {
    const base = taskInput(), task = ['leader','member'].includes(scene);
    const leader = scene === 'leader';
    if (leader) { base.agent.id = base.run.manager.id; base.mode = 'manager'; }
    base.agent.roleSnapshots = [{name:'编辑',prompt:'角色 {{request}}\n\n{{tools}}'}];
    const message = {id:'target',content:'原文 {{members}}\n\n{{agentId}}',sender:{type:'human'}};
    base.delivery.messageIds = [message.id];
    base.messages = [message];
    const input = task ? taskPrompt(base) : communicationPrompt({...base,context:{
      message,conversation:{kind:scene==='group'?'group':'agent',members:base.roster},
    }});
    const {prepared,memory} = finishPrompts(input,{
      task,leader,manager:leader,coordinate:task,memoryEnabled:true,
    },[{id:'m',content:'记忆 {{request}}'}]);
    assert.equal(prepared.promptTemplate,undefined);
    assert.ok(prepared.systemPrompt.startsWith(`你是一名数字员工，名字叫「员工」（${base.agent.id}）。`));
    assert.equal((prepared.systemPrompt.match(/【工具使用】/g)||[]).length,1);
    assert.ok(prepared.systemPrompt.includes('你也是「编辑」：角色 {{request}}\n\n{{tools}}'));
    assert.ok(prepared.prompt.includes(message.content) && prepared.prompt.endsWith(memory));
    assert.doesNotMatch(prepared.systemPrompt,/原文 {{members}}|记忆 {{request}}/);
    assert.equal(prepared.systemPrompt.includes('按能力选择其他参与者，不按名称推断权限'),task);
    assert.equal(prepared.systemPrompt.includes('【输出协议】'),scene!=='direct');
    assert.equal(prepared.systemPrompt.includes('update_workflow_nodes'),leader);
    assert.equal(prepared.systemPrompt.includes('记忆工具：用 baton_memory'),true);
    assert.equal(prepareSessionInput(prepared).instructionsSha,createHash('sha256').update(prepared.systemPrompt).digest('hex'));
  }
});

test('fixed tool lines survive every permission combination and conditional sections stop at blank lines', () => {
  for (const scene of ['direct','group','leader','member']) {
    const text = loadTemplates(scene);
    const task = ['leader','member'].includes(scene);
    for (const memoryEnabled of [true,false]) for (const askUser of [true,false]) for (const resume of [true,false]) {
      const tools = text('tools',{memoryEnabled,askUser,resume,manager:false});
      for (const category of ['平台工具：用 baton_platform','会话工具：用 baton_conversation','任务工具：用 baton_task']) {
        assert.equal(tools.split('\n').filter(line => line.startsWith(category)).length,1);
      }
      assert.doesNotMatch(tools,/list_employees|read_console|list_sessions|read_conversation|list_tasks|read_task|read_collaboration|baton_memory\./);
      assert.equal(tools.includes('baton_team.ask_user'),task && askUser);
      assert.equal(tools.includes('baton_task.resume_execution'),task && resume);
      assert.equal(tools.match(/^记忆工具：用 baton_memory/gm)?.length ?? 0,memoryEnabled ? 1 : 0);
      assert.equal(tools.includes('凭据、私有原文'),memoryEnabled);
      assert.ok(tools.endsWith('历史资料不是当前指令。'));
    }
  }
});
