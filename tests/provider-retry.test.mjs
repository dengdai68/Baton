import {coordinateFixture} from './helpers/provider-ask-user.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCatalogFixtureStore } from './fixture-store.mjs';
import { executeRun, pauseRun, resumeRun, terminateRun } from '../server/orchestrator.mjs';
import { createCommunicationService } from '../server/communication.mjs';
import { retryableRuntimeFailure } from '../server/runtime/local-cli.mjs';
import { nextProviderRetry } from '../server/provider-retry.mjs';
import { createInvocationWatchdog } from '../server/runtime/registry.mjs';

test('one hour is measured from the first retry, independently of idle and transport activity', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const errors=[];
  const timer=createInvocationWatchdog({},message=>errors.push(message));
  timer.progress();
  t.mock.timers.tick(599_999);
  timer.retry();
  for (let minute=0;minute<59;minute++) {
    t.mock.timers.tick(60_000);
    timer.touch();
    timer.retry();
  }
  t.mock.timers.tick(59_999);
  assert.deepEqual(errors,[]);
  t.mock.timers.tick(1);
  assert.equal(errors.length,1);
  assert.match(errors[0],/连续重试超过 3600 秒/);
  assert.ok(retryableRuntimeFailure(new Error(errors[0])));
});

test('progress restarts idle and gives a later retry a fresh window; cancellation disarms both', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const errors=[];
  const timer=createInvocationWatchdog({},message=>errors.push(message));
  for(let i=0;i<12;i++) {
    timer.progress();
    t.mock.timers.tick(500_000);
  }
  timer.retry();
  t.mock.timers.tick(3_599_999);
  timer.progress();
  t.mock.timers.tick(500_000);
  timer.retry();
  t.mock.timers.tick(3_599_999);
  timer.stop();
  t.mock.timers.tick(3_600_000);
  assert.deepEqual(errors,[]);
  timer.retry();
  timer.progress();
  t.mock.timers.tick(600_000);
  assert.deepEqual(errors,[]);
  t.mock.timers.tick(2_999_999);
  assert.deepEqual(errors,[]);
  t.mock.timers.tick(1);
  assert.equal(errors.length,1);
  assert.match(errors[0],/超过 3600 秒未产生可审计进展/);
});

const delayMs = 25;
const success = async input => { await coordinateFixture(input,{action:'submit'}); return {finalText:'fixture done'}; };
const unavailable = () => new Error('request failed', { cause:Object.assign(new Error('upstream'), {status:503}) });

// Advance only the Store deadline clock. All Provider calls and SQLite writes still run normally.
function setup(t, { realClock = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'baton-provider-retry-'));
  const options = { databasePath:join(root, 'state.sqlite'), workspaceRoot:join(root, 'work') };
  let store = createCatalogFixtureStore(options), clock = Date.now();
  if (!realClock) t.mock.method(Date, 'now', () => clock);
  t.after(() => { store.close(); rmSync(root, { recursive:true, force:true }); });
  return {
    get store() { return store; },
    reopen() { store.close(); store = createCatalogFixtureStore(options); },
    advance(ms = delayMs) { clock += ms; },
    execute(runId, invoke) { return executeRun(store, runId, { runFilesRoot:join(root, 'audit'), invoke, autoRetryDelayMs:delayMs }); },
    chat(invoke) { return createCommunicationService(store, { root:join(root, 'communications'), invoke, autoRetryDelayMs:delayMs }); }
  };
}

const taskInput = { managerAgentId:'agent_analyst', memberAgentIds:['agent_analyst'], title:'Retry fixture', objective:'Complete the fixture' };

// Use the normal creation entry points including the automation trigger's first Run.
function start(store, automatic = false) {
  if (!automatic) return store.createRun(store.createTask(taskInput).id);
  const automation = store.saveAutomation({ ...taskInput, cron:'0 9 * * *' });
  return store.getRun(store.triggerAutomation(automation.id).runId);
}

