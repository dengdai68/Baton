import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {fork,execFile} from 'node:child_process';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import {createAuth} from '../server/auth.mjs';
import {desktopServiceStoragePaths} from '../server/data-home.mjs';
import {createCatalogFixtureStore} from './fixture-store.mjs';
import {executeRun} from '../server/orchestrator.mjs';
import {createCommunicationService} from '../server/communication.mjs';
import {nativeUsageCollector,invocationUsage} from '../server/runtime/usage.mjs';
import {usageRange} from '../server/usage.mjs';
import {compactTaskUsage,usageSummary} from '../client/usage.mjs';
import {runClaudeCodeCli,RuntimeCancelledError} from '../server/runtime/local-cli.mjs';

const totals = {input_tokens:40,output_tokens:7,cache_creation_input_tokens:3,cache_read_input_tokens:9,output_tokens_details:{thinking_tokens:2},server_tool_use:{web_search_requests:1}};
const modelUsage = {alpha:{inputTokens:30,outputTokens:4,cacheReadInputTokens:9,cacheCreationInputTokens:3,thinkingTokens:1,costUSD:0.01},
  beta:{inputTokens:10,outputTokens:3,thinkingTokens:1,costUSD:0.005}};
const result = {type:'result',usage:totals,modelUsage,total_cost_usd:0.015,subtype:'success',result:'{"reply":"ok"}'};
const input = {title:'Usage fixture',objective:'Return fixture output',managerAgentId:'agent_analyst',memberAgentIds:['agent_analyst']};

// Own the complete database, fixture executable, prompts and workspace.
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(),'baton-usage-'));
  const paths = desktopServiceStoragePaths({home,env:{}});
  mkdirSync(paths.controlRoot,{recursive:true});
  const open = () => createCatalogFixtureStore({databasePath:paths.databasePath,workspaceRoot:paths.workspaceRoot,configurationDirectory:paths.controlRoot});
  let store = open();
  const executable = join(home,'fixture-cli');
  writeFileSync(executable,'#!/usr/bin/env node\nconsole.log('+JSON.stringify(JSON.stringify(result))+');\n',{mode:0o700});
  const cleanup = [];
  t.after(async () => {
    try { for (const stop of cleanup.reverse()) await stop(); }
    finally { store.close();rmSync(home,{recursive:true,force:true}); }
  });
  const invoke = request => runClaudeCodeCli({...request,runtime:{...request.runtime,executable}});
  // Close the live connection before reopening or arranging a pre-fix database.
  function reopen(edit) {
    store.close();
    if (edit) {
      const db = new DatabaseSync(paths.databasePath);
      try { edit(db); } finally { db.close(); }
    }
    store = open();
  }
  return {home,paths,get store() {return store;},invoke,cleanup,reopen};
}

// Combine independent native steps and replace cumulative or replayed samples.
test('portable native accounting retains zero, missing fields and step semantics',t => {
  const frames = {
    cursor:[{type:'result',usage:{inputTokens:3,outputTokens:2,cacheReadTokens:1,cacheWriteTokens:0,reasoningTokens:1}}],
    gemini:[{type:'result',stats:{input_tokens:3,output_tokens:2,cached:1,total_tokens:5,models:{flash:{input_tokens:3,output_tokens:2,cached:1,total_tokens:5}}}}],
    qwen:[{type:'result',usage:{input_tokens:3,output_tokens:2,cache_read_input_tokens:1}}],
    pi:[{type:'message_end',message:{role:'assistant',timestamp:1,model:'m',usage:{input:3,output:2,cacheRead:1,cacheWrite:0,cost:{total:99}}}}],
    opencode:[{type:'step_finish',part:{id:'step',tokens:{input:3,output:2,reasoning:1,cache:{read:1,write:0}},cost:99}}],
    dsh:[{type:'assistant/attempt',data:{turn:1,step:1,stream:[{type:'chunk',chunk:{type:'usage',usage:{inputTokens:3,outputTokens:2,cacheReadTokens:1}}}]}}],
    kimi:[{role:'assistant',content:'done'},{role:'meta',type:'session.resume_hint',session_id:'fixture-id'}]
  };
  for (const [provider,events] of Object.entries(frames)) {
    let usage = invocationUsage(provider,'m');
    const session = {resume:true,usageBaseline:provider === 'qwen' ? null : {inputTokens:80000,outputTokens:400}};
    const collect = nativeUsageCollector({provider,model:'m'},row => {usage = row;},session);
    for (const frame of events) {collect(frame);collect(frame);}
    assert.equal(usage.costUsd,null);assert.equal(usage.costSource,'unavailable');
    assert.equal(usage.inputTokens,provider === 'kimi' ? null : 3);
    assert.equal(usage.outputTokens,provider === 'kimi' ? null : 2);
    assert.equal(usage.cachedInputTokens,provider === 'kimi' ? null : 1);
    if (provider === 'gemini') assert.equal(usage.modelUsage.flash.totalTokens,5);
    if (provider === 'opencode') {
      collect({...events[0],part:{...events[0].part,id:'another'}});
      collect(events[0]);
      assert.equal(usage.inputTokens,6);
    }
    if (provider === 'dsh') {collect({type:'llm/retry-started',data:{turn:1,step:1}});collect(events[0]);assert.equal(usage.inputTokens,6);}
    t.diagnostic(provider+' '+usageSummary(usage));
  }
});

