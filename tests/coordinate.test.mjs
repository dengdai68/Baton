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

test('model schemas allow full IDs and summaries while the bridge rejects whitespace',()=>{
  for (const [scope,args,field] of [
    [['task'],{action:'record',decisions:[{summary:'T76 联调已完成'}]},p=>p.decisions.items.properties.summary],
  ]) {
    const schema=field(coordinateTool(scope).inputSchema.properties);
    assert.equal(schema.minLength,1);
    assert.equal(schema.pattern,undefined);
    const tool=coordinateTool(scope,{serverValidation:true});
    validateAction(tool,args);
    args.decisions[0].summary='  ';
    assert.throws(()=>validateAction(tool,args));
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

test('stdio MCP validates a batch before registration, isolates member permissions and commits only once',async t=>{
  const {store,run,root}=await fixture(t);
  let count=0;
  await executeRun(store,run.id,{runFilesRoot:root,invoke:async input=>{
    const client=new Client({name:'coordination-test',version:'1'});
    try {
      await client.connect(new StdioClientTransport({...input.historyMcp.servers.baton_team,stderr:'pipe'}));
      const tools=(await client.listTools()).tools;
      const call=args=>client.callTool({name:'coordinate',arguments:args});
      assert.ok(!tools.some(tool=>tool.name==='send_message'));
      const actions=tools.find(tool=>tool.name==='coordinate').inputSchema.properties.action.enum;
      assert.equal(input.outputSchema,undefined);
      assert.equal(actions.includes('fail'),false);
      assert.doesNotMatch(input.systemPrompt,/【协议规范】|陌生同事|必须调用一次|不要用 JSON/);
      const toolsSection=input.systemPrompt.split('【工具使用】')[1];
      const protocol=input.systemPrompt.split('【输出协议】')[1].split('【工具使用】')[0];
      assert.match(protocol,/点名：.*<mention:员工ID\/>.*只标记本轮直接接收人.*转述分工只写姓名.*\n.*点回发起人/);
      assert.match(protocol,/皮球不要停在我这里[\s\S]*皮球不能永远踢下去/);
      assert.doesNotMatch(toolsSection,/团队协作：|<mention:/);
      assert.equal(protocol.includes('等待其他成员用 baton_team.coordinate'),actions.includes('wait'));
      assert.equal(actions.some(action=>['assign','consult','handoff'].includes(action)),false);
      assert.match(toolsSection,/任务工具：用 baton_task 核对任务进度/);
      assert.doesNotMatch(toolsSection,/resume_execution/);
      assert.equal(input.systemPrompt.match(/平台工具：用 baton_platform/g).length,1);
      if (++count===1) {
        assert.ok(actions.includes('wait'));
        for(const invalid of [{action:'assign',assignments:[entry]},{action:'consult',recipientAgentId:'agent_analyst',question:'?'},{action:'handoff',recipientAgentId:'agent_analyst'},{action:'wait'}])
          assert.equal((await call(invalid)).isError,true);
        return {finalText:'<mention:agent_analyst/> 整理需求 <mention:agent_analyst/>'};
      }
      if (count===2) {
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

test('a paused manager answering a user sees no coordination instructions',async t=>{
  const {store,run,root}=await fixture(t);
  store.pauseRun(run.id);
  store.submitHumanMessage(run.id,{recipientAgentId:run.manager.id,content:'进度如何？'},{initialize:true});
  let seen=false;
  await executeRun(store,run.id,{runFilesRoot:root,invoke:async input=>{
    seen=true;
    assert.doesNotMatch(input.systemPrompt,/【协议规范】|baton_team|派工用|提交验收前/);
    assert.ok(!input.historyMcp.servers.baton_team);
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
    assert.ok(!input.historyMcp.servers.baton_team.args.includes('--ask-user'));
    assert.match(input.systemPrompt,/【输出协议】[^]*无法继续时用 baton_team.coordinate 的 fail/);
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
    assert.match(input.systemPrompt,/【输出协议】[^]*待验收时点名只用于沟通/);
    assert.match(input.systemPrompt,/以人类的消息为最高行为准则.*人类叫停时立即停止[^]*发现循环时立即停止/);
    assert.equal(delivery.purpose,'inquiry');
    assert.equal(store.getRun(run.id).status,'awaiting_acceptance');
    if (recipients.length===1) return {finalText:'<mention:agent_analyst/> 请说明进度'};
    assert.doesNotMatch(input.systemPrompt,/resume_execution/);
    if (recipients.length===2) return {finalText:'<mention:'+run.manager.id+'/> 已完成'};
    return {finalText:'已确认'};
  }});
  assert.deepEqual(recipients,[run.manager.id,'agent_analyst',run.manager.id]);
  assert.equal(store.getRun(run.id).status,'awaiting_acceptance');
});
