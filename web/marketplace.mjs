import { identityColor, html, htmlSlots, insertHtml, safeUrl, setHtml } from "./html.mjs";
import { $t } from "../client/i18n.mjs";
import {mcpToolPage} from '../client/mcp-tool-page.mjs';
import {runtimeLabel,RUNTIME_IDS} from "../client/runtime-providers.mjs";
import { paginate, paginationMarkup } from './pagination.mjs';
import { createFloatingList } from './floating-list.mjs';

export function extensionAvatarColor(id) {
  let hash = 0;
  for (const char of String(id)) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return ['violet', 'cyan', 'amber', 'blue', 'green'][hash % 5];
}

// A manual update owns polling only while its work is running and this page is
// visible. Returning to the directory reads the current receipt once.
export function createPluginUpdateAction(button,{api,notify,onUpdated=()=>{},isActive=()=>true,pollMs=1000}) {
  let disposed=false,busy=false,watching=false,retryRead=false,observed=null,timer;
  const visible=()=>isActive() && globalThis.document?.visibilityState!=='hidden';
  const paint=()=>{
    button.disabled=busy || Boolean(observed?.running && !retryRead);
    const label=retryRead?$t("重试读取"):button.disabled?$t("更新中…"):$t("更新全部");
    button.setAttribute('aria-label',label);
    button.setAttribute('data-tooltip',label);
    button.setAttribute('aria-busy',String(busy || Boolean(observed?.running && !retryRead)));
  };
  async function read(trigger=false) {
    if(disposed || busy || !visible())return;
    clearTimeout(timer);busy=true;paint();
    try {
      const value=await api('/api/runtime/marketplace/updates',trigger?{method:'POST',body:'{}'}:{});
      if(disposed)return;
      observed=value;retryRead=false;
      if(trigger || value.running)watching=true;
      if(!value.running && watching){
        watching=false;
        const result=value.lastResult,failed=result?.errors?.length || 0;
        if(result)notify(failed?$t("更新结束，{0} 个来源未更新；详情见运行日志。", [failed]):$t("已更新 {0} 个插件。", [result.updatedPlugins || 0]),Boolean(failed));
        await onUpdated();
      }
    } catch(error) {
      if(!disposed){retryRead=true;watching=false;notify($t("无法确认插件更新状态：{0}。请重试读取。", [error.message]),true);}
    } finally {
      if(!disposed){busy=false;paint();if(observed?.running && !retryRead && visible())timer=setTimeout(()=>void read(),pollMs);}
    }
  }
  const onVisibility=()=>{clearTimeout(timer);if(visible() && observed?.running && !retryRead)void read();};
  globalThis.document?.addEventListener('visibilitychange',onVisibility);
  button.onclick=()=>read(!retryRead);
  paint();
  return {refresh:()=>read(),dispose(){disposed=true;clearTimeout(timer);globalThis.document?.removeEventListener('visibilitychange',onVisibility);}};
}

