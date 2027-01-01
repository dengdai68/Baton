import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createMarketplace } from '../server/runtime/marketplace.mjs';
import { createStore } from '../server/store.mjs';
import { separateRuntimeSession } from '../server/runtime/trace-event.mjs';
import { runDshCli, executionContent, RuntimeCancelledError, RuntimeSessionMissingError } from '../server/runtime/local-cli.mjs';
import { mountResponseGuard } from '../server/runtime/dsh-plugin.mjs';
import { createResultValidator } from '../server/runtime/structured-result.mjs';
import { normalizeDshEvent, DSH_EFFORT_LEVELS } from '../server/runtime/dsh.mjs';
import { hasActiveExecution, terminateExecution } from '../server/runtime/registry.mjs';
import { RUNTIME_EFFORT_LEVELS } from '../web/settings.mjs';

const fixture = `#!/usr/bin/env node
const fs=require('node:fs'),readline=require('node:readline'),path=require('node:path');
const rows=JSON.parse(fs.readFileSync(process.argv.at(-1),'utf8'));
const mode=fs.readFileSync(path.join(process.cwd(),'mode'),'utf8');
const instructions=JSON.parse(fs.readFileSync(rows.at(-1).insert.at(-1).config.instructionsPath,'utf8'));
if(mode==='optional-mcp')fs.writeFileSync('mcp-flags.json',JSON.stringify(rows.at(-1).insert.filter(row=>row.name==='@deepseek-ai/dsh-mcp-client').map(row=>row.config.failOnStartupError)));
if(!instructions.systemPrompt.includes('{{literal}}'))process.exit(8);
if(rows.find(r=>r.id==='skill-filesystem').config.includeDefaultRoots!==false)process.exit(9);
const send=m=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\\n');
const event=(id,type,data)=>send({method:'session.event',params:{sessionId:id,event:{type,data}}});
send({method:'baton.ready',params:{version:1,models:[{id:'deepseek-official/test'}]}});
readline.createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line),reply=result=>send({id:m.id,result});
 if(m.method==='initialize'){fs.writeFileSync('handshake.json',JSON.stringify({...m.params,nativeHome:process.env.DSH_HOME}));reply({serverInfo:{name:mode==='identity'?'wrong-runtime':'deepseek-harness-sdk-runtime'}});}
 else if(m.method==='session/resume'){if(mode==='missing')send({id:m.id,error:{code:-1,message:'Session not found'}});else reply({});}
 else if(m.method==='session/prompt'){fs.writeFileSync('prompt.json',JSON.stringify(m.params));reply({messageId:'message'});if(mode==='idle')return;event(m.params.sessionId,'assistant/message',{message:{content:[{type:'text',text:'{"phase":"first"}'}]}});event(m.params.sessionId,'turn/end',{reason:{kind:'completed'}});}
 else if(m.method==='session/wait'){
  if(mode==='cancel'||mode==='idle')return;
  setTimeout(()=>{event(m.params.sessionId,'assistant/message',{message:{content:[{type:'text',text:mode==='invalid'?'not JSON':'{"phase":"final"}'}]}});event(m.params.sessionId,'turn/end',{reason:{kind:mode==='max'?'max-tokens':'completed'}});reply({});},50);
 } else if(m.method==='shutdown'){reply({});process.exit(0);}
});
`;

async function setup(t, mode = 'success') {
  const root = await mkdtemp(join(tmpdir(), 'baton-dsh-test-'));
  const previous = process.env.BATON_RUNTIME_CONFIG_ROOT;
  process.env.BATON_RUNTIME_CONFIG_ROOT = join(root, 'config');
  const executable = join(root, 'dsh'); await writeFile(executable, fixture, { mode: 0o700 });
  await writeFile(join(root, 'mode'), mode);
  const directory = join(root, 'trace'); await mkdir(directory);
  t.after(async () => { if (previous === undefined) delete process.env.BATON_RUNTIME_CONFIG_ROOT; else process.env.BATON_RUNTIME_CONFIG_ROOT = previous; await rm(root, { recursive: true, force: true }); });
  return { root, input: { runtime: { provider: 'dsh', executable, model: 'deepseek-official/test', effort: 'off' }, workspacePath: root, traceDirectory: directory, finalPath: join(directory, 'result.json'), outputSchema: { type: 'object' }, prompt: 'current user input only', systemPrompt: 'application instruction {{literal}}', session: { sessionId: randomUUID(), resume: false }, runId: randomUUID(), idleTimeoutMs: 10000, onEvent: async () => {} } };
}

