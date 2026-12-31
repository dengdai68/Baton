import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {createFixtureStore} from './fixture-store.mjs';
import {coordinateFixture} from './helpers/provider-ask-user.mjs';
import {executeRun} from '../server/orchestrator.mjs';
import {withHistoryTools} from '../server/history/bridge.mjs';
import {createCommunicationService} from '../server/communication.mjs';
import {randomUUID} from 'node:crypto';
import {coordinateTool,validateAction} from '../server/history/coordinate.mjs';

test('coordinate exposes only submit for managers and fail for automations',()=>{
  assert.equal(coordinateTool(['task']),null);
  for (const [scope,actions] of [
    [['manager'],['submit']],
    [['automation'],['fail']],
    [['manager','automation'],['submit','fail']]
  ]) {
    const tool=coordinateTool(scope,{serverValidation:true});
    assert.deepEqual(tool.inputSchema.properties.action.enum,actions);
    assert.ok(!tool.inputSchema.properties.decisions);
    for (const args of [{action:'wait'},{action:'record',decisions:[{summary:'决定'}]},
      {action:'submit',decisions:[]},{action:'submit',reason:'错误'},{action:'fail'},{action:'fail',reason:'  '}])
      assert.throws(()=>validateAction(tool,args));
    if (actions.includes('fail')) {
      assert.equal(coordinateTool(scope).inputSchema.properties.reason.pattern,undefined);
      validateAction(tool,{action:'fail',reason:'缺少资料'});
    }
  }
});

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'baton-coordinate-'));
  const store=createFixtureStore({databasePath:join(root,'state.sqlite'),workspaceRoot:join(root,'work')});
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  const run=store.createRun(store.listTasks()[0].id);
  return {store,run,root};
}

const entry={nextNodeId:'requirements',nextAgentId:'agent_analyst',instruction:'整理需求'};
const submit={action:'submit'};
const example='开头\n\n'+String.fromCharCode(96).repeat(3)+'json\n{"env":{"example":"示例"},"managerDecision":{"nextNodeId":null}}\n'+String.fromCharCode(96).repeat(3)+'\n\n结尾';

test('stdio MCP rejects retired actions before registration, isolates member permissions and commits only once',async t=>{
  const {store,run,root}=await fixture(t);
  let count=0;
  await executeRun(store,run.id,{runFilesRoot:root,invoke:async input=>{
    const client=new Client({name:'coordination-test',version:'1'});
    try {
      await client.connect(new StdioClientTransport({...input.historyMcp.servers.baton_task,stderr:'pipe'}));
      const tools=(await client.listTools()).tools;
      const call=args=>client.callTool({name:'coordinate',arguments:args});
      assert.ok(!tools.some(tool=>tool.name==='send_message'));
      const actions=tools.find(tool=>tool.name==='coordinate')?.inputSchema.properties.action.enum ?? [];
      assert.equal(input.outputSchema,undefined);
      assert.equal(actions.includes('fail'),false);
      assert.doesNotMatch(input.systemPrompt,/【协议规范】|陌生同事|必须调用一次|不要用 JSON/);
      const toolsSection=input.systemPrompt.split('【工具使用】')[1];
      const protocol=input.systemPrompt.split('【输出协议】')[1].split('【工具使用】')[0];
      assert.match(protocol,/点名：.*<mention:员工ID\/>.*写清请求/);
      assert.match(input.systemPrompt,/皮球不要停在我这里[\s\S]*皮球不能永远踢下去/);
      assert.doesNotMatch(toolsSection,/团队协作：|<mention:/);
      assert.doesNotMatch(toolsSection,/\b(?:wait|record)\b/);
      assert.equal(toolsSection.includes('submit'),actions.includes('submit'));
      assert.equal(actions.some(action=>['assign','consult','handoff'].includes(action)),false);
      assert.match(toolsSection,/任务工具：用 baton_task 核对任务进度/);
      assert.ok(!input.historyMcp.servers.baton_team);
      assert.ok(tools.some(t=>t.name==='resume_execution'));
      assert.ok((await client.callTool({name:'resume_execution',arguments:{reason:'执行中'}})).isError);
      assert.equal(input.systemPrompt.match(/平台工具：用 baton_platform/g).length,1);
      if (++count===1) {
        assert.deepEqual(actions,['submit']);
        for(const invalid of [{action:'assign',assignments:[entry]},{action:'consult',recipientAgentId:'agent_analyst',question:'?'},{action:'handoff',recipientAgentId:'agent_analyst'},{action:'wait'},{action:'record',decisions:[{summary:'决定'}]}])
          assert.equal((await call(invalid)).isError,true);
        return {finalText:'<mention:agent_analyst/> 整理需求 <mention:agent_analyst/>'};
      }
      if (count===2) {
        assert.deepEqual(tools.map(t=>t.name).sort(),['ask_user','list_tasks','read_collaboration','read_task','resume_execution']);
        await assert.rejects(coordinateFixture(input,{action:'record',decisions:[{summary:'决定'}]}),/不能协调/);
        assert.equal((await call(submit)).isError,true);
        return {finalText:example+' <mention:'+run.manager.id+'/>',registeredAction:submit};
      }
      const receipt=await call(submit);
      assert.deepEqual(JSON.parse(receipt.content[0].text),{status:'registered',action:'submit'});
      assert.deepEqual(await call(submit),receipt);
      assert.equal((await call({action:'wait'})).isError,true);
      assert.equal((await client.callTool({name:'ask_user',arguments:{questions:[{question:'?',reason:'test'}]}})).isError,true);
      return {finalText:'提交验收'};
    } finally {await client.close();}
  }});
  assert.equal(count,3);
  const workspace=store.getRunWorkspace(run.id);
  assert.equal(workspace.run.acceptanceReport,'提交验收');
  assert.notEqual(workspace.run.acceptanceRequest.summary,workspace.run.acceptanceReport);
  assert.equal(store.getRun(run.id).status,'awaiting_acceptance');
  assert.equal(store.getRunWorkspace(run.id).messages.filter(m=>m.content.startsWith(example)).length,1);
  assert.equal(store.listDispatches(run.id).filter(d=>d.purpose==='node').length,1);
});

