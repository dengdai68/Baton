// One Codex app-server per invocation, including instruction sync. Store owns
// sessions; this invocation-local stdio process never writes domain state.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { dirname, resolve } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { registerExecution, hasActiveExecution, createInvocationWatchdog } from './registry.mjs';
import { cliEnvironment } from './cli-environment.mjs';
import { instructionsSyncedMessage } from './trace-event.mjs';
import { diagnostic } from '../diagnostics.mjs';

export function nativeItem(item) {
  const type = ({agentMessage:'agent_message',reasoning:'reasoning',commandExecution:'command_execution',mcpToolCall:'mcp_tool_call',fileChange:'file_change',webSearch:'web_search'})[item.type];
  if (!type) return null;
  return { ...item, type, text: type === 'reasoning' ? (item.summary || []).join('\n') : item.text,
    tool: item.type === 'mcpToolCall' ? `mcp__${item.server}__${item.tool}` : item.tool,
    aggregated_output: item.aggregatedOutput, exit_code: item.exitCode };
}

// Read names only. Never create a thread or send the prompt in this process.
export async function readCodexMcpNames(input, options) {
  return withCodexAppServer({...input,instructionSyncTimeoutMs:10_000},
    {...options,onNotification:()=>{}}, async request => {
      const result=await request('config/read',{cwd:input.workspacePath,includeLayers:false});
      const servers=result?.config?.mcp_servers;
      if (!servers || typeof servers!=='object' || Array.isArray(servers))
        throw new Error('无法确认 Codex MCP 配置，未启动任务');
      return Object.keys(servers);
    });
}

