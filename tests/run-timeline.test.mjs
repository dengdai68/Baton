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

// Exercise the same layout functions as the Electron renderer without importing
// its DOM, browser-only URLs or sketch vendor bundle into the Store tests.
async function laneProjection() {
  const source = await (await import('node:fs/promises')).readFile(new URL('../web/task-lanes.mjs',import.meta.url),'utf8');
  const code = source.slice(source.indexOf('function laneFacts('),source.indexOf('export function createTaskLanes'));
  return Function(code+';return {laneFacts,laneMessage,intervalsFor,rowType,activationLayout,pendingRetryIds}')();
}

test('lanes join retries across pages, preserving the latest failure and independent work', async () => {
  const {laneFacts,intervalsFor,rowType,pendingRetryIds} = await laneProjection();
  const fact = (timestamp,traceId,status,dispatchId='d') => ({kind:status?'trace_ended':'trace_started',timestamp,actorId:'a',dispatchId,traceId,status});
  const older = [fact(0,'one'),fact(1,'one','failed'),{kind:'run_failed'}];
  const recent = [{kind:'run_retry_requested'},fact(3,'two'),fact(4,'three'),fact(4,'two','failed'),
    {kind:'run_recovered'},fact(5,'three','failed'),{kind:'run_failed'}];
  const raw = [...older,...recent];
  const shown = rows => rows.filter(r=>rowType(r,true)).map(r=>r.kind);
  const bars = rows => intervalsFor(rows,new Set(),false);
  const result = laneFacts(raw);
  assert.deepEqual(shown(result),['trace_ended','run_failed']);
  assert.equal(bars(result).length,1);
  assert.equal(bars(result)[0].failed,true);
  assert.equal(bars(result)[0].start,0);
  assert.equal(bars(laneFacts(raw.slice(1)))[0].clipped,true);
  assert.equal(bars(laneFacts(recent)).length,1);
  assert.equal(raw[1].recovered,undefined);
  const recovered = laneFacts([...raw,{kind:'run_orchestration_retry_requested'},fact(7,'four'),fact(8,'four','completed')]);
  assert.deepEqual(shown(recovered),[]);
  assert.equal(bars(recovered).length,1);
  assert.equal(bars(recovered)[0].failed,false);
  assert.equal(bars(recovered.slice(0,3))[0].end,3,'replay keeps the activation open without revealing its eventual outcome');
  for(const id of ['new',null]) {
    const separate=laneFacts([fact(1,'one'),fact(2,'one','failed'),fact(3,'two',undefined,id)]);
    assert.deepEqual(shown(separate),['trace_ended']);
    assert.equal(bars(separate).length,2);
  }
  const pending = pendingRetryIds({dispatches:[{status:'queued',traceIds:['one']},{status:'failed',traceIds:['two']}]});
  const waiting = laneFacts(older.slice(0,2),pending);
  assert.deepEqual(shown(waiting),[]);
  assert.equal(bars(waiting)[0].failed,false);
  assert.equal(pending.has('two'),false);
});

test('lane files follow current changes, including deletions but excluding untouched clones and reverts',async()=>{
  const {rowType}=await laneProjection();
  const file={kind:'artifact',name:'clone/src.js',workspaceVisible:true};
  const changes=new Map([[file.name,'M'],['other/src.js','A']]);
  assert.equal(rowType(file,changes),'file');
  assert.equal(rowType(file),null);
  assert.equal(rowType({...file,workspaceVisible:false},changes),null);
  assert.equal(rowType({...file,name:'clone/README.md'},changes),null);
  changes.delete(file.name);
  assert.equal(rowType(file,changes),null);
  changes.set(file.name,'D');
  assert.equal(rowType({...file,workspaceVisible:false,deleted:true},changes),'file');
  assert.equal(rowType(file,changes),null);
});

test('lane omits legacy dispatch and instruction rows but keeps delivered mentions',async()=>{
  const {rowType,laneMessage}=await laneProjection();
  for(const kind of ['dispatch','instruction']){
    const item={kind,messageId:'m',recipientId:'a',summary:'<mention:a/> test'};
    assert.equal(rowType(item),null);
    item.deliveries=[{sourceMessageId:'m',recipientAgentId:'a'}];
    assert.equal(rowType(item),'msg');
    assert.equal(laneMessage(item,new Map()).kind,'mention');
    assert.equal(rowType({...item,summary:'old request'}),null);
  }
});

