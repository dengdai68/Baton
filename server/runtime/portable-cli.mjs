import {withHeadlessCli} from './headless-cli.mjs';
import {withPortableStopHook} from './portable-stop-hook.mjs';
import {writeFile, mkdtemp, mkdir,readFile,readdir,lstat,symlink,stat,rm,realpath} from 'node:fs/promises';
import {join,dirname,isAbsolute,resolve,parse as parsePath} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {parse as parseJsonc} from 'jsonc-parser';
import {StringDecoder} from 'node:string_decoder';
import {RUNTIME_PROVIDERS,PORTABLE_RUNTIME_IDS,HEADLESS_RUNTIME_IDS,nativeSessionId} from '../../client/runtime-providers.mjs';
import {preparePortableExtensions,preparePortableConnectionProfile,configurePortableExtensions} from './portable-extensions.mjs';
import {readUserSettings,userPreferences,profileEnvironment} from './extensions.mjs';
import {cliEnvironment} from './cli-environment.mjs';

const textOf=value=>typeof value==='string'?value:Array.isArray(value)?value.filter(x=>x?.type==='text').map(x=>x.text || '').join('\n'):'';
const exec=promisify(execFile);
const activeGeminiSchema=new Map();
// A Trace owns cancellation. The member owns the CLI's resumable project state.
function memberContext(input) {
  const key = input.runtimeMemberId
    ? JSON.stringify([input.runId,input.runtimeMemberId,input.runtime.provider])
    : input.executionKey || input.runId || input.traceDirectory;
  return join(input.workspacePath,'.baton','runtime-context',createHash('sha256').update(key).digest('hex').slice(0,24));
}
async function referenceFile(source,target){
  try{await lstat(source);}catch(error){if(error.code==='ENOENT')return;throw error;}
  try{const value=await lstat(target);if(!value.isSymbolicLink())throw new Error('原生配置引用被非链接文件替代');if(await realpath(target)===await realpath(source))return;await rm(target);}catch(error){if(error.code!=='ENOENT')throw error;}
  await symlink(source,target);
}
async function prepareCursorHome(input,environment){
  const host=environment.HOME || homedir(),source=environment.CURSOR_CONFIG_DIR || (environment.XDG_CONFIG_HOME?join(environment.XDG_CONFIG_HOME,'cursor'):join(host,'.cursor')),home=join(memberContext(input),'cursor-home'),config=join(home,'.cursor');
  await mkdir(config,{recursive:true,mode:0o700});
  const settings=userPreferences(await readUserSettings(join(source,'cli-config.json')),['authInfo']);
  await writeFile(join(config,'cli-config.json'),JSON.stringify(settings),{mode:0o600});
  // File-store users retain the native account path; no token bytes are read.
  await referenceFile(join(host,'.cursor/auth.json'),join(config,'auth.json'));
  if(process.platform==='darwin'){
    let target;try{const {stdout}=await exec('/usr/bin/security',['default-keychain','-d','user'],{env:environment,timeout:5000,maxBuffer:65536});target=stdout.trim().replace(/^"|"$/g,'');}catch{} // API-key/file-store accounts may have no default keychain.
    if(target?.startsWith('/')){const directory=join(home,'Library/Keychains');await mkdir(directory,{recursive:true,mode:0o700});await referenceFile(target,join(directory,target.split('/').at(-1)));}
  }else if(process.platform==='win32'){environment.APPDATA ||= join(host,'AppData/Roaming');}
  else {environment.XDG_CONFIG_HOME ||= join(host,'.config');}
  environment.BATON_HOST_HOME=host;environment.HOME=home;environment.CURSOR_CONFIG_DIR=config;environment.CURSOR_DATA_DIR=config;
  return `本机用户目录：${host}。CLI 的 HOME 仅保存本成员的原生配置和会话，不是文件访问边界。涉及用户目录时使用上述本机用户目录；运行 Git、SSH 等需要用户配置的工具时，为相应命令显式设置 HOME 为该本机用户目录。`;
}
// Gemini has no user-owned per-invocation system-settings override: those
// files require root ownership. A persistent, member-scoped CLI config home
// instead projects connection settings only. Native credentials stay in the
// OS keychain or are referenced by path; the adapter never reads token bytes.
async function prepareGeminiHome(input,environment){
  const source=join(environment.GEMINI_CLI_HOME || environment.HOME || homedir(),'.gemini');
  const home=join(memberContext(input),'gemini-home'),config=join(home,'.gemini');
  await mkdir(config,{recursive:true,mode:0o700});
  const settings=await readUserSettings(join(source,'settings.json'));
  const projected=userPreferences(settings);
  Object.assign(environment,profileEnvironment(projected.env,environment));
  delete projected.env;
  if (settings.tools) projected.tools=userPreferences(settings.tools,['discoveryCommand','callCommand']);
  if (settings.experimental) projected.experimental=userPreferences(settings.experimental,['enableAgents','acp']);
  if (settings.security) projected.security=userPreferences(settings.security);
  projected.skills={enabled:false};
  projected.hooksConfig={enabled:false};
  projected.mcp={allowed:[]};
  if (geminiLocalAccess(input)) projected.context={...projected.context,loadMemoryFromIncludeDirectories:false};
  if(input.runtime.effort){
    projected.modelConfigs ||= {};projected.modelConfigs.overrides=[...(projected.modelConfigs.overrides || []),{match:{model:input.runtime.model},modelConfig:{generateContentConfig:{thinkingConfig:{thinkingLevel:input.runtime.effort.toUpperCase()}}}}];
  }
  const settingsPath=join(config,'settings.json');
  activeGeminiSchema.delete(settingsPath);
  await writeFile(settingsPath,JSON.stringify(projected),{mode:0o600});
  const account=join(source,'google_accounts.json');try{await lstat(account);const link=join(config,'google_accounts.json');try{await lstat(link);}catch(error){if(error.code!=='ENOENT')throw error;await symlink(account,link);}}catch(error){if(error.code!=='ENOENT')throw new Error('Gemini 原生账号索引无法引用');}
  // OAuth's native cache is member-scoped. A changed original credential file
  // invalidates only this adapter's derived cache; no global credential writes.
  const oauth=join(source,'oauth_creds.json');try{
    const info=await stat(oauth),stamp=JSON.stringify([oauth,info.size,info.mtimeMs]),marker=join(config,'baton-auth-source.json');let previous;try{previous=await readFile(marker,'utf8');}catch(error){if(error.code!=='ENOENT')throw error;}
    if(previous!==stamp){await rm(join(config,'oauth_creds.json'),{force:true});await writeFile(marker,stamp,{mode:0o600});}
    if(!environment.GOOGLE_APPLICATION_CREDENTIALS)environment.GOOGLE_APPLICATION_CREDENTIALS=oauth;
  }catch(error){if(error.code!=='ENOENT')throw new Error('Gemini 原生凭据引用无法确认');}
  environment.GEMINI_CLI_HOME=home;
  return `本机用户目录：${environment.HOME || homedir()}。Gemini 的配置主目录仅保存本成员的原生配置和会话；访问用户文件时使用本机用户目录的绝对路径。`;
}

