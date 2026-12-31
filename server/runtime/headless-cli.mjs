// Native one-turn clients. Config belongs to the invocation, never to the
// checkout or the operator's global MCP files. No implicit "latest" resume.
import {join} from 'node:path';
import {mkdir, writeFile, rm, mkdtemp} from 'node:fs/promises';
import {tmpdir,homedir} from 'node:os';
import {preparePortableExtensions,referenceNativeFile,writeNativeJson} from './portable-extensions.mjs';

const json = JSON.stringify;
const toml = value => typeof value === 'object' && !Array.isArray(value)
  ? '{'+Object.entries(value).map(([key,v])=>json(key)+' = '+toml(v)).join(', ')+'}'
  : json(value);

export async function withHeadlessCli(input, env, session, invoke, context) {
  const {runtime:{provider,model,effort},workspacePath,outputSchema,schemaPath}=input;
  const {servers,skills}=await preparePortableExtensions(input);
  const skillIndex=skills.map(({name,path})=>name+' → '+join(path,'SKILL.md')).join('\n');
  const systemPrompt=[input.systemPrompt,skillIndex && '可按需读取以下 Skill：\n'+skillIndex,
    provider==='qoder' && outputSchema && '返回符合以下 JSON Schema 的 JSON：'+json(outputSchema)].filter(Boolean).join('\n');
  await input.onPrompt?.({...input,systemPrompt});
  const combined=systemPrompt?'[应用指令]\n'+systemPrompt+'\n\n[本轮输入]\n'+input.prompt:input.prompt;
  const {sessionId:id,resume}=session;
  const args=[], option=(key,value)=>{if(value)args.push(key,value);};
  let stdin;
  const home=env.HOME || homedir();
  const dir=await mkdtemp(join(tmpdir(),'baton-'+provider+'-'));
  try {
    if(provider==='antigravity'){
      // agy has no per-command mcp-config flag. Use its own config root,
      // sharing only the native account and conversation store.
      env.HOME=dir;
      const config=join(dir,'.gemini');
      await writeNativeJson(join(config,'config/mcp_config.json'),{mcpServers:servers});
      for(const file of ['antigravity-cli','antigravity-unified-session','config/config.json','google_accounts.json','oauth_creds.json'])
        await referenceNativeFile(join(home,'.gemini',file),join(config,file));
      if(process.platform==='darwin')await referenceNativeFile(join(home,'Library/Keychains'),join(dir,'Library/Keychains'));
      args.push('--no-server','--mode','auto','--output-format','stream-json');
      // Headless turns cannot answer approval dialogs. Scope approval to Baton
      // bridges supplied for this turn, leaving external tools and shell rules alone.
      const allow=Object.keys(input.historyMcp?.servers || {}).map(name=>'mcp('+name+'/*)');
      if(allow.length)args.push('--settings',json({permissions:{allow}}));
      option('--conversation',resume && id);
      option('--json-schema',outputSchema && json(outputSchema));
      option('--effort',effort);
      args.push('--print',combined);
    } else if(provider==='grok'){
      const source=env.GROK_HOME || join(home,'.grok');
      env.GROK_HOME=dir;
      await referenceNativeFile(join(source,'auth.json'),join(dir,'auth.json'));
      // Grok 2 stores the resumable session in agent-host, separate from prompt history.
      for(const name of ['sessions','agent-host']) {
        await mkdir(join(context,name),{recursive:true,mode:0o700});
        await referenceNativeFile(join(context,name),join(dir,name));
      }
      await writeFile(join(dir,'config.toml'),'mcp_servers = '+toml(servers)+'\n',{mode:0o600});
      args.push('--output-format','stream-json','--permission-mode','auto',resume?'--resume':'--session-id',id);
      option('--rules',systemPrompt);
      option('--json-schema',outputSchema && json(outputSchema));
      option('--reasoning-effort',effort);
      const path=join(dir,'request.txt');
      await writeFile(path,input.prompt,{mode:0o600});
      args.push('--prompt-file',path);
    } else if(provider==='muse'){
      const path=join(dir,'request.txt');
      await writeFile(path,combined,{mode:0o600});
      args.push('exec','--json','--no-foreign-personal-context','--session-id',id,'--prompt-file',path,'--workspace',workspacePath);
      option('--output-schema',outputSchema && schemaPath);
      option('--reasoning-effort',effort);
      // Muse rejects literal values under mcpServers.*.env. Refer to
      // invocation-only variables, including for the per-turn history socket.
      let next=0;
      for(const [name,server] of Object.entries(servers)){
        const refs={};
        for(const [key,value] of Object.entries(server.env || {})){
          const variable='BATON_MUSE_ENV_'+next++;
          env[variable]=value;
          refs[key]='${'+variable+'}';
        }
        args.push('-c','mcpServers.'+name+'='+json({...server,env:refs}));
      }
    } else if(provider==='trae'){
      args.push('exec','--json','--skip-git-repo-check','--permission-mode','auto');
      if(effort)args.push('-c','model_reasoning_effort='+json(effort));
      args.push('-c','mcp_servers='+toml(servers));
      option('--output-schema',outputSchema && schemaPath);
      if(resume)args.push('resume',id);
      stdin=combined;
    } else if(provider==='qoder'){
      const path=join(dir,'mcp.json');
      await writeNativeJson(path,{mcpServers:servers});
      args.push('--print','--output-format','stream-json','--permission-mode','auto','--strict-mcp-config','--mcp-config',path,resume?'--resume':'--session-id',id);
      option('--append-system-prompt',systemPrompt);
      option('--reasoning-effort',effort);
      stdin=input.prompt;
    } else throw Error('未知 CLI');
    option('--model',model);
    return await invoke({args,stdin});
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
}