test('DeepSeek Harness has a fixed slot, its own effort vocabulary and frozen role/model facts', () => {
  const store = createStore({ workspaceRoot: join(tmpdir(), 'dsh-frozen-' + randomUUID()) });
  try {
    const slot = store.listRuntimeProfiles().find(profile => profile.provider === 'dsh'); assert.ok(slot);
    assert.deepEqual(DSH_EFFORT_LEVELS, RUNTIME_EFFORT_LEVELS.dsh);
    store.saveRuntimeProfile({ model: 'deepseek-official/deepseek-flash', effort: 'off' }, slot.id);
    const role = store.createRole({ name: 'DeepSeek Harness role', prompt: 'shared role instructions' });
    const worker = store.createAgent({ name: 'DeepSeek Harness worker', roleIds: [role.id], runtime: { profileId: slot.id } });
    const team = store.createTeam({ name: 'DeepSeek Harness team', memberAgentIds: [worker.id,store.listAgents().find(item=>item.kind==='manager').id] });
    const flow = store.createWorkflowTemplate({ name: 'DeepSeek Harness flow', nodes: [{ id: 'write', title: 'Write', staffingGuidance: 'writer' }] });
    const task = store.createTask({managerAgentId:'system_project_manager', title: 'DeepSeek Harness task', objective: 'Write', memberAgentIds: team.memberAgentIds, workflowTemplateId: flow.id });
    store.saveRuntimeProfile({ model: 'next', effort: 'high', enabled: false }, slot.id);
    assert.equal(store.getTask(task.id).memberSnapshots[0].runtime.effort, 'off');
    assert.equal(store.getTask(task.id).memberSnapshots[0].roleSnapshots[0].prompt, 'shared role instructions');
    assert.throws(() => store.createRun(task.id), /DeepSeek Harness Runtime 已停用/);
    assert.throws(() => store.saveRuntimeProfile({ effort: 'medium' }, slot.id), /思考等级/);
    assert.throws(() => store.saveRuntimeProfile({ executable: 'another' }, slot.id), /包含未知字段/);
  } finally { store.close(); }
});

test('DeepSeek Harness public projection preserves reasoning and tool pairing, never system/user replay', () => {
  for (const type of ['system/message', 'user/message', 'request/header']) assert.deepEqual(normalizeDshEvent({ type, data: { secret: 'PRIVATE' } }, executionContent), []);
  const applied=normalizeDshEvent({type:'system/message',data:{message:{content:[{type:'text',text:'native prefix\nprivate instructions'}]}}},executionContent,'','private instructions');
  assert.equal(applied[0].data.systemPromptApplied,true); assert.equal(applied[0].content,undefined);
  assert.deepEqual(normalizeDshEvent({type:'system/message',data:{message:{content:[{type:'text',text:'different instructions'}]}}},executionContent,'','private instructions'),[]);
  const blocks = normalizeDshEvent({ type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'public reasoning' }, { type: 'text', text: 'visible reply' }] } } }, executionContent);
  assert.equal(blocks[0].data.presentation, 'thinking'); assert.equal(blocks[0].content.fields.thinking.text, 'public reasoning');
  assert.equal(blocks[1].content.fields.text.text, 'visible reply');
  const call = normalizeDshEvent({ type: 'tool/call', data: { callId: 'call-1', name: 'bash', arguments: '{"command":"true"}' } }, executionContent)[0];
  const result = normalizeDshEvent({ type: 'tool/result', data: { message: { callId: 'call-1', isError: true, content: [{ type: 'text', text: 'failed' }] } } }, executionContent)[0];
  assert.equal(call.data.toolUseId, result.data.toolResultId); assert.equal(result.data.status, 'failed');
  assert.equal(separateRuntimeSession(call).auditEvent.data.batonTrace.kind, 'runtime_tool_started');
  assert.equal(separateRuntimeSession(result).auditEvent.data.batonTrace.kind, 'runtime_tool_failed');
});

test('native DeepSeek Harness bridge keeps diagnostic debug off protocol stdout without changing child stdout', async t => {
  const { root } = await setup(t);
  const instructionsPath = join(root, 'instructions.json');
  await writeFile(instructionsPath, JSON.stringify({ systemPrompt: 'literal {{value}}' }));
  const code = `import {apply} from ${JSON.stringify(new URL('../server/runtime/dsh-plugin.mjs', import.meta.url).href)};
    import {execFileSync} from 'node:child_process';
    let section; await apply({systemPrompt:{section:value=>{section=value}},loader:{await:async()=>{}},llm:{listProviders:()=>[]}}, {instructionsPath:${JSON.stringify(instructionsPath)}});
    console.debug('MCP diagnostic');
    const child=execFileSync(process.execPath,['-e','console.log("tool stdout")'],{encoding:'utf8'});
    process.stdout.write(JSON.stringify({proof:{child,text:section.text,interpolate:section.interpolate}})+'\\n');`;
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code]);
  assert.match(stderr, /MCP diagnostic/);
  const frames = stdout.trim().split('\n').map(line => JSON.parse(line));
  const proof = frames.find(frame => frame.proof).proof;
  assert.equal(proof.child, 'tool stdout\n'); assert.equal(proof.text, 'literal {{value}}'); assert.equal(proof.interpolate, false);
  assert.ok(frames.some(frame => frame.method === 'baton.ready'));
});