const providerLabel = runtimeLabel;
const icon=(kind,size=16)=>html`<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"
  aria-hidden="true">${({check:html`<path d="m5 12 4 4L19 6"/>`,minus:html`<path d="M6 12h12"/>`,tool:html`<path d="M14 5a5 5 0 0 0-6 6l-5 5a3 3 0 0 0 5 5l5-5a5 5 0 0 0 6-6l-3 3-4-4Z"/>`,
  people:html`<circle cx="9" cy="8" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2m3-14a3 3 0 0 1 0 6m1 3a5 5 0 0 1 2 5"/>`,
  file:html`<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6M8 14h8m-8 4h5"/>`,alert:html`<path d="M12 3 2 20h20zM12 9v5m0 3v.01"/>`,
  xcircle:html`<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/>`, compass:html`<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>`,
  refresh:html`<path d="M20 11a8 8 0 0 0-14-5L4 8m0-4v4h4m-4 5a8 8 0 0 0 14 5l2-2m0 4v-4h-4"/>`, download:html`<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>`,
  search:html`<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>`, back:html`<path d="m10 5-7 7 7 7M3 12h17"/>`})[kind] || html`<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 9h6m-6 6h6"/>`}</svg>`;
const extensionAvatar=(key,name)=>html`<span class="agent-card-avatar extension-avatar color-${extensionAvatarColor(key)}" aria-hidden="true">${[...name].slice(0,2).join('').toUpperCase()}</span>`;
const supportReason=(item,provider)=>item.compatibility?.[provider]?.reasons?.join('；') || $t("此插件的组件与当前 Runtime 不兼容");
const runtimeBadges=(item)=>html`<div class="extension-runtime-badges">${RUNTIME_IDS.map(provider=>html`<span class="runtime-support" data-supported="${String(item.providers.includes(
  provider))}" aria-label="${providerLabel(provider)}：${item.providers.includes(provider)?$t("支持"):$t("不兼容")}" title="${item.providers.includes(provider)?$t("组件静态兼容；依赖与账号需在实际执行时验证"):supportReason(
  item,provider)}">${icon(item.providers.includes(provider)?'check':'minus',14)}<span>${providerLabel(provider)}</span></span>`)}</div>`;
const warningMarkup=(warnings)=>warnings?.length?html`<section role="alert" class="extension-warning-note"><div><strong>${$t("{0} 个组件未能加载",
  [warnings.length])}</strong><ul>${warnings.map(item=>html`<li><strong>${item.plugin} · ${({skill:'Skill',agent:'Subagent',hook:'Hook',
  command:'Command'})[item.component] || item.component}</strong><br><code>${item.path}</code>：${item.message}</li>`)}</ul></div></section>`:'';
const components = (plugin,key) => html`<section class="plugin-detail-section">${plugin.components?.[key]?.length ? plugin.components[key].map(item=>html`<div class="plugin-detail-component">${icon(
  key==='skills'?'file':key==='agents'?'people':'tool')}<div><strong>${item.name || item.event}</strong>${item.providers?html`<small class="component-runtimes">${item.providers.map(
  providerLabel).join(' / ')}</small>`:''}${item.description?html`<p>${item.description}</p>`:''}${item.path?html`<code>${item.path}</code>`:''}${item.matchers?html`<pre>${JSON.stringify(
  item.matchers,null,2)}</pre>`:''}</div></div>`):html`<p class="empty-state">${$t("该插件没有{0}。", [({skills:'Skill',agents:'Subagent',hooks:'Hook'})[key]])}</p>`}</section>`;

function marketUI({api,openModal,closeModal,confirmDialog,toast,headerActions,actionMenu=(content,
  label)=>html`<details class="action-menu"><summary aria-label="${label}" title="${label}">⋯</summary><div class="action-menu-list" role="menu">${content}</div></details>`},kind) {
  let updateAction=null;
  const pending=new Map();
  let syncInstalls=()=>{};
  let root=null,items=[],allItems=[],employees=null,query='',usage='all',pageNumber=1,loaded=false,readError='',ticket=0,searchTimer;
  let pagination=null,totals={all:null,unused:null},countErrors={},employeesError='';
  const mcpMetadata=new Map(),toolsState=new Map();
  // The existing updater applies candidates immediately; its receipts are not
  // pending updates. Keep that chip truthful instead of labeling applied versions.
  const hasUpdate=()=>false;
  const toolsFailed=item=>Boolean(toolsState.get(item.id)?.error);
  const employeeUsers=item=>employees===null ? null : employees.filter(agent=>{
    const key=plugin?'pluginIds':'mcpIds';
    return new Set([...(agent.runtime?.extensionSelection?.[key] || []),...(agent.inheritedExtensionSelection?.[key] || [])]).has(item.id);
  });
  const employeeCount=item=>employeeUsers(item)?.length ?? null;
  const usedBy=item=>{const users=employeeUsers(item);return html`<section class="extension-detail-section"><h4>${$t("选择此{0}的员工",
    [label])} <span>${users?.length ?? '—'}</span></h4>${users?.length?html`<div class="directory-person-chips">${users.map(agent=>{const roleName=agent.roles?.[0]?.name;
    return html`<button type="button" data-jump-view="agents" title="${$t("查看数字员工")}"><span class="agent-card-avatar color-${identityColor(agent.color)}">${[...agent.name].slice(0,
    1)}</span>${agent.name}${roleName?` · ${roleName}`:''}</button>`;})}</div>`:html`<p class="field-hint">${users?$t("还没有员工选择此{0}。在员工编辑页的「工具」中添加。", [label]):$t("员工使用情况读取失败。")}</p>`}</section>`;};
  const sourceLabel=item=>{
    const url=item.source?.origin?.url || item.source?.url;
    if(!url)return $t("来源未记录");
    if(url.startsWith('file:')){try{return $t("本地目录 · {0}", [decodeURIComponent(new URL(url).pathname)]);}catch{return $t("本地目录 · {0}", [url]);}}
    if(url.startsWith('/') || url.startsWith('~'))return $t("本地目录 · {0}", [url]);
    return 'Git · '+url.replace(/^https?:\/\/[^/]+\//,'').replace(/\.git$/,'');
  };
  const installedDate=item=>{const date=new Date(item.createdAt);if(Number.isNaN(+date))return $t("安装日期未记录");const days=Math.floor((Date.now()-+date)/86400000);return days<1?$t("今天安装"):days<30?$t("{0} 天前安装", [days]):$t("{0}月{1}日安装", [date.getMonth()+1, date.getDate()]);};
  const plugin=kind==='plugin', path=plugin?'/api/runtime/marketplace':'/api/runtime/mcp-marketplace', label=plugin?$t("插件@@item"):'MCP';
  let savedKey, savedAt=0;
  function rows() {
    if(!root?.isConnected) return;
    const list=root.querySelector('[data-market-list]'),empty=root.querySelector('[data-market-empty]');
    empty.classList.toggle('is-loading',!loaded && !readError);empty.setAttribute('aria-busy',String(!loaded && !readError));
    if(!loaded){list.hidden=true;list.textContent = "";empty.hidden=false;empty.setAttribute('role',readError?'alert':'status');empty.textContent=readError || $t("正在读取已安装项…");
      root.querySelector('[data-market-pager]').textContent = "";return;}
    const attention=allItems.filter(plugin?hasUpdate:toolsFailed);
    const needle = query.trim().toLocaleLowerCase();
    const failureCount = usage === 'attention' ? attention.length : [...toolsState.values()].filter(state => state.error && state.search.includes(needle)).length;
    const counts = {...totals, attention:failureCount};
    const focusedFilter=root.querySelector('[data-market-chips]').contains?.(globalThis.document?.activeElement) ? globalThis.document.activeElement.dataset.marketFilter : null;
    setHtml(root.querySelector('[data-market-chips]'), html`${[['all',$t("全部")],...plugin?[]:[['attention',$t("读取失败")]],['unused',$t("未被使用")]].map(([key,
      text])=>html`<button type="button" class="directory-chip" data-market-filter="${key}" aria-pressed="${String(usage===key)}"${countErrors[key]?html` title="${countErrors[key]}"`:''}>${
      text} <span>${counts[key] ?? '—'}</span></button>`)}`);
    if(focusedFilter)root.querySelector(`[data-market-filter="${focusedFilter}"]`)?.focus();
    const page=usage==='attention'?paginate(attention,pageNumber):{...pagination,items:allItems};pageNumber=page.page;items=page.items;
    list.hidden=!items.length;empty.hidden=Boolean(items.length);empty.setAttribute('role','status');
    setHtml(empty, html`${query || usage!=='all'?html`<strong>${$t("没有匹配的{0}", [label])}</strong>${$t("请调整搜索条件。")}`:html`<strong>${$t("尚未安装{0}", [label])}</strong>${$t("可手动安装后在员工中选择。")}`}`);
    setHtml(list, html`${items.map(item=>{
      const count=employeeCount(item),tools=toolsState.get(item.id),type=mcpMetadata.get(item.id)?.type;
      const componentText=['skills','agents','hooks'].map((key,index)=>{const count=Array.isArray(item.components?.[key])?item.components[key].length:item.components?.[key];return count?`${count} ${['Skill','Subagent','Hook'][index]}`:'';}).filter(Boolean).join(' · ') || $t("未包含组件");
      const toolsText=tools?.pending?$t("正在连接，若需授权请在浏览器确认"):tools?.signedOut?$t("已退出授权"):tools?.error?$t("工具读取失败"):typeof tools?.total==='number'?$t("已连接")+' · '+$t("{0} 个工具", [tools.total]):mcpMetadata.get(item.id)?.oauth==='expired'?$t("需要重新授权"):$t("工具尚未读取");
      const useText=count ? $t("{0} 位员工", [count]) : usage==='unused' ? $t("未被使用") : count===0 ? $t("0 位员工") : employeesError ? $t("使用情况读取失败") : $t("使用情况未读取");
      const source=plugin?sourceLabel(item):installedDate(item);
      const menu=html`${plugin?'':html`<button class="small-button" ${item.source?.local?'hidden':''} data-extension-edit="${item.id}">${$t("编辑")}</button><button class="small-button" data-extension-retry="${item.id}">${
        tools?.error?$t("重试读取工具"):$t("重新读取工具")}</button>`}<button class="small-button" data-extension-check="${item.id}">${$t("检查兼容性")}</button><button class="small-button" ${item.source?.local?'hidden':''} data-extension-copy="${
        item.id}">${plugin?$t("复制来源地址"):$t("复制配置（已脱敏）")}</button><button class="small-button danger" data-extension-delete="${item.id}">${$t("删除")}</button>`;
      return html`<article class="agent-card installed-extension-card" data-extension-id="${item.id}"><div class="extension-card-heading">${extensionAvatar(item.id,item.name)}<div class="extension-card-identity"><div class="extension-title-line"><button type="button" class="text-action extension-name" title="${
        item.name}" data-extension-detail="${item.id}">${item.name}</button>${plugin?(item.version?html`<span class="extension-tag">${String(item.version).replace(/^v/,
        '')}</span>`:''):html`<span class="extension-tag">${type || $t("类型未读取")}</span>`}</div><small class="extension-source" title="${source}">${source}</small></div>${!plugin && tools?.error?
        html`<span class="extension-error">${htmlSlots($t("{0}读取失败"), icon('xcircle',14))}</span>`:item.warnings?.length?html`<span class="extension-warning">${htmlSlots($t("{0}警告"), icon('alert',
          14))}</span>`:''}</div><p class="extension-card-description">${!plugin && tools?.error?tools.error:item.description || $t(
        "未填写说明")}</p><div class="directory-card-actions extension-card-footer"><div class="extension-footer-meta"><span>${plugin?componentText:toolsText}</span><span class="extension-usage">${icon(
        'people',13)}${useText}</span></div>${!plugin && tools?.error?html`<button type="button" class="small-button" data-extension-retry="${item.id}">${$t("重试")}</button>`:''}${actionMenu(menu,
        $t("{0}更多操作", [label]))}</div></article>`;
    })}`);
    setHtml(root.querySelector('[data-market-pager]'), html`${paginationMarkup(page,plugin?'marketplace':'mcp')}`);
  }
  async function load() {
    if(!root?.isConnected)return;
    const target=root,request=++ticket,search=query,filter=usage,requestedPage=pageNumber;
    const current=()=>request===ticket && root===target && target.isConnected;
    const samePage = savedKey===JSON.stringify([search,filter,requestedPage]);
    loaded=loaded && samePage;readError='';totals={all:null,unused:null};countErrors={};employees=null;employeesError='';rows();
    async function collect(endpoint,key,params={}) {
      const found=[];
      for(let page=1;;page++){
        const result=await api(`${endpoint}?${new URLSearchParams({...params,page:String(page)})}`);
        if(!current())return null;
        found.push(...(result[key] || []));
        if(!result.hasMore && !(result.page<result.totalPages))return found;
      }
    }
    const key=plugin?'plugins':'entries',serverFilter=filter==='unused'?'unused':'all';
    const otherFilter=serverFilter==='all'?'unused':'all';
    // Counts and employee references enrich cards independently. A slow or
    // failed auxiliary query must not hide an already confirmed current page.
    void api(`${path}?${new URLSearchParams({search,usage:otherFilter,page:'1'})}`).then(result=>{
      if(!current())return;
      totals[otherFilter]=result.total;rows();
    }).catch(error=>{if(current()){countErrors[otherFilter]=$t("{0}计数读取失败：{1}；点击该筛选可重新读取", [otherFilter==='unused'?$t("未被使用"):$t("全部"), error.message]);rows();}});
    void collect('/api/agents','agents',{pageSize:'100'}).then(agents=>{
      if(!current() || !agents)return;
      employees=agents.filter(agent=>agent.status!=='deleted');rows();
    }).catch(error=>{if(current()){employeesError=error.message;rows();}});
    try {
      if(filter==='attention'){
        // Tool failures are explicit, session-local discoveries, not a server
        // state. Only this requested filter needs the full searched catalog.
        allItems=await collect(path,key,{search,usage:'all'});
        if(!current())return;
        totals.all=allItems.length;pagination=null;
      }else{
        const result=await api(`${path}?${new URLSearchParams({search,usage:serverFilter,page:String(requestedPage)})}`);
        if(!current())return;
        allItems=result[key] || [];
        pagination={page:result.page || 1,pageSize:result.pageSize || 20,total:result.total ?? allItems.length,totalPages:result.totalPages || 1};
        totals[serverFilter]=pagination.total;
      }
      loaded=true;savedKey=JSON.stringify([search,filter,requestedPage]);savedAt=Date.now();rows();
      if(!plugin)void loadMcpMetadata(request,target);
    } catch(error) {if(current()){readError=error.message;if(loaded)toast(error.message,true);rows();}}
  }
  async function loadMcpMetadata(request,target) {
    // Only read configuration for the visible page. Never launch a tool server
    // just to populate cards; discovery is still an explicit detail/retry action.
    await Promise.all(items.filter(item=>!mcpMetadata.has(item.id)).map(async item=>{
      try{const detail=await api(`${path}/${encodeURIComponent(item.id)}`);
        if(request!==ticket || root!==target)return;
        const server=Object.values(detail.configuration?.mcpServers || {})[0];
        const type=server?.command?'stdio':server?.type==='sse'?'SSE':server?.url?'HTTP':null;
        mcpMetadata.set(item.id,{type,oauth:detail.oauth});
      }catch{/* Keep the truthful unread label; the detail action exposes errors. */}
    }));
    if(request===ticket && root===target)rows();
  }
  async function cardAction(button) {
    if(button.disabled)return;
    button.disabled=true;
    const id=button.dataset.extensionCheck || button.dataset.extensionUpdate || button.dataset.extensionRetry || button.dataset.extensionDelete;
    try{
      if(button.dataset.extensionDelete){
        const item=allItems.find(item=>item.id===id);
        const accepted=await confirmDialog({title:$t("删除{0}", [label]),message:item?.source?.local?'卸载本机程序并移除员工和角色的配置？登录数据将保留，历史任务将无法启动该版本。':$t("从已安装列表删除「{0}」？将同时从所有数字员工的当前配置中移除；历史任务所需文件和记录保留。{1}", [item?.name || label, plugin?$t("独立安装的 MCP 不受影响。"):'']),confirmLabel:$t("删除{0}", [label]),danger:true});
        if(!accepted)return;
        await api(`${path}/${encodeURIComponent(id)}`,{method:'DELETE',body:'{}'});toolsState.delete(id);toast($t("{0}已删除。", [label]));
      }else if(button.dataset.extensionCheck){await api(`${path}/${encodeURIComponent(id)}/compatibility`,{method:'POST',body:'{}'});toast($t("兼容性已更新。"));}
      else {await discoverTools(id,true);}
      await load();
    }catch(error){toast(error.message,true);}finally{if(button.isConnected)button.disabled=false;}
  }
  async function discoverTools(id,refresh=false,oauth) {
    if(!oauth && mcpMetadata.get(id)?.oauth){
      toolsState.set(id,{pending:true});
      if(root?.isConnected && loaded)rows();
    }
    try{const result=await api(`${path}/${encodeURIComponent(id)}/tools`,{method:'POST',body:JSON.stringify({refresh,oauth})});
      toolsState.set(id,oauth==='logout'?{signedOut:true}:{total:result.total});
      if(result.oauth && mcpMetadata.has(id))mcpMetadata.get(id).oauth=result.oauth;return result;}
    catch(error){
      const entry=allItems.find(item=>item.id===id);
      const search=entry ? (entry.name+' '+(entry.description || '')).toLocaleLowerCase() : toolsState.get(id)?.search || '';
      toolsState.set(id,{error:error.message,search});throw error;
    }
    finally{if(root?.isConnected && loaded)rows();}
  }
  async function copyExtension(id) {
    try {const item=await api(`${path}/${encodeURIComponent(id)}`);const value=plugin?(item.source?.origin?.url || item.source?.url):JSON.stringify(item.configuration,null,2);if(!value)throw Error($t("没有记录来源地址"));await navigator.clipboard.writeText(value);toast(plugin?$t("来源地址已复制。"):$t("脱敏配置已复制。"));}
    catch(error){toast(error.message,true);}
  }
  async function detail(id,errorMessage='') {
    if(!root?.isConnected)return;
    openModal(html`<header class="directory-detail-header"><h2>${$t("{0}详情", [label])}</h2>${plugin?html`<button type="button" class="small-button" data-check-compatibility>${$t(
      "检查兼容性")}</button>`:html`<button type="button" class="small-button" data-edit-mcp disabled>${$t("编辑")}</button>`}${actionMenu(html`${plugin?'':html`<button type="button" class="small-button"
      data-mcp-rediscover>${$t("重新读取工具")}</button>`}<button type="button" class="small-button" data-copy-extension>${plugin?$t("复制来源地址"):$t("复制配置（已脱敏）")}</button><button type="button"
      class="small-button danger" data-delete-extension>${$t("删除")}</button>`,$t("{0}详情更多操作", [label]))}<button type="button" class="ghost-button" data-close-modal aria-label="${$t("关闭{0}详情",
      [label])}">×</button></header><div class="directory-detail-body"><p class="field-error" role="alert" data-extension-delete-error>${errorMessage}</p><div data-extension-detail-body
      role="status">${$t("正在读取…")}</div></div>`, {drawer:true});
    const target=document.querySelector('[data-extension-detail-body]');
    target.closest('.modal').classList.add('extension-detail-modal','detail-drawer');
    target.closest('.modal').querySelector('[data-close-modal]').focus();
    const entry=allItems.find(item=>item.id===id);
    let loadedItem=null;
    const edit=target.closest('.modal').querySelector('[data-edit-mcp]');
    if(edit)edit.onclick=async()=>{
      edit.disabled=true;
      try {
        const item=loadedItem || await api(`${path}/${encodeURIComponent(id)}`);
        if(edit.isConnected)installMcp(item);
      }catch(error){if(edit.isConnected)toast(error.message,true);}
      finally{if(edit.isConnected)edit.disabled=false;}
    };
    target.closest('.modal').querySelector('[data-copy-extension]').onclick=()=>copyExtension(id);
    const rediscover=target.closest('.modal').querySelector('[data-mcp-rediscover]');
    if(rediscover)rediscover.onclick=()=>{const refresh=target.querySelector('[data-mcp-tools-refresh]');if(refresh)refresh.click();};
    const compatibilityButton=document.querySelector('[data-check-compatibility]');
    if(compatibilityButton)compatibilityButton.onclick=async event=>{
      const button=event.currentTarget;button.disabled=true;
      try{await api(`${path}/${encodeURIComponent(id)}/compatibility`,{method:'POST',body:'{}'});await load();if(root?.isConnected)await detail(id);toast($t("兼容性已更新。"));}
      catch(error){toast(error.message,true);if(button.isConnected)button.disabled=false;}
    };
    document.querySelector('[data-delete-extension]').onclick=async event=>{
      const view=root;
      event.currentTarget.disabled=true;
      const accepted=await confirmDialog({title:$t("删除{0}", [label]),message:entry?.source?.local?'卸载本机程序并移除员工和角色的配置？登录数据将保留，历史任务将无法启动该版本。':$t("从已安装列表删除「{0}」？将同时从所有数字员工的当前配置中移除；历史任务所需文件和记录保留。{1}", [entry?.name || label, plugin?$t("独立安装的 MCP 不受影响。"):'']),confirmLabel:$t("删除{0}", [label]),danger:true});
      if(root!==view || !view.isConnected)return;
      if(!accepted){if(!document.querySelector('#modal-content').childElementCount){await detail(id);document.querySelector('[data-delete-extension]')?.focus();}return;}
      try {await api(`${path}/${encodeURIComponent(id)}`,{method:'DELETE',body:'{}'});toolsState.delete(id);toast($t("{0}已删除。", [label]));await load();}
      catch(error){if(root===view && !document.querySelector('#modal-content').childElementCount)await detail(id,error.message);else toast(error.message,true);}
    };
    try {
      const item=await api(`${path}/${encodeURIComponent(id)}`);if(!target.isConnected)return;
      loadedItem=item;
      if(item.source?.local){
        if(edit) edit.hidden=true;
        target.closest('.modal').querySelector('[data-copy-extension]').hidden=true;
      }
      target.removeAttribute('role');
      const server=Object.values(item.configuration?.mcpServers || {})[0];
      const type=server?.command?'stdio':server?.type==='sse'?'SSE':server?.url?'HTTP':$t("类型未记录");
      setHtml(target, html`<div class="extension-detail-overview"><span class="agent-card-avatar extension-avatar color-${extensionAvatarColor(item.id)}" aria-hidden="true">${[...item.name].slice(0,
        2).join('').toUpperCase()}</span><div><h3>${item.name}</h3><p>${item.description || ''}</p><div class="extension-detail-meta">${plugin && item.version?html`<span class="extension-tag">${
        /^v/.test(item.version)?item.version:'v'+item.version}</span>`:html`<span class="extension-tag">${plugin?'':type}</span>`}<span>${installedDate(item)}</span>${plugin?html`<span>${
        sourceLabel(item)}</span>`:html`<span>${$t("可被 {0} 选择",
        [item.providers.map(providerLabel).join('、')])}</span>`}</div></div></div>${plugin?html`<section class="extension-detail-section plugin-components"><h4>${$t(
        "包含的组件")}</h4><div class="plugin-detail-tabs" role="tablist" aria-label="${$t("插件组件")}">${['skills','agents','hooks'].map((key,
        index)=>html`<button type="button" role="tab" id="plugin-tab-${key}" aria-controls="plugin-component-panel" aria-selected="${String(index===0)}" tabindex="${index===0?
        0:-1}" data-plugin-tab="${key}">${['Skill','Subagent','Hook'][index]} <span>${item.components[key].length}</span></button>`)}</div><div id="plugin-component-panel" role="tabpanel"
        aria-labelledby="plugin-tab-skills" tabindex="0">${components(item,'skills')}</div></section>`:html`<section class="extension-detail-section mcp-configuration" aria-label="${$t(
        "连接配置")}"><h4>${$t("连接配置")}</h4>${item.source?.local?html`<p>本机安装${item.version?' · v'+item.version:''} · 每位员工独立保存登录信息。卸载保留登录数据。</p>`:html`<pre class="mcp-json-detail">${JSON.stringify(item.configuration,null,2)}</pre><p class="field-hint">${$t("{0}原始 JSON 保存在本机私有配置目录，列表不携带此配置。",
        [item.redacted?$t("配置中的鉴权值已隐藏。"):''])}</p>`}</section><section class="extension-detail-section mcp-tools-panel"><header><h4>${$t("工具")} <span data-mcp-tools-count hidden></span></h4><button
        type="button" class="text-action" data-mcp-tools-refresh aria-label="${$t("刷新工具列表")}" title="${$t("刷新工具列表")}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M20 7v5h-5M19 12a7 7 0 1 0-2 5M20 7l-3-3"/></svg></button></header><div data-mcp-tools role="status">${$t(
        "正在读取工具…")}</div></section>`}${usedBy(item)}`);
      target.querySelectorAll('[data-jump-view]').forEach(button=>{button.onclick=()=>{closeModal();globalThis.document?.querySelector('.nav-item[data-view="agents"]')?.click();};});
      if(!plugin){
        const tools=target.querySelector('[data-mcp-tools]'),button=target.querySelector('[data-mcp-tools-refresh]'),heading=target.querySelector('[data-mcp-tools-count]');
        let discovered={tools:[],total:0},toolSearch='',toolPage=1;
        const renderTools=()=>{
          const result=mcpToolPage(discovered,{search:toolSearch,page:toolPage});toolPage=result.page;
          setHtml(tools, html`<label class="form-field">${$t("搜索工具")}<input type="search" data-tool-search value="${toolSearch}" placeholder="${$t("名称或说明")}"></label><div data-tool-rows>${
            result.tools.length ? result.tools.map(tool=>html`<article class="plugin-detail-component mcp-tool">${icon('tool')}<div><strong>${tool.name}</strong>${tool.title && tool.title!==
            tool.name?html`<small>${tool.title}</small>`:''}${tool.description?html`<p>${tool.description}</p>`:''}<details><summary>${$t("参数与返回值")}</summary><pre>${JSON.stringify(
            {inputSchema:tool.inputSchema,...(tool.outputSchema?{outputSchema:tool.outputSchema}:{})},null,
            2)}</pre></details></div></article>`) : html`<p class="field-hint">${$t("没有匹配的工具。")}</p>`}</div><div class="form-actions"><button type="button" class="small-button" data-tool-prev ${
            toolPage===1?'disabled':''}>${$t("上一页")}</button><span>${$t("{0} / {1} · {2} 个工具", [toolPage, result.totalPages,
            result.total])}</span><button type="button" class="small-button" data-tool-next ${!result.hasMore?'disabled':''}>${$t("下一页")}</button></div>`);
          const search=tools.querySelector('[data-tool-search]');search.oninput=()=>{toolSearch=search.value;const start=search.selectionStart,end=search.selectionEnd;toolPage=1;renderTools();const next=tools.querySelector('[data-tool-search]');next.focus({preventScroll:true});next.setSelectionRange(start,end);};
          tools.querySelector('[data-tool-prev]').onclick=()=>{toolPage--;renderTools();};tools.querySelector('[data-tool-next]').onclick=()=>{toolPage++;renderTools();};
        };
        const logout=document.createElement('button');
        logout.type='button';
        logout.className='small-button';
        logout.setAttribute('role','menuitem');
        logout.textContent=$t("退出授权");
        const local=!document.querySelector('meta[name="baton-remote-workspace"]');
        let status=item.oauth;
        const loadTools=async(refresh=false,oauth)=>{
          logout.remove();
          button.disabled=true;tools.setAttribute('role','status');tools.textContent=local && status && !oauth?$t("正在连接，若需授权请在浏览器确认"):$t("正在读取工具…");
          try{
            const result=await discoverTools(id,refresh,oauth);if(!tools.isConnected)return;
            status=result.oauth;
            if(oauth==='logout'){heading.hidden=true;tools.textContent=$t("已退出授权");return;}
            heading.hidden=false;heading.textContent=result.total;tools.removeAttribute('role');
            discovered=result;renderTools();
          }catch(error){if(tools.isConnected){heading.hidden=true;tools.setAttribute('role','alert');setHtml(tools, html`<div class="mcp-tools-error">${icon('xcircle',
            16)}<div><strong>${$t("无法读取工具列表")}</strong><p>${error.message}</p><div><button type="button" class="small-button" data-mcp-retry>${$t("重试")}</button><button type="button"
            class="small-button" data-mcp-edit>${$t("编辑配置")}</button></div></div></div>`);tools.querySelector('[data-mcp-retry]').onclick=()=>loadTools(true);
            if(item.source?.local)tools.querySelector('[data-mcp-edit]').hidden=true;
            tools.querySelector('[data-mcp-edit]').onclick=()=>installMcp(item);}}
          finally{
            if(button.isConnected){
              button.disabled=false;
              if(local && ['authorized','expired'].includes(status))rediscover.after(logout);
            }
          }
        };
        logout.onclick=()=>loadTools(false,'logout');
        button.onclick=()=>loadTools(true);void loadTools();
      }
      if(plugin){
        insertHtml(target.querySelector('.extension-detail-overview'), 'afterend', html`<section class="extension-detail-section plugin-runtime-compatibility"><h4>${$t("运行时兼容性")} <small>${
          item.providers.length} / ${RUNTIME_IDS.length}</small></h4>${runtimeBadges(item)}<details class="compatibility-reasons"><summary>${$t("查看 {0} 项不兼容原因",
          [RUNTIME_IDS.filter(provider=>!item.providers.includes(provider)).length])}</summary>${RUNTIME_IDS.filter(provider=>!item.providers.includes(provider)).map(provider=>
          html`<p class="field-hint">${providerLabel(provider)}：${supportReason(item,provider)}</p>`)}<p class="field-hint">${$t("支持表示组件静态兼容，不代表本机 CLI、依赖或账号已通过实际执行验证。")}</p></details></section>`);
        insertHtml(target.querySelector('.extension-detail-overview'), 'afterend', html`${warningMarkup(item.warnings)}`);
        const tabs=[...target.querySelectorAll('[data-plugin-tab]')];const select=button=>{tabs.forEach(tab=>{tab.setAttribute('aria-selected',String(tab===button));tab.tabIndex=tab===button?0:-1;
          });const panel=target.querySelector('[role=tabpanel]');panel.setAttribute('aria-labelledby',button.id);setHtml(panel, html`${components(item,button.dataset.pluginTab)}`);};
          tabs.forEach((button,index)=>{button.onclick=()=>select(button);button.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();
          const next=event.key==='Home'?tabs[0]:event.key==='End'?tabs.at(-1):tabs[(index+(event.key==='ArrowRight'?1:tabs.length-1))%tabs.length];select(next);next.focus();};});}
    } catch(error) {if(target.isConnected) {target.setAttribute('role','alert');target.textContent=error.message;}}
    finally {if(edit?.isConnected)edit.disabled=false;}
  }
  function installMcp(item) {
    if(item instanceof Event)item=null;
    const editing=Boolean(item),action=editing?$t("保存修改"):$t("安装 MCP");
    openModal(html`<h2>${editing?$t("编辑"):$t("安装")} MCP</h2><p class="modal-intro">${editing?$t("保存为新版本并更新当前员工的选择；已启动任务和排队调用保持原配置。隐藏值保持原样即可保留，删除字段可清除。"):$t(
      "导入一个 MCP Server 的 JSON。同一安装名称再次导入会覆盖并更新当前员工选择，历史任务不变；首次安装不会自动绑定员工。")}</p><form id="mcp-market-form"><div class="form-field"><label>${$t("名称")}<input name="name" required
      maxlength="80"></label></div><div class="form-field"><label>${$t("说明（选填）")}<input name="description" maxlength="500"></label></div><div class="form-field"><label>MCP JSON<textarea
      name="content" rows="6" required spellcheck="false" autocomplete="off" placeholder='{"mcpServers":{"service":{"type":"streamableHttp","url":"https://example.com/mcp"}}}'></textarea></label>\
