#!/usr/bin/env node
// Tests copy this executable into their own directory with a mode file.
import {request} from 'node:http';
import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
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
if(args.includes('mcp') && args.includes('list')){send([{name:'ambient'}]);process.exit(0);}
if(args.includes('exec')){
  const text=JSON.stringify({summary:'fixture report',managerDecision:{nextNodeId:null,nextAgentId:null}});
  send({type:'thread.started',thread_id:id});
  if(mode!=='init')send({type:'item.completed',item:{type:'agent_message',text}});
  if(mode==='success'){
    const binding = args.find(arg=>arg.startsWith('mcp_servers.baton_task.env.BATON_HISTORY_SOCKET='));
    if(binding) await new Promise((resolve,reject)=>{
      const socketPath=JSON.parse(binding.slice(binding.indexOf('=')+1));
      const req=request({socketPath,path:'/query',method:'POST'},res=>{
        res.resume();res.on('end',()=>res.statusCode===200 ? resolve() : reject(Error('submit failed')));
      });
      req.on('error',reject);req.end(JSON.stringify({tool:'coordinate',args:{action:'submit'}}));
    });
    writeFileSync(args[args.indexOf('--output-last-message')+1],text);
    send({type:'turn.completed',usage:{input_tokens:13,cached_input_tokens:4,cache_write_input_tokens:2,output_tokens:5,reasoning_output_tokens:1}});
  }
  else {console.error('fixture stopped');process.exitCode=1;}
} else if(args.includes('app-server')){
  let injected=false;
  createInterface({input:process.stdin}).on('close',()=>{
    if(!injected)return;
    log({phase:'stdin-closed'});
    if(mode==='stuck-exit'){process.on('SIGTERM',()=>log({phase:'SIGTERM'}));setInterval(()=>{},1000);return;}
    if(mode==='exit-error')process.exitCode=17;
    setTimeout(()=>{},75); // stdin EOF is observable before the rollout writer exits
  }).on('line',line=>{
    const r=JSON.parse(line);log(r);if(r.id===undefined || !r.method)return;
    const reply=result=>send({id:r.id,result});
    if(r.method==='initialize' && mode==='unauthenticated')return send({method:'error',params:{willRetry:true,error:{message:'401 Unauthorized: not logged in'}}});
    if(r.method==='initialize' || r.method==='skills/extraRoots/set')return reply({});
    if(r.method==='skills/list')return reply({data:[{skills:mode==='missing'?[]:[{name:'selected',path:join(root,'SKILL.md')},{name:'ambient',path:'/ambient/SKILL.md'}],errors:[]}]});
    if(r.method==='thread/resume' && mode==='missing-session')return send({id:r.id,error:{code:-1,message:'no rollout found for thread id'}});
    if(['thread/start','thread/resume'].includes(r.method))return reply({thread:{id:mode==='mismatch'?'0199a213-81c0-7800-8aa1-bbab2a035a54':id}});
    if(r.method==='thread/inject_items'){
      if(mode==='inject-error')return send({id:r.id,error:{code:-32601,message:'Method not found'}});
      if(mode==='inject-hang')return;
      if(mode==='inject-interactive')return send({id:900,method:'item/tool/requestUserInput',params:{}});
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
      const last = {inputTokens:13,cachedInputTokens:4,outputTokens:5,reasoningOutputTokens:1,totalTokens:18};
      const usage = {method:'thread/tokenUsage/updated',params:{threadId:id,turnId:'turn-1',tokenUsage:{last,total:{...last,inputTokens:7013,totalTokens:7018}}}};
      const second = {last:{...last,inputTokens:3,cachedInputTokens:1,totalTokens:8},total:{inputTokens:7016,cachedInputTokens:5,outputTokens:10,reasoningOutputTokens:2,totalTokens:7026}};
      send({...usage,params:{...usage.params,turnId:'older-turn',tokenUsage:{last,total:last}}});
      send(usage); send(usage);
      send({...usage,params:{...usage.params,tokenUsage:second}});
      send({method:'item/completed',params:{threadId:id,turnId:'turn-1',item:{id:'message-1',type:'agentMessage',text:'{"ok":true}'}}});
      return send({method:'turn/completed',params:{threadId:id,turn:{id:'turn-1',status:mode==='failure'?'failed':'completed',error:mode==='failure'?{message:'original failure'}:null}}});
    }
    send({id:r.id,error:{code:-32601,message:'Unexpected fixture request: '+r.method}});
  });
} else throw new Error('Unexpected fixture invocation');
