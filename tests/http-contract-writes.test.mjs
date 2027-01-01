// Verify successful HTTP writes through the production handlers, with disposable files, state and executables.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createRunFiles } from '../server/run-files.mjs';
import { memoryStore } from '../server/memory/store.mjs';
import { mkdir, readFile, writeFile, symlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { routeManifest } from '../server/http/routes.mjs';
import { RUNTIME_PROVIDERS } from '../client/runtime-providers.mjs';
import { auth } from '../client/contracts/auth.mjs';
import { validateInput } from '../cli/client.mjs';
import { run } from '../cli/main.mjs';
import { createCatalogFixtureStore } from './fixture-store.mjs';
import { startHttpService } from './fixtures/http-service.mjs';

const member = 'agent_analyst';
const manager = 'system_project_manager';
const taskInput = { title: 'Contract task', objective: 'Exercise HTTP commands', managerAgentId: manager, memberAgentIds: [manager, member] };
const fixtureBin = 'contract-fixture/bin';

/** Seed completed, paused and failed histories through Store commands independently of the writes under test. */
function seedHistories(paths) {
  const store = createCatalogFixtureStore({databasePath: paths.databasePath, workspaceRoot: paths.workspaceRoot, configurationDirectory: paths.controlRoot});
  try {
    const createRun = () => {
      const run = store.createRun(store.createTask({...taskInput, workflowTemplateId: 'software_delivery'}).id);
      store.updateRun(run.id, {status: 'running'});
      store.setTaskStatus(run.taskId, 'running');
      return run.id;
    };
    const completed = createRun();
    store.requestHumanAcceptance(completed);
    store.confirmRunCompletion(completed);
    const done = store.getRun(completed).taskId;
    const paused = createRun();
    store.pauseRun(paused);
    const orchestration = createRun();
    store.failRun(orchestration, 'Fixture workspace unavailable');
    const backoff = createRun();
    store.initializeDispatches(backoff);
    const pending = store.claimDispatch(backoff);
    const node = createRun();
    store.enqueueDispatch(node, {recipientAgentId: member, workflowNodeId: 'requirements', purpose: 'node', dedupeKey: 'contract-node'});
    const failed = store.claimDispatch(node);
    for (const [id, delivery, delay] of [[backoff, pending, 300000], [node, failed, undefined]]) {
      const trace = store.createTrace(id, {workflowNodeId: delivery.workflowNodeId, agentId: delivery.recipientAgentId, type: delivery.purpose});
      store.attachDispatchTrace(delivery.id, trace.id);
      store.completeTrace(trace.id, {status: 'failed', error: 'fixture'});
      store.retryDispatch(delivery.id, 'fixture', delay);
    }
    store.failRun(node, 'Fixture failed node', 'runtime');
    const chat = store.openCommunication({kind: 'agent', targetId: member}).id;
    store.sendCommunication(chat, {content: 'Fixture', clientRequestId: 'fixture-retry-message'});
    const delivery = store.claimCommunication(chat).id;
    store.failCommunication(chat, delivery, 'Fixture delivery failed');
    const stoppedRun = createRun();
    store.initializeDispatches(stoppedRun);
    const claimed = store.claimDispatch(stoppedRun);
    const trace = store.createTrace(stoppedRun, {workflowNodeId:claimed.workflowNodeId,agentId:claimed.recipientAgentId,type:claimed.purpose});
    store.attachDispatchTrace(claimed.id, trace.id);
    assert.equal(store.stopTaskExecution(stoppedRun,trace.id).stopped,true);
    const stopChat = store.openCommunication({kind:'group',memberAgentIds:[member]}).id;
    store.sendCommunication(stopChat, {content:'Stop', clientRequestId:'fixture-stop-message'});
    const attempt = store.claimCommunication(stopChat);
    const chatTrace = attempt.id + '_' + attempt.attempts;
    assert.equal(store.stopCommunicationExecution(stopChat,chatTrace).stopped,true);
    return {stopChat, stopMessage:attempt.messageId, stoppedRun, taskTrace:trace.id, chatTrace, done, paused, orchestration, backoff, node, chat, delivery};
  } finally { store.close(); }
}

/** Install a private executable double and a local bare Skill in the fixture. */
async function prepare(paths, installedVersion='1.1.0') {
  const bin = join(paths.controlRoot, fixtureBin);
  await mkdir(bin, {recursive: true});
  await writeFile(join(bin,'git'), `#!${process.execPath}
import fs from 'node:fs';
if(process.argv.includes('clone')){
  const dir=process.argv.at(-1);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(dir+'/mcps.json',JSON.stringify({schemaVersion:1,entries:[{name:'demo',description:'Example',url:'https://example.org/mcp'}]}));
}
if(process.argv.includes('rev-parse'))console.log('a'.repeat(40));
`,{mode:0o700});
  const executable = join(bin, 'claude');
  const reply = JSON.stringify({type: 'result', subtype: 'success', structured_output: {status: 'ok'}});
  await writeFile(executable, "#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '" + reply + "'\n", {mode: 0o700});
  for (const {command} of Object.values(RUNTIME_PROVIDERS)) {
    if (command === 'codex') {
      const root = join(dirname(bin),'lib/node_modules/@openai/codex');
      await mkdir(root,{recursive:true});
      await writeFile(join(root,'codex'),`#!/bin/sh
if [ "$*" = "features list" ]; then echo 'apps stable false'; exit 0; fi
[ "$1" = --version ] || exit 1
echo "codex-cli 1.0.0"
`,{mode:0o700});
      await symlink(join(root,'codex'),join(bin,command));
      const manifest = join(root,'package.json');
      const pkg = version=>JSON.stringify({name:'@openai/codex',version,bin:'codex'});
      await writeFile(manifest,pkg('1.0.0'));
      await writeFile(join(bin,'npm'),`#!/bin/sh
if [ "$1" = config ]; then echo 'https://fixture.invalid/'; exit 0; fi
if [ "$1" = view ]; then echo '"1.1.0"'; exit 0; fi
[ "$*" = "install --global --prefix ${dirname(bin)} @openai/codex@1.1.0" ] || exit 1
printf '%s\\n' '#!/bin/sh' 'if [ "$*" = "features list" ]; then echo "skip_host_skill_discovery stable false"; exit 0; fi' '[ "$1" = --version ] || exit 1' 'echo "codex-cli ${installedVersion}"' > "${root}/codex"
if [ "${installedVersion}" = "disabled" ]; then chmod 600 "${root}/codex"; fi
echo '${pkg('1.1.0')}' > "${manifest}"
`,{mode:0o700});
    } else if (command !== 'claude') await symlink('/usr/bin/false', join(bin, command));
  }
  const plugin = join(paths.controlRoot, 'contract-skill');
  await mkdir(plugin);
  await writeFile(join(plugin, 'SKILL.md'), '---\nname: contract-skill\ndescription: Local HTTP fixture\n---\nFixture skill.\n');
  return {...seedHistories(paths), plugin, log: join(paths.controlRoot, 'fixture-mcp.log')};
}

/** Validate the example and run the real HTTP operation, checking the original success status and envelope. */
function writer(service, seen) {
  return async (method, pattern, body = {}, ids = {}, status = 200) => {
    const contract = routeManifest.find(row => row.method === method && row.path === pattern)?.contract || auth[pattern.split('/').pop()];
    assert.ok(contract, method + ' ' + pattern);
    validateInput(body, contract.body);
    const path = pattern.replace(/:(\w+)(?:\([^)]+\))?/g, (_, key) => {
      assert.ok(ids[key], pattern + ' needs ' + key);
      return encodeURIComponent(ids[key]);
    });
    const response = await service.request(path, {method, body: JSON.stringify(body)});
    const payload = await response.json();
    assert.equal(response.status, status, method + ' ' + pattern + ' ' + (payload.error || ''));
    assert.ok(payload && typeof payload === 'object');
    seen.add(method + ' ' + pattern);
    return payload;
  };
}

