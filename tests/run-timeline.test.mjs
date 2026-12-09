import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSqlitePersistence } from '../server/persistence.mjs';
import { timelineQuery } from '../server/run-timeline.mjs';
import { runtimeTraceKind } from '../client/baton-trace.mjs';
import { createCatalogFixtureStore } from './fixture-store.mjs';
import { scheduleManagerFollowup } from '../server/orchestrator.mjs';
import { collaborationRecords } from '../client/console-projections.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'baton-run-timeline-'));
  const store = createCatalogFixtureStore({workspaceRoot:join(root,'work'),databasePath:join(root,'db.sqlite')});
  t.after(async () => { store.close(); await rm(root,{recursive:true,force:true}); });
  const create = () => store.createRun(store.createTask({
    managerAgentId:'system_project_manager', title:'时序图验证', objective:'核对真实协作引用',
    memberAgentIds:store.listTeams()[0].memberAgentIds, workflowTemplateId:'software_delivery',
  }).id);
  return {store, run:create(), create, databasePath:join(root,'db.sqlite')};
}

test('timeline and collaboration agree on directed work, delegation, exact questions and separate attempts', async t => {
  const {store,run} = await fixture(t);
  const analyst='agent_analyst', developer='agent_engineer';
  scheduleManagerFollowup(store,run.id,{id:'manager-round',recipientAgentId:run.manager.id},
    {nextNodeId:'requirements',nextAgentId:analyst,instruction:'核对登录要求。'});
  const claim = () => {
    const delivery=store.claimDispatch(run.id);
    const trace=store.createTrace(run.id,{agentId:delivery.recipientAgentId,workflowNodeId:delivery.workflowNodeId,type:delivery.purpose});
    store.attachDispatchTrace(delivery.id,trace.id);
    return {delivery, trace};
  };
  const first=claim();
  const question=store.askQuestion(first.delivery.id,{audience:'agent',recipientAgentId:developer,question:'使用现有登录表单吗？'},first.trace.id);
  store.completeTrace(first.trace.id);
  const peer=claim();
  const answer=store.handoffDispatch(peer.delivery.id,analyst,'是，复用现有表单。',peer.trace.id);
  store.completeTrace(peer.trace.id);
  const resumed=claim();
  const handoff=store.handoffDispatch(resumed.delivery.id,developer,'请接手表单实现。',resumed.trace.id);
  store.completeTrace(resumed.trace.id);
  const human=store.submitHumanMessage(run.id,{recipientAgentId:developer,content:'补上窄屏用例。'}).message;
  const items=store.getRunTimeline(run.id,{limit:100}).items;
  const getMessage=id=>items.find(row=>row.messageId===id);
  const assigned=getMessage(first.delivery.sourceMessageId);
  assert.equal(assigned.kind,'dispatch'); assert.equal(assigned.title,'派工');
  assert.equal(assigned.recipientId,analyst); assert.equal(assigned.deliveries[0].executionTraceId,resumed.trace.id);
  assert.deepEqual(assigned.deliveries[0].history.map(item=>item.traceId),[first.trace.id,resumed.trace.id]);
  assert.equal(getMessage(question.id).kind,'consult');assert.equal(getMessage(question.id).answerMessageId,answer.id);
  assert.equal(getMessage(answer.id).replyToMessageId,question.id);assert.equal(getMessage(answer.id).kind,'reply');
  assert.equal(getMessage(handoff.id).kind,'handoff');assert.equal(getMessage(handoff.id).deliveries[0].purposeCode,'instruction');
  assert.equal(getMessage(human.id).kind,'instruction');
  const fetchAt=id=>store.getRunTimeline(run.id,{at:id,limit:1}).items[0];
  assert.equal(fetchAt('message:'+question.id).messageId,question.id);
  const records=collaborationRecords(store.getRunWorkspace(run.id));
  assert.equal(records[0].batonTrace.ref.source,"task");
  for(const record of records.slice(1)) assert.deepEqual(record.batonTrace,getMessage(record.id).batonTrace);
  assert.equal(fetchAt('trace_ended:'+first.trace.id).startMessageId,first.trace.inputMessageId);
  assert.equal(fetchAt('trace_started:'+first.trace.id).status,'running');
});

