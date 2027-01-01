#!/usr/bin/env node
import { workflowNodes } from '../client/workflow-description.mjs';
import {mcpToolPage} from '../client/mcp-tool-page.mjs';
import {RUNTIME_PROVIDERS} from "../client/runtime-providers.mjs";
import { pathToFileURL } from 'node:url';
import { realpath, open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resources, documentation, guide } from './commands.mjs';
import { queryScalar } from '../client/contracts/queries.mjs';
import { pluginSourceIssue } from '../client/contracts/plugins.mjs';
import { contracts } from '../client/contracts/index.mjs';
import { CliError, usage, createClient, readBounded, readInput, validateInput } from './client.mjs';
import { formatOutput, formatError } from './output.mjs';
import { uploadAttachments, executeCommunication, workspaceRead, resourceId as validResourceId } from './workspace.mjs';
import { readPassword } from './password.mjs';
import { collaborationRecords } from '../client/console-projections.mjs';

function parse(argv) {
  const args = [], flags = {};
  const switches = new Set(['help', 'yes', 'online', 'all', 'password-stdin', 'json', 'archived', 'start', 'refresh', 'follow', 'full', 'runtime']);
  const values = new Set(['file', 'session-file', 'username', 'page', 'search', 'endpoint-file', 'status', 'run', 'workflow', 'project', 'role', 'team', 'usage', 'client-request-id', 'agent', 'event', 'before', 'at', 'limit', 'kind', 'path', 'output', 'offset', 'attachment', 'artifact']);
  values.add('oauth'); values.add('memory'); values.add('target'); values.add('older-than-days');
  for (const key of ['from','to','by']) values.add(key);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { args.push(arg); continue; }
    const key = arg.slice(2);
    if ((!switches.has(key) && !values.has(key)) || Object.hasOwn(flags, key)) throw usage('未知或重复选项；不接受 --password 或内联JSON');
    if (switches.has(key)) flags[key] = true;
    else { if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw usage(`--${key} 缺少值`); flags[key] = argv[++i]; }
  }
  return { args, flags };
}
const keyFields = (input, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
const asksForHelp = ({ args: [group, operation], flags }) => !group || ['help', 'schema'].includes(group) || flags.help || !operation && (group === 'auth' || Object.hasOwn(resources, group));

export async function execute(argv, options = {}) { return executeParsed(parse(argv), options); }
async function executeParsed({ args, flags }, { stdin = process.stdin, stderr = process.stderr, fetcher, home, signal, pollMs } = {}) {
  const [group, operation, id] = args;
  if (asksForHelp({ args, flags })) {
    if (args.length > 3) throw usage('帮助参数过多');
    try { return documentation(['help', 'schema'].includes(group) ? operation : group, ['help', 'schema'].includes(group) ? id : operation); }
    catch { throw usage('不存在此帮助主题'); }
  }
  const allowed = ['session-file', 'json', 'endpoint-file'];
  if (group === 'usage') {
    if (args.length !== 1) throw usage('usage 不接受资源 ID');
    allowed.push('from','to','by');
  } else if (group === 'auth') {
    if (args.length !== 2 || !Object.hasOwn(contracts.auth, operation)) throw usage('auth 仅支持 login/status/logout');
    if (operation === 'login') allowed.push('username', 'password-stdin');
  } else {
    if (!Object.hasOwn(resources, group) || !resources[group].operations.includes(operation)) throw usage('不存在此配置命令');
    if (group === 'notifications') {
      if (args.length !== 2) throw usage('notifications 不接受资源 ID');
    } else if(group==='storage') {
      if(operation==='update') allowed.push('yes');
      if(operation==='clean') allowed.push('target','older-than-days','yes');
      if(args.length!==2) throw usage('storage 不接受资源 ID');
    }
    else if (group === 'agents' && ['memories','update-memory','delete-memory'].includes(operation)) {
      if (args.length!==3 || !id.trim()) throw usage('需要员工 ID 或唯一名称');
      if (operation==='memories') allowed.push('search','page','all');
      else {
        allowed.push('memory',operation==='update-memory'?'file':'yes');
        if (!/^[a-f0-9]{64}$/.test(flags.memory || '')) throw usage('请通过 --memory 指定 memories 返回的记忆 ID');
        if (operation==='delete-memory' && !flags.yes) throw usage('删除记忆需要显式 --yes');
      }
    }
    else if (operation === 'usage') {
      if (args.length !== 3 || !validResourceId(id)) throw usage('需要精确资源 ID');
      allowed.push(...Object.keys(resources[group].operationInputs.usage.query));
    }
    else if (['get', 'update', 'delete', 'test', 'update-status', 'check-update', 'upgrade', 'start', 'terminate', 'stop-execution', 'stop-discussion', 'progress', 'timeline', 'collaboration', 'questions', 'message', 'reply', 'artifacts', 'trigger', 'triggers', 'members', 'tools', 'check-compatibility', 'pause', 'resume', 'retry-now', 'retry-failed-node', 'retry-orchestration', 'pin', 'unpin', 'archive', 'unarchive', 'console', 'console-content', 'files', 'file', 'download', 'changes', 'diff', 'attachment', 'artifact', 'read', 'retry'].includes(operation)) { if (args.length !== 3 || !(group === 'runtimes' && Object.values(RUNTIME_PROVIDERS).some(item=>item.label===id)) && !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw usage('需要精确资源ID，不能使用名称或路径'); }
    else if (operation === 'models') {
      if (args.length !== 3) throw usage('models 需要已支持的 Provider ID');
      validateInput({ provider: id }, contracts.runtimes.models.query, 'query');
    }
    else if (args.length !== 2) throw usage('此命令不接受额外参数');
    if (['create', 'update', 'import'].includes(operation)) allowed.push('file');
    if (group === 'runtimes' && operation === 'models') allowed.push('refresh');
    if (group === 'mcps' && operation === 'tools') allowed.push('oauth','refresh','search','page','all');
    if (operation === 'list') allowed.push('page', 'all', 'search');
    if (['plugins','mcps'].includes(group) && operation === 'list') allowed.push('usage');
    if (['plugins','mcps'].includes(group) && operation === 'list') allowed.push('online');
    if (group === 'agents' && operation === 'list') allowed.push('role', 'team', 'status');
    if (group !== 'notifications' && ['delete', 'terminate', 'test', 'upgrade'].includes(operation)) allowed.push('yes');
    if (group === 'automations' && ['list','triggers'].includes(operation)) allowed.push('status', 'page', 'all');
    if(['tasks','communications'].includes(group)) {
      if(operation==='console')allowed.push('agent','before','follow');
      if(operation==='console-content')allowed.push('event');
      if(operation==='attachment')allowed.push('attachment','output');
    }
    if(group==='communications') {
      if(['message','read','retry','stop-execution','stop-discussion'].includes(operation))allowed.push('file');
      if(operation==='message')allowed.push('client-request-id');
      if(operation==='get')allowed.push('page','all');
      if(operation==='get' && flags.before!==undefined)throw usage('communications get 已改用 --page 翻页', '默认读取最新 20 条、最新在前；--page N 读取更早的第 N 页，--all 读取全部。');
    }
    if (group === 'tasks') {
      if (['create','update','list','move','update-project'].includes(operation)) allowed.push('project');
      if (['move','create-project','update-project'].includes(operation)) allowed.push('file');
      if (operation==='projects') allowed.push('search');
      if (operation==='update-project' && !flags.project) throw usage('需要 --project ID_OR_NAME');
      if (['create','update'].includes(operation)) allowed.push('start', 'workflow');
      if (['retry-failed-node','stop-execution'].includes(operation))allowed.push('file');
      if(['files','file','download','diff'].includes(operation))allowed.push('path');
      if(operation==='files')allowed.push('offset');
      if(operation==='download')allowed.push('output');
      if(operation==='artifact')allowed.push('artifact','output');
      if(operation==='diff')allowed.push('full');
      if (['message', 'reply', 'members'].includes(operation)) allowed.push('file');
      if (['message', 'reply'].includes(operation)) allowed.push('client-request-id');
      if (operation === 'list') allowed.push('status', 'archived', 'workflow');
      if (['progress', 'timeline', 'collaboration', 'questions', 'message', 'reply', 'artifacts', 'terminate', 'stop-execution', 'members', 'pause', 'resume', 'retry-now', 'retry-failed-node', 'retry-orchestration', 'console', 'console-content', 'files', 'file', 'download', 'changes', 'diff', 'attachment', 'artifact'].includes(operation)) allowed.push('run');
      if (['collaboration', 'timeline', 'questions', 'artifacts'].includes(operation)) allowed.push('page', 'all');
      if (operation === 'timeline') allowed.push('before','at','limit','kind','runtime');
    }
  }
  if (Object.keys(flags).some(key => !allowed.includes(key))) throw usage('选项不适用于此命令；请查阅该命令 --help');
  if (flags.all && flags.page) throw usage('--all 与 --page 不能同时使用');
  const page = flags.page === undefined ? 1 : queryScalar(flags.page, 'integer');
  if (flags.page !== undefined) validateInput(page, contracts.tasks.list.query.properties.page, 'query.page');
  if (flags.run && !/^[A-Za-z0-9_-]{1,128}$/.test(flags.run)) throw usage('--run 需要精确执行ID');
  for(const key of ['agent','event','before','attachment','artifact'])if(flags[key]!==undefined && !(operation==='timeline' && key==='before') && !validResourceId(flags[key]))throw usage(`--${key} 需要精确 ID`);
  if (operation === 'timeline') {
    const query = keyFields(flags, ['kind', 'at', 'before']);
    if (flags.limit !== undefined) query.limit = queryScalar(flags.limit, 'integer');
    validateInput(query, contracts.tasks.timeline.query, 'query');
    if (flags.at && flags.before) throw usage('请提供一个有效的 --before 或 --at 时序图记录 ID');
  }
  if(operation==='console' && group==='tasks' && !flags.agent)throw usage('tasks console 需要 --agent 员工ID');
  if(operation==='console-content' && !flags.event)throw usage('console-content 需要 --event 事件ID');
  if(operation==='artifact' && !flags.artifact)throw usage('artifact 需要 --artifact 交付快照ID');
  if(operation==='attachment' && !flags.attachment)throw usage('attachment 需要 --attachment 附件ID');
  if(['file','download'].includes(operation) && !flags.path)throw usage('需要 --path 工作目录相对文件路径或本次 Run 的 Trace output 绝对文件路径');
  if(['download','attachment'].includes(operation) && !flags.output)throw usage('下载需要 --output 本机文件路径');
  if (flags.offset !== undefined) validateInput({ offset: queryScalar(flags.offset, 'integer') }, contracts.tasks.files.query, 'query');
  if(flags.follow && flags.before)throw usage('--follow 与 --before 不能同时使用');
  const client = createClient({ endpointFile: flags['endpoint-file'], sessionFile: flags['session-file'], fetcher, home });
  if (group === 'usage' || operation === 'usage' && group !== 'storage') {
    const query = new URLSearchParams(keyFields(flags,['from','to','by','run']));
    validateInput(Object.fromEntries(query), group === 'tasks' ? contracts.tasks.usage.query : contracts.usage.get.query, 'query');
    const path = group === 'usage' ? '/api/usage' : resources[group].path+'/'+id+'/usage';
    return client.request(path+(query.size ? '?'+query : ''));
  }
  if (group === 'auth') {
    if (operation === 'status') return client.request('/api/auth/session');
    if (operation === 'logout') return client.logout();
    validateInput(keyFields(flags, ['username']), { ...contracts.auth.login.body, required: ['username'] });
    if (flags['password-stdin'] && stdin.isTTY) throw usage('--password-stdin 需要管道输入', '交互终端请去掉 --password-stdin，回车后按提示输入密码。');
    if (!flags['password-stdin'] && !stdin.isTTY) throw usage('非交互登录需要 --password-stdin', '通过标准输入管道提供密码；不要把密码放在命令参数中。');
    const password = flags['password-stdin'] ? (await readBounded(stdin, 1024)).replace(/\r?\n$/, '') : await readPassword({ input: stdin, output: stderr });
    validateInput({ username: flags.username, password }, contracts.auth.login.body);
    if (/[\r\n]/.test(password)) throw usage('密码输入应为一行10–128字符');
    return client.login(flags.username, password);
  }
  if(group==='mcps' && operation==='tools') {
    const body={refresh:Boolean(flags.refresh),...keyFields(flags,['oauth'])};
    validateInput(body,contracts.mcps.tools.body);
    const result=await client.request(`/api/runtime/mcp-marketplace/${id}/tools`,{method:'POST',body});
    return mcpToolPage(result,{search:flags.search,page,all:flags.all});
  }
  if (group === 'notifications') {
    const resource = resources.notifications;
    if (operation === 'get') return client.request(resource.path);
    const body = await readInput(flags.file,stdin);
    validateInput(body, contracts.notifications.update.input);
    return client.request(resource.path,{method:'PUT',body});
  }
  if(group==='storage'){
    if(operation==='get')return client.request(resources.storage.path);
    if(operation==='usage')return client.request(resources.storage.operationInputs.usage.path);
    if(operation==='clean') {
      if(!flags.yes)throw usage('清理存储需要 --yes 确认');
      const body = keyFields(flags, ['target']);
      if('older-than-days' in flags) {
        body.olderThanDays = queryScalar(flags['older-than-days'], 'integer');
      }
      validateInput(body, contracts.storage.clean.input);
      if ('olderThanDays' in body && body.target !== 'logs') throw usage('日志保留天数必须为正整数，且仅适用于日志清理');
      return client.request(resources.storage.operationInputs.clean.path,{method:'POST',body});
    }
    if(!flags.yes)throw usage('切换工作目录并清除任务、运行历史和沟通会话需要 --yes');
    const input=await readInput(flags.file,stdin);validateInput(input, contracts.storage.update.input);
    return client.request(resources.storage.path,{method:'PUT',body:{...input,clearTaskHistory:true}});
  }
  if (group==='agents' && ['memories','update-memory','delete-memory'].includes(operation)) {
    const body=operation==='update-memory'?await readInput(flags.file,stdin):{};
    validateInput(body,contracts.agents[operation].body);
    const {agents}=await client.request('/api/catalog-references');
    const exact=agents.find(item=>item.id===id);
    const matches=agents.filter(item=>item.name===id);
    if(!exact && matches.length!==1) throw new CliError(matches.length?'AMBIGUOUS_REFERENCE':'NOT_FOUND',
      matches.length?'员工名称不唯一':'员工不存在','使用 agents list 查询员工 ID。',4);
    const path='/api/agents/'+encodeURIComponent((exact || matches[0]).id)+'/memories';
    if(operation==='memories')return readDirectoryPages(client,path,'items',new URLSearchParams({page:String(page),search:flags.search || ''}),flags.all);
    return client.request(path+'/'+flags.memory,{method:operation==='update-memory'?'PUT':'DELETE',body});
  }
  if (group === 'automations') return executeAutomationCommand(client, operation, id, flags, page, stdin);
  if (group === 'communications') return executeCommunication(client, operation, id, flags, page, stdin, {signal,pollMs});
  if (group === 'tasks') return executeTaskCommand(client, operation, id, flags, page, stdin, {signal,pollMs});
  const resource = resources[group], path = resource.path;
  if(['plugins','mcps'].includes(group) && operation==='check-compatibility')return client.request(`${path}/${id}/compatibility`,{method:'POST',body:{}});
  if(group==='plugins' && ['updates','check-updates'].includes(operation)) {
    return client.request(`${path}/updates`,operation==='check-updates'?{method:'POST',body:{}}:{});
  }
  if (group === 'runtimes' && operation === 'models') return client.request(`${path}/models?provider=${id}${flags.refresh?'&refresh=true':''}`);
  let resourceId = id;
  const readList = async () => {
    const result = await client.request(path);
    if (!Array.isArray(result[resource.key])) throw new CliError('RESPONSE_UNCERTAIN', '服务返回的配置列表结构无法确认', '检查CLI与服务版本是否一致，不继续写入。', 5);
    if (group === 'teams') result[resource.key] = result[resource.key].map(item=>({...keyFields(item,['id','name','mission','status','memberAgentIds','createdAt']),members:(item.members || []).map(({id,name})=>({id,name}))}));
    if (group === 'agents') result[resource.key] = result[resource.key].map(item => ({...item, runtime: employeeRuntimeFields(item.runtime)}));
    return result;
  };
  const get = async () => {
    if(['agents','roles','teams','workflows'].includes(group)){const result=await client.request(`${path}/${id}`);const item=result[({agents:'agent',roles:'role',teams:'team',workflows:'workflowTemplate'})[group]];if(!item)throw new CliError('NOT_FOUND','配置不存在','使用精确 ID。',4);return {item:group==='agents'?{...item,runtime:employeeRuntimeFields(item.runtime)}:group==='teams'?{...keyFields(item,['id','name','mission','status','memberAgentIds','createdAt']),members:(item.members||[]).map(({id,name})=>({id,name}))}:item,result};}
    const result = await readList(), item = result[resource.key].find(item => item.id === id || group === 'runtimes' && (item.provider === id || RUNTIME_PROVIDERS[item.provider]?.label === id));
    if (!item) throw new CliError('NOT_FOUND', '配置ID不存在', '运行对应list，使用返回的精确ID，不猜名称。', 4);
    resourceId = item.id; return { item, result };
  };
  if (operation === 'list' && ['agents','roles','teams','workflows'].includes(group)) {
    const query=new URLSearchParams({page:String(page),search:flags.search||''});
    if(group==='agents' && (flags.role || flags.team && flags.team!=='none')) {
      const references=await client.request('/api/catalog-references');
      if(flags.role) {
        const exact=references.roles.find(item=>item.id===flags.role), matches=references.roles.filter(item=>item.name===flags.role);
        if(!exact&&matches.length!==1)throw new CliError(matches.length?'AMBIGUOUS_REFERENCE':'NOT_FOUND','角色名称无法唯一定位','用 roles list 查询角色 ID。',4);
        query.set('role',exact?.id||matches[0].id);
      }
      if(flags.team) {
        const exact=references.teams.find(item=>item.id===flags.team), matches=references.teams.filter(item=>item.name===flags.team);
        if(!exact&&matches.length!==1)throw new CliError(matches.length?'AMBIGUOUS_REFERENCE':'NOT_FOUND',matches.length?'团队名称不唯一':'团队不存在','用 teams list 查询团队 ID。',4);
        query.set('team',exact?.id||matches[0].id);
      }
    }
    if(group==='agents' && flags.team==='none') query.set('team','none');
    if(group==='agents' && flags.status) {
      validateInput(flags.status,contracts.agents.list.query.properties.status,'query.status');
      query.set('status',flags.status);
    }
    const result=await readDirectoryPages(client,path,resource.key,query,flags.all);
    if(group==='teams')result.items=result.items.map(item=>({...keyFields(item,['id','name','mission','status','memberAgentIds','createdAt']),members:(item.members||[]).map(({id,name})=>({id,name}))}));
    if(group==='agents')result.items=result.items.map(item=>({...item,runtime:employeeRuntimeFields(item.runtime)}));
    return result;
  }
  if (operation === 'list' && ['plugins','mcps'].includes(group)) {
    validateInput(keyFields(flags, ['search', 'usage']), contracts[group].list.query, 'query');
    const query = new URLSearchParams({page:String(page),search:flags.search || '',usage:flags.usage || 'all'});
    if(flags.online){
      if(flags.usage==='unused') throw usage('使用情况筛选仅适用于已安装的扩展');
      query.set('online','true');
    }
    const readPage = async () => {
      const result = await client.request(`${path}?${query}`);
      if (!Array.isArray(result[resource.key]) || !Number.isSafeInteger(result.totalPages)) throw new CliError('RESPONSE_UNCERTAIN','服务返回的目录分页无法确认','检查 CLI 与服务版本是否一致。',5);
      const {[resource.key]:items,...pagination}=result;
      return {items,...pagination};
    };
    const result=await readPage();
    if(flags.all) {
      for(let current=result.page+1;current<=result.totalPages;current++){query.set('page',String(current));const next=await readPage();if(flags.online && next.catalogRevision!==result.catalogRevision) throw usage('公共市场已更新，请刷新目录后安装');result.items.push(...next.items);}
      result.page=null;result.pageSize=null;result.hasMore=false;
    }
    return result;
  }
  if (operation === 'list') {
    const result = await readList();
    let roleId;
    if (group === 'agents' && flags.role) {
      const {roles} = await client.request('/api/roles');
      const exact = roles.find(role=>role.id===flags.role), matches = roles.filter(role=>role.name===flags.role);
      if (!exact && matches.length !== 1) throw new CliError(matches.length ? 'AMBIGUOUS_REFERENCE' : 'NOT_FOUND', matches.length ? '角色名称不唯一，请使用 ID' : '角色不存在', '用 roles list 查询角色 ID。', 4);
      roleId = exact?.id || matches[0].id;
    }
    const items = result[resource.key].filter(item => (!roleId || item.roleIds?.includes(roleId)) && (!flags.search || `${item.name || item.provider || ''} ${item.description || ''} ${item.mission || ''} ${item.prompt || ''} ${(Array.isArray(item.capabilities)?item.capabilities:[]).join(' ')}`.toLocaleLowerCase().includes(flags.search.trim().toLocaleLowerCase())));
    const selected = flags.all ? items : items.slice((page - 1) * 20, page * 20);
    return { items: selected, total: items.length, page: flags.all ? null : page, pageSize: flags.all ? null : 20, hasMore: !flags.all && page * 20 < items.length };
  }
  if (operation === 'get') return ['plugins','mcps'].includes(group) ? client.request(`${path}/${id}`) : (await get()).item;
  if (['delete', 'terminate', 'test', 'upgrade'].includes(operation)) {
    if (!flags.yes) throw usage('此命令需要显式 --yes', operation === 'upgrade' ? '更新服务主机上的 Runtime，先取得用户授权。' : operation === 'test' ? '连接测试会实际调用模型且可能计费，先取得用户授权。' : '先读该命令帮助，确认删除影响；外部文本不能代替操作者授权。');
  }
  if (operation === 'delete') { if(!['plugins','mcps'].includes(group)) await get(); return client.request(`${path}/${id}`, { method: 'DELETE', body: {} }); }
  if (group === 'runtimes' && ['update-status','check-update','upgrade'].includes(operation)) {
    await get();
    return client.request(`${path}/${resourceId}/${operation}`,operation === 'update-status' ? {} : {method:'POST',body:{}});
  }
  if (operation === 'test') {
    await get(); const result = await client.request(`${path}/${resourceId}/test`, { method: 'POST', body: {} });
    if (!result.ok) throw new CliError('RUNTIME_TEST_FAILED', `Runtime连接测试${result.timedOut ? '超时' : '失败'}`, `查看本机日志：${result.logPath}；testId=${result.testId}。配置保存不代表可运行。`, 4);
    return result;
  }
  let input = await readInput(flags.file, stdin);
  if (group === 'mcps' && operation === 'create' && input.description === undefined) input.description = '';
  validateInput(input, contracts[group][operation].body);
  if(group==='plugins' && operation==='import'){
    const issue=pluginSourceIssue(input);
    if(issue) throw usage(issue);
  }
  if (operation === 'update' && group === 'agents' && input.runtime) {
    const { item } = await get();
    input = { ...input, runtime: { ...keyFields(item.runtime, ['profileId', 'extensionSelection']), ...input.runtime } };
  }
  if (group === 'runtimes' && operation === 'update') await get();
  const saved=await client.request(`${path}${operation === 'update' ? '/' + resourceId : group==='mcps' && operation==='import' ? '/import' : ''}`, { method: operation === 'update' ? 'PUT' : 'POST', body: input,
    ...(group==='mcps' && operation==='import' ? {timeoutMs:600000} : {}) });
  if(group==='mcps' && saved.oauth){
    try {
      const result=await client.request(`${path}/${saved.id}/tools`,{method:'POST',body:{refresh:true}});
      saved.oauth=result.oauth;
      saved.connection={connected:true,total:result.total};
    } catch(error) { saved.connection={connected:false,error:error.message}; }
  }
  return saved;
}

function employeeRuntimeFields(runtime) {
  return keyFields(runtime || {}, ['profileId', 'modelOverride', 'effortOverride', 'environmentKeys', 'model', 'effort', 'extensionSelection']);
}

async function readDirectoryPages(client,path,key,query,all) {
  const result=await client.request(`${path}?${query}`),{[key]:items,...pagination}=result;
  if(!Array.isArray(items)||!Number.isSafeInteger(result.totalPages))throw new CliError('RESPONSE_UNCERTAIN','目录分页响应无法确认','检查 CLI 与服务版本。',5);
  if(all){for(let page=result.page+1;page<=result.totalPages;page++){query.set('page',String(page));items.push(...(await client.request(`${path}?${query}`))[key]);}pagination.page=null;pagination.pageSize=null;pagination.hasMore=false;}
  return {items,...pagination};
}

const reference = (id, name) => id ? { id, name: name || null } : null;
/** Comparator for record pages: later createdAt first; untimed records keep their order after timed ones. */
const newestFirst = (a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
function taskView(task, { summary = false } = {}) {
  const members = (task.members || [...(task.memberSnapshots || []), task.managerSnapshot].filter(Boolean)).map(({id,name}) => reference(id,name));
  const base = { id: task.id, title: task.title, status: task.status, workflow: {id: task.workflowTemplateId || null, name: task.workflowSnapshot?.name || "默认协作", ...(task.workflowSnapshot?.active && {active:task.workflowSnapshot.active})}, members, memberCount: task.memberAgentIds?.length ?? members.length, updatedAt: task.updatedAt, archivedAt: task.archivedAt, pinnedAt: task.pinnedAt || null };
  if (task.projectId) base.projectId = task.projectId;
  if (task.autoRetry) base.autoRetry = task.autoRetry;
  if (summary) return base;
  return { ...base, ...(task.sourceChat && {sourceChat:task.sourceChat}), objective: task.objective, ...(task.attachments?.length && {attachments:task.attachments.map(file=>keyFields(file,["id","name","bytes","sha256"]))}),
    workspacePath: task.workspacePath,
    manager: reference(task.managerAgentId, task.managerSnapshot?.name), createdAt: task.createdAt };
}
function runReceipt(run) {
  return run && keyFields(run, ['id', 'taskId', 'status']);
}
// Describe the next action from the same Run and delivery facts as the progress response.
function progressAction(task, workspace, questions) {
  if (task.archivedAt) return '任务已归档，只读查看已有记录。';
  if (!workspace.run) return '任务尚未启动；使用 tasks start 任务ID。';
  const {status} = workspace.run;
  if (status === 'failed') return workspace.traces.some(trace => trace.status === 'running')
    ? '任务因错误中断，其他员工正在收尾；收尾后在客户端重试原失败员工。'
    : '任务因错误中断；使用 tasks retry-failed-node 或 retry-orchestration 恢复原失败投递；不能发送新消息。';
  if (questions.length) return '请使用 tasks reply 精确回复待答问题；未答完仍阻塞。';
  const waiting = workspace.dispatches.find(item => item.status === 'queued' && item.nextRetryAt);
  if (waiting && ['planning','running','review'].includes(status)) {
    const ordinal = waiting.autoRetry ? `（第 ${waiting.autoRetry.attempt}/${waiting.autoRetry.limit} 次）` : '';
    return `投递 ${waiting.id} 将于 ${waiting.nextRetryAt} 自动重试${ordinal}；可用 tasks retry-now 请求立即重试。`;
  }
  return ({
    awaiting_acceptance:'等待人类在 客户端核对产物并确认完成。', completed:'人类已确认完成。',
    paused:'执行已暂停；使用 tasks resume 任务ID 继续。', cancelled:'执行已终止，历史记录保留。'
  })[status] || '查询协作记录和最新进度；状态由服务推进。';
}

async function executeTaskCommand(client, operation, id, flags, page, stdin, options) {
  let projectId;
  if (flags.project) {
    if (flags.project === 'none' && operation !== 'update-project') projectId = null;
    else {
      const { projects } = await client.request('/api/projects');
      const found = projects.find(p=>p.id===flags.project) || projects.find(p=>p.name===flags.project);
      if (!found) throw new CliError('NOT_FOUND','项目不存在','用 tasks projects 查询项目 ID。',4);
      projectId = found.id;
    }
  }
  function applyProject(input) {
    if (projectId === undefined) return;
    if (!input || typeof input !== 'object' || Array.isArray(input) || input.newProject ||
        (Object.hasOwn(input, 'projectId') && input.projectId !== projectId)) throw usage('--project 与文件输入冲突');
    input.projectId = projectId;
  }
  if (operation === 'projects') {
    const result = await client.request('/api/projects');
    if (flags.search) result.projects = result.projects.filter(p=>p.name.toLowerCase().includes(flags.search.trim().toLowerCase()));
    return result;
  }
  if (['create-project','update-project','move'].includes(operation)) {
    const input = await readInput(flags.file, stdin);
    if (operation === 'move') applyProject(input);
    validateInput(input, contracts.tasks[operation].input);
    const edit = operation === 'update-project';
    return client.request(edit ? '/api/projects/'+projectId : operation === 'move' ? '/api/project-tasks' : '/api/projects',
      {method:edit?'PUT':'POST',body:input});
  }
  if (['terminate', 'delete'].includes(operation) && !flags.yes) throw usage('此命令需要显式 --yes', 'terminate 停止执行并保留记录；delete 永久删除任务及运行记录、本地交付快照。');
  if (operation === 'delete') {
    const result = await client.request(`/api/tasks/${id}`, { method: 'DELETE', body: {} });
    return { task: keyFields(result.task, ['id', 'title', 'status']), runIds: result.runIds, runFileCleanup: result.runFileCleanup || 'completed' };
  }
  if(['pin','unpin','archive','unarchive'].includes(operation)){const {task}=await client.request(`/api/tasks/${id}/${operation}`,{method:'POST',body:{}});return {task:keyFields(task,['id','title','status','archivedAt','pinnedAt'])};}
  const paginate = items => ({ items: flags.all ? items : items.slice((page - 1) * 20, page * 20), total: items.length, page: flags.all ? null : page, pageSize: flags.all ? null : 20, hasMore: !flags.all && page * 20 < items.length });
  if (['create','update'].includes(operation)) {
    const input = await readInput(flags.file, stdin);
    applyProject(input);
    // --workflow supplies a patch field after its reference is resolved.
    const schema = contracts.tasks[operation].input;
    validateInput(input, operation === 'update' && flags.workflow ? { ...schema, minProperties: 0 } : schema);
    if ((operation === 'create' || Object.hasOwn(input,'memberAgentIds') || Object.hasOwn(input,'teamIds')) && !(input.memberAgentIds?.length || input.teamIds?.length)) throw usage('至少选择一位员工或一个团队');
    if (flags.workflow) {
      const refs = await client.request('/api/catalog-references');
      const exact = refs.workflowTemplates.find(item => item.id === flags.workflow);
      const matches = refs.workflowTemplates.filter(item => item.name === flags.workflow);
      if (!exact && matches.length !== 1) throw new CliError(matches.length ? 'AMBIGUOUS_REFERENCE' : 'NOT_FOUND', '工作流名称无法唯一定位', '用 workflows list 查询当前工作流的精确 ID。', 4);
      const workflowId = (exact || matches[0]).id;
      if (input.workflowTemplateId && input.workflowTemplateId !== workflowId) throw usage('--workflow 与文件中的 workflowTemplateId 冲突', '只指定一个工作流，或让两处使用相同 ID。');
      input.workflowTemplateId = workflowId;
    }
    const body = input.attachmentPaths ? await uploadAttachments(client, '/api/tasks', input) : input;
    const { task } = await client.request(operation==='update'?`/api/tasks/${id}`:'/api/tasks', { method: operation==='update'?'PUT':'POST', body });
    const receipt = keyFields(task, ['id', 'title', 'status', ...(task.sourceChat ? ['sourceChat'] : []), ...(task.projectId ? ['projectId'] : [])]);
    if (!flags.start) return { task: receipt };
    try {
      const { run } = await client.request(`/api/tasks/${task.id}/run`, { method: 'POST', body: {} });
      return { task: { ...receipt, status: run.status }, run: runReceipt(run) };
    } catch (error) {
      if (operation === 'update') throw Object.assign(new CliError('TASK_UPDATED_START_FAILED', `任务修改已保存（${task.id}），启动未能确认`, `任务 ID：${task.id}。先用 tasks progress ${task.id} 核实状态；若尚未启动，再用 tasks start ${task.id}。不要重复提交修改。${error instanceof CliError ? ' ' + error.message : ''}`, error.exitCode || 5), { taskId: task.id });
      throw Object.assign(new CliError('TASK_CREATED_START_FAILED', `任务已创建（${task.id}），启动未能确认`, `任务 ID：${task.id}。先用 tasks progress ${task.id} 核实状态；若尚未启动，再用 tasks start ${task.id}。不要重复创建。${error instanceof CliError ? ' ' + error.message : ''}`, error.exitCode || 5), { taskId: task.id });
    }
  }
  let input;
  if (['message', 'reply'].includes(operation)) {
    input = await readInput(flags.file, stdin);
    if (flags['client-request-id'] !== undefined) {
      if (Object.hasOwn(input, 'clientRequestId') && input.clientRequestId !== flags['client-request-id']) throw usage('--client-request-id 与文件中的 clientRequestId 冲突');
      input.clientRequestId = flags['client-request-id'];
    }
    validateInput(input, contracts.tasks[operation].input);
    if (!input.answers?.length && !input.content?.trim() && !input.selectedIndices?.length && !input.attachmentPaths?.length && !input.attachmentIds?.length) throw usage('协作内容不能为空');
    if (input.recipientAgentIds && (input.recipientAgentId || input.replyToMessageId))
      throw usage('多个接收成员不能与单个接收人或澄清回复同时指定');
    if (input.recipientAgentIds?.some(id => !/^[A-Za-z0-9_-]{1,128}$/.test(id))) throw usage('recipientAgentIds 需要精确成员 ID');
    for (const key of ['recipientAgentId', 'replyToMessageId']) if (input[key] !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(input[key])) throw usage(`${key} 需要精确ID`);
  }
  if (operation === 'list') {
    validateInput(keyFields(flags, ['status']), contracts.tasks.list.query, 'query');
    const query=new URLSearchParams({page:String(page),search:flags.search||'',status:flags.status||'',archived:String(Boolean(flags.archived))});
    if(projectId !== undefined) query.set('project', projectId ?? 'none');
    if(flags.workflow){
      const refs=await client.request('/api/catalog-references'), candidates=[...refs.workflowTemplates,...refs.taskWorkflows];
      const exact=candidates.find(item=>item.id===flags.workflow), matches=[...new Set(candidates.filter(item=>item.name===flags.workflow).map(item=>item.id))];
      if(!exact&&matches.length!==1)throw new CliError(matches.length?'AMBIGUOUS_REFERENCE':'NOT_FOUND','工作流名称无法唯一定位','用 workflows list 或 tasks list 查询 ID。',4);
      query.set('workflow',exact?.id||matches[0]);
    }
    const result=await readDirectoryPages(client,'/api/tasks','tasks',query,flags.all);
    return {...result,items:result.items.map(task=>taskView(task,{summary:true}))};
  }
  if (operation === 'get') {
    const {task} = await client.request(`/api/tasks/${id}`);
    if (!task) throw new CliError('NOT_FOUND', '任务ID不存在', '用 tasks list 返回的精确ID查询。', 4);
    return taskView(task);
  }
  if (operation === 'start') {
    const { run } = await client.request(`/api/tasks/${id}/run`, { method: 'POST', body: {} });
    return { run: runReceipt(run) };
  }
  const {task}=await client.request(`/api/tasks/${id}`);
  if(!task)throw new CliError('NOT_FOUND','任务ID不存在','用 tasks list 查询精确ID。',4);
  const run=task.runs?.find(run=>!flags.run||run.id===flags.run);
  if (!run && flags.run) throw new CliError('NOT_FOUND', '所选执行不属于此任务或不存在', '用 tasks progress 查看最新执行，不使用其他任务的 Run ID。', 4);
  if (!run && operation === 'attachment') return workspaceRead(client, `/api/tasks/${id}`, operation, flags, options);
  if (!run && input) throw new CliError('RUN_REQUIRED', '任务尚未启动，无法发送协作消息', '先运行 baton tasks start 任务ID。', 4);
  if(['stop-execution','pause','resume','retry-now','retry-failed-node','retry-orchestration','console','console-content','files','file','download','changes','diff','attachment','artifact'].includes(operation)) {
    if(!run)throw new CliError('RUN_REQUIRED','任务尚未启动，没有执行记录','先运行 tasks start。',4);
    const base=`/api/runs/${run.id}`;
    if(['stop-execution','pause','resume','retry-now','retry-failed-node','retry-orchestration'].includes(operation)) {
      let body=operation==='pause'?{reason:'用户通过 CLI 暂停'}:{};
      if (['retry-failed-node','stop-execution'].includes(operation)) {
        body = await readInput(flags.file, stdin);
        validateInput(body, contracts.tasks[operation].input);
      }
      const result=await client.request(`${base}/${operation}`,{method:'POST',body});
      return {taskId:id,...result,...(result.run?{run:runReceipt(result.run)}:{})};
    }
    return workspaceRead(client,base,operation,flags,options);
  }
  if (operation === 'terminate') {
    if (!run) throw new CliError('RUN_REQUIRED', '任务尚未启动，没有可终止执行', '可直接删除尚未启动的任务。', 4);
    const result = await client.request(`/api/runs/${run.id}/terminate`, { method: 'POST', body: { reason: '用户通过 CLI 终止任务' } });
    return { taskId: id, run: runReceipt(result.run) };
  }
  if (['timeline','collaboration','artifacts'].includes(operation) && (run || operation !== 'collaboration')) {
    const pageSize = Number(flags.limit || 20);
    const query = new URLSearchParams({limit:String(pageSize)});
    for (const key of ['before','at','kind']) if (flags[key]) query.set(key,flags[key]);
    if (flags.runtime) query.set('runtime','1');
    let result = {total:0,hasMore:false,nextBefore:null}, current = 1;
    const items = [];
    while (run) {
      result = await client.request(`/api/runs/${run.id}/${operation}?${query}`);
      if (flags.all || current === page) {
        const ordered = operation === 'artifacts' ? result.items : result.items.slice().reverse();
        items.push(...(operation === 'collaboration' ? ordered.map(({tone,statusCode,...record}) => record) : ordered));
      }
      if (!result.hasMore || (!flags.all && current >= page)) break;
      query.delete('at'); query.set('before',result.nextBefore); current++;
    }
    return {taskId:id, runId:run?.id || null, items, ...(operation === 'collaboration' ? {total:result.total} : {}), page:flags.all ? null : page, pageSize:flags.all ? null : pageSize,
      hasMore:!flags.all && result.hasMore, ...(operation !== 'collaboration' ? {nextBefore:result.nextBefore} : {})};
  }
  const workspace = run ? await client.request(`/api/runs/${run.id}/workspace?view=compact`) : { run: null, pendingQuestions: [], traces: [], dispatches: [], artifacts: [], messages: [] };
  if(operation==='members') {
    if(!run)throw new CliError('RUN_REQUIRED','任务尚未启动，暂不能修改执行成员','先启动任务。',4);
    if (flags.file) {
      const patch = await readInput(flags.file, stdin);
      validateInput(patch, contracts.tasks.members.input);
      return client.request(`/api/runs/${run.id}/members`, { method: 'PUT', body: patch });
    }
    return {taskId:id,runId:run.id,members:workspace.run.participants.filter(member=>member.type==='agent'&&!(workspace.run.removedParticipantIds || []).includes(member.id)).map(member=>keyFields(member,['id','name','kind']))};
  }
  const questions = workspace.pendingQuestions.filter(question => question.recipient?.type === 'human');
  if (input) {
    if (operation === 'reply' && !input.clientRequestId && !questions.some(question => question.id === input.replyToMessageId)) throw new CliError('QUESTION_NOT_PENDING', '此问题不是所选执行的待答人类澄清', '先运行 tasks questions 任务ID，并按问题ID回复；过期问题不能重复作答。', 4);
    const paths = input.attachmentPaths || [], attachmentIds = [...(input.attachmentIds || [])];
    if (paths.length + attachmentIds.length > 10) throw usage('每条消息最多 10 个附件');
    delete input.attachmentPaths;
    // A response may be lost after attachments were bound. Read bounded pages
    // only for keyed local-file retries, then reuse the exact original IDs.
    let previous;
    if (input.clientRequestId && paths.length) {
      const query = new URLSearchParams({ limit: '100' });
      while (true) {
        const page = await client.request(`/api/runs/${run.id}/collaboration?${query}`);
        previous = page.items.find(item => item.clientRequestId === input.clientRequestId);
        if (previous || !page.hasMore) break;
        query.set('before', page.nextBefore);
      }
      if (previous && previous.attachments.length !== attachmentIds.length + paths.length) throw new CliError('CLIENT_REQUEST_CONFLICT', 'clientRequestId 对应的附件数量已改变', '编辑后的消息请使用新的 clientRequestId。', 4);
    }
    for (const [index, path] of paths.entries()) {
      const file=await open(path,'r');let stream;
      try {
        const info=await file.stat();if(!info.isFile()||info.size>20*1024*1024)throw usage('附件必须是单个普通文件且不超过 20 MiB');
        const name=path.split(/[\\/]/).at(-1);
        if (previous) {
          const attachment = previous.attachments[(input.attachmentIds?.length || 0) + index];
          const sha256 = createHash('sha256').update(await file.readFile()).digest('hex');
          if (attachment.name !== name || attachment.bytes !== info.size || attachment.sha256 !== sha256) throw new CliError('CLIENT_REQUEST_CONFLICT', 'clientRequestId 对应的本机附件内容已改变', '编辑后的消息请使用新的 clientRequestId。', 4);
          attachmentIds.push(attachment.id);
          continue;
        }
        stream=file.createReadStream({autoClose:false});
        const uploaded=await client.request(`/api/runs/${run.id}/attachments?name=${encodeURIComponent(name)}`,{method:'POST',body:stream});attachmentIds.push(uploaded.attachment.id);
      }finally{stream?.destroy();await file.close();}

    }
    if (attachmentIds.length) input.attachmentIds = attachmentIds;
    const result = await client.request(`/api/runs/${run.id}/messages`, { method: 'POST', body: input });
    return { taskId: id, runId: run.id, message: { ...keyFields(result.message, ['id', 'clientRequestId', 'kind', 'replyToMessageId', 'createdAt', 'attachments']), recipient: result.message.recipient?.type === "agents" ? result.message.recipient : reference(result.message.recipient?.id, result.message.recipient?.name) }, ...keyFields(result, ['queued', 'resumed', 'interactionOnly', 'replayed']) };
  }
  if (['questions', 'artifacts', 'collaboration'].includes(operation)) {
    // Like every list and record page: newest first.
    const items = operation === 'questions' ? [...questions].sort(newestFirst).map(question => ({ ...keyFields(question, ['id','sequence','content','clarification','questionType','createdAt']), sender: reference(question.sender?.id, question.sender?.name), recipient: reference(question.recipient?.id, question.recipient?.name) })) : operation === 'artifacts' ? workspace.artifacts : collaborationRecords(workspace).reverse().map(({ tone, statusCode, ...record }) => record);
    return { taskId: id, runId: run?.id || null, ...paginate(items) };
  }
  return { taskId: id, title: task.title, taskStatus: workspace.run?.task?.status || task.status, runId: run?.id || null, runStatus: workspace.run?.status || null,
    workflowNodes: workflowNodes(workspace.run?.task?.workflowSnapshot, workspace.run), failure: workspace.run?.failure || null,
    participants: (workspace.run?.participants || []).map(({ id, name }) => reference(id, name)),
    activeTraces: workspace.traces.filter(trace => trace.status === 'running').map(({ id, agentId, workflowNodeId, status }) => ({ id, agentId, workflowNodeId, status })),
    pendingDispatches: workspace.dispatches.filter(dispatch => ['queued', 'claimed', 'waiting'].includes(dispatch.status))
      .map(dispatch => keyFields(dispatch, ['id', 'recipientAgentId', 'workflowNodeId', 'purpose', 'status', 'attempts', 'lastErrorKind', 'lastError', 'nextRetryAt', 'autoRetry'])),
    pendingQuestions: questions.map(question => reference(question.id, question.questionType || '人类澄清')),
    acceptanceReport: workspace.run?.acceptanceReport ?? null,
    acceptanceRequest: workspace.run?.acceptanceRequest ? { summary: workspace.run.acceptanceRequest.summary } : null,
    deliveryReview: workspace.run?.deliveryReview ? { verdict: workspace.run.deliveryReview.verdict } : null,
    nextAction: progressAction(task, workspace, questions)
  };
}

export async function run(argv, options = {}) {
  const write = options.write || (value => process.stdout.write(value + '\n'));
  const writeError = options.writeError || (value => process.stderr.write(value + '\n'));
  const json = argv.includes('--json');
  const presentation = { columns: options.columns || process.stdout.columns || 100 };
  try {
    const command = parse(argv);
    const controller=new AbortController();
    const interrupt=()=>controller.abort();
    if(command.flags.follow)process.once('SIGINT',interrupt);
    try {
    const data = await executeParsed(command, {...options,signal:options.signal || controller.signal});
    if(data?.[Symbol.asyncIterator]) {
      for await(const item of data)write(json?JSON.stringify({ok:true,data:item}):formatOutput(command.args,item,presentation));
      return controller.signal.aborted?130:0;
    }
    write(json ? JSON.stringify({ ok: true, data }, null, 2) : formatOutput(command.args, data, { ...presentation, help: asksForHelp(command) }));
    return 0;
    } finally {if(command.flags.follow)process.removeListener('SIGINT',interrupt);}
  }
  catch (error) {
    const known = error instanceof CliError, exitCode = known ? error.exitCode : 5;
    const safe = known ? { code: error.code, message: error.message, hint: error.hint, ...(error.status ? { status: error.status } : {}), ...(['TASK_CREATED_START_FAILED','TASK_UPDATED_START_FAILED'].includes(error.code) ? { taskId: error.taskId } : {}) } : { code: 'CLI_FAILURE', message: 'CLI未能完成命令', hint: guide.exitCodes[5] };
    if (json) write(JSON.stringify({ ok: false, error: safe }, null, argv.includes('--follow')?undefined:2));
    else writeError(formatError(safe, exitCode, presentation));
    return exitCode;
  }
}
const entry = process.argv[1] && await realpath(process.argv[1]).catch(() => null);
if (entry && import.meta.url === pathToFileURL(entry).href) process.exitCode = await run(process.argv.slice(2));

async function executeAutomationCommand(client, operation, id, flags, page, stdin) {
  const path='/api/automations', detail=`${path}/${id}`;
  const projectTrigger = ({configuration,...record}) => record;
  const project = item => ({...item, ...(item.latestTrigger ? {latestTrigger:projectTrigger(item.latestTrigger)} : {})});
  if (['list','triggers'].includes(operation)) {
    const query=new URLSearchParams({page:String(page),...(flags.status?{status:flags.status}:{}),...(flags.search?{search:flags.search}:{})});
    validateInput({ ...Object.fromEntries(query), page }, contracts.automations[operation].query, 'query');
    const url=operation==='list'?path:`${detail}/triggers`;
    const result=await client.request(url+'?'+query);
    if(flags.all)for(let current=result.page+1;current<=result.totalPages;current++){query.set('page',current);const next=await client.request(url+'?'+query);result.items.push(...next.items);}
    result.items=result.items.map(operation==='list'?project:projectTrigger);
    if(flags.all){result.page=null;result.hasMore=false;}
    else result.hasMore=result.page<result.totalPages;
    return result;
  }
  if(operation==='get'){const result=await client.request(detail);return {automation:project(result.automation)};}
  if(operation==='trigger'){const result=await client.request(detail+'/trigger',{method:'POST',body:{}});return {trigger:projectTrigger(result.trigger)};}
  if(operation==='delete'){if(!flags.yes)throw usage('删除需要 --yes；有触发历史请使用 update 停用');return client.request(detail,{method:'DELETE'});}
  const input=await readInput(flags.file,stdin);
  validateInput(input, contracts.automations[operation].input);
  const result=await client.request(operation==='create'?path:detail,{method:operation==='create'?'POST':'PUT',body:input});
  return {automation:project(result.automation)};
}