async function connectFixtureCli(service) {
  const privateDirectory = join(dirname(service.fixture.plugin),'cli-check');
  await mkdir(privateDirectory, {mode:0o700});
  const endpoint = join(privateDirectory,'endpoint.json'), session = join(privateDirectory,'session.json');
  const health = await service.request('/api/health');
  const {instanceId} = await health.json();
  await writeFile(endpoint, JSON.stringify({origin:new URL(health.url).origin,instanceId}), {mode:0o600});
  const cli = async (args, input) => {
    let stdout = '';
    const code = await run([...args, '--endpoint-file', endpoint, '--session-file', session, '--json'], {
      stdin:Readable.from([Buffer.from(input)]), write:value=>{stdout += value;},
    });
    return {code, result:JSON.parse(stdout)};
  };
  const {username,password} = service.credentials;
  assert.equal((await cli(['auth','login','--username',username,'--password-stdin'],password+'\n')).code,0);
  return cli;
}

test('one authenticated CLI recovery requeues both original deliveries on the App API', async t => {
  const service = await startHttpService(t, async paths => {
    const fixture = await prepare(paths);
    const store = createCatalogFixtureStore({databasePath:paths.databasePath,workspaceRoot:paths.workspaceRoot,configurationDirectory:paths.controlRoot});
    try {
      const task = store.createTask({...taskInput,memberAgentIds:[manager,member,'agent_engineer'],workflowTemplateId:'software_delivery'});
      const run = store.createRun(task.id);
      store.updateRun(run.id,{status:'running'});
      store.setTaskStatus(task.id,'running');
      const deliveries = [member,'agent_engineer'].map(agentId=>{
        store.enqueueDispatch(run.id,{recipientAgentId:agentId,workflowNodeId:'requirements',purpose:'node'});
        const delivery = store.claimDispatch(run.id);
        const trace = store.createTrace(run.id,{workflowNodeId:'requirements',agentId,type:'node'});
        store.attachDispatchTrace(delivery.id,trace.id);
        return {id:delivery.id,traceId:trace.id};
      });
      for (const {id,traceId} of deliveries) {
        store.completeTrace(traceId,{status:'failed',error:'fixture'});
        store.stopFailedDispatch(id,'fixture',{kind:'provider'});
      }
      return {...fixture,taskId:task.id,runId:run.id,deliveries};
    } finally { store.close(); }
  }, {fixtureBin});
  const cli = await connectFixtureCli(service);
  const {taskId,runId,deliveries} = service.fixture;
  const {code,result} = await cli(['tasks','retry-failed-node',taskId,'--run',runId,'--file','-'],JSON.stringify({workflowNodeId:'requirements'}));
  assert.equal(code,0,result.error?.message);
  assert.equal(result.data.run.status,'running');
  const workspace = await (await service.request('/api/runs/'+runId+'/workspace')).json();
  for (const {id,traceId} of deliveries) {
    const item = workspace.dispatches.find(d=>d.id===id);
    assert.equal(item.traceIds[0],traceId);
    assert.ok(item.attempts >= 2 || item.status==='queued' && item.continueRequested);
  }
});