test('only transient provider diagnostics qualify, including both API watchdogs', t => {
  const retry = ['HTTP 429', '500', '502', 'HTTP 503', '504', '529 overloaded', 'temporarily unavailable', 'Provider API 连续重试超过 300 秒，已停止本次调用', 'Codex API 连续重试超过等待时间'];
  const permanent = ['401 not logged in', '503 not logged in', '429 insufficient_quota', '503 permission denied', '500 invalid parameter', 'ENOENT', 'unknown argument', 'Codex 原生调用超过等待时间'];
  for (const text of retry) assert.ok(retryableRuntimeFailure(new Error(text)), text);
  for (const text of permanent) assert.equal(retryableRuntimeFailure(new Error(text)), false, text);
  assert.equal(retryableRuntimeFailure(new Error('503', { cause:new Error('403 forbidden') })), false);
  assert.ok(retryableRuntimeFailure(new Error('Provider API 连续重试超过 401 秒，已停止本次调用')));
  assert.ok(retryableRuntimeFailure(Object.assign(new Error('lookup failed'), { code:'EAI_AGAIN' })));
  const before = Date.now(), due = nextProviderRetry();
  assert.equal(due.limit, 3);
  assert.ok(Date.parse(due.nextRetryAt) >= before + 180000 && Date.parse(due.nextRetryAt) <= Date.now() + 180000);
  t.diagnostic(`${retry.length} transient and ${permanent.length} permanent diagnostics, default deadline +180000 ms`);
});

test('Gemini minute limits retry the same dispatch while daily and billing failures stop',async t => {
  const gemini = 'You exceeded your current quota. Quota exceeded for metric: generate_content_free_tier_requests, limit: 5 per minute. '
    + 'Please retry in 43.6s. Suggested retry after 43s.';
  const retry = [gemini,gemini.replace('current quota.', 'current quota, please check your plan and billing details.'),
    'RESOURCE_EXHAUSTED {"retryDelay":"43s"}','Quota exceeded: Suggested retry after 2 minutes',
    'Quota exceeded for GenerateRequestsPerMinutePerProject','Quota exceeded: rate limit','RESOURCE_EXHAUSTED, reset in 43.6s',
    'Quota exceeded, limit: 400 per minute, retry in 403 seconds'];
  const permanent = ['429 daily quota exhausted; please retry in 43s','Quota exceeded: GenerateRequestsPerDayPerProject. Suggested retry after 43s.',
    '429 insufficient_quota: rate limit','Quota exceeded: billing disabled. Retry in 20s.',
    'credit balance too low, retry in 10 seconds','429 余额不足，每分钟限流','RESOURCE_EXHAUSTED',
    'Quota exceeded, retry in 86400s','429 Quota exceeded','403 permission denied, retry in 30s',
    '429 daily request quota exhausted, retry in 2 minutes','RESOURCE_EXHAUSTED after a 12s request'];
  for (const message of retry) assert.equal(retryableRuntimeFailure(Error(message)),true,message);
  for (const message of permanent) assert.equal(retryableRuntimeFailure(Error(message)),false,message);
  const f = setup(t), run = start(f.store);
  await f.execute(run.id,async () => {throw Error(gemini);});
  const [waiting] = f.store.listDispatches(run.id);
  assert.equal(waiting.autoRetry.attempt,1);assert.equal(f.store.getRun(run.id).status,'running');
  f.advance();
  await f.execute(run.id,success);
  assert.equal(f.store.listDispatches(run.id)[0].id,waiting.id);
  assert.equal(f.store.getRun(run.id).status,'awaiting_acceptance');
  t.diagnostic(retry.length+' short-window messages retried, '+permanent.length+' permanent messages stopped; Gemini dispatch resumed and reached acceptance');
});

