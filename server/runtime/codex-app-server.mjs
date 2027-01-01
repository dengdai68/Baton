// Native Skill turns and developer instruction sync over Codex app-server. Store still owns
// sessions; this invocation-local stdio process never writes domain state.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { dirname, resolve } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { registerExecution, hasActiveExecution, createInvocationWatchdog } from './registry.mjs';
import { cliEnvironment } from './cli-environment.mjs';
import { diagnostic } from '../diagnostics.mjs';

export function nativeItem(item) {
  const type = ({agentMessage:'agent_message',reasoning:'reasoning',commandExecution:'command_execution',mcpToolCall:'mcp_tool_call',fileChange:'file_change',webSearch:'web_search'})[item.type];
  if (!type) return null;
  return { ...item, type, text: type === 'reasoning' ? (item.summary || []).join('\n') : item.text,
    tool: item.type === 'mcpToolCall' ? `mcp__${item.server}__${item.tool}` : item.tool,
    aggregated_output: item.aggregatedOutput, exit_code: item.exitCode };
}

// Both operations own one registered child from spawn through close. Only a turn
// consumes model notifications. Sync closes stdin and requires a clean exit.
async function withCodexAppServer(input, {args,env,cancelledError,missingSessionError,onNotification,onStderr,deadlineMs,formatError=error=>error}, exchange) {
  const {runtime,workspacePath,traceDirectory}=input, key=input.executionKey || input.runId;
  if(input.canStart && !input.canStart())throw cancelledError('执行在启动前已暂停或终止');
  if(hasActiveExecution(key))throw formatError(new Error('该执行会话已有本地 Agent 进程在执行'));
  const command=runtime.executable || 'codex';
  let child;
  try {child=spawn(command,args,{cwd:workspacePath,env:env || cliEnvironment(command,{BATON_TRACE_OUTPUT_DIR:input.deliveryDirectory ?? `${traceDirectory}/output`}),stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32'});}
  catch(error){throw formatError(error);}
  const pending=new Map();
  let serial=0,closed=false,ending=false,failure,cancelled,killTimer;
  const signal=name=>{try {process.platform==='win32'?child.kill(name):process.kill(-child.pid,name);}catch{}};
  const stop=()=>{if(closed || killTimer)return;signal('SIGTERM');killTimer=setTimeout(()=>{if(!closed)signal('SIGKILL');},3000);killTimer.unref();};
  const {promise:aborted,reject}=Promise.withResolvers();
  const abort=error=>{failure ||= error;reject(failure);for(const waiter of pending.values())waiter.reject(failure);pending.clear();stop();};
  const unregister=registerExecution(key,{terminate(reason){cancelled=cancelledError(reason);abort(cancelled);}},input.runId || key);
  const watchdog=createInvocationWatchdog(
    {idleTimeoutMs:deadlineMs || input.idleTimeoutMs,apiRetryTimeoutMs:input.apiRetryTimeoutMs},
    message=>abort(new Error(message)), 'Codex 原生调用超过等待时间，详见运行日志');
  const send=value=>child.stdin.write(JSON.stringify(value)+'\n');
  const request=(method,params)=>new Promise((resolve,reject)=>{
    if(failure)return reject(failure);
    const id=++serial;pending.set(id,{method,resolve,reject});send({id,method,params});
  });
  const exited=new Promise(resolve=>child.once('close',(code,signal)=>{
    closed=true;diagnostic('provider.exit',{code,signal,childPid:child.pid});
    resolve({code,signal});
  }));
  child.stdin.on('error',abort);
  child.on('error',error=>{diagnostic('provider.spawn_error',{error});abort(error);});
  const stderrTask=(async()=>{for await(const line of createInterface({input:child.stderr})){diagnostic('provider.stderr',{text:line});await onStderr?.(line);}})().catch(abort);
  const receive=(async()=>{
    for await(const line of createInterface({input:child.stdout})){
      if(!line.trim())continue;
      const message=JSON.parse(line);
      if(!deadlineMs){diagnostic('provider.stdout',{frame:message});if(!ending)watchdog.touch();}
      if(message.id!==undefined && !message.method){
        const waiter=pending.get(message.id);if(!waiter)continue;pending.delete(message.id);
        if(message.error)waiter.reject(Object.assign(new Error(`Codex ${waiter.method}: ${message.error.message}`),{rpcMethod:waiter.method,rpcCode:message.error.code}));
        else waiter.resolve(message.result);
      } else if(message.id!==undefined){
        send({id:message.id,error:{code:-32601,message:'Interactive server requests are not supported by this unattended Runtime'}});
        throw new Error(`Codex 需要交互式处理：${message.method}`);
      } else if (!ending || deadlineMs) await onNotification?.(message,watchdog);
    }
  })().catch(abort);
  // Consume buffered responses and notifications before interpreting process exit.
  const drained=Promise.all([exited,receive,stderrTask]).then(([{code,signal}])=>{
    if(!ending)abort(new Error(`Codex 原生进程提前退出 (${code ?? signal})`));
    else if(code!==0)abort(new Error(`Codex 原生进程退出 (${code ?? signal})`));
  });
  const end=async()=>{ending=true;child.stdin.end();await drained;if(failure)throw failure;};
  diagnostic('provider.spawn',{command,cwd:workspacePath,childPid:child.pid,provider:'Codex app-server'});watchdog.progress();
  try {
    const operation=async()=>{
      await request('initialize',{clientInfo:{name:'baton',title:'Baton',version:'1.0.0'},capabilities:{experimentalApi:true}});send({method:'initialized'});
      return exchange(request,end);
    };
    return await Promise.race([operation(),aborted]);
  } catch(error){
    diagnostic('provider.native_error',{error});
    if(cancelled)throw cancelled;
    if(error.rpcMethod==='thread/resume' && /no rollout|not found|does not exist|could not find/i.test(error.message))throw missingSessionError('Codex 未找到指定会话');
    throw formatError(error);
  } finally {ending=true;watchdog.stop();stop();await drained;clearTimeout(killTimer);unregister();}
}

export function syncCodexDeveloperInstructions(input, options) {
  const threadId=input.session.sessionId;
  return withCodexAppServer(input,{...options,deadlineMs:input.instructionSyncTimeoutMs || 30000,
    formatError:error=>new Error(`无法向 Codex 原生会话同步更新后的应用指令：${error.message}`,{cause:error}),
    onNotification(message){if(message.method==='error')throw new Error(message.params?.error?.message || 'Codex 原生调用失败');}
  },async(request,end)=>{
    const result=await request('thread/resume',{threadId,cwd:input.workspacePath,approvalPolicy:'never',sandbox:'danger-full-access',excludeTurns:true});
    if(result?.thread?.id!==threadId)throw new Error('Provider 返回的会话 ID 与当前成员绑定不一致');
    const text=`应用指令已更新：以下是本轮起生效的完整应用指令，替代此前所有版本（包括成员目录）。\n<应用指令>\n${input.systemPrompt}\n</应用指令>`;
    await request('thread/inject_items',{threadId,items:[{type:'message',role:'developer',content:[{type:'input_text',text}]}]});
    await end();
  });
}

export async function runCodexAppServer(input, options) {
  const {args,normalizeEvent,authenticationFailure=()=>false}=options;
  const {runtime,workspacePath,onEvent,session}=input;
  let finalText='',threadId=null,turnId=null,startingTurn=false;
  const earlyUsage = [], earlyEvents = [];
  let settled = false;
  let reportedModel;
  // JSON-RPC permits notifications to race the turn/start reply on the same stream.
  const observeUsage = p => {
    if (p.threadId !== threadId || !p.tokenUsage) return;
    if (!turnId && startingTurn) earlyUsage.push(p);
    else if (turnId && p.turnId === turnId) input.observeUsage?.({type:'thread/tokenUsage/updated',params:p},reportedModel);
  };
  const {promise:completion,resolve:complete}=Promise.withResolvers();
  const emit = async frame => {for(const event of [normalizeEvent(frame)].flat().filter(Boolean)) await onEvent(event);};
  const bind = async id => {
    if(threadId && threadId !== id)throw new Error('Provider 返回的会话 ID 与当前成员绑定不一致');
    if(session?.resume && session.sessionId !== id)throw new Error('Provider 返回的会话 ID 与当前成员绑定不一致');
    if(!threadId){threadId=id;await emit({type:'thread.started',thread_id:id});}
  };
  const onStderr=async line=>{
    if(/error|fail|retry|timeout|timed out|429|401|403|502|503|504|ECONN|ENOTFOUND/i.test(line))await emit({type:'stderr',message:line});
    if(!threadId && authenticationFailure(line))throw new Error(line);
  };
  const onNotification=async(message,watchdog)=>{
    const p=message.params || {};
    if (settled || (threadId && p.threadId && p.threadId !== threadId)) return;
    const scoped = ['item/started','item/completed','turn/completed'].includes(message.method);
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
    if(message.method==='thread/started')await bind(p.thread.id);
    if (message.method === 'thread/tokenUsage/updated') observeUsage(p);
    if(['item/started','item/completed'].includes(message.method)) {
      if(p.threadId !== threadId || (turnId && p.turnId !== turnId))return;
      watchdog.progress();
      const item=nativeItem(p.item);if(!item)return;
      if(message.method==='item/completed' && item.type==='agent_message')finalText=item.text || '';
      await emit({type:message.method==='item/started'?'item.started':'item.completed',item});
    }
    if(message.method==='error' && !p.willRetry)throw new Error(p.error?.message || 'Codex 原生调用失败');
    if(message.method==='turn/completed' && p.threadId===threadId) {
      if(p.turn.status!=='completed')throw new Error(p.turn.error?.message || `Codex turn ${p.turn.status}`);
      if(!finalText.trim())throw new Error('Codex 未返回可验证的最终结构化结果');
      settled = true;
      complete();
    }
  };
  await withCodexAppServer(input,{...options,onNotification,onStderr},async request=>{
    await request('skills/extraRoots/set',{extraRoots:[...new Set((runtime.skillPaths || []).map(path=>dirname(path)))]});
    const catalog=await request('skills/list',{cwds:[workspacePath],forceReload:true});
    const selected=new Set((runtime.skillPaths || []).map(path=>resolve(path)));
    const rows=catalog.data.flatMap(row=>row.skills);
    for(const path of selected)if(!rows.some(row=>resolve(row.path)===path))throw new Error('所选 Skill 未被 Codex 原生发现；检查插件格式和 CLI 版本');
    for(const row of catalog.data)if(row.errors?.some(error=>[...selected].some(path=>path.startsWith(resolve(error.path || '')+'/') || path===resolve(error.path || ''))))throw new Error('所选 Skill 原生解析失败');
    const config={'skills.config':rows.map(row=>({path:row.path,enabled:selected.has(resolve(row.path))}))};
    if (args.includes('features.skip_host_skill_discovery=true')) config['features.skip_host_skill_discovery']=false;
    // App-server does not inherit the top-level CLI's hook-trust switch.
    // Apply its native thread override only for vetted selected command hooks.
    if(args.includes('--dangerously-bypass-hook-trust'))config.bypass_hook_trust=true;
    diagnostic('provider.native_skills',{selectedCount:selected.size,disabledCount:rows.filter(row=>!selected.has(resolve(row.path))).length});
    const params={cwd:workspacePath,developerInstructions:input.systemPrompt || '',approvalPolicy:'never',sandbox:'danger-full-access',config,...(runtime.model?{model:runtime.model}:{})};
    const thread=session?.resume ? await request('thread/resume',{...params,threadId:session.sessionId,excludeTurns:true}) : await request('thread/start',params);
    reportedModel = thread.model;
    await bind(thread.thread.id);
    const outputSchema=input.outputSchema || (input.schemaPath?JSON.parse(await readFile(input.schemaPath,'utf8')):undefined);
    startingTurn = true;
    const turn=await request('turn/start',{threadId,input:[{type:'text',text:input.prompt}],...(runtime.effort?{effort:runtime.effort}:{}),...(outputSchema?{outputSchema}:{})});turnId=turn.turn.id;
    startingTurn = false;
    if (!turnId) throw new Error('Codex 未返回本轮 ID');
    earlyUsage.forEach(observeUsage);
    for (const pair of earlyEvents) await onNotification(...pair);
    await completion;
  });
  if(input.finalPath)await writeFile(input.finalPath,finalText,{mode:0o600});
  return {finalText};
}