test('invalid standalone Skill is rejected on the App API and CLI without replacing existing bindings', async t => {
  const service = await startHttpService(t, prepare, {fixtureBin});
  const write = writer(service, new Set());
  const route = '/api/runtime/marketplace';
  const path = service.fixture.plugin;
  const entry = {name:'contract-skill', description:'Local HTTP fixture', license:'MIT', kind:'skill', source:{type:'local', path:'.'}};
  await writeFile(join(path,'marketplace.json'), JSON.stringify({schemaVersion:1,entries:[entry]}));
  const {plugins:[installed]} = await write('POST', route, {path}, {}, 201);
  const agentRoute = '/api/agents/' + member;
  const {agent} = await (await service.request(agentRoute)).json();
  const extensionSelection = {pluginIds:[installed.id], mcpIds:[]};
  await write('PUT', '/api/agents/:id', {runtime:{profileId:agent.runtime.profileId,extensionSelection}}, {id:member});

  const cli = await connectFixtureCli(service);
  await writeFile(join(path,'SKILL.md'),'---\nname: contract-skill\ndescription: Invalid fixture\n');
  const response = await service.request(route, {method:'POST', body:JSON.stringify({path})});
  const {error} = await response.json();
  assert.equal(response.status,400);
  assert.match(error,/缺少结束分隔符/);
  const failure = await cli(['plugins','import','--file','-'],JSON.stringify({path}));
  assert.equal(failure.code,4);
  assert.equal(failure.result.error.message,error);
  const {plugins} = await (await service.request(route)).json();
  assert.deepEqual(plugins.map(plugin=>plugin.id),[installed.id]);
  const {agent:current} = await (await service.request(agentRoute)).json();
  assert.deepEqual(current.runtime.extensionSelection,extensionSelection);
});