test('date bounds include calendar presets and reject inverted or invalid ranges',t => {
  const now = new Date(2026,10,10,12);
  for (const [period,days] of [['today',1],['7d',7],['30d',30]]) {
    const start = new Date(2026,10,11-days), end = new Date(2026,10,11);
    assert.deepEqual(usageRange({period},now),{from:start.toISOString(),to:end.toISOString()});
  }
  for (const query of [{from:'yesterday'},{to:'2026-02-30'},{from:'2026-01-03',to:'2026-01-01'},{period:'today',from:'2026-01-01'}]) assert.throws(() => usageRange(query));
  t.diagnostic('preset bounds span 1, 7 and 30 local calendar days');
});

test('Claude fixture usage survives failure and cancellation, chat retries and automation rollup',async t => {
  const {home,store,invoke} = fixture(t);
  const automation = store.saveAutomation({...input,cron:'0 9 * * *'});
  const {taskId,runId,id:roundId} = store.triggerAutomation(automation.id);
  await executeRun(store,runId,{runFilesRoot:join(home,'audit'),invoke:async request => {
    await invoke(request);
    throw Error('fixture permanent failure');
  }});
  const [trace] = store.getRunWorkspace(runId).traces;
  assert.equal(trace.status,'failed');
  assert.deepEqual({...trace.usage,modelUsage:undefined},{scope:'invocation',provider:'claude-code',model:null,inputTokens:40,cachedInputTokens:9,cacheWriteInputTokens:3,
    outputTokens:7,reasoningOutputTokens:2,costUsd:0.015,costSource:'provider',modelUsage:undefined});
  assert.equal(trace.usage.modelUsage.alpha.costUsd,0.01);
  assert.equal(trace.usage.modelUsage.beta.inputTokens,10);
  const report = store.getUsage({taskId,runId});
  assert.equal(report.totals.totalTokens,59);assert.equal(report.totals.costUsd,0.015);
  assert.equal(report.groups.model.length,2);assert.equal(report.groups.agent[0].key,input.managerAgentId);
  assert.deepEqual(report.groups.model.map(row => row.totalTokens),[46,13]);
  assert.deepEqual(store.getUsage({automationId:automation.id}).groups.round.map(row => row.key),[roundId]);
  const cancelled = store.createRun(store.createTask(input).id);
  await executeRun(store,cancelled.id,{runFilesRoot:join(home,'audit'),invoke:async request => {
    await invoke(request);
    store.updateRun(cancelled.id,{status:'paused'});
    throw new RuntimeCancelledError('fixture cancelled');
  }});
  const stopped = store.getRunWorkspace(cancelled.id).traces[0];
  assert.equal(stopped.status,'cancelled');assert.equal(stopped.usage.costUsd,0.015);
  const chat = store.openCommunication({kind:'agent',targetId:input.managerAgentId});
  store.sendCommunication(chat.id,{content:'Fixture',clientRequestId:'usage_fixture_chat'});
  let attempt = 0;
  const svc = createCommunicationService(store,{root:join(home,'communications'),invoke:async request => {
    if (++attempt === 1) return invoke(request).then(() => {throw Error('fixture permanent failure');});
    return {finalText:'{"reply":"ok"}'};
  }});
  await svc.kick(chat.id);
  const delivery = store.getCommunication(chat.id).deliveries[0];
  store.retryCommunication(chat.id,delivery.id);await svc.kick(chat.id);
  const calls = store.snapshot().communicationDeliveries[0].invocations;
  assert.equal(calls.length,2);assert.equal(calls[0].usage.costUsd,0.015);assert.equal(calls[1].usage.costSource,'unavailable');
  const all = store.getUsage({agentId:input.managerAgentId},{by:'provider'});
  assert.deepEqual(all.totals.costCoverage,{reported:3,total:4});assert.equal(all.groups.provider[0].calls,4);
  assert.equal(store.getUsage({},{from:trace.startedAt,to:trace.endedAt}).totals.calls,1);
  assert.equal(store.getUsage({},{to:trace.startedAt}).totals.calls,0);
  assert.match(usageSummary(all.totals),/3\/4/);
  t.diagnostic('automation and cancelled Trace each retained 59 tokens; chat covered one of two attempts; global coverage 3/4');
});

