import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createStore } from '../server/store.mjs';
import { previewSchedule } from '../server/automation-schedule.mjs';
import { createAutomationScheduler } from '../server/automation-scheduler.mjs';
import { createAutomationUI, automationScheduleLabel } from '../web/automations.mjs';
import { taskPrompt } from '../server/prompts.mjs';
function setup() {
  const store=createStore({workspaceRoot:'/tmp/automation-unit-work'});
  const input={managerAgentId:'system_project_manager',title:'自动简报',objective:'完成简报',memberAgentIds:['system_project_manager','agent_analyst'],workflowTemplateId:'content_delivery',cron:'* * * * *'};
  const at=new Date('2026-11-04T00:00:00Z');
  return {store,input,at,automation:store.saveAutomation(input,null,at)};
}
test('five-field cron validates timezone, ranges and DST',()=>{
  assert.equal(previewSchedule('0 9 * * 1-5','Asia/Shanghai',new Date('2026-11-06T02:00:00Z'),1)[0],'2026-11-09T01:00:00.000Z');
  for(const cron of ['* * * * * *','@daily','H * * * *','60 * * * *','0 0 31 2 *'])assert.throws(()=>previewSchedule(cron,'UTC'));
  assert.throws(()=>previewSchedule('* * * * *','invalid'));
  const times=previewSchedule('0 9 * * *','America/New_York',new Date('2026-10-31T14:00:00Z'),2);
  assert.equal(times[0],'2026-11-01T14:00:00.000Z');assert.equal(times[1],'2026-11-02T14:00:00.000Z');
});
test('automatic runs isolate list, participants, prompts and human commands; ordinary tasks unchanged',()=>{
  const {store,input,automation}=setup();try{
    const ordinary=store.createTask({managerAgentId:'system_project_manager',title:'普通',objective:'保持人类',memberAgentIds:input.memberAgentIds,workflowTemplateId:input.workflowTemplateId});const manual=store.createRun(ordinary.id);
    assert.ok(manual.participants.some(member=>member.type==='human'));
    const record=store.triggerAutomation(automation.id);assert.ok(record.runId,record.reason);
    const run=store.getRun(record.runId),task=store.getRunTask(run.id);
    assert.equal(task.kind,'automation');assert.ok(run.participants.every(member=>member.type==='agent'));
    assert.deepEqual(store.listTasks().map(item=>item.id),[ordinary.id]);assert.deepEqual(store.getBootstrap().runs.map(item=>item.id),[manual.id]);
    const dispatch=store.enqueueDispatch(run.id,{recipientAgentId:run.manager.id,workflowNodeId:'content_brief',purpose:'manager'});store.claimDispatch(run.id);
    assert.throws(()=>store.askQuestion(dispatch.id,{audience:'human',question:'请回答'},null),/自动化/);
    assert.throws(()=>store.addMessage({runId:run.id,recipientHuman:true,sender:{type:'agent',id:run.manager.id},content:'请回答'}),/自动化/);
    const prompt=taskPrompt({task,run,node:task.workflowSnapshot.nodes[0],trace:{id:'trace'},agent:run.manager,directory:'tmp',cwd:'tmp',workspace:store.getRunWorkspace(run.id),messages:[],roster:run.participants,mode:'manager',delivery:{id:dispatch.id,patrol:true},session:{}});
    assert.match(prompt.systemPrompt,/任务类型：自动化任务/);assert.doesNotMatch(prompt.systemPrompt,/audience（agent 或 human）|需要人类回答时/);
    const sent=store.submitHumanMessage(run.id,{content:'补充本轮目标'});
    assert.equal(sent.message.recipient.id,run.manager.id);
    assert.equal(sent.message.runId,run.id);
    assert.throws(()=>store.createTask({...input,priority:'high'}),/废弃/);
  }finally{store.close();}
});
test('operator instructions reopen only the addressed automation cycle; historical inquiries preserve completion',()=>{
  const {store,automation}=setup();
  try {
    const first=store.triggerAutomation(automation.id);
    store.requestHumanAcceptance(first.runId);
    const second=store.triggerAutomation(automation.id);
    const member=store.getRun(second.runId).participants.find(m=>m.type==='agent' && m.id!==store.getRun(second.runId).manager.id);
    store.requestHumanAcceptance(second.runId);
    const input={resumeExecution:true,content:'补充本轮要求',recipientAgentId:member.id,clientRequestId:'automation-followup'};
    const sent=store.submitHumanMessage(second.runId,input);
    assert.equal(store.getRun(second.runId).status,'running');
    assert.equal(store.triggerAutomation(automation.id).outcome,'skipped');
    assert.equal(store.submitHumanMessage(second.runId,input).replayed,true);
    const deliveries=store.listDispatches(second.runId).filter(d=>d.sourceMessageId===sent.message.id);
    assert.deepEqual(deliveries.map(d=>[d.recipientAgentId,d.purpose]),[[member.id,'instruction']]);
    const inquiry=store.submitHumanMessage(first.runId,{content:'解释上轮结果'});
    assert.equal(inquiry.message.kind,'inquiry');
    assert.equal(store.getRun(first.runId).status,'completed');
    const answer={runId:first.runId,sender:store.getRun(first.runId).manager,recipientHuman:true,kind:'inquiry_answer',content:'上轮结果'};
    assert.throws(()=>store.addMessage({...answer,replyToMessageId:sent.message.id}),/自动化/);
    assert.equal(store.addMessage({...answer,replyToMessageId:inquiry.message.id}).recipient.type,'human');
    assert.equal(store.getRun(first.runId).status,'completed');
  } finally { store.close(); }
});
test('trigger transaction confirms only finished awaiting acceptance and retains audit link',()=>{
  const {store,automation}=setup();try{
    const first=store.triggerAutomation(automation.id);store.requestHumanAcceptance(first.runId);
    const second=store.triggerAutomation(automation.id);assert.ok(second.runId);
    const previous=store.getRun(first.runId);assert.equal(previous.status,'completed');assert.equal(previous.confirmedBy,'automation');assert.equal(previous.confirmedByTriggerId,second.id);
    assert.equal(store.getRunWorkspace(first.runId).messages.length,0);
    const skip=store.triggerAutomation(automation.id);assert.equal(skip.outcome,'skipped');assert.equal(skip.runId,null);
    store.pauseRun(second.runId);assert.equal(store.triggerAutomation(automation.id).outcome,'skipped');
    assert.equal(store.getRun(second.runId).status,'paused');
    const detail=store.getAutomation(automation.id);
    assert.equal(detail.latestExecution.runId,second.runId);
    assert.equal(detail.latestExecution.status,'paused');
    assert.equal(detail.latestExecution.startedAt,store.getRun(second.runId).startedAt);
  }finally{store.close();}
});
test('invalid next configuration cannot accept prior run; disable still works',()=>{
  const {store,automation}=setup();try{
    const first=store.triggerAutomation(automation.id);store.requestHumanAcceptance(first.runId);
    store.updateAgent('agent_analyst',{status:'inactive'});
    const next=store.triggerAutomation(automation.id);assert.equal(next.outcome,'failed');assert.equal(next.runId,null);assert.equal(store.getRun(first.runId).status,'awaiting_acceptance');assert.equal(store.listRuns().length,1);
    assert.equal(store.saveAutomation({enabled:false},automation.id).enabled,false);
  }finally{store.close();}
});
test('scheduled claim is persistent and idempotent; missed occurrences skip, manual does not move schedule',()=>{
  const {store,automation,at}=setup();try{
    const plannedAt=automation.nextTriggerAt,nextAt=new Date(plannedAt);
    const first=store.triggerAutomation(automation.id,{plannedAt,at:nextAt}),duplicate=store.triggerAutomation(automation.id,{plannedAt,at:nextAt});assert.equal(first.id,duplicate.id);assert.equal(store.listAutomationTriggers(automation.id).total,1);
    const next=store.getAutomation(automation.id).nextTriggerAt;store.triggerAutomation(automation.id);assert.equal(store.getAutomation(automation.id).nextTriggerAt,next);
    store.requestHumanAcceptance(first.runId);
    const missed=store.triggerAutomation(automation.id,{plannedAt:next,at:new Date(+at+3600000)});assert.equal(missed.outcome,'skipped');assert.equal(store.getRun(first.runId).status,'awaiting_acceptance');
  }finally{store.close();}
});
test('pagination filters before slicing; no nested full list in bootstrap',()=>{
  const {store,input,automation}=setup();try{
    for(let i=0;i<24;i++)store.saveAutomation({...input,title:`分页 ${i}`,enabled:i%2===0});
    assert.equal(store.listAutomations().total,25);assert.equal(store.listAutomations({page:2}).items.length,5);assert.equal(store.listAutomations({status:'disabled'}).total,12);
    assert.throws(()=>store.listAutomations({page:0}),/query\.page/);assert.throws(()=>store.listAutomationTriggers(automation.id,{status:'bogus'}),/query\.status/);
    for(let i=0;i<23;i++)store.triggerAutomation(automation.id);
    assert.equal(store.listAutomationTriggers(automation.id,{page:2}).items.length,3);assert.equal(store.listAutomationTriggers(automation.id,{status:'skipped'}).total,22);
    assert.throws(()=>store.deleteAutomation(automation.id),/停用/);
  }finally{store.close();}
});
test('scheduler launches asynchronously and does not await provider',async()=>{
  let invoked=0,claimed=0,due=true;let resolve;
  const pending=new Promise(r=>resolve=r);
  const store={dueAutomations:()=>due?[{id:'auto',plannedAt:'now'}]:[],triggerAutomation:()=>{due=false;claimed++;return {runId:'run',outcome:'started'};}};
  const scheduler=createAutomationScheduler({getStore:()=>store,execute:()=>{invoked++;return pending;}});
  scheduler.tick();scheduler.tick();assert.equal(claimed,1);await Promise.resolve();assert.equal(invoked,1);resolve();scheduler.stop();
});