test('two human messages get two ordinary manager replies without a correction or immediate patrol',async t=>{
  const {store,run,root}=await fixture(t);
  const prompts=[];
  store.submitHumanMessage(run.id,{content:'解释一下这个别名。'});
  await executeRun(store,run.id,{runFilesRoot:root,invoke:async input=>{
    prompts.push(input.prompt);
    if (prompts.length===1) store.submitHumanMessage(run.id,{content:'它是我设置的吗？'});
    return {finalText:prompts.length===1?'这是账号别名。':'这个别名是我建议的。'};
  }});
  const w=store.getRunWorkspace(run.id);
  assert.equal(prompts.length,2);
  assert.ok(prompts.every(p=>!p.includes('协调纠错反馈')));
  assert.deepEqual(w.traces.map(t=>t.status),['completed','completed']);
  assert.deepEqual(w.dispatches.map(d=>[d.status,d.attempts]),[['done',1],['done',1]]);
  assert.ok(!w.events.some(e=>e.type==='run.routing_incomplete'||e.type==='dispatch.retry_scheduled'));
  assert.equal(w.run.status,'running');
  assert.equal(store.prepareRunPatrol(run.id),false);
  store.submitHumanMessage(run.id,{content:'现在提交验收。'});
  assert.equal(store.prepareRunPatrol(run.id),true);
  await executeRun(store,run.id,{runFilesRoot:root,invoke:async input=>{
    await coordinateFixture(input,submit);
    return {finalText:'已提交验收。'};
  }});
  assert.equal(store.getRun(run.id).status,'awaiting_acceptance');
});

test('invalid coordination calls return tool errors without turning a plain reply into a retry',async t=>{
  const {store,run,root}=await fixture(t);
  await executeRun(store,run.id,{runFilesRoot:root,invoke:async input=>{
    await assert.rejects(coordinateFixture(input,{action:'submit',question:'不得创建问题'}));
    await assert.rejects(coordinateFixture(input,{action:'consult',recipientAgentId:'missing',question:'不得创建问题'}));
    return {finalText:'协调操作未成功。'};
  }});
  const w=store.getRunWorkspace(run.id);
  assert.equal(w.run.status,'running');
  assert.equal(w.pendingQuestions.length,0);
  assert.deepEqual(w.traces.map(trace=>trace.status),['completed']);
  assert.ok(!w.events.some(e=>e.type==='run.routing_incomplete'));
});