// Drive the same claim, session binding, native collector and atomic Store write as a task invocation.
function taskMeter(f,provider) {
  const task = f.store.createTask(input), run = f.store.createRun(task.id), member = run.manager.id;
  const runtime = {provider,model:'writer'};
  f.store.initializeDispatches(run.id);
  let previous;
  return {
    run, member, report:() => f.store.getUsage({taskId:task.id}),
    // Settle each Trace independently and expose the saved invocation for assertions.
    call(frames,{reset = false, failed = false} = {}) {
      if (previous) f.store.enqueueDispatch(run.id,{recipientAgentId:member,workflowNodeId:previous.workflowNodeId,purpose:'node'});
      const item = f.store.claimDispatch(run.id);
      const trace = f.store.createTrace(run.id,{workflowNodeId:item.workflowNodeId,agentId:member});
      f.store.attachDispatchTrace(item.id,trace.id);
      let session = f.store.prepareMemberSession(item.id,trace.id,f.home,runtime);
      if (reset) {
        f.store.resetMemberSession(trace.id,'fixture session lost');
        session = f.store.prepareMemberSession(item.id,trace.id,f.home,runtime);
      }
      if (provider !== 'claude-code') f.store.bindProviderSession(trace.id,session.resume ? session.sessionId : 'fixture-native-id');
      const collect = nativeUsageCollector(runtime,(usage,total) => f.store.recordTraceUsage(trace.id,usage,total),session);
      for (const frame of frames) collect(frame);
      f.store.completeTrace(trace.id,failed ? {status:'failed'} : {});
      f.store.completeDispatch(item.id);
      previous = item;
      return f.store.getRunWorkspace(run.id).traces.find(row => row.id === trace.id);
    }
  };
}

// Model totals include internal requests which are absent from the current result.usage.
function writerReceipt(index,cost) {
  const writer = {inputTokens:4+index*2,outputTokens:100+index*129,cacheReadInputTokens:63698+index*35740,
    cacheCreationInputTokens:18575+index*891,costUSD:cost};
  return {...result,total_cost_usd:cost,modelUsage:{writer},usage:{input_tokens:2,output_tokens:129,cache_read_input_tokens:35740,cache_creation_input_tokens:891}};
}

test('six Claude calls after resume and restart add up to the last native receipt',t => {
  const f = fixture(t), meter = taskMeter(f,'claude-code'), costs = [0.0416,0.0500,0.0580,0.0661,0.0739,0.0816];
  for (const [index,cost] of costs.entries()) {
    if (index === 1) f.reopen();
    const frame = writerReceipt(index,cost);
    const trace = meter.call([frame,frame]);
    assert.equal(trace.sessionMode,index ? 'resume' : 'new');
    assert.equal(trace.usage.inputTokens,index ? 2 : 4);
    assert.equal(trace.usage.modelUsage.writer.cachedInputTokens,index ? 35740 : 63698);
    assert.equal(trace.usage.cacheWriteInputTokens,index ? 891 : 18575);
    assert.ok(Math.abs(trace.usage.costUsd - (cost - (costs[index-1] || 0))) < 1e-12);
  }
  const {totals,groups} = meter.report();
  assert.equal(totals.calls,6);assert.equal(totals.costUsd,0.0816);
  assert.equal(groups.model[0].costUsd,totals.costUsd);assert.equal(totals.cachedInputTokens,63698+5*35740);
  t.diagnostic('6 calls, total and writer USD = '+totals.costUsd+'; second cache read = 35740');
});

