import {coordinateFixture} from './helpers/provider-ask-user.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../server/store.mjs';
import { createFixtureStore } from './fixture-store.mjs';
import { executeRun } from '../server/orchestrator.mjs';
import { taskPrompt } from '../server/prompts.mjs';
import { withHistoryTools } from '../server/history/bridge.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { readFile } from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

function managerPrompt(store,run,delivery) {
 const task=store.getRunTask(run.id);
 return taskPrompt({task,run,agent:run.manager,delivery,roster:run.participants,
  messages:[],session:{},cwd:task.workspacePath});
}
function pending(store,runId){return store.pendingQuestions(runId).filter(item=>item.recipient.type==='human');}
function deliveryFor(store,runId,traceId){return store.listDispatches(runId).find(item=>item.traceIds.includes(traceId));}
function active(store,runId,traceId,agentId){return {taskId:store.getRun(runId).taskId,runId,traceId,agentId,dispatchId:deliveryFor(store,runId,traceId).id};}
function newDelivery(store,runId){store.initializeDispatches(runId);const delivery=store.claimDispatch(runId);const trace=store.createTrace(runId,{agentId:delivery.recipientAgentId,workflowNodeId:delivery.workflowNodeId,type:delivery.purpose});store.attachDispatchTrace(delivery.id,trace.id);return {delivery,trace};}

test('ask_user freezes all questions in one pending message', async ()=>{
 const store=createFixtureStore(),task=store.listTasks()[0],run=store.createRun(task.id),{delivery,trace}=newDelivery(store,run.id),context=active(store,run.id,trace.id,delivery.recipientAgentId);
 try{
  const result=store.askUser(context,{questions:[{question:'站点？',reason:'需要范围',options:[{label:'正式站',description:'公开'},{label:'预览站'}]},{question:'验收端？',reason:'影响测试',options:[{label:'桌面'},{label:'手机'}],multiSelect:true},{question:'截止时间？',reason:'需要安排'}]});
  assert.equal(result.status,'waiting');assert.equal(result.questionCount,3);
  assert.equal(pending(store,run.id)[0].clarification.questions[1].allowInput,true);
  const questions=pending(store,run.id);assert.deepEqual(questions[0].clarification.questions.map(q=>q.question),['站点？','验收端？','截止时间？']);
  assert.equal(store.getDispatch(delivery.id).status,'waiting');assert.equal(store.getRun(run.id).status,'awaiting_human');
  assert.throws(()=>store.askUser(context,{questions:[{question:'重复',reason:'不应该保存'}]}),/执行已结束/);
  assert.equal(pending(store,run.id).length,1);
 }finally{store.close();}
});

test('ask_user numbers each question once without rewriting decimals or unrelated numbers',()=>{
 const store=createFixtureStore(),run=store.createRun(store.listTasks()[0].id),{delivery,trace}=newDelivery(store,run.id);
 try {
  const titles=['1. 你更喜欢哪种天气？','2. 你愿意参加哪些休闲活动？','3.5 小时够吗？','2026.12 发布吗？','5. 还有什么偏好想补充？'];
  const saved=store.askUser(active(store,run.id,trace.id,delivery.recipientAgentId),{questions:titles.map(question=>({question,reason:'测试'}))});
  const expected=['你更喜欢哪种天气？','你愿意参加哪些休闲活动？',titles[2],titles[3],'还有什么偏好想补充？'];
  const raw=store.getRunMessage(run.id,saved.questionId);
  assert.deepEqual(raw.clarification.questions.map(item=>item.question),expected);
  assert.equal(raw.content,expected.map((title,i)=>(i+1)+'. '+title).join('\n'));
  assert.deepEqual(pending(store,run.id)[0].clarification,raw.clarification);
 }finally{store.close();}
});

test('single choice supports options only and still rejects selecting two',()=>{
 const store=createFixtureStore(),run=store.createRun(store.listTasks()[0].id),{delivery,trace}=newDelivery(store,run.id);
 try {
  const {questionId}=store.askUser(active(store,run.id,trace.id,delivery.recipientAgentId),{questions:[
    {question:'下一步？',reason:'确认',allowInput:false,options:[{label:'整理'},{label:'暂停'}]}]});
  const reply=body=>store.submitHumanMessage(run.id,{replyToMessageId:questionId,...body});
  assert.equal(pending(store,run.id)[0].clarification.allowInput,false);
  assert.throws(()=>reply({content:'补充'}),/仅允许选择/);
  assert.throws(()=>reply({selectedIndices:[0,1]}),/选项无效/);
  assert.equal(reply({selectedIndices:[0]}).message.content,'整理');
 }finally{store.close();}
});