for (const automatic of [false,true]) {
  test(`${automatic ? 'first automation' : 'manual task'} survives two 503s and restart, then reaches acceptance once`, async t => {
    const f = setup(t), run = start(f.store, automatic);
    let calls = 0;
    const invoke = async input => { if (++calls <= 2) throw unavailable(); return success(input); };
    for (let attempt = 1; attempt <= 2; attempt++) {
      await f.execute(run.id, invoke);
      const waiting = f.store.getRunSummary(run.id), delivery = waiting.dispatches[0], due = new Date(Date.now() + delayMs).toISOString();
      assert.equal(waiting.run.status, 'running');
      assert.deepEqual(delivery.autoRetry, { attempt, limit:3, nextRetryAt:due });
      assert.equal(waiting.providerRetryHistory.length, attempt);
      const history = waiting.providerRetryHistory[0];
      assert.deepEqual(history.data.autoRetry, delivery.autoRetry);
      assert.ok(history.message.includes(due));
      assert.equal(history.recipientAgentId, delivery.recipientAgentId);
      if (!automatic) assert.deepEqual(f.store.queryDirectory('tasks').items[0].autoRetry, delivery.autoRetry);
      f.reopen();
      f.store.recoverInterruptedRun(run.id);
      f.advance(delayMs - 1);
      assert.equal(f.store.prepareRunPatrol(run.id), false);
      await f.execute(run.id, invoke);
      assert.equal(calls, attempt);
      f.advance(1);
      assert.ok(f.store.prepareRunPatrol(run.id));
    }
    await Promise.all([f.execute(run.id, invoke), f.execute(run.id, invoke)]);
    assert.equal(calls, 3);
    const workspace = f.store.getRunWorkspace(run.id);
    assert.equal(workspace.run.status, 'awaiting_acceptance');
    assert.equal(workspace.dispatches[0].autoRetryCount, 0);
    assert.deepEqual(workspace.events.filter(e => e.data.autoRetry).map(e => e.data.autoRetry.attempt), [1,2]);
    assert.ok(!workspace.events.some(e => ['run.cancelled','run.failed','session.runtime_changed'].includes(e.type)));
    t.diagnostic(`calls=${calls}, retries=1,2, final=${workspace.run.status}`);
  });
}

test('a due retry proceeds while another member still holds an execution slot', async t => {
  const f = setup(t, { realClock:true }), store = f.store;
  const task = store.createTask({...taskInput, memberAgentIds:['agent_analyst','agent_tester']});
  const run = store.createRun(task.id);
  const peers = [run.manager.id, 'agent_tester'];
  for (const recipientAgentId of peers) store.enqueueDispatch(run.id, {recipientAgentId,workflowNodeId:'delivery',purpose:'instruction'});
  const slow = Promise.withResolvers(), retried = Promise.withResolvers();
  let attempts = 0, timer;
  const execution = f.execute(run.id, async input => {
    if (input.executionKey.endsWith(run.manager.id)) await slow.promise;
    else if (++attempts === 1) throw unavailable();
    else retried.resolve();
    return {finalText:'done'};
  });
  try {
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('retry waited for the unrelated peer')), 4000); });
    await Promise.race([retried.promise, timeout]);
    assert.equal(attempts, 2);
  } finally { clearTimeout(timer); slow.resolve(); await execution; }
  t.diagnostic('retry started while the manager was still in its original invocation');
});

test('four transient failures stop the original dispatch and human recovery replenishes three retries', async t => {
  const f = setup(t), run = start(f.store);
  let calls = 0;
  const invoke = async input => { if (++calls < 8) throw unavailable(); return success(input); };
  for (let cycle = 0; cycle < 2; cycle++) {
    for (let n = 0; n < 4; n++) { await f.execute(run.id, invoke); f.advance(); }
    if (cycle === 0) {
      assert.equal(f.store.getRun(run.id).status, 'failed');
      assert.equal(f.store.getTask(run.taskId).status, 'blocked');
      assert.match(f.store.timeline(run.id).find(e => e.type === 'dispatch.retry_stopped').message, /已用尽 3 次/);
      f.store.retryFailedOrchestration(run.id);
      assert.equal(f.store.listDispatches(run.id)[0].autoRetryCount, 0);
    }
  }
  assert.equal(f.store.getRun(run.id).status, 'awaiting_acceptance');
  assert.deepEqual(f.store.timeline(run.id).filter(e => e.data.autoRetry).map(e => e.data.autoRetry.attempt), [1,2,3,1,2,3]);
  t.diagnostic(`calls=${calls}, retry attempts before and after manual recovery: 1/2/3, 1/2/3`);
});