test('DeepSeek Harness waits for native follow-up completion and keeps instructions out of the user message', async t => {
  const { root, input } = await setup(t); const events = []; input.onEvent = async event => events.push(event);
  const result = await runDshCli(input);
  assert.equal(result.finalText, '{"phase":"final"}'); assert.equal(await readFile(input.finalPath, 'utf8'), result.finalText);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'prompt.json'), 'utf8')).contentBlocks, [{ type: 'text', text: input.prompt }]);
  assert.equal(JSON.parse(await readFile(join(root, 'handshake.json'), 'utf8')).reasoningEffort, 'off');
  assert.equal(events.find(event => event.providerEventType === 'thread.started').data.sessionId, input.session.sessionId);
  assert.equal(hasActiveExecution(input.runId), false);
});

test('DeepSeek Harness connection probes without a Store session keep native files inside their temporary Trace', async t => {
  const { root, input } = await setup(t); delete input.session;
  await runDshCli(input);
  const handshake = JSON.parse(await readFile(join(root, 'handshake.json'), 'utf8'));
  assert.equal(handshake.nativeHome, join(input.traceDirectory, 'home'));
});

test('DeepSeek Harness rejects wrong peers, non-JSON output and token-limited turns honestly', async t => {
  for (const [mode, message] of [['identity', /握手身份/], ['invalid', /有效的 JSON/], ['max', /max-tokens/]]) {
    const { input } = await setup(t, mode); await assert.rejects(runDshCli(input), message); assert.equal(hasActiveExecution(input.runId), false);
  }
});

test('DeepSeek Harness validates both the hook input and the final SDK result against the full schema', async t => {
  const { input } = await setup(t, 'cancel');
  input.outputSchema = { type: 'object', properties: { phase: { enum: ['verified'] } }, required: ['phase'], additionalProperties: false };
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  input.onEvent = async event => { if (event.providerEventType === 'thread.started') started(); };
  const run = runDshCli(input);
  await ready;
  const { validationSocket } = JSON.parse(await readFile(join(input.traceDirectory, 'dsh-instructions.json'), 'utf8'));
  const { request } = await import('node:http');
  const validate = raw => new Promise((resolve, reject) => {
    const req = request({ socketPath: validationSocket, method: 'POST', path: '/validate' }, response => {
      let body = '';
      response.setEncoding('utf8').on('data', part => { body += part; });
      response.on('end', () => resolve(JSON.parse(body).error));
    });
    req.on('error', reject); req.end(raw);
  });
  try {
    assert.equal(await validate('{"phase":"verified"}'), null);
    assert.equal(typeof await validate('{"phase":"final"}'), 'string');
    assert.equal(typeof await validate('Markdown'), 'string');
  } finally {
    terminateExecution(input.runId, 'guard test complete');
    await assert.rejects(run, RuntimeCancelledError);
  }
  await assert.rejects(validate('{}'), { code: 'ENOENT' });
  await writeFile(join(input.workspacePath, 'mode'), 'success');
  await assert.rejects(runDshCli(input), /JSON/);
  await assert.rejects(readFile(input.finalPath), { code: 'ENOENT' });
});