test('a manager may finish in prose while work remains, then submit after the member replies',async t=>{
  const {store,run,root}=await fixture(t);
  let turns=0;
  await executeRun(store,run.id,{runFilesRoot:root,invoke:async input=>{
    if (input.runtimeMemberId==='agent_analyst') return {finalText:'<mention:'+run.manager.id+'/> 已完成'};
    if (++turns===1) {
      store.enqueueDispatch(run.id,{recipientAgentId:'agent_analyst',workflowNodeId:'requirements',purpose:'node',messageIds:[]});
      await assert.rejects(coordinateFixture(input,{action:'wait'}));
      return {finalText:'需求仍在整理中。'};
    }
    await coordinateFixture(input,submit);
    return {finalText:'工作已结束。'};
  }});
  const {traces,messages,run:current}=store.getRunWorkspace(run.id);
  assert.equal(current.status,'awaiting_acceptance');
  assert.equal(turns,2);
  assert.ok(traces.every(trace=>trace.status==='completed'));
  assert.equal(messages.filter(message=>message.content==='需求仍在整理中。').length,1);
});

for(const mode of ['failure','cancel']) test('pending coordination is discarded on '+mode,async t=>{
  const {store,run}=await fixture(t);
  store.initializeDispatches(run.id);
  const delivery=store.claimDispatch(run.id);
  const trace=store.createTrace(run.id,{agentId:delivery.recipientAgentId,workflowNodeId:delivery.workflowNodeId,type:delivery.purpose});
  store.attachDispatchTrace(delivery.id,trace.id);
  const context={taskId:run.taskId,runId:run.id,dispatchId:delivery.id,traceId:trace.id,runtime:{},prompt:'test'};
  await assert.rejects(withHistoryTools(store,run.manager,context,async input=>{
    await coordinateFixture(input,submit);
    if(mode==='cancel'){
      store.stopTaskExecution(run.id,trace.id);
      await assert.rejects(coordinateFixture(input,submit),/不能协调/);
    }
    throw Error('interrupted');
  }),/interrupted/);
  assert.ok(!store.listDispatches(run.id).some(d=>d.purpose==='node'));
  if(mode==='failure'){
    const retry=await withHistoryTools(store,run.manager,context,async()=>({finalText:'无动作'}));
    assert.equal(retry.registeredAction,undefined);
  }
});

test('group tags route without a tool, while JSON and ordinary text never wake the sender',async t=>{
  const {store,root}=await fixture(t);
  for(const action of ['ask','delegate']){
    const chat=store.openCommunication({kind:'group',name:action,memberAgentIds:['agent_analyst','agent_designer']});
    store.sendCommunication(chat.id,{content:'讨论',mentionAgentIds:['agent_analyst'],clientRequestId:randomUUID()});
    let count=0;
    const service=createCommunicationService(store,{root:join(root,'communications'),invoke:async input=>{
      if(++count===1){
        const client=new Client({name:'group-schema-test',version:'1'});
        try {
          await client.connect(new StdioClientTransport(input.historyMcp.servers.baton_conversation));
          assert.ok(!(await client.listTools()).tools.some(tool=>tool.name==='send_message'));
        } finally { await client.close(); }
        await assert.rejects(coordinateFixture(input,{action,mentionAgentIds:['agent_designer']}));
        return {finalText:'<mention:agent_designer/> 请处理'};
      }
      return {finalText:'{"reply":"示例","mentionAgentIds":["agent_analyst"],"action":"ask"}'};
    }});
    await service.kick(chat.id);
    const {messages,deliveries}=store.getCommunication(chat.id);
    assert.equal(deliveries.length,2);
    assert.equal(messages.at(-1).action,'reply');
    assert.match(messages.at(-1).content,/mentionAgentIds/);
    assert.deepEqual(messages.at(-1).mentionAgentIds,[]);
  }
});

test('failed runtime cannot publish pending acceptance after the persistent store reopens',async t=>{
  const root=await mkdtemp(join(tmpdir(),'baton-coordinate-restart-'));
  const options={databasePath:join(root,'state.sqlite'),workspaceRoot:join(root,'work')};
  let store=createFixtureStore(options);
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  const run=store.createRun(store.listTasks()[0].id);
  await executeRun(store,run.id,{runFilesRoot:root,invoke:async input=>{
    await coordinateFixture(input,submit);
    throw Error('fixture provider exit');
  }});
  store.close();
  store=createFixtureStore(options);
  assert.equal(store.getRun(run.id).status,'failed');
  assert.equal(store.listDispatches(run.id).length,1);
  store.retryFailedOrchestration(run.id);
  await executeRun(store,run.id,{runFilesRoot:root,invoke:async input=>{
    await coordinateFixture(input,{action:'submit'});
    return {finalText:'恢复后直接提交'};
  }});
  assert.equal(store.getRun(run.id).status,'awaiting_acceptance');
  assert.equal(store.listDispatches(run.id).length,1);
  assert.ok(!store.getRunWorkspace(run.id).messages.some(m=>m.content===entry.instruction));
});