for (const provider of ['codex','qwen']) {
  test(provider+' counts each resumed response once across an interrupted attempt',t => {
    const f = fixture(t), meter = taskMeter(f,provider);
    const codex = provider === 'codex';
    function frame(input,cache,output,prior=0) {
      if(!codex)return {type:'result',usage:{input_tokens:input,output_tokens:output,cache_read_input_tokens:cache,reasoning_output_tokens:output-1}};
      const last={inputTokens:input,cachedInputTokens:cache,outputTokens:output,reasoningOutputTokens:output};
      return {type:'thread/tokenUsage/updated',params:{tokenUsage:{last,total:{totalTokens:output+input+prior}}}};
    }
    const first = codex ? frame(51888,40000,5) : frame(70000,61403,5);
    const last = codex ? frame(17924,15000,5,51893) : frame(145000,128449,10);
    meter.call([first]);
    const interrupted = meter.call([{type:'assistant',message:{id:'partial',usage:{input_tokens:5000}}},
      {type:'result',parent_tool_use_id:'child',usage:{input_tokens:900000}}],{failed:true});
    assert.equal(interrupted.usage.inputTokens,null);
    f.reopen();
    const second = meter.call([last,last]);
    assert.equal(second.sessionMode,'resume');assert.equal(second.usage.inputTokens,codex ? 17924 : 75000);
    assert.equal(second.usage.cachedInputTokens,codex ? 15000 : 67046);assert.equal(second.usage.reasoningOutputTokens,5);
    const {totals,groups} = meter.report();
    assert.equal(totals.totalTokens,codex ? 69822 : 145010);assert.equal(groups.model[0].totalTokens,totals.totalTokens);
    t.diagnostic(provider+' resumed after a failed attempt: input delta '+second.usage.inputTokens+', cached delta '+second.usage.cachedInputTokens+', task total '+totals.totalTokens);
  });
}

test('a pre-fix session establishes a baseline, resets negative counters individually, then rebuilds at zero',t => {
  const f = fixture(t), meter = taskMeter(f,'claude-code');
  const old = meter.call([writerReceipt(0,0.0416)]);
  f.reopen(db => {
    db.prepare("UPDATE workspace_entities SET value_json=json_remove(value_json,?) WHERE collection='runs' AND id=?")
      .run('$.memberSessions.'+meter.member+'.usageBaseline',meter.run.id);
    // A historical cumulative receipt remains immutable, including when queried by model.
    db.prepare("UPDATE workspace_entities SET value_json=json_set(json_remove(value_json,'$.usage.scope'),'$.sessionMode','resume') WHERE collection='traces' AND id=?").run(old.id);
  });
  assert.equal(meter.report().totals.totalTokens,null);
  const missing = meter.call([writerReceipt(1,0.05)]).usage;
  assert.equal(missing.baseline,'missing');assert.equal(missing.inputTokens,null);assert.equal(missing.costUsd,null);
  assert.equal(missing.modelUsage,undefined);assert.equal(usageSummary(missing),'未记录');
  assert.equal(usageSummary(meter.report().totals),'未记录');
  const reset = writerReceipt(2,0.01);
  reset.modelUsage.writer.inputTokens = 1;
  reset.modelUsage.helper = {inputTokens:24,costUSD:0.003};
  const usage = meter.call([reset]).usage;
  assert.equal(usage.baseline,'reset');assert.ok(usage.resetFields.includes('writer.inputTokens'));assert.ok(usage.resetFields.includes('costUsd'));
  assert.equal(usage.inputTokens,25);assert.equal(usage.cachedInputTokens,35740);assert.equal(usage.costUsd,0.01);
  assert.equal(usage.modelUsage.helper.costUsd,0.003);
  const next = meter.call([reset]).usage;
  assert.equal(next.inputTokens,0);assert.equal(next.costUsd,0);
  const rebuilt = meter.call([writerReceipt(0,0.0416)],{reset:true});
  assert.notEqual(rebuilt.providerSessionId,old.providerSessionId);assert.equal(rebuilt.sessionMode,'new');
  assert.equal(rebuilt.usage.inputTokens,4);assert.equal(rebuilt.usage.costUsd,0.0416);
  t.diagnostic('missing → reset fields '+usage.resetFields.join(', ')+' → zero delta → new session USD 0.0416');
});