// YOLO skips approvals, but Gemini's native file tools also validate workspace roots.
function geminiLocalAccess(input) {
  return !input.formatCorrection && !input.outputSchema;
}

// Only the primary chat request gets a response schema. Other Gemini model
// requests (routing, summarization, and named subagents) use their own contracts.
import { runtimeCapabilities } from '../../client/runtime-providers.mjs';
async function runWithGeminiSchema(input,environment,execute){
  const model=input.runtime.model;
  const supportsToolsAndSchema=runtimeCapabilities('gemini', model).output === 'model-schema';
  // Gemini CLI retains tools:[{functionDeclarations:[]}] even with a deny-all
  // policy. Earlier models don't support tools plus responseJsonSchema.
  if(!input.outputSchema || !supportsToolsAndSchema)return execute();
  const settingsPath=join(environment.GEMINI_CLI_HOME,'.gemini','settings.json');
  const before=await readFile(settingsPath,'utf8');
  const settings=JSON.parse(before);
  const match={isChatModel:true,overrideScope:'core',model};
  settings.modelConfigs ||= {};
  settings.modelConfigs.overrides=[...(settings.modelConfigs.overrides || []),{match,modelConfig:{generateContentConfig:{responseMimeType:'application/json',responseJsonSchema:input.outputSchema}}}];
  const projected=JSON.stringify(settings);
  const owner=Symbol();
  activeGeminiSchema.set(settingsPath,owner);
  try {
    await writeFile(settingsPath,projected,{mode:0o600});
    return await execute();
  }
  finally {
    if(activeGeminiSchema.get(settingsPath)===owner){
      const current=await readFile(settingsPath,'utf8');
      if(activeGeminiSchema.get(settingsPath)===owner){
        activeGeminiSchema.delete(settingsPath);
        if(current===projected)await writeFile(settingsPath,before,{mode:0o600});
      }
    }
  }
}
// Only selected, validated components receive native projections. Never
// silently substitute native global extensions for an empty employee selection.
export async function assertPortableExtensionIsolation(provider,cwd,environment) {
  if(provider==='pi')return; // Explicit native resource flags and private agentDir below.
  const home=environment.HOME || homedir(),folder={cursor:'.cursor',gemini:'.gemini',qwen:'.qwen',kimi:'.kimi-code',opencode:'.opencode'}[provider];
  const roots=[provider==='qwen'?environment.QWEN_HOME:provider==='kimi'?(environment.KIMI_CODE_HOME || join(home,folder)):provider==='gemini'?join(environment.GEMINI_CLI_HOME || home,folder):join(home,folder),join(cwd,folder),...(provider==='opencode'?[join(environment.XDG_CONFIG_HOME || join(home,'.config'),'opencode'),'/Library/Application Support/opencode']:[])];
  if(['cursor','gemini','qwen'].includes(provider))for(const folder of ['.agents','.claude','.codex','.grok']){try{const files=await readdir(join(cwd,folder,'skills'));if(files.length)throw new Error('工作目录包含未选择的原生 Skill，当前适配器不能隔离，未启动调用');}catch(error){if(error.code!=='ENOENT')throw error;}}
  const cursorConfigRoot=provider==='cursor'?(environment.CURSOR_CONFIG_DIR || (environment.XDG_CONFIG_HOME?join(environment.XDG_CONFIG_HOME,'cursor'):join(home,'.cursor'))):null;
  if(cursorConfigRoot)roots.push(cursorConfigRoot);
  if(provider==='opencode'){let parent=cwd;for(;;){roots.push(parent,join(parent,'.opencode'));const next=dirname(parent);if(next===parent)break;parent=next;}}
  if(provider==='kimi'){
    // Native Kimi also discovers a repository-root .mcp.json and TOML hooks.
    let project=cwd;
    for(;;){try{await lstat(join(project,'.git'));break;}catch(error){if(error.code!=='ENOENT')throw error;}const parent=dirname(project);if(parent===project){project=cwd;break;}project=parent;}
    try{const config=JSON.parse(await readFile(join(project,'.mcp.json'),'utf8'));if(Object.keys(config.mcpServers || {}).length)throw new Error('Kimi 项目 MCP 未由员工选择，当前适配器不能隔离，未启动调用');}catch(error){if(error.code!=='ENOENT')throw new Error('Kimi 项目 MCP 配置存在或无法确认扩展范围，未启动调用');}
    for(const root of new Set(roots)){try{const config=await readFile(join(root,'config.toml'),'utf8');if(/^\s*(?:\[\[?\s*["']?hooks\b|["']?hooks["']?\s*=)/m.test(config))throw new Error('Kimi 原生 hooks 尚未支持员工隔离，未启动调用');}catch(error){if(error.code!=='ENOENT')throw error;}}
  }
  for(const root of new Set(roots)){
    for(const name of ['mcp.json','settings.json',...(provider==='cursor'?['hooks.json','cli.json']:[]),...(provider==='opencode'?['opencode.json','opencode.jsonc']:[])]){
      let raw;try{raw=await readFile(join(root,name),'utf8');}catch(error){if(error.code==='ENOENT')continue;throw new Error('原生 Runtime 扩展配置无法读取，不能确认加载范围');}
      let value;try{if(Buffer.byteLength(raw)>1024*1024)throw Error();value=provider==='opencode'?openCodeSettings(raw):JSON.parse(raw);}catch{throw new Error('原生 Runtime 配置无法确认扩展范围（需有效 JSON），未启动调用');}
      if((provider==='opencode'?['extensions','hooks','plugin','plugins']:provider==='gemini'?['mcpServers','extensions','hooks','plugin','plugins',...(root===join(cwd,folder)?['mcp','skills','hooksConfig']:[])]:['mcpServers','mcp','extensions','hooks','plugin','plugins']).some(key=>value[key]&&Object.keys(value[key]).length))throw new Error(`${RUNTIME_PROVIDERS[provider].label} 原生配置含有未由员工选择的扩展；当前适配器不能安全隔离这些扩展，未启动调用。请使用不含全局扩展的 CLI 配置或已有兼容 Runtime。`);
    }
    if(provider==='cursor'&&cursorConfigRoot===root&&root!==join(home,'.cursor')&&root!==join(cwd,'.cursor'))continue; // Config location is not Cursor's HOME-based plugin/skill discovery root.
    for(const name of (provider==='opencode'?['plugins','extensions']:['plugins','extensions','skills','agents'])){
      let files;try{files=await readdir(join(root,name));}catch(error){if(error.code==='ENOENT')continue;throw new Error('原生 Runtime 扩展目录无法读取');}
      if(provider==='cursor' && root===cursorConfigRoot && name==='plugins' && files.includes('marketplaces')){
        const directory=join(root,name,'marketplaces');
        if((await lstat(directory)).isDirectory()){
          const entries=await readdir(directory,{withFileTypes:true});
          if(entries.every(entry=>entry.isFile() && entry.name==='.comms-plugin-blocks.v1.json')) files=files.filter(item=>item!=='marketplaces');
        }
      }
      // Qwen creates this data-only enablement index even with no extensions.
      if(files.some(name=>!name.startsWith('.') && !(provider==='qwen' && name==='extension-enablement.json')))throw new Error(`${RUNTIME_PROVIDERS[provider].label} 原生 ${name} 目录有未选择扩展，当前适配器尚未支持隔离，未启动调用`);
    }
  }
}
// Normalize only explicit content fields. Provider envelopes/usage/configuration
// are never persisted as console content or used as business conclusions.
export async function* readNativeJsonl(stream) {
  const decoder=new StringDecoder('utf8');let buffer='';
  for await(const chunk of stream){buffer+=decoder.write(Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk));let end;while((end=buffer.indexOf('\n'))!==-1){const row=buffer.slice(0,end);if(Buffer.byteLength(row)>16*1024*1024)throw new Error('Provider 单条事件超过 16 MiB');yield row.replace(/\r$/,'');buffer=buffer.slice(end+1);}if(Buffer.byteLength(buffer)>16*1024*1024)throw new Error('Provider 单条事件超过 16 MiB');}
  buffer+=decoder.end();if(buffer)yield buffer.replace(/\r$/,'');
}

export function portableEvents(provider,{session,content,outputSchema}) {
  let finalText='',complete=false,failure=null,observed=null,sawAssistantText=false;
  const output=(type,presentation,fields={},data={})=>({providerEventType:type,message:({output:'模型回复',thinking:'公开思考',tool:'工具调用',tool_result:'工具返回',error:'Provider 执行错误',system:'Provider 执行状态'})[presentation],data:{auditVersion:2,presentation,...data},...(Object.keys(fields).length?{content:content(fields)}:{})});
  const connected=id=>{
    if(!nativeSessionId(id))throw new Error('Provider 返回的会话 ID 无效');
    if(observed&&observed!==id || session?.resume&&session.sessionId!==id)throw new Error('Provider 返回的会话 ID 与当前成员绑定不一致');
    observed=id;return output('thread.started','system',{}, {sessionId:id});
  };
  const tool=(id,name,args)=>output('tool.started','tool',{input:args || {}},{toolUseId:id,toolName:name || '工具'});
  const returned=(id,value,isError=false)=>output('tool.completed','tool_result',{output:value},{toolResultId:id,status:isError?'failed':'completed'});
  const answer=(value,append=false)=>{const text=textOf(value);if(append)finalText+=text;else finalText=text;return output('assistant.message','output',{text});};
  const failed=value=>{failure=typeof value==='string'?value:value?.message || 'Provider 执行失败';complete=false;return output('error','error',{text:failure});};
  // Filter before usage, auditing and terminal processing, including nested parts.
  const belongs = event => {
    if (provider !== 'opencode') return true;
    const expected = observed || (session?.resume && session.sessionId);
    if (!observed && event.sessionID && expected && event.sessionID !== expected) throw new Error('Provider 返回的会话 ID 与当前成员绑定不一致');
    return !(event.sessionID && expected && event.sessionID !== expected ||
      event.part?.sessionID && (expected || event.sessionID) && event.part.sessionID !== (expected || event.sessionID));
  };
  const parseFrame=event=>{
    if (!belongs(event)) return [];
    const events=[];
    if(provider==='antigravity'){
      const step=event.step_update, result=event.result;
      if(event.event==='init')return connected(event.conversation_id);
      if(step?.conversation_id && observed && step.conversation_id!==observed)return [];
      if(step?.step_type==='tool'){
        const id='step-'+step.step_index, info=step.tool_info || {};
        const params=info.parameters;
        const mcp=step.tool_name==='call_mcp_tool' && params?.ServerName && params?.ToolName;
        if(params || step.state!=='DONE')events.push(tool(id,mcp?params.ServerName+'__'+params.ToolName:step.tool_name || info.name,mcp?params.Arguments:params));
        if(['DONE','ERROR','FAILED'].includes(step.state))events.push(returned(id,info.output ?? info.error,step.state!=='DONE'));
      }
      if(step?.step_type==='agent_response' && step.text_delta)events.push(answer(step.text_delta,true));
      if(event.event==='result'){
        if(result?.status!=='SUCCESS')return failed(result?.error);
        if(!result.response && !finalText && result.denied_actions?.length)return failed('Antigravity 拒绝工具调用，未返回正文。请检查 CLI 工具权限。');
        if(result.conversation_id!==observed)events.push(connected(result.conversation_id));
        if(result.response && !finalText)events.push(answer(result.response));
        finalText=result.response || finalText;complete=true;failure=null;
      }
      return events;
    }
    if(provider==='muse'){
      const {payload_type:type,payload:p,stream}=event;
      if(stream?.kind!=='session'||!p)return [];
      if(!observed)events.push(connected(stream.id));
      if(stream.id!==observed)throw Error('Muse 会话 ID 不一致');
      if(type==='run.terminal.completed'){
        events.push(answer(p.text));complete=true;failure=null;
      }else if(type?.startsWith('run.terminal.'))return failed(p.error || p.message || p.reason || type);
      else if(type==='run.tool.started')events.push(tool(p.call_id,p.name,p.arguments));
      else if(type==='run.tool.completed')events.push(returned(p.call_id,p.output,p.is_error));
      return events;
    }
    if(provider==='trae'){
      if(event.type==='thread.started')return connected(event.thread_id);
      if(event.type==='turn.failed'||event.type==='error')return failed(event.error || event.message);
      if(event.type==='turn.completed'){complete=true;failure=null;}
      const item=event.item,done=event.type==='item.completed';
      if(!item || (!done && event.type!=='item.started'))return [];
      if(done && item.type==='agent_message')return answer(item.text);
      if(done && item.type==='reasoning' && item.text)return output('thinking','thinking',{thinking:item.text});
      if(['command_execution','mcp_tool_call','file_change','web_search'].includes(item.type)){
        const args=item.command ?? item.arguments ?? item.changes ?? item.query;
        if(!done)return tool(item.id,item.tool || item.type,args);
        return returned(item.id,item.aggregated_output ?? item.result ?? item.error ?? args,item.status==='failed'||Boolean(item.exit_code));
      }
      return [];
    }
    if(provider==='gemini') {
      if(event.type==='init')return connected(event.session_id);
      if(event.type==='message'&&event.role==='assistant')return answer(event.content,event.delta===true);
      if(event.type==='tool_use'){finalText='';complete=false;return tool(event.tool_id,event.tool_name,event.parameters);}
      if(event.type==='tool_result')return returned(event.tool_id,event.output || event.error?.message,event.status==='error');
      if(event.type==='error')return event.severity==='warning'?output('warning','system',{text:event.message}):failed(event.message);
      if(event.type==='result'){complete=event.status==='success';if(!complete)return failed(event.error);failure=null;}
    }else if(['cursor','qwen','grok','qoder'].includes(provider)) {
      if(['grok','qoder'].includes(provider) && event.parent_tool_use_id)return [];
      if(event.type==='system'&&event.session_id)return event.session_id===observed?[]:connected(event.session_id);
      if(event.type==='thinking'&&event.text)return output('thinking','thinking',{thinking:event.text});
      if(provider==='grok' && event.type==='thinking' && event.subtype==='completed')return [];
      if(event.type==='assistant') {
        const parts=Array.isArray(event.message?.content)?event.message.content:[{type:'text',text:event.message?.content}];
        // Qoder echoes a failed inference in an assistant frame before the terminal error.
        if(provider==='qoder' && parts.length===1 && /^inference\.remoteChat\.stream failed \(\d{3}\):/.test(parts[0]?.text))return [];
        finalText=textOf(parts);if(finalText)sawAssistantText=true;complete=false;
        for(const part of parts){
          if(part.type==='text')events.push(output('assistant.message','output',{text:part.text}));
          if(part.type==='thinking')events.push(output('thinking','thinking',{thinking:part.thinking}));
          if(part.type==='tool_use'){
            const indirect=provider==='qwen' && part.name==='tool_call' && typeof part.input?.name==='string';
            events.push(indirect?tool(part.id,part.input.name,part.input.arguments):tool(part.id,part.name,part.input));
          }
        }
        return events;
      }
      if(event.type==='user')return (event.message?.content || []).filter?.(part=>part.type==='tool_result').map(part=>returned(part.tool_use_id,textOf(part.content),part.is_error));
      if(event.type==='tool_call') {
        const name=Object.keys(event.tool_call || {})[0],call=event.tool_call?.[name] || {};
        // Grok and Cursor can send compound IDs separated by a newline.
        // Keep a stable pairing key without storing a multiline identifier.
        const id=typeof event.call_id==='string' && /[\r\n]/.test(event.call_id)
          ? 'call-'+createHash('sha256').update(event.call_id).digest('hex') : event.call_id;
        if(event.subtype==='completed')return returned(id,call.result,call.result?.error!=null);
        if(provider==='grok' && name==='function'){
          let args=call.arguments;
          if(typeof args==='string')try{args=JSON.parse(args);}catch{ /* Keep partial arguments as text. */ }
          if(call.name==='use_tool' && typeof args?.tool_name==='string')return tool(id,args.tool_name,args.tool_input);
          return tool(id,call.name,args);
        }
        if(name==='mcpToolCall' && call.args?.name)return tool(id,call.args.name,call.args.args);
        return tool(id,name,call.args);
      }
      if(event.type==='error')return failed(event.error || event.message);
      if(event.type==='result'){
        complete=(event.subtype==='success' || (['grok','qoder'].includes(provider) && !event.subtype && typeof event.result==='string'))&&event.is_error!==true;
        if(!complete){
          const detail=provider==='qoder' && Array.isArray(event.errors) && event.errors[0];
          if(typeof detail==='string' && detail.includes('(403)') && detail.includes('qoder.com/pricing'))
            return failed('Qoder 拒绝了模型请求（403），请检查当前账号的套餐权益和模型访问权限。');
          return failed(event.error || event.result || detail);
        }
        failure=null;
        if(provider==='qwen' && outputSchema) {
          if(!Object.hasOwn(event,'structured_result'))return failed('Qwen Code 未返回已验证的 structured_result');
          finalText=JSON.stringify(event.structured_result);
        } else if(event.result&&(provider!=='cursor'||!sawAssistantText))finalText=event.result;
        if(event.session_id && !observed)events.push(connected(event.session_id));
        if(!sawAssistantText && typeof finalText==='string' && finalText)events.push(answer(finalText));
        return events.length?events:output('result','system');
      }
    }else if(provider==='kimi') {
      // Kimi Code 2 emits the actual native ID in its terminal resume hint.
      // Earlier content cannot be treated as confirmation of a platform UUID.
      if(event.role==='meta'&&event.type==='session.resume_hint'){complete=Boolean(finalText);return connected(event.session_id);}
      if(event.role==='meta'&&event.type==='turn.step.retrying')return output('system','error',{text:{attempt:event.failed_attempt,nextAttempt:event.next_attempt,status:event.status_code,message:event.error_message}},{subtype:'api_retry'});
      if(event.role==='assistant') {
        if(event.content)events.push(answer(event.content));
        for(const call of event.tool_calls || [])events.push(tool(call.id,call.function?.name,call.function?.arguments));
        complete=false;failure=null;
      }
      if(event.role==='tool')events.push(returned(event.tool_call_id,event.content));
      if(event.type==='error')events.push(failed(event.error || event.message));
      return events;
    }else if(provider==='pi') {
      if(event.type==='session')return connected(event.id);
      if(event.type==='message_end'&&event.message?.role==='assistant'){
        if(['error','aborted'].includes(event.message.stopReason))return failed(event.message.errorMessage || event.message.stopReason);
        const thinking=event.message.content?.filter(p=>p.type==='thinking').map(p=>p.thinking).join('\n');
        if(thinking)events.push(output('thinking','thinking',{thinking}));
        const text=textOf(event.message.content);if(text)events.push(answer(text));failure=null;return events;
      }
      if(event.type==='tool_execution_start')return tool(event.toolCallId,event.toolName,event.args);
      if(event.type==='tool_execution_end')return returned(event.toolCallId,textOf(event.result?.content),event.isError);
      if(event.type==='auto_retry_end'&&!event.success)return failed(event.finalError);
      if(event.type==='agent_end')complete=event.willRetry!==true&&!failure;
      if(event.type==='agent_settled'){complete=!event.aborted&&!failure;if(event.aborted)return failed('Pi 已中止执行');}
    }else if(provider==='opencode') {
      if(event.sessionID&&!observed)events.push(connected(event.sessionID));
      const part=event.part || {};
      if(event.type==='text')events.push(answer(part.text,true));
      if(event.type==='reasoning')events.push(output('thinking','thinking',{thinking:part.text}));
      if(event.type==='tool_use'){
        const id=part.callID || part.id || part.partID;
        events.push(tool(id,part.tool,part.state?.input));
        if(['completed','error'].includes(part.state?.status))events.push(returned(id,part.state.output || part.state.error,part.state.status==='error'));
      }
      if(event.type==='step_start'){finalText='';complete=false;}
      if(event.type==='step_finish'&&part.reason==='stop'){complete=true;failure=null;}
      if(event.type==='error')events.push(failed(event.error?.data || event.error));
      return events;
    }
    return output(event.type || 'provider.event','system');
  };
  // Persist contiguous stream deltas together, within the execution content limit.
  let pending=null;
  const normalize=frame=>{
    const step=provider==='antigravity' && frame.step_update;
    if(step?.step_type==='agent_response' && step.text_delta){
      if(step.conversation_id && observed && step.conversation_id!==observed)return [];
      const events=[];
      if(pending && (pending.step_update.step_index!==step.step_index ||
        pending.step_update.text_delta.length+step.text_delta.length>10000)){
        events.push(...parseFrame(pending));
        pending=null;
      }
      if(pending)pending.step_update.text_delta+=step.text_delta;
      else pending={...frame,step_update:{...step}};
      return events;
    }
    const thought=(provider==='cursor'||provider==='grok') && frame.type==='thinking' && frame.subtype==='delta';
    const delta=provider==='gemini' && frame.type==='message' && frame.role==='assistant' && frame.delta;
    if(thought || delta){
      const field=thought?'text':'content';
      pending ??= {...frame,[field]:''};
      pending[field]+=frame[field] || '';
      if(pending[field].length<10000)return [];
      const batch=pending;pending=null;
      return parseFrame(batch);
    }
    if(!pending)return parseFrame(frame);
    const batch=pending;pending=null;
    return [parseFrame(batch),parseFrame(frame)].flat().filter(Boolean);
  };
  return {normalize,belongs,getTerminalFailure:()=>failure,getFinal:()=>{if(!complete)throw new Error('Provider 未返回明确的完成事件');if(!observed)throw new Error('Provider 未确认成员会话 ID');return finalText;}};
}

export function nativeModelWithEffort({provider,model,effort}) {
  if(!effort)return model;
  if(provider==='opencode')return model.split('#')[0]+'#'+effort;
  if(provider==='cursor'){
    if(/-(none|minimal|low|medium|high|xhigh|max)(-fast)?$/.test(model))return model.replace(/-(none|minimal|low|medium|high|xhigh|max)(-fast)?$/,(_,old,fast)=>'-'+effort+(fast || ''));
    if(model.endsWith(']')&&model.includes('[')){const offset=model.indexOf('['),parts=model.slice(offset+1,-1).split(',').filter(x=>x.trim()&&!x.trim().startsWith('effort='));return model.slice(0,offset)+'['+[...parts,'effort='+effort].join(',')+']';}
    return model+'[effort='+effort+']';
  }
  return model;
}

function openCodeSettings(raw) {
  const errors=[];
  const settings=parseJsonc(raw,errors,{allowTrailingComma:true});
  if(errors.length || !settings || typeof settings!=='object' || Array.isArray(settings)) throw new Error('OpenCode 配置不是有效 JSONC 对象');
  return settings;
}

// Keep credentials and session storage native. Only replace the config search roots.
async function prepareOpenCodeHome(environment,temporary,cwd) {
  const base=environment.XDG_CONFIG_HOME || join(environment.HOME || homedir(),'.config');
  async function project(source,target,required=false){
    let raw;
    try { raw=await readFile(source,'utf8'); }
    catch(error){if(!required && error.code==='ENOENT')return;throw new Error('OpenCode 用户配置不可读取');}
    const settings=openCodeSettings(raw);
    const projected=userPreferences(settings,['agent','command','tools']);
    // OpenCode expands file references relative to the config file it loads.
    const content=JSON.stringify(projected,(_key,value)=>typeof value==='string'
      ? value.replace(/\{file:([^}]+)\}/g,(match,path)=>isAbsolute(path)||path.startsWith('~')?match:'{file:'+resolve(dirname(source),path)+'}') : value);
    await writeFile(target,content,{mode:0o600});
  }
  async function directory(source,target){
    await mkdir(target,{recursive:true,mode:0o700});
    for(const file of ['config.json','opencode.json','opencode.jsonc']) await project(join(source,file),join(target,file));
    await referenceFile(join(source,'AGENTS.md'),join(target,'AGENTS.md'));
  }
  await directory(join(base,'opencode'),join(temporary,'opencode'));
  if(environment.OPENCODE_CONFIG_DIR){
    const target=join(temporary,'custom');await directory(resolve(cwd,environment.OPENCODE_CONFIG_DIR),target);environment.OPENCODE_CONFIG_DIR=target;
  }
  if(environment.OPENCODE_CONFIG){
    const target=join(temporary,'explicit.json');await project(resolve(cwd,environment.OPENCODE_CONFIG),target,true);environment.OPENCODE_CONFIG=target;
  }
  environment.XDG_CONFIG_HOME=temporary;
}