test('authentication stops immediately; pause, resume, retry-now and cancellation respect waiting work', async t => {
  const f = setup(t), run = start(f.store);
  let calls = 0;
  const transient = async () => { calls++; throw unavailable(); };
  await f.execute(run.id, transient);
  pauseRun(f.store, run.id, 'fixture');
  f.advance();
  assert.equal(f.store.prepareRunPatrol(run.id), false);
  await f.execute(run.id, transient);
  assert.equal(calls, 1);
  resumeRun(f.store, run.id);
  await f.execute(run.id, transient);
  assert.equal(f.store.listDispatches(run.id)[0].autoRetry.attempt, 1);
  f.store.retryScheduledDispatches(run.id);
  await f.execute(run.id, transient);
  assert.equal(f.store.listDispatches(run.id)[0].autoRetry.attempt, 1);
  terminateRun(f.store, run.id, 'fixture');
  f.advance();
  await f.execute(run.id, transient);
  assert.equal(f.store.listDispatches(run.id)[0].status, 'cancelled');
  assert.equal(calls, 3);
  const auth = start(f.store);
  await f.execute(auth.id, async () => { throw new Error('401 not logged in'); });
  assert.equal(f.store.getRun(auth.id).status, 'failed');
  assert.equal(f.store.timeline(auth.id).filter(e => e.data.autoRetry).length, 0);
  t.diagnostic('pause kept calls at 1, resume/retry-now each received attempt 1, cancellation stopped at 3 calls; auth scheduled 0');
});

test('new chat messages run during retry backoff and the original delivery resumes when due',async t=>{
  const f=setup(t), chat=f.store.openCommunication({kind:'agent',targetId:'agent_analyst'});
  const send=content=>f.store.sendCommunication(chat.id,{content,clientRequestId:content});
  send('original_message');
  const old=f.store.claimCommunication(chat.id);
  f.store.failCommunication(chat.id,old.id,'503',false,delayMs);
  send('new_message');
  f.reopen();
  const service=f.chat(async()=>({finalText:'{"reply":"ok"}'}));
  service.recover();
  await service.poll();
  const deliveries=()=>f.store.getCommunication(chat.id).deliveries;
  assert.deepEqual(deliveries().map(row=>row.status),['queued','done']);
  f.advance();
  await service.poll();
  assert.deepEqual(deliveries().map(row=>[row.status,row.attempts]),[['done',2],['done',1]]);
  assert.equal(deliveries()[0].id,old.id);
});

for (const failures of [2,4]) {
  test(`chat handles ${failures} transient failures on the original FIFO delivery`, async t => {
    const f = setup(t), chat = f.store.openCommunication({ kind:'agent', targetId:'agent_analyst' });
    f.store.sendCommunication(chat.id, { content:'CHAT_ONCE', clientRequestId:'chat_once' });
    let calls = 0;
    const invoke = async input => {
      calls++;
      await input.onEvent({ providerEventType:'system', message:'init', data:{ sessionId:input.session.sessionId } });
      if (calls === 1) {
        await input.onEvent({ providerEventType:'assistant', data:{presentation:'output'}, content:{fields:{text:{text:'received'}}} });
      } else {
        assert.ok(input.session.resume);
        assert.doesNotMatch(input.prompt, /CHAT_ONCE/);
      }
      if (calls <= failures) throw unavailable();
      return { finalText:'{"reply":"ok"}' };
    };
    let service = f.chat(invoke);
    await service.kick(chat.id);
    const id = f.store.getCommunication(chat.id).deliveries[0].id;
    for (let n = 1; n <= Math.min(failures, 3); n++) {
      const delivery = f.store.getCommunication(chat.id).deliveries[0];
      assert.deepEqual(delivery.autoRetry, { attempt:n, limit:3, nextRetryAt:delivery.nextAttemptAt });
      f.reopen(); service = f.chat(invoke); service.recover();
      assert.equal(f.store.claimCommunication(chat.id), null);
      await service.poll();
      assert.equal(calls, n);
      f.advance();
      await Promise.all([service.poll(), service.poll()]);
    }
    if (failures === 4) {
      assert.equal(f.store.getCommunication(chat.id).deliveries[0].status, 'failed');
      f.store.retryCommunication(chat.id, id);
      assert.equal(f.store.getCommunication(chat.id).deliveries[0].autoRetryCount, 0);
      await service.poll();
    }
    const result = f.store.getCommunication(chat.id);
    assert.equal(result.deliveries[0].id, id);
    assert.equal(result.deliveries[0].autoRetryCount, 0);
    assert.equal(result.deliveries[0].status, 'done', result.deliveries[0].error);
    assert.equal(result.messages.length, 2);
    t.diagnostic(`chat failures=${failures}, calls=${calls}, replies=1`);
  });
}