</div><p class="field-hint">${$t("支持 stdio、SSE、Streamable HTTP；Claude Code 和 Codex 均可选择。不会安装依赖或修改全局 CLI。")}</p><p role="alert" data-market-error></p><div class="form-actions"><button type="button"
      class="ghost-button" data-close-modal>${$t("取消")}</button><button class="primary-button" type="submit">${action}</button></div></form>`);
    const form=document.querySelector('#mcp-market-form');
    const identity=document.createElement('div');identity.className='mcp-install-identity';
    const fields=[...form.querySelectorAll('.form-field')];fields[0].before(identity);identity.append(...fields.slice(0,2));
    if(editing){form.elements.name.value=item.name;form.elements.description.value=item.description || '';form.elements.content.value=JSON.stringify(item.configuration,null,2);}
    form.onsubmit=async event=>{event.preventDefault();const button=form.querySelector('[type=submit]');button.disabled=true;
      try {const result=await api(editing?`${path}/${encodeURIComponent(item.id)}`:path,{method:editing?'PUT':'POST',body:JSON.stringify({name:form.elements.name.value,description:form.elements.description.value,content:form.elements.content.value})});if(form.isConnected)closeModal();toast(editing?$t("MCP 已更新，历史任务配置保持不变。"):result.replacements?.length?$t("MCP 已覆盖，已更新 {0} 位员工；历史配置保留。", [result.employees.length]):$t("MCP 已安装，尚未绑定员工。"));await load();
        if(result.oauth && !document.querySelector('meta[name="baton-remote-workspace"]')){
          try{await discoverTools(result.id,true);}
          catch(error){toast(error.message,true);}
        }}
      catch(error) {if(form.isConnected){form.querySelector('[data-market-error]').textContent=error.message;button.disabled=false;}}
    };
  }
  async function installed(result,dialog) {
    const dialogWasOpen=dialog.isConnected;
        if(dialog.isConnected)closeModal();toast($t("已安装 {0} 个插件{1}{2}", [result.plugins.length, result.mcps.length?$t("，另拆分 {0} 个 MCP", [result.mcps.length]):'',
        result.replacements?.length?$t("；覆盖 {0} 个已有版本，更新 {1} 位员工；历史配置保留。", [result.replacements.length, result.employees.length]):$t("，尚未绑定员工。")]));await load();
        if(dialogWasOpen && root?.isConnected && result.warnings?.length)openModal(html`<h2>${$t("⚠️ 插件安装存在错误")}</h2><p>${$t("已安装 {0} 个插件。以下组件已跳过，其他组件可正常使用。",
        [result.plugins.length])}</p>${warningMarkup(result.warnings)}<div class="form-actions"><button type="button" class="primary-button" data-close-modal>${$t("知道了")}</button></div>`);
  }
  function discoverOnline() {
    const completed=new Map();
    openModal(html`<section class="online-market" data-online-market>
      <header class="online-market-header"><h2>${icon('compass')}${$t("在线发现")}</h2>
        <button type="button" class="ghost-button" data-online-back hidden>${icon('back')}${$t("返回结果@@marketplace")}</button>
      </header>
      <div class="online-market-search" data-online-search>
        <label for="online-market-query">${$t("搜索公共市场")}</label>
        <div>${icon('search')}<input id="online-market-query" type="search" maxlength="200" autocomplete="off"
          placeholder="${plugin?$t("搜索插件、Skill 或仓库"):$t("搜索 MCP 或服务地址")}"></div>
      </div>
      <div class="online-market-scroll" data-online-list>
        <p data-online-status role="status"></p>
        <div class="online-market-grid" data-online-results></div>
      </div>
      <div class="online-market-scroll" data-online-detail hidden></div>
      <footer class="online-market-footer" data-online-pager hidden></footer>
      <footer class="online-market-footer online-market-detail-footer" data-online-detail-footer hidden></footer>
    </section>`);
    const dialog=document.querySelector('[data-online-market]');
    const search=dialog.querySelector('input'),searchbar=dialog.querySelector('[data-online-search]');
    const list=dialog.querySelector('[data-online-list]'),results=dialog.querySelector('[data-online-results]');
    const status=dialog.querySelector('[data-online-status]'),pager=dialog.querySelector('[data-online-pager]');
    const detail=dialog.querySelector('[data-online-detail]'),detailFooter=dialog.querySelector('[data-online-detail-footer]');
    const heading=dialog.querySelector('h2'),back=dialog.querySelector('[data-online-back]');
    const modal=dialog.closest('dialog');
    let page=1,listing,request=0,timer,returnFocus,listScroll=0;
    const stages=new Map();
    const type=item=>item.source.type==='stdio'?'stdio · 本机 MCP':item.kind==='skill'?'Skill':label;
    const platformLabel=key=>({default:'通用','darwin-arm64':'macOS · Apple Silicon','darwin-x64':'macOS · Intel',darwin:'macOS',linux:'Linux',win32:'Windows'})[key] || key;
    const cardSource=item=>item.source.type==='stdio'?[platformLabel(item.source.platform),item.source.version && 'v'+item.source.version].filter(Boolean).join(' · '):!plugin?new URL(item.source.url).host:item.source.url.replace(/^https:\/\/[^/]+\//,'').replace(/\.git$/,'');
    const installButton=(item,primary=false)=>html`<button type="button" class="${primary?'primary-button':'small-button online-market-install'}"
      aria-label="${$t("安装 {0}",[item.name])}" data-online-install="${item.name}">${$t("安装")}</button>`;
    const errorBox=html`<div class="online-market-error" data-online-install-error hidden><p role="alert"></p>
      <button type="button" class="small-button" data-online-refresh>${$t("刷新目录")}</button></div>`;
    syncInstalls=()=>{
      if(!dialog.isConnected)return;
      for(const button of dialog.querySelectorAll('[data-online-install]')) {
        const name=button.dataset.onlineInstall,busy=pending.has(name),result=completed.get(name);
        const done=result && !result.error;
        button.disabled=busy || Boolean(done);
        button.textContent=busy?(stages.get(name)||$t("正在安装…")):done?$t("已安装"):result?.error?$t("重试"):$t("安装");
        button.setAttribute('aria-label',busy || done?button.textContent+' '+name:$t("安装 {0}",[name]));
        button.setAttribute('aria-busy',String(busy));
        const box=(button.closest('article') || detail).querySelector('[data-online-install-error]');
        box.hidden=busy || !(result?.error || result?.warnings?.length);
        box.querySelector('button').hidden=!result?.error;
        setHtml(box.querySelector('p'),result?.error?html`${result.error}`:html`${warningMarkup(result?.warnings)}`);
      }
    };
    function card(item) {
      const source=cardSource(item);
      return html`<article class="agent-card installed-extension-card online-market-card">
        <div class="extension-card-heading">${extensionAvatar(item.name,item.name)}<div class="extension-card-identity">
          <div class="extension-title-line"><button type="button" class="text-action extension-name online-market-card-name"
            data-online-open="${item.name}" title="${item.name}">${item.name}</button></div>
          <small class="extension-source" title="${source}">${source}</small></div>
        </div><p class="extension-card-description">${item.description || $t("未填写说明")}</p>
        <div class="directory-card-actions extension-card-footer">
          <span class="online-market-card-meta">${type(item)}${item.license?' · '+item.license:''}</span>
          <div class="online-market-card-actions"><button type="button" class="text-action" data-online-open="${item.name}"
            aria-label="${$t("查看 {0} 详情",[item.name])}">${$t("详情")}</button>${installButton(item)}</div>
        </div>${errorBox}
      </article>`;
    }
    function showList(restore=false) {
      detail.hidden=detailFooter.hidden=back.hidden=true;
      detail.replaceChildren();
      detailFooter.replaceChildren();
      heading.hidden=searchbar.hidden=list.hidden=false;
      pager.hidden=!pager.childElementCount;
      modal.setAttribute('aria-labelledby',heading.id);
      if(restore) {
        list.scrollTop=listScroll;
        returnFocus?.focus({preventScroll:true});
      }
    }
    function showDetail(item,button) {
      returnFocus=button;
      listScroll=list.scrollTop;
      list.hidden=searchbar.hidden=pager.hidden=heading.hidden=true;
      detail.hidden=detailFooter.hidden=back.hidden=false;
      const repository=item.source.url || '';
      const href=/^https:\/\/github\.com\//.test(repository)?safeUrl(repository.replace(/\.git$/,'')):'';
      setHtml(detail,html`<div class="agent-card online-market-identity">
        <div class="extension-card-heading">${extensionAvatar(item.name,item.name)}
          <div class="extension-card-identity"><h3 id="online-market-item-name" tabindex="-1">${item.name}</h3>
          <span class="extension-source">${type(item)} · ${cardSource(item)}</span></div></div>
        </div><section class="extension-detail-section"><h4>${$t("简介")}</h4><p>${item.description || $t("未填写说明")}</p></section>
        <section class="extension-detail-section"><h4>${$t("来源信息")}</h4><dl>
          ${plugin?html`<dt>${$t("许可证")}</dt><dd>${item.license || '—'}</dd>
          <dt>${$t("仓库地址")}</dt><dd>${href?html`<a href="${href}" target="_blank" rel="noopener noreferrer">${repository}</a>`:repository}</dd>
          <dt>${$t("仓库内路径")}</dt><dd><code>${item.source.path}</code></dd>
          <dt>${$t("固定提交")}</dt><dd><code>${item.source.sha}</code></dd>`:item.source.type==='stdio'?html`<dt>${$t("固定提交")}</dt><dd><code>${listing.catalogRevision}</code></dd><dt>本机安装</dt><dd>${item.source.command?'将启动本机命令 '+item.source.command+'。':'官方市场脚本将以当前用户身份运行。'}安装后按员工分配，登录数据独立保存，卸载时保留。</dd>`:html`<dt>URL</dt><dd><code>${repository}</code></dd>`}
        </dl></section>${errorBox}`);
      setHtml(detailFooter,installButton(item,true));
      syncInstalls();
      const title=detail.querySelector('h3');
      modal.setAttribute('aria-labelledby',title.id);
      detail.scrollTop=0;
      title.focus({preventScroll:true});
    }
    async function render({focusResults=false}={}) {
      clearTimeout(timer);
      const current=++request;
      listing=undefined;
      results.replaceChildren();
      pager.replaceChildren();
      pager.hidden=true;
      list.scrollTop=0;
      status.textContent=$t("正在读取公共市场…");
      list.setAttribute('aria-busy','true');
      try {
        const params=new URLSearchParams({online:'true',search:search.value,page:String(page)});
        const url=path+'?'+params;
        const found=await api(url,{pageRead:true});
        if(!dialog.isConnected || current!==request)return;
        if(found.refreshing) {
          const checkRefresh=async()=>{
            if(!dialog.isConnected || current!==request)return;
            try {
              const latest=await api(url,{pageRead:true});
              if(!dialog.isConnected || current!==request)return;
              if(latest.refreshing){timer=setTimeout(checkRefresh,2000);return;}
              if(latest.catalogRevision!==found.catalogRevision && detail.hidden && !pending.size) {
                void render();
                return;
              }
              status.textContent=latest.offline?'暂时无法更新，正在显示本机缓存':listing.items.length?'':$t("没有匹配的条目");
            } catch { /* Keep the displayed page if the workspace disconnects. */ }
          };
          timer=setTimeout(checkRefresh,1500);
        }
        listing={items:plugin?found.plugins:found.entries,catalogRevision:found.catalogRevision};
        page=found.page;
        status.textContent=found.offline?'暂时无法更新，正在显示本机缓存':listing.items.length?'':$t("没有匹配的条目");
        setHtml(results,listing.items.length?html`${listing.items.map(card)}`:search.value.trim()?html`<div class="online-market-state">
          <button type="button" class="small-button" data-online-clear>${$t("清空搜索")}</button></div>`:html``);
        syncInstalls();
        setHtml(pager,html`${paginationMarkup(found,'online-plugins')}`);
        pager.hidden=!pager.childElementCount;
        if(focusResults && document.activeElement===search) (results.querySelector('[data-online-open]') || search).focus({preventScroll:true});
      } catch(error) {
        if(!dialog.isConnected || current!==request)return;
        status.textContent='';
        setHtml(results,html`<div class="online-market-state"><p role="alert">${error.message}</p>
          <button type="button" class="small-button" data-online-retry>${$t("重试")}</button></div>`);
        if(focusResults && document.activeElement===search) results.querySelector('[data-online-retry]').focus();
      } finally {
        if(current===request) list.setAttribute('aria-busy','false');
      }
    }
    search.oninput=()=>{
      clearTimeout(timer);
      ++request;
      page=1;
      listing=undefined;
      results.replaceChildren();
      pager.hidden=true;
      status.textContent=$t("正在读取公共市场…");
      list.setAttribute('aria-busy','true');
      timer=setTimeout(()=>{if(dialog.isConnected)void render();},200);
    };
    back.onclick=()=>showList(true);
    dialog.onclick=async event=>{
      const button=event.target.closest('button');
      if(!button)return;
      if(button.matches('[data-online-retry],[data-online-refresh],[data-online-clear]')) {
        if(button.hasAttribute('data-online-clear')) {search.value='';page=1;}
        if(!detail.hidden)showList();
        search.focus();
        void render();
        return;
      }
      if(button.dataset.page) {
        page=Number(button.dataset.page);
        search.focus({preventScroll:true});
        void render({focusResults:true});
        return;
      }
      const entry=listing?.items.find(item=>item.name===(button.dataset.onlineOpen || button.dataset.onlineInstall));
      if(!entry)return;
      if(button.hasAttribute('data-online-open')) {showDetail(entry,button);return;}
      const name=entry.name;
      if(pending.has(name))return;
      const revision=listing.catalogRevision;
      const operation=api(plugin?path:path+'/import',{method:'POST',body:JSON.stringify({catalogId:name,catalogRevision:revision})});
      pending.set(name,operation);
      const poll=entry.source.type==='stdio' && setInterval(async()=>{
        if(!dialog.isConnected)return;
        try {
          const page=await api(path+'?online=true&search='+encodeURIComponent(name));
          const progress=page.entries.find(item=>item.name===name)?.progress;
          if(progress && pending.get(name)===operation){stages.set(name,progress+'…');syncInstalls();}
        } catch { /* Installation response remains authoritative. */ }
      },1500);
      syncInstalls();
      try {
        const result=await operation;
        completed.set(name,result);
        if(entry.source.type==='stdio')toast(name+' · '+$t("已安装")+' · '+result.toolCount+' 个工具');
        if(result.replacements?.length)toast(name+$t("；覆盖 {0} 个已有版本，更新 {1} 位员工；历史配置保留。",[result.replacements.length,result.employees.length]));
        else if(!dialog.isConnected)toast($t("已安装")+' '+name);
        if(root?.isConnected)void load();
        if(result.oauth && !document.querySelector('meta[name="baton-remote-workspace"]'))
          void discoverTools(result.id,true).catch(error=>toast(name+' · '+error.message,true));
      } catch(error) {
        completed.set(name,{error:error.message});
        if(!dialog.isConnected)toast(name+' · '+error.message,true);
      } finally {
        clearInterval(poll);stages.delete(name);
        pending.delete(name);
        syncInstalls();
      }
    };
    search.focus({preventScroll:true});
    void render();
  }
  function installPlugin() {
    openModal(html`<h2>${$t("安装插件")}</h2><p class="modal-intro">${$t("安装来源中的全部插件。同一来源与名称再次导入会覆盖并更新当前员工选择，历史任务不变。自带 MCP 单独入市场，按安装名称覆盖，不会随插件启用。")}</p><form id="market-entry-form"><fieldset
      class="source-type"><legend>${$t("来源类型")}</legend><label><input type="radio" name="sourceType" value="git" checked><svg width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18"
      cy="10" r="2.5"/><path d="M6 8.5v7M18 12.5c0 2-2 3-4 3H8.5"/></svg>${$t("Git 仓库")}</label><label><input type="radio" name="sourceType" value="local"><svg width="14" height="14"
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>${$t(
      "本地目录")}</label></fieldset><div class="form-field"><label for="market-source">${$t("来源地址")}</label><input id="market-source" class="mono-input" name="source" required autocomplete="off"
      spellcheck="false" placeholder="https://github.com/owner/plugins.git"></div><p class="field-hint">${$t(
      "支持插件清单和裸 Skill 仓库；Skill 自动包装为同名、同描述插件，Git 来源仍支持更新。不执行安装脚本，不安装依赖。插件自带的 MCP 会单独出现在 MCP 列表。")}</p><p role="alert" data-market-error></p><div class="form-actions"><button type="button"
      class="ghost-button" data-close-modal>${$t("取消")}</button><button type="submit" class="primary-button">${$t("安装全部插件")}</button></div></form>`);
    const form=document.querySelector('#market-entry-form'),submit=form.querySelector('[type=submit]'),errorBox=form.querySelector('[data-market-error]');
    form.querySelectorAll('[name=sourceType]').forEach(input=>input.onchange=()=>{form.elements.source.placeholder=input.value==='local'?'/absolute/path/to/plugins':'https://github.com/owner/plugins.git';});
    form.onsubmit=async event=>{event.preventDefault();submit.disabled=true;submit.textContent=$t("正在安装…");errorBox.textContent='';
      try {const result=await api(path,{method:'POST',body:JSON.stringify({[form.elements.sourceType.value==='local'?'path':'url']:form.elements.source.value.trim()})});
        await installed(result,form);}
      catch(error){if(form.isConnected){errorBox.textContent='⚠️ '+error.message;submit.disabled=false;submit.textContent=$t("安装全部插件");}}
    };
  }
  return {
    mount(target){if(root===target)return;root=target;
      setHtml(root, html`<div class="page-heading"><div><h2>${plugin?$t("插件"):label}</h2><p>${plugin?$t("从公共市场、Git 仓库或本地目录安装插件与 Skill。"):$t(
        "为员工连接外部工具与数据源。支持 stdio、SSE 与 Streamable HTTP，不会安装依赖或修改全局 CLI。")}</p></div></div><div class="directory-toolbar paper-filter-toolbar"><div class="directory-chips" data-market-chips
        aria-label="${$t("{0}筛选", [label])}"></div><input type="search" aria-label="${$t("搜索{0}", [label])}" placeholder="${$t("搜索已安装{0}",
        [label])}"></div><div class="directory-content"><div data-market-list hidden aria-live="polite"></div><div class="directory-empty market-directory-empty" data-market-empty role="status">${
        $t("正在读取已安装项…")}</div><div data-market-pager></div></div>`);
      if(headerActions){
        const installLabel = plugin ? $t("安装插件") : $t("安装 MCP");
        setHtml(headerActions, html`
          <button type="button" class="small-button marketplace-toolbar-icon" data-online-discover data-tooltip="${$t("在线发现")}" aria-label="${$t("在线发现")}">${icon('compass')}</button>
          ${plugin ? html`
          <button type="button" class="small-button marketplace-toolbar-icon" data-extension-update="all" data-tooltip="${$t("更新全部")}" aria-label="${$t("更新全部")}">${icon('refresh')}</button>
          ` : ""}
          <button type="button" class="primary-button marketplace-toolbar-icon" ${plugin ? html`data-install-plugin` : html`data-add-mcp`}
            data-tooltip="${installLabel}" aria-label="${installLabel}">${icon('download')}</button>`);
        headerActions.querySelector(plugin?'[data-install-plugin]':'[data-add-mcp]').onclick=plugin?installPlugin:installMcp;
        headerActions.querySelector('[data-online-discover]').onclick=discoverOnline;
        if(plugin){const target=root;
        updateAction=createPluginUpdateAction(headerActions.querySelector('[data-extension-update]'),{api,notify:toast,onUpdated:load,isActive:()=>root===target && target.isConnected});
        void updateAction.refresh();}}
      root.querySelector('[data-market-chips]').onclick=event=>{const button=event.target.closest('[data-market-filter]');if(!button)return;usage=button.dataset.marketFilter;pageNumber=1;clearTimeout(searchTimer);searchTimer=null;void load();};
      root.querySelector('input').value=query;root.querySelector('input').oninput=event=>{query=event.target.value;pageNumber=1;++ticket;clearTimeout(searchTimer);searchTimer=setTimeout(()=>{searchTimer=null;void load();},200);};
      root.querySelector('[data-market-pager]').onclick=event=>{const button=event.target.closest('[data-page]');if(button){pageNumber=Number(button.dataset.page);if(usage==='attention'){rows();if(!plugin)void loadMcpMetadata(ticket,root);}else void load();}};
      root.querySelector('[data-market-list]').onclick=event=>{const button=event.target.closest('[data-extension-detail]'),edit=event.target.closest('[data-extension-edit]'),copy=event.target.closest('[data-extension-copy]');if(button)void detail(button.dataset.extensionDetail);else if(copy)void copyExtension(copy.dataset.extensionCopy);else if(edit){edit.disabled=true;void api(`${path}/${encodeURIComponent(edit.dataset.extensionEdit)}`).then(installMcp).catch(error=>toast(error.message,true)).finally(()=>{if(edit.isConnected)edit.disabled=false;});}else{const action=event.target.closest('[data-extension-check],[data-extension-update],[data-extension-retry],[data-extension-delete]');if(action)void cardAction(action);}};
      if (loaded && savedKey===JSON.stringify([query,usage,pageNumber])) rows();
      if (!loaded || readError || savedKey!==JSON.stringify([query,usage,pageNumber]) || Date.now()-savedAt>=30000) void load();
    },
    unmount(){updateAction?.dispose();updateAction=null;root=null;++ticket;clearTimeout(searchTimer);}
  };
}
export const createMcpMarketplaceUI = options => marketUI(options,'mcp');
// Shared employee picker: chips and search live inside one field boundary.
// IDs remain the saved values; display order is not a priority control.
export function createEmployeeMultiSelect(target,{id,label,placeholder,items=[],selectedIds=[],available=()=>true,reason=()=>'',unavailableLabel=$t("Runtime 不兼容"),detail=()=>'',
  emptyMessage=()=> $t("没有可添加的匹配项"),expand=item=>[item.id],preserveGroups=false,hideUnavailable=false,namesOnly=false,lockedIds=[],lockReason=()=>$t("当前成员不能移除"),onChange=()=>{},managerId=null,onManagerChange=null}) {
  const selected=new Set(selectedIds);let catalog=items,selectedManager=managerId;
  const values=()=>[...new Set([...selected].flatMap(id=>{const item=catalog.find(row=>row.id===id);return item?expand(item):[id];}))];
  target.classList.add('extension-picker');
  setHtml(target, html`<label for="${id}">${label}</label><div class="extension-picker-search"><div class="extension-picker-control"><div class="extension-picked"></div><input id="${
    id}" type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-options" autocomplete="off" placeholder="${
    placeholder}"></div><div class="extension-picker-options" id="${id}-options" role="listbox" hidden></div></div>`);
  const search=target.querySelector('.extension-picker-search'),control=target.querySelector('.extension-picker-control'),input=target.querySelector('input'),list=target.querySelector('[role=listbox]'),chips=target.querySelector('.extension-picked');
  const floating=createFloatingList(control,list,{onClose:()=>input.setAttribute('aria-expanded','false')});
  const close=(restoreFocus=false)=>{if(restoreFocus && list.contains(document.activeElement))input.focus({preventScroll:true});floating.close();input.setAttribute('aria-expanded','false');};
  let options=[];
  function filterNames() {
    const query=input.value.trim().toLowerCase();
    let count=0;
    for(const {button,name} of options) {
      const hidden=!name.includes(query);
      if(button.hidden!==hidden) button.hidden=hidden;
      if(!hidden) count++;
    }
    list.lastElementChild.hidden=count>0;
    list.scrollTop=0;
  }
  const paint=()=>{
    const covered=new Set(values());
    if(selectedManager && !covered.has(selectedManager)){selectedManager=null;onManagerChange?.(null);}
    const query=input.value.trim().toLowerCase();
    const matches=catalog.filter(item=>!selected.has(item.id) && !(preserveGroups && expand(item).length===1 && expand(item)[0]===item.id && covered.has(item.id)) && (!hideUnavailable || available(item)) && (namesOnly || `${item.name} ${item.description || ''} ${item.id}`.toLowerCase().includes(query)));
    const found=namesOnly?matches:matches.slice(0,20);
    setHtml(list, html`${found.map(item=>html`<button type="button" role="option" aria-selected="false" data-add-extension="${item.id}" ${available(item)?'':html`disabled title="${
      reason(item)}"`}><strong>${item.name}</strong>${detail(item)}${available(item)?'':html`<small>${reason(item)}</small>`}</button>`)}${namesOnly || !found.length ? html`<p class="field-hint">${emptyMessage()}</p>` : ''}`);
    if(namesOnly) {
      options=found.map((item,index)=>({button:list.children[index],name:item.name.toLowerCase()}));
      filterNames();
    }
    setHtml(chips, html`${[...selected].map(id=>{const item=catalog.find(item=>item.id===id),incompatible=item && !available(item),
      name=item ? item.name+(preserveGroups && item.selectionKind==='team'?` · ${$t("{0} 人", [expand(item).length])}`:'') : $t("未安装版本 {0}", [id.slice(0,8)]),
      avatar=item?.color?html`<span class="agent-card-avatar color-${identityColor(item.color)}" aria-hidden="true">${[...item.name].slice(0,1).join('').toUpperCase()}</span>`:'';
      return html`<span class="extension-chip" title="${name} · ${id}" data-incompatible="${String(Boolean(incompatible))}"${onManagerChange ? html` data-manager="${String(id===
      selectedManager)}"` : ''}>${avatar}${onManagerChange ? html`<button type="button" class="extension-chip-name extension-manager-choice" data-select-manager="${id}" aria-pressed="${String(id===
      selectedManager)}" aria-label="${id===selectedManager ? $t("本次经理：{0}", [name]) : $t("设为本次经理：{0}",
      [name])}" title="${id===selectedManager ? $t("本次任务经理") : $t("点击设为本次任务经理")}">${id===selectedManager ? html`<span aria-hidden="true">★</span>` : ''}${name}</button>` : html`<span
      class="extension-chip-name">${name}</span>`}${incompatible?html`<small>${unavailableLabel}</small>`:''}<button type="button" data-remove-extension="${id}" ${lockedIds.includes(id)?
      html`disabled title="${lockReason(id)}"`:""} aria-label="${$t("移除{0}", [name])}">×</button></span>`;})}`);
    input.placeholder=selected.size?$t("继续添加…"):placeholder;
  };
  // Selection wrapping can move an already-focused search beneath the footer.
  const open=()=>{
    if(namesOnly) filterNames(); else paint();
    if(namesOnly && !list.hidden) return;
    input.scrollIntoView({block:'nearest',inline:'nearest'});floating.open();input.setAttribute('aria-expanded','true');
  };
  input.onfocus=open;input.oninput=open;input.onclick=open;
  control.onclick=event=>{if(!event.target.closest('button') && event.target!==input)input.focus();};
  input.onkeydown=event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}
    if(event.key==='ArrowDown'){event.preventDefault();open();list.querySelector('button:not(:disabled):not([hidden])')?.focus();}
    if(event.key==='Backspace' && !input.value && selected.size){const removable=[...selected].filter(id=>!lockedIds.includes(id));if(removable.length)selected.delete(removable.at(-1));paint();onChange(values());}
  };
  list.onkeydown=event=>{const buttons=[...list.querySelectorAll('button:not(:disabled):not([hidden])')],index=buttons.indexOf(document.activeElement);if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();}if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close(true);}};
  list.onclick=event=>{const button=event.target.closest('[data-add-extension]');if(!button || button.disabled)return;const item=catalog.find(item=>item.id===button.dataset.addExtension);if(preserveGroups){if(item.selectionKind==='team')expand(item).forEach(value=>selected.delete(value));selected.add(item.id);}else expand(item).forEach(value=>selected.add(value));input.value='';paint();onChange(values());input.focus();close();};
  chips.onclick=event=>{const manager=event.target.closest('[data-select-manager]');if(manager && onManagerChange){selectedManager=manager.dataset.selectManager;paint();onManagerChange(selectedManager);chips.querySelector(`[data-select-manager="${CSS.escape(selectedManager)}"]`)?.focus();close();return;}const button=event.target.closest('[data-remove-extension]');if(button && !button.disabled){selected.delete(button.dataset.removeExtension);paint();onChange(values());input.focus();close();}};
  target.addEventListener('focusout',event=>{if(!search.contains(event.relatedTarget))close();});
  target.onpointerleave=event=>{if(event.pointerType==='mouse')close(true);};
  (target.closest('form') || target).addEventListener('pointerdown',event=>{if(!target.contains(event.target))close(true);});
  paint();
  return {refresh(items=catalog){catalog=items;paint();},value(){return values();},managerId(){return selectedManager;},setValue(nextValues){selected.clear();nextValues.forEach(value=>selected.add(value));paint();onChange(values());}};
}