test('cursor pagination preserves equal timestamps, scope, immutable artifact versions and runtime privacy', async t => {
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,4,7)});
  const {store,run,create}=await fixture(t);
  const trace=store.createTrace(run.id,{agentId:'agent_analyst',workflowNodeId:'requirements'});
  const artifact={name:'report.md',storagePath:'private/snapshot',sha256:'abc',bytes:5};
  store.acceptNodeResult(run.id,'requirements',trace.id,{},[artifact]);
  store.acceptNodeResult(run.id,'requirements',trace.id,{},[{...artifact,deleted:true}]);
  store.completeTrace(trace.id,{status:'failed',error:'PRIVATE_PROVIDER_STDERR'});
  const addRuntime=data=>store.addEvent({type:'runtime.event',runId:run.id,actor:{type:'agent',id:'agent_analyst'},message:'PRIVATE_PROVIDER_BODY',data:{...data,traceId:trace.id}});
  addRuntime({auditVersion:2,presentation:'tool_result',status:'failed',raw:'PRIVATE_RAW_TOOL'});
  addRuntime({auditVersion:1,presentation:'error'});
  store.pauseRun(run.id,'等待确认');
  const other=create();
  assert.throws(()=>store.getRunTimeline(run.id,{before:'run_started:'+other.id}),/游标/);
  for(const limit of [0,1.1,101,NaN]) assert.throws(()=>store.getRunTimeline(run.id,{limit}),/query\.limit/);
  assert.throws(()=>store.getRunTimeline(run.id,{before:'bad'}),/query\.before/);
  const all=store.getRunTimeline(run.id,{limit:100});
  assert.equal(all.items[0].kind,'run_started');assert.ok(all.items.every(row=>!row.kind.startsWith('runtime_')));
  const versions=all.items.filter(row=>row.kind==='artifact');
  assert.deepEqual(versions.map(row=>[row.version,row.deleted]),[[1,false],[2,true]]);
  assert.ok(versions.every(row=>row.traceId===trace.id && row.actorId==='agent_analyst'));
  const paused=store.getRunTimeline(run.id,{kind:'run_paused,run_blocked'});assert.equal(paused.items.length,1);assert.equal(paused.items[0].summary,'等待确认');
  const withRuntime=store.getRunTimeline(run.id,{runtime:true,limit:100});
  assert.deepEqual(withRuntime.items.filter(row=>row.kind.startsWith('runtime_')).map(row=>row.kind),['runtime_tool_failed']);
  assert.doesNotMatch(JSON.stringify(withRuntime),/PRIVATE|private\/snapshot/);
  const collected=[];let before=null, page;
  do {
    page=store.getRunTimeline(run.id,{before,limit:2,runtime:true});collected.unshift(...page.items);before=page.nextBefore;
  }while(page.hasMore);
  assert.deepEqual(collected,withRuntime.items);
  assert.equal(new Set(collected.map(row=>row.id)).size,withRuntime.items.length);
});

test('SQLite pages retain their boundary as another writer adds events at the same timestamp', async t => {
  const root = await mkdtemp(join(tmpdir(),'baton-timeline-cursor-'));
  const path = join(root,'facts.sqlite');
  const persistence = createSqlitePersistence(path), writer = new DatabaseSync(path);
  t.after(async () => { writer.close(); persistence.close(); await rm(root,{recursive:true,force:true}); });
  const insert = writer.prepare("INSERT INTO workspace_event_rows VALUES ('events',?,?,?)");
  const timestamp = '2026-05-07T00:00:00.000Z';
  const append = (runId,i,data) => {
    const id = runId + i;
    insert.run(id,i,JSON.stringify({id,runId,timestamp,type:'runtime.event',actor:{id:'agent'},
      message:'PRIVATE_TOOL_TRANSCRIPT',content:{fields:{text:'PRIVATE_OUTPUT'}},data}));
  };
  const current = {batonTrace:{version:1,kind:'runtime_tool_started'}};
  writer.exec('BEGIN');
  for (const run of ['chosen','other']) {
    for (let i=0;i<120;i++) append(run,i,i%2 ? current : {auditVersion:2,presentation:'assistant'});
    append(run,120,{batonTrace:{version:9,kind:'runtime_tool_started'},auditVersion:2,presentation:'tool'});
  }
  writer.exec('COMMIT');
  const page = options => persistence.runTimelinePage('chosen',timelineQuery({runtime:true,limit:9,...options}));
  const first = page({});
  assert.equal(Object.hasOwn(first,"total"),false);
  append('chosen',121,current);
  assert.equal(page({}).selected.at(-1).key,"event:chosen121");
  const keys = first.selected.map(row=>row.key);
  let next = first;
  while (next.hasMore) {
    next = page({before:next.nextBefore});
    keys.unshift(...next.selected.map(row=>row.key));
  }
  assert.deepEqual(keys,Array.from({length:120},(_,i)=>'event:chosen'+i));
  assert.equal(page({at:keys[60],limit:1}).selected[0].key,keys[60]);
  for (const at of ['event:other60','event:chosen120']) assert.throws(()=>page({at}),/游标/);
  const details = persistence.runTimelineEvents('chosen',['chosen0','chosen1','other0']);
  assert.deepEqual([...details.values()].map(runtimeTraceKind),['runtime_output','runtime_tool_started']);
  assert.doesNotMatch(JSON.stringify([...details.values()]),/PRIVATE_/);
});