/** Check directory creation, updates with previous bindings, and deletion with no surviving references. */
async function directoryWrites(write) {
  const workflow = {name: 'Contract workflow', nodes: [{title: 'Review'}]};
  for (const [collection, field, create, update] of [
    ['roles', 'role', {name: 'Contract role', prompt: 'Review input'}, {prompt: 'Updated prompt'}],
    ['workflow-templates', 'workflowTemplate', workflow, {...workflow, name: 'Edited workflow'}],
    ['agents', 'agent', {name: 'Contract employee'}, {description: 'Edited employee'}],
    ['teams', 'team', {name: 'Contract team', memberAgentIds: [member]}, {mission: 'Edited mission'}]
  ]) {
    const base = '/api/' + collection;
    const item = (await write('POST', base, create, {}, 201))[field];
    assert.equal((await write('PUT', base + '/:id', update, item))[field].id, item.id);
    await write('DELETE', base + '/:id', {}, item);
  }
}

/** Import a local Skill and a stdio MCP, exercising compatibility, discovery, edits and removal. */
async function extensionWrites(write, fixture) {
  const plugins = '/api/runtime/marketplace', mcps = '/api/runtime/mcp-marketplace';
  await write('POST', plugins + '/updates', {}, {}, 202);
  const source = await write('POST', plugins, {path: fixture.plugin}, {}, 201);
  const plugin = source.plugins[0];
  await write('POST', plugins + '/:id/compatibility', {}, plugin);
  await write('DELETE', plugins + '/:id', {}, plugin);
  const args = [resolve('scripts/marketplace-probe-mcp.mjs'), fixture.log, 'contract'];
  const content = JSON.stringify({mcpServers: {fixture: {command: process.execPath, args}}});
  const remote = await write('POST', mcps+'/import', {catalogId:'demo',catalogRevision:'a'.repeat(40)}, {}, 201);
  assert.equal(remote.name,'demo');
  await write('DELETE',mcps+'/:id',{},remote);
  const mcp = await write('POST', mcps, {name: 'Contract MCP', description: '', content}, {}, 201);
  await write('POST', mcps + '/:id/compatibility', {}, mcp);
  const discovery = await write('POST', mcps + '/:id/tools', {refresh: true}, mcp);
  assert.ok(discovery.tools.some(tool => tool.name === 'read_validation_code'));
  const edited = await write('PUT', mcps + '/:id', {description: 'Edited MCP'}, mcp);
  await write('DELETE', mcps + '/:id', {}, edited);
}

/** Drive draft, lifecycle and recovery commands against isolated tasks in their required states. */
async function taskWrites(write, f) {
  const tasks = '/api/tasks', runs = '/api/runs/:runId/';
  const {task} = await write('POST', tasks, taskInput, {}, 201);
  const draft = {taskId: task.id};
  const {project} = await write('POST', '/api/projects', {name: 'Release'}, {}, 201);
  await write('PUT', '/api/projects/:id', {name:'Renamed project'}, {id:project.id});
  await write('POST', '/api/project-tasks', {projectId:project.id,taskIds:[task.id]}, {});
  await write('PUT', tasks + '/:taskId', {objective: 'Updated objective'}, draft);
  for (const op of ['pin', 'unpin']) await write('POST', tasks + '/:taskId/' + op, {}, draft);
  for (const op of ['archive', 'unarchive']) await write('POST', tasks + '/:taskId/' + op, {}, {taskId: f.done});
  await write('DELETE', tasks + '/:taskId', {}, draft);
  const fresh = (await write('POST', tasks, taskInput, {}, 201)).task;
  const {run} = await write('POST', tasks + '/:taskId/run', {}, {taskId: fresh.id}, 202);
  await write('POST', runs + 'pause', {reason: 'Fixture pause'}, {runId: run.id});
  const held = {runId: f.paused};
  await write('PUT', runs + 'members', {memberAgentIds: [manager, member, 'agent_designer']}, held);
  await write('POST', runs + 'messages', {content: 'Queued fixture instruction'}, held, 201);
  await write('POST', runs + 'resume', {}, held, 202);
  await write('POST', runs + 'terminate', {reason: 'Fixture termination'}, {runId: run.id});
  await write('POST', runs + 'retry-now', {}, {runId: f.backoff}, 202);
  await write('POST', runs + 'retry-failed-node', {workflowNodeId: 'requirements'}, {runId: f.node}, 202);
  await write('POST', runs + 'retry-orchestration', {}, {runId: f.orchestration}, 202);
}