async function selectionCatalog(api, path, key, target) {
  const items=[];
  for(let page=1;target.isConnected;page++) {
    const result=await api(`${path}?page=${page}`);items.push(...result[key]);
    if(!result.hasMore)break;
  }
  return items;
}
export function createMarketplaceUI(options) {
  const {api}=options;
  return {...marketUI(options,'plugin'),select(target,runtime,provider){
    let catalogs={plugin:[],mcp:[]},loaded=false,currentProvider=provider;
    setHtml(target, html`${['plugin','mcp'].map(kind=>html`<div data-picker="${kind}"></div>`)}<p class="field-hint" data-selection-state>${$t("正在读取已安装插件与 MCP…")}</p>`);
    const pickers=Object.fromEntries(['plugin','mcp'].map(kind=>[kind,createEmployeeMultiSelect(target.querySelector(`[data-picker="${kind}"]`),{
      id:`employee-${kind}-search`,label:kind==='plugin'?$t("插件"):'MCP',placeholder:$t("搜索并添加{0}", [kind==='plugin'?$t("插件"):'MCP']),
        selectedIds:runtime.extensionSelection?.[kind==='plugin'?'pluginIds':'mcpIds'] || [],
      available:item=>!currentProvider || item.providers.includes(currentProvider),reason:item=>supportReason(item,currentProvider),
      detail:item=>html`${item.description?html`<small>${item.description}</small>`:''}${runtimeBadges(item)}`,
      emptyMessage:()=>loaded?$t("没有可添加的匹配项"):$t("正在读取…")
    })]));
    const save=target.closest?.('form')?.querySelector('[type=submit]'),state=target.querySelector('[data-selection-state]');
    async function loadSelection(){
      if(save)save.disabled=true;state.setAttribute('role','status');state.textContent=$t("正在读取已安装插件与 MCP…");
      try{const [plugins,mcps]=await Promise.all([selectionCatalog(api,'/api/runtime/marketplace','plugins',target),selectionCatalog(api,'/api/runtime/mcp-marketplace','entries',target)]);if(!target.isConnected)return;catalogs={plugin:plugins,mcp:mcps};loaded=true;for(const kind of ['plugin','mcp'])pickers[kind].refresh(catalogs[kind]);state.textContent=runtime.extensionSelection?.skillIds?.length?$t("单 Skill 选择已移除，请重新选择完整插件后保存。"):currentProvider?$t("此处配置员工直接选择；角色扩展自动合并，历史任务不变。"):$t("绑定此角色的员工自动继承这些扩展；须兼容员工 Runtime。");if(save)save.disabled=false;}
      catch(error){if(!target.isConnected)return;state.setAttribute('role','alert');
        setHtml(state, html`${$t("扩展读取失败：{0}", [error.message])} <button type="button" class="text-action" data-selection-retry>${$t("重试")}</button>`);
        state.querySelector('[data-selection-retry]').onclick=()=>void loadSelection();}
    }
    void loadSelection();
    return {provider(value){currentProvider=value;Object.values(pickers).forEach(picker=>picker.refresh());},value(){if(!loaded)throw new Error($t("扩展尚未读取成功，请关闭后重试"));for(const kind of ['plugin','mcp'])for(const id of pickers[kind].value()){const item=catalogs[kind].find(item=>item.id===id);if(!item)throw new Error($t("已选版本未安装，请移除后重新安装选择"));if(currentProvider && !item.providers.includes(currentProvider))throw new Error($t("「{0}」与 {1} 不兼容：{2}", [item.name, providerLabel(currentProvider), supportReason(item,currentProvider)]));}return {pluginIds:pickers.plugin.value(),mcpIds:pickers.mcp.value()};}};
  }};
}