test('chat writes each Claude receipt to its delivery attempt and resumes the same native session after restart',async t => {
  const f = fixture(t), chat = f.store.openCommunication({kind:'agent',targetId:input.managerAgentId});
  for (const [index,cost] of [0.0416,0.05].entries()) {
    if (index) f.reopen();
    const svc = createCommunicationService(f.store,{root:join(f.home,'communications'),invoke:async request => {
      assert.equal(request.session.resume,Boolean(index));
      const init = {type:'system',subtype:'init',session_id:request.session.sessionId};
      const frames = [init,writerReceipt(index,cost)];
      const script = frames.map(frame => 'console.log('+JSON.stringify(JSON.stringify(frame))+');').join('\n');
      writeFileSync(join(f.home,'fixture-cli'),'#!/usr/bin/env node\n'+script+'\n',{mode:0o700});
      return f.invoke(request);
    }});
    f.store.sendCommunication(chat.id,{content:'Fixture '+index,clientRequestId:'usage_chat_'+index});
    await svc.kick(chat.id);
  }
  const calls = f.store.snapshot().communicationDeliveries.map(row => row.invocations[0]);
  assert.equal(calls[0].providerSessionId,calls[1].providerSessionId);assert.equal(calls[1].sessionMode,'resume');
  assert.equal(calls[1].usage.inputTokens,2);assert.equal(calls[1].usage.modelUsage.writer.cachedInputTokens,35740);
  assert.equal(f.store.getUsage({agentId:input.managerAgentId}).totals.costUsd,0.05);
  t.diagnostic('chat resumed across SQLite reopen: 2 input, 35740 cache reads, total USD 0.0500');
});

// Exercise the authenticated network and CLI entry points against a reopened fixture database.
test('HTTP and CLI report scoped usage in readable text and JSON, with historical calls uncovered',async t => {
  const {home,paths,store,cleanup} = fixture(t);
  const task = store.createTask(input), run = store.createRun(task.id), nodeId = task.workflowSnapshot.nodes[0].id;
  store.initializeDispatches(run.id);
  const delivery = store.claimDispatch(run.id);
  const billed = store.createTrace(run.id,{workflowNodeId:nodeId,agentId:run.manager.id});
  store.attachDispatchTrace(delivery.id,billed.id);
  store.prepareMemberSession(delivery.id,billed.id,home);
  store.recordTraceUsage(billed.id,invocationUsage('claude-code','alpha',{inputTokens:20,outputTokens:3},0));
  store.completeTrace(billed.id);
  store.completeDispatch(delivery.id);
  const old = store.createTrace(run.id,{workflowNodeId:nodeId,agentId:run.manager.id});
  store.completeTrace(old.id);
  store.updateRun(run.id,{status:'paused'});
  const password = randomBytes(24).toString('hex'), auth = createAuth({databasePath:paths.authDatabasePath});
  try {await auth.setAdministrator('fixture',password);} finally {auth.close();}
  const child = fork(new URL('../server/index.mjs',import.meta.url),[],{stdio:['ignore','ignore','ignore','ipc'],env:{...process.env,
    HOME:home,BATON_DESKTOP_PORT:'0',BATON_BOOTSTRAP_TOKEN:randomBytes(32).toString('hex'),BATON_DESKTOP_CONTROL_ROOT:paths.controlRoot,
    BATON_DB_PATH:paths.databasePath,BATON_AUTH_DB_PATH:paths.authDatabasePath,BATON_WORKSPACE_ROOT:paths.workspaceRoot,BATON_LOG_DIR:join(home,'logs')}});
  cleanup.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {const exit = once(child,'exit');child.kill();await exit;}
  });
  const [ready] = await once(child,'message',{signal:AbortSignal.timeout(15000)}), origin = 'http://127.0.0.1:'+ready.port;
  const endpoint = join(home,'endpoint.json'), session = join(home,'session.json');
  const api = async (path,cookie) => fetch(origin+path,{headers:cookie ? {Cookie:cookie} : {}});
  const pathsToTest = ['/api/usage','/api/agents/'+input.managerAgentId+'/usage','/api/tasks/'+task.id+'/usage','/api/automations/unknown/usage'];
  for (const path of pathsToTest) assert.equal((await api(path)).status,401);
  const login = await fetch(origin+'/api/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({username:'fixture',password})});
  assert.equal(login.status,200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  writeFileSync(endpoint,JSON.stringify({origin,instanceId:ready.instanceId}),{mode:0o600});
  writeFileSync(session,JSON.stringify({origin,instanceId:ready.instanceId,cookie,expiresAt:Date.now()+60000}),{mode:0o600});
  assert.equal((await api('/api/health',cookie)).status,200);
  for (const args of [['usage','--by','task'],['agents','usage',input.managerAgentId,'--from','2000-01-01'],['tasks','usage',task.id,'--run',run.id]]) {
    const cli = (...flags) => promisify(execFile)(process.execPath,['cli/main.mjs',...args,...flags,'--endpoint-file',endpoint,'--session-file',session],{env:{...process.env,HOME:home}});
    assert.match((await cli('--help')).stdout,/按单次调用汇总/);
    const plain = (await cli()).stdout;
    assert.match(plain,/23 Token/);assert.match(plain,/USD 0.0000/);assert.match(plain,/1\/2/);
    const {data} = JSON.parse((await cli('--json')).stdout);
    assert.equal(data.totals.totalTokens,23);assert.equal(data.totals.costUsd,0);
    assert.deepEqual(data.totals.costCoverage,{reported:1,total:2});
    t.diagnostic(args.slice(0,2).join(' ')+' → '+plain.split('\n')[0]);
  }
  const workspace = await (await api('/api/runs/'+run.id+'/workspace?view=compact',cookie)).json();
  assert.equal(workspace.taskUsage.totals.totalTokens,23);
  const noCalls = await (await api('/api/usage?to=2000-01-01',cookie)).json();
  assert.equal(noCalls.totals.costUsd,null);assert.equal(noCalls.totals.calls,0);
  for (const query of ['?run=foreign','?from=invalid','?from=2026-01-01&to=2025-01-01','?by=unknown']) assert.equal((await api(pathsToTest[2]+query,cookie)).status,400);
  assert.equal((await api('/api/agents/missing/usage',cookie)).status,400);
});

