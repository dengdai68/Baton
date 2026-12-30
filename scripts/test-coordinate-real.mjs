// Explicit opt-in. The provider's own CLI uses the operator's existing login.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RUNTIME_PROVIDERS} from '../client/runtime-providers.mjs';

const provider = process.argv[2];
if (process.env.BATON_COORDINATE_REAL !== '1' || !Object.hasOwn(RUNTIME_PROVIDERS,provider)) {
  throw new Error('Use BATON_COORDINATE_REAL=1 node scripts/test-coordinate-real.mjs <provider> to run a real task');
}
const command = RUNTIME_PROVIDERS[provider].command;
const version = execFileSync(command,['--version'],{encoding:'utf8'}).trim().split('\n')[0];
const base = await realpath(await mkdtemp(join(tmpdir(),'baton-coordinate-real-')));
let store, timer;
try {
  const data = join(base,'data');
  process.env.BATON_DESKTOP_DATA_ROOT = data;
  process.env.BATON_RUNTIME_CONFIG_ROOT = join(base,'runtime');
  process.env.BATON_LOG_DIR = join(base,'logs');
  const {createStore} = await import('../server/store.mjs');
  const {executeRun,terminateRun} = await import('../server/orchestrator.mjs');
  const {runRuntime} = await import('../server/runtime/local-cli.mjs');
  store = createStore({databasePath:join(base,'state.sqlite'),configurationDirectory:data,workspaceRoot:join(base,'work')});
  const profile = store.listRuntimeProfiles().find(p=>p.provider===provider);
  const runtime = {profileId:profile.id,...(process.argv[3]?{modelOverride:process.argv[3]}:{})};
  const worker = store.createAgent({
    name:'验证员',runtime,
    systemPrompt:'只用文字回答 6 乘 7 的结果，不操作任何文件。完成后在正文用点名标签点回发起人，最终正文带点名标签和结果。'
  });
  const manager = store.createAgent({
    name:'经理',kind:'manager',runtime,
    systemPrompt:'首轮将唯一节点 verify 派给验证员，收到成功交接后直接提交验收。不要操作文件。'
  });
  const workflow = store.createWorkflowTemplate({name:'协调验证',nodes:[{
    id:'verify',title:'验证',staffingGuidance:worker.name,deliverable:'文字结果',artifactPaths:[],dependsOn:[]
  }]});
  const task = store.createTask({
    title:'MCP 协调验证',managerAgentId:manager.id,memberAgentIds:[manager.id,worker.id],workflowTemplateId:workflow.id,
    objective:'经理必须在正文用点名标签将 6 乘 7 派给验证员，收到 42 后调用 coordinate submit 提交验收。只做文字验证，不操作文件，不使用外部工具。'
  });
  const run = store.createRun(task.id);
  timer = setTimeout(()=>terminateRun(store,run.id,'MCP 协调验证超时'), 6 * 60_000);
  await executeRun(store,run.id,{
    runFilesRoot:join(base,'records'),
    invoke:async input=>{
      assert.ok(input.historyMcp.servers.baton_task);
      assert.ok(!input.historyMcp.servers.baton_team);
      assert.equal(input.outputSchema,undefined);
      return runRuntime({...input,idleTimeoutMs:150000,apiRetryTimeoutMs:15000});
    }
  });
  const {run:current,traces,messages}=store.getRunWorkspace(run.id);
  const managers=traces.filter(trace=>trace.agentId===run.manager.id);
  if(current.status!=="awaiting_acceptance") console.error(traces.map(t=>[t.status,t.error?.slice?.(0,140)]),store.listDispatches(run.id).map(d=>[d.purpose,d.status,d.error?.slice?.(0,140)]));
  assert.equal(current.status,'awaiting_acceptance');
  assert.ok(messages.some(m=>m.kind==='handoff' && m.sender.id===run.manager.id && m.recipient.id===worker.id));
  for (const [sender,target] of [[run.manager.id,worker.id],[worker.id,run.manager.id]]) {
    assert.ok(messages.some(m=>m.sender.id===sender && m.recipient.id===target && m.content.includes('<mention:'+target+'/>') && (sender!==worker.id || m.content.includes('42'))));
  }
  assert.ok(managers.length>=2 && managers[0].providerSessionId);
  assert.equal(managers.at(-1).sessionMode,'resume');
  assert.equal(managers.at(-1).providerSessionId,managers[0].providerSessionId);
  assert.equal(current.acceptanceRequest.traceId,managers.at(-1).id);
  assert.ok(current.acceptanceReport);
  const {createCommunicationService} = await import('../server/communication.mjs');
  const asker = store.createAgent({name:'提问员',runtime,systemPrompt:'收到用户要求后向验证员询问 6 乘 7，只使用正文点名标签。收到结果后直接告诉用户，不再点名。'});
  const group = store.openCommunication({kind:'group',name:'点名验证',memberAgentIds:[asker.id,worker.id]});
  store.sendCommunication(group.id,{content:'请询问验证员 6 乘 7 的结果，得到答复后告诉我。',mentionAgentIds:[asker.id],clientRequestId:'test-group-send'});
  await createCommunicationService(store,{root:join(base,'communications')}).kick(group.id);
  const chat = store.getCommunication(group.id);
  assert.equal(chat.deliveries.length,3);
  for (const [index,target] of [[1,worker.id],[2,asker.id]]) {
    assert.deepEqual(chat.messages[index].mentionAgentIds,[target]);
    assert.ok(chat.messages[index].content.includes('<mention:'+target+'/>'));
  }
  assert.deepEqual(chat.messages.at(-1).mentionAgentIds,[]);
  assert.match(chat.messages.at(-1).content,/42/);
  console.log('PASS',provider,version,'mention tags, explicit worker return, manager resume, acceptance and group round trip');
} finally {
  clearTimeout(timer);
  store?.close();
  await rm(base,{recursive:true,force:true});
}