test('reopened Store preserves occurrence key, configuration and next-run confirmation',()=>{
  const dir=mkdtempSync(join(tmpdir(),'af-auto-')),options={databasePath:join(dir,'state.sqlite'),workspaceRoot:join(dir,'work')};let store=createStore(options);
  try{
    const auto=store.saveAutomation({managerAgentId:'system_project_manager',title:'持久调度',objective:'验证',memberAgentIds:['system_project_manager','agent_analyst'],workflowTemplateId:'content_delivery',cron:'* * * * *'});
    const first=store.triggerAutomation(auto.id,{plannedAt:auto.nextTriggerAt,at:new Date(auto.nextTriggerAt)});store.requestHumanAcceptance(first.runId);store.close();store=createStore(options);
    assert.equal(store.triggerAutomation(auto.id,{plannedAt:auto.nextTriggerAt,at:new Date(auto.nextTriggerAt)}).id,first.id);
    const second=store.triggerAutomation(auto.id);assert.ok(second.runId);store.close();store=createStore(options);
    assert.equal(store.getRun(first.runId).confirmedByTriggerId,second.id);assert.equal(store.listAutomationTriggers(auto.id).total,2);assert.equal(store.getRun(first.runId).participants.some(member=>member.type==='human'),false);
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
test('pending traces prevent next-run confirmation; failed retries cannot overlap another cycle',()=>{
  const {store,automation}=setup();try{
    const first=store.triggerAutomation(automation.id);const run=store.getRun(first.runId);
    const trace=store.createTrace(run.id,{agentId:run.manager.id,workflowNodeId:'content_brief',type:'manager'});assert.throws(()=>store.requestHumanAcceptance(run.id),/仍有成员/);
    assert.equal(store.triggerAutomation(automation.id).outcome,'skipped');assert.equal(store.getRun(run.id).status,'running');
    store.completeTrace(trace.id);store.updateRun(run.id,{status:'running'});store.failRun(run.id,'测试失败');
    const second=store.triggerAutomation(automation.id);assert.ok(second.runId);assert.throws(()=>store.retryFailedOrchestration(run.id),/其他轮次/);assert.equal(store.getRun(run.id).status,'failed');
  }finally{store.close();}
});

test('optional workflows use a fixed snapshot, and automation uses local time and dated names',()=>{
  const {store,input,at}=setup();try{
    for(const workflowTemplateId of [undefined,null,'']){
      const task=store.createTask({...input,workflowTemplateId});
      assert.equal(task.workflowTemplateId,null);assert.equal(task.workflowSnapshot.name,'默认协作');assert.equal(task.workflowSnapshot.nodes[0].id,'delivery');
      assert.equal(store.createRun(task.id).status,'running');
    }
    assert.throws(()=>store.createTask({...input,workflowTemplateId:'missing'}),/工作流/);
    assert.throws(()=>store.createTask({...input,workflowTemplateId:42}),/工作流/);
    assert.throws(()=>store.saveAutomation({...input,timeZone:'UTC'}),/字段/);
    const automation=store.saveAutomation({...input,workflowTemplateId:null},null,at);
    assert.equal(automation.timeZone,Intl.DateTimeFormat().resolvedOptions().timeZone);
    const record=store.triggerAutomation(automation.id,{at});assert.ok(record.runId,record.reason);
    const task=store.getRunTask(record.runId);
    const date=[at.getFullYear(),String(at.getMonth()+1).padStart(2,'0'),String(at.getDate()).padStart(2,'0')].join('-');
    const time=[at.getHours(),at.getMinutes(),at.getSeconds()].map(value=>String(value).padStart(2,'0')).join(':');
    assert.equal(task.title,`${input.title}#${date} ${time}`);assert.equal(task.workflowTemplateId,null);
    const original=store.getRun(record.runId).participants.find(p=>p.id==='agent_analyst');
    assert.ok(original);
    const renamed=store.updateAgent('agent_analyst',{name:'新员工名字'});assert.equal(renamed.initials,'新员');
    assert.deepEqual(store.getRun(record.runId).participants.find(p=>p.id==='agent_analyst'),original);
    for(const template of store.listWorkflowTemplates())store.deleteWorkflowTemplate(template.id);
    assert.equal(store.createTask({...input,workflowTemplateId:undefined}).workflowSnapshot.nodes[0].id,'delivery');
  }finally{store.close();}
});


test('trigger titles retain local seconds, scheduled instant and original task identity',()=>{
  const previousTZ=process.env.TZ;process.env.TZ='Asia/Shanghai';
  const {store,automation}=setup();
  try {
    const plannedAt=automation.nextTriggerAt;
    const first=store.triggerAutomation(automation.id,{plannedAt,at:new Date(Date.parse(plannedAt)+27000)});
    assert.equal(first.taskTitle,'自动简报#2026-11-04 08:01:00');
    assert.equal(store.getRunTask(first.runId).title,first.taskTitle);
    assert.equal(store.getAutomation(automation.id).latestTrigger.taskTitle,first.taskTitle);
    assert.equal(store.triggerAutomation(automation.id).taskTitle,null); // busy: no task
    store.requestHumanAcceptance(first.runId);
    const late=store.triggerAutomation(automation.id,{at:new Date('2026-11-04T15:59:59Z')});
    assert.equal(late.taskTitle,'自动简报#2026-11-04 23:59:59');
    store.requestHumanAcceptance(late.runId);
    store.saveAutomation({title:'新名称'},automation.id);
    const midnight=store.triggerAutomation(automation.id,{at:new Date('2026-11-04T16:00:01Z')});
    assert.equal(midnight.taskTitle,'新名称#2026-11-05 00:00:01');
    assert.equal(store.listAutomationTriggers(automation.id).items.find(item=>item.id===first.id).taskTitle,first.taskTitle);
    store.requestHumanAcceptance(midnight.runId);store.updateAgent('agent_analyst',{status:'inactive'});
    const failed=store.triggerAutomation(automation.id);assert.equal(failed.outcome,'failed');assert.equal(failed.taskTitle,null);
  } finally {store.close();if(previousTZ===undefined)delete process.env.TZ;else process.env.TZ=previousTZ;}
});


test('created automation tasks keep detail references in every execution state',()=>{
  for(const status of ['running','review','paused','awaiting_acceptance','completed','failed','cancelled']) {
    const {store,automation}=setup();
    try {
      const first=store.triggerAutomation(automation.id);
      if(['awaiting_acceptance','completed'].includes(status))store.requestHumanAcceptance(first.runId);
      if(status==='completed')store.triggerAutomation(automation.id);
      else if(!['running','awaiting_acceptance'].includes(status))store.updateRun(first.runId,{status});
      const record=store.listAutomationTriggers(automation.id).items.find(item=>item.id===first.id);
      assert.equal(record.status,status);assert.equal(record.taskId,first.taskId);assert.equal(record.runId,first.runId);assert.equal(record.taskTitle,first.taskTitle);
    } finally {store.close();}
  }
});

test('disabled automation deletion atomically removes every trigger/task/run and preserves unrelated tasks',()=>{
 const {store,input,automation}=setup();try{
  const manual=store.createTask({managerAgentId:'system_project_manager',title:'保留',objective:'普通任务',memberAgentIds:input.memberAgentIds});
  const first=store.triggerAutomation(automation.id);store.requestHumanAcceptance(first.runId);
  const second=store.triggerAutomation(automation.id);store.saveAutomation({enabled:false},automation.id);
  assert.throws(()=>store.deleteAutomation(automation.id),/活跃/);
  assert.ok(store.getAutomation(automation.id));assert.ok(store.getRun(first.runId));
  store.cancelRun(second.runId,'删除自动化');
  const removed=store.deleteAutomation(automation.id);assert.equal(removed.taskIds.length,2);
  assert.throws(()=>store.getAutomation(automation.id),/不存在/);
  const state=store.snapshot();for(const key of ['runs','traces','messages','dispatches','decisions','artifacts'])assert.equal(state[key].filter(item=>removed.runIds.includes(item.runId || item.id)).length,0,key);
  assert.equal(state.automationTriggers.length,0);assert.ok(store.getTask(manual.id));
 }finally{store.close();}
});

test('automation stores an explicit selected business employee manager and freezes it per trigger',()=>{
 const store=createStore({workspaceRoot:'/tmp/automation-manager-unit'});
 try{
  const architect=store.createAgent({name:'架构师'}),tester=store.createAgent({name:'测试'});
  const input={title:'任务经理自动化',objective:'按本轮身份协作',memberAgentIds:[architect.id,tester.id],managerAgentId:architect.id,cron:'0 9 * * *',enabled:false};
  const automation=store.saveAutomation(input);assert.equal(automation.managerAgentId,architect.id);
  const first=store.triggerAutomation(automation.id);assert.equal(first.outcome,'started');assert.equal(store.getRun(first.runId).manager.sourceAgentId,architect.id);
  store.saveAutomation({managerAgentId:tester.id},automation.id);assert.equal(store.getAutomation(automation.id).managerAgentId,tester.id);assert.equal(store.getRun(first.runId).manager.sourceAgentId,architect.id);
  assert.throws(()=>store.saveAutomation({memberAgentIds:[architect.id]},automation.id),/请选择/);
  assert.throws(()=>store.saveAutomation({...input,managerAgentId:null}),/input\.managerAgentId/);
 }finally{store.close();}
});


test('automation uses the same tasks/TaskID/RunID workspace allocation as manual tasks',()=>{
 const {store,automation}=setup();try{const trigger=store.triggerAutomation(automation.id),task=store.getTask(trigger.taskId),run=store.getRun(trigger.runId);assert.equal(task.workspacePath,join('/tmp/automation-unit-work','tasks',task.id));assert.equal(run.workspacePath,join(task.workspacePath,run.id));}finally{store.close();}
});

test('automation directory describes the same Cron presets without guessing custom schedules',()=>{
  for(const [cron,label] of [['0 9 * * 1-5','工作日 09:00'],['30 10 * * 1','每周一 10:30'],['0 8 1 * *','每月 1 日 08:00'],['5 7 * * *','每天 07:05'],['0 9 * * 0','每周日 09:00'],['0 9 * * 7','每周日 09:00'],['*/15 * * * *','自定义规则'],['0 9 1 * 1','自定义规则']])assert.equal(automationScheduleLabel(cron),label);
});

test('automation switch failure restores its checked state and does not navigate',async t=>{
  const previous=globalThis.document;globalThis.document={activeElement:null,visibilityState:'hidden'};
  const nodes=new Map(),target={innerHTML:'',setAttribute(){},removeAttribute(){},querySelector(selector){if(selector==='#automation-search' && !this.innerHTML)return null;if(!nodes.has(selector))nodes.set(selector,{innerHTML:''});return nodes.get(selector);}};
  const item={id:'auto',enabled:false,title:'"><svg onload=alert(1)>',objective:'Description',cron:'0 9 * * 1-5',memberAgentIds:[],latestTrigger:null};
  const errors=[],navigations=[];
  const ui=createAutomationUI({api:async(path,options)=>{if(options?.method==='PUT')throw Error('保存失败');return {items:[item],page:1,total:1,totalPages:1};},esc:String,pill:String,exactTime:String,catalog:()=>({agents:[]}),navigate:id=>navigations.push(id),toast:(message)=>errors.push(message)});
  t.after(()=>{ui.unmount();if(previous===undefined)delete globalThis.document;else globalThis.document=previous;});
  ui.mount(target);await new Promise(done=>setImmediate(done));
  assert.match(nodes.get('[data-auto-results]').innerHTML,/data-auto-nav="auto"/);
  const markup = nodes.get('[data-auto-results]').innerHTML;
  assert.ok(markup.includes('title="&quot;&gt;&lt;svg onload=alert(1)&gt;"'));
  assert.ok(markup.includes('>&quot;&gt;&lt;svg onload=alert(1)&gt;</button>'));
  assert.doesNotMatch(markup, /<svg onload/);
  t.diagnostic("Automation title stayed inside the list button and its title attribute");
  const input={checked:true,disabled:false,isConnected:true,dataset:{autoEnable:'auto'},closest(selector){if(selector==='[data-auto-nav]')return {dataset:{autoNav:'auto'}};if(selector==='button')return null;return this;}};
  target.onclick({target:input});target.onchange({target:input});await new Promise(done=>setImmediate(done));
  assert.equal(input.checked,false);assert.equal(input.disabled,false);assert.deepEqual(errors,['保存失败']);assert.deepEqual(navigations,[]);
});