/** Exercise chats, queued messages, read receipts and retry of a pre-existing failed delivery. */
async function communicationWrites(write, f) {
  const chats = '/api/communications';
  const group = {kind: 'group', name: 'Contract group', memberAgentIds: [member]};
  const chatId = (await write('POST', chats, group)).conversation.id;
  const chat = {chatId};
  await write('PUT', chats + '/:chatId', {name: 'Renamed group'}, chat);
  const body = {content: 'Contract message', clientRequestId: 'contract-message'};
  const {message} = await write('POST', chats + '/:chatId/messages', body, chat, 202);
  await write('POST', chats + '/:chatId/read', {messageId: message.id}, chat);
  const alias = chats + '/:chatId/messages/:deliveryId/:operation(retry|cancel|events)';
  await write('POST', alias, {...body, clientRequestId: 'contract-alias'}, {...chat, deliveryId: 'fixture', operation: 'retry'}, 202);
  await write('POST', chats + '/:chatId/deliveries/:deliveryId/retry', {}, {chatId: f.chat, deliveryId: f.delivery}, 202);
  const removable = (await write('POST', chats, {...group, name: 'Removable group'})).conversation.id;
  await write('DELETE', chats + '/:chatId', {}, {chatId: removable});
}

test('every contracted write accepts a valid example through the production HTTP handler', {timeout: 90000}, async t => {
  const seen = new Set();
  const idle = await startHttpService(t);
  const maintenance = writer(idle, seen);
  const {workspaceRoot} = await (await idle.request('/api/settings/workspace')).json();
  await maintenance('PUT', '/api/settings/workspace', {workspaceRoot});
  await maintenance('POST', '/api/settings/storage/clean', {target: 'logs', olderThanDays: 30});
  const content = 'Weekly review';
  const memoryId = createHash('sha256').update(content.toLowerCase()).digest('hex');
  const service = await startHttpService(t, async paths => {
    // Seed a live row for idempotent saves and removal even on machines without the offline model.
    const files = createRunFiles({root: paths.runFilesRoot});
    const path = join(await files.employeeMemoryDirectory(member), 'memory.db');
    memoryStore(path).close();
    const db = new DatabaseSync(path);
    try {
      db.prepare("INSERT INTO memories(content_hash,content,tags,metadata,created_at,updated_at) VALUES(?,?,'scope:employee','{}',unixepoch(),unixepoch())").run(memoryId, content);
    } finally { db.close(); }
    return prepare(paths);
  }, {fixtureBin});
  const write = writer(service, seen);
  const chart = await write('POST', '/api/markdown/flowcharts', {blocks:[{language:'mermaid',code:'graph LR\nA --> B'}]});
  assert.equal(chart.flowcharts.length, 1);
  assert.ok(chart.flowcharts[0].ratio > 0);
  assert.equal((await (await service.request('/api/health')).json()).ok, true);
  const memoryPath = '/api/agents/:id/memories/:memoryId';
  assert.equal((await write('PUT', memoryPath, {content}, {id:member, memoryId})).unchanged, true);
  assert.equal((await write('DELETE', memoryPath, {}, {id:member, memoryId})).forgotten, true);
  const f = service.fixture;
  assert.equal((await write('POST','/api/runs/:runId/stop-execution',{traceId:f.taskTrace},{runId:f.stoppedRun})).stopped,false);
  assert.equal((await write('POST','/api/communications/:chatId/stop-discussion',{messageId:f.stopMessage},{chatId:f.stopChat})).rootMessageId,f.stopMessage);
  assert.equal((await write('POST','/api/communications/:chatId/stop-execution',{traceId:f.chatTrace},{chatId:f.stopChat})).stopped,false);
  await directoryWrites(write);
  await extensionWrites(write, service.fixture);
  const profiles = '/api/settings/runtime-profiles';
  const {profiles: slots} = await (await service.request(profiles)).json();
  const claude = slots.find(slot => slot.provider === 'claude-code');
  await write('PUT', profiles + '/:id', {enabled: true}, claude);
  assert.equal((await write('POST', profiles + '/:id/test', {}, claude)).ok, true);
  const codex = slots.find(slot=>slot.provider==='codex');
  const waitPhase = async phase=>{
    for(let i=0;i<100;i++){
      const state=await (await service.request(profiles+'/'+codex.id+'/update-status')).json();
      if(state.phase===phase) return state;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.fail('Missing phase '+phase);
  };
  assert.equal((await write('POST',profiles+'/:id/check-update',{},codex)).phase,'checking');
  assert.equal((await waitPhase('available')).latest,'1.1.0');
  assert.equal((await write('POST',profiles+'/:id/upgrade',{},codex)).phase,'updating');
  assert.equal((await waitPhase('updated')).current,'1.1.0');
  const runtimeCli = await connectFixtureCli(service);
  assert.equal((await runtimeCli(['runtimes','update-status','Codex'],'')).result.data.current,'1.1.0');
  assert.notEqual((await runtimeCli(['runtimes','upgrade','codex'],'')).code,0);
  assert.equal((await runtimeCli(['runtimes','check-update','codex'],'')).result.data.phase,'checking');
  await waitPhase('current');
  await write('PUT', '/api/settings/notifications' , {showNames: false});
  t.diagnostic('Directory, extension, Runtime, notification and storage writes passed');
  await taskWrites(write, service.fixture);
  await communicationWrites(write, service.fixture);
  const base = '/api/automations';
  const {automation} = await write('POST', base, {...taskInput, cron: '0 0 1 * *'}, {}, 201);
  const ids = {automationId: automation.id};
  await write('PUT', base + '/:automationId', {enabled: false}, ids);
  assert.equal((await write('POST', base + '/:automationId/trigger', {}, ids, 201)).trigger.outcome, 'started');
  await write('DELETE', base + '/:automationId', {}, ids);
  await write('POST', '/api/auth/login', service.credentials);
  await write('POST', '/api/auth/logout');
  const expected = routeManifest.filter(route => route.contract && !['GET', 'HEAD'].includes(route.method)).map(row => row.method + ' ' + row.path);
  assert.deepEqual([...seen].sort(), [...expected, 'POST /api/auth/login', 'POST /api/auth/logout'].sort());
  t.diagnostic('Successful writes matched ' + seen.size + ' routes including authentication and recovery');
});

test('project scope is shared by CLI, task form, persisted directory and batch moves', async t => {
  const service = await startHttpService(t, prepare, {fixtureBin});
  const cli = await connectFixtureCli(service);
  async function task(args, body) {
    const {code,result} = await cli(['tasks',...args,...(body ? ['--file','-'] : [])],JSON.stringify(body || {}));
    assert.equal(code,0,result.error?.message);
    return result.data;
  }
  const {project} = await task(['create-project'],{name:'Design'});
  assert.ok(['blue','violet','green','orange','red','gray'].includes(project.color));
  for (const args of [['create-project'],['update-project','--project',project.id]]) {
    const invalid = await cli(['tasks',...args,'--file','-'],JSON.stringify({name:'Invalid',color:'violet'}));
    assert.notEqual(invalid.code,0);
  }
  const {task:draft} = await task(['create','--project','Design'],taskInput);
  assert.equal(draft.projectId,project.id);
  assert.equal((await task(['get',draft.id])).projectId,project.id);
  assert.deepEqual((await task(['projects','--search','desi'])).projects.map(p=>p.id),[project.id]);
  const list = () => task(['list','--project',project.id]);
  assert.deepEqual((await list()).items.map(t=>t.id),[draft.id]);
  const {task:other} = await task(['create'],{...taskInput,newProject:{name:'Another'}});
  assert.ok(other.projectId);
  assert.notEqual(other.projectId,project.id);
  assert.equal((await task(['projects','--search','esign'])).projects[0].count,1);
  const rejected = await cli(['tasks','move','--project','Design','--file','-'], JSON.stringify({taskIds:[other.id,'unknown']}));
  assert.notEqual(rejected.code,0);
  assert.equal((await list()).items.length,1);
  await task(['move','--project','Design'],{taskIds:[other.id]});
  assert.equal((await list()).items.length,2);
  await task(['update-project','--project',project.id],{name:'Web',archived:true});
  await task(['update',draft.id],{title:'Edited'});
  await task(['move','--project','none'],{taskIds:[draft.id,other.id]});
  assert.equal((await list()).items.length,0);
  const denied = await cli(['tasks','move','--project','Web','--file','-'],JSON.stringify({taskIds:[draft.id]}));
  assert.notEqual(denied.code,0);
  const restored = await task(['update-project','--project','Web'],{archived:false});
  assert.equal(restored.project.color,project.color);
  await task(['update',draft.id,'--project','Web'],{});
  assert.equal((await list()).items[0].projectId,project.id);
  assert.ok((await task(['list','--project','none','--all'])).items.some(t=>t.id === other.id));
});

test('authenticated CLI resolves group addresses over HTTP and rejects an unknown name instead of broadcasting', async t => {
  const service = await startHttpService(t, prepare, {fixtureBin});
  const cli = await connectFixtureCli(service);
  const {result} = await cli(['communications','create','--file','-'], JSON.stringify({kind:'group',memberAgentIds:[member,'agent_engineer']}));
  const chat = result.data.conversation;
  const name = chat.members.find(row => row.id === member).name;
  const send = (content, clientRequestId, mentionAgentIds) => cli(['communications','message',chat.id,'--file','-'],
    JSON.stringify({content,clientRequestId,mentionAgentIds}));
  const text = '请@' + name + ' 核对';
  const first = await send(text,'typed-address');
  assert.deepEqual(first.result.data.message.mentionAgentIds,[member]);
  assert.equal((await send(text,'typed-address')).result.data.message.id,first.result.data.message.id);
  assert.notEqual((await send('@未知群员 核对','unknown-address')).code,0);
  assert.deepEqual((await send(text,'broadcast-address',[])).result.data.message.mentionAgentIds,[]);
  const history=(await cli(["communications","get",chat.id,"--page","1"],"")).result.data;
  assert.ok(history.messages.length >= 2 && history.messages.every(m=>Number.isInteger(m.sequence)));
  const broadcast=history.messages.find(m=>m.clientRequestId==="broadcast-address");
  assert.equal(history.deliveries.filter(d=>d.messageId===broadcast.id).length,2);
});

test('CLI upgrade requires confirmation and changes only the inspected npm installation',async t=>{
  const service = await startHttpService(t,prepare,{fixtureBin});
  const capabilities = async()=>JSON.parse(await readFile(join(dirname(service.fixture.plugin),'runtime-capabilities.json'),'utf8')).codex;
  const cli = await connectFixtureCli(service);
  const invoke = (...args)=>cli(['runtimes',...args],'');
  const waitFor = async phase=>{
    for(let n=0;n<100;n++){
      const {code,result} = await invoke('update-status','runtime_codex');
      assert.equal(code,0);
      if(result.data.phase===phase) return result.data;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.fail('Missing CLI phase '+phase);
  };
  assert.equal((await invoke('check-update','Codex')).result.data.phase,'checking');
  const initial = await waitFor('available');
  assert.equal(initial.current,'1.0.0');
  assert.ok(initial.checkedAt > 0);
  for (const enabled of [false,true]) {
    const response=await service.request('/api/settings/runtime-profiles/runtime_codex',{method:'PUT',body:JSON.stringify({enabled})});
    assert.equal(response.status,200);
  }
  assert.ok((await waitFor('available')).checkedAt > initial.checkedAt);
  assert.equal((await capabilities()).capabilities.skipHostSkillDiscovery,false);
  assert.notEqual((await invoke('upgrade','codex')).code,0);
  assert.equal((await invoke('upgrade','codex','--yes')).result.data.phase,'updating');
  assert.equal((await waitFor('updated')).current,'1.1.0');
  const upgraded=await capabilities();
  assert.equal(upgraded.version,'1.1.0');
  assert.equal(upgraded.capabilities.skipHostSkillDiscovery,true);
});

for(const binary of ['1.0.0','disabled','invalid']){
  test('Runtime rejects a new npm manifest with binary '+binary,async t=>{
    const service=await startHttpService(t,paths=>prepare(paths,binary),{fixtureBin});
    const base='/api/settings/runtime-profiles/runtime_codex/';
    async function perform(action) {
      const response=await service.request(base+action,{method:'POST',body:'{}'});
      assert.equal(response.status,200);
      const deadline=Date.now()+10000;
      while(Date.now()<deadline){
        const state=await (await service.request(base+'update-status')).json();
        if(!['checking','updating'].includes(state.phase)) return state;
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      assert.fail('No result for '+action);
    }
    assert.equal((await perform('check-update')).phase,'available');
    const result=await perform('upgrade');
    assert.equal(result.phase,'update_failed');
    assert.equal(result.reason,'verify');
    assert.equal(result.current,binary==='1.0.0'?'1.0.0':null);
    assert.equal(result.canUpdate,false);
  });
}