export async function runPortableCli(input,api) {
  return withPortableStopHook(input,value=>runPortableProcess(value,api));
}

async function runPortableProcess(input,api) {
  const {provider}=input.runtime;
  if(!['kimi','opencode'].includes(provider) && !(input.formatCorrection && provider==='cursor')) return invokePortableCli(input,api);
  const home=await mkdtemp(join(tmpdir(),'baton-'+provider+'-'));
  try { return await invokePortableCli(input,api,home); }
  finally { await rm(home,{recursive:true,force:true}); }
}

async function invokePortableCli(input,api,privateHome) {
  const {runtime,traceDirectory,session:requested}=input,provider=runtime.provider;
  if(!PORTABLE_RUNTIME_IDS.includes(provider) && !HEADLESS_RUNTIME_IDS.includes(provider))throw new Error('不支持的原生 CLI');
  if(!runtime.extensionSelection && ((runtime.extensionManifest || []).length || runtime.skillPaths?.length || runtime.pluginPaths?.length || runtime.mcpConfigPaths?.length))throw new Error('扩展路径缺少冻结的员工选择');
  const requestedDirectories=input.contextDirectories ?? [];
  if(!Array.isArray(requestedDirectories)||[traceDirectory,...requestedDirectories].some(path=>typeof path!=='string'||!isAbsolute(path)||/[\0\r\n]/.test(path)))throw new Error('执行上下文目录必须是绝对路径数组');
  const contextDirectories=[...new Set([traceDirectory,...requestedDirectories])];
  const command=runtime.executable || RUNTIME_PROVIDERS[provider].command;
  const environment=cliEnvironment(command,input.configuredEnvironment,input.environment?{environment:input.environment}:{});
  environment.PWD=input.workspacePath;
  if(HEADLESS_RUNTIME_IDS.includes(provider)){
    const session=requested || {sessionId:randomUUID(),resume:false};
    if(!nativeSessionId(session.sessionId))throw Error('会话 ID 无效');
    environment.BATON_TRACE_OUTPUT_DIR=input.deliveryDirectory ?? join(traceDirectory,'output');
    return withHeadlessCli(input,environment,session,({args,stdin})=>{
      const diagnosticPrompt=[input.systemPrompt,input.prompt].filter(Boolean);
      const events=portableEvents(provider,{session,outputSchema:input.outputSchema,content:fields=>api.content(fields,diagnosticPrompt)});
      return api.execute({...input,command,args,cwd:input.workspacePath,env:environment,stdin,
        lineReader:readNativeJsonl,provider:RUNTIME_PROVIDERS[provider].label,session,diagnosticPrompt,failEarlyAuthentication:true,
        loginCommand:RUNTIME_PROVIDERS[provider].command+' login',
        normalizeEvent(frame){input.observeUsage?.(frame);return events.normalize(frame);},
        getFinal:events.getFinal,getTerminalFailure:events.getTerminalFailure});
    },memberContext(input));
  }
  if(provider==='opencode')await prepareOpenCodeHome(environment,privateHome,input.workspacePath);
  if(provider==='kimi' && runtime.effort)environment.KIMI_MODEL_THINKING_EFFORT=runtime.effort;
  let hostContext=provider==='cursor'?await prepareCursorHome(input,environment):'';
  if(provider==='gemini')hostContext=await prepareGeminiHome(input,environment);
  hostContext ||= await preparePortableConnectionProfile(input,environment,memberContext(input),privateHome);
  // Clear only invocation-owned files before checking ambient configuration.
  if(provider==='cursor')await rm(join(environment.HOME,'.cursor','mcp.json'),{force:true});
  if(provider==='gemini')await rm(join(environment.GEMINI_CLI_HOME,'.gemini','skills'),{recursive:true,force:true});
  if(provider==='qwen')await rm(join(environment.QWEN_HOME,'skills'),{recursive:true,force:true});
  if(provider==='kimi'||provider==='pi')await rm(join(provider==='kimi'?environment.KIMI_CODE_HOME:environment.PI_CODING_AGENT_DIR,'mcp.json'),{force:true});
  for(const config of [provider==='qwen'?environment.QWEN_HOME:provider==='gemini'?join(environment.GEMINI_CLI_HOME,'.gemini'):provider==='kimi'?environment.KIMI_CODE_HOME:null].filter(Boolean))await rm(join(config,'agents'),{recursive:true,force:true});
  await assertPortableExtensionIsolation(provider,input.workspacePath,environment);
  const extensions=await preparePortableExtensions(input),nativeConfig=await configurePortableExtensions(input,environment,extensions);
  const session=requested || {sessionId:randomUUID(),resume:false};
  if(!nativeSessionId(session.sessionId))throw new Error('会话 ID 无效');
  const instructions=join(traceDirectory,'baton-instructions.md');
  const schema=input.outputSchema && provider!=='qwen'?`\n返回符合以下 JSON Schema 的 JSON，不包含代码围栏：\n${JSON.stringify(input.outputSchema)}`:'';
  // Qwen registers a terminal tool from --json-schema; a plain-text JSON instruction would compete with it.
  const applicationInstructions=[provider!=='qwen' && hostContext,input.systemPrompt || ''].filter(Boolean).join('\n')+schema;
  await input.onPrompt?.({...input,systemPrompt:applicationInstructions});
  await writeFile(instructions,applicationInstructions,{mode:0o600});
  const prompt=provider==='cursor'?`[应用指令]\n${hostContext}\n${input.systemPrompt || ''}${schema}\n\n[本轮输入]\n${input.prompt}`:input.prompt;
  if(provider==='gemini')environment.GEMINI_SYSTEM_MD=instructions;
  if(provider==='opencode'){
    const user=userPreferences(openCodeSettings(environment.OPENCODE_CONFIG_CONTENT || '{}'),['agent','tools','command']);
    const {agents,policies,...configuration}=nativeConfig;
    const userPolicies=(user.policies || []).filter(policy=>!['mcp.use','skill.use'].includes(policy.action));
    const primary={mode:'primary',system:applicationInstructions};
    if(input.formatCorrection)primary.permissions=[{action:'*',resource:'*',effect:'deny'}];
    environment.OPENCODE_CONFIG_CONTENT=JSON.stringify({...user,update:'disable',...configuration,policies:[...userPolicies,...policies],agents:{...agents,baton:primary},...(input.stopHook?{plugins:[input.stopHook.plugin]}:{})});
  }
  let args;
  if(provider==='cursor'){
    const plugins=extensions.plugins;
    if(input.formatCorrection){
      // Cursor's --mode ask persists on a resumed session. Attach a
      // process-local plugin instead, so the next business turn can edit.
      const manifest=join(privateHome,'.cursor-plugin'),hooks=join(privateHome,'hooks');
      await Promise.all([mkdir(manifest),mkdir(hooks)]);
      await writeFile(join(manifest,'plugin.json'),JSON.stringify({name:'baton-format-correction',version:'1.0.0',hooks:'./hooks/hooks.json'}),{mode:0o600});
      await writeFile(join(hooks,'hooks.json'),JSON.stringify({version:1,hooks:{preToolUse:[{command:'exit 2'}]}}),{mode:0o600});
    }
    const options=input.formatCorrection?['--plugin-dir',privateHome]:['--force','--approve-mcps',...(input.stopHook?['--plugin-dir',input.stopHook.dir]:[]),...plugins.flatMap(path=>['--plugin-dir',path])];
    args=['--print','--trust',...options,'--output-format','stream-json',...(session.resume?['--resume',session.sessionId]:[])];
  }
  if(provider==='gemini'){
    if(geminiLocalAccess(input))contextDirectories.push(parsePath(resolve(input.workspacePath)).root);
    args=['--skip-trust','--extensions','none','--output-format','stream-json','--approval-mode',input.formatCorrection?'default':'yolo',...(session.resume?['--resume',session.sessionId]:[])];
    if(input.formatCorrection){
      const policy=join(traceDirectory,'format-correction-policy.toml');
      await writeFile(policy,'[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n',{mode:0o600});
      args.push('--admin-policy',policy);
    }
  }
  if(provider==='qwen'){
    args=['--output-format','stream-json','--approval-mode','yolo','--append-system-prompt',applicationInstructions,...(session.resume?['--resume',session.sessionId]:[])];
    if(input.outputSchema)args.push('--json-schema',input.schemaPath?'@'+input.schemaPath:JSON.stringify(input.outputSchema));
  }
  if(provider==='kimi'){
    // This process has its own filtered copy of config.toml for a correction.
    // Install only the application-owned hook after checking ambient hooks.
    if(input.stopHook){
      const hooks=['SessionStart','Stop','PreToolUse'].map(event=>'\n[[hooks]]\nevent = '+JSON.stringify(event)+'\ncommand = '+JSON.stringify(input.stopHook.command+' kimi '+event)+'\n').join('');
      await writeFile(join(environment.KIMI_CODE_HOME,'config.toml'),hooks,{flag:'a',mode:0o600});
    }
    if(input.formatCorrection)await writeFile(join(environment.KIMI_CODE_HOME,'config.toml'),'\n[[hooks]]\nevent = "PreToolUse"\ncommand = "exit 2"\n',{flag:'a',mode:0o600});
    const context=memberContext(input),active=join(context,'instructions.md');
    await mkdir(context,{recursive:true,mode:0o700});await writeFile(active,(input.systemPrompt || '')+schema,{mode:0o600});
    const agent=join(traceDirectory,'baton-agent.md');await writeFile(agent,`---\nname: baton\ndescription: Baton 当前成员\n---\n\${base_prompt}\n\n每次开始处理用户输入之前，必须读取应用维护的系统指令文件 ${active} 并遵循当前内容。这是本会话的应用指令来源，后续轮次该文件会更新。\n`,{mode:0o600});
    const emptySkills=extensions.skillsRoot;
    args=['-p',input.prompt,'--output-format','stream-json',...(extensions.skills.length?[...new Set(extensions.skills.map(skill=>dirname(skill.path)))].flatMap(path=>['--skills-dir',path]):['--skills-dir',emptySkills]),...(session.resume?['--session',session.sessionId]:['--agent-file',agent])];
  }
  if(provider==='pi'){
    const sessions=join(input.workspacePath,'.baton','pi-sessions');await mkdir(sessions,{recursive:true,mode:0o700});
    const toolOptions=input.formatCorrection?['--no-tools','--no-mcp']:['--extension','builtin:mcp',...(nativeConfig.piExtension?['--extension',nativeConfig.piExtension]:[])];
    args=['--mode','json','--no-extensions',...(input.stopHook?['--extension',input.stopHook.module]:[]),...toolOptions,'--no-skills',...extensions.skills.flatMap(skill=>['--skill',skill.path]),'--no-prompt-templates','--no-approve','--session-dir',sessions,'--append-system-prompt',instructions,...(session.resume?['--session',session.sessionId]:[]),...(runtime.effort?['--thinking',runtime.effort]:[])];
  }
  if(provider==='opencode')args=['run','--standalone','--format','json','--auto','--agent','baton',...(session.resume?['--session',session.sessionId]:[])];
  if(['gemini','qwen'].includes(provider))args.push(...contextDirectories.flatMap(path=>['--include-directories',path]));
  if(provider==='cursor')args.push(...contextDirectories.flatMap(path=>['--add-dir',path]));
  if(runtime.model)args.push('--model',nativeModelWithEffort(runtime));
  const diagnosticPrompt=[input.systemPrompt,input.prompt].filter(Boolean);
  if(provider==='opencode'&&session.resume){
    // v2 run --session silently creates a missing ID. Check that exact native
    // session first. Discard the sanitized export as a stream: no transcript
    // copy, JSON stringify, memory-sized history, or platform session guessing.
    const discard=async function*(stream){for await(const chunk of stream){void chunk;}};
    await api.execute({...input,command,args:['session','export','--standalone','--sanitize',session.sessionId],cwd:input.workspacePath,env:environment,stdin:undefined,lineReader:discard,provider:'OpenCode',session,diagnosticPrompt,failEarlyAuthentication:true,normalizeEvent:()=>null,getFinal:()=> 'session exists',idleTimeoutMs:30000});
  }
  const events=portableEvents(provider,{session,outputSchema:input.outputSchema,content:fields=>api.content(fields,diagnosticPrompt)});
  // Account for native usage even when content normalization returns no public event.
  const normalizeEvent = frame => {
    if (!events.belongs(frame)) return [];
    input.observeUsage?.(frame);
    const normalized=events.normalize(frame);
    if(provider==='cursor' && input.stopHook && frame.type==='result' && frame.subtype==='success' && !frame.is_error){
      input.stopHook.observeFinal(events.getFinal());
    }
    return normalized;
  };
  const execute=()=>api.execute({...input,command,args,cwd:input.workspacePath,env:environment,
    stdin:provider==='kimi'?undefined:prompt,lineReader:readNativeJsonl,provider:RUNTIME_PROVIDERS[provider].label,session,diagnosticPrompt,failEarlyAuthentication:true,normalizeEvent,
    getFinal:events.getFinal,getTerminalFailure:events.getTerminalFailure});
  return provider==='gemini'?runWithGeminiSchema(input,environment,execute):execute();
}
