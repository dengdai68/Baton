import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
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
import {usageSummary} from '../client/usage.mjs';
import {mountUsage} from '../web/usage.mjs';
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
  const store = createCatalogFixtureStore({databasePath:paths.databasePath,workspaceRoot:paths.workspaceRoot,configurationDirectory:paths.controlRoot});
  const executable = join(home,'fixture-cli');
  writeFileSync(executable,'#!/usr/bin/env node\nconsole.log('+JSON.stringify(JSON.stringify(result))+');\n',{mode:0o700});
  const cleanup = [];
  t.after(async () => {
    try { for (const stop of cleanup.reverse()) await stop(); }
    finally { store.close();rmSync(home,{recursive:true,force:true}); }
  });
  const invoke = request => runClaudeCodeCli({...request,runtime:{...request.runtime,executable}});
  return {home,paths,store,invoke,cleanup};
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
    const collect = nativeUsageCollector({provider,model:'m'},row => {usage = row;});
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
  assert.deepEqual({...trace.usage,modelUsage:undefined},{provider:'claude-code',model:null,inputTokens:40,cachedInputTokens:9,cacheWriteInputTokens:3,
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

// Drive real report handlers with delayed reads, custom calendar boundaries and a failed refresh.
test('usage controls discard stale rankings and distinguish empty, historical and failed reads',async t => {
  const output = {isConnected:true}, input = value => ({value,parentElement:{}});
  const elements = {period:input('30d'),by:input('agent'),from:input(''),to:input('')};
  const form = {elements,nextElementSibling:output};
  const pending = [];
  const api = path => new Promise((resolve,reject) => pending.push({path,resolve,reject}));
  const panel = {querySelector:() => form};
  mountUsage(panel,api,String);
  assert.equal(pending[0].path,'/api/usage?by=agent&period=30d');
  elements.period.value = 'custom';await form.onchange();assert.match(output.textContent,/有效的起止日期/);
  elements.by.value = 'model';elements.from.value = elements.to.value = '2026-01-03';
  const refresh = form.onchange(), query = new URL('http://localhost'+pending[1].path).searchParams;
  assert.equal(query.get('from'),new Date(2026,0,3).toISOString());assert.equal(query.get('to'),new Date(2026,0,4).toISOString());
  pending[1].resolve({totals:{calls:0,recordedCalls:0},groups:{model:[]}});await refresh;
  assert.match(output.innerHTML,/暂无调用/);
  pending[0].reject(Error('stale response'));await Promise.resolve();assert.doesNotMatch(output.textContent,/stale/);
  assert.equal(usageSummary({calls:2,recordedCalls:0}),'未记录');
  const failed = form.onchange();pending[2].reject(Error('fixture read failed'));await failed;
  assert.equal(output.textContent,'fixture read failed');
  t.diagnostic('switched grouping during an outstanding request; verified inclusive local end date and visible failure state');
});