test('a paused manager answering a user has no coordination tools',async t=>{
  const {store,run,root}=await fixture(t);
  store.pauseRun(run.id);
  store.submitHumanMessage(run.id,{recipientAgentId:run.manager.id,content:'进度如何？'},{initialize:true});
  let seen=false;
  await executeRun(store,run.id,{runFilesRoot:root,invoke:async input=>{
    seen=true;
    assert.doesNotMatch(input.prompt,/本轮职责|（inquiry）/);
    assert.ok(!input.historyMcp.servers.baton_team);
    const client=new Client({name:'paused',version:'1'});
    try {
      await client.connect(new StdioClientTransport(input.historyMcp.servers.baton_task));
      assert.deepEqual((await client.listTools()).tools.map(t=>t.name).sort(),['list_tasks','read_collaboration','read_task','resume_execution']);
      assert.ok((await client.callTool({name:'resume_execution',arguments:{reason:'不能解除暂停'}})).isError);
    } finally {await client.close();}
    return {finalText:'已暂停'};
  }});
  assert.ok(seen);
  assert.equal(store.getRun(run.id).status,'paused');
});

test('automation failure is explicit and never inferred from text',async t=>{
  const {store,root}=await fixture(t);
  const automation=store.saveAutomation({managerAgentId:'system_project_manager',title:'故障边界',objective:'无法继续',
    memberAgentIds:['system_project_manager'],workflowTemplateId:'software_delivery',cron:'* * * * *'});
  const {runId}=store.triggerAutomation(automation.id);
  await executeRun(store,runId,{runFilesRoot:root,invoke:async input=>{
    const client=new Client({name:'automation',version:'1'});
    try {
      await client.connect(new StdioClientTransport(input.historyMcp.servers.baton_task));
      const tools=(await client.listTools()).tools;
      assert.ok(tools.some(t=>t.name==='resume_execution') && !tools.some(t=>t.name==='ask_user'));
      assert.deepEqual(tools.find(t=>t.name==='coordinate').inputSchema.properties.action.enum,['submit','fail']);
    } finally {await client.close();}
    assert.match(input.systemPrompt,/【输出协议】[^]*无法继续时，用 baton_task.coordinate 的 fail/);
    await coordinateFixture(input,{action:'fail',reason:'自动化缺少资料'});
    return {finalText:'不能执行'};
  }});
  assert.equal(store.getRun(runId).status,'failed');
  assert.match(store.getRunWorkspace(runId).traces.at(-1).error,/自动化缺少资料/);
});

test('only active peers in final Markdown prose wake, once and in source order', async()=>{
  const {mentionedEmployees}=await import('../server/prompts.mjs');
  const peers=[{id:'a'},{id:'b'},{id:'me'},{id:'gone',status:'deleted'},{id:'user',type:'human'}];
  const get=text=>mentionedEmployees(text,peers,'me');
  assert.deepEqual(get('**<mention:b/>** 请复查\n\n- <mention:a/> 说明\n- <mention:b/> 补充'),['b','a']);
  for (const text of ['@a <mention:me/> <mention:gone/> <mention:user/> <mention:other/>','> <mention:a/>','`<mention:a/>`','~~~\n<mention:a/>\n~~~','[链接](<mention:a/>)','\\<mention:a/>']) assert.deepEqual(get(text),[],text);
});

test('manager can mention two peers in one message. A plain response creates no return delivery', async t=>{
  const {store,root,run}=await fixture(t);
  const recipients=run.participants.filter(m=>m.type==='agent' && m.id!==run.manager.id).slice(0,2);
  assert.equal(recipients.length,2);
  const body=recipients.map(m=>'<mention:'+m.id+'/> 请分别完成自己的部分').join('\n');
  const received=[];
  await executeRun(store,run.id,{runFilesRoot:root,invoke:async input=>{
    const id=input.runtimeMemberId;
    if(id===run.manager.id) {
      await coordinateFixture(input,{action:'submit'});
      return {finalText:body};
    }
    received.push(id);
    assert.ok(input.prompt.includes(body));
    return {finalText:'已处理，未点名。'};
  }});
  assert.equal(store.getRun(run.id).acceptanceRequest ?? null,null,'a directed message takes priority over submission');
  assert.deepEqual(received.sort(),recipients.map(m=>m.id).sort());
  const {messages,traces}=store.getRunWorkspace(run.id);
  assert.equal(messages.filter(m=>m.content===body).length,1);
  assert.equal(traces.filter(t=>t.agentId===run.manager.id).length,1);
  assert.equal(traces.filter(t=>t.status==='completed').length,3);
});

