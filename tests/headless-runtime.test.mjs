import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HEADLESS_RUNTIME_IDS,RUNTIME_PROVIDERS} from '../client/runtime-providers.mjs';
import {buildConsoleEntries, classifyEvent} from '../client/console-projections.mjs';
import {runPortableCli,portableEvents} from '../server/runtime/portable-cli.mjs';
import {executionContent,separateRuntimeSession,runRuntime} from '../server/runtime/local-cli.mjs';
import {runtimeModelCatalog} from '../server/runtime/model-catalog.mjs';

const id='d9dc0a49-7eee-4cab-9eef-78bac32ec1de';
function frames(provider) {
  switch(provider) {
    case 'antigravity': return [
      {event:'init',conversation_id:id},
      {event:'step_update',step_update:{step_index:1,step_type:'tool',state:'DONE',tool_name:'read',tool_info:{parameters:{path:'file'},output:'data'}}},
      {event:'step_update',step_update:{step_index:2,step_type:'agent_response',text_delta:'ok'}},
      {event:'result',result:{status:'SUCCESS',response:'ok',conversation_id:id}}
    ];
    case 'muse':return [
      ['runtime.command.accepted',{}],['run.output.delta',{text:'o'}],['run.terminal.completed',{text:'ok'}]
    ].map(([payload_type,payload])=>({stream:{kind:'session',id},payload_type,payload}));
    case 'trae':return [
      {type:'thread.started',thread_id:id},
      {type:'item.started',item:{id:'1',type:'command_execution',command:'pwd'}},
      {type:'item.completed',item:{id:'1',type:'command_execution',aggregated_output:'dir',exit_code:0}},
      {type:'item.completed',item:{type:'agent_message',text:'ok'}},{type:'turn.completed'}
    ];
    default:return [
      {type:'system',subtype:'init',session_id:id},
      {type:'assistant',message:{content:[{type:'tool_use',id:'call',name:'read',input:{}}]}},
      {type:'user',message:{content:[{type:'tool_result',tool_use_id:'call',content:'data'}]}},
      {type:'assistant',message:{content:[{type:'text',text:'ok'}]}},
      {type:'result',session_id:id,subtype:'success',result:'ok'}
    ];
  }
}
for(const provider of HEADLESS_RUNTIME_IDS) {
  test(provider+' binds the native turn, pairs tools, omits protocol frames and rejects incomplete or foreign sessions',()=>{
    const events=sessionId=>portableEvents(provider,{session:{sessionId,resume:true},content:executionContent});
    const parser=events(id), input=frames(provider);
    const visible=input.flatMap(parser.normalize).filter(Boolean).map(event=>{
      const {auditEvent,content}=separateRuntimeSession(event);
      return {...auditEvent,type:'runtime.event',data:{...auditEvent.data,providerEventType:auditEvent.providerEventType,contentRef:content?{}:null}};
    });
    assert.equal(parser.getFinal(),'ok');
    const rows=buildConsoleEntries(visible);
    assert.deepEqual(rows.map(row=>classifyEvent(row.event)),provider==='muse'?['output']:['tool','output']);
    if(provider!=='muse')assert.ok(rows[0].result);
    const partial=events(id);input.slice(0,-1).forEach(partial.normalize);
    assert.throws(()=>partial.getFinal(),/完成/);
    assert.throws(()=>events('wrong_id_12345').normalize(input[0]),/不一致/);
  });

  test(provider+' uses exact resume, scoped MCP, caller model and a real native catalog command',async t=>{
    const root=await mkdtemp(join(tmpdir(),'baton-headless-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const command=RUNTIME_PROVIDERS[provider].command;
    const catalog=await runtimeModelCatalog({provider},{run:async (cmd,args)=>{
      assert.equal(cmd,command);assert.match(args.join(' '),/models/);
      return {stdout:provider==='trae'?'[{"id":"test-1"}]':'test-1\n'};
    }});
    assert.equal(catalog.models[0].id,'test-1');
    if(provider==='antigravity'){
      await mkdir(join(root,'.gemini'));
      await writeFile(join(root,'.gemini/antigravity-unified-session'),'');
    }
    let file;
    const result=await runPortableCli({
      runtime:{provider,model:'test-1'},traceDirectory:root,workspacePath:root,environment:{HOME:root},
      historyMcp:{servers:{baton_task:{command:'node',args:['adapter'],env:{TEST:'1'}}}},
      systemPrompt:'instructions',prompt:'question',session:{sessionId:id,resume:true}
    },{content:executionContent,async execute({command:cmd,args,env,normalizeEvent,getFinal}) {
      assert.equal(cmd,command);assert.ok(args.includes(id));assert.ok(args.includes('test-1'));
      if(provider==='grok')file=join(env.GROK_HOME,'config.toml');
      if(provider==='antigravity'){
        file=join(env.HOME,'.gemini/config/mcp_config.json');
        assert.equal(await realpath(join(env.HOME,'.gemini/antigravity-unified-session')),await realpath(join(root,'.gemini/antigravity-unified-session')));
        assert.deepEqual(JSON.parse(args[args.indexOf('--settings')+1]),{permissions:{allow:['mcp(baton_task/*)']}});
      }
      if(provider==='qoder')file=args[args.indexOf('--mcp-config')+1];
      const config=file?await readFile(file,'utf8'):args.join(' ');
      assert.match(config,/baton_task/);assert.match(config,/adapter/);
      if(provider==='muse'){
        const server=JSON.parse(args.find(arg=>arg.startsWith('mcpServers.baton_task=')).split('=')[1]);
        assert.equal(server.env.TEST,'${BATON_MUSE_ENV_0}');
        assert.equal(env.BATON_MUSE_ENV_0,'1');
      }
      frames(provider).forEach(normalizeEvent);
      return getFinal();
    }});
    assert.equal(result,'ok');
    if(file)await assert.rejects(stat(file),{code:'ENOENT'});
  });
}

test('Grok retains native state across calls but isolates different members and deletes MCP configuration',async t=>{
  const root=await mkdtemp(join(tmpdir(),'baton-grok-state-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const homes=[];
  for(const runtimeMemberId of ['a','a','b']){
    await runPortableCli({runtime:{provider:'grok'},runId:'one',runtimeMemberId,workspacePath:root,traceDirectory:root,
      prompt:'test',environment:{HOME:root},session:{sessionId:id,resume:homes.length===1}},
      {content:executionContent,execute:async({env})=>{
        homes.push(env.GROK_HOME);
        const file=join(env.GROK_HOME,'agent-host','saved');
        if(homes.length===1)await writeFile(file,'saved');
        else if(runtimeMemberId==='a')assert.equal(await readFile(file,'utf8'),'saved');
        else await assert.rejects(stat(file),{code:'ENOENT'});
      }});
  }
  for(const home of homes)await assert.rejects(stat(home),{code:'ENOENT'});
});

test('Grok pairs named function calls with failures and folds thinking deltas',()=>{
  const parser=portableEvents('grok',{content:executionContent});
  const fn={name:'use_tool',arguments:JSON.stringify({tool_name:'baton_conversation__list_sessions',tool_input:{limit:1}})};
  const rows=[
    ...['a','b'].map(text=>({type:'thinking',subtype:'delta',text})),
    {type:'thinking',subtype:'completed'},
    {type:'tool_call',subtype:'started',call_id:'c',tool_call:{function:fn}},
    {type:'tool_call',subtype:'completed',call_id:'c',tool_call:{function:{...fn,result:{error:'failed'}}}}
  ].flatMap(parser.normalize);
  assert.deepEqual(rows.map(r=>r.data.presentation),['thinking','tool','tool_result']);
  assert.equal(rows[1].data.toolName,'baton_conversation__list_sessions');
  assert.equal(rows[2].data.status,'failed');
});

test('native compound IDs and alternate OpenCode IDs pair one MCP request with its actual result',()=>{
  const call_id='call-a\ncall-b';
  for(const [provider,frames] of [
    ['grok',['started','completed'].map(subtype=>({type:'tool_call',subtype,call_id,tool_call:{function:{name:'list_sessions',arguments:'{}',result:{success:true}}}}))],
    ['cursor',['started','completed'].map(subtype=>({type:'tool_call',subtype,call_id,tool_call:{mcpToolCall:{args:{name:'list_sessions',args:{}},result:{success:true}}}}))],
    ['opencode',[{type:'tool_use',part:{id:'native-id',tool:'list_sessions',state:{status:'completed',output:'ok'}}}]],
    ['qwen',[{type:'assistant',message:{content:[{type:'tool_use',id:'q',name:'tool_call',input:{name:'list_sessions',arguments:{}}}]}},
      {type:'user',message:{content:[{type:'tool_result',tool_use_id:'q',content:'ok'}]}}]]
  ]){
    const parser=portableEvents(provider,{content:executionContent});
    const events=frames.flatMap(parser.normalize).map(event=>{
      const {auditEvent}=separateRuntimeSession(event);
      return {...auditEvent,type:'runtime.event'};
    });
    const rows=buildConsoleEntries(events);
    assert.equal(rows.length,1,provider);
    assert.equal(rows[0].event.data.toolName,'list_sessions',provider);
    assert.ok(rows[0].event.data.toolUseId,provider);
    assert.equal(rows[0].result?.data.status,'completed',provider);
  }
});

test('Qoder pricing refusals and Antigravity approvals never masquerade as answers',()=>{
  const q=portableEvents('qoder',{content:executionContent});
  const detail='inference.remoteChat.stream failed (403): {"pricingUrl":"https://qoder.com/pricing?client=qoder"}';
  assert.deepEqual(q.normalize({type:'assistant',message:{content:[{type:'text',text:detail}]}}),[]);
  q.normalize({type:'result',is_error:true,subtype:'error_during_execution',errors:[detail]});
  assert.match(q.getTerminalFailure(),/403.*套餐/);
  const a=portableEvents('antigravity',{content:executionContent});
  a.normalize({event:'result',result:{status:'SUCCESS',response:'',denied_actions:[{action:'mcp'}]}});
  assert.match(a.getTerminalFailure(),/权限/);
});

test('diagnostic stderr and normal lifecycle events cannot bury console content or a real failure',()=>{
  const event=(kind,providerEventType)=>({type:'runtime.event',data:{providerEventType,batonTrace:{version:1,kind},contentRef:{}}});
  const rows=buildConsoleEntries([
    ...Array.from({length:100},()=>event('runtime_error','stderr')),
    event('runtime_status','dsh.turn.end'),event('runtime_session','thread.started'),
    event('runtime_thinking','assistant'),event('runtime_output','assistant'),event('runtime_error','error'),
    {type:'node.completed'}, {type:'communication.failed'}
  ]);
  assert.deepEqual(rows.map(r=>classifyEvent(r.event)),['thinking','output','error','error']);
});

test('a headless CLI reporting login on two channels yields one actionable failure',async t=>{
  const root=await mkdtemp(join(tmpdir(),'baton-login-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const executable=join(root,'agy'), events=[];
  await writeFile(executable,`#!/usr/bin/env node
console.log(JSON.stringify({event:'result',result:{status:'ERROR',error:'authentication failed or timed out'}}));
console.error('Error: authentication required.');
process.exitCode=1;`,{mode:0o700});
  await assert.rejects(runRuntime({
    runtime:{provider:'antigravity',executable},workspacePath:root,traceDirectory:root,
    runId:id,prompt:'login test',environment:{...process.env,HOME:root},onEvent:async event=>events.push(event)
  }),/agy login/);
  assert.equal(events.filter(event=>event.data.presentation==='error').length,0);
});

test('Antigravity joins text deltas within a step without crossing tools, sessions or response boundaries',()=>{
  const p=portableEvents('antigravity',{content:executionContent});
  const step=(step_index,text_delta,conversation_id=id)=>({event:'step_update',step_update:{step_type:'agent_response',step_index,text_delta,conversation_id}});
  const events=[
    {event:'init',conversation_id:id},
    step(0,'[文件]('),step(0,'ignored','other'),step(0,'file:///tmp/a.md)'),
    {event:'step_update',step_update:{step_type:'tool',step_index:1,state:'DONE',tool_name:'read_file',tool_info:{output:'ok'}}},
    step(2,'已'),step(2,'读取'),step(3,'结论'),step(3,'如下。'),
    {event:'result',result:{status:'SUCCESS',conversation_id:id,response:'完整交付'}}
  ].flatMap(e=>p.normalize(e)).filter(Boolean);
  assert.deepEqual(events.map(e=>e.data.presentation),['system','output','tool_result','output','output']);
  assert.deepEqual(events.filter(e=>e.data.presentation==='output').map(e=>e.content.fields.text.text),['[文件](file:///tmp/a.md)','已读取','结论如下。']);
  assert.equal(p.getFinal(),'完整交付');
});
