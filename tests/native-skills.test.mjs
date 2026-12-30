import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,copyFile,chmod,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareSessionInput} from '../server/prompts.mjs';
import {runtimeAuthenticationFailure,runCodexCli,RuntimeSessionMissingError,RuntimeCancelledError} from '../server/runtime/local-cli.mjs';
import {loadTemplates} from '../server/prompt-templates/index.mjs';
import {runCodexAppServer,nativeItem} from '../server/runtime/codex-app-server.mjs';
import {hasActiveExecution,terminateExecution} from '../server/runtime/registry.mjs';

async function fixture(t,mode='success') {
  const root=await realpath(await mkdtemp(join(tmpdir(),'af-native-unit-')));t.after(()=>rm(root,{recursive:true,force:true}));
  const executable=join(root,'codex.mjs'),capture=join(root,'requests.jsonl');
  await copyFile(new URL('./codex-cli-fixture.mjs',import.meta.url),executable);await chmod(executable,0o700);
  await writeFile(join(root,'mode'),mode);await writeFile(join(root,'SKILL.md'),'# Selected');
  const input={runtime:{executable,skillPaths:[join(root,'SKILL.md')]},workspacePath:root,traceDirectory:root,finalPath:join(root,'final.json'),runId:root,systemPrompt:'PERSONA_ONLY',prompt:'USER_ONLY',idleTimeoutMs:10000,onEvent:async()=>{}};
  const options={args:['app-server'],authenticationFailure:runtimeAuthenticationFailure,normalizeEvent:e=>e,cancelledError:m=>Object.assign(new Error(m),{name:'RuntimeCancelledError'}),missingSessionError:m=>Object.assign(new Error(m),{name:'RuntimeSessionMissingError'})};
  return {root,input,options,capture,invoke:(patch={})=>runCodexAppServer({...input,...patch},options)};
}

