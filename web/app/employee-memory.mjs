import { $t } from '/client/i18n.mjs';
import { html, setHtml } from '../html.mjs';
import { toast } from './components.mjs';
import { api } from './api.mjs';

const time = iso => new Date(iso).toLocaleString(document.documentElement.lang, {dateStyle:'medium',timeStyle:'short'});
function memoryRow(item) {
  const scope = {employee:$t("员工通用"),task:$t("仅限任务"),communication:$t("仅限会话")}[item.scope];
  return html`<article data-memory-id="${item.id}">
    <div class="memory-meta"><span class="memory-scope" title="${item.contextId || scope}">${scope}</span>
      <time datetime="${item.updatedAt}">${time(item.updatedAt)}</time>
      <button type="button" class="text-action" data-memory-edit>${$t("编辑")}</button>
      <button type="button" class="text-action" data-memory-delete>${$t("删除")}</button></div>
    ${item.contextId ? html`<small class="memory-context" title="${item.contextId}">${item.contextName || item.contextId}</small>` : ''}
    <p class="memory-text">${item.content}</p>
    ${item.expiresAt ? html`<small>${$t("{0} 到期",[time(item.expiresAt)])}</small>` : ''}
    <div data-memory-editor></div></article>`;
}

// Mounted only inside the directory drawer. Requests and drafts never follow
// the currently selected task, conversation or another employee's drawer.
export function attachEmployeeMemories(profile, member) {
  const path = '/api/agents/'+encodeURIComponent(member.id)+'/memories';
  const tabs = document.createElement('div');
  tabs.className='employee-detail-tabs';
  setHtml(tabs,html`<button type="button" aria-pressed="true">${$t("员工资料")}</button>
    <button type="button" aria-pressed="false" data-employee-memories>${$t("记忆")}</button>`);
  const [info, memories]=tabs.children;
  const panel=document.createElement('section');
  panel.className='employee-memories';
  panel.hidden=true;
  setHtml(panel,html`<div class="memory-search">
    <input type="search" aria-label="${$t("搜索记忆")}" placeholder="${$t("搜索记忆")}">
    <button type="button" class="small-button" data-refresh-memory>${$t("刷新")}</button></div>
    <div class="memory-summary"><strong>${member.name}</strong><span role="status"></span></div>
    <div class="memory-list"></div>`);
  profile.before(tabs);
  profile.after(panel);
  const search=panel.querySelector('input');
  const refresh=panel.querySelector('[data-refresh-memory]');
  const status=panel.querySelector('[role=status]');
  const list=panel.querySelector('.memory-list');
  let page=1, version=0, timer, editing=false;
  function select(active) {
    profile.hidden=active;
    panel.hidden=!active;
    info.setAttribute('aria-pressed',String(!active));
    memories.setAttribute('aria-pressed',String(active));
    if(active && !editing) void load(page);
  }
  info.onclick=()=>select(false);
  memories.onclick=()=>select(true);
  refresh.onclick=()=>load(page);
  search.oninput=()=>{
    clearTimeout(timer);
    version++;
    list.replaceChildren();
    status.textContent=$t("正在读取…");
    timer=setTimeout(()=>load(1),220);
  };
  search.onkeydown=event=>{ if(event.key==='Enter' && !event.isComposing) void load(1); };

  async function load(next) {
    clearTimeout(timer);
    if (!panel.isConnected || editing) return;
    const token=++version;
    const query=new URLSearchParams({page:String(next),search:search.value.trim()});
    status.textContent=$t("正在读取…");
    list.replaceChildren();
    try {
      const result=await api(path+'?'+query);
      if(token!==version || !panel.isConnected)return;
      if(next>result.totalPages)return load(result.totalPages);
      page=next;
      status.textContent=$t("{0} 条记忆",[result.total]);
      setHtml(list,html`${result.items.length ? result.items.map(memoryRow) : html`<p class="memory-empty">${search.value.trim()?$t("未找到匹配的记忆"):$t("这位员工还没有有效记忆。")}</p>`}
        ${result.totalPages>1 ? html`<div class="memory-pages">
          <button type="button" class="small-button" data-prev>${$t("上一页")}</button>
          <span>${page} / ${result.totalPages}</span>
          <button type="button" class="small-button" data-next>${$t("下一页")}</button></div>` : ''}`);
      list.scrollTop=0;
      if(result.totalPages>1){
        const prev=list.querySelector('[data-prev]'), nextButton=list.querySelector('[data-next]');
        prev.disabled=page===1;
        nextButton.disabled=!result.hasMore;
        prev.onclick=()=>load(page-1);
        nextButton.onclick=()=>load(page+1);
      }
    } catch(error) {
      if(token!==version || !panel.isConnected)return;
      status.textContent=$t("读取失败");
      setHtml(list,html`<p role="alert">${error.message}</p>`);
    }
  }

  list.addEventListener('click',event=>{
    const button=event.target.closest('[data-memory-edit],[data-memory-delete]');
    if(!button || editing)return;
    const row=button.closest('article');
    const deleting=button.hasAttribute('data-memory-delete');
    const editor=row.querySelector('[data-memory-editor]');
    const text=row.querySelector('.memory-text');
    const controls=panel.querySelectorAll('button:not(:disabled),input');
    const lock=value=>{
      editing=value;
      for(const control of controls)control.disabled=value;
      text.hidden=value && !deleting;
    };
    lock(true);
    setHtml(editor,html`${deleting ? html`<p>${$t("删除后，员工将不再召回这条记忆。已有对话和执行记录不变。")}</p>` :
      html`<textarea rows="4" aria-label="${$t("编辑记忆")}"></textarea>`}
      <div role="alert"></div>
      <div class="memory-actions"><button type="button" class="small-button" data-cancel>${$t("取消")}</button>
        <button type="button" class="${deleting?'danger-button':'primary-button'}" data-submit>${deleting?$t("确认删除"):$t("保存")}</button></div>`);
    const input=editor.querySelector('textarea'), submit=editor.querySelector('[data-submit]'), cancel=editor.querySelector('[data-cancel]');
    const error=editor.querySelector('[role=alert]');
    if(input){
      input.value=text.textContent;
      input.oninput=()=>{
        const content=input.value.trim();
        error.textContent=[...content].length>2000?$t("记忆最多 2000 个字符。"):'';
        submit.disabled=!content || !!error.textContent || content===text.textContent;
      };
      input.oninput();
    }
    (input || cancel).focus();
    cancel.onclick=()=>{
      lock(false);
      editor.replaceChildren();
      button.focus();
    };
    submit.onclick=async()=>{
      const content=input?.value.trim();
      if(!deleting && (!content || [...content].length>2000)){error.textContent=$t("记忆文本长度无效");return;}
      cancel.disabled=submit.disabled=true;
      if(input)input.disabled=true;
      error.textContent='';
      submit.textContent=$t("处理中…");
      try{
        await api(path+'/'+encodeURIComponent(row.dataset.memoryId),{method:deleting?'DELETE':'PUT',body:JSON.stringify(deleting?{}:{content})});
        if(!panel.isConnected)return;
        lock(false);
        toast(deleting?$t("记忆已删除"):$t("记忆已更新"));
        await load(deleting?page:1);
      }catch(failure){
        error.textContent=failure.message;
        cancel.disabled=submit.disabled=false;
        if(input)input.disabled=false;
        submit.textContent=deleting?$t("确认删除"):$t("保存");
      }
    };
  });
}