test('choice-only multi-select forbids typed answers in both single and batch replies',()=>{
 for(const batch of [false,true]){
  const store=createFixtureStore(),run=store.createRun(store.listTasks()[0].id),{delivery,trace}=newDelivery(store,run.id);
  try {
   const scope=active(store,run.id,trace.id,delivery.recipientAgentId);
   const choice={question:'验收端？',reason:'测试',multiSelect:true,allowInput:false,options:[{label:'桌面'},{label:'手机'}]};
   assert.throws(()=>store.askUser(scope,{questions:[{...choice,options:[],multiSelect:false}]}),/仅选择题/);
   const {questionId}=store.askUser(scope,{questions:batch?[choice,{question:'日期？',reason:'排期'}]:[choice]});
   const reply=part=>store.submitHumanMessage(run.id,{replyToMessageId:questionId,...(batch?{answers:[part,{content:'周五'}]}:part)});
   for(const part of [{},{content:'自填'},{selectedIndices:[0],content:'补充'}]) assert.throws(()=>reply(part),/仅允许选择/);
   assert.equal(pending(store,run.id).length,1);
   assert.ok(reply({selectedIndices:[0,1]}).message.content.includes('桌面、手机'));
  } finally {store.close();}
 }
});

test('batch reply is atomic, keeps option order, and resumes only after the entire batch and Run are clear',()=>{
 const store=createFixtureStore(),run=store.createRun(store.listTasks()[0].id),{delivery,trace}=newDelivery(store,run.id);
 try{
  const result=store.askUser(active(store,run.id,trace.id,delivery.recipientAgentId),{questions:[{question:'站点？',reason:'范围',options:[{label:'正式站'},{label:'预览站'}]},{question:'验收端？',reason:'测试',options:[{label:'桌面'},{label:'手机'}],multiSelect:true},{question:'截止？',reason:'排期'}]});
  const replyToMessageId=result.questionId;
  const raw=()=>store.getRunWorkspace(run.id).messages.filter(row=>row.kind.startsWith('clarification_'));
  assert.equal(raw().length,1);
  const answers=[{selectedIndices:[1]},{selectedIndices:[1,0],content:'仅验首页'},{content:'周五'}];
  assert.throws(()=>store.submitHumanMessage(run.id,{replyToMessageId,content:'仅第一题'}),/一次提交/);
  assert.throws(()=>store.submitHumanMessage(run.id,{replyToMessageId,answers:[...answers.slice(0,2),{}]}),/未回答/);
  assert.throws(()=>store.submitHumanMessage(run.id,{replyToMessageId,answers:[...answers.slice(0,2),{selectedIndices:[2]}]}),/选项无效/);
  assert.equal(raw().length,1);
  assert.equal(store.getDispatch(delivery.id).status,'waiting');
  const fileId='attachment_11111111-2222-4333-8444-555555555555';
  store.registerRunAttachment(run.id,{id:fileId,name:'a.txt',path:'attachments/'+fileId+'/a.txt',bytes:1,sha256:'a'.repeat(64)});
  const command={replyToMessageId,answers,attachmentIds:[fileId],clientRequestId:'batch-one'};
  assert.throws(()=>store.submitHumanMessage(run.id,command),/附件所属/);
  answers[2].attachmentIndices=[0];
  const reply=store.submitHumanMessage(run.id,command);
  assert.equal(reply.queued,true);
  assert.equal(reply.message.clarificationAnswer.answers[1].content,'桌面、手机\n\n仅验首页');
  assert.equal(store.submitHumanMessage(run.id,command).replayed,true);
  assert.throws(()=>store.submitHumanMessage(run.id,{...command,answers:[...answers.slice(0,2),{content:'不同'}]}));
  assert.deepEqual(raw().map(row=>row.kind),['clarification_question','clarification_answer']);
  assert.equal(raw()[1].replyToMessageId,replyToMessageId);
  assert.equal(raw()[1].sequence,raw()[0].sequence+1);
  const history=store.currentTaskQuery(run.id,run.taskId,delivery.recipientAgentId,'read_collaboration',{limit:2});
  assert.equal(history.items.length,2);
  const answer=history.items.find(item=>item.kind==='clarification_answer');
  assert.equal(answer.replyTo,replyToMessageId);
  assert.deepEqual(answer.clarificationAnswer.answers[2].attachmentIndices,[0]);
  assert.deepEqual(answer.attachments,['a.txt']);
  assert.equal(store.claimDispatch(run.id).id,delivery.id);
 }finally{store.close();}
});