async function withCodexAppServer(input, {args,env,cancelledError,missingSessionError,onNotification,onStderr}, exchange) {
  const {runtime,workspacePath,traceDirectory}=input, key=input.executionKey || input.runId;
  if(input.canStart && !input.canStart())throw cancelledError('执行在启动前已暂停或终止');
  if(hasActiveExecution(key))throw new Error('该执行会话已有本地 Agent 进程在执行');
  const command=runtime.executable || 'codex';
  const child=spawn(command,args,{cwd:workspacePath,env:env || cliEnvironment(command,{BATON_TRACE_OUTPUT_DIR:input.deliveryDirectory ?? `${traceDirectory}/output`}),stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32'});
  // Setup RPCs run sequentially. Notifications never extend a pending request.
  let pending;
  let serial=0,closed=false,ending=false,failure,cancelled,killTimer;
  const signal=name=>{try {process.platform==='win32'?child.kill(name):process.kill(-child.pid,name);}catch{}};
  const stop=()=>{if(closed || killTimer)return;signal('SIGTERM');killTimer=setTimeout(()=>{if(!closed)signal('SIGKILL');},3000);killTimer.unref();};
  const {promise:aborted,reject}=Promise.withResolvers();
  const abort=error=>{failure ||= error;reject(failure);pending?.reject(failure);stop();};
  const unregister=registerExecution(key,{terminate(reason){cancelled=cancelledError(reason);abort(cancelled);}},input.runId || key);
  const watchdog=createInvocationWatchdog(
    {idleTimeoutMs:input.idleTimeoutMs,apiRetryTimeoutMs:input.apiRetryTimeoutMs},
    message=>abort(new Error(message)), 'Codex 原生调用超过等待时间，详见运行日志');
  const send=value=>child.stdin.write(JSON.stringify(value)+'\n');
  const timeoutMs=input.instructionSyncTimeoutMs ?? 60_000;
  const stages={'config/read':'读取 MCP 配置','initialize':'初始化','thread/start':'创建会话','thread/resume':'恢复会话','thread/inject_items':'同步应用指令','turn/start':'启动本轮','skills/list':'读取技能','skills/extraRoots/set':'设置技能目录'};
  const request=async(method,params)=>{
    if(failure)throw failure;
    const id=++serial, started=performance.now();
    const waiter=Promise.withResolvers();
    pending={id,method,...waiter};
    // After a busy event loop, service buffered replies before declaring a timeout.
    const timer=setTimeout(()=>setImmediate(()=>{
      if(pending?.id!==id)return;
      const elapsedMs=Math.round(performance.now()-started);
      diagnostic('provider.rpc_timeout',{method,elapsedMs,timeoutMs,delayMs:elapsedMs-timeoutMs});
      abort(new Error(`Codex ${stages[method]}超过等待时间（${timeoutMs/1000} 秒，${method}）`));
    }),timeoutMs);
    try {
      send({id,method,params});
      return await waiter.promise;
    } finally {
      clearTimeout(timer);
      pending=undefined;
      diagnostic('provider.rpc_end',{method,elapsedMs:Math.round(performance.now()-started)});
    }
  };
  const exited=new Promise(resolve=>child.once('close',(code,signal)=>{
    closed=true;diagnostic('provider.exit',{code,signal,childPid:child.pid});
    resolve({code,signal});
  }));
  child.stdin.on('error',abort);
  child.on('error',error=>{diagnostic('provider.spawn_error',{error});abort(error);});
  const stderrTask=(async()=>{for await(const line of createInterface({input:child.stderr})){diagnostic('provider.stderr',{text:line});await onStderr?.(line);}})().catch(abort);
  const receive=(async()=>{
    for await(const line of createInterface({input:child.stdout})){
      if(ending || !line.trim())continue;
      const message=JSON.parse(line);
      if(message.id!==undefined && !message.method){
        const waiter=pending;if(!waiter || waiter.id!==message.id)continue;
        if(!message.error && !Object.hasOwn(message,'result'))throw new Error(`Codex ${waiter.method} 未返回有效响应`);
        if(message.error)waiter.reject(Object.assign(new Error(`Codex ${waiter.method}: ${message.error.message}`),{rpcMethod:waiter.method,rpcCode:message.error.code}));
        else waiter.resolve(message.result);
      } else if(message.id!==undefined){
        send({id:message.id,error:{code:-32601,message:'Interactive server requests are not supported by this unattended Runtime'}});
        throw new Error(`Codex 需要交互式处理：${message.method}`);
      } else {
        if(!pending)watchdog.touch();
        await onNotification(message,watchdog);
      }
    }
  })().catch(abort);
  // Consume buffered responses and notifications before interpreting process exit.
  const drained=Promise.all([exited,receive,stderrTask]).then(([{code,signal}])=>{
    if(!ending)abort(new Error(`Codex 原生进程提前退出 (${code ?? signal})`));
  });
  diagnostic('provider.spawn',{command,cwd:workspacePath,childPid:child.pid,provider:'Codex app-server'});
  try {
    const operation=async()=>{
      await request('initialize',{clientInfo:{name:'baton',title:'Baton',version:'1.0.0'},capabilities:{experimentalApi:true}});send({method:'initialized'});
      return exchange(request,watchdog);
    };
    return await Promise.race([operation(),aborted]);
  } catch(error){
    diagnostic('provider.native_error',{error});
    if(cancelled)throw cancelled;
    if(error.rpcMethod==='thread/resume' && error.rpcCode!==-32601 && /no rollout|(?:thread|session|rollout).*?(?:not found|does not exist)|could not find.*(?:thread|session|rollout)/i.test(error.message.replace(/^Codex thread\/resume: /,'')))throw missingSessionError('Codex 未找到指定会话');
    throw error;
  } finally {
    ending=true;
    watchdog.stop();
    child.stdin.end();
    stop();
    await drained;
    clearTimeout(killTimer);
    unregister();
  }
}

export async function runCodexAppServer(input, options) {
  const {args,normalizeEvent,authenticationFailure=()=>false}=options;
  const {runtime,workspacePath,onEvent,session}=input;
  let finalText='',threadId=null,turnId=null,startingTurn=false;
  const earlyEvents = [];
  let settled = false;
  let reportedModel;
  // JSON-RPC permits notifications to race the turn/start reply on the same stream.
  const {promise:completion,resolve:complete}=Promise.withResolvers();
  const emit = async frame => {for(const event of [normalizeEvent(frame)].flat().filter(Boolean)) await onEvent(event);};
  const bind = async id => {
    if(!id)throw new Error('Codex 未返回会话 ID');
    if(session?.resume && session.sessionId !== id)throw new Error('Provider 返回的会话 ID 与当前成员绑定不一致');
    threadId=id;
    await emit({type:'thread.started',thread_id:id});
  };
  const onStderr=async line=>{
    if(/error|fail|retry|timeout|timed out|429|401|403|502|503|504|ECONN|ENOTFOUND/i.test(line))await emit({type:'stderr',message:line});
    if(!threadId && authenticationFailure(line))throw new Error(line);
  };
  const onNotification=async(message,watchdog)=>{
    const p=message.params || {};
    if (settled || (threadId && p.threadId && p.threadId !== threadId)) return;
    const scoped = ['item/started','item/completed','turn/completed','thread/tokenUsage/updated'].includes(message.method);
    if (scoped || (message.method === 'error' && p.turnId)) {
      if (!turnId) {
        if (startingTurn) {
          if (earlyEvents.length >= 2048) throw new Error('Codex 轮次确认前事件过多');
          earlyEvents.push([message, watchdog]);
        }
        return;
      }
      if ((p.turnId && p.turnId !== turnId) || (p.turn?.id && p.turn.id !== turnId)) return;
      if (message.method === 'turn/completed' && p.turn?.id !== turnId) return;
    }
    if(message.method==='error' && p.willRetry)watchdog.retry();
    if(message.method==='error')await emit({type:'error',error:p.error,willRetry:p.willRetry});
    if(message.method==='error' && !threadId && authenticationFailure(p.error?.message))throw new Error(p.error.message);
    if (message.method === 'thread/tokenUsage/updated' && p.threadId===threadId && p.turnId===turnId && p.tokenUsage) input.observeUsage?.({type:message.method,params:p},reportedModel);
    if(['item/started','item/completed'].includes(message.method)) {
      if(p.threadId !== threadId || (turnId && p.turnId !== turnId))return;
      watchdog.progress();
      const item=nativeItem(p.item);if(!item)return;
      if(message.method==='item/completed' && item.type==='agent_message')finalText=item.text || '';
      await emit({type:message.method==='item/started'?'item.started':'item.completed',item});
    }
    if(message.method==='error' && !p.willRetry)throw new Error(p.error?.message || 'Codex 原生调用失败');
    if(message.method==='turn/completed' && p.threadId===threadId) {
      if(p.turn.status!=='completed'){
        await emit({type:'turn.failed',error:p.turn.error});
        throw new Error(p.turn.error?.message || `Codex turn ${p.turn.status}`);
      }
      if(!finalText.trim())throw new Error('Codex 未返回有效的最终正文');
      watchdog.stop();
      settled = true;
      complete();
    }
  };
  await withCodexAppServer(input,{...options,onNotification,onStderr},async (request,watchdog)=>{
    const config={};
    if(runtime.skillPaths?.length){
      await request('skills/extraRoots/set',{extraRoots:[...new Set((runtime.skillPaths || []).map(path=>dirname(path)))]});
      const catalog=await request('skills/list',{cwds:[workspacePath],forceReload:true});
      const selected=new Set((runtime.skillPaths || []).map(path=>resolve(path)));
      const rows=catalog.data.flatMap(row=>row.skills);
      for(const path of selected)if(!rows.some(row=>resolve(row.path)===path))throw new Error('所选 Skill 未被 Codex 原生发现；检查插件格式和 CLI 版本');
      for(const row of catalog.data)if(row.errors?.some(error=>[...selected].some(path=>path.startsWith(resolve(error.path || '')+'/') || path===resolve(error.path || ''))))throw new Error('所选 Skill 原生解析失败');
      config['skills.config']=rows.map(row=>({path:row.path,enabled:selected.has(resolve(row.path))}));
      if (args.includes('features.skip_host_skill_discovery=true')) config['features.skip_host_skill_discovery']=false;
      diagnostic('provider.native_skills',{selectedCount:selected.size,disabledCount:rows.filter(row=>!selected.has(resolve(row.path))).length});
    }
    // App-server does not inherit the top-level CLI's hook-trust switch.
    // Apply its native thread override only for vetted selected command hooks.
    if(args.includes('--dangerously-bypass-hook-trust'))config.bypass_hook_trust=true;
    const params={cwd:workspacePath,developerInstructions:input.systemPrompt || '',approvalPolicy:'never',sandbox:'danger-full-access',config,...(runtime.model?{model:runtime.model}:{})};
    const thread=session?.resume ? await request('thread/resume',{...params,threadId:session.sessionId,excludeTurns:true}) : await request('thread/start',params);
    reportedModel = thread.model;
    // Only the start/resume response establishes identity, never an unsolicited notification.
    await bind(thread.thread.id);
    if(session?.resume && session.instructionsSha!==input.instructionsSha){
      const text=`应用指令已更新：以下是本轮起生效的完整应用指令，替代此前所有版本（包括成员目录）。\n<应用指令>\n${input.systemPrompt}\n</应用指令>`;
      await request('thread/inject_items',{threadId,items:[{type:'message',role:'developer',content:[{type:'input_text',text}]}]});
      await onEvent({providerEventType:'instructions.synced',message:instructionsSyncedMessage,data:{auditVersion:2,presentation:'system'}});
    }
    const outputSchema=input.outputSchema || (input.schemaPath?JSON.parse(await readFile(input.schemaPath,'utf8')):undefined);
    startingTurn = true;
    const turn=await request('turn/start',{threadId,input:[{type:'text',text:input.prompt}],...(runtime.effort?{effort:runtime.effort}:{}),...(outputSchema?{outputSchema}:{})});turnId=turn.turn.id;
    startingTurn = false;
    watchdog.progress();
    if (!turnId) throw new Error('Codex 未返回本轮 ID');
    for (const pair of earlyEvents) await onNotification(...pair);
    await completion;
  });
  if(input.finalPath)await writeFile(input.finalPath,finalText,{mode:0o600});
  return {finalText};
}
