#!/usr/bin/env node
// Tests copy this executable into their own directory with a mode file.
import {request} from 'node:http';
import {appendFileSync,readFileSync,existsSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';

const root=dirname(fileURLToPath(import.meta.url)),mode=readFileSync(join(root,'mode'),'utf8');
const id='0199a213-81c0-7800-8aa1-bbab2a035a53',args=process.argv.slice(2);
const log=record=>appendFileSync(join(root,'requests.jsonl'),JSON.stringify({pid:process.pid,...record})+'\n');
const send=value=>console.log(JSON.stringify(value));
log({phase:'spawn',args,cwd:process.cwd(),traceOutput:process.env.BATON_TRACE_OUTPUT_DIR});
process.on('exit',code=>log({phase:'exit',code}));
if(args.includes('features')){console.log('skip_host_skill_discovery stable false');process.exit(0);}
if(args.includes('mcp') && mode.startsWith('probe-')){
  if(mode==='probe-truncated')console.log('[{"name":');
  process.exit(mode==='probe-exit'?1:0);
}
if(args.includes('mcp') && args.includes('list')){send([{name:'ambient'}]);process.exit(0);}
if(args.includes('app-server')){
  let injected=false;
  if(mode==='stuck-exit')process.on('SIGTERM',()=>{log({phase:'SIGTERM'});process.exit(0);});
  createInterface({input:process.stdin}).on('close',()=>{
    if(!injected)return;
    log({phase:'stdin-closed'});
    if(mode==='stuck-exit'){setInterval(()=>{},1000);return;}
    if(mode==='exit-error')process.exitCode=17;
    setTimeout(()=>{},75); // stdin EOF is observable before the rollout writer exits
  }).on('line',async line=>{
    const r=JSON.parse(line);log(r);if(r.id===undefined || !r.method)return;
    const reply=result=>send({id:r.id,result});
    if(r.method==='initialize' && mode.startsWith('login-') && !existsSync(join(root,'login-ready'))){
      const msg='401 Unauthorized: not logged in; reconnecting';
      return mode==='login-stderr'?console.error(msg):send({method:'error',params:{willRetry:true,error:{message:msg}}});
    }
    if(r.method==='thread/resume' && mode==='resume-hang')return;
    if(r.method==='initialize' && mode==='unauthenticated')return send({method:'error',params:{willRetry:true,error:{message:'401 Unauthorized: not logged in'}}});
    if(r.method==='initialize' || r.method==='skills/extraRoots/set')return reply({});
    if(r.method==='config/read')return reply(mode==='probe-invalid'?{config:{}}:{config:{mcp_servers:{ambient:{enabled:true}}}});
    if(r.method==='skills/list')return reply({data:[{skills:mode==='missing'?[]:[{name:'selected',path:join(root,'SKILL.md')},{name:'ambient',path:'/ambient/SKILL.md'}],errors:[]}]});
    if(r.method==='thread/resume' && mode==='missing-session')return send({id:r.id,error:{code:-1,message:'no rollout found for thread id'}});
    if(['thread/start','thread/resume'].includes(r.method))return reply({thread:{id:mode==='mismatch'?'0199a213-81c0-7800-8aa1-bbab2a035a54':id}});
    if(r.method==='thread/inject_items'){
      if(mode==='inject-error')return send({id:r.id,error:{code:-32601,message:'Method not found'}});
      if(mode==='inject-hang')return;
      if(mode==='inject-interactive')return send({id:900,method:'item/tool/requestUserInput',params:{}});
      if(mode==='exit-error')process.exit(17);
      injected=true;return reply({});
    }
    if(r.method==='turn/start'){
      send({method:'turn/completed',params:{threadId:id,turn:{id:'turn-0',status:'failed'}}});
      reply({turn:{id:'turn-1'}});
      send({method:'turn/completed',params:{threadId:'another-thread',turn:{id:'turn-1',status:'failed'}}});
      send({method:'turn/completed',params:{threadId:id,turn:{id:'turn-0',status:'failed'}}});
      if(mode==='hang')return;
      if(mode==='retry')return send({method:'error',params:{willRetry:true,error:{message:'retry'}}});
      if(mode==='request')return send({id:900,method:'item/tool/requestUserInput',params:{}});
      const event=(method,params)=>send({method,params:{threadId:id,turnId:'turn-1',...params}});
      const item=(item,method='item/completed')=>event(method,{item});
      const finish=message=>event('turn/completed',{turn:{id:'turn-1',status:message?'failed':'completed',error:message?{message}:null}});
      if(mode==='init')return finish('fixture stopped');
      if(mode==='progress'){item({type:'agentMessage',text:'progress'});return finish('fixture stopped');}
      if(mode==='tools'){
        item({id:'weather',type:'mcpToolCall',server:'maps',tool:'weather',arguments:{city:'北京'}},'item/started');
        item({id:'weather',type:'mcpToolCall',server:'maps',tool:'weather',arguments:{city:'北京'},result:{text:'晴'}});
        item({id:'search',type:'webSearch'},'item/started');
        item({id:'search',type:'webSearch',action:{type:'search',query:'北京天气'}});
        item({id:'open',type:'webSearch',action:{type:'open_page',url:'https://example.com/weather'}});
      }
      if(mode==='audit'){
        const prompt=r.params.input[0].text;
        if(prompt==='fail')return finish('test failure');
        if(prompt==='stderr-fail'){console.error('Reading additional input from stdin...');return finish('Codex model capacity exhausted');}
        console.error('error: QUALITY_SENTINEL_STDERR');
        item({id:'tool1',type:'commandExecution',command:'curl -H "Authorization: Bearer QUALITY_SENTINEL_COMMAND"',aggregatedOutput:'{"Authorization":"QUALITY_SENTINEL_OUTPUT"}',status:'completed'});
        item({id:'tool2',type:'mcpToolCall',server:'sample',tool:'tool',arguments:['Authorization: QUALITY_SENTINEL_ARRAY']},'item/started');
      }
      if(mode.startsWith('recovery-')){
        event('error',{willRetry:true,error:{message:'API Error: 401 access token expired'}});
        item({id:'answer',type:'agentMessage',text:'{"reply":"Recovered"}'});
        if(mode==='recovery-incomplete')return process.exit(0);
        if(mode==='recovery-nonzero')return process.exit(1);
        return finish(mode==='recovery-later-failure'?'API Error: 503 final request failed':null);
      }
      if(mode==='success'){
        const binding = args.find(arg=>arg.startsWith('mcp_servers.baton_task.env.BATON_HISTORY_SOCKET='));
        if(binding) await new Promise((resolve,reject)=>{
          const socketPath=JSON.parse(binding.slice(binding.indexOf('=')+1));
          const req=request({socketPath,path:'/query',method:'POST'},res=>{
            res.resume();res.on('end',()=>res.statusCode===200 ? resolve() : reject(Error('submit failed')));
          });
          req.on('error',reject);req.end(JSON.stringify({tool:'coordinate',args:{action:'submit'}}));
        });
      }
      const last = {inputTokens:13,cachedInputTokens:4,outputTokens:5,reasoningOutputTokens:1,totalTokens:18};
      const usage = {method:'thread/tokenUsage/updated',params:{threadId:id,turnId:'turn-1',tokenUsage:{last,total:{...last,inputTokens:7013,totalTokens:7018}}}};
      const second = {last:{...last,inputTokens:3,cachedInputTokens:1,totalTokens:8},total:{inputTokens:7016,cachedInputTokens:5,outputTokens:10,reasoningOutputTokens:2,totalTokens:7026}};
      send({...usage,params:{...usage.params,turnId:'older-turn',tokenUsage:{last,total:last}}});
      send(usage); send(usage);
      send({...usage,params:{...usage.params,tokenUsage:second}});
      send({method:'item/completed',params:{threadId:id,turnId:'turn-1',item:{id:'message-1',type:'agentMessage',text:mode.startsWith('login-')?'{"reply":"recovered"}':'{"ok":true}'}}});
      return send({method:'turn/completed',params:{threadId:id,turn:{id:'turn-1',status:mode==='failure'?'failed':'completed',error:mode==='failure'?{message:'original failure'}:null}}});
    }
    send({id:r.id,error:{code:-32601,message:'Unexpected fixture request: '+r.method}});
  });
} else throw new Error('Unexpected fixture invocation');