test('cancelled and finished runs reject late answers; waiting batches survive a Store restart',async()=>{
 const root=await mkdtemp(join(tmpdir(),'baton-ask-restart-'));
 const store=createFixtureStore({databasePath:join(root,'baton.sqlite'),workspaceRoot:join(root,'workspace')}),run=store.createRun(store.listTasks()[0].id),{delivery,trace}=newDelivery(store,run.id);
 try{
  const saved=store.askUser(active(store,run.id,trace.id,delivery.recipientAgentId),{questions:[{question:'一题',reason:'A'},{question:'二题',reason:'B'}]});
  const options={databasePath:join(root,'baton.sqlite'),workspaceRoot:join(root,'workspace')};store.close();const restored=createStore(options);const before=restored.getDispatch(delivery.id);assert.equal(before.status,'waiting');assert.equal(before.waitingMessageId,saved.questionId);assert.equal(pending(restored,run.id)[0].clarification.questions.length,2);
  restored.cancelRun(run.id,'fixture cancelled');
  assert.throws(()=>restored.submitHumanMessage(run.id,{replyToMessageId:saved.questionId,content:'late'}),/待回答/);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('orchestrator treats a saved question as the terminal result and allows fast answers', async ()=>{
 const root=await mkdtemp(join(tmpdir(),'baton-ask-orchestrator-'));
 const store=createFixtureStore({workspaceRoot:join(root,'work')}),task=store.listTasks()[0],run=store.createRun(task.id);
 try{
  let calls=0, firstDispatch, firstSession;
  await executeRun(store,run.id,{runFilesRoot:join(root,'files'),invoke:async input=>{
   if(++calls===1){
    firstDispatch=input.dispatchId;firstSession=input.session.sessionId;
    const result=store.askUser(active(store,run.id,input.traceId,run.manager.id),{questions:[
      {question:'1. 周末出行你首选哪种方式？（单选，短选项）',reason:'范围',options:[{label:'公交'},{label:'自驾'}]},
      {question:'2. 你愿意参加哪些活动？（多选）',reason:'活动',multiSelect:true,options:[{label:'公园散步'},{label:'室内观影'}]},
      {question:'3、请选择你最看重的出行因素。（单选，共6项）',reason:'安排',options:[{label:'交通方便'},{label:'费用较低'}]},
      {question:'问题4. 你对活动安排还有什么要求？请自由输入。',reason:'补充'},
    ]});
    input.onClarification(result);
    assert.equal(store.getRun(run.id).status,'awaiting_human');
    const answers=['公交','公园散步','交通方便','等等等等'];
    store.submitHumanMessage(run.id,{replyToMessageId:result.questionId,answers:answers.map((content,index)=>index<3?{selectedIndices:[0]}:{content})});
    assert.deepEqual(store.getRunWorkspace(run.id).messages.filter(m=>m.kind.startsWith('clarification_')).map(m=>m.sequence),[1,2]);
    assert.equal(store.getDispatch(firstDispatch).status,'queued');
    // Valid-but-wrong acceptance from the old invocation must be ignored.
    return {finalText:JSON.stringify({summary:'迟到的验收',coordination:{managerDecision:{nextNodeId:null,nextAgentId:null}}})};
   }
   if(input.dispatchId===firstDispatch){assert.equal(input.session.sessionId,firstSession);assert.ok(!store.getRun(run.id).acceptanceRequest);}
   assert.match(input.systemPrompt,/你是此团队 manager（leader）/);
   const expected=[
    '问题1. 周末出行你首选哪种方式？（单选，短选项）\n回答：公交',
    '问题2. 你愿意参加哪些活动？（多选）\n回答：公园散步',
    '问题3. 请选择你最看重的出行因素。（单选，共6项）\n回答：交通方便',
    '问题4. 你对活动安排还有什么要求？请自由输入。\n回答：等等等等',
   ].join('\n\n');
   assert.ok(input.prompt.includes(expected),input.prompt);
   assert.doesNotMatch(input.prompt,/原始问题（仅供参考）|澄清答复/);
   await coordinateFixture(input,{action:'submit'});return {finalText:'收到四条回答'};
  }});
  assert.equal(calls,2);
  assert.equal(store.listDispatches(run.id).filter(item=>item.id===firstDispatch).length,1);
  assert.equal(store.getRun(run.id).status,'awaiting_acceptance');
  assert.equal(store.getRunTrace(run.id,store.listDispatches(run.id)[0].traceIds[0]).status,'completed');
  assert.ok(!store.getRunWorkspace(run.id).messages.some(item=>item.content==='迟到的验收'));
 }finally{store.close();await rm(root,{recursive:true,force:true});}
});

test('real MCP SDK asks a batch and the bridge rejects duplicate questions without extra broadcasts',async()=>{
 const store=createFixtureStore(),run=store.createRun(store.listTasks()[0].id),{delivery,trace}=newDelivery(store,run.id);
 try {
  let client;
  try {
  await withHistoryTools(store,run.manager,{taskId:run.taskId,runId:run.id,traceId:trace.id,dispatchId:delivery.id,runtime:{},...managerPrompt(store,run,delivery)},async input=>{
   const config=JSON.parse(await readFile(input.historyMcp.configPath,'utf8'));
   assert.ok(config.mcpServers.baton_task && !config.mcpServers.baton_team);
   assert.doesNotMatch(input.systemPrompt,/收到 waiting|立即结束本轮|allowInput|默认允许自填/);
   client=new Client({name:'ask-test',version:'1'});
   await client.connect(new StdioClientTransport({...input.historyMcp.servers.baton_task,stderr:'pipe'}));
   const tools=await client.listTools();assert.deepEqual(tools.tools.map(item=>item.name).sort(),['ask_user','coordinate','list_tasks','read_collaboration','read_task','resume_execution','update_workflow_nodes']);
   const field=tools.tools.find(t=>t.name==='ask_user').inputSchema.properties.questions.items.properties.allowInput;
   assert.equal(field.default,true);
   assert.match(field.description,/默认 true.*直接输入答案.*false 时不显示输入框.*只能从选项中选择/);
   const result=await client.callTool({name:'ask_user',arguments:{questions:[{question:'哪个站点？',reason:'需要决定',options:[{label:'正式'},{label:'预览'}]},{question:'截止时间？',reason:'需要排期'}]}});
   assert.equal(result.isError,undefined);
   assert.equal(JSON.parse(result.content[0].text).sequence,1);
   assert.equal(pending(store,run.id).length,1);
   const duplicate=await client.callTool({name:'ask_user',arguments:{questions:[{question:'再发一次',reason:'不应新增'}]}});assert.equal(duplicate.isError,true);
   assert.equal(pending(store,run.id).length,1);
   const ids=store.pendingQuestions(run.id).map(item=>item.id);
   store.submitHumanMessage(run.id,{replyToMessageId:ids[0],answers:[{selectedIndices:[1]},{content:'周五'}]});
   assert.equal(store.getDispatch(delivery.id).status,'queued');
   const inputs=store.memberInputMessages(delivery.id,{includeCurrent:true});
   assert.equal(inputs.filter(item=>item.kind==='clarification_answer').length,1);
   assert.equal(inputs.find(item=>item.kind==='clarification_answer').originalQuestions.length,2);
   assert.ok(inputs.find(item=>item.kind==='clarification_answer').originalRequest.includes('哪个站点'));
   assert.equal(store.listDispatches(run.id).filter(item=>item.recipientAgentId!==delivery.recipientAgentId).length,0);
  });
  } finally { await client?.close(); }
 } finally {store.close();}
});

test('automation execution excludes ask_user and states its human interaction boundary',async()=>{
 const store=createFixtureStore();
 try {
  store.updateWorkspaceSettings({workspaceRoot:'/tmp'});
  const automation=store.saveAutomation({managerAgentId:'system_project_manager',title:'自动澄清边界',objective:'不得向用户提问',memberAgentIds:['system_project_manager'],workflowTemplateId:'software_delivery',cron:'* * * * *'});
  const triggered=store.triggerAutomation(automation.id),run=store.getRun(triggered.runId),{delivery,trace}=newDelivery(store,run.id);
  assert.equal(store.getRunTask(run.id).kind,'automation');
  assert.equal(store.canAskUser(active(store,run.id,trace.id,delivery.recipientAgentId)),false);
  await withHistoryTools(store,run.manager,{taskId:run.taskId,runId:run.id,traceId:trace.id,dispatchId:delivery.id,runtime:{},...managerPrompt(store,run,delivery)},async input=>{
   const config=JSON.parse(await readFile(input.historyMcp.configPath,'utf8'));
   assert.ok(config.mcpServers.baton_task && !config.mcpServers.baton_team);
   assert.ok(!input.historyMcp.servers.baton_task.args.includes('--ask-user'));
   assert.match(input.systemPrompt,/任务类型：自动化任务/);
   assert.match(input.systemPrompt,/自动化任务不询问或等待人类/);
  });
 } finally {store.close();}
});