test('native selected skills use extra roots and per-thread enablement, never prompt path injection',async t=>{
  const f=await fixture(t),result=await f.invoke({outputSchema:{type:'object'}});
  assert.equal(JSON.parse(result.finalText).ok,true);
  const requests=(await readFile(f.capture,'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(requests.find(r=>r.method==='skills/extraRoots/set').params.extraRoots,[f.root]);
  const thread=requests.find(r=>r.method==='thread/start');
  assert.deepEqual(thread.params.config['skills.config'],[{path:join(f.root,'SKILL.md'),enabled:true},{path:'/ambient/SKILL.md',enabled:false}]);
  assert.equal(thread.params.developerInstructions,'PERSONA_ONLY');
  const turn=requests.find(r=>r.method==='turn/start');assert.deepEqual(turn.params.input,[{type:'text',text:'USER_ONLY'}]);
  assert.deepEqual(turn.params.outputSchema,{type:'object'});assert.equal(hasActiveExecution(f.input.runId),false);
});

const sessionId='0199a213-81c0-7800-8aa1-bbab2a035a53';
const records=async f=>(await readFile(f.capture,'utf8')).trim().split('\n').map(JSON.parse);
const providerSpawns=rows=>rows.filter(r=>r.phase==='spawn' && (r.args.includes('exec') || r.args.includes('app-server')));

function resumeInput(f,session,skills=false) {
  return prepareSessionInput({...f.input,runtime:{...f.input.runtime,provider:'codex',profile:'test-profile',skillPaths:skills?f.input.runtime.skillPaths:[]},
    systemPrompt:'PERSONA_ONLY\n\n'+loadTemplates('direct')('tools',{memoryEnabled:false}),historyMcp:{servers:{baton_platform:{command:'node',args:['fixture-history'],env:{}}}},session});
}
for(const [label,resume,receipt,skills,sync] of [
  ['changed',true,'old',false,true],['missing receipt',true,undefined,false,true],
  ['same receipt',true,'current',false,false],['new',false,undefined,false,false],['selected Skill',true,'old',true,true]
])test(`Codex ${label} preserves business input and uses the expected native transport`,async t=>{
  const f=await fixture(t),input=resumeInput(f,{sessionId,resume,instructionsSha:receipt},skills),events=[];
  input.deliveryDirectory=join(f.root,'task-deliverables');
  if(receipt==='current')input.session.instructionsSha=input.instructionsSha;
  // Resume after a known exec receipt. App Server still counts only this turn's last samples.
  input.session.usageBaseline = {inputTokens:3,cachedInputTokens:1,cacheWriteInputTokens:0,outputTokens:2,reasoningOutputTokens:0};
  let usage;
  await runCodexCli({...input,onUsage:value => { usage = value; },onEvent:async event=>{
    events.push(event);
    if(event.providerEventType==='instructions.synced'){
      assert.equal(hasActiveExecution(input.runId),false);
      assert.equal(providerSpawns(await records(f)).length,1,'本轮进程须在同步事件之后启动');
    }
  }});
  const counts = skills ? {inputTokens:16,cachedInputTokens:5,cacheWriteInputTokens:null,outputTokens:10,reasoningOutputTokens:2}
    : {inputTokens:resume ? 10 : 13,cachedInputTokens:resume ? 3 : 4,cacheWriteInputTokens:2,outputTokens:resume ? 3 : 5,reasoningOutputTokens:1};
  assert.deepEqual(usage,{provider:'codex',model:null,...counts,costUsd:null,costSource:'unavailable'});
  t.diagnostic(`Codex ${skills ? 'app-server' : 'exec'} reported ${usage.inputTokens} input, ${usage.outputTokens} output, no cost`);
  const rows=await records(f),calls=providerSpawns(rows),turn=calls.at(-1);
  assert.equal(turn.traceOutput,input.deliveryDirectory);
  assert.deepEqual(calls.map(r=>r.args.includes('exec')?'exec':'app-server'),[...(sync?['app-server']:[]),skills?'app-server':'exec']);
  assert.deepEqual(events.filter(e=>e.providerEventType==='instructions.synced'),sync?[{providerEventType:'instructions.synced',message:'已向 Codex 原生会话写入更新后的应用指令。',data:{auditVersion:2,presentation:'system'}}]:[]);
  if(sync){
    const [writer]=calls,rpc=rows.filter(r=>r.pid===writer.pid && r.method);
    assert.deepEqual(rpc.map(r=>r.method),['initialize','initialized','thread/resume','thread/inject_items']);
    assert.deepEqual(rpc[0].params,{clientInfo:{name:'baton',title:'Baton',version:'1.0.0'},capabilities:{experimentalApi:true}});
    assert.deepEqual(rpc[2].params,{threadId:sessionId,cwd:f.root,approvalPolicy:'never',sandbox:'danger-full-access',excludeTurns:true});
    const text=`应用指令已更新：以下是本轮起生效的完整应用指令，替代此前所有版本（包括成员目录）。\n<应用指令>\n${input.systemPrompt}\n</应用指令>`;
    assert.deepEqual(rpc[3].params,{threadId:sessionId,items:[{type:'message',role:'developer',content:[{type:'input_text',text}]}]});
    const end=rows.findIndex(r=>r.pid===writer.pid && r.phase==='stdin-closed'),exit=rows.findIndex(r=>r.pid===writer.pid && r.phase==='exit' && r.code===0);
    assert.ok(end>rows.indexOf(rpc[3]) && exit>end && exit<rows.indexOf(turn));
    assert.ok(!writer.args.includes('--dangerously-bypass-hook-trust') && !turn.args.includes('--dangerously-bypass-hook-trust'));
    assert.equal(writer.traceOutput,turn.traceOutput);assert.equal(writer.cwd,turn.cwd);
    for(const arg of ['test-profile','mcp_servers.ambient.enabled=false','mcp_servers.baton_platform.required=false','features.plugins=false'])assert.ok(writer.args.includes(arg) && turn.args.includes(arg));
    if(skills)assert.deepEqual(writer.args,turn.args);
    t.diagnostic(`developer 写入一次 → stdin 关闭 → 同步进程退出 0 → ${skills?'Skill app-server':'exec resume'}`);
  }
  if(skills){
    const rpc=rows.filter(r=>r.pid===turn.pid);
    const resume=rpc.find(r=>r.method==='thread/resume').params;
    assert.equal(resume.threadId,sessionId);assert.equal(resume.excludeTurns,true);assert.equal(resume.developerInstructions,input.systemPrompt);
    assert.ok(!rpc.some(r=>r.method==='thread/start'));
    assert.deepEqual(rpc.find(r=>r.method==='turn/start').params.input,[{type:'text',text:'USER_ONLY'}]);
  }else{
    assert.equal(turn.args.includes('resume'),resume);
    if(resume)assert.equal(turn.args[turn.args.indexOf('resume')+1],sessionId);
    assert.equal(turn.args.at(-1),'USER_ONLY');
  }
  assert.equal(hasActiveExecution(input.runId),false);
  t.diagnostic(`${label}：本轮业务输入逐字一致，系统同步事件 ${Number(sync)} 条`);
});

for(const [mode,expected,instructionSyncTimeoutMs] of [
  ['missing-session',RuntimeSessionMissingError],['inject-error',/无法向 Codex 原生会话同步更新后的应用指令：.*Method not found/],
  ['exit-error',/无法向 Codex 原生会话同步更新后的应用指令：.*17/],['inject-interactive',/无法向 Codex 原生会话同步更新后的应用指令：.*交互式处理/],
  ['stuck-exit',/无法向 Codex 原生会话同步更新后的应用指令：.*超过等待时间/,300]
])test(`Codex sync failure (${mode}) releases ownership before rejecting and never starts a turn`,async t=>{
  const f=await fixture(t,mode),events=[];
  await assert.rejects(runCodexCli({...resumeInput(f,{sessionId,resume:true}),instructionSyncTimeoutMs,onEvent:async e=>events.push(e)}),expected);
  const rows=await records(f),calls=providerSpawns(rows);
  assert.equal(calls.length,1);assert.ok(calls[0].args.includes('app-server'));assert.deepEqual(events,[]);
  assert.equal(hasActiveExecution(f.input.runId),false);
  assert.throws(()=>process.kill(calls[0].pid,0),{code:'ESRCH'});
  assert.ok(!rows.some(r=>r.method==='turn/start'));
  assert.equal(rows.filter(r=>r.method==='thread/inject_items').length,mode==='missing-session'?0:1);
  if(mode==='stuck-exit')assert.ok(rows.some(r=>r.phase==='SIGTERM'));
  t.diagnostic(`${mode}：同步进程已退出，本轮进程和同步事件均为 0`);
});

test('Codex sync honors admission and cancellation by member execution key',async t=>{
  const f=await fixture(t,'inject-hang'),input={...resumeInput(f,{sessionId,resume:true}),executionKey:f.root+':member'};
  await assert.rejects(runCodexCli({...input,canStart:()=>false}),RuntimeCancelledError);
  assert.deepEqual(providerSpawns(await records(f)),[]);
  const pending=runCodexCli(input),rejected=assert.rejects(pending,RuntimeCancelledError);
  const deadline=Date.now()+5000;
  while(!(await records(f)).some(r=>r.method==='thread/inject_items')){
    assert.ok(Date.now()<deadline,'fixture did not reach injection');await new Promise(done=>setTimeout(done,15));
  }
  assert.ok(hasActiveExecution(input.executionKey));assert.ok(terminateExecution(input.runId,'stop sync'));
  await rejected;assert.equal(hasActiveExecution(input.executionKey),false);
  const calls=providerSpawns(await records(f));assert.equal(calls.length,1);assert.throws(()=>process.kill(calls[0].pid,0),{code:'ESRCH'});
  t.diagnostic('启动许可拒绝时无同步进程，已启动的成员同步进程可按 Run 分组终止');
});

test('employees sharing a cwd have independent native roots and enablement',async t=>{
  const a=await fixture(t),b=await fixture(t);
  await Promise.all([a.invoke(),b.invoke({workspacePath:a.root})]);
  for(const f of [a,b]){
    const requests=(await readFile(f.capture,'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(requests.find(r=>r.method==='skills/extraRoots/set').params.extraRoots,[f.root]);
    const enabled=requests.find(r=>r.method==='thread/start').params.config['skills.config'].filter(row=>row.enabled);
    assert.deepEqual(enabled,[{path:join(f.root,'SKILL.md'),enabled:true}]);
  }
});

test('selected Hook trust is explicitly passed to the native thread, not assumed from root flags',async t=>{
  const f=await fixture(t);
  await runCodexAppServer(f.input,{...f.options,args:['--dangerously-bypass-hook-trust','app-server']});
  const requests=(await readFile(f.capture,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(requests.find(r=>r.method==='thread/start').params.config.bypass_hook_trust,true);
});

for(const [mode,pattern] of [['missing',/未被 Codex 原生发现/],['mismatch',/会话 ID/],['failure',/original failure/],['missing-session',/未找到指定会话/],['request',/需要交互式处理/],['retry',/连续重试/]]) {
  test(`native ${mode} fails honestly and releases its execution slot`,async t=>{
    const f=await fixture(t,mode);
    await assert.rejects(f.invoke({apiRetryTimeoutMs:50,...(['mismatch','missing-session'].includes(mode)?{session:{resume:true,sessionId:'0199a213-81c0-7800-8aa1-bbab2a035a53'}}:{})}),pattern);
    assert.equal(hasActiveExecution(f.input.runId),false);
  });
}

test('Codex app-server retry replaces idle timeout until the one-hour boundary',async t=>{
  const f=await fixture(t,'retry');
  t.mock.timers.enable({apis:['setTimeout']});
  let observed=false;
  await assert.rejects(f.invoke({idleTimeoutMs:undefined,onEvent:async event=>{
    if (!event.willRetry) return;
    observed=true;
    t.mock.timers.tick(3_600_000);
  }}),/连续重试超过 3600 秒/);
  assert.ok(observed);
  assert.equal(hasActiveExecution(f.input.runId),false);
});

test('native cancellation and idle timeout stop the owned process and release its slot',async t=>{
  for(const cancel of [false,true]){
    const f=await fixture(t,'hang');const result=f.invoke({idleTimeoutMs:cancel?2000:70});
    if(cancel)setTimeout(()=>terminateExecution(f.input.runId,'stop probe'),100);
    await assert.rejects(result,cancel?/stop probe/:/超过等待时间/);assert.equal(hasActiveExecution(f.input.runId),false);
  }
});

test('native items preserve public command/file/MCP bodies and distinct call IDs',()=>{
  const a=nativeItem({id:'a',type:'commandExecution',command:'node test.mjs',aggregatedOutput:'done',exitCode:0});
  assert.equal(a.type,'command_execution');assert.equal(a.aggregated_output,'done');assert.equal(a.exit_code,0);
  const b=nativeItem({id:'b',type:'mcpToolCall',server:'history',tool:'list_sessions',arguments:{},result:{items:[]}});
  assert.equal(b.tool,'mcp__history__list_sessions');assert.equal(b.id,'b');
  assert.equal(nativeItem({type:'reasoning',summary:['public'],content:['summary']}).text,'public');
  assert.equal(nativeItem({type:'unknown'}),null);
});

test('native app-server exits pre-thread authentication retries without creating a session',async t=>{const f=await fixture(t,'unauthenticated');await assert.rejects(f.invoke(),/401.*not logged in/);assert.equal(hasActiveExecution(f.input.runId),false);const requests=await readFile(f.capture,'utf8');assert.doesNotMatch(requests,/thread\/start|thread\/resume/);});