test('DeepSeek Harness format hook steers only the main turn, limits corrections and blocks repeated tools', async () => {
  const callbacks = {}, attempts = [], messages = [], sections = [];
  let guard, restricted = false;
  const ctx = { on: (name, callback) => { callbacks[name] = callback; }, tools: { guard: callback => { guard = callback; } } };
  const agent = { session: { id: 'main' }, steer: msg => messages.push(msg), ctx: {
    inject: (_deps, run) => run({ systemPrompt: { section: value => sections.push(value) } }),
    tools: { restrict: rule => { assert.deepEqual(rule, { allow: [] }); restricted = true; return () => { restricted = false; }; } },
  } };
  const child = { ...agent, session: { id: 'child' } };
  const schema = { type: 'object', properties: { done: { type: 'boolean' } }, required: ['done'], additionalProperties: false };
  mountResponseGuard(ctx, { sessionId: 'main', outputSchema: schema }, { validate: createResultValidator(schema), createUserMessage: value => value, notify: n => attempts.push(n) });
  const event = (type, data, id = 'main') => callbacks['session/event']({ id }, { type, data });
  const stop = (target, turn, signal = new AbortController().signal) => callbacks['agent/turn-stopping']({ agent: target, turn, signal });
  const answer = (text, turn = 1, step = 1) => event('assistant/message', { turn, step, message: { content: [{ type: 'text', text }] } });
  await callbacks['agent/created']({ agent: child });
  await callbacks['agent/created']({ agent });
  assert.equal(sections.length, 1);
  assert.match(sections[0].text, /"done"/);
  event('turn/start', { turn: 1 });
  event('assistant/message', { turn: 1, step: 1, message: { content: [] }, stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'max-tokens' } } }] });
  await stop(agent, 1);
  assert.equal(attempts.length, 0);
  answer('I finished');
  await stop(child, 1);
  await stop(agent, 0);
  await stop(agent, 1, AbortSignal.abort());
  assert.equal(attempts.length, 0);
  await stop(agent, 1);
  assert.deepEqual(attempts, [1]); assert.ok(restricted);
  const preStep = (target, step) => callbacks['agent/pre-step']({ agent: target, turn: 1, step }, () => ({ kind: 'enter' }));
  assert.equal(preStep(agent, 3).kind, 'enter');
  assert.equal(preStep(agent, 4).kind, 'reject');
  assert.equal(preStep(child, 4).kind, 'enter');
  assert.match(guard({ agent }), /重复执行/); assert.equal(guard({ agent: child }), undefined);
  answer('{"done":"yes"}');
  await stop(agent, 1);
  answer('still incorrect');
  await stop(agent, 1);
  assert.deepEqual(attempts, [1, 2]); assert.equal(messages.length, 2);
  assert.match(messages[0].content[0].text, /JSON/);
  event('turn/end', { turn: 1 });
  assert.equal(guard({ agent }), undefined); assert.equal(restricted, false);
  event('turn/start', { turn: 2 });
  answer('{"done":true}', 2); await stop(agent, 2);
  assert.deepEqual(attempts, [1, 2]);
  answer('extra text', 2); await stop(agent, 2);
  assert.deepEqual(attempts, [1, 2, 1]);
});

test('DeepSeek Harness missing-session errors remain typed and never submit replacement input', async t => {
  const { root, input } = await setup(t, 'missing'); input.session.resume = true;
  await assert.rejects(runDshCli(input), RuntimeSessionMissingError);
  await assert.rejects(readFile(join(root, 'prompt.json')), { code: 'ENOENT' });
});

test('DeepSeek Harness uses the one-hour idle default for a silent turn', { timeout: 10000 }, async t => {
  const { input } = await setup(t, 'idle');
  delete input.idleTimeoutMs;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  input.onEvent = async event => {
    if (event.providerEventType !== 'thread.started') return;
    t.mock.timers.tick(3_599_999);
    t.mock.timers.tick(1);
  };
  await assert.rejects(runDshCli(input), /DeepSeek Harness 超过 3600 秒未产生可审计进展事件/);
  assert.equal(hasActiveExecution(input.runId), false);
});

test('DeepSeek Harness cancellation and launch fencing release only their own execution', async t => {
  const { input } = await setup(t, 'cancel');
  let started; const ready = new Promise(resolve => { started = resolve; });
  input.onEvent = async event => { if (event.providerEventType === 'thread.started') started(); };
  const promise = runDshCli(input); await ready;
  assert.equal(terminateExecution(input.runId, 'test cancellation'), true);
  await assert.rejects(promise, RuntimeCancelledError); assert.equal(hasActiveExecution(input.runId), false);
  await assert.rejects(runDshCli({ ...input, canStart: () => false }), RuntimeCancelledError);
});

test('DSH makes market and platform MCP startup optional',async t=>{
  const {root,input}=await setup(t,'optional-mcp');
  const market=createMarketplace(root);
  const entry=await market.add({kind:'mcp',name:'Example',description:'Offline test',content:JSON.stringify({mcpServers:{example:{command:'node'}}})});
  Object.assign(input.runtime,await market.resolve({pluginIds:[],mcpIds:[entry.id]},'dsh'));
  input.historyMcp={servers:{baton_task:{command:'node',args:[]},baton_memory:{command:'node',args:[]}}};
  const result=await runDshCli(input);
  assert.deepEqual(JSON.parse(result.finalText),{phase:'final'});
  assert.deepEqual(JSON.parse(await readFile(join(root,'mcp-flags.json'),'utf8')),[false,false,false]);
});