test('products and timeline filter historical environments and caches before paging and seeking without totals', async t => {
  const {store,run,databasePath}=await fixture(t);
  const trace=store.createTrace(run.id,{agentId:'agent_analyst',workflowNodeId:'requirements'});
  const caches=['.pip-cache/x.whl','a/b/.mypy_cache/data','.pip-cache/x.whl'];
  const visible=['release/report.md','release/report.md','work/tools-extra/note.md','a/.mypy_cache-extra/note','a/.pip-cache','old.log'];
  const names=[...caches,'work/venv/tool.py','work/tools/pyvenv.cfg','work/tools/lib/lib.py',...visible];
  for(const name of names) {
    store.acceptNodeResult(run.id,'requirements',trace.id,{},[{name,storagePath:'test/snapshot',sha256:'abc',bytes:5}]);
  }
  const timeline=store.getRunTimeline(run.id,{limit:100}).items.filter(row=>row.kind==='artifact');
  const first=store.getRunArtifacts(run.id,{limit:2});
  const second=store.getRunArtifacts(run.id,{limit:10,before:first.nextBefore});
  assert.deepEqual([Object.hasOwn(first,"total"),Object.hasOwn(first,"fileCount"),first.hasMore,second.hasMore],[false,false,true,false]);
  const ids=[...first.items,...second.items].map(row=>row.id).sort();
  assert.deepEqual(timeline.map(row=>row.artifactId).sort(),ids);
  const compact=store.getRunSummary(run.id).run;
  assert.equal(Object.hasOwn(compact,"artifactFileCount"),false);
  assert.equal(Object.hasOwn(compact,"artifactCount"),false);
  assert.deepEqual(store.getRunWorkspace(run.id).artifacts.map(row=>row.id).sort(),ids);
  assert.deepEqual([...first.items,...second.items].map(row=>row.name).sort(),visible.sort());
  const db=new DatabaseSync(databasePath,{readOnly:true});
  try {
    const raw=db.prepare(`SELECT id, json_extract(value_json,'$.name') name, json_extract(value_json,'$.version') version
      FROM workspace_entities WHERE collection='artifacts'`).all();
    assert.deepEqual(raw.map(({name})=>name).sort(),names.sort());
    const cachedVersion=raw.find(row=>row.name==='.pip-cache/x.whl' && row.version===2);
    const reportVersion=raw.find(row=>row.name==='release/report.md' && row.version===2);
    assert.equal(store.getPreviousArtifactVersion(run.id,cachedVersion.id),null);
    assert.equal(store.getPreviousArtifactVersion(run.id,reportVersion.id).version,1);
    t.diagnostic(`raw records ${raw.length}, visible snapshots ${ids.length}`);
  } finally { db.close(); }
  const hidden=store.getRunWorkspace(run.id).traces[0].outputArtifactIds.find(id=>!ids.includes(id));
  assert.ok(hidden);
  assert.throws(()=>store.getRunTimeline(run.id,{at:'artifact:'+hidden}),/游标/);
  assert.throws(()=>store.getRunArtifacts(run.id,{before:hidden}),/游标/);
});

test('acceptance report reads only the submitting manager message from the matching run and trace', t => {
  const persistence = createSqlitePersistence(':memory:');
  t.after(() => persistence.close());
  const state = {messages:[
    {id:'earlier',runId:'r',traceId:'old',kind:'manager_decision',sender:{type:'agent',id:'mgr'},content:'old report'},
    {id:'report',runId:'r',traceId:'final',kind:'manager_decision',sender:{type:'agent',id:'mgr'},content:'final report\nwith details'},
    {id:'peer',runId:'r',traceId:'final',kind:'handoff',sender:{type:'agent',id:'peer'},content:'peer report'},
    {id:'other',runId:'other',traceId:'final',kind:'manager_decision',sender:{type:'agent',id:'mgr'},content:'another run'},
    {id:'later',runId:'r',traceId:'inquiry',kind:'inquiry_answer',sender:{type:'agent',id:'mgr'},content:'later inquiry'},
  ]};
  persistence.save(state);
  const run = {id:'r',manager:{id:'mgr'},acceptanceRequest:{traceId:'final',summary:'short rationale'}};
  assert.equal(persistence.acceptanceReport(run),'final report\nwith details');
  assert.equal(persistence.acceptanceReport({...run,manager:{id:'peer'}}),null);
  assert.equal(persistence.acceptanceReport({...run,manager:{id:'peer'},acceptanceRequest:{traceId:'final',managerAgentId:'mgr'}}),'final report\nwith details');
  assert.equal(persistence.acceptanceReport({...run,acceptanceRequest:{traceId:'absent'}}),null);
});