test('painted bars are disjoint per employee even at coincident anchors, without merging waits or hiding failures',async()=>{
  const {activationLayout}=await laneProjection();
  const spans=activationLayout([
    {member:'a',start:2,end:4,failed:true},{member:'b',start:0,end:2},
    {member:'a',start:0,end:2},{member:'a',start:1,end:3,waiting:true},
    {member:'a',start:4,end:4},{member:'a',start:7,end:8},
  ],8,index=>index*30,300);
  const bars=spans.filter(s=>s.member==='a'&&!s.waiting);
  assert.equal(bars.length,2);
  assert.equal(spans.length,4);
  assert.ok(bars[0].bottom<bars[1].top);
  assert.deepEqual(bars[0].failures,[129]);
  assert.equal(bars[1].open,true);
});

test('lane mentions use actual per-recipient delivery facts, including the return trip',async()=>{
  const {laneMessage}=await laneProjection();
  const members=new Map([['a',{name:'甲'}],['b',{name:'乙'}],['c',{name:'丙'}]]);
  for(const [actorId,recipientId] of [['a','b'],['b','c'],['c','b'],['b','a']]){
    const row={actorId,recipientId,messageId:'m',messageKind:'handoff',kind:'handoff',
      summary:'<mention:'+recipientId+'/> 请查收',deliveries:[{recipientAgentId:recipientId,sourceMessageId:'m'}]};
    const result=laneMessage(row,members);
    assert.equal(result.kind,'mention');
    assert.equal(result.summary,'@'+members.get(recipientId).name+' 请查收');
    assert.equal(laneMessage({...row,deliveries:[]},members).kind,'handoff');
    assert.equal(laneMessage({...row,messageId:'other'},members).kind,'handoff');
    assert.equal(laneMessage({...row,recipientId:'other'},members).kind,'handoff');
    assert.equal(row.kind,'handoff');
  }
});

test('artifact visibility probes the sparse marker index and preserves per-run pagination',async t=>{
  const root=await mkdtemp(join(tmpdir(),'artifact-index-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'db.sqlite');
  const persistence=createSqlitePersistence(path);
  t.after(()=>persistence.close());
  const db=new DatabaseSync(path);
  try {
    const {installVisibleArtifactView}=await import('../server/persistence.mjs');
    installVisibleArtifactView(db);
    const insert=db.prepare("INSERT INTO workspace_entities VALUES ('artifacts',?,?,?)");
    db.exec("BEGIN");
    for(let i=0;i<9000;i++)insert.run(String(i),i,JSON.stringify({runId:'r',name:'src/'+i}));
    for(const [i,name,runId] of [[9000,'env/pyvenv.cfg','r'],[9001,'env/lib/file','r'],[9002,'environment/file','r'],[9003,'src/pyvenv.cfg','other']])
      insert.run(String(i),i,JSON.stringify({name,runId}));
    db.exec("COMMIT");
    const plan=db.prepare("EXPLAIN QUERY PLAN SELECT id FROM visible_artifacts WHERE json_extract(value_json,'$.runId')=? ORDER BY position").all('r');
    assert.ok(plan.some(row=>row.detail.includes('workspace_venv_markers')));
    const start=performance.now(), ids=persistence.visibleArtifactIds('r');
    t.diagnostic('9003 artifacts, visible ID lookup '+Math.round(performance.now()-start)+' ms');
    assert.deepEqual(ids,[...Array.from({length:9000},(_,i)=>String(i)),'9002']);
    assert.deepEqual(persistence.artifactPage('r',null,2),{ids:['9002','8999'],hasMore:true});
    assert.deepEqual(persistence.artifactPage('r','8999',1),{ids:['8998'],hasMore:true});
    assert.throws(()=>persistence.artifactPage('r','9001',1),/游标/);
  } finally {db.close();}
});