test('pending acceptance routes an explicit mention and its reply as inquiries without reopening work', async t => {
  const {store,run,root}=await fixture(t);
  store.requestHumanAcceptance(run.id);
  store.submitHumanMessage(run.id,{content:'请点名一位同事',recipientAgentId:run.manager.id},{initialize:true});
  const recipients=[];
  await executeRun(store,run.id,{runFilesRoot:root,invoke:async input=>{
    const delivery=store.getDispatch(input.dispatchId);
    recipients.push(delivery.recipientAgentId);
    assert.match(input.systemPrompt,/【输出协议】[^]*<mention:员工ID\/>/);
    assert.match(input.systemPrompt,/待验收时，[^\n]*人类明确要求[^\n]*baton_task\.resume_execution/);
    assert.match(input.systemPrompt,/人类叫停时立即停止/);
    assert.equal(delivery.purpose,'inquiry');
    assert.equal(store.getRun(run.id).status,'awaiting_acceptance');
    if (recipients.length===1) {
      const client=new Client({name:'acceptance',version:'1'});
      try {
        await client.connect(new StdioClientTransport({...input.historyMcp.servers.baton_task,stderr:'pipe'}));
        assert.deepEqual((await client.listTools()).tools.map(t=>t.name).sort(),['ask_user','coordinate','list_tasks','read_collaboration','read_task','resume_execution','update_workflow_nodes']);
        assert.equal((await client.callTool({name:'coordinate',arguments:submit})).isError,true);
      } finally { await client.close(); }
      return {finalText:'<mention:agent_analyst/> 请说明进度'};
    }
    const client=new Client({name:'indirect-inquiry',version:'1'});
    try {
      await client.connect(new StdioClientTransport(input.historyMcp.servers.baton_task));
      const tools=(await client.listTools()).tools;
      assert.ok(tools.some(t=>t.name==='resume_execution'));
      assert.ok(!tools.some(t=>['ask_user','coordinate'].includes(t.name)));
      assert.ok((await client.callTool({name:'resume_execution',arguments:{reason:'员工转交'}})).isError);
    } finally {await client.close();}
    if (recipients.length===2) return {finalText:'<mention:'+run.manager.id+'/> 已完成'};
    return {finalText:'已确认'};
  }});
  assert.deepEqual(recipients,[run.manager.id,'agent_analyst',run.manager.id]);
  assert.equal(store.getRun(run.id).status,'awaiting_acceptance');
});

for (const manager of [true,false]) test('same task MCP supports resuming then asking as '+(manager?'manager':'member'), async t=>{
  const {store,run,root}=await fixture(t);
  store.requestHumanAcceptance(run.id);
  store.submitHumanMessage(run.id,{content:'请继续工作，先向我确认日期',recipientAgentId:manager?run.manager.id:'agent_analyst'},{initialize:true});
  await executeRun(store,run.id,{runFilesRoot:root,invoke:async input=>{
    const client=new Client({name:'resume-ask',version:'1'});
    try {
      await client.connect(new StdioClientTransport({...input.historyMcp.servers.baton_task,stderr:'pipe'}));
      const names=(await client.listTools()).tools.map(t=>t.name);
      assert.ok(names.includes('ask_user') && names.includes('resume_execution'));
      assert.equal(names.includes('coordinate'),manager);
      const ask=()=>client.callTool({name:'ask_user',arguments:{questions:[{question:'哪天交付？',reason:'确定排期'}]}});
      assert.match((await ask()).content[0].text,/待验收/);
      assert.equal(store.getRun(run.id).status,'awaiting_acceptance');
      assert.equal(store.pendingQuestions(run.id).length,0);
      const result=await client.callTool({name:'resume_execution',arguments:{reason:'人类要求继续工作'}});
      assert.equal(JSON.parse(result.content[0].text).status,'running');
      assert.equal((await ask()).isError,undefined);
      return {finalText:'等待澄清'};
    } finally {await client.close();}
  }});
  assert.equal(store.pendingQuestions(run.id).length,1);
  assert.equal(store.getRun(run.id).status,'awaiting_human');
});