test('task overview keeps exact accounting and compacts only its visible units', () => {
  const row = {calls:1,recordedCalls:1,totalTokens:12764505,costUsd:17.9127,costCoverage:{reported:1,total:1}};
  assert.equal(compactTaskUsage(row),'12.8m · 17.9 $');
  assert.match(usageSummary(row),/12,764,505 Token/);
  assert.equal(compactTaskUsage({...row,totalTokens:0,costUsd:0}),'0 · 0 $');
  assert.equal(compactTaskUsage({...row,costUsd:0.01,costCoverage:{reported:1,total:2}}),'12.8m · <0.1 $');
  assert.equal(compactTaskUsage({...row,costUsd:null}),'12.8m · 费用未提供');
  assert.equal(compactTaskUsage({calls:0}),'暂无调用');
});

test('persisted task reports survive reopen, rebuild historical rows, and replace repeated receipts', t => {
  const f = fixture(t);
  const meter = taskMeter(f,'claude-code'), other = f.store.createTask(input);
  const trace = meter.call([writerReceipt(0,0.25)]);
  const taskId = meter.run.taskId;
  const report = meter.report();
  const raw = () => f.store.getUsage({taskId,runId:meter.run.id});
  assert.deepEqual(report,raw());
  f.reopen(db => {
    const rows = db.prepare('SELECT task_id,report_json FROM task_usage_stats').all();
    assert.deepEqual(JSON.parse(rows.find(r=>r.task_id===taskId).report_json),report);
    assert.equal(JSON.parse(rows.find(r=>r.task_id===other.id).report_json).totals.calls,0);
    db.prepare('DELETE FROM task_usage_stats WHERE task_id=?').run(taskId);
  });
  assert.deepEqual(meter.report(),report);
  const replacement = {...trace.usage,costUsd:1.5};
  f.store.recordTraceUsage(trace.id,replacement);
  f.store.recordTraceUsage(trace.id,replacement);
  assert.deepEqual(meter.report(),raw());
  assert.equal(meter.report().totals.costUsd,1.5);
  assert.equal(meter.report().totals.calls,1);
  f.reopen();
  assert.deepEqual(meter.report(),raw());
});

test('format correction keeps earlier per-process usage and repeated receipts replace the current attempt', async () => {
  const {continuationUsage} = await import('../server/runtime/usage.mjs');
  let usage;
  const start = continuationUsage({provider:'gemini',model:'a'}, next => { usage = next; });
  const receipt = n => ({type:'result',stats:{input_tokens:n,total_tokens:n,models:{a:{input_tokens:n,total_tokens:n}}}});
  start()(receipt(7));
  const correction = start();
  correction(receipt(2));
  correction(receipt(3));
  assert.equal(usage.inputTokens,10);
  assert.equal(usage.modelUsage.a.totalTokens,10);
  assert.equal(usage.costUsd,null);
});
